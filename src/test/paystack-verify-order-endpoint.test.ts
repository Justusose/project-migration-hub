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
    await Promise.all([
      seedPayment(merchantId, own),
      seedPayment(otherMerchantId, foreign),
    ]);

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
});
