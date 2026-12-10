import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  OrderPipelineRecordSchema,
  PaymentRecordSchema,
  StorefrontTrustConfigSchema,
} from "../lib/storefront-types";
import { handleApiRequest } from "../server/api.server";
import { loadPublicStorefrontPayload } from "../server/storefront-public.server";
import {
  deleteAllTenantData,
  getTenantChannels,
  getTenantPaymentsWorkspace,
  getTenantSettingsWorkspace,
  updateTenantOrdersWorkspace,
  updateTenantPaymentsWorkspace,
  updateTenantSettingsWorkspace,
  upsertStorefront,
  upsertTenantChannels,
} from "../server/storefront-store.server";
import { grantStaff, resetStaffMock, staffDirectory, staffLookupState } from "./staff-mock";

vi.mock("../server/platform-staff.server", async (orig) =>
  (await import("./staff-mock")).mockedStaffModule(await orig()),
);

const originalFetch = globalThis.fetch;
const originalServiceRoleKey = process.env["SUPABASE_SERVICE_ROLE_KEY"];

beforeEach(() => {
  delete process.env["SUPABASE_SERVICE_ROLE_KEY"];
});

afterEach(async () => {
  globalThis.fetch = originalFetch;
  resetStaffMock();
  if (originalServiceRoleKey === undefined) delete process.env["SUPABASE_SERVICE_ROLE_KEY"];
  else process.env["SUPABASE_SERVICE_ROLE_KEY"] = originalServiceRoleKey;
  vi.restoreAllMocks();
});

