import { rm } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  buildAutomaticReceiptMessage,
  buildPaymentNudgeMessage,
  buildReconciliationCsv,
  computeSettlementStatus,
  computeSharedFeeSplit,
  isPaymentCompletedStatus,
  matchPaymentStatus,
} from "../lib/payments-ledger";
import type { PaymentRecord } from "../lib/storefront-types";
import { handleApiRequest } from "../server/api.server";
import {
  getPendingOrderByReference,
  recordStorefrontCheckoutBundle,
  upsertStorefront,
} from "../server/storefront-store.server";

describe("payments ledger & shared subaccount split math", () => {
  it("computes shared 50/50 split of platform + Paystack fees accurately", () => {
    const zero = computeSharedFeeSplit(0);
    expect(zero.checkoutAmount).toBe(0);
    expect(zero.netSettlement).toBe(0);

    // Order under ₦2,500 waives Paystack ₦100 flat surcharge
    const small = computeSharedFeeSplit(2000);
    expect(small.platformFee).toBe(30); // 1.5%
    expect(small.providerFee).toBe(30); // 1.5%
    expect(small.totalFees).toBe(60);
    expect(small.customerFeeShare).toBe(30);
    expect(small.sellerFeeShare).toBe(30);
    expect(small.checkoutAmount).toBe(2030);
    expect(small.netSettlement).toBe(1970);
    expect(small.checkoutAmount - small.totalFees).toBe(small.netSettlement);

    // Standard Naira order (₦25,000)
    const standard = computeSharedFeeSplit(25000);
    expect(standard.platformFee).toBe(375);
    expect(standard.providerFee).toBe(475); // 375 + 100
    expect(standard.totalFees).toBe(850);
    expect(standard.customerFeeShare).toBe(425);
    expect(standard.sellerFeeShare).toBe(425);
    expect(standard.checkoutAmount).toBe(25425);
    expect(standard.netSettlement).toBe(24575);
    expect(standard.checkoutAmount - standard.totalFees).toBe(standard.netSettlement);

    // Large order (₦300,000) caps Paystack fee at ₦2,000
    const large = computeSharedFeeSplit(300000);
    expect(large.providerFee).toBe(2000);
    expect(large.checkoutAmount - large.totalFees).toBe(large.netSettlement);
  });

  it("matches all 5 Paystack confirmation statuses cleanly", () => {
    expect(
      matchPaymentStatus({
        amountPaid: 0,
        expectedCheckoutAmount: 25425,
        orderAmount: 25000,
        paystackStatus: "pending",
      }),
    ).toEqual({ status: "awaiting", balanceDue: 25425, overpaidBy: 0 });

    // Confirmed on checkoutAmount and on exact orderAmount (±₦5 tolerance)
    expect(
      matchPaymentStatus({
        amountPaid: 25425,
        expectedCheckoutAmount: 25425,
        orderAmount: 25000,
        paystackStatus: "success",
      }).status,
    ).toBe("confirmed");

    expect(
      matchPaymentStatus({
        amountPaid: 25000,
        expectedCheckoutAmount: 25425,
        orderAmount: 25000,
        paystackStatus: "success",
      }).status,
    ).toBe("confirmed");

    // Part-paid
    expect(
      matchPaymentStatus({
        amountPaid: 15000,
        expectedCheckoutAmount: 25425,
        orderAmount: 25000,
        paystackStatus: "success",
      }),
    ).toEqual({ status: "part-paid", balanceDue: 10425, overpaidBy: 0 });

    // Overpaid
    expect(
      matchPaymentStatus({
        amountPaid: 28000,
        expectedCheckoutAmount: 25425,
        orderAmount: 25000,
        paystackStatus: "success",
      }),
    ).toEqual({ status: "overpaid", balanceDue: 0, overpaidBy: 2575 });

    // Expired via provider status or timestamp
    expect(
      matchPaymentStatus({
        amountPaid: 0,
        expectedCheckoutAmount: 25425,
        orderAmount: 25000,
        paystackStatus: "abandoned",
      }).status,
    ).toBe("expired");

    expect(
      matchPaymentStatus({
        amountPaid: 0,
        expectedCheckoutAmount: 25425,
        orderAmount: 25000,
        expiresAt: "2020-01-01T00:00:00.000Z",
        nowMs: Date.parse("2026-01-01T00:00:00.000Z"),
      }).status,
    ).toBe("expired");

    // Orders without a generated payment link must remain awaiting, never expired.
    expect(
      matchPaymentStatus({
        amountPaid: 0,
        expectedCheckoutAmount: 13278,
        orderAmount: 13000,
        expiresAt: "2020-01-01T00:00:00.000Z",
        hasPaymentLink: false,
        nowMs: Date.parse("2026-01-01T00:00:00.000Z"),
      }).status,
    ).toBe("awaiting");

    // Completed status guard for hiding Generate link buttons
    expect(isPaymentCompletedStatus("confirmed")).toBe(true);
    expect(isPaymentCompletedStatus("overpaid")).toBe(true);
    expect(isPaymentCompletedStatus("awaiting", "paid")).toBe(true);
    expect(isPaymentCompletedStatus("awaiting", "delivered")).toBe(true);
    expect(isPaymentCompletedStatus("part-paid", "awaiting")).toBe(false);
    expect(isPaymentCompletedStatus("expired", "awaiting")).toBe(false);
  });

  it("never infers bank settlement completion from elapsed time and requires provider confirmation", () => {
    expect(
      computeSettlementStatus({
        paymentStatus: "part-paid",
      }),
    ).toBe("pending");

    expect(
      computeSettlementStatus({
        paymentStatus: "confirmed",
      }),
    ).toBe("payment_confirmed");

    // Legacy "settled" without batch or settledAt proof must not be treated as completed.
    expect(
      computeSettlementStatus({
        paymentStatus: "confirmed",
        explicitStatus: "settled",
      }),
    ).toBe("payment_confirmed");

    expect(
      computeSettlementStatus({
        paymentStatus: "confirmed",
        explicitStatus: "scheduled",
        settlementBatchId: "STL-100",
      }),
    ).toBe("scheduled");

    expect(
      computeSettlementStatus({
        paymentStatus: "confirmed",
        explicitStatus: "processing",
        settlementBatchId: "STL-100",
      }),
    ).toBe("processing");

    expect(
      computeSettlementStatus({
        paymentStatus: "confirmed",
        explicitStatus: "completed",
        settlementBatchId: "STL-100",
        settledAt: "2026-01-02T12:00:00.000Z",
      }),
    ).toBe("completed");

    expect(
      computeSettlementStatus({
        paymentStatus: "confirmed",
        explicitStatus: "failed",
        settlementBatchId: "STL-100",
      }),
    ).toBe("failed");
  });

  it("builds automatic receipts, drafted unpaid nudges, and formula-safe reconciliation CSV", () => {
    const nudge = buildPaymentNudgeMessage({
      businessName: "Adanna Skincare",
      customerName: "Chidi Okafor",
      orderNumber: 1042,
      itemsSummary: "2x Glow Serum",
      status: "part-paid",
      checkoutAmount: 18500,
      amountPaid: 10000,
      paymentUrl: "https://checkout.paystack.com/xyz",
      invoiceUrl: "https://selliboo.com.ng/doc/tok_1042?type=invoice",
    });
    expect(nudge).toContain("Chidi");
    expect(nudge).toContain("#1042");
    expect(nudge).toContain("8,500");
    expect(nudge).toContain("View invoice: https://selliboo.com.ng/doc/tok_1042?type=invoice");

    const receipt = buildAutomaticReceiptMessage({
      businessName: "Adanna Skincare",
      customerName: "Chidi Okafor",
      orderNumber: 1042,
      itemsSummary: "2x Glow Serum",
      orderAmount: 18000,
      customerFeeShare: 500,
      amountPaid: 18500,
      reference: "OJA-1042-ABC123",
      paystackChannel: "bank_transfer",
      paidAt: "2026-01-02T12:00:00.000Z",
      receiptUrl: "https://selliboo.com.ng/doc/tok_1042?type=receipt",
    });
    expect(receipt).toContain("PAYMENT RECEIPT — Adanna Skincare");
    expect(receipt).toContain("OJA-1042-ABC123");
    expect(receipt).toContain("bank_transfer");
    expect(receipt).toContain(
      "Official receipt: https://selliboo.com.ng/doc/tok_1042?type=receipt",
    );

    const sampleRow: PaymentRecord = {
      key: "ord:1",
      orderNumber: 1042,
      customerName: "=SUM(A1:A2)",
      customerPhone: "08012345678",
      customerEmail: "",
      channel: "Website · Paystack",
      itemsSummary: "2x Glow Serum",
      orderAmount: 18000,
      platformFee: 270,
      providerFee: 370,
      customerFeeShare: 320,
      sellerFeeShare: 320,
      checkoutAmount: 18320,
      netSettlement: 17680,
      subaccountCode: "ACCT_demo123",
      reference: "OJA-1042-ABC123",
      paymentUrl: "https://checkout.paystack.com/xyz",
      amountPaid: 18320,
      status: "confirmed",
      paystackStatus: "success",
      paystackChannel: "card",
      receiptSent: true,
      receiptMessage: receipt,
      receiptChannel: "WhatsApp",
      nudgeDraft: "",
      settlementStatus: "settled",
      settlementBatchId: "",
      refundStatus: "none",
      refundAmount: 0,
      refundReference: "",
      refundReason: "",
      createdAt: "2026-01-02T12:00:00.000Z",
      updatedAt: "2026-01-02T12:00:00.000Z",
    };

    const csv = buildReconciliationCsv([sampleRow]);
    expect(csv).toContain("Order #,Customer");
    expect(csv).toContain("'=SUM(A1:A2)");
    expect(csv).toContain("ACCT_demo123");
  });

  it("verifies Paystack callback references case-insensitively and refuses metadata-only recovery", async () => {
    const userId = "test_user_pay_verify";
    const slug = `pay-shop-${Date.now().toString(36)}`;
    const refDirect = "OJA-1009-AABBCC";
    const refRecovered = "OJA-1010-DDEEFF";
    const prevKey = process.env["PAYSTACK_SECRET_KEY"];
    const prevServiceRoleKey = process.env["SUPABASE_SERVICE_ROLE_KEY"];
    const originalFetch = globalThis.fetch;

    try {
      delete process.env["SUPABASE_SERVICE_ROLE_KEY"];
      process.env["PAYSTACK_SECRET_KEY"] = "sk_test_vitest_dummy";
      await upsertStorefront({
        slug,
        userId,
        businessName: "Kemi Studio",
        businessType: "Beauty",
        headline: "Kemi Studio",
        about: "Beauty products",
        whatsappPhone: "2348012345678",
        deliveryNote: "",
        published: true,
        products: [],
        sections: [],
      });

      const feeSplit = computeSharedFeeSplit(15000);
      const nowIso = new Date().toISOString();
      await recordStorefrontCheckoutBundle({
        pendingOrder: {
          id: "ord_direct_1009",
          slug,
          userId,
          orderNumber: 1009,
          customerName: "Tolu Adeyemi",
          customerPhone: "08022223333",
          deliveryAddress: "14 Admiralty Way",
          itemsSummary: "1 × Whipped Shea",
          total: 15000,
          status: "awaiting",
          channel: "Website · Paystack",
          paymentReference: refDirect,
          createdAt: nowIso,
          syncedToSupabase: false,
        },
        paymentRecord: {
          key: "ref:ord_direct_1009",
          orderNumber: 1009,
          customerName: "Tolu Adeyemi",
          customerPhone: "08022223333",
          customerEmail: "",
          channel: "Website · Paystack",
          itemsSummary: "1 × Whipped Shea",
          orderAmount: 15000,
          platformFee: feeSplit.platformFee,
          providerFee: feeSplit.providerFee,
          customerFeeShare: feeSplit.customerFeeShare,
          sellerFeeShare: feeSplit.sellerFeeShare,
          checkoutAmount: feeSplit.checkoutAmount,
          netSettlement: feeSplit.netSettlement,
          subaccountCode: "",
          reference: refDirect,
          paymentUrl: "https://checkout.paystack.com/direct",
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
          createdAt: nowIso,
          updatedAt: nowIso,
        },
        inquiry: {
          id: "inq_1009",
          slug,
          userId,
          customerName: "Tolu Adeyemi",
          customerPhone: "08022223333",
          channel: "Website",
          sectionTitle: "Order #1009",
          body: "Order #1009",
          createdAt: nowIso,
          syncedToSupabase: false,
        },
      });

      const foundCaseInsensitive = await getPendingOrderByReference(refDirect.toLowerCase());
      expect(foundCaseInsensitive?.orderNumber).toBe(1009);

      globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const u = typeof input === "string" ? input : input.toString();
        if (u.includes("/storage/v1/")) return originalFetch(input, init);
        if (u.includes(encodeURIComponent(refRecovered))) {
          return new Response(
            JSON.stringify({
              status: true,
              data: {
                status: "success",
                amount: feeSplit.checkoutAmount * 100,
                reference: refRecovered,
                channel: "card",
                paid_at: nowIso,
                customer: { email: "buyer@example.com" },
                metadata: {
                  slug,
                  userId,
                  orderId: "ord_rec_1010",
                  orderNumber: 1010,
                  customerName: "Sade Balogun",
                  customerPhone: "08033334444",
                  deliveryAddress: "Lekki Phase 1",
                  itemsSummary: "2 × Rose Water",
                  orderAmount: 15000,
                },
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(JSON.stringify({ status: false, message: "Not found" }), {
          status: 404,
          headers: { "content-type": "application/json" },
        });
      }) as typeof fetch;

      // A reference with no stored payment intent is never recovered from provider metadata
      const verifyRes = await handleApiRequest(
        new Request(
          `https://${slug}.selliboo.com.ng/api/payments/verify?trxref=${encodeURIComponent(refRecovered)}&slug=${encodeURIComponent(slug)}`,
        ),
      );
      expect(verifyRes?.status).toBe(404);
      expect(await getPendingOrderByReference(refRecovered)).toBeNull();

      // Truly unknown reference still returns 404
      const missingRes = await handleApiRequest(
        new Request(
          `https://selliboo.com.ng/api/payments/verify?reference=OJA-9999-UNKNOWN&slug=${encodeURIComponent(slug)}`,
        ),
      );
      expect(missingRes?.status).toBe(404);
    } finally {
      globalThis.fetch = originalFetch;
      if (prevKey === undefined) {
        delete process.env["PAYSTACK_SECRET_KEY"];
      } else {
        process.env["PAYSTACK_SECRET_KEY"] = prevKey;
      }
      if (prevServiceRoleKey === undefined) {
        delete process.env["SUPABASE_SERVICE_ROLE_KEY"];
      } else {
        process.env["SUPABASE_SERVICE_ROLE_KEY"] = prevServiceRoleKey;
      }
      await rm(path.resolve(process.cwd(), ".oja-data"), { recursive: true, force: true });
    }
  });
});
