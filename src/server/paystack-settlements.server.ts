import crypto from "node:crypto";
import { createTimelineEvent } from "../lib/orders-pipeline";
import { mapPaystackSettlementStatus, type PaystackSettlementItem } from "../lib/payments-ledger";
import {
  applyPaystackSettlementToTransactions,
  extractPaystackSettlementFailureReason,
  extractPaystackSettlementSubaccountCode,
  normalizeUnconfirmedSettlementRecords,
  type PaystackSettlementApiRecord,
  type PaystackSettlementTransactionRecord,
} from "../lib/paystack-settlements";
import {
  formatNaira,
  type PaymentRecord,
  type TenantPaymentsWorkspace,
} from "../lib/storefront-types";
import {
  findMerchantUserIdBySubaccountCode,
  getVerifiedMerchantPayoutAccount,
} from "./payout-accounts.server";
import {
  getPendingOrderByReference,
  getTenantPaymentsWorkspace,
  updateTenantOrdersWorkspace,
  updateTenantPaymentsWorkspace,
} from "./storefront-store.server";

const MAX_BATCH_TX_FETCHES = 10;

async function fetchPaystackSettlementTransactions(params: {
  settlementId: string;
  paystackKey: string;
}): Promise<PaystackSettlementTransactionRecord[] | null> {
  if (!params.paystackKey || !params.settlementId) return null;
  try {
    const res = await fetch(
      `https://api.paystack.co/settlement/${encodeURIComponent(params.settlementId)}/transactions?perPage=100`,
      { headers: { Authorization: `Bearer ${params.paystackKey}` } },
    );
    if (!res.ok) return null;
    const json = (await res.json()) as {
      status?: boolean;
      data?: PaystackSettlementTransactionRecord[];
    };
    if (!json.status || !Array.isArray(json.data)) return null;
    return json.data;
  } catch {
    return null;
  }
}

async function appendSettlementTimelineEvents(params: {
  userId: string;
  transitions: Array<{
    key: string;
    record: PaymentRecord;
  }>;
}): Promise<void> {
  if (params.transitions.length === 0) return;
  await updateTenantOrdersWorkspace(params.userId, (cur) => {
    let nextRecords: typeof cur.records | null = null;
    const now = new Date().toISOString();
    for (const { key, record } of params.transitions) {
      if (record.settlementStatus !== "completed" && record.settlementStatus !== "failed") {
        continue;
      }
      const ord = cur.records[key];
      if (!ord) continue;
      const batchTag = record.settlementBatchId ? `Batch #${record.settlementBatchId}` : "Paystack";
      const label =
        record.settlementStatus === "completed"
          ? `Paystack confirmed settlement completed (${batchTag} · ${formatNaira(record.netSettlement)})`
          : `Paystack settlement failed (${batchTag}): ${record.settlementFailureReason || "Payout failed"}`;
      if (!nextRecords) nextRecords = { ...cur.records };
      nextRecords[key] = {
        ...ord,
        timeline: [createTimelineEvent("payment", label, "auto", now), ...ord.timeline].slice(
          0,
          120,
        ),
        updatedAt: now,
      };
    }
    if (!nextRecords) return cur;
    return {
      ...cur,
      records: nextRecords,
      updatedAt: now,
    };
  }).catch(() => undefined);
}

