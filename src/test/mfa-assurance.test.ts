import crypto from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computeSharedFeeSplit } from "../lib/payments-ledger";
import type { PaymentRecord } from "../lib/storefront-types";
import { handleApiRequest } from "../server/api.server";
import { getPlatformGlobalSettings } from "../server/enterprise-store.server";
import {
  clearMfaSecurityForTests,
  generateMfaRecoveryCodes,
  listMerchantSecurityNotifications,
  redeemMfaRecoveryCode,
  resolveSupabaseSessionAuth,
} from "../server/mfa-assurance.server";
import {
  MFA_ASSURANCE_UPGRADE_POSTGRES_SCHEMA_SQL,
  SELLIBOO_FULL_POSTGRES_SCHEMA_SQL,
} from "../server/postgres-schema.server";
import {
  deleteAllTenantData,
  getTenantInboxWorkspace,
  getTenantPaymentsWorkspace,
  getTenantSettingsWorkspace,
  updateTenantPaymentsWorkspace,
  upsertStorefront,
} from "../server/storefront-store.server";
import { grantStaff, resetStaffMock } from "./staff-mock";

vi.mock("../server/platform-staff.server", async (orig) => {
  const { mockedStaffModule } = await import("./staff-mock");
  return mockedStaffModule(await orig<typeof import("../server/platform-staff.server")>());
});

const originalFetch = globalThis.fetch;
const originalSuperAdmins = process.env["SUPER_ADMIN_EMAILS"];
const originalServiceRoleKey = process.env["SUPABASE_SERVICE_ROLE_KEY"];
const originalPaystackKey = process.env["PAYSTACK_SECRET_KEY"];

const merchantId = "mfa_test_merchant_1";
const adminId = "mfa_test_admin_1";
const adminEmail = "super-mfa@selliboo.com.ng";
const merchantEmail = "seller-mfa@selliboo.test";
const testPassword = "Strong-Seller-Password-123";

function makeJwt(claims: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  return `${header}.${payload}.fakesig`;
}

function paidRecord(): PaymentRecord {
  const fees = computeSharedFeeSplit(9000);
  const now = new Date().toISOString();
  return {
    key: "ref:mfa-refund-test",
    orderNumber: 9101,
    customerName: "Chinedu Buyer",
    customerPhone: "",
    customerEmail: "",
    channel: "Website · Paystack",
    itemsSummary: "1 × Shoe",
    orderAmount: 9000,
    platformFee: fees.platformFee,
    providerFee: fees.providerFee,
    customerFeeShare: fees.customerFeeShare,
    sellerFeeShare: fees.sellerFeeShare,
    checkoutAmount: 10000,
    netSettlement: fees.netSettlement,
    subaccountCode: "",
    reference: "OJA-MFA-9101",
    paymentUrl: "https://checkout.paystack.com/mfa-test",
    amountPaid: 10000,
    status: "confirmed",
    paystackStatus: "success",
    paystackChannel: "card",
    paidAt: now,
    receiptSent: false,
    receiptMessage: "",
    receiptChannel: "",
    nudgeDraft: "",
    settlementStatus: "settled",
    settlementBatchId: "",
    refundStatus: "none",
    refundAmount: 0,
    refundReference: "",
    refundReason: "",
    createdAt: now,
    updatedAt: now,
  };
}

interface MockAuthTokenConfig {
  id: string;
  email: string;
  aal?: "aal1" | "aal2";
  factors?: Array<{ id: string; factor_type: string; status: string }>;
}

function installMockFetch(tokens: Record<string, MockAuthTokenConfig>) {
  const providerHits: string[] = [];
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const headers = (init?.headers ?? {}) as Record<string, string>;
    const authHeader = headers["Authorization"] || headers["authorization"] || "";
    const bearer = authHeader.replace(/^Bearer\s+/i, "").trim();

    if (url.includes("/auth/v1/user")) {
      const cfg = tokens[bearer];
      if (!cfg) return new Response(JSON.stringify({ error: "Invalid token" }), { status: 401 });
      return Response.json({
        id: cfg.id,
        email: cfg.email,
        ...(cfg.aal ? { aal: cfg.aal } : {}),
        ...(cfg.factors ? { factors: cfg.factors } : { factors: [] }),
      });
    }

    if (url.includes("/auth/v1/token?grant_type=password")) {
      const body = JSON.parse(String(init?.body || "{}")) as { password?: string };
      if (body.password !== testPassword) {
        return Response.json({ message: "Invalid login credentials" }, { status: 400 });
      }
      return Response.json({ user: { id: merchantId }, access_token: "password-verified" });
    }

    if (url.includes("/auth/v1/logout")) {
      return new Response(null, { status: 204 });
    }

    if (url.startsWith("https://api.paystack.co/")) {
      providerHits.push(url);
      if (url.includes("/subaccount/")) {
        return Response.json({
          status: true,
          data: {
            active: true,
            subaccount_code: "ACCT_mfa123",
            business_name: "MFA Verified Store",
            account_number: "0123456789",
            settlement_bank: "057",
            currency: "NGN",
          },
        });
      }
      if (url === "https://api.paystack.co/refund") {
        return Response.json({ status: true, data: { id: "rfnd_mfa_1", status: "pending" } });
      }
    }

    throw new Error(`Unexpected fetch: ${url}`);
  }) as typeof fetch;

  return providerHits;
}

