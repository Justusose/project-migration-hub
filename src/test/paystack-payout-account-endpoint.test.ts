import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handleApiRequest } from "../server/api.server";
import { getMerchantPayoutState } from "../server/payout-accounts.server";
import { loadPublicStorefrontPayload } from "../server/storefront-public.server";
import {
  deleteAllTenantData,
  getTenantSettingsWorkspace,
  updateTenantSettingsWorkspace,
  upsertStorefront,
} from "../server/storefront-store.server";

const originalFetch = globalThis.fetch;
const originalServiceRoleKey = process.env["SUPABASE_SERVICE_ROLE_KEY"];
const originalPaystackKey = process.env["PAYSTACK_SECRET_KEY"];
const merchantPrefix = "payout_security_merchant";
const password = "correct-horse-password";

function merchantFor(testId: string): string {
  return `${merchantPrefix}_${testId}`;
}

function authUser(merchantId: string) {
  return Response.json({ id: merchantId, email: "merchant@example.com", aal: "aal2" });
}

function connectRequest(merchantId: string, overrides: Record<string, unknown> = {}) {
  return new Request("https://selliboo.com.ng/api/payments/subaccount", {
    method: "POST",
    headers: { Authorization: "Bearer merchant-token", "content-type": "application/json" },
    body: JSON.stringify({
      mode: "link",
      existingSubaccountCode: "ACCT_verified123",
      businessName: "Adanna Beauty Store",
      accountNumber: "0123456789",
      payoutSchedule: "daily",
      currentPassword: password,
      ...overrides,
    }),
  });
}

function installAuthAndStepUp(merchantId: string) {
  const providerCalls: string[] = [];
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input.toString();
    if (url.includes("/auth/v1/user")) return authUser(merchantId);
    if (url.includes("/auth/v1/token?grant_type=password")) {
      const body = JSON.parse(String(init?.body || "{}")) as { password?: string };
      if (body.password !== password) {
        return Response.json({ message: "Invalid login credentials" }, { status: 400 });
      }
      return Response.json({ user: { id: merchantId }, access_token: "step-up-token" });
    }
    providerCalls.push(url);
    if (url.includes("api.paystack.co/subaccount/")) {
      return Response.json({
        status: true,
        data: {
          active: true,
          subaccount_code: "ACCT_verified123",
          business_name: "Adanna Beauty Store",
          account_number: "0123456789",
          settlement_bank: "057",
          currency: "NGN",
        },
      });
    }
    throw new Error(`Unexpected request: ${url}`);
  }) as typeof fetch;
  return providerCalls;
}

beforeEach(async () => {
  delete process.env["SUPABASE_SERVICE_ROLE_KEY"];
  process.env["PAYSTACK_SECRET_KEY"] = "sk_test_payout";
});

afterEach(async () => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
  const testIds = [
    "failure",
    "mismatch",
    "password",
    "valid",
    "settings",
    "checkout",
    "create_alias",
    "create_live_bank",
    "create_wrong_bank",
    "banks_list",
  ];
  await Promise.all(testIds.map((id) => deleteAllTenantData(merchantFor(id))));
  if (originalServiceRoleKey === undefined) delete process.env["SUPABASE_SERVICE_ROLE_KEY"];
  else process.env["SUPABASE_SERVICE_ROLE_KEY"] = originalServiceRoleKey;
  if (originalPaystackKey === undefined) delete process.env["PAYSTACK_SECRET_KEY"];
  else process.env["PAYSTACK_SECRET_KEY"] = originalPaystackKey;
});

