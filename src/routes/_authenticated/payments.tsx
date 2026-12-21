import { useEffect, useMemo, useRef, useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowUpRight,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  CreditCard,
  Download,
  ExternalLink,
  FileText,
  Info,
  Landmark,
  Link2,
  MessageSquare,
  Printer,
  ReceiptText,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  ShieldCheck,
  X,
  XCircle,
} from "lucide-react";
import { AppShell, Empty, naira } from "@/components/app-shell";
import { PaymentRefundModal, SubaccountConnectModal } from "@/components/payments-modals";
import {
  WhatsAppDeliveryStatusLabel,
  WhatsAppTemplateSendModal,
} from "@/components/whatsapp-template-send-modal";
import {
  buildReconciliationCsv,
  isPaymentCompletedStatus,
  mapPaystackSettlementStatus,
  type HydratedPaymentRow,
} from "@/lib/payments-ledger";
import type { PaymentConfirmationStatus, PaymentSettlementStatus } from "@/lib/storefront-types";
import {
  fetchPaymentsWorkspace,
  generateOrderPaymentLink,
  reconcilePaymentRefund,
  reconcilePaystackSettlements,
  sendPaymentNudgeOrReceipt,
  verifyOrderPayment,
} from "@/lib/storefront-sync";

export const Route = createFileRoute("/_authenticated/payments")({
  validateSearch: (
    search: Record<string, unknown>,
  ): { tab?: string; q?: string; reference?: string; trxref?: string } => ({
    ...(typeof search["tab"] === "string" ? { tab: search["tab"] } : {}),
    ...(typeof search["q"] === "string" ? { q: search["q"] } : {}),
    ...(typeof search["reference"] === "string" ? { reference: search["reference"] } : {}),
    ...(typeof search["trxref"] === "string" ? { trxref: search["trxref"] } : {}),
  }),
  head: () => ({
    meta: [
      { title: "Payments & Settlements · selliboo" },
      {
        name: "description",
        content:
          "Track live Paystack confirmations, shared subaccount fees, automatic receipts, unpaid nudges, and bank settlements.",
      },
      { property: "og:title", content: "Payments & Settlements · selliboo" },
      {
        property: "og:description",
        content:
          "Track live Paystack confirmations, shared subaccount fees, automatic receipts, unpaid nudges, and bank settlements.",
      },
    ],
  }),
  component: PaymentsPage,
});

type PaymentsTab = "ledger" | "unpaid" | "receipts" | "settlements" | "refunds";

const STATUS_DISPLAY: Record<
  PaymentConfirmationStatus,
  { label: string; textClass: string; icon: typeof CheckCircle2 }
> = {
  awaiting: { label: "Awaiting", textClass: "text-[#8A5300]", icon: Clock },
  confirmed: { label: "Confirmed", textClass: "text-[#16A34A]", icon: CheckCircle2 },
  "part-paid": { label: "Part-paid", textClass: "text-[#D97706]", icon: AlertTriangle },
  overpaid: { label: "Overpaid", textClass: "text-[#6039F5]", icon: ArrowUpRight },
  expired: { label: "Expired", textClass: "text-[#DC2626]", icon: XCircle },
};

const SETTLEMENT_DISPLAY: Record<PaymentSettlementStatus, { label: string; textClass: string }> = {
  pending: { label: "Awaiting payment", textClass: "text-[#524E6E]" },
  payment_confirmed: { label: "Payment confirmed", textClass: "text-[#16A34A]" },
  scheduled: { label: "Settlement scheduled", textClass: "text-[#6039F5]" },
  processing: { label: "Settlement processing", textClass: "text-[#D97706]" },
  completed: { label: "Settlement completed", textClass: "text-[#16A34A]" },
  settled: { label: "Settlement completed", textClass: "text-[#16A34A]" },
  failed: { label: "Settlement failed", textClass: "text-[#DC2626]" },
};

