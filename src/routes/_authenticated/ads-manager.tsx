import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  ChevronRight,
  CreditCard,
  ExternalLink,
  Filter,
  History,
  Link2,
  Loader2,
  Megaphone,
  PauseCircle,
  Pencil,
  PlayCircle,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  ShieldCheck,
  Star,
  Trash2,
  Users,
  Wallet,
  X,
} from "lucide-react";
import { AppShell } from "@/components/app-shell";
import { MfaStepUpModal } from "@/components/mfa-step-up-modal";
import type { MfaChallengeDetail } from "@/lib/mfa-security";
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
  buildMetaPaymentSettingsUrl,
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
    return "bg-[#ECFDF3] text-[#166534]";
  }
  if (tone === "error") {
    return "bg-[#FEF3F2] text-[#B42318]";
  }
  return "bg-[#FFFBEB] text-[#92400E]";
}

function formatObjectiveLabel(objective: MetaCampaignEntity["objective"]): string {
  switch (objective) {
    case "OUTCOME_SALES":
      return "Sales";
    case "OUTCOME_LEADS":
      return "Leads";
    case "OUTCOME_ENGAGEMENT":
      return "Engagement";
    case "OUTCOME_TRAFFIC":
      return "Traffic";
    default:
      return objective;
  }
}

