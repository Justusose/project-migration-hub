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

import { duplicateRefundReply, refundIdempotencyKey } from "../../server/domains/payments/service";
import { drainLimit } from "../../server/domains/webhooks/service";

describe("payments service: refund duplicates", () => {
  it("uses the client key when given, otherwise one key per minute", () => {
    expect(refundIdempotencyKey({ clientKey: "c1", paymentKey: "k", amount: 5, alreadyRefunded: 0, nowMs: 0 })).toBe("c1");
    const a = refundIdempotencyKey({ paymentKey: "k", amount: 5, alreadyRefunded: 0, nowMs: 60_000 });
    expect(refundIdempotencyKey({ paymentKey: "k", amount: 5, alreadyRefunded: 0, nowMs: 119_999 })).toBe(a);
    expect(refundIdempotencyKey({ paymentKey: "k", amount: 5, alreadyRefunded: 0, nowMs: 120_000 })).not.toBe(a);
  });
  it("answers 200 for processed and 202 for pending or unknown", () => {
    expect(duplicateRefundReply({ id: "1", status: "processed", providerRefundId: "9" })).toMatchObject({ status: 200, body: { refundReference: "PS-RFND-9" } });
    expect(duplicateRefundReply({ id: "1", status: "unknown" })).toMatchObject({ status: 202, body: { paystackSynced: false, refundReference: "RFND-1" } });
  });
});

describe("webhooks service: drainLimit", () => {
  it("clamps to 1..200 with a default of 100", () => {
    expect(drainLimit(null)).toBe(100);
    expect(drainLimit("500")).toBe(200);
    expect(drainLimit("0")).toBe(1);
    expect(drainLimit("abc")).toBe(100);
  });
});
