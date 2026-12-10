import {
  CreateMerchantSchema,
  isWorkspaceResource,
  parseRecordInput,
  WORKSPACE_RESOURCES,
} from "../lib/admin-records";
import { MerchantLimitInputSchema } from "../lib/admin-records";
import { merchantLimitKey, type MerchantLimit } from "../lib/rate-limit-policy";
import { getSupabaseAdminClient } from "./storefront-store.server";

type Json = (data: unknown, status?: number) => Response;
type Audit = (
  action: string,
  targetId: string,
  details: string,
  opts: { beforeState?: Record<string, unknown> | null; afterState?: Record<string, unknown> | null; severity?: "standard" | "high" | "critical" },
) => Promise<void>;

const RECORDS_RE = /^\/api\/admin\/merchants\/([^/]+)\/records\/([a-z_]+)(?:\/([^/]+))?$/;
const LIMITS_RE = /^\/api\/admin\/merchants\/([^/]+)\/rate-limits(?:\/([^/]+))?$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function readJson(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    return undefined;
  }
}

/** Handles merchant creation and per-workspace record CRUD. Returns null when the path is not ours. */
export async function handleAdminWorkspaceRecords(args: {
  request: Request;
  method: string;
  pathname: string;
  searchParams: URLSearchParams;
  json: Json;
  audit: Audit;
}): Promise<Response | null> {
  const { request, method, pathname, json, audit } = args;

  if (pathname === "/api/admin/merchants" && method === "POST") {
    const parsed = CreateMerchantSchema.safeParse(await readJson(request));
    if (!parsed.success) return json({ error: parsed.error.issues[0]?.message ?? "Invalid input" }, 400);
    const db = getSupabaseAdminClient();
    if (!db) return json({ error: "Database unavailable." }, 503);
    const i = parsed.data;
    const { data: created, error } = await db.auth.admin.createUser({
      email: i.email,
      password: i.password,
      email_confirm: true,
      user_metadata: { full_name: i.full_name, business_name: i.business_name },
    });
    if (error || !created.user) {
      const msg = /already|registered|exists/i.test(error?.message ?? "")
        ? "An account with this email already exists."
        : "Could not create the account.";
      return json({ error: msg }, error?.status === 422 ? 409 : 400);
    }
    const id = created.user.id;
    const profile = { id, full_name: i.full_name, business_name: i.business_name, business_type: i.business_type, phone: i.phone };
    const { error: pErr } = await db.from("profiles").upsert(profile);
    const { error: cErr } = await db.from("workspace_controls").upsert({ user_id: id, plan: i.plan, status: "active" });
    if (pErr || cErr) {
      await db.auth.admin.deleteUser(id).catch(() => undefined);
      return json({ error: "Could not set up the workspace; nothing was created." }, 500);
    }
    await audit("create_merchant", id, `${i.business_name} <${i.email}> — ${i.reason}`, {
      afterState: { email: i.email, ...profile, plan: i.plan },
      severity: "high",
    });
    return json({ ok: true, userId: id }, 201);
  }

  const lm = LIMITS_RE.exec(pathname);
  if (lm) return handleMerchantLimits(args, decodeURIComponent(lm[1] ?? ""), lm[2] ? decodeURIComponent(lm[2]) : null);

  const m = RECORDS_RE.exec(pathname);
  if (!m) return null;
  const userId = decodeURIComponent(m[1] ?? "");
  const resource = m[2] ?? "";
  const recordId = m[3] ? decodeURIComponent(m[3]) : null;
  if (!UUID_RE.test(userId)) return json({ error: "Unknown workspace." }, 404);
  if (!isWorkspaceResource(resource)) return json({ error: "Unknown record type." }, 404);
  if (recordId !== null && !UUID_RE.test(recordId)) return json({ error: "Record not found." }, 404);

  const spec = WORKSPACE_RESOURCES[resource];
  const db = getSupabaseAdminClient();
  if (!db) return json({ error: "Database unavailable." }, 503);
  // Dynamic table name from a fixed allow-list.
  const table = () => db.from(spec.table as "customers");

  const { data: owner } = await db.from("profiles").select("id").eq("id", userId).maybeSingle();
  if (!owner) return json({ error: "Merchant workspace not found." }, 404);

  if (!recordId && method === "GET") {
    const q = (args.searchParams.get("q") || "").trim().slice(0, 100);
    const page = Math.max(1, Number(args.searchParams.get("page")) || 1);
    const size = 25;
    let query = table().select("*", { count: "exact" }).eq("user_id", userId);
    if (q) query = query.ilike(spec.titleKey as "name", `%${q.replace(/[%_,]/g, "")}%`);
    const { data, count, error } = await query
      .order("created_at", { ascending: false })
      .range((page - 1) * size, page * size - 1);
    if (error) return json({ error: "Could not load records." }, 500);
    return json({ records: data ?? [], total: count ?? 0, page, pageSize: size });
  }

  if (!recordId && method === "POST") {
    const parsed = parseRecordInput(resource, await readJson(request), "create");
    if (!parsed.ok) return json({ error: parsed.error }, 400);
    const { data, error } = await table()
      .insert({ ...parsed.data, user_id: userId } as never)
      .select("*")
      .single();
    if (error) return json({ error: friendly(error.message) }, 400);
    await audit(`create_${spec.singular}`, userId, `${spec.label}: ${String((data as Record<string, unknown>)[spec.titleKey] ?? "")}`, {
      afterState: data as Record<string, unknown>,
    });
    return json({ ok: true, record: data }, 201);
  }

  if (recordId) {
    const { data: before } = await table().select("*").eq("id", recordId).eq("user_id", userId).maybeSingle();
    if (!before) return json({ error: "Record not found." }, 404);

    if (method === "PATCH") {
      const parsed = parseRecordInput(resource, await readJson(request), "update");
      if (!parsed.ok) return json({ error: parsed.error }, 400);
      const { data, error } = await table()
        .update(parsed.data as never)
        .eq("id", recordId)
        .eq("user_id", userId)
        .select("*")
        .single();
      if (error) return json({ error: friendly(error.message) }, 400);
      await audit(`update_${spec.singular}`, userId, `${spec.label} ${recordId}`, {
        beforeState: before as Record<string, unknown>,
        afterState: data as Record<string, unknown>,
      });
      return json({ ok: true, record: data });
    }

    if (method === "DELETE") {
      const { error } = await table().delete().eq("id", recordId).eq("user_id", userId);
      if (error) return json({ error: "Could not delete the record." }, 400);
      await audit(`delete_${spec.singular}`, userId, `${spec.label} ${recordId}`, {
        beforeState: before as Record<string, unknown>,
        afterState: null,
        severity: "high",
      });
      return json({ ok: true });
    }
  }

  return json({ error: "Method not allowed." }, 405);
}

