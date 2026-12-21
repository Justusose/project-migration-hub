import { useCallback, useEffect, useRef, useState } from "react";
import { Building2, CheckCircle2, RefreshCw, X } from "lucide-react";
import { naira } from "@/components/app-shell";
import {
  computeSharedFeeSplit,
  getKnownBankNamesForCode,
  NIGERIAN_BANK_DIRECTORY,
  type HydratedPaymentRow,
  type PaystackBankOption,
} from "@/lib/payments-ledger";
import type { PaymentsSetupConfig } from "@/lib/storefront-types";
import { MfaStepUpModal } from "@/components/mfa-step-up-modal";
import type { MfaChallengeDetail } from "@/lib/mfa-security";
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
  const [banks, setBanks] = useState<PaystackBankOption[]>(NIGERIAN_BANK_DIRECTORY);
  const [loadingBanks, setLoadingBanks] = useState(false);
  const [banksError, setBanksError] = useState("");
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
  const [currentPassword, setCurrentPassword] = useState("");
  const [mfaChallenge, setMfaChallenge] = useState<MfaChallengeDetail | null>(null);
  const wasOpenRef = useRef(false);

  const normalizeBankLabel = (value: string) =>
    value.trim().toLowerCase().replace(/[^a-z0-9]/g, "");

  const loadBanks = useCallback((preferredBankName: string) => {
    setLoadingBanks(true);
    setBanksError("");
    fetchPaystackBanks()
      .then((res) => {
        const list = res.banks.length > 0 ? res.banks : NIGERIAN_BANK_DIRECTORY;
        setBanks(list);
        if (res.source === "error" || res.banks.length === 0) {
          setBanksError("Could not refresh live bank list from Paystack. Showing common Nigerian banks.");
        }
        if (preferredBankName) {
          const normalizedPreferred = normalizeBankLabel(preferredBankName);
          const matched = list.find((b) => {
            if (normalizeBankLabel(b.name) === normalizedPreferred) return true;
            return getKnownBankNamesForCode(b.code).some(
              (alias) => normalizeBankLabel(alias) === normalizedPreferred,
            );
          });
          if (matched) {
            setBankCode(matched.code);
            setBankName(matched.name);
          }
        }
      })
      .catch(() => {
        setBanks(NIGERIAN_BANK_DIRECTORY);
        setBanksError("Could not refresh live bank list from Paystack. Showing common Nigerian banks.");
      })
      .finally(() => setLoadingBanks(false));
  }, []);

  useEffect(() => {
    const justOpened = open && !wasOpenRef.current;
    wasOpenRef.current = open;
    if (!justOpened) return;

    setMode(currentPayments.subaccountCode ? "link" : "create");
    setErrorMsg("");
    setBanksError("");
    setBizName(currentPayments.accountName || businessName || "");
    setBankCode("");
    setBankName(currentPayments.bankName || "");
    setAccountNumber(currentPayments.accountNumber || "");
    setExistingCode(currentPayments.subaccountCode || "");
    setPayoutSchedule(currentPayments.payoutSchedule || "daily");
    setAutoSendReceipt(currentPayments.autoSendReceipt ?? true);
    setCurrentPassword("");
    loadBanks(currentPayments.bankName || "");
  }, [open, businessName, currentPayments, loadBanks]);

  if (!open) return null;

  const sampleSplit = computeSharedFeeSplit(25000);

  async function executeSubaccountConnect() {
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
        currentPassword,
      });

      if (res.mfaDetail) {
        setMfaChallenge(res.mfaDetail);
        return;
      }

      if (res.error) {
        setErrorMsg(res.error);
        return;
      }
      onToast(
        res.subaccountCode
          ? `Paystack subaccount ${res.subaccountCode} verified and activated. A security notification was recorded.`
          : "Payout details verified.",
      );
      onConnected();
      onClose();
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    await executeSubaccountConnect();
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
        className="max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-t-2xl border border-[#E5E2F5] bg-white p-5 sm:rounded-2xl sm:p-6"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 border-b border-[#F2EEFE] pb-4">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#F2EEFE] text-[#6039F5]">
              <Building2 size={18} aria-hidden="true" />
            </div>
            <div>
              <h2 id="subacct-modal-title" className="text-lg font-bold text-[#16132B]">
                Paystack Subaccount & Split Payouts
              </h2>
              <p className="mt-0.5 text-xs text-[#524E6E]">
                Route order payouts directly to your business bank with transparent shared fees.
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label="Close subaccount dialog"
            onClick={onClose}
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[#E5E2F5] text-[#524E6E] hover:bg-[#F7F6FC]"
          >
            <X size={16} />
          </button>
        </div>

        {/* Mode toggle */}
        <div className="mt-4 grid grid-cols-2 gap-2 rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] p-1">
          <button
            type="button"
            onClick={() => {
              setMode("create");
              setErrorMsg("");
            }}
            className={`min-h-[38px] rounded-lg px-3 text-xs font-semibold transition-colors whitespace-nowrap ${
              mode === "create"
                ? "bg-white text-[#16132B] shadow-xs"
                : "text-[#524E6E] hover:text-[#16132B]"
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
                ? "bg-white text-[#16132B] shadow-xs"
                : "text-[#524E6E] hover:text-[#16132B]"
            }`}
          >
            Link existing ACCT_ code
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="mt-4 space-y-4">
          {!paystackConfigured && (
            <div className="rounded-xl border border-[#F2D59B] bg-[#FFF8EA] px-3.5 py-2.5 text-xs text-[#7A4A00]">
              Paystack must be configured before any payout account can be verified or activated.
            </div>
          )}
          {mode === "create" ? (
            <>
              <div>
                <label htmlFor="sub-biz" className="block text-xs font-semibold text-[#16132B]">
                  Settlement business name
                </label>
                <input
                  id="sub-biz"
                  type="text"
                  required
                  value={bizName}
                  onChange={(e) => setBizName(e.target.value)}
                  placeholder="e.g. Adanna Beauty Store"
                  className="mt-1 w-full min-h-[44px] rounded-lg border border-[#7A7499] px-3.5 text-sm text-[#16132B]"
                />
              </div>

              <div>
                <label htmlFor="sub-bank" className="block text-xs font-semibold text-[#16132B]">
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
                  className="mt-1 w-full min-h-[44px] rounded-lg border border-[#7A7499] bg-white px-3 text-sm text-[#16132B]"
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
                {banksError && (
                  <div className="mt-1.5 flex items-center justify-between gap-2 text-xs text-[#8A5300]">
                    <span>{banksError}</span>
                    <button
                      type="button"
                      onClick={() => loadBanks(bankName)}
                      className="shrink-0 font-semibold text-[#6039F5] hover:underline"
                    >
                      Retry
                    </button>
                  </div>
                )}
              </div>

              <div>
                <label htmlFor="sub-acct" className="block text-xs font-semibold text-[#16132B]">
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
                  className="mt-1 w-full min-h-[44px] rounded-lg border border-[#7A7499] px-3.5 font-mono text-sm tabular-nums text-[#16132B]"
                />
              </div>
            </>
          ) : (
            <div className="space-y-4">
              <div>
                <label htmlFor="sub-code" className="block text-xs font-semibold text-[#16132B]">
                  Paystack Subaccount Code
                </label>
                <input
                  id="sub-code"
                  type="text"
                  required
                  value={existingCode}
                  onChange={(e) => setExistingCode(e.target.value)}
                  placeholder="ACCT_xxxxxxxxxxxx"
                  className="mt-1 w-full min-h-[44px] rounded-lg border border-[#7A7499] px-3.5 font-mono text-sm text-[#16132B]"
                />
              </div>
              <div>
                <label htmlFor="link-biz" className="block text-xs font-semibold text-[#16132B]">
                  Settlement business name
                </label>
                <input
                  id="link-biz"
                  type="text"
                  required
                  value={bizName}
                  onChange={(e) => setBizName(e.target.value)}
                  className="mt-1 w-full min-h-[44px] rounded-lg border border-[#7A7499] px-3.5 text-sm text-[#16132B]"
                />
              </div>
              <div>
                <label htmlFor="link-acct" className="block text-xs font-semibold text-[#16132B]">
                  Registered 10-digit account number
                </label>
                <input
                  id="link-acct"
                  type="text"
                  inputMode="numeric"
                  required
                  maxLength={10}
                  value={accountNumber}
                  onChange={(e) => setAccountNumber(e.target.value.replace(/\D/g, "").slice(0, 10))}
                  className="mt-1 w-full min-h-[44px] rounded-lg border border-[#7A7499] px-3.5 font-mono text-sm tabular-nums text-[#16132B]"
                />
              </div>
              <p className="text-xs text-[#524E6E]">
                Paystack must confirm that this code, business name, and account number belong to
                the same active subaccount.
              </p>
            </div>
          )}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="sub-sched" className="block text-xs font-semibold text-[#16132B]">
                Payout cadence
              </label>
              <select
                id="sub-sched"
                value={payoutSchedule}
                onChange={(e) => setPayoutSchedule(e.target.value as "daily" | "weekly" | "manual")}
                className="mt-1 w-full min-h-[42px] rounded-lg border border-[#7A7499] bg-white px-3 text-sm text-[#16132B]"
              >
                <option value="daily">Daily automatic (T+1)</option>
                <option value="weekly">Weekly (Fridays)</option>
                <option value="manual">Manual payout hold</option>
              </select>
            </div>

            <label className="flex cursor-pointer items-center justify-between gap-2 rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] px-3.5 py-2.5">
              <span className="text-xs font-semibold text-[#16132B]">
                Auto-send receipt on confirmation
              </span>
              <input
                type="checkbox"
                checked={autoSendReceipt}
                onChange={(e) => setAutoSendReceipt(e.target.checked)}
                className="h-4 w-4 accent-[#6039F5]"
              />
            </label>
          </div>

          {/* Transparent Shared Fee Preview */}
          <div className="rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] p-3.5 text-xs text-[#28234A]">
            <p className="font-semibold text-[#16132B]">
              Shared charge example (on a {naira(sampleSplit.orderAmount)} order)
            </p>
            <div className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 font-mono tabular-nums">
              <span className="text-[#524E6E]">Order subtotal</span>
              <span className="text-right font-semibold">{naira(sampleSplit.orderAmount)}</span>
              <span className="text-[#524E6E]">Platform + Paystack fee</span>
              <span className="text-right">{naira(sampleSplit.totalFees)}</span>
              <span className="text-[#524E6E]">Customer pays (+50% share)</span>
              <span className="text-right font-semibold text-[#16132B]">
                {naira(sampleSplit.checkoutAmount)}
              </span>
              <span className="text-[#524E6E]">Business net payout (-50% share)</span>
              <span className="text-right font-bold text-[#6039F5]">
                {naira(sampleSplit.netSettlement)}
              </span>
            </div>
          </div>

          <div>
            <label htmlFor="payout-password" className="block text-xs font-semibold text-[#16132B]">
              Confirm your Selliboo password
            </label>
            <input
              id="payout-password"
              type="password"
              autoComplete="current-password"
              required
              minLength={6}
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              className="mt-1 w-full min-h-[44px] rounded-lg border border-[#7A7499] px-3.5 text-sm text-[#16132B]"
            />
            <p className="mt-1 text-xs text-[#524E6E]">
              Required for every payout destination change. Your password is checked but never
              saved.
            </p>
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
              className="min-h-[44px] rounded-lg border border-[#C6C0DE] bg-white px-4 text-sm font-semibold text-[#16132B] hover:bg-[#F7F6FC]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting || !paystackConfigured}
              className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-[#6039F5] px-5 text-sm font-semibold text-white hover:bg-[#4C26DC] disabled:opacity-60 whitespace-nowrap"
            >
              {submitting ? (
                <>
                  <RefreshCw size={15} className="animate-spin" />
                  <span>Connecting…</span>
                </>
              ) : (
                <>
                  <CheckCircle2 size={15} />
                  <span>Verify & activate payout</span>
                </>
              )}
            </button>
          </div>
        </form>
      </div>
      <MfaStepUpModal
        detail={mfaChallenge}
        onClose={() => setMfaChallenge(null)}
        onVerified={() => {
          setMfaChallenge(null);
          void executeSubaccountConnect();
        }}
      />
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
  // One key per refund attempt: a retried or double-submitted request maps to the same refund.
  const [requestKey, setRequestKey] = useState(() => crypto.randomUUID());
  const [mfaChallenge, setMfaChallenge] = useState<MfaChallengeDetail | null>(null);

  useEffect(() => {
    if (!row) return;
    setErrorMsg("");
    setRequestKey(crypto.randomUUID());
    if (row.overpaidBy > 0) {
      setRefundType("partial");
      setAmount(String(row.overpaidBy));
      setReason(`Overpayment refund (${naira(row.overpaidBy)} excess received)`);
    } else {
      setRefundType("full");
      setAmount(String(Math.max(0, row.amountPaid - row.refundAmount)));
      setReason(row.refundReason || "Customer requested order refund");
    }
  }, [row]);

  if (!row) return null;

  const maxRefundable = Math.max(0, row.amountPaid - row.refundAmount);

  async function executeRefundSubmit() {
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
        idempotencyKey: requestKey,
      });
      if (res.mfaDetail) {
        setMfaChallenge(res.mfaDetail);
        return;
      }
      if (res.error) {
        setErrorMsg(res.error);
        if (!res.retrySameRequest) setRequestKey(crypto.randomUUID());
        return;
      }
      onToast(
        res.confirmationStatus === "unknown"
          ? "Paystack's reply was lost. The refund is on hold and will be matched with Paystack automatically."
          : res.confirmationStatus === "processed"
            ? "Paystack has confirmed this refund."
            : `Paystack accepted the refund (${res.refundReference}); provider confirmation is pending.`,
      );
      onRefunded();
      onClose();
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    await executeRefundSubmit();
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
        className="w-full max-w-md rounded-t-2xl border border-[#E5E2F5] bg-white p-5 sm:rounded-2xl sm:p-6"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 border-b border-[#F2EEFE] pb-3.5">
          <div>
            <h2 id="refund-modal-title" className="text-lg font-bold text-[#16132B]">
              Issue refund {row.orderNumber ? `· #${row.orderNumber}` : ""}
            </h2>
            <p className="mt-0.5 text-xs text-[#524E6E]">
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
            className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-[#E5E2F5] text-[#524E6E]"
          >
            <X size={16} />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="mt-4 space-y-4">
          {row.refundStatus === "failed" && row.refundFailureReason && (
            <div className="rounded-lg border border-[#F4C7C3] bg-[#FDF2F2] px-3 py-2 text-xs text-[#B42318]">
              <span className="font-semibold">Previous refund failed:</span>{" "}
              {row.refundFailureReason}
            </div>
          )}

          <div className="grid grid-cols-2 gap-2 rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] p-1">
            <button
              type="button"
              onClick={() => {
                setRefundType("partial");
                if (row.overpaidBy > 0) setAmount(String(row.overpaidBy));
              }}
              className={`min-h-[38px] rounded-lg px-3 text-xs font-semibold ${
                refundType === "partial" ? "bg-white text-[#16132B]" : "text-[#524E6E]"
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
                refundType === "full" ? "bg-white text-[#16132B]" : "text-[#524E6E]"
              }`}
            >
              Full refund
            </button>
          </div>

          <div>
            <label htmlFor="ref-amt" className="block text-xs font-semibold text-[#16132B]">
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
              className="mt-1 w-full min-h-[44px] rounded-lg border border-[#7A7499] px-3.5 font-mono text-sm tabular-nums text-[#16132B]"
            />
          </div>

          <div>
            <label htmlFor="ref-reason" className="block text-xs font-semibold text-[#16132B]">
              Reason for reconciliation log
            </label>
            <textarea
              id="ref-reason"
              required
              rows={3}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="e.g. Refund excess payment sent by customer"
              className="mt-1 w-full rounded-lg border border-[#7A7499] px-3.5 py-2.5 text-sm text-[#16132B]"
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
              className="min-h-[44px] rounded-lg border border-[#C6C0DE] bg-white px-4 text-sm font-semibold text-[#16132B]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="min-h-[44px] rounded-lg bg-[#6039F5] px-5 text-sm font-semibold text-white hover:bg-[#4C26DC] disabled:opacity-60 whitespace-nowrap"
            >
              {submitting ? "Submitting…" : "Submit refund to Paystack"}
            </button>
          </div>
        </form>
      </div>
      <MfaStepUpModal
        detail={mfaChallenge}
        onClose={() => setMfaChallenge(null)}
        onVerified={() => {
          setMfaChallenge(null);
          void executeRefundSubmit();
        }}
      />
    </div>
  );
}
