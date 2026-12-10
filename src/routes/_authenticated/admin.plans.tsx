import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { FileText, Plus, RefreshCw, RotateCcw, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import {
  AdminCsvButton,
  AdminEmptyState,
  AdminPaginationBar,
  AdminShell,
  AdminStatusBadge,
  LoadState,
  StatCard,
} from "@/components/admin-shell";
import { MfaStepUpModal } from "@/components/mfa-step-up-modal";
import { naira } from "@/components/app-shell";
import { isMfaRequiredError, type MfaChallengeDetail } from "@/lib/mfa-security";
import {
  adminCreatePromo,
  adminDeletePromo,
  adminRefundLedgerPaystack,
  adminSavePlansCatalog,
  adminTogglePromo,
  adminVerifyLedgerPaystack,
  formatDateTime,
  useAdminLedgerPage,
  useAdminMerchantsPage,
  useAdminOverview,
  useAdminPlansConfig,
  useAdminSession,
  type AdminLedgerItem,
  type AdminTopupPackSpec,
} from "@/lib/admin";
import { adDaysAllowance, planById } from "@/lib/admin-metrics";
import { UNIFIED_PLAN_SPECS, type UnifiedPlanSpec } from "@/lib/plans";

export const Route = createFileRoute("/_authenticated/admin/plans")({
  head: () => ({
    meta: [
      { title: "Plans, fees & Paystack ledger · selliboo admin" },
      {
        name: "description",
        content:
          "Live editable subscription tiers, Paystack transaction ops, fees, and promo codes.",
      },
      { property: "og:title", content: "Plans & Paystack ledger · selliboo admin" },
      {
        property: "og:description",
        content:
          "Live editable subscription tiers, Paystack transaction ops, fees, and promo codes.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: Plans,
});

function Plans() {
  const qc = useQueryClient();
  const { data: session } = useAdminSession();
  const isSuperAdmin = session?.role === "admin";
  const overview = useAdminOverview();
  const plansConfig = useAdminPlansConfig();

  const [tab, setTab] = useState<"workspaces" | "ledger" | "catalog" | "promos">("ledger");

  // Ledger state
  const [ledgerPage, setLedgerPage] = useState(1);
  const [ledgerStatus, setLedgerStatus] = useState("all");
  const [ledgerKind, setLedgerKind] = useState("all");
  const [ledgerQueryText, setLedgerQueryText] = useState("");
  const [receipt, setReceipt] = useState<AdminLedgerItem | null>(null);
  const [refundOpen, setRefundOpen] = useState(false);
  const [refundAmountStr, setRefundAmountStr] = useState("");
  const [refundReason, setRefundReason] = useState("");
  const [mfaChallenge, setMfaChallenge] = useState<MfaChallengeDetail | null>(null);
  const pendingRefundArgsRef = useRef<{
    ref: string;
    amountNgn?: number | undefined;
    reason: string;
  } | null>(null);

  // Paid workspaces page
  const [wsPage, setWsPage] = useState(1);
  const merchantsQuery = useAdminMerchantsPage({ page: wsPage, pageSize: 25, status: "all" });

  const ledgerQuery = useAdminLedgerPage({
    page: ledgerPage,
    pageSize: 25,
    q: ledgerQueryText,
    kind: ledgerKind,
    status: ledgerStatus,
  });

  // Live catalog form state
  const [draftPlans, setDraftPlans] = useState<UnifiedPlanSpec[]>([...UNIFIED_PLAN_SPECS]);
  const [draftPacks, setDraftPacks] = useState<AdminTopupPackSpec[]>([]);
  const [defaultFeePercent, setDefaultFeePercent] = useState(1.5);
  const [minFeeNgn, setMinFeeNgn] = useState(100);
  const [maxFeeNgn, setMaxFeeNgn] = useState(2000);

  // Promo form
  const [promoCode, setPromoCode] = useState("");
  const [promoPct, setPromoPct] = useState(20);
  const [promoMaxUses, setPromoMaxUses] = useState("");
  const [promoExpires, setPromoExpires] = useState("");

  useEffect(() => {
    if (!plansConfig.data) return;
    setDraftPlans(plansConfig.data.plans);
    setDraftPacks(plansConfig.data.topupPacks);
    setDefaultFeePercent(plansConfig.data.defaultPlatformFeePercent);
    setMinFeeNgn(plansConfig.data.minPlatformFeeNgn);
    setMaxFeeNgn(plansConfig.data.maxPlatformFeeNgn);
  }, [plansConfig.data]);

  const verifyPaystack = useMutation({
    mutationFn: (ref: string) => adminVerifyLedgerPaystack(ref),
    onSuccess: (res) => {
      toast.success(
        res.settled
          ? "Paystack verified PAID & workspace updated"
          : res.verifiedStatus === "success"
            ? "Paystack payment verified PAID (awaiting bank settlement)"
            : `Paystack status: ${res.verifiedStatus}`,
      );
      setReceipt(null);
      void qc.invalidateQueries({ queryKey: ["admin"] });
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Paystack verify failed"),
  });

  const refundPaystack = useMutation({
    mutationFn: ({
      ref,
      amountNgn,
      reason,
    }: {
      ref: string;
      amountNgn?: number | undefined;
      reason: string;
    }) => {
      pendingRefundArgsRef.current = { ref, amountNgn, reason };
      return adminRefundLedgerPaystack(ref, {
        ...(amountNgn ? { amountNgn } : {}),
        ...(reason ? { reason } : {}),
      });
    },
    onSuccess: (res) => {
      pendingRefundArgsRef.current = null;
      toast.success(
        res.confirmationStatus === "pending"
          ? `Paystack accepted ${naira(res.refundAmount)} refund; provider confirmation pending.`
          : `Refunded ${naira(res.refundAmount)} via Paystack`,
      );
      setRefundOpen(false);
      setReceipt(null);
      void qc.invalidateQueries({ queryKey: ["admin"] });
    },
    onError: (e) => {
      if (isMfaRequiredError(e)) {
        setMfaChallenge(e.detail);
        return;
      }
      toast.error(e instanceof Error ? e.message : "Paystack refund failed");
    },
  });

  const saveCatalog = useMutation({
    mutationFn: () =>
      adminSavePlansCatalog({
        plans: draftPlans,
        topupPacks: draftPacks,
        defaultPlatformFeePercent: defaultFeePercent,
        minPlatformFeeNgn: minFeeNgn,
        maxPlatformFeeNgn: maxFeeNgn,
      }),
    onSuccess: () => {
      toast.success("Live plan catalog & platform fee rules saved");
      void qc.invalidateQueries({ queryKey: ["admin"] });
      void qc.invalidateQueries({ queryKey: ["platform", "plans"] });
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not save plan catalog"),
  });

  const createPromo = useMutation({
    mutationFn: () =>
      adminCreatePromo({
        code: promoCode.trim().toUpperCase(),
        discountPercent: promoPct,
        maxUses: promoMaxUses.trim() ? Math.max(1, Number(promoMaxUses)) : null,
        ...(promoExpires.trim() ? { expiresAt: promoExpires.trim() } : {}),
      }),
    onSuccess: () => {
      toast.success("Promo coupon created");
      setPromoCode("");
      setPromoMaxUses("");
      setPromoExpires("");
      void qc.invalidateQueries({ queryKey: ["admin", "plans"] });
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not create promo"),
  });

  const togglePromo = useMutation({
    mutationFn: (id: string) => adminTogglePromo(id),
    onSuccess: () => {
      toast.success("Promo status updated");
      void qc.invalidateQueries({ queryKey: ["admin", "plans"] });
    },
  });

  const removePromo = useMutation({
    mutationFn: (id: string) => adminDeletePromo(id),
    onSuccess: () => {
      toast.success("Promo deleted");
      void qc.invalidateQueries({ queryKey: ["admin", "plans"] });
    },
  });

  const merchants = merchantsQuery.data?.merchants ?? [];
  const s = overview.data?.summary;
  const ledgerItems = ledgerQuery.data?.ledger ?? [];
  const promos = plansConfig.data?.promos ?? [];

  return (
    <AdminShell
      title="Plans, fees & Paystack ledger"
      intro="Live editable subscription tiers, Paystack checkout verification & refunds, checkout fee overrides, and promotional coupon codes."
      action={
        isSuperAdmin && tab === "ledger" ? (
          <AdminCsvButton resource="ledger" label="Export ledger CSV" />
        ) : undefined
      }
    >
      <LoadState
        loading={overview.isLoading || plansConfig.isLoading}
        error={overview.error ?? plansConfig.error}
      />

      <div className="mb-6 flex flex-wrap gap-3">
        <StatCard
          label="Monthly plan revenue (MRR)"
          value={naira(s?.mrr ?? 0)}
          hint="Active paid workspaces"
        />
        <StatCard
          label="Paystack confirmed volume"
          value={naira(ledgerQuery.data?.totals.totalPaidVolume ?? 0)}
          hint={`${naira(ledgerQuery.data?.totals.subscriptionPaidVolume ?? 0)} plans · ${ledgerQuery.data?.totals.pendingCount ?? 0} pending`}
        />
        <StatCard
          label="Platform fee revenue"
          value={naira(ledgerQuery.data?.totals.platformFeeVolume ?? 0)}
          hint={`Default ${defaultFeePercent}% (₦${minFeeNgn}–₦${maxFeeNgn})`}
        />
        <StatCard
          label="Active promos"
          value={promos.filter((p) => p.active).length}
          hint={`${promos.length} total coupons`}
        />
      </div>

      <div className="mb-5 flex flex-wrap gap-2">
        <button
          type="button"
          className="tabbtn"
          aria-pressed={tab === "ledger"}
          onClick={() => setTab("ledger")}
        >
          Paystack ledger & ops
        </button>
        <button
          type="button"
          className="tabbtn"
          aria-pressed={tab === "workspaces"}
          onClick={() => setTab("workspaces")}
        >
          Workspaces by plan
        </button>
        <button
          type="button"
          className="tabbtn"
          aria-pressed={tab === "catalog"}
          onClick={() => setTab("catalog")}
        >
          Live plan catalog & fees
        </button>
        <button
          type="button"
          className="tabbtn"
          aria-pressed={tab === "promos"}
          onClick={() => setTab("promos")}
        >
          Promo coupons ({promos.length})
        </button>
      </div>

      {tab === "ledger" && (
        <>
          <div className="mb-4 flex flex-wrap gap-3">
            <input
              className="field max-w-xs"
              placeholder="Search merchant, reference or description"
              aria-label="Search ledger"
              value={ledgerQueryText}
              onChange={(e) => {
                setLedgerQueryText(e.target.value);
                setLedgerPage(1);
              }}
            />
            <select
              className="field w-48"
              aria-label="Filter ledger type"
              value={ledgerKind}
              onChange={(e) => {
                setLedgerKind(e.target.value);
                setLedgerPage(1);
              }}
            >
              <option value="all">All payment types</option>
              <option value="subscription_invoice">Plan & credit invoices</option>
              <option value="order_payment">Storefront order payments</option>
            </select>
            <select
              className="field w-40"
              aria-label="Filter ledger status"
              value={ledgerStatus}
              onChange={(e) => {
                setLedgerStatus(e.target.value);
                setLedgerPage(1);
              }}
            >
              <option value="all">All statuses</option>
              <option value="paid">Paid</option>
              <option value="pending">Pending</option>
              <option value="failed">Failed</option>
              <option value="refunded">Refunded</option>
            </select>
          </div>

          <LoadState loading={ledgerQuery.isLoading} error={ledgerQuery.error} />

          <div className="overflow-x-auto rounded-xl border border-[#E5E2F5] bg-white">
            <table>
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Merchant</th>
                  <th>Type</th>
                  <th>Description</th>
                  <th>Reference</th>
                  <th className="text-right">Amount</th>
                  <th>Status</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {ledgerItems.map((tx) => (
                  <tr key={`${tx.kind}_${tx.id}`}>
                    <td className="text-xs text-[#524E6E] tabular-nums whitespace-nowrap">
                      {formatDateTime(tx.date)}
                    </td>
                    <td>
                      <Link
                        to="/admin/merchants/$userId"
                        params={{ userId: tx.userId }}
                        className="font-medium text-[#16132B] hover:text-[#6039F5]"
                      >
                        {tx.merchantName}
                      </Link>
                      {tx.merchantEmail && (
                        <p className="text-xs text-[#524E6E]">{tx.merchantEmail}</p>
                      )}
                    </td>
                    <td className="text-xs text-[#524E6E]">
                      {tx.kind === "subscription_invoice" ? "Plan / Credits" : "Order Checkout"}
                    </td>
                    <td className="max-w-[240px] truncate text-sm text-[#16132B]">
                      {tx.description}
                    </td>
                    <td className="font-mono text-xs text-[#524E6E]">{tx.reference}</td>
                    <td className="text-right font-mono font-semibold tabular-nums">
                      {naira(tx.amount)}
                    </td>
                    <td>
                      <AdminStatusBadge
                        status={
                          tx.status === "paid"
                            ? "ok"
                            : tx.status === "failed" || tx.status === "refunded"
                              ? "bad"
                              : "warn"
                        }
                        label={tx.status}
                      />
                      {tx.kind === "order_payment" && tx.settlementStatus && (
                        <p className="mt-0.5 text-[11px] text-[#524E6E]">
                          {tx.settlementStatus === "settled" || tx.settlementStatus === "completed"
                            ? "Settlement completed"
                            : tx.settlementStatus === "processing"
                              ? "Settlement processing"
                              : tx.settlementStatus === "scheduled"
                                ? "Settlement scheduled"
                                : tx.settlementStatus === "payment_confirmed"
                                  ? "Payment confirmed"
                                  : tx.settlementStatus === "failed"
                                    ? "Settlement failed"
                                    : "Awaiting payment"}
                        </p>
                      )}
                    </td>
                    <td className="whitespace-nowrap text-right">
                      <button
                        type="button"
                        onClick={() => {
                          setRefundOpen(false);
                          setRefundAmountStr(String(tx.amount));
                          setRefundReason("");
                          setReceipt(tx);
                        }}
                        className="inline-flex items-center gap-1 text-xs font-semibold text-[#6039F5] hover:underline"
                      >
                        <FileText size={13} aria-hidden="true" />
                        <span>Inspect / Ops</span>
                      </button>
                    </td>
                  </tr>
                ))}
                {!ledgerQuery.isLoading && ledgerItems.length === 0 && (
                  <tr>
                    <td colSpan={8}>
                      <AdminEmptyState
                        message="No Paystack transactions or invoices match these filters."
                        onReset={() => {
                          setLedgerQueryText("");
                          setLedgerKind("all");
                          setLedgerStatus("all");
                          setLedgerPage(1);
                        }}
                      />
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <AdminPaginationBar
            pagination={ledgerQuery.data?.pagination}
            onPageChange={setLedgerPage}
          />
        </>
      )}

      {tab === "workspaces" && (
        <>
          <div className="overflow-x-auto rounded-xl border border-[#E5E2F5] bg-white">
            <table>
              <thead>
                <tr>
                  <th>Merchant</th>
                  <th>Plan</th>
                  <th>Base ad days</th>
                  <th>Bonus</th>
                  <th>Total ad days</th>
                  <th>Credits left</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {merchants.map((m) => (
                  <tr key={m.userId}>
                    <td>
                      <Link
                        to="/admin/merchants/$userId"
                        params={{ userId: m.userId }}
                        className="font-semibold text-[#16132B] hover:text-[#6039F5]"
                      >
                        {m.businessName || m.fullName || "Unnamed"}
                      </Link>
                      <p className="text-xs text-[#524E6E]">{m.email}</p>
                    </td>
                    <td className="font-medium text-[#16132B]">{planById(m.plan).name}</td>
                    <td className="font-mono tabular-nums">{planById(m.plan).adDays}</td>
                    <td className="font-mono tabular-nums">{m.bonusAdDays}</td>
                    <td className="font-mono font-bold tabular-nums">{m.adDaysTotal}</td>
                    <td className="font-mono text-xs tabular-nums">
                      {m.messageCredits.toLocaleString("en-US")} /{" "}
                      {m.monthlyIncludedCredits.toLocaleString("en-US")}
                    </td>
                    <td>
                      <AdminStatusBadge
                        status={m.status === "active" ? "ok" : "bad"}
                        label={m.status}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <AdminPaginationBar
            pagination={merchantsQuery.data?.pagination}
            onPageChange={setWsPage}
          />
        </>
      )}

      {tab === "catalog" && (
        <div className="space-y-6">
          <section className="rounded-xl border border-[#E5E2F5] bg-white p-5">
            <h2 className="text-base font-bold text-[#16132B]">
              Platform Paystack transaction fee policy
            </h2>
            <p className="mt-1 text-xs text-[#524E6E]">
              Applied across all new storefront Paystack checkouts unless overridden on a specific
              merchant.
            </p>
            <div className="mt-4 grid gap-4 sm:grid-cols-3">
              <label className="text-sm font-semibold">
                Default fee (%)
                <input
                  type="number"
                  step="0.1"
                  min={0}
                  max={20}
                  disabled={!isSuperAdmin}
                  className="field mt-1"
                  value={defaultFeePercent}
                  onChange={(e) => setDefaultFeePercent(Math.max(0, Number(e.target.value) || 0))}
                />
              </label>
              <label className="text-sm font-semibold">
                Minimum fee (₦)
                <input
                  type="number"
                  min={0}
                  disabled={!isSuperAdmin}
                  className="field mt-1"
                  value={minFeeNgn}
                  onChange={(e) => setMinFeeNgn(Math.max(0, Number(e.target.value) || 0))}
                />
              </label>
              <label className="text-sm font-semibold">
                Maximum cap (₦)
                <input
                  type="number"
                  min={100}
                  disabled={!isSuperAdmin}
                  className="field mt-1"
                  value={maxFeeNgn}
                  onChange={(e) => setMaxFeeNgn(Math.max(100, Number(e.target.value) || 100))}
                />
              </label>
            </div>
          </section>

          <section className="grid gap-4 lg:grid-cols-2">
            {draftPlans.map((plan, idx) => (
              <div
                key={plan.id}
                className="space-y-3 rounded-xl border border-[#E5E2F5] bg-white p-5"
              >
                <div className="flex items-center justify-between">
                  <h3 className="text-base font-bold text-[#16132B]">
                    {plan.id.toUpperCase()} tier
                  </h3>
                  <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#524E6E]">
                    <input
                      type="checkbox"
                      disabled={!isSuperAdmin}
                      checked={Boolean(plan.highlight)}
                      onChange={(e) =>
                        setDraftPlans((prev) =>
                          prev.map((p, i) =>
                            i === idx ? { ...p, highlight: e.target.checked } : p,
                          ),
                        )
                      }
                      className="h-4 w-4 accent-[#6039F5]"
                    />
                    Popular highlight
                  </label>
                </div>

                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="text-xs font-semibold">
                    Display name
                    <input
                      disabled={!isSuperAdmin}
                      className="field mt-1"
                      value={plan.name}
                      onChange={(e) =>
                        setDraftPlans((prev) =>
                          prev.map((p, i) => (i === idx ? { ...p, name: e.target.value } : p)),
                        )
                      }
                    />
                  </label>
                  <label className="text-xs font-semibold">
                    Monthly price (₦)
                    <input
                      type="number"
                      min={0}
                      disabled={!isSuperAdmin}
                      className="field mt-1 font-mono"
                      value={plan.price}
                      onChange={(e) =>
                        setDraftPlans((prev) =>
                          prev.map((p, i) =>
                            i === idx
                              ? { ...p, price: Math.max(0, Number(e.target.value) || 0) }
                              : p,
                          ),
                        )
                      }
                    />
                  </label>
                  <label className="text-xs font-semibold">
                    Monthly credits
                    <input
                      type="number"
                      min={0}
                      disabled={!isSuperAdmin}
                      className="field mt-1 font-mono"
                      value={plan.monthlyCredits}
                      onChange={(e) =>
                        setDraftPlans((prev) =>
                          prev.map((p, i) =>
                            i === idx
                              ? { ...p, monthlyCredits: Math.max(0, Number(e.target.value) || 0) }
                              : p,
                          ),
                        )
                      }
                    />
                  </label>
                  <label className="text-xs font-semibold">
                    Managed ad days/mo
                    <input
                      type="number"
                      min={0}
                      disabled={!isSuperAdmin}
                      className="field mt-1 font-mono"
                      value={plan.adDays}
                      onChange={(e) =>
                        setDraftPlans((prev) =>
                          prev.map((p, i) =>
                            i === idx
                              ? { ...p, adDays: Math.max(0, Number(e.target.value) || 0) }
                              : p,
                          ),
                        )
                      }
                    />
                  </label>
                </div>

                <label className="block text-xs font-semibold">
                  Tagline
                  <input
                    disabled={!isSuperAdmin}
                    className="field mt-1"
                    value={plan.tagline}
                    onChange={(e) =>
                      setDraftPlans((prev) =>
                        prev.map((p, i) => (i === idx ? { ...p, tagline: e.target.value } : p)),
                      )
                    }
                  />
                </label>
              </div>
            ))}
          </section>

          <section className="rounded-xl border border-[#E5E2F5] bg-white p-5">
            <h2 className="mb-3 text-base font-bold text-[#16132B]">Credit top-up packs</h2>
            <div className="grid gap-4 sm:grid-cols-3">
              {draftPacks.map((pack, idx) => (
                <div key={pack.id} className="space-y-2 rounded-lg border border-[#ECE9F8] p-3">
                  <p className="font-mono text-xs font-bold text-[#6039F5]">{pack.id}</p>
                  <label className="block text-xs font-semibold">
                    Label
                    <input
                      disabled={!isSuperAdmin}
                      className="field mt-1"
                      value={pack.label}
                      onChange={(e) =>
                        setDraftPacks((prev) =>
                          prev.map((p, i) => (i === idx ? { ...p, label: e.target.value } : p)),
                        )
                      }
                    />
                  </label>
                  <label className="block text-xs font-semibold">
                    Price (₦)
                    <input
                      type="number"
                      min={100}
                      disabled={!isSuperAdmin}
                      className="field mt-1 font-mono"
                      value={pack.priceNgn}
                      onChange={(e) =>
                        setDraftPacks((prev) =>
                          prev.map((p, i) =>
                            i === idx
                              ? { ...p, priceNgn: Math.max(100, Number(e.target.value) || 100) }
                              : p,
                          ),
                        )
                      }
                    />
                  </label>
                  <label className="block text-xs font-semibold">
                    Credits
                    <input
                      type="number"
                      min={1}
                      disabled={!isSuperAdmin}
                      className="field mt-1 font-mono"
                      value={pack.credits}
                      onChange={(e) =>
                        setDraftPacks((prev) =>
                          prev.map((p, i) =>
                            i === idx
                              ? { ...p, credits: Math.max(1, Number(e.target.value) || 1) }
                              : p,
                          ),
                        )
                      }
                    />
                  </label>
                </div>
              ))}
            </div>
          </section>

          {isSuperAdmin && (
            <div className="flex justify-end">
              <button
                type="button"
                disabled={saveCatalog.isPending}
                onClick={() => saveCatalog.mutate()}
                className="btn btn-primary"
              >
                {saveCatalog.isPending ? "Publishing changes…" : "Save live plans & fee rules"}
              </button>
            </div>
          )}
        </div>
      )}

      {tab === "promos" && (
        <div className="space-y-6">
          {isSuperAdmin && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                createPromo.mutate();
              }}
              className="flex flex-wrap items-end gap-3 rounded-xl border border-[#E5E2F5] bg-white p-5"
            >
              <label className="text-sm font-semibold">
                Coupon code
                <input
                  required
                  placeholder="LAUNCH30"
                  className="field mt-1 w-44 font-mono uppercase"
                  value={promoCode}
                  onChange={(e) => setPromoCode(e.target.value.toUpperCase())}
                />
              </label>
              <label className="text-sm font-semibold">
                Discount (%)
                <input
                  type="number"
                  min={1}
                  max={100}
                  className="field mt-1 w-28 font-mono"
                  value={promoPct}
                  onChange={(e) =>
                    setPromoPct(Math.max(1, Math.min(100, Number(e.target.value) || 1)))
                  }
                />
              </label>
              <label className="text-sm font-semibold">
                Max uses (optional)
                <input
                  type="number"
                  min={1}
                  placeholder="Unlimited"
                  className="field mt-1 w-32 font-mono"
                  value={promoMaxUses}
                  onChange={(e) => setPromoMaxUses(e.target.value)}
                />
              </label>
              <label className="text-sm font-semibold">
                Expires (optional)
                <input
                  type="date"
                  className="field mt-1 w-44"
                  value={promoExpires}
                  onChange={(e) => setPromoExpires(e.target.value)}
                />
              </label>
              <button
                type="submit"
                disabled={createPromo.isPending}
                className="btn btn-primary gap-1.5"
              >
                <Plus size={15} aria-hidden="true" />
                <span>{createPromo.isPending ? "Creating…" : "Create coupon"}</span>
              </button>
            </form>
          )}

          <div className="overflow-x-auto rounded-xl border border-[#E5E2F5] bg-white">
            <table>
              <thead>
                <tr>
                  <th>Code</th>
                  <th>Discount</th>
                  <th>Usage</th>
                  <th>Status</th>
                  <th>Expires</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {promos.map((p) => (
                  <tr key={p.id}>
                    <td className="font-mono font-bold text-[#16132B]">{p.code}</td>
                    <td className="font-mono font-semibold tabular-nums">
                      {p.discountPercent}% off
                    </td>
                    <td className="font-mono text-xs text-[#524E6E] tabular-nums">
                      {p.usedCount} / {p.maxUses ?? "∞"}
                    </td>
                    <td>
                      <AdminStatusBadge
                        status={p.active ? "ok" : "neutral"}
                        label={p.active ? "Active" : "Paused"}
                      />
                    </td>
                    <td className="text-xs text-[#524E6E]">{p.expiresAt || "No expiry"}</td>
                    <td className="whitespace-nowrap text-right">
                      {isSuperAdmin && (
                        <>
                          <button
                            type="button"
                            onClick={() => togglePromo.mutate(p.id)}
                            className="btn btn-ghost btn-sm mr-2"
                          >
                            {p.active ? "Pause" : "Activate"}
                          </button>
                          <button
                            type="button"
                            onClick={() => removePromo.mutate(p.id)}
                            className="btn btn-ghost btn-sm text-[#991B1B]"
                          >
                            <Trash2 size={13} aria-hidden="true" />
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
                {promos.length === 0 && (
                  <tr>
                    <td colSpan={6}>
                      <AdminEmptyState message="No promo codes created yet." />
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {receipt && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
          onClick={() => setReceipt(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Transaction receipt and Paystack ops"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md space-y-4 rounded-2xl border border-[#E5E2F5] bg-white p-6 shadow-xl"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold text-[#16132B]">Paystack Transaction Receipt</h2>
              <button
                type="button"
                aria-label="Close"
                onClick={() => setReceipt(null)}
                className="flex h-8 w-8 items-center justify-center rounded-lg border border-[#E5E2F5]"
              >
                <X size={15} />
              </button>
            </div>
            <div className="space-y-2 border-y border-[#F2EEFE] py-4 text-sm tabular-nums">
              <div className="flex justify-between gap-4">
                <span className="text-[#524E6E]">Reference</span>
                <span className="font-mono text-xs text-[#16132B]">{receipt.reference}</span>
              </div>
              <div className="flex justify-between gap-4">
                <span className="text-[#524E6E]">Merchant</span>
                <span className="font-semibold text-[#16132B]">{receipt.merchantName}</span>
              </div>
              <div className="flex justify-between gap-4">
                <span className="text-[#524E6E]">Date</span>
                <span>{formatDateTime(receipt.date)}</span>
              </div>
              <div className="flex justify-between gap-4">
                <span className="text-[#524E6E]">Description</span>
                <span className="text-right font-medium">{receipt.description}</span>
              </div>
              {receipt.kind === "order_payment" && (
                <>
                  <div className="flex justify-between gap-4">
                    <span className="text-[#524E6E]">Settlement</span>
                    <span className="font-medium text-[#16132B]">
                      {receipt.settlementStatus === "settled" ||
                      receipt.settlementStatus === "completed"
                        ? "Settlement completed"
                        : receipt.settlementStatus === "processing"
                          ? "Settlement processing"
                          : receipt.settlementStatus === "scheduled"
                            ? "Settlement scheduled"
                            : receipt.settlementStatus === "payment_confirmed"
                              ? "Payment confirmed"
                              : receipt.settlementStatus === "failed"
                                ? "Settlement failed"
                                : "Awaiting payment"}
                    </span>
                  </div>
                  {receipt.subaccountCode && (
                    <div className="flex justify-between gap-4">
                      <span className="text-[#524E6E]">Subaccount</span>
                      <span className="font-mono text-xs text-[#16132B]">
                        {receipt.subaccountCode}
                      </span>
                    </div>
                  )}
                  <div className="flex justify-between gap-4">
                    <span className="text-[#524E6E]">Platform fee</span>
                    <span className="font-mono">{naira(receipt.platformFee)}</span>
                  </div>
                  <div className="flex justify-between gap-4">
                    <span className="text-[#524E6E]">Merchant payout</span>
                    <span className="font-mono">{naira(receipt.merchantNet)}</span>
                  </div>
                </>
              )}
              <div className="flex justify-between pt-2 text-base font-bold">
                <span>Total amount</span>
                <span className="font-mono text-[#6039F5]">{naira(receipt.amount)}</span>
              </div>
            </div>

            {isSuperAdmin && refundOpen && receipt.kind === "order_payment" && (
              <div className="space-y-2 rounded-xl border border-[#FECACA] bg-[#FEF2F2] p-3">
                <p className="text-xs font-bold text-[#991B1B]">Issue Paystack Refund</p>
                <input
                  type="number"
                  min={1}
                  max={receipt.amount}
                  value={refundAmountStr}
                  onChange={(e) => setRefundAmountStr(e.target.value)}
                  className="field bg-white font-mono text-sm"
                  placeholder="Refund amount (₦)"
                />
                <input
                  type="text"
                  value={refundReason}
                  onChange={(e) => setRefundReason(e.target.value)}
                  className="field bg-white text-sm"
                  placeholder="Refund reason (audit logged)"
                />
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setRefundOpen(false)}
                    className="btn btn-ghost btn-sm"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={refundPaystack.isPending}
                    onClick={() =>
                      refundPaystack.mutate({
                        ref: receipt.reference || receipt.id,
                        amountNgn: Number(refundAmountStr) || receipt.amount,
                        reason: refundReason.trim() || "Admin refund",
                      })
                    }
                    className="min-h-[36px] rounded-lg bg-[#991B1B] px-3 text-xs font-semibold text-white"
                  >
                    {refundPaystack.isPending ? "Refunding…" : "Confirm Paystack refund"}
                  </button>
                </div>
              </div>
            )}

            <div className="flex flex-wrap justify-end gap-2">
              {isSuperAdmin && receipt.status !== "paid" && (
                <button
                  type="button"
                  disabled={verifyPaystack.isPending}
                  onClick={() => verifyPaystack.mutate(receipt.reference || receipt.id)}
                  className="btn btn-ghost btn-sm gap-1"
                >
                  <RefreshCw size={13} aria-hidden="true" />
                  <span>{verifyPaystack.isPending ? "Checking…" : "Verify on Paystack"}</span>
                </button>
              )}
              {isSuperAdmin &&
                receipt.kind === "order_payment" &&
                receipt.status === "paid" &&
                !refundOpen && (
                  <button
                    type="button"
                    onClick={() => setRefundOpen(true)}
                    className="btn btn-ghost btn-sm gap-1 text-[#991B1B]"
                  >
                    <RotateCcw size={13} aria-hidden="true" />
                    <span>Refund</span>
                  </button>
                )}
              <button
                type="button"
                onClick={() => window.print()}
                className="btn btn-primary btn-sm"
              >
                Print PDF
              </button>
            </div>
          </div>
        </div>
      )}

      <MfaStepUpModal
        detail={mfaChallenge}
        onClose={() => {
          setMfaChallenge(null);
          pendingRefundArgsRef.current = null;
        }}
        onVerified={() => {
          const args = pendingRefundArgsRef.current;
          setMfaChallenge(null);
          if (args) refundPaystack.mutate(args);
        }}
      />
    </AdminShell>
  );
}
