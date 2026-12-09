import crypto from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { computeSettlementStatus, computeSharedFeeSplit } from "../lib/payments-ledger";
import {
  applyPaystackSettlementToTransactions,
  normalizeUnconfirmedSettlementRecords,
} from "../lib/paystack-settlements";
import type { PaymentRecord } from "../lib/storefront-types";
import { handleApiRequest } from "../server/api.server";
import {
  deleteAllTenantData,
  getTenantPaymentsWorkspace,
  updateTenantPaymentsWorkspace,
  updateTenantSettingsWorkspace,
} from "../server/storefront-store.server";

const originalFetch = globalThis.fetch;
const originalServiceRoleKey = process.env["SUPABASE_SERVICE_ROLE_KEY"];
const originalPaystackKey = process.env["PAYSTACK_SECRET_KEY"];
const originalSupabaseUrl = process.env["VITE_SUPABASE_URL"];
const originalSupabaseAnonKey = process.env["VITE_SUPABASE_ANON_KEY"];

const merchantId = "settlement_reconcile_merchant";
const subaccountCode = "ACCT_merchantstl1";
const paystackKey = "sk_test_settlement_reconcile";

function makePaidTx(params: {
  key: string;
  orderNumber: number;
  reference: string;
  paidAt: string;
  settlementStatus?: PaymentRecord["settlementStatus"];
  settlementBatchId?: string;
  settledAt?: string;
}): PaymentRecord {
  const fees = computeSharedFeeSplit(12000);
  return {
    key: params.key,
    orderNumber: params.orderNumber,
    customerName: `Buyer ${params.orderNumber}`,
    customerPhone: "+2348011111111",
    customerEmail: "buyer@example.com",
    channel: "Website · Paystack",
    itemsSummary: "1 × Linen Set",
    orderAmount: 12000,
    platformFee: fees.platformFee,
    providerFee: fees.providerFee,
    customerFeeShare: fees.customerFeeShare,
    sellerFeeShare: fees.sellerFeeShare,
    checkoutAmount: fees.checkoutAmount,
    netSettlement: fees.netSettlement,
    subaccountCode,
    reference: params.reference,
    paymentUrl: `https://checkout.paystack.com/${params.reference}`,
    amountPaid: fees.checkoutAmount,
    status: "confirmed",
    paystackStatus: "success",
    paystackChannel: "card",
    paidAt: params.paidAt,
    receiptSent: false,
    receiptMessage: "",
    receiptChannel: "",
    nudgeDraft: "",
    settlementStatus: params.settlementStatus ?? "payment_confirmed",
    settlementBatchId: params.settlementBatchId ?? "",
    ...(params.settledAt ? { settledAt: params.settledAt } : {}),
    refundStatus: "none",
    refundAmount: 0,
    refundReference: "",
    refundReason: "",
    createdAt: params.paidAt,
    updatedAt: params.paidAt,
  };
}

