import {
  isConfirmedSettlementStatus,
  mapPaystackSettlementStatus,
  type CanonicalSettlementStatus,
} from "./payments-ledger";
import type { PaymentRecord } from "./storefront-types";

export interface PaystackSettlementSubaccountRef {
  subaccount_code?: string | null;
  business_name?: string | null;
  settlement_bank?: string | null;
  account_number?: string | null;
}

export interface PaystackSettlementApiRecord {
  id?: number | string | null;
  status?: string | null;
  total_amount?: number | null;
  effective_amount?: number | null;
  total_fees?: number | null;
  deductions?: number | null;
  settlement_date?: string | null;
  subaccount?: string | PaystackSettlementSubaccountRef | null;
  failure_reason?: string | null;
  reason?: string | null;
  message?: string | null;
}

export interface PaystackSettlementTransactionRecord {
  id?: number | string | null;
  reference?: string | null;
  amount?: number | null;
  status?: string | null;
  paid_at?: string | null;
  subaccount?: string | PaystackSettlementSubaccountRef | null;
}

export function extractPaystackSettlementSubaccountCode(
  subaccount: string | PaystackSettlementSubaccountRef | null | undefined,
): string {
  if (!subaccount) return "";
  if (typeof subaccount === "string") return subaccount.trim();
  return typeof subaccount.subaccount_code === "string" ? subaccount.subaccount_code.trim() : "";
}

export function extractPaystackSettlementFailureReason(
  settlement: PaystackSettlementApiRecord,
): string {
  const raw =
    (typeof settlement.failure_reason === "string" && settlement.failure_reason.trim()) ||
    (typeof settlement.reason === "string" && settlement.reason.trim()) ||
    (typeof settlement.message === "string" && settlement.message.trim()) ||
    "Paystack settlement payout failed.";
  return raw.slice(0, 300);
}

export function applyPaystackSettlementToTransactions(params: {
  transactions: Record<string, PaymentRecord>;
  settlement: PaystackSettlementApiRecord;
  batchTransactions?: PaystackSettlementTransactionRecord[] | undefined;
  expectedSubaccountCode?: string | undefined;
  nowIso?: string | undefined;
}): {
  transactions: Record<string, PaymentRecord>;
  matchedKeys: string[];
  changedKeys: string[];
  targetStatus: Exclude<CanonicalSettlementStatus, "pending" | "payment_confirmed"> | null;
} {
  const settlementId = String(params.settlement.id ?? "").trim();
  if (!settlementId) {
    return {
      transactions: params.transactions,
      matchedKeys: [],
      changedKeys: [],
      targetStatus: null,
    };
  }

  const expectedSubaccount = (params.expectedSubaccountCode || "").trim().toLowerCase();
  const batchSubaccount = extractPaystackSettlementSubaccountCode(
    params.settlement.subaccount,
  ).toLowerCase();

  if (expectedSubaccount && batchSubaccount && batchSubaccount !== expectedSubaccount) {
    return {
      transactions: params.transactions,
      matchedKeys: [],
      changedKeys: [],
      targetStatus: null,
    };
  }

  const targetStatus = mapPaystackSettlementStatus(params.settlement.status);
  const nowIso = params.nowIso || new Date().toISOString();
  const settlementDate =
    typeof params.settlement.settlement_date === "string"
      ? params.settlement.settlement_date.trim()
      : "";
  const failureReason =
    targetStatus === "failed" ? extractPaystackSettlementFailureReason(params.settlement) : "";

  const matchedRefs = new Set<string>();
  for (const item of params.batchTransactions ?? []) {
    const ref = typeof item.reference === "string" ? item.reference.trim().toLowerCase() : "";
    if (!ref) continue;
    const itemSubaccount = extractPaystackSettlementSubaccountCode(item.subaccount).toLowerCase();
    if (expectedSubaccount && itemSubaccount && itemSubaccount !== expectedSubaccount) {
      continue;
    }
    matchedRefs.add(ref);
  }

  let nextTransactions = params.transactions;
  const matchedKeys: string[] = [];
  const changedKeys: string[] = [];

  for (const [key, tx] of Object.entries(params.transactions)) {
    if (tx.status !== "confirmed" && tx.status !== "overpaid") {
      continue;
    }

    const txRef = (tx.reference || "").trim().toLowerCase();
    const txBatchId = (tx.settlementBatchId || "").trim();
    const matchedByBatch = txBatchId !== "" && txBatchId === settlementId;
    const matchedByRef = txRef !== "" && matchedRefs.has(txRef);

    if (!matchedByBatch && !matchedByRef) {
      continue;
    }

    // Preserve already-confirmed completed settlements from another batch unless this is the same batch.
    if (
      !matchedByBatch &&
      txBatchId &&
      txBatchId !== settlementId &&
      isConfirmedSettlementStatus(tx.settlementStatus) &&
      tx.settledAt
    ) {
      continue;
    }

    matchedKeys.push(key);

    const nextScheduledAt =
      targetStatus === "scheduled" || targetStatus === "processing"
        ? settlementDate || tx.settlementScheduledAt
        : tx.settlementScheduledAt;
    const nextSettledAt =
      targetStatus === "completed" ? settlementDate || tx.settledAt || nowIso : undefined;

    const alreadySame =
      tx.settlementStatus === targetStatus &&
      txBatchId === settlementId &&
      (nextScheduledAt || "") === (tx.settlementScheduledAt || "") &&
      (nextSettledAt || "") === (tx.settledAt || "") &&
      failureReason === (tx.settlementFailureReason || "");

    if (alreadySame) {
      continue;
    }

    if (nextTransactions === params.transactions) {
      nextTransactions = { ...params.transactions };
    }

    const updated: PaymentRecord = {
      ...tx,
      settlementStatus: targetStatus,
      settlementBatchId: settlementId,
      ...(nextScheduledAt ? { settlementScheduledAt: nextScheduledAt } : {}),
      ...(nextSettledAt ? { settledAt: nextSettledAt } : {}),
      updatedAt: nowIso,
    };

    if (targetStatus !== "completed") {
      delete updated.settledAt;
    }
    if (targetStatus === "failed") {
      updated.settlementFailureReason = failureReason;
    } else {
      delete updated.settlementFailureReason;
    }

    nextTransactions[key] = updated;
    changedKeys.push(key);
  }

  return {
    transactions: nextTransactions,
    matchedKeys,
    changedKeys,
    targetStatus,
  };
}

