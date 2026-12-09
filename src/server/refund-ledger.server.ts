import crypto from "node:crypto";
import { getPgAdminClient } from "./postgres-db.server";

/**
 * Refund ledger. Every state change happens inside one PostgreSQL function, so concurrent
 * requests, retries, lost provider responses and early webhooks all resolve to one outcome.
 */
export type RefundLedgerStatus = "reserved" | "submitted" | "unknown" | "processed" | "failed";

export interface RefundLedgerRow {
  id: string;
  userId: string;
  paymentKey: string;
  transactionReference: string;
  idempotencyKey: string;
  amount: number;
  status: RefundLedgerStatus;
  providerRefundId: string | null;
  reason: string;
  failureReason: string;
  createdAt: string;
}

export type ReserveRefundResult =
  | { outcome: "reserved"; refund: RefundLedgerRow; remaining: number }
  | { outcome: "duplicate"; refund: RefundLedgerRow }
  | {
      outcome: "rejected";
      code: "PAYMENT_NOT_FOUND" | "REFUND_IN_FLIGHT" | "PAYMENT_NOT_REFUNDABLE" | "REFUND_EXCEEDS_REMAINING";
      remaining?: number;
    };

export type ProviderEventResult =
  | { outcome: "applied"; refund: RefundLedgerRow; confirmedTotal: number }
  | { outcome: "duplicate"; refund: RefundLedgerRow }
  | { outcome: "unmatched" };

export interface RefundLedgerStore {
  reserve(p: {
    userId: string;
    paymentKey: string;
    amount: number;
    idempotencyKey: string;
    reason: string;
    /** Used by the in-memory store only; PostgreSQL reads the locked payment row. */
    payment: { amountPaid: number; refundAmount: number; reference: string };
  }): Promise<ReserveRefundResult>;
  recordSubmission(p: {
    refundId: string;
    result: "accepted" | "rejected" | "unknown";
    providerRefundId?: string | undefined;
    failure?: string | undefined;
  }): Promise<RefundLedgerRow>;
  applyProviderEvent(p: {
    transactionReference: string;
    providerRefundId: string;
    amount: number;
    status: "processed" | "failed" | "pending";
    failure?: string | undefined;
  }): Promise<ProviderEventResult>;
  listOpen(userId: string, paymentKey: string): Promise<RefundLedgerRow[]>;
}

export class RefundLedgerUnavailableError extends Error {
  constructor(message = "Refund ledger is unavailable.") {
    super(message);
    this.name = "RefundLedgerUnavailableError";
  }
}

function fromDb(r: Record<string, unknown>): RefundLedgerRow {
  return {
    id: String(r["id"]),
    userId: String(r["user_id"]),
    paymentKey: String(r["payment_key"]),
    transactionReference: String(r["transaction_reference"]),
    idempotencyKey: String(r["idempotency_key"]),
    amount: Number(r["amount"]),
    status: r["status"] as RefundLedgerStatus,
    providerRefundId: (r["provider_refund_id"] as string | null) ?? null,
    reason: String(r["reason"] ?? ""),
    failureReason: String(r["failure_reason"] ?? ""),
    createdAt: String(r["created_at"]),
  };
}

async function rpc(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const client = getPgAdminClient();
  if (!client) throw new RefundLedgerUnavailableError();
  const { data, error } = await client.rpc(name as never, args as never);
  if (error) throw new RefundLedgerUnavailableError(error.message);
  return (data ?? {}) as Record<string, unknown>;
}

const postgresStore: RefundLedgerStore = {
  async reserve(p) {
    const d = await rpc("selliboo_reserve_refund", {
      p_user_id: p.userId,
      p_payment_key: p.paymentKey,
      p_amount: p.amount,
      p_idempotency_key: p.idempotencyKey,
      p_reason: p.reason,
    });
    if (d["outcome"] === "reserved") {
      return { outcome: "reserved", refund: fromDb(d["refund"] as Record<string, unknown>), remaining: Number(d["remaining"] ?? 0) };
    }
    if (d["outcome"] === "duplicate") {
      return { outcome: "duplicate", refund: fromDb(d["refund"] as Record<string, unknown>) };
    }
    return {
      outcome: "rejected",
      code: d["code"] as Extract<ReserveRefundResult, { outcome: "rejected" }>["code"],
      ...(typeof d["remaining"] === "number" ? { remaining: d["remaining"] } : {}),
    };
  },
  async recordSubmission(p) {
    const d = await rpc("selliboo_record_refund_submission", {
      p_refund_id: p.refundId,
      p_result: p.result,
      p_provider_refund_id: p.providerRefundId ?? null,
      p_failure: p.failure ?? null,
    });
    return fromDb(d);
  },
  async applyProviderEvent(p) {
    const d = await rpc("selliboo_apply_refund_provider_event", {
      p_transaction_reference: p.transactionReference,
      p_provider_refund_id: p.providerRefundId,
      p_amount: p.amount,
      p_status: p.status,
      p_failure: p.failure ?? null,
    });
    if (d["outcome"] === "applied") {
      return { outcome: "applied", refund: fromDb(d["refund"] as Record<string, unknown>), confirmedTotal: Number(d["confirmedTotal"] ?? 0) };
    }
    if (d["outcome"] === "duplicate") return { outcome: "duplicate", refund: fromDb(d["refund"] as Record<string, unknown>) };
    return { outcome: "unmatched" };
  },
  async listOpen(userId, paymentKey) {
    const client = getPgAdminClient();
    if (!client) throw new RefundLedgerUnavailableError();
    const { data, error } = await client
      .from("payment_refunds" as never)
      .select("*")
      .eq("user_id", userId)
      .eq("payment_key", paymentKey)
      .in("status", ["reserved", "submitted", "unknown"]);
    if (error) throw new RefundLedgerUnavailableError(error.message);
    return ((data ?? []) as Array<Record<string, unknown>>).map(fromDb);
  },
};

