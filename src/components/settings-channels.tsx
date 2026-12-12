import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  Globe,
  History,
  Instagram,
  KeyRound,
  Loader2,
  MessageSquare,
  Music2,
  RefreshCw,
  Share2,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Wrench,
  X,
  XCircle,
} from "lucide-react";
import type {
  ChannelHealthStatus,
  TenantChannelsPublicStatus,
  TikTokPublicChannelSlot,
} from "@/lib/storefront-types";
import {
  buildOptimisticDisconnectedChannels,
  invalidateChannelRelatedQueries,
  refreshChannelsFast,
  restoreChannelCaches,
  snapshotChannelCaches,
  syncChannelCachesFromStatus,
} from "@/lib/channel-cache-sync";
import {
  connectTenantChannel,
  disconnectTenantChannel,
  fetchChannelPermissions,
  refreshDirectInstagramToken,
  runChannelsHealthCheck,
  startInstagramOAuth,
  startMetaOAuth,
  startTikTokOAuth,
} from "@/lib/storefront-sync";
import {
  getCapabilityIdsForChannelProvider,
  META_CAPABILITY_DEFINITIONS,
  type MetaAuthProvider,
  type MetaCapabilityId,
  type MetaChannelCapabilitySnapshot,
} from "@/lib/meta-permissions";
import { supabase } from "@/integrations/supabase/client";
import { Link } from "@tanstack/react-router";
import {
  IgConversionsApiCard,
  MetaAssetPickerModal,
  MetaDiagnosticsDrawer,
  WhatsAppEmbeddedSignupModal,
} from "@/components/meta-workspace-panels";

type SocialKey = "whatsapp" | "instagram" | "facebook";
type DisconnectKey = SocialKey | "tiktok_business";

interface PendingIgSwitch {
  kind: "meta_oauth" | "instagram_oauth" | "manual";
  currentProvider: MetaAuthProvider;
  targetProvider: MetaAuthProvider;
  currentHandle?: string | undefined;
  capabilities?: readonly MetaCapabilityId[] | undefined;
  rerequest?: boolean | undefined;
}

const META_PRODUCTION_REDIRECT_URI = "https://selliboo.com.ng/api/oauth/meta/callback";
const INSTAGRAM_PRODUCTION_REDIRECT_URI = "https://selliboo.com.ng/api/oauth/instagram/callback";
const META_DEAUTHORIZE_URI = "https://selliboo.com.ng/api/oauth/meta/deauthorize";
const INSTAGRAM_DEAUTHORIZE_URI = "https://selliboo.com.ng/api/oauth/instagram/deauthorize";
const META_DATA_DELETION_URI = "https://selliboo.com.ng/api/oauth/meta/data-deletion";
const META_DATA_DELETION_INFO_URI = "https://selliboo.com.ng/data-deletion";
const TIKTOK_PRODUCTION_REDIRECT_URI = "https://selliboo.com.ng/api/auth/tiktok/callback";

const TIKTOK_CAPABILITY_LABELS: Record<string, string> = {
  "user.info.basic": "Basic profile",
  "user.info.username": "Username",
  "user.info.profile": "Bio & profile",
  "user.info.stats": "Account stats",
  "user.account.type": "Account type",
  "user.insights": "Account insights",
  "biz.creator.info": "Business profile",
  "biz.creator.insights": "Creator insights",
  "biz.spark.auth": "Spark Ads auth",
  "biz.brand.insights": "Brand insights",
  "tto.campaign.link": "Campaign links",
  "discovery.search.words": "Search discovery",
  "comment.list": "Read comments",
  "comment.list.manage": "Reply to comments",
  "message.list.send": "Business DMs",
  "video.list": "Video catalog",
  "video.insights": "Video insights",
  "video.publish": "Publish videos",
  "video.upload": "Upload videos",
};

function formatTikTokCapability(scope: string): string {
  const clean = scope.trim();
  return TIKTOK_CAPABILITY_LABELS[clean] ?? clean;
}

interface ChannelBannerFeedback {
  tone: "success" | "error" | "info";
  message: string;
  actionLabel?: string | undefined;
  actionHref?: string | undefined;
}

function isSafeHttpsOAuthUrl(raw?: string): raw is string {
  if (!raw) return false;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function openOAuthPopupPending(name: string, label: string): Window | null {
  try {
    const popup = window.open("about:blank", name, "width=620,height=740");
    if (popup && popup.document) {
      popup.document.title = `Connecting ${label} · Selliboo`;
      const body = popup.document.body;
      if (body) {
        body.style.fontFamily = "system-ui, -apple-system, sans-serif";
        body.style.display = "flex";
        body.style.alignItems = "center";
        body.style.justifyContent = "center";
        body.style.minHeight = "100vh";
        body.style.margin = "0";
        body.style.background = "#F7F6FC";
        body.style.color = "#16132B";
        const p = popup.document.createElement("p");
        p.textContent = `Opening ${label} sign-in…`;
        p.style.fontSize = "15px";
        p.style.fontWeight = "600";
        body.replaceChildren(p);
      }
    }
    return popup;
  } catch {
    return null;
  }
}

interface ChannelsSubPageProps {
  channelsStatus: TenantChannelsPublicStatus | null | undefined;
  storagePersistent?: boolean | undefined;
  defaultPhone: string;
  onRefresh: () => Promise<void>;
  onToast: (msg: string) => void;
  initialPermissionsChannel?: SocialKey | undefined;
  initialReconnectCapabilities?: string | undefined;
  initialDiscoverySessionId?: string | null | undefined;
  onConsumedDiscoverySession?: (() => void) | undefined;
  externalFeedback?: { tone: "success" | "error"; message: string } | null | undefined;
  onClearExternalFeedback?: (() => void) | undefined;
  onClearPermissionSearch?: (() => void) | undefined;
}

function formatProviderName(provider?: MetaAuthProvider): string {
  return provider === "instagram_login"
    ? "Direct Instagram Login (graph.instagram.com)"
    : "Facebook Login (graph.facebook.com)";
}

function summarizeSnapshotIssues(snapshot?: MetaChannelCapabilitySnapshot): string | null {
  if (!snapshot) return null;
  if (snapshot.tokenStatus === "revoked") {
    return "Access token revoked — reconnect with consent to resume.";
  }
  if (snapshot.tokenStatus === "expired") {
    return "Access token expired — refresh or reconnect to resume.";
  }
  if (snapshot.declinedScopes.length > 0) {
    return `Declined: ${snapshot.declinedScopes.join(", ")}`;
  }
  if (snapshot.missingTasks.length > 0) {
    return `Missing Page task(s): ${snapshot.missingTasks.join(", ")}`;
  }
  const blockedCaps = Object.values(snapshot.capabilities).filter(
    (c) => c.status !== "granted" && c.status !== "unverified",
  );
  if (blockedCaps.length > 0) {
    return `${blockedCaps.length} capability ${blockedCaps.length === 1 ? "needs" : "need"} permission review`;
  }
  return null;
}

function formatTokenStatusLabel(status?: MetaChannelCapabilitySnapshot["tokenStatus"]): {
  label: string;
  tone: string;
} {
  switch (status) {
    case "valid":
      return { label: "Token valid", tone: "text-[#027A48]" };
    case "expired":
      return { label: "Token expired", tone: "text-[#B42318]" };
    case "revoked":
      return { label: "Token revoked", tone: "text-[#B42318]" };
    case "invalid":
      return { label: "Token invalid", tone: "text-[#B42318]" };
    case "missing":
      return { label: "No token stored", tone: "text-[#524E6E]" };
    default:
      return { label: "Unverified", tone: "text-[#8A5300]" };
  }
}

function formatCapStatusBadge(status: string): { label: string; className: string } {
  switch (status) {
    case "granted":
      return { label: "Granted", className: "bg-[#ECFDF3] text-[#027A48] border-[#ABEFC6]" };
    case "declined":
      return { label: "Declined", className: "bg-[#FEF3F2] text-[#B42318] border-[#FECDCA]" };
    case "revoked":
      return { label: "Revoked", className: "bg-[#FEF3F2] text-[#B42318] border-[#FECDCA]" };
    case "expired":
      return { label: "Expired", className: "bg-[#FEF3F2] text-[#B42318] border-[#FECDCA]" };
    case "task_missing":
      return {
        label: "Page task missing",
        className: "bg-[#FFFAEB] text-[#B54708] border-[#FEDF89]",
      };
    case "partial":
      return { label: "Partial grant", className: "bg-[#FFFAEB] text-[#B54708] border-[#FEDF89]" };
    default:
      return { label: "Unverified", className: "bg-[#F7F6FC] text-[#524E6E] border-[#E5E2F5]" };
  }
}

function HealthBadge({ health }: { health?: ChannelHealthStatus | undefined }) {
  const status = health?.status ?? "disconnected";
  if (status === "healthy") {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#4C26DC]">
        <CheckCircle2 size={14} aria-hidden="true" />
        <span>Healthy</span>
      </span>
    );
  }
  if (status === "warning") {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#8A5300]">
        <AlertTriangle size={14} aria-hidden="true" />
        <span>Link mode</span>
      </span>
    );
  }
  if (status === "error") {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#B42318]">
        <XCircle size={14} aria-hidden="true" />
        <span>Needs attention</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#524E6E]">
      <span>Not connected</span>
    </span>
  );
}

