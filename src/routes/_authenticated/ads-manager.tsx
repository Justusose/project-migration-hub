import { useCallback, useEffect, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import {
  AlertTriangle,
  CheckCircle2,
  CreditCard,
  ExternalLink,
  Filter,
  Link2,
  Loader2,
  Megaphone,
  PauseCircle,
  PlayCircle,
  Plus,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Star,
  Trash2,
  Users,
  Wallet,
} from "lucide-react";
import { AppShell } from "@/components/app-shell";
import { startMetaOAuth } from "@/lib/storefront-sync";
import {
  createPausedAdCampaignClient,
  disconnectMetaAdAccountClient,
  fetchMetaAdsWorkspace,
  fetchPartnershipsClient,
  mutateAdEntityClient,
  requestPartnershipGrantClient,
  setDefaultMetaAdAccountClient,
  syncMetaAdAccountsClient,
  updatePartnershipGrantStatusClient,
} from "@/lib/meta-sync";
import {
  buildMetaAdsManagerUrl,
  buildMetaBillingHubUrl,
  checkAdAccountBillingReadiness,
  computeAdAccountBillingSummary,
  describeMetaAdAccountStatus,
  formatAdCurrencyMinor,
  type BrandedContentGrantRecord,
  type MetaAdAccountRecord,
  type MetaAdAuditAction,
  type MetaAdEntity,
  type MetaAdSetEntity,
  type MetaCampaignEntity,
  type MetaRateLimitSnapshot,
} from "@/lib/meta-capabilities";

export const Route = createFileRoute("/_authenticated/ads-manager")({
  head: () => ({
    meta: [
      { title: "Ads Manager · selliboo" },
      {
        name: "description",
        content:
          "Manage Meta ad accounts and direct Meta billing, create PAUSED campaigns with spend safeguards, and run Creator Partnership ads.",
      },
    ],
  }),
  component: AdsManagerPage,
});

interface SpendConfirmState {
  entityType: "campaign" | "adset" | "ad";
  entityId: string;
  entityName: string;
  adAccountId: string;
  currency: string;
  action: "activate" | "update_budget";
  dailyBudgetNaira: number;
}

function getAccountStatusStyle(tone: "active" | "warning" | "error"): string {
  if (tone === "active") {
    return "bg-[#ECFDF3] text-[#166534] border-[#BBF7D0]";
  }
  if (tone === "error") {
    return "bg-[#FEF3F2] text-[#B42318] border-[#FECDCA]";
  }
  return "bg-[#FFFBEB] text-[#92400E] border-[#FDE68A]";
}

function AdsManagerPage() {
  const [tab, setTab] = useState<"accounts" | "campaigns" | "partnerships" | "audit">("campaigns");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [syncingAccountId, setSyncingAccountId] = useState<string | null>(null);
  const [connectingAds, setConnectingAds] = useState(false);
  const [oauthFallbackUrl, setOauthFallbackUrl] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [errorBillingUrl, setErrorBillingUrl] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  const [adAccounts, setAdAccounts] = useState<MetaAdAccountRecord[]>([]);
  const [campaigns, setCampaigns] = useState<MetaCampaignEntity[]>([]);
  const [adSets, setAdSets] = useState<MetaAdSetEntity[]>([]);
  const [ads, setAds] = useState<MetaAdEntity[]>([]);
  const [audits, setAudits] = useState<MetaAdAuditAction[]>([]);
  const [rateLimit, setRateLimit] = useState<MetaRateLimitSnapshot | null>(null);
  const [marketingTier, setMarketingTier] = useState<"development" | "standard">("development");
  const [partnerships, setPartnerships] = useState<BrandedContentGrantRecord[]>([]);
  const [campaignAccountFilter, setCampaignAccountFilter] = useState<string>("");
  const [disconnectTarget, setDisconnectTarget] = useState<MetaAdAccountRecord | null>(null);

  // Paused-first campaign wizard
  const [showWizard, setShowWizard] = useState(false);
  const [wAdAccountId, setWAdAccountId] = useState("");
  const [wPageId, setWPageId] = useState("");
  const [wCampaignName, setWCampaignName] = useState("");
  const [wObjective, setWObjective] = useState<MetaCampaignEntity["objective"]>("OUTCOME_SALES");
  const [wDailyBudgetNaira, setWDailyBudgetNaira] = useState(5000);
  const [wAdSetName, setWAdSetName] = useState("Lagos & Abuja Buyers 21-45");
  const [wTargetingSummary, setWTargetingSummary] = useState(
    "Nigeria · Lagos, Abuja · Ages 21–45 · Engaged Shoppers",
  );
  const [wAdName, setWAdName] = useState("Primary Catalog Showcase");
  const [wHeadline, setWHeadline] = useState("Shop New Arrivals — Instant Paystack Checkout");
  const [wPrimaryText, setWPrimaryText] = useState(
    "Order directly from our verified Selliboo storefront with nationwide delivery.",
  );
  const [wDestinationUrl, setWDestinationUrl] = useState("https://selliboo.com.ng");
  const [wPartnershipId, setWPartnershipId] = useState("");

  // Spend confirmation modal
  const [spendConfirm, setSpendConfirm] = useState<SpendConfirmState | null>(null);
  const [budgetDraft, setBudgetDraft] = useState(5000);
  const [ackSpend, setAckSpend] = useState(false);

  // Creator partnership request form
  const [pCreatorHandle, setPCreatorHandle] = useState("");
  const [pContentId, setPContentId] = useState("");
  const [pPlatform, setPPlatform] = useState<"facebook" | "instagram">("facebook");
  const [pCaptionPreview, setPCaptionPreview] = useState("");
  const [pPermalink, setPPermalink] = useState("");

  function showToast(msg: string) {
    setToastMsg(msg);
    window.setTimeout(() => {
      setToastMsg((cur) => (cur === msg ? null : cur));
    }, 4500);
  }

  function clearError() {
    setErrorMsg(null);
    setErrorBillingUrl(null);
  }

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const [adsRes, partRes] = await Promise.all([
        fetchMetaAdsWorkspace(),
        fetchPartnershipsClient(),
      ]);
      if (adsRes.ok && adsRes.data) {
        setAdAccounts(adsRes.data.adAccounts);
        setCampaigns(adsRes.data.campaigns);
        setAdSets(adsRes.data.adSets);
        setAds(adsRes.data.ads);
        setAudits(adsRes.data.audits);
        setRateLimit(adsRes.data.rateLimit);
        setMarketingTier(adsRes.data.marketingTier);
        const defaultAccount =
          adsRes.data.adAccounts.find((a) => a.selected) ?? adsRes.data.adAccounts[0];
        if (defaultAccount) {
          setWAdAccountId((prev) => {
            if (prev && adsRes.data!.adAccounts.some((a) => a.adAccountId === prev)) {
              return prev;
            }
            return defaultAccount.adAccountId;
          });
        } else {
          setWAdAccountId("");
        }
        const firstPage = adsRes.data.assets.find(
          (a) => a.assetType === "facebook_page" && a.selected,
        );
        if (firstPage) {
          setWPageId((prev) => prev || firstPage.assetId);
        }
      } else if (adsRes.error) {
        setErrorMsg(adsRes.error);
      }
      if (partRes.ok && partRes.data) {
        setPartnerships(partRes.data.grants);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (!event.data || typeof event.data !== "object") return;
      let allowed = event.origin === window.location.origin;
      if (!allowed) {
        try {
          const host = new URL(event.origin).hostname.toLowerCase();
          allowed =
            [
              "run.app",
              "vercel.app",
              "lovable.app",
              "lovableproject.com",
              "netlify.app",
              "selliboo.com.ng",
              "selliboo.ng",
              "selliboo.app",
              "selliboo.com",
            ].some((d) => host === d || host.endsWith(`.${d}`)) ||
            host === "localhost" ||
            host === "127.0.0.1";
        } catch {
          allowed = false;
        }
      }
      if (!allowed) return;

      if (event.data?.type === "OJA_META_OAUTH_SUCCESS") {
        setConnectingAds(false);
        setOauthFallbackUrl(null);
        clearError();
        showToast(event.data?.message || "Meta Ad Account connected to Selliboo.");
        void refresh();
      } else if (event.data?.type === "OJA_META_OAUTH_ERROR") {
        setConnectingAds(false);
        setErrorMsg(event.data?.message || "Meta Ads sign-in did not complete.");
        setErrorBillingUrl(null);
      }
    };
    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, [refresh]);

  async function handleConnectAdAccount() {
    setConnectingAds(true);
    clearError();
    setOauthFallbackUrl(null);
    let popup: Window | null = null;
    try {
      popup = window.open("about:blank", "oja_meta_ads_oauth", "width=620,height=740");
      if (popup && popup.document?.body) {
        popup.document.title = "Connecting Meta Ads · Selliboo";
        const body = popup.document.body;
        body.style.fontFamily = "system-ui, -apple-system, sans-serif";
        body.style.display = "flex";
        body.style.alignItems = "center";
        body.style.justifyContent = "center";
        body.style.minHeight = "100vh";
        body.style.margin = "0";
        body.style.background = "#F7F6FC";
        body.style.color = "#16132B";
        const p = popup.document.createElement("p");
        p.textContent = "Opening Meta Ads sign-in…";
        p.style.fontSize = "15px";
        p.style.fontWeight = "600";
        body.replaceChildren(p);
      }
    } catch {
      popup = null;
    }

    try {
      const res = await startMetaOAuth("ads");
      if (!res.configured || !res.url) {
        popup?.close();
        setConnectingAds(false);
        setErrorMsg(
          res.error ||
            "Meta Ads sign-in is not configured on this server yet. Add META_APP_ID and META_APP_SECRET in Vercel.",
        );
        return;
      }
      const parsed = new URL(res.url);
      if (parsed.protocol !== "https:") {
        popup?.close();
        setConnectingAds(false);
        setErrorMsg("Refused non-HTTPS OAuth redirect URL.");
        return;
      }
      if (popup && !popup.closed) {
        popup.location.href = parsed.toString();
        const timer = window.setInterval(() => {
          if (!popup || popup.closed) {
            window.clearInterval(timer);
            setConnectingAds(false);
          }
        }, 700);
      } else {
        setConnectingAds(false);
        setOauthFallbackUrl(parsed.toString());
      }
    } catch (err) {
      popup?.close();
      setConnectingAds(false);
      setErrorMsg(
        err instanceof Error ? err.message : "Could not start Meta Ads sign-in. Please try again.",
      );
    }
  }

  async function handleSyncAccounts(adAccountId?: string) {
    if (adAccountId) {
      setSyncingAccountId(adAccountId);
    } else {
      setBusy(true);
    }
    clearError();
    try {
      const res = await syncMetaAdAccountsClient(adAccountId);
      if (!res.ok) {
        setErrorMsg(res.error || "Could not sync ad accounts.");
        return;
      }
      await refresh();
      showToast(adAccountId ? `Synced ${adAccountId} from Meta.` : "Meta Ad Accounts synced.");
    } finally {
      setSyncingAccountId(null);
      setBusy(false);
    }
  }

  async function handleSetDefaultAdAccount(adAccountId: string) {
    setBusy(true);
    clearError();
    try {
      const res = await setDefaultMetaAdAccountClient(adAccountId);
      if (!res.ok) {
        setErrorMsg(res.error || "Could not set default Ad Account.");
        return;
      }
      setWAdAccountId(adAccountId);
      if (res.data?.adAccounts) {
        setAdAccounts(res.data.adAccounts);
      } else {
        await refresh();
      }
      const chosen = res.data?.adAccounts.find((a) => a.adAccountId === adAccountId);
      showToast(`Default Ad Account set to ${chosen?.name || adAccountId}.`);
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmDisconnectAccount() {
    if (!disconnectTarget) return;
    const target = disconnectTarget;
    setBusy(true);
    clearError();
    try {
      const res = await disconnectMetaAdAccountClient(target.adAccountId);
      if (!res.ok) {
        setErrorMsg(res.error || "Could not remove Ad Account.");
        return;
      }
      if (campaignAccountFilter === target.adAccountId) {
        setCampaignAccountFilter("");
      }
      setDisconnectTarget(null);
      await refresh();
      showToast(
        `Removed Ad Account "${target.name}". Your Facebook, Instagram, and WhatsApp inbox channels remain connected.`,
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleCreatePausedCampaign(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    clearError();
    try {
      const res = await createPausedAdCampaignClient({
        adAccountId: wAdAccountId || adAccounts[0]?.adAccountId || "",
        pageId: wPageId || "page_connected",
        campaignName: wCampaignName.trim(),
        objective: wObjective,
        specialAdCategories: [],
        dailyBudgetNaira: Math.max(500, wDailyBudgetNaira),
        adSetName: wAdSetName.trim(),
        targetingSummary: wTargetingSummary.trim(),
        adName: wAdName.trim(),
        headline: wHeadline.trim(),
        primaryText: wPrimaryText.trim(),
        destinationUrl: wDestinationUrl.trim(),
        ...(wPartnershipId ? { partnershipGrantId: wPartnershipId } : {}),
      });
      if (!res.ok) {
        setErrorMsg(res.error || "Could not create PAUSED campaign.");
        return;
      }
      setShowWizard(false);
      setWCampaignName("");
      setWPartnershipId("");
      await refresh();
      showToast(
        "Created PAUSED campaign hierarchy. Explicit spend confirmation is required before activating.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function handlePauseCampaign(campaignId: string) {
    setBusy(true);
    clearError();
    try {
      const res = await mutateAdEntityClient({
        entityType: "campaign",
        entityId: campaignId,
        action: "pause",
        confirmedSpendModal: false,
      });
      if (!res.ok) {
        setErrorMsg(res.error || "Could not pause campaign.");
        return;
      }
      await refresh();
      showToast("Campaign paused.");
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmSpendAction() {
    if (!spendConfirm || !ackSpend) return;
    setBusy(true);
    clearError();
    try {
      const res = await mutateAdEntityClient({
        entityType: spendConfirm.entityType,
        entityId: spendConfirm.entityId,
        action: spendConfirm.action,
        ...(spendConfirm.action === "update_budget"
          ? { dailyBudgetNaira: Math.max(500, budgetDraft) }
          : {}),
        confirmedSpendModal: true,
      });
      if (!res.ok) {
        setErrorMsg(
          res.structuredError?.message ||
            res.structuredError?.remediation ||
            res.error ||
            "Action blocked.",
        );
        setErrorBillingUrl(res.structuredError?.billingUrl || null);
        setSpendConfirm(null);
        return;
      }
      setSpendConfirm(null);
      setAckSpend(false);
      await refresh();
      showToast(
        spendConfirm.action === "activate"
          ? "Campaign activated with owner spend audit recorded."
          : "Campaign daily budget updated.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleRequestPartnership(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    clearError();
    try {
      const res = await requestPartnershipGrantClient({
        contentId: pContentId.trim(),
        platform: pPlatform,
        creatorHandle: pCreatorHandle.trim(),
        captionPreview: pCaptionPreview.trim(),
        ...(pPermalink.trim() ? { permalink: pPermalink.trim() } : {}),
      });
      if (!res.ok) {
        setErrorMsg(
          res.structuredError?.remediation || res.error || "Could not request partnership grant.",
        );
        return;
      }
      setPContentId("");
      setPCreatorHandle("");
      setPCaptionPreview("");
      setPPermalink("");
      await refresh();
      showToast("Creator partnership permission requested.");
    } finally {
      setBusy(false);
    }
  }

  async function handlePartnershipStatus(grantId: string, action: "approve_sandbox" | "revoke") {
    setBusy(true);
    clearError();
    try {
      const res = await updatePartnershipGrantStatusClient(grantId, action);
      if (!res.ok) {
        setErrorMsg(res.error || "Could not update partnership status.");
        return;
      }
      await refresh();
      showToast(
        action === "revoke"
          ? "Partnership grant revoked."
          : "Partnership grant approved for sandbox.",
      );
    } finally {
      setBusy(false);
    }
  }

  const eligibleGrants = partnerships.filter(
    (g) => g.grantStatus === "active" && g.allowlistStatus === "eligible",
  );
  const defaultAdAccount = adAccounts.find((a) => a.selected) ?? adAccounts[0];
  const accountsWithBillingIssues = adAccounts.filter(
    (a) => !checkAdAccountBillingReadiness(a).ready,
  );
  const visibleCampaigns = campaignAccountFilter
    ? campaigns.filter((c) => c.adAccountId === campaignAccountFilter)
    : campaigns;

  const confirmAccount = spendConfirm
    ? adAccounts.find((a) => a.adAccountId === spendConfirm.adAccountId)
    : undefined;
  const confirmBillingCheck =
    spendConfirm && spendConfirm.action === "activate"
      ? checkAdAccountBillingReadiness(
          confirmAccount,
          Math.round(spendConfirm.dailyBudgetNaira * 100),
        )
      : { ready: true };

  return (
    <AppShell
      title="Ads Manager"
      intro="Manage connected Meta ad accounts and direct Meta billing, launch PAUSED campaigns with spend confirmation, and run Creator Partnership ads."
      headerAction={
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={connectingAds}
            onClick={() => void handleConnectAdAccount()}
            className="btn btn-ghost btn-sm gap-1.5 whitespace-nowrap shrink-0"
          >
            {connectingAds ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Link2 className="h-3.5 w-3.5" />
            )}
            <span>
              {connectingAds
                ? "Connecting…"
                : adAccounts.length > 0
                  ? "Reconnect Ad Account"
                  : "Connect Meta Ad Account"}
            </span>
          </button>
          <button
            type="button"
            disabled={busy || syncingAccountId !== null}
            onClick={() => void handleSyncAccounts()}
            className="btn btn-ghost btn-sm gap-1.5 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${busy ? "animate-spin" : ""}`} />
            <span>Sync Ad Accounts</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setShowWizard((v) => !v);
              setTab("campaigns");
            }}
            className="btn btn-primary btn-sm gap-1.5 whitespace-nowrap shrink-0"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>New PAUSED Campaign</span>
          </button>
        </div>
      }
    >
      {toastMsg && (
        <div className="mb-4 flex items-center gap-2 rounded-xl border border-[#BBF7D0] bg-[#ECFDF3] px-4 py-3 text-sm font-medium text-[#166534]">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{toastMsg}</span>
        </div>
      )}

      {oauthFallbackUrl && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#DDD6FE] bg-[#F5F3FF] px-4 py-3 text-sm text-[#312E81]">
          <span>
            Your browser blocked the sign-in popup. Continue Meta Ads authorization directly in a
            new tab:
          </span>
          <a
            href={oauthFallbackUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#6039F5] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#4C26DC] whitespace-nowrap shrink-0"
          >
            <span>Open Meta Ads sign-in</span>
            <ExternalLink className="h-3.5 w-3.5" />
          </a>
        </div>
      )}

      {errorMsg && (
        <div className="mb-4 flex flex-wrap items-start justify-between gap-3 rounded-xl border border-[#FECDCA] bg-[#FEF3F2] px-4 py-3 text-sm text-[#B42318]">
          <div className="flex items-start gap-2">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{errorMsg}</span>
          </div>
          {errorBillingUrl && (
            <a
              href={errorBillingUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#B42318] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#912018] whitespace-nowrap shrink-0"
            >
              <span>Add Funds / Billing</span>
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
          )}
        </div>
      )}

      {/* Tier + Ad Accounts + Rate Budget Strip */}
      <div className="mb-6 grid grid-cols-1 gap-4 md:grid-cols-3">
        <div className="card p-4">
          <div className="text-xs font-semibold text-[#524E6E]">Marketing API Access Tier</div>
          <div className="mt-1 flex items-center gap-2">
            <span className="text-lg font-bold capitalize text-[#16132B]">{marketingTier}</span>
            <span
              className={`rounded-md px-2 py-0.5 text-[11px] font-bold ${
                marketingTier === "standard"
                  ? "bg-[#ECFDF3] text-[#166534]"
                  : "bg-[#FEF3C7] text-[#92400E]"
              }`}
            >
              {marketingTier === "standard" ? "Live Activation Enabled" : "PAUSED-Only Sandbox"}
            </span>
          </div>
          <p className="mt-1 text-xs text-[#524E6E]">
            {marketingTier === "standard"
              ? "Standard access verified; owner confirmation & billing check required before spend activation."
              : "Development tier enforces PAUSED-first creation until Meta approves Marketing Standard Access."}
          </p>
        </div>

        <div className="card p-4">
          <div className="flex items-center justify-between gap-2">
            <div className="text-xs font-semibold text-[#524E6E]">Authorized Ad Accounts</div>
            {adAccounts.length > 0 && (
              <button
                type="button"
                onClick={() => setTab("accounts")}
                className="text-xs font-semibold text-[#6039F5] hover:underline whitespace-nowrap shrink-0"
              >
                Manage accounts
              </button>
            )}
          </div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="text-lg font-bold text-[#16132B] tabular-nums">
              {adAccounts.length}
            </span>
            {accountsWithBillingIssues.length > 0 && (
              <button
                type="button"
                onClick={() => setTab("accounts")}
                className="text-xs font-semibold text-[#B42318] hover:underline"
              >
                {accountsWithBillingIssues.length} billing attention needed
              </button>
            )}
          </div>
          {adAccounts.length === 0 ? (
            <div className="mt-2 space-y-1.5">
              <p className="text-xs text-[#524E6E]">
                Connect your Meta Ad Account only when you are ready to run ads. Your inbox channels
                stay untouched.
              </p>
              <button
                type="button"
                disabled={connectingAds}
                onClick={() => void handleConnectAdAccount()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#6039F5] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#4C26DC] disabled:opacity-60 whitespace-nowrap shrink-0"
              >
                {connectingAds ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Link2 className="h-3 w-3" />
                )}
                <span>{connectingAds ? "Connecting…" : "Connect Meta Ad Account"}</span>
              </button>
            </div>
          ) : adAccounts.length === 1 && defaultAdAccount ? (
            <p className="mt-1 truncate text-xs text-[#524E6E]">
              {defaultAdAccount.name} · {defaultAdAccount.currency} ·{" "}
              {
                describeMetaAdAccountStatus(
                  defaultAdAccount.accountStatus,
                  defaultAdAccount.disableReason,
                ).shortLabel
              }
            </p>
          ) : (
            <div className="mt-1.5">
              <label htmlFor="active-ad-account-select" className="sr-only">
                Default Ad Account
              </label>
              <select
                id="active-ad-account-select"
                disabled={busy}
                value={defaultAdAccount?.adAccountId || wAdAccountId || adAccounts[0]!.adAccountId}
                onChange={(e) => void handleSetDefaultAdAccount(e.target.value)}
                className="w-full rounded-lg border border-[#C6C0DE] bg-white px-2.5 py-1.5 text-xs font-medium text-[#16132B]"
              >
                {adAccounts.map((acc) => (
                  <option key={acc.adAccountId} value={acc.adAccountId}>
                    {acc.name} ({acc.currency}){acc.selected ? " · Default" : ""}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>

        <div className="card p-4">
          <div className="text-xs font-semibold text-[#524E6E]">Ad Account Rate Utilization</div>
          <div className="mt-1 text-lg font-bold text-[#16132B] tabular-nums">
            {rateLimit?.adAccountUtilPct ?? 0}%
          </div>
          <p className="mt-1 text-xs text-[#524E6E] tabular-nums">
            App calls {rateLimit?.callCountPct ?? 0}% · CPU {rateLimit?.totalCpuTimePct ?? 0}%
          </p>
        </div>
      </div>

      {/* Sub-navigation Tabs */}
      <div className="mb-5 flex flex-wrap items-center gap-2">
        {(
          [
            ["accounts", `Ad Accounts (${adAccounts.length})`, Wallet],
            ["campaigns", `Campaigns (${campaigns.length})`, Megaphone],
            ["partnerships", `Creator Partnerships (${partnerships.length})`, Users],
            ["audit", `Ad Spend Audit Log (${audits.length})`, ShieldAlert],
          ] as const
        ).map(([key, label, Icon]) => (
          <button
            key={key}
            type="button"
            onClick={() => setTab(key)}
            className={`inline-flex min-h-[38px] items-center gap-2 rounded-xl px-4 text-xs font-bold transition-colors whitespace-nowrap shrink-0 ${
              tab === key
                ? "bg-[#16132B] text-white"
                : "border border-[#E5E2F5] bg-white text-[#524E6E] hover:text-[#16132B]"
            }`}
          >
            <Icon className="h-3.5 w-3.5" />
            <span>{label}</span>
          </button>
        ))}
      </div>

      {/* Ad Accounts & Direct Meta Billing Tab */}
      {tab === "accounts" && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#E5E2F5] bg-white px-4 py-3.5">
            <div className="space-y-0.5">
              <div className="flex items-center gap-2 text-sm font-bold text-[#16132B]">
                <CreditCard className="h-4 w-4 text-[#6039F5]" />
                <span>Direct Meta Billing</span>
              </div>
              <p className="text-xs text-[#524E6E]">
                You pay Meta directly on your own Ad Account (PayU Naira prepaid top-up, Verve,
                Mastercard, or USD card). Selliboo checks live status and balance before activating
                any campaign.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={busy || syncingAccountId !== null}
                onClick={() => void handleSyncAccounts()}
                className="btn btn-ghost btn-sm gap-1.5 whitespace-nowrap shrink-0"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${busy ? "animate-spin" : ""}`} />
                <span>Refresh All</span>
              </button>
              <button
                type="button"
                disabled={connectingAds}
                onClick={() => void handleConnectAdAccount()}
                className="btn btn-primary btn-sm gap-1.5 whitespace-nowrap shrink-0"
              >
                {connectingAds ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Link2 className="h-3.5 w-3.5" />
                )}
                <span>
                  {adAccounts.length > 0 ? "Add / Reconnect Account" : "Connect Ad Account"}
                </span>
              </button>
            </div>
          </div>

          {adAccounts.length === 0 ? (
            <div className="card p-10 text-center">
              <p className="text-sm font-semibold text-[#16132B]">
                No Meta Ad Accounts connected yet.
              </p>
              <p className="mx-auto mt-1 max-w-md text-xs text-[#524E6E]">
                Connect an Ad Account from Meta Business Suite to inspect live spend, prepaid/card
                balance, payment methods, and launch PAUSED campaigns.
              </p>
              <button
                type="button"
                disabled={connectingAds}
                onClick={() => void handleConnectAdAccount()}
                className="btn btn-primary btn-sm mt-4 gap-1.5"
              >
                <Link2 className="h-3.5 w-3.5" />
                <span>Connect Meta Ad Account</span>
              </button>
            </div>
          ) : (
            <div className="space-y-4">
              {adAccounts.map((acc) => {
                const statusInfo = describeMetaAdAccountStatus(
                  acc.accountStatus,
                  acc.disableReason,
                );
                const billingSummary = computeAdAccountBillingSummary(acc);
                const billingReadiness = checkAdAccountBillingReadiness(acc);
                const billingUrl = buildMetaBillingHubUrl(acc.adAccountId);
                const adsManagerUrl = buildMetaAdsManagerUrl(acc.adAccountId);
                const linkedCampaignCount = campaigns.filter(
                  (c) => c.adAccountId === acc.adAccountId,
                ).length;
                const isSyncingThis = syncingAccountId === acc.adAccountId;

                return (
                  <div key={acc.adAccountId} className="card p-5">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2.5">
                          <h2 className="text-base font-bold text-[#16132B]">{acc.name}</h2>
                          {acc.selected && (
                            <span className="inline-flex items-center gap-1 text-xs font-bold text-[#6039F5]">
                              <Star className="h-3.5 w-3.5 fill-[#6039F5]" />
                              Default for Store
                            </span>
                          )}
                          <span
                            className={`inline-flex items-center rounded-md border px-2 py-0.5 text-xs font-bold ${getAccountStatusStyle(statusInfo.tone)}`}
                          >
                            {statusInfo.label}
                          </span>
                        </div>
                        <p className="mt-1 font-mono text-xs text-[#524E6E]">
                          {acc.adAccountId} · {acc.currency} · {acc.timezoneName}
                          {acc.businessName ? ` · ${acc.businessName}` : ""}
                          {acc.lastSyncedAt
                            ? ` · Synced ${new Date(acc.lastSyncedAt).toLocaleString()}`
                            : ""}
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <a
                          href={billingUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="btn btn-primary btn-sm gap-1.5 whitespace-nowrap shrink-0"
                        >
                          <CreditCard className="h-3.5 w-3.5" />
                          <span>Add Funds / Billing</span>
                          <ExternalLink className="h-3 w-3" />
                        </a>
                        <a
                          href={adsManagerUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="btn btn-ghost btn-sm gap-1.5 whitespace-nowrap shrink-0"
                        >
                          <span>Open in Meta Ads Manager</span>
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      </div>
                    </div>

                    {/* Spend & Balance Telemetry Grid */}
                    <div className="my-4 grid grid-cols-2 gap-4 border-y border-[#E5E2F5] py-3.5 lg:grid-cols-4">
                      <div>
                        <div className="text-[11px] font-semibold uppercase tracking-wide text-[#524E6E]">
                          Amount Spent
                        </div>
                        <div className="mt-1 text-base font-bold text-[#16132B] tabular-nums">
                          {formatAdCurrencyMinor(acc.amountSpentMinor, acc.currency)}
                        </div>
                        <div className="text-[11px] text-[#524E6E]">Lifetime Meta spend</div>
                      </div>

                      <div>
                        <div className="text-[11px] font-semibold uppercase tracking-wide text-[#524E6E]">
                          {billingSummary.balanceLabel}
                        </div>
                        <div className="mt-1 text-base font-bold text-[#16132B] tabular-nums">
                          {formatAdCurrencyMinor(billingSummary.primaryBalanceMinor, acc.currency)}
                        </div>
                        <div className="text-[11px] text-[#524E6E]">
                          {billingSummary.billingModel === "prepaid"
                            ? "Prepaid / PayU Naira model"
                            : billingSummary.billingModel === "postpaid"
                              ? "Postpaid / Card cycle balance"
                              : "Sync to fetch billing model"}
                        </div>
                      </div>

                      <div>
                        <div className="text-[11px] font-semibold uppercase tracking-wide text-[#524E6E]">
                          Account Spend Cap
                        </div>
                        <div className="mt-1 text-base font-bold text-[#16132B] tabular-nums">
                          {acc.spendCapNairaOrMinor && acc.spendCapNairaOrMinor > 0
                            ? formatAdCurrencyMinor(acc.spendCapNairaOrMinor, acc.currency)
                            : "No cap set"}
                        </div>
                        <div className="text-[11px] text-[#524E6E]">
                          {billingSummary.spendCapReached
                            ? "Spend cap reached"
                            : "Managed in Meta Billing Hub"}
                        </div>
                      </div>

                      <div>
                        <div className="text-[11px] font-semibold uppercase tracking-wide text-[#524E6E]">
                          Payment Method
                        </div>
                        <div
                          className={`mt-1 text-sm font-bold ${
                            acc.hasPaymentMethod === false ? "text-[#B42318]" : "text-[#16132B]"
                          }`}
                        >
                          {acc.fundingSourceDisplay
                            ? acc.fundingSourceDisplay
                            : acc.hasPaymentMethod === true
                              ? "Payment method attached"
                              : acc.hasPaymentMethod === false
                                ? "No payment method attached"
                                : "Sync to verify"}
                        </div>
                        <div className="text-[11px] text-[#524E6E]">
                          Read-only via Meta funding details
                        </div>
                      </div>
                    </div>

                    {(!billingReadiness.ready || billingReadiness.warning) && (
                      <div
                        className={`mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-xs ${
                          !billingReadiness.ready
                            ? "border-[#FECDCA] bg-[#FEF3F2] text-[#B42318]"
                            : "border-[#FDE68A] bg-[#FFFBEB] text-[#92400E]"
                        }`}
                      >
                        <div className="flex items-start gap-2">
                          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                          <span>
                            {billingReadiness.blockingReason || billingReadiness.warning}{" "}
                            {billingReadiness.remediation}
                          </span>
                        </div>
                        <a
                          href={billingUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 font-bold underline whitespace-nowrap shrink-0"
                        >
                          <span>Add Funds / Billing</span>
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      </div>
                    )}

                    {/* Account Controls Row */}
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={busy || acc.selected}
                          onClick={() => void handleSetDefaultAdAccount(acc.adAccountId)}
                          className="btn btn-ghost btn-sm gap-1.5 whitespace-nowrap shrink-0"
                        >
                          <Star
                            className={`h-3.5 w-3.5 ${acc.selected ? "fill-[#6039F5] text-[#6039F5]" : ""}`}
                          />
                          <span>{acc.selected ? "Default Account" : "Set as Default"}</span>
                        </button>
                        <button
                          type="button"
                          disabled={busy || isSyncingThis}
                          onClick={() => void handleSyncAccounts(acc.adAccountId)}
                          className="btn btn-ghost btn-sm gap-1.5 whitespace-nowrap shrink-0"
                        >
                          <RefreshCw
                            className={`h-3.5 w-3.5 ${isSyncingThis ? "animate-spin" : ""}`}
                          />
                          <span>{isSyncingThis ? "Refreshing…" : "Refresh / Sync"}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setCampaignAccountFilter(acc.adAccountId);
                            setTab("campaigns");
                          }}
                          className="btn btn-ghost btn-sm gap-1.5 whitespace-nowrap shrink-0"
                        >
                          <Filter className="h-3.5 w-3.5" />
                          <span>Filter Campaigns ({linkedCampaignCount})</span>
                        </button>
                      </div>

                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setDisconnectTarget(acc)}
                        className="btn btn-ghost btn-sm gap-1.5 text-[#B42318] whitespace-nowrap shrink-0"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        <span>Remove / Disconnect</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* PAUSED-First Creation Wizard */}
      {showWizard && (
        <form onSubmit={handleCreatePausedCampaign} className="card mb-6 space-y-4 p-5">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h2 className="text-base font-bold text-[#16132B]">
                Create PAUSED Campaign, Ad Set & Ad
              </h2>
              <p className="text-xs text-[#524E6E]">
                All new campaigns start strictly PAUSED with zero spend until explicitly confirmed.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowWizard(false)}
              className="text-xs font-semibold text-[#524E6E] hover:text-[#16132B]"
            >
              Cancel
            </button>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label className="block text-xs font-semibold text-[#16132B] mb-1">Ad Account</label>
              <select
                value={wAdAccountId}
                onChange={(e) => setWAdAccountId(e.target.value)}
                className="field text-sm"
                required
              >
                {adAccounts.length === 0 ? (
                  <option value="act_sandbox">Sandbox Ad Account (Sync to link live)</option>
                ) : (
                  adAccounts.map((acc) => (
                    <option key={acc.adAccountId} value={acc.adAccountId}>
                      {acc.name} ({acc.adAccountId})
                    </option>
                  ))
                )}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#16132B] mb-1">
                Campaign Name
              </label>
              <input
                required
                value={wCampaignName}
                onChange={(e) => setWCampaignName(e.target.value)}
                placeholder="e.g. Ramadan Silk Collection Sales"
                className="field text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#16132B] mb-1">Objective</label>
              <select
                value={wObjective}
                onChange={(e) => setWObjective(e.target.value as MetaCampaignEntity["objective"])}
                className="field text-sm"
              >
                <option value="OUTCOME_SALES">Outcome Sales</option>
                <option value="OUTCOME_LEADS">Outcome Leads</option>
                <option value="OUTCOME_ENGAGEMENT">Outcome Engagement</option>
                <option value="OUTCOME_TRAFFIC">Outcome Traffic</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label className="block text-xs font-semibold text-[#16132B] mb-1">
                Daily Budget (
                {adAccounts.find((a) => a.adAccountId === wAdAccountId)?.currency || "NGN"})
              </label>
              <input
                type="number"
                min={500}
                step={500}
                required
                value={wDailyBudgetNaira}
                onChange={(e) => setWDailyBudgetNaira(Math.max(500, Number(e.target.value) || 500))}
                className="field text-sm tabular-nums"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#16132B] mb-1">Ad Set Name</label>
              <input
                required
                value={wAdSetName}
                onChange={(e) => setWAdSetName(e.target.value)}
                className="field text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#16132B] mb-1">
                Creator Partnership Post (Optional)
              </label>
              <select
                value={wPartnershipId}
                onChange={(e) => setWPartnershipId(e.target.value)}
                className="field text-sm"
              >
                <option value="">None (Standard Brand Ad)</option>
                {eligibleGrants.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.creatorHandle} · {g.contentId}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-semibold text-[#16132B] mb-1">Ad Headline</label>
              <input
                required
                value={wHeadline}
                onChange={(e) => setWHeadline(e.target.value)}
                className="field text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#16132B] mb-1">
                Destination Storefront URL
              </label>
              <input
                type="url"
                required
                value={wDestinationUrl}
                onChange={(e) => setWDestinationUrl(e.target.value)}
                className="field text-sm"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-[#16132B] mb-1">Primary Copy</label>
            <textarea
              required
              rows={2}
              value={wPrimaryText}
              onChange={(e) => setWPrimaryText(e.target.value)}
              className="field text-sm"
            />
          </div>

          <div className="flex justify-end gap-2">
            <button type="submit" disabled={busy} className="btn btn-primary btn-sm">
              {busy ? "Creating PAUSED Campaign…" : "Create as PAUSED"}
            </button>
          </div>
        </form>
      )}

      {tab === "campaigns" && (
        <div className="space-y-3">
          {adAccounts.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#E5E2F5] bg-white px-4 py-2.5">
              <div className="flex flex-wrap items-center gap-2 text-xs text-[#524E6E]">
                <Filter className="h-3.5 w-3.5 text-[#6039F5]" />
                <label htmlFor="campaign-account-filter" className="font-semibold text-[#16132B]">
                  Filter by Ad Account
                </label>
                <select
                  id="campaign-account-filter"
                  value={campaignAccountFilter}
                  onChange={(e) => setCampaignAccountFilter(e.target.value)}
                  className="rounded-lg border border-[#C6C0DE] bg-white px-2.5 py-1 text-xs font-medium text-[#16132B]"
                >
                  <option value="">All Ad Accounts ({campaigns.length})</option>
                  {adAccounts.map((acc) => (
                    <option key={acc.adAccountId} value={acc.adAccountId}>
                      {acc.name} ({acc.adAccountId})
                    </option>
                  ))}
                </select>
                {campaignAccountFilter && (
                  <button
                    type="button"
                    onClick={() => setCampaignAccountFilter("")}
                    className="font-semibold text-[#6039F5] hover:underline"
                  >
                    Show all accounts
                  </button>
                )}
              </div>
              <button
                type="button"
                onClick={() => setTab("accounts")}
                className="text-xs font-semibold text-[#6039F5] hover:underline"
              >
                Check balances & billing →
              </button>
            </div>
          )}

          <div className="card overflow-x-auto">
            <table>
              <thead>
                <tr>
                  <th>Campaign</th>
                  <th>Objective & Ad Set</th>
                  <th>Daily Budget</th>
                  <th>Status</th>
                  <th>Performance</th>
                  <th className="text-right">Controls</th>
                </tr>
              </thead>
              <tbody>
                {visibleCampaigns.map((c) => {
                  const cSets = adSets.filter((s) => s.campaignId === c.id);
                  const cAds = ads.filter((a) => a.campaignId === c.id);
                  const dailyMajor = Math.round(c.dailyBudgetMinor / 100);
                  const acc = adAccounts.find((a) => a.adAccountId === c.adAccountId);
                  const billingCheck = checkAdAccountBillingReadiness(acc, c.dailyBudgetMinor);
                  return (
                    <tr key={c.id}>
                      <td>
                        <div className="font-semibold text-[#16132B]">{c.name}</div>
                        <div className="font-mono text-[11px] text-[#524E6E]">
                          {c.adAccountId} · {c.metaCampaignId || "Local PAUSED draft"}
                        </div>
                        {c.status !== "ACTIVE" && !billingCheck.ready && (
                          <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] font-semibold text-[#B42318]">
                            <span>Account billing / status attention needed</span>
                            {billingCheck.billingUrl && (
                              <a
                                href={billingCheck.billingUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-0.5 underline"
                              >
                                Add Funds / Billing ↗
                              </a>
                            )}
                          </div>
                        )}
                      </td>
                      <td>
                        <div className="text-xs font-semibold text-[#16132B]">{c.objective}</div>
                        <div className="text-xs text-[#524E6E]">
                          {cSets.length} ad set · {cAds.length} ad
                        </div>
                      </td>
                      <td className="font-mono text-sm font-semibold text-[#16132B] tabular-nums">
                        {formatAdCurrencyMinor(c.dailyBudgetMinor, c.currency)}/day
                      </td>
                      <td>
                        <span
                          className={`inline-block rounded-md px-2 py-0.5 text-xs font-bold ${
                            c.status === "ACTIVE"
                              ? "bg-[#ECFDF3] text-[#166534]"
                              : "bg-[#FEF3C7] text-[#92400E]"
                          }`}
                        >
                          {c.status}
                        </span>
                      </td>
                      <td className="text-xs text-[#524E6E] tabular-nums">
                        {c.impressions.toLocaleString()} impr · {c.clicks.toLocaleString()} clicks
                      </td>
                      <td className="whitespace-nowrap text-right">
                        <div className="inline-flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setBudgetDraft(dailyMajor);
                              setAckSpend(false);
                              setSpendConfirm({
                                entityType: "campaign",
                                entityId: c.id,
                                entityName: c.name,
                                adAccountId: c.adAccountId,
                                currency: c.currency || acc?.currency || "NGN",
                                action: "update_budget",
                                dailyBudgetNaira: dailyMajor,
                              });
                            }}
                            className="btn btn-ghost btn-sm"
                          >
                            Edit Budget
                          </button>
                          {c.status === "ACTIVE" ? (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handlePauseCampaign(c.id)}
                              className="btn btn-ghost btn-sm gap-1 text-[#92400E]"
                            >
                              <PauseCircle className="h-3.5 w-3.5" />
                              <span>Pause</span>
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => {
                                setBudgetDraft(dailyMajor);
                                setAckSpend(false);
                                setSpendConfirm({
                                  entityType: "campaign",
                                  entityId: c.id,
                                  entityName: c.name,
                                  adAccountId: c.adAccountId,
                                  currency: c.currency || acc?.currency || "NGN",
                                  action: "activate",
                                  dailyBudgetNaira: dailyMajor,
                                });
                              }}
                              className="btn btn-primary btn-sm gap-1"
                            >
                              <PlayCircle className="h-3.5 w-3.5" />
                              <span>Activate</span>
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {!loading && visibleCampaigns.length === 0 && (
                  <tr>
                    <td colSpan={6} className="py-10 text-center text-sm text-[#524E6E]">
                      {campaignAccountFilter ? (
                        <span>
                          No campaigns under Ad Account{" "}
                          <strong className="font-mono">{campaignAccountFilter}</strong>.{" "}
                          <button
                            type="button"
                            onClick={() => setCampaignAccountFilter("")}
                            className="font-semibold text-[#6039F5] hover:underline"
                          >
                            Show all campaigns
                          </button>
                        </span>
                      ) : (
                        <span>
                          No campaigns yet. Click <strong>New PAUSED Campaign</strong> to build your
                          first Meta campaign safely.
                        </span>
                      )}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === "partnerships" && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <form onSubmit={handleRequestPartnership} className="card space-y-3 p-5 lg:col-span-5">
            <div className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-[#6039F5]" />
              <h2 className="text-base font-bold text-[#16132B]">
                Request Branded Content Permission
              </h2>
            </div>
            <p className="text-xs text-[#524E6E]">
              Request ad boost permission from an approved creator post before launching Partnership
              Ads.
            </p>
            <div>
              <label className="block text-xs font-semibold text-[#16132B] mb-1">
                Creator Handle
              </label>
              <input
                required
                placeholder="@creator_handle"
                value={pCreatorHandle}
                onChange={(e) => setPCreatorHandle(e.target.value)}
                className="field text-sm"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-xs font-semibold text-[#16132B] mb-1">Platform</label>
                <select
                  value={pPlatform}
                  onChange={(e) => setPPlatform(e.target.value as "facebook" | "instagram")}
                  className="field text-sm"
                >
                  <option value="facebook">Facebook</option>
                  <option value="instagram">Instagram</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#16132B] mb-1">
                  Content / Post ID
                </label>
                <input
                  required
                  placeholder="post_123456"
                  value={pContentId}
                  onChange={(e) => setPContentId(e.target.value)}
                  className="field text-sm"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#16132B] mb-1">
                Caption Preview
              </label>
              <input
                required
                placeholder="Summer haul featuring @yourshop"
                value={pCaptionPreview}
                onChange={(e) => setPCaptionPreview(e.target.value)}
                className="field text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#16132B] mb-1">
                Permalink URL (optional)
              </label>
              <input
                type="url"
                placeholder="https://www.facebook.com/..."
                value={pPermalink}
                onChange={(e) => setPPermalink(e.target.value)}
                className="field text-sm"
              />
            </div>
            <button type="submit" disabled={busy} className="btn btn-primary btn-sm w-full">
              Send Partnership Permission Request
            </button>
          </form>

          <div className="card overflow-x-auto lg:col-span-7">
            <table>
              <thead>
                <tr>
                  <th>Creator & Content</th>
                  <th>Grant / Allowlist</th>
                  <th className="text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {partnerships.map((g) => (
                  <tr key={g.id}>
                    <td>
                      <div className="font-semibold text-[#16132B]">{g.creatorHandle}</div>
                      <div className="font-mono text-[11px] text-[#524E6E]">
                        {g.contentId} · {g.brandPageName}
                      </div>
                      <p className="mt-1 text-xs text-[#524E6E]">{g.captionPreview}</p>
                    </td>
                    <td>
                      <span
                        className={`inline-block rounded-md px-2 py-0.5 text-xs font-bold ${
                          g.grantStatus === "active"
                            ? "bg-[#ECFDF3] text-[#166534]"
                            : g.grantStatus === "revoked"
                              ? "bg-[#FEF3F2] text-[#B42318]"
                              : "bg-[#FEF3C7] text-[#92400E]"
                        }`}
                      >
                        {g.grantStatus} · {g.allowlistStatus}
                      </span>
                    </td>
                    <td className="whitespace-nowrap text-right">
                      <div className="inline-flex gap-2">
                        {g.grantStatus !== "active" && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handlePartnershipStatus(g.id, "approve_sandbox")}
                            className="btn btn-ghost btn-sm"
                          >
                            Sandbox Approve
                          </button>
                        )}
                        {g.grantStatus === "active" && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => {
                              setWPartnershipId(g.id);
                              setShowWizard(true);
                              setTab("campaigns");
                            }}
                            className="btn btn-primary btn-sm"
                          >
                            Boost as PAUSED
                          </button>
                        )}
                        {g.grantStatus !== "revoked" && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handlePartnershipStatus(g.id, "revoke")}
                            className="btn btn-ghost btn-sm text-[#B42318]"
                          >
                            Revoke
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
                {partnerships.length === 0 && (
                  <tr>
                    <td colSpan={3} className="py-10 text-center text-sm text-[#524E6E]">
                      No creator partnership grants requested yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === "audit" && (
        <div className="card overflow-x-auto">
          <table>
            <thead>
              <tr>
                <th>Time</th>
                <th>Actor</th>
                <th>Action</th>
                <th>Before → After</th>
                <th>Spend Modal</th>
              </tr>
            </thead>
            <tbody>
              {audits.map((a) => (
                <tr key={a.id}>
                  <td className="text-xs text-[#524E6E] tabular-nums whitespace-nowrap">
                    {new Date(a.createdAt).toLocaleString()}
                  </td>
                  <td className="text-xs font-medium text-[#16132B]">{a.actorEmail}</td>
                  <td className="font-mono text-xs font-bold text-[#6039F5]">
                    {a.entityType}:{a.action}
                  </td>
                  <td className="font-mono text-[11px] text-[#524E6E]">
                    {JSON.stringify(a.beforeState)} → {JSON.stringify(a.afterState)}
                  </td>
                  <td className="text-xs font-semibold">
                    {a.confirmedSpendModal ? "Confirmed" : "N/A"}
                  </td>
                </tr>
              ))}
              {audits.length === 0 && (
                <tr>
                  <td colSpan={5} className="py-10 text-center text-sm text-[#524E6E]">
                    No campaign mutations logged yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* Owner Spend & Activation Confirmation Modal */}
      {spendConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl">
            <h3 className="text-lg font-bold text-[#16132B]">
              {spendConfirm.action === "activate"
                ? "Confirm Live Ad Spend Activation"
                : "Confirm Daily Budget Change"}
            </h3>
            <p className="mt-1 text-sm text-[#524E6E]">
              Campaign: <strong className="text-[#16132B]">{spendConfirm.entityName}</strong>
              {confirmAccount ? ` · ${confirmAccount.name}` : ""}
            </p>

            {spendConfirm.action === "activate" && !confirmBillingCheck.ready && (
              <div className="mt-4 space-y-3 rounded-xl border border-[#FECDCA] bg-[#FEF3F2] p-3.5 text-xs text-[#B42318]">
                <div className="flex items-start gap-2 font-bold">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>Ad Account Billing & Status Check Failed</span>
                </div>
                <p>{confirmBillingCheck.blockingReason}</p>
                {confirmBillingCheck.remediation && (
                  <p className="text-[#912018]">{confirmBillingCheck.remediation}</p>
                )}
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {confirmBillingCheck.billingUrl && (
                    <a
                      href={confirmBillingCheck.billingUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#B42318] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#912018]"
                    >
                      <span>Add Funds / Billing</span>
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  )}
                  {confirmAccount && (
                    <button
                      type="button"
                      disabled={syncingAccountId === confirmAccount.adAccountId}
                      onClick={() => void handleSyncAccounts(confirmAccount.adAccountId)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#FECDCA] bg-white px-3 py-1.5 text-xs font-semibold text-[#B42318] hover:bg-[#FEF3F2]"
                    >
                      <RefreshCw
                        className={`h-3.5 w-3.5 ${
                          syncingAccountId === confirmAccount.adAccountId ? "animate-spin" : ""
                        }`}
                      />
                      <span>Re-check Status</span>
                    </button>
                  )}
                </div>
              </div>
            )}

            {spendConfirm.action === "activate" &&
              confirmBillingCheck.ready &&
              confirmBillingCheck.warning && (
                <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#FDE68A] bg-[#FFFBEB] p-3 text-xs text-[#92400E]">
                  <span>{confirmBillingCheck.warning}</span>
                  {confirmBillingCheck.billingUrl && (
                    <a
                      href={confirmBillingCheck.billingUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 font-bold underline"
                    >
                      Add Funds / Billing ↗
                    </a>
                  )}
                </div>
              )}

            {spendConfirm.action === "update_budget" ? (
              <div className="mt-4">
                <label className="block text-xs font-semibold text-[#16132B] mb-1">
                  New Daily Budget ({spendConfirm.currency})
                </label>
                <input
                  type="number"
                  min={500}
                  step={500}
                  value={budgetDraft}
                  onChange={(e) => setBudgetDraft(Math.max(500, Number(e.target.value) || 500))}
                  className="field text-sm tabular-nums"
                />
              </div>
            ) : (
              <div className="mt-4 rounded-xl border border-[#FEF3C7] bg-[#FFFBEB] p-3 text-sm text-[#92400E]">
                Activating this campaign authorizes Meta to spend up to{" "}
                <strong className="font-mono">
                  {formatAdCurrencyMinor(
                    Math.round(spendConfirm.dailyBudgetNaira * 100),
                    spendConfirm.currency,
                  )}
                  /day
                </strong>{" "}
                directly from your connected Meta Ad Account.
              </div>
            )}

            <label className="mt-4 flex cursor-pointer items-start gap-2.5 text-xs text-[#16132B]">
              <input
                type="checkbox"
                checked={ackSpend}
                disabled={spendConfirm.action === "activate" && !confirmBillingCheck.ready}
                onChange={(e) => setAckSpend(e.target.checked)}
                className="mt-0.5 h-4 w-4 accent-[#6039F5]"
              />
              <span>
                I confirm this ad spend cap (
                {formatAdCurrencyMinor(
                  Math.round(
                    (spendConfirm.action === "update_budget"
                      ? budgetDraft
                      : spendConfirm.dailyBudgetNaira) * 100,
                  ),
                  spendConfirm.currency,
                )}
                /day) and understand every mutation is permanently audited.
              </span>
            </label>

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setSpendConfirm(null);
                  setAckSpend(false);
                }}
                className="btn btn-ghost btn-sm"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={
                  !ackSpend ||
                  busy ||
                  (spendConfirm.action === "activate" && !confirmBillingCheck.ready)
                }
                onClick={() => void handleConfirmSpendAction()}
                className="btn btn-primary btn-sm"
              >
                {busy
                  ? "Applying…"
                  : spendConfirm.action === "activate"
                    ? "Confirm & Activate"
                    : "Confirm Budget"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Disconnect Ad Account Confirmation Modal */}
      {disconnectTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl">
            <h3 className="text-lg font-bold text-[#16132B]">Disconnect Meta Ad Account</h3>
            <p className="mt-2 text-sm text-[#524E6E]">
              Remove <strong className="text-[#16132B]">{disconnectTarget.name}</strong> (
              <span className="font-mono text-xs">{disconnectTarget.adAccountId}</span>) from
              Selliboo Ads Manager?
            </p>
            <p className="mt-2 rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] px-3 py-2.5 text-xs text-[#524E6E]">
              Your Facebook Page, Instagram, WhatsApp, Inbox, and Social Leads connections will stay
              untouched. You can reconnect this Ad Account anytime.
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => setDisconnectTarget(null)}
                className="btn btn-ghost btn-sm"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleConfirmDisconnectAccount()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#B42318] px-4 py-2 text-xs font-bold text-white hover:bg-[#912018] disabled:opacity-60"
              >
                {busy ? "Removing…" : "Disconnect Ad Account"}
              </button>
            </div>
          </div>
        </div>
      )}
    </AppShell>
  );
}
