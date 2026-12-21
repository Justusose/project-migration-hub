import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computeSharedFeeSplit } from "../lib/payments-ledger";
import type { PaymentRecord } from "../lib/storefront-types";
import { handleApiRequest } from "../server/api.server";
import {
  deleteAllTenantData,
  getTenantPaymentsWorkspace,
  updateTenantPaymentsWorkspace,
} from "../server/storefront-store.server";

const originalFetch = globalThis.fetch;
const originalServiceRoleKey = process.env["SUPABASE_SERVICE_ROLE_KEY"];
const originalPaystackKey = process.env["PAYSTACK_SECRET_KEY"];
const merchantId = "pay_verify_endpoint_merchant";
const otherMerchantId = "pay_verify_endpoint_other_merchant";

function paymentRecord(key: string, reference: string, orderNumber: number): PaymentRecord {
  const fees = computeSharedFeeSplit(25000);
  const now = new Date().toISOString();
  return {
    key,
    orderNumber,
    customerName: "Test Buyer",
    customerPhone: "",
    customerEmail: "",
    channel: "WhatsApp · Paystack",
    itemsSummary: "1 × Test product",
    orderAmount: 25000,
    platformFee: fees.platformFee,
    providerFee: fees.providerFee,
    customerFeeShare: fees.customerFeeShare,
    sellerFeeShare: fees.sellerFeeShare,
    checkoutAmount: fees.checkoutAmount,
    netSettlement: fees.netSettlement,
    subaccountCode: "",
    reference,
    paymentUrl: "https://checkout.paystack.com/test",
    amountPaid: 0,
    status: "awaiting",
    paystackStatus: "pending",
    paystackChannel: "",
    receiptSent: false,
    receiptMessage: "",
    receiptChannel: "",
    nudgeDraft: "",
    settlementStatus: "pending",
    settlementBatchId: "",
    refundStatus: "none",
    refundAmount: 0,
    refundReference: "",
    refundReason: "",
    createdAt: now,
    updatedAt: now,
  };
}

async function seedPayment(userId: string, record: PaymentRecord) {
  await updateTenantPaymentsWorkspace(userId, (workspace) => ({
    ...workspace,
    transactions: { ...workspace.transactions, [record.key]: record },
  }));
}

function verificationRequest(key: string, reference?: string) {
  return new Request("https://selliboo.com.ng/api/payments/verify-order", {
    method: "POST",
    headers: {
      Authorization: "Bearer merchant-token",
      "content-type": "application/json",
    },
    body: JSON.stringify({ key, ...(reference ? { reference } : {}) }),
  });
}

beforeEach(async () => {
  delete process.env["SUPABASE_SERVICE_ROLE_KEY"];
  process.env["PAYSTACK_SECRET_KEY"] = "sk_test_endpoint";
  await Promise.all([deleteAllTenantData(merchantId), deleteAllTenantData(otherMerchantId)]);
});

afterEach(async () => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
  await Promise.all([deleteAllTenantData(merchantId), deleteAllTenantData(otherMerchantId)]);
  if (originalServiceRoleKey === undefined) delete process.env["SUPABASE_SERVICE_ROLE_KEY"];
  else process.env["SUPABASE_SERVICE_ROLE_KEY"] = originalServiceRoleKey;
  if (originalPaystackKey === undefined) delete process.env["PAYSTACK_SECRET_KEY"];
  else process.env["PAYSTACK_SECRET_KEY"] = originalPaystackKey;
});

