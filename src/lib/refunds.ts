import type { OrderRefundFlag } from "./storefront-types";

export interface RefundablePaymentState {
  amountPaid: number;
  refundAmount: number;
  refundStatus: OrderRefundFlag;
}

export function remainingRefundableAmount(
  payment: Pick<RefundablePaymentState, "amountPaid" | "refundAmount">,
): number {
  return Math.max(0, payment.amountPaid - Math.max(0, payment.refundAmount));
}

export function validateRefundRequest(
  payment: RefundablePaymentState,
  request: { amount: number; refundType: "partial" | "full" },
): { ok: true; remaining: number } | { ok: false; error: string } {
  if (payment.refundStatus === "requested" || payment.refundStatus === "pending") {
    return { ok: false, error: "A refund is already awaiting Paystack confirmation." };
  }
  if (!Number.isInteger(payment.amountPaid) || payment.amountPaid <= 0) {
    return { ok: false, error: "Only provider-confirmed payments can be refunded online." };
  }
  const remaining = remainingRefundableAmount(payment);
  if (remaining <= 0) {
    return { ok: false, error: "This payment has no remaining refundable balance." };
  }
  if (!Number.isInteger(request.amount) || request.amount <= 0) {
    return { ok: false, error: "Enter a valid refund amount." };
  }
  if (request.amount > remaining) {
    return {
      ok: false,
      error: `Refund amount exceeds the remaining refundable balance of ₦${remaining.toLocaleString("en-US")}.`,
    };
  }
  if (request.refundType === "full" && request.amount !== remaining) {
    return {
      ok: false,
      error: `A full refund must equal the remaining balance of ₦${remaining.toLocaleString("en-US")}.`,
    };
  }
  return { ok: true, remaining };
}

export function reconcileConfirmedRefund(params: {
  amountPaid: number;
  confirmedRefundAmount: number;
  providerConfirmationAmount: number;
}): { refundAmount: number; refundStatus: "partial" | "refunded" } {
  const refundAmount = Math.min(
    Math.max(0, params.amountPaid),
    Math.max(0, params.confirmedRefundAmount) + Math.max(0, params.providerConfirmationAmount),
  );
  return {
    refundAmount,
    refundStatus:
      refundAmount >= params.amountPaid && params.amountPaid > 0 ? "refunded" : "partial",
  };
}
