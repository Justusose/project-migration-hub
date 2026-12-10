// Payment business rules with no I/O; handlers.ts loads and saves the records.
import { reconcileConfirmedRefund } from "../../../lib/refunds";
import type { PaymentRecord } from "../../../lib/storefront-types";

export interface RefundOutcome {
  kind: "processed" | "failed";
  amount: number;
  providerRefundId: string;
  failure?: string | undefined;
}

/**
 * Applies one Paystack refund outcome to a stored payment. Returns the updated
 * payment, or null when the outcome is a duplicate or carries nothing to apply.
 */
export function applyRefundOutcome(
  entry: PaymentRecord,
  outcome: RefundOutcome,
  now: string,
): PaymentRecord | null {
  if (outcome.kind === "failed") {
    return {
      ...entry,
      refundStatus: "failed",
      refundPendingAmount: 0,
      refundFailureReason: outcome.failure || "Paystack marked the refund as failed.",
      updatedAt: now,
    };
  }
  const confirmationId = outcome.providerRefundId
    ? `PS-RFND-${outcome.providerRefundId}`
    : entry.refundReference;
  const confirmedIds = entry.refundConfirmationIds ?? [];
  if (confirmationId && confirmedIds.includes(confirmationId)) return null;
  const confirmationAmount = outcome.amount || (entry.refundPendingAmount ?? 0);
  if (confirmationAmount <= 0) return null;
  if (!outcome.providerRefundId && (entry.refundPendingAmount ?? 0) <= 0 && entry.refundAmount > 0) {
    return null;
  }
  const confirmed = reconcileConfirmedRefund({
    amountPaid: entry.amountPaid,
    confirmedRefundAmount: entry.refundAmount,
    providerConfirmationAmount: confirmationAmount,
  });
  return {
    ...entry,
    refundStatus: confirmed.refundStatus,
    refundAmount: confirmed.refundAmount,
    refundPendingAmount: 0,
    refundReference: confirmationId || entry.refundReference,
    refundConfirmationIds: confirmationId ? [...confirmedIds, confirmationId].slice(-50) : confirmedIds,
    refundFailureReason: "",
    refundedAt: now,
    updatedAt: now,
  };
}

/** Client key wins; otherwise identical submissions within one minute share a key. */
export function refundIdempotencyKey(p: {
  clientKey?: string | undefined;
  paymentKey: string;
  amount: number;
  alreadyRefunded: number;
  nowMs: number;
}): string {
  return p.clientKey || `auto:${p.paymentKey}:${p.amount}:${p.alreadyRefunded}:${Math.floor(p.nowMs / 60_000)}`;
}

/** Reply for a refund the ledger already holds (status processed, pending or unknown). */
export function duplicateRefundReply(r: { id: string; status: string; providerRefundId?: string | null | undefined }) {
  return {
    status: r.status === "processed" ? 200 : 202,
    body: {
      paystackSynced: r.status !== "unknown",
      refundReference: r.providerRefundId ? `PS-RFND-${r.providerRefundId}` : `RFND-${r.id}`,
      confirmationStatus: r.status === "processed" ? "processed" : r.status === "unknown" ? "unknown" : "pending",
      duplicate: true,
    },
  } as const;
}
