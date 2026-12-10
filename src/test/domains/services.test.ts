import { describe, expect, it } from "vitest";
import { applyRefundOutcome } from "../../server/domains/payments/service";
import { parseAppealMessage } from "../../server/domains/platform/service";
import type { PaymentRecord } from "../../lib/storefront-types";

const NOW = "2026-12-10T12:00:00.000Z";
const paid = (over: Partial<PaymentRecord> = {}) =>
  ({ key: "k1", reference: "ref", amountPaid: 10000, refundAmount: 0, refundPendingAmount: 4000, refundConfirmationIds: [], ...over }) as unknown as PaymentRecord;

describe("payments service: applyRefundOutcome", () => {
  it("confirms a partial refund once", () => {
    const next = applyRefundOutcome(paid(), { kind: "processed", amount: 4000, providerRefundId: "77" }, NOW)!;
    expect(next.refundStatus).toBe("partial");
    expect(next.refundAmount).toBe(4000);
    expect(next.refundPendingAmount).toBe(0);
    expect(applyRefundOutcome(next, { kind: "processed", amount: 4000, providerRefundId: "77" }, NOW)).toBeNull();
  });
  it("marks a full refund as refunded", () => {
    const next = applyRefundOutcome(paid({ refundPendingAmount: 10000 }), { kind: "processed", amount: 10000, providerRefundId: "9" }, NOW)!;
    expect(next.refundStatus).toBe("refunded");
  });
  it("records a failure and releases the held amount", () => {
    const next = applyRefundOutcome(paid(), { kind: "failed", amount: 0, providerRefundId: "", failure: "Card closed" }, NOW)!;
    expect(next.refundStatus).toBe("failed");
    expect(next.refundPendingAmount).toBe(0);
    expect(next.refundFailureReason).toBe("Card closed");
  });
  it("ignores an outcome with nothing to apply", () => {
    expect(applyRefundOutcome(paid({ refundPendingAmount: 0 }), { kind: "processed", amount: 0, providerRefundId: "1" }, NOW)).toBeNull();
  });
});

describe("platform service: parseAppealMessage", () => {
  it("rejects appeals shorter than 10 characters", () => {
    expect(parseAppealMessage({ message: "  too short" .slice(0, 9) })).toHaveProperty("error");
    expect(parseAppealMessage(null)).toHaveProperty("error");
  });
  it("accepts and trims a real appeal", () => {
    expect(parseAppealMessage({ message: "  Please review my store  " })).toEqual({ message: "Please review my store" });
  });
});