function mockAuthFetch(
  users: Record<string, { id: string; email: string; isMod?: boolean; aal?: "aal1" | "aal2" }>,
) {
  globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const authHeader =
      init?.headers && !Array.isArray(init.headers)
        ? (init.headers as Record<string, string>)["Authorization"] ||
          (init.headers as Record<string, string>)["authorization"] ||
          ""
        : "";
    const token = authHeader.replace(/^Bearer\s+/i, "").trim();

    if (url.includes("/auth/v1/user")) {
      const matched = users[token];
      if (!matched) {
        return new Response(JSON.stringify({ error: "Invalid token" }), { status: 401 });
      }
      return new Response(
        JSON.stringify({ id: matched.id, email: matched.email, aal: matched.aal ?? "aal2" }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      );
    }

    if (url.includes("/rest/v1/rpc/has_role")) {
      const bodyStr = typeof init?.body === "string" ? init.body : "{}";
      const body = JSON.parse(bodyStr) as { _user_id?: string; _role?: string };
      const matched = Object.values(users).find((u) => u.id === body._user_id);
      const isMod = Boolean(matched?.isMod && body._role === "moderator");
      return new Response(JSON.stringify(isMod), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    if (url.includes("/rest/v1/")) {
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    throw new Error(`Unexpected fetch: ${url}`);
  }) as typeof globalThis.fetch;
}

describe("Super Admin API, RBAC, Paystack ledger & suspension enforcement", () => {
  it("enforces authentication, non-admin 403, and Moderator vs Super Admin RBAC", async () => {
    const merchantId = "adm_test_merchant_1";
    const modId = "adm_test_mod_2";
    const superId = "adm_test_super_3";

    grantStaff(superId, "super_admin", "tok_super");
    grantStaff(modId, "moderator", "tok_mod");

    mockAuthFetch({
      tok_merchant: { id: merchantId, email: "seller@shop.ng" },
      tok_mod: { id: modId, email: "mod@selliboo.com.ng", isMod: true },
      tok_super: { id: superId, email: "boss@selliboo.com.ng" },
    });

    // Seed merchant storefront, order, channel & Paystack ledger items
    await upsertStorefront({
      userId: merchantId,
      businessName: "Adunni Glow",
      businessType: "beauty",
      slug: "adunni-glow-admin-test",
      headline: "Natural skincare",
      about: "Lagos skincare",
      whatsappPhone: "2348030002222",
      deliveryNote: "Same day",
      published: true,
      products: [
        { id: "prod_1", name: "Shea Butter", price: 5000, description: "", visible: true },
      ],
      sections: [],
    });

    await updateTenantOrdersWorkspace(merchantId, (cur) => ({
      ...cur,
      records: {
        ord_test_1: OrderPipelineRecordSchema.parse({
          key: "ord_test_1",
          orderId: "ord_test_1",
          orderNumber: 401,
          customerName: "Adaobi",
          customerPhone: "2348031112222",
          channel: "WhatsApp",
          items: [{ id: "li_1", name: "Shea Butter", size: "", qty: 1, unitPrice: 5000 }],
          deliveryMethod: "delivery",
          deliveryFee: 1500,
          discount: 0,
          subtotal: 5000,
          total: 6500,
          autoStage: "enquiry",
          timeline: [],
          createdAt: "2026-12-01T10:00:00.000Z",
          updatedAt: "2026-12-01T10:00:00.000Z",
        }),
      },
    }));

    await updateTenantSettingsWorkspace(merchantId, (cur) => ({
      ...cur,
      billing: {
        ...cur.billing,
        invoices: [
          {
            id: "inv_test_1",
            date: "2026-12-01T09:00:00.000Z",
            description: "selliboo Growth plan (Monthly)",
            amount: 15000,
            status: "paid",
            reference: "OJA-BIL-TEST1",
            kind: "plan",
            planId: "growth",
            creditsAdded: 3500,
          },
        ],
      },
    }));

    await updateTenantPaymentsWorkspace(merchantId, (cur) => ({
      ...cur,
      transactions: {
        pay_1: PaymentRecordSchema.parse({
          key: "pay_1",
          orderId: "ord_test_1",
          orderNumber: 401,
          customerName: "Adaobi",
          orderAmount: 6500,
          platformFee: 130,
          checkoutAmount: 6500,
          netSettlement: 6370,
          amountPaid: 6500,
          reference: "OJA-ORD-401",
          status: "confirmed",
          settlementStatus: "settled",
          createdAt: "2026-12-01T10:05:00.000Z",
          updatedAt: "2026-12-01T10:05:00.000Z",
        }),
      },
    }));

    await upsertTenantChannels(merchantId, (cur) => ({
      ...cur,
      instagram: {
        connected: true,
        connectionMode: "easy",
        accountId: "ig_acc_1",
        handle: "@adunniglow",
        updatedAt: "2026-12-01T10:00:00.000Z",
      },
    }));

    // 1. Unauthenticated -> 401
    const unauth = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/admin/overview"),
    );
    expect(unauth?.status).toBe(401);

    // 2. Merchant -> /api/admin/me isAdmin=false, /api/admin/overview -> 403
    const merchantMe = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/admin/me", {
        headers: { Authorization: "Bearer tok_merchant" },
      }),
    );
    expect(merchantMe?.status).toBe(200);
    expect(await merchantMe?.json()).toMatchObject({
      isAdmin: false,
      role: null,
      suspended: false,
    });

    const merchantOverview = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/admin/overview", {
        headers: { Authorization: "Bearer tok_merchant" },
      }),
    );
    expect(merchantOverview?.status).toBe(403);

    // 3. Moderator RBAC checks
    const modMe = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/admin/me", {
        headers: { Authorization: "Bearer tok_mod" },
      }),
    );
    expect(modMe?.status).toBe(200);
    expect(await modMe?.json()).toMatchObject({ isAdmin: true, role: "moderator" });

    // Moderator can read overview & moderate order + channel health/disconnect
    const modOverview = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/admin/overview", {
        headers: { Authorization: "Bearer tok_mod" },
      }),
    );
    expect(modOverview?.status).toBe(200);

    const modPatchOrder = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/admin/orders/ord_test_1", {
        method: "PATCH",
        headers: { Authorization: "Bearer tok_mod", "content-type": "application/json" },
        body: JSON.stringify({ status: "paid", userId: merchantId }),
      }),
    );
    expect(modPatchOrder?.status).toBe(200);

    const modHealth = await handleApiRequest(
      new Request(`https://selliboo.com.ng/api/admin/channels/${merchantId}/instagram/health`, {
        method: "POST",
        headers: { Authorization: "Bearer tok_mod" },
      }),
    );
    expect(modHealth?.status).toBe(200);
    const modHealthJson = (await modHealth?.json()) as { health?: { status?: string } };
    expect(modHealthJson.health?.status).toBe("warning");

    const modDisconnect = await handleApiRequest(
      new Request(`https://selliboo.com.ng/api/admin/channels/${merchantId}/instagram`, {
        method: "DELETE",
        headers: { Authorization: "Bearer tok_mod" },
      }),
    );
    expect(modDisconnect?.status).toBe(200);
    const chAfterDisconnect = await getTenantChannels(merchantId);
    expect(chAfterDisconnect?.instagram).toBeUndefined();

    // Moderator is forbidden (403) from merchant suspension, bulk edits, team roles, and ledger export
    const modSuspend = await handleApiRequest(
      new Request(`https://selliboo.com.ng/api/admin/merchants/${merchantId}`, {
        method: "PATCH",
        headers: { Authorization: "Bearer tok_mod", "content-type": "application/json" },
        body: JSON.stringify({ status: "suspended" }),
      }),
    );
    expect(modSuspend?.status).toBe(403);

    const modLedgerExport = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/admin/export/ledger", {
        headers: { Authorization: "Bearer tok_mod" },
      }),
    );
    expect(modLedgerExport?.status).toBe(403);

    // 4. Super Admin operations + strict suspension enforcement
    const selfSuspend = await handleApiRequest(
      new Request(`https://selliboo.com.ng/api/admin/merchants/${superId}`, {
        method: "PATCH",
        headers: { Authorization: "Bearer tok_super", "content-type": "application/json" },
        body: JSON.stringify({ status: "suspended" }),
      }),
    );
    expect(selfSuspend?.status).toBe(400);

    const suspendMerchant = await handleApiRequest(
      new Request(`https://selliboo.com.ng/api/admin/merchants/${merchantId}`, {
        method: "PATCH",
        headers: { Authorization: "Bearer tok_super", "content-type": "application/json" },
        body: JSON.stringify({ status: "suspended", plan: "pro", bonus_ad_days: 4 }),
      }),
    );
    expect(suspendMerchant?.status).toBe(200);

    const updatedSettings = await getTenantSettingsWorkspace(merchantId);
    expect(updatedSettings.billing.planId).toBe("pro");
    expect(updatedSettings.billing.monthlyIncludedCredits).toBe(10000);

    // Suspended merchant sees suspended=true in /api/admin/me and is blocked from API writes
    const suspendedMe = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/admin/me", {
        headers: { Authorization: "Bearer tok_merchant" },
      }),
    );
    expect(await suspendedMe?.json()).toMatchObject({ suspended: true, isAdmin: false });

    const blockedWrite = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/settings/section", {
        method: "PUT",
        headers: { Authorization: "Bearer tok_merchant", "content-type": "application/json" },
        body: JSON.stringify({ section: "billingPrefs", data: { autoTopUp: true } }),
      }),
    );
    expect(blockedWrite?.status).toBe(403);

    // Public storefront API & SSR payload are hidden/blocked when merchant is suspended
    const publicGet = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/storefront/adunni-glow-admin-test"),
    );
    expect(publicGet?.status).toBe(403);
    expect(await loadPublicStorefrontPayload("adunni-glow-admin-test")).toBeNull();

    // Reactivate via bulk endpoint and verify access returns
    const bulkReactivate = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/admin/merchants/bulk", {
        method: "POST",
        headers: { Authorization: "Bearer tok_super", "content-type": "application/json" },
        body: JSON.stringify({ userIds: [merchantId], action: "reactivate" }),
      }),
    );
    expect(bulkReactivate?.status).toBe(200);

    const publicAfterReactivate = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/storefront/adunni-glow-admin-test"),
    );
    expect(publicAfterReactivate?.status).toBe(200);

    // Super Admin Paystack ledger + CSV export + searchable audit log
    const ledgerRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/admin/ledger", {
        headers: { Authorization: "Bearer tok_super" },
      }),
    );
    expect(ledgerRes?.status).toBe(200);
    const ledgerJson = (await ledgerRes?.json()) as {
      ledger: Array<{ reference: string; amount: number }>;
    };
    expect(ledgerJson.ledger.some((l) => l.reference === "OJA-BIL-TEST1")).toBe(true);
    expect(ledgerJson.ledger.some((l) => l.reference === "OJA-ORD-401")).toBe(true);

    const csvRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/admin/export/ledger", {
        headers: { Authorization: "Bearer tok_super" },
      }),
    );
    expect(csvRes?.status).toBe(200);
    expect(csvRes?.headers.get("content-type")).toContain("text/csv");
    const csvBody = await csvRes?.text();
    expect(csvBody).toContain("OJA-BIL-TEST1");

    const auditSearch = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/admin/audit?q=bulk_reactivate", {
        headers: { Authorization: "Bearer tok_super" },
      }),
    );
    expect(auditSearch?.status).toBe(200);
    const auditJson = (await auditSearch?.json()) as { entries: Array<{ action: string }> };
    expect(auditJson.entries.some((e) => e.action === "bulk_reactivate_merchants")).toBe(true);

    await deleteAllTenantData(merchantId);
  });

  it("supports enterprise god powers: credits, time-boxed impersonation, storefront freeze, live plans/fees/promos, kill switches, webhooks, broadcasts, appeals, Paystack ops & purge", async () => {
    const merchantId = "adm_ent_merchant_1";
    const superId = "adm_ent_super_1";
    const otherSuperId = "adm_ent_super_2";
    const origPaystackKey = process.env["PAYSTACK_SECRET_KEY"];

    grantStaff(superId, "super_admin", "tok_super");
    grantStaff(otherSuperId, "super_admin", "tok_other_super");
    process.env["PAYSTACK_SECRET_KEY"] = "sk_test_mock_admin";

    const users: Record<string, { id: string; email: string }> = {
      tok_merchant: { id: merchantId, email: "ent_seller@shop.ng" },
      tok_super: { id: superId, email: "boss@selliboo.com.ng" },
      tok_other_super: { id: otherSuperId, email: "cofounder@selliboo.com.ng" },
    };

    globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const authHeader =
        init?.headers && !Array.isArray(init.headers)
          ? (init.headers as Record<string, string>)["Authorization"] ||
            (init.headers as Record<string, string>)["authorization"] ||
            ""
          : "";
      const token = authHeader.replace(/^Bearer\s+/i, "").trim();

      if (url.includes("/auth/v1/user")) {
        const matched = users[token];
        if (!matched)
          return new Response(JSON.stringify({ error: "Invalid token" }), { status: 401 });
        return new Response(JSON.stringify({ id: matched.id, email: matched.email, aal: "aal2" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/rest/v1/rpc/has_role")) {
        return new Response(JSON.stringify(false), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/rest/v1/")) {
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.startsWith("https://api.paystack.co/transaction/verify/")) {
        return new Response(
          JSON.stringify({
            status: true,
            data: { status: "success", amount: 750_000, reference: "OJA-BIL-VERIFY1" },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url === "https://api.paystack.co/refund") {
        return new Response(JSON.stringify({ status: true, data: { id: "ref_mock_99" } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof globalThis.fetch;

    try {
      // Seed merchant
      await upsertStorefront({
        userId: merchantId,
        businessName: "Kola Studio",
        businessType: "fashion",
        slug: "kola-studio-ent",
        headline: "Lagos tailoring",
        about: "Bespoke clothing",
        whatsappPhone: "2348039991111",
        deliveryNote: "48h Lagos",
        published: true,
        products: [
          { id: "p_ent_1", name: "Agbada Set", price: 45000, description: "", visible: true },
        ],
        sections: [],
        trust: StorefrontTrustConfigSchema.parse({
          identity: { physicalAddress: "14 Adeola Odeku, Lagos", approved: false },
        }),
      });

      await updateTenantSettingsWorkspace(merchantId, (cur) => ({
        ...cur,
        billing: {
          ...cur.billing,
          invoices: [
            {
              id: "inv_pending_1",
              date: "2026-12-02T10:00:00.000Z",
              description: "Starter Plan",
              amount: 7500,
              status: "pending",
              reference: "OJA-BIL-VERIFY1",
              kind: "plan",
              planId: "starter",
              creditsAdded: 1000,
            },
          ],
        },
      }));

      await updateTenantPaymentsWorkspace(merchantId, (cur) => ({
        ...cur,
        transactions: {
          pay_ent_1: PaymentRecordSchema.parse({
            key: "pay_ent_1",
            orderId: "ord_ent_1",
            orderNumber: 88,
            customerName: "Chidi",
            orderAmount: 45000,
            platformFee: 675,
            checkoutAmount: 45000,
            netSettlement: 44325,
            amountPaid: 45000,
            reference: "OJA-ORD-ENT88",
            status: "confirmed",
            settlementStatus: "settled",
            createdAt: "2026-12-02T11:00:00.000Z",
            updatedAt: "2026-12-02T11:00:00.000Z",
          }),
        },
      }));

      // 1. Overview & paginated merchants
      const ovRes = await handleApiRequest(
        new Request("https://selliboo.com.ng/api/admin/overview?range=7d", {
          headers: { Authorization: "Bearer tok_super" },
        }),
      );
      expect(ovRes?.status).toBe(200);
      const ovJson = (await ovRes?.json()) as {
        dailySeries: unknown[];
        operationalPulse: Record<string, unknown>;
      };
      expect(ovJson.dailySeries.length).toBe(7);
      expect(ovJson.operationalPulse).toBeDefined();

      const merchPage = await handleApiRequest(
        new Request("https://selliboo.com.ng/api/admin/merchants?page=1&pageSize=10&q=Kola", {
          headers: { Authorization: "Bearer tok_super" },
        }),
      );
      expect(merchPage?.status).toBe(200);
      const merchPageJson = (await merchPage?.json()) as {
        merchants: Array<{ userId: string }>;
        pagination: { page: number; total: number };
      };
      expect(merchPageJson.merchants.some((m) => m.userId === merchantId)).toBe(true);

      // 2. Credit Grant + Ledger history
      const beforeCreds = (await getTenantSettingsWorkspace(merchantId)).billing.messageCredits;
      const grantRes = await handleApiRequest(
        new Request(`https://selliboo.com.ng/api/admin/merchants/${merchantId}/credits`, {
          method: "POST",
          headers: { Authorization: "Bearer tok_super", "content-type": "application/json" },
          body: JSON.stringify({ mode: "grant", amount: 500, reason: "VIP onboarding" }),
        }),
      );
      expect(grantRes?.status).toBe(200);
      const afterCreds = (await getTenantSettingsWorkspace(merchantId)).billing.messageCredits;
      expect(afterCreds).toBe(beforeCreds + 500);

      // 3. Time-boxed impersonation: blocked for target Super Admin, allowed for merchant, audits writes
      const otherSuperCheck = await handleApiRequest(
        new Request("https://selliboo.com.ng/api/admin/overview?range=7d", {
          headers: { Authorization: "Bearer tok_other_super" },
        }),
      );
      expect(otherSuperCheck?.status).toBe(200);

      const blockImpSuper = await handleApiRequest(
        new Request(`https://selliboo.com.ng/api/admin/merchants/${otherSuperId}/impersonate`, {
          method: "POST",
          headers: { Authorization: "Bearer tok_super", "content-type": "application/json" },
          body: JSON.stringify({ reason: "Should be blocked here", ticketRef: "SUP-1", durationMinutes: 15 }),
        }),
      );
      expect(blockImpSuper?.status).toBe(403);

      const startImp = await handleApiRequest(
        new Request(`https://selliboo.com.ng/api/admin/merchants/${merchantId}/impersonate`, {
          method: "POST",
          headers: { Authorization: "Bearer tok_super", "content-type": "application/json" },
          body: JSON.stringify({
            reason: "Ticket #901 support follow-up",
            ticketRef: "SUP-901",
            scope: "support_edit",
            durationMinutes: 15,
          }),
        }),
      );
      expect(startImp?.status).toBe(200);
      const impJson = (await startImp?.json()) as {
        token: string;
        session: { id: string; targetUserId: string };
      };
      expect(impJson.session.targetUserId).toBe(merchantId);

      // Inspect impersonation profile and perform an impersonated write
      const impProfile = await handleApiRequest(
        new Request("https://selliboo.com.ng/api/impersonation/profile", {
          headers: {
            Authorization: "Bearer tok_super",
            "x-impersonation-token": impJson.token,
          },
        }),
      );
      expect(impProfile?.status).toBe(200);
      expect(await impProfile?.json()).toMatchObject({
        impersonating: true,
        targetUserId: merchantId,
      });

      const impWrite = await handleApiRequest(
        new Request("https://selliboo.com.ng/api/settings/section", {
          method: "PUT",
          headers: {
            Authorization: "Bearer tok_super",
            "x-impersonation-token": impJson.token,
            "content-type": "application/json",
          },
          body: JSON.stringify({ section: "billingPrefs", data: { autoTopUp: true } }),
        }),
      );
      expect(impWrite?.status).toBe(200);

      // End impersonation -> subsequent impersonated request rejects
      const endImp = await handleApiRequest(
        new Request("https://selliboo.com.ng/api/admin/impersonation/end", {
          method: "POST",
          headers: { Authorization: "Bearer tok_super", "content-type": "application/json" },
          body: JSON.stringify({ sessionId: impJson.session.id }),
        }),
      );
      expect(endImp?.status).toBe(200);

      // Verify impersonation write created an audit log entry filterable by impersonatedOnly=true
      const impAuditRes = await handleApiRequest(
        new Request("https://selliboo.com.ng/api/admin/audit?impersonatedOnly=true", {
          headers: { Authorization: "Bearer tok_super" },
        }),
      );
      const impAuditJson = (await impAuditRes?.json()) as {
        entries: Array<{ impersonated_user_id?: string }>;
      };
      expect(impAuditJson.entries.some((e) => e.impersonated_user_id === merchantId)).toBe(true);

      // 4. Storefront freeze blocks public API & SSR, trust approval propagates
      const freezeRes = await handleApiRequest(
        new Request("https://selliboo.com.ng/api/admin/storefronts/kola-studio-ent", {
          method: "PATCH",
          headers: { Authorization: "Bearer tok_super", "content-type": "application/json" },
          body: JSON.stringify({
            frozen: true,
            freezeReason: "Policy check",
            trustApproved: true,
            customDomain: "shop.kolastudio.ng",
            customDomainStatus: "verified",
          }),
        }),
      );
      expect(freezeRes?.status).toBe(200);

      const frozenPublic = await handleApiRequest(
        new Request("https://selliboo.com.ng/api/storefront/kola-studio-ent"),
      );
      expect(frozenPublic?.status).toBe(403);
      expect(await loadPublicStorefrontPayload("kola-studio-ent")).toBeNull();

      await handleApiRequest(
        new Request("https://selliboo.com.ng/api/admin/storefronts/kola-studio-ent", {
          method: "PATCH",
          headers: { Authorization: "Bearer tok_super", "content-type": "application/json" },
          body: JSON.stringify({ frozen: false }),
        }),
      );
      const unfrozenPayload = await loadPublicStorefrontPayload("kola-studio-ent");
      expect(unfrozenPayload?.trust?.identity?.physicalAddress).toBe("14 Adeola Odeku, Lagos");

      // 5. Live Paystack verify + refund
      const psVerify = await handleApiRequest(
        new Request("https://selliboo.com.ng/api/admin/ledger/OJA-BIL-VERIFY1/verify", {
          method: "POST",
          headers: { Authorization: "Bearer tok_super" },
        }),
      );
      expect(psVerify?.status).toBe(200);
      expect(await psVerify?.json()).toMatchObject({ ok: true, settled: true });

      const psRefund = await handleApiRequest(
        new Request("https://selliboo.com.ng/api/admin/ledger/OJA-ORD-ENT88/refund", {
          method: "POST",
          headers: { Authorization: "Bearer tok_super", "content-type": "application/json" },
          body: JSON.stringify({ amountNgn: 15000, reason: "Partial item refund" }),
        }),
      );
      expect(psRefund?.status).toBe(202);
      expect(await psRefund?.json()).toMatchObject({
        ok: true,
        refundAmount: 15000,
        confirmationStatus: "pending",
      });
      const adminRefundRecord = (await getTenantPaymentsWorkspace(merchantId)).transactions[
        "pay_ent_1"
      ];
      expect(adminRefundRecord).toMatchObject({
        refundStatus: "pending",
        refundAmount: 0,
        refundPendingAmount: 15000,
        refundReference: "PS-RFND-ref_mock_99",
      });
      expect(adminRefundRecord?.refundedAt).toBeUndefined();

      // 6. Live promo & kill switch enforcement
      const existingPlans = await handleApiRequest(
        new Request("https://selliboo.com.ng/api/admin/plans", {
          headers: { Authorization: "Bearer tok_super" },
        }),
      );
      const existingPromos =
        (
          (await existingPlans?.json()) as {
            promos?: Array<{ id: string; code: string }>;
          }
        )?.promos ?? [];
      for (const oldPromo of existingPromos.filter((p) => p.code === "VIP25")) {
        await handleApiRequest(
          new Request(`https://selliboo.com.ng/api/admin/plans/promos/${oldPromo.id}`, {
            method: "DELETE",
            headers: { Authorization: "Bearer tok_super" },
          }),
        );
      }

      const promoCreate = await handleApiRequest(
        new Request("https://selliboo.com.ng/api/admin/plans/promos", {
          method: "POST",
          headers: { Authorization: "Bearer tok_super", "content-type": "application/json" },
          body: JSON.stringify({ code: "VIP25", discountPercent: 25 }),
        }),
      );
      expect(promoCreate?.status).toBe(201);
      const createdPromoId = ((await promoCreate?.json()) as { promo: { id: string } }).promo.id;
      await handleApiRequest(
        new Request(`https://selliboo.com.ng/api/admin/plans/promos/${createdPromoId}`, {
          method: "DELETE",
          headers: { Authorization: "Bearer tok_super" },
        }),
      );

      const sysPause = await handleApiRequest(
        new Request("https://selliboo.com.ng/api/admin/system", {
          method: "PUT",
          headers: { Authorization: "Bearer tok_super", "content-type": "application/json" },
          body: JSON.stringify({
            maintenanceMode: true,
            maintenanceMessage: "DB upgrade window",
            pausePaystackCheckouts: true,
          }),
        }),
      );
      expect(sysPause?.status).toBe(200);

      const pausedCheckout = await handleApiRequest(
        new Request("https://selliboo.com.ng/api/settings/billing/checkout", {
          method: "POST",
          headers: { Authorization: "Bearer tok_merchant", "content-type": "application/json" },
          body: JSON.stringify({ kind: "plan", planId: "starter" }),
        }),
      );
      expect(pausedCheckout?.status).toBe(503);

      // Reset kill switches cleanly
      await handleApiRequest(
        new Request("https://selliboo.com.ng/api/admin/system", {
          method: "PUT",
          headers: { Authorization: "Bearer tok_super", "content-type": "application/json" },
          body: JSON.stringify({ maintenanceMode: false, pausePaystackCheckouts: false }),
        }),
      );

      // Verify /api/admin/system databaseStatus diagnostics and /api/admin/system/migrate payload
      const sysRes = await handleApiRequest(
        new Request("https://selliboo.com.ng/api/admin/system", {
          headers: { Authorization: "Bearer tok_super" },
        }),
      );
      expect(sysRes?.status).toBe(200);
      const sysJson = (await sysRes?.json()) as {
        databaseStatus: {
          postgresConfigured: boolean;
          supabaseHost?: string;
          tables: Record<string, boolean>;
          tableErrors?: Record<string, string>;
        };
      };
      expect(sysJson.databaseStatus.supabaseHost).toBeTruthy();
      expect(sysJson.databaseStatus.tableErrors).toBeDefined();

      const migrateRes = await handleApiRequest(
        new Request("https://selliboo.com.ng/api/admin/system/migrate", {
          method: "POST",
          headers: { Authorization: "Bearer tok_super" },
        }),
      );
      expect([200, 412]).toContain(migrateRes?.status);
      if (migrateRes?.status === 412) {
        const errJson = (await migrateRes.json()) as { error?: string; skippedReason?: string };
        expect(errJson.error).toBeTruthy();
        expect(errJson.error).toBe(errJson.skippedReason);
      }

      // 7. Broadcasts + Suspension Appeals lifecycle
      const bcastRes = await handleApiRequest(
        new Request("https://selliboo.com.ng/api/admin/broadcasts", {
          method: "POST",
          headers: { Authorization: "Bearer tok_super", "content-type": "application/json" },
          body: JSON.stringify({
            title: "Settlement Notice",
            body: "All payouts processed on schedule.",
            severity: "info",
            targetPlan: "all",
            targetStatus: "all",
            dismissible: true,
          }),
        }),
      );
      expect(bcastRes?.status).toBe(201);

      // Suspend -> submit appeal -> approve appeal -> workspace reactivated
      await handleApiRequest(
        new Request(`https://selliboo.com.ng/api/admin/merchants/${merchantId}`, {
          method: "PATCH",
          headers: { Authorization: "Bearer tok_super", "content-type": "application/json" },
          body: JSON.stringify({ status: "suspended", admin_notes: "Manual check" }),
        }),
      );

      const submitAppeal = await handleApiRequest(
        new Request("https://selliboo.com.ng/api/appeals/mine", {
          method: "POST",
          headers: { Authorization: "Bearer tok_merchant", "content-type": "application/json" },
          body: JSON.stringify({ message: "Uploaded CAC verification docs for review." }),
        }),
      );
      expect(submitAppeal?.status).toBe(201);
      const appealId = ((await submitAppeal?.json()) as { appeal: { id: string } }).appeal.id;

      const approveAppeal = await handleApiRequest(
        new Request(`https://selliboo.com.ng/api/admin/appeals/${appealId}`, {
          method: "PATCH",
          headers: { Authorization: "Bearer tok_super", "content-type": "application/json" },
          body: JSON.stringify({ status: "approved", resolutionNotes: "Docs verified" }),
        }),
      );
      expect(approveAppeal?.status).toBe(200);

      const postAppealMe = await handleApiRequest(
        new Request("https://selliboo.com.ng/api/admin/me", {
          headers: { Authorization: "Bearer tok_merchant" },
        }),
      );
      expect(await postAppealMe?.json()).toMatchObject({ suspended: false });

      // 8. GDPR export & Hard Workspace Purge confirmation
      const gdprRes = await handleApiRequest(
        new Request(`https://selliboo.com.ng/api/admin/merchants/${merchantId}/export`, {
          headers: { Authorization: "Bearer tok_super" },
        }),
      );
      expect(gdprRes?.status).toBe(200);

      const badPurge = await handleApiRequest(
        new Request(`https://selliboo.com.ng/api/admin/merchants/${merchantId}`, {
          method: "DELETE",
          headers: { Authorization: "Bearer tok_super", "content-type": "application/json" },
          body: JSON.stringify({ confirmText: "wrong-phrase" }),
        }),
      );
      expect(badPurge?.status).toBe(400);

      const okPurge = await handleApiRequest(
        new Request(`https://selliboo.com.ng/api/admin/merchants/${merchantId}`, {
          method: "DELETE",
          headers: { Authorization: "Bearer tok_super", "content-type": "application/json" },
          body: JSON.stringify({ confirmText: "PURGE" }),
        }),
      );
      expect(okPurge?.status).toBe(200);
    } finally {
      process.env["PAYSTACK_SECRET_KEY"] = origPaystackKey;
      await deleteAllTenantData(merchantId);
    }
  });
});

describe("Staff authorization is database-only, MFA-gated and fails closed", () => {
  const adminId = "staff_rev_admin";
  const users = { tok_staff: { id: adminId, email: "contact.impulsestudio@gmail.com" } };

  it("revoking a role cuts off an existing session on its next request", async () => {
    mockAuthFetch(users);
    grantStaff(adminId, "super_admin", "tok_staff");
    const call = () =>
      handleApiRequest(
        new Request("https://selliboo.com.ng/api/admin/overview", {
          headers: { Authorization: "Bearer tok_staff" },
        }),
      );
    expect((await call())?.status).toBe(200);
    staffDirectory.set(adminId, { role: "super_admin", status: "revoked" });
    expect((await call())?.status).toBe(403);
    staffDirectory.set(adminId, { role: "super_admin", status: "suspended" });
    expect((await call())?.status).toBe(403);
  });

  it("a formerly hardcoded email has no access without a staff record", async () => {
    mockAuthFetch(users);
    const res = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/admin/me", { headers: { Authorization: "Bearer tok_staff" } }),
    );
    expect(await res?.json()).toMatchObject({ isAdmin: false });
  });

  it("requires a two-step verified session", async () => {
    mockAuthFetch(users);
    staffDirectory.set(adminId, { role: "super_admin", status: "active" });
    const res = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/admin/overview", { headers: { Authorization: "Bearer tok_staff" } }),
    );
    expect(res?.status).toBe(403);
    expect(await res?.json()).toMatchObject({ code: "MFA_REQUIRED" });
  });

  it("denies access when the staff directory cannot be read", async () => {
    mockAuthFetch(users);
    grantStaff(adminId, "super_admin", "tok_staff");
    staffLookupState.fail = true;
    const res = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/admin/overview", { headers: { Authorization: "Bearer tok_staff" } }),
    );
    expect(res?.status).toBe(503);
  });

  it("a moderator cannot issue refunds or manage staff", async () => {
    mockAuthFetch(users);
    grantStaff(adminId, "moderator", "tok_staff");
    for (const [method, path] of [
      ["POST", "/api/admin/ledger/led_1/refund"],
      ["POST", "/api/admin/team/invites"],
    ] as const) {
      const res = await handleApiRequest(
        new Request(`https://selliboo.com.ng${path}`, {
          method,
          headers: { Authorization: "Bearer tok_staff", "content-type": "application/json" },
          body: "{}",
        }),
      );
      expect(res?.status).toBe(403);
    }
  });
});
