import crypto from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hydrateOrdersPipelineWorkspace } from "../lib/orders-pipeline";
import { computeSharedFeeSplit } from "../lib/payments-ledger";
import type { PaymentRecord } from "../lib/storefront-types";
import { handleApiRequest, syncPaymentOutcomeToSupabaseAndReceipt } from "../server/api.server";
import {
  deleteAllTenantData,
  getTenantPaymentsWorkspace,
  updateTenantPaymentsWorkspace,
} from "../server/storefront-store.server";

const originalFetch = globalThis.fetch;
const originalPaystackKey = process.env["PAYSTACK_SECRET_KEY"];
const originalServiceRoleKey = process.env["SUPABASE_SERVICE_ROLE_KEY"];
const paystackKey = "sk_test_unified";
const merchantId = "pay_unified_merchant";

function intent(reference: string): PaymentRecord {
  const fees = computeSharedFeeSplit(25000);
  const now = new Date().toISOString();
  return {
    key: `ref:${reference}`, orderNumber: 1050, customerName: "Buyer", customerPhone: "",
    customerEmail: "", channel: "Website · Paystack", itemsSummary: "1 × Item", orderAmount: 25000,
    platformFee: fees.platformFee, providerFee: fees.providerFee, customerFeeShare: fees.customerFeeShare,
    sellerFeeShare: fees.sellerFeeShare, checkoutAmount: fees.checkoutAmount, netSettlement: fees.netSettlement,
    subaccountCode: "", reference, paymentUrl: "", amountPaid: 0, status: "awaiting",
    paystackStatus: "pending", paystackChannel: "", receiptSent: false, receiptMessage: "",
    receiptChannel: "", nudgeDraft: "", settlementStatus: "pending", settlementBatchId: "",
    refundStatus: "none", refundAmount: 0, refundReference: "", refundReason: "",
    createdAt: now, updatedAt: now,
  };
}

function providerTx(rec: PaymentRecord, overrides: Record<string, unknown> = {}) {
  return {
    status: "success", reference: rec.reference, amount: rec.checkoutAmount * 100, currency: "NGN",
    channel: "card", paid_at: new Date().toISOString(),
    metadata: { userId: merchantId, orderKey: rec.key, orderNumber: rec.orderNumber, orderAmount: rec.orderAmount },
    ...overrides,
  };
}

function mockPaystack(data: unknown) {
  const calls = vi.fn();
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = input.toString();
    calls(url);
    if (url.includes("api.paystack.co/transaction/verify/")) return Response.json({ status: true, data });
    return Response.json({}, { status: 404 });
  }) as typeof fetch;
  return calls;
}

function webhook(body: unknown) {
  const payload = JSON.stringify(body);
  const sig = crypto.createHmac("sha512", paystackKey).update(payload).digest("hex");
  return new Request("https://selliboo.com.ng/api/webhooks/paystack", {
    method: "POST", headers: { "content-type": "application/json", "x-paystack-signature": sig }, body: payload,
  });
}

beforeEach(async () => {
  delete process.env["SUPABASE_SERVICE_ROLE_KEY"];
  process.env["PAYSTACK_SECRET_KEY"] = paystackKey;
  await deleteAllTenantData(merchantId);
});
afterEach(async () => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
  await deleteAllTenantData(merchantId);
  if (originalPaystackKey === undefined) delete process.env["PAYSTACK_SECRET_KEY"];
  else process.env["PAYSTACK_SECRET_KEY"] = originalPaystackKey;
  if (originalServiceRoleKey === undefined) delete process.env["SUPABASE_SERVICE_ROLE_KEY"];
  else process.env["SUPABASE_SERVICE_ROLE_KEY"] = originalServiceRoleKey;
});

async function seed(rec: PaymentRecord) {
  await updateTenantPaymentsWorkspace(merchantId, (ws) => ({ ...ws, transactions: { ...ws.transactions, [rec.key]: rec } }));
}