const IN_FLIGHT: RefundLedgerStatus[] = ["reserved", "submitted", "unknown"];

/** Same rules as the SQL functions, for tests. Single-threaded JS makes each call atomic. */
export function createMemoryRefundLedgerStore(): RefundLedgerStore & { clear(): void; rows(): RefundLedgerRow[] } {
  let rows: RefundLedgerRow[] = [];
  const forPayment = (u: string, k: string) => rows.filter((r) => r.userId === u && r.paymentKey === k);
  const confirmed = (u: string, k: string) =>
    forPayment(u, k).filter((r) => r.status === "processed").reduce((s, r) => s + r.amount, 0);
  return {
    clear: () => { rows = []; },
    rows: () => rows.map((r) => ({ ...r })),
    async reserve(p) {
      const dup = rows.find((r) => r.userId === p.userId && r.idempotencyKey === p.idempotencyKey);
      if (dup) return { outcome: "duplicate", refund: { ...dup } };
      if (forPayment(p.userId, p.paymentKey).some((r) => IN_FLIGHT.includes(r.status))) {
        return { outcome: "rejected", code: "REFUND_IN_FLIGHT" };
      }
      if (p.payment.amountPaid <= 0 || !p.payment.reference) return { outcome: "rejected", code: "PAYMENT_NOT_REFUNDABLE" };
      const held = Math.max(confirmed(p.userId, p.paymentKey), p.payment.refundAmount);
      const remaining = Math.max(0, p.payment.amountPaid - held);
      if (p.amount <= 0 || p.amount > remaining) return { outcome: "rejected", code: "REFUND_EXCEEDS_REMAINING", remaining };
      const row: RefundLedgerRow = {
        id: crypto.randomUUID(), userId: p.userId, paymentKey: p.paymentKey,
        transactionReference: p.payment.reference, idempotencyKey: p.idempotencyKey, amount: p.amount,
        status: "reserved", providerRefundId: null, reason: p.reason, failureReason: "",
        createdAt: new Date().toISOString(),
      };
      rows.push(row);
      return { outcome: "reserved", refund: { ...row }, remaining: remaining - p.amount };
    },
    async recordSubmission(p) {
      const r = rows.find((x) => x.id === p.refundId);
      if (!r) throw new Error("REFUND_NOT_FOUND");
      if (r.status === "processed" || r.status === "failed") return { ...r };
      if (p.result === "accepted") {
        if (r.status === "reserved" || r.status === "unknown") r.status = "submitted";
        r.providerRefundId = r.providerRefundId ?? p.providerRefundId ?? null;
      } else if (p.result === "rejected" && r.providerRefundId === null) {
        r.status = "failed";
        r.failureReason = (p.failure ?? "").slice(0, 300);
      } else if (p.result === "unknown" && r.status === "reserved") {
        r.status = "unknown";
        r.failureReason = (p.failure ?? "").slice(0, 300);
      }
      return { ...r };
    },
    async applyProviderEvent(p) {
      let r = rows.find((x) => x.providerRefundId === p.providerRefundId);
      if (!r) {
        r = rows
          .filter((x) => x.transactionReference.toLowerCase() === p.transactionReference.toLowerCase()
            && x.providerRefundId === null && IN_FLIGHT.includes(x.status) && x.amount === p.amount)
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
        if (!r) return { outcome: "unmatched" };
        r.providerRefundId = p.providerRefundId;
      }
      if (r.status === "processed" || r.status === "failed") return { outcome: "duplicate", refund: { ...r } };
      r.status = p.status === "pending" ? "submitted" : p.status;
      if (r.status === "failed") r.failureReason = (p.failure ?? "").slice(0, 300);
      return { outcome: "applied", refund: { ...r }, confirmedTotal: confirmed(r.userId, r.paymentKey) };
    },
    async listOpen(userId, paymentKey) {
      return forPayment(userId, paymentKey).filter((r) => IN_FLIGHT.includes(r.status)).map((r) => ({ ...r }));
    },
  };
}

let active: RefundLedgerStore = postgresStore;
export function getRefundLedgerStore(): RefundLedgerStore {
  return active;
}
export function setRefundLedgerStoreForTests(store: RefundLedgerStore | null): void {
  active = store ?? postgresStore;
}