function AdsManagerPage() {
  const [tab, setTab] = useState<"campaigns" | "partnerships">("campaigns");
  const [accountsDrawerOpen, setAccountsDrawerOpen] = useState(false);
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
  const [campaignSearch, setCampaignSearch] = useState<string>("");
  const [disconnectTarget, setDisconnectTarget] = useState<MetaAdAccountRecord | null>(null);

  // Paused-first campaign wizard drawer/modal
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
  const [partnershipModalOpen, setPartnershipModalOpen] = useState(false);
  const [mfaChallenge, setMfaChallenge] = useState<MfaChallengeDetail | null>(null);
  const pendingMfaRetryRef = useRef<(() => Promise<void>) | null>(null);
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

  useEffect(() => {
    if (
      !accountsDrawerOpen &&
      !showWizard &&
      !spendConfirm &&
      !disconnectTarget &&
      !partnershipModalOpen
    ) {
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setAccountsDrawerOpen(false);
        setShowWizard(false);
        setSpendConfirm(null);
        setDisconnectTarget(null);
        setPartnershipModalOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [accountsDrawerOpen, showWizard, spendConfirm, disconnectTarget, partnershipModalOpen]);

  const refresh = useCallback(async (opts?: { silent?: boolean }) => {
    if (!opts?.silent) setLoading(true);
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
      if (!opts?.silent) setLoading(false);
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
        void refresh({ silent: true });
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
            void refresh({ silent: true });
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
      await refresh({ silent: true });
      showToast(adAccountId ? `Synced ${adAccountId} from Meta.` : "Meta Ad Accounts synced.");
    } finally {
      setSyncingAccountId(null);
      setBusy(false);
    }
  }

  async function handleSetDefaultAdAccount(adAccountId: string) {
    const prevAccounts = adAccounts;
    const prevSelected = wAdAccountId;
    const chosen = prevAccounts.find((a) => a.adAccountId === adAccountId);
    clearError();
    setWAdAccountId(adAccountId);
    setAdAccounts((cur) => cur.map((a) => ({ ...a, selected: a.adAccountId === adAccountId })));
    try {
      const res = await setDefaultMetaAdAccountClient(adAccountId);
      if (!res.ok) {
        setAdAccounts(prevAccounts);
        setWAdAccountId(prevSelected);
        setErrorMsg(res.error || "Could not set default Ad Account.");
        return;
      }
      if (res.data?.adAccounts) {
        setAdAccounts(res.data.adAccounts);
      }
      showToast(`Default Ad Account set to ${chosen?.name || adAccountId}.`);
    } catch {
      setAdAccounts(prevAccounts);
      setWAdAccountId(prevSelected);
      setErrorMsg("Could not set default Ad Account.");
    }
  }

  async function handleConfirmDisconnectAccount() {
    if (!disconnectTarget) return;
    const target = disconnectTarget;
    const prevAccounts = adAccounts;
    const prevSelected = wAdAccountId;
    const prevFilter = campaignAccountFilter;

    clearError();
    setDisconnectTarget(null);
    const optimisticRemaining = prevAccounts.filter((a) => a.adAccountId !== target.adAccountId);
    setAdAccounts(optimisticRemaining);
    if (campaignAccountFilter === target.adAccountId) {
      setCampaignAccountFilter("");
    }
    if (wAdAccountId === target.adAccountId) {
      const nextDefault = optimisticRemaining.find((a) => a.selected) ?? optimisticRemaining[0];
      setWAdAccountId(nextDefault?.adAccountId ?? "");
    }
    showToast(
      `Removed Ad Account "${target.name}". Your Facebook, Instagram, and WhatsApp inbox channels remain connected.`,
    );

    try {
      const res = await disconnectMetaAdAccountClient(target.adAccountId);
      if (!res.ok) {
        setAdAccounts(prevAccounts);
        setWAdAccountId(prevSelected);
        setCampaignAccountFilter(prevFilter);
        setErrorMsg(res.error || "Could not remove Ad Account.");
        return;
      }
      if (res.data?.adAccounts) {
        setAdAccounts(res.data.adAccounts);
      }
    } catch {
      setAdAccounts(prevAccounts);
      setWAdAccountId(prevSelected);
      setCampaignAccountFilter(prevFilter);
      setErrorMsg("Could not remove Ad Account.");
    }
  }

  async function submitPausedCampaign() {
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
      if (res.mfaDetail) {
        pendingMfaRetryRef.current = submitPausedCampaign;
        setMfaChallenge(res.mfaDetail);
        return;
      }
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

  async function handleCreatePausedCampaign(e: React.FormEvent) {
    e.preventDefault();
    await submitPausedCampaign();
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
      if (res.mfaDetail) {
        pendingMfaRetryRef.current = handleConfirmSpendAction;
        setMfaChallenge(res.mfaDetail);
        return;
      }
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
      setPartnershipModalOpen(false);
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

  const eligibleGrants = useMemo(
    () =>
      partnerships.filter((g) => g.grantStatus === "active" && g.allowlistStatus === "eligible"),
    [partnerships],
  );
  const defaultAdAccount = useMemo(
    () => adAccounts.find((a) => a.selected) ?? adAccounts[0],
    [adAccounts],
  );
  const defaultBillingSummary = useMemo(
    () => (defaultAdAccount ? computeAdAccountBillingSummary(defaultAdAccount) : null),
    [defaultAdAccount],
  );
  const defaultStatusInfo = useMemo(
    () =>
      defaultAdAccount
        ? describeMetaAdAccountStatus(
            defaultAdAccount.accountStatus,
            defaultAdAccount.disableReason,
          )
        : null,
    [defaultAdAccount],
  );
  const accountsWithBillingIssues = useMemo(
    () => adAccounts.filter((a) => !checkAdAccountBillingReadiness(a).ready),
    [adAccounts],
  );

  const visibleCampaigns = useMemo(() => {
    const q = campaignSearch.trim().toLowerCase();
    return campaigns.filter((c) => {
      if (campaignAccountFilter && c.adAccountId !== campaignAccountFilter) return false;
      if (!q) return true;
      return (
        c.name.toLowerCase().includes(q) ||
        c.adAccountId.toLowerCase().includes(q) ||
        c.objective.toLowerCase().includes(q)
      );
    });
  }, [campaigns, campaignAccountFilter, campaignSearch]);

  const campaignStats = useMemo(() => {
    let active = 0;
    let paused = 0;
    let totalDailyMinor = 0;
    for (const c of campaigns) {
      if (c.status === "ACTIVE") {
        active++;
        totalDailyMinor += c.dailyBudgetMinor;
      } else {
        paused++;
      }
    }
    return {
      total: campaigns.length,
      active,
      paused,
      totalDailyMinor,
      currency: defaultAdAccount?.currency || campaigns[0]?.currency || "NGN",
    };
  }, [campaigns, defaultAdAccount]);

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
      intro="Manage connected Meta ad accounts and direct billing, launch PAUSED campaigns safely, and boost Creator Partnerships."
      inlineHeaderAction
      compactHeader
      headerAction={
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setAccountsDrawerOpen(true)}
            aria-label={`Ad Accounts & Billing (${adAccounts.length})`}
            title="Ad Accounts & Billing"
            className="relative inline-flex h-10 w-10 items-center justify-center rounded-xl border border-[#E5E2F5] bg-white text-[#16132B] shadow-2xs transition-colors hover:border-[#C6C0DE] hover:bg-[#FAF9FE]"
          >
            <Wallet size={17} aria-hidden="true" />
            {adAccounts.length > 0 && (
              <span
                className={`absolute -right-1 -top-1 inline-flex h-4 min-w-[16px] items-center justify-center rounded-full px-1 text-[10px] font-bold text-white tabular-nums ${
                  accountsWithBillingIssues.length > 0 ? "bg-[#B42318]" : "bg-[#16132B]"
                }`}
              >
                {adAccounts.length}
              </span>
            )}
          </button>

          <Link
            to="/ads-manager/audit"
            aria-label={`Ad Spend Audit Log (${audits.length})`}
            title="Ad Spend Audit Log"
            className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-[#E5E2F5] bg-white text-[#16132B] shadow-2xs transition-colors hover:border-[#C6C0DE] hover:bg-[#FAF9FE]"
          >
            <History size={17} aria-hidden="true" />
          </Link>

          <button
            type="button"
            disabled={busy || syncingAccountId !== null}
            onClick={() => void handleSyncAccounts()}
            aria-label="Sync Ad Accounts"
            title="Sync Ad Accounts"
            className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-[#E5E2F5] bg-white text-[#16132B] shadow-2xs transition-colors hover:border-[#C6C0DE] hover:bg-[#FAF9FE] disabled:opacity-60"
          >
            <RefreshCw
              size={17}
              className={busy ? "animate-spin text-[#6039F5]" : ""}
              aria-hidden="true"
            />
          </button>

          <button
            type="button"
            onClick={() => {
              setTab("campaigns");
              setShowWizard(true);
            }}
            aria-label="New PAUSED Campaign"
            title="New PAUSED Campaign"
            className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-[#6039F5] text-white shadow-2xs transition-colors hover:bg-[#4C26DC] sm:w-auto sm:gap-1.5 sm:px-3.5"
          >
            <Plus size={17} aria-hidden="true" />
            <span className="hidden text-xs font-semibold sm:inline">New Campaign</span>
          </button>
        </div>
      }
    >
      {toastMsg && (
        <div
          role="status"
          aria-live="polite"
          className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-[#BBF7D0] bg-[#ECFDF3] px-4 py-2.5 text-xs sm:text-sm font-medium text-[#166534]"
        >
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{toastMsg}</span>
          </div>
          <button
            type="button"
            onClick={() => setToastMsg(null)}
            aria-label="Dismiss notification"
            className="text-[#166534]/75 hover:text-[#166534]"
          >
            <X size={15} />
          </button>
        </div>
      )}

      {oauthFallbackUrl && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#DDD6FE] bg-[#F5F3FF] px-4 py-3 text-xs sm:text-sm text-[#312E81]">
          <span>Popup blocked by browser. Continue Meta Ads sign-in in a new tab:</span>
          <a
            href={oauthFallbackUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#6039F5] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#4C26DC] whitespace-nowrap shrink-0"
          >
            <span>Open Meta Ads sign-in</span>
            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
          </a>
        </div>
      )}

      {errorMsg && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#FECDCA] bg-[#FEF3F2] px-4 py-3 text-xs sm:text-sm text-[#B42318]">
          <div className="flex items-start gap-2">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{errorMsg}</span>
          </div>
          {errorBillingUrl && (
            <a
              href={errorBillingUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#B42318] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#912018] whitespace-nowrap shrink-0"
            >
              <CreditCard className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Add Funds</span>
              <ExternalLink className="h-3 w-3" aria-hidden="true" />
            </a>
          )}
        </div>
      )}

      {/* Executive Overview Strip: 2x2 Compact Grid (Account Balance, Campaigns, Tier, API Quota) */}
      <section aria-label="Ads Manager overview" className="mb-4 grid grid-cols-2 gap-2 sm:gap-2.5">
        {/* Active Ad Account & Live Balance Card */}
        <div className="flex min-w-0 flex-col justify-between rounded-xl border border-[#E5E2F5] bg-white p-2.5 sm:p-3">
          <div className="flex items-start justify-between gap-1.5">
            <div className="min-w-0">
              <p className="truncate text-[10px] font-semibold uppercase tracking-wide text-[#524E6E]">
                {defaultAdAccount && defaultBillingSummary
                  ? defaultBillingSummary.balanceLabel
                  : "Ad Account Balance"}
              </p>
              {loading ? (
                <div className="mt-1 h-5 w-20 animate-pulse rounded bg-[#F1EFF9]" />
              ) : defaultAdAccount && defaultBillingSummary ? (
                <div className="mt-0.5 flex flex-wrap items-baseline gap-1.5">
                  <p className="truncate text-base font-bold text-[#16132B] tabular-nums sm:text-lg">
                    {defaultBillingSummary.primaryBalanceMinor !== undefined
                      ? formatAdCurrencyMinor(
                          defaultBillingSummary.primaryBalanceMinor,
                          defaultAdAccount.currency,
                        )
                      : "Sync needed"}
                  </p>
                  {defaultStatusInfo && (
                    <span
                      className={`rounded px-1.5 py-0.5 text-[9px] font-bold ${getAccountStatusStyle(defaultStatusInfo.tone)}`}
                    >
                      {defaultStatusInfo.shortLabel}
                    </span>
                  )}
                </div>
              ) : (
                <p className="mt-0.5 text-sm font-bold text-[#16132B]">Not connected</p>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-1">
              {defaultAdAccount && (
                <a
                  href={buildMetaBillingHubUrl(defaultAdAccount.adAccountId)}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label="Add funds in Meta direct billing"
                  title="Add Funds (Direct Billing)"
                  className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-[#F2EEFE] text-[#4C26DC] transition-colors hover:bg-[#E7DFFE] sm:h-8 sm:w-8"
                >
                  <CreditCard size={14} aria-hidden="true" />
                </a>
              )}
              <button
                type="button"
                onClick={() => setAccountsDrawerOpen(true)}
                aria-label="Manage Ad Accounts"
                title="Open Ad Accounts Drawer"
                className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-[#E5E2F5] bg-[#FAF9FE] text-[#16132B] transition-colors hover:border-[#C6C0DE] sm:h-8 sm:w-8"
              >
                <ChevronRight size={14} aria-hidden="true" />
              </button>
            </div>
          </div>

          <div className="mt-1.5 flex items-center justify-between gap-1.5 border-t border-[#F1EFF9] pt-1.5 text-[10px] text-[#524E6E] sm:text-[11px]">
            {defaultAdAccount ? (
              <>
                <span className="truncate font-medium text-[#16132B]">
                  {defaultAdAccount.name} · {defaultAdAccount.currency}
                </span>
                <span className="shrink-0 tabular-nums">
                  Spent{" "}
                  {formatAdCurrencyMinor(
                    defaultAdAccount.amountSpentMinor,
                    defaultAdAccount.currency,
                  )}
                </span>
              </>
            ) : (
              <button
                type="button"
                disabled={connectingAds}
                onClick={() => void handleConnectAdAccount()}
                className="inline-flex items-center gap-1 truncate font-semibold text-[#6039F5] hover:underline disabled:opacity-60"
              >
                {connectingAds ? (
                  <Loader2 size={12} className="shrink-0 animate-spin" aria-hidden="true" />
                ) : (
                  <Link2 size={12} className="shrink-0" aria-hidden="true" />
                )}
                <span className="truncate">
                  {connectingAds ? "Connecting…" : "Connect Ad Account"}
                </span>
              </button>
            )}
          </div>
        </div>

        {/* Campaigns Summary Card */}
        <div className="flex min-w-0 flex-col justify-between rounded-xl border border-[#E5E2F5] bg-white p-2.5 sm:p-3">
          <div>
            <p className="truncate text-[10px] font-semibold uppercase tracking-wide text-[#524E6E]">
              Campaigns
            </p>
            <p className="mt-0.5 text-base font-bold text-[#16132B] tabular-nums sm:text-lg">
              {loading ? "—" : campaignStats.total}
            </p>
          </div>
          <div className="mt-1.5 flex items-center justify-between gap-1.5 border-t border-[#F1EFF9] pt-1.5 text-[10px] text-[#524E6E] tabular-nums sm:text-[11px]">
            <span className="truncate">
              <strong className="text-[#166534]">{campaignStats.active}</strong> active ·{" "}
              <strong className="text-[#92400E]">{campaignStats.paused}</strong> paused
            </span>
            <span className="shrink-0">
              {formatAdCurrencyMinor(campaignStats.totalDailyMinor, campaignStats.currency)}/d
            </span>
          </div>
        </div>

        {/* Marketing API Tier Card */}
        <div className="flex min-w-0 flex-col justify-between rounded-xl border border-[#E5E2F5] bg-white p-2.5 sm:p-3">
          <div>
            <div className="flex items-center justify-between gap-1.5">
              <p className="truncate text-[10px] font-semibold uppercase tracking-wide text-[#524E6E]">
                API Access Tier
              </p>
              <ShieldCheck
                size={14}
                className={`shrink-0 ${marketingTier === "standard" ? "text-[#166534]" : "text-[#92400E]"}`}
                aria-hidden="true"
              />
            </div>
            <p className="mt-0.5 truncate text-base font-bold capitalize text-[#16132B] sm:text-lg">
              {marketingTier}
            </p>
          </div>
          <p className="mt-1.5 truncate border-t border-[#F1EFF9] pt-1.5 text-[10px] text-[#524E6E] sm:text-[11px]">
            {marketingTier === "standard" ? "Live activation enabled" : "PAUSED-first sandbox"}
          </p>
        </div>

        {/* Rate Limit & Utilization Card */}
        <div className="flex min-w-0 flex-col justify-between rounded-xl border border-[#E5E2F5] bg-white p-2.5 sm:p-3">
          <div>
            <div className="flex items-center justify-between gap-1.5">
              <p className="truncate text-[10px] font-semibold uppercase tracking-wide text-[#524E6E]">
                API Utilization
              </p>
              <span className="shrink-0 text-[11px] font-bold text-[#16132B] tabular-nums">
                {rateLimit?.adAccountUtilPct ?? 0}%
              </span>
            </div>
            <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[#F1EFF9]">
              <div
                className="h-full rounded-full bg-[#6039F5] transition-[width]"
                style={{
                  width: `${Math.min(100, Math.max(2, rateLimit?.adAccountUtilPct ?? 0))}%`,
                }}
              />
            </div>
          </div>
          <p className="mt-1.5 truncate border-t border-[#F1EFF9] pt-1.5 text-[10px] text-[#524E6E] tabular-nums sm:text-[11px]">
            App {rateLimit?.callCountPct ?? 0}% · CPU {rateLimit?.totalCpuTimePct ?? 0}%
          </p>
        </div>
      </section>

      {/* Clean 2-Tab Navigation (Campaigns & Creator Partnerships) + Quick Links */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[#E5E2F5] bg-white p-1.5">
        <div
          className="grid w-full grid-cols-2 items-center gap-1 sm:flex sm:w-auto"
          role="tablist"
          aria-label="Ads Manager sections"
        >
          <button
            type="button"
            role="tab"
            aria-selected={tab === "campaigns"}
            onClick={() => setTab("campaigns")}
            className={`inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl px-3.5 text-xs font-bold transition-colors whitespace-nowrap sm:min-h-[36px] sm:rounded-lg ${
              tab === "campaigns"
                ? "bg-[#16132B] text-white"
                : "text-[#524E6E] hover:text-[#16132B]"
            }`}
          >
            <Megaphone size={14} aria-hidden="true" />
            <span>Campaigns ({campaigns.length})</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "partnerships"}
            onClick={() => setTab("partnerships")}
            className={`inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl px-3.5 text-xs font-bold transition-colors whitespace-nowrap sm:min-h-[36px] sm:rounded-lg ${
              tab === "partnerships"
                ? "bg-[#16132B] text-white"
                : "text-[#524E6E] hover:text-[#16132B]"
            }`}
          >
            <Users size={14} aria-hidden="true" />
            <span>Partnerships ({partnerships.length})</span>
          </button>
        </div>

        <div className="hidden items-center gap-1.5 pr-1 sm:flex">
          <button
            type="button"
            onClick={() => setAccountsDrawerOpen(true)}
            className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg px-2.5 text-xs font-semibold text-[#524E6E] transition-colors hover:bg-[#F7F6FC] hover:text-[#16132B]"
          >
            <Wallet size={14} className="text-[#6039F5]" aria-hidden="true" />
            <span>Ad Accounts ({adAccounts.length})</span>
          </button>
          <Link
            to="/ads-manager/audit"
            className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg px-2.5 text-xs font-semibold text-[#524E6E] transition-colors hover:bg-[#F7F6FC] hover:text-[#16132B]"
          >
            <History size={14} className="text-[#6039F5]" aria-hidden="true" />
            <span>Audit Log ({audits.length})</span>
          </Link>
        </div>
      </div>

      {/* Campaigns View */}
      {tab === "campaigns" && (
        <div className="space-y-3">
          {/* Compact Search + Account Filter Bar */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-[180px]">
              <Search
                size={15}
                aria-hidden="true"
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[#7B7699]"
              />
              <input
                type="search"
                value={campaignSearch}
                onChange={(e) => setCampaignSearch(e.target.value)}
                placeholder="Search campaigns..."
                aria-label="Search campaigns"
                className="field !min-h-[42px] !pl-9 !text-sm"
              />
            </div>

            {adAccounts.length > 0 && (
              <div className="flex items-center gap-1.5">
                <label htmlFor="campaign-account-filter" className="sr-only">
                  Filter by Ad Account
                </label>
                <div className="relative">
                  <Filter
                    size={13}
                    aria-hidden="true"
                    className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[#6039F5]"
                  />
                  <select
                    id="campaign-account-filter"
                    value={campaignAccountFilter}
                    onChange={(e) => setCampaignAccountFilter(e.target.value)}
                    className="min-h-[42px] rounded-xl border border-[#C6C0DE] bg-white pl-8 pr-7 text-xs font-semibold text-[#16132B]"
                  >
                    <option value="">All Accounts ({campaigns.length})</option>
                    {adAccounts.map((acc) => (
                      <option key={acc.adAccountId} value={acc.adAccountId}>
                        {acc.name}
                      </option>
                    ))}
                  </select>
                </div>
                {campaignAccountFilter && (
                  <button
                    type="button"
                    onClick={() => setCampaignAccountFilter("")}
                    aria-label="Clear account filter"
                    title="Clear filter"
                    className="inline-flex h-[42px] w-[42px] items-center justify-center rounded-xl border border-[#E5E2F5] bg-white text-[#524E6E] hover:text-[#16132B]"
                  >
                    <X size={15} aria-hidden="true" />
                  </button>
                )}
              </div>
            )}
          </div>

          {loading ? (
            <div className="space-y-2.5" aria-busy="true" aria-label="Loading campaigns">
              {[1, 2, 3].map((idx) => (
                <div
                  key={idx}
                  className="animate-pulse rounded-2xl border border-[#E5E2F5] bg-white p-4"
                >
                  <div className="flex items-center justify-between gap-4">
                    <div className="h-4 w-44 rounded bg-[#F1EFF9]" />
                    <div className="h-5 w-16 rounded bg-[#F2EEFE]" />
                  </div>
                  <div className="mt-3 h-4 w-2/3 rounded bg-[#F7F6FC]" />
                </div>
              ))}
            </div>
          ) : visibleCampaigns.length === 0 ? (
            <div className="rounded-2xl border border-[#E5E2F5] bg-white p-8 text-center">
              <Megaphone size={28} className="mx-auto text-[#6039F5]" aria-hidden="true" />
              <p className="mt-3 text-sm font-bold text-[#16132B]">
                {campaignAccountFilter || campaignSearch
                  ? "No campaigns match your filter"
                  : "No campaigns created yet"}
              </p>
              <p className="mx-auto mt-1 max-w-md text-xs text-[#524E6E]">
                {campaignAccountFilter || campaignSearch
                  ? "Clear your filter to view all campaigns across your connected ad accounts."
                  : "All new campaigns start strictly PAUSED with zero spend until you confirm."}
              </p>
              <div className="mt-4 flex justify-center gap-2">
                {campaignAccountFilter || campaignSearch ? (
                  <button
                    type="button"
                    onClick={() => {
                      setCampaignAccountFilter("");
                      setCampaignSearch("");
                    }}
                    className="btn btn-ghost btn-sm text-xs"
                  >
                    Show all campaigns
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setShowWizard(true)}
                    className="btn btn-primary btn-sm gap-1.5 text-xs"
                  >
                    <Plus size={14} aria-hidden="true" />
                    <span>New PAUSED Campaign</span>
                  </button>
                )}
              </div>
            </div>
          ) : (
            <>
              {/* Mobile Campaign Cards (< md) */}
              <div className="space-y-2.5 md:hidden">
                {visibleCampaigns.map((c) => {
                  const cSets = adSets.filter((s) => s.campaignId === c.id);
                  const cAds = ads.filter((a) => a.campaignId === c.id);
                  const dailyMajor = Math.round(c.dailyBudgetMinor / 100);
                  const acc = adAccounts.find((a) => a.adAccountId === c.adAccountId);
                  const billingCheck = checkAdAccountBillingReadiness(acc, c.dailyBudgetMinor);
                  return (
                    <article
                      key={c.id}
                      className="rounded-2xl border border-[#E5E2F5] bg-white p-4 space-y-3"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <h2 className="truncate text-sm font-bold text-[#16132B]">{c.name}</h2>
                            <span
                              className={`rounded-md px-2 py-0.5 text-[10px] font-bold ${
                                c.status === "ACTIVE"
                                  ? "bg-[#ECFDF3] text-[#166534]"
                                  : "bg-[#FEF3C7] text-[#92400E]"
                              }`}
                            >
                              {c.status}
                            </span>
                          </div>
                          <p className="mt-0.5 truncate font-mono text-[11px] text-[#524E6E]">
                            {acc?.name || c.adAccountId} · {formatObjectiveLabel(c.objective)} ·{" "}
                            {cSets.length} set · {cAds.length} ad
                          </p>
                        </div>

                        <a
                          href={buildMetaAdsManagerUrl(c.adAccountId)}
                          target="_blank"
                          rel="noopener noreferrer"
                          aria-label={`Open ${c.name} in Meta Ads Manager`}
                          title="Open in Meta Ads Manager"
                          className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[#E5E2F5] bg-[#FAF9FE] text-[#524E6E] hover:text-[#16132B]"
                        >
                          <ExternalLink size={15} aria-hidden="true" />
                        </a>
                      </div>

                      <div className="grid grid-cols-3 gap-2 rounded-xl bg-[#F7F6FC] p-2.5 text-center">
                        <div>
                          <span className="block text-[10px] font-semibold text-[#524E6E]">
                            Daily Cap
                          </span>
                          <span className="text-xs font-bold text-[#16132B] tabular-nums">
                            {formatAdCurrencyMinor(c.dailyBudgetMinor, c.currency)}
                          </span>
                        </div>
                        <div>
                          <span className="block text-[10px] font-semibold text-[#524E6E]">
                            Impressions
                          </span>
                          <span className="text-xs font-bold text-[#16132B] tabular-nums">
                            {c.impressions.toLocaleString()}
                          </span>
                        </div>
                        <div>
                          <span className="block text-[10px] font-semibold text-[#524E6E]">
                            Clicks
                          </span>
                          <span className="text-xs font-bold text-[#16132B] tabular-nums">
                            {c.clicks.toLocaleString()}
                          </span>
                        </div>
                      </div>

                      {c.status !== "ACTIVE" && !billingCheck.ready && (
                        <div className="flex items-center justify-between gap-2 rounded-xl border border-[#FECDCA] bg-[#FEF3F2] px-3 py-2 text-[11px] font-semibold text-[#B42318]">
                          <span className="truncate">Billing attention needed</span>
                          {billingCheck.billingUrl && (
                            <a
                              href={billingCheck.billingUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex shrink-0 items-center gap-1 underline"
                            >
                              Add Funds
                              <ExternalLink size={11} aria-hidden="true" />
                            </a>
                          )}
                        </div>
                      )}

                      <div className="flex items-center justify-end gap-2 border-t border-[#F1EFF9] pt-2.5">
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
                          aria-label={`Edit budget for ${c.name}`}
                          className="inline-flex min-h-[40px] flex-1 items-center justify-center gap-1.5 rounded-xl border border-[#E5E2F5] bg-white px-3 text-xs font-semibold text-[#16132B] hover:bg-[#FAF9FE]"
                        >
                          <Pencil size={14} aria-hidden="true" />
                          <span>Budget</span>
                        </button>

                        {c.status === "ACTIVE" ? (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handlePauseCampaign(c.id)}
                            aria-label={`Pause ${c.name}`}
                            className="inline-flex min-h-[40px] flex-1 items-center justify-center gap-1.5 rounded-xl border border-[#FDE68A] bg-[#FFFBEB] px-3 text-xs font-semibold text-[#92400E]"
                          >
                            <PauseCircle size={15} aria-hidden="true" />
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
                            aria-label={`Activate ${c.name}`}
                            className="inline-flex min-h-[40px] flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#6039F5] px-3 text-xs font-semibold text-white hover:bg-[#4C26DC]"
                          >
                            <PlayCircle size={15} aria-hidden="true" />
                            <span>Activate</span>
                          </button>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>

              {/* Tablet & Desktop Campaign Table (md+) */}
              <div className="hidden overflow-x-auto rounded-2xl border border-[#E5E2F5] bg-white md:block">
                <table>
                  <thead>
                    <tr>
                      <th>Campaign</th>
                      <th>Objective</th>
                      <th className="text-right">Daily Budget</th>
                      <th>Status</th>
                      <th className="text-right">Performance</th>
                      <th className="text-right">Actions</th>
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
                        <tr key={c.id} className="hover:bg-[#FAF9FE]">
                          <td>
                            <div className="font-semibold text-[#16132B]">{c.name}</div>
                            <div className="font-mono text-[11px] text-[#524E6E]">
                              {acc?.name || c.adAccountId} ·{" "}
                              {c.metaCampaignId || "Local PAUSED draft"}
                            </div>
                            {c.status !== "ACTIVE" && !billingCheck.ready && (
                              <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] font-semibold text-[#B42318]">
                                <span>Billing attention needed</span>
                                {billingCheck.billingUrl && (
                                  <a
                                    href={billingCheck.billingUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex items-center gap-0.5 underline"
                                  >
                                    Add Funds ↗
                                  </a>
                                )}
                              </div>
                            )}
                          </td>
                          <td>
                            <div className="text-xs font-semibold text-[#16132B]">
                              {formatObjectiveLabel(c.objective)}
                            </div>
                            <div className="text-[11px] text-[#524E6E]">
                              {cSets.length} set · {cAds.length} ad
                            </div>
                          </td>
                          <td className="text-right font-mono text-sm font-semibold text-[#16132B] tabular-nums">
                            {formatAdCurrencyMinor(c.dailyBudgetMinor, c.currency)}/d
                          </td>
                          <td>
                            <span
                              className={`inline-block rounded-md px-2 py-0.5 text-[11px] font-bold ${
                                c.status === "ACTIVE"
                                  ? "bg-[#ECFDF3] text-[#166534]"
                                  : "bg-[#FEF3C7] text-[#92400E]"
                              }`}
                            >
                              {c.status}
                            </span>
                          </td>
                          <td className="text-right text-xs text-[#524E6E] tabular-nums">
                            {c.impressions.toLocaleString()} impr · {c.clicks.toLocaleString()}{" "}
                            clicks
                          </td>
                          <td className="whitespace-nowrap text-right">
                            <div className="inline-flex items-center gap-1.5">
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
                                aria-label={`Edit daily budget for ${c.name}`}
                                title="Edit Budget"
                                className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-[#E5E2F5] bg-white text-[#524E6E] hover:border-[#C6C0DE] hover:text-[#16132B]"
                              >
                                <Pencil size={14} aria-hidden="true" />
                              </button>

                              {c.status === "ACTIVE" ? (
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => void handlePauseCampaign(c.id)}
                                  aria-label={`Pause ${c.name}`}
                                  title="Pause Campaign"
                                  className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-[#FDE68A] bg-[#FFFBEB] text-[#92400E] hover:bg-[#FEF3C7]"
                                >
                                  <PauseCircle size={15} aria-hidden="true" />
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
                                  aria-label={`Activate ${c.name}`}
                                  title="Activate Campaign"
                                  className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-[#6039F5] text-white hover:bg-[#4C26DC]"
                                >
                                  <PlayCircle size={15} aria-hidden="true" />
                                </button>
                              )}

                              <a
                                href={buildMetaAdsManagerUrl(c.adAccountId)}
                                target="_blank"
                                rel="noopener noreferrer"
                                aria-label={`Open ${c.name} in Meta Ads Manager`}
                                title="Open in Meta Ads Manager"
                                className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-[#E5E2F5] bg-white text-[#524E6E] hover:border-[#C6C0DE] hover:text-[#16132B]"
                              >
                                <ExternalLink size={14} aria-hidden="true" />
                              </a>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      )}

      {/* Creator Partnerships View */}
      {tab === "partnerships" && (
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2 rounded-2xl border border-[#E5E2F5] bg-white px-4 py-3">
            <div className="min-w-0">
              <h2 className="text-sm font-bold text-[#16132B]">Creator Partnerships</h2>
              <p className="truncate text-xs text-[#524E6E]">
                Manage creator ad boost permissions and launch Partnership Ads.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setPartnershipModalOpen(true)}
              aria-label="Request partnership permission"
              className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-[#6039F5] px-3.5 text-xs font-semibold text-white hover:bg-[#4C26DC] whitespace-nowrap shrink-0"
            >
              <Plus size={15} aria-hidden="true" />
              <span>Request</span>
            </button>
          </div>

          {partnerships.length === 0 ? (
            <div className="rounded-2xl border border-[#E5E2F5] bg-white p-8 text-center">
              <Users size={28} className="mx-auto text-[#6039F5]" aria-hidden="true" />
              <p className="mt-3 text-sm font-bold text-[#16132B]">
                No creator partnership grants yet
              </p>
              <p className="mx-auto mt-1 max-w-md text-xs text-[#524E6E]">
                Request ad boost access from a creator&apos;s tagged Facebook or Instagram post
                before launching Partnership Ads.
              </p>
              <button
                type="button"
                onClick={() => setPartnershipModalOpen(true)}
                className="btn btn-primary btn-sm mt-4 gap-1.5 text-xs"
              >
                <Plus size={14} aria-hidden="true" />
                <span>Request Permission</span>
              </button>
            </div>
          ) : (
            <>
              {/* Mobile Partnership Cards (< md) */}
              <div className="space-y-2.5 md:hidden">
                {partnerships.map((g) => (
                  <article
                    key={g.id}
                    className="rounded-2xl border border-[#E5E2F5] bg-white p-4 space-y-2.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="truncate text-sm font-bold text-[#16132B]">
                            {g.creatorHandle}
                          </span>
                          <span
                            className={`rounded-md px-2 py-0.5 text-[10px] font-bold ${
                              g.grantStatus === "active"
                                ? "bg-[#ECFDF3] text-[#166534]"
                                : g.grantStatus === "revoked"
                                  ? "bg-[#FEF3F2] text-[#B42318]"
                                  : "bg-[#FEF3C7] text-[#92400E]"
                            }`}
                          >
                            {g.grantStatus}
                          </span>
                        </div>
                        <p className="mt-0.5 font-mono text-[11px] text-[#524E6E]">
                          {g.contentId} · {g.brandPageName}
                        </p>
                      </div>
                    </div>

                    <p className="line-clamp-2 text-xs text-[#524E6E]">{g.captionPreview}</p>

                    <div className="flex items-center justify-end gap-2 border-t border-[#F1EFF9] pt-2.5">
                      {g.grantStatus !== "active" && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handlePartnershipStatus(g.id, "approve_sandbox")}
                          aria-label={`Sandbox approve ${g.creatorHandle}`}
                          className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-[#E5E2F5] bg-white px-3 text-xs font-semibold text-[#16132B]"
                        >
                          <CheckCircle2 size={14} className="text-[#166534]" aria-hidden="true" />
                          <span>Approve</span>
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
                          className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-[#6039F5] px-3 text-xs font-semibold text-white"
                        >
                          <Megaphone size={14} aria-hidden="true" />
                          <span>Boost PAUSED</span>
                        </button>
                      )}
                      {g.grantStatus !== "revoked" && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handlePartnershipStatus(g.id, "revoke")}
                          aria-label={`Revoke ${g.creatorHandle}`}
                          title="Revoke"
                          className="inline-flex h-[38px] w-[38px] items-center justify-center rounded-xl border border-[#FECDCA] bg-[#FEF3F2] text-[#B42318]"
                        >
                          <Ban size={14} aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  </article>
                ))}
              </div>

              {/* Tablet & Desktop Partnerships Table (md+) */}
              <div className="hidden overflow-x-auto rounded-2xl border border-[#E5E2F5] bg-white md:block">
                <table>
                  <thead>
                    <tr>
                      <th>Creator & Content</th>
                      <th>Status & Allowlist</th>
                      <th className="text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {partnerships.map((g) => (
                      <tr key={g.id} className="hover:bg-[#FAF9FE]">
                        <td>
                          <div className="font-semibold text-[#16132B]">{g.creatorHandle}</div>
                          <div className="font-mono text-[11px] text-[#524E6E]">
                            {g.contentId} · {g.brandPageName}
                          </div>
                          <p className="mt-1 max-w-xl truncate text-xs text-[#524E6E]">
                            {g.captionPreview}
                          </p>
                        </td>
                        <td>
                          <span
                            className={`inline-block rounded-md px-2 py-0.5 text-[11px] font-bold ${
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
                          <div className="inline-flex items-center gap-1.5">
                            {g.grantStatus !== "active" && (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() =>
                                  void handlePartnershipStatus(g.id, "approve_sandbox")
                                }
                                aria-label={`Sandbox approve ${g.creatorHandle}`}
                                title="Sandbox Approve"
                                className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-[#E5E2F5] bg-white text-[#166534] hover:bg-[#ECFDF3]"
                              >
                                <CheckCircle2 size={15} aria-hidden="true" />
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
                                aria-label={`Boost ${g.creatorHandle} as PAUSED campaign`}
                                title="Boost as PAUSED"
                                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-[#6039F5] px-3 text-xs font-semibold text-white hover:bg-[#4C26DC]"
                              >
                                <Megaphone size={14} aria-hidden="true" />
                                <span>Boost</span>
                              </button>
                            )}
                            {g.grantStatus !== "revoked" && (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void handlePartnershipStatus(g.id, "revoke")}
                                aria-label={`Revoke ${g.creatorHandle}`}
                                title="Revoke"
                                className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-[#FECDCA] bg-white text-[#B42318] hover:bg-[#FEF3F2]"
                              >
                                <Ban size={14} aria-hidden="true" />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      )}

      {/* RIGHT DRAWER: Ad Accounts & Direct Meta Billing */}
      {accountsDrawerOpen && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-[#16132B]/45 backdrop-blur-[2px]"
          onClick={() => setAccountsDrawerOpen(false)}
        >
          <aside
            role="dialog"
            aria-modal="true"
            aria-labelledby="ad-accounts-drawer-title"
            onClick={(e) => e.stopPropagation()}
            className="flex h-full max-h-dvh w-full flex-col bg-white shadow-2xl sm:max-w-lg"
          >
            {/* Sticky Drawer Header */}
            <div className="flex items-center justify-between gap-3 border-b border-[#E5E2F5] px-5 py-4">
              <div className="min-w-0">
                <h2
                  id="ad-accounts-drawer-title"
                  className="truncate text-base font-bold text-[#16132B]"
                >
                  Ad Accounts &amp; Billing
                </h2>
                <p className="text-xs text-[#524E6E] tabular-nums">
                  {adAccounts.length} connected · Direct Meta Billing
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  disabled={busy || syncingAccountId !== null}
                  onClick={() => void handleSyncAccounts()}
                  aria-label="Sync all ad accounts"
                  title="Sync All"
                  className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-[#E5E2F5] bg-[#FAF9FE] text-[#16132B] hover:border-[#C6C0DE] disabled:opacity-60"
                >
                  <RefreshCw
                    size={15}
                    className={busy ? "animate-spin text-[#6039F5]" : ""}
                    aria-hidden="true"
                  />
                </button>
                <button
                  type="button"
                  disabled={connectingAds}
                  onClick={() => void handleConnectAdAccount()}
                  aria-label={
                    adAccounts.length > 0
                      ? "Add or reconnect Ad Account"
                      : "Connect Meta Ad Account"
                  }
                  title={adAccounts.length > 0 ? "Add / Reconnect Account" : "Connect Account"}
                  className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-[#6039F5] text-white hover:bg-[#4C26DC] disabled:opacity-60"
                >
                  {connectingAds ? (
                    <Loader2 size={15} className="animate-spin" aria-hidden="true" />
                  ) : (
                    <Link2 size={15} aria-hidden="true" />
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setAccountsDrawerOpen(false)}
                  aria-label="Close Ad Accounts drawer"
                  className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-[#E5E2F5] bg-white text-[#524E6E] hover:text-[#16132B]"
                >
                  <X size={16} aria-hidden="true" />
                </button>
              </div>
            </div>

            {/* Scrollable Drawer Body */}
            <div className="flex-1 space-y-4 overflow-y-auto p-4 sm:p-5">
              <div className="rounded-xl border border-[#E5E2F5] bg-[#FAF9FE] p-3.5 text-xs text-[#524E6E]">
                <p className="font-bold text-[#16132B]">Direct Meta Billing</p>
                <p className="mt-1 leading-relaxed">
                  Payments go straight to Meta on your own Ad Account (PayU Naira prepaid top-up,
                  Verve, Mastercard, or USD card). Tap <strong>Add Funds</strong> to enter your
                  deposit amount and payment method directly in Meta Billing.
                </p>
              </div>

              {adAccounts.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-[#C6C0DE] p-8 text-center">
                  <Wallet size={28} className="mx-auto text-[#6039F5]" aria-hidden="true" />
                  <p className="mt-3 text-sm font-bold text-[#16132B]">
                    No Meta Ad Accounts connected
                  </p>
                  <p className="mt-1 text-xs text-[#524E6E]">
                    Connect an Ad Account to inspect live balances, payment methods, and launch
                    PAUSED campaigns. Your inbox channels stay untouched.
                  </p>
                  <button
                    type="button"
                    disabled={connectingAds}
                    onClick={() => void handleConnectAdAccount()}
                    className="btn btn-primary btn-sm mt-4 gap-1.5 text-xs"
                  >
                    <Link2 size={14} aria-hidden="true" />
                    <span>Connect Meta Ad Account</span>
                  </button>
                </div>
              ) : (
                adAccounts.map((acc) => {
                  const statusInfo = describeMetaAdAccountStatus(
                    acc.accountStatus,
                    acc.disableReason,
                  );
                  const billingSummary = computeAdAccountBillingSummary(acc);
                  const billingReadiness = checkAdAccountBillingReadiness(acc);
                  const billingUrl = buildMetaBillingHubUrl(acc.adAccountId);
                  const paymentSettingsUrl = buildMetaPaymentSettingsUrl(acc.adAccountId);
                  const adsManagerUrl = buildMetaAdsManagerUrl(acc.adAccountId);
                  const linkedCampaignCount = campaigns.filter(
                    (c) => c.adAccountId === acc.adAccountId,
                  ).length;
                  const isSyncingThis = syncingAccountId === acc.adAccountId;

                  return (
                    <div
                      key={acc.adAccountId}
                      className="rounded-2xl border border-[#E5E2F5] bg-white p-4 space-y-3"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="truncate text-sm font-bold text-[#16132B]">
                              {acc.name}
                            </h3>
                            {acc.selected && (
                              <Star
                                size={13}
                                className="fill-[#6039F5] text-[#6039F5]"
                                aria-label="Default Ad Account"
                              />
                            )}
                            <span
                              className={`rounded-md px-2 py-0.5 text-[10px] font-bold ${getAccountStatusStyle(statusInfo.tone)}`}
                            >
                              {statusInfo.label}
                            </span>
                          </div>
                          <p className="mt-0.5 truncate font-mono text-[11px] text-[#524E6E]">
                            {acc.adAccountId} · {acc.currency} · {acc.timezoneName}
                          </p>
                        </div>

                        <a
                          href={billingUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-xl bg-[#6039F5] px-3 text-xs font-semibold text-white hover:bg-[#4C26DC] whitespace-nowrap"
                        >
                          <CreditCard size={13} aria-hidden="true" />
                          <span>Add Funds</span>
                          <ExternalLink size={11} aria-hidden="true" />
                        </a>
                      </div>

                      <div className="grid grid-cols-2 gap-3 rounded-xl bg-[#F7F6FC] p-3 text-xs">
                        <div>
                          <span className="block text-[10px] font-semibold uppercase tracking-wide text-[#524E6E]">
                            {billingSummary.balanceLabel}
                          </span>
                          <span className="mt-0.5 block text-sm font-bold text-[#16132B] tabular-nums">
                            {billingSummary.primaryBalanceMinor !== undefined
                              ? formatAdCurrencyMinor(
                                  billingSummary.primaryBalanceMinor,
                                  acc.currency,
                                )
                              : "Sync needed"}
                          </span>
                        </div>

                        <div>
                          <span className="block text-[10px] font-semibold uppercase tracking-wide text-[#524E6E]">
                            Amount Spent
                          </span>
                          <span className="mt-0.5 block text-sm font-bold text-[#16132B] tabular-nums">
                            {formatAdCurrencyMinor(acc.amountSpentMinor, acc.currency)}
                          </span>
                        </div>

                        <div>
                          <span className="block text-[10px] font-semibold uppercase tracking-wide text-[#524E6E]">
                            Spend Cap
                          </span>
                          <span className="mt-0.5 block font-semibold text-[#16132B] tabular-nums">
                            {acc.spendCapNairaOrMinor && acc.spendCapNairaOrMinor > 0
                              ? formatAdCurrencyMinor(acc.spendCapNairaOrMinor, acc.currency)
                              : "No cap set"}
                          </span>
                        </div>

                        <div>
                          <span className="block text-[10px] font-semibold uppercase tracking-wide text-[#524E6E]">
                            Payment Method
                          </span>
                          <span
                            className={`mt-0.5 block truncate font-semibold ${
                              acc.hasPaymentMethod === false ? "text-[#B42318]" : "text-[#16132B]"
                            }`}
                          >
                            {acc.fundingSourceDisplay
                              ? acc.fundingSourceDisplay
                              : acc.hasPaymentMethod === true
                                ? "Attached"
                                : acc.hasPaymentMethod === false
                                  ? "Missing"
                                  : "Sync to check"}
                          </span>
                        </div>
                      </div>

                      {(!billingReadiness.ready || billingReadiness.warning) && (
                        <div
                          className={`flex items-start justify-between gap-2 rounded-xl border px-3 py-2 text-[11px] ${
                            !billingReadiness.ready
                              ? "border-[#FECDCA] bg-[#FEF3F2] text-[#B42318]"
                              : "border-[#FDE68A] bg-[#FFFBEB] text-[#92400E]"
                          }`}
                        >
                          <span>{billingReadiness.blockingReason || billingReadiness.warning}</span>
                          <a
                            href={billingUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="shrink-0 font-bold underline"
                          >
                            Billing ↗
                          </a>
                        </div>
                      )}

                      {/* Compact Icon Action Bar */}
                      <div className="flex items-center justify-between gap-1 border-t border-[#F1EFF9] pt-2.5">
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            disabled={busy || acc.selected}
                            onClick={() => void handleSetDefaultAdAccount(acc.adAccountId)}
                            aria-label={
                              acc.selected ? "Default account" : `Set ${acc.name} as default`
                            }
                            title={acc.selected ? "Default Account" : "Set as Default"}
                            className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-[#E5E2F5] bg-white text-[#524E6E] hover:text-[#16132B] disabled:opacity-60"
                          >
                            <Star
                              size={15}
                              className={acc.selected ? "fill-[#6039F5] text-[#6039F5]" : ""}
                              aria-hidden="true"
                            />
                          </button>

                          <button
                            type="button"
                            disabled={busy || isSyncingThis}
                            onClick={() => void handleSyncAccounts(acc.adAccountId)}
                            aria-label={`Sync ${acc.name}`}
                            title="Refresh / Sync Account"
                            className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-[#E5E2F5] bg-white text-[#524E6E] hover:text-[#16132B] disabled:opacity-60"
                          >
                            <RefreshCw
                              size={15}
                              className={isSyncingThis ? "animate-spin text-[#6039F5]" : ""}
                              aria-hidden="true"
                            />
                          </button>

                          <button
                            type="button"
                            onClick={() => {
                              setCampaignAccountFilter(acc.adAccountId);
                              setTab("campaigns");
                              setAccountsDrawerOpen(false);
                            }}
                            aria-label={`Filter campaigns for ${acc.name} (${linkedCampaignCount})`}
                            title={`Filter Campaigns (${linkedCampaignCount})`}
                            className="inline-flex h-9 items-center gap-1 rounded-lg border border-[#E5E2F5] bg-white px-2 text-[11px] font-semibold text-[#524E6E] hover:text-[#16132B]"
                          >
                            <Filter size={13} aria-hidden="true" />
                            <span className="tabular-nums">{linkedCampaignCount}</span>
                          </button>

                          <a
                            href={paymentSettingsUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            aria-label={`Payment settings for ${acc.name}`}
                            title="Payment Method Settings"
                            className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-[#E5E2F5] bg-white text-[#524E6E] hover:text-[#16132B]"
                          >
                            <Settings2 size={15} aria-hidden="true" />
                          </a>

                          <a
                            href={adsManagerUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            aria-label={`Open ${acc.name} in Meta Ads Manager`}
                            title="Open in Meta Ads Manager"
                            className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-[#E5E2F5] bg-white text-[#524E6E] hover:text-[#16132B]"
                          >
                            <ExternalLink size={15} aria-hidden="true" />
                          </a>
                        </div>

                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => setDisconnectTarget(acc)}
                          aria-label={`Disconnect ${acc.name}`}
                          title="Remove / Disconnect Account"
                          className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-[#FECDCA] bg-[#FEF3F2] text-[#B42318] hover:bg-[#FEE4E2]"
                        >
                          <Trash2 size={15} aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </aside>
        </div>
      )}

      {/* SLIDE-OVER / MODAL: Create PAUSED Campaign */}
      {showWizard && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-[#16132B]/45 backdrop-blur-[2px]"
          onClick={() => setShowWizard(false)}
        >
          <form
            onSubmit={handleCreatePausedCampaign}
            onClick={(e) => e.stopPropagation()}
            className="flex h-full max-h-dvh w-full flex-col bg-white shadow-2xl sm:max-w-lg"
          >
            <div className="flex items-center justify-between gap-3 border-b border-[#E5E2F5] px-5 py-4">
              <div>
                <h2 className="text-base font-bold text-[#16132B]">New PAUSED Campaign</h2>
                <p className="text-xs text-[#524E6E]">
                  Starts strictly PAUSED with zero spend until explicitly confirmed.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowWizard(false)}
                aria-label="Close campaign builder"
                className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-[#E5E2F5] bg-[#FAF9FE] text-[#524E6E] hover:text-[#16132B]"
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>

            <div className="flex-1 space-y-4 overflow-y-auto p-5">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-[#16132B]">
                    Ad Account
                  </label>
                  <select
                    value={wAdAccountId}
                    onChange={(e) => setWAdAccountId(e.target.value)}
                    className="field text-sm"
                    required
                  >
                    {adAccounts.length === 0 ? (
                      <option value="act_sandbox">Sandbox Ad Account</option>
                    ) : (
                      adAccounts.map((acc) => (
                        <option key={acc.adAccountId} value={acc.adAccountId}>
                          {acc.name} ({acc.currency})
                        </option>
                      ))
                    )}
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-semibold text-[#16132B]">
                    Objective
                  </label>
                  <select
                    value={wObjective}
                    onChange={(e) =>
                      setWObjective(e.target.value as MetaCampaignEntity["objective"])
                    }
                    className="field text-sm"
                  >
                    <option value="OUTCOME_SALES">Outcome Sales</option>
                    <option value="OUTCOME_LEADS">Outcome Leads</option>
                    <option value="OUTCOME_ENGAGEMENT">Outcome Engagement</option>
                    <option value="OUTCOME_TRAFFIC">Outcome Traffic</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-[#16132B]">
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

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-[#16132B]">
                    Daily Budget (
                    {adAccounts.find((a) => a.adAccountId === wAdAccountId)?.currency || "NGN"})
                  </label>
                  <input
                    type="number"
                    min={500}
                    step={500}
                    required
                    value={wDailyBudgetNaira}
                    onChange={(e) =>
                      setWDailyBudgetNaira(Math.max(500, Number(e.target.value) || 500))
                    }
                    className="field text-sm tabular-nums"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-semibold text-[#16132B]">
                    Ad Set Name
                  </label>
                  <input
                    required
                    value={wAdSetName}
                    onChange={(e) => setWAdSetName(e.target.value)}
                    className="field text-sm"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-[#16132B]">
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

              <div>
                <label className="mb-1 block text-xs font-semibold text-[#16132B]">
                  Ad Headline
                </label>
                <input
                  required
                  value={wHeadline}
                  onChange={(e) => setWHeadline(e.target.value)}
                  className="field text-sm"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-[#16132B]">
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

              <div>
                <label className="mb-1 block text-xs font-semibold text-[#16132B]">
                  Primary Copy
                </label>
                <textarea
                  required
                  rows={3}
                  value={wPrimaryText}
                  onChange={(e) => setWPrimaryText(e.target.value)}
                  className="field text-sm"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-[#E5E2F5] px-5 py-4">
              <button
                type="button"
                onClick={() => setShowWizard(false)}
                className="btn btn-ghost btn-sm"
              >
                Cancel
              </button>
              <button type="submit" disabled={busy} className="btn btn-primary btn-sm">
                {busy ? "Creating PAUSED…" : "Create as PAUSED"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* MODAL / SHEET: Request Creator Partnership Permission */}
      {partnershipModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#16132B]/45 p-4 backdrop-blur-[2px]"
          onClick={() => setPartnershipModalOpen(false)}
        >
          <form
            onSubmit={handleRequestPartnership}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl bg-white p-5 shadow-2xl space-y-3.5"
          >
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-base font-bold text-[#16132B]">Request Partnership Permission</h2>
              <button
                type="button"
                onClick={() => setPartnershipModalOpen(false)}
                aria-label="Close partnership modal"
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#E5E2F5] bg-[#FAF9FE] text-[#524E6E]"
              >
                <X size={15} aria-hidden="true" />
              </button>
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-[#16132B]">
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

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="mb-1 block text-xs font-semibold text-[#16132B]">Platform</label>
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
                <label className="mb-1 block text-xs font-semibold text-[#16132B]">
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
              <label className="mb-1 block text-xs font-semibold text-[#16132B]">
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
              <label className="mb-1 block text-xs font-semibold text-[#16132B]">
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

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setPartnershipModalOpen(false)}
                className="btn btn-ghost btn-sm"
              >
                Cancel
              </button>
              <button type="submit" disabled={busy} className="btn btn-primary btn-sm">
                {busy ? "Sending…" : "Send Request"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Owner Spend & Activation Confirmation Modal */}
      {spendConfirm && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#16132B]/50 p-4 backdrop-blur-[2px]"
          onClick={() => {
            setSpendConfirm(null);
            setAckSpend(false);
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl"
          >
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
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>Ad Account Billing &amp; Status Check Failed</span>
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
                      <CreditCard className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Add Funds</span>
                      <ExternalLink className="h-3 w-3" aria-hidden="true" />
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
                        aria-hidden="true"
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
                      Add Funds ↗
                    </a>
                  )}
                </div>
              )}

            {spendConfirm.action === "update_budget" ? (
              <div className="mt-4">
                <label className="mb-1 block text-xs font-semibold text-[#16132B]">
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
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#16132B]/50 p-4 backdrop-blur-[2px]"
          onClick={() => setDisconnectTarget(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl"
          >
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
          if (next) {
            void next();
          }
        }}
      />
    </AppShell>
  );
}