describe("public payment callback uses the shared intent gate", () => {
  it("never creates an order for an unknown reference, even if Paystack says paid", async () => {
    const calls = mockPaystack(providerTx(intent("OJA-9999-UNKNOWN")));
    const res = await handleApiRequest(new Request("https://selliboo.com.ng/api/payments/verify?reference=OJA-9999-UNKNOWN"));
    expect(res?.status).toBe(404);
    expect(calls).not.toHaveBeenCalled();
    expect(Object.keys((await getTenantPaymentsWorkspace(merchantId)).transactions)).toHaveLength(0);
  });

  it("rejects an underpaid transaction without changing the payment", async () => {
    const rec = intent("OJA-1050-UNDER");
    await seed(rec);
    mockPaystack(providerTx(rec, { amount: 100 }));
    const res = await handleApiRequest(new Request(`https://selliboo.com.ng/api/payments/verify?reference=${rec.reference}`));
    expect(res?.status).toBe(409);
    expect((await getTenantPaymentsWorkspace(merchantId)).transactions[rec.key]).toEqual(rec);
  });

  it("confirms a transaction matching the stored intent", async () => {
    const rec = intent("OJA-1050-OK");
    await seed(rec);
    mockPaystack(providerTx(rec));
    const res = await handleApiRequest(new Request(`https://selliboo.com.ng/api/payments/verify?reference=${rec.reference}`));
    expect(res?.status).toBe(200);
    expect((await getTenantPaymentsWorkspace(merchantId)).transactions[rec.key]?.status).toBe("confirmed");
  });
});