describe("Paystack settlement reconciliation & elapsed-time guard", () => {
  beforeEach(async () => {
    vi.restoreAllMocks();
    delete process.env["SUPABASE_SERVICE_ROLE_KEY"];
    process.env["PAYSTACK_SECRET_KEY"] = paystackKey;
    process.env["VITE_SUPABASE_URL"] = "https://supabase.test";
    process.env["VITE_SUPABASE_ANON_KEY"] = "anon-key-test";
    await deleteAllTenantData(merchantId);
  });

  afterEach(async () => {
    globalThis.fetch = originalFetch;
    if (originalServiceRoleKey === undefined) delete process.env["SUPABASE_SERVICE_ROLE_KEY"];
    else process.env["SUPABASE_SERVICE_ROLE_KEY"] = originalServiceRoleKey;
    if (originalPaystackKey === undefined) delete process.env["PAYSTACK_SECRET_KEY"];
    else process.env["PAYSTACK_SECRET_KEY"] = originalPaystackKey;
    if (originalSupabaseUrl === undefined) delete process.env["VITE_SUPABASE_URL"];
    else process.env["VITE_SUPABASE_URL"] = originalSupabaseUrl;
    if (originalSupabaseAnonKey === undefined) delete process.env["VITE_SUPABASE_ANON_KEY"];
    else process.env["VITE_SUPABASE_ANON_KEY"] = originalSupabaseAnonKey;
    await deleteAllTenantData(merchantId);
  });

  it("never marks confirmed payments completed from elapsed time and normalizes legacy settled rows", () => {
    const thirtyDaysAgo = "2026-01-01T10:00:00.000Z";
    const legacyRow = makePaidTx({
      key: "ref:legacy",
      orderNumber: 101,
      reference: "OJA-LEGACY-101",
      paidAt: thirtyDaysAgo,
      settlementStatus: "settled",
      settlementBatchId: "",
    });

    expect(
      computeSettlementStatus({
        paymentStatus: "confirmed",
        explicitStatus: legacyRow.settlementStatus,
        settlementBatchId: legacyRow.settlementBatchId,
        settledAt: legacyRow.settledAt,
      }),
    ).toBe("payment_confirmed");

    const normalized = normalizeUnconfirmedSettlementRecords({ "ref:legacy": legacyRow });
    expect(normalized.changedKeys).toEqual(["ref:legacy"]);
    expect(normalized.transactions["ref:legacy"]?.settlementStatus).toBe("payment_confirmed");
    expect(normalized.transactions["ref:legacy"]?.settledAt).toBeUndefined();
  });

  it("reconciles scheduled, processing, completed, and failed Paystack batches and blocks cross-subaccount updates", () => {
    const oldPaidAt = "2026-10-01T10:00:00.000Z";
    const txA = makePaidTx({
      key: "ref:a",
      orderNumber: 201,
      reference: "OJA-STL-A",
      paidAt: oldPaidAt,
    });
    const txB = makePaidTx({
      key: "ref:b",
      orderNumber: 202,
      reference: "OJA-STL-B",
      paidAt: oldPaidAt,
    });

    // Cross-subaccount batch must be ignored completely
    const wrongOwner = applyPaystackSettlementToTransactions({
      transactions: { "ref:a": txA, "ref:b": txB },
      settlement: { id: "999001", status: "success", subaccount: "ACCT_other_merchant" },
      batchTransactions: [{ reference: "OJA-STL-A" }],
      expectedSubaccountCode: subaccountCode,
    });
    expect(wrongOwner.changedKeys).toEqual([]);
    expect(wrongOwner.transactions["ref:a"]?.settlementStatus).toBe("payment_confirmed");

    // 1) Scheduled
    const scheduled = applyPaystackSettlementToTransactions({
      transactions: { "ref:a": txA, "ref:b": txB },
      settlement: {
        id: "309001",
        status: "pending",
        settlement_date: "2026-12-10T00:00:00.000Z",
        subaccount: { subaccount_code: subaccountCode },
      },
      batchTransactions: [{ reference: "OJA-STL-A" }],
      expectedSubaccountCode: subaccountCode,
    });
    expect(scheduled.changedKeys).toEqual(["ref:a"]);
    expect(scheduled.transactions["ref:a"]?.settlementStatus).toBe("scheduled");
    expect(scheduled.transactions["ref:a"]?.settlementBatchId).toBe("309001");
    expect(scheduled.transactions["ref:b"]?.settlementStatus).toBe("payment_confirmed");

    // 2) Processing
    const processing = applyPaystackSettlementToTransactions({
      transactions: scheduled.transactions,
      settlement: {
        id: "309001",
        status: "processing",
        settlement_date: "2026-12-10T00:00:00.000Z",
        subaccount: { subaccount_code: subaccountCode },
      },
      expectedSubaccountCode: subaccountCode,
    });
    expect(processing.transactions["ref:a"]?.settlementStatus).toBe("processing");

    // 3) Failed -> sets failure reason and ensures settledAt is absent
    const failed = applyPaystackSettlementToTransactions({
      transactions: processing.transactions,
      settlement: {
        id: "309001",
        status: "failed",
        reason: "Destination bank unavailable",
        subaccount: { subaccount_code: subaccountCode },
      },
      expectedSubaccountCode: subaccountCode,
    });
    expect(failed.transactions["ref:a"]?.settlementStatus).toBe("failed");
    expect(failed.transactions["ref:a"]?.settlementFailureReason).toBe(
      "Destination bank unavailable",
    );
    expect(failed.transactions["ref:a"]?.settledAt).toBeUndefined();

    // 4) Retry in a new confirmed Paystack settlement batch -> completed
    const completed = applyPaystackSettlementToTransactions({
      transactions: failed.transactions,
      settlement: {
        id: "309002",
        status: "success",
        settlement_date: "2026-12-11T09:30:00.000Z",
        subaccount: { subaccount_code: subaccountCode },
      },
      batchTransactions: [{ reference: "OJA-STL-A" }],
      expectedSubaccountCode: subaccountCode,
    });
    expect(completed.transactions["ref:a"]?.settlementStatus).toBe("completed");
    expect(completed.transactions["ref:a"]?.settlementBatchId).toBe("309002");
    expect(completed.transactions["ref:a"]?.settledAt).toBe("2026-12-11T09:30:00.000Z");
    expect(completed.transactions["ref:a"]?.settlementFailureReason).toBeUndefined();
  });

  it("retrieves and reconciles Paystack settlement batches and settlement webhooks end-to-end", async () => {
    const oldPaidAt = "2026-10-01T10:00:00.000Z";
    await updateTenantSettingsWorkspace(merchantId, (cur) => ({
      ...cur,
      payments: {
        ...cur.payments,
        provider: "paystack",
        subaccountCode,
        bankName: "Zenith Bank",
        accountNumber: "0123456789",
        accountName: "Test Store",
        payoutSchedule: "daily",
        verificationStatus: "verified",
        verifiedAt: oldPaidAt,
      },
    }));

    await updateTenantPaymentsWorkspace(merchantId, (cur) => ({
      ...cur,
      transactions: {
        "ref:unbatched": makePaidTx({
          key: "ref:unbatched",
          orderNumber: 301,
          reference: "OJA-PAY-301",
          paidAt: oldPaidAt,
          // Simulate legacy 24h-estimated row without batch proof
          settlementStatus: "settled",
          settlementBatchId: "",
        }),
        "ref:scheduled": makePaidTx({
          key: "ref:scheduled",
          orderNumber: 302,
          reference: "OJA-PAY-302",
          paidAt: oldPaidAt,
        }),
        "ref:processing": makePaidTx({
          key: "ref:processing",
          orderNumber: 303,
          reference: "OJA-PAY-303",
          paidAt: oldPaidAt,
        }),
        "ref:completed": makePaidTx({
          key: "ref:completed",
          orderNumber: 304,
          reference: "OJA-PAY-304",
          paidAt: oldPaidAt,
        }),
        "ref:failed": makePaidTx({
          key: "ref:failed",
          orderNumber: 305,
          reference: "OJA-PAY-305",
          paidAt: oldPaidAt,
        }),
      },
    }));

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/auth/v1/user")) {
        return new Response(JSON.stringify({ id: merchantId, email: "merchant@selliboo.test" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/rest/v1/orders")) {
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/rest/v1/customers")) {
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/rest/v1/profiles")) {
        return new Response(JSON.stringify({ business_name: "Test Store" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/settlement/BATCH-SCHED/transactions")) {
        return new Response(
          JSON.stringify({ status: true, data: [{ reference: "OJA-PAY-302" }] }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/settlement/BATCH-PROC/transactions")) {
        return new Response(
          JSON.stringify({ status: true, data: [{ reference: "OJA-PAY-303" }] }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/settlement/BATCH-DONE/transactions")) {
        return new Response(
          JSON.stringify({ status: true, data: [{ reference: "OJA-PAY-304" }] }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/settlement/BATCH-FAIL/transactions")) {
        return new Response(
          JSON.stringify({ status: true, data: [{ reference: "OJA-PAY-305" }] }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("https://api.paystack.co/settlement?")) {
        return new Response(
          JSON.stringify({
            status: true,
            data: [
              {
                id: "BATCH-SCHED",
                status: "pending",
                total_amount: 1200000,
                total_fees: 30000,
                settlement_date: "2026-12-10T00:00:00.000Z",
                subaccount: { subaccount_code: subaccountCode },
              },
              {
                id: "BATCH-PROC",
                status: "processing",
                total_amount: 1200000,
                total_fees: 30000,
                settlement_date: "2026-12-09T12:00:00.000Z",
                subaccount: { subaccount_code: subaccountCode },
              },
              {
                id: "BATCH-DONE",
                status: "success",
                total_amount: 1200000,
                total_fees: 30000,
                settlement_date: "2026-12-08T10:00:00.000Z",
                subaccount: { subaccount_code: subaccountCode },
              },
              {
                id: "BATCH-FAIL",
                status: "failed",
                total_amount: 1200000,
                total_fees: 30000,
                settlement_date: "2026-12-07T10:00:00.000Z",
                failure_reason: "Invalid bank routing",
                subaccount: { subaccount_code: subaccountCode },
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ status: false }), {
        status: 404,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;

    const wsRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/payments/workspace", {
        headers: { Authorization: "Bearer test-token" },
      }),
    );
    expect(wsRes?.status).toBe(200);
    const wsJson = (await wsRes!.json()) as {
      rows: Array<{
        key: string;
        settlementStatus: string;
        settlementBatchId: string;
        settlementFailureReason?: string;
      }>;
      summary: {
        settlementConfirmedPendingTotal: number;
        settlementScheduledTotal: number;
        settlementProcessingTotal: number;
        settlementSettledTotal: number;
        settlementFailedTotal: number;
        settlementFailedCount: number;
      };
    };

    const byKey = new Map(wsJson.rows.map((r) => [r.key, r]));
    // Legacy row without batch proof was NOT kept as settled despite old paidAt (> 60 days!)
    expect(byKey.get("ref:unbatched")?.settlementStatus).toBe("payment_confirmed");
    expect(byKey.get("ref:scheduled")?.settlementStatus).toBe("scheduled");
    expect(byKey.get("ref:scheduled")?.settlementBatchId).toBe("BATCH-SCHED");
    expect(byKey.get("ref:processing")?.settlementStatus).toBe("processing");
    expect(byKey.get("ref:completed")?.settlementStatus).toBe("completed");
    expect(byKey.get("ref:failed")?.settlementStatus).toBe("failed");
    expect(byKey.get("ref:failed")?.settlementFailureReason).toBe("Invalid bank routing");

    const expectedNet = computeSharedFeeSplit(12000).netSettlement;
    expect(wsJson.summary.settlementConfirmedPendingTotal).toBe(expectedNet);
    expect(wsJson.summary.settlementScheduledTotal).toBe(expectedNet);
    expect(wsJson.summary.settlementProcessingTotal).toBe(expectedNet);
    expect(wsJson.summary.settlementSettledTotal).toBe(expectedNet);
    expect(wsJson.summary.settlementFailedTotal).toBe(expectedNet);
    expect(wsJson.summary.settlementFailedCount).toBe(1);

    // Webhook settlement.success updates BATCH-PROC -> completed
    const webhookBody = JSON.stringify({
      event: "settlement.success",
      data: {
        id: "BATCH-PROC",
        status: "success",
        settlement_date: "2026-12-09T15:00:00.000Z",
        subaccount: { subaccount_code: subaccountCode },
      },
    });
    const sig = crypto.createHmac("sha512", paystackKey).update(webhookBody).digest("hex");
    const whRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/webhooks/paystack", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-paystack-signature": sig,
        },
        body: webhookBody,
      }),
    );
    expect(whRes?.status).toBe(200);

    const updatedWs = await getTenantPaymentsWorkspace(merchantId);
    expect(updatedWs.transactions["ref:processing"]?.settlementStatus).toBe("completed");
    expect(updatedWs.transactions["ref:processing"]?.settledAt).toBe("2026-12-09T15:00:00.000Z");
    // Unbatched payment remains payment_confirmed!
    expect(updatedWs.transactions["ref:unbatched"]?.settlementStatus).toBe("payment_confirmed");

    // Manual reconcile endpoint succeeds and returns current batches
    const syncRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/payments/settlements/reconcile", {
        method: "POST",
        headers: { Authorization: "Bearer test-token" },
      }),
    );
    expect(syncRes?.status).toBe(200);
    const syncJson = (await syncRes!.json()) as {
      ok?: boolean;
      settlements?: Array<{ id: string }>;
    };
    expect(syncJson.ok).toBe(true);
    expect(syncJson.settlements?.length).toBe(4);
  });
});