/**
 * Repairs legacy rows where settlementStatus was set to "settled"/"processing"/"scheduled"
 * by elapsed-time estimation without an actual Paystack settlement batch or confirmation timestamp.
 */
export function normalizeUnconfirmedSettlementRecords(
  transactions: Record<string, PaymentRecord>,
  nowIso = new Date().toISOString(),
): {
  transactions: Record<string, PaymentRecord>;
  changedKeys: string[];
} {
  let nextTransactions = transactions;
  const changedKeys: string[] = [];

  for (const [key, tx] of Object.entries(transactions)) {
    const isPaid = tx.status === "confirmed" || tx.status === "overpaid";
    const hasBatch = Boolean((tx.settlementBatchId || "").trim());
    const hasSettledAt = Boolean((tx.settledAt || "").trim());

    if (!isPaid && tx.settlementStatus !== "pending") {
      if (nextTransactions === transactions) nextTransactions = { ...transactions };
      const cleaned: PaymentRecord = { ...tx, settlementStatus: "pending", updatedAt: nowIso };
      delete cleaned.settledAt;
      nextTransactions[key] = cleaned;
      changedKeys.push(key);
      continue;
    }

    if (
      isPaid &&
      ((tx.settlementStatus === "settled" && !hasBatch && !hasSettledAt) ||
        (tx.settlementStatus === "completed" && !hasBatch && !hasSettledAt) ||
        (tx.settlementStatus === "processing" && !hasBatch) ||
        (tx.settlementStatus === "scheduled" && !hasBatch) ||
        tx.settlementStatus === "pending")
    ) {
      if (nextTransactions === transactions) nextTransactions = { ...transactions };
      const cleaned: PaymentRecord = {
        ...tx,
        settlementStatus: "payment_confirmed",
        updatedAt: nowIso,
      };
      delete cleaned.settledAt;
      nextTransactions[key] = cleaned;
      changedKeys.push(key);
    }
  }

  return { transactions: nextTransactions, changedKeys };
}
