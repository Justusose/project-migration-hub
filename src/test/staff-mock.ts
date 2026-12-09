/** In-memory stand-in for the platform staff directory, for API tests. */
import type { StaffRole, StaffStatus } from "../lib/admin-permissions";
import type * as StaffModule from "../server/platform-staff.server";

export const staffDirectory = new Map<string, { role: StaffRole; status: StaffStatus; email?: string }>();
/** Bearer tokens whose session counts as MFA-verified (aal2). */
export const aal2Tokens = new Set<string>();
export const staffLookupState = { fail: false };

export function resetStaffMock(): void {
  staffDirectory.clear();
  aal2Tokens.clear();
  staffLookupState.fail = false;
}

export function grantStaff(userId: string, role: StaffRole, token?: string): void {
  staffDirectory.set(userId, { role, status: "active" });
  if (token) aal2Tokens.add(token);
}

export function mockedStaffModule(actual: typeof StaffModule): typeof StaffModule {
  const record = (userId: string) => {
    if (staffLookupState.fail) throw new actual.AdminAuthorizationUnavailableError();
    const s = staffDirectory.get(userId);
    if (!s) return null;
    return {
      userId,
      email: s.email ?? "",
      role: s.role,
      status: s.status,
      grantedBy: null,
      reason: "",
      emergencyExpiresAt: null,
      suspendedAt: null,
      revokedAt: null,
      createdAt: "",
      updatedAt: "",
    };
  };
  return {
    ...actual,
    getStaffRecord: async (userId: string) => record(userId),
    getActiveStaffRecord: async (userId: string) => {
      const r = record(userId);
      return r && r.status === "active" ? r : null;
    },
    readTokenAssurance: (request: Request) => {
      const token = (request.headers.get("authorization") ?? "").replace(/^bearer\s+/i, "").trim();
      return { aal: aal2Tokens.has(token) ? "aal2" : "aal1", sessionId: null };
    },
  };
}
