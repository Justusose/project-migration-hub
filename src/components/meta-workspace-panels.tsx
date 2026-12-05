import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Wrench,
  X,
  XCircle,
} from "lucide-react";
import {
  completeWhatsAppEmbeddedSignupClient,
  confirmSelectedMetaAssetsClient,
  dispatchIgConversionClient,
  fetchIgConversionsWorkspace,
  fetchMetaOverview,
  repairMetaSubscriptions,
  saveIgConversionsConfigClient,
} from "@/lib/meta-sync";
import type { MetaAssetRecord } from "@/lib/meta-capabilities";

/* -------------------------------------------------------------------------- */
/* 1. Business & Asset Picker Modal (M01)                                     */
/* -------------------------------------------------------------------------- */
export function MetaAssetPickerModal({
  open,
  onClose,
  onConfirmed,
  onToast,
}: {
  open: boolean;
  onClose: () => void;
  onConfirmed: () => Promise<void>;
  onToast: (msg: string) => void;
}) {
  const qc = useQueryClient();
  const { data: overview, isLoading } = useQuery({
    queryKey: ["metaOverview"],
    queryFn: fetchMetaOverview,
    enabled: open,
  });

  const [selectedIds, setSelectedIds] = useState<string[] | null>(null);
  const [subscribeWebhooks, setSubscribeWebhooks] = useState(true);
  const [saving, setSaving] = useState(false);

  if (!open) return null;

  const assets = overview?.assets ?? [];
  const activeSelectedIds = selectedIds ?? assets.filter((a) => a.selected).map((a) => a.assetId);

  function toggleAsset(assetId: string) {
    const base = activeSelectedIds;
    if (base.includes(assetId)) {
      setSelectedIds(base.filter((id) => id !== assetId));
    } else {
      setSelectedIds([...base, assetId]);
    }
  }

  async function handleConfirm() {
    setSaving(true);
    try {
      const res = await confirmSelectedMetaAssetsClient(activeSelectedIds, subscribeWebhooks);
      if (!res.ok) {
        onToast(res.error || "Could not confirm Meta assets.");
        return;
      }
      await qc.invalidateQueries({ queryKey: ["metaOverview"] });
      await onConfirmed();
      onToast(
        `Confirmed ${activeSelectedIds.length} Meta asset${activeSelectedIds.length === 1 ? "" : "s"}${
          subscribeWebhooks ? " & subscribed webhooks" : ""
        }.`,
      );
      onClose();
    } finally {
      setSaving(false);
    }
  }

  const assetTypeLabel = (t: MetaAssetRecord["assetType"]) => {
    switch (t) {
      case "facebook_page":
        return "Facebook Page";
      case "instagram_account":
        return "Instagram Professional";
      case "whatsapp_waba":
        return "WhatsApp Business (WABA)";
      case "whatsapp_phone":
        return "WhatsApp Number";
      case "ad_account":
        return "Meta Ad Account";
      case "business_portfolio":
        return "Business Portfolio";
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#16132B]/50 p-4 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Business and Meta Asset Picker"
        onClick={(e) => e.stopPropagation()}
        className="max-h-[90vh] w-full max-w-[640px] overflow-y-auto rounded-2xl border border-[#E5E2F5] bg-white p-6 shadow-xl"
      >
        <div className="flex items-start justify-between gap-4 border-b border-[#F2EEFE] pb-4">
          <div>
            <h3 className="text-lg font-bold text-[#16132B]">Business &amp; Meta Asset Picker</h3>
            <p className="mt-1 text-xs text-[#524E6E]">
              Explicitly choose which Facebook Pages, Instagram accounts, WhatsApp Business
              Accounts, and Ad Accounts this Selliboo store controls. Unchecked assets remain
              isolated.
            </p>
          </div>
          <button
            type="button"
            aria-label="Close modal"
            onClick={onClose}
            className="flex h-8 w-8 items-center justify-center rounded-lg border border-[#E5E2F5] text-[#524E6E] hover:bg-[#F7F6FC]"
          >
            <X size={16} />
          </button>
        </div>

        <div className="mt-4 space-y-3">
          {isLoading ? (
            <div className="flex items-center gap-2 py-8 text-sm text-[#524E6E]">
              <Loader2 size={16} className="animate-spin text-[#6039F5]" />
              <span>Loading discovered Meta assets…</span>
            </div>
          ) : assets.length === 0 ? (
            <div className="rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] p-4 text-xs text-[#524E6E]">
              No Meta assets have been discovered yet. Click <strong>1-Click Meta Connect</strong>{" "}
              first or connect a Page / Instagram / WhatsApp channel to populate this asset picker.
            </div>
          ) : (
            <div className="divide-y divide-[#F2EEFE] rounded-xl border border-[#E5E2F5]">
              {assets.map((asset) => {
                const checked = activeSelectedIds.includes(asset.assetId);
                return (
                  <label
                    key={asset.id}
                    className={`flex cursor-pointer items-start gap-3 p-3.5 transition-colors ${
                      checked ? "bg-[#FAF9FE]" : "bg-white hover:bg-[#F7F6FC]"
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleAsset(asset.assetId)}
                      className="mt-1 h-4 w-4 accent-[#6039F5]"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-bold text-[#16132B]">{asset.name}</span>
                        <span className="rounded bg-[#F2EEFE] px-1.5 py-0.5 text-[10px] font-semibold text-[#4C26DC]">
                          {assetTypeLabel(asset.assetType)}
                        </span>
                        <span className="font-mono text-[11px] text-[#524E6E]">
                          {asset.assetId}
                        </span>
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[#524E6E]">
                        <span>
                          State:{" "}
                          <strong className="text-[#16132B]">
                            {asset.state.replace(/_/g, " ")}
                          </strong>
                        </span>
                        {asset.tasks.length > 0 && <span>Tasks: {asset.tasks.join(", ")}</span>}
                        {asset.handle && <span className="font-mono">{asset.handle}</span>}
                      </div>
                    </div>
                  </label>
                );
              })}
            </div>
          )}

          <label className="flex cursor-pointer items-center justify-between rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] px-4 py-3 text-xs">
            <div>
              <p className="font-semibold text-[#16132B]">
                Subscribe selected Pages &amp; WABAs to live Meta webhooks
              </p>
              <p className="text-[#524E6E]">
                Enables real-time Messenger, IG DMs, leadgen, and WhatsApp event delivery.
              </p>
            </div>
            <input
              type="checkbox"
              checked={subscribeWebhooks}
              onChange={(e) => setSubscribeWebhooks(e.target.checked)}
              className="h-4 w-4 accent-[#6039F5]"
            />
          </label>
        </div>

        <div className="mt-5 flex justify-end gap-2 border-t border-[#F2EEFE] pt-4">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[40px] rounded-lg border border-[#C6C0DE] bg-white px-4 text-sm font-semibold text-[#16132B]"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={saving || assets.length === 0}
            onClick={() => void handleConfirm()}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-[#6039F5] px-5 text-sm font-semibold text-white hover:bg-[#4C26DC] disabled:opacity-60"
          >
            {saving && <Loader2 size={14} className="animate-spin" />}
            <span>Confirm Selected Assets ({activeSelectedIds.length})</span>
          </button>
        </div>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 2. WhatsApp Embedded Signup & Coexistence Modal (M01)                      */
/* -------------------------------------------------------------------------- */
export function WhatsAppEmbeddedSignupModal({
  open,
  onClose,
  onCompleted,
  onToast,
}: {
  open: boolean;
  onClose: () => void;
  onCompleted: () => Promise<void>;
  onToast: (msg: string) => void;
}) {
  const qc = useQueryClient();
  const [wabaId, setWabaId] = useState("");
  const [wabaName, setWabaName] = useState("");
  const [phoneNumberId, setPhoneNumberId] = useState("");
  const [displayPhone, setDisplayPhone] = useState("");
  const [verifiedName, setVerifiedName] = useState("");
  const [businessId, setBusinessId] = useState("");
  const [coexistenceMode, setCoexistenceMode] = useState(true);
  const [saving, setSaving] = useState(false);

  if (!open) return null;

  async function handleSubmit() {
    if (!wabaId.trim() || !phoneNumberId.trim()) {
      onToast("Enter both your WhatsApp Business Account ID (WABA ID) and Phone Number ID.");
      return;
    }
    setSaving(true);
    try {
      const res = await completeWhatsAppEmbeddedSignupClient({
        wabaId: wabaId.trim(),
        ...(wabaName.trim() ? { wabaName: wabaName.trim() } : {}),
        phoneNumberId: phoneNumberId.trim(),
        ...(displayPhone.trim() ? { displayPhone: displayPhone.trim() } : {}),
        ...(verifiedName.trim() ? { verifiedName: verifiedName.trim() } : {}),
        ...(businessId.trim() ? { businessId: businessId.trim() } : {}),
        coexistenceMode,
      });
      if (!res.ok) {
        onToast(res.error || "Could not complete WhatsApp Embedded Signup.");
        return;
      }
      await qc.invalidateQueries({ queryKey: ["metaOverview"] });
      await onCompleted();
      onToast(
        coexistenceMode
          ? "WhatsApp Embedded Signup completed in Coexistence mode (mobile app + Cloud API synced)."
          : "WhatsApp Cloud API WABA onboarding completed.",
      );
      onClose();
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#16132B]/50 p-4 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="WhatsApp Embedded Signup and Coexistence"
        onClick={(e) => e.stopPropagation()}
        className="max-h-[90vh] w-full max-w-[540px] overflow-y-auto rounded-2xl border border-[#E5E2F5] bg-white p-6 shadow-xl"
      >
        <div className="flex items-start justify-between gap-4 border-b border-[#F2EEFE] pb-3.5">
          <div>
            <h3 className="text-lg font-bold text-[#16132B]">
              WhatsApp Embedded Signup &amp; Coexistence
            </h3>
            <p className="mt-1 text-xs text-[#524E6E]">
              Register a WhatsApp Business Account (WABA) and Phone Number ID via Meta Tech Provider
              / Embedded Signup while optionally keeping the WhatsApp Business mobile app active.
            </p>
          </div>
          <button
            type="button"
            aria-label="Close modal"
            onClick={onClose}
            className="flex h-8 w-8 items-center justify-center rounded-lg border border-[#E5E2F5] text-[#524E6E]"
          >
            <X size={16} />
          </button>
        </div>

        <div className="mt-4 space-y-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-semibold text-[#16132B]">WABA ID *</label>
              <input
                type="text"
                value={wabaId}
                onChange={(e) => setWabaId(e.target.value)}
                placeholder="e.g. 1094827462910"
                className="mt-1 w-full min-h-[40px] rounded-lg border border-[#7A7499] px-3 font-mono text-xs"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#16132B]">
                Phone Number ID *
              </label>
              <input
                type="text"
                value={phoneNumberId}
                onChange={(e) => setPhoneNumberId(e.target.value)}
                placeholder="e.g. 3819204718293"
                className="mt-1 w-full min-h-[40px] rounded-lg border border-[#7A7499] px-3 font-mono text-xs"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#16132B]">
                Display WhatsApp Number
              </label>
              <input
                type="tel"
                value={displayPhone}
                onChange={(e) => setDisplayPhone(e.target.value)}
                placeholder="+234 803 123 4567"
                className="mt-1 w-full min-h-[40px] rounded-lg border border-[#7A7499] px-3 text-xs"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#16132B]">
                Verified Business Name
              </label>
              <input
                type="text"
                value={verifiedName}
                onChange={(e) => setVerifiedName(e.target.value)}
                placeholder="e.g. Adanna Skincare Lagos"
                className="mt-1 w-full min-h-[40px] rounded-lg border border-[#7A7499] px-3 text-xs"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#16132B]">
                WABA Name (optional)
              </label>
              <input
                type="text"
                value={wabaName}
                onChange={(e) => setWabaName(e.target.value)}
                placeholder="Primary WABA"
                className="mt-1 w-full min-h-[40px] rounded-lg border border-[#7A7499] px-3 text-xs"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#16132B]">
                Business Portfolio ID (optional)
              </label>
              <input
                type="text"
                value={businessId}
                onChange={(e) => setBusinessId(e.target.value)}
                placeholder="Meta Business ID"
                className="mt-1 w-full min-h-[40px] rounded-lg border border-[#7A7499] px-3 font-mono text-xs"
              />
            </div>
          </div>

          <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] p-3.5 text-xs">
            <input
              type="checkbox"
              checked={coexistenceMode}
              onChange={(e) => setCoexistenceMode(e.target.checked)}
              className="mt-0.5 h-4 w-4 accent-[#6039F5]"
            />
            <div>
              <p className="font-semibold text-[#16132B]">
                Enable WhatsApp Business App Coexistence mode
              </p>
              <p className="mt-0.5 text-[#524E6E]">
                Keeps your existing WhatsApp Business mobile app working alongside Selliboo Cloud
                API with echo/history sync enabled.
              </p>
            </div>
          </label>
        </div>

        <div className="mt-5 flex justify-end gap-2 border-t border-[#F2EEFE] pt-4">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[40px] rounded-lg border border-[#C6C0DE] bg-white px-4 text-sm font-semibold text-[#16132B]"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSubmit()}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-[#6039F5] px-5 text-sm font-semibold text-white hover:bg-[#4C26DC] disabled:opacity-60"
          >
            {saving && <Loader2 size={14} className="animate-spin" />}
            <span>Complete WABA Onboarding</span>
          </button>
        </div>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 3. Meta Permissions & Diagnostics Drawer (M01)                             */
/* -------------------------------------------------------------------------- */
export function MetaDiagnosticsDrawer({
  open,
  onClose,
  onToast,
}: {
  open: boolean;
  onClose: () => void;
  onToast: (msg: string) => void;
}) {
  const qc = useQueryClient();
  const {
    data: overview,
    isLoading,
    refetch,
  } = useQuery({
    queryKey: ["metaOverview"],
    queryFn: fetchMetaOverview,
    enabled: open,
  });
  const [repairing, setRepairing] = useState(false);

  if (!open) return null;

  async function handleRepair() {
    setRepairing(true);
    try {
      const res = await repairMetaSubscriptions();
      if (!res.ok) {
        onToast(res.error || "Could not repair webhook subscriptions.");
        return;
      }
      await qc.invalidateQueries({ queryKey: ["metaOverview"] });
      onToast("Meta webhook subscriptions verified & repaired.");
    } finally {
      setRepairing(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-[#16132B]/45 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <aside
        role="dialog"
        aria-modal="true"
        aria-label="Meta Permissions and Diagnostics"
        onClick={(e) => e.stopPropagation()}
        className="flex h-full w-full max-w-lg flex-col border-l border-[#E5E2F5] bg-white shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-[#E5E2F5] px-5 py-4">
          <div>
            <h3 className="text-base font-bold text-[#16132B]">
              Meta Permissions &amp; Diagnostics
            </h3>
            <p className="text-xs text-[#524E6E]">
              Live granted scopes, webhook subscriptions, feature gates, and Graph API quota.
            </p>
          </div>
          <button
            type="button"
            aria-label="Close drawer"
            onClick={onClose}
            className="flex h-8 w-8 items-center justify-center rounded-lg border border-[#E5E2F5] text-[#524E6E]"
          >
            <X size={16} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {isLoading || !overview ? (
            <div className="flex items-center gap-2 text-sm text-[#524E6E]">
              <Loader2 size={16} className="animate-spin text-[#6039F5]" />
              <span>Checking Meta diagnostics…</span>
            </div>
          ) : (
            <>
              {/* App Feature & Tier Gates */}
              <div className="rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] p-4 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold uppercase tracking-wider text-[#524E6E]">
                    Approved App Features &amp; Tier
                  </span>
                  <span className="font-mono text-xs font-bold text-[#4C26DC]">
                    Marketing API: {overview.featureFlags.marketingApiTier.toUpperCase()}
                  </span>
                </div>
                <div className="grid grid-cols-1 gap-1.5 text-xs">
                  {[
                    ["Human Agent (7-day support)", overview.featureFlags.humanAgent],
                    ["Page Mentions (@[PAGE_ID])", overview.featureFlags.pageMentions],
                    [
                      "Business Asset User Profile Access",
                      overview.featureFlags.businessAssetUserProfileAccess,
                    ],
                  ].map(([label, active]) => (
                    <div key={String(label)} className="flex items-center justify-between">
                      <span className="text-[#16132B]">{label}</span>
                      <span
                        className={`inline-flex items-center gap-1 font-semibold ${
                          active ? "text-[#065F46]" : "text-[#8A5300]"
                        }`}
                      >
                        {active ? <CheckCircle2 size={13} /> : <AlertTriangle size={13} />}
                        <span>{active ? "Approved" : "Pending / Gated"}</span>
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              {/* Graph Rate Limit Telemetry */}
              <div className="rounded-xl border border-[#E5E2F5] bg-white p-4 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 text-xs font-bold text-[#16132B]">
                    <Activity size={14} className="text-[#6039F5]" />
                    <span>Graph API Rate-Limit Usage</span>
                  </span>
                  <span className="font-mono text-xs text-[#524E6E] tabular-nums">
                    Updated {new Date(overview.rateLimit.updatedAt).toLocaleTimeString()}
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-2 text-center text-xs tabular-nums">
                  <div className="rounded-lg bg-[#F7F6FC] p-2">
                    <p className="text-[11px] text-[#524E6E]">Call Count</p>
                    <p className="font-mono font-bold text-[#16132B]">
                      {overview.rateLimit.callCountPct}%
                    </p>
                  </div>
                  <div className="rounded-lg bg-[#F7F6FC] p-2">
                    <p className="text-[11px] text-[#524E6E]">Total CPU</p>
                    <p className="font-mono font-bold text-[#16132B]">
                      {overview.rateLimit.totalCpuTimePct}%
                    </p>
                  </div>
                  <div className="rounded-lg bg-[#F7F6FC] p-2">
                    <p className="text-[11px] text-[#524E6E]">Total Time</p>
                    <p className="font-mono font-bold text-[#16132B]">
                      {overview.rateLimit.totalTimePct}%
                    </p>
                  </div>
                </div>
                {overview.rateLimit.throttledUntil && (
                  <p className="rounded-lg bg-[#FEF3F2] px-3 py-2 text-xs font-semibold text-[#B42318]">
                    Throttled until{" "}
                    {new Date(overview.rateLimit.throttledUntil).toLocaleTimeString()}.
                  </p>
                )}
              </div>

              {/* OAuth Grants */}
              <div className="space-y-2">
                <h4 className="text-xs font-bold uppercase tracking-wider text-[#524E6E]">
                  OAuth Permission Grants ({overview.grants.length})
                </h4>
                {overview.grants.length === 0 ? (
                  <p className="rounded-lg border border-[#E5E2F5] p-3 text-xs text-[#524E6E]">
                    No Meta OAuth grants recorded yet.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {overview.grants.map((g) => (
                      <div
                        key={g.id}
                        className="rounded-xl border border-[#E5E2F5] bg-white p-3 text-xs space-y-1.5"
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-semibold text-[#16132B] capitalize">
                            {g.provider} Login
                          </span>
                          <span className="font-mono text-[11px] text-[#524E6E]">
                            {new Date(g.updatedAt).toLocaleDateString()}
                          </span>
                        </div>
                        <p className="text-[#065F46] break-words">
                          <strong>Granted:</strong>{" "}
                          {g.grantedScopes.length > 0 ? g.grantedScopes.join(", ") : "None"}
                        </p>
                        {g.declinedScopes.length > 0 && (
                          <p className="text-[#B42318] break-words">
                            <strong>Declined:</strong> {g.declinedScopes.join(", ")}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Webhook Subscriptions */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-[#524E6E]">
                    Webhook Subscriptions ({overview.subscriptions.length})
                  </h4>
                  <button
                    type="button"
                    disabled={repairing}
                    onClick={() => void handleRepair()}
                    className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-[#C6C0DE] bg-white px-2.5 text-xs font-semibold text-[#16132B] hover:bg-[#F7F6FC]"
                  >
                    <Wrench size={12} className={repairing ? "animate-spin" : ""} />
                    <span>{repairing ? "Repairing…" : "Repair Webhooks"}</span>
                  </button>
                </div>
                {overview.subscriptions.length === 0 ? (
                  <p className="rounded-lg border border-[#E5E2F5] p-3 text-xs text-[#524E6E]">
                    No active Meta webhook subscriptions yet.
                  </p>
                ) : (
                  <div className="divide-y divide-[#F2EEFE] rounded-xl border border-[#E5E2F5]">
                    {overview.subscriptions.map((sub) => (
                      <div key={sub.id} className="p-3 text-xs space-y-1">
                        <div className="flex items-center justify-between">
                          <span className="font-mono font-semibold text-[#16132B]">
                            {sub.assetType}:{sub.assetId}
                          </span>
                          <span
                            className={`inline-flex items-center gap-1 font-semibold ${
                              sub.healthy ? "text-[#065F46]" : "text-[#B42318]"
                            }`}
                          >
                            {sub.healthy ? <CheckCircle2 size={12} /> : <XCircle size={12} />}
                            <span>{sub.healthy ? "healthy" : "needs repair"}</span>
                          </span>
                        </div>
                        <p className="text-[#524E6E]">
                          Fields: {sub.subscribedFields.join(", ") || "—"}
                        </p>
                        {sub.lastError && <p className="text-[#B42318]">{sub.lastError}</p>}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-[#E5E2F5] px-5 py-3.5">
          <button
            type="button"
            onClick={() => void refetch()}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#C6C0DE] bg-white px-3 text-xs font-semibold text-[#16132B]"
          >
            <RefreshCw size={13} />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[38px] rounded-lg bg-[#6039F5] px-4 text-xs font-semibold text-white"
          >
            Done
          </button>
        </div>
      </aside>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* 4. Instagram Conversions API (M09) Settings Card                           */
/* -------------------------------------------------------------------------- */
export function IgConversionsApiCard({ onToast }: { onToast: (msg: string) => void }) {
  const qc = useQueryClient();
  const { data: overview } = useQuery({
    queryKey: ["metaOverview"],
    queryFn: fetchMetaOverview,
  });
  const { data: convData, isLoading } = useQuery({
    queryKey: ["igConversionsWorkspace"],
    queryFn: async () => {
      const res = await fetchIgConversionsWorkspace();
      return res.ok ? res.data : null;
    },
  });

  const cfg = convData?.config;
  const [datasetId, setDatasetId] = useState<string | null>(null);
  const [pageId, setPageId] = useState<string | null>(null);
  const [instagramAccountId, setInstagramAccountId] = useState<string | null>(null);
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [lawfulConsent, setLawfulConsent] = useState<boolean | null>(null);
  const [testMode, setTestMode] = useState<boolean | null>(null);
  const [testEventCode, setTestEventCode] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);

  const curDatasetId = datasetId ?? cfg?.datasetId ?? "";
  const curPageId = pageId ?? cfg?.pageId ?? overview?.connectedSummary.facebookPageId ?? "";
  const curIgId =
    instagramAccountId ??
    cfg?.instagramAccountId ??
    overview?.connectedSummary.instagramAccountId ??
    "";
  const curEnabled = enabled ?? cfg?.enabled ?? false;
  const curConsent = lawfulConsent ?? cfg?.lawfulConsentBasisConfirmed ?? false;
  const curTestMode = testMode ?? cfg?.testMode ?? true;
  const curTestCode = testEventCode ?? cfg?.testEventCode ?? "";

  async function handleSave() {
    if (!curDatasetId.trim()) {
      onToast("Enter your Meta Dataset / Pixel ID first.");
      return;
    }
    setSaving(true);
    try {
      const res = await saveIgConversionsConfigClient({
        datasetId: curDatasetId.trim(),
        pageId: curPageId.trim(),
        instagramAccountId: curIgId.trim(),
        enabled: curEnabled,
        lawfulConsentBasisConfirmed: curConsent,
        testMode: curTestMode,
        ...(curTestCode.trim() ? { testEventCode: curTestCode.trim() } : {}),
      });
      if (!res.ok) {
        onToast(res.error || "Could not save Instagram Conversions configuration.");
        return;
      }
      await qc.invalidateQueries({ queryKey: ["igConversionsWorkspace"] });
      onToast("Instagram Conversions API configuration saved.");
    } finally {
      setSaving(false);
    }
  }

  async function handleSendTestPurchase() {
    setTesting(true);
    try {
      const res = await dispatchIgConversionClient({
        eventName: "Purchase",
        customerName: "Reviewer Test Shopper",
        valueNgn: 25000,
        forceTestMode: true,
      });
      if (!res.ok) {
        onToast(res.error || "Could not dispatch test conversion event.");
        return;
      }
      await qc.invalidateQueries({ queryKey: ["igConversionsWorkspace"] });
      onToast(`Test Purchase conversion logged (${res.data?.item.status}).`);
    } finally {
      setTesting(false);
    }
  }

  return (
    <div className="rounded-xl border border-[#E5E2F5] bg-white p-5 sm:p-6 space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex items-center gap-2">
            <h3 className="text-base font-bold text-[#16132B]">
              Instagram Messaging Conversions API (Meta Events)
            </h3>
            <span className="rounded bg-[#F2EEFE] px-1.5 py-0.5 text-[10px] font-semibold text-[#4C26DC]">
              instagram_manage_events
            </span>
          </div>
          <p className="mt-1 text-xs text-[#524E6E]">
            Automatically sends verified Paystack <code className="font-mono">Purchase</code>{" "}
            conversions with <code className="font-mono">action_source=business_messaging</code> for
            Instagram DM &amp; Social Lead orders using idempotent event IDs.
          </p>
        </div>

        <button
          type="button"
          disabled={testing || !curEnabled || !curConsent}
          onClick={() => void handleSendTestPurchase()}
          className="inline-flex min-h-[38px] shrink-0 items-center gap-1.5 rounded-lg border border-[#C6C0DE] bg-white px-3.5 text-xs font-semibold text-[#16132B] hover:bg-[#F7F6FC] disabled:opacity-50"
        >
          {testing ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} />}
          <span>Send Test Purchase</span>
        </button>
      </div>

      {isLoading ? (
        <div className="h-24 animate-pulse rounded-lg bg-[#F7F6FC]" />
      ) : (
        <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-semibold text-[#16132B]">
                Meta Dataset / Pixel ID
              </label>
              <input
                type="text"
                value={curDatasetId}
                onChange={(e) => setDatasetId(e.target.value)}
                placeholder="e.g. 9283746152091"
                className="mt-1 w-full min-h-[40px] rounded-lg border border-[#7A7499] px-3 font-mono text-xs"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#16132B]">
                Test Event Code (optional)
              </label>
              <input
                type="text"
                value={curTestCode}
                onChange={(e) => setTestEventCode(e.target.value)}
                placeholder="e.g. TEST12345"
                className="mt-1 w-full min-h-[40px] rounded-lg border border-[#7A7499] px-3 font-mono text-xs"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#16132B]">
                Linked Facebook Page ID
              </label>
              <input
                type="text"
                value={curPageId}
                onChange={(e) => setPageId(e.target.value)}
                placeholder="Page ID"
                className="mt-1 w-full min-h-[40px] rounded-lg border border-[#7A7499] px-3 font-mono text-xs"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#16132B]">
                Linked Instagram Professional Account ID
              </label>
              <input
                type="text"
                value={curIgId}
                onChange={(e) => setInstagramAccountId(e.target.value)}
                placeholder="Instagram Business ID"
                className="mt-1 w-full min-h-[40px] rounded-lg border border-[#7A7499] px-3 font-mono text-xs"
              />
            </div>
          </div>

          <div className="space-y-2 rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] p-3.5 text-xs">
            <label className="flex cursor-pointer items-center justify-between gap-3">
              <span className="font-semibold text-[#16132B]">
                Enable Business Messaging Conversions API dispatch
              </span>
              <input
                type="checkbox"
                checked={curEnabled}
                onChange={(e) => setEnabled(e.target.checked)}
                className="h-4 w-4 accent-[#6039F5]"
              />
            </label>
            <label className="flex cursor-pointer items-center justify-between gap-3">
              <span className="font-semibold text-[#16132B]">
                Confirm lawful customer consent &amp; privacy notice basis (required by Meta)
              </span>
              <input
                type="checkbox"
                checked={curConsent}
                onChange={(e) => setLawfulConsent(e.target.checked)}
                className="h-4 w-4 accent-[#6039F5]"
              />
            </label>
            <label className="flex cursor-pointer items-center justify-between gap-3">
              <span className="text-[#28234A]">
                Send events with Meta Events Manager Test Mode flag
              </span>
              <input
                type="checkbox"
                checked={curTestMode}
                onChange={(e) => setTestMode(e.target.checked)}
                className="h-4 w-4 accent-[#6039F5]"
              />
            </label>
          </div>

          <div className="flex items-center justify-between gap-3">
            <span className="text-[11px] text-[#524E6E]">
              {convData?.outbox.length
                ? `${convData.outbox.length} conversion event${
                    convData.outbox.length === 1 ? "" : "s"
                  } logged in outbox`
                : "No conversion events logged yet"}
            </span>
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSave()}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-[#6039F5] px-4 text-xs font-semibold text-white hover:bg-[#4C26DC] disabled:opacity-60"
            >
              <ShieldCheck size={14} />
              <span>{saving ? "Saving…" : "Save Events Config"}</span>
            </button>
          </div>

          {convData && convData.outbox.length > 0 && (
            <div className="overflow-x-auto rounded-lg border border-[#E5E2F5]">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-[#E5E2F5] bg-[#F7F6FC] text-[11px] font-semibold text-[#524E6E]">
                    <th className="px-3 py-2">Event</th>
                    <th className="px-3 py-2">Order / ID</th>
                    <th className="px-3 py-2">Value</th>
                    <th className="px-3 py-2">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F2EEFE] tabular-nums">
                  {convData.outbox.slice(0, 5).map((ev) => (
                    <tr key={ev.id}>
                      <td className="px-3 py-2 font-semibold text-[#16132B]">{ev.eventName}</td>
                      <td className="px-3 py-2 font-mono text-[11px] text-[#524E6E]">
                        {ev.orderNumber ? `#${ev.orderNumber}` : ev.eventId}
                      </td>
                      <td className="px-3 py-2 font-mono">
                        {ev.valueNgn ? `₦${ev.valueNgn.toLocaleString()}` : "—"}
                      </td>
                      <td className="px-3 py-2">
                        <span
                          className={`font-semibold ${
                            ev.status === "accepted"
                              ? "text-[#065F46]"
                              : ev.status === "failed" || ev.status === "not_eligible"
                                ? "text-[#B42318]"
                                : "text-[#4C26DC]"
                          }`}
                        >
                          {ev.status}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
}
