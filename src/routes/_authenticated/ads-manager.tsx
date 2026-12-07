import { useCallback, useEffect, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  Link2,
  Loader2,
  Megaphone,
  PauseCircle,
  PlayCircle,
  Plus,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Users,
} from "lucide-react";
import { AppShell, naira } from "@/components/app-shell";
import { startMetaOAuth } from "@/lib/storefront-sync";
import {
  createPausedAdCampaignClient,
  fetchMetaAdsWorkspace,
  fetchPartnershipsClient,
  mutateAdEntityClient,
  requestPartnershipGrantClient,
  syncMetaAdAccountsClient,
  updatePartnershipGrantStatusClient,
} from "@/lib/meta-sync";
import type {
  BrandedContentGrantRecord,
  MetaAdAccountRecord,
  MetaAdAuditAction,
  MetaAdEntity,
  MetaAdSetEntity,
  MetaCampaignEntity,
  MetaRateLimitSnapshot,
} from "@/lib/meta-capabilities";

export const Route = createFileRoute("/_authenticated/ads-manager")({
  head: () => ({
    meta: [
      { title: "Ads Manager · selliboo" },
      {
        name: "description",
        content:
          "Manage Meta ad accounts, create PAUSED campaigns with spend safeguards, and run Creator Partnership ads.",
      },
    ],
  }),
  component: AdsManagerPage,
});

interface SpendConfirmState {
  entityType: "campaign" | "adset" | "ad";
  entityId: string;
  entityName: string;
  action: "activate" | "update_budget";
  dailyBudgetNaira: number;
}