describe("charge.success webhook uses the shared intent gate", () => {
  it("ignores a webhook body amount and rejects a wrong currency from Paystack", async () => {
    const rec = intent("OJA-1050-WHCUR");
    await seed(rec);
    mockPaystack(providerTx(rec, { currency: "USD" }));
    const res = await handleApiRequest(webhook({ event: "charge.success", data: { reference: rec.reference, amount: rec.checkoutAmount * 100 } }));
    expect(res?.status).toBe(200);
    expect((await getTenantPaymentsWorkspace(merchantId)).transactions[rec.key]).toEqual(rec);
  });

  it("does not mark anything paid for a reference with no stored intent", async () => {
    const calls = mockPaystack(providerTx(intent("OJA-7777-NONE")));
    const res = await handleApiRequest(webhook({ event: "charge.success", data: { reference: "OJA-7777-NONE", amount: 100 } }));
    expect(res?.status).toBe(200);
    expect(calls).not.toHaveBeenCalled();
  });

  it("confirms a verified matching transaction", async () => {
    const rec = intent("OJA-1050-WHOK");
    await seed(rec);
    mockPaystack(providerTx(rec));
    await handleApiRequest(webhook({ event: "charge.success", data: { reference: rec.reference, amount: 1 } }));
    expect((await getTenantPaymentsWorkspace(merchantId)).transactions[rec.key]?.status).toBe("confirmed");
  });

  it("does not downgrade an already-confirmed payment on stale charge.abandoned or charge.failed webhooks", async () => {
    const fees = computeSharedFeeSplit(25000);
    const rec: PaymentRecord = {
      ...intent("OJA-1050-KEEP"),
      amountPaid: fees.checkoutAmount,
      status: "confirmed",
      paystackStatus: "success",
      paidAt: new Date().toISOString(),
    };
    await seed(rec);
    mockPaystack(providerTx(rec));

    const abandonedRes = await handleApiRequest(
      webhook({ event: "charge.abandoned", data: { id: "ab-1", reference: rec.reference } }),
    );
    expect(abandonedRes?.status).toBe(200);

    const failedRes = await handleApiRequest(
      webhook({ event: "charge.failed", data: { id: "fl-1", reference: rec.reference } }),
    );
    expect(failedRes?.status).toBe(200);

    const stored = (await getTenantPaymentsWorkspace(merchantId)).transactions[rec.key];
    expect(stored?.status).toBe("confirmed");
    expect(stored?.paystackStatus).toBe("success");
    expect(stored?.amountPaid).toBe(fees.checkoutAmount);
  });

  it("returns HTTP 500 so Paystack retries when live verification fails transiently", async () => {
    const rec = intent("OJA-1050-RETRY502");
    await seed(rec);
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      if (input.toString().includes("api.paystack.co/transaction/verify/")) {
        return new Response(JSON.stringify({ status: false, message: "Upstream error" }), {
          status: 502,
          headers: { "content-type": "application/json" },
        });
      }
      return Response.json({}, { status: 404 });
    }) as typeof fetch;

    const res = await handleApiRequest(
      webhook({ event: "charge.success", data: { id: "tx-502", reference: rec.reference } }),
    );
    expect(res?.status).toBe(500);
    const stored = (await getTenantPaymentsWorkspace(merchantId)).transactions[rec.key];
    expect(stored?.status).toBe("awaiting");
  });

  it("accepts a string subaccount code when matching intent and rejects mismatches", async () => {
    const rec: PaymentRecord = { ...intent("OJA-1050-STRSUB"), subaccountCode: "ACCT_match01" };
    await seed(rec);

    mockPaystack(providerTx(rec, { subaccount: "ACCT_wrong99" }));
    const badRes = await handleApiRequest(
      new Request(`https://selliboo.com.ng/api/payments/verify?reference=${rec.reference}`),
    );
    expect(badRes?.status).toBe(409);

    mockPaystack(providerTx(rec, { subaccount: "ACCT_match01" }));
    const okRes = await handleApiRequest(
      new Request(`https://selliboo.com.ng/api/payments/verify?reference=${rec.reference}`),
    );
    expect(okRes?.status).toBe(200);
    expect((await getTenantPaymentsWorkspace(merchantId)).transactions[rec.key]?.status).toBe(
      "confirmed",
    );
  });

  it("auto-reconciles an expired link on GET /api/payments/workspace and updates KPI totals", async () => {
    const prevSupabaseUrl = process.env["VITE_SUPABASE_URL"];
    const prevSupabaseAnon = process.env["VITE_SUPABASE_ANON_KEY"];
    process.env["VITE_SUPABASE_URL"] = "https://mock.supabase.co";
    process.env["VITE_SUPABASE_ANON_KEY"] = "anon-test-key";

    try {
      const fees = computeSharedFeeSplit(25000);
      const past = new Date(Date.now() - 3 * 3600 * 1000).toISOString();
      const expiredRec: PaymentRecord = {
        ...intent("OJA-1050-EXPIRED"),
        status: "expired",
        paystackStatus: "pending",
        expiresAt: past,
      };
      await seed(expiredRec);

      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = input.toString();
        if (url.includes("/auth/v1/user")) {
          return Response.json({ id: merchantId, email: "merchant@selliboo.test" });
        }
        if (url.includes("/rest/v1/orders") || url.includes("/rest/v1/customers")) {
          return Response.json([]);
        }
        if (url.includes("/rest/v1/profiles")) {
          return Response.json({ business_name: "Test Store" });
        }
        if (url.includes("api.paystack.co/transaction/verify/OJA-1050-EXPIRED")) {
          return Response.json({ status: true, data: providerTx(expiredRec) });
        }
        return Response.json({}, { status: 404 });
      }) as typeof fetch;

      const res = await handleApiRequest(
        new Request("https://selliboo.com.ng/api/payments/workspace", {
          headers: { Authorization: "Bearer test-token" },
        }),
      );
      expect(res?.status).toBe(200);
      const json = (await res!.json()) as {
        rows: Array<{ key: string; status: string; amountPaid: number; settlementStatus: string }>;
        summary: {
          confirmedNetTotal: number;
          confirmedGrossTotal: number;
          settlementConfirmedPendingTotal: number;
          expiredCount: number;
        };
      };

      const row = json.rows.find((r) => r.key === expiredRec.key);
      expect(row?.status).toBe("confirmed");
      expect(row?.amountPaid).toBe(fees.checkoutAmount);
      expect(row?.settlementStatus).toBe("payment_confirmed");
      expect(json.summary.confirmedNetTotal).toBe(fees.netSettlement);
      expect(json.summary.confirmedGrossTotal).toBe(fees.checkoutAmount);
      expect(json.summary.settlementConfirmedPendingTotal).toBe(fees.netSettlement);
      expect(json.summary.expiredCount).toBe(0);
    } finally {
      if (prevSupabaseUrl === undefined) delete process.env["VITE_SUPABASE_URL"];
      else process.env["VITE_SUPABASE_URL"] = prevSupabaseUrl;
      if (prevSupabaseAnon === undefined) delete process.env["VITE_SUPABASE_ANON_KEY"];
      else process.env["VITE_SUPABASE_ANON_KEY"] = prevSupabaseAnon;
    }
  });

  it("survives sibling records with undefined references, recovers success/0-paid rows, and surfaces reconcileIssues", async () => {
    const prevSupabaseUrl = process.env["VITE_SUPABASE_URL"];
    const prevSupabaseAnon = process.env["VITE_SUPABASE_ANON_KEY"];
    process.env["VITE_SUPABASE_URL"] = "https://mock.supabase.co";
    process.env["VITE_SUPABASE_ANON_KEY"] = "anon-test-key";

    try {
      const fees = computeSharedFeeSplit(25000);
      const blankRefRec = {
        ...intent("OJA-1050-BLANK"),
        key: "ref:blank-row",
        reference: undefined as unknown as string,
      };
      const zeroPaidSuccessRec: PaymentRecord = {
        ...intent("OJA-1050-ZEROPAY"),
        status: "expired",
        paystackStatus: "success",
        amountPaid: 0,
      };
      const mismatchRec: PaymentRecord = {
        ...intent("OJA-1050-MISMATCH"),
        status: "expired",
        paystackStatus: "pending",
        amountPaid: 0,
      };
      await seed(blankRefRec);
      await seed(zeroPaidSuccessRec);
      await seed(mismatchRec);

      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = input.toString();
        if (url.includes("/auth/v1/user")) {
          return Response.json({ id: merchantId, email: "merchant@selliboo.test" });
        }
        if (url.includes("/rest/v1/orders") || url.includes("/rest/v1/customers")) {
          return Response.json([]);
        }
        if (url.includes("/rest/v1/profiles")) {
          return Response.json({ business_name: "Test Store" });
        }
        if (url.includes("api.paystack.co/transaction/verify/OJA-1050-ZEROPAY")) {
          return Response.json({ status: true, data: providerTx(zeroPaidSuccessRec) });
        }
        if (url.includes("api.paystack.co/transaction/verify/OJA-1050-MISMATCH")) {
          return Response.json({ status: true, data: providerTx(mismatchRec, { currency: "USD" }) });
        }
        return Response.json({}, { status: 404 });
      }) as typeof fetch;

      const res = await handleApiRequest(
        new Request("https://selliboo.com.ng/api/payments/workspace", {
          headers: { Authorization: "Bearer test-token" },
        }),
      );
      expect(res?.status).toBe(200);
      const json = (await res!.json()) as {
        rows: Array<{ key: string; status: string; amountPaid: number }>;
        reconcileIssues?: Array<{ reference: string; reason: string }>;
      };

      const recovered = json.rows.find((r) => r.key === zeroPaidSuccessRec.key);
      expect(recovered?.status).toBe("confirmed");
      expect(recovered?.amountPaid).toBe(fees.checkoutAmount);
      expect(json.reconcileIssues?.some((i) => i.reference === "OJA-1050-MISMATCH")).toBe(true);
    } finally {
      if (prevSupabaseUrl === undefined) delete process.env["VITE_SUPABASE_URL"];
      else process.env["VITE_SUPABASE_URL"] = prevSupabaseUrl;
      if (prevSupabaseAnon === undefined) delete process.env["VITE_SUPABASE_ANON_KEY"];
      else process.env["VITE_SUPABASE_ANON_KEY"] = prevSupabaseAnon;
    }
  });

  it("keeps unlinked WhatsApp orders awaiting and prefers a confirmed/linked transaction for the same orderNumber", async () => {
    const prevSupabaseUrl = process.env["VITE_SUPABASE_URL"];
    const prevSupabaseAnon = process.env["VITE_SUPABASE_ANON_KEY"];
    process.env["VITE_SUPABASE_URL"] = "https://mock.supabase.co";
    process.env["VITE_SUPABASE_ANON_KEY"] = "anon-test-key";

    try {
      const fees = computeSharedFeeSplit(13000);
      const past = new Date(Date.now() - 3 * 3600 * 1000).toISOString();
      const unlinkedWa: PaymentRecord = {
        ...intent("UNUSED"),
        key: "ref:wa-1001",
        orderId: "ord-wa-1001",
        orderNumber: 1001,
        channel: "Website · WhatsApp",
        orderAmount: 13000,
        checkoutAmount: fees.checkoutAmount,
        netSettlement: fees.netSettlement,
        reference: "",
        paymentUrl: "",
        expiresAt: past,
        amountPaid: 0,
        status: "awaiting",
        paystackStatus: "pending",
      };
      const paidTx: PaymentRecord = {
        ...intent("OJA-1002-PAID"),
        key: "ref:rem-1002",
        orderNumber: 1002,
        channel: "WhatsApp · Paystack",
        orderAmount: 13000,
        checkoutAmount: fees.checkoutAmount,
        netSettlement: fees.netSettlement,
        amountPaid: fees.checkoutAmount,
        status: "confirmed",
        paystackStatus: "success",
      };
      const emptyPlaceholderFor1002: PaymentRecord = {
        ...unlinkedWa,
        key: "ord:supa-1002",
        orderId: "supa-1002",
        orderNumber: 1002,
        reference: "",
        paymentUrl: "",
        amountPaid: 0,
        status: "awaiting",
        paystackStatus: "pending",
      };
      await seed(unlinkedWa);
      await seed(paidTx);
      await seed(emptyPlaceholderFor1002);

      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = input.toString();
        if (url.includes("/auth/v1/user")) {
          return Response.json({ id: merchantId, email: "merchant@selliboo.test" });
        }
        if (url.includes("/rest/v1/orders")) {
          return Response.json([
            {
              id: "supa-1002",
              order_number: 1002,
              customer_name: "Buyer",
              items: "2 × Shirt",
              total: 13000,
              status: "awaiting",
              channel: "Website · WhatsApp",
              created_at: past,
              updated_at: past,
            },
          ]);
        }
        if (url.includes("/rest/v1/customers")) return Response.json([]);
        if (url.includes("/rest/v1/profiles")) return Response.json({ business_name: "Test Store" });
        return Response.json({}, { status: 404 });
      }) as typeof fetch;

      const res = await handleApiRequest(
        new Request("https://selliboo.com.ng/api/payments/workspace", {
          headers: { Authorization: "Bearer test-token" },
        }),
      );
      expect(res?.status).toBe(200);
      const json = (await res!.json()) as {
        rows: Array<{ key: string; orderNumber?: number; status: string; reference: string }>;
        summary: { confirmedNetTotal: number; expiredCount: number };
      };

      expect(json.rows.find((r) => r.orderNumber === 1001)?.status).toBe("awaiting");
      const row1002 = json.rows.find((r) => r.orderNumber === 1002);
      expect(row1002?.status).toBe("confirmed");
      expect(row1002?.reference).toBe("OJA-1002-PAID");
      expect(json.summary.confirmedNetTotal).toBe(fees.netSettlement);
      expect(json.summary.expiredCount).toBe(0);
    } finally {
      if (prevSupabaseUrl === undefined) delete process.env["VITE_SUPABASE_URL"];
      else process.env["VITE_SUPABASE_URL"] = prevSupabaseUrl;
      if (prevSupabaseAnon === undefined) delete process.env["VITE_SUPABASE_ANON_KEY"];
      else process.env["VITE_SUPABASE_ANON_KEY"] = prevSupabaseAnon;
    }
  });

  it("updates orders by order_number when paymentRecord carries a synthetic ord_ orderId", async () => {
    const prevService = process.env["SUPABASE_SERVICE_ROLE_KEY"];
    const prevUrl = process.env["VITE_SUPABASE_URL"];
    process.env["SUPABASE_SERVICE_ROLE_KEY"] = "service-key";
    process.env["VITE_SUPABASE_URL"] = "https://supabase.test";
    try {
      const fees = computeSharedFeeSplit(13000);
      const rec: PaymentRecord = {
        ...intent("OJA-1003-WA"),
        key: "ref:ord_11111111-1111-4111-8111-111111111111",
        orderId: "ord_11111111-1111-4111-8111-111111111111",
        orderNumber: 1003,
        orderAmount: 13000,
        checkoutAmount: fees.checkoutAmount,
        netSettlement: fees.netSettlement,
        amountPaid: fees.checkoutAmount,
        status: "confirmed",
        paystackStatus: "success",
      };

      const patchedUrls: string[] = [];
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = input.toString();
        const method = (init?.method || "GET").toUpperCase();
        if (url.includes("/rest/v1/orders") && method === "PATCH") {
          patchedUrls.push(url);
          return Response.json([{ id: "real-uuid" }]);
        }
        return Response.json({}, { status: 404 });
      }) as typeof fetch;

      await syncPaymentOutcomeToSupabaseAndReceipt({
        userId: merchantId,
        paymentRecord: rec,
        autoSendReceipt: false,
      });

      expect(patchedUrls.length).toBe(1);
      expect(patchedUrls[0]).toContain("order_number=eq.1003");
      expect(patchedUrls[0]).not.toContain("id=eq.ord_");
    } finally {
      if (prevService === undefined) delete process.env["SUPABASE_SERVICE_ROLE_KEY"];
      else process.env["SUPABASE_SERVICE_ROLE_KEY"] = prevService;
      if (prevUrl === undefined) delete process.env["VITE_SUPABASE_URL"];
      else process.env["VITE_SUPABASE_URL"] = prevUrl;
    }
  });

  it("promotes Orders pipeline card to paid when a confirmed WhatsApp ref:rem_ tx shares the order number with an empty placeholder", () => {
    const fees = computeSharedFeeSplit(13000);
    const now = new Date().toISOString();
    const emptyTx: PaymentRecord = {
      ...intent(""),
      key: "ord:supa-1004",
      orderId: "supa-1004",
      orderNumber: 1004,
      customerName: "Jibril Sekinat",
      channel: "Website · WhatsApp",
      orderAmount: 13000,
      checkoutAmount: fees.checkoutAmount,
      status: "awaiting",
      paystackStatus: "pending",
    };
    const confirmedWaTx: PaymentRecord = {
      ...intent("OJA-1004-WA"),
      key: "ref:rem_1004",
      orderNumber: 1004,
      customerName: "Jibril Sekinat",
      channel: "WhatsApp · Paystack",
      orderAmount: 13000,
      checkoutAmount: fees.checkoutAmount,
      amountPaid: fees.checkoutAmount,
      status: "confirmed",
      paystackStatus: "success",
    };

    const hydrated = hydrateOrdersPipelineWorkspace({
      orders: [
        {
          id: "supa-1004",
          order_number: 1004,
          customer_name: "Jibril Sekinat",
          items: "2 × Round neck t-shirt",
          total: 13000,
          status: "awaiting",
          channel: "Website · WhatsApp",
          created_at: now,
          updated_at: now,
        },
      ],
      conversations: [],
      messages: [],
      customers: [],
      followUps: [],
      pendingOrders: [],
      paymentTransactions: {
        [emptyTx.key]: emptyTx,
        [confirmedWaTx.key]: confirmedWaTx,
      },
      ordersRecords: {},
      createDocToken: (key) => `tok_${key}`,
    });

    expect(hydrated.ordersToPromoteToPaid).toContain("supa-1004");
    expect(hydrated.cards[0]?.effectiveStage).toBe("paid");
    expect(hydrated.cards[0]?.supabaseStatus).toBe("paid");
  });
});
