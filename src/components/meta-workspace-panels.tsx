import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  AlertTriangle,
  Building2,
  CheckCircle2,
  Clock,
  ExternalLink,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Unlink,
  Wrench,
  X,
  XCircle,
} from "lucide-react";
import {
  cancelMetaDiscoverySessionClient,
  completeWhatsAppEmbeddedSignupClient,
  confirmSelectedMetaAssetsClient,
  disconnectMetaAssetClient,
  dispatchIgConversionClient,
  fetchIgConversionsWorkspace,
  fetchMetaOverview,
  fetchMetaWebhookHealth,
  fetchPendingMetaDiscoverySession,
  fetchWhatsAppEmbeddedSignupConfig,
  reconcileMetaWebhooks,
  repairMetaSubscriptions,
  saveIgConversionsConfigClient,
} from "@/lib/meta-sync";
import type { MetaAssetRecord, MetaDiscoverySessionAsset } from "@/lib/meta-capabilities";

/* -------------------------------------------------------------------------- */
/* 1. Business & Asset Picker Modal (M01 / P03)                               */
/* -------------------------------------------------------------------------- */
export function MetaAssetPickerModal({
  open,
  sessionId,
  onClose,
  onConfirmed,
  onToast,
}: {
  open: boolean;
  sessionId?: string | null;
  onClose: () => void;
  onConfirmed: () => Promise<void>;
  onToast: (msg: string) => void;
}) {
  const qc = useQueryClient();
  const { data: overview, isLoading: loadingOverview } = useQuery({
    queryKey: ["metaOverview"],
    queryFn: fetchMetaOverview,
    enabled: open,
  });
  const { data: sessionResp, isLoading: loadingSession } = useQuery({
    queryKey: ["metaDiscoverySession", sessionId || "latest"],
    queryFn: () => fetchPendingMetaDiscoverySession(sessionId || undefined),
    enabled: open,
  });

  const [selectedIds, setSelectedIds] = useState<string[] | null>(null);
  const [subscribeWebhooks, setSubscribeWebhooks] = useState(true);
  const [saving, setSaving] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setSelectedIds(null);
      setErrorBanner(null);
    }
  }, [open, sessionId]);

  if (!open) return null;

  const isLoading = loadingOverview || loadingSession;
  const activeSession =
    sessionResp?.ok && sessionResp.data?.session?.status === "pending"
      ? sessionResp.data.session
      : overview?.pendingDiscoverySession?.status === "pending"
        ? overview.pendingDiscoverySession
        : null;
  const sessionExpiredError =
    sessionResp && !sessionResp.ok && sessionResp.status === 410
      ? sessionResp.error || "This discovery session expired. Please reconnect Meta."
      : null;

  const displayAssets: Array<MetaAssetRecord | MetaDiscoverySessionAsset> = activeSession
    ? activeSession.assets
    : (overview?.assets ?? []);

  // When a pending multi-asset discovery session is active, never pre-select first asset silently!
  const defaultSelected = activeSession
    ? []
    : (overview?.assets ?? []).filter((a) => a.selected).map((a) => a.assetId);
  const activeSelectedIds = selectedIds ?? defaultSelected;

  function toggleAsset(assetId: string) {
    setErrorBanner(null);
    const base = activeSelectedIds;
    if (base.includes(assetId)) {
      setSelectedIds(base.filter((id) => id !== assetId));
    } else {
      setSelectedIds([...base, assetId]);
    }
  }

  async function handleCancel() {
    if (activeSession) {
      setCancelling(true);
      try {
        await cancelMetaDiscoverySessionClient(activeSession.id);
        await qc.invalidateQueries({ queryKey: ["metaOverview"] });
        await qc.invalidateQueries({ queryKey: ["metaDiscoverySession"] });
        onToast("Asset selection cancelled. Your existing connections were left untouched.");
      } finally {
        setCancelling(false);
      }
    }
    onClose();
  }

  async function handleConfirm() {
    if (activeSelectedIds.length === 0) {
      setErrorBanner("Select at least one authorized Meta asset to connect.");
      return;
    }
    setSaving(true);
    setErrorBanner(null);
    try {
      const res = await confirmSelectedMetaAssetsClient(
        activeSelectedIds,
        subscribeWebhooks,
        activeSession?.id,
      );
      if (!res.ok) {
        const msg = res.error || "Could not confirm Meta assets.";
        setErrorBanner(msg);
        onToast(msg);
        return;
      }
      await qc.invalidateQueries({ queryKey: ["metaOverview"] });
      await qc.invalidateQueries({ queryKey: ["metaDiscoverySession"] });
      await onConfirmed();
      const warnings = (res.data?.healthProof ?? []).filter(
        (h) =>
          (subscribeWebhooks && !h.subscribed) ||
          h.declinedScopes.length > 0 ||
          h.missingTasks.length > 0,
      );
      onToast(
        warnings.length > 0
          ? `Confirmed ${activeSelectedIds.length} asset${activeSelectedIds.length === 1 ? "" : "s"} with ${warnings.length} health warning${warnings.length === 1 ? "" : "s"}—check Settings permissions.`
          : `Confirmed ${activeSelectedIds.length} Meta asset${activeSelectedIds.length === 1 ? "" : "s"}${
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

  const expiresLabel = activeSession
    ? new Date(activeSession.expiresAt).toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
      })
    : null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#16132B]/50 p-4 backdrop-blur-[2px]"
      onClick={() => void handleCancel()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Business and Meta Asset Picker"
        onClick={(e) => e.stopPropagation()}
        className="max-h-[90vh] w-full max-w-[660px] overflow-y-auto rounded-2xl border border-[#E5E2F5] bg-white p-6 shadow-xl"
      >
        <div className="flex items-start justify-between gap-4 border-b border-[#F2EEFE] pb-4">
          <div>
            <h3 className="text-lg font-bold text-[#16132B]">Business &amp; Meta Asset Picker</h3>
            <p className="mt-1 text-xs text-[#524E6E]">
              Explicitly choose which Facebook Pages, Instagram accounts, WhatsApp Business numbers,
              and Ad Accounts this Selliboo store controls. Unselected assets stay isolated, and
              cancelling keeps your previous connection unchanged.
            </p>
          </div>
          <button
            type="button"
            aria-label="Close modal"
            onClick={() => void handleCancel()}
            className="flex h-8 w-8 items-center justify-center rounded-lg border border-[#E5E2F5] text-[#524E6E] hover:bg-[#F7F6FC]"
          >
            <X size={16} />
          </button>
        </div>

        <div className="mt-4 space-y-3">
          {activeSession && (
            <div className="rounded-xl border border-[#D8CEFD] bg-[#F6F3FF] p-3 text-xs text-[#2B1F5C]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 font-semibold">
                  <ShieldCheck size={14} className="text-[#6039F5]" />
                  <span>
                    Pending Meta Login for Business session ({activeSession.assets.length}{" "}
                    discovered)
                  </span>
                </span>
                {expiresLabel && (
                  <span className="inline-flex items-center gap-1 font-mono text-[11px] text-[#524E6E]">
                    <Clock size={12} />
                    Expires {expiresLabel}
                  </span>
                )}
              </div>
              <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[#524E6E]">
                {activeSession.configId && (
                  <span>
                    Config:{" "}
                    <strong className="font-mono text-[#16132B]">{activeSession.configId}</strong>
                  </span>
                )}
                <span>
                  Token mode:{" "}
                  <strong className="text-[#16132B]">
                    {activeSession.tokenType === "system_user_token"
                      ? "System User (SUAT)"
                      : "User OAuth"}
                  </strong>
                </span>
                {activeSession.businesses.length > 0 && (
                  <span>
                    Businesses:{" "}
                    <strong className="text-[#16132B]">
                      {activeSession.businesses.map((b) => b.name).join(", ")}
                    </strong>
                  </span>
                )}
              </div>
              {activeSession.declinedScopes.length > 0 && (
                <p className="mt-1.5 flex items-center gap-1 text-[11px] font-medium text-[#92400E]">
                  <AlertTriangle size={12} />
                  Declined permissions: {activeSession.declinedScopes.join(", ")}
                </p>
              )}
            </div>
          )}

          {(sessionExpiredError || errorBanner) && (
            <div className="flex items-start gap-2 rounded-xl border border-[#FECACA] bg-[#FEF2F2] p-3 text-xs text-[#991B1B]">
              <XCircle size={15} className="mt-0.5 shrink-0" />
              <span>{errorBanner || sessionExpiredError}</span>
            </div>
          )}

          {isLoading ? (
            <div className="flex items-center gap-2 py-8 text-sm text-[#524E6E]">
              <Loader2 size={16} className="animate-spin text-[#6039F5]" />
              <span>Loading discovered Meta assets…</span>
            </div>
          ) : displayAssets.length === 0 ? (
            <div className="rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] p-4 text-xs text-[#524E6E]">
              No Meta assets have been discovered yet. Click <strong>1-Click Meta Connect</strong>{" "}
              first or connect a Page / Instagram / WhatsApp channel to populate this asset picker.
            </div>
          ) : (
            <div className="divide-y divide-[#F2EEFE] rounded-xl border border-[#E5E2F5]">
              {displayAssets.map((asset) => {
                const checked = activeSelectedIds.includes(asset.assetId);
                const missingTasks = asset.missingTasks ?? [];
                const stateLabel =
                  "state" in asset ? asset.state.replace(/_/g, " ") : "awaiting confirmation";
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
                        {asset.isAssignedOnly && (
                          <span className="rounded bg-[#E0F2FE] px-1.5 py-0.5 text-[10px] font-semibold text-[#075985]">
                            Assigned IG (No Page required)
                          </span>
                        )}
                        <span className="font-mono text-[11px] text-[#524E6E]">
                          {asset.assetId}
                        </span>
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[#524E6E]">
                        {(asset.businessName || asset.parentBusinessId) && (
                          <span className="inline-flex items-center gap-1">
                            <Building2 size={11} />
                            <strong className="text-[#16132B]">
                              {asset.businessName || asset.parentBusinessId}
                            </strong>
                          </span>
                        )}
                        {asset.linkedPageName && (
                          <span>
                            Page: <strong className="text-[#16132B]">{asset.linkedPageName}</strong>
                          </span>
                        )}
                        {asset.wabaId && <span className="font-mono">WABA: {asset.wabaId}</span>}
                        {asset.verifiedName && (
                          <span>
                            Verified:{" "}
                            <strong className="text-[#16132B]">{asset.verifiedName}</strong>
                          </span>
                        )}
                        {asset.handle && <span className="font-mono">{asset.handle}</span>}
                        <span>
                          Status: <strong className="text-[#16132B]">{stateLabel}</strong>
                        </span>
                      </div>
                      {asset.tasks.length > 0 && (
                        <p className="mt-1 text-[11px] text-[#6B6686]">
                          Tasks: {asset.tasks.join(", ")}
                        </p>
                      )}
                      {missingTasks.length > 0 && (
                        <p className="mt-1 inline-flex items-center gap-1 text-[11px] font-medium text-[#92400E]">
                          <AlertTriangle size={11} />
                          Missing Page tasks: {missingTasks.join(", ")}
                        </p>
                      )}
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
            disabled={cancelling || saving}
            onClick={() => void handleCancel()}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#C6C0DE] bg-white px-4 text-sm font-semibold text-[#16132B] disabled:opacity-60"
          >
            {cancelling && <Loader2 size={14} className="animate-spin" />}
            <span>{activeSession ? "Cancel & Keep Existing" : "Cancel"}</span>
          </button>
          <button
            type="button"
            disabled={
              saving || cancelling || displayAssets.length === 0 || activeSelectedIds.length === 0
            }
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
/* 2. WhatsApp Embedded Signup & Coexistence Modal (M01 / P03)                */
/* -------------------------------------------------------------------------- */
export function WhatsAppEmbeddedSignupModal({
  open,
  onClose,
  onCompleted,
  onLaunchEmbeddedOAuth,
  onToast,
}: {
  open: boolean;
  onClose: () => void;
  onCompleted: () => Promise<void>;
  onLaunchEmbeddedOAuth?: () => void;
  onToast: (msg: string) => void;
}) {
  const qc = useQueryClient();
  const { data: signupConfig } = useQuery({
    queryKey: ["waEmbeddedSignupConfig"],
    queryFn: fetchWhatsAppEmbeddedSignupConfig,
    enabled: open,
  });

  const [wabaId, setWabaId] = useState("");
  const [wabaName, setWabaName] = useState("");
  const [phoneNumberId, setPhoneNumberId] = useState("");
  const [displayPhone, setDisplayPhone] = useState("");
  const [verifiedName, setVerifiedName] = useState("");
  const [businessId, setBusinessId] = useState("");
  const [authCode, setAuthCode] = useState("");
  const [registerPin, setRegisterPin] = useState("");
  const [coexistenceMode, setCoexistenceMode] = useState(true);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (signupConfig && !signupConfig.coexistenceEligible) {
      setCoexistenceMode(false);
    }
  }, [signupConfig]);

  if (!open) return null;

  async function handleSubmit() {
    setErrorMsg(null);
    if (!wabaId.trim() || !phoneNumberId.trim()) {
      const msg = "Enter both your WhatsApp Business Account ID (WABA ID) and Phone Number ID.";
      setErrorMsg(msg);
      onToast(msg);
      return;
    }
    if (registerPin.trim() && !/^\d{6}$/.test(registerPin.trim())) {
      const msg = "Cloud API registration PIN must be exactly 6 digits.";
      setErrorMsg(msg);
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
        ...(signupConfig?.configId ? { configId: signupConfig.configId } : {}),
        ...(authCode.trim() ? { code: authCode.trim() } : {}),
        ...(registerPin.trim() && !coexistenceMode ? { registerPin: registerPin.trim() } : {}),
        coexistenceMode,
      });
      if (!res.ok) {
        const msg = res.error || "Could not complete WhatsApp Embedded Signup.";
        setErrorMsg(msg);
        onToast(msg);
        return;
      }
      await qc.invalidateQueries({ queryKey: ["metaOverview"] });
      await onCompleted();
      const proof = res.data?.healthProof;
      if (proof?.status === "healthy") {
        onToast(
          coexistenceMode
            ? "WhatsApp Embedded Signup verified in Coexistence mode (mobile app + Cloud API synced)."
            : "WhatsApp Cloud API WABA verified and webhook subscription active.",
        );
      } else {
        onToast(
          `WhatsApp WABA saved with warning: ${proof?.phoneError || proof?.subscriptionError || "complete token verification in Settings."}`,
        );
      }
      setAuthCode("");
      setRegisterPin("");
      onClose();
    } finally {
      setSaving(false);
    }
  }

  const coexistenceAllowed = signupConfig ? signupConfig.coexistenceEligible : true;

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
        className="max-h-[90vh] w-full max-w-[560px] overflow-y-auto rounded-2xl border border-[#E5E2F5] bg-white p-6 shadow-xl"
      >
        <div className="flex items-start justify-between gap-4 border-b border-[#F2EEFE] pb-3.5">
          <div>
            <h3 className="text-lg font-bold text-[#16132B]">
              WhatsApp Embedded Signup &amp; Coexistence
            </h3>
            <p className="mt-1 text-xs text-[#524E6E]">
              Onboard a WhatsApp Business Account (WABA) and Phone Number ID via Meta Embedded
              Signup, verify phone status, subscribe WABA webhooks, and optionally keep the mobile
              app active.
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
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] px-3.5 py-2.5 text-xs">
            <div>
              <p className="font-semibold text-[#16132B]">
                {signupConfig?.hasEmbeddedConfigId
                  ? `Embedded Signup Ready (${signupConfig.envVarUsed || "META_WHATSAPP_CONFIG_ID"})`
                  : "Embedded Signup Config ID not set"}
              </p>
              <p className="text-[11px] text-[#524E6E]">
                {signupConfig?.hasEmbeddedConfigId
                  ? `Config ID: ${signupConfig.configId} · API ${signupConfig.apiVersion}`
                  : "Set META_WHATSAPP_CONFIG_ID on the server or finish onboarding with your WABA & Phone Number IDs below."}
              </p>
            </div>
            {onLaunchEmbeddedOAuth && signupConfig?.configured && (
              <button
                type="button"
                onClick={onLaunchEmbeddedOAuth}
                className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-[#C6C0DE] bg-white px-3 text-xs font-semibold text-[#16132B] hover:bg-[#FAF9FE]"
              >
                <ExternalLink size={12} />
                <span>Launch Meta Signup</span>
              </button>
            )}
          </div>

          {errorMsg && (
            <div className="flex items-start gap-2 rounded-xl border border-[#FECACA] bg-[#FEF2F2] p-3 text-xs text-[#991B1B]">
              <XCircle size={15} className="mt-0.5 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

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
            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-[#16132B]">
                Embedded Signup Auth Code (optional — exchanged server-side)
              </label>
              <input
                type="password"
                value={authCode}
                onChange={(e) => setAuthCode(e.target.value)}
                autoComplete="off"
                placeholder="Paste one-time Embedded Signup code if returned by Meta popup"
                className="mt-1 w-full min-h-[40px] rounded-lg border border-[#7A7499] px-3 font-mono text-xs"
              />
            </div>
          </div>

          <label
            className={`flex items-start gap-3 rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] p-3.5 text-xs ${
              coexistenceAllowed ? "cursor-pointer" : "cursor-not-allowed opacity-60"
            }`}
          >
            <input
              type="checkbox"
              disabled={!coexistenceAllowed}
              checked={coexistenceMode}
              onChange={(e) => setCoexistenceMode(e.target.checked)}
              className="mt-0.5 h-4 w-4 accent-[#6039F5]"
            />
            <div>
              <p className="font-semibold text-[#16132B]">
                Enable WhatsApp Business App Coexistence mode
              </p>
              <p className="mt-0.5 text-[#524E6E]">
                {coexistenceAllowed
                  ? "Keeps your existing WhatsApp Business mobile app working alongside Selliboo Cloud API with echo/history sync enabled."
                  : "Coexistence mode is disabled by your server configuration. Complete standard Cloud API registration instead."}
              </p>
            </div>
          </label>

          {!coexistenceMode && (
            <div>
              <label className="block text-xs font-semibold text-[#16132B]">
                Cloud API 6-Digit Registration PIN (optional)
              </label>
              <input
                type="password"
                inputMode="numeric"
                maxLength={6}
                autoComplete="off"
                value={registerPin}
                onChange={(e) => setRegisterPin(e.target.value.replace(/\D/g, "").slice(0, 6))}
                placeholder="6-digit two-step verification PIN"
                className="mt-1 w-full min-h-[40px] rounded-lg border border-[#7A7499] px-3 font-mono text-xs"
              />
            </div>
          )}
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
  onChanged,
  onToast,
}: {
  open: boolean;
  onClose: () => void;
  onChanged?: () => void | Promise<void>;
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
  const { data: webhookHealth, refetch: refetchWebhookHealth } = useQuery({
    queryKey: ["metaWebhookHealth"],
    queryFn: fetchMetaWebhookHealth,
    enabled: open,
  });
  const [repairing, setRepairing] = useState(false);
  const [checkingDrift, setCheckingDrift] = useState(false);
  const [busyAssetId, setBusyAssetId] = useState<string | null>(null);
  const [confirmDisconnectId, setConfirmDisconnectId] = useState<string | null>(null);

  if (!open) return null;

  async function refreshAll() {
    await Promise.all([
      qc.invalidateQueries({ queryKey: ["metaOverview"] }),
      qc.invalidateQueries({ queryKey: ["metaWebhookHealth"] }),
      refetch(),
      refetchWebhookHealth(),
    ]);
    if (onChanged) await onChanged();
  }

  async function handleRepair(assetId?: string) {
    if (assetId) setBusyAssetId(assetId);
    else setRepairing(true);
    try {
      const res = await repairMetaSubscriptions(assetId ? [assetId] : undefined);
      if (!res.ok) {
        onToast(res.error || "Could not repair webhook subscriptions.");
        return;
      }
      await refreshAll();
      const entries = Object.values(res.data?.results ?? {});
      const failedCount = entries.filter((r) => !r.ok).length;
      if (failedCount > 0) {
        onToast(
          `Webhook repair finished with ${failedCount} asset(s) still needing attention. Check guidance below.`,
        );
      } else {
        onToast("Meta webhook subscriptions verified & repaired.");
      }
    } finally {
      setRepairing(false);
      setBusyAssetId(null);
    }
  }

  async function handleCheckDrift(assetId?: string) {
    if (assetId) setBusyAssetId(assetId);
    else setCheckingDrift(true);
    try {
      const res = await reconcileMetaWebhooks({
        readbackOnly: true,
        ...(assetId ? { assetIds: [assetId] } : {}),
      });
      if (!res.ok) {
        onToast(res.error || "Could not read back Meta webhook subscriptions.");
        return;
      }
      await refreshAll();
      const entries = Object.values(res.data?.results ?? {});
      const driftedCount = entries.filter((r) => r.drifted || !r.ok).length;
      onToast(
        driftedCount > 0
          ? `Readback complete: ${driftedCount} subscription(s) show drift or errors.`
          : "Readback complete: all subscriptions match desired fields.",
      );
    } finally {
      setCheckingDrift(false);
      setBusyAssetId(null);
    }
  }

  async function handleDisconnectAsset(
    assetType: "facebook_page" | "instagram_account" | "whatsapp_waba",
    assetId: string,
  ) {
    setBusyAssetId(assetId);
    try {
      const res = await disconnectMetaAssetClient({ assetType, assetId });
      if (!res.ok) {
        onToast(res.error || "Could not disconnect asset.");
        return;
      }
      setConfirmDisconnectId(null);
      await refreshAll();
      if (res.data?.unsubscribe.preservedForOtherTenant) {
        onToast(
          "Asset disconnected from this store. Shared app webhook was preserved for another active workspace.",
        );
      } else if (res.data?.unsubscribe.unsubscribedRemotely) {
        onToast("Asset disconnected and Selliboo webhook subscription removed.");
      } else {
        onToast("Asset disconnected locally. Remote app subscriptions for other apps stay intact.");
      }
    } finally {
      setBusyAssetId(null);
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

              {/* App-Level Webhook Callback Readiness (P04) */}
              {(webhookHealth?.callbacks ?? overview.webhookCallbacks)?.length ? (
                <div className="rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] p-4 space-y-2.5">
                  <span className="text-xs font-bold uppercase tracking-wider text-[#524E6E]">
                    App-Level Webhook Callbacks
                  </span>
                  <div className="space-y-2 text-xs">
                    {(webhookHealth?.callbacks ?? overview.webhookCallbacks ?? []).map((cb) => (
                      <div
                        key={cb.providerKey}
                        className="flex flex-col gap-0.5 rounded-lg border border-[#E5E2F5] bg-white p-2.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-[#16132B]">{cb.label}</span>
                          <span
                            className={`inline-flex items-center gap-1 text-[11px] font-semibold ${
                              cb.ready ? "text-[#065F46]" : "text-[#8A5300]"
                            }`}
                          >
                            {cb.ready ? <CheckCircle2 size={12} /> : <AlertTriangle size={12} />}
                            <span>
                              {cb.ready
                                ? "Verified"
                                : cb.verifyTokenConfigured
                                  ? "Missing HMAC secret"
                                  : "Missing verify token"}
                            </span>
                          </span>
                        </div>
                        <p className="font-mono text-[11px] text-[#524E6E] break-all">
                          {cb.callbackPath}
                        </p>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}

              {/* Operational Webhook Alerts */}
              {(webhookHealth?.alerts ?? overview.webhookAlerts)?.length ? (
                <div className="rounded-xl border border-[#FECDCA] bg-[#FEF3F2] p-3.5 space-y-1.5 text-xs">
                  <p className="flex items-center gap-1.5 font-bold text-[#B42318]">
                    <AlertTriangle size={14} />
                    <span>
                      Operational Webhook Alerts (
                      {(webhookHealth?.alerts ?? overview.webhookAlerts ?? []).length})
                    </span>
                  </p>
                  {(webhookHealth?.alerts ?? overview.webhookAlerts ?? []).map((al) => (
                    <p key={al.id} className="text-[#7A271A] break-words">
                      <span className="font-mono font-semibold">[{al.code}]</span> {al.message}
                    </p>
                  ))}
                </div>
              ) : null}

              {/* Webhook Subscriptions (P04 Lifecycle, Readback & Drift) */}
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-[#524E6E]">
                    Asset Webhook Subscriptions (
                    {(webhookHealth?.subscriptions ?? overview.subscriptions).length})
                  </h4>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={checkingDrift || repairing}
                      onClick={() => void handleCheckDrift()}
                      className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-[#C6C0DE] bg-white px-2.5 text-xs font-semibold text-[#16132B] hover:bg-[#F7F6FC] disabled:opacity-60"
                    >
                      <RefreshCw size={12} className={checkingDrift ? "animate-spin" : ""} />
                      <span>{checkingDrift ? "Checking…" : "Check Drift"}</span>
                    </button>
                    <button
                      type="button"
                      disabled={repairing || checkingDrift}
                      onClick={() => void handleRepair()}
                      className="inline-flex min-h-[32px] items-center gap-1 rounded-lg bg-[#6039F5] px-2.5 text-xs font-semibold text-white hover:bg-[#4C26DC] disabled:opacity-60"
                    >
                      <Wrench size={12} className={repairing ? "animate-spin" : ""} />
                      <span>{repairing ? "Repairing…" : "Repair All"}</span>
                    </button>
                  </div>
                </div>
                {(webhookHealth?.subscriptions ?? overview.subscriptions).length === 0 ? (
                  <p className="rounded-lg border border-[#E5E2F5] p-3 text-xs text-[#524E6E]">
                    No active Meta webhook subscriptions yet. Connect a Page, Instagram account, or
                    WhatsApp Business Account to subscribe automatically.
                  </p>
                ) : (
                  <div className="space-y-2.5">
                    {(webhookHealth?.subscriptions ?? overview.subscriptions).map((sub) => {
                      const status =
                        sub.status ??
                        (sub.healthy ? (sub.drifted ? "degraded" : "subscribed") : "failed");
                      const statusColor =
                        status === "subscribed"
                          ? "text-[#065F46]"
                          : status === "degraded" || status === "pending"
                            ? "text-[#8A5300]"
                            : status === "unsubscribed"
                              ? "text-[#524E6E]"
                              : "text-[#B42318]";
                      const isRowBusy = busyAssetId === sub.assetId;
                      const desired = sub.desiredFields ?? sub.subscribedFields;
                      const actual = sub.actualFields ?? (sub.healthy ? sub.subscribedFields : []);
                      const missing = sub.missingFields ?? [];
                      const lastEvent = sub.lastEventAt ?? sub.lastWebhookAt;
                      const isDisconnectable =
                        (sub.assetType === "facebook_page" ||
                          sub.assetType === "instagram_account" ||
                          sub.assetType === "whatsapp_waba") &&
                        status !== "unsubscribed";

                      return (
                        <div
                          key={sub.id}
                          className="rounded-xl border border-[#E5E2F5] bg-white p-3.5 text-xs space-y-2"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <p className="font-semibold text-[#16132B] truncate">
                                {"assetName" in sub && sub.assetName
                                  ? String(sub.assetName)
                                  : `${sub.assetType}:${sub.assetId}`}
                              </p>
                              <p className="font-mono text-[11px] text-[#524E6E] break-all">
                                {sub.providerKey ?? sub.assetType} · target{" "}
                                {sub.targetId ?? sub.assetId}
                                {sub.subscriptionScope ? ` · scope: ${sub.subscriptionScope}` : ""}
                              </p>
                            </div>
                            <span
                              className={`inline-flex shrink-0 items-center gap-1 font-semibold capitalize ${statusColor}`}
                            >
                              {status === "subscribed" ? (
                                <CheckCircle2 size={12} />
                              ) : status === "degraded" || status === "pending" ? (
                                <AlertTriangle size={12} />
                              ) : (
                                <XCircle size={12} />
                              )}
                              <span>{status}</span>
                            </span>
                          </div>

                          <div className="grid grid-cols-1 gap-1 rounded-lg bg-[#F7F6FC] p-2.5 text-[11px] text-[#524E6E]">
                            <p>
                              <strong className="text-[#16132B]">Desired fields:</strong>{" "}
                              {desired.length > 0 ? desired.join(", ") : "—"}
                            </p>
                            <p>
                              <strong className="text-[#16132B]">Actual fields:</strong>{" "}
                              {actual.length > 0 ? actual.join(", ") : "None confirmed"}
                            </p>
                            {missing.length > 0 && (
                              <p className="font-semibold text-[#8A5300]">
                                Missing (drift): {missing.join(", ")}
                              </p>
                            )}
                            {sub.otherAppsCount !== undefined && sub.otherAppsCount > 0 && (
                              <p>
                                {sub.otherAppsCount} unrelated app subscription
                                {sub.otherAppsCount === 1 ? "" : "s"} preserved on this asset.
                              </p>
                            )}
                          </div>

                          <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-[#524E6E] tabular-nums">
                            <span className="inline-flex items-center gap-1">
                              <Clock size={11} />
                              Last verified:{" "}
                              {sub.lastVerifiedAt
                                ? new Date(sub.lastVerifiedAt).toLocaleString()
                                : new Date(sub.updatedAt).toLocaleString()}
                            </span>
                            <span>
                              Last event:{" "}
                              {lastEvent
                                ? `${new Date(lastEvent).toLocaleString()}${sub.eventCount ? ` (${sub.eventCount})` : ""}`
                                : "Awaiting first event"}
                            </span>
                          </div>

                          {sub.nextRetryAt && !sub.healthy && (
                            <p className="text-[11px] text-[#8A5300] tabular-nums">
                              Backoff retry after {new Date(sub.nextRetryAt).toLocaleTimeString()} (
                              {sub.consecutiveFailures ?? 1}/{sub.failureBudget ?? 5} failures)
                            </p>
                          )}
                          {sub.retryBudgetExhausted && (
                            <p className="text-[11px] font-semibold text-[#B42318]">
                              Automatic retry budget exhausted — use Repair to retry manually.
                            </p>
                          )}
                          {sub.lastError && (
                            <p className="rounded-lg bg-[#FEF3F2] px-2.5 py-1.5 text-[11px] text-[#B42318] break-words">
                              {sub.lastError}
                            </p>
                          )}
                          {sub.reconnectGuidance && status !== "subscribed" && (
                            <p className="text-[11px] text-[#524E6E]">{sub.reconnectGuidance}</p>
                          )}

                          {status !== "unsubscribed" && (
                            <div className="flex flex-wrap items-center justify-end gap-1.5 pt-1">
                              <button
                                type="button"
                                disabled={isRowBusy || repairing || checkingDrift}
                                onClick={() => void handleCheckDrift(sub.assetId)}
                                className="inline-flex min-h-[28px] items-center gap-1 rounded-md border border-[#C6C0DE] bg-white px-2 text-[11px] font-semibold text-[#16132B] hover:bg-[#F7F6FC] disabled:opacity-60"
                              >
                                <RefreshCw size={11} className={isRowBusy ? "animate-spin" : ""} />
                                <span>Verify</span>
                              </button>
                              <button
                                type="button"
                                disabled={isRowBusy || repairing || checkingDrift}
                                onClick={() => void handleRepair(sub.assetId)}
                                className="inline-flex min-h-[28px] items-center gap-1 rounded-md border border-[#6039F5] bg-[#F7F6FC] px-2 text-[11px] font-semibold text-[#4C26DC] hover:bg-[#EFEBFD] disabled:opacity-60"
                              >
                                <Wrench size={11} />
                                <span>Repair</span>
                              </button>
                              {isDisconnectable &&
                                (confirmDisconnectId === sub.assetId ? (
                                  <button
                                    type="button"
                                    disabled={isRowBusy}
                                    onClick={() =>
                                      void handleDisconnectAsset(
                                        sub.assetType as
                                          "facebook_page" | "instagram_account" | "whatsapp_waba",
                                        sub.assetId,
                                      )
                                    }
                                    className="inline-flex min-h-[28px] items-center gap-1 rounded-md bg-[#B42318] px-2 text-[11px] font-semibold text-white hover:bg-[#912018] disabled:opacity-60"
                                  >
                                    <span>Confirm Disconnect</span>
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    disabled={isRowBusy}
                                    onClick={() => setConfirmDisconnectId(sub.assetId)}
                                    className="inline-flex min-h-[28px] items-center gap-1 rounded-md border border-[#FECDCA] bg-white px-2 text-[11px] font-semibold text-[#B42318] hover:bg-[#FEF3F2] disabled:opacity-60"
                                  >
                                    <Unlink size={11} />
                                    <span>Disconnect</span>
                                  </button>
                                ))}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-[#E5E2F5] px-5 py-3.5">
          <button
            type="button"
            onClick={() => void refreshAll()}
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
