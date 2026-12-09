import crypto from "node:crypto";
import {
  isStaffRecordActive,
  STAFF_ROLES,
  type StaffRole,
  type StaffStatus,
} from "../lib/admin-permissions";
import { getSupabaseAdminClient } from "./storefront-store.server";

/**
 * Platform staff directory. `public.platform_staff` is the only source of
 * administrative privilege: no emails in code or environment grant access, and
 * every lookup that cannot be completed fails closed.
 */
export class AdminAuthorizationUnavailableError extends Error {
  constructor(message = "Administrative authorization could not be verified.") {
    super(message);
    this.name = "AdminAuthorizationUnavailableError";
  }
}

export interface PlatformStaffRecord {
  userId: string;
  email: string;
  role: StaffRole;
  status: StaffStatus;
  grantedBy: string | null;
  reason: string;
  emergencyExpiresAt: string | null;
  suspendedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface StaffInviteRecord {
  id: string;
  email: string;
  role: StaffRole;
  invitedBy: string;
  reason: string;
  expiresAt: string;
  acceptedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

type Row = Record<string, unknown>;
const str = (v: unknown) => (v == null ? "" : String(v));
const strOrNull = (v: unknown) => (v == null ? null : String(v));

function toRole(v: unknown): StaffRole {
  const r = str(v) as StaffRole;
  if (!STAFF_ROLES.includes(r)) throw new AdminAuthorizationUnavailableError("Unknown staff role.");
  return r;
}

function mapStaff(row: Row): PlatformStaffRecord {
  return {
    userId: str(row["user_id"]),
    email: str(row["email"]),
    role: toRole(row["role"]),
    status: str(row["status"]) as StaffStatus,
    grantedBy: strOrNull(row["granted_by"]),
    reason: str(row["reason"]),
    emergencyExpiresAt: strOrNull(row["emergency_expires_at"]),
    suspendedAt: strOrNull(row["suspended_at"]),
    revokedAt: strOrNull(row["revoked_at"]),
    createdAt: str(row["created_at"]),
    updatedAt: str(row["updated_at"]),
  };
}

function mapInvite(row: Row): StaffInviteRecord {
  return {
    id: str(row["id"]),
    email: str(row["email"]),
    role: toRole(row["role"]),
    invitedBy: str(row["invited_by"]),
    reason: str(row["reason"]),
    expiresAt: str(row["expires_at"]),
    acceptedAt: strOrNull(row["accepted_at"]),
    revokedAt: strOrNull(row["revoked_at"]),
    createdAt: str(row["created_at"]),
  };
}

// The generated types may lag behind new tables, so use an untyped handle here.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function db(): any {
  const client = getSupabaseAdminClient();
  if (!client) throw new AdminAuthorizationUnavailableError("Staff directory is not configured.");
  return client;
}

/** Fresh read on every call: no caching, so revocation takes effect on the next request. */
export async function getStaffRecord(userId: string): Promise<PlatformStaffRecord | null> {
  const { data, error } = await db()
    .from("platform_staff")
    .select("*")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw new AdminAuthorizationUnavailableError();
  return data ? mapStaff(data as Row) : null;
}

export async function getActiveStaffRecord(userId: string): Promise<PlatformStaffRecord | null> {
  const rec = await getStaffRecord(userId);
  return isStaffRecordActive(rec) ? rec : null;
}

export async function listStaff(): Promise<PlatformStaffRecord[]> {
  const { data, error } = await db().from("platform_staff").select("*").order("created_at");
  if (error) throw new AdminAuthorizationUnavailableError();
  return ((data ?? []) as Row[]).map(mapStaff);
}

export async function listOpenInvites(): Promise<StaffInviteRecord[]> {
  const { data, error } = await db()
    .from("platform_staff_invites")
    .select("*")
    .is("accepted_at", null)
    .is("revoked_at", null)
    .gt("expires_at", new Date().toISOString())
    .order("created_at", { ascending: false });
  if (error) throw new AdminAuthorizationUnavailableError();
  return ((data ?? []) as Row[]).map(mapInvite);
}

const hashInviteToken = (t: string) => crypto.createHash("sha256").update(t).digest("hex");

export async function createStaffInvite(params: {
  email: string;
  role: StaffRole;
  invitedBy: string;
  reason: string;
  validHours?: number;
}): Promise<{ token: string; invite: StaffInviteRecord }> {
  const token = crypto.randomBytes(32).toString("base64url");
  const hours = Math.min(168, Math.max(1, params.validHours ?? 72));
  const { data, error } = await db()
    .from("platform_staff_invites")
    .insert({
      email: params.email.trim().toLowerCase(),
      role: params.role,
      token_hash: hashInviteToken(token),
      invited_by: params.invitedBy,
      reason: params.reason,
      expires_at: new Date(Date.now() + hours * 3_600_000).toISOString(),
    })
    .select("*")
    .single();
  if (error || !data) throw new AdminAuthorizationUnavailableError("Could not create the invitation.");
  return { token, invite: mapInvite(data as Row) };
}

export async function revokeStaffInvite(id: string): Promise<boolean> {
  const { data, error } = await db()
    .from("platform_staff_invites")
    .update({ revoked_at: new Date().toISOString() })
    .eq("id", id)
    .is("accepted_at", null)
    .select("id");
  if (error) throw new AdminAuthorizationUnavailableError();
  return (data ?? []).length > 0;
}

export type AcceptInviteResult =
  | { ok: true; role: StaffRole }
  | { ok: false; error: "invalid" | "expired" | "email_mismatch" | "revoked_staff" };

/** Accept an invitation: single use, unexpired, and only for the invited email. */
export async function acceptStaffInvite(params: {
  token: string;
  userId: string;
  email: string;
}): Promise<AcceptInviteResult> {
  const client = db();
  const nowIso = new Date().toISOString();
  const { data: claimed, error } = await client
    .from("platform_staff_invites")
    .update({ accepted_at: nowIso, accepted_by: params.userId })
    .eq("token_hash", hashInviteToken(params.token.trim()))
    .is("accepted_at", null)
    .is("revoked_at", null)
    .gt("expires_at", nowIso)
    .select("*");
  if (error) throw new AdminAuthorizationUnavailableError();
  const row = ((claimed ?? []) as Row[])[0];
  if (!row) return { ok: false, error: "invalid" };
  const invite = mapInvite(row);
  if (invite.email.toLowerCase() !== params.email.trim().toLowerCase()) {
    await client
      .from("platform_staff_invites")
      .update({ accepted_at: null, accepted_by: null })
      .eq("id", invite.id);
    return { ok: false, error: "email_mismatch" };
  }
  const { error: upErr } = await client.from("platform_staff").upsert(
    {
      user_id: params.userId,
      email: invite.email,
      role: invite.role,
      status: "active",
      granted_by: invite.invitedBy,
      reason: invite.reason || "Accepted staff invitation",
      emergency_expires_at: null,
      suspended_at: null,
      revoked_at: null,
    },
    { onConflict: "user_id" },
  );
  if (upErr) throw new AdminAuthorizationUnavailableError("Could not activate staff access.");
  return { ok: true, role: invite.role };
}

export type StaffStatusChangeError =
  | "not_found"
  | "bad_status"
  | "bad_role"
  | "revoked_requires_invite"
  | "last_super_admin";

/** Atomic status/role change in PostgreSQL; refuses to remove the last Super Admin. */
export async function setStaffStatus(params: {
  actorId: string;
  targetId: string;
  status: StaffStatus;
  role?: StaffRole | null;
  reason: string;
}): Promise<{ ok: true } | { ok: false; error: StaffStatusChangeError }> {
  const { data, error } = await db().rpc("selliboo_set_staff_status", {
    p_actor: params.actorId,
    p_target: params.targetId,
    p_status: params.status,
    p_role: params.role ?? null,
    p_reason: params.reason,
  });
  if (error) throw new AdminAuthorizationUnavailableError("Could not change staff access.");
  const res = (data ?? {}) as { ok?: boolean; error?: StaffStatusChangeError };
  return res.ok ? { ok: true } : { ok: false, error: res.error ?? "not_found" };
}

export interface TokenAssurance {
  aal: "aal1" | "aal2" | null;
  sessionId: string | null;
}

/**
 * Read the authenticator assurance level from the bearer JWT. The token's
 * signature is verified separately by Supabase (`/auth/v1/user`) before this runs.
 */
export function readTokenAssurance(request: Request): TokenAssurance {
  const header = request.headers.get("authorization") ?? "";
  const token = header.replace(/^bearer\s+/i, "").trim();
  const payload = token.split(".")[1];
  if (!payload) return { aal: null, sessionId: null };
  try {
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
      aal?: string;
      session_id?: string;
    };
    const aal = claims.aal === "aal2" ? "aal2" : claims.aal === "aal1" ? "aal1" : null;
    return { aal, sessionId: claims.session_id ?? null };
  } catch {
    return { aal: null, sessionId: null };
  }
}
