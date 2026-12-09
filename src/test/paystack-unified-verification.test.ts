import crypto from "node:crypto";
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
});
