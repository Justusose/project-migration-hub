import { AdminMerchantLimits } from "@/components/admin-merchant-limits";
import { AdminWorkspaceRecords } from "@/components/admin-workspace-records";
import type { ImpersonationPurpose, ImpersonationScope } from "@/lib/admin-permissions";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  ArrowLeft,
  Download,
  KeyRound,
  LogIn,
  ShieldAlert,
  Trash2,
  Unplug,
} from "lucide-react";
import { toast } from "sonner";
import {
  AdminEmptyState,
  AdminShell,
  AdminStatusBadge,
  ConfirmActionModal,
  LoadState,
  StatCard,
} from "@/components/admin-shell";
import { MfaStepUpModal } from "@/components/mfa-step-up-modal";
import { naira } from "@/components/app-shell";
import { isMfaRequiredError, type MfaChallengeDetail } from "@/lib/mfa-security";
import {
  adminAdjustMerchantCredits,
  adminCheckChannelHealth,
  adminDisconnectChannel,
  adminDownloadMerchantGdprExport,
  adminPurgeMerchantWorkspace,
  adminRevokeMerchantSessions,
  adminStartImpersonation,
  adminUpdateMerchant,
  adminUpdateOrderStatus,
  formatDate,
  formatDateTime,
  useAdminMerchantDetail,
  useAdminSession,
  usePlatformPlans,
} from "@/lib/admin";
import { UNIFIED_PLAN_SPECS, type UnifiedPlanId } from "@/lib/plans";

