import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import {
  AlertTriangle,
  Ban,
  BarChart3,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CreditCard,
  ExternalLink,
  Filter,
  History,
  Layers,
  Link2,
  Loader2,
  Megaphone,
  PauseCircle,
  Pencil,
  PlayCircle,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Settings2,
  ShieldCheck,
  Star,
  Trash2,
  Wallet,
  X,
} from "lucide-react";
import { AppShell } from "@/components/app-shell";
import { AdsReportingPanel } from "@/components/ads-reporting-panel";
import { startMetaOAuth } from "@/lib/storefront-sync";
import {
  createPausedAdCampaignClient,
  disconnectMetaAdAccountClient,
  fetchMetaAdsWorkspace,
  mutateAdEntityClient,
  resumePartialCampaignClient,
  rollbackPartialCampaignClient,
  setDefaultMetaAdAccountClient,
  syncMetaAdAccountsClient,
  syncMetaAdsHierarchyClient,
  updatePartialCampaignCreativeClient,
} from "@/lib/meta-sync";
import {
  buildMetaAdsManagerUrl,
  buildMetaBillingHubUrl,
  buildMetaPaymentSettingsUrl,
  checkAdAccountBillingReadiness,
  computeAdAccountBillingSummary,
  describeMetaAdAccountStatus,
  formatAdCurrencyMinor,
  getMetaCurrencyMinorFactor,
  majorBudgetToMinor,
  minorBudgetToMajor,
  type MetaAdAccountRecord,
  type MetaAdAuditAction,
  type MetaAdCallToActionType,
  type MetaAdEffectiveStatus,
  type MetaAdEntity,
  type MetaAdSetEntity,
  type MetaAssetRecord,
  type MetaCampaignEntity,
  type MetaRateLimitSnapshot,
} from "@/lib/meta-capabilities";
import {
  META_CTA_TYPES,
  META_OPTIMIZATION_GOALS,
  META_PUBLISHER_PLATFORMS,
  META_SPECIAL_AD_CATEGORIES,
  defaultOptimizationGoalForObjective,
  validateMetaAdCreationPolicy,
} from "@/lib/meta-ads";

