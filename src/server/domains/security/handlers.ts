import {
  generateMfaRecoveryCodes,
  getMfaStatusSnapshot,
  markMerchantSecurityNotificationsRead,
  recordMerchantSecurityNotification,
  redeemMfaRecoveryCode,
  requireMfaAssurance,
  resolveSupabaseSessionAuth,
  revokeUserSessionsServer,
} from "../../mfa-assurance.server";
import { jsonResponse } from "../../shared/http.server";
import {
  MarkNotificationsReadSchema,
  RecoverMfaSchema,
  RevokeSessionsSchema,
  SecurityEventSchema,
} from "./schemas";

function isImpersonationRequest(request: Request): boolean {
  return Boolean(request.headers.get("x-impersonation-token")?.trim());
}

function impersonationForbiddenResponse(action: string, currentAal: "aal1" | "aal2", hasEnrolledFactor: boolean) {
  return jsonResponse(
    {
      error: "Support impersonation sessions cannot access or modify account security settings.",
      code: "MFA_IMPERSONATION_FORBIDDEN",
      requiredAal: "aal2",
      currentAal,
      action,
      hasEnrolledFactor,
    },
    403,
  );
}

function readClientIp(request: Request): string | undefined {
  const fwd = request.headers.get("x-forwarded-for") ?? request.headers.get("x-real-ip") ?? "";
  const first = fwd.split(",")[0]?.trim();
  return first || undefined;
}

export async function handleGetMfaStatus(request: Request): Promise<Response> {
  const auth = await resolveSupabaseSessionAuth(request);
  if (!auth) {
    return jsonResponse({ error: "Authentication required.", code: "UNAUTHENTICATED" }, 401);
  }
  if (isImpersonationRequest(request)) {
    return impersonationForbiddenResponse("credential_change", auth.aal, auth.hasEnrolledFactor);
  }
  const snapshot = await getMfaStatusSnapshot(auth);
  return jsonResponse(snapshot, 200);
}

export async function handleGenerateMfaRecoveryCodes(request: Request): Promise<Response> {
  const mfa = await requireMfaAssurance(request, {
    action: "recovery_codes",
    isImpersonated: isImpersonationRequest(request),
    allowImpersonation: false,
  });
  if (!mfa.ok) return mfa.response;

  const result = await generateMfaRecoveryCodes(mfa.auth.id, 10);
  return jsonResponse(result, 201);
}

export async function handleRedeemMfaRecoveryCode(request: Request): Promise<Response> {
  const auth = await resolveSupabaseSessionAuth(request);
  if (!auth) {
    return jsonResponse({ error: "Authentication required.", code: "UNAUTHENTICATED" }, 401);
  }
  if (isImpersonationRequest(request)) {
    return impersonationForbiddenResponse("recovery_codes", auth.aal, auth.hasEnrolledFactor);
  }

  const rawBody = await request.json().catch(() => null);
  const parsed = RecoverMfaSchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse(
      { error: "Enter your account password and backup recovery code.", code: "INVALID_REQUEST" },
      400,
    );
  }

  const result = await redeemMfaRecoveryCode({
    userId: auth.id,
    email: auth.email,
    password: parsed.data.password,
    recoveryCode: parsed.data.recoveryCode,
    unenrollLostFactors: parsed.data.unenrollLostFactors,
    callerAccessToken: auth.accessToken,
    ipAddress: readClientIp(request),
  });

  if (!result.ok) {
    return jsonResponse({ error: result.error, code: result.code }, result.status);
  }

  return jsonResponse(
    {
      ok: true,
      remainingCodes: result.remainingCodes,
      unenrolledFactors: result.unenrolledFactorIds,
      sessionsRevoked: result.sessionsRevoked,
    },
    200,
  );
}

export async function handleRevokeSessions(request: Request): Promise<Response> {
  const mfa = await requireMfaAssurance(request, {
    action: "session_revocation",
    isImpersonated: isImpersonationRequest(request),
    allowImpersonation: false,
  });
  if (!mfa.ok) return mfa.response;

  const rawBody = await request.json().catch(() => ({}));
  const parsed = RevokeSessionsSchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse({ error: "Invalid session revocation scope." }, 400);
  }

  const result = await revokeUserSessionsServer({
    targetUserId: mfa.auth.id,
    actorUserId: mfa.auth.id,
    scope: parsed.data.scope,
    callerAccessToken: mfa.auth.accessToken,
    reason: parsed.data.reason,
    ipAddress: readClientIp(request),
  });

  return jsonResponse({ ok: result.ok, remoteRevoked: result.remoteRevoked }, 200);
}

export async function handleMarkSecurityNotificationsRead(request: Request): Promise<Response> {
  const auth = await resolveSupabaseSessionAuth(request);
  if (!auth) {
    return jsonResponse({ error: "Authentication required.", code: "UNAUTHENTICATED" }, 401);
  }
  if (isImpersonationRequest(request)) {
    return impersonationForbiddenResponse("credential_change", auth.aal, auth.hasEnrolledFactor);
  }

  const rawBody = await request.json().catch(() => ({}));
  const parsed = MarkNotificationsReadSchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse({ error: "Invalid notification ID list." }, 400);
  }

  const markedCount = await markMerchantSecurityNotificationsRead(
    auth.id,
    parsed.data.notificationIds,
  );
  return jsonResponse({ ok: true, markedCount }, 200);
}

export async function handleRecordSecurityEvent(request: Request): Promise<Response> {
  const rawBody = await request.json().catch(() => null);
  const parsed = SecurityEventSchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse({ error: "Invalid security event." }, 400);
  }

  const kind = parsed.data.kind;
  const requiresAal2 = kind === "mfa_disabled" || kind === "password_changed";
  let userId = "";

  if (requiresAal2) {
    const mfa = await requireMfaAssurance(request, {
      action: "credential_change",
      isImpersonated: isImpersonationRequest(request),
      allowImpersonation: false,
    });
    if (!mfa.ok) return mfa.response;
    userId = mfa.auth.id;
  } else {
    const auth = await resolveSupabaseSessionAuth(request);
    if (!auth) {
      return jsonResponse({ error: "Authentication required.", code: "UNAUTHENTICATED" }, 401);
    }
    if (isImpersonationRequest(request)) {
      return impersonationForbiddenResponse("credential_change", auth.aal, auth.hasEnrolledFactor);
    }
    userId = auth.id;
  }

  const copy: Record<typeof kind, { title: string; body: string }> = {
    mfa_enabled: {
      title: "Two-step verification enabled",
      body: "An authenticator app was verified and linked to your account.",
    },
    mfa_disabled: {
      title: "Two-step verification disabled",
      body: "Your authenticator app was removed from this account. Re-enable 2FA to protect payouts and refunds.",
    },
    password_changed: {
      title: "Account password changed",
      body: "Your account password was updated. Review active sessions if this wasn't you.",
    },
  };

  await recordMerchantSecurityNotification({
    userId,
    kind,
    title: copy[kind].title,
    body: copy[kind].body,
    metadata: { ipAddress: readClientIp(request) ?? null },
  });

  return jsonResponse({ ok: true }, 200);
}
