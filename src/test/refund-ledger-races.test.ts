import crypto from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computeSharedFeeSplit } from "../lib/payments-ledger";
import type { PaymentRecord } from "../lib/storefront-types";
import { handleApiRequest } from "../server/api.server";
import { getRefundLedgerStore } from "../server/refund-ledger.server";
import {
  deleteAllTenantData,
  getTenantPaymentsWorkspace,
  updateTenantPaymentsWorkspace,
} from "../server/storefront-store.server";

const originalFetch = globalThis.fetch;
const originalPaystackKey = process.env["PAYSTACK_SECRET_KEY"];
const originalServiceRoleKey = process.env["SUPABASE_SERVICE_ROLE_KEY"];
const merchantId = "refund_race_merchant";
const paystackKey = "sk_test_refund_race";
const txRef = "OJA-RACE-2001";
const payKey = "ref:refund-race";

function paid(): PaymentRecord {
  const fees = computeSharedFeeSplit(9000);
  const now = new Date().toISOString();
  return {
    key: payKey, orderNumber: 2001, customerName: "Buyer", customerPhone: "", customerEmail: "",
    channel: "Website · Paystack", itemsSummary: "1 × Item", orderAmount: 9000,
    platformFee: fees.platformFee, providerFee: fees.providerFee, customerFeeShare: fees.customerFeeShare,
    sellerFeeShare: fees.sellerFeeShare, checkoutAmount: 10000, netSettlement: fees.netSettlement,
    subaccountCode: "", reference: txRef, paymentUrl: "", amountPaid: 10000, status: "confirmed",
    paystackStatus: "success", paystackChannel: "card", receiptSent: false, receiptMessage: "",
    receiptChannel: "", nudgeDraft: "", settlementStatus: "settled", settlementBatchId: "",
    refundStatus: "none", refundAmount: 0, refundReference: "", refundReason: "",
    createdAt: now, updatedAt: now,
  };
}

function refund(amount: number, idempotencyKey: string) {
  return new Request("https://selliboo.com.ng/api/payments/refund", {
    method: "POST",
    headers: { Authorization: "Bearer t", "content-type": "application/json" },
    body: JSON.stringify({ key: payKey, refundType: "partial", amount, reason: "Customer return", idempotencyKey }),
  });
}

function webhook(event: string, id: string, amountNaira: number) {
  const payload = JSON.stringify({ event, data: { id, transaction: { reference: txRef }, amount: amountNaira * 100 } });
  const sig = crypto.createHmac("sha512", paystackKey).update(payload).digest("hex");
  return new Request("https://selliboo.com.ng/api/webhooks/paystack", {
    method: "POST", headers: { "content-type": "application/json", "x-paystack-signature": sig }, body: payload,
  });
}

let onRefundPost: () => Promise<Response>;
let refundList: unknown[] = [];
const providerPosts = vi.fn();

beforeEach(async () => {
  delete process.env["SUPABASE_SERVICE_ROLE_KEY"];
  process.env["PAYSTACK_SECRET_KEY"] = paystackKey;
  await deleteAllTenantData(merchantId);
  await updateTenantPaymentsWorkspace(merchantId, (ws) => ({ ...ws, transactions: { [payKey]: paid() } }));
  providerPosts.mockReset();
  refundList = [];
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = input.toString();
    if (url.includes("/auth/v1/user")) return Response.json({ id: merchantId, email: "s@example.com", aal: "aal2" });
    if (url === "https://api.paystack.co/refund") { providerPosts(); return onRefundPost(); }
    if (url.startsWith("https://api.paystack.co/refund?")) return Response.json({ status: true, data: refundList });
    throw new Error(`Unexpected request: ${url}`);
  }) as typeof fetch;
});
afterEach(async () => {
  globalThis.fetch = originalFetch;
  vi.useRealTimers();
  await deleteAllTenantData(merchantId);
  if (originalPaystackKey === undefined) delete process.env["PAYSTACK_SECRET_KEY"];
  else process.env["PAYSTACK_SECRET_KEY"] = originalPaystackKey;
  if (originalServiceRoleKey === undefined) delete process.env["SUPABASE_SERVICE_ROLE_KEY"];
  else process.env["SUPABASE_SERVICE_ROLE_KEY"] = originalServiceRoleKey;
});

const payment = async () => (await getTenantPaymentsWorkspace(merchantId)).transactions[payKey];

