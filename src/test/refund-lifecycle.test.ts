import { describe, expect, it } from "vitest";
import {
  reconcileConfirmedRefund,
  remainingRefundableAmount,
  validateRefundRequest,
} from "../lib/refunds";

const paid = { amountPaid: 10000, refundAmount: 0, refundStatus: "none" as const };

describe("refund lifecycle accounting", () => {
  it("uses amount paid minus confirmed refunds as the remaining balance", () => {
    expect(remainingRefundableAmount({ amountPaid: 10000, refundAmount: 3000 })).toBe(7000);
    expect(remainingRefundableAmount({ amountPaid: 10000, refundAmount: 10000 })).toBe(0);
  });

  it("never uses a larger order amount to increase the refundable balance", () => {
    const result = validateRefundRequest(paid, { amount: 10001, refundType: "partial" });
    expect(result).toEqual({
      ok: false,
      error: "Refund amount exceeds the remaining refundable balance of ₦10,000.",
    });
  });

  it("rejects repeated attempts while provider confirmation is pending", () => {
    expect(
      validateRefundRequest(
        { ...paid, refundStatus: "pending" },
        { amount: 1000, refundType: "partial" },
      ),
    ).toEqual({ ok: false, error: "A refund is already awaiting Paystack confirmation." });
  });

  it("requires a full refund to equal the remaining balance", () => {
    expect(
      validateRefundRequest(
        { ...paid, refundAmount: 3000 },
        { amount: 6000, refundType: "full" },
      ),
    ).toEqual({
      ok: false,
      error: "A full refund must equal the remaining balance of ₦7,000.",
    });
  });

  it("accumulates provider-confirmed partial refunds without counting pending requests", () => {
    expect(
      reconcileConfirmedRefund({
        amountPaid: 10000,
        confirmedRefundAmount: 3000,
        providerConfirmationAmount: 2000,
      }),
    ).toEqual({ refundAmount: 5000, refundStatus: "partial" });
  });

  it("marks a payment refunded only when confirmed refunds equal amount paid", () => {
    expect(
      reconcileConfirmedRefund({
        amountPaid: 10000,
        confirmedRefundAmount: 3000,
        providerConfirmationAmount: 7000,
      }),
    ).toEqual({ refundAmount: 10000, refundStatus: "refunded" });
  });
});