describe("authenticated Paystack verification ownership boundary", () => {
  it("rejects a supplied foreign reference before Paystack or any financial write", async () => {
    const own = paymentRecord("ref:own-intent", "OJA-1042-OWN", 1042);
    const foreign = paymentRecord("ref:foreign-intent", "OJA-2042-FOREIGN", 2042);
    await Promise.all([seedPayment(merchantId, own), seedPayment(otherMerchantId, foreign)]);

    const paystackFetch = vi.fn();
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = input.toString();
      if (url.includes("/auth/v1/user")) {
        return Response.json({ id: merchantId, email: "seller@example.com" });
      }
      paystackFetch(url);
      return Response.json({ status: false, message: "Unexpected provider call" }, { status: 500 });
    }) as typeof fetch;

    const response = await handleApiRequest(verificationRequest(own.key, foreign.reference));
    expect(response?.status).toBe(409);
    expect(paystackFetch).not.toHaveBeenCalled();

    const [ownAfter, foreignAfter] = await Promise.all([
      getTenantPaymentsWorkspace(merchantId),
      getTenantPaymentsWorkspace(otherMerchantId),
    ]);
    expect(ownAfter.transactions[own.key]).toEqual(own);
    expect(foreignAfter.transactions[foreign.key]).toEqual(foreign);
  });

  it("rejects an unexpected provider amount without modifying the payment", async () => {
    const own = paymentRecord("ref:amount-intent", "OJA-1043-AMOUNT", 1043);
    await seedPayment(merchantId, own);

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = input.toString();
      if (url.includes("/auth/v1/user")) {
        return Response.json({ id: merchantId, email: "seller@example.com" });
      }
      if (url.includes("api.paystack.co/transaction/verify/")) {
        return Response.json({
          status: true,
          data: {
            status: "success",
            reference: own.reference,
            amount: 2500000,
            currency: "NGN",
            metadata: {
              userId: merchantId,
              orderKey: own.key,
              orderNumber: own.orderNumber,
              orderAmount: own.orderAmount,
            },
          },
        });
      }
      throw new Error(`Unexpected request: ${url}`);
    }) as typeof fetch;

    const response = await handleApiRequest(verificationRequest(own.key));
    expect(response?.status).toBe(409);
    const body = (await response?.json()) as { error?: string };
    expect(body.error).toBe("Paystack amount does not match the expected payment.");

    const after = await getTenantPaymentsWorkspace(merchantId);
    expect(after.transactions[own.key]).toEqual(own);
  });

  it("verifies a WhatsApp ref:rem_ payment link merged onto an ord:<uuid> row and marks the Supabase order paid", async () => {
    const prevUrl = process.env["VITE_SUPABASE_URL"];
    const prevAnon = process.env["VITE_SUPABASE_ANON_KEY"];
    process.env["VITE_SUPABASE_URL"] = "https://supabase.test";
    process.env["VITE_SUPABASE_ANON_KEY"] = "anon-key";
    try {
      const supaOrderId = "11111111-2222-4333-8444-555555555555";
      const waTx = paymentRecord("ref:rem_wa_1044", "OJA-1044-WA", 1044);
      const emptyPlaceholder: PaymentRecord = {
        ...paymentRecord(`ord:${supaOrderId}`, "", 1044),
        orderId: supaOrderId,
        paymentUrl: "",
        channel: "Website · WhatsApp",
      };
      await seedPayment(merchantId, emptyPlaceholder);
      await seedPayment(merchantId, waTx);

      const orderUpdates: Array<{ url: string; body: unknown }> = [];
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = input.toString();
        const method = (init?.method || "GET").toUpperCase();
        if (url.includes("/auth/v1/user")) {
          return Response.json({ id: merchantId, email: "seller@example.com" });
        }
        if (url.includes("/rest/v1/orders") && method === "GET") {
          return Response.json({
            id: supaOrderId,
            order_number: 1044,
            total: 25000,
            customer_name: "Test Buyer",
          });
        }
        if (url.includes("/rest/v1/orders") && method === "PATCH") {
          orderUpdates.push({
            url,
            body: init?.body ? JSON.parse(String(init.body)) : null,
          });
          return Response.json([{ id: supaOrderId }]);
        }
        if (url.includes("api.paystack.co/transaction/verify/")) {
          return Response.json({
            status: true,
            data: {
              status: "success",
              reference: waTx.reference,
              amount: waTx.checkoutAmount * 100,
              currency: "NGN",
              channel: "card",
              paid_at: new Date().toISOString(),
              metadata: {
                userId: merchantId,
                orderKey: waTx.key,
                orderNumber: waTx.orderNumber,
                orderAmount: waTx.orderAmount,
              },
            },
          });
        }
        throw new Error(`Unexpected request: ${method} ${url}`);
      }) as typeof fetch;

      const response = await handleApiRequest(
        verificationRequest(`ord:${supaOrderId}`, waTx.reference),
      );
      expect(response?.status).toBe(200);
      const body = (await response?.json()) as { record?: PaymentRecord };
      expect(body.record?.status).toBe("confirmed");

      const after = await getTenantPaymentsWorkspace(merchantId);
      expect(after.transactions[waTx.key]?.status).toBe("confirmed");
      expect(orderUpdates.length).toBeGreaterThanOrEqual(1);
      expect(orderUpdates[0]?.body).toEqual({ status: "paid" });
    } finally {
      if (prevUrl === undefined) delete process.env["VITE_SUPABASE_URL"];
      else process.env["VITE_SUPABASE_URL"] = prevUrl;
      if (prevAnon === undefined) delete process.env["VITE_SUPABASE_ANON_KEY"];
      else process.env["VITE_SUPABASE_ANON_KEY"] = prevAnon;
    }
  });

  it("verifies a storefront synthetic ord_<uuid> intent merged onto a Supabase ord:<uuid> row", async () => {
    const prevUrl = process.env["VITE_SUPABASE_URL"];
    const prevAnon = process.env["VITE_SUPABASE_ANON_KEY"];
    process.env["VITE_SUPABASE_URL"] = "https://supabase.test";
    process.env["VITE_SUPABASE_ANON_KEY"] = "anon-key";
    try {
      const supaOrderId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
      const syntheticOrderId = "ord_99999999-8888-4777-8666-555555555555";
      const sfTx: PaymentRecord = {
        ...paymentRecord(`ref:${syntheticOrderId}`, "OJA-1045-SF", 1045),
        orderId: syntheticOrderId,
        channel: "Website · Paystack",
      };
      await seedPayment(merchantId, sfTx);

      const orderUpdates: Array<{ url: string; body: unknown }> = [];
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = input.toString();
        const method = (init?.method || "GET").toUpperCase();
        if (url.includes("/auth/v1/user")) {
          return Response.json({ id: merchantId, email: "seller@example.com" });
        }
        if (url.includes("/rest/v1/orders") && method === "GET") {
          return Response.json({
            id: supaOrderId,
            order_number: 1045,
            total: 25000,
            customer_name: "Test Buyer",
          });
        }
        if (url.includes("/rest/v1/orders") && method === "PATCH") {
          orderUpdates.push({
            url,
            body: init?.body ? JSON.parse(String(init.body)) : null,
          });
          return Response.json([{ id: supaOrderId }]);
        }
        if (url.includes("api.paystack.co/transaction/verify/")) {
          return Response.json({
            status: true,
            data: {
              status: "success",
              reference: sfTx.reference,
              amount: sfTx.checkoutAmount * 100,
              currency: "NGN",
              channel: "bank_transfer",
              paid_at: new Date().toISOString(),
              metadata: {
                userId: merchantId,
                orderKey: sfTx.key,
                orderId: syntheticOrderId,
                orderNumber: sfTx.orderNumber,
                orderAmount: sfTx.orderAmount,
              },
            },
          });
        }
        throw new Error(`Unexpected request: ${method} ${url}`);
      }) as typeof fetch;

      const response = await handleApiRequest(
        verificationRequest(`ord:${supaOrderId}`, sfTx.reference),
      );
      expect(response?.status).toBe(200);
      expect(orderUpdates.length).toBeGreaterThanOrEqual(1);
      expect(orderUpdates[0]?.url).toContain(supaOrderId);
      expect(orderUpdates[0]?.body).toEqual({ status: "paid" });
    } finally {
      if (prevUrl === undefined) delete process.env["VITE_SUPABASE_URL"];
      else process.env["VITE_SUPABASE_URL"] = prevUrl;
      if (prevAnon === undefined) delete process.env["VITE_SUPABASE_ANON_KEY"];
      else process.env["VITE_SUPABASE_ANON_KEY"] = prevAnon;
    }
  });
});
