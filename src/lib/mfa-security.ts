import { z } from "zod";

export const HIGH_RISK_AD_DAILY_BUDGET_NGN = 25_000;

export const MfaProtectedActionSchema = z.enum([
  "refund_issue",
  "admin_refund_issue",
  "payout_account_change",
  "admin_impersonation",
  "credential_change",
  "account_deletion",
  "role_management",
  "high_risk_ad_spend",
  "session_revocation",
  "recovery_codes",
]);
export type MfaProtectedAction = z.infer<typeof MfaProtectedActionSchema>;

export const MfaAssuranceErrorCodeSchema = z.enum([
  "MFA_ASSURANCE_REQUIRED",
  "MFA_ENROLLMENT_REQUIRED",
  "MFA_IMPERSONATION_FORBIDDEN",
]);
export type MfaAssuranceErrorCode = z.infer<typeof MfaAssuranceErrorCodeSchema>;

export interface MfaChallengeDetail {
  error: string;
  code: MfaAssuranceErrorCode;
  requiredAal: "aal2";
  currentAal: "aal1" | "aal2";
  action: MfaProtectedAction;
  hasEnrolledFactor: boolean;
}

export class MfaRequiredError extends Error {
  readonly code: MfaAssuranceErrorCode;
  readonly detail: MfaChallengeDetail;

  constructor(detail: MfaChallengeDetail) {
    super(detail.error);
    this.name = "MfaRequiredError";
    this.code = detail.code;
    this.detail = detail;
  }
}

export function isMfaRequiredError(err: unknown): err is MfaRequiredError {
  return err instanceof MfaRequiredError;
}

export function parseMfaChallengeDetail(status: number, body: unknown): MfaChallengeDetail | null {
  if (status !== 403 || !body || typeof body !== "object") return null;
  const obj = body as Record<string, unknown>;
  const parsedCode = MfaAssuranceErrorCodeSchema.safeParse(obj["code"]);
  if (!parsedCode.success) return null;
  const parsedAction = MfaProtectedActionSchema.safeParse(obj["action"]);
  return {
    error:
      typeof obj["error"] === "string" && obj["error"].trim()
        ? obj["error"]
        : "Two-step verification (AAL2) is required before performing this action.",
    code: parsedCode.data,
    requiredAal: "aal2",
    currentAal: obj["currentAal"] === "aal2" ? "aal2" : "aal1",
    action: parsedAction.success ? parsedAction.data : "credential_change",
    hasEnrolledFactor: obj["hasEnrolledFactor"] === true,
  };
}

export const SecurityNotificationKindSchema = z.enum([
  "payout_account_changed",
  "mfa_enabled",
  "mfa_disabled",
  "mfa_recovery_used",
  "recovery_codes_regenerated",
  "sessions_revoked",
  "password_changed",
  "mfa_step_up_blocked",
  "refund_issued",
  "role_changed",
  "impersonation_started",
]);
export type SecurityNotificationKind = z.infer<typeof SecurityNotificationKindSchema>;

export const SecurityNotificationItemSchema = z.object({
  id: z.string(),
  kind: SecurityNotificationKindSchema,
  title: z.string(),
  body: z.string(),
  metadata: z.record(z.string(), z.unknown()),
  readAt: z.string().nullable(),
  createdAt: z.string(),
});
export type SecurityNotificationItem = z.infer<typeof SecurityNotificationItemSchema>;

export interface MfaStatusSnapshot {
  currentAal: "aal1" | "aal2";
  requiredAalForSensitive: "aal2";
  hasEnrolledFactor: boolean;
  verifiedFactorCount: number;
  recoveryCodesRemaining: number;
  recoveryCodesTotal: number;
  lastRecoveryCodesGeneratedAt: string | null;
  notifications: SecurityNotificationItem[];
  unreadNotificationsCount: number;
}

export function describeMfaProtectedAction(action: MfaProtectedAction): string {
  switch (action) {
    case "refund_issue":
    case "admin_refund_issue":
      return "issue a Paystack refund";
    case "payout_account_change":
      return "change your Paystack payout account";
    case "admin_impersonation":
      return "start a merchant support impersonation session";
    case "credential_change":
      return "modify sensitive credentials or platform security controls";
    case "account_deletion":
      return "permanently delete this Selliboo account";
    case "role_management":
      return "change workspace or platform access roles";
    case "high_risk_ad_spend":
      return "authorize live ad spend or high daily ad budgets";
    case "session_revocation":
      return "revoke active sessions";
    case "recovery_codes":
      return "generate or replace one-time recovery codes";
  }
}