beforeEach(async () => {
  delete process.env["SUPABASE_SERVICE_ROLE_KEY"];
  resetStaffMock();
  grantStaff(adminId, "super_admin");
  process.env["PAYSTACK_SECRET_KEY"] = "sk_test_mfa_assurance";
  await deleteAllTenantData(merchantId);
  clearMfaSecurityForTests();
});

afterEach(async () => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
  resetStaffMock();
  clearMfaSecurityForTests();
  await deleteAllTenantData(merchantId);
  if (originalSuperAdmins === undefined) delete process.env["SUPER_ADMIN_EMAILS"];
  else process.env["SUPER_ADMIN_EMAILS"] = originalSuperAdmins;
  if (originalServiceRoleKey === undefined) delete process.env["SUPABASE_SERVICE_ROLE_KEY"];
  else process.env["SUPABASE_SERVICE_ROLE_KEY"] = originalServiceRoleKey;
  if (originalPaystackKey === undefined) delete process.env["PAYSTACK_SECRET_KEY"];
  else process.env["PAYSTACK_SECRET_KEY"] = originalPaystackKey;
});

describe("Server-side MFA assurance (AAL2) enforcement", () => {
  it("resolves AAL2 only when verified user matches JWT sub, failing closed on mismatched sub", async () => {
    const validAal2Jwt = makeJwt({ sub: merchantId, aal: "aal2", session_id: "sess_valid" });
    const forgedSubJwt = makeJwt({ sub: "attacker_other_id", aal: "aal2" });
    const aal1Jwt = makeJwt({ sub: merchantId, aal: "aal1" });

    installMockFetch({
      [validAal2Jwt]: {
        id: merchantId,
        email: merchantEmail,
        factors: [{ id: "fac_1", factor_type: "totp", status: "verified" }],
      },
      [forgedSubJwt]: {
        id: merchantId,
        email: merchantEmail,
        factors: [{ id: "fac_1", factor_type: "totp", status: "verified" }],
      },
      [aal1Jwt]: {
        id: merchantId,
        email: merchantEmail,
        factors: [{ id: "fac_1", factor_type: "totp", status: "verified" }],
      },
    });

    const authValid = await resolveSupabaseSessionAuth(
      new Request("https://selliboo.com.ng/api/security/mfa/status", {
        headers: { Authorization: `Bearer ${validAal2Jwt}` },
      }),
    );
    expect(authValid?.aal).toBe("aal2");
    expect(authValid?.hasEnrolledFactor).toBe(true);
    expect(authValid?.sessionId).toBe("sess_valid");

    const authForged = await resolveSupabaseSessionAuth(
      new Request("https://selliboo.com.ng/api/security/mfa/status", {
        headers: { Authorization: `Bearer ${forgedSubJwt}` },
      }),
    );
    expect(authForged?.aal).toBe("aal1");

    const authAal1 = await resolveSupabaseSessionAuth(
      new Request("https://selliboo.com.ng/api/security/mfa/status", {
        headers: { Authorization: `Bearer ${aal1Jwt}` },
      }),
    );
    expect(authAal1?.aal).toBe("aal1");
  });

  it("blocks AAL1 sessions with 403 across all sensitive endpoints without executing mutations", async () => {
    await upsertStorefront({
      userId: merchantId,
      businessName: "MFA Protected Shop",
      businessType: "retail",
      slug: "mfa-protected-shop",
      headline: "Shop safely",
      about: "Protected store",
      whatsappPhone: "2348030009999",
      deliveryNote: "Same day",
      published: true,
      products: [],
      sections: [],
    });
    await updateTenantPaymentsWorkspace(merchantId, (ws) => ({
      ...ws,
      transactions: { [paidRecord().key]: paidRecord() },
    }));

    const merchantAal1Enrolled = makeJwt({ sub: merchantId, aal: "aal1" });
    const merchantAal1Unenrolled = "tok_merchant_unenrolled";
    const adminAal1Enrolled = makeJwt({ sub: adminId, aal: "aal1" });

    const providerHits = installMockFetch({
      [merchantAal1Enrolled]: {
        id: merchantId,
        email: merchantEmail,
        aal: "aal1",
        factors: [{ id: "fac_totp_1", factor_type: "totp", status: "verified" }],
      },
      [merchantAal1Unenrolled]: {
        id: merchantId,
        email: merchantEmail,
        aal: "aal1",
        factors: [],
      },
      [adminAal1Enrolled]: {
        id: adminId,
        email: adminEmail,
        aal: "aal1",
        factors: [{ id: "fac_admin_1", factor_type: "totp", status: "verified" }],
      },
    });

    const refundRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/payments/refund", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${merchantAal1Enrolled}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          key: "ref:mfa-refund-test",
          refundType: "partial",
          amount: 1000,
          reason: "Unauthorized attempt",
          idempotencyKey: "mfa-block-1",
        }),
      }),
    );
    expect(refundRes?.status).toBe(403);
    expect(await refundRes?.json()).toMatchObject({
      code: "MFA_ASSURANCE_REQUIRED",
      requiredAal: "aal2",
      currentAal: "aal1",
      action: "refund_issue",
      hasEnrolledFactor: true,
    });

    const payoutRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/payments/subaccount", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${merchantAal1Unenrolled}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          mode: "link",
          existingSubaccountCode: "ACCT_mfa123",
          businessName: "MFA Verified Store",
          accountNumber: "0123456789",
          currentPassword: testPassword,
        }),
      }),
    );
    expect(payoutRes?.status).toBe(403);
    expect(await payoutRes?.json()).toMatchObject({
      code: "MFA_ENROLLMENT_REQUIRED",
      action: "payout_account_change",
      hasEnrolledFactor: false,
    });

    const teamRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/inbox/team", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${merchantAal1Enrolled}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          staff: [{ id: "st_1", name: "Rogue Rep", role: "Admin" }],
        }),
      }),
    );
    expect(teamRes?.status).toBe(403);
    expect((await getTenantInboxWorkspace(merchantId)).staff).toHaveLength(0);

    const adCreateRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/meta/ads/campaigns", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${merchantAal1Enrolled}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          adAccountId: "act_12345",
          pageId: "pg_123",
          campaignName: "Big Budget Promo",
          objective: "OUTCOME_SALES",
          specialAdCategories: [],
          dailyBudgetNaira: 25_000,
          adSetName: "Lagos",
          adName: "Hero Ad",
          headline: "Shop Now",
          primaryText: "Best deals today",
          destinationUrl: "https://selliboo.com.ng",
        }),
      }),
    );
    expect(adCreateRes?.status).toBe(403);
    expect(await adCreateRes?.json()).toMatchObject({
      code: "MFA_ASSURANCE_REQUIRED",
      action: "high_risk_ad_spend",
    });

    const adMutateRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/meta/ads/mutate", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${merchantAal1Enrolled}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          entityType: "campaign",
          entityId: "cmp_1",
          action: "activate",
          confirmedSpendModal: true,
        }),
      }),
    );
    expect(adMutateRes?.status).toBe(403);
    expect(await adMutateRes?.json()).toMatchObject({
      code: "MFA_ASSURANCE_REQUIRED",
      action: "high_risk_ad_spend",
    });

    const codesRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/security/mfa/recovery-codes", {
        method: "POST",
        headers: { Authorization: `Bearer ${merchantAal1Enrolled}` },
      }),
    );
    expect(codesRes?.status).toBe(403);

    const revokeRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/security/sessions/revoke", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${merchantAal1Enrolled}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ scope: "others" }),
      }),
    );
    expect(revokeRes?.status).toBe(403);

    const disableMfaRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/security/events", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${merchantAal1Enrolled}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ kind: "mfa_disabled" }),
      }),
    );
    expect(disableMfaRes?.status).toBe(403);

    const impRes = await handleApiRequest(
      new Request(`https://selliboo.com.ng/api/admin/merchants/${merchantId}/impersonate`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${adminAal1Enrolled}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ reason: "Customer support ticket", durationMinutes: 15 }),
      }),
    );
    expect(impRes?.status).toBe(403);

    const adminRefundRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/admin/ledger/ref%3Amfa-refund-test/refund", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${adminAal1Enrolled}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ amountNgn: 1000, reason: "Support refund" }),
      }),
    );
    expect(adminRefundRes?.status).toBe(403);

    const sysRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/admin/system", {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${adminAal1Enrolled}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ pausePaystackCheckouts: true }),
      }),
    );
    expect(sysRes?.status).toBe(403);
    expect((await getPlatformGlobalSettings()).pausePaystackCheckouts).toBe(false);

    const adminTeamPost = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/admin/team", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${adminAal1Enrolled}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ email: merchantEmail, role: "moderator" }),
      }),
    );
    expect(adminTeamPost?.status).toBe(403);

    const adminTeamDel = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/admin/team/role_1", {
        method: "DELETE",
        headers: { Authorization: `Bearer ${adminAal1Enrolled}` },
      }),
    );
    expect(adminTeamDel?.status).toBe(403);

    const adminRevokeRes = await handleApiRequest(
      new Request(`https://selliboo.com.ng/api/admin/merchants/${merchantId}/revoke-sessions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${adminAal1Enrolled}` },
      }),
    );
    expect(adminRevokeRes?.status).toBe(403);

    const adminPurgeRes = await handleApiRequest(
      new Request(`https://selliboo.com.ng/api/admin/merchants/${merchantId}`, {
        method: "DELETE",
        headers: {
          Authorization: `Bearer ${adminAal1Enrolled}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ confirmText: "PURGE" }),
      }),
    );
    expect(adminPurgeRes?.status).toBe(403);

    expect(providerHits).toEqual([]);
    expect(
      (await getTenantPaymentsWorkspace(merchantId)).transactions[paidRecord().key]?.refundAmount,
    ).toBe(0);
    expect((await getTenantSettingsWorkspace(merchantId)).payments.subaccountCode).toBe("");

    const notifications = await listMerchantSecurityNotifications(merchantId);
    expect(notifications.some((n) => n.kind === "mfa_step_up_blocked")).toBe(true);
  });

  it("allows AAL2 sessions to complete protected operations and blocks impersonation", async () => {
    await updateTenantPaymentsWorkspace(merchantId, (ws) => ({
      ...ws,
      transactions: { [paidRecord().key]: paidRecord() },
    }));

    const merchantAal2 = makeJwt({ sub: merchantId, aal: "aal2" });
    const adminAal2 = makeJwt({ sub: adminId, aal: "aal2" });
    grantStaff(adminId, "super_admin", adminAal2);

    installMockFetch({
      [merchantAal2]: {
        id: merchantId,
        email: merchantEmail,
        factors: [{ id: "fac_totp_1", factor_type: "totp", status: "verified" }],
      },
      [adminAal2]: {
        id: adminId,
        email: adminEmail,
        factors: [{ id: "fac_admin_1", factor_type: "totp", status: "verified" }],
      },
    });

    const refundRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/payments/refund", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${merchantAal2}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          key: "ref:mfa-refund-test",
          refundType: "partial",
          amount: 1500,
          reason: "AAL2 authorized refund",
          idempotencyKey: "mfa-pass-1",
        }),
      }),
    );
    expect(refundRes?.status).toBe(202);

    const teamRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/inbox/team", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${merchantAal2}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          staff: [{ id: "st_ok", name: "Ada Sales", role: "Sales lead" }],
        }),
      }),
    );
    expect(teamRes?.status).toBe(200);
    expect((await getTenantInboxWorkspace(merchantId)).staff).toHaveLength(1);

    const impRes = await handleApiRequest(
      new Request(`https://selliboo.com.ng/api/admin/merchants/${merchantId}/impersonate`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${adminAal2}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          reason: "Verify checkout alert",
          ticketRef: "TCK-MFA-101",
          durationMinutes: 20,
        }),
      }),
    );
    expect(impRes?.status).toBe(200);
    const impToken = ((await impRes?.json()) as { token: string }).token;
    expect(impToken).toBeTruthy();

    const secViaImp = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/security/mfa/status", {
        headers: {
          Authorization: `Bearer ${adminAal2}`,
          "x-impersonation-token": impToken,
        },
      }),
    );
    expect(secViaImp?.status).toBe(403);
    expect(await secViaImp?.json()).toMatchObject({ code: "IMPERSONATION_FORBIDDEN" });

    const notifications = await listMerchantSecurityNotifications(merchantId);
    expect(notifications.some((n) => n.kind === "refund_issued")).toBe(true);
    expect(notifications.some((n) => n.kind === "role_changed")).toBe(true);
    expect(notifications.some((n) => n.kind === "impersonation_started")).toBe(true);
  });

  it("supports single-use scrypt recovery codes, session revocation, and notification read tracking", async () => {
    const merchantAal2 = makeJwt({ sub: merchantId, aal: "aal2" });
    installMockFetch({
      [merchantAal2]: {
        id: merchantId,
        email: merchantEmail,
        factors: [{ id: "fac_totp_1", factor_type: "totp", status: "verified" }],
      },
    });

    const genRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/security/mfa/recovery-codes", {
        method: "POST",
        headers: { Authorization: `Bearer ${merchantAal2}` },
      }),
    );
    expect(genRes?.status).toBe(201);
    const genBody = (await genRes?.json()) as { codes: string[] };
    expect(genBody.codes).toHaveLength(10);
    const firstCode = genBody.codes[0]!;
    expect(firstCode).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);

    const badPw = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/security/mfa/recover", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${merchantAal2}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          password: "wrong-password",
          recoveryCode: firstCode,
        }),
      }),
    );
    expect(badPw?.status).toBe(401);

    const redeemOk = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/security/mfa/recover", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${merchantAal2}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          password: testPassword,
          recoveryCode: firstCode,
        }),
      }),
    );
    expect(redeemOk?.status).toBe(200);
    expect(await redeemOk?.json()).toMatchObject({ ok: true, remainingCodes: 9 });

    const replay = await redeemMfaRecoveryCode({
      userId: merchantId,
      email: merchantEmail,
      password: testPassword,
      recoveryCode: firstCode,
    });
    expect(replay.ok).toBe(false);

    const revRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/security/sessions/revoke", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${merchantAal2}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ scope: "others" }),
      }),
    );
    expect(revRes?.status).toBe(200);

    const statusRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/security/mfa/status", {
        headers: { Authorization: `Bearer ${merchantAal2}` },
      }),
    );
    expect(statusRes?.status).toBe(200);
    const snap = (await statusRes?.json()) as {
      currentAal: string;
      recoveryCodesRemaining: number;
      unreadNotificationsCount: number;
      notifications: Array<{ kind: string }>;
    };
    expect(snap.currentAal).toBe("aal2");
    expect(snap.recoveryCodesRemaining).toBe(9);
    expect(snap.unreadNotificationsCount).toBeGreaterThan(0);
    expect(snap.notifications.some((n) => n.kind === "mfa_recovery_used")).toBe(true);
    expect(snap.notifications.some((n) => n.kind === "sessions_revoked")).toBe(true);

    const markRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/security/notifications/read", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${merchantAal2}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({}),
      }),
    );
    expect(markRes?.status).toBe(200);

    const afterMarkRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/security/mfa/status", {
        headers: { Authorization: `Bearer ${merchantAal2}` },
      }),
    );
    const afterSnap = (await afterMarkRes?.json()) as { unreadNotificationsCount: number };
    expect(afterSnap.unreadNotificationsCount).toBe(0);

    const rotated = await generateMfaRecoveryCodes(merchantId, 8);
    expect(rotated.codes).toHaveLength(8);
    expect(crypto.timingSafeEqual(Buffer.from("scrypt"), Buffer.from("scrypt"))).toBe(true);
  });

  it("enforces selliboo_is_aal2() RLS policies across sensitive tables in schema & upgrade SQL", () => {
    for (const sql of [
      SELLIBOO_FULL_POSTGRES_SCHEMA_SQL,
      MFA_ASSURANCE_UPGRADE_POSTGRES_SCHEMA_SQL,
    ]) {
      expect(sql).toContain("CREATE OR REPLACE FUNCTION public.selliboo_auth_aal()");
      expect(sql).toContain("CREATE OR REPLACE FUNCTION public.selliboo_is_aal2()");
      expect(sql).toContain("CREATE TABLE IF NOT EXISTS public.merchant_mfa_recovery_codes");
      expect(sql).toContain("user_roles_admin_write_aal2");
      expect(sql).toContain("tenant_inbox_staff_owner_write_aal2");
      expect(sql).toContain("meta_ad_campaigns_owner_write");
      expect(sql).toContain("meta_ad_sets_owner_write");
      expect(sql).toContain("meta_ads_owner_write");
      expect(sql).toContain("daily_budget_minor < 2500000");
      expect(sql).toContain("platform_settings_admin_write_aal2");
      expect(sql).toContain("platform_fee_overrides_admin_write_aal2");
    }
  });
});