export const Route = createFileRoute("/_authenticated/admin/merchants_/$userId")({
  head: () => ({
    meta: [
      { title: "Merchant command center · selliboo admin" },
      {
        name: "description",
        content: "Deep merchant governance, credits, impersonation, and audit.",
      },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: MerchantCommandCenter,
});

type TabKey = "overview" | "records" | "limits" | "credits" | "storefront" | "orders" | "channels" | "audit";

function MerchantCommandCenter() {
  const { userId } = Route.useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { data: session } = useAdminSession();
  const isSuperAdmin = session?.role === "admin";
  const isSelf = session?.userId === userId;

  const detailQuery = useAdminMerchantDetail(userId);
  const { data: plansData } = usePlatformPlans();
  const plansList = plansData?.plans?.length ? plansData.plans : UNIFIED_PLAN_SPECS;

  const [tab, setTab] = useState<TabKey>("overview");

  // Overview form state
  const [businessName, setBusinessName] = useState("");
  const [fullName, setFullName] = useState("");
  const [businessType, setBusinessType] = useState("");
  const [phone, setPhone] = useState("");
  const [plan, setPlan] = useState<UnifiedPlanId>("free");
  const [status, setStatus] = useState<"active" | "suspended">("active");
  const [bonusAdDays, setBonusAdDays] = useState(0);
  const [customFeeStr, setCustomFeeStr] = useState("");
  const [adminNotes, setAdminNotes] = useState("");

  // Credit adjustment form
  const [creditMode, setCreditMode] = useState<"grant" | "deduct" | "reset_usage">("grant");
  const [creditAmount, setCreditAmount] = useState("500");
  const [creditReason, setCreditReason] = useState("");

  // Modals
  const [impOpen, setImpOpen] = useState(false);
  const [impReason, setImpReason] = useState("");
  const [impDuration, setImpDuration] = useState(15);
  const [impPurpose, setImpPurpose] = useState<ImpersonationPurpose>("customer_support");
  const [impTicket, setImpTicket] = useState("");
  const [impScope, setImpScope] = useState<ImpersonationScope>("read_only");
  const [revokeOpen, setRevokeOpen] = useState(false);
  const [purgeOpen, setPurgeOpen] = useState(false);
  const [purgeConfirm, setPurgeConfirm] = useState("");
  const [gdprBusy, setGdprBusy] = useState(false);
  const [mfaChallenge, setMfaChallenge] = useState<MfaChallengeDetail | null>(null);
  const pendingMfaRetryRef = useRef<(() => void) | null>(null);

  const detail = detailQuery.data;
  const merchant = detail?.merchant;

  useEffect(() => {
    if (!detail) return;
    setBusinessName(detail.merchant.businessName);
    setFullName(detail.merchant.fullName);
    setBusinessType(detail.merchant.businessType);
    setPhone(detail.merchant.phone);
    setPlan(detail.merchant.plan);
    setStatus(detail.merchant.status);
    setBonusAdDays(detail.merchant.bonusAdDays);
    setCustomFeeStr(detail.customFeeOverride !== null ? String(detail.customFeeOverride) : "");
    setAdminNotes(detail.merchant.adminNotes);
  }, [detail]);

  const saveProfile = useMutation({
    mutationFn: async () => {
      const feeNum = customFeeStr.trim() === "" ? null : Number(customFeeStr);
      if (feeNum !== null && (Number.isNaN(feeNum) || feeNum < 0 || feeNum > 20)) {
        throw new Error("Custom fee override must be between 0% and 20%, or blank.");
      }
      return adminUpdateMerchant(userId, {
        business_name: businessName,
        full_name: fullName,
        business_type: businessType,
        phone,
        plan,
        status,
        bonus_ad_days: bonusAdDays,
        admin_notes: adminNotes,
        custom_fee_percent: feeNum,
      });
    },
    onSuccess: () => {
      toast.success("Merchant profile & fee policy saved");
      void qc.invalidateQueries({ queryKey: ["admin"] });
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not save merchant"),
  });

  const adjustCredits = useMutation({
    mutationFn: async () => {
      const amt = Math.max(0, Math.round(Number(creditAmount) || 0));
      if (creditMode !== "reset_usage" && amt <= 0) {
        throw new Error("Enter a positive credit amount.");
      }
      if (creditReason.trim().length < 2) {
        throw new Error("Enter a short audit reason.");
      }
      return adminAdjustMerchantCredits(userId, {
        mode: creditMode,
        amount: amt,
        reason: creditReason.trim(),
      });
    },
    onSuccess: () => {
      toast.success("Message credits updated");
      setCreditReason("");
      void qc.invalidateQueries({ queryKey: ["admin", "merchant", userId] });
      void qc.invalidateQueries({ queryKey: ["admin", "merchants"] });
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not update credits"),
  });

  const impersonate = useMutation({
    mutationFn: async () => {
      if (impReason.trim().length < 10) {
        throw new Error("Describe the purpose (at least 10 characters).");
      }
      return adminStartImpersonation(userId, {
        reason: impReason.trim(),
        purpose: impPurpose,
        ticketRef: impTicket.trim(),
        scope: impScope,
        durationMinutes: impDuration,
      });
    },
    onSuccess: async () => {
      toast.success("Support impersonation session started");
      setImpOpen(false);
      await qc.invalidateQueries();
      void navigate({ to: "/dashboard" });
    },
    onError: (e) => {
      if (isMfaRequiredError(e)) {
        pendingMfaRetryRef.current = () => impersonate.mutate();
        setMfaChallenge(e.detail);
        return;
      }
      toast.error(e instanceof Error ? e.message : "Could not start impersonation session");
    },
  });

  const revokeSessions = useMutation({
    mutationFn: () => adminRevokeMerchantSessions(userId),
    onSuccess: (res) => {
      toast.success(
        res.globalRevoked
          ? "All Supabase sessions and support tokens revoked"
          : "Active support sessions revoked",
      );
      setRevokeOpen(false);
      void qc.invalidateQueries({ queryKey: ["admin", "merchant", userId] });
    },
    onError: (e) => {
      if (isMfaRequiredError(e)) {
        pendingMfaRetryRef.current = () => revokeSessions.mutate();
        setMfaChallenge(e.detail);
        return;
      }
      toast.error(e instanceof Error ? e.message : "Could not revoke sessions");
    },
  });

  const purgeWorkspace = useMutation({
    mutationFn: () => adminPurgeMerchantWorkspace(userId, purgeConfirm.trim()),
    onSuccess: () => {
      toast.success("Merchant workspace permanently purged");
      setPurgeOpen(false);
      void qc.invalidateQueries({ queryKey: ["admin"] });
      void navigate({ to: "/admin/merchants", replace: true });
    },
    onError: (e) => {
      if (isMfaRequiredError(e)) {
        pendingMfaRetryRef.current = () => purgeWorkspace.mutate();
        setMfaChallenge(e.detail);
        return;
      }
      toast.error(e instanceof Error ? e.message : "Could not purge workspace");
    },
  });

  const orderStatusPatch = useMutation({
    mutationFn: ({ id, next }: { id: string; next: string }) =>
      adminUpdateOrderStatus(id, next, userId),
    onSuccess: () => {
      toast.success("Order status updated");
      void qc.invalidateQueries({ queryKey: ["admin", "merchant", userId] });
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not update order"),
  });

  const checkHealth = useMutation({
    mutationFn: (platform: "whatsapp" | "instagram" | "facebook" | "tiktok") =>
      adminCheckChannelHealth(userId, platform),
    onSuccess: (res, platform) => {
      toast.success(`${platform}: ${res.health?.detail || "Checked"}`);
      void qc.invalidateQueries({ queryKey: ["admin", "merchant", userId] });
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Health check failed"),
  });

  const disconnectChannel = useMutation({
    mutationFn: (platform: "whatsapp" | "instagram" | "facebook" | "tiktok") =>
      adminDisconnectChannel(userId, platform),
    onSuccess: (_, platform) => {
      toast.success(`Disconnected ${platform}`);
      void qc.invalidateQueries({ queryKey: ["admin", "merchant", userId] });
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Disconnect failed"),
  });

  async function handleGdprExport() {
    setGdprBusy(true);
    try {
      await adminDownloadMerchantGdprExport(userId);
      toast.success("GDPR workspace export downloaded");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Export failed");
    } finally {
      setGdprBusy(false);
    }
  }

  return (
    <AdminShell
      title={merchant?.businessName || "Merchant command center"}
      intro={
        merchant
          ? `${merchant.email || userId} · Joined ${formatDate(merchant.createdAt)}`
          : "Loading workspace telemetry…"
      }
      action={
        <div className="flex flex-wrap items-center gap-2">
          <Link to="/admin/merchants" className="btn btn-ghost btn-sm gap-1.5">
            <ArrowLeft size={14} aria-hidden="true" />
            <span>Merchants</span>
          </Link>
          <button
            type="button"
            disabled={gdprBusy}
            onClick={() => void handleGdprExport()}
            className="btn btn-ghost btn-sm gap-1.5"
          >
            <Download size={14} aria-hidden="true" />
            <span>{gdprBusy ? "Exporting…" : "GDPR export"}</span>
          </button>
          {isSuperAdmin && !isSelf && (
            <>
              <button
                type="button"
                onClick={() => {
                  setImpReason("");
                  setImpOpen(true);
                }}
                className="btn btn-primary btn-sm gap-1.5"
              >
                <LogIn size={14} aria-hidden="true" />
                <span>Support view</span>
              </button>
              <button
                type="button"
                onClick={() => setRevokeOpen(true)}
                className="btn btn-ghost btn-sm gap-1.5"
              >
                <KeyRound size={14} aria-hidden="true" />
                <span>Revoke sessions</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setPurgeConfirm("");
                  setPurgeOpen(true);
                }}
                className="btn btn-ghost btn-sm gap-1.5 text-[#991B1B]"
              >
                <Trash2 size={14} aria-hidden="true" />
                <span>Purge</span>
              </button>
            </>
          )}
        </div>
      }
    >
      <LoadState loading={detailQuery.isLoading} error={detailQuery.error} />

      {detail && merchant && (
        <>
          <div className="mb-6 flex flex-wrap gap-3">
            <StatCard
              label="Workspace status"
              value={merchant.status === "active" ? "Active" : "Suspended"}
              hint={`Plan: ${merchant.plan.toUpperCase()} · ${merchant.adDaysTotal} ad days`}
            />
            <StatCard
              label="Paid sales"
              value={naira(merchant.paidSales)}
              hint={`${merchant.orderCount} total orders`}
            />
            <StatCard
              label="Message credits"
              value={merchant.messageCredits.toLocaleString("en-US")}
              hint={`${detail.snapshot.settings.billing.creditsUsedThisMonth.toLocaleString("en-US")} used this cycle`}
            />
            <StatCard
              label="Paystack fee rate"
              value={`${detail.customFeeOverride ?? detail.defaultFeePercent}%`}
              hint={
                detail.customFeeOverride !== null ? "Custom merchant override" : "Platform default"
              }
            />
          </div>

          <div className="mb-5 flex flex-wrap gap-2">
            {(
              [
                ["overview", "Overview & Plan"],
                ["records", "Workspace data"],
                ["limits", "Rate limits"],
                ["credits", "Billing & Credits"],
                ["storefront", "Storefront & Analytics"],
                ["orders", `Orders (${detail.orders.length})`],
                ["channels", `Channels (${detail.channels.length})`],
                ["audit", `Appeals & Audit (${detail.recentAudit.length})`],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                aria-pressed={tab === k}
                onClick={() => setTab(k)}
                className="tabbtn"
              >
                {label}
              </button>
            ))}
          </div>

          {tab === "overview" && (
            <form
              onSubmit={(e: FormEvent) => {
                e.preventDefault();
                if (isSuperAdmin) saveProfile.mutate();
              }}
              className="rounded-xl border border-[#E5E2F5] bg-white p-6"
            >
              <div className="mb-4 flex items-center justify-between">
                <h2 className="text-base font-bold text-[#16132B]">
                  Workspace controls, profile & fee policy
                </h2>
                <AdminStatusBadge
                  status={merchant.status === "active" ? "ok" : "bad"}
                  label={merchant.status}
                />
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <label className="text-sm font-semibold text-[#16132B]">
                  Business name
                  <input
                    disabled={!isSuperAdmin}
                    className="field mt-1 disabled:bg-[#F7F6FC]"
                    value={businessName}
                    onChange={(e) => setBusinessName(e.target.value)}
                  />
                </label>
                <label className="text-sm font-semibold text-[#16132B]">
                  Owner name
                  <input
                    disabled={!isSuperAdmin}
                    className="field mt-1 disabled:bg-[#F7F6FC]"
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                  />
                </label>
                <label className="text-sm font-semibold text-[#16132B]">
                  Business type
                  <input
                    disabled={!isSuperAdmin}
                    className="field mt-1 disabled:bg-[#F7F6FC]"
                    value={businessType}
                    onChange={(e) => setBusinessType(e.target.value)}
                  />
                </label>
                <label className="text-sm font-semibold text-[#16132B]">
                  WhatsApp / Phone
                  <input
                    disabled={!isSuperAdmin}
                    className="field mt-1 disabled:bg-[#F7F6FC]"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                  />
                </label>
                <label className="text-sm font-semibold text-[#16132B]">
                  Subscription plan
                  <select
                    disabled={!isSuperAdmin}
                    className="field mt-1 disabled:bg-[#F7F6FC]"
                    value={plan}
                    onChange={(e) => setPlan(e.target.value as UnifiedPlanId)}
                  >
                    {plansList.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} ({p.price ? naira(p.price) : "Free"})
                      </option>
                    ))}
                  </select>
                </label>
                <label className="text-sm font-semibold text-[#16132B]">
                  Account status
                  <select
                    disabled={!isSuperAdmin || isSelf}
                    className="field mt-1 disabled:bg-[#F7F6FC]"
                    value={status}
                    onChange={(e) => setStatus(e.target.value as "active" | "suspended")}
                  >
                    <option value="active">Active</option>
                    <option value="suspended">Suspended (blocks dashboard, API & shop)</option>
                  </select>
                </label>
                <label className="text-sm font-semibold text-[#16132B]">
                  Bonus ad days
                  <input
                    type="number"
                    min={0}
                    max={365}
                    disabled={!isSuperAdmin}
                    className="field mt-1 disabled:bg-[#F7F6FC]"
                    value={bonusAdDays}
                    onChange={(e) => setBonusAdDays(Math.max(0, Number(e.target.value) || 0))}
                  />
                </label>
                <label className="text-sm font-semibold text-[#16132B]">
                  Custom Paystack fee override (% — leave blank for {detail.defaultFeePercent}%)
                  <input
                    type="number"
                    step="0.1"
                    min={0}
                    max={20}
                    placeholder={`Default (${detail.defaultFeePercent}%)`}
                    disabled={!isSuperAdmin}
                    className="field mt-1 disabled:bg-[#F7F6FC]"
                    value={customFeeStr}
                    onChange={(e) => setCustomFeeStr(e.target.value)}
                  />
                </label>
              </div>

              <label className="mt-4 block text-sm font-semibold text-[#16132B]">
                Admin notes / suspension reason (visible on appeal page if suspended)
                <textarea
                  disabled={!isSuperAdmin}
                  rows={3}
                  className="field mt-1 disabled:bg-[#F7F6FC]"
                  value={adminNotes}
                  onChange={(e) => setAdminNotes(e.target.value)}
                />
              </label>

              {isSuperAdmin && (
                <div className="mt-5 flex justify-end">
                  <button
                    type="submit"
                    disabled={saveProfile.isPending}
                    className="btn btn-primary"
                  >
                    {saveProfile.isPending ? "Saving…" : "Save workspace controls"}
                  </button>
                </div>
              )}
            </form>
          )}

          {tab === "credits" && (
            <div className="space-y-6">
              {isSuperAdmin && (
                <section className="rounded-xl border border-[#E5E2F5] bg-white p-5">
                  <h2 className="text-base font-bold text-[#16132B]">
                    Adjust message credits or reset cycle usage
                  </h2>
                  <p className="mt-1 text-xs text-[#524E6E]">
                    Every adjustment records an immutable credit ledger entry and audit trail diff.
                  </p>
                  <div className="mt-4 grid gap-3 sm:grid-cols-12">
                    <select
                      aria-label="Credit action mode"
                      className="field sm:col-span-3"
                      value={creditMode}
                      onChange={(e) =>
                        setCreditMode(e.target.value as "grant" | "deduct" | "reset_usage")
                      }
                    >
                      <option value="grant">Grant credits (+)</option>
                      <option value="deduct">Deduct credits (-)</option>
                      <option value="reset_usage">Reset cycle usage counter</option>
                    </select>
                    <input
                      type="number"
                      min={0}
                      disabled={creditMode === "reset_usage"}
                      placeholder="Amount"
                      aria-label="Credit amount"
                      className="field sm:col-span-2 disabled:bg-[#F7F6FC]"
                      value={creditMode === "reset_usage" ? "0" : creditAmount}
                      onChange={(e) => setCreditAmount(e.target.value)}
                    />
                    <input
                      type="text"
                      placeholder="Reason (e.g. Onboarding bonus, SLA credit)"
                      aria-label="Credit adjustment reason"
                      className="field sm:col-span-5"
                      value={creditReason}
                      onChange={(e) => setCreditReason(e.target.value)}
                    />
                    <button
                      type="button"
                      disabled={adjustCredits.isPending}
                      onClick={() => adjustCredits.mutate()}
                      className="btn btn-primary sm:col-span-2"
                    >
                      {adjustCredits.isPending ? "Applying…" : "Apply"}
                    </button>
                  </div>
                </section>
              )}

              <section className="overflow-x-auto rounded-xl border border-[#E5E2F5] bg-white p-5">
                <h3 className="mb-3 text-base font-bold text-[#16132B]">
                  Credit adjustment history
                </h3>
                {detail.creditLedger.length === 0 ? (
                  <AdminEmptyState message="No manual credit grants or deductions recorded yet." />
                ) : (
                  <table>
                    <thead>
                      <tr>
                        <th>Type</th>
                        <th>Delta</th>
                        <th>Balance after</th>
                        <th>Reason</th>
                        <th>By</th>
                        <th>Date</th>
                      </tr>
                    </thead>
                    <tbody>
                      {detail.creditLedger.map((c) => (
                        <tr key={c.id}>
                          <td className="font-mono text-xs">{c.kind}</td>
                          <td className="font-mono font-bold tabular-nums">
                            {c.delta >= 0 ? `+${c.delta}` : c.delta}
                          </td>
                          <td className="font-mono tabular-nums">
                            {c.balanceAfter.toLocaleString("en-US")}
                          </td>
                          <td className="text-sm text-[#524E6E]">{c.reason}</td>
                          <td className="text-xs text-[#524E6E]">{c.actorEmail || c.actorId}</td>
                          <td className="text-xs text-[#524E6E] tabular-nums">
                            {formatDateTime(c.createdAt)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </section>

              <section className="overflow-x-auto rounded-xl border border-[#E5E2F5] bg-white p-5">
                <h3 className="mb-3 text-base font-bold text-[#16132B]">
                  Paystack ledger & invoices
                </h3>
                {detail.ledger.length === 0 ? (
                  <AdminEmptyState message="No Paystack transactions for this merchant yet." />
                ) : (
                  <table>
                    <thead>
                      <tr>
                        <th>Reference</th>
                        <th>Description</th>
                        <th>Amount</th>
                        <th>Platform fee</th>
                        <th>Status</th>
                        <th>Date</th>
                      </tr>
                    </thead>
                    <tbody>
                      {detail.ledger.map((l) => (
                        <tr key={l.id}>
                          <td className="font-mono text-xs">{l.reference}</td>
                          <td className="text-sm">{l.description}</td>
                          <td className="font-mono font-semibold tabular-nums">
                            {naira(l.amount)}
                          </td>
                          <td className="font-mono text-xs text-[#524E6E] tabular-nums">
                            {naira(l.platformFee)}
                          </td>
                          <td>
                            <AdminStatusBadge
                              status={
                                l.status === "paid" ? "ok" : l.status === "pending" ? "warn" : "bad"
                              }
                              label={l.status}
                            />
                          </td>
                          <td className="text-xs text-[#524E6E] tabular-nums">
                            {formatDate(l.date)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </section>
            </div>
          )}

          {tab === "storefront" && (
            <div className="grid gap-6 lg:grid-cols-2">
              <section className="rounded-xl border border-[#E5E2F5] bg-white p-5">
                <div className="mb-3 flex items-center justify-between">
                  <h2 className="text-base font-bold text-[#16132B]">Storefront snapshot</h2>
                  <Link
                    to="/admin/storefronts"
                    className="text-xs font-semibold text-[#6039F5] hover:underline"
                  >
                    Open Storefronts governance →
                  </Link>
                </div>
                {detail.snapshot.storefront ? (
                  <dl className="space-y-2 text-sm">
                    <div className="flex justify-between py-1">
                      <dt className="text-[#524E6E]">Public slug</dt>
                      <dd className="font-mono font-semibold">
                        /shop/{detail.snapshot.storefront.slug}
                      </dd>
                    </div>
                    <div className="flex justify-between py-1">
                      <dt className="text-[#524E6E]">Published</dt>
                      <dd>{detail.snapshot.storefront.published ? "Yes" : "Draft"}</dd>
                    </div>
                    <div className="flex justify-between py-1">
                      <dt className="text-[#524E6E]">Custom domain</dt>
                      <dd className="font-mono">
                        {detail.snapshot.storefront.customDomain || "None"}
                      </dd>
                    </div>
                    <div className="flex justify-between py-1">
                      <dt className="text-[#524E6E]">Products in snapshot</dt>
                      <dd className="font-mono tabular-nums">
                        {detail.snapshot.storefront.products.length}
                      </dd>
                    </div>
                    <div className="flex justify-between py-1">
                      <dt className="text-[#524E6E]">Bank account</dt>
                      <dd className="text-right">
                        {detail.snapshot.settings.payments.bankName || "—"}{" "}
                        {detail.snapshot.settings.payments.accountNumber || ""}
                      </dd>
                    </div>
                  </dl>
                ) : (
                  <AdminEmptyState message="This merchant has not created a storefront yet." />
                )}
              </section>

              <section className="rounded-xl border border-[#E5E2F5] bg-white p-5">
                <h2 className="mb-3 text-base font-bold text-[#16132B]">
                  Storefront funnel & abandoned bags
                </h2>
                <div className="grid grid-cols-3 gap-3 text-center tabular-nums">
                  <div className="rounded-lg bg-[#F7F6FC] p-3">
                    <p className="text-xs text-[#524E6E]">Views</p>
                    <p className="mt-1 font-mono text-lg font-bold">
                      {detail.snapshot.analytics.storeViews}
                    </p>
                  </div>
                  <div className="rounded-lg bg-[#F7F6FC] p-3">
                    <p className="text-xs text-[#524E6E]">Add to bags</p>
                    <p className="mt-1 font-mono text-lg font-bold">
                      {detail.snapshot.analytics.addToBags}
                    </p>
                  </div>
                  <div className="rounded-lg bg-[#F7F6FC] p-3">
                    <p className="text-xs text-[#524E6E]">Purchases</p>
                    <p className="mt-1 font-mono text-lg font-bold">
                      {detail.snapshot.analytics.purchases}
                    </p>
                  </div>
                </div>
                <p className="mt-4 text-xs font-semibold text-[#524E6E]">
                  Abandoned bags ({detail.snapshot.abandonedBags.length})
                </p>
                {detail.snapshot.abandonedBags.length === 0 ? (
                  <p className="mt-2 text-xs text-[#524E6E]">No abandoned bags tracked.</p>
                ) : (
                  <div className="mt-2 divide-y divide-[#F1EFF9] text-xs">
                    {detail.snapshot.abandonedBags.slice(0, 6).map((b) => (
                      <div key={b.id} className="flex items-center justify-between py-2">
                        <span>
                          {b.customerName} ({b.customerPhone})
                        </span>
                        <span className="font-mono font-semibold tabular-nums">
                          {naira(b.total)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </div>
          )}

          {tab === "orders" && (
            <section className="overflow-x-auto rounded-xl border border-[#E5E2F5] bg-white p-5">
              {detail.orders.length === 0 ? (
                <AdminEmptyState message="No orders recorded for this merchant yet." />
              ) : (
                <table>
                  <thead>
                    <tr>
                      <th>Order #</th>
                      <th>Customer</th>
                      <th>Items</th>
                      <th>Total</th>
                      <th>Status</th>
                      <th>Date</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.orders.map((o) => (
                      <tr key={`${o.source}_${o.id}`}>
                        <td className="font-mono font-bold">#{o.orderNumber}</td>
                        <td>{o.customerName}</td>
                        <td className="max-w-[260px] truncate text-sm text-[#524E6E]">{o.items}</td>
                        <td className="font-mono font-semibold tabular-nums">{naira(o.total)}</td>
                        <td>
                          <select
                            className="field"
                            style={{ minHeight: 34, width: 130 }}
                            value={o.status}
                            onChange={(e) =>
                              orderStatusPatch.mutate({ id: o.id, next: e.target.value })
                            }
                          >
                            <option value="awaiting">awaiting</option>
                            <option value="paid">paid</option>
                            <option value="delivery">delivery</option>
                            <option value="delivered">delivered</option>
                          </select>
                        </td>
                        <td className="text-xs text-[#524E6E] tabular-nums">
                          {formatDate(o.createdAt)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>
          )}

          {tab === "channels" && (
            <section className="overflow-x-auto rounded-xl border border-[#E5E2F5] bg-white p-5">
              {detail.channels.length === 0 ? (
                <AdminEmptyState message="No social channels connected to this merchant." />
              ) : (
                <table>
                  <thead>
                    <tr>
                      <th>Platform</th>
                      <th>Account</th>
                      <th>Status</th>
                      <th>Last health</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {detail.channels.map((c) => (
                      <tr key={`${c.id}_${c.platform}`}>
                        <td className="capitalize font-semibold">{c.platform}</td>
                        <td>
                          <p className="font-medium">{c.accountName || "—"}</p>
                          <p className="font-mono text-xs text-[#524E6E]">{c.accountId}</p>
                        </td>
                        <td>
                          <AdminStatusBadge
                            status={c.status === "connected" ? "ok" : "bad"}
                            label={c.status}
                          />
                        </td>
                        <td className="text-xs text-[#524E6E]">
                          {c.healthStatus || "Not checked"}{" "}
                          {c.healthDetail ? `· ${c.healthDetail}` : ""}
                        </td>
                        <td className="whitespace-nowrap text-right">
                          <button
                            type="button"
                            onClick={() => checkHealth.mutate(c.platform)}
                            className="btn btn-ghost btn-sm mr-2 gap-1"
                          >
                            <Activity size={13} />
                            <span>Health check</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => disconnectChannel.mutate(c.platform)}
                            className="btn btn-ghost btn-sm gap-1 text-[#991B1B]"
                          >
                            <Unplug size={13} />
                            <span>Disconnect</span>
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>
          )}

          {tab === "limits" && <AdminMerchantLimits userId={userId} canEdit={isSuperAdmin} />}
          {tab === "records" && <AdminWorkspaceRecords userId={userId} canEdit={isSuperAdmin} />}

          {tab === "audit" && (
            <div className="space-y-6">
              <section className="rounded-xl border border-[#E5E2F5] bg-white p-5">
                <h2 className="mb-3 text-base font-bold text-[#16132B]">
                  Suspension appeals ({detail.appeals.length})
                </h2>
                {detail.appeals.length === 0 ? (
                  <AdminEmptyState message="No appeals submitted by this workspace." />
                ) : (
                  <div className="divide-y divide-[#F1EFF9]">
                    {detail.appeals.map((a) => (
                      <div key={a.id} className="py-3 text-sm">
                        <div className="flex items-center justify-between">
                          <AdminStatusBadge
                            status={
                              a.status === "approved"
                                ? "ok"
                                : a.status === "rejected"
                                  ? "bad"
                                  : "warn"
                            }
                            label={a.status}
                          />
                          <span className="text-xs text-[#524E6E] tabular-nums">
                            {formatDateTime(a.createdAt)}
                          </span>
                        </div>
                        <p className="mt-1.5 text-[#16132B]">{a.appealMessage}</p>
                        {a.resolutionNotes && (
                          <p className="mt-1 text-xs text-[#524E6E]">
                            Resolution: {a.resolutionNotes}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </section>

              <section className="overflow-x-auto rounded-xl border border-[#E5E2F5] bg-white p-5">
                <h2 className="mb-3 text-base font-bold text-[#16132B]">
                  Recent admin actions & impersonation audit trail
                </h2>
                {detail.recentAudit.length === 0 ? (
                  <AdminEmptyState message="No recent admin audit entries for this merchant." />
                ) : (
                  <table>
                    <thead>
                      <tr>
                        <th>Action</th>
                        <th>Admin</th>
                        <th>Details</th>
                        <th>Severity</th>
                        <th>When</th>
                      </tr>
                    </thead>
                    <tbody>
                      {detail.recentAudit.map((e) => (
                        <tr key={e.id}>
                          <td className="font-mono text-xs font-bold">{e.action}</td>
                          <td className="text-xs text-[#524E6E]">{e.admin_email}</td>
                          <td className="text-sm text-[#524E6E]">{e.details}</td>
                          <td>
                            <AdminStatusBadge
                              status={
                                e.severity === "critical"
                                  ? "bad"
                                  : e.severity === "high"
                                    ? "warn"
                                    : "neutral"
                              }
                              label={e.severity || "standard"}
                            />
                          </td>
                          <td className="text-xs text-[#524E6E] tabular-nums">
                            {formatDateTime(e.created_at)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </section>
            </div>
          )}
        </>
      )}

      {/* Impersonation modal */}
      {impOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
          onClick={() => setImpOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Start support impersonation"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md space-y-4 rounded-2xl border border-[#E5E2F5] bg-white p-6 shadow-xl"
          >
            <div className="flex items-start gap-3">
              <ShieldAlert size={20} className="mt-0.5 shrink-0 text-[#6039F5]" />
              <div>
                <h2 className="text-lg font-bold text-[#16132B]">Enter support view</h2>
                <p className="mt-1 text-xs leading-relaxed text-[#524E6E]">
                  Creates a time-boxed, memory-only impersonation token scoped to{" "}
                  <strong className="text-[#16132B]">
                    {merchant?.businessName || merchant?.email}
                  </strong>
                  . Payments, refunds, payouts, billing, channel connections and account security
                  are always blocked, and every action is logged.
                </p>
              </div>
            </div>

            <label className="block text-sm font-semibold text-[#16132B]">
              Purpose
              <select value={impPurpose} onChange={(e) => setImpPurpose(e.target.value as ImpersonationPurpose)} className="field mt-1.5">
                <option value="customer_support">Customer support</option>
                <option value="bug_investigation">Bug investigation</option>
                <option value="onboarding_assistance">Onboarding assistance</option>
                <option value="compliance_review">Compliance review</option>
              </select>
            </label>

            <label className="block text-sm font-semibold text-[#16132B]">
              Ticket or case reference
              <input value={impTicket} onChange={(e) => setImpTicket(e.target.value)} placeholder="e.g. SUP-419" className="field mt-1.5" />
            </label>

            <label className="block text-sm font-semibold text-[#16132B]">
              Allowed actions
              <select value={impScope} onChange={(e) => setImpScope(e.target.value as ImpersonationScope)} className="field mt-1.5">
                <option value="read_only">View only</option>
                <option value="support_edit">View and make non-financial edits</option>
              </select>
            </label>

            <label className="block text-sm font-semibold text-[#16132B]">
              Documented reason
              <textarea
                rows={3}
                placeholder="e.g. Ticket #419 — diagnose WhatsApp quick reply & Paystack order link"
                value={impReason}
                onChange={(e) => setImpReason(e.target.value)}
                className="field mt-1.5"
              />
            </label>

            <label className="block text-sm font-semibold text-[#16132B]">
              Session TTL
              <select
                value={impDuration}
                onChange={(e) => setImpDuration(Number(e.target.value))}
                className="field mt-1.5"
              >
                <option value={5}>5 minutes</option>
                <option value={15}>15 minutes</option>
                <option value={30}>30 minutes (maximum)</option>
              </select>
            </label>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setImpOpen(false)}
                className="btn btn-ghost btn-sm"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={impersonate.isPending || impReason.trim().length < 10 || impTicket.trim().length < 2}
                onClick={() => impersonate.mutate()}
                className="btn btn-primary btn-sm"
              >
                {impersonate.isPending ? "Starting…" : "Start support view"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Revoke sessions confirmation */}
      <ConfirmActionModal
        open={revokeOpen}
        destructive
        pending={revokeSessions.isPending}
        title="Force-sign out & revoke all sessions?"
        description="This immediately signs out every active browser session for this merchant and revokes any active support impersonation sessions."
        confirmLabel="Revoke all sessions"
        onCancel={() => setRevokeOpen(false)}
        onConfirm={() => revokeSessions.mutate()}
      />

      {/* Hard purge workspace confirmation */}
      {purgeOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={() => setPurgeOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Confirm workspace purge"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md space-y-4 rounded-2xl border border-[#FECACA] bg-white p-6 shadow-xl"
          >
            <h2 className="text-lg font-bold text-[#991B1B]">Permanently purge workspace?</h2>
            <p className="text-xs leading-relaxed text-[#524E6E]">
              This deletes the merchant auth user, profile, orders, products, customers, channels,
              and storefront permanently. Type{" "}
              <code className="font-mono font-bold text-[#16132B]">PURGE</code> or the business name
              / email to proceed.
            </p>
            <input
              type="text"
              placeholder="PURGE"
              value={purgeConfirm}
              onChange={(e) => setPurgeConfirm(e.target.value)}
              className="field font-mono text-sm"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPurgeOpen(false)}
                className="btn btn-ghost btn-sm"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={purgeWorkspace.isPending || !purgeConfirm.trim()}
                onClick={() => purgeWorkspace.mutate()}
                className="min-h-[38px] rounded-lg bg-[#991B1B] px-4 text-xs font-semibold text-white hover:bg-[#7F1D1D] disabled:opacity-50"
              >
                {purgeWorkspace.isPending ? "Purging…" : "Purge forever"}
              </button>
            </div>
          </div>
        </div>
      )}

      <MfaStepUpModal
        detail={mfaChallenge}
        onClose={() => {
          setMfaChallenge(null);
          pendingMfaRetryRef.current = null;
        }}
        onVerified={() => {
          const next = pendingMfaRetryRef.current;
          setMfaChallenge(null);
          pendingMfaRetryRef.current = null;
          if (next) next();
        }}
      />
    </AdminShell>
  );
}