export function ChannelsSubPage({
  channelsStatus,
  storagePersistent,
  defaultPhone,
  onRefresh,
  onToast,
  initialPermissionsChannel,
  initialReconnectCapabilities,
  initialDiscoverySessionId,
  onConsumedDiscoverySession,
  externalFeedback,
  onClearExternalFeedback,
  onClearPermissionSearch,
}: ChannelsSubPageProps) {
  const qc = useQueryClient();
  const oauthPopupSucceededRef = useRef(false);
  const [checkingHealth, setCheckingHealth] = useState(false);
  const [oauthBusy, setOauthBusy] = useState<SocialKey | "all" | null>(null);
  const [refreshingIgToken, setRefreshingIgToken] = useState(false);
  const [modalChannel, setModalChannel] = useState<SocialKey | null>(null);
  const [disconnectTarget, setDisconnectTarget] = useState<DisconnectKey | null>(null);
  const [tiktokModalOpen, setTiktokModalOpen] = useState(false);
  const [showTools, setShowTools] = useState(false);
  const [showMetaUrls, setShowMetaUrls] = useState(false);
  const [showTikTokUrls, setShowTikTokUrls] = useState(false);
  const [tiktokBusy, setTiktokBusy] = useState(false);
  const [tiktokConfigNotice, setTiktokConfigNotice] = useState<string | null>(null);
  const [bannerFeedback, setBannerFeedback] = useState<ChannelBannerFeedback | null>(null);
  const [saving, setSaving] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [assetPickerOpen, setAssetPickerOpen] = useState(false);
  const [pendingDiscoverySessionId, setPendingDiscoverySessionId] = useState<string | null>(null);
  const [embeddedSignupOpen, setEmbeddedSignupOpen] = useState(false);
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);

  // P01 Permissions drawer state
  const [permissionsChannel, setPermissionsChannel] = useState<SocialKey | null>(null);
  const [permissionsData, setPermissionsData] = useState<TenantChannelsPublicStatus | null>(null);
  const [loadingPermissions, setLoadingPermissions] = useState(false);
  const [selectedReconnectCaps, setSelectedReconnectCaps] = useState<MetaCapabilityId[]>([]);

  // P02 Dual Instagram manual mode & explicit switch confirmation state
  const [igManualProvider, setIgManualProvider] = useState<MetaAuthProvider>("meta");
  const [igLinkedPageId, setIgLinkedPageId] = useState("");
  const [igLinkedPageName, setIgLinkedPageName] = useState("");
  const [pendingIgSwitch, setPendingIgSwitch] = useState<PendingIgSwitch | null>(null);

  const [modalError, setModalError] = useState<string | null>(null);

  // Easy-connect + optional developer override fields
  const [waPhone, setWaPhone] = useState("");
  const [waPhoneNumberId, setWaPhoneNumberId] = useState("");
  const [waWabaId, setWaWabaId] = useState("");
  const [waRegisterPin, setWaRegisterPin] = useState("");
  const [waAccessToken, setWaAccessToken] = useState("");
  const [waVerifyToken, setWaVerifyToken] = useState("");
  const [waAppSecret, setWaAppSecret] = useState("");

  const [igHandle, setIgHandle] = useState("");
  const [igAccountId, setIgAccountId] = useState("");
  const [igAccessToken, setIgAccessToken] = useState("");
  const [igVerifyToken, setIgVerifyToken] = useState("");

  const [fbPageName, setFbPageName] = useState("");
  const [fbPageId, setFbPageId] = useState("");
  const [fbAccessToken, setFbAccessToken] = useState("");
  const [fbVerifyToken, setFbVerifyToken] = useState("");

  const effectiveChannels = permissionsData ?? channelsStatus;

  const loadPermissionsSnapshot = async (silent = false) => {
    if (!silent) setLoadingPermissions(true);
    try {
      const res = await fetchChannelPermissions();
      if (res.channels) {
        setPermissionsData(res.channels);
      } else if (res.error && !silent) {
        onToast(res.error);
      }
    } finally {
      if (!silent) setLoadingPermissions(false);
    }
  };

  const openPermissionsDrawer = (ch: SocialKey, preselectedRaw?: string) => {
    const provider: MetaAuthProvider =
      ch === "instagram" && effectiveChannels?.instagram.authProvider === "instagram_login"
        ? "instagram_login"
        : "meta";
    const allowed = getCapabilityIdsForChannelProvider(ch, provider);
    const parsedPre = (preselectedRaw || "")
      .split(",")
      .map((s) => s.trim())
      .filter((s): s is MetaCapabilityId => (allowed as string[]).includes(s));

    const snap = effectiveChannels?.[ch].capabilitiesSnapshot;
    const defaults =
      parsedPre.length > 0
        ? parsedPre
        : allowed.filter((capId) => {
            const def = META_CAPABILITY_DEFINITIONS[capId];
            const st = snap?.capabilities[capId]?.status;
            return def.defaultOptIn || st === "granted" || st === "declined" || st === "partial";
          });

    setSelectedReconnectCaps(defaults.length > 0 ? defaults : allowed);
    setPermissionsChannel(ch);
    void loadPermissionsSnapshot();
  };

  const closePermissionsDrawer = () => {
    setPermissionsChannel(null);
    if (initialPermissionsChannel && onClearPermissionSearch) {
      onClearPermissionSearch();
    }
  };

  useEffect(() => {
    if (initialPermissionsChannel) {
      openPermissionsDrawer(initialPermissionsChannel, initialReconnectCapabilities);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialPermissionsChannel, initialReconnectCapabilities]);

  useEffect(() => {
    if (channelsStatus) {
      setPermissionsData(channelsStatus);
    }
  }, [channelsStatus]);

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      let allowed = event.origin === window.location.origin;
      if (!allowed) {
        try {
          const parsed = new URL(event.origin);
          const host = parsed.hostname.toLowerCase();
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
        oauthPopupSucceededRef.current = true;
        setOauthBusy(null);
        setTiktokBusy(false);
        setModalChannel(null);
        setTiktokModalOpen(false);
        if (typeof event.data?.discoverySessionId === "string" && event.data.discoverySessionId) {
          setPendingDiscoverySessionId(event.data.discoverySessionId);
        }
        const needsPick = Boolean(event.data?.requiresAssetConfirmation);
        if (needsPick) {
          setAssetPickerOpen(true);
        }
        const okMsg = event.data?.message || "Channel connected.";
        setBannerFeedback({ tone: needsPick ? "info" : "success", message: okMsg });
        onToast(okMsg);
        void refreshChannelsFast(qc);
      } else if (event.data?.type === "OJA_META_OAUTH_ERROR") {
        setOauthBusy(null);
        setTiktokBusy(false);
        const errMsg = event.data?.message || "Channel sign-in did not complete.";
        setBannerFeedback({ tone: "error", message: errMsg });
        onToast(errMsg);
      }
    };
    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, [qc, onToast]);

  useEffect(() => {
    if (initialDiscoverySessionId) {
      setPendingDiscoverySessionId(initialDiscoverySessionId);
      setAssetPickerOpen(true);
      onConsumedDiscoverySession?.();
      return;
    }
    try {
      const url = new URL(window.location.href);
      const metaSession = url.searchParams.get("meta_session");
      if (metaSession && metaSession.trim()) {
        setPendingDiscoverySessionId(metaSession.trim());
        setAssetPickerOpen(true);
        url.searchParams.delete("meta_session");
        window.history.replaceState({}, "", url.pathname + url.search + url.hash);
      }
    } catch {
      // Ignore URL parse issues in restricted environments
    }
  }, [initialDiscoverySessionId, onConsumedDiscoverySession]);

  useEffect(() => {
    if (externalFeedback) {
      setBannerFeedback({ tone: externalFeedback.tone, message: externalFeedback.message });
    }
  }, [externalFeedback]);

  const openModal = (ch: SocialKey) => {
    setModalError(null);
    setShowAdvanced(
      ch === "whatsapp" &&
        Boolean(channelsStatus?.whatsapp.phoneNumberId) &&
        channelsStatus?.whatsapp.connectionMode === "manual",
    );
    setModalChannel(ch);
    if (ch === "whatsapp") {
      setWaPhone(channelsStatus?.whatsapp.displayPhone || defaultPhone || "");
      setWaPhoneNumberId(channelsStatus?.whatsapp.phoneNumberId || "");
      setWaWabaId(channelsStatus?.whatsapp.wabaId || "");
      setWaRegisterPin("");
      setWaAccessToken("");
      setWaVerifyToken("");
      setWaAppSecret("");
    } else if (ch === "instagram") {
      setIgHandle(channelsStatus?.instagram.handle ? `@${channelsStatus.instagram.handle}` : "");
      setIgAccountId(channelsStatus?.instagram.accountId || "");
      setIgManualProvider(
        channelsStatus?.instagram.authProvider === "instagram_login" ? "instagram_login" : "meta",
      );
      setIgLinkedPageId(channelsStatus?.instagram.linkedPageId || "");
      setIgLinkedPageName(channelsStatus?.instagram.linkedPageName || "");
      setIgAccessToken("");
      setIgVerifyToken("");
    } else {
      setFbPageName(channelsStatus?.facebook.pageName || "");
      setFbPageId(channelsStatus?.facebook.pageId || "");
      setFbAccessToken("");
      setFbVerifyToken("");
    }
  };

  function navigateOrFallbackPopup(
    popup: Window | null,
    url: string,
    providerLabel: string,
    onDone: () => void,
  ) {
    if (!isSafeHttpsOAuthUrl(url)) {
      popup?.close();
      onDone();
      const msg = `${providerLabel} returned an invalid sign-in link. Check server settings.`;
      setBannerFeedback({ tone: "error", message: msg });
      onToast(msg);
      return;
    }
    if (popup && !popup.closed) {
      try {
        popup.location.replace(url);
        popup.focus();
      } catch {
        popup.location.href = url;
      }
      const watch = window.setInterval(() => {
        if (popup.closed) {
          window.clearInterval(watch);
          onDone();
          if (!oauthPopupSucceededRef.current) {
            void refreshChannelsFast(qc);
          }
        }
      }, 600);
      return;
    }
    if (window.self === window.top) {
      window.location.assign(url);
      return;
    }
    onDone();
    const msg = `Your browser blocked the ${providerLabel} popup window. Click the button below to continue.`;
    setBannerFeedback({
      tone: "info",
      message: msg,
      actionLabel: `Open ${providerLabel} sign-in`,
      actionHref: url,
    });
    onToast(msg);
  }

  async function handleOneClickMeta(
    target: SocialKey | "all",
    options?: {
      capabilities?: readonly MetaCapabilityId[] | undefined;
      rerequest?: boolean | undefined;
      confirmSwitch?: boolean | undefined;
      switchAccount?: boolean | undefined;
      importExisting?: boolean | undefined;
      coexistence?: boolean | undefined;
    },
  ) {
    const label =
      target === "facebook"
        ? "Facebook"
        : target === "instagram"
          ? "Instagram"
          : target === "whatsapp"
            ? "WhatsApp"
            : "Meta";
    oauthPopupSucceededRef.current = false;
    setBannerFeedback(null);
    onClearExternalFeedback?.();
    setOauthBusy(target);
    // Open popup synchronously inside user click so Safari/mobile/Chrome don't block it after await
    const shouldPreopenPopup =
      channelsStatus?.metaOAuthAvailable !== false &&
      !(
        target === "instagram" &&
        !options?.confirmSwitch &&
        channelsStatus?.instagram.connected &&
        channelsStatus.instagram.authProvider === "instagram_login"
      );
    const popup = shouldPreopenPopup ? openOAuthPopupPending("oja_meta_oauth", label) : null;
    try {
      const res = await startMetaOAuth(target, options);
      if (res.code === "ig_switch_confirmation_required") {
        popup?.close();
        setOauthBusy(null);
        setPendingIgSwitch({
          kind: "meta_oauth",
          currentProvider: res.currentProvider ?? "instagram_login",
          targetProvider: res.targetProvider ?? "meta",
          currentHandle: res.currentHandle ?? channelsStatus?.instagram.handle,
          capabilities: options?.capabilities,
          rerequest: options?.rerequest,
        });
        return;
      }
      if (!res.configured || !res.url) {
        popup?.close();
        setOauthBusy(null);
        const msg =
          res.error ||
          "Automatic Meta sign-in isn't enabled on this server yet. Add META_APP_ID and META_APP_SECRET in your deployment environment, or enter your handle/page manually.";
        setBannerFeedback({ tone: "error", message: msg });
        onToast(msg);
        if (target !== "all" && !modalChannel) {
          openModal(target);
        }
        return;
      }

      navigateOrFallbackPopup(popup, res.url, label, () => setOauthBusy(null));
    } catch (err) {
      popup?.close();
      setOauthBusy(null);
      const detail = err instanceof Error && err.message ? ` (${err.message})` : "";
      const msg = `Could not start ${label} sign-in${detail}. Please try again.`;
      setBannerFeedback({ tone: "error", message: msg });
      onToast(msg);
    }
  }

  async function handleDirectInstagramOAuth(options?: {
    capabilities?: readonly MetaCapabilityId[] | undefined;
    confirmSwitch?: boolean | undefined;
  }) {
    if (
      !channelsStatus?.instagramOAuthAvailable &&
      (channelsStatus?.metaUnifiedInstagramAvailable || channelsStatus?.metaOAuthAvailable)
    ) {
      const fbCaps = options?.capabilities?.filter((c) => c.startsWith("ig_fb_"));
      await handleOneClickMeta("instagram", {
        ...(fbCaps && fbCaps.length > 0 ? { capabilities: fbCaps } : {}),
        confirmSwitch: options?.confirmSwitch,
      });
      return;
    }
    oauthPopupSucceededRef.current = false;
    setBannerFeedback(null);
    onClearExternalFeedback?.();
    setOauthBusy("instagram");
    const shouldPreopenPopup =
      channelsStatus?.instagramOAuthAvailable !== false &&
      !(
        !options?.confirmSwitch &&
        channelsStatus?.instagram.connected &&
        channelsStatus.instagram.authProvider !== "instagram_login"
      );
    const popup = shouldPreopenPopup
      ? openOAuthPopupPending("selliboo_instagram_oauth", "Instagram")
      : null;
    try {
      const res = await startInstagramOAuth(options);
      if (res.code === "ig_switch_confirmation_required") {
        popup?.close();
        setOauthBusy(null);
        setPendingIgSwitch({
          kind: "instagram_oauth",
          currentProvider: res.currentProvider ?? "meta",
          targetProvider: res.targetProvider ?? "instagram_login",
          currentHandle: res.currentHandle ?? channelsStatus?.instagram.handle,
          capabilities: options?.capabilities,
        });
        return;
      }
      if (!res.configured || !res.url) {
        popup?.close();
        setOauthBusy(null);
        const msg =
          res.error ||
          "Automatic Instagram sign-in isn't enabled on this server yet. Add INSTAGRAM_APP_ID & INSTAGRAM_APP_SECRET (or META_APP_ID & META_APP_SECRET) in your deployment environment.";
        setBannerFeedback({ tone: "error", message: msg });
        onToast(msg);
        if (!modalChannel) {
          openModal("instagram");
        }
        return;
      }

      navigateOrFallbackPopup(popup, res.url, "Instagram", () => setOauthBusy(null));
    } catch (err) {
      popup?.close();
      setOauthBusy(null);
      const detail = err instanceof Error && err.message ? ` (${err.message})` : "";
      const msg = `Could not start Instagram sign-in${detail}. Please try again.`;
      setBannerFeedback({ tone: "error", message: msg });
      onToast(msg);
    }
  }

  function handleSmartInstagramConnect() {
    if (channelsStatus?.instagramOAuthAvailable) {
      void handleDirectInstagramOAuth();
      return;
    }
    if (channelsStatus?.metaUnifiedInstagramAvailable || channelsStatus?.metaOAuthAvailable) {
      void handleOneClickMeta("instagram");
      return;
    }
    setBannerFeedback({
      tone: "info",
      message:
        "Automatic Instagram sign-in isn't enabled on this server yet. You can save your @handle below for now, or enable Instagram/Meta keys on your live deployment.",
    });
    openModal("instagram");
  }

  async function handleRefreshInstagramToken() {
    setRefreshingIgToken(true);
    try {
      const res = await refreshDirectInstagramToken();
      if (!res.ok) {
        onToast(res.error || "Could not refresh Instagram token. Please reconnect Instagram.");
        void refreshChannelsFast(qc);
        if (permissionsChannel === "instagram") {
          void loadPermissionsSnapshot(true);
        }
        return;
      }
      if (res.channels) {
        setPermissionsData(res.channels);
        syncChannelCachesFromStatus(qc, res.channels);
        invalidateChannelRelatedQueries(qc);
      } else {
        void onRefresh();
      }
      onToast("Instagram token refreshed.");
    } finally {
      setRefreshingIgToken(false);
    }
  }

  async function handleConnectTikTok(options?: {
    forcePrompt?: boolean;
    authMode?: "account_holder" | "advertiser";
  }) {
    oauthPopupSucceededRef.current = false;
    setBannerFeedback(null);
    onClearExternalFeedback?.();
    setTiktokBusy(true);
    setTiktokConfigNotice(null);
    const shouldPreopenPopup = channelsStatus?.tiktokBusinessOAuthAvailable !== false;
    const popup = shouldPreopenPopup
      ? openOAuthPopupPending("selliboo_tiktok_oauth", "TikTok")
      : null;
    try {
      const res = await startTikTokOAuth("business", options);
      if (!res.configured || !res.url) {
        popup?.close();
        setTiktokBusy(false);
        setTiktokModalOpen(true);
        setShowTikTokUrls(true);
        const msg =
          res.error ||
          "Automatic TikTok sign-in isn't enabled on this server yet. Add TIKTOK_BUSINESS_APP_ID and TIKTOK_BUSINESS_APP_SECRET in server environment variables.";
        setTiktokConfigNotice(msg);
        setBannerFeedback({ tone: "error", message: msg });
        return;
      }
      navigateOrFallbackPopup(popup, res.url, "TikTok", () => setTiktokBusy(false));
    } catch (err) {
      popup?.close();
      setTiktokBusy(false);
      const detail = err instanceof Error && err.message ? ` (${err.message})` : "";
      const msg = `Could not start TikTok sign-in${detail}. Please try again.`;
      setBannerFeedback({ tone: "error", message: msg });
      onToast(msg);
    }
  }

  async function handleRunHealthCheck() {
    setCheckingHealth(true);
    try {
      const res = await runChannelsHealthCheck();
      if (res.error) {
        onToast(res.error);
        return;
      }
      if (res.channels) {
        setPermissionsData(res.channels);
        syncChannelCachesFromStatus(qc, res.channels);
        invalidateChannelRelatedQueries(qc);
      } else {
        void onRefresh();
      }
      onToast("Channel health diagnostics updated.");
    } finally {
      setCheckingHealth(false);
    }
  }

  async function handleSaveConnection(confirmSwitch = false) {
    if (!modalChannel) return;
    setModalError(null);
    if (
      modalChannel === "whatsapp" &&
      waRegisterPin.trim() &&
      !/^\d{6}$/.test(waRegisterPin.trim())
    ) {
      const msg = "Cloud API registration PIN must be exactly 6 digits.";
      setModalError(msg);
      onToast(msg);
      return;
    }
    if (modalChannel === "whatsapp") {
      const isManualCloud = Boolean(
        waPhoneNumberId.trim() || waAccessToken.trim() || waWabaId.trim(),
      );
      if (isManualCloud) {
        if (!waPhoneNumberId.trim()) {
          const msg = "Enter your Meta Phone Number ID to connect WhatsApp Cloud API.";
          setModalError(msg);
          onToast(msg);
          return;
        }
        if (!waWabaId.trim()) {
          const msg =
            "Enter your WhatsApp Business Account ID (WABA). Each merchant workspace requires its own isolated Phone Number ID, WABA ID, and Access Token.";
          setModalError(msg);
          onToast(msg);
          return;
        }
        const keepingExistingToken =
          Boolean(channelsStatus?.whatsapp.hasAccessToken) &&
          waPhoneNumberId.trim() === (channelsStatus?.whatsapp.phoneNumberId || "").trim() &&
          waWabaId.trim() === (channelsStatus?.whatsapp.wabaId || "").trim();
        if (!waAccessToken.trim() && !keepingExistingToken) {
          const msg =
            "Enter the Cloud API Access Token belonging to this Phone Number ID and WABA ID.";
          setModalError(msg);
          onToast(msg);
          return;
        }
      }
    }
    setSaving(true);
    try {
      let payload: Record<string, string | boolean>;
      if (modalChannel === "whatsapp") {
        const isManualCloud = Boolean(
          waPhoneNumberId.trim() || waAccessToken.trim() || waWabaId.trim(),
        );
        payload = {
          displayPhone: waPhone.trim(),
          phoneNumberId: waPhoneNumberId.trim(),
          ...(waWabaId.trim() ? { wabaId: waWabaId.trim() } : {}),
          ...(waRegisterPin.trim() ? { registerPin: waRegisterPin.trim() } : {}),
          connectionMode: isManualCloud ? "manual" : "easy",
          ...(waAccessToken.trim() ? { accessToken: waAccessToken.trim() } : {}),
          ...(waVerifyToken.trim() ? { verifyToken: waVerifyToken.trim() } : {}),
          ...(waAppSecret.trim() ? { appSecret: waAppSecret.trim() } : {}),
        };
      } else if (modalChannel === "instagram") {
        const isManual = Boolean(igAccountId.trim() || igAccessToken.trim());
        payload = {
          handle: igHandle.trim().replace(/^@/, ""),
          accountId: igAccountId.trim(),
          connectionMode: isManual ? "manual" : "easy",
          ...(isManual ? { authProvider: igManualProvider } : {}),
          ...(isManual && igManualProvider === "meta" && igLinkedPageId.trim()
            ? { linkedPageId: igLinkedPageId.trim() }
            : {}),
          ...(isManual && igManualProvider === "meta" && igLinkedPageName.trim()
            ? { linkedPageName: igLinkedPageName.trim() }
            : {}),
          ...(confirmSwitch ? { confirmSwitch: true } : {}),
          ...(igAccessToken.trim() ? { accessToken: igAccessToken.trim() } : {}),
          ...(igVerifyToken.trim() ? { verifyToken: igVerifyToken.trim() } : {}),
        };
      } else {
        payload = {
          pageName: fbPageName.trim(),
          pageId: fbPageId.trim(),
          connectionMode: fbPageId.trim() || fbAccessToken.trim() ? "manual" : "easy",
          ...(fbAccessToken.trim() ? { accessToken: fbAccessToken.trim() } : {}),
          ...(fbVerifyToken.trim() ? { verifyToken: fbVerifyToken.trim() } : {}),
        };
      }

      const res = await connectTenantChannel(modalChannel, payload);
      if (res.code === "ig_switch_confirmation_required") {
        setPendingIgSwitch({
          kind: "manual",
          currentProvider: res.currentProvider ?? "meta",
          targetProvider: res.targetProvider ?? igManualProvider,
          currentHandle: res.currentHandle ?? channelsStatus?.instagram.handle,
        });
        return;
      }
      if (res.error) {
        setModalError(res.error);
        onToast(res.error);
        return;
      }

      const connectedChannel = modalChannel;
      const waPhoneInput = waPhone.trim();
      if (res.channels) {
        setPermissionsData(res.channels);
        syncChannelCachesFromStatus(qc, res.channels);
      }
      setModalChannel(null);
      setModalError(null);
      onToast(
        connectedChannel === "whatsapp" && res.channels?.whatsapp.displayPhone
          ? `WhatsApp connected (${res.channels.whatsapp.displayPhone}).`
          : `${channelLabel(connectedChannel)} connected.`,
      );

      if (connectedChannel === "whatsapp") {
        const syncedPhone = res.channels?.whatsapp.displayPhone || waPhoneInput;
        if (syncedPhone) {
          void supabase.auth.getUser().then(({ data: u }) => {
            if (u.user) {
              return supabase.from("profiles").update({ phone: syncedPhone }).eq("id", u.user.id);
            }
            return undefined;
          });
        }
      }
      invalidateChannelRelatedQueries(qc);
    } finally {
      setSaving(false);
    }
  }

  async function handleConfirmPendingIgSwitch() {
    if (!pendingIgSwitch) return;
    const action = pendingIgSwitch;
    setPendingIgSwitch(null);
    if (action.kind === "meta_oauth") {
      await handleOneClickMeta("instagram", {
        capabilities: action.capabilities,
        rerequest: action.rerequest,
        confirmSwitch: true,
      });
    } else if (action.kind === "instagram_oauth") {
      await handleDirectInstagramOAuth({
        capabilities: action.capabilities,
        confirmSwitch: true,
      });
    } else {
      await handleSaveConnection(true);
    }
  }

  async function handleDisconnect() {
    if (!disconnectTarget) return;
    const target = disconnectTarget;
    const snapshot = snapshotChannelCaches(qc);
    const prevPermissions = permissionsData;
    const baseChannels = channelsStatus ?? permissionsData;

    setDisconnectTarget(null);
    if (baseChannels) {
      const optimistic = buildOptimisticDisconnectedChannels(baseChannels, target);
      setPermissionsData(optimistic);
      syncChannelCachesFromStatus(qc, optimistic);
    }
    onToast(`${channelLabel(target)} disconnected.`);

    try {
      const res =
        target === "tiktok_business"
          ? await disconnectTenantChannel("tiktok", "business")
          : await disconnectTenantChannel(target);
      if (res.error) {
        restoreChannelCaches(qc, snapshot);
        setPermissionsData(prevPermissions);
        onToast(res.error);
        return;
      }
      if (res.channels) {
        setPermissionsData(res.channels);
        syncChannelCachesFromStatus(qc, res.channels);
      }
      invalidateChannelRelatedQueries(qc);
    } catch (err) {
      restoreChannelCaches(qc, snapshot);
      setPermissionsData(prevPermissions);
      onToast(err instanceof Error ? err.message : `Could not disconnect ${channelLabel(target)}.`);
    }
  }

  function channelLabel(ch: DisconnectKey): string {
    if (ch === "tiktok_business") return "TikTok Business Account";
    if (ch === "whatsapp") return "WhatsApp Business";
    if (ch === "instagram") return "Instagram";
    return "Facebook Page";
  }

  const businessTikTok: TikTokPublicChannelSlot | undefined =
    channelsStatus?.tiktokBusiness ??
    (channelsStatus?.tiktok?.connected && channelsStatus.tiktok.accountType === "business"
      ? channelsStatus.tiktok
      : undefined);

  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const activeWebhookUrl =
    modalChannel === "whatsapp"
      ? `${origin}${channelsStatus?.whatsapp.webhookPath || "/api/webhooks/whatsapp"}`
      : `${origin}${channelsStatus?.instagram.webhookPath || "/api/webhooks/meta"}`;

  const connectedCount = [
    channelsStatus?.whatsapp.connected,
    channelsStatus?.instagram.connected,
    channelsStatus?.facebook.connected,
    businessTikTok?.connected,
    channelsStatus?.websiteChat.connected,
  ].filter(Boolean).length;

  const canMetaOAuth = Boolean(channelsStatus?.metaOAuthAvailable);
  const canIgOAuth = Boolean(
    channelsStatus?.instagramOAuthAvailable ||
    channelsStatus?.metaUnifiedInstagramAvailable ||
    channelsStatus?.metaOAuthAvailable,
  );
  const canTikTokOAuth = Boolean(channelsStatus?.tiktokBusinessOAuthAvailable);

  return (
    <div className="space-y-5">
      {storagePersistent === false && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-xl border border-[#FDE68A] bg-[#FFFAEB] px-4 py-3 text-xs leading-relaxed text-[#92400E]"
        >
          <AlertTriangle size={16} className="mt-0.5 shrink-0 text-[#D97706]" aria-hidden="true" />
          <div>
            <p className="font-bold text-[#78350F]">
              Temporary server storage active — connections will not persist across reloads
            </p>
            <p className="mt-0.5">
              Add{" "}
              <code className="rounded bg-white/80 px-1 py-0.5 font-mono text-[11px]">
                SUPABASE_SERVICE_ROLE_KEY
              </code>{" "}
              (and{" "}
              <code className="rounded bg-white/80 px-1 py-0.5 font-mono text-[11px]">
                SUPABASE_URL
              </code>
              ) in your hosting Production environment variables, then redeploy so connected
              channels are saved permanently.
            </p>
          </div>
        </div>
      )}

      {/* Clean Header — Per-Channel 1-Click First */}
      <div className="rounded-xl border border-[#E5E2F5] bg-white p-5 sm:p-6">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-lg font-bold text-[#16132B]">Connected channels</h2>
            <p className="mt-1 text-sm text-[#524E6E]">
              Connect each channel below in one quick tap so customer DMs, comments, and orders land
              straight in your inbox. To run paid ads later, connect your Ad Account directly inside{" "}
              <Link to="/ads-manager" className="font-semibold text-[#6039F5] hover:underline">
                Ads Manager
              </Link>
              .
            </p>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-[#F2EEFE] pt-3.5 text-xs text-[#524E6E]">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="font-semibold text-[#16132B] tabular-nums">
              {connectedCount} of 5 connected
            </span>
            <span aria-hidden="true">·</span>
            <span>
              {canMetaOAuth
                ? "1-click sign-in ready"
                : "Manual link mode ready (automatic sign-in keys not set on this server)"}
            </span>
          </div>
          <button
            type="button"
            onClick={() => setShowTools((v) => !v)}
            className="inline-flex items-center gap-1 font-semibold text-[#524E6E] hover:text-[#16132B]"
          >
            <span>Advanced tools</span>
            {showTools ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </button>
        </div>

        {showTools && (
          <div className="mt-3.5 space-y-3 border-t border-[#F2EEFE] pt-3.5">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void handleOneClickMeta("all")}
                disabled={oauthBusy !== null}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-[#C6C0DE] bg-white px-3 text-xs font-semibold text-[#16132B] hover:bg-[#F7F6FC] disabled:opacity-60"
              >
                {oauthBusy === "all" ? (
                  <Loader2 size={13} className="animate-spin" aria-hidden="true" />
                ) : (
                  <Sparkles size={13} aria-hidden="true" />
                )}
                <span>{oauthBusy === "all" ? "Connecting…" : "Connect all Meta bundle"}</span>
              </button>
              <button
                type="button"
                onClick={() => void handleOneClickMeta("facebook", { switchAccount: true })}
                disabled={oauthBusy !== null}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-[#C6C0DE] bg-white px-3 text-xs font-semibold text-[#16132B] hover:bg-[#F7F6FC] disabled:opacity-60"
              >
                <span>Switch Facebook account</span>
              </button>
              <button
                type="button"
                onClick={() => void handleRunHealthCheck()}
                disabled={checkingHealth}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-[#C6C0DE] bg-white px-3 text-xs font-semibold text-[#16132B] hover:bg-[#F7F6FC] disabled:opacity-60"
              >
                {checkingHealth ? (
                  <Loader2 size={13} className="animate-spin" aria-hidden="true" />
                ) : (
                  <RefreshCw size={13} aria-hidden="true" />
                )}
                <span>{checkingHealth ? "Checking…" : "Run health check"}</span>
              </button>
              <button
                type="button"
                onClick={() => setAssetPickerOpen(true)}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-[#C6C0DE] bg-white px-3 text-xs font-semibold text-[#16132B] hover:bg-[#F7F6FC]"
              >
                <span>Choose Meta assets</span>
              </button>
              <button
                type="button"
                onClick={() => setDiagnosticsOpen(true)}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-[#C6C0DE] bg-white px-3 text-xs font-semibold text-[#16132B] hover:bg-[#F7F6FC]"
              >
                <span>Webhook diagnostics</span>
              </button>
              <button
                type="button"
                onClick={() => setShowMetaUrls((v) => !v)}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-[#C6C0DE] bg-white px-3 text-xs font-semibold text-[#16132B] hover:bg-[#F7F6FC]"
              >
                <span>Callback URLs</span>
                {showMetaUrls ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
              </button>
              <Link
                to="/ads-manager"
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-[#C6C0DE] bg-white px-3 text-xs font-semibold text-[#16132B] hover:bg-[#F7F6FC]"
              >
                <span>Meta Ads Manager</span>
              </Link>
              <Link
                to="/manage-accounts"
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-[#C6C0DE] bg-white px-3 text-xs font-semibold text-[#16132B] hover:bg-[#F7F6FC]"
              >
                <Share2 size={13} aria-hidden="true" />
                <span>Social Studio</span>
              </Link>
            </div>

            {showMetaUrls && (
              <div className="space-y-3 rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] p-4">
                <p className="text-xs leading-relaxed text-[#28234A]">
                  Paste these callback URLs inside your Meta App Dashboard (with{" "}
                  <strong>HTTPS</strong> enforced and{" "}
                  <code className="rounded bg-white px-1 py-0.5 font-mono text-[11px]">
                    selliboo.com.ng
                  </code>{" "}
                  in App Domains).
                </p>
                <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
                  {[
                    {
                      label: "Facebook / Meta Callback URL",
                      value: channelsStatus?.metaRedirectUri || META_PRODUCTION_REDIRECT_URI,
                      toast: "Meta OAuth Redirect URI copied",
                    },
                    {
                      label: "Direct Instagram Callback URL",
                      value:
                        channelsStatus?.instagramRedirectUri || INSTAGRAM_PRODUCTION_REDIRECT_URI,
                      toast: "Instagram OAuth Redirect URI copied",
                    },
                    {
                      label: "Deauthorize Callback URL (Meta)",
                      value: META_DEAUTHORIZE_URI,
                      toast: "Meta Deauthorize URL copied",
                    },
                    {
                      label: "Deauthorize Callback URL (Instagram)",
                      value: INSTAGRAM_DEAUTHORIZE_URI,
                      toast: "Instagram Deauthorize URL copied",
                    },
                    {
                      label: "Data Deletion Request URL (API)",
                      value: META_DATA_DELETION_URI,
                      toast: "Meta Data Deletion API URL copied",
                    },
                    {
                      label: "Data Deletion Instructions URL",
                      value: META_DATA_DELETION_INFO_URI,
                      toast: "Data Deletion Instructions URL copied",
                    },
                  ].map((row) => (
                    <div key={row.label}>
                      <span className="block text-[11px] font-semibold text-[#28234A]">
                        {row.label}
                      </span>
                      <div className="mt-1 flex items-center gap-2">
                        <code className="flex-1 truncate rounded border border-[#E5E2F5] bg-white px-2.5 py-1.5 font-mono text-[11px] text-[#16132B]">
                          {row.value}
                        </code>
                        <button
                          type="button"
                          onClick={() => {
                            if (navigator.clipboard) {
                              void navigator.clipboard.writeText(row.value);
                              onToast(row.toast);
                            }
                          }}
                          className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-[#C6C0DE] bg-white px-2.5 text-xs font-semibold text-[#16132B]"
                        >
                          <Copy size={12} />
                          <span>Copy</span>
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Inline Connection Status / Error / Popup Fallback Banner */}
      {bannerFeedback && (
        <div
          role={bannerFeedback.tone === "error" ? "alert" : "status"}
          className={`flex items-start justify-between gap-3 rounded-xl border px-4 py-3 text-sm ${
            bannerFeedback.tone === "error"
              ? "border-[#FECDCA] bg-[#FEF3F2] text-[#B42318]"
              : bannerFeedback.tone === "success"
                ? "border-[#ABEFC6] bg-[#ECFDF3] text-[#027A48]"
                : "border-[#DFD8FC] bg-[#F7F6FC] text-[#16132B]"
          }`}
        >
          <div className="flex items-start gap-2.5 min-w-0">
            {bannerFeedback.tone === "error" ? (
              <XCircle size={17} className="mt-0.5 shrink-0" aria-hidden="true" />
            ) : bannerFeedback.tone === "success" ? (
              <CheckCircle2 size={17} className="mt-0.5 shrink-0" aria-hidden="true" />
            ) : (
              <AlertTriangle
                size={17}
                className="mt-0.5 shrink-0 text-[#6039F5]"
                aria-hidden="true"
              />
            )}
            <div className="min-w-0 space-y-2">
              <p className="leading-relaxed">{bannerFeedback.message}</p>
              {bannerFeedback.actionHref && bannerFeedback.actionLabel && (
                <a
                  href={bannerFeedback.actionHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-[#6039F5] px-3.5 text-xs font-semibold text-white hover:bg-[#4C26DC]"
                >
                  <span>{bannerFeedback.actionLabel}</span>
                  <ExternalLink size={13} aria-hidden="true" />
                </a>
              )}
            </div>
          </div>
          <button
            type="button"
            aria-label="Dismiss message"
            onClick={() => {
              setBannerFeedback(null);
              onClearExternalFeedback?.();
            }}
            className="shrink-0 rounded-md p-1 opacity-75 hover:opacity-100"
          >
            <X size={15} />
          </button>
        </div>
      )}

      {/* Simple 1-Click Channel List */}
      <div className="rounded-xl border border-[#E5E2F5] bg-white divide-y divide-[#F2EEFE]">
        {/* Instagram */}
        <div className="p-5 sm:p-6 flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
          <div className="flex items-start gap-3.5 min-w-0">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#FCEEF5] text-[#B4236C]">
              <Instagram size={20} aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                <h3 className="text-base font-semibold text-[#16132B]">Instagram</h3>
                <span aria-hidden="true" className="text-[#C6C0DE]">
                  ·
                </span>
                <HealthBadge health={channelsStatus?.instagram.health} />
              </div>
              <p className="mt-1 text-sm text-[#524E6E]">
                {channelsStatus?.instagram.connected
                  ? `${
                      channelsStatus.instagram.handle
                        ? `@${channelsStatus.instagram.handle}`
                        : channelsStatus.instagram.accountId
                    } · ${
                      channelsStatus.instagram.authProvider === "instagram_login"
                        ? "Instagram Login"
                        : channelsStatus.instagram.linkedPageName
                          ? `Linked to ${channelsStatus.instagram.linkedPageName}`
                          : "Connected via Facebook"
                    }`
                  : channelsStatus?.instagramOAuthAvailable
                    ? "Reply to DMs, sync comments, and publish posts straight from Selliboo."
                    : "Reply to DMs, sync comments, and publish posts — signs in via your linked Facebook Page."}
              </p>
              {channelsStatus?.instagram.connected && channelsStatus.instagram.expiringSoon && (
                <p className="mt-1 flex items-center gap-1.5 text-xs font-medium text-[#8A5300]">
                  <AlertTriangle size={13} aria-hidden="true" />
                  <span>Connection expiring soon — click Refresh to keep syncing.</span>
                </p>
              )}
              {channelsStatus?.instagram.connected &&
                summarizeSnapshotIssues(channelsStatus.instagram.capabilitiesSnapshot) && (
                  <p className="mt-1 flex items-center gap-1.5 text-xs font-medium text-[#B42318]">
                    <ShieldAlert size={13} aria-hidden="true" />
                    <span>
                      {summarizeSnapshotIssues(channelsStatus.instagram.capabilitiesSnapshot)}
                    </span>
                  </p>
                )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {channelsStatus?.instagram.connected ? (
              <>
                {channelsStatus.instagram.authProvider === "instagram_login" &&
                  channelsStatus.instagram.hasAccessToken &&
                  channelsStatus.instagram.expiringSoon && (
                    <button
                      type="button"
                      disabled={refreshingIgToken}
                      onClick={() => void handleRefreshInstagramToken()}
                      className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#C6C0DE] bg-white px-3 text-xs font-semibold text-[#16132B] hover:bg-[#F7F6FC] disabled:opacity-60 whitespace-nowrap"
                    >
                      <RefreshCw
                        size={13}
                        className={refreshingIgToken ? "animate-spin" : ""}
                        aria-hidden="true"
                      />
                      <span>{refreshingIgToken ? "Refreshing…" : "Refresh"}</span>
                    </button>
                  )}
                {(channelsStatus.instagram.capabilitiesSnapshot?.tokenStatus === "revoked" ||
                  channelsStatus.instagram.capabilitiesSnapshot?.tokenStatus === "expired" ||
                  channelsStatus.instagram.health?.status === "error") && (
                  <button
                    type="button"
                    disabled={oauthBusy !== null}
                    onClick={() => {
                      if (channelsStatus.instagram.authProvider === "instagram_login") {
                        void handleDirectInstagramOAuth();
                      } else {
                        void handleOneClickMeta("instagram", { rerequest: true });
                      }
                    }}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#FECDCA] bg-[#FEF3F2] px-3 text-xs font-semibold text-[#B42318] hover:bg-[#FEE4E2] whitespace-nowrap"
                  >
                    <Wrench size={13} aria-hidden="true" />
                    <span>Reconnect</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => openModal("instagram")}
                  className="min-h-[40px] rounded-lg border border-[#C6C0DE] bg-white px-3.5 text-sm font-semibold text-[#16132B] hover:bg-[#F7F6FC] whitespace-nowrap"
                >
                  Manage
                </button>
                <button
                  type="button"
                  onClick={() => setDisconnectTarget("instagram")}
                  className="min-h-[40px] rounded-lg border border-[#E5B8B2] bg-white px-3.5 text-sm font-semibold text-[#B42318] hover:bg-[#FEF3F2] whitespace-nowrap"
                >
                  Disconnect
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => openModal("instagram")}
                  className="min-h-[40px] rounded-lg px-3 text-xs font-semibold text-[#524E6E] hover:bg-[#F7F6FC] hover:text-[#16132B] whitespace-nowrap"
                >
                  Options
                </button>
                <button
                  type="button"
                  disabled={oauthBusy !== null}
                  onClick={handleSmartInstagramConnect}
                  className="inline-flex min-h-[40px] items-center gap-2 rounded-lg bg-[#6039F5] px-4 text-sm font-semibold text-white hover:bg-[#4C26DC] disabled:opacity-60 whitespace-nowrap"
                >
                  {oauthBusy === "instagram" && (
                    <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                  )}
                  <span>{oauthBusy === "instagram" ? "Connecting…" : "Connect Instagram"}</span>
                </button>
              </>
            )}
          </div>
        </div>

        {/* Facebook Page */}
        <div className="p-5 sm:p-6 flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
          <div className="flex items-start gap-3.5 min-w-0">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#EDF3FC] text-[#1D4ED8]">
              <Globe size={20} aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                <h3 className="text-base font-semibold text-[#16132B]">Facebook Page</h3>
                <span aria-hidden="true" className="text-[#C6C0DE]">
                  ·
                </span>
                <HealthBadge health={channelsStatus?.facebook.health} />
              </div>
              <p className="mt-1 text-sm text-[#524E6E]">
                {channelsStatus?.facebook.connected
                  ? `${channelsStatus.facebook.pageName || channelsStatus.facebook.pageId}`
                  : "Reply to Messenger chats, sync Page comments, and publish posts."}
              </p>
              {channelsStatus?.facebook.connected &&
                summarizeSnapshotIssues(channelsStatus.facebook.capabilitiesSnapshot) && (
                  <p className="mt-1 flex items-center gap-1.5 text-xs font-medium text-[#B42318]">
                    <ShieldAlert size={13} aria-hidden="true" />
                    <span>
                      {summarizeSnapshotIssues(channelsStatus.facebook.capabilitiesSnapshot)}
                    </span>
                  </p>
                )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {channelsStatus?.facebook.connected ? (
              <>
                {(channelsStatus.facebook.capabilitiesSnapshot?.tokenStatus === "revoked" ||
                  channelsStatus.facebook.capabilitiesSnapshot?.tokenStatus === "expired" ||
                  channelsStatus.facebook.health?.status === "error") && (
                  <button
                    type="button"
                    disabled={oauthBusy !== null}
                    onClick={() => void handleOneClickMeta("facebook", { rerequest: true })}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#FECDCA] bg-[#FEF3F2] px-3 text-xs font-semibold text-[#B42318] hover:bg-[#FEE4E2] whitespace-nowrap"
                  >
                    <Wrench size={13} aria-hidden="true" />
                    <span>Reconnect</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => openModal("facebook")}
                  className="min-h-[40px] rounded-lg border border-[#C6C0DE] bg-white px-3.5 text-sm font-semibold text-[#16132B] hover:bg-[#F7F6FC] whitespace-nowrap"
                >
                  Manage
                </button>
                <button
                  type="button"
                  onClick={() => setDisconnectTarget("facebook")}
                  className="min-h-[40px] rounded-lg border border-[#E5B8B2] bg-white px-3.5 text-sm font-semibold text-[#B42318] hover:bg-[#FEF3F2] whitespace-nowrap"
                >
                  Disconnect
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => openModal("facebook")}
                  className="min-h-[40px] rounded-lg px-3 text-xs font-semibold text-[#524E6E] hover:bg-[#F7F6FC] hover:text-[#16132B] whitespace-nowrap"
                >
                  Manual
                </button>
                <button
                  type="button"
                  disabled={oauthBusy !== null}
                  onClick={() => {
                    if (canMetaOAuth) {
                      void handleOneClickMeta("facebook");
                    } else {
                      setBannerFeedback({
                        tone: "info",
                        message:
                          "Automatic Facebook sign-in isn't enabled on this server yet. You can save your Page name below for now, or enable Meta keys on your live deployment.",
                      });
                      openModal("facebook");
                    }
                  }}
                  className="inline-flex min-h-[40px] items-center gap-2 rounded-lg bg-[#6039F5] px-4 text-sm font-semibold text-white hover:bg-[#4C26DC] disabled:opacity-60 whitespace-nowrap"
                >
                  {oauthBusy === "facebook" && (
                    <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                  )}
                  <span>{oauthBusy === "facebook" ? "Connecting…" : "Connect Facebook"}</span>
                </button>
              </>
            )}
          </div>
        </div>

        {/* WhatsApp Business */}
        <div className="p-5 sm:p-6 flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
          <div className="flex items-start gap-3.5 min-w-0">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#F2EEFE] text-[#6039F5]">
              <MessageSquare size={20} aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                <h3 className="text-base font-semibold text-[#16132B]">WhatsApp Business</h3>
                <span aria-hidden="true" className="text-[#C6C0DE]">
                  ·
                </span>
                <HealthBadge health={channelsStatus?.whatsapp.health} />
              </div>
              <p className="mt-1 text-sm text-[#524E6E]">
                {channelsStatus?.whatsapp.connected
                  ? `${channelsStatus.whatsapp.displayPhone || "WhatsApp connected"} · ${
                      channelsStatus.whatsapp.connectionMode === "oauth"
                        ? channelsStatus.whatsapp.coexistenceMode
                          ? "Meta Embedded Signup (Coexistence)"
                          : "Connected with Meta Cloud API"
                        : channelsStatus.whatsapp.hasAccessToken &&
                            channelsStatus.whatsapp.phoneNumberId
                          ? "Cloud API verified"
                          : "Easy Link mode (manual wa.me links)"
                    }`
                  : "Receive orders, send payment links, and reply from one inbox."}
              </p>
              {channelsStatus?.whatsapp.connected &&
                summarizeSnapshotIssues(channelsStatus.whatsapp.capabilitiesSnapshot) && (
                  <p className="mt-1 flex items-center gap-1.5 text-xs font-medium text-[#B42318]">
                    <ShieldAlert size={13} aria-hidden="true" />
                    <span>
                      {summarizeSnapshotIssues(channelsStatus.whatsapp.capabilitiesSnapshot)}
                    </span>
                  </p>
                )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {channelsStatus?.whatsapp.connected ? (
              <>
                {!channelsStatus.whatsapp.phoneNumberId && canMetaOAuth && (
                  <button
                    type="button"
                    onClick={() => setEmbeddedSignupOpen(true)}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#C6C0DE] bg-[#F7F6FC] px-3 text-xs font-semibold text-[#4C26DC] hover:bg-[#EFEBFB] whitespace-nowrap"
                  >
                    <Sparkles size={13} aria-hidden="true" />
                    <span>Upgrade to Cloud API</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => openModal("whatsapp")}
                  className="min-h-[40px] rounded-lg border border-[#C6C0DE] bg-white px-3.5 text-sm font-semibold text-[#16132B] hover:bg-[#F7F6FC] whitespace-nowrap"
                >
                  Manage
                </button>
                <button
                  type="button"
                  onClick={() => setDisconnectTarget("whatsapp")}
                  className="min-h-[40px] rounded-lg border border-[#E5B8B2] bg-white px-3.5 text-sm font-semibold text-[#B42318] hover:bg-[#FEF3F2] whitespace-nowrap"
                >
                  Disconnect
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => openModal("whatsapp")}
                  className="min-h-[40px] rounded-lg px-3 text-xs font-semibold text-[#524E6E] hover:bg-[#F7F6FC] hover:text-[#16132B] whitespace-nowrap"
                >
                  Use number
                </button>
                <button
                  type="button"
                  disabled={oauthBusy !== null}
                  onClick={() => {
                    const embeddedReady = Boolean(
                      channelsStatus?.metaLoginConfigs?.some(
                        (c) => c.useCase === "whatsapp_embedded" && c.configured,
                      ),
                    );
                    if (canMetaOAuth && embeddedReady) {
                      setEmbeddedSignupOpen(true);
                    } else if (canMetaOAuth) {
                      void handleOneClickMeta("whatsapp");
                    } else {
                      openModal("whatsapp");
                    }
                  }}
                  className="inline-flex min-h-[40px] items-center gap-2 rounded-lg bg-[#6039F5] px-4 text-sm font-semibold text-white hover:bg-[#4C26DC] disabled:opacity-60 whitespace-nowrap"
                >
                  {oauthBusy === "whatsapp" && (
                    <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                  )}
                  <span>{oauthBusy === "whatsapp" ? "Connecting…" : "Connect WhatsApp"}</span>
                </button>
              </>
            )}
          </div>
        </div>

        {/* TikTok Business */}
        <div className="p-5 sm:p-6 flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
          <div className="flex items-start gap-3.5 min-w-0">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#16132B] text-white">
              <Music2 size={20} aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                <h3 className="text-base font-semibold text-[#16132B]">TikTok Business</h3>
                <span aria-hidden="true" className="text-[#C6C0DE]">
                  ·
                </span>
                <HealthBadge health={businessTikTok?.health} />
              </div>
              <p className="mt-1 text-sm text-[#524E6E]">
                {businessTikTok?.connected
                  ? `${businessTikTok.displayName || "TikTok Business account"}${
                      businessTikTok.username &&
                      businessTikTok.displayName !== `@${businessTikTok.username}`
                        ? ` (@${businessTikTok.username})`
                        : ""
                    }`
                  : "Sync buyer comments, publish videos, and reply to DMs with a free TikTok Business account."}
              </p>
              {businessTikTok?.connected &&
                businessTikTok.scopes &&
                businessTikTok.scopes.length > 0 && (
                  <p className="mt-1 text-xs text-[#524E6E]">
                    {businessTikTok.scopes.map((s) => formatTikTokCapability(s)).join(" · ")}
                  </p>
                )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {businessTikTok?.connected ? (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setTiktokConfigNotice(null);
                    setShowTikTokUrls(false);
                    setTiktokModalOpen(true);
                  }}
                  className="min-h-[40px] rounded-lg border border-[#C6C0DE] bg-white px-3.5 text-sm font-semibold text-[#16132B] hover:bg-[#F7F6FC] whitespace-nowrap"
                >
                  Manage
                </button>
                <button
                  type="button"
                  onClick={() => setDisconnectTarget("tiktok_business")}
                  className="min-h-[40px] rounded-lg border border-[#E5B8B2] bg-white px-3.5 text-sm font-semibold text-[#B42318] hover:bg-[#FEF3F2] whitespace-nowrap"
                >
                  Disconnect
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setTiktokConfigNotice(null);
                    setShowTikTokUrls(false);
                    setTiktokModalOpen(true);
                  }}
                  className="min-h-[40px] rounded-lg px-3 text-xs font-semibold text-[#524E6E] hover:bg-[#F7F6FC] hover:text-[#16132B] whitespace-nowrap"
                >
                  Guide
                </button>
                <button
                  type="button"
                  disabled={tiktokBusy}
                  onClick={() => {
                    if (canTikTokOAuth) {
                      void handleConnectTikTok();
                    } else {
                      setTiktokConfigNotice(null);
                      setShowTikTokUrls(true);
                      setTiktokModalOpen(true);
                    }
                  }}
                  className="inline-flex min-h-[40px] items-center gap-2 rounded-lg bg-[#6039F5] px-4 text-sm font-semibold text-white hover:bg-[#4C26DC] disabled:opacity-60 whitespace-nowrap"
                >
                  {tiktokBusy && <Loader2 size={14} className="animate-spin" aria-hidden="true" />}
                  <span>{tiktokBusy ? "Connecting…" : "Connect TikTok"}</span>
                </button>
              </>
            )}
          </div>
        </div>

        {/* Website Storefront */}
        <div className="p-5 sm:p-6 flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
          <div className="flex items-start gap-3.5 min-w-0">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#F7F6FC] text-[#16132B]">
              <ExternalLink size={20} aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                <h3 className="text-base font-semibold text-[#16132B]">Website Storefront</h3>
                <span aria-hidden="true" className="text-[#C6C0DE]">
                  ·
                </span>
                <span
                  className={`text-xs font-semibold ${
                    channelsStatus?.websiteChat.connected ? "text-[#4C26DC]" : "text-[#524E6E]"
                  }`}
                >
                  {channelsStatus?.websiteChat.connected ? "Live" : "Unpublished"}
                </span>
              </div>
              <p className="mt-1 text-sm text-[#524E6E]">
                {channelsStatus?.websiteChat.connected
                  ? `Live at ${channelsStatus.websiteChat.shopPath}`
                  : "Publish your storefront to take online orders."}
              </p>
            </div>
          </div>

          <Link
            to="/website"
            className="inline-flex min-h-[40px] items-center justify-center rounded-lg border border-[#C6C0DE] bg-white px-4 text-sm font-semibold text-[#16132B] hover:bg-[#F7F6FC] whitespace-nowrap shrink-0"
          >
            Open Storefront
          </Link>
        </div>
      </div>

      {/* Simple Manage / Options Modal */}
      {modalChannel && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
          onClick={() => setModalChannel(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`Connect ${channelLabel(modalChannel)}`}
            onClick={(e) => e.stopPropagation()}
            className="max-h-[90vh] w-full max-w-[480px] overflow-y-auto rounded-2xl border border-[#E5E2F5] bg-white p-6 shadow-xl"
          >
            <div className="flex items-start justify-between gap-4">
              <div>
                <h3 className="text-xl font-bold text-[#16132B]">
                  {channelsStatus?.[modalChannel].connected
                    ? `Manage ${channelLabel(modalChannel)}`
                    : `Connect ${channelLabel(modalChannel)}`}
                </h3>
                <p className="mt-1 text-sm text-[#524E6E]">
                  Sign in automatically, or save your public handle below.
                </p>
              </div>
              <button
                type="button"
                aria-label="Close modal"
                onClick={() => setModalChannel(null)}
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[#E5E2F5] text-[#524E6E] hover:bg-[#F7F6FC]"
              >
                <X size={18} />
              </button>
            </div>

            {modalError && (
              <div
                role="alert"
                className="mt-4 flex items-start gap-2 rounded-xl border border-[#FECACA] bg-[#FEF2F2] p-3 text-xs text-[#991B1B]"
              >
                <XCircle size={15} className="mt-0.5 shrink-0" aria-hidden="true" />
                <span>{modalError}</span>
              </div>
            )}

            {/* Automatic 1-click sign-in */}
            {modalChannel === "instagram" ? (
              <div className="mt-5 space-y-2.5">
                {canIgOAuth ? (
                  <>
                    <button
                      type="button"
                      onClick={() => void handleDirectInstagramOAuth()}
                      disabled={oauthBusy !== null}
                      className="flex min-h-[48px] w-full items-center justify-between gap-3 rounded-xl bg-[#6039F5] px-4 py-3 text-left text-white hover:bg-[#4C26DC] disabled:opacity-60"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <Instagram size={18} className="shrink-0" aria-hidden="true" />
                        <div className="min-w-0">
                          <span className="block text-sm font-semibold">
                            {oauthBusy === "instagram"
                              ? "Opening sign-in…"
                              : channelsStatus?.instagram.connected &&
                                  channelsStatus.instagram.authProvider === "meta"
                                ? "Switch to Instagram Login"
                                : "Continue with Instagram"}
                          </span>
                          <span className="block text-xs text-white/80">
                            {channelsStatus?.instagramOAuthAvailable
                              ? "No Facebook Page required"
                              : "Automatic sign-in via Meta"}
                          </span>
                        </div>
                      </div>
                      {channelsStatus?.instagram.connected &&
                        channelsStatus.instagram.authProvider === "instagram_login" && (
                          <span className="shrink-0 rounded bg-white/20 px-2 py-0.5 text-[11px] font-semibold">
                            Active
                          </span>
                        )}
                    </button>

                    {channelsStatus?.instagramOAuthAvailable && canMetaOAuth && (
                      <button
                        type="button"
                        onClick={() => void handleOneClickMeta("instagram")}
                        disabled={oauthBusy !== null}
                        className="flex min-h-[48px] w-full items-center justify-between gap-3 rounded-xl border border-[#C6C0DE] bg-white px-4 py-3 text-left text-[#16132B] hover:bg-[#F7F6FC] disabled:opacity-60"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <Globe size={18} className="shrink-0 text-[#1D4ED8]" aria-hidden="true" />
                          <div className="min-w-0">
                            <span className="block text-sm font-semibold">
                              {channelsStatus?.instagram.connected &&
                              channelsStatus.instagram.authProvider === "instagram_login"
                                ? "Switch to Facebook Page Login"
                                : "Continue via Facebook Page"}
                            </span>
                            <span className="block text-xs text-[#524E6E]">
                              Use an Instagram account linked to your Facebook Page
                            </span>
                          </div>
                        </div>
                        {channelsStatus?.instagram.connected &&
                          channelsStatus.instagram.authProvider !== "instagram_login" && (
                            <span className="shrink-0 rounded border border-[#ABEFC6] bg-[#ECFDF3] px-2 py-0.5 text-[11px] font-semibold text-[#027A48]">
                              Active
                            </span>
                          )}
                      </button>
                    )}
                  </>
                ) : (
                  <div className="rounded-xl border border-[#FEDF89] bg-[#FFFAEB] p-3.5 text-xs leading-relaxed text-[#7A4A00]">
                    Automatic Instagram sign-in isn&apos;t turned on for this server yet. Save your{" "}
                    <strong>@handle</strong> below, or add{" "}
                    <code className="font-mono">INSTAGRAM_APP_ID</code> /{" "}
                    <code className="font-mono">META_APP_ID</code> in your live server environment.
                  </div>
                )}
              </div>
            ) : (
              <div className="mt-5 space-y-2.5">
                {canMetaOAuth ? (
                  <button
                    type="button"
                    onClick={() =>
                      void handleOneClickMeta(
                        modalChannel,
                        modalChannel === "whatsapp" ? { importExisting: true } : undefined,
                      )
                    }
                    disabled={oauthBusy !== null}
                    className="inline-flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl bg-[#6039F5] px-4 text-sm font-semibold text-white hover:bg-[#4C26DC] disabled:opacity-60"
                  >
                    {oauthBusy === modalChannel ? (
                      <Loader2 size={15} className="animate-spin" aria-hidden="true" />
                    ) : (
                      <Sparkles size={15} aria-hidden="true" />
                    )}
                    <span>
                      {oauthBusy === modalChannel
                        ? "Opening Meta…"
                        : modalChannel === "whatsapp"
                          ? "Import Existing WhatsApp WABA via Meta"
                          : `Continue with ${modalChannel === "facebook" ? "Facebook" : "Meta"}`}
                    </span>
                  </button>
                ) : (
                  <div className="rounded-xl border border-[#FEDF89] bg-[#FFFAEB] p-3.5 text-xs leading-relaxed text-[#7A4A00]">
                    Automatic Meta sign-in isn&apos;t turned on for this server yet. Save your{" "}
                    {modalChannel === "whatsapp" ? "phone number" : "Page name"} below, or add{" "}
                    <code className="font-mono">META_APP_ID</code> &amp;{" "}
                    <code className="font-mono">META_APP_SECRET</code> in your live server
                    environment.
                  </div>
                )}
                {modalChannel === "whatsapp" && canMetaOAuth && (
                  <button
                    type="button"
                    onClick={() => {
                      setModalChannel(null);
                      setEmbeddedSignupOpen(true);
                    }}
                    className="inline-flex min-h-[40px] w-full items-center justify-center rounded-xl border border-[#C6C0DE] bg-white px-4 text-xs font-semibold text-[#16132B] hover:bg-[#F7F6FC]"
                  >
                    WhatsApp Embedded Signup / Coexistence
                  </button>
                )}
              </div>
            )}

            {channelsStatus?.[modalChannel].connected && (
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const ch = modalChannel;
                    setModalChannel(null);
                    openPermissionsDrawer(ch);
                  }}
                  className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-[#E5E2F5] bg-[#F7F6FC] px-3 text-xs font-semibold text-[#16132B] hover:bg-[#EFEBFB]"
                >
                  <KeyRound size={12} aria-hidden="true" />
                  <span>Check permissions &amp; status</span>
                </button>
                {modalChannel === "instagram" &&
                  channelsStatus.instagram.authProvider === "instagram_login" &&
                  channelsStatus.instagram.hasAccessToken && (
                    <button
                      type="button"
                      disabled={refreshingIgToken}
                      onClick={() => void handleRefreshInstagramToken()}
                      className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg border border-[#E5E2F5] bg-[#F7F6FC] px-3 text-xs font-semibold text-[#16132B] hover:bg-[#EFEBFB] disabled:opacity-60"
                    >
                      <RefreshCw
                        size={12}
                        className={refreshingIgToken ? "animate-spin" : ""}
                        aria-hidden="true"
                      />
                      <span>{refreshingIgToken ? "Refreshing…" : "Refresh token"}</span>
                    </button>
                  )}
              </div>
            )}

            {/* Step 2: Zero-Jargon Quick Connect */}
            <div className="mt-5 space-y-4">
              <p className="text-xs font-semibold uppercase tracking-wider text-[#524E6E]">
                Or Quick Connect with your business handle / number
              </p>

              {modalChannel === "whatsapp" && (
                <div>
                  <label
                    htmlFor="easy-wa-phone"
                    className="block text-sm font-semibold text-[#16132B]"
                  >
                    Your Business WhatsApp Number
                  </label>
                  <input
                    id="easy-wa-phone"
                    type="tel"
                    inputMode="tel"
                    placeholder="e.g. 0803 123 4567"
                    value={waPhone}
                    onChange={(e) => setWaPhone(e.target.value)}
                    className="mt-1.5 w-full min-h-[46px] rounded-lg border border-[#7A7499] px-3.5 text-base text-[#16132B] focus:border-[#6039F5] focus:outline-none focus:ring-2 focus:ring-[#6039F5]/25"
                  />
                  <p className="mt-1.5 text-xs text-[#524E6E]">
                    Customers can chat with you, confirm orders, and receive Paystack payment links
                    under this number right away.
                  </p>
                </div>
              )}

              {modalChannel === "instagram" && (
                <div>
                  <label
                    htmlFor="easy-ig-handle"
                    className="block text-sm font-semibold text-[#16132B]"
                  >
                    Your Instagram Handle
                  </label>
                  <input
                    id="easy-ig-handle"
                    type="text"
                    placeholder="e.g. @adanna.lagos"
                    value={igHandle}
                    onChange={(e) => setIgHandle(e.target.value)}
                    className="mt-1.5 w-full min-h-[46px] rounded-lg border border-[#7A7499] px-3.5 text-base text-[#16132B] focus:border-[#6039F5] focus:outline-none focus:ring-2 focus:ring-[#6039F5]/25"
                  />
                </div>
              )}

              {modalChannel === "facebook" && (
                <div>
                  <label
                    htmlFor="easy-fb-name"
                    className="block text-sm font-semibold text-[#16132B]"
                  >
                    Your Facebook Page Name
                  </label>
                  <input
                    id="easy-fb-name"
                    type="text"
                    placeholder="e.g. Adanna Fashion Lagos"
                    value={fbPageName}
                    onChange={(e) => setFbPageName(e.target.value)}
                    className="mt-1.5 w-full min-h-[46px] rounded-lg border border-[#7A7499] px-3.5 text-base text-[#16132B] focus:border-[#6039F5] focus:outline-none focus:ring-2 focus:ring-[#6039F5]/25"
                  />
                </div>
              )}

              {/* Optional Collapsible Advanced Developer Section */}
              <div className="border-t border-[#E5E2F5] pt-3">
                <button
                  type="button"
                  onClick={() => setShowAdvanced((v) => !v)}
                  className="flex w-full items-center justify-between py-1.5 text-left text-xs font-semibold text-[#524E6E] hover:text-[#16132B]"
                >
                  <span>Advanced: Manual Meta Developer API credentials (optional)</span>
                  {showAdvanced ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                </button>

                {showAdvanced && (
                  <div className="mt-3 space-y-3 rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] p-3.5">
                    <div>
                      <span className="block text-xs font-semibold text-[#28234A]">
                        Fixed Meta OAuth Redirect URI
                      </span>
                      <div className="mt-1 flex items-center gap-2">
                        <code className="flex-1 truncate rounded bg-white px-2.5 py-1.5 font-mono text-[11px] text-[#16132B] border border-[#E5E2F5]">
                          {channelsStatus?.metaRedirectUri || META_PRODUCTION_REDIRECT_URI}
                        </code>
                        <button
                          type="button"
                          onClick={() => {
                            if (navigator.clipboard) {
                              void navigator.clipboard.writeText(
                                channelsStatus?.metaRedirectUri || META_PRODUCTION_REDIRECT_URI,
                              );
                              onToast("Meta Redirect URI copied");
                            }
                          }}
                          className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-[#C6C0DE] bg-white px-2.5 text-xs font-semibold text-[#16132B]"
                        >
                          <Copy size={13} />
                          <span>Copy</span>
                        </button>
                      </div>
                    </div>

                    <div>
                      <span className="block text-xs font-semibold text-[#28234A]">
                        Dedicated business webhook URL
                      </span>
                      <div className="mt-1 flex items-center gap-2">
                        <code className="flex-1 truncate rounded bg-white px-2.5 py-1.5 font-mono text-[11px] text-[#16132B] border border-[#E5E2F5]">
                          {activeWebhookUrl}
                        </code>
                        <button
                          type="button"
                          onClick={() => {
                            if (navigator.clipboard) {
                              void navigator.clipboard.writeText(activeWebhookUrl);
                              onToast("Webhook URL copied");
                            }
                          }}
                          className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-[#C6C0DE] bg-white px-2.5 text-xs font-semibold text-[#16132B]"
                        >
                          <Copy size={13} />
                          <span>Copy</span>
                        </button>
                      </div>
                    </div>

                    {modalChannel === "whatsapp" && (
                      <>
                        <p className="text-[11px] leading-relaxed text-[#524E6E]">
                          Connect a real WhatsApp Business number via Meta Cloud API using your
                          store&apos;s own isolated Phone Number ID, WABA ID, and Access Token.
                          Selliboo verifies that all three credentials belong to your merchant
                          workspace before enabling Cloud API messaging.
                        </p>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                          <div>
                            <label className="block text-xs font-semibold text-[#28234A]">
                              Meta Phone Number ID
                            </label>
                            <input
                              type="text"
                              placeholder="Required — from WhatsApp Manager"
                              value={waPhoneNumberId}
                              onChange={(e) => setWaPhoneNumberId(e.target.value)}
                              className="mt-1 w-full min-h-[40px] rounded-lg border border-[#C6C0DE] bg-white px-3 font-mono text-xs"
                            />
                          </div>
                          <div>
                            <label className="block text-xs font-semibold text-[#28234A]">
                              WhatsApp Business Account ID (WABA)
                            </label>
                            <input
                              type="text"
                              placeholder="Required — merchant WABA ID"
                              value={waWabaId}
                              onChange={(e) => setWaWabaId(e.target.value)}
                              className="mt-1 w-full min-h-[40px] rounded-lg border border-[#C6C0DE] bg-white px-3 font-mono text-xs"
                            />
                          </div>
                        </div>
                        <div>
                          <label className="block text-xs font-semibold text-[#28234A]">
                            Permanent Cloud API Access Token
                          </label>
                          <input
                            type="password"
                            placeholder={
                              channelsStatus?.whatsapp.hasAccessToken
                                ? "Saved on server — leave blank to keep"
                                : "Required for live Cloud API messaging"
                            }
                            value={waAccessToken}
                            onChange={(e) => setWaAccessToken(e.target.value)}
                            className="mt-1 w-full min-h-[40px] rounded-lg border border-[#C6C0DE] bg-white px-3 text-xs"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-semibold text-[#28234A]">
                            6-Digit Number Registration PIN (optional)
                          </label>
                          <input
                            type="password"
                            inputMode="numeric"
                            maxLength={6}
                            autoComplete="off"
                            placeholder="Only if number is still Pending registration"
                            value={waRegisterPin}
                            onChange={(e) =>
                              setWaRegisterPin(e.target.value.replace(/\D/g, "").slice(0, 6))
                            }
                            className="mt-1 w-full min-h-[40px] rounded-lg border border-[#C6C0DE] bg-white px-3 font-mono text-xs"
                          />
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                          <div>
                            <label className="block text-xs font-semibold text-[#28234A]">
                              Custom Verify Token
                            </label>
                            <input
                              type="text"
                              placeholder="Optional"
                              value={waVerifyToken}
                              onChange={(e) => setWaVerifyToken(e.target.value)}
                              className="mt-1 w-full min-h-[40px] rounded-lg border border-[#C6C0DE] bg-white px-3 text-xs"
                            />
                          </div>
                          <div>
                            <label className="block text-xs font-semibold text-[#28234A]">
                              Custom Meta App Secret
                            </label>
                            <input
                              type="password"
                              placeholder="Optional"
                              value={waAppSecret}
                              onChange={(e) => setWaAppSecret(e.target.value)}
                              className="mt-1 w-full min-h-[40px] rounded-lg border border-[#C6C0DE] bg-white px-3 text-xs"
                            />
                          </div>
                        </div>
                      </>
                    )}

                    {modalChannel === "instagram" && (
                      <>
                        <div>
                          <label className="block text-xs font-semibold text-[#28234A]">
                            Connection Provider Mode
                          </label>
                          <select
                            value={igManualProvider}
                            onChange={(e) =>
                              setIgManualProvider(
                                e.target.value === "instagram_login" ? "instagram_login" : "meta",
                              )
                            }
                            className="mt-1 w-full min-h-[40px] rounded-lg border border-[#C6C0DE] bg-white px-3 text-xs text-[#16132B]"
                          >
                            <option value="meta">
                              Facebook Login (graph.facebook.com — EAA token)
                            </option>
                            <option value="instagram_login">
                              Direct Instagram Login (graph.instagram.com — IGAA token)
                            </option>
                          </select>
                        </div>
                        <div>
                          <label className="block text-xs font-semibold text-[#28234A]">
                            Instagram Account ID
                          </label>
                          <input
                            type="text"
                            placeholder="Optional"
                            value={igAccountId}
                            onChange={(e) => setIgAccountId(e.target.value)}
                            className="mt-1 w-full min-h-[40px] rounded-lg border border-[#C6C0DE] bg-white px-3 font-mono text-xs"
                          />
                        </div>
                        {igManualProvider === "meta" && (
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                            <div>
                              <label className="block text-xs font-semibold text-[#28234A]">
                                Linked Facebook Page ID
                              </label>
                              <input
                                type="text"
                                placeholder="Distinct from IG ID"
                                value={igLinkedPageId}
                                onChange={(e) => setIgLinkedPageId(e.target.value)}
                                className="mt-1 w-full min-h-[40px] rounded-lg border border-[#C6C0DE] bg-white px-3 font-mono text-xs"
                              />
                            </div>
                            <div>
                              <label className="block text-xs font-semibold text-[#28234A]">
                                Linked Page Name
                              </label>
                              <input
                                type="text"
                                placeholder="Optional"
                                value={igLinkedPageName}
                                onChange={(e) => setIgLinkedPageName(e.target.value)}
                                className="mt-1 w-full min-h-[40px] rounded-lg border border-[#C6C0DE] bg-white px-3 text-xs"
                              />
                            </div>
                          </div>
                        )}
                        <div>
                          <label className="block text-xs font-semibold text-[#28234A]">
                            Instagram Access Token
                          </label>
                          <input
                            type="password"
                            placeholder={
                              channelsStatus?.instagram.hasAccessToken
                                ? "Saved — leave blank to keep"
                                : igManualProvider === "instagram_login"
                                  ? "IGAA… token"
                                  : "EAA… Page token"
                            }
                            value={igAccessToken}
                            onChange={(e) => setIgAccessToken(e.target.value)}
                            className="mt-1 w-full min-h-[40px] rounded-lg border border-[#C6C0DE] bg-white px-3 text-xs"
                          />
                        </div>
                      </>
                    )}

                    {modalChannel === "facebook" && (
                      <>
                        <div>
                          <label className="block text-xs font-semibold text-[#28234A]">
                            Facebook Page ID
                          </label>
                          <input
                            type="text"
                            placeholder="Optional"
                            value={fbPageId}
                            onChange={(e) => setFbPageId(e.target.value)}
                            className="mt-1 w-full min-h-[40px] rounded-lg border border-[#C6C0DE] bg-white px-3 font-mono text-xs"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-semibold text-[#28234A]">
                            Page Access Token
                          </label>
                          <input
                            type="password"
                            placeholder={
                              channelsStatus?.facebook.hasAccessToken
                                ? "Saved — leave blank to keep"
                                : "Optional"
                            }
                            value={fbAccessToken}
                            onChange={(e) => setFbAccessToken(e.target.value)}
                            className="mt-1 w-full min-h-[40px] rounded-lg border border-[#C6C0DE] bg-white px-3 text-xs"
                          />
                        </div>
                      </>
                    )}
                  </div>
                )}
              </div>
            </div>

            <div className="mt-6 flex flex-wrap justify-end gap-2.5 border-t border-[#F2EEFE] pt-4">
              <button
                type="button"
                onClick={() => setModalChannel(null)}
                className="min-h-[42px] rounded-lg border border-[#C6C0DE] bg-white px-4 text-sm font-semibold text-[#16132B] hover:bg-[#F7F6FC]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleSaveConnection()}
                className="min-h-[42px] rounded-lg bg-[#6039F5] px-5 text-sm font-semibold text-white hover:bg-[#4C26DC] disabled:opacity-60"
              >
                {saving ? "Saving…" : `Save ${channelLabel(modalChannel)}`}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* TikTok Business Connect Modal */}
      {tiktokModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
          onClick={() => setTiktokModalOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Connect TikTok Business API"
            onClick={(e) => e.stopPropagation()}
            className="max-h-[90vh] w-full max-w-[540px] overflow-y-auto rounded-2xl border border-[#E5E2F5] bg-white p-6 shadow-xl"
          >
            <div className="flex items-start justify-between gap-4">
              <div>
                <h3 className="text-xl font-bold text-[#16132B]">Connect TikTok Business API</h3>
                <p className="mt-1 text-sm text-[#524E6E]">
                  Connect your TikTok Business Account to publish videos &amp; photos, sync buyer
                  comments to Social Leads, and reply via Business DMs inside Selliboo.
                </p>
              </div>
              <button
                type="button"
                aria-label="Close modal"
                onClick={() => setTiktokModalOpen(false)}
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[#E5E2F5] text-[#524E6E] hover:bg-[#F7F6FC]"
              >
                <X size={18} />
              </button>
            </div>

            <div className="mt-5 space-y-3.5">
              <div className="rounded-xl border border-[#E5E2F5] bg-white p-4">
                <p className="text-xs font-bold text-[#16132B]">
                  Using a Personal TikTok account? Switch to Business first (Free)
                </p>
                <p className="mt-1 text-xs leading-relaxed text-[#524E6E]">
                  TikTok restricts publishing management, comment sync, and messaging automation to
                  Business Accounts. Switching takes 30 seconds and is completely free:
                </p>
                <ol className="mt-2 list-decimal space-y-1 pl-4 text-xs leading-relaxed text-[#28234A]">
                  <li>
                    Open the TikTok app and tap{" "}
                    <strong>Profile → Menu (☰) → Settings and privacy</strong>.
                  </li>
                  <li>
                    Tap <strong>Account → Switch to Business Account</strong> and choose your
                    category.
                  </li>
                  <li>Come back here and click Connect TikTok Business below.</li>
                </ol>
              </div>

              <div className="rounded-xl border border-[#C6C0DE] bg-[#F7F6FC] p-4">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="text-sm font-semibold text-[#16132B]">
                      TikTok Business Account Holder (Recommended)
                    </p>
                    <p className="mt-1 text-xs leading-relaxed text-[#524E6E]">
                      Unlocks content publishing, live video syncing, automatic Social Leads comment
                      capture, analytics insights, and Spark Ads authorization via TikTok Business
                      API.
                    </p>
                  </div>
                  <span
                    className={`shrink-0 text-[11px] font-semibold ${
                      channelsStatus?.tiktokBusinessOAuthAvailable
                        ? "text-[#4C26DC]"
                        : "text-[#8A5300]"
                    }`}
                  >
                    {channelsStatus?.tiktokBusinessOAuthAvailable ? "Ready" : "Needs Business Keys"}
                  </span>
                </div>
                {businessTikTok?.connected && (
                  <p className="mt-2 text-xs font-semibold text-[#16132B]">
                    Currently connected: {businessTikTok.displayName}
                    {businessTikTok.username ? ` (@${businessTikTok.username})` : ""}
                    {businessTikTok.authMode === "advertiser" ? " · Advertiser API" : ""}
                  </p>
                )}
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={tiktokBusy}
                    onClick={() =>
                      void handleConnectTikTok({
                        authMode: "account_holder",
                        ...(businessTikTok?.connected ? { forcePrompt: true } : {}),
                      })
                    }
                    className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-lg bg-[#6039F5] px-4 text-sm font-semibold text-white hover:bg-[#4C26DC] disabled:opacity-60"
                  >
                    {tiktokBusy && (
                      <Loader2 size={15} className="animate-spin" aria-hidden="true" />
                    )}
                    <span>
                      {businessTikTok?.connected
                        ? "Reconnect / Switch Business Account"
                        : "Connect TikTok Business"}
                    </span>
                  </button>
                  {businessTikTok?.connected && (
                    <Link
                      to="/manage-accounts"
                      onClick={() => setTiktokModalOpen(false)}
                      className="inline-flex min-h-[42px] items-center justify-center rounded-lg border border-[#C6C0DE] bg-white px-4 text-sm font-semibold text-[#16132B] hover:bg-[#F7F6FC]"
                    >
                      Open Social Studio
                    </Link>
                  )}
                </div>
              </div>

              <div className="rounded-xl border border-[#E5E2F5] bg-white p-4">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="text-sm font-semibold text-[#16132B]">
                      TikTok Business Advertiser Authorization
                    </p>
                    <p className="mt-1 text-xs leading-relaxed text-[#524E6E]">
                      Authorize a TikTok Ads Manager advertiser account directly via TikTok
                      Business Portal (optional for advertiser campaign reporting).
                    </p>
                  </div>
                </div>
                <div className="mt-3">
                  <button
                    type="button"
                    disabled={tiktokBusy}
                    onClick={() => void handleConnectTikTok({ authMode: "advertiser" })}
                    className="inline-flex min-h-[38px] items-center justify-center gap-2 rounded-lg border border-[#C6C0DE] bg-white px-3.5 text-xs font-semibold text-[#16132B] hover:bg-[#F7F6FC] disabled:opacity-60"
                  >
                    <span>Authorize Business Advertiser</span>
                  </button>
                </div>
              </div>

              {(tiktokConfigNotice || channelsStatus?.tiktokBusinessOAuthAvailable === false) && (
                <div className="rounded-xl border border-[#F5D0A9] bg-[#FFFBEB] p-3.5 text-xs leading-relaxed text-[#7A4A00]">
                  <p className="font-semibold text-[#5C3600]">
                    1-Click TikTok Business OAuth needs server Secrets on this deployment
                  </p>
                  <p className="mt-1">
                    {tiktokConfigNotice ||
                      "Add your TikTok Business app keys to deployment Secrets, then refresh:"}
                  </p>
                  <p className="mt-1.5 font-mono text-[11px]">
                    Business API: <strong>TIKTOK_BUSINESS_APP_ID</strong> &amp;{" "}
                    <strong>TIKTOK_BUSINESS_APP_SECRET</strong>
                  </p>
                </div>
              )}
            </div>

            {/* Portal Callback & Webhook URLs */}
            <div className="mt-4 border-t border-[#E5E2F5] pt-3">
              <button
                type="button"
                onClick={() => setShowTikTokUrls((v) => !v)}
                className="flex w-full items-center justify-between py-1.5 text-left text-xs font-semibold text-[#524E6E] hover:text-[#16132B]"
              >
                <span>TikTok Business Portal Redirect / Webhook URLs</span>
                {showTikTokUrls ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
              </button>

              {showTikTokUrls && (
                <div className="mt-3 space-y-3 rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] p-3.5">
                  <div>
                    <span className="block text-xs font-semibold text-[#28234A]">
                      Active OAuth Redirect / Callback URI (must match TikTok Developer Portal)
                    </span>
                    <div className="mt-1 flex items-center gap-2">
                      <code className="flex-1 truncate rounded border border-[#E5E2F5] bg-white px-2.5 py-1.5 font-mono text-[11px] text-[#16132B]">
                        {channelsStatus?.tiktokRedirectUri || TIKTOK_PRODUCTION_REDIRECT_URI}
                      </code>
                      <button
                        type="button"
                        onClick={() => {
                          const targetUri =
                            channelsStatus?.tiktokRedirectUri || TIKTOK_PRODUCTION_REDIRECT_URI;
                          if (navigator.clipboard) {
                            void navigator.clipboard.writeText(targetUri);
                            onToast("TikTok Callback URL copied");
                          }
                        }}
                        className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-[#C6C0DE] bg-white px-2.5 text-xs font-semibold text-[#16132B]"
                      >
                        <Copy size={13} />
                        <span>Copy</span>
                      </button>
                    </div>
                    <p className="mt-1 text-[11px] text-[#524E6E]">
                      Register this exact URL under <strong>Redirect URI</strong> in TikTok Developer
                      Portal (or set <code>TIKTOK_REDIRECT_URI</code> in deployment Secrets).
                    </p>
                  </div>

                  <div>
                    <span className="block text-xs font-semibold text-[#28234A]">
                      TikTok Business Events Webhook URL
                    </span>
                    <div className="mt-1 flex items-center gap-2">
                      <code className="flex-1 truncate rounded border border-[#E5E2F5] bg-white px-2.5 py-1.5 font-mono text-[11px] text-[#16132B]">
                        {`${origin}/api/webhooks/tiktok`}
                      </code>
                      <button
                        type="button"
                        onClick={() => {
                          if (navigator.clipboard) {
                            void navigator.clipboard.writeText(`${origin}/api/webhooks/tiktok`);
                            onToast("TikTok Webhook URL copied");
                          }
                        }}
                        className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-[#C6C0DE] bg-white px-2.5 text-xs font-semibold text-[#16132B]"
                      >
                        <Copy size={13} />
                        <span>Copy</span>
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Disconnect Confirmation */}
      {disconnectTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
          onClick={() => setDisconnectTarget(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`Disconnect ${channelLabel(disconnectTarget)}`}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[420px] rounded-2xl border border-[#E5E2F5] bg-white p-6 shadow-xl"
          >
            <h3 className="text-lg font-bold text-[#16132B]">
              Disconnect {channelLabel(disconnectTarget)}?
            </h3>
            <p className="mt-2 text-sm text-[#524E6E]">
              Existing conversations stay in your Inbox, while new automatic syncs for this channel
              stop until you reconnect.
            </p>
            <div className="mt-5 flex justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setDisconnectTarget(null)}
                className="min-h-[40px] rounded-lg border border-[#C6C0DE] bg-white px-4 text-sm font-semibold text-[#16132B]"
              >
                Keep connected
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleDisconnect()}
                className="min-h-[40px] rounded-lg bg-[#B42318] px-4 text-sm font-semibold text-white hover:bg-[#912018] disabled:opacity-60"
              >
                {saving ? "Disconnecting…" : "Disconnect"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* P01 Permissions & Capabilities Drawer */}
      {permissionsChannel && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-black/45"
          onClick={closePermissionsDrawer}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`${channelLabel(permissionsChannel)} permissions`}
            onClick={(e) => e.stopPropagation()}
            className="flex h-full w-full max-w-[560px] flex-col bg-white shadow-2xl border-l border-[#E5E2F5]"
          >
            {(() => {
              const chState = effectiveChannels?.[permissionsChannel];
              const snap = chState?.capabilitiesSnapshot;
              const igState =
                permissionsChannel === "instagram" ? effectiveChannels?.instagram : undefined;
              const provider: MetaAuthProvider =
                permissionsChannel === "instagram" && igState?.authProvider === "instagram_login"
                  ? "instagram_login"
                  : "meta";
              const capIds = getCapabilityIdsForChannelProvider(permissionsChannel, provider);
              const tokenBadge = formatTokenStatusLabel(snap?.tokenStatus);

              const toggleCap = (capId: MetaCapabilityId) => {
                setSelectedReconnectCaps((prev) =>
                  prev.includes(capId) ? prev.filter((c) => c !== capId) : [...prev, capId],
                );
              };

              return (
                <>
                  <div className="flex items-start justify-between gap-4 border-b border-[#E5E2F5] p-5">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-lg font-bold text-[#16132B]">
                          {channelLabel(permissionsChannel)} Permissions
                        </h3>
                        <span className="rounded border border-[#E5E2F5] bg-[#F7F6FC] px-2 py-0.5 font-mono text-[10px] font-semibold text-[#524E6E]">
                          {snap?.apiVersion || "v21.0"}
                        </span>
                      </div>
                      <p className="mt-1 text-xs text-[#524E6E]">
                        {permissionsChannel === "instagram"
                          ? formatProviderName(provider)
                          : "Allowlisted least-privilege OAuth capabilities (never requests blanket 29 scopes)."}
                      </p>
                    </div>
                    <button
                      type="button"
                      aria-label="Close permissions drawer"
                      onClick={closePermissionsDrawer}
                      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[#E5E2F5] text-[#524E6E] hover:bg-[#F7F6FC]"
                    >
                      <X size={18} />
                    </button>
                  </div>

                  <div className="flex-1 overflow-y-auto p-5 space-y-5">
                    {/* Token & Binding Summary */}
                    <div className="rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] p-4 space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className={`text-xs font-bold ${tokenBadge.tone}`}>
                          {tokenBadge.label}
                        </span>
                        <div className="flex items-center gap-2">
                          {snap?.lastCheckedAt && (
                            <span className="font-mono text-[11px] text-[#524E6E]">
                              Checked {new Date(snap.lastCheckedAt).toLocaleString()}
                            </span>
                          )}
                          <button
                            type="button"
                            disabled={loadingPermissions}
                            onClick={() => void loadPermissionsSnapshot()}
                            className="inline-flex items-center gap-1 rounded-md border border-[#C6C0DE] bg-white px-2 py-1 text-[11px] font-semibold text-[#16132B] hover:bg-[#F7F6FC] disabled:opacity-60"
                          >
                            {loadingPermissions ? (
                              <Loader2 size={11} className="animate-spin" />
                            ) : (
                              <RefreshCw size={11} />
                            )}
                            <span>Refresh</span>
                          </button>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs text-[#28234A]">
                        <div>
                          <span className="text-[#524E6E]">Asset ID: </span>
                          <code className="font-mono text-[11px]">
                            {snap?.assetId ||
                              (permissionsChannel === "facebook"
                                ? effectiveChannels?.facebook.pageId
                                : permissionsChannel === "instagram"
                                  ? igState?.accountId
                                  : effectiveChannels?.whatsapp.phoneNumberId) ||
                              "—"}
                          </code>
                        </div>
                        {igState?.tokenRef && (
                          <div>
                            <span className="text-[#524E6E]">Token ref: </span>
                            <code className="font-mono text-[11px]">{igState.tokenRef}</code>
                          </div>
                        )}
                        {igState?.linkedPageId && (
                          <div>
                            <span className="text-[#524E6E]">Linked Page: </span>
                            <code className="font-mono text-[11px]">
                              {igState.linkedPageName
                                ? `${igState.linkedPageName} (${igState.linkedPageId})`
                                : igState.linkedPageId}
                            </code>
                          </div>
                        )}
                        {igState?.tokenType && (
                          <div>
                            <span className="text-[#524E6E]">Token type: </span>
                            <code className="font-mono text-[11px]">{igState.tokenType}</code>
                          </div>
                        )}
                        {igState?.appId && (
                          <div>
                            <span className="text-[#524E6E]">App ID: </span>
                            <code className="font-mono text-[11px]">{igState.appId}</code>
                          </div>
                        )}
                        {(snap?.tokenExpiresAt || igState?.tokenExpiresAt) && (
                          <div>
                            <span className="text-[#524E6E]">Expires: </span>
                            <span className="font-mono text-[11px]">
                              {new Date(
                                (snap?.tokenExpiresAt || igState?.tokenExpiresAt)!,
                              ).toLocaleDateString()}
                            </span>
                          </div>
                        )}
                      </div>

                      {snap?.lastErrorMessage && (
                        <p className="rounded-lg border border-[#FECDCA] bg-[#FEF3F2] px-2.5 py-1.5 text-[11px] text-[#B42318]">
                          Last Graph error{snap.lastErrorCode ? ` (#${snap.lastErrorCode})` : ""}:{" "}
                          {snap.lastErrorMessage}
                        </p>
                      )}
                    </div>

                    {/* Granted / Declined / Missing Scope Breakdown */}
                    {snap && (
                      <div className="space-y-2.5">
                        <h4 className="text-xs font-bold uppercase tracking-wider text-[#524E6E]">
                          Scope snapshot
                        </h4>
                        <div className="rounded-xl border border-[#E5E2F5] bg-white p-3.5 space-y-2 text-xs">
                          <div>
                            <span className="font-semibold text-[#027A48]">
                              Granted ({snap.grantedScopes.length}):{" "}
                            </span>
                            <span className="font-mono text-[11px] text-[#28234A]">
                              {snap.grantedScopes.length > 0
                                ? snap.grantedScopes.join(", ")
                                : "None verified yet"}
                            </span>
                          </div>
                          {snap.declinedScopes.length > 0 && (
                            <div>
                              <span className="font-semibold text-[#B42318]">
                                Declined ({snap.declinedScopes.length}):{" "}
                              </span>
                              <span className="font-mono text-[11px] text-[#B42318]">
                                {snap.declinedScopes.join(", ")}
                              </span>
                            </div>
                          )}
                          {snap.missingScopes.length > 0 && (
                            <div>
                              <span className="font-semibold text-[#B54708]">
                                Missing ({snap.missingScopes.length}):{" "}
                              </span>
                              <span className="font-mono text-[11px] text-[#7A4A00]">
                                {snap.missingScopes.join(", ")}
                              </span>
                            </div>
                          )}
                          {permissionsChannel === "facebook" && (
                            <div className="border-t border-[#F2EEFE] pt-2">
                              <span className="font-semibold text-[#16132B]">
                                Page asset tasks:{" "}
                              </span>
                              <span className="font-mono text-[11px] text-[#28234A]">
                                {snap.assetTasks.length > 0
                                  ? snap.assetTasks.join(", ")
                                  : "Not inspected yet"}
                              </span>
                              {snap.missingTasks.length > 0 && (
                                <span className="ml-2 font-mono text-[11px] text-[#B54708]">
                                  (Missing: {snap.missingTasks.join(", ")})
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                      </div>
                    )}

                    {/* Per-capability checklist */}
                    <div className="space-y-2.5">
                      <h4 className="text-xs font-bold uppercase tracking-wider text-[#524E6E]">
                        Capabilities (select to reconnect with consent)
                      </h4>
                      <div className="space-y-2">
                        {capIds.map((capId) => {
                          const def = META_CAPABILITY_DEFINITIONS[capId];
                          const ev = snap?.capabilities[capId];
                          const badge = formatCapStatusBadge(ev?.status || "unverified");
                          const checked = selectedReconnectCaps.includes(capId);
                          return (
                            <label
                              key={capId}
                              className="flex items-start gap-3 rounded-xl border border-[#E5E2F5] bg-white p-3.5 cursor-pointer hover:bg-[#F7F6FC]"
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => toggleCap(capId)}
                                className="mt-1 h-4 w-4 shrink-0 rounded border-[#7A7499] text-[#6039F5]"
                              />
                              <div className="flex-1 min-w-0">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <span className="text-sm font-semibold text-[#16132B]">
                                    {def.label}
                                  </span>
                                  <span
                                    className={`rounded border px-2 py-0.5 text-[10px] font-semibold ${badge.className}`}
                                  >
                                    {badge.label}
                                  </span>
                                </div>
                                <p className="mt-0.5 text-xs text-[#524E6E]">{def.description}</p>
                                <p className="mt-1 font-mono text-[10px] text-[#524E6E]">
                                  Required: {def.requiredPermissions.join(", ")}
                                </p>
                                {ev?.declinedPermissions && ev.declinedPermissions.length > 0 && (
                                  <p className="mt-1 text-[11px] font-medium text-[#B42318]">
                                    Declined: {ev.declinedPermissions.join(", ")}
                                  </p>
                                )}
                                {ev?.missingTasks && ev.missingTasks.length > 0 && (
                                  <p className="mt-1 text-[11px] font-medium text-[#B54708]">
                                    Requires Page task: {ev.missingTasks.join(" or ")}
                                  </p>
                                )}
                                {ev?.remedialAction && ev.status !== "granted" && (
                                  <p className="mt-1 text-[11px] text-[#28234A]">
                                    {ev.remedialAction}
                                  </p>
                                )}
                              </div>
                            </label>
                          );
                        })}
                      </div>
                    </div>

                    {/* Feature Entitlement Note */}
                    {snap?.featureEntitlements?.pagePublicContentAccessNote && (
                      <div className="rounded-lg border border-[#E5E2F5] bg-[#F7F6FC] p-3 text-[11px] leading-relaxed text-[#524E6E]">
                        <strong className="text-[#16132B]">Dashboard feature note: </strong>
                        {snap.featureEntitlements.pagePublicContentAccessNote}
                      </div>
                    )}

                    {/* Instagram Connection History (P02) */}
                    {permissionsChannel === "instagram" &&
                      igState?.connectionHistory &&
                      igState.connectionHistory.length > 0 && (
                        <div className="space-y-2">
                          <h4 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[#524E6E]">
                            <History size={13} aria-hidden="true" />
                            <span>Connection history (preserved)</span>
                          </h4>
                          <div className="space-y-2">
                            {igState.connectionHistory.map((h, idx) => (
                              <div
                                key={`${h.accountId}-${h.connectedAt}-${idx}`}
                                className="rounded-lg border border-[#E5E2F5] bg-[#F7F6FC] p-3 text-xs text-[#28234A]"
                              >
                                <div className="flex flex-wrap items-center justify-between gap-1">
                                  <span className="font-semibold text-[#16132B]">
                                    {h.handle ? `@${h.handle}` : h.accountId} ·{" "}
                                    {h.authProvider === "instagram_login"
                                      ? "Direct IG Login"
                                      : "Facebook Login"}
                                  </span>
                                  <span className="font-mono text-[10px] text-[#524E6E]">
                                    {h.replacedAt
                                      ? `Replaced ${new Date(h.replacedAt).toLocaleDateString()}`
                                      : new Date(h.connectedAt).toLocaleDateString()}
                                  </span>
                                </div>
                                {h.reason && (
                                  <p className="mt-1 text-[11px] text-[#524E6E]">{h.reason}</p>
                                )}
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#E5E2F5] bg-[#F7F6FC] p-4">
                    <div className="flex flex-wrap items-center gap-2">
                      {permissionsChannel === "instagram" &&
                        provider === "instagram_login" &&
                        igState?.hasAccessToken && (
                          <button
                            type="button"
                            disabled={refreshingIgToken}
                            onClick={() => void handleRefreshInstagramToken()}
                            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#C6C0DE] bg-white px-3 text-xs font-semibold text-[#16132B] hover:bg-[#F7F6FC] disabled:opacity-60"
                          >
                            <RefreshCw size={13} />
                            <span>Refresh IG token</span>
                          </button>
                        )}
                      {permissionsChannel === "instagram" && (
                        <button
                          type="button"
                          onClick={() => {
                            closePermissionsDrawer();
                            openModal("instagram");
                          }}
                          className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#C6C0DE] bg-white px-3 text-xs font-semibold text-[#16132B] hover:bg-[#F7F6FC]"
                        >
                          <span>Switch Login Mode</span>
                        </button>
                      )}
                    </div>
                    <button
                      type="button"
                      disabled={oauthBusy !== null || selectedReconnectCaps.length === 0}
                      onClick={() => {
                        if (permissionsChannel === "instagram" && provider === "instagram_login") {
                          void handleDirectInstagramOAuth({ capabilities: selectedReconnectCaps });
                        } else {
                          void handleOneClickMeta(permissionsChannel, {
                            capabilities: selectedReconnectCaps,
                            rerequest: true,
                          });
                        }
                      }}
                      className="inline-flex min-h-[40px] items-center gap-2 rounded-lg bg-[#6039F5] px-4 text-xs font-semibold text-white hover:bg-[#4C26DC] disabled:opacity-60"
                    >
                      <ShieldCheck size={14} aria-hidden="true" />
                      <span>
                        {oauthBusy === permissionsChannel
                          ? "Opening consent…"
                          : "Reconnect with selected permissions"}
                      </span>
                    </button>
                  </div>
                </>
              );
            })()}
          </div>
        </div>
      )}

      {/* P02 Explicit Instagram Provider Switch Confirmation Dialog */}
      {pendingIgSwitch && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
          onClick={() => setPendingIgSwitch(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Confirm Instagram login mode switch"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[460px] rounded-2xl border border-[#E5E2F5] bg-white p-6 shadow-xl"
          >
            <h3 className="text-lg font-bold text-[#16132B]">Switch Instagram login mode?</h3>
            <p className="mt-2 text-sm text-[#524E6E]">
              Your workspace is currently connected via{" "}
              <strong className="text-[#16132B]">
                {formatProviderName(pendingIgSwitch.currentProvider)}
              </strong>
              {pendingIgSwitch.currentHandle ? ` (@${pendingIgSwitch.currentHandle})` : ""}. You are
              switching to{" "}
              <strong className="text-[#16132B]">
                {formatProviderName(pendingIgSwitch.targetProvider)}
              </strong>
              .
            </p>
            <p className="mt-2.5 rounded-lg border border-[#E5E2F5] bg-[#F7F6FC] p-3 text-xs leading-relaxed text-[#28234A]">
              Only one active Instagram binding is kept per workspace to prevent duplicate webhooks
              or cross-provider token misuse. All existing Inbox conversations, Social Leads,
              orders, and a record of your previous binding are preserved.
            </p>
            <div className="mt-5 flex justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setPendingIgSwitch(null)}
                className="min-h-[40px] rounded-lg border border-[#C6C0DE] bg-white px-4 text-sm font-semibold text-[#16132B]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={saving || oauthBusy !== null}
                onClick={() => void handleConfirmPendingIgSwitch()}
                className="min-h-[40px] rounded-lg bg-[#6039F5] px-4 text-sm font-semibold text-white hover:bg-[#4C26DC] disabled:opacity-60"
              >
                Confirm &amp; switch mode
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Instagram Conversions API (shown inside Advanced tools so main page stays focused) */}
      {showTools && <IgConversionsApiCard onToast={onToast} />}

      {/* Meta 29 Asset Picker, Embedded Signup & Diagnostics Modals */}
      <MetaAssetPickerModal
        open={assetPickerOpen}
        sessionId={pendingDiscoverySessionId}
        onClose={() => {
          setAssetPickerOpen(false);
          setPendingDiscoverySessionId(null);
        }}
        onConfirmed={async (summaryMessage) => {
          setPendingDiscoverySessionId(null);
          setBannerFeedback({ tone: "success", message: summaryMessage });
          void onRefresh();
        }}
        onCancelled={(cancelMessage) => {
          setPendingDiscoverySessionId(null);
          setBannerFeedback({ tone: "info", message: cancelMessage });
        }}
        onToast={onToast}
      />
      <WhatsAppEmbeddedSignupModal
        open={embeddedSignupOpen}
        onClose={() => setEmbeddedSignupOpen(false)}
        onCompleted={async () => {
          void onRefresh();
        }}
        onLaunchEmbeddedOAuth={() => {
          setEmbeddedSignupOpen(false);
          void handleOneClickMeta("whatsapp");
        }}
        onLaunchImportExistingOAuth={() => {
          setEmbeddedSignupOpen(false);
          void handleOneClickMeta("whatsapp", { importExisting: true });
        }}
        onToast={onToast}
      />
      <MetaDiagnosticsDrawer
        open={diagnosticsOpen}
        onClose={() => setDiagnosticsOpen(false)}
        onChanged={async () => {
          void onRefresh();
        }}
        onToast={onToast}
      />
    </div>
  );
}