describe("refund ledger: reservation and duplicates", () => {
  it("lets only one of two concurrent refunds for the full balance reach Paystack", async () => {
    onRefundPost = async () => Response.json({ status: true, data: { id: 501, status: "pending" } });
    const [a, b] = await Promise.all([
      handleApiRequest(refund(10000, "attempt-a-000")),
      handleApiRequest(refund(10000, "attempt-b-000")),
    ]);
    expect([a?.status, b?.status].sort()).toEqual([202, 409]);
    expect(providerPosts).toHaveBeenCalledTimes(1);
  });

  it("answers a retried request from the ledger without a second Paystack call", async () => {
    onRefundPost = async () => Response.json({ status: true, data: { id: 502, status: "pending" } });
    expect((await handleApiRequest(refund(4000, "same-key-0001")))?.status).toBe(202);
    const retry = await handleApiRequest(refund(4000, "same-key-0001"));
    expect(retry?.status).toBe(202);
    expect(providerPosts).toHaveBeenCalledTimes(1);
  });

  it("confirms a refund exactly once when the webhook is delivered twice", async () => {
    onRefundPost = async () => Response.json({ status: true, data: { id: 503, status: "pending" } });
    await handleApiRequest(refund(4000, "twice-key-001"));
    await handleApiRequest(webhook("refund.processed", "503", 4000));
    await handleApiRequest(webhook("refund.processed", "503", 4000));
    expect(await payment()).toMatchObject({ refundAmount: 4000, refundStatus: "partial" });
  });
});

describe("refund ledger: webhook before the submission response", () => {
  it("keeps the webhook's confirmation when Paystack's reply arrives afterwards", async () => {
    onRefundPost = async () => {
      // Paystack processes and notifies before our POST returns.
      await handleApiRequest(webhook("refund.processed", "601", 2500));
      return Response.json({ status: true, data: { id: 601, status: "pending" } });
    };
    const res = await handleApiRequest(refund(2500, "early-hook-01"));
    expect(res?.status).toBe(200);
    expect(await payment()).toMatchObject({ refundAmount: 2500, refundStatus: "partial", refundPendingAmount: 0 });
    const row = (await getRefundLedgerStore().listOpen(merchantId, payKey)).length;
    expect(row).toBe(0);
  });
});

describe("refund ledger: lost provider response", () => {
  it("holds the balance, then reconciles from Paystack's refund list", async () => {
    onRefundPost = async () => { throw new TypeError("fetch failed: socket hang up"); };
    const res = await handleApiRequest(refund(3000, "lost-reply-01"));
    expect(res?.status).toBe(202);
    expect(((await res?.json()) as { confirmationStatus?: string }).confirmationStatus).toBe("unknown");
    expect((await payment())?.refundAmount).toBe(0);

    // While unresolved, no second refund can be started for this payment.
    onRefundPost = async () => Response.json({ status: true, data: { id: 999 } });
    expect((await handleApiRequest(refund(1000, "second-try-01")))?.status).toBe(409);
    expect(providerPosts).toHaveBeenCalledTimes(1);

    // A minute later Paystack shows the refund went through.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 120_000);
    refundList = [{ id: 701, amount: 300000, status: "processed", transaction_reference: txRef }];
    const rec = await handleApiRequest(new Request("https://selliboo.com.ng/api/payments/refund/reconcile", {
      method: "POST", headers: { Authorization: "Bearer t", "content-type": "application/json" },
      body: JSON.stringify({ key: payKey }),
    }));
    expect(rec?.status).toBe(200);
    expect(await payment()).toMatchObject({ refundAmount: 3000, refundStatus: "partial" });
    expect(await getRefundLedgerStore().listOpen(merchantId, payKey)).toHaveLength(0);
  });
});

describe("refund check endpoint", () => {
  it("returns 404 for an unknown payment", async () => {
    const res = await handleApiRequest(new Request("https://selliboo.com.ng/api/payments/refund/reconcile", {
      method: "POST", headers: { Authorization: "Bearer t", "content-type": "application/json" },
      body: JSON.stringify({ key: "ref:nope" }),
    }));
    expect(res?.status).toBe(404);
  });

  it("reports a still-open refund without changing it when Paystack has no match", async () => {
    onRefundPost = async () => { throw new TypeError("socket hang up"); };
    await handleApiRequest(refund(3000, "open-check-01"));
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 120_000);
    const res = await handleApiRequest(new Request("https://selliboo.com.ng/api/payments/refund/reconcile", {
      method: "POST", headers: { Authorization: "Bearer t", "content-type": "application/json" },
      body: JSON.stringify({ key: payKey }),
    }));
    expect(res?.status).toBe(200);
    expect(((await res?.json()) as { openRefunds?: number }).openRefunds).toBe(1);
    expect((await payment())?.refundAmount).toBe(0);
  });
});