export async function reconcilePaystackSettlementsForMerchant(params: {
  userId: string;
  subaccountCode: string;
  paystackKey: string;
  bankName?: string | undefined;
  accountNumber?: string | undefined;
}): Promise<{
  paymentWorkspace: TenantPaymentsWorkspace;
  settlements: PaystackSettlementItem[];
  reconciledCount: number;
  syncError?: string;
}> {
  let paymentWs = await getTenantPaymentsWorkspace(params.userId);
  const settlements: PaystackSettlementItem[] = [];
  let syncError: string | undefined;

  const cleanSubaccount = params.subaccountCode.trim();
  const batchRecords: PaystackSettlementApiRecord[] = [];
  const batchTransactionsById = new Map<string, PaystackSettlementTransactionRecord[]>();

  if (params.paystackKey && /^ACCT_/i.test(cleanSubaccount)) {
    try {
      const sRes = await fetch(
        `https://api.paystack.co/settlement?subaccount=${encodeURIComponent(cleanSubaccount)}&perPage=20`,
        { headers: { Authorization: `Bearer ${params.paystackKey}` } },
      );
      if (sRes.ok) {
        const sJson = (await sRes.json()) as {
          status?: boolean;
          message?: string;
          data?: PaystackSettlementApiRecord[];
        };
        if (sJson.status === false) {
          syncError = sJson.message || "Paystack returned an unsuccessful settlement response.";
        } else {
          for (const item of sJson.data ?? []) {
            const batchId = String(item.id ?? crypto.randomUUID().slice(0, 8)).trim();
            const normalizedStatus = mapPaystackSettlementStatus(item.status);
            const totalNaira = Math.round((item.total_amount ?? 0) / 100);
            const dedNaira = Math.round(((item.total_fees ?? 0) + (item.deductions ?? 0)) / 100);
            const settledNaira =
              typeof item.effective_amount === "number" && item.effective_amount >= 0
                ? Math.round(item.effective_amount / 100)
                : Math.max(0, totalNaira - dedNaira);
            const failureReason =
              normalizedStatus === "failed"
                ? extractPaystackSettlementFailureReason(item)
                : undefined;

            batchRecords.push({ ...item, id: batchId });
            settlements.push({
              id: batchId,
              status: (item.status || "pending").trim(),
              normalizedStatus,
              totalAmount: totalNaira,
              settledAmount: settledNaira,
              deductions: dedNaira,
              settlementDate: item.settlement_date || "",
              subaccountCode: cleanSubaccount,
              bankAccount: params.bankName
                ? `${params.bankName}${params.accountNumber ? ` · ••••${params.accountNumber.slice(-4)}` : ""}`
                : cleanSubaccount,
              ...(failureReason ? { failureReason } : {}),
            });
          }
        }
      } else {
        syncError = `Paystack settlement fetch returned HTTP ${sRes.status}.`;
      }
    } catch {
      syncError = "Could not reach Paystack settlements API.";
    }
  }

  // Fetch per-batch transactions only when the merchant has confirmed orders needing reconciliation.
  const currentValues = Object.values(paymentWs.transactions);
  const hasUnreconciledConfirmed = currentValues.some(
    (tx) =>
      (tx.status === "confirmed" || tx.status === "overpaid") &&
      (!tx.settlementBatchId ||
        (tx.settlementStatus !== "completed" && tx.settlementStatus !== "failed")),
  );
  const linkedBatchIds = new Set(
    currentValues.map((tx) => (tx.settlementBatchId || "").trim()).filter(Boolean),
  );

  if (batchRecords.length > 0 && params.paystackKey) {
    let fetchedBatches = 0;
    for (const batch of batchRecords) {
      if (fetchedBatches >= MAX_BATCH_TX_FETCHES) break;
      const batchId = String(batch.id ?? "").trim();
      if (!batchId) continue;
      if (!hasUnreconciledConfirmed && !linkedBatchIds.has(batchId)) continue;
      fetchedBatches += 1;
      const txs = await fetchPaystackSettlementTransactions({
        settlementId: batchId,
        paystackKey: params.paystackKey,
      });
      if (txs) {
        batchTransactionsById.set(batchId, txs);
      }
    }
  }

  const changedTransitions = new Map<string, PaymentRecord>();
  const nowIso = new Date().toISOString();

  // Persist normalization of any legacy time-estimated rows and all real Paystack settlement matches.
  const preNorm = normalizeUnconfirmedSettlementRecords(paymentWs.transactions, nowIso);
  let hasPlannedChange = preNorm.changedKeys.length > 0;
  if (!hasPlannedChange && batchRecords.length > 0) {
    let sim = preNorm.transactions;
    for (const batch of batchRecords) {
      const batchId = String(batch.id ?? "").trim();
      const res = applyPaystackSettlementToTransactions({
        transactions: sim,
        settlement: batch,
        batchTransactions: batchTransactionsById.get(batchId),
        expectedSubaccountCode: cleanSubaccount || undefined,
        nowIso,
      });
      sim = res.transactions;
      if (res.changedKeys.length > 0) {
        hasPlannedChange = true;
      }
    }
  }

  if (hasPlannedChange) {
    paymentWs = await updateTenantPaymentsWorkspace(params.userId, (cur) => {
      const norm = normalizeUnconfirmedSettlementRecords(cur.transactions, nowIso);
      let working = norm.transactions;
      for (const batch of batchRecords) {
        const batchId = String(batch.id ?? "").trim();
        const applied = applyPaystackSettlementToTransactions({
          transactions: working,
          settlement: batch,
          batchTransactions: batchTransactionsById.get(batchId),
          expectedSubaccountCode: cleanSubaccount || undefined,
          nowIso,
        });
        working = applied.transactions;
        for (const k of applied.changedKeys) {
          const rec = working[k];
          if (rec) changedTransitions.set(k, rec);
        }
      }
      return {
        ...cur,
        transactions: working,
        updatedAt: nowIso,
      };
    });

    await appendSettlementTimelineEvents({
      userId: params.userId,
      transitions: [...changedTransitions.entries()].map(([key, record]) => ({ key, record })),
    });
  }

  return {
    paymentWorkspace: paymentWs,
    settlements,
    reconciledCount: changedTransitions.size,
    ...(syncError ? { syncError } : {}),
  };
}

