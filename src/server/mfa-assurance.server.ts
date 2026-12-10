import crypto from "node:crypto";
import {
  describeMfaProtectedAction,
  type MfaAssuranceErrorCode,
  type MfaProtectedAction,
  type MfaStatusSnapshot,
  type SecurityNotificationItem,
  type SecurityNotificationKind,
} from "../lib/mfa-security";
import { getPgAdminClient, isStrictPostgresRequired, isUuid } from "./postgres-db.server";

const DEFAULT_SUPABASE_URL = "https://vjmftozvmglitnkeikiz.supabase.co";
const DEFAULT_SUPABASE_KEY = "sb_publishable_m0T17Vd-N3l67Yb3LUwGWQ_6xbkOZcl";

function getSupabasePublicConfig() {
  return {
    url: process.env["SUPABASE_URL"] || process.env["VITE_SUPABASE_URL"] || DEFAULT_SUPABASE_URL,
    key:
      process.env["SUPABASE_PUBLISHABLE_KEY"] ||
      process.env["VITE_SUPABASE_PUBLISHABLE_KEY"] ||
      DEFAULT_SUPABASE_KEY,
  };
}

function mfaJsonResponse(
  data: unknown,
  status = 200,
  extraHeaders?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "referrer-policy": "same-origin",
      ...(extraHeaders ?? {}),
    },
  });
}

export interface SupabaseFactorSummary {
  id: string;
  factorType: string;
  status: string;
  friendlyName?: string | undefined;
}

export interface ResolvedSupabaseSessionAuth {
  id: string;
  email?: string | undefined;
  accessToken: string;
  aal: "aal1" | "aal2";
  amr: Array<{ method: string; timestamp?: number | undefined }>;
  sessionId?: string | undefined;
  factors: SupabaseFactorSummary[];
  hasEnrolledFactor: boolean;
}

interface ParsedJwtClaims {
  sub?: string;
  aal?: string;
  session_id?: string;
  amr?: Array<{ method?: string; timestamp?: number }>;
}

