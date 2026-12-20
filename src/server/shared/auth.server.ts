// Extracted from api.server.ts — behaviour unchanged.
import { type Database } from "../../integrations/supabase/types";
import { hasPermission, type ImpersonationScope } from "../../lib/admin-permissions";
import { verifyImpersonationToken } from "../enterprise-store.server";
import { getActiveStaffRecord, readTokenAssurance } from "../platform-staff.server";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
export function getSupabasePublicConfig(): { url: string; key: string } {
  return {
    url: (process.env["SUPABASE_URL"] || process.env["VITE_SUPABASE_URL"] || "").trim(),
    key: (
      process.env["SUPABASE_PUBLISHABLE_KEY"] ||
      process.env["VITE_SUPABASE_PUBLISHABLE_KEY"] ||
      ""
    ).trim(),
  };
}

const verifiedRawUserCache = new WeakMap<
  Request,
  Promise<{ id: string; email?: string | undefined } | null>
>();

export async function verifyRawSupabaseUser(
  request: Request,
): Promise<{ id: string; email?: string | undefined } | null> {
  const cached = verifiedRawUserCache.get(request);
  if (cached) return cached;

  const lookup = (async () => {
    const authHeader = request.headers.get("authorization") ?? "";
    if (!authHeader.toLowerCase().startsWith("bearer ")) return null;
    const token = authHeader.slice(7).trim();
    if (!token) return null;

    const { url, key } = getSupabasePublicConfig();
    if (!url || !key) return null;
    try {
      const res = await fetch(`${url}/auth/v1/user`, {
        headers: {
          apikey: key,
          Authorization: `Bearer ${token}`,
        },
      });
      if (!res.ok) return null;
      const user = (await res.json()) as { id?: string; email?: string };
      if (!user.id) return null;
      return { id: user.id, email: user.email };
    } catch {
      return null;
    }
  })();

  verifiedRawUserCache.set(request, lookup);
  return lookup;
}

export async function verifySupabaseUser(request: Request): Promise<{
  id: string;
  email?: string | undefined;
  impersonatedBy?:
    | {
        adminId: string;
        adminEmail: string;
        sessionId: string;
        expiresAt: string;
        reason: string;
        scope: ImpersonationScope;
        ticketRef: string;
      }
    | undefined;
} | null> {
  const raw = await verifyRawSupabaseUser(request);
  if (!raw) return null;
  const impToken = request.headers.get("x-impersonation-token")?.trim();
  if (!impToken) return raw;
  try {
    const pathname = new URL(request.url).pathname;
    if (pathname.startsWith("/api/admin/")) return raw;
  } catch {
    // Ignore URL parse error
  }
  // Fail closed: a presented impersonation token that cannot be fully verified
  // never falls back to the admin's own identity.
  const session = await verifyImpersonationToken(impToken, raw.id).catch(() => null);
  if (!session) return null;
  try {
    const staff = await getActiveStaffRecord(raw.id);
    if (!staff || !hasPermission(staff.role, "merchants.impersonate")) return null;
    if (readTokenAssurance(request).aal !== "aal2") return null;
  } catch {
    return null;
  }
  return {
    id: session.targetUserId,
    email: session.targetEmail || raw.email,
    impersonatedBy: {
      adminId: session.adminId,
      adminEmail: session.adminEmail,
      sessionId: session.id,
      expiresAt: session.expiresAt,
      reason: session.reason,
      scope: session.scope === "support_edit" ? "support_edit" : "read_only",
      ticketRef: session.ticketRef,
    },
  };
}

export function getUserScopedSupabaseClient(request: Request): SupabaseClient<Database> | null {
  const authHeader = request.headers.get("authorization") ?? "";
  if (!authHeader.toLowerCase().startsWith("bearer ")) return null;
  const { url, key } = getSupabasePublicConfig();
  if (!url || !key) return null;
  return createClient<Database>(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      headers: { Authorization: authHeader },
      fetch: (input, init) => fetch(input, { ...init, cache: "no-store" }),
    },
  });
}