function inferStatusFromWebhookEvent(eventType: string, rawStatus?: string | null): string {
  if (typeof rawStatus === "string" && rawStatus.trim()) return rawStatus.trim();
  const ev = eventType.trim().toLowerCase();
  if (ev === "settlement.success") return "success";
  if (ev === "settlement.failed") return "failed";
  if (ev === "settlement.processing") return "processing";
  return "pending";
}

export async function reconcilePaystackSettlementWebhook(params: {
  eventType: string;
  settlement: PaystackSettlementApiRecord;
  paystackKey: string;
}): Promise<{
  status: "ok";
  eventType: string;
  tenantUserId?: string;
  reconciledCount: number;
  summary: string;
}> {
  const settlementId = String(params.settlement.id ?? "").trim();
  if (!settlementId) {
    return {
      status: "ok",
      eventType: params.eventType,
      reconciledCount: 0,
      summary: `${params.eventType} (missing settlement id)`,
    };
  }

  const effectiveSettlement: PaystackSettlementApiRecord = {
    ...params.settlement,
    id: settlementId,
    status: inferStatusFromWebhookEvent(params.eventType, params.settlement.status),
  };

  const batchTransactions =
    (await fetchPaystackSettlementTransactions({
      settlementId,
      paystackKey: params.paystackKey,
    })) ?? [];

  const targetUserIds = new Set<string>();
  const batchSubaccount = extractPaystackSettlementSubaccountCode(effectiveSettlement.subaccount);
  if (batchSubaccount) {
    const owner = await findMerchantUserIdBySubaccountCode(batchSubaccount);
    if (owner) targetUserIds.add(owner);
  }

  for (const tx of batchTransactions) {
    const ref = typeof tx.reference === "string" ? tx.reference.trim() : "";
    if (!ref) continue;
    const pending = await getPendingOrderByReference(ref);
    if (pending?.userId) {
      targetUserIds.add(pending.userId);
    }
  }

  let reconciledCount = 0;
  let primaryTenantUserId: string | undefined;
  const nowIso = new Date().toISOString();

  for (const uid of targetUserIds) {
    const verifiedAccount = await getVerifiedMerchantPayoutAccount(uid).catch(() => null);
    const expectedSubaccount = verifiedAccount?.subaccountCode || batchSubaccount || undefined;
    const changed = new Map<string, PaymentRecord>();

    await updateTenantPaymentsWorkspace(uid, (cur) => {
      const applied = applyPaystackSettlementToTransactions({
        transactions: cur.transactions,
        settlement: effectiveSettlement,
        batchTransactions,
        expectedSubaccountCode: expectedSubaccount,
        nowIso,
      });
      if (applied.changedKeys.length === 0) return cur;
      for (const k of applied.changedKeys) {
        const rec = applied.transactions[k];
        if (rec) changed.set(k, rec);
      }
      return {
        ...cur,
        transactions: applied.transactions,
        updatedAt: nowIso,
      };
    });

    if (changed.size > 0) {
      primaryTenantUserId = primaryTenantUserId || uid;
      reconciledCount += changed.size;
      await appendSettlementTimelineEvents({
        userId: uid,
        transitions: [...changed.entries()].map(([key, record]) => ({ key, record })),
      });
    }
  }

  return {
    status: "ok",
    eventType: params.eventType,
    ...(primaryTenantUserId ? { tenantUserId: primaryTenantUserId } : {}),
    reconciledCount,
    summary: `${params.eventType} batch=${settlementId} updated=${reconciledCount}`,
  };
}