function parseJwtClaimsForVerifiedUser(
  token: string,
  verifiedUserId: string,
): ParsedJwtClaims | null {
  const parts = token.split(".");
  if (parts.length !== 3 || !parts[1]) return null;
  try {
    const json = Buffer.from(parts[1], "base64url").toString("utf8");
    const parsed = JSON.parse(json) as ParsedJwtClaims;
    if (!parsed || typeof parsed !== "object") return null;
    if (typeof parsed.sub === "string" && parsed.sub !== verifiedUserId) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function normalizeFactors(rawFactors: unknown): SupabaseFactorSummary[] {
  if (!Array.isArray(rawFactors)) return [];
  const out: SupabaseFactorSummary[] = [];
  for (const item of rawFactors) {
    if (!item || typeof item !== "object") continue;
    const f = item as Record<string, unknown>;
    const id = typeof f["id"] === "string" ? f["id"] : "";
    const status = typeof f["status"] === "string" ? f["status"] : "";
    const factorType =
      typeof f["factor_type"] === "string"
        ? f["factor_type"]
        : typeof f["factorType"] === "string"
          ? f["factorType"]
          : "totp";
    if (!id) continue;
    out.push({
      id,
      factorType,
      status,
      friendlyName: typeof f["friendly_name"] === "string" ? f["friendly_name"] : undefined,
    });
  }
  return out;
}

export async function resolveSupabaseSessionAuth(
  request: Request,
): Promise<ResolvedSupabaseSessionAuth | null> {
  const authHeader = request.headers.get("authorization") ?? "";
  if (!authHeader.toLowerCase().startsWith("bearer ")) return null;
  const token = authHeader.slice(7).trim();
  if (!token) return null;

  const { url, key } = getSupabasePublicConfig();
  try {
    const res = await fetch(`${url}/auth/v1/user`, {
      headers: {
        apikey: key,
        Authorization: `Bearer ${token}`,
      },
    });
    if (!res.ok) return null;
    const rawUser = (await res.json()) as {
      id?: unknown;
      email?: unknown;
      aal?: unknown;
      session_aal?: unknown;
      session_id?: unknown;
      amr?: unknown;
      factors?: unknown;
    };
    const userId = typeof rawUser.id === "string" ? rawUser.id : "";
    if (!userId) return null;

    const claims = parseJwtClaimsForVerifiedUser(token, userId);
    const rawAal =
      rawUser.aal === "aal2" || rawUser.session_aal === "aal2"
        ? "aal2"
        : claims?.aal === "aal2"
          ? "aal2"
          : "aal1";

    const rawAmrSource = Array.isArray(rawUser.amr)
      ? rawUser.amr
      : Array.isArray(claims?.amr)
        ? claims.amr
        : [];
    const amr = rawAmrSource
      .filter((entry): entry is { method?: unknown; timestamp?: unknown } =>
        Boolean(entry && typeof entry === "object"),
      )
      .map((entry) => ({
        method: typeof entry.method === "string" ? entry.method : "password",
        timestamp: typeof entry.timestamp === "number" ? entry.timestamp : undefined,
      }));

    let factors = normalizeFactors(rawUser.factors);
    if (factors.length === 0 && !Array.isArray(rawUser.factors) && isUuid(userId)) {
      const admin = getPgAdminClient();
      if (admin) {
        try {
          const { data } = await admin.auth.admin.getUserById(userId);
          factors = normalizeFactors(data?.user?.factors);
        } catch {
          // Ignore admin lookup errors when resolving factor metadata
        }
      }
    }

    const hasEnrolledFactor = factors.some((f) => f.status === "verified");
    const sessionId =
      typeof rawUser.session_id === "string"
        ? rawUser.session_id
        : typeof claims?.session_id === "string"
          ? claims.session_id
          : undefined;

    return {
      id: userId,
      email: typeof rawUser.email === "string" ? rawUser.email : undefined,
      accessToken: token,
      aal: rawAal,
      amr,
      sessionId,
      factors,
      hasEnrolledFactor,
    };
  } catch {
    return null;
  }
}

export interface RequireMfaAssuranceOptions {
  action: MfaProtectedAction;
  resolvedAuth?: ResolvedSupabaseSessionAuth | null | undefined;
  isImpersonated?: boolean | undefined;
  allowImpersonation?: boolean | undefined;
  targetUserId?: string | undefined;
  impersonationErrorMessage?: string | undefined;
  metadata?: Record<string, unknown> | undefined;
}

export type RequireMfaAssuranceResult =
  { ok: true; auth: ResolvedSupabaseSessionAuth } | { ok: false; response: Response };

// Rate-limit blocked notification inserts so repeated programmatic calls don't spam rows
const recentBlockedAlerts = new Map<string, number>();

export async function requireMfaAssurance(
  request: Request,
  options: RequireMfaAssuranceOptions,
): Promise<RequireMfaAssuranceResult> {
  const auth =
    options.resolvedAuth !== undefined
      ? options.resolvedAuth
      : await resolveSupabaseSessionAuth(request);

  if (!auth) {
    return {
      ok: false,
      response: mfaJsonResponse(
        { error: "Authentication required.", code: "UNAUTHENTICATED" },
        401,
      ),
    };
  }

  if (options.isImpersonated && options.allowImpersonation === false) {
    return {
      ok: false,
      response: mfaJsonResponse(
        {
          error:
            options.impersonationErrorMessage ||
            `Support impersonation sessions cannot ${describeMfaProtectedAction(options.action)}. Sign in directly as the account owner.`,
          code: "MFA_IMPERSONATION_FORBIDDEN" satisfies MfaAssuranceErrorCode,
          requiredAal: "aal2",
          currentAal: auth.aal,
          action: options.action,
          hasEnrolledFactor: auth.hasEnrolledFactor,
        },
        403,
      ),
    };
  }

  if (auth.aal !== "aal2") {
    const code: MfaAssuranceErrorCode = auth.hasEnrolledFactor
      ? "MFA_ASSURANCE_REQUIRED"
      : "MFA_ENROLLMENT_REQUIRED";
    const actionLabel = describeMfaProtectedAction(options.action);
    const error = auth.hasEnrolledFactor
      ? `Two-step verification (AAL2) is required to ${actionLabel}. Verify your authenticator code and try again.`
      : `Set up two-step verification (2FA) before you ${actionLabel}.`;

    const throttleKey = `${auth.id}:${options.action}`;
    const nowMs = Date.now();
    const lastAlert = recentBlockedAlerts.get(throttleKey) ?? 0;
    if (nowMs - lastAlert > 10_000) {
      recentBlockedAlerts.set(throttleKey, nowMs);
      void recordMerchantSecurityNotification({
        userId: options.targetUserId || auth.id,
        kind: "mfa_step_up_blocked",
        title: "Sensitive action blocked without 2FA step-up",
        body: `An AAL1 session attempted to ${actionLabel} without AAL2 verification.`,
        metadata: {
          action: options.action,
          currentAal: auth.aal,
          hasEnrolledFactor: auth.hasEnrolledFactor,
          ...(options.metadata ?? {}),
        },
      }).catch(() => undefined);
    }

    return {
      ok: false,
      response: mfaJsonResponse(
        {
          error,
          code,
          requiredAal: "aal2",
          currentAal: auth.aal,
          action: options.action,
          hasEnrolledFactor: auth.hasEnrolledFactor,
        },
        403,
      ),
    };
  }

  return { ok: true, auth };
}

// ── Local In-Memory Store (Non-PG Test Fallback Only) ────────────────────────

interface StoredRecoveryCodeRecord {
  id: string;
  userId: string;
  batchId: string;
  codeHash: string;
  usedAt: string | null;
  usedIp: string | null;
  createdAt: string;
}

const localRecoveryCodes = new Map<string, StoredRecoveryCodeRecord[]>();
const localSecurityNotifications = new Map<string, SecurityNotificationItem[]>();

export function clearMfaSecurityForTests(userId?: string): void {
  if (userId) {
    localRecoveryCodes.delete(userId);
    localSecurityNotifications.delete(userId);
    for (const k of Array.from(recentBlockedAlerts.keys())) {
      if (k.startsWith(`${userId}:`)) recentBlockedAlerts.delete(k);
    }
    return;
  }
  localRecoveryCodes.clear();
  localSecurityNotifications.clear();
  recentBlockedAlerts.clear();
}

// ── Security Notifications ───────────────────────────────────────────────────

export async function recordMerchantSecurityNotification(params: {
  userId: string;
  kind: SecurityNotificationKind;
  title: string;
  body: string;
  metadata?: Record<string, unknown> | undefined;
}): Promise<SecurityNotificationItem | null> {
  const createdAt = new Date().toISOString();
  const id = crypto.randomUUID();
  const metadata = params.metadata ?? {};

  const admin = getPgAdminClient();
  if (admin && isUuid(params.userId)) {
    const { data, error } = await admin
      .from("merchant_security_notifications")
      .insert({
        id,
        user_id: params.userId,
        kind: params.kind,
        title: params.title,
        body: params.body,
        metadata,
      })
      .select("id,kind,title,body,metadata,read_at,created_at")
      .maybeSingle();

    if (!error && data) {
      return {
        id: String(data.id),
        kind: String(data.kind) as SecurityNotificationKind,
        title: String(data.title),
        body: String(data.body),
        metadata:
          data.metadata && typeof data.metadata === "object" && !Array.isArray(data.metadata)
            ? (data.metadata as Record<string, unknown>)
            : {},
        readAt: data.read_at ? String(data.read_at) : null,
        createdAt: String(data.created_at),
      };
    }
    if (error && isStrictPostgresRequired()) {
      // Allow notification log failure to remain non-fatal for callers unless strict query
    }
  }

  const item: SecurityNotificationItem = {
    id,
    kind: params.kind,
    title: params.title,
    body: params.body,
    metadata,
    readAt: null,
    createdAt,
  };
  const existing = localSecurityNotifications.get(params.userId) ?? [];
  localSecurityNotifications.set(params.userId, [item, ...existing].slice(0, 50));
  return item;
}

export async function listMerchantSecurityNotifications(
  userId: string,
  limit = 25,
): Promise<SecurityNotificationItem[]> {
  const admin = getPgAdminClient();
  if (admin && isUuid(userId)) {
    const { data, error } = await admin
      .from("merchant_security_notifications")
      .select("id,kind,title,body,metadata,read_at,created_at")
      .eq("user_id", userId)
      .order("created_at", { ascending: false })
      .limit(Math.max(1, Math.min(limit, 100)));

    if (!error && Array.isArray(data)) {
      return data.map((row) => ({
        id: String(row.id),
        kind: String(row.kind) as SecurityNotificationKind,
        title: String(row.title),
        body: String(row.body),
        metadata:
          row.metadata && typeof row.metadata === "object" && !Array.isArray(row.metadata)
            ? (row.metadata as Record<string, unknown>)
            : {},
        readAt: row.read_at ? String(row.read_at) : null,
        createdAt: String(row.created_at),
      }));
    }
  }
  return (localSecurityNotifications.get(userId) ?? []).slice(0, limit);
}

export async function markMerchantSecurityNotificationsRead(
  userId: string,
  notificationIds?: string[],
): Promise<number> {
  const now = new Date().toISOString();
  const admin = getPgAdminClient();
  if (admin && isUuid(userId)) {
    let query = admin
      .from("merchant_security_notifications")
      .update({ read_at: now })
      .eq("user_id", userId)
      .is("read_at", null);
    if (notificationIds && notificationIds.length > 0) {
      query = query.in("id", notificationIds);
    }
    const { data, error } = await query.select("id");
    if (!error) {
      return Array.isArray(data) ? data.length : 0;
    }
  }

  const list = localSecurityNotifications.get(userId) ?? [];
  let updated = 0;
  const idSet = notificationIds && notificationIds.length > 0 ? new Set(notificationIds) : null;
  const next = list.map((item) => {
    if (item.readAt === null && (!idSet || idSet.has(item.id))) {
      updated += 1;
      return { ...item, readAt: now };
    }
    return item;
  });
  localSecurityNotifications.set(userId, next);
  return updated;
}

// ── One-Time Recovery Codes (Salted scrypt, Single-Use) ──────────────────────

const RECOVERY_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function normalizeRecoveryCodeInput(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function formatRecoveryCode(clean: string): string {
  return `${clean.slice(0, 4)}-${clean.slice(4, 8)}`;
}

function generateSingleRecoveryCode(): string {
  const bytes = crypto.randomBytes(8);
  let raw = "";
  for (let i = 0; i < 8; i++) {
    const idx = bytes[i]! % RECOVERY_CODE_ALPHABET.length;
    raw += RECOVERY_CODE_ALPHABET[idx]!;
  }
  return formatRecoveryCode(raw);
}

function hashRecoveryCode(normalizedCode: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const digest = crypto.scryptSync(normalizedCode, salt, 32).toString("hex");
  return `scrypt$${salt}$${digest}`;
}

function verifyRecoveryCodeHash(normalizedCode: string, storedHash: string): boolean {
  const parts = storedHash.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt" || !parts[1] || !parts[2]) return false;
  try {
    const actual = crypto.scryptSync(normalizedCode, parts[1], 32);
    const expected = Buffer.from(parts[2], "hex");
    if (actual.length !== expected.length) return false;
    return crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

export async function getMfaRecoveryCodeSummary(userId: string): Promise<{
  remaining: number;
  total: number;
  lastGeneratedAt: string | null;
}> {
  const admin = getPgAdminClient();
  if (admin && isUuid(userId)) {
    const { data, error } = await admin
      .from("merchant_mfa_recovery_codes")
      .select("id,used_at,created_at")
      .eq("user_id", userId)
      .order("created_at", { ascending: false });

    if (!error && Array.isArray(data)) {
      const remaining = data.filter((r) => r.used_at === null).length;
      const lastGeneratedAt = data[0]?.created_at ? String(data[0].created_at) : null;
      return { remaining, total: data.length, lastGeneratedAt };
    }
  }

  const list = localRecoveryCodes.get(userId) ?? [];
  const remaining = list.filter((r) => r.usedAt === null).length;
  return {
    remaining,
    total: list.length,
    lastGeneratedAt: list[0]?.createdAt ?? null,
  };
}

export async function generateMfaRecoveryCodes(
  userId: string,
  count = 10,
): Promise<{ codes: string[]; batchId: string; generatedAt: string }> {
  const total = Math.max(6, Math.min(count, 16));
  const batchId = crypto.randomUUID();
  const generatedAt = new Date().toISOString();
  const plaintextCodes: string[] = [];
  const rows: StoredRecoveryCodeRecord[] = [];

  for (let i = 0; i < total; i++) {
    const display = generateSingleRecoveryCode();
    plaintextCodes.push(display);
    rows.push({
      id: crypto.randomUUID(),
      userId,
      batchId,
      codeHash: hashRecoveryCode(normalizeRecoveryCodeInput(display)),
      usedAt: null,
      usedIp: null,
      createdAt: generatedAt,
    });
  }

  const admin = getPgAdminClient();
  if (admin && isUuid(userId)) {
    // Replace prior recovery codes for this user atomically enough via delete + insert
    const { error: delErr } = await admin
      .from("merchant_mfa_recovery_codes")
      .delete()
      .eq("user_id", userId);
    if (delErr && isStrictPostgresRequired()) {
      throw new Error(`Could not rotate recovery codes: ${delErr.message}`);
    }
    if (!delErr) {
      const { error: insErr } = await admin.from("merchant_mfa_recovery_codes").insert(
        rows.map((r) => ({
          id: r.id,
          user_id: r.userId,
          batch_id: r.batchId,
          code_hash: r.codeHash,
          used_at: null,
          used_ip: null,
          created_at: r.createdAt,
        })),
      );
      if (insErr && isStrictPostgresRequired()) {
        throw new Error(`Could not save recovery codes: ${insErr.message}`);
      }
    }
  }

  localRecoveryCodes.set(userId, rows);

  await recordMerchantSecurityNotification({
    userId,
    kind: "recovery_codes_regenerated",
    title: "New MFA recovery codes generated",
    body: `${total} single-use backup recovery codes were generated. Previous unused codes were invalidated.`,
    metadata: { batchId, count: total },
  });

  return { codes: plaintextCodes, batchId, generatedAt };
}

export async function verifyUserPasswordForRecovery(
  email: string,
  password: string,
): Promise<boolean> {
  if (!email || !password) return false;
  const { url, key } = getSupabasePublicConfig();
  try {
    const res = await fetch(`${url}/auth/v1/token?grant_type=password`, {
      method: "POST",
      headers: {
        apikey: key,
        "content-type": "application/json",
      },
      body: JSON.stringify({ email, password }),
    });
    if (!res.ok) return false;
    const data = (await res.json()) as { access_token?: string };
    return Boolean(data.access_token);
  } catch {
    return false;
  }
}

export async function revokeUserSessionsServer(params: {
  targetUserId: string;
  actorUserId: string;
  scope: "global" | "others";
  callerAccessToken?: string | undefined;
  reason?: string | undefined;
  ipAddress?: string | undefined;
}): Promise<{ ok: boolean; remoteRevoked: boolean }> {
  let remoteRevoked = false;
  const admin = getPgAdminClient();
  if (admin && isUuid(params.targetUserId)) {
    try {
      const tokenOrId = params.callerAccessToken || params.targetUserId;
      const { error } = await admin.auth.admin.signOut(tokenOrId, params.scope);
      if (!error) remoteRevoked = true;
    } catch {
      // Non-fatal in mock/test environments without full GoTrue admin logout
    }

    if (params.scope === "global") {
      try {
        await admin
          .from("impersonation_sessions")
          .update({ ended_at: new Date().toISOString() })
          .eq("target_user_id", params.targetUserId)
          .is("ended_at", null);
      } catch {
        // Ignore if impersonation_sessions is absent in isolated unit tests
      }
    }
  }

  await recordMerchantSecurityNotification({
    userId: params.targetUserId,
    kind: "sessions_revoked",
    title:
      params.scope === "global"
        ? "All active sessions signed out"
        : "Other device sessions signed out",
    body:
      params.reason ||
      (params.scope === "global"
        ? "Every active login and support session for this account was revoked."
        : "All other signed-in sessions except your current browser were signed out."),
    metadata: {
      scope: params.scope,
      actorUserId: params.actorUserId,
      remoteRevoked,
      ipAddress: params.ipAddress || null,
    },
  });

  return { ok: true, remoteRevoked };
}

export async function redeemMfaRecoveryCode(params: {
  userId: string;
  email?: string | undefined;
  password?: string | undefined;
  recoveryCode: string;
  unenrollLostFactors?: boolean | undefined;
  callerAccessToken?: string | undefined;
  ipAddress?: string | undefined;
  skipPasswordVerificationForTests?: boolean | undefined;
}): Promise<
  | {
      ok: true;
      remainingCodes: number;
      unenrolledFactorIds: string[];
      sessionsRevoked: boolean;
    }
  | { ok: false; status: number; error: string; code: string }
> {
  const normalizedInput = normalizeRecoveryCodeInput(params.recoveryCode);
  if (normalizedInput.length < 8) {
    return {
      ok: false,
      status: 400,
      error: "Enter a valid 8-character backup recovery code.",
      code: "INVALID_RECOVERY_CODE_FORMAT",
    };
  }

  if (!params.skipPasswordVerificationForTests) {
    if (!params.email || !params.password) {
      return {
        ok: false,
        status: 400,
        error: "Enter your account password alongside a backup recovery code.",
        code: "PASSWORD_REQUIRED",
      };
    }
    const passwordValid = await verifyUserPasswordForRecovery(params.email, params.password);
    if (!passwordValid) {
      return {
        ok: false,
        status: 401,
        error: "Password verification failed. Recovery code was not consumed.",
        code: "INVALID_PASSWORD",
      };
    }
  }

  const nowIso = new Date().toISOString();
  let remainingCodes = 0;
  let consumed = false;

  const admin = getPgAdminClient();
  if (admin && isUuid(params.userId)) {
    const { data, error } = await admin
      .from("merchant_mfa_recovery_codes")
      .select("id,code_hash,used_at")
      .eq("user_id", params.userId)
      .is("used_at", null);

    if (error && isStrictPostgresRequired()) {
      return {
        ok: false,
        status: 503,
        error: "Recovery code verification is temporarily unavailable.",
        code: "RECOVERY_STORE_UNAVAILABLE",
      };
    }

    if (!error && Array.isArray(data)) {
      const match = data.find((row) =>
        verifyRecoveryCodeHash(normalizedInput, String(row.code_hash)),
      );
      if (!match) {
        return {
          ok: false,
          status: 403,
          error: "Recovery code is invalid or has already been used.",
          code: "INVALID_OR_USED_RECOVERY_CODE",
        };
      }

      const { data: updatedRows, error: updateErr } = await admin
        .from("merchant_mfa_recovery_codes")
        .update({ used_at: nowIso, used_ip: params.ipAddress || null })
        .eq("id", match.id)
        .eq("user_id", params.userId)
        .is("used_at", null)
        .select("id");

      if (updateErr || !updatedRows || updatedRows.length === 0) {
        return {
          ok: false,
          status: 409,
          error: "That recovery code was already redeemed. Try another unused backup code.",
          code: "RECOVERY_CODE_ALREADY_USED",
        };
      }
      consumed = true;
      remainingCodes = Math.max(0, data.length - 1);
    }
  }

  if (!consumed) {
    const list = localRecoveryCodes.get(params.userId) ?? [];
    const matchIdx = list.findIndex(
      (r) => r.usedAt === null && verifyRecoveryCodeHash(normalizedInput, r.codeHash),
    );
    if (matchIdx === -1) {
      return {
        ok: false,
        status: 403,
        error: "Recovery code is invalid or has already been used.",
        code: "INVALID_OR_USED_RECOVERY_CODE",
      };
    }
    const targetRow = list[matchIdx]!;
    list[matchIdx] = {
      ...targetRow,
      usedAt: nowIso,
      usedIp: params.ipAddress || null,
    };
    localRecoveryCodes.set(params.userId, list);
    remainingCodes = list.filter((r) => r.usedAt === null).length;
    consumed = true;
  }

  const unenrolledFactorIds: string[] = [];
  if (params.unenrollLostFactors !== false && admin && isUuid(params.userId)) {
    try {
      const { data: userRes } = await admin.auth.admin.getUserById(params.userId);
      const factors = userRes?.user?.factors ?? [];
      for (const f of factors) {
        if (f.id) {
          const { error: delErr } = await admin.auth.admin.mfa.deleteFactor({
            id: f.id,
            userId: params.userId,
          });
          if (!delErr) unenrolledFactorIds.push(f.id);
        }
      }
    } catch {
      // Best-effort remote factor reset
    }
  }

  await revokeUserSessionsServer({
    targetUserId: params.userId,
    actorUserId: params.userId,
    scope: "others",
    callerAccessToken: params.callerAccessToken,
    reason:
      "MFA backup recovery code was redeemed. Please re-enroll your authenticator app immediately.",
    ipAddress: params.ipAddress,
  });

  await recordMerchantSecurityNotification({
    userId: params.userId,
    kind: "mfa_recovery_used",
    title: "Backup recovery code used",
    body: `A single-use MFA recovery code was redeemed (${remainingCodes} remaining). Re-enroll 2FA to protect your account.`,
    metadata: {
      remainingCodes,
      unenrolledFactorCount: unenrolledFactorIds.length,
      ipAddress: params.ipAddress || null,
    },
  });

  return {
    ok: true,
    remainingCodes,
    unenrolledFactorIds,
    sessionsRevoked: true,
  };
}

export async function getMfaStatusSnapshot(
  auth: ResolvedSupabaseSessionAuth,
): Promise<MfaStatusSnapshot> {
  const [summary, notifications] = await Promise.all([
    getMfaRecoveryCodeSummary(auth.id),
    listMerchantSecurityNotifications(auth.id, 30),
  ]);
  const verifiedFactorCount = auth.factors.filter((f) => f.status === "verified").length;
  const unreadNotificationsCount = notifications.filter((n) => n.readAt === null).length;
  return {
    currentAal: auth.aal,
    requiredAalForSensitive: "aal2",
    hasEnrolledFactor: auth.hasEnrolledFactor,
    verifiedFactorCount,
    recoveryCodesRemaining: summary.remaining,
    recoveryCodesTotal: summary.total,
    lastRecoveryCodesGeneratedAt: summary.lastGeneratedAt,
    notifications,
    unreadNotificationsCount,
  };
}
