/**
 * Platform staff roles and permissions. Pure and client-safe: the server enforces
 * these rules on every privileged request; the UI only uses them to hide controls.
 */
export const STAFF_ROLES = ["super_admin", "support", "moderator", "finance"] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];
export type StaffStatus = "active" | "suspended" | "revoked";

export const PERMISSIONS = [
  "platform.read",
  "merchants.moderate",
  "merchants.impersonate",
  "finance.read",
  "finance.manage",
  "platform.manage",
  "staff.manage",
] as const;
export type Permission = (typeof PERMISSIONS)[number];

export const ROLE_PERMISSIONS: Record<StaffRole, readonly Permission[]> = {
  super_admin: PERMISSIONS,
  support: ["platform.read", "merchants.moderate", "merchants.impersonate"],
  moderator: ["platform.read", "merchants.moderate"],
  finance: ["platform.read", "finance.read", "finance.manage"],
};

export const STAFF_ROLE_LABELS: Record<StaffRole, string> = {
  super_admin: "Super Admin",
  support: "Support",
  moderator: "Moderator",
  finance: "Finance Admin",
};

export function permissionsForRole(role: StaffRole): Permission[] {
  return [...ROLE_PERMISSIONS[role]];
}

export function hasPermission(role: StaffRole | null | undefined, permission: Permission): boolean {
  if (!role) return false;
  return ROLE_PERMISSIONS[role].includes(permission);
}

/** Legacy two-level role kept for existing screens: only Super Admins are "admin". */
export function legacyRole(role: StaffRole): "admin" | "moderator" {
  return role === "super_admin" ? "admin" : "moderator";
}

export interface StaffRecordLike {
  role: StaffRole;
  status: StaffStatus;
  emergencyExpiresAt: string | null;
}

/** A staff record grants access only when active and (for emergency grants) not expired. */
export function isStaffRecordActive(rec: StaffRecordLike | null, nowMs = Date.now()): boolean {
  if (!rec || rec.status !== "active") return false;
  if (rec.emergencyExpiresAt && new Date(rec.emergencyExpiresAt).getTime() <= nowMs) return false;
  return true;
}

/** Permission an /api/admin request needs, decided before any handler runs. */
export function requiredPermissionFor(method: string, pathname: string): Permission {
  const m = method.toUpperCase();
  const p = pathname.replace(/\/+$/, "");
  const isRead = m === "GET" || m === "HEAD";
  if (p.startsWith("/api/admin/team")) return isRead ? "platform.read" : "staff.manage";
  if (/^\/api\/admin\/merchants\/[^/]+\/credits$/.test(p)) return "finance.manage";
  if (/^\/api\/admin\/merchants\/[^/]+\/impersonate$/.test(p)) return "merchants.impersonate";
  if (/^\/api\/admin\/merchants\/[^/]+\/(export|revoke-sessions)$/.test(p)) return "platform.manage";
  if (p === "/api/admin/merchants/bulk") return "platform.manage";
  if (p === "/api/admin/merchants" && m === "POST") return "platform.manage";
  if (/^\/api\/admin\/merchants\/[^/]+\/(records\/|rate-limits)/.test(p)) return isRead ? "platform.read" : "platform.manage";
  if (p.startsWith("/api/admin/ledger") || p.startsWith("/api/admin/payments") || p.startsWith("/api/admin/refunds")) {
    return isRead ? "finance.read" : "finance.manage";
  }
  if (p.startsWith("/api/admin/plans")) return isRead ? "platform.read" : "finance.manage";
  if (
    p.startsWith("/api/admin/system") ||
    p.startsWith("/api/admin/database") ||
    p.startsWith("/api/admin/webhooks") ||
    p.startsWith("/api/admin/broadcasts") ||
    p.startsWith("/api/admin/scheduler") ||
    p.startsWith("/api/admin/rate-limits") ||
    p.startsWith("/api/admin/health")
  ) {
    return isRead ? "platform.read" : "platform.manage";
  }
  if (p === "/api/admin/impersonation/end") return "platform.read";
  return isRead ? "platform.read" : "merchants.moderate";
}

export const IMPERSONATION_SCOPES = ["read_only", "support_edit"] as const;
export type ImpersonationScope = (typeof IMPERSONATION_SCOPES)[number];
export const IMPERSONATION_PURPOSES = [
  "customer_support",
  "bug_investigation",
  "onboarding_assistance",
  "compliance_review",
] as const;
export type ImpersonationPurpose = (typeof IMPERSONATION_PURPOSES)[number];
export const IMPERSONATION_MAX_MINUTES = 30;

/** Paths an impersonating admin may never touch, whatever the method or scope. */
const IMPERSONATION_FORBIDDEN_ALWAYS: RegExp[] = [
  /^\/api\/admin(\/|$)/,
  /^\/api\/oauth(\/|$)/,
  /^\/api\/settings\/(account|billing|export)(\/|$)/,
  /^\/api\/payments\/subaccount$/,
  /payout|withdraw|password|mfa|api-key/i,
];
/** Financial and channel-security writes are refused even in a support_edit session. */
const IMPERSONATION_FORBIDDEN_WRITES: RegExp[] = [
  /^\/api\/payments(\/|$)/,
  /^\/api\/channels(?!\/reply$)(\/|$)/,
  /refund/i,
  /^\/api\/scheduler\/consent/,
];

export function impersonationDenialReason(
  method: string,
  pathname: string,
  scope: ImpersonationScope,
): string | null {
  if (IMPERSONATION_FORBIDDEN_ALWAYS.some((re) => re.test(pathname))) {
    return "Financial and security actions are not allowed during impersonation.";
  }
  const m = method.toUpperCase();
  const isRead = m === "GET" || m === "HEAD" || m === "OPTIONS";
  if (isRead) return null;
  if (IMPERSONATION_FORBIDDEN_WRITES.some((re) => re.test(pathname))) {
    return "Financial and security actions are not allowed during impersonation.";
  }
  if (scope === "read_only") return "This support session is read-only.";
  return null;
}
