import { useEffect, useState } from "react";
import { Building2, CheckCircle2, RefreshCw, X } from "lucide-react";
import { naira } from "@/components/app-shell";
import {
  computeSharedFeeSplit,
  type HydratedPaymentRow,
  type PaystackBankOption,
} from "@/lib/payments-ledger";
import type { PaymentsSetupConfig } from "@/lib/storefront-types";
import {
  connectPaystackSubaccount,
  fetchPaystackBanks,
  issuePaymentRefund,
} from "@/lib/storefront-sync";

export function SubaccountConnectModal({
  open,
  onClose,
  businessName,
  currentPayments,
  paystackConfigured,
  onConnected,
  onToast,
}: {
  open: boolean;
  onClose: () => void;
  businessName: string;
  currentPayments: PaymentsSetupConfig;
  paystackConfigured: boolean;
  onConnected: () => void;
  onToast: (msg: string) => void;
}) {
  const [mode, setMode] = useState<"create" | "link">(
    currentPayments.subaccountCode ? "link" : "create",
  );
  const [banks, setBanks] = useState<PaystackBankOption[]>([]);
  const [loadingBanks, setLoadingBanks] = useState(false);
  const [bankCode, setBankCode] = useState("");
  const [bankName, setBankName] = useState(currentPayments.bankName || "");
  const [accountNumber, setAccountNumber] = useState(currentPayments.accountNumber || "");
  const [bizName, setBizName] = useState(currentPayments.accountName || businessName || "");
  const [existingCode, setExistingCode] = useState(currentPayments.subaccountCode || "");
  const [payoutSchedule, setPayoutSchedule] = useState<"daily" | "weekly" | "manual">(
    currentPayments.payoutSchedule || "daily",
  );
  const [autoSendReceipt, setAutoSendReceipt] = useState<boolean>(
    currentPayments.autoSendReceipt ?? true,
  );
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");

  useEffect(() => {
    if (!open) return;
    setErrorMsg("");
    setBizName(currentPayments.accountName || businessName || "");
    setBankName(currentPayments.bankName || "");
    setAccountNumber(currentPayments.accountNumber || "");
    setExistingCode(currentPayments.subaccountCode || "");
    setPayoutSchedule(currentPayments.payoutSchedule || "daily");
    setAutoSendReceipt(currentPayments.autoSendReceipt ?? true);

    setLoadingBanks(true);
    fetchPaystackBanks()
      .then((res) => {
        setBanks(res.banks);
        if (currentPayments.bankName) {
          const matched = res.banks.find(
            (b) => b.name.toLowerCase() === currentPayments.bankName.toLowerCase(),
          );
          if (matched) setBankCode(matched.code);
        }
      })
      .finally(() => setLoadingBanks(false));
  }, [open, businessName, currentPayments]);

  if (!open) return null;

  const sampleSplit = computeSharedFeeSplit(25000);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg("");
    setSubmitting(true);
    try {
      const selectedBank = banks.find((b) => b.code === bankCode);
      const res = await connectPaystackSubaccount({
        mode,
        businessName: bizName.trim() || businessName,
        bankCode: bankCode || undefined,
        bankName: selectedBank?.name || bankName,
        accountNumber: accountNumber.trim(),
        existingSubaccountCode: existingCode.trim(),
        payoutSchedule,
        autoSendReceipt,
      });

      if (res.error) {
        setErrorMsg(res.error);
        return;
      }
      onToast(
        res.subaccountCode
          ? `Paystack subaccount ${res.subaccountCode} connected.`
          : "Payout details saved.",
      );
      onConnected();
      onClose();
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/45 p-0 sm:items-center sm:p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="subacct-modal-title"
        className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-t-2xl border border-[#DCE6E0] bg-white p-5 sm:rounded-2xl sm:p-6"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 border-b border-[#EEF3F0] pb-4">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#E7F6EF] text-[#0B7A5A]">
              <Building2 size={18} aria-hidden="true" />
            </div>
            <div>
              <h2 id="subacct-modal-title" className="text-lg font-bold text-[#0E1B16]">
                Paystack Subaccount & Split Payouts
              </h2>
              <p className="mt-0.5 text-xs text-[#4B5B54]">
                Route order payouts directly to your business bank with transparent shared fees.
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label="Close subaccount dialog"
            onClick={onClose}
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[#DCE6E0] text-[#4B5B54] hover:bg-[#F4F7F5]"
          >
            <X size={16} />
          </button>
        </div>

        {/* Mode toggle */}
        <div className="mt-4 grid grid-cols-2 gap-2 rounded-xl border border-[#DCE6E0] bg-[#F4F7F5] p-1">
          <button
            type="button"
            onClick={() => {
              setMode("create");
              setErrorMsg("");
            }}
            className={`min-h-[38px] rounded-lg px-3 text-xs font-semibold transition-colors whitespace-nowrap ${
              mode === "create"
                ? "bg-white text-[#0E1B16] shadow-xs"
                : "text-[#4B5B54] hover:text-[#0E1B16]"
            }`}
          >
            Register via bank account
          </button>
          <button
            type="button"
            onClick={() => {
              setMode("link");
              setErrorMsg("");
            }}
            className={`min-h-[38px] rounded-lg px-3 text-xs font-semibold transition-colors whitespace-nowrap ${
              mode === "link"
                ? "bg-white text-[#0E1B16] shadow-xs"
                : "text-[#4B5B54] hover:text-[#0E1B16]"
            }`}
          >
            Link existing ACCT_ code
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="mt-4 space-y-4">
          {mode === "create" ? (
            <>
              {!paystackConfigured && (
                <div className="rounded-xl border border-[#F2D59B] bg-[#FFF8EA] px-3.5 py-2.5 text-xs text-[#7A4A00]">
                  Add PAYSTACK_SECRET_KEY in environment secrets to register a new subaccount
                  directly, or switch to &quot;Link existing ACCT_ code&quot;.
                </div>
              )}
              <div>
                <label htmlFor="sub-biz" className="block text-xs font-semibold text-[#0E1B16]">
                  Settlement business name
                </label>
                <input
                  id="sub-biz"
                  type="text"
                  required
                  value={bizName}
                  onChange={(e) => setBizName(e.target.value)}
                  placeholder="e.g. Adanna Beauty Store"
                  className="mt-1 w-full min-h-[44px] rounded-lg border border-[#9DB0A6] px-3.5 text-sm text-[#0E1B16]"
                />
              </div>

              <div>
                <label htmlFor="sub-bank" className="block text-xs font-semibold text-[#0E1B16]">
                  Settlement bank
                </label>
                <select
                  id="sub-bank"
                  required
                  value={bankCode}
                  onChange={(e) => {
                    const code = e.target.value;
                    setBankCode(code);
                    const found = banks.find((b) => b.code === code);
                    if (found) setBankName(found.name);
                  }}
                  className="mt-1 w-full min-h-[44px] rounded-lg border border-[#9DB0A6] bg-white px-3 text-sm text-[#0E1B16]"
                >
                  <option value="">
                    {loadingBanks ? "Loading Nigerian banks…" : "Select bank…"}
                  </option>
                  {banks.map((b) => (
                    <option key={`${b.code}-${b.name}`} value={b.code}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="sub-acct" className="block text-xs font-semibold text-[#0E1B16]">
                  10-digit NUBAN account number
                </label>
                <input
                  id="sub-acct"
                  type="text"
                  inputMode="numeric"
                  required
                  maxLength={10}
                  value={accountNumber}
                  onChange={(e) => setAccountNumber(e.target.value.replace(/\D/g, "").slice(0, 10))}
                  placeholder="0123456789"
                  className="mt-1 w-full min-h-[44px] rounded-lg border border-[#9DB0A6] px-3.5 font-mono text-sm tabular-nums text-[#0E1B16]"
                />
              </div>
            </>
          ) : (
            <div>
              <label htmlFor="sub-code" className="block text-xs font-semibold text-[#0E1B16]">
                Paystack Subaccount Code
              </label>
              <input
                id="sub-code"
                type="text"
                required
                value={existingCode}
                onChange={(e) => setExistingCode(e.target.value)}
                placeholder="ACCT_xxxxxxxxxxxx"
                className="mt-1 w-full min-h-[44px] rounded-lg border border-[#9DB0A6] px-3.5 font-mono text-sm text-[#0E1B16]"
              />
              <p className="mt-1 text-xs text-[#5A6C63]">
                Verified live against Paystack when PAYSTACK_SECRET_KEY is active.
              </p>
            </div>
          )}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="sub-sched" className="block text-xs font-semibold text-[#0E1B16]">
                Payout cadence
              </label>
              <select
                id="sub-sched"
                value={payoutSchedule}
                onChange={(e) => setPayoutSchedule(e.target.value as "daily" | "weekly" | "manual")}
                className="mt-1 w-full min-h-[42px] rounded-lg border border-[#9DB0A6] bg-white px-3 text-sm text-[#0E1B16]"
              >
                <option value="daily">Daily automatic (T+1)</option>
                <option value="weekly">Weekly (Fridays)</option>
                <option value="manual">Manual payout hold</option>
              </select>
            </div>

            <label className="flex cursor-pointer items-center justify-between gap-2 rounded-xl border border-[#DCE6E0] bg-[#F8FAF9] px-3.5 py-2.5">
              <span className="text-xs font-semibold text-[#0E1B16]">
                Auto-send receipt on confirmation
              </span>
              <input
                type="checkbox"
                checked={autoSendReceipt}
                onChange={(e) => setAutoSendReceipt(e.target.checked)}
                className="h-4 w-4 accent-[#0B7A5A]"
              />
            </label>
          </div>

          {/* Transparent Shared Fee Preview */}
          <div className="rounded-xl border border-[#DCE6E0] bg-[#F8FAF9] p-3.5 text-xs text-[#31423B]">
            <p className="font-semibold text-[#0E1B16]">
              Shared charge example (on a {naira(sampleSplit.orderAmount)} order)
            </p>
            <div className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 font-mono tabular-nums">
              <span className="text-[#4B5B54]">Order subtotal</span>
              <span className="text-right font-semibold">{naira(sampleSplit.orderAmount)}</span>
              <span className="text-[#4B5B54]">Platform + Paystack fee</span>
              <span className="text-right">{naira(sampleSplit.totalFees)}</span>
              <span className="text-[#4B5B54]">Customer pays (+50% share)</span>
              <span className="text-right font-semibold text-[#0E1B16]">
                {naira(sampleSplit.checkoutAmount)}
              </span>
              <span className="text-[#4B5B54]">Business net payout (-50% share)</span>
              <span className="text-right font-bold text-[#0B7A5A]">
                {naira(sampleSplit.netSettlement)}
              </span>
            </div>
          </div>

          {errorMsg && (
            <p className="rounded-lg border border-[#F4C7C3] bg-[#FDF2F2] px-3 py-2 text-xs font-medium text-[#B42318]">
              {errorMsg}
            </p>
          )}

          <div className="flex items-center justify-end gap-2.5 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[44px] rounded-lg border border-[#B7C6BE] bg-white px-4 text-sm font-semibold text-[#0E1B16] hover:bg-[#F4F7F5]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-[#0B7A5A] px-5 text-sm font-semibold text-white hover:bg-[#08614A] disabled:opacity-60 whitespace-nowrap"
            >
              {submitting ? (
                <>
                  <RefreshCw size={15} className="animate-spin" />
                  <span>Connecting…</span>
                </>
              ) : (
                <>
                  <CheckCircle2 size={15} />
                  <span>Save & connect subaccount</span>
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export function PaymentRefundModal({
  row,
  onClose,
  onRefunded,
  onToast,
}: {
  row: HydratedPaymentRow | null;
  onClose: () => void;
  onRefunded: () => void;
  onToast: (msg: string) => void;
}) {
  const [refundType, setRefundType] = useState<"partial" | "full">("partial");
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");

  useEffect(() => {
    if (!row) return;
    setErrorMsg("");
    if (row.overpaidBy > 0) {
      setRefundType("partial");
      setAmount(String(row.overpaidBy));
      setReason(`Overpayment refund (${naira(row.overpaidBy)} excess received)`);
    } else {
      setRefundType("full");
      setAmount(String(row.amountPaid || row.orderAmount));
      setReason(row.refundReason || "Customer requested order refund");
    }
  }, [row]);

  if (!row) return null;

  const maxRefundable = Math.max(row.amountPaid, row.orderAmount);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!row) return;
    const numeric = Number(amount);
    if (!Number.isFinite(numeric) || numeric <= 0) {
      setErrorMsg("Enter a valid refund amount.");
      return;
    }
    setSubmitting(true);
    setErrorMsg("");
    try {
      const res = await issuePaymentRefund({
        key: row.key,
        refundType,
        amount: Math.round(numeric),
        reason: reason.trim(),
      });
      if (res.error) {
        setErrorMsg(res.error);
        return;
      }
      onToast(
        res.paystackSynced
          ? `Refund submitted to Paystack (${res.refundReference}).`
          : `Refund recorded (${res.refundReference}).`,
      );
      onRefunded();
      onClose();
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/45 p-0 sm:items-center sm:p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="refund-modal-title"
        className="w-full max-w-md rounded-t-2xl border border-[#DCE6E0] bg-white p-5 sm:rounded-2xl sm:p-6"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 border-b border-[#EEF3F0] pb-3.5">
          <div>
            <h2 id="refund-modal-title" className="text-lg font-bold text-[#0E1B16]">
              Issue refund {row.orderNumber ? `· #${row.orderNumber}` : ""}
            </h2>
            <p className="mt-0.5 text-xs text-[#4B5B54]">
              {row.customerName} · Paid{" "}
              <span className="font-mono tabular-nums font-semibold">
                {naira(row.amountPaid || row.orderAmount)}
              </span>
            </p>
          </div>
          <button
            type="button"
            aria-label="Close refund dialog"
            onClick={onClose}
            className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-[#DCE6E0] text-[#4B5B54]"
          >
            <X size={16} />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="mt-4 space-y-4">
          <div className="grid grid-cols-2 gap-2 rounded-xl border border-[#DCE6E0] bg-[#F4F7F5] p-1">
            <button
              type="button"
              onClick={() => {
                setRefundType("partial");
                if (row.overpaidBy > 0) setAmount(String(row.overpaidBy));
              }}
              className={`min-h-[38px] rounded-lg px-3 text-xs font-semibold ${
                refundType === "partial" ? "bg-white text-[#0E1B16]" : "text-[#4B5B54]"
              }`}
            >
              Partial refund
            </button>
            <button
              type="button"
              onClick={() => {
                setRefundType("full");
                setAmount(String(maxRefundable));
              }}
              className={`min-h-[38px] rounded-lg px-3 text-xs font-semibold ${
                refundType === "full" ? "bg-white text-[#0E1B16]" : "text-[#4B5B54]"
              }`}
            >
              Full refund
            </button>
          </div>

          <div>
            <label htmlFor="ref-amt" className="block text-xs font-semibold text-[#0E1B16]">
              Refund amount (NGN · max {naira(maxRefundable)})
            </label>
            <input
              id="ref-amt"
              type="number"
              min={1}
              max={Math.max(1, maxRefundable)}
              required
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              className="mt-1 w-full min-h-[44px] rounded-lg border border-[#9DB0A6] px-3.5 font-mono text-sm tabular-nums text-[#0E1B16]"
            />
          </div>

          <div>
            <label htmlFor="ref-reason" className="block text-xs font-semibold text-[#0E1B16]">
              Reason for reconciliation log
            </label>
            <textarea
              id="ref-reason"
              required
              rows={3}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="e.g. Refund excess payment sent by customer"
              className="mt-1 w-full rounded-lg border border-[#9DB0A6] px-3.5 py-2.5 text-sm text-[#0E1B16]"
            />
          </div>

          {errorMsg && (
            <p className="rounded-lg border border-[#F4C7C3] bg-[#FDF2F2] px-3 py-2 text-xs text-[#B42318]">
              {errorMsg}
            </p>
          )}

          <div className="flex items-center justify-end gap-2.5 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[44px] rounded-lg border border-[#B7C6BE] bg-white px-4 text-sm font-semibold text-[#0E1B16]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="min-h-[44px] rounded-lg bg-[#0B7A5A] px-5 text-sm font-semibold text-white hover:bg-[#08614A] disabled:opacity-60 whitespace-nowrap"
            >
              {submitting ? "Submitting…" : "Confirm refund"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
