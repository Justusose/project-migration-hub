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
const originalServiceRoleKey = process.env["SUPABASE_SERVICE_ROLE_KEY"];
const originalPaystackKey = process.env["PAYSTACK_SECRET_KEY"];
const merchantId = "paystack_refund_endpoint_merchant";
const paystackKey = "sk_test_refund_endpoint";
const transactionReference = "OJA-REFUND-1001";

function paidPayment(): PaymentRecord {
  const fees = computeSharedFeeSplit(9000);
  const now = new Date().toISOString();
  return {
    key: "ref:refund-endpoint",
    orderNumber: 1050,
    customerName: "Refund Buyer",
    customerPhone: "",
    customerEmail: "",
    channel: "Website · Paystack",
    itemsSummary: "1 × Product",
    orderAmount: 9000,
    platformFee: fees.platformFee,
    providerFee: fees.providerFee,
    customerFeeShare: fees.customerFeeShare,
    sellerFeeShare: fees.sellerFeeShare,
    checkoutAmount: 10000,
    netSettlement: fees.netSettlement,
    subaccountCode: "",
    reference: transactionReference,
    paymentUrl: "https://checkout.paystack.com/refund-test",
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
    refundStatus: "partial",
    refundAmount: 3000,
    refundReference: "PS-RFND-earlier",
    refundReason: "Earlier confirmed partial refund",
    refundConfirmationIds: ["PS-RFND-earlier"],
    refundedAt: now,
    createdAt: now,
    updatedAt: now,
  };
}

async function seed(record: PaymentRecord) {
  await updateTenantPaymentsWorkspace(merchantId, (workspace) => ({
    ...workspace,
    transactions: { ...workspace.transactions, [record.key]: record },
  }));
}

function refundRequest(amount = 2000) {
  return new Request("https://selliboo.com.ng/api/payments/refund", {
    method: "POST",
    headers: { Authorization: "Bearer refund-token", "content-type": "application/json" },
    body: JSON.stringify({
      key: "ref:refund-endpoint",
      refundType: "partial",
      amount,
      reason: "Customer return",
    }),
  });
}

function mockAuthAndRefund(refundResponse: () => Response, onProviderCall?: () => void) {
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = input.toString();
    if (url.includes("/auth/v1/user")) {
      return Response.json({ id: merchantId, email: "seller@example.com", aal: "aal2" });
    }
    if (url === "https://api.paystack.co/refund") {
      onProviderCall?.();
      return refundResponse();
    }
    throw new Error(`Unexpected request: ${url}`);
  }) as typeof fetch;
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
  if (originalServiceRoleKey === undefined) delete process.env["SUPABASE_SERVICE_ROLE_KEY"];
  else process.env["SUPABASE_SERVICE_ROLE_KEY"] = originalServiceRoleKey;
  if (originalPaystackKey === undefined) delete process.env["PAYSTACK_SECRET_KEY"];
  else process.env["PAYSTACK_SECRET_KEY"] = originalPaystackKey;
});

describe("Paystack refund endpoint lifecycle", () => {
  it("does not confirm a refund or change confirmed totals when Paystack rejects it", async () => {
    const before = paidPayment();
    await seed(before);
    mockAuthAndRefund(() =>
      Response.json({ status: false, message: "Transaction not refundable" }, { status: 400 }),
    );

    const response = await handleApiRequest(refundRequest());
    expect(response?.status).toBe(502);
    const after = (await getTenantPaymentsWorkspace(merchantId)).transactions[before.key];
    expect(after?.refundStatus).toBe("failed");
    expect(after?.refundAmount).toBe(3000);
    expect(after?.refundedAt).toBe(before.refundedAt);
    expect(after?.refundFailureReason).toBe("Transaction not refundable");
  });

  it("rejects an amount above the remaining balance without contacting Paystack", async () => {
    const before = paidPayment();
    await seed(before);
    const providerCall = vi.fn();
    mockAuthAndRefund(
      () => Response.json({ status: true, data: { id: "not-used" } }),
      providerCall,
    );

    const response = await handleApiRequest(refundRequest(7001));
    expect(response?.status).toBe(409);
    expect(providerCall).not.toHaveBeenCalled();
    expect((await getTenantPaymentsWorkspace(merchantId)).transactions[before.key]).toEqual(before);
  });

  it("keeps accepted refunds pending, blocks duplicates, and reconciles only signed provider confirmation", async () => {
    const before = paidPayment();
    await seed(before);
    const providerCall = vi.fn();
    mockAuthAndRefund(
      () => Response.json({ status: true, data: { id: "refund_new_1", status: "pending" } }),
      providerCall,
    );

    const accepted = await handleApiRequest(refundRequest());
    expect(accepted?.status).toBe(202);
    const pending = (await getTenantPaymentsWorkspace(merchantId)).transactions[before.key];
    expect(pending).toMatchObject({
      refundStatus: "pending",
      refundAmount: 3000,
      refundPendingAmount: 2000,
      refundReference: "PS-RFND-refund_new_1",
    });
    expect(pending?.refundedAt).toBe(before.refundedAt);

    const duplicateAttempt = await handleApiRequest(refundRequest());
    // An identical retry is the same refund: answered from the ledger, never resubmitted.
    expect(duplicateAttempt?.status).toBe(202);
    expect(((await duplicateAttempt?.json()) as { duplicate?: boolean }).duplicate).toBe(true);
    expect(providerCall).toHaveBeenCalledTimes(1);

    const payload = JSON.stringify({
      event: "refund.processed",
      data: {
        id: "refund_new_1",
        transaction: { reference: transactionReference },
        amount: 200000,
        status: "processed",
      },
    });
    const signature = crypto.createHmac("sha512", paystackKey).update(payload).digest("hex");
    const webhook = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/webhooks/paystack", {
        method: "POST",
        headers: { "content-type": "application/json", "x-paystack-signature": signature },
        body: payload,
      }),
    );
    expect(webhook?.status).toBe(200);
    const confirmed = (await getTenantPaymentsWorkspace(merchantId)).transactions[before.key];
    expect(confirmed).toMatchObject({
      refundStatus: "partial",
      refundAmount: 5000,
      refundPendingAmount: 0,
      refundReference: "PS-RFND-refund_new_1",
    });
    expect(confirmed?.refundConfirmationIds).toContain("PS-RFND-refund_new_1");
  });
});