export const Route = createFileRoute("/_authenticated/ads-manager")({
  head: () => ({
    meta: [
      { title: "Ads Manager · selliboo" },
      {
        name: "description",
        content:
          "Manage Meta ad accounts and direct Meta billing and create PAUSED business campaigns with spend safeguards.",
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
  minDailyBudgetMinor?: number | undefined;
  action: "activate" | "update_budget";
  dailyBudgetMajor: number;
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

function getEffectiveStatusStyle(effectiveStatus?: MetaAdEffectiveStatus | string): string {
  switch (effectiveStatus) {
    case "ACTIVE":
      return "bg-[#ECFDF3] text-[#166534]";
    case "DISAPPROVED":
    case "WITH_ISSUES":
    case "PENDING_BILLING_INFO":
      return "bg-[#FEF3F2] text-[#B42318]";
    case "PENDING_REVIEW":
    case "IN_PROCESS":
    case "PREAPPROVED":
      return "bg-[#EFF6FF] text-[#1D4ED8]";
    case "ARCHIVED":
    case "DELETED":
      return "bg-[#F1EFF9] text-[#524E6E]";
    default:
      return "bg-[#FEF3C7] text-[#92400E]";
  }
}

function formatEffectiveStatusLabel(
  status: string,
  effectiveStatus?: MetaAdEffectiveStatus,
): string {
  if (!effectiveStatus || effectiveStatus === status || effectiveStatus === "UNKNOWN") {
    return status;
  }
  return effectiveStatus.replace(/_/g, " ");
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
  const [tab, setTab] = useState<"campaigns" | "reporting">("campaigns");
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
  const [assets, setAssets] = useState<MetaAssetRecord[]>([]);
  const [campaigns, setCampaigns] = useState<MetaCampaignEntity[]>([]);
  const [adSets, setAdSets] = useState<MetaAdSetEntity[]>([]);
  const [ads, setAds] = useState<MetaAdEntity[]>([]);
  const [audits, setAudits] = useState<MetaAdAuditAction[]>([]);
  const [rateLimit, setRateLimit] = useState<MetaRateLimitSnapshot | null>(null);
  const [marketingTier, setMarketingTier] = useState<"development" | "standard">("development");
  const [expandedCampaignIds, setExpandedCampaignIds] = useState<Record<string, boolean>>({});
  const [syncingCampaigns, setSyncingCampaigns] = useState(false);

  const [campaignAccountFilter, setCampaignAccountFilter] = useState<string>("");
  const [campaignSearch, setCampaignSearch] = useState<string>("");
  const [disconnectTarget, setDisconnectTarget] = useState<MetaAdAccountRecord | null>(null);

  // Paused-first campaign wizard drawer/modal
  const [showWizard, setShowWizard] = useState(false);
  const [wIdempotencyKey, setWIdempotencyKey] = useState("");
  const [wAdAccountId, setWAdAccountId] = useState("");
  const [wPageId, setWPageId] = useState("");
  const [wInstagramActorId, setWInstagramActorId] = useState("");
  const [wCampaignName, setWCampaignName] = useState("");
  const [wObjective, setWObjective] = useState<MetaCampaignEntity["objective"]>("OUTCOME_SALES");
  const [wSpecialCategory, setWSpecialCategory] = useState<string>("");
  const [wDailyBudgetMajor, setWDailyBudgetMajor] = useState(5000);
  const [wAdSetName, setWAdSetName] = useState("Lagos & Abuja Buyers 21-45");
  const [wOptimizationGoal, setWOptimizationGoal] =
    useState<(typeof META_OPTIMIZATION_GOALS)[number]>("LINK_CLICKS");
  const [wBillingEvent, setWBillingEvent] = useState<"IMPRESSIONS" | "LINK_CLICKS">("IMPRESSIONS");
  const [wCountriesInput, setWCountriesInput] = useState("NG");
  const [wAgeMin, setWAgeMin] = useState(21);
  const [wAgeMax, setWAgeMax] = useState(45);
  const [wGenders, setWGenders] = useState<number[]>([]);
  const [wAdvantagePlusPlacements, setWAdvantagePlusPlacements] = useState(true);
  const [wPlatforms, setWPlatforms] = useState<
    ("facebook" | "instagram" | "audience_network" | "messenger")[]
  >(["facebook", "instagram"]);
  const [wStartTime, setWStartTime] = useState("");
  const [wEndTime, setWEndTime] = useState("");
  const [wAdName, setWAdName] = useState("Primary Catalog Showcase");
  const [wHeadline, setWHeadline] = useState("Shop New Arrivals — Instant Paystack Checkout");
  const [wPrimaryText, setWPrimaryText] = useState(
    "Order directly from our verified Selliboo storefront with nationwide delivery.",
  );
  const [wDestinationUrl, setWDestinationUrl] = useState("https://selliboo.com.ng");
  const [wMediaUrl, setWMediaUrl] = useState("");
  const [wCtaType, setWCtaType] = useState<MetaAdCallToActionType>("SHOP_NOW");

  // Spend confirmation modal
  const [spendConfirm, setSpendConfirm] = useState<SpendConfirmState | null>(null);
  const [budgetDraft, setBudgetDraft] = useState(5000);
  const [ackSpend, setAckSpend] = useState(false);

  // Edit partial campaign creative modal
  const [editDraft, setEditDraft] = useState<{
    campaignId: string;
    campaignName: string;
    pageId: string;
    instagramActorId: string;
    adName: string;
    headline: string;
    primaryText: string;
    destinationUrl: string;
    mediaUrl: string;
    callToActionType: MetaAdCallToActionType;
  } | null>(null);
  const [rollbackTarget, setRollbackTarget] = useState<MetaCampaignEntity | null>(null);
  const [partialAction, setPartialAction] = useState<{
    campaignId: string;
    action: "resume" | "rollback";
  } | null>(null);
  const [partialStatusByCampaign, setPartialStatusByCampaign] = useState<
    Record<string, { tone: "error" | "success"; text: string }>
  >({});
  const errorBannerRef = useRef<HTMLDivElement | null>(null);

  function showToast(msg: string) {
    setToastMsg(msg);
    window.setTimeout(() => {
      setToastMsg((cur) => (cur === msg ? null : cur));
    }, 4500);
  }

  function showError(msg: string) {
    setErrorMsg(msg);
    window.requestAnimationFrame(() => {
      errorBannerRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    });
  }

  function clearError() {
    setErrorMsg(null);
    setErrorBillingUrl(null);
  }

  function openNewCampaignWizard() {
    const key =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? `cmp_idem_${crypto.randomUUID().slice(0, 16)}`
        : `cmp_idem_${Date.now().toString(36)}`;
    setWIdempotencyKey(key);
    const activeAcc = adAccounts.find((a) => a.adAccountId === wAdAccountId) ?? adAccounts[0];
    if (activeAcc) {
      const currency = activeAcc.currency || "NGN";
      const minMajor = activeAcc.minDailyBudgetMinor
        ? minorBudgetToMajor(activeAcc.minDailyBudgetMinor, currency)
        : getMetaCurrencyMinorFactor(currency) === 1
          ? 500
          : currency === "NGN"
            ? 5000
            : 10;
      setWDailyBudgetMajor((prev) => (prev > 0 ? prev : Math.max(1, Math.ceil(minMajor))));
    }
    setShowWizard(true);
  }

  useEffect(() => {
    if (
      !accountsDrawerOpen &&
      !showWizard &&
      !spendConfirm &&
      !disconnectTarget &&
      !editDraft &&
      !rollbackTarget
    ) {
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setAccountsDrawerOpen(false);
        setShowWizard(false);
        setSpendConfirm(null);
        setDisconnectTarget(null);
        setEditDraft(null);
        setRollbackTarget(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [accountsDrawerOpen, showWizard, spendConfirm, disconnectTarget, editDraft, rollbackTarget]);

  const refresh = useCallback(async (opts?: { silent?: boolean }) => {
    if (!opts?.silent) setLoading(true);
    try {
      const adsRes = await fetchMetaAdsWorkspace();
      if (adsRes.ok && adsRes.data) {
        setAdAccounts(adsRes.data.adAccounts);
        setAssets(adsRes.data.assets ?? []);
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
        const connectedPages = (adsRes.data.assets ?? []).filter(
          (a) => a.assetType === "facebook_page" && a.state !== "disconnected",
        );
        const firstPage = connectedPages.find((a) => a.selected) ?? connectedPages[0];
        if (firstPage) {
          setWPageId((prev) =>
            prev && connectedPages.some((p) => p.assetId === prev) ? prev : firstPage.assetId,
          );
        } else {
          setWPageId("");
        }
      } else if (adsRes.error) {
        setErrorMsg(adsRes.error);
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
      setSyncingCampaigns(true);
    }
    clearError();
    try {
      if (adAccountId) {
        const res = await syncMetaAdAccountsClient(adAccountId);
        if (!res.ok) {
          setErrorMsg(res.error || "Could not sync ad account.");
          return;
        }
        await refresh({ silent: true });
        showToast(`Synced ${adAccountId} from Meta.`);
        return;
      }

      const syncRes = await syncMetaAdsHierarchyClient({
        ...(campaignAccountFilter ? { adAccountId: campaignAccountFilter } : {}),
      });
      await refresh({ silent: true });
      if (!syncRes.ok) {
        setErrorMsg(syncRes.error || "Could not synchronize campaign status with Meta.");
        return;
      }
      const d = syncRes.data;
      showToast(
        d
          ? `Synced ${d.syncedCampaigns} campaigns · ${d.syncedAdSets} ad sets · ${d.syncedAds} ads from Meta${
              d.driftDetected > 0 ? ` (${d.driftDetected} status/budget changes reconciled)` : ""
            }.`
          : "Ads Manager synchronized with Meta.",
      );
    } finally {
      setSyncingAccountId(null);
      setSyncingCampaigns(false);
      setBusy(false);
    }
  }

  async function handleSyncSingleCampaign(campaignId: string) {
    setSyncingCampaigns(true);
    clearError();
    try {
      const res = await syncMetaAdsHierarchyClient({ campaignId });
      await refresh({ silent: true });
      if (!res.ok) {
        setErrorMsg(res.error || "Failed to retrieve live status from Meta.");
        return;
      }
      showToast("Verified latest campaign status & delivery metrics from Meta.");
    } finally {
      setSyncingCampaigns(false);
    }
  }

  async function handleResumePartialCampaign(campaignId: string) {
    setBusy(true);
    setPartialAction({ campaignId, action: "resume" });
    setPartialStatusByCampaign((prev) => {
      const next = { ...prev };
      delete next[campaignId];
      return next;
    });
    clearError();
    try {
      const res = await resumePartialCampaignClient(campaignId);
      if (!res.ok) {
        const message =
          res.structuredError?.message ||
          res.error ||
          "Meta rejected resuming this campaign setup.";
        setPartialStatusByCampaign((prev) => ({
          ...prev,
          [campaignId]: { tone: "error", text: message },
        }));
        showError(message);
        await refresh({ silent: true }).catch(() => {});
        return;
      }
      setPartialStatusByCampaign((prev) => {
        const next = { ...prev };
        delete next[campaignId];
        return next;
      });
      await refresh({ silent: true }).catch(() => {});
      showToast("Resumed and completed full PAUSED campaign hierarchy on Meta.");
    } catch (err) {
      const message =
        err instanceof Error && err.message
          ? `Resume failed: ${err.message}`
          : "Network error while resuming campaign setup on Meta. Please try again.";
      setPartialStatusByCampaign((prev) => ({
        ...prev,
        [campaignId]: { tone: "error", text: message },
      }));
      showError(message);
    } finally {
      setPartialAction(null);
      setBusy(false);
    }
  }

  function openEditDraftModal(campaign: MetaCampaignEntity) {
    const ad = ads.find((a) => a.campaignId === campaign.id);
    if (!ad) {
      setErrorMsg("Ad creative record not found for this campaign.");
      return;
    }
    if (ad.metaCreativeId || ad.metaAdId) {
      setErrorMsg("This creative is already published on Meta. Use Pause/Budget controls instead.");
      return;
    }
    clearError();
    setEditDraft({
      campaignId: campaign.id,
      campaignName: campaign.name,
      pageId: ad.pageId || campaign.pageId,
      instagramActorId: ad.instagramActorId || "",
      adName: ad.name,
      headline: ad.headline,
      primaryText: ad.primaryText,
      destinationUrl: ad.destinationUrl,
      mediaUrl: ad.mediaUrl || "",
      callToActionType: ad.callToActionType || "SHOP_NOW",
    });
  }

  async function handleSaveEditDraft(resumeAfter: boolean) {
    if (!editDraft) return;
    setBusy(true);
    clearError();
    try {
      const saveRes = await updatePartialCampaignCreativeClient(editDraft.campaignId, {
        campaignName: editDraft.campaignName.trim(),
        pageId: editDraft.pageId,
        instagramActorId: editDraft.instagramActorId,
        adName: editDraft.adName.trim(),
        headline: editDraft.headline.trim(),
        primaryText: editDraft.primaryText.trim(),
        destinationUrl: editDraft.destinationUrl.trim(),
        mediaUrl: editDraft.mediaUrl.trim(),
        callToActionType: editDraft.callToActionType,
      });
      if (!saveRes.ok) {
        setErrorMsg(saveRes.structuredError?.message || saveRes.error || "Could not save draft edits.");
        return;
      }
      const targetCampaignId = editDraft.campaignId;
      setEditDraft(null);
      if (resumeAfter) {
        const resumeRes = await resumePartialCampaignClient(targetCampaignId);
        await refresh({ silent: true });
        if (!resumeRes.ok) {
          setErrorMsg(resumeRes.structuredError?.message || resumeRes.error || "Saved edits, but Meta resume failed.");
          return;
        }
        showToast("Saved edits and completed PAUSED campaign hierarchy on Meta.");
        return;
      }
      await refresh({ silent: true });
      showToast("Draft setup updated. Click Resume Setup when ready.");
    } finally {
      setBusy(false);
    }
  }

  async function handleRollbackPartialCampaign(campaignId: string) {
    setBusy(true);
    setPartialAction({ campaignId, action: "rollback" });
    setPartialStatusByCampaign((prev) => {
      const next = { ...prev };
      delete next[campaignId];
      return next;
    });
    clearError();
    try {
      const res = await rollbackPartialCampaignClient(campaignId);
      if (!res.ok) {
        const message =
          res.structuredError?.message ||
          res.error ||
          "Could not archive this campaign on Meta. Local draft kept.";
        setRollbackTarget(null);
        setPartialStatusByCampaign((prev) => ({
          ...prev,
          [campaignId]: { tone: "error", text: message },
        }));
        showError(message);
        return;
      }
      setRollbackTarget(null);
      setPartialStatusByCampaign((prev) => {
        const next = { ...prev };
        delete next[campaignId];
        return next;
      });
      await refresh({ silent: true }).catch(() => {});
      showToast("Archived orphaned Meta objects and removed incomplete draft.");
    } catch (err) {
      const message =
        err instanceof Error && err.message
          ? `Rollback failed: ${err.message}`
          : "Network error while archiving on Meta. Local draft kept.";
      setRollbackTarget(null);
      setPartialStatusByCampaign((prev) => ({
        ...prev,
        [campaignId]: { tone: "error", text: message },
      }));
      showError(message);
    } finally {
      setPartialAction(null);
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

  async function handleCreatePausedCampaign(e: React.FormEvent) {
    e.preventDefault();
    const selectedAccount = adAccounts.find((a) => a.adAccountId === wAdAccountId) ?? adAccounts[0];
    if (!selectedAccount) {
      setErrorMsg("Connect a Meta Ad Account before creating a campaign.");
      return;
    }
    if (!wPageId) {
      setErrorMsg("Connect and select an authorized Facebook Page identity for ad creatives.");
      return;
    }

    const countries = wCountriesInput
      .split(/[,\s]+/)
      .map((c) => c.trim().toUpperCase())
      .filter((c) => /^[A-Z]{2}$/.test(c));
    const specialCategories = wSpecialCategory ? [wSpecialCategory] : [];
    const dailyBudgetMinor = majorBudgetToMinor(wDailyBudgetMajor, selectedAccount.currency);
    const schedulePayload =
      wStartTime || wEndTime
        ? {
            ...(wStartTime ? { startTime: new Date(wStartTime).toISOString() } : {}),
            ...(wEndTime ? { endTime: new Date(wEndTime).toISOString() } : {}),
          }
        : undefined;

    const payload = {
      ...(wIdempotencyKey ? { idempotencyKey: wIdempotencyKey } : {}),
      adAccountId: selectedAccount.adAccountId,
      pageId: wPageId,
      ...(wInstagramActorId ? { instagramActorId: wInstagramActorId } : {}),
      campaignName: wCampaignName.trim(),
      objective: wObjective,
      specialAdCategories: specialCategories,
      dailyBudgetMajor: wDailyBudgetMajor,
      dailyBudgetMinor,
      adSetName: wAdSetName.trim(),
      optimizationGoal: wOptimizationGoal,
      billingEvent: wBillingEvent,
      targeting: {
        countries: countries.length > 0 ? countries : ["NG"],
        ageMin: wSpecialCategory ? 18 : wAgeMin,
        ageMax: wSpecialCategory ? 65 : wAgeMax,
        genders: wSpecialCategory ? [] : wGenders,
        advantagePlusPlacements: wAdvantagePlusPlacements,
        ...(!wAdvantagePlusPlacements ? { publisherPlatforms: wPlatforms } : {}),
      },
      ...(schedulePayload ? { schedule: schedulePayload } : {}),
      adName: wAdName.trim(),
      headline: wHeadline.trim(),
      primaryText: wPrimaryText.trim(),
      destinationUrl: wDestinationUrl.trim(),
      ...(wMediaUrl.trim() ? { mediaUrl: wMediaUrl.trim() } : {}),
      callToActionType: wCtaType,
    };

    const preflight = validateMetaAdCreationPolicy({
      input: payload,
      adAccount: selectedAccount,
    });
    if (!preflight.valid) {
      setErrorMsg(preflight.issues[0] || "Advertising policy check failed.");
      return;
    }

    setBusy(true);
    clearError();
    try {
      const res = await createPausedAdCampaignClient(payload);
      if (!res.ok) {
        if (res.errorData?.partialFailure && res.errorData.campaign) {
          setShowWizard(false);
          await refresh({ silent: true });
          setExpandedCampaignIds((prev) => ({
            ...prev,
            [res.errorData!.campaign!.id]: true,
          }));
        }
        setErrorMsg(
          res.structuredError?.message || res.error || "Meta rejected campaign creation.",
        );
        return;
      }
      setShowWizard(false);
      setWCampaignName("");
      await refresh();
      if (res.data?.campaign) {
        setExpandedCampaignIds((prev) => ({ ...prev, [res.data!.campaign!.id]: true }));
      }
      showToast(
        res.data?.deduplicated
          ? "Returned existing idempotent Meta campaign hierarchy."
          : "Created complete PAUSED hierarchy on Meta (Campaign → Ad Set → Creative → Ad).",
      );
    } finally {
      setBusy(false);
    }
  }

  async function handlePauseEntity(
    entityType: "campaign" | "adset" | "ad",
    entityId: string,
    label: string,
  ) {
    setBusy(true);
    clearError();
    try {
      const res = await mutateAdEntityClient({
        entityType,
        entityId,
        action: "pause",
        confirmedSpendModal: false,
      });
      if (!res.ok) {
        setErrorMsg(res.structuredError?.message || res.error || `Could not pause ${label}.`);
        return;
      }
      await refresh({ silent: true });
      showToast(`Confirmed PAUSED on Meta for ${label}.`);
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmSpendAction() {
    if (!spendConfirm || !ackSpend) return;
    setBusy(true);
    clearError();
    const dailyBudgetMinor = majorBudgetToMinor(budgetDraft, spendConfirm.currency);
    try {
      const res = await mutateAdEntityClient({
        entityType: spendConfirm.entityType,
        entityId: spendConfirm.entityId,
        action: spendConfirm.action,
        ...(spendConfirm.action === "update_budget"
          ? {
              dailyBudgetMajor: budgetDraft,
              dailyBudgetMinor,
              expectedCurrency: spendConfirm.currency,
            }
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
      await refresh({ silent: true });
      showToast(
        spendConfirm.action === "activate"
          ? "Verified ACTIVE status on Meta with owner spend audit recorded."
          : `Verified daily budget update (${formatAdCurrencyMinor(dailyBudgetMinor, spendConfirm.currency)}) on Meta.`,
      );
    } finally {
      setBusy(false);
    }
  }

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

  const connectedFbPages = useMemo(
    () => assets.filter((a) => a.assetType === "facebook_page" && a.state !== "disconnected"),
    [assets],
  );
  const connectedIgAccounts = useMemo(
    () => assets.filter((a) => a.assetType === "instagram_account" && a.state !== "disconnected"),
    [assets],
  );
  const wizardAccount = useMemo(
    () => adAccounts.find((a) => a.adAccountId === wAdAccountId) ?? adAccounts[0],
    [adAccounts, wAdAccountId],
  );
  const wizardCurrency = wizardAccount?.currency || "NGN";
  const wizardMinMajor = useMemo(() => {
    if (wizardAccount?.minDailyBudgetMinor) {
      return minorBudgetToMajor(wizardAccount.minDailyBudgetMinor, wizardCurrency);
    }
    return getMetaCurrencyMinorFactor(wizardCurrency) === 1
      ? wizardCurrency === "JPY"
        ? 100
        : 500
      : wizardCurrency === "NGN"
        ? 500
        : 1;
  }, [wizardAccount, wizardCurrency]);

  const confirmAccount = spendConfirm
    ? adAccounts.find((a) => a.adAccountId === spendConfirm.adAccountId)
    : undefined;
  const confirmBillingCheck =
    spendConfirm && spendConfirm.action === "activate"
      ? checkAdAccountBillingReadiness(
          confirmAccount,
          majorBudgetToMinor(spendConfirm.dailyBudgetMajor, spendConfirm.currency),
        )
      : { ready: true };

  return (
    <AppShell
      title="Ads Manager"
      intro="Manage connected Meta ad accounts and direct billing, and launch PAUSED business campaigns safely."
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
            to="/ads-manager/reporting"
            aria-label="Ads Performance Reporting"
            title="Ads Performance Reporting"
            className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-[#E5E2F5] bg-white text-[#16132B] shadow-2xs transition-colors hover:border-[#C6C0DE] hover:bg-[#FAF9FE]"
          >
            <BarChart3 size={17} aria-hidden="true" />
          </Link>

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
            disabled={busy || syncingAccountId !== null || syncingCampaigns}
            onClick={() => void handleSyncAccounts()}
            aria-label="Sync Campaigns & Accounts with Meta"
            title="Sync with Meta"
            className="inline-flex h-10 items-center justify-center gap-1.5 rounded-xl border border-[#E5E2F5] bg-white px-3 text-xs font-semibold text-[#16132B] shadow-2xs transition-colors hover:border-[#C6C0DE] hover:bg-[#FAF9FE] disabled:opacity-60"
          >
            <RefreshCw
              size={15}
              className={syncingCampaigns || busy ? "animate-spin text-[#6039F5]" : ""}
              aria-hidden="true"
            />
            <span className="hidden sm:inline">Sync with Meta</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setTab("campaigns");
              openNewCampaignWizard();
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
        <div
          ref={errorBannerRef}
          role="alert"
          className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#FECDCA] bg-[#FEF3F2] px-4 py-3 text-xs sm:text-sm text-[#B42318]"
        >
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

      {/* Clean 2-Tab Navigation (Campaigns & Reporting) + Quick Links */}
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
            aria-selected={tab === "reporting"}
            onClick={() => setTab("reporting")}
            className={`inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl px-3.5 text-xs font-bold transition-colors whitespace-nowrap sm:min-h-[36px] sm:rounded-lg ${
              tab === "reporting"
                ? "bg-[#16132B] text-white"
                : "text-[#524E6E] hover:text-[#16132B]"
            }`}
          >
            <BarChart3 size={14} aria-hidden="true" />
            <span>Reporting</span>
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
            to="/ads-manager/reporting"
            className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg px-2.5 text-xs font-semibold text-[#524E6E] transition-colors hover:bg-[#F7F6FC] hover:text-[#16132B]"
          >
            <BarChart3 size={14} className="text-[#6039F5]" aria-hidden="true" />
            <span>Full Report</span>
          </Link>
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
                    onClick={() => openNewCampaignWizard()}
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
                  const acc = adAccounts.find((a) => a.adAccountId === c.adAccountId);
                  const currency = c.currency || acc?.currency || "NGN";
                  const dailyMajor = minorBudgetToMajor(c.dailyBudgetMinor, currency);
                  const billingCheck = checkAdAccountBillingReadiness(acc, c.dailyBudgetMinor);
                  const isPartial = c.creationStage === "partial_failure";
                  const isExpanded = Boolean(expandedCampaignIds[c.id]);
                  const effectiveLabel = formatEffectiveStatusLabel(c.status, c.effectiveStatus);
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
                              className={`rounded-md px-2 py-0.5 text-[10px] font-bold ${getEffectiveStatusStyle(
                                c.effectiveStatus || c.status,
                              )}`}
                            >
                              {effectiveLabel}
                            </span>
                            {isPartial && (
                              <span className="rounded-md bg-[#FEF3F2] px-2 py-0.5 text-[10px] font-bold text-[#B42318]">
                                Incomplete ({c.failedStage})
                              </span>
                            )}
                          </div>
                          <p className="mt-0.5 truncate font-mono text-[11px] text-[#524E6E]">
                            {acc?.name || c.adAccountId} · {formatObjectiveLabel(c.objective)} ·{" "}
                            {c.metaCampaignId || "Pending Meta ID"}
                          </p>
                        </div>

                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedCampaignIds((prev) => ({ ...prev, [c.id]: !prev[c.id] }))
                            }
                            aria-label={`Inspect hierarchy for ${c.name}`}
                            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[#E5E2F5] bg-[#FAF9FE] text-[#524E6E] hover:text-[#16132B]"
                          >
                            <Layers size={15} aria-hidden="true" />
                          </button>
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
                      </div>

                      {isPartial && (
                        <div className="space-y-2 rounded-xl border border-[#FECDCA] bg-[#FEF3F2] p-3 text-xs text-[#B42318]">
                          <p className="font-semibold">
                            Stopped at {c.failedStage}:{" "}
                            {c.failureMessage || "Remote setup incomplete"}
                          </p>
                          <div className="flex flex-wrap gap-2">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => openEditDraftModal(c)}
                              className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-[#C6C0DE] bg-white px-2.5 py-1.5 text-[11px] font-semibold text-[#16132B] hover:bg-[#F7F6FC] disabled:cursor-not-allowed disabled:opacity-60"
                            >
                              <Pencil size={12} aria-hidden="true" />
                              <span>Edit Setup</span>
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleResumePartialCampaign(c.id)}
                              className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-[#6039F5] px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-[#4C26DC] disabled:cursor-not-allowed disabled:opacity-60"
                            >
                              {partialAction?.campaignId === c.id &&
                              partialAction.action === "resume" ? (
                                <Loader2 size={12} className="animate-spin" aria-hidden="true" />
                              ) : (
                                <RotateCcw size={12} aria-hidden="true" />
                              )}
                              <span>
                                {partialAction?.campaignId === c.id &&
                                partialAction.action === "resume"
                                  ? "Resuming…"
                                  : "Resume Setup"}
                              </span>
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => setRollbackTarget(c)}
                              className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-[#FECDCA] bg-white px-2.5 py-1.5 text-[11px] font-semibold text-[#B42318] hover:bg-[#FEE4E2] disabled:cursor-not-allowed disabled:opacity-60"
                            >
                              {partialAction?.campaignId === c.id &&
                              partialAction.action === "rollback" ? (
                                <Loader2 size={12} className="animate-spin" aria-hidden="true" />
                              ) : (
                                <Trash2 size={12} aria-hidden="true" />
                              )}
                              <span>
                                {partialAction?.campaignId === c.id &&
                                partialAction.action === "rollback"
                                  ? "Archiving…"
                                  : "Rollback on Meta"}
                              </span>
                            </button>
                          </div>
                          {partialStatusByCampaign[c.id] && (
                            <p
                              role="alert"
                              className="rounded-lg border border-[#FECDCA] bg-white px-2.5 py-1.5 text-[11px] font-medium text-[#B42318]"
                            >
                              Last attempt: {partialStatusByCampaign[c.id]!.text}
                            </p>
                          )}
                        </div>
                      )}

                      <div className="grid grid-cols-3 gap-2 rounded-xl bg-[#F7F6FC] p-2.5 text-center">
                        <div>
                          <span className="block text-[10px] font-semibold text-[#524E6E]">
                            Daily Cap
                          </span>
                          <span className="text-xs font-bold text-[#16132B] tabular-nums">
                            {formatAdCurrencyMinor(c.dailyBudgetMinor, currency)}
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

                      {isExpanded && (
                        <div className="space-y-2 rounded-xl border border-[#E5E2F5] bg-[#FAF9FE] p-3 text-xs">
                          <p className="font-bold text-[#16132B]">
                            Ad Set &amp; Creative Hierarchy
                          </p>
                          {cSets.map((s) => (
                            <div
                              key={s.id}
                              className="rounded-lg border border-[#E5E2F5] bg-white p-2.5"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-semibold text-[#16132B]">{s.name}</span>
                                <span
                                  className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${getEffectiveStatusStyle(s.effectiveStatus || s.status)}`}
                                >
                                  {formatEffectiveStatusLabel(s.status, s.effectiveStatus)}
                                </span>
                              </div>
                              <p className="mt-0.5 font-mono text-[10px] text-[#524E6E]">
                                {s.metaAdSetId || "No Meta Ad Set ID"} · {s.optimizationGoal}
                              </p>
                              <p className="mt-1 text-[11px] text-[#524E6E]">
                                {s.targetingSummary}
                              </p>
                            </div>
                          ))}
                          {cAds.map((a) => (
                            <div
                              key={a.id}
                              className="rounded-lg border border-[#E5E2F5] bg-white p-2.5"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-semibold text-[#16132B]">{a.name}</span>
                                <span
                                  className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${getEffectiveStatusStyle(a.effectiveStatus || a.status)}`}
                                >
                                  {formatEffectiveStatusLabel(a.status, a.effectiveStatus)}
                                </span>
                              </div>
                              <p className="mt-0.5 font-mono text-[10px] text-[#524E6E]">
                                Ad: {a.metaAdId || "Pending"} · Creative:{" "}
                                {a.metaCreativeId || "Pending"}
                              </p>
                              <p className="mt-1 text-[11px] font-medium text-[#16132B]">
                                {a.headline}
                              </p>
                              <p className="truncate text-[11px] text-[#524E6E]">
                                {a.destinationUrl}
                              </p>
                            </div>
                          ))}
                        </div>
                      )}

                      {!isPartial && (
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
                                currency,
                                minDailyBudgetMinor: acc?.minDailyBudgetMinor,
                                action: "update_budget",
                                dailyBudgetMajor: dailyMajor,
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
                              onClick={() => void handlePauseEntity("campaign", c.id, c.name)}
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
                                  currency,
                                  minDailyBudgetMinor: acc?.minDailyBudgetMinor,
                                  action: "activate",
                                  dailyBudgetMajor: dailyMajor,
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
                      )}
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
                      <th>Meta Status</th>
                      <th className="text-right">Performance</th>
                      <th className="text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleCampaigns.flatMap((c) => {
                      const cSets = adSets.filter((s) => s.campaignId === c.id);
                      const cAds = ads.filter((a) => a.campaignId === c.id);
                      const acc = adAccounts.find((a) => a.adAccountId === c.adAccountId);
                      const currency = c.currency || acc?.currency || "NGN";
                      const dailyMajor = minorBudgetToMajor(c.dailyBudgetMinor, currency);
                      const billingCheck = checkAdAccountBillingReadiness(acc, c.dailyBudgetMinor);
                      const isPartial = c.creationStage === "partial_failure";
                      const isExpanded = Boolean(expandedCampaignIds[c.id]);
                      const effectiveLabel = formatEffectiveStatusLabel(
                        c.status,
                        c.effectiveStatus,
                      );

                      const rows = [
                        <tr key={c.id} className="hover:bg-[#FAF9FE]">
                          <td>
                            <div className="flex items-start gap-2">
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedCampaignIds((prev) => ({
                                    ...prev,
                                    [c.id]: !prev[c.id],
                                  }))
                                }
                                aria-label={`Toggle hierarchy details for ${c.name}`}
                                title="View Campaign → Ad Set → Creative → Ad hierarchy"
                                className="mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-[#E5E2F5] bg-[#FAF9FE] text-[#524E6E] hover:text-[#16132B]"
                              >
                                {isExpanded ? (
                                  <ChevronDown size={13} aria-hidden="true" />
                                ) : (
                                  <ChevronRight size={13} aria-hidden="true" />
                                )}
                              </button>
                              <div className="min-w-0">
                                <div className="font-semibold text-[#16132B]">{c.name}</div>
                                <div className="font-mono text-[11px] text-[#524E6E]">
                                  {acc?.name || c.adAccountId} ·{" "}
                                  {c.metaCampaignId || "Missing Meta ID"}
                                </div>
                                {isPartial && (
                                  <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] font-semibold text-[#B42318]">
                                    <span>
                                      Partial failure at {c.failedStage}:{" "}
                                      {c.failureMessage || "Incomplete on Meta"}
                                    </span>
                                    <button
                                      type="button"
                                      disabled={busy}
                                      onClick={() => openEditDraftModal(c)}
                                      className="inline-flex cursor-pointer items-center gap-1 rounded border border-[#C6C0DE] bg-white px-2 py-0.5 text-[10px] font-bold text-[#16132B] hover:bg-[#F7F6FC] disabled:cursor-not-allowed disabled:opacity-60"
                                    >
                                      Edit Setup
                                    </button>
                                    <button
                                      type="button"
                                      disabled={busy}
                                      onClick={() => void handleResumePartialCampaign(c.id)}
                                      className="inline-flex cursor-pointer items-center gap-1 rounded bg-[#6039F5] px-2 py-0.5 text-[10px] font-bold text-white hover:bg-[#4C26DC] disabled:cursor-not-allowed disabled:opacity-60"
                                    >
                                      {partialAction?.campaignId === c.id &&
                                        partialAction.action === "resume" && (
                                          <Loader2
                                            size={10}
                                            className="animate-spin"
                                            aria-hidden="true"
                                          />
                                        )}
                                      {partialAction?.campaignId === c.id &&
                                      partialAction.action === "resume"
                                        ? "Resuming…"
                                        : "Resume Setup"}
                                    </button>
                                    <button
                                      type="button"
                                      disabled={busy}
                                      onClick={() => setRollbackTarget(c)}
                                      className="inline-flex cursor-pointer items-center gap-1 rounded border border-[#FECDCA] bg-[#FEF3F2] px-2 py-0.5 text-[10px] font-bold text-[#B42318] hover:bg-[#FEE4E2] disabled:cursor-not-allowed disabled:opacity-60"
                                    >
                                      {partialAction?.campaignId === c.id &&
                                        partialAction.action === "rollback" && (
                                          <Loader2
                                            size={10}
                                            className="animate-spin"
                                            aria-hidden="true"
                                          />
                                        )}
                                      {partialAction?.campaignId === c.id &&
                                      partialAction.action === "rollback"
                                        ? "Archiving…"
                                        : "Rollback on Meta"}
                                    </button>
                                    {partialStatusByCampaign[c.id] && (
                                      <div
                                        role="alert"
                                        className="w-full rounded border border-[#FECDCA] bg-[#FEF3F2] px-2 py-1 text-[10px] font-medium text-[#B42318]"
                                      >
                                        Last attempt: {partialStatusByCampaign[c.id]!.text}
                                      </div>
                                    )}
                                  </div>
                                )}
                                {!isPartial && c.issuesInfo && c.issuesInfo.length > 0 && (
                                  <div className="mt-1 text-[11px] font-medium text-[#B42318]">
                                    Policy notice: {c.issuesInfo[0]?.errorMessage}
                                  </div>
                                )}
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
                              </div>
                            </div>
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
                            {formatAdCurrencyMinor(c.dailyBudgetMinor, currency)}/d
                          </td>
                          <td>
                            <div className="flex flex-col items-start gap-1">
                              <span
                                className={`inline-block rounded-md px-2 py-0.5 text-[11px] font-bold ${getEffectiveStatusStyle(
                                  c.effectiveStatus || c.status,
                                )}`}
                              >
                                {effectiveLabel}
                              </span>
                              {c.lastSyncedAt && (
                                <span className="text-[10px] text-[#7B7699] tabular-nums">
                                  Synced{" "}
                                  {new Date(c.lastSyncedAt).toLocaleTimeString([], {
                                    hour: "2-digit",
                                    minute: "2-digit",
                                  })}
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="text-right text-xs text-[#524E6E] tabular-nums">
                            <div>
                              {c.impressions.toLocaleString()} impr · {c.clicks.toLocaleString()}{" "}
                              clicks
                            </div>
                            <div className="font-mono text-[11px] text-[#16132B]">
                              Spent {formatAdCurrencyMinor(c.spendMinor, currency)}
                            </div>
                          </td>
                          <td className="whitespace-nowrap text-right">
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={syncingCampaigns}
                                onClick={() => void handleSyncSingleCampaign(c.id)}
                                aria-label={`Sync ${c.name} with Meta`}
                                title="Verify Live Status with Meta"
                                className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-[#E5E2F5] bg-white text-[#524E6E] hover:border-[#C6C0DE] hover:text-[#16132B] disabled:opacity-60"
                              >
                                <RefreshCw
                                  size={14}
                                  className={syncingCampaigns ? "animate-spin text-[#6039F5]" : ""}
                                  aria-hidden="true"
                                />
                              </button>

                              {!isPartial && (
                                <>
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
                                        currency,
                                        minDailyBudgetMinor: acc?.minDailyBudgetMinor,
                                        action: "update_budget",
                                        dailyBudgetMajor: dailyMajor,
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
                                      onClick={() =>
                                        void handlePauseEntity("campaign", c.id, c.name)
                                      }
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
                                          currency,
                                          minDailyBudgetMinor: acc?.minDailyBudgetMinor,
                                          action: "activate",
                                          dailyBudgetMajor: dailyMajor,
                                        });
                                      }}
                                      aria-label={`Activate ${c.name}`}
                                      title="Activate Campaign"
                                      className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-[#6039F5] text-white hover:bg-[#4C26DC]"
                                    >
                                      <PlayCircle size={15} aria-hidden="true" />
                                    </button>
                                  )}
                                </>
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
                        </tr>,
                      ];

                      if (isExpanded) {
                        rows.push(
                          <tr key={`${c.id}_tree`} className="bg-[#FAF9FE]">
                            <td colSpan={6} className="!p-4">
                              <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                                <div className="space-y-2">
                                  <p className="text-[11px] font-bold uppercase tracking-wide text-[#524E6E]">
                                    Ad Sets ({cSets.length})
                                  </p>
                                  {cSets.map((s) => {
                                    const sMajor = minorBudgetToMajor(s.dailyBudgetMinor, currency);
                                    return (
                                      <div
                                        key={s.id}
                                        className="rounded-xl border border-[#E5E2F5] bg-white p-3 space-y-2"
                                      >
                                        <div className="flex items-start justify-between gap-2">
                                          <div className="min-w-0">
                                            <div className="flex flex-wrap items-center gap-2">
                                              <span className="text-xs font-bold text-[#16132B]">
                                                {s.name}
                                              </span>
                                              <span
                                                className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${getEffectiveStatusStyle(
                                                  s.effectiveStatus || s.status,
                                                )}`}
                                              >
                                                {formatEffectiveStatusLabel(
                                                  s.status,
                                                  s.effectiveStatus,
                                                )}
                                              </span>
                                            </div>
                                            <p className="mt-0.5 font-mono text-[10px] text-[#524E6E]">
                                              {s.metaAdSetId || "Missing Meta Ad Set ID"} ·{" "}
                                              {s.optimizationGoal} / {s.billingEvent}
                                            </p>
                                          </div>
                                          <span className="font-mono text-xs font-bold text-[#16132B] tabular-nums">
                                            {formatAdCurrencyMinor(s.dailyBudgetMinor, currency)}/d
                                          </span>
                                        </div>
                                        <p className="text-xs text-[#524E6E]">
                                          {s.targetingSummary}
                                        </p>
                                        {s.schedule &&
                                          (s.schedule.startTime || s.schedule.endTime) && (
                                            <p className="text-[11px] text-[#7B7699]">
                                              Schedule:{" "}
                                              {s.schedule.startTime
                                                ? new Date(
                                                    s.schedule.startTime,
                                                  ).toLocaleDateString()
                                                : "Immediate"}{" "}
                                              →{" "}
                                              {s.schedule.endTime
                                                ? new Date(s.schedule.endTime).toLocaleDateString()
                                                : "Ongoing"}
                                            </p>
                                          )}
                                        {s.metaAdSetId && (
                                          <div className="flex items-center gap-1.5 pt-1">
                                            <button
                                              type="button"
                                              onClick={() => {
                                                setBudgetDraft(sMajor);
                                                setAckSpend(false);
                                                setSpendConfirm({
                                                  entityType: "adset",
                                                  entityId: s.id,
                                                  entityName: s.name,
                                                  adAccountId: s.adAccountId,
                                                  currency,
                                                  minDailyBudgetMinor: acc?.minDailyBudgetMinor,
                                                  action: "update_budget",
                                                  dailyBudgetMajor: sMajor,
                                                });
                                              }}
                                              className="rounded-lg border border-[#E5E2F5] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#16132B] hover:bg-[#FAF9FE]"
                                            >
                                              Edit Ad Set Budget
                                            </button>
                                            {s.status === "ACTIVE" ? (
                                              <button
                                                type="button"
                                                disabled={busy}
                                                onClick={() =>
                                                  void handlePauseEntity("adset", s.id, s.name)
                                                }
                                                className="rounded-lg border border-[#FDE68A] bg-[#FFFBEB] px-2.5 py-1 text-[11px] font-semibold text-[#92400E]"
                                              >
                                                Pause Ad Set
                                              </button>
                                            ) : (
                                              <button
                                                type="button"
                                                disabled={busy}
                                                onClick={() => {
                                                  setBudgetDraft(sMajor);
                                                  setAckSpend(false);
                                                  setSpendConfirm({
                                                    entityType: "adset",
                                                    entityId: s.id,
                                                    entityName: s.name,
                                                    adAccountId: s.adAccountId,
                                                    currency,
                                                    minDailyBudgetMinor: acc?.minDailyBudgetMinor,
                                                    action: "activate",
                                                    dailyBudgetMajor: sMajor,
                                                  });
                                                }}
                                                className="rounded-lg bg-[#6039F5] px-2.5 py-1 text-[11px] font-semibold text-white"
                                              >
                                                Activate Ad Set
                                              </button>
                                            )}
                                          </div>
                                        )}
                                      </div>
                                    );
                                  })}
                                </div>

                                <div className="space-y-2">
                                  <p className="text-[11px] font-bold uppercase tracking-wide text-[#524E6E]">
                                    Creatives &amp; Advertisements ({cAds.length})
                                  </p>
                                  {cAds.map((a) => {
                                    const pageName =
                                      connectedFbPages.find((p) => p.assetId === a.pageId)?.name ||
                                      a.pageId;
                                    return (
                                      <div
                                        key={a.id}
                                        className="rounded-xl border border-[#E5E2F5] bg-white p-3 space-y-1.5"
                                      >
                                        <div className="flex items-start justify-between gap-2">
                                          <div className="min-w-0">
                                            <div className="flex flex-wrap items-center gap-2">
                                              <span className="text-xs font-bold text-[#16132B]">
                                                {a.name}
                                              </span>
                                              <span
                                                className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${getEffectiveStatusStyle(
                                                  a.effectiveStatus || a.status,
                                                )}`}
                                              >
                                                {formatEffectiveStatusLabel(
                                                  a.status,
                                                  a.effectiveStatus,
                                                )}
                                              </span>
                                            </div>
                                            <p className="mt-0.5 font-mono text-[10px] text-[#524E6E]">
                                              Ad: {a.metaAdId || "Pending"} · Creative:{" "}
                                              {a.metaCreativeId || "Pending"}
                                            </p>
                                          </div>
                                          {a.callToActionType && (
                                            <span className="rounded border border-[#E5E2F5] bg-[#FAF9FE] px-2 py-0.5 text-[10px] font-bold text-[#4C26DC]">
                                              {a.callToActionType.replace(/_/g, " ")}
                                            </span>
                                          )}
                                        </div>
                                        <p className="text-xs font-semibold text-[#16132B]">
                                          {a.headline}
                                        </p>
                                        <p className="text-xs text-[#524E6E]">{a.primaryText}</p>
                                        <p className="truncate font-mono text-[11px] text-[#4C26DC]">
                                          {a.destinationUrl}
                                        </p>
                                        <p className="text-[11px] text-[#7B7699]">
                                          Page: {pageName}
                                          {a.instagramActorId ? ` · IG: ${a.instagramActorId}` : ""}
                                          {a.metaImageHash
                                            ? ` · Image Hash: ${a.metaImageHash.slice(0, 12)}…`
                                            : ""}
                                        </p>
                                        {a.issuesInfo && a.issuesInfo.length > 0 && (
                                          <p className="text-[11px] font-semibold text-[#B42318]">
                                            Ad review issue: {a.issuesInfo[0]?.errorMessage}
                                          </p>
                                        )}
                                        {a.metaAdId && (
                                          <div className="flex items-center gap-1.5 pt-1">
                                            {a.status === "ACTIVE" ? (
                                              <button
                                                type="button"
                                                disabled={busy}
                                                onClick={() =>
                                                  void handlePauseEntity("ad", a.id, a.name)
                                                }
                                                className="rounded-lg border border-[#FDE68A] bg-[#FFFBEB] px-2.5 py-1 text-[11px] font-semibold text-[#92400E]"
                                              >
                                                Pause Ad
                                              </button>
                                            ) : (
                                              <button
                                                type="button"
                                                disabled={busy}
                                                onClick={() => {
                                                  setBudgetDraft(dailyMajor);
                                                  setAckSpend(false);
                                                  setSpendConfirm({
                                                    entityType: "ad",
                                                    entityId: a.id,
                                                    entityName: a.name,
                                                    adAccountId: a.adAccountId,
                                                    currency,
                                                    minDailyBudgetMinor: acc?.minDailyBudgetMinor,
                                                    action: "activate",
                                                    dailyBudgetMajor: dailyMajor,
                                                  });
                                                }}
                                                className="rounded-lg bg-[#6039F5] px-2.5 py-1 text-[11px] font-semibold text-white"
                                              >
                                                Activate Ad
                                              </button>
                                            )}
                                          </div>
                                        )}
                                      </div>
                                    );
                                  })}
                                </div>
                              </div>
                            </td>
                          </tr>,
                        );
                      }

                      return rows;
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      )}

      {/* Reporting View */}
      {tab === "reporting" && (
        <AdsReportingPanel
          adAccounts={adAccounts}
          initialAdAccountId={defaultAdAccount?.adAccountId}
          onSyncComplete={() => void refresh({ silent: true })}
        />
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
            className="flex h-full max-h-dvh w-full flex-col bg-white shadow-2xl sm:max-w-xl"
          >
            <div className="flex items-center justify-between gap-3 border-b border-[#E5E2F5] px-5 py-4">
              <div>
                <h2 className="text-base font-bold text-[#16132B]">
                  Create Live Meta Campaign (PAUSED)
                </h2>
                <p className="text-xs text-[#524E6E]">
                  Creates Campaign → Ad Set → Creative → Ad on Meta strictly PAUSED with zero spend.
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

            <div className="flex-1 space-y-5 overflow-y-auto p-5">
              {(adAccounts.length === 0 || connectedFbPages.length === 0) && (
                <div className="rounded-xl border border-[#FECDCA] bg-[#FEF3F2] p-3.5 text-xs text-[#B42318]">
                  <p className="font-bold">Connected Meta Advertising Identity Required</p>
                  <p className="mt-1">
                    {adAccounts.length === 0 ? "No Meta Ad Account is connected yet. " : ""}
                    {connectedFbPages.length === 0
                      ? "An authorized Facebook Page with ADVERTISE permission is required for ad creatives."
                      : ""}
                  </p>
                </div>
              )}

              {/* 1. Ad Account & Advertising Identity */}
              <div className="space-y-3 rounded-xl border border-[#E5E2F5] bg-[#FAF9FE] p-3.5">
                <p className="text-xs font-bold uppercase tracking-wide text-[#4C26DC]">
                  1. Ad Account &amp; Campaign Setup
                </p>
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
                        <option value="">No Ad Account connected</option>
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
                      Facebook Page Identity
                    </label>
                    <select
                      value={wPageId}
                      onChange={(e) => setWPageId(e.target.value)}
                      className="field text-sm"
                      required
                    >
                      {connectedFbPages.length === 0 ? (
                        <option value="">No authorized Page connected</option>
                      ) : (
                        connectedFbPages.map((p) => (
                          <option key={p.assetId} value={p.assetId}>
                            {p.name}
                          </option>
                        ))
                      )}
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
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
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-[#16132B]">
                      Objective
                    </label>
                    <select
                      value={wObjective}
                      onChange={(e) => {
                        const nextObj = e.target.value as MetaCampaignEntity["objective"];
                        setWObjective(nextObj);
                        setWOptimizationGoal(defaultOptimizationGoalForObjective(nextObj));
                      }}
                      className="field text-sm"
                    >
                      <option value="OUTCOME_SALES">Outcome Sales</option>
                      <option value="OUTCOME_LEADS">Outcome Leads</option>
                      <option value="OUTCOME_ENGAGEMENT">Outcome Engagement</option>
                      <option value="OUTCOME_TRAFFIC">Outcome Traffic</option>
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-[#16132B]">
                      Instagram Identity (Optional)
                    </label>
                    <select
                      value={wInstagramActorId}
                      onChange={(e) => setWInstagramActorId(e.target.value)}
                      className="field text-sm"
                    >
                      <option value="">Use Facebook Page only</option>
                      {connectedIgAccounts.map((ig) => (
                        <option key={ig.assetId} value={ig.assetId}>
                          {ig.name}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="mb-1 block text-xs font-semibold text-[#16132B]">
                      Special Ad Category
                    </label>
                    <select
                      value={wSpecialCategory}
                      onChange={(e) => setWSpecialCategory(e.target.value)}
                      className="field text-sm"
                    >
                      <option value="">None (Standard Commercial)</option>
                      {META_SPECIAL_AD_CATEGORIES.map((cat) => (
                        <option key={cat} value={cat}>
                          {cat.replace(/_/g, " ")}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>

              {/* 2. Ad Set: Targeting, Placement, Schedule & Budget */}
              <div className="space-y-3 rounded-xl border border-[#E5E2F5] bg-[#FAF9FE] p-3.5">
                <p className="text-xs font-bold uppercase tracking-wide text-[#4C26DC]">
                  2. Ad Set: Audience, Placement &amp; Budget
                </p>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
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
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-[#16132B]">
                      Daily Budget ({wizardCurrency} · Min{" "}
                      {formatAdCurrencyMinor(
                        majorBudgetToMinor(wizardMinMajor, wizardCurrency),
                        wizardCurrency,
                      )}
                      )
                    </label>
                    <input
                      type="number"
                      min={wizardMinMajor}
                      step={getMetaCurrencyMinorFactor(wizardCurrency) === 1 ? 1 : 0.01}
                      required
                      value={wDailyBudgetMajor}
                      onChange={(e) =>
                        setWDailyBudgetMajor(Math.max(0, Number(e.target.value) || 0))
                      }
                      className="field text-sm tabular-nums"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-[#16132B]">
                      Optimization Goal
                    </label>
                    <select
                      value={wOptimizationGoal}
                      onChange={(e) =>
                        setWOptimizationGoal(
                          e.target.value as (typeof META_OPTIMIZATION_GOALS)[number],
                        )
                      }
                      className="field text-sm"
                    >
                      {META_OPTIMIZATION_GOALS.map((goal) => (
                        <option key={goal} value={goal}>
                          {goal.replace(/_/g, " ")}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-[#16132B]">
                      Billing Event
                    </label>
                    <select
                      value={wBillingEvent}
                      onChange={(e) =>
                        setWBillingEvent(e.target.value as "IMPRESSIONS" | "LINK_CLICKS")
                      }
                      className="field text-sm"
                    >
                      <option value="IMPRESSIONS">IMPRESSIONS</option>
                      <option value="LINK_CLICKS">LINK_CLICKS</option>
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
                  <div className="sm:col-span-2">
                    <label className="mb-1 block text-xs font-semibold text-[#16132B]">
                      Countries (ISO-2, comma-separated)
                    </label>
                    <input
                      required
                      value={wCountriesInput}
                      onChange={(e) => setWCountriesInput(e.target.value.toUpperCase())}
                      placeholder="NG, GH, KE"
                      className="field text-sm font-mono uppercase"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-[#16132B]">
                      Age Min
                    </label>
                    <input
                      type="number"
                      min={18}
                      max={65}
                      disabled={Boolean(wSpecialCategory)}
                      value={wSpecialCategory ? 18 : wAgeMin}
                      onChange={(e) =>
                        setWAgeMin(Math.max(18, Math.min(65, Number(e.target.value) || 18)))
                      }
                      className="field text-sm tabular-nums disabled:opacity-60"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-[#16132B]">
                      Age Max
                    </label>
                    <input
                      type="number"
                      min={18}
                      max={65}
                      disabled={Boolean(wSpecialCategory)}
                      value={wSpecialCategory ? 65 : wAgeMax}
                      onChange={(e) =>
                        setWAgeMax(Math.max(18, Math.min(65, Number(e.target.value) || 65)))
                      }
                      className="field text-sm tabular-nums disabled:opacity-60"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-[#16132B]">
                      Gender Targeting
                    </label>
                    <select
                      disabled={Boolean(wSpecialCategory)}
                      value={
                        wSpecialCategory
                          ? "all"
                          : wGenders[0] === 1
                            ? "men"
                            : wGenders[0] === 2
                              ? "women"
                              : "all"
                      }
                      onChange={(e) =>
                        setWGenders(
                          e.target.value === "men" ? [1] : e.target.value === "women" ? [2] : [],
                        )
                      }
                      className="field text-sm disabled:opacity-60"
                    >
                      <option value="all">All Genders</option>
                      <option value="women">Women</option>
                      <option value="men">Men</option>
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-[#16132B]">
                      Placements
                    </label>
                    <select
                      value={wAdvantagePlusPlacements ? "advantage" : "manual"}
                      onChange={(e) => setWAdvantagePlusPlacements(e.target.value === "advantage")}
                      className="field text-sm"
                    >
                      <option value="advantage">Advantage+ Placements (Recommended)</option>
                      <option value="manual">Manual Placements</option>
                    </select>
                  </div>
                </div>

                {!wAdvantagePlusPlacements && (
                  <div className="flex flex-wrap gap-2">
                    {META_PUBLISHER_PLATFORMS.map((plat) => {
                      const active = wPlatforms.includes(plat);
                      return (
                        <button
                          key={plat}
                          type="button"
                          onClick={() =>
                            setWPlatforms((cur) =>
                              cur.includes(plat) ? cur.filter((x) => x !== plat) : [...cur, plat],
                            )
                          }
                          className={`rounded-lg border px-2.5 py-1 text-xs font-semibold capitalize ${
                            active
                              ? "border-[#6039F5] bg-[#F2EEFE] text-[#4C26DC]"
                              : "border-[#E5E2F5] bg-white text-[#524E6E]"
                          }`}
                        >
                          {plat.replace("_", " ")}
                        </button>
                      );
                    })}
                  </div>
                )}

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-[#16132B]">
                      Schedule Start (Optional)
                    </label>
                    <input
                      type="datetime-local"
                      value={wStartTime}
                      onChange={(e) => setWStartTime(e.target.value)}
                      className="field text-xs"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-[#16132B]">
                      Schedule End (Optional)
                    </label>
                    <input
                      type="datetime-local"
                      value={wEndTime}
                      onChange={(e) => setWEndTime(e.target.value)}
                      className="field text-xs"
                    />
                  </div>
                </div>
              </div>

              {/* 3. Ad Creative & Advertisement */}
              <div className="space-y-3 rounded-xl border border-[#E5E2F5] bg-[#FAF9FE] p-3.5">
                <p className="text-xs font-bold uppercase tracking-wide text-[#4C26DC]">
                  3. Ad Creative &amp; Destination
                </p>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-[#16132B]">
                      Advertisement Name
                    </label>
                    <input
                      required
                      value={wAdName}
                      onChange={(e) => setWAdName(e.target.value)}
                      className="field text-sm"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-[#16132B]">
                      Call To Action
                    </label>
                    <select
                      value={wCtaType}
                      onChange={(e) => setWCtaType(e.target.value as MetaAdCallToActionType)}
                      className="field text-sm"
                    >
                      {META_CTA_TYPES.map((cta) => (
                        <option key={cta} value={cta}>
                          {cta.replace(/_/g, " ")}
                        </option>
                      ))}
                    </select>
                  </div>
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
                    Destination Storefront HTTPS URL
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
                    Creative Image HTTPS URL (Optional, uploaded to Meta AdImages)
                  </label>
                  <input
                    type="url"
                    placeholder="https://your-store.com/product-photo.jpg"
                    value={wMediaUrl}
                    onChange={(e) => setWMediaUrl(e.target.value)}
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
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-[#E5E2F5] px-5 py-4">
              <button
                type="button"
                onClick={() => setShowWizard(false)}
                className="btn btn-ghost btn-sm"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy || adAccounts.length === 0 || !wPageId}
                className="btn btn-primary btn-sm"
              >
                {busy ? "Creating on Meta…" : "Create Hierarchy as PAUSED"}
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
                  min={
                    spendConfirm.minDailyBudgetMinor
                      ? minorBudgetToMajor(spendConfirm.minDailyBudgetMinor, spendConfirm.currency)
                      : 1
                  }
                  step={getMetaCurrencyMinorFactor(spendConfirm.currency) === 1 ? 1 : 0.01}
                  value={budgetDraft}
                  onChange={(e) => setBudgetDraft(Math.max(0, Number(e.target.value) || 0))}
                  className="field text-sm tabular-nums"
                />
                {spendConfirm.minDailyBudgetMinor && (
                  <p className="mt-1 text-[11px] text-[#524E6E] tabular-nums">
                    Account minimum:{" "}
                    {formatAdCurrencyMinor(spendConfirm.minDailyBudgetMinor, spendConfirm.currency)}
                  </p>
                )}
              </div>
            ) : (
              <div className="mt-4 rounded-xl border border-[#FEF3C7] bg-[#FFFBEB] p-3 text-sm text-[#92400E]">
                Activating this {spendConfirm.entityType} authorizes Meta to spend up to{" "}
                <strong className="font-mono">
                  {formatAdCurrencyMinor(
                    majorBudgetToMinor(spendConfirm.dailyBudgetMajor, spendConfirm.currency),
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
                  majorBudgetToMinor(
                    spendConfirm.action === "update_budget"
                      ? budgetDraft
                      : spendConfirm.dailyBudgetMajor,
                    spendConfirm.currency,
                  ),
                  spendConfirm.currency,
                )}
                /day) and understand every mutation is verified against Meta and permanently
                audited.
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

      {/* Rollback Partial Campaign Confirmation Modal */}
      {rollbackTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#16132B]/50 p-4 backdrop-blur-[2px]"
          onClick={() => {
            if (!busy) setRollbackTarget(null);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="rollback-modal-title"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl"
          >
            <h3 id="rollback-modal-title" className="text-lg font-bold text-[#16132B]">
              Rollback &amp; Archive on Meta
            </h3>
            <p className="mt-2 text-sm text-[#524E6E]">
              Archive the incomplete campaign{" "}
              <strong className="text-[#16132B]">{rollbackTarget.name}</strong> and its created ad
              set/ad objects on Meta, then remove the draft from Selliboo?
            </p>
            {rollbackTarget.metaCampaignId && (
              <p className="mt-2 rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] px-3 py-2 text-xs text-[#524E6E]">
                Meta Campaign ID:{" "}
                <span className="font-mono font-semibold text-[#16132B]">
                  {rollbackTarget.metaCampaignId}
                </span>
              </p>
            )}
            <p className="mt-2 rounded-xl border border-[#FECDCA] bg-[#FEF3F2] px-3 py-2.5 text-xs text-[#B42318]">
              If Meta refuses to archive any object, Selliboo keeps this draft so nothing is left
              orphaned on your ad account.
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => setRollbackTarget(null)}
                className="btn btn-ghost btn-sm"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleRollbackPartialCampaign(rollbackTarget.id)}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-[#B42318] px-4 py-2 text-xs font-bold text-white hover:bg-[#912018] disabled:cursor-not-allowed disabled:opacity-60"
              >
                {partialAction?.campaignId === rollbackTarget.id &&
                  partialAction.action === "rollback" && (
                    <Loader2 size={13} className="animate-spin" aria-hidden="true" />
                  )}
                <span>
                  {partialAction?.campaignId === rollbackTarget.id &&
                  partialAction.action === "rollback"
                    ? "Archiving on Meta…"
                    : "Archive & Remove Draft"}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: Edit Incomplete Campaign Creative Draft */}
      {editDraft && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#16132B]/50 p-4 backdrop-blur-[2px]"
          onClick={() => {
            if (!busy) setEditDraft(null);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Edit Campaign Setup"
            className="w-full max-w-xl max-h-[90vh] overflow-y-auto rounded-2xl border border-[#E5E2F5] bg-white p-6 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-lg font-bold text-[#16132B]">Edit Campaign &amp; Ad Creative</h2>
                <p className="mt-1 text-xs text-[#524E6E]">
                  Update your creative details below, then save or resume setup directly on Meta
                  (your existing Campaign and Ad Set will be reused).
                </p>
              </div>
              <button
                type="button"
                aria-label="Close"
                disabled={busy}
                onClick={() => setEditDraft(null)}
                className="flex h-8 w-8 items-center justify-center rounded-lg border border-[#E5E2F5] text-[#524E6E] hover:bg-[#F7F6FC]"
              >
                <X size={16} />
              </button>
            </div>

            <form
              className="mt-5 space-y-4"
              onSubmit={(e) => {
                e.preventDefault();
                void handleSaveEditDraft(false);
              }}
            >
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-[#16132B]">
                    Campaign Name
                  </label>
                  <input
                    required
                    value={editDraft.campaignName}
                    onChange={(e) =>
                      setEditDraft((prev) =>
                        prev ? { ...prev, campaignName: e.target.value } : prev,
                      )
                    }
                    className="field text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-[#16132B]">
                    Ad Name
                  </label>
                  <input
                    required
                    value={editDraft.adName}
                    onChange={(e) =>
                      setEditDraft((prev) => (prev ? { ...prev, adName: e.target.value } : prev))
                    }
                    className="field text-sm"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-[#16132B]">
                    Facebook Page Identity
                  </label>
                  <select
                    required
                    value={editDraft.pageId}
                    onChange={(e) =>
                      setEditDraft((prev) => (prev ? { ...prev, pageId: e.target.value } : prev))
                    }
                    className="field text-sm"
                  >
                    {connectedFbPages.map((p) => (
                      <option key={p.assetId} value={p.assetId}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-[#16132B]">
                    Instagram Identity (Optional)
                  </label>
                  <select
                    value={editDraft.instagramActorId}
                    onChange={(e) =>
                      setEditDraft((prev) =>
                        prev ? { ...prev, instagramActorId: e.target.value } : prev,
                      )
                    }
                    className="field text-sm"
                  >
                    <option value="">Use Facebook Page only</option>
                    {connectedIgAccounts.map((ig) => (
                      <option key={ig.assetId} value={ig.assetId}>
                        {ig.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-[#16132B]">Headline</label>
                <input
                  required
                  value={editDraft.headline}
                  onChange={(e) =>
                    setEditDraft((prev) => (prev ? { ...prev, headline: e.target.value } : prev))
                  }
                  className="field text-sm"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-[#16132B]">
                  Primary Text
                </label>
                <textarea
                  required
                  rows={3}
                  value={editDraft.primaryText}
                  onChange={(e) =>
                    setEditDraft((prev) =>
                      prev ? { ...prev, primaryText: e.target.value } : prev,
                    )
                  }
                  className="field text-sm"
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-[#16132B]">
                    Destination URL (https://)
                  </label>
                  <input
                    required
                    type="url"
                    value={editDraft.destinationUrl}
                    onChange={(e) =>
                      setEditDraft((prev) =>
                        prev ? { ...prev, destinationUrl: e.target.value } : prev,
                      )
                    }
                    className="field text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-[#16132B]">
                    Call to Action
                  </label>
                  <select
                    value={editDraft.callToActionType}
                    onChange={(e) =>
                      setEditDraft((prev) =>
                        prev
                          ? { ...prev, callToActionType: e.target.value as MetaAdCallToActionType }
                          : prev,
                      )
                    }
                    className="field text-sm"
                  >
                    <option value="SHOP_NOW">Shop Now</option>
                    <option value="LEARN_MORE">Learn More</option>
                    <option value="SIGN_UP">Sign Up</option>
                    <option value="ORDER_NOW">Order Now</option>
                    <option value="CONTACT_US">Contact Us</option>
                    <option value="MESSAGE_PAGE">Message Page</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-[#16132B]">
                  Creative Image URL (Optional, https://)
                </label>
                <input
                  type="url"
                  value={editDraft.mediaUrl}
                  onChange={(e) =>
                    setEditDraft((prev) => (prev ? { ...prev, mediaUrl: e.target.value } : prev))
                  }
                  placeholder="https://..."
                  className="field text-sm"
                />
              </div>

              <div className="flex flex-wrap justify-end gap-2 pt-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setEditDraft(null)}
                  className="btn btn-ghost btn-sm"
                >
                  Cancel
                </button>
                <button type="submit" disabled={busy} className="btn btn-ghost btn-sm">
                  {busy ? "Saving…" : "Save Changes"}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleSaveEditDraft(true)}
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-[#6039F5] px-4 text-xs font-bold text-white hover:bg-[#4C26DC] disabled:opacity-60"
                >
                  <RotateCcw size={13} aria-hidden="true" />
                  <span>{busy ? "Working…" : "Save & Resume Setup"}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </AppShell>
  );
}
