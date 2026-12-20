import {
  evaluateDatabase,
  evaluateProvider,
  evaluateQueue,
  evaluateScheduler,
  THRESHOLDS,
  type CheckResult,
  type HealthArea,
} from "../lib/health";
import { getSupabaseAdminClient } from "./storefront-store.server";

type Db = NonNullable<ReturnType<typeof getSupabaseAdminClient>>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const anyTable = (db: Db, t: string) => (db as any).from(t);

async function withTimeout<T>(p: PromiseLike<T>, ms = THRESHOLDS.checkTimeoutMs): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve(p),
      new Promise<T>((_, rej) => {
        timer = setTimeout(() => rej(new Error("timeout")), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export interface HealthSources {
  pingDatabase(): Promise<void>;
  queue(): Promise<Parameters<typeof evaluateQueue>[0]>;
  scheduler(): Promise<Parameters<typeof evaluateScheduler>[0]>;
  providerStats(): Promise<Record<string, { calls: number; errors: number; lastErrorStatus: number | null }>>;
  unknownRefunds(): Promise<number>;
  expiringTokens(): Promise<{ meta: { soon: number; expired: number }; tiktok: { soon: number; expired: number } }>;
}

function sourcesFromDb(db: Db): HealthSources {
  const iso = (msAgo: number) => new Date(Date.now() - msAgo).toISOString();
  const ok = <T,>(r: { data: T; error: unknown }) => {
    if (r.error) throw new Error("query failed");
    return r.data;
  };
  return {
    async pingDatabase() {
      ok(await anyTable(db, "scheduler_heartbeat").select("id").limit(1));
    },
    async queue() {
      const [backlog, oldest, leases, dlq] = await Promise.all([
        anyTable(db, "webhook_queue_jobs").select("id", { count: "exact", head: true }).in("status", ["pending", "retry", "queued"]),
        anyTable(db, "webhook_queue_jobs").select("created_at").in("status", ["pending", "retry", "queued"]).lte("next_attempt_at", new Date().toISOString()).order("created_at", { ascending: true }).limit(1),
        anyTable(db, "webhook_queue_jobs").select("id", { count: "exact", head: true }).eq("status", "processing").lt("locked_until", new Date().toISOString()),
        anyTable(db, "webhook_dead_letters").select("id", { count: "exact", head: true }).gte("dead_lettered_at", iso(86_400_000)),
      ]);
      for (const r of [backlog, oldest, leases, dlq]) if (r.error) throw new Error("query failed");
      const first = (oldest.data as { created_at: string }[])[0];
      return {
        backlog: backlog.count ?? 0,
        oldestPendingAgeSeconds: first ? Math.round((Date.now() - new Date(first.created_at).getTime()) / 1000) : null,
        expiredLeases: leases.count ?? 0,
        deadLetters24h: dlq.count ?? 0,
      };
    },
    async scheduler() {
      const [hb, overdue] = await Promise.all([
        anyTable(db, "scheduler_heartbeat").select("id, last_seen_at").order("last_seen_at", { ascending: false }).limit(20),
        anyTable(db, "scheduler_jobs").select("id", { count: "exact", head: true }).eq("status", "scheduled").lt("run_at", iso(THRESHOLDS.schedulerOverdueSeconds * 1000)),
      ]);
      if (hb.error || overdue.error) throw new Error("query failed");
      const rows = (hb.data ?? []) as { id: string; last_seen_at: string }[];
      const last = rows.find((r) => r.id === "runner") ?? rows[0];
      return {
        heartbeatAgeSeconds: last ? Math.round((Date.now() - new Date(last.last_seen_at).getTime()) / 1000) : null,
        overdueJobs: overdue.count ?? 0,
      };
    },
    async providerStats() {
      const rows = ok(
        await anyTable(db, "provider_call_stats").select("provider, calls, errors, last_error_status").gte("hour_start", iso(3_600_000)),
      ) as { provider: string; calls: number; errors: number; last_error_status: number | null }[];
      const out: Record<string, { calls: number; errors: number; lastErrorStatus: number | null }> = {};
      for (const r of rows) {
        const cur = out[r.provider] ?? { calls: 0, errors: 0, lastErrorStatus: null };
        out[r.provider] = { calls: cur.calls + r.calls, errors: cur.errors + r.errors, lastErrorStatus: r.last_error_status ?? cur.lastErrorStatus };
      }
      return out;
    },
    async unknownRefunds() {
      const r = await anyTable(db, "payment_refunds").select("id", { count: "exact", head: true }).eq("status", "unknown").lt("updated_at", iso(THRESHOLDS.unknownRefundHours * 3_600_000));
      if (r.error) throw new Error("query failed");
      return r.count ?? 0;
    },
    async expiringTokens() {
      const soonIso = new Date(Date.now() + THRESHOLDS.tokenExpiryWarnDays * 86_400_000).toISOString();
      const rows = ok(
        await anyTable(db, "tenant_channel_configs").select("platform, token_expires_at").eq("connected", true).not("token_expires_at", "is", null).lt("token_expires_at", soonIso),
      ) as { platform: string; token_expires_at: string }[];
      const res = { meta: { soon: 0, expired: 0 }, tiktok: { soon: 0, expired: 0 } };
      for (const r of rows) {
        const bucket = r.platform === "tiktok" ? res.tiktok : res.meta;
        if (new Date(r.token_expires_at).getTime() <= Date.now()) bucket.expired++;
        else bucket.soon++;
      }
      return res;
    },
  };
}

let sourcesOverride: HealthSources | null = null;
export function setHealthSourcesForTests(s: HealthSources | null) {
  sourcesOverride = s;
}

const failed = (area: HealthArea, what: string): CheckResult => ({ area, key: area, status: "degraded", summary: `${what} could not be checked` });

/** Runs every check with its own time limit. Never throws. */
export async function runHealthChecks(): Promise<CheckResult[]> {
  const db = sourcesOverride ? null : getSupabaseAdminClient();
  if (!sourcesOverride && !db) return [evaluateDatabase({ latencyMs: 0, error: true })];
  const src = sourcesOverride ?? sourcesFromDb(db as Db);

  const t0 = Date.now();
  let dbDown = false;
  try {
    await withTimeout(src.pingDatabase());
  } catch {
    dbDown = true;
  }
  const dbResult = evaluateDatabase({ latencyMs: Date.now() - t0, error: dbDown });
  if (dbDown) return [dbResult]; // everything else lives in the database

  const [queue, sched, stats, refunds, tokens] = await Promise.allSettled([
    withTimeout(src.queue()),
    withTimeout(src.scheduler()),
    withTimeout(src.providerStats()),
    withTimeout(src.unknownRefunds()),
    withTimeout(src.expiringTokens()),
  ]);
  const results: CheckResult[] = [dbResult];
  results.push(queue.status === "fulfilled" ? evaluateQueue(queue.value) : failed("queue", "Webhook queue"));
  results.push(sched.status === "fulfilled" ? evaluateScheduler(sched.value) : failed("scheduler", "Background worker"));
  const s = stats.status === "fulfilled" ? stats.value : {};
  const tk = tokens.status === "fulfilled" ? tokens.value : null;
  const tokenIssues = (b?: { soon: number; expired: number }) => [
    ...(b?.expired ? [`${b.expired} connected accounts have expired access`] : []),
    ...(b?.soon ? [`${b.soon} connected accounts expire within ${THRESHOLDS.tokenExpiryWarnDays} days`] : []),
  ];
  const refundIssues = refunds.status === "fulfilled" && refunds.value > 0 ? [`${refunds.value} refunds unconfirmed for over ${THRESHOLDS.unknownRefundHours} h`] : [];
  results.push(evaluateProvider("payments", { ...(s["paystack"] ?? { calls: 0, errors: 0 }), extraIssues: refundIssues }));
  results.push(evaluateProvider("meta", { ...(s["meta"] ?? { calls: 0, errors: 0 }), extraIssues: tokenIssues(tk?.meta) }));
  results.push(evaluateProvider("tiktok", { ...(s["tiktok"] ?? { calls: 0, errors: 0 }), extraIssues: tokenIssues(tk?.tiktok) }));
  return results;
}

export async function workerDiagnostics() {
  const db = getSupabaseAdminClient();
  if (!db) return null;
  const [jobs, hb, refunds, dlq] = await Promise.all([
    anyTable(db, "webhook_queue_jobs").select("status, attempts").limit(5000),
    anyTable(db, "scheduler_heartbeat").select("id, last_seen_at, detail"),
    anyTable(db, "payment_refunds").select("status, updated_at").in("status", ["unknown", "pending", "requested"]).limit(500),
    anyTable(db, "webhook_dead_letters").select("id", { count: "exact", head: true }).is("resolved_at", null),
  ]);
  const byStatus: Record<string, number> = {};
  let retries = 0;
  for (const j of (jobs.data ?? []) as { status: string; attempts: number }[]) {
    byStatus[j.status] = (byStatus[j.status] ?? 0) + 1;
    if (j.attempts > 1) retries++;
  }
  const openRefunds: Record<string, number> = {};
  for (const r of (refunds.data ?? []) as { status: string }[]) openRefunds[r.status] = (openRefunds[r.status] ?? 0) + 1;
  return {
    queue: { byStatus, retried: retries, openDeadLetters: dlq.count ?? 0 },
    heartbeats: hb.data ?? [],
    openRefunds,
  };
}

export async function providerHistory(hours = 24) {
  const db = getSupabaseAdminClient();
  if (!db) return [];
  const { data } = await anyTable(db, "provider_call_stats")
    .select("*")
    .gte("hour_start", new Date(Date.now() - hours * 3_600_000).toISOString())
    .order("hour_start", { ascending: true });
  return data ?? [];
}

/** Records one Meta/TikTok/Paystack call into the hourly rollup (fire-and-forget). */
export function recordProviderCall(provider: string, ok: boolean, status: number, latencyMs: number) {
  const db = getSupabaseAdminClient();
  if (!db) return;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  void (db as any)
    .rpc("selliboo_record_provider_call", { p_provider: provider, p_ok: ok, p_status: status, p_latency_ms: Math.round(latencyMs) })
    .then(() => undefined, () => undefined);
}