function friendly(msg: string): string {
  if (/Invalid order status/i.test(msg)) return "Invalid order status.";
  if (/duplicate key/i.test(msg)) return "A record with these details already exists.";
  return "Could not save the record.";
}

async function handleMerchantLimits(
  args: { request: Request; method: string; json: Json; audit: Audit },
  userId: string,
  limitId: string | null,
): Promise<Response> {
  const { request, method, json, audit } = args;
  if (!UUID_RE.test(userId) || (limitId !== null && !UUID_RE.test(limitId))) return json({ error: "Not found." }, 404);
  const db = getSupabaseAdminClient();
  if (!db) return json({ error: "Database unavailable." }, 503);
  const t = () => db.from("merchant_rate_limits" as "orders");
  const { data: owner } = await db.from("profiles").select("id").eq("id", userId).maybeSingle();
  if (!owner) return json({ error: "Merchant workspace not found." }, 404);

  if (!limitId && method === "GET") {
    const { data, error } = await t().select("*").eq("user_id", userId).order("created_at", { ascending: true });
    if (error) return json({ error: "Could not load limits." }, 500);
    const rows = (data ?? []) as unknown as (MerchantLimit & Record<string, unknown>)[];
    const keys = rows.map((r) => merchantLimitKey(r, userId));
    const used: Record<string, number> = {};
    if (keys.length) {
      const { data: counters } = await db
        .from("rate_limit_counters" as "orders")
        .select("bucket_key, hits, expires_at")
        .in("bucket_key" as "id", keys)
        .gt("expires_at" as "id", new Date().toISOString());
      for (const c of (counters ?? []) as unknown as { bucket_key: string; hits: number }[]) {
        used[c.bucket_key] = Math.max(used[c.bucket_key] ?? 0, c.hits);
      }
    }
    return json({ limits: rows.map((r) => ({ ...r, used: used[merchantLimitKey(r, userId)] ?? 0 })) });
  }

  if (!limitId && method === "POST") {
    const parsed = MerchantLimitInputSchema.safeParse(await readJson(request));
    if (!parsed.success) return json({ error: parsed.error.issues[0]?.message ?? "Invalid input" }, 400);
    const { data, error } = await t().insert({ ...parsed.data, user_id: userId } as never).select("*").single();
    if (error) {
      return json({ error: /duplicate|unique/i.test(error.message) ? "A limit for this category and period already exists. Edit it instead." : "Could not save the limit." }, 400);
    }
    await audit("create_merchant_rate_limit", userId, `${parsed.data.policy} ${parsed.data.period} = ${parsed.data.max_requests}`, { afterState: data as Record<string, unknown> });
    return json({ ok: true, limit: data }, 201);
  }

  if (limitId) {
    const { data: before } = await t().select("*").eq("id", limitId).eq("user_id", userId).maybeSingle();
    if (!before) return json({ error: "Limit not found." }, 404);
    if (method === "PATCH") {
      const parsed = MerchantLimitInputSchema.partial().safeParse(await readJson(request));
      if (!parsed.success) return json({ error: parsed.error.issues[0]?.message ?? "Invalid input" }, 400);
      const body = Object.fromEntries(Object.entries(parsed.data).filter(([, v]) => v !== undefined));
      const { data, error } = await t().update(body as never).eq("id", limitId).eq("user_id", userId).select("*").single();
      if (error) return json({ error: /duplicate|unique/i.test(error.message) ? "A limit for this category and period already exists." : "Could not save the limit." }, 400);
      await audit("update_merchant_rate_limit", userId, limitId, { beforeState: before as Record<string, unknown>, afterState: data as Record<string, unknown> });
      return json({ ok: true, limit: data });
    }
    if (method === "DELETE") {
      const { error } = await t().delete().eq("id", limitId).eq("user_id", userId);
      if (error) return json({ error: "Could not delete the limit." }, 400);
      await audit("delete_merchant_rate_limit", userId, limitId, { beforeState: before as Record<string, unknown>, afterState: null, severity: "high" });
      return json({ ok: true });
    }
  }
  return json({ error: "Method not allowed." }, 405);
}
