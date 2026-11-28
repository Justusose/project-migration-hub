import { describe, expect, it } from "vitest";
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

    // Completed status guard for hiding Generate link buttons
    expect(isPaymentCompletedStatus("confirmed")).toBe(true);
    expect(isPaymentCompletedStatus("overpaid")).toBe(true);
    expect(isPaymentCompletedStatus("awaiting", "paid")).toBe(true);
    expect(isPaymentCompletedStatus("awaiting", "delivered")).toBe(true);
    expect(isPaymentCompletedStatus("part-paid", "awaiting")).toBe(false);
    expect(isPaymentCompletedStatus("expired", "awaiting")).toBe(false);
  });

  it("computes bank settlement transition across payout schedules", () => {
    expect(
      computeSettlementStatus({
        paymentStatus: "part-paid",
        paidAt: "2026-01-01T10:00:00.000Z",
        payoutSchedule: "daily",
      }),
    ).toBe("pending");

    expect(
      computeSettlementStatus({
        paymentStatus: "confirmed",
        paidAt: "2026-01-01T10:00:00.000Z",
        payoutSchedule: "daily",
        nowMs: Date.parse("2026-01-01T20:00:00.000Z"),
      }),
    ).toBe("processing");

    expect(
      computeSettlementStatus({
        paymentStatus: "confirmed",
        paidAt: "2026-01-01T10:00:00.000Z",
        payoutSchedule: "daily",
        nowMs: Date.parse("2026-01-02T12:00:00.000Z"),
      }),
    ).toBe("settled");

    expect(
      computeSettlementStatus({
        paymentStatus: "confirmed",
        paidAt: "2026-01-01T10:00:00.000Z",
        payoutSchedule: "weekly",
        nowMs: Date.parse("2026-01-03T12:00:00.000Z"),
      }),
    ).toBe("processing");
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
});