function AdsManagerPage() {
  const [tab, setTab] = useState<"campaigns" | "partnerships" | "audit">("campaigns");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [connectingAds, setConnectingAds] = useState(false);
  const [oauthFallbackUrl, setOauthFallbackUrl] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  const [adAccounts, setAdAccounts] = useState<MetaAdAccountRecord[]>([]);
  const [campaigns, setCampaigns] = useState<MetaCampaignEntity[]>([]);
  const [adSets, setAdSets] = useState<MetaAdSetEntity[]>([]);
  const [ads, setAds] = useState<MetaAdEntity[]>([]);
  const [audits, setAudits] = useState<MetaAdAuditAction[]>([]);
  const [rateLimit, setRateLimit] = useState<MetaRateLimitSnapshot | null>(null);
  const [marketingTier, setMarketingTier] = useState<"development" | "standard">("development");
  const [partnerships, setPartnerships] = useState<BrandedContentGrantRecord[]>([]);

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
    }, 4000);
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
        if (adsRes.data.adAccounts[0]) {
          const fallbackAccountId = adsRes.data.adAccounts[0].adAccountId;
          setWAdAccountId((prev) => prev || fallbackAccountId);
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
        setErrorMsg(null);
        showToast(event.data?.message || "Meta Ad Account connected to Selliboo.");
        void refresh();
      } else if (event.data?.type === "OJA_META_OAUTH_ERROR") {
        setConnectingAds(false);
        setErrorMsg(event.data?.message || "Meta Ads sign-in did not complete.");
      }
    };
    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, [refresh]);

  async function handleConnectAdAccount() {
    setConnectingAds(true);
    setErrorMsg(null);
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

  async function handleSyncAccounts() {
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await syncMetaAdAccountsClient();
      if (!res.ok) {
        setErrorMsg(res.error || "Could not sync ad accounts.");
        return;
      }
      await refresh();
      showToast("Meta Ad Accounts synced.");
    } finally {
      setBusy(false);
    }
  }

  async function handleCreatePausedCampaign(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErrorMsg(null);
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
    setErrorMsg(null);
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
    setErrorMsg(null);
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
        setErrorMsg(res.structuredError?.remediation || res.error || "Action blocked.");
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
    setErrorMsg(null);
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
    setErrorMsg(null);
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

  return (
    <AppShell
      title="Ads Manager"
      intro="Create PAUSED Meta campaigns with spend confirmation guardrails and boost eligible creator partnerships."
      headerAction={
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={connectingAds}
            onClick={() => void handleConnectAdAccount()}
            className="btn btn-ghost btn-sm gap-1.5"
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
            disabled={busy}
            onClick={() => void handleSyncAccounts()}
            className="btn btn-ghost btn-sm gap-1.5"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${busy ? "animate-spin" : ""}`} />
            <span>Sync Ad Accounts</span>
          </button>
          <button
            type="button"
            onClick={() => setShowWizard((v) => !v)}
            className="btn btn-primary btn-sm gap-1.5"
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
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#6039F5] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#4C26DC]"
          >
            <span>Open Meta Ads sign-in</span>
            <ExternalLink className="h-3.5 w-3.5" />
          </a>
        </div>
      )}

      {errorMsg && (
        <div className="mb-4 flex items-start gap-2 rounded-xl border border-[#FECDCA] bg-[#FEF3F2] px-4 py-3 text-sm text-[#B42318]">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{errorMsg}</span>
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
              ? "Standard access verified; owner confirmation modal required for spend activation."
              : "Development tier enforces PAUSED-first creation until Meta approves Marketing Standard Access."}
          </p>
        </div>

        <div className="card p-4">
          <div className="text-xs font-semibold text-[#524E6E]">Authorized Ad Accounts</div>
          <div className="mt-1 text-lg font-bold text-[#16132B] tabular-nums">
            {adAccounts.length}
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
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#6039F5] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#4C26DC] disabled:opacity-60"
              >
                {connectingAds ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Link2 className="h-3 w-3" />
                )}
                <span>{connectingAds ? "Connecting…" : "Connect Meta Ad Account"}</span>
              </button>
            </div>
          ) : adAccounts.length === 1 ? (
            <p className="mt-1 truncate text-xs text-[#524E6E]">
              {adAccounts[0]!.name} ({adAccounts[0]!.currency})
            </p>
          ) : (
            <div className="mt-1.5">
              <label htmlFor="active-ad-account-select" className="sr-only">
                Active Ad Account
              </label>
              <select
                id="active-ad-account-select"
                value={wAdAccountId || adAccounts[0]!.adAccountId}
                onChange={(e) => setWAdAccountId(e.target.value)}
                className="w-full rounded-lg border border-[#C6C0DE] bg-white px-2.5 py-1.5 text-xs font-medium text-[#16132B]"
              >
                {adAccounts.map((acc) => (
                  <option key={acc.adAccountId} value={acc.adAccountId}>
                    {acc.name} ({acc.currency})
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
            ["campaigns", `Campaigns (${campaigns.length})`, Megaphone],
            ["partnerships", `Creator Partnerships (${partnerships.length})`, Users],
            ["audit", `Ad Spend Audit Log (${audits.length})`, ShieldAlert],
          ] as const
        ).map(([key, label, Icon]) => (
          <button
            key={key}
            type="button"
            onClick={() => setTab(key)}
            className={`inline-flex min-h-[38px] items-center gap-2 rounded-xl px-4 text-xs font-bold transition-colors ${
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
                Daily Budget (NGN)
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
              {campaigns.map((c) => {
                const cSets = adSets.filter((s) => s.campaignId === c.id);
                const cAds = ads.filter((a) => a.campaignId === c.id);
                const dailyNaira = Math.round(c.dailyBudgetMinor / 100);
                return (
                  <tr key={c.id}>
                    <td>
                      <div className="font-semibold text-[#16132B]">{c.name}</div>
                      <div className="font-mono text-[11px] text-[#524E6E]">
                        {c.adAccountId} · {c.metaCampaignId || "Local PAUSED draft"}
                      </div>
                    </td>
                    <td>
                      <div className="text-xs font-semibold text-[#16132B]">{c.objective}</div>
                      <div className="text-xs text-[#524E6E]">
                        {cSets.length} ad set · {cAds.length} ad
                      </div>
                    </td>
                    <td className="font-mono text-sm font-semibold text-[#16132B] tabular-nums">
                      {naira(dailyNaira)}/day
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
                            setBudgetDraft(dailyNaira);
                            setAckSpend(false);
                            setSpendConfirm({
                              entityType: "campaign",
                              entityId: c.id,
                              entityName: c.name,
                              action: "update_budget",
                              dailyBudgetNaira: dailyNaira,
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
                              setBudgetDraft(dailyNaira);
                              setAckSpend(false);
                              setSpendConfirm({
                                entityType: "campaign",
                                entityId: c.id,
                                entityName: c.name,
                                action: "activate",
                                dailyBudgetNaira: dailyNaira,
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
              {!loading && campaigns.length === 0 && (
                <tr>
                  <td colSpan={6} className="py-10 text-center text-sm text-[#524E6E]">
                    No campaigns yet. Click <strong>New PAUSED Campaign</strong> to build your first
                    Meta campaign safely.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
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
            </p>

            {spendConfirm.action === "update_budget" ? (
              <div className="mt-4">
                <label className="block text-xs font-semibold text-[#16132B] mb-1">
                  New Daily Budget (NGN)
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
                <strong className="font-mono">{naira(spendConfirm.dailyBudgetNaira)}/day</strong>{" "}
                from your connected ad account.
              </div>
            )}

            <label className="mt-4 flex cursor-pointer items-start gap-2.5 text-xs text-[#16132B]">
              <input
                type="checkbox"
                checked={ackSpend}
                onChange={(e) => setAckSpend(e.target.checked)}
                className="mt-0.5 h-4 w-4 accent-[#6039F5]"
              />
              <span>
                I confirm this ad spend cap (
                {naira(
                  spendConfirm.action === "update_budget"
                    ? budgetDraft
                    : spendConfirm.dailyBudgetNaira,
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
                disabled={!ackSpend || busy}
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
    </AppShell>
  );
}