describe("merchant Paystack payout destination security", () => {
  it("does not save or activate a linked subaccount when Paystack lookup throws", async () => {
    const merchantId = merchantFor("failure");
    await updateTenantSettingsWorkspace(merchantId, (current) => ({
      ...current,
      payments: {
        ...current.payments,
        accountName: "Original Merchant",
        accountNumber: "9876543210",
      },
    }));
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = input.toString();
      if (url.includes("/auth/v1/user")) return authUser(merchantId);
      if (url.includes("/auth/v1/token?grant_type=password")) {
        return Response.json({ user: { id: merchantId }, access_token: "step-up-token" });
      }
      if (url.includes("api.paystack.co/subaccount/")) throw new Error("provider unavailable");
      throw new Error(`Unexpected request: ${url}`);
    }) as typeof fetch;

    const response = await handleApiRequest(connectRequest(merchantId));
    expect(response?.status).toBe(502);
    const settings = await getTenantSettingsWorkspace(merchantId);
    expect(settings.payments.subaccountCode).toBe("");
    expect(settings.payments.accountName).toBe("Original Merchant");
    expect(settings.payments.verificationStatus).toBe("unverified");
    expect(settings.payments.payoutHistory).toEqual([]);
    expect(settings.payments.payoutNotifications).toEqual([]);
  });

  it("rejects a Paystack account-number mismatch without changing the destination", async () => {
    const merchantId = merchantFor("mismatch");
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = input.toString();
      if (url.includes("/auth/v1/user")) return authUser(merchantId);
      if (url.includes("/auth/v1/token?grant_type=password")) {
        return Response.json({ user: { id: merchantId }, access_token: "step-up-token" });
      }
      if (url.includes("api.paystack.co/subaccount/")) {
        return Response.json({
          status: true,
          data: {
            active: true,
            subaccount_code: "ACCT_verified123",
            business_name: "Adanna Beauty Store",
            account_number: "9876543210",
            settlement_bank: "057",
            currency: "NGN",
          },
        });
      }
      throw new Error(`Unexpected request: ${url}`);
    }) as typeof fetch;

    const response = await handleApiRequest(connectRequest(merchantId));
    expect(response?.status).toBe(409);
    const settings = await getTenantSettingsWorkspace(merchantId);
    expect(settings.payments.subaccountCode).toBe("");
    expect(settings.payments.verificationStatus).toBe("unverified");
  });

  it("requires a valid merchant password before contacting Paystack", async () => {
    const merchantId = merchantFor("password");
    const providerCalls = installAuthAndStepUp(merchantId);
    const response = await handleApiRequest(
      connectRequest(merchantId, { currentPassword: "wrong-password" }),
    );
    expect(response?.status).toBe(401);
    expect(providerCalls).toEqual([]);
    expect((await getTenantSettingsWorkspace(merchantId)).payments.subaccountCode).toBe("");
  });

  it("activates only verified details and records history plus a security notification", async () => {
    const merchantId = merchantFor("valid");
    await upsertStorefront({
      slug: "payout-security-valid",
      userId: merchantId,
      businessName: "Adanna Beauty Store",
      businessType: "Beauty & Personal Care",
      headline: "Adanna Beauty Store",
      about: "Beauty products for every customer.",
      whatsappPhone: "08012345678",
      deliveryNote: "Nationwide delivery",
      published: true,
      products: [],
      sections: [],
    });
    const beforeVerification = await loadPublicStorefrontPayload("payout-security-valid");
    expect(beforeVerification?.paystackConfigured).toBe(false);

    installAuthAndStepUp(merchantId);
    const response = await handleApiRequest(connectRequest(merchantId));
    expect(response?.status).toBe(200);
    const body = (await response?.json()) as { verificationStatus?: string };
    expect(body.verificationStatus).toBe("verified");

    const settings = await getTenantSettingsWorkspace(merchantId);
    expect(settings.payments).toMatchObject({
      subaccountCode: "ACCT_verified123",
      accountNumber: "0123456789",
      accountName: "Adanna Beauty Store",
      bankName: "Zenith Bank",
      verificationStatus: "verified",
    });
    expect(settings.payments.payoutHistory).toHaveLength(1);
    expect(settings.payments.payoutHistory[0]).toMatchObject({
      action: "linked",
      newSubaccountCode: "ACCT_verified123",
      stepUpMethod: "password",
    });
    expect(settings.payments.payoutNotifications).toHaveLength(1);
    expect(settings.payments.payoutNotifications[0]?.body).toContain("ending 6789");
    expect((await getMerchantPayoutState(merchantId)).account?.status).toBe("verified");
    const afterVerification = await loadPublicStorefrontPayload("payout-security-valid");
    expect(afterVerification?.paystackConfigured).toBe(true);
  });

  it("prevents the general settings endpoint from replacing verified bank details", async () => {
    const merchantId = merchantFor("settings");
    installAuthAndStepUp(merchantId);
    const connected = await handleApiRequest(connectRequest(merchantId));
    expect(connected?.status).toBe(200);
    const verified = (await getTenantSettingsWorkspace(merchantId)).payments;

    const response = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/settings/section", {
        method: "PUT",
        headers: { Authorization: "Bearer merchant-token", "content-type": "application/json" },
        body: JSON.stringify({
          section: "payments",
          data: {
            ...verified,
            bankName: "Attacker Bank",
            accountNumber: "9999999999",
            accountName: "Attacker Account",
            subaccountCode: "ACCT_attacker",
            verificationStatus: "unverified",
            autoSendReceipt: false,
          },
        }),
      }),
    );
    expect(response?.status).toBe(200);
    const after = (await getTenantSettingsWorkspace(merchantId)).payments;
    expect(after.bankName).toBe("Zenith Bank");
    expect(after.accountNumber).toBe("0123456789");
    expect(after.accountName).toBe("Adanna Beauty Store");
    expect(after.subaccountCode).toBe("ACCT_verified123");
    expect(after.verificationStatus).toBe("verified");
    expect(after.autoSendReceipt).toBe(false);
  });

  it("blocks manual online payment links for a legacy unverified destination", async () => {
    const merchantId = merchantFor("checkout");
    await updateTenantSettingsWorkspace(merchantId, (current) => ({
      ...current,
      payments: {
        ...current.payments,
        subaccountCode: "ACCT_legacy_unverified",
        accountNumber: "0123456789",
        accountName: "Legacy Merchant",
        verificationStatus: "unverified",
      },
    }));
    const providerCalls = installAuthAndStepUp(merchantId);
    const response = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/payments/link", {
        method: "POST",
        headers: { Authorization: "Bearer merchant-token", "content-type": "application/json" },
        body: JSON.stringify({ key: "ord:missing" }),
      }),
    );
    expect(response?.status).toBe(409);
    const body = (await response?.json()) as { code?: string };
    expect(body.code).toBe("PAYOUT_ACCOUNT_UNVERIFIED");
    expect(providerCalls).toEqual([]);
  });

  it("activates a created subaccount when Paystack returns the official bank name instead of the bank code", async () => {
    const merchantId = merchantFor("create_alias");
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = input.toString();
      if (url.includes("/auth/v1/user")) return authUser(merchantId);
      if (url.includes("/auth/v1/token?grant_type=password")) {
        return Response.json({ user: { id: merchantId }, access_token: "step-up-token" });
      }
      if (url === "https://api.paystack.co/subaccount") {
        return Response.json({
          status: true,
          data: {
            active: true,
            subaccount_code: "ACCT_gtbcreate123",
            business_name: "Adanna Beauty Store",
            account_number: "0123456789",
            settlement_bank: "Guaranty Trust Bank",
            currency: "NGN",
          },
        });
      }
      throw new Error(`Unexpected request: ${url}`);
    }) as typeof fetch;

    const response = await handleApiRequest(
      connectRequest(merchantId, {
        mode: "create",
        existingSubaccountCode: "",
        bankCode: "058",
        bankName: "Guaranty Trust Bank (GTBank)",
      }),
    );
    expect(response?.status).toBe(200);
    const body = (await response?.json()) as { subaccountCode?: string; verificationStatus?: string };
    expect(body).toMatchObject({
      subaccountCode: "ACCT_gtbcreate123",
      verificationStatus: "verified",
    });
    expect((await getMerchantPayoutState(merchantId)).account?.status).toBe("verified");
  });

  it("matches a created subaccount bank name via Paystack's live bank directory when not in the local alias list", async () => {
    const merchantId = merchantFor("create_live_bank");
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = input.toString();
      if (url.includes("/auth/v1/user")) return authUser(merchantId);
      if (url.includes("/auth/v1/token?grant_type=password")) {
        return Response.json({ user: { id: merchantId }, access_token: "step-up-token" });
      }
      if (url === "https://api.paystack.co/subaccount") {
        return Response.json({
          status: true,
          data: {
            active: true,
            subaccount_code: "ACCT_livebank123",
            business_name: "Adanna Beauty Store",
            account_number: "0123456789",
            settlement_bank: "Lotus Bank",
            currency: "NGN",
          },
        });
      }
      if (url.startsWith("https://api.paystack.co/bank?")) {
        return Response.json({
          status: true,
          data: [{ name: "Lotus Bank", code: "303", active: true }],
        });
      }
      throw new Error(`Unexpected request: ${url}`);
    }) as typeof fetch;

    const response = await handleApiRequest(
      connectRequest(merchantId, {
        mode: "create",
        existingSubaccountCode: "",
        bankCode: "303",
        bankName: "Lotus Bank Limited",
      }),
    );
    expect(response?.status).toBe(200);
    expect((await getTenantSettingsWorkspace(merchantId)).payments.subaccountCode).toBe(
      "ACCT_livebank123",
    );
  });

  it("still rejects a created subaccount when Paystack returns a genuinely different bank", async () => {
    const merchantId = merchantFor("create_wrong_bank");
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = input.toString();
      if (url.includes("/auth/v1/user")) return authUser(merchantId);
      if (url.includes("/auth/v1/token?grant_type=password")) {
        return Response.json({ user: { id: merchantId }, access_token: "step-up-token" });
      }
      if (url === "https://api.paystack.co/subaccount") {
        return Response.json({
          status: true,
          data: {
            active: true,
            subaccount_code: "ACCT_wrongbank123",
            business_name: "Adanna Beauty Store",
            account_number: "0123456789",
            settlement_bank: "First Bank of Nigeria",
            currency: "NGN",
          },
        });
      }
      if (url.startsWith("https://api.paystack.co/bank?")) {
        return Response.json({
          status: true,
          data: [
            { name: "Guaranty Trust Bank", code: "058", active: true },
            { name: "First Bank of Nigeria", code: "011", active: true },
          ],
        });
      }
      throw new Error(`Unexpected request: ${url}`);
    }) as typeof fetch;

    const response = await handleApiRequest(
      connectRequest(merchantId, {
        mode: "create",
        existingSubaccountCode: "",
        bankCode: "058",
        bankName: "Guaranty Trust Bank (GTBank)",
      }),
    );
    expect(response?.status).toBe(409);
    expect((await getTenantSettingsWorkspace(merchantId)).payments.subaccountCode).toBe("");
  });

  it("fetches the full active Nigerian bank list sorted alphabetically and deduplicated", async () => {
    const merchantId = merchantFor("banks_list");
    const requestedUrls: string[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = input.toString();
      if (url.includes("/auth/v1/user")) return authUser(merchantId);
      requestedUrls.push(url);
      if (url.startsWith("https://api.paystack.co/bank?")) {
        return Response.json({
          status: true,
          data: [
            { name: "Zenith Bank", code: "057", active: true },
            { name: "Access Bank", code: "044", active: true },
            { name: "Access Bank", code: "044", active: true },
            { name: "Inactive Bank", code: "999", active: false },
          ],
        });
      }
      throw new Error(`Unexpected request: ${url}`);
    }) as typeof fetch;

    const response = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/payments/banks", {
        headers: { Authorization: "Bearer merchant-token" },
      }),
    );
    expect(response?.status).toBe(200);
    expect(requestedUrls[0]).toContain("perPage=500");
    expect(requestedUrls[0]).toContain("country=nigeria");
    const body = (await response?.json()) as {
      source: string;
      banks: Array<{ name: string; code: string }>;
    };
    expect(body.source).toBe("paystack");
    expect(body.banks).toEqual([
      { name: "Access Bank", code: "044" },
      { name: "Zenith Bank", code: "057" },
    ]);
  });
});