function formatDateTimeShort(iso?: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function StatusLabel({ status }: { status: PaymentConfirmationStatus }) {
  const cfg = STATUS_DISPLAY[status];
  const Icon = cfg.icon;
  return (
    <span className={`inline-flex items-center gap-1.5 text-xs font-semibold ${cfg.textClass}`}>
      <Icon size={13} aria-hidden="true" />
      <span>{cfg.label}</span>
    </span>
  );
}

function PaymentsPage() {
  const searchParams = Route.useSearch();
  const qc = useQueryClient();

  const initialTab: PaymentsTab =
    searchParams.tab === "unpaid" ||
    searchParams.tab === "receipts" ||
    searchParams.tab === "settlements" ||
    searchParams.tab === "refunds"
      ? searchParams.tab
      : "ledger";

  const [activeTab, setActiveTab] = useState<PaymentsTab>(initialTab);
  const [statusFilter, setStatusFilter] = useState<"all" | PaymentConfirmationStatus>("all");
  const [searchQuery, setSearchQuery] = useState(searchParams.q ?? "");
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [subaccountModalOpen, setSubaccountModalOpen] = useState(false);
  const [subaccountInfoOpen, setSubaccountInfoOpen] = useState(false);
  const [refundTarget, setRefundTarget] = useState<HydratedPaymentRow | null>(null);
  const [waTemplateTarget, setWaTemplateTarget] = useState<{
    row: HydratedPaymentRow;
    purpose: "payment_nudge" | "payment_receipt";
  } | null>(null);
  const [nudgeEdits, setNudgeEdits] = useState<Record<string, string>>({});
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [toast, setToast] = useState("");
  const infoPopoverRef = useRef<HTMLDivElement | null>(null);
  const verifiedCallbackRef = useRef<string | null>(null);

  useEffect(() => {
    const callbackReference = (searchParams.reference || searchParams.trxref || "").trim();
    if (!callbackReference || verifiedCallbackRef.current === callbackReference) return;
    verifiedCallbackRef.current = callbackReference;
    let cancelled = false;

    void (async () => {
      try {
        const res = await fetch(
          `/api/payments/verify?reference=${encodeURIComponent(callbackReference)}`,
        );
        const json = (await res.json().catch(() => ({}))) as {
          status?: string;
          error?: string;
        };
        if (cancelled) return;
        if (res.ok && json.status === "paid") {
          setToast("Payment verified with Paystack.");
        } else if (res.ok) {
          setToast(`Paystack status: ${json.status || "pending"}.`);
        } else if (res.status >= 500) {
          setToast(json.error || "Could not verify payment with Paystack right now.");
        } else {
          setToast("Checked payment reference with Paystack.");
        }
      } catch {
        if (!cancelled) {
          setToast("Could not reach payment verification right now.");
        }
      } finally {
        if (!cancelled) {
          void qc.invalidateQueries({ queryKey: ["paymentsWorkspace"] });
          void qc.invalidateQueries({ queryKey: ["ordersWorkspace"] });
          void qc.invalidateQueries({ queryKey: ["orders"] });
          void qc.invalidateQueries({ queryKey: ["dashboard"] });
          window.setTimeout(() => {
            setToast((cur) =>
              cur.includes("Paystack") || cur.includes("payment") ? "" : cur,
            );
          }, 4200);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [searchParams.reference, searchParams.trxref, qc]);

  useEffect(() => {
    if (!subaccountInfoOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (infoPopoverRef.current && !infoPopoverRef.current.contains(e.target as Node)) {
        setSubaccountInfoOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSubaccountInfoOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [subaccountInfoOpen]);

  const [checkingRefundKey, setCheckingRefundKey] = useState<string | null>(null);

  async function handleCheckRefund(key: string) {
    setCheckingRefundKey(key);
    try {
      const res = await reconcilePaymentRefund(key);
      if (res.error) {
        showToast(res.error);
        return;
      }
      const status = res.record?.refundStatus;
      showToast(
        status === "refunded" || status === "partial"
          ? "Paystack confirmed this refund."
          : status === "failed"
            ? "Paystack reports this refund failed. You can try again."
            : "Paystack hasn't confirmed this refund yet. Check again in a few minutes.",
      );
      refreshAll();
    } finally {
      setCheckingRefundKey(null);
    }
  }

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast((cur) => (cur === msg ? "" : cur));
    }, 3600);
  };

  const {
    data: workspace,
    isLoading,
    error,
    isFetching,
    refetch,
  } = useQuery({
    queryKey: ["paymentsWorkspace"],
    queryFn: fetchPaymentsWorkspace,
    refetchInterval: 20000,
  });

  const rows = useMemo(() => workspace?.rows ?? [], [workspace?.rows]);
  const summary = workspace?.summary;
  const settingsPayments = workspace?.settingsPayments;
  const verifiedPayoutAccount =
    workspace?.payoutAccount?.status === "verified" ? workspace.payoutAccount : null;
  const settlements = workspace?.settlements ?? [];

  // Initialize editable nudges seamlessly from server defaults
  useEffect(() => {
    if (rows.length === 0) return;
    setNudgeEdits((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const r of rows) {
        if (next[r.key] === undefined && r.nudgeDraft) {
          next[r.key] = r.nudgeDraft;
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [rows]);

  const filteredRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return rows.filter((r) => {
      if (statusFilter !== "all" && r.status !== statusFilter) return false;
      if (!q) return true;
      return (
        r.customerName.toLowerCase().includes(q) ||
        String(r.orderNumber ?? "").includes(q) ||
        r.reference.toLowerCase().includes(q) ||
        r.itemsSummary.toLowerCase().includes(q) ||
        r.customerPhone.toLowerCase().includes(q)
      );
    });
  }, [rows, statusFilter, searchQuery]);

  const unpaidRows = useMemo(
    () =>
      filteredRows.filter(
        (r) =>
          !isPaymentCompletedStatus(r.status, r.supabaseOrderStatus) &&
          (r.status === "awaiting" || r.status === "part-paid" || r.status === "expired"),
      ),
    [filteredRows],
  );

  const receiptRows = useMemo(
    () => filteredRows.filter((r) => isPaymentCompletedStatus(r.status, r.supabaseOrderStatus)),
    [filteredRows],
  );

  const settlementRows = useMemo(
    () =>
      filteredRows.filter(
        (r) =>
          r.status === "confirmed" || r.status === "overpaid" || r.settlementStatus !== "pending",
      ),
    [filteredRows],
  );

  const refundRows = useMemo(
    () => filteredRows.filter((r) => r.refundStatus !== "none" || r.status === "overpaid"),
    [filteredRows],
  );

  function refreshAll() {
    void qc.invalidateQueries({ queryKey: ["paymentsWorkspace"] });
    void qc.invalidateQueries({ queryKey: ["ordersWorkspace"] });
    void qc.invalidateQueries({ queryKey: ["orders"] });
    void qc.invalidateQueries({ queryKey: ["dashboard"] });
  }

  async function handleCopy(text: string, markerKey: string, label: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(markerKey);
      showToast(`${label} copied.`);
      window.setTimeout(() => setCopiedKey((c) => (c === markerKey ? null : c)), 1800);
    } catch {
      showToast("Copy failed — select and copy manually.");
    }
  }

  async function handleGenerateLink(row: HydratedPaymentRow, balanceOnly = false) {
    setBusyKey(row.key);
    try {
      const res = await generateOrderPaymentLink({ key: row.key, balanceOnly });
      if (res.error) {
        showToast(res.error);
        return;
      }
      if (res.record?.nudgeDraft) {
        setNudgeEdits((prev) => ({ ...prev, [row.key]: res.record!.nudgeDraft }));
      }
      showToast(
        balanceOnly
          ? `Balance Paystack link ready (${res.reference}).`
          : `Paystack link ready (${res.reference}).`,
      );
      refreshAll();
    } finally {
      setBusyKey(null);
    }
  }

  async function handleVerify(row: HydratedPaymentRow) {
    setBusyKey(row.key);
    try {
      const res = await verifyOrderPayment({
        key: row.key,
        ...(row.reference ? { reference: row.reference } : {}),
      });
      if (res.error) {
        showToast(res.error);
        return;
      }
      const st = res.record?.status ?? "awaiting";
      showToast(
        st === "confirmed"
          ? `Confirmed ${naira(res.record?.amountPaid ?? 0)} on Paystack${res.record?.receiptSent ? " · receipt sent" : ""}.`
          : st === "part-paid"
            ? `Partial payment ${naira(res.record?.amountPaid ?? 0)} matched on Paystack.`
            : st === "overpaid"
              ? `Overpayment matched (${naira(res.record?.amountPaid ?? 0)}). Review refund tab.`
              : `Paystack status: ${res.paystackStatus || st}.`,
      );
      refreshAll();
    } finally {
      setBusyKey(null);
    }
  }

  async function handleSyncSettlements() {
    setBusyKey("sync_settlements");
    try {
      const res = await reconcilePaystackSettlements();
      if (res.error) {
        showToast(res.error);
        return;
      }
      const count = res.reconciledCount ?? 0;
      showToast(
        count > 0
          ? `Reconciled ${count} order settlement${count === 1 ? "" : "s"} from Paystack.`
          : "Paystack settlements synced — no new changes.",
      );
      refreshAll();
    } finally {
      setBusyKey(null);
    }
  }

  async function handleSendNudgeOrReceipt(
    row: HydratedPaymentRow,
    kind: "nudge" | "receipt",
    message: string,
  ) {
    if (!message.trim()) {
      showToast("Write a short message first.");
      return;
    }
    setBusyKey(row.key);
    try {
      const res = await sendPaymentNudgeOrReceipt({
        key: row.key,
        kind,
        message,
        ...(row.conversationId ? { conversationId: row.conversationId } : {}),
        ...(row.customerIdentityId ? { customerIdentityId: row.customerIdentityId } : {}),
      });
      if (res.code === "WHATSAPP_24H_WINDOW_CLOSED") {
        showToast(
          res.error ||
            "24h WhatsApp customer-service window is closed. Choose an approved WhatsApp template.",
        );
        setWaTemplateTarget({
          row,
          purpose: kind === "receipt" ? "payment_receipt" : "payment_nudge",
        });
        return;
      }
      if (res.error || res.ok === false) {
        showToast(res.error || "Could not send message.");
        return;
      }
      if (res.sentViaCloudApi) {
        showToast(
          kind === "receipt"
            ? `Receipt sent to ${row.customerName} on WhatsApp.`
            : `Nudge sent to ${row.customerName} on WhatsApp.`,
        );
      } else if (res.whatsappUrl) {
        window.open(res.whatsappUrl, "_blank", "noopener,noreferrer");
        showToast(
          kind === "receipt"
            ? "Opened WhatsApp with pre-filled receipt."
            : "Opened WhatsApp with pre-filled payment nudge.",
        );
      } else {
        await handleCopy(message, `copy:${row.key}`, kind === "receipt" ? "Receipt" : "Nudge");
      }
      refreshAll();
    } finally {
      setBusyKey(null);
    }
  }

  function handleExportCsv(targetRows: HydratedPaymentRow[]) {
    const csv = buildReconciliationCsv(targetRows);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `oja-payments-reconciliation-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast(`Exported ${targetRows.length} payment record(s) to CSV.`);
  }

  const tabs: Array<{ id: PaymentsTab; label: string; count: number }> = [
    { id: "ledger", label: "All payments", count: rows.length },
    { id: "unpaid", label: "Unpaid & nudges", count: unpaidRows.length },
    { id: "receipts", label: "Automatic receipts", count: receiptRows.length },
    { id: "settlements", label: "Settlements", count: settlementRows.length },
    { id: "refunds", label: "Refunds & export", count: refundRows.length },
  ];

  const statusChips: Array<{ id: "all" | PaymentConfirmationStatus; label: string }> = [
    { id: "all", label: "All statuses" },
    { id: "awaiting", label: "Awaiting" },
    { id: "confirmed", label: "Confirmed" },
    { id: "part-paid", label: "Part-paid" },
    { id: "overpaid", label: "Overpaid" },
    { id: "expired", label: "Expired" },
  ];

  return (
    <AppShell
      title="Payments"
      intro="Live Paystack links, provider confirmation, automatic customer receipts, shared subaccount charges, and settlements."
      headerAction={
        <div ref={infoPopoverRef} className="relative flex items-center gap-2">
          <button
            type="button"
            onClick={() => handleExportCsv(filteredRows)}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#C6C0DE] bg-white px-3 text-xs font-semibold text-[#16132B] hover:bg-[#F2EEFE] whitespace-nowrap shrink-0"
          >
            <Download size={14} aria-hidden="true" />
            <span>Export CSV</span>
          </button>

          <button
            type="button"
            aria-label="Paystack subaccount and fee details"
            aria-expanded={subaccountInfoOpen}
            aria-haspopup="dialog"
            onClick={() => setSubaccountInfoOpen((open) => !open)}
            className={`inline-flex h-[40px] w-[40px] items-center justify-center rounded-lg border transition-colors shrink-0 ${
              subaccountInfoOpen
                ? "border-[#6039F5] bg-[#6039F5] text-white"
                : "border-[#C6C0DE] bg-white text-[#16132B] hover:bg-[#F2EEFE]"
            }`}
          >
            <Info size={16} aria-hidden="true" />
          </button>

          {subaccountInfoOpen && (
            <div
              role="dialog"
              aria-label="Subaccount & shared fees"
              className="fixed inset-x-3 top-28 z-40 rounded-xl border border-[#E5E2F5] bg-white p-4 shadow-lg sm:absolute sm:inset-x-auto sm:top-full sm:right-0 sm:mt-2 sm:w-88"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-2">
                  <ShieldCheck
                    size={16}
                    className={
                      workspace?.subaccountConfigured ? "text-[#6039F5]" : "text-[#8A5300]"
                    }
                    aria-hidden="true"
                  />
                  <span className="text-sm font-bold text-[#16132B]">
                    {workspace?.subaccountConfigured
                      ? "Paystack Subaccount Split Active"
                      : "Subaccount Pending Setup"}
                  </span>
                </div>
                <button
                  type="button"
                  aria-label="Close subaccount info"
                  onClick={() => setSubaccountInfoOpen(false)}
                  className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[#524E6E] hover:bg-[#F7F6FC]"
                >
                  <X size={14} aria-hidden="true" />
                </button>
              </div>

              <div className="mt-3 space-y-1.5 text-xs text-[#524E6E]">
                <p>
                  <span className="font-semibold text-[#16132B]">Payout bank: </span>
                  {settingsPayments?.bankName
                    ? `${settingsPayments.bankName}${
                        settingsPayments.accountNumber
                          ? ` (${settingsPayments.accountNumber.slice(-4).padStart(10, "•")})`
                          : ""
                      }`
                    : "No payout bank linked yet"}
                </p>
                {workspace?.subaccountConfigured && settingsPayments?.subaccountCode && (
                  <p>
                    <span className="font-semibold text-[#16132B]">Subaccount: </span>
                    <span className="font-mono">{settingsPayments.subaccountCode}</span>
                  </p>
                )}
                <p className="rounded-lg bg-[#F7F6FC] border border-[#F2EEFE] px-2.5 py-2 text-[11px] leading-relaxed text-[#524E6E]">
                  Fees: 1.5% platform + Paystack processing fee shared 50% customer / 50% seller.
                </p>
                {verifiedPayoutAccount?.verifiedAt && (
                  <p className="text-[11px] font-medium text-[#267A45]">
                    Remote verification:{" "}
                    {new Date(verifiedPayoutAccount.verifiedAt).toLocaleString()}
                  </p>
                )}
                {workspace?.payoutNotifications[0] && (
                  <div className="rounded-lg border border-[#C6C0DE] bg-[#F2EEFE] px-2.5 py-2">
                    <p className="font-semibold text-[#16132B]">
                      {workspace.payoutNotifications[0].title}
                    </p>
                    <p className="mt-0.5 text-[11px] leading-relaxed">
                      {workspace.payoutNotifications[0].body}
                    </p>
                  </div>
                )}
              </div>

              <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2 border-t border-[#F2EEFE] pt-3">
                <button
                  type="button"
                  onClick={() => void refetch()}
                  disabled={isFetching}
                  className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-[#E5E2F5] bg-[#F7F6FC] px-3 text-xs font-semibold text-[#16132B] hover:bg-[#F2EEFE] whitespace-nowrap"
                >
                  <RefreshCw size={13} className={isFetching ? "animate-spin" : ""} />
                  <span>Refresh</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSubaccountInfoOpen(false);
                    setSubaccountModalOpen(true);
                  }}
                  className="inline-flex min-h-[34px] items-center gap-1 rounded-lg bg-[#6039F5] px-3.5 text-xs font-semibold text-white hover:bg-[#4C26DC] whitespace-nowrap"
                >
                  <span>
                    {workspace?.subaccountConfigured ? "Manage payout bank" : "Setup bank"}
                  </span>
                </button>
              </div>
            </div>
          )}
        </div>
      }
    >
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-[#C6C0DE] bg-[#F2EEFE] px-4 py-3 text-sm font-medium text-[#4C26DC]"
        >
          <span>{toast}</span>
          <button
            type="button"
            onClick={() => setToast("")}
            className="text-xs font-semibold underline"
          >
            Dismiss
          </button>
        </div>
      )}

      {workspace &&
        ((workspace.reconcileIssues && workspace.reconcileIssues.length > 0) ||
          (!workspace.paystackConfigured && (summary?.expiredCount ?? 0) > 0)) && (
          <div
            role="status"
            className="mb-4 rounded-xl border border-[#F59E0B]/40 bg-[#FFF8EA] px-4 py-3 text-xs text-[#8A5300]"
          >
            {!workspace.paystackConfigured ? (
              <p className="font-medium">
                Automatic Paystack verification is unavailable because the Paystack secret key is
                not configured on this server.
              </p>
            ) : (
              <>
                <p className="font-semibold">
                  Some Paystack payment links could not be auto-confirmed:
                </p>
                <ul className="mt-1 list-disc space-y-0.5 pl-4">
                  {workspace.reconcileIssues!.map((issue) => (
                    <li key={issue.reference}>
                      <span className="font-mono font-semibold">{issue.reference}</span>:{" "}
                      {issue.reason}
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        )}

      {/* 4 KPI Metrics */}
      <section className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-xl border border-[#E5E2F5] bg-white p-4">
          <p className="text-xs font-medium text-[#524E6E]">Confirmed net payout</p>
          <p className="mt-1.5 font-mono text-xl font-bold tabular-nums text-[#6039F5] sm:text-2xl">
            {naira(summary?.confirmedNetTotal ?? 0)}
          </p>
          <p className="mt-1 text-xs text-[#524E6E] font-mono tabular-nums">
            Gross {naira(summary?.confirmedGrossTotal ?? 0)} collected
          </p>
        </div>

        <div className="rounded-xl border border-[#E5E2F5] bg-white p-4">
          <p className="text-xs font-medium text-[#524E6E]">Awaiting & part-paid</p>
          <p className="mt-1.5 font-mono text-xl font-bold tabular-nums text-[#8A5300] sm:text-2xl">
            {naira((summary?.awaitingTotal ?? 0) + (summary?.partPaidRemainingTotal ?? 0))}
          </p>
          <p className="mt-1 text-xs text-[#524E6E] font-mono tabular-nums">
            {summary?.awaitingCount ?? 0} awaiting · {summary?.partPaidCount ?? 0} part-paid
          </p>
        </div>

        <div className="rounded-xl border border-[#E5E2F5] bg-white p-4">
          <p className="text-xs font-medium text-[#524E6E]">Overpaid & refunds</p>
          <p className="mt-1.5 font-mono text-xl font-bold tabular-nums text-[#16132B] sm:text-2xl">
            {naira((summary?.overpaidTotal ?? 0) + (summary?.refundsTotal ?? 0))}
          </p>
          <p className="mt-1 text-xs text-[#524E6E] font-mono tabular-nums">
            {summary?.overpaidCount ?? 0} overpaid · {summary?.expiredCount ?? 0} expired
          </p>
        </div>

        <div className="rounded-xl border border-[#E5E2F5] bg-white p-4">
          <p className="text-xs font-medium text-[#524E6E]">Confirmed settlements</p>
          <p className="mt-1.5 font-mono text-xl font-bold tabular-nums text-[#16A34A] sm:text-2xl">
            {naira(summary?.settlementSettledTotal ?? 0)}
          </p>
          <p className="mt-1 text-xs text-[#524E6E] font-mono tabular-nums">
            {naira(
              (summary?.settlementScheduledTotal ?? 0) + (summary?.settlementProcessingTotal ?? 0),
            )}{" "}
            scheduled/processing · {naira(summary?.settlementConfirmedPendingTotal ?? 0)} awaiting
            batch
            {(summary?.settlementFailedCount ?? 0) > 0
              ? ` · ${summary?.settlementFailedCount} failed`
              : ""}
          </p>
        </div>
      </section>

      {/* Command Deck + Underline Tab Rail */}
      <section className="mb-5 rounded-xl border border-[#E5E2F5] bg-white px-4 pt-3.5 pb-0 sm:px-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="relative flex-1 max-w-md">
            <Search
              size={15}
              className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-[#524E6E]"
              aria-hidden="true"
            />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search customer, #order, Paystack ref…"
              className="w-full min-h-[40px] rounded-lg border border-[#C6C0DE] bg-[#F7F6FC] pl-9 pr-3 text-sm text-[#16132B] placeholder:text-[#524E6E]"
            />
          </div>

          <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-1 sm:pb-0">
            {statusChips.map((chip) => (
              <button
                key={chip.id}
                type="button"
                onClick={() => setStatusFilter(chip.id)}
                className={`min-h-[34px] rounded-lg px-2.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                  statusFilter === chip.id
                    ? "bg-[#6039F5] text-white"
                    : "border border-[#E5E2F5] bg-white text-[#524E6E] hover:bg-[#F7F6FC]"
                }`}
              >
                {chip.label}
              </button>
            ))}
          </div>
        </div>

        {/* Scrollbar-free underline tabs */}
        <div
          role="tablist"
          aria-label="Payments sections"
          className="mt-3 flex items-center gap-6 overflow-x-auto no-scrollbar border-t border-[#F2EEFE]"
        >
          {tabs.map((t) => {
            const active = activeTab === t.id;
            return (
              <button
                key={t.id}
                role="tab"
                type="button"
                aria-selected={active}
                onClick={() => setActiveTab(t.id)}
                className={`relative py-3 text-xs sm:text-sm font-semibold whitespace-nowrap shrink-0 transition-colors border-b-2 ${
                  active
                    ? "border-[#6039F5] text-[#6039F5]"
                    : "border-transparent text-[#524E6E] hover:text-[#16132B]"
                }`}
              >
                <span>{t.label}</span>
                <span className="ml-1.5 font-mono text-xs tabular-nums text-[#524E6E]">
                  {t.count}
                </span>
              </button>
            );
          })}
        </div>
      </section>

      {/* Loading & Error states */}
      {isLoading ? (
        <div className="space-y-3">
          {[1, 2, 3].map((idx) => (
            <div
              key={idx}
              className="h-24 animate-pulse rounded-xl border border-[#E5E2F5] bg-white"
            />
          ))}
        </div>
      ) : error ? (
        <div className="rounded-xl border border-[#F4C7C3] bg-white p-6 text-center">
          <p className="text-sm font-semibold text-[#B42318]">
            {error instanceof Error ? error.message : "Could not load payments ledger."}
          </p>
          <button
            type="button"
            onClick={() => void refetch()}
            className="mt-3 min-h-[40px] rounded-lg bg-[#6039F5] px-4 text-xs font-semibold text-white"
          >
            Try again
          </button>
        </div>
      ) : (
        <>
          {/* TAB 1: ALL PAYMENTS LEDGER */}
          {activeTab === "ledger" && (
            <div className="rounded-xl border border-[#E5E2F5] bg-white overflow-hidden">
              {filteredRows.length === 0 ? (
                <Empty>
                  No orders match this filter yet. Once orders are quoted or placed, their Paystack
                  payment links and live confirmations appear here.
                </Empty>
              ) : (
                <>
                  {/* Desktop ledger table */}
                  <div className="hidden md:block overflow-x-auto">
                    <table>
                      <thead>
                        <tr>
                          <th>Order & customer</th>
                          <th>Provider status</th>
                          <th>Payment link & ref</th>
                          <th className="text-right">Order total</th>
                          <th className="text-right">Shared fee & net</th>
                          <th className="text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredRows.map((row) => {
                          const isBusy = busyKey === row.key;
                          const sett = SETTLEMENT_DISPLAY[row.settlementStatus];
                          const completed = isPaymentCompletedStatus(
                            row.status,
                            row.supabaseOrderStatus,
                          );
                          return (
                            <tr key={row.key} className="hover:bg-[#F7F6FC]">
                              <td>
                                <div className="font-semibold text-[#16132B]">
                                  {row.orderNumber ? `#${row.orderNumber}` : "Order"} ·{" "}
                                  {row.customerName}
                                </div>
                                <div className="mt-0.5 text-xs text-[#524E6E] truncate max-w-[260px]">
                                  {row.itemsSummary}
                                </div>
                                <div className="mt-0.5 text-[11px] text-[#524E6E]">
                                  {row.channel} · {formatDateTimeShort(row.createdAt)}
                                </div>
                              </td>
                              <td>
                                <StatusLabel status={row.status} />
                                {row.status === "part-paid" && (
                                  <div className="mt-1 text-xs font-mono tabular-nums text-[#8A5300]">
                                    Paid {naira(row.amountPaid)} · Due {naira(row.balanceDue)}
                                  </div>
                                )}
                                {row.status === "overpaid" && (
                                  <div className="mt-1 text-xs font-mono tabular-nums text-[#6039F5]">
                                    +{naira(row.overpaidBy)} excess
                                  </div>
                                )}
                                <div className={`mt-1 text-[11px] font-medium ${sett.textClass}`}>
                                  {sett.label}
                                </div>
                              </td>
                              <td>
                                {completed ? (
                                  <div className="space-y-1">
                                    <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#16A34A]">
                                      <CheckCircle2 size={12} aria-hidden="true" />
                                      <span>Payment completed</span>
                                    </span>
                                    {row.reference && (
                                      <div className="font-mono text-[11px] text-[#524E6E]">
                                        {row.reference}
                                      </div>
                                    )}
                                  </div>
                                ) : row.paymentUrl ? (
                                  <div className="space-y-1">
                                    <div className="flex items-center gap-1.5">
                                      <button
                                        type="button"
                                        onClick={() =>
                                          void handleCopy(
                                            row.paymentUrl,
                                            `link:${row.key}`,
                                            "Paystack link",
                                          )
                                        }
                                        className="inline-flex items-center gap-1 rounded border border-[#E5E2F5] bg-[#F7F6FC] px-2 py-1 text-xs font-semibold text-[#16132B] hover:bg-[#F2EEFE]"
                                      >
                                        {copiedKey === `link:${row.key}` ? (
                                          <Check size={12} className="text-[#6039F5]" />
                                        ) : (
                                          <Copy size={12} />
                                        )}
                                        <span>Copy link</span>
                                      </button>
                                      <a
                                        href={row.paymentUrl}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="inline-flex items-center gap-1 rounded border border-[#E5E2F5] bg-white px-2 py-1 text-xs font-semibold text-[#6039F5] hover:bg-[#F2EEFE]"
                                      >
                                        <span>Open</span>
                                        <ExternalLink size={11} />
                                      </a>
                                    </div>
                                    <div className="font-mono text-[11px] text-[#524E6E]">
                                      {row.reference || "Link ready"}
                                    </div>
                                  </div>
                                ) : (
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => void handleGenerateLink(row, false)}
                                    className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-[#6039F5] bg-white px-3 text-xs font-semibold text-[#6039F5] hover:bg-[#F2EEFE] disabled:opacity-60 whitespace-nowrap"
                                  >
                                    <Link2 size={13} />
                                    <span>Create Paystack link</span>
                                  </button>
                                )}
                              </td>
                              <td className="text-right font-mono tabular-nums">
                                <div className="font-semibold text-[#16132B]">
                                  {naira(row.orderAmount)}
                                </div>
                                <div className="text-[11px] text-[#524E6E]">
                                  Pay {naira(row.checkoutAmount)}
                                </div>
                              </td>
                              <td className="text-right font-mono tabular-nums">
                                <div className="font-bold text-[#6039F5]">
                                  Net {naira(row.netSettlement)}
                                </div>
                                <div className="text-[11px] text-[#524E6E]">
                                  Cust +{naira(row.customerFeeShare)} · Seller -
                                  {naira(row.sellerFeeShare)}
                                </div>
                              </td>
                              <td className="text-right">
                                <div className="inline-flex flex-wrap justify-end gap-1.5">
                                  <Link
                                    to="/doc/$token"
                                    params={{ token: row.documentToken }}
                                    search={{ type: "invoice" }}
                                    className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-[#E5E2F5] bg-white px-2.5 text-xs font-semibold text-[#16132B] hover:bg-[#F7F6FC] whitespace-nowrap"
                                  >
                                    <FileText size={12} aria-hidden="true" />
                                    <span>View invoice</span>
                                  </Link>

                                  {!completed && (
                                    <>
                                      {row.reference && (
                                        <button
                                          type="button"
                                          disabled={isBusy}
                                          onClick={() => void handleVerify(row)}
                                          className="inline-flex min-h-[34px] items-center gap-1 rounded-lg bg-[#6039F5] px-2.5 text-xs font-semibold text-white hover:bg-[#4C26DC] disabled:opacity-60 whitespace-nowrap"
                                        >
                                          <RefreshCw
                                            size={12}
                                            className={isBusy ? "animate-spin" : ""}
                                          />
                                          <span>Verify</span>
                                        </button>
                                      )}
                                      {row.status === "part-paid" && (
                                        <button
                                          type="button"
                                          disabled={isBusy}
                                          onClick={() => void handleGenerateLink(row, true)}
                                          className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-[#D97706] bg-white px-2.5 text-xs font-semibold text-[#8A5300] hover:bg-[#FFF8EA] whitespace-nowrap"
                                        >
                                          <span>Balance link</span>
                                        </button>
                                      )}
                                      {row.status === "expired" &&
                                        Boolean(row.paymentUrl || row.reference) && (
                                          <button
                                            type="button"
                                            disabled={isBusy}
                                            onClick={() => void handleGenerateLink(row, false)}
                                            className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-[#C6C0DE] bg-white px-2.5 text-xs font-semibold text-[#16132B] hover:bg-[#F7F6FC] whitespace-nowrap"
                                          >
                                            <span>Refresh link</span>
                                          </button>
                                        )}
                                      <button
                                        type="button"
                                        disabled={isBusy}
                                        onClick={() => setActiveTab("unpaid")}
                                        className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-[#E5E2F5] bg-white px-2.5 text-xs font-semibold text-[#16132B] hover:bg-[#F7F6FC] whitespace-nowrap"
                                      >
                                        <span>Nudge</span>
                                      </button>
                                    </>
                                  )}

                                  {completed && (
                                    <>
                                      <Link
                                        to="/doc/$token"
                                        params={{ token: row.documentToken }}
                                        search={{ type: "receipt" }}
                                        className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-[#C6C0DE] bg-white px-2.5 text-xs font-semibold text-[#6039F5] hover:bg-[#F2EEFE] whitespace-nowrap"
                                      >
                                        <ReceiptText size={12} aria-hidden="true" />
                                        <span>Receipt</span>
                                      </Link>
                                      {(() => {
                                        const refundPending =
                                          row.refundStatus === "pending" ||
                                          row.refundStatus === "requested";
                                        const fullyRefunded =
                                          row.refundStatus === "refunded" ||
                                          row.amountPaid - row.refundAmount <= 0;
                                        const disabled = refundPending || fullyRefunded;
                                        return (
                                          <button
                                            type="button"
                                            disabled={disabled}
                                            onClick={() => setRefundTarget(row)}
                                            className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-[#E5E2F5] bg-white px-2.5 text-xs font-semibold text-[#524E6E] hover:bg-[#FDF2F2] hover:text-[#B42318] whitespace-nowrap disabled:cursor-not-allowed disabled:opacity-50"
                                          >
                                            <RotateCcw size={12} />
                                            <span>
                                              {refundPending
                                                ? "Refund pending"
                                                : row.refundStatus === "refunded"
                                                  ? "Refunded"
                                                  : row.refundStatus === "failed"
                                                    ? "Retry refund"
                                                    : "Refund"}
                                            </span>
                                          </button>
                                        );
                                      })()}
                                    </>
                                  )}
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>

                  {/* Mobile cards */}
                  <div className="divide-y divide-[#F2EEFE] md:hidden">
                    {filteredRows.map((row) => {
                      const isBusy = busyKey === row.key;
                      const completed = isPaymentCompletedStatus(
                        row.status,
                        row.supabaseOrderStatus,
                      );
                      return (
                        <div key={row.key} className="p-4 space-y-2.5">
                          <div className="flex items-start justify-between gap-3">
                            <div>
                              <p className="text-sm font-bold text-[#16132B]">
                                {row.orderNumber ? `#${row.orderNumber}` : "Order"} ·{" "}
                                {row.customerName}
                              </p>
                              <p className="mt-0.5 text-xs text-[#524E6E]">{row.itemsSummary}</p>
                            </div>
                            <div className="text-right font-mono tabular-nums">
                              <p className="text-sm font-bold text-[#16132B]">
                                {naira(row.orderAmount)}
                              </p>
                              <p className="text-[11px] font-semibold text-[#6039F5]">
                                Net {naira(row.netSettlement)}
                              </p>
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                            <div className="flex flex-wrap items-center gap-2">
                              <StatusLabel status={row.status} />
                              <span
                                className={`text-[11px] font-medium ${SETTLEMENT_DISPLAY[row.settlementStatus].textClass}`}
                              >
                                · {SETTLEMENT_DISPLAY[row.settlementStatus].label}
                              </span>
                            </div>
                            <span className="font-mono text-[11px] text-[#524E6E]">
                              {row.reference || (completed ? "Paid" : "No link generated yet")}
                            </span>
                          </div>

                          <div className="text-[11px] font-mono tabular-nums text-[#524E6E]">
                            Checkout {naira(row.checkoutAmount)} (Cust fee +
                            {naira(row.customerFeeShare)} · Seller fee -{naira(row.sellerFeeShare)})
                          </div>

                          <div className="flex flex-wrap gap-2 pt-1">
                            <Link
                              to="/doc/$token"
                              params={{ token: row.documentToken }}
                              search={{ type: "invoice" }}
                              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#C6C0DE] bg-white px-3 text-xs font-semibold text-[#16132B] hover:bg-[#F7F6FC]"
                            >
                              <FileText size={13} aria-hidden="true" />
                              <span>View invoice</span>
                            </Link>

                            {!completed && (
                              <>
                                {row.paymentUrl ? (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      void handleCopy(
                                        row.paymentUrl,
                                        `m:${row.key}`,
                                        "Paystack link",
                                      )
                                    }
                                    className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#C6C0DE] bg-white px-3 text-xs font-semibold text-[#16132B]"
                                  >
                                    <Copy size={13} />
                                    <span>Copy Paystack link</span>
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => void handleGenerateLink(row, false)}
                                    className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-[#6039F5] px-3 text-xs font-semibold text-white"
                                  >
                                    <Link2 size={13} />
                                    <span>{isBusy ? "Generating…" : "Generate link"}</span>
                                  </button>
                                )}

                                {row.reference && (
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => void handleVerify(row)}
                                    className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-[#6039F5] px-3 text-xs font-semibold text-white"
                                  >
                                    <RefreshCw size={13} className={isBusy ? "animate-spin" : ""} />
                                    <span>Verify payment</span>
                                  </button>
                                )}
                              </>
                            )}

                            {completed && (
                              <>
                                <Link
                                  to="/doc/$token"
                                  params={{ token: row.documentToken }}
                                  search={{ type: "receipt" }}
                                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#C6C0DE] bg-white px-3 text-xs font-semibold text-[#6039F5]"
                                >
                                  <ReceiptText size={13} aria-hidden="true" />
                                  <span>Receipt</span>
                                </Link>
                                {(() => {
                                  const refundPending =
                                    row.refundStatus === "pending" ||
                                    row.refundStatus === "requested";
                                  const fullyRefunded =
                                    row.refundStatus === "refunded" ||
                                    row.amountPaid - row.refundAmount <= 0;
                                  const disabled = refundPending || fullyRefunded;
                                  return (
                                    <button
                                      type="button"
                                      disabled={disabled}
                                      onClick={() => setRefundTarget(row)}
                                      className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#E5E2F5] bg-white px-3 text-xs font-semibold text-[#524E6E] disabled:cursor-not-allowed disabled:opacity-50"
                                    >
                                      <RotateCcw size={13} />
                                      <span>
                                        {refundPending
                                          ? "Refund pending"
                                          : row.refundStatus === "refunded"
                                            ? "Refunded"
                                            : row.refundStatus === "failed"
                                              ? "Retry refund"
                                              : "Refund"}
                                      </span>
                                    </button>
                                  );
                                })()}
                              </>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </>
              )}
            </div>
          )}

          {/* TAB 2: UNPAID & DRAFTED NUDGES */}
          {activeTab === "unpaid" && (
            <div className="space-y-4">
              {unpaidRows.length === 0 ? (
                <div className="rounded-xl border border-[#E5E2F5] bg-white p-6 text-center">
                  <CheckCircle2 size={28} className="mx-auto text-[#16A34A]" />
                  <p className="mt-2 text-sm font-semibold text-[#16132B]">
                    Every order in this view is confirmed
                  </p>
                  <p className="mt-1 text-xs text-[#524E6E]">
                    Unpaid, part-paid, and expired payment links automatically appear here with
                    ready-to-send customer nudges.
                  </p>
                </div>
              ) : (
                unpaidRows.map((row) => {
                  const isBusy = busyKey === row.key;
                  const draftMsg = nudgeEdits[row.key] ?? row.nudgeDraft;
                  return (
                    <article
                      key={row.key}
                      className="rounded-xl border border-[#E5E2F5] bg-white p-4 sm:p-5"
                    >
                      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="text-base font-bold text-[#16132B]">
                              {row.orderNumber ? `#${row.orderNumber}` : "Order"} ·{" "}
                              {row.customerName}
                            </h3>
                            <span aria-hidden="true" className="text-[#C6C0DE]">
                              ·
                            </span>
                            <StatusLabel status={row.status} />
                            {row.lastDeliveryStatus && (
                              <>
                                <span aria-hidden="true" className="text-[#C6C0DE]">
                                  ·
                                </span>
                                <WhatsAppDeliveryStatusLabel status={row.lastDeliveryStatus} />
                              </>
                            )}
                          </div>
                          <p className="mt-1 text-xs text-[#524E6E]">
                            {row.itemsSummary} · {row.customerPhone || "No phone saved"}
                            {row.lastNudgeAt
                              ? ` · Last nudged ${formatDateTimeShort(row.lastNudgeAt)}`
                              : ""}
                          </p>
                        </div>

                        <div className="text-left sm:text-right font-mono tabular-nums">
                          {row.status === "part-paid" ? (
                            <>
                              <p className="text-base font-bold text-[#8A5300]">
                                Balance due: {naira(row.balanceDue)}
                              </p>
                              <p className="text-xs text-[#524E6E]">
                                Paid {naira(row.amountPaid)} of {naira(row.checkoutAmount)}
                              </p>
                            </>
                          ) : (
                            <>
                              <p className="text-base font-bold text-[#16132B]">
                                Due: {naira(row.checkoutAmount)}
                              </p>
                              <p className="text-xs text-[#524E6E]">
                                Order {naira(row.orderAmount)} + Fee {naira(row.customerFeeShare)}
                              </p>
                            </>
                          )}
                        </div>
                      </div>

                      <div className="mt-3.5">
                        <label
                          htmlFor={`nudge-${row.key}`}
                          className="block text-xs font-semibold text-[#16132B]"
                        >
                          Drafted follow-up nudge (editable)
                        </label>
                        <textarea
                          id={`nudge-${row.key}`}
                          rows={3}
                          value={draftMsg}
                          onChange={(e) =>
                            setNudgeEdits((prev) => ({ ...prev, [row.key]: e.target.value }))
                          }
                          className="mt-1.5 w-full rounded-lg border border-[#7A7499] bg-[#F7F6FC] px-3.5 py-2.5 text-sm text-[#16132B]"
                        />
                      </div>

                      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <Link
                            to="/doc/$token"
                            params={{ token: row.documentToken }}
                            search={{ type: "invoice" }}
                            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#C6C0DE] bg-white px-3.5 text-xs font-semibold text-[#16132B] hover:bg-[#F7F6FC]"
                          >
                            <FileText size={13} aria-hidden="true" />
                            <span>View invoice</span>
                          </Link>

                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleGenerateLink(row, row.status === "part-paid")}
                            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#C6C0DE] bg-white px-3.5 text-xs font-semibold text-[#16132B] hover:bg-[#F7F6FC]"
                          >
                            <Link2 size={13} />
                            <span>
                              {row.status === "part-paid"
                                ? "Generate balance link"
                                : row.paymentUrl
                                  ? "Regenerate Paystack link"
                                  : "Attach Paystack link"}
                            </span>
                          </button>

                          {row.reference && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleVerify(row)}
                              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#C6C0DE] bg-white px-3.5 text-xs font-semibold text-[#6039F5] hover:bg-[#F2EEFE]"
                            >
                              <RefreshCw size={13} className={isBusy ? "animate-spin" : ""} />
                              <span>Check Paystack status</span>
                            </button>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              void handleCopy(draftMsg, `nudge:${row.key}`, "Nudge text")
                            }
                            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#E5E2F5] bg-white px-3 text-xs font-semibold text-[#16132B] hover:bg-[#F7F6FC]"
                          >
                            <Copy size={13} />
                            <span>Copy</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setWaTemplateTarget({ row, purpose: "payment_nudge" })}
                            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#C6C0DE] bg-white px-3.5 text-xs font-semibold text-[#4C26DC] hover:bg-[#F2EEFE] whitespace-nowrap"
                          >
                            <Send size={13} />
                            <span>WhatsApp template</span>
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleSendNudgeOrReceipt(row, "nudge", draftMsg)}
                            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-[#6039F5] px-4 text-xs font-semibold text-white hover:bg-[#4C26DC] disabled:opacity-60 whitespace-nowrap"
                          >
                            <Send size={13} />
                            <span>Send WhatsApp nudge</span>
                          </button>
                        </div>
                      </div>
                    </article>
                  );
                })
              )}
            </div>
          )}

          {/* TAB 3: AUTOMATIC RECEIPTS */}
          {activeTab === "receipts" && (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              {receiptRows.length === 0 ? (
                <div className="lg:col-span-2 rounded-xl border border-[#E5E2F5] bg-white p-6">
                  <Empty>
                    Receipts are generated automatically as soon as Paystack confirms an order.
                  </Empty>
                </div>
              ) : (
                receiptRows.map((row) => {
                  const isBusy = busyKey === row.key;
                  return (
                    <article
                      key={row.key}
                      className="rounded-xl border border-[#E5E2F5] bg-white p-5 flex flex-col justify-between gap-4"
                    >
                      <div>
                        <div className="flex items-start justify-between gap-3">
                          <div>
                            <h3 className="text-base font-bold text-[#16132B]">
                              {row.orderNumber ? `Receipt #${row.orderNumber}` : "Payment Receipt"}{" "}
                              · {row.customerName}
                            </h3>
                            <p className="mt-0.5 text-xs text-[#524E6E]">
                              {row.receiptSent
                                ? `Sent via ${row.receiptChannel || "WhatsApp"} · ${formatDateTimeShort(row.receiptSentAt)}`
                                : "Confirmed · ready to share with customer"}
                            </p>
                          </div>
                          <div className="flex flex-col items-end gap-1">
                            <span
                              className={`text-xs font-semibold ${row.receiptSent ? "text-[#16A34A]" : "text-[#D97706]"}`}
                            >
                              {row.receiptSent ? "Receipt sent" : "Ready"}
                            </span>
                            {row.lastDeliveryStatus && (
                              <WhatsAppDeliveryStatusLabel status={row.lastDeliveryStatus} />
                            )}
                          </div>
                        </div>

                        <pre className="mt-3 whitespace-pre-wrap rounded-lg border border-[#F2EEFE] bg-[#F7F6FC] p-3.5 font-mono text-xs leading-relaxed text-[#16132B]">
                          {row.receiptMessage}
                        </pre>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#F2EEFE] pt-3">
                        <div className="flex flex-wrap items-center gap-2">
                          <Link
                            to="/doc/$token"
                            params={{ token: row.documentToken }}
                            search={{ type: "receipt" }}
                            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#E5E2F5] bg-white px-3 text-xs font-semibold text-[#16132B] hover:bg-[#F7F6FC]"
                          >
                            <Printer size={13} aria-hidden="true" />
                            <span>Open receipt</span>
                          </Link>
                          <Link
                            to="/doc/$token"
                            params={{ token: row.documentToken }}
                            search={{ type: "invoice" }}
                            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#E5E2F5] bg-white px-3 text-xs font-semibold text-[#16132B] hover:bg-[#F7F6FC]"
                          >
                            <FileText size={13} aria-hidden="true" />
                            <span>View invoice</span>
                          </Link>
                          <button
                            type="button"
                            onClick={() =>
                              void handleCopy(row.receiptMessage, `rcpt:${row.key}`, "Receipt")
                            }
                            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#E5E2F5] bg-white px-3 text-xs font-semibold text-[#16132B] hover:bg-[#F7F6FC]"
                          >
                            <Copy size={13} />
                            <span>Copy</span>
                          </button>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setWaTemplateTarget({ row, purpose: "payment_receipt" })}
                            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#C6C0DE] bg-white px-3 text-xs font-semibold text-[#4C26DC] hover:bg-[#F2EEFE] whitespace-nowrap"
                          >
                            <Send size={13} />
                            <span>WhatsApp template</span>
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() =>
                              void handleSendNudgeOrReceipt(row, "receipt", row.receiptMessage)
                            }
                            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-[#6039F5] px-3.5 text-xs font-semibold text-white hover:bg-[#4C26DC] disabled:opacity-60 whitespace-nowrap"
                          >
                            <MessageSquare size={13} />
                            <span>{row.receiptSent ? "Resend receipt" : "Send on WhatsApp"}</span>
                          </button>
                        </div>
                      </div>
                    </article>
                  );
                })
              )}
            </div>
          )}

          {/* TAB 4: SETTLEMENTS (P2) */}
          {activeTab === "settlements" && (
            <div className="space-y-5">
              <div className="rounded-xl border border-[#E5E2F5] bg-white p-5">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex items-start gap-3">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#F2EEFE] text-[#6039F5]">
                      <Landmark size={18} aria-hidden="true" />
                    </div>
                    <div>
                      <h2 className="text-base font-bold text-[#16132B]">
                        Bank Settlement Destination & Payout Schedule
                      </h2>
                      <p className="mt-0.5 text-xs text-[#524E6E]">
                        {settingsPayments?.bankName
                          ? `${settingsPayments.bankName} · ${settingsPayments.accountName || "Verified Account"} · ${settingsPayments.accountNumber}`
                          : "Connect your bank subaccount so confirmed customer payments settle straight to your bank."}
                        {" · "}
                        Schedule:{" "}
                        <span className="font-semibold text-[#16132B]">
                          {settingsPayments?.payoutSchedule === "weekly"
                            ? "Weekly (Fridays)"
                            : settingsPayments?.payoutSchedule === "manual"
                              ? "Manual hold"
                              : "T+1 Daily automatic"}
                        </span>
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={busyKey === "sync_settlements"}
                      onClick={() => void handleSyncSettlements()}
                      className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-[#6039F5] px-4 text-xs font-semibold text-white hover:bg-[#4C26DC] disabled:opacity-60 whitespace-nowrap"
                    >
                      <RefreshCw
                        size={13}
                        className={busyKey === "sync_settlements" ? "animate-spin" : ""}
                      />
                      <span>
                        {busyKey === "sync_settlements" ? "Syncing…" : "Sync settlements"}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setSubaccountModalOpen(true)}
                      className="min-h-[40px] rounded-lg border border-[#C6C0DE] bg-white px-4 text-xs font-semibold text-[#16132B] hover:bg-[#F2EEFE] whitespace-nowrap"
                    >
                      Update subaccount
                    </button>
                  </div>
                </div>
                {workspace?.settlementSyncError && (
                  <p className="mt-3 rounded-lg border border-[#F4C7C3] bg-[#FDF2F2] px-3 py-2 text-xs font-medium text-[#B42318]">
                    {workspace.settlementSyncError}
                  </p>
                )}
              </div>

              {settlements.length > 0 && (
                <div className="rounded-xl border border-[#E5E2F5] bg-white overflow-hidden">
                  <div className="border-b border-[#F2EEFE] px-5 py-3.5">
                    <h3 className="text-sm font-bold text-[#16132B]">
                      Paystack Subaccount Payout Batches
                    </h3>
                  </div>
                  <div className="overflow-x-auto">
                    <table>
                      <thead>
                        <tr>
                          <th>Batch ID</th>
                          <th>Destination</th>
                          <th>Settlement date</th>
                          <th>Status</th>
                          <th className="text-right">Deductions</th>
                          <th className="text-right">Net paid to bank</th>
                        </tr>
                      </thead>
                      <tbody>
                        {settlements.map((s) => {
                          const normalized =
                            s.normalizedStatus ?? mapPaystackSettlementStatus(s.status);
                          const batchDisplay = SETTLEMENT_DISPLAY[normalized];
                          return (
                            <tr key={s.id}>
                              <td className="font-mono text-xs">{s.id}</td>
                              <td className="text-xs text-[#524E6E]">{s.bankAccount}</td>
                              <td className="text-xs text-[#524E6E]">
                                {formatDateTimeShort(s.settlementDate)}
                              </td>
                              <td>
                                <span className={`text-xs font-semibold ${batchDisplay.textClass}`}>
                                  {batchDisplay.label}
                                </span>
                                {s.failureReason && (
                                  <div className="mt-0.5 text-[11px] text-[#DC2626]">
                                    {s.failureReason}
                                  </div>
                                )}
                              </td>
                              <td className="text-right font-mono text-xs tabular-nums text-[#524E6E]">
                                {naira(s.deductions)}
                              </td>
                              <td className="text-right font-mono text-sm font-bold tabular-nums text-[#16132B]">
                                {naira(s.settledAmount)}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              <div className="rounded-xl border border-[#E5E2F5] bg-white overflow-hidden">
                <div className="border-b border-[#F2EEFE] px-5 py-3.5">
                  <h3 className="text-sm font-bold text-[#16132B]">
                    Order-by-Order Subaccount Settlement Breakdown
                  </h3>
                </div>
                {settlementRows.length === 0 ? (
                  <Empty>Confirmed orders awaiting or completing payout appear here.</Empty>
                ) : (
                  <div className="overflow-x-auto">
                    <table>
                      <thead>
                        <tr>
                          <th>Order & customer</th>
                          <th>Paid at</th>
                          <th>Settlement status & batch</th>
                          <th className="text-right">Paid by buyer</th>
                          <th className="text-right">Shared deductions</th>
                          <th className="text-right">Net to seller</th>
                        </tr>
                      </thead>
                      <tbody>
                        {settlementRows.map((row) => {
                          const sett = SETTLEMENT_DISPLAY[row.settlementStatus];
                          return (
                            <tr key={row.key}>
                              <td>
                                <span className="font-semibold text-[#16132B]">
                                  {row.orderNumber ? `#${row.orderNumber}` : "Order"} ·{" "}
                                  {row.customerName}
                                </span>
                                <div className="text-[11px] font-mono text-[#524E6E]">
                                  {row.subaccountCode || "Main account payout"}
                                </div>
                              </td>
                              <td className="text-xs text-[#524E6E]">
                                {formatDateTimeShort(row.paidAt || row.createdAt)}
                              </td>
                              <td>
                                <span className={`text-xs font-semibold ${sett.textClass}`}>
                                  {sett.label}
                                </span>
                                {row.settlementBatchId && (
                                  <div className="mt-0.5 text-[11px] font-mono text-[#524E6E]">
                                    Batch #{row.settlementBatchId}
                                    {row.settledAt
                                      ? ` · Settled ${formatDateTimeShort(row.settledAt)}`
                                      : row.settlementScheduledAt
                                        ? ` · Date ${formatDateTimeShort(row.settlementScheduledAt)}`
                                        : ""}
                                  </div>
                                )}
                                {row.settlementFailureReason && (
                                  <div className="mt-0.5 text-[11px] text-[#DC2626]">
                                    {row.settlementFailureReason}
                                  </div>
                                )}
                              </td>
                              <td className="text-right font-mono tabular-nums text-[#16132B]">
                                {naira(row.amountPaid || row.checkoutAmount)}
                              </td>
                              <td className="text-right font-mono text-xs tabular-nums text-[#524E6E]">
                                {naira(row.platformFee + row.providerFee)}
                              </td>
                              <td className="text-right font-mono font-bold tabular-nums text-[#6039F5]">
                                {naira(row.netSettlement)}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {(workspace?.payoutNotifications?.length ?? 0) > 0 && (
                <div className="rounded-xl border border-[#E5E2F5] bg-white p-5 space-y-3">
                  <div className="flex items-center gap-2">
                    <ShieldCheck size={16} className="text-[#6039F5]" aria-hidden="true" />
                    <h3 className="text-sm font-bold text-[#16132B]">
                      Payout Account Security Notifications
                    </h3>
                  </div>
                  <div className="divide-y divide-[#F2EEFE]">
                    {(workspace?.payoutNotifications ?? []).map((note) => (
                      <div key={note.id} className="py-2.5 first:pt-0 last:pb-0">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p className="text-xs font-semibold text-[#16132B]">{note.title}</p>
                          <span className="text-[11px] font-mono text-[#524E6E]">
                            {formatDateTimeShort(note.createdAt)}
                          </span>
                        </div>
                        <p className="mt-0.5 text-xs text-[#524E6E]">{note.body}</p>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {(workspace?.payoutHistory?.length ?? 0) > 0 && (
                <div className="rounded-xl border border-[#E5E2F5] bg-white overflow-hidden">
                  <div className="border-b border-[#F2EEFE] px-5 py-3.5">
                    <h3 className="text-sm font-bold text-[#16132B]">
                      Payout Subaccount Change Audit Log
                    </h3>
                  </div>
                  <div className="overflow-x-auto">
                    <table>
                      <thead>
                        <tr>
                          <th>Action</th>
                          <th>Previous subaccount</th>
                          <th>Verified subaccount</th>
                          <th>Verification</th>
                          <th>Timestamp</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(workspace?.payoutHistory ?? []).map((item) => {
                          const bankName =
                            typeof item.verifiedDetails["bankName"] === "string"
                              ? item.verifiedDetails["bankName"]
                              : "";
                          const masked =
                            typeof item.verifiedDetails["accountNumberMasked"] === "string"
                              ? item.verifiedDetails["accountNumberMasked"]
                              : "";
                          return (
                            <tr key={item.id}>
                              <td className="text-xs font-semibold capitalize text-[#16132B]">
                                {item.action}
                              </td>
                              <td className="font-mono text-xs text-[#524E6E]">
                                {item.previousSubaccountCode || "—"}
                              </td>
                              <td>
                                <div className="font-mono text-xs font-semibold text-[#16132B]">
                                  {item.newSubaccountCode}
                                </div>
                                {(bankName || masked) && (
                                  <div className="text-[11px] text-[#524E6E]">
                                    {[bankName, masked].filter(Boolean).join(" · ")}
                                  </div>
                                )}
                              </td>
                              <td className="text-xs text-[#16A34A] font-medium">
                                Password step-up
                              </td>
                              <td className="text-xs text-[#524E6E] whitespace-nowrap">
                                {formatDateTimeShort(item.createdAt)}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* TAB 5: REFUNDS & RECONCILIATION EXPORT (P2) */}
          {activeTab === "refunds" && (
            <div className="space-y-4">
              <div className="flex flex-col gap-3 rounded-xl border border-[#E5E2F5] bg-white p-5 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <h2 className="text-base font-bold text-[#16132B]">
                    Refund Tracking & Full Reconciliation Export
                  </h2>
                  <p className="mt-1 text-xs text-[#524E6E]">
                    Overpaid orders are flagged automatically for excess refund. Export the full
                    ledger with Paystack references, shared fees, net payouts, and refund IDs.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => handleExportCsv(rows)}
                  className="inline-flex min-h-[42px] items-center gap-2 rounded-lg bg-[#6039F5] px-4 text-xs font-semibold text-white hover:bg-[#4C26DC] whitespace-nowrap shrink-0"
                >
                  <Download size={14} />
                  <span>Download Full Reconciliation CSV</span>
                </button>
              </div>

              <div className="rounded-xl border border-[#E5E2F5] bg-white overflow-hidden">
                {refundRows.length === 0 ? (
                  <Empty>
                    No overpayments or refunds recorded yet. You can initiate a partial or full
                    refund from any confirmed order in All payments.
                  </Empty>
                ) : (
                  <div className="overflow-x-auto">
                    <table>
                      <thead>
                        <tr>
                          <th>Order & customer</th>
                          <th>Payment status</th>
                          <th>Refund status & ref</th>
                          <th className="text-right">Paid</th>
                          <th className="text-right">Refund amount</th>
                          <th className="text-right">Action</th>
                        </tr>
                      </thead>
                      <tbody>
                        {refundRows.map((row) => (
                          <tr key={row.key}>
                            <td>
                              <div className="font-semibold text-[#16132B]">
                                {row.orderNumber ? `#${row.orderNumber}` : "Order"} ·{" "}
                                {row.customerName}
                              </div>
                              <div className="text-xs text-[#524E6E]">
                                {row.refundReason || row.itemsSummary}
                              </div>
                            </td>
                            <td>
                              <StatusLabel status={row.status} />
                            </td>
                            <td>
                              <span
                                className={`text-xs font-semibold capitalize ${
                                  row.refundStatus === "failed"
                                    ? "text-[#B42318]"
                                    : row.refundStatus === "pending" ||
                                        row.refundStatus === "requested"
                                      ? "text-[#D97706]"
                                      : row.refundStatus === "partial"
                                        ? "text-[#6039F5]"
                                        : row.refundStatus === "refunded"
                                          ? "text-[#16A34A]"
                                          : "text-[#16132B]"
                                }`}
                              >
                                {row.refundStatus}
                              </span>
                              {row.refundReference && (
                                <div className="font-mono text-[11px] text-[#524E6E]">
                                  {row.refundReference}
                                </div>
                              )}
                              {row.refundFailureReason && (
                                <div className="mt-0.5 text-[11px] text-[#B42318]">
                                  {row.refundFailureReason}
                                </div>
                              )}
                            </td>
                            <td className="text-right font-mono tabular-nums">
                              {naira(row.amountPaid || row.orderAmount)}
                            </td>
                            <td className="text-right font-mono font-bold tabular-nums text-[#B42318]">
                              {naira(row.refundAmount)}
                              {(row.refundPendingAmount ?? 0) > 0 && (
                                <div className="text-[11px] font-normal text-[#524E6E]">
                                  + {naira(row.refundPendingAmount ?? 0)} pending
                                </div>
                              )}
                            </td>
                            <td className="text-right">
                              {row.refundStatus === "pending" ||
                              row.refundStatus === "requested" ? (
                                <button
                                  type="button"
                                  disabled={checkingRefundKey === row.key}
                                  onClick={() => void handleCheckRefund(row.key)}
                                  className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-[#C6C0DE] bg-white px-3 text-xs font-semibold text-[#16132B] hover:bg-[#F7F6FC] whitespace-nowrap disabled:cursor-not-allowed disabled:opacity-50"
                                >
                                  <RefreshCw
                                    size={12}
                                    className={checkingRefundKey === row.key ? "animate-spin" : ""}
                                  />
                                  <span>
                                    {checkingRefundKey === row.key
                                      ? "Checking…"
                                      : "Check with Paystack"}
                                  </span>
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  disabled={
                                    row.refundStatus === "refunded" ||
                                    row.amountPaid - row.refundAmount <= 0
                                  }
                                  onClick={() => setRefundTarget(row)}
                                  className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-[#C6C0DE] bg-white px-3 text-xs font-semibold text-[#16132B] hover:bg-[#F7F6FC] whitespace-nowrap disabled:cursor-not-allowed disabled:opacity-50"
                                >
                                  <CreditCard size={12} />
                                  <span>
                                    {row.refundStatus === "refunded"
                                      ? "Fully refunded"
                                      : "Issue refund"}
                                  </span>
                                </button>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}
        </>
      )}

      <SubaccountConnectModal
        open={subaccountModalOpen}
        onClose={() => setSubaccountModalOpen(false)}
        businessName={workspace?.businessName || "selliboo Store"}
        currentPayments={
          settingsPayments ?? {
            provider: "paystack",
            bankName: "",
            accountNumber: "",
            accountName: "",
            payoutSchedule: "daily",
            subaccountCode: "",
            checkoutCurrency: "NGN",
            autoSendReceipt: true,
            verificationStatus: "unverified",
            payoutHistory: [],
            payoutNotifications: [],
          }
        }
        paystackConfigured={Boolean(workspace?.paystackConfigured)}
        onConnected={refreshAll}
        onToast={showToast}
      />

      <PaymentRefundModal
        row={refundTarget}
        onClose={() => setRefundTarget(null)}
        onRefunded={refreshAll}
        onToast={showToast}
      />

      {waTemplateTarget && (
        <WhatsAppTemplateSendModal
          open={Boolean(waTemplateTarget)}
          onClose={() => setWaTemplateTarget(null)}
          contextSource="payments"
          contextPurpose={waTemplateTarget.purpose}
          customerName={waTemplateTarget.row.customerName}
          recipientPhone={waTemplateTarget.row.customerPhone}
          customerIdentityId={waTemplateTarget.row.customerIdentityId}
          conversationId={waTemplateTarget.row.conversationId}
          orderId={waTemplateTarget.row.orderId}
          orderNumber={waTemplateTarget.row.orderNumber}
          paymentKey={waTemplateTarget.row.key}
          suggestedDefaults={{
            orderNumber: waTemplateTarget.row.orderNumber,
            amountText: naira(
              waTemplateTarget.purpose === "payment_receipt"
                ? waTemplateTarget.row.amountPaid || waTemplateTarget.row.checkoutAmount
                : waTemplateTarget.row.status === "part-paid"
                  ? waTemplateTarget.row.balanceDue
                  : waTemplateTarget.row.checkoutAmount,
            ),
            itemsSummary: waTemplateTarget.row.itemsSummary,
            linkUrl:
              waTemplateTarget.purpose === "payment_receipt"
                ? `${window.location.origin}${waTemplateTarget.row.receiptPath}`
                : waTemplateTarget.row.paymentUrl ||
                  `${window.location.origin}${waTemplateTarget.row.invoicePath}`,
            shopName: workspace?.businessName || undefined,
          }}
          onSent={() => {
            refreshAll();
            showToast("Approved WhatsApp template dispatched.");
          }}
        />
      )}
    </AppShell>
  );
}
