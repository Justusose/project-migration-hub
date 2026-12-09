import { describe, expect, it } from "vitest";
import {
  hasPermission,
  impersonationDenialReason,
  isStaffRecordActive,
  requiredPermissionFor,
} from "../lib/admin-permissions";

describe("staff permissions", () => {
  it("only Super Admins manage staff", () => {
    expect(hasPermission("super_admin", "staff.manage")).toBe(true);
    for (const r of ["support", "moderator", "finance"] as const) {
      expect(hasPermission(r, "staff.manage")).toBe(false);
    }
  });
  it("finance admins handle refunds and credits but cannot impersonate", () => {
    expect(hasPermission("finance", "finance.manage")).toBe(true);
    expect(hasPermission("finance", "merchants.impersonate")).toBe(false);
  });
  it("support can impersonate, moderators cannot; neither handles money", () => {
    expect(hasPermission("support", "merchants.impersonate")).toBe(true);
    expect(hasPermission("moderator", "merchants.impersonate")).toBe(false);
    expect(hasPermission("support", "finance.manage")).toBe(false);
    expect(hasPermission("moderator", "finance.read")).toBe(false);
  });
  it("no role means no permission", () => {
    expect(hasPermission(null, "platform.read")).toBe(false);
  });
  it("maps admin endpoints to permissions", () => {
    expect(requiredPermissionFor("POST", "/api/admin/team/invites")).toBe("staff.manage");
    expect(requiredPermissionFor("PATCH", "/api/admin/team/abc")).toBe("staff.manage");
    expect(requiredPermissionFor("POST", "/api/admin/ledger/x/refund")).toBe("finance.manage");
    expect(requiredPermissionFor("POST", "/api/admin/merchants/u1/credits")).toBe("finance.manage");
    expect(requiredPermissionFor("POST", "/api/admin/merchants/u1/impersonate")).toBe("merchants.impersonate");
    expect(requiredPermissionFor("PUT", "/api/admin/system")).toBe("platform.manage");
    expect(requiredPermissionFor("GET", "/api/admin/overview")).toBe("platform.read");
  });
  it("suspended, revoked and expired emergency records grant nothing", () => {
    const now = Date.parse("2026-12-09T12:00:00Z");
    expect(isStaffRecordActive({ role: "super_admin", status: "suspended", emergencyExpiresAt: null }, now)).toBe(false);
    expect(isStaffRecordActive({ role: "super_admin", status: "revoked", emergencyExpiresAt: null }, now)).toBe(false);
    expect(isStaffRecordActive({ role: "super_admin", status: "active", emergencyExpiresAt: "2026-12-09T11:59:00Z" }, now)).toBe(false);
    expect(isStaffRecordActive({ role: "super_admin", status: "active", emergencyExpiresAt: "2026-12-09T13:00:00Z" }, now)).toBe(true);
    expect(isStaffRecordActive(null, now)).toBe(false);
  });
});

describe("impersonation limits", () => {
  it("blocks financial and security actions in every scope", () => {
    for (const scope of ["read_only", "support_edit"] as const) {
      expect(impersonationDenialReason("POST", "/api/payments/refund", scope)).not.toBeNull();
      expect(impersonationDenialReason("POST", "/api/payments/subaccount", scope)).not.toBeNull();
      expect(impersonationDenialReason("GET", "/api/payments/subaccount", scope)).not.toBeNull();
      expect(impersonationDenialReason("POST", "/api/settings/billing/checkout", scope)).not.toBeNull();
      expect(impersonationDenialReason("POST", "/api/settings/account/delete", scope)).not.toBeNull();
      expect(impersonationDenialReason("GET", "/api/oauth/meta/start", scope)).not.toBeNull();
      expect(impersonationDenialReason("DELETE", "/api/channels/tiktok", scope)).not.toBeNull();
    }
  });
  it("read-only sessions cannot write; support_edit can make non-financial edits", () => {
    expect(impersonationDenialReason("PUT", "/api/settings/section", "read_only")).not.toBeNull();
    expect(impersonationDenialReason("PUT", "/api/settings/section", "support_edit")).toBeNull();
    expect(impersonationDenialReason("GET", "/api/payments/workspace", "read_only")).toBeNull();
  });
});
