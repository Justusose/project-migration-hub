import { useEffect, useState } from "react";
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
const TIKTOK_PRODUCTION_REDIRECT_URI = "https://selliboo.com.ng/api/oauth/tiktok/callback";

const TIKTOK_CAPABILITY_LABELS: Record<string, string> = {
  "user.info.basic": "Basic profile",
  "user.info.profile": "Username & bio",
  "user.info.stats": "Account stats",
  "biz.creator.info": "Business profile",
  "comment.list": "Read comments",
  "comment.list.manage": "Reply to comments",
  "message.list.send": "Business DMs",
  "video.list": "Video catalog",
  "video.publish": "Publish videos",
  "video.upload": "Upload videos",
};

function formatTikTokCapability(scope: string): string {
  const clean = scope.trim();
  return TIKTOK_CAPABILITY_LABELS[clean] ?? clean;
}

interface ChannelsSubPageProps {
  channelsStatus: TenantChannelsPublicStatus | null | undefined;
  defaultPhone: string;
  onRefresh: () => Promise<void>;
  onToast: (msg: string) => void;
  initialPermissionsChannel?: SocialKey | undefined;
  initialReconnectCapabilities?: string | undefined;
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
  defaultPhone,
  onRefresh,
  onToast,
  initialPermissionsChannel,
  initialReconnectCapabilities,
  onClearPermissionSearch,
}: ChannelsSubPageProps) {
  const [checkingHealth, setCheckingHealth] = useState(false);
  const [oauthBusy, setOauthBusy] = useState<SocialKey | "all" | null>(null);
  const [refreshingIgToken, setRefreshingIgToken] = useState(false);
  const [modalChannel, setModalChannel] = useState<SocialKey | null>(null);
  const [disconnectTarget, setDisconnectTarget] = useState<DisconnectKey | null>(null);
  const [tiktokModalOpen, setTiktokModalOpen] = useState(false);
  const [showMetaUrls, setShowMetaUrls] = useState(false);
  const [showTikTokUrls, setShowTikTokUrls] = useState(false);
  const [tiktokBusy, setTiktokBusy] = useState(false);
  const [tiktokConfigNotice, setTiktokConfigNotice] = useState<string | null>(null);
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

  // P02 Dual Instagram chooser & explicit switch confirmation state
  const [igIncludeDirectInsights, setIgIncludeDirectInsights] = useState(false);
  const [igIncludeFbInsights, setIgIncludeFbInsights] = useState(false);
  const [igManualProvider, setIgManualProvider] = useState<MetaAuthProvider>("meta");
  const [igLinkedPageId, setIgLinkedPageId] = useState("");
  const [igLinkedPageName, setIgLinkedPageName] = useState("");
  const [pendingIgSwitch, setPendingIgSwitch] = useState<PendingIgSwitch | null>(null);

  // Easy-connect + optional developer override fields
  const [waPhone, setWaPhone] = useState("");
  const [waPhoneNumberId, setWaPhoneNumberId] = useState("");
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
        setOauthBusy(null);
        setTiktokBusy(false);
        setModalChannel(null);
        setTiktokModalOpen(false);
        if (typeof event.data?.discoverySessionId === "string" && event.data.discoverySessionId) {
          setPendingDiscoverySessionId(event.data.discoverySessionId);
        }
        if (event.data?.requiresAssetConfirmation) {
          setAssetPickerOpen(true);
        }
        onToast(event.data?.message || "Channel connected automatically.");
        void onRefresh();
      } else if (event.data?.type === "OJA_META_OAUTH_ERROR") {
        setOauthBusy(null);
        setTiktokBusy(false);
        onToast(event.data?.message || "Channel sign-in did not complete.");
      }
    };
    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, [onRefresh, onToast]);

  useEffect(() => {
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
  }, []);

  const openModal = (ch: SocialKey) => {
    setShowAdvanced(false);
    setModalChannel(ch);
    if (ch === "whatsapp") {
      setWaPhone(channelsStatus?.whatsapp.displayPhone || defaultPhone || "");
      setWaPhoneNumberId(channelsStatus?.whatsapp.phoneNumberId || "");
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

  async function handleOneClickMeta(
    target: SocialKey | "all",
    options?: {
      capabilities?: readonly MetaCapabilityId[] | undefined;
      rerequest?: boolean | undefined;
      confirmSwitch?: boolean | undefined;
    },
  ) {
    setOauthBusy(target);
    try {
      const res = await startMetaOAuth(target, options);
      if (res.code === "ig_switch_confirmation_required") {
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
        setOauthBusy(null);
        if (target === "all") {
          openModal("whatsapp");
        }
        onToast(
          res.error ||
            "One-click Meta login needs META_APP_ID on the server. Use Quick Connect right below—no technical IDs needed.",
        );
        return;
      }

      const popup = window.open(res.url, "oja_meta_oauth", "width=620,height=720");
      if (!popup) {
        if (window.self === window.top) {
          window.location.assign(res.url);
          return;
        }
        setOauthBusy(null);
        onToast("Please allow popups for this site so you can sign in with Meta.");
        return;
      }
      const watch = window.setInterval(() => {
        if (popup.closed) {
          window.clearInterval(watch);
          setOauthBusy(null);
        }
      }, 600);
    } catch (err) {
      setOauthBusy(null);
      const detail = err instanceof Error && err.message ? ` (${err.message})` : "";
      onToast(`Could not start Meta sign-in${detail}. Try Quick Connect below.`);
    }
  }

  async function handleDirectInstagramOAuth(options?: {
    capabilities?: readonly MetaCapabilityId[] | undefined;
    confirmSwitch?: boolean | undefined;
  }) {
    if (!channelsStatus?.instagramOAuthAvailable && channelsStatus?.metaUnifiedInstagramAvailable) {
      await handleOneClickMeta("instagram", {
        capabilities: options?.capabilities?.filter((c) => c.startsWith("ig_fb_")),
        confirmSwitch: options?.confirmSwitch,
      });
      return;
    }
    setOauthBusy("instagram");
    try {
      const res = await startInstagramOAuth(options);
      if (res.code === "ig_switch_confirmation_required") {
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
        setOauthBusy(null);
        setShowMetaUrls(true);
        onToast(
          res.error ||
            "To connect Direct Instagram Login, add INSTAGRAM_APP_ID & INSTAGRAM_APP_SECRET to server Secrets.",
        );
        return;
      }

      const popup = window.open(res.url, "selliboo_instagram_oauth", "width=620,height=740");
      if (!popup) {
        if (window.self === window.top) {
          window.location.assign(res.url);
          return;
        }
        setOauthBusy(null);
        onToast("Please allow popups for this site so you can sign in with Instagram.");
        return;
      }
      const watch = window.setInterval(() => {
        if (popup.closed) {
          window.clearInterval(watch);
          setOauthBusy(null);
        }
      }, 600);
    } catch (err) {
      setOauthBusy(null);
      const detail = err instanceof Error && err.message ? ` (${err.message})` : "";
      onToast(`Could not start Instagram sign-in${detail}. Try Quick Connect below.`);
    }
  }

  async function handleRefreshInstagramToken() {
    setRefreshingIgToken(true);
    try {
      const res = await refreshDirectInstagramToken();
      if (!res.ok) {
        onToast(res.error || "Could not refresh Direct Instagram token. Reconnect Instagram.");
        await onRefresh();
        if (permissionsChannel === "instagram") {
          await loadPermissionsSnapshot(true);
        }
        return;
      }
      if (res.channels) {
        setPermissionsData(res.channels);
      }
      await onRefresh();
      onToast("Direct Instagram Login token refreshed successfully.");
    } finally {
      setRefreshingIgToken(false);
    }
  }

  async function handleConnectTikTok(options?: { forcePrompt?: boolean }) {
    setTiktokBusy(true);
    setTiktokConfigNotice(null);
    try {
      const res = await startTikTokOAuth("business", options);
      if (!res.configured || !res.url) {
        setTiktokBusy(false);
        setTiktokModalOpen(true);
        setShowTikTokUrls(true);
        setTiktokConfigNotice(
          res.error ||
            "1-click TikTok Business sign-in is waiting on server environment variables. Add TIKTOK_BUSINESS_APP_ID and TIKTOK_BUSINESS_APP_SECRET to server Secrets.",
        );
        return;
      }
      const popup = window.open(res.url, "selliboo_tiktok_oauth", "width=620,height=760");
      if (!popup) {
        if (window.self === window.top) {
          window.location.assign(res.url);
          return;
        }
        setTiktokBusy(false);
        onToast("Please allow popups for this site so you can sign in with TikTok.");
        return;
      }
      const watch = window.setInterval(() => {
        if (popup.closed) {
          window.clearInterval(watch);
          setTiktokBusy(false);
        }
      }, 600);
    } catch (err) {
      setTiktokBusy(false);
      const detail = err instanceof Error && err.message ? ` (${err.message})` : "";
      onToast(`Could not start TikTok Business sign-in${detail}. Please try again.`);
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
      await onRefresh();
      onToast("Channel health diagnostics updated.");
    } finally {
      setCheckingHealth(false);
    }
  }

  async function handleSaveConnection(confirmSwitch = false) {
    if (!modalChannel) return;
    setSaving(true);
    try {
      let payload: Record<string, string | boolean>;
      if (modalChannel === "whatsapp") {
        payload = {
          displayPhone: waPhone.trim(),
          phoneNumberId: waPhoneNumberId.trim(),
          connectionMode: waPhoneNumberId.trim() || waAccessToken.trim() ? "manual" : "easy",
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
        onToast(res.error);
        return;
      }

      if (modalChannel === "whatsapp" && waPhone.trim()) {
        const { data: u } = await supabase.auth.getUser();
        if (u.user) {
          await supabase.from("profiles").update({ phone: waPhone.trim() }).eq("id", u.user.id);
        }
      }

      await onRefresh();
      setModalChannel(null);
      onToast(`${channelLabel(modalChannel)} connected.`);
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
    setSaving(true);
    try {
      const res =
        disconnectTarget === "tiktok_business"
          ? await disconnectTenantChannel("tiktok", "business")
          : await disconnectTenantChannel(disconnectTarget);
      if (res.error) {
        onToast(res.error);
        return;
      }
      await onRefresh();
      onToast(`${channelLabel(disconnectTarget)} disconnected.`);
      setDisconnectTarget(null);
    } finally {
      setSaving(false);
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

  return (
    <div className="space-y-6">
      {/* Header + 1-click Meta bar */}
      <div className="rounded-xl border border-[#E5E2F5] bg-white p-5 sm:p-6">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-lg font-bold text-[#16132B]">Channels & connection health</h2>
            <p className="mt-1 text-sm text-[#524E6E]">
              Connect your business WhatsApp and Instagram in seconds so replies go out under your
              own brand and number.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <Link
              to="/manage-accounts"
              className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-lg border border-[#C6C0DE] bg-white px-3.5 text-sm font-semibold text-[#16132B] hover:bg-[#F7F6FC] whitespace-nowrap"
            >
              <Share2 size={15} aria-hidden="true" />
              <span>Social Studio</span>
            </Link>
            <button
              type="button"
              onClick={() => void handleRunHealthCheck()}
              disabled={checkingHealth}
              className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-lg border border-[#C6C0DE] bg-white px-3.5 text-sm font-semibold text-[#16132B] hover:bg-[#F7F6FC] disabled:opacity-60 whitespace-nowrap"
            >
              {checkingHealth ? (
                <Loader2 size={15} className="animate-spin" aria-hidden="true" />
              ) : (
                <RefreshCw size={15} aria-hidden="true" />
              )}
              <span>{checkingHealth ? "Checking…" : "Run health check"}</span>
            </button>
            <button
              type="button"
              onClick={() => setAssetPickerOpen(true)}
              className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-lg border border-[#C6C0DE] bg-white px-3.5 text-sm font-semibold text-[#16132B] hover:bg-[#F7F6FC] whitespace-nowrap"
            >
              <span>Meta Assets</span>
            </button>
            <button
              type="button"
              onClick={() => setDiagnosticsOpen(true)}
              className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-lg border border-[#C6C0DE] bg-white px-3.5 text-sm font-semibold text-[#16132B] hover:bg-[#F7F6FC] whitespace-nowrap"
            >
              <span>Diagnostics</span>
            </button>
            <button
              type="button"
              onClick={() => void handleOneClickMeta("all")}
              disabled={oauthBusy !== null}
              className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-lg bg-[#6039F5] px-4 text-sm font-semibold text-white hover:bg-[#4C26DC] disabled:opacity-60 whitespace-nowrap"
            >
              <Sparkles size={15} aria-hidden="true" />
              <span>{oauthBusy === "all" ? "Opening Meta…" : "1-Click Meta Connect"}</span>
            </button>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-[#F2EEFE] pt-3.5 text-xs text-[#524E6E]">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <span className="font-semibold text-[#16132B] tabular-nums">
              {connectedCount} of 5 channels active
            </span>
            <span aria-hidden="true">·</span>
            <span>
              {channelsStatus?.metaOAuthAvailable
                ? "Meta 1-click sign-in ready"
                : "Quick Connect ready (no technical IDs required)"}
            </span>
            <span aria-hidden="true">·</span>
            <span>Strict workspace isolation per business</span>
          </div>
          <button
            type="button"
            onClick={() => setShowMetaUrls((v) => !v)}
            className="inline-flex items-center gap-1 font-semibold text-[#6039F5] hover:text-[#4C26DC]"
          >
            <span>Meta OAuth &amp; Callback URLs</span>
            {showMetaUrls ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </button>
        </div>

        {showMetaUrls && (
          <div className="mt-3.5 space-y-3 rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] p-4">
            <p className="text-xs leading-relaxed text-[#28234A]">
              In <strong>Meta App Dashboard → Facebook Login → Settings</strong> (or{" "}
              <strong>Use cases → Customize → Settings</strong>), keep{" "}
              <strong>Client OAuth login</strong>, <strong>Web OAuth login</strong>, and{" "}
              <strong>Enforce HTTPS</strong> turned <strong>Yes</strong>, add{" "}
              <code className="rounded bg-white px-1.5 py-0.5 font-mono text-[11px] text-[#16132B]">
                selliboo.com.ng
              </code>{" "}
              to <strong>App Domains</strong>, and paste these exact URLs. Using Meta{" "}
              <strong>Instagram API (Unified Login)</strong>? Paste the{" "}
              <strong>Valid OAuth Redirect URI (Facebook / Meta)</strong> below into Meta, copy only
              your numeric <strong>Configuration ID</strong> (the{" "}
              <code className="rounded bg-white px-1 py-0.5 font-mono text-[10px] text-[#16132B]">
                config_id
              </code>{" "}
              from Meta&apos;s generated Login URL) into server Secret{" "}
              <code className="rounded bg-white px-1 py-0.5 font-mono text-[10px] text-[#16132B]">
                META_INSTAGRAM_CONFIG_ID
              </code>{" "}
              — do not open Meta&apos;s raw{" "}
              <code className="rounded bg-white px-1 py-0.5 font-mono text-[10px] text-[#16132B]">
                state=&lt;STATE&gt;
              </code>{" "}
              link directly, because Selliboo signs{" "}
              <code className="rounded bg-white px-1 py-0.5 font-mono text-[10px] text-[#16132B]">
                state
              </code>{" "}
              automatically when you click <strong>Continue with Instagram</strong>.
            </p>
            <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
              {[
                {
                  label: "Valid OAuth Redirect URI (Facebook / Meta)",
                  value: channelsStatus?.metaRedirectUri || META_PRODUCTION_REDIRECT_URI,
                  toast: "Meta OAuth Redirect URI copied",
                },
                {
                  label: "Direct Instagram Login Redirect URI",
                  value: channelsStatus?.instagramRedirectUri || INSTAGRAM_PRODUCTION_REDIRECT_URI,
                  toast: "Instagram OAuth Redirect URI copied",
                },
                {
                  label: "Deauthorize Callback URL (Facebook / Meta)",
                  value: META_DEAUTHORIZE_URI,
                  toast: "Meta Deauthorize URL copied",
                },
                {
                  label: "Direct Instagram Deauthorize Callback URL",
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

      {/* Channel List */}
      <div className="rounded-xl border border-[#E5E2F5] bg-white divide-y divide-[#F2EEFE]">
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
                        ? "Connected with Meta"
                        : channelsStatus.whatsapp.hasAccessToken
                          ? "Cloud API active"
                          : "Easy Link Mode"
                    }`
                  : "Receive orders, send Paystack payment links, and reply from Inbox."}
              </p>
              {channelsStatus?.whatsapp.health?.detail && channelsStatus.whatsapp.connected && (
                <p className="mt-1 text-xs text-[#524E6E]">
                  {channelsStatus.whatsapp.health.detail}
                  {channelsStatus.whatsapp.health.checkedAt && (
                    <span className="ml-2 font-mono tabular-nums text-[#524E6E]">
                      · Checked{" "}
                      {new Date(channelsStatus.whatsapp.health.checkedAt).toLocaleTimeString([], {
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </span>
                  )}
                </p>
              )}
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
            <button
              type="button"
              onClick={() => openPermissionsDrawer("whatsapp")}
              className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg border border-[#C6C0DE] bg-white px-3 text-xs font-semibold text-[#16132B] hover:bg-[#F7F6FC] whitespace-nowrap"
            >
              <KeyRound size={13} aria-hidden="true" />
              <span>Permissions</span>
            </button>
            <button
              type="button"
              onClick={() => setEmbeddedSignupOpen(true)}
              className="min-h-[42px] rounded-lg border border-[#C6C0DE] bg-white px-3.5 text-xs font-semibold text-[#16132B] hover:bg-[#F7F6FC] whitespace-nowrap"
            >
              Embedded Signup / Coexistence
            </button>
            <button
              type="button"
              onClick={() => openModal("whatsapp")}
              className="min-h-[42px] rounded-lg bg-[#6039F5] px-4 text-sm font-semibold text-white hover:bg-[#4C26DC] whitespace-nowrap"
            >
              {channelsStatus?.whatsapp.connected ? "Manage" : "Connect WhatsApp"}
            </button>
            {channelsStatus?.whatsapp.connected && (
              <button
                type="button"
                onClick={() => setDisconnectTarget("whatsapp")}
                className="min-h-[42px] rounded-lg border border-[#E5B8B2] bg-white px-3.5 text-sm font-semibold text-[#B42318] hover:bg-[#FEF3F2] whitespace-nowrap"
              >
                Disconnect
              </button>
            )}
          </div>
        </div>

        {/* Instagram */}
        <div className="p-5 sm:p-6 flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
          <div className="flex items-start gap-3.5 min-w-0">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#FCEEF5] text-[#B4236C]">
              <Instagram size={20} aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                <h3 className="text-base font-semibold text-[#16132B]">Instagram DMs</h3>
                <span aria-hidden="true" className="text-[#C6C0DE]">
                  ·
                </span>
                <HealthBadge health={channelsStatus?.instagram.health} />
                {channelsStatus?.instagram.connected && (
                  <>
                    <span aria-hidden="true" className="text-[#C6C0DE]">
                      ·
                    </span>
                    <span className="text-xs font-semibold text-[#4C26DC]">
                      {channelsStatus.instagram.authProvider === "instagram_login"
                        ? "Direct IG Login"
                        : "Facebook Login"}
                    </span>
                  </>
                )}
              </div>
              <p className="mt-1 text-sm text-[#524E6E]">
                {channelsStatus?.instagram.connected
                  ? `${
                      channelsStatus.instagram.handle
                        ? `@${channelsStatus.instagram.handle}`
                        : channelsStatus.instagram.accountId
                    } · ${
                      channelsStatus.instagram.authProvider === "instagram_login"
                        ? "graph.instagram.com (no Page required)"
                        : channelsStatus.instagram.linkedPageName ||
                            channelsStatus.instagram.linkedPageId
                          ? `Linked Page: ${channelsStatus.instagram.linkedPageName || channelsStatus.instagram.linkedPageId}`
                          : "graph.facebook.com"
                    }`
                  : "Bring Instagram direct messages, comments, and publishing straight into Selliboo via Direct Login or Facebook Login."}
              </p>
              {channelsStatus?.instagram.connected && channelsStatus.instagram.expiringSoon && (
                <p className="mt-1 flex items-center gap-1.5 text-xs font-medium text-[#8A5300]">
                  <AlertTriangle size={13} aria-hidden="true" />
                  <span>
                    Token expires{" "}
                    {channelsStatus.instagram.tokenExpiresAt
                      ? new Date(channelsStatus.instagram.tokenExpiresAt).toLocaleDateString()
                      : "soon"}{" "}
                    — refresh before expiry to prevent interruption.
                  </span>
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
              {channelsStatus?.instagram.health?.detail && channelsStatus.instagram.connected && (
                <p className="mt-1 text-xs text-[#524E6E]">
                  {channelsStatus.instagram.health.detail}
                  {channelsStatus.instagram.tokenRef && (
                    <span className="ml-2 font-mono text-[11px] text-[#524E6E]">
                      · ref {channelsStatus.instagram.tokenRef}
                    </span>
                  )}
                </p>
              )}
              {!channelsStatus?.instagram.connected && channelsStatus?.facebook.connected && (
                <p className="mt-1 text-xs text-[#524E6E]">
                  Facebook is connected. Connect Instagram via its linked Facebook Page or choose
                  Direct Instagram Login (independent mode).
                </p>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {channelsStatus?.instagram.connected &&
              channelsStatus.instagram.authProvider === "instagram_login" &&
              channelsStatus.instagram.hasAccessToken && (
                <button
                  type="button"
                  disabled={refreshingIgToken}
                  onClick={() => void handleRefreshInstagramToken()}
                  className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg border border-[#C6C0DE] bg-white px-3 text-xs font-semibold text-[#16132B] hover:bg-[#F7F6FC] disabled:opacity-60 whitespace-nowrap"
                >
                  {refreshingIgToken ? (
                    <Loader2 size={13} className="animate-spin" aria-hidden="true" />
                  ) : (
                    <RefreshCw size={13} aria-hidden="true" />
                  )}
                  <span>{refreshingIgToken ? "Refreshing…" : "Refresh token"}</span>
                </button>
              )}
            {channelsStatus?.instagram.connected &&
              (channelsStatus.instagram.capabilitiesSnapshot?.tokenStatus === "revoked" ||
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
                  className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg border border-[#FECDCA] bg-[#FEF3F2] px-3 text-xs font-semibold text-[#B42318] hover:bg-[#FEE4E2] whitespace-nowrap"
                >
                  <Wrench size={13} aria-hidden="true" />
                  <span>Repair connection</span>
                </button>
              )}
            <button
              type="button"
              onClick={() => openPermissionsDrawer("instagram")}
              className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg border border-[#C6C0DE] bg-white px-3 text-xs font-semibold text-[#16132B] hover:bg-[#F7F6FC] whitespace-nowrap"
            >
              <KeyRound size={13} aria-hidden="true" />
              <span>Permissions</span>
            </button>
            <button
              type="button"
              onClick={() => openModal("instagram")}
              className="min-h-[42px] rounded-lg border border-[#C6C0DE] bg-white px-4 text-sm font-semibold text-[#16132B] hover:bg-[#F7F6FC] whitespace-nowrap"
            >
              {channelsStatus?.instagram.connected ? "Manage / Switch" : "Connect Instagram"}
            </button>
            {channelsStatus?.instagram.connected && (
              <button
                type="button"
                onClick={() => setDisconnectTarget("instagram")}
                className="min-h-[42px] rounded-lg border border-[#E5B8B2] bg-white px-3.5 text-sm font-semibold text-[#B42318] hover:bg-[#FEF3F2] whitespace-nowrap"
              >
                Disconnect
              </button>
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
                  : "Reply to Messenger questions, sync comments, and publish posts on your Facebook Page."}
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
              {channelsStatus?.facebook.health?.detail && channelsStatus.facebook.connected && (
                <p className="mt-1 text-xs text-[#524E6E]">
                  {channelsStatus.facebook.health.detail}
                </p>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {channelsStatus?.facebook.connected &&
              (channelsStatus.facebook.capabilitiesSnapshot?.tokenStatus === "revoked" ||
                channelsStatus.facebook.capabilitiesSnapshot?.tokenStatus === "expired" ||
                channelsStatus.facebook.health?.status === "error") && (
                <button
                  type="button"
                  disabled={oauthBusy !== null}
                  onClick={() => void handleOneClickMeta("facebook", { rerequest: true })}
                  className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg border border-[#FECDCA] bg-[#FEF3F2] px-3 text-xs font-semibold text-[#B42318] hover:bg-[#FEE4E2] whitespace-nowrap"
                >
                  <Wrench size={13} aria-hidden="true" />
                  <span>Repair connection</span>
                </button>
              )}
            <button
              type="button"
              onClick={() => openPermissionsDrawer("facebook")}
              className="inline-flex min-h-[42px] items-center gap-1.5 rounded-lg border border-[#C6C0DE] bg-white px-3 text-xs font-semibold text-[#16132B] hover:bg-[#F7F6FC] whitespace-nowrap"
            >
              <KeyRound size={13} aria-hidden="true" />
              <span>Permissions</span>
            </button>
            <button
              type="button"
              onClick={() => openModal("facebook")}
              className="min-h-[42px] rounded-lg border border-[#C6C0DE] bg-white px-4 text-sm font-semibold text-[#16132B] hover:bg-[#F7F6FC] whitespace-nowrap"
            >
              {channelsStatus?.facebook.connected ? "Manage" : "Connect Facebook"}
            </button>
            {channelsStatus?.facebook.connected && (
              <button
                type="button"
                onClick={() => setDisconnectTarget("facebook")}
                className="min-h-[42px] rounded-lg border border-[#E5B8B2] bg-white px-3.5 text-sm font-semibold text-[#B42318] hover:bg-[#FEF3F2] whitespace-nowrap"
              >
                Disconnect
              </button>
            )}
          </div>
        </div>

        {/* TikTok Business API (Primary TikTok Integration — Social Leads & Business Messaging) */}
        <div className="p-5 sm:p-6 flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
          <div className="flex items-start gap-3.5 min-w-0">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#16132B] text-white">
              <Music2 size={20} aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                <h3 className="text-base font-semibold text-[#16132B]">
                  TikTok (Business Account)
                </h3>
                <span aria-hidden="true" className="text-[#C6C0DE]">
                  ·
                </span>
                <HealthBadge health={businessTikTok?.health} />
                <span aria-hidden="true" className="text-[#C6C0DE]">
                  ·
                </span>
                <span className="text-xs font-semibold text-[#4C26DC]">Social Leads &amp; DMs</span>
              </div>
              <p className="mt-1 text-sm text-[#524E6E]">
                {businessTikTok?.connected
                  ? `${businessTikTok.displayName || "TikTok Business account"}${
                      businessTikTok.username &&
                      businessTikTok.displayName !== `@${businessTikTok.username}`
                        ? ` (@${businessTikTok.username})`
                        : ""
                    } · Connected with TikTok Business API`
                  : channelsStatus?.tiktokBusinessOAuthAvailable === false
                    ? "Waiting on TIKTOK_BUSINESS_APP_ID & TIKTOK_BUSINESS_APP_SECRET on server Secrets for Social Leads & Business DMs."
                    : "Requires a free TikTok Business Account to sync buyer comments to Social Leads, reply publicly, and send TikTok DMs inside Selliboo."}
              </p>
              {!businessTikTok?.connected && (
                <p className="mt-1 text-xs text-[#524E6E]">
                  On a Personal TikTok account? Open TikTok →{" "}
                  <strong className="text-[#16132B]">
                    Settings and privacy → Account → Switch to Business Account
                  </strong>{" "}
                  (free), then connect here.
                </p>
              )}
              {businessTikTok?.connected &&
                businessTikTok.scopes &&
                businessTikTok.scopes.length > 0 && (
                  <p
                    className="mt-1.5 text-xs text-[#524E6E]"
                    aria-label="Granted TikTok Business capabilities"
                  >
                    <span className="font-semibold text-[#16132B]">Capabilities: </span>
                    {businessTikTok.scopes.map((s) => formatTikTokCapability(s)).join(" · ")}
                  </p>
                )}
              {businessTikTok?.health?.detail && businessTikTok.connected && (
                <p className="mt-1 text-xs text-[#524E6E]">
                  {businessTikTok.health.detail}
                  {businessTikTok.health.checkedAt && (
                    <span className="ml-2 font-mono tabular-nums text-[#524E6E]">
                      · Checked{" "}
                      {new Date(businessTikTok.health.checkedAt).toLocaleTimeString([], {
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </span>
                  )}
                </p>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={tiktokBusy}
              onClick={() => {
                setTiktokConfigNotice(null);
                setShowTikTokUrls(channelsStatus?.tiktokBusinessOAuthAvailable === false);
                setTiktokModalOpen(true);
              }}
              className="inline-flex min-h-[42px] items-center gap-2 rounded-lg bg-[#6039F5] px-4 text-sm font-semibold text-white hover:bg-[#4C26DC] whitespace-nowrap disabled:opacity-60"
            >
              {tiktokBusy && <Loader2 size={16} className="animate-spin" aria-hidden="true" />}
              <span>
                {businessTikTok?.connected ? "Manage Business" : "Connect TikTok Business"}
              </span>
            </button>
            {businessTikTok?.connected && (
              <button
                type="button"
                onClick={() => setDisconnectTarget("tiktok_business")}
                className="min-h-[42px] rounded-lg border border-[#E5B8B2] bg-white px-3.5 text-sm font-semibold text-[#B42318] hover:bg-[#FEF3F2] whitespace-nowrap"
              >
                Disconnect
              </button>
            )}
          </div>
        </div>

        {/* Storefront */}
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
                  ? `Receiving orders and inquiry forms at ${channelsStatus.websiteChat.shopPath}`
                  : "Publish your storefront in Storefront Settings to accept online orders."}
              </p>
            </div>
          </div>

          <Link
            to="/website"
            className="inline-flex min-h-[42px] items-center justify-center rounded-lg border border-[#C6C0DE] bg-white px-4 text-sm font-semibold text-[#16132B] hover:bg-[#F7F6FC] whitespace-nowrap shrink-0"
          >
            Open Storefront Settings
          </Link>
        </div>
      </div>

      {/* Easy Connect Modal */}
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
            className="max-h-[90vh] w-full max-w-[520px] overflow-y-auto rounded-2xl border border-[#E5E2F5] bg-white p-6 shadow-xl"
          >
            <div className="flex items-start justify-between gap-4">
              <div>
                <h3 className="text-xl font-bold text-[#16132B]">
                  Connect {channelLabel(modalChannel)}
                </h3>
                <p className="mt-1 text-sm text-[#524E6E]">
                  No technical codes needed — connect in one click or enter your public business
                  contact below.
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

            {/* Step 1: Dual-mode Instagram chooser OR 1-Click Meta OAuth */}
            {modalChannel === "instagram" ? (
              <div className="mt-5 space-y-3">
                {channelsStatus?.instagram.connected && (
                  <div className="rounded-lg border border-[#E5E2F5] bg-[#F7F6FC] px-3.5 py-2.5 text-xs text-[#28234A]">
                    Active mode:{" "}
                    <strong>{formatProviderName(channelsStatus.instagram.authProvider)}</strong>
                    {channelsStatus.instagram.handle
                      ? ` · @${channelsStatus.instagram.handle}`
                      : ""}
                    . Switching modes requires confirmation and preserves your Inbox &amp; Leads
                    history.
                  </div>
                )}

                {/* Mode A: Direct Instagram Login */}
                <div className="rounded-xl border border-[#C6C0DE] bg-[#F7F6FC] p-4">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="text-sm font-semibold text-[#16132B]">
                        Option A: Direct Instagram Login
                      </p>
                      <p className="mt-0.5 text-[11px] font-mono text-[#524E6E]">
                        graph.instagram.com · No Facebook Page required
                      </p>
                    </div>
                    {channelsStatus?.instagram.connected &&
                      channelsStatus.instagram.authProvider === "instagram_login" && (
                        <span className="shrink-0 rounded border border-[#ABEFC6] bg-[#ECFDF3] px-2 py-0.5 text-[11px] font-semibold text-[#027A48]">
                          Active
                        </span>
                      )}
                  </div>
                  <p className="mt-2 text-xs leading-relaxed text-[#28234A]">
                    Uses{" "}
                    <code className="rounded bg-white px-1 font-mono text-[10px]">
                      instagram_business_*
                    </code>{" "}
                    scopes with 60-day refreshable tokens. Ideal for Professional accounts without a
                    linked Facebook Page.
                  </p>
                  <label className="mt-2.5 flex items-center gap-2 text-xs text-[#28234A]">
                    <input
                      type="checkbox"
                      checked={igIncludeDirectInsights}
                      onChange={(e) => setIgIncludeDirectInsights(e.target.checked)}
                      className="h-4 w-4 rounded border-[#7A7499] text-[#6039F5]"
                    />
                    <span>
                      Include optional{" "}
                      <code className="font-mono text-[10px]">
                        instagram_business_manage_insights
                      </code>
                    </span>
                  </label>
                  <div className="mt-3">
                    <button
                      type="button"
                      onClick={() => {
                        const caps: MetaCapabilityId[] = [
                          "ig_direct_connect",
                          "ig_direct_messaging",
                          "ig_direct_comments",
                          "ig_direct_publishing",
                          ...(igIncludeDirectInsights ? (["ig_direct_insights"] as const) : []),
                        ];
                        void handleDirectInstagramOAuth({ capabilities: caps });
                      }}
                      disabled={oauthBusy !== null}
                      className="inline-flex min-h-[40px] items-center justify-center gap-2 rounded-lg bg-[#6039F5] px-4 text-sm font-semibold text-white hover:bg-[#4C26DC] disabled:opacity-60"
                    >
                      <Instagram size={15} aria-hidden="true" />
                      <span>
                        {oauthBusy === "instagram"
                          ? "Connecting Instagram…"
                          : channelsStatus?.instagram.authProvider === "meta" &&
                              channelsStatus.instagram.connected
                            ? "Switch to Direct Instagram Login"
                            : "Continue with Instagram (Direct)"}
                      </span>
                    </button>
                  </div>
                </div>

                {/* Mode B: Facebook Login (Linked Page) */}
                <div className="rounded-xl border border-[#E5E2F5] bg-white p-4">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="text-sm font-semibold text-[#16132B]">
                        Option B: Instagram via Facebook Login
                      </p>
                      <p className="mt-0.5 text-[11px] font-mono text-[#524E6E]">
                        graph.facebook.com · Requires linked Facebook Page
                      </p>
                    </div>
                    {channelsStatus?.instagram.connected &&
                      channelsStatus.instagram.authProvider !== "instagram_login" && (
                        <span className="shrink-0 rounded border border-[#ABEFC6] bg-[#ECFDF3] px-2 py-0.5 text-[11px] font-semibold text-[#027A48]">
                          Active
                        </span>
                      )}
                  </div>
                  <p className="mt-2 text-xs leading-relaxed text-[#28234A]">
                    Uses{" "}
                    <code className="rounded bg-[#F7F6FC] px-1 font-mono text-[10px]">
                      instagram_basic
                    </code>
                    ,{" "}
                    <code className="rounded bg-[#F7F6FC] px-1 font-mono text-[10px]">
                      instagram_manage_messages
                    </code>
                    ,{" "}
                    <code className="rounded bg-[#F7F6FC] px-1 font-mono text-[10px]">
                      instagram_manage_comments
                    </code>
                    , and{" "}
                    <code className="rounded bg-[#F7F6FC] px-1 font-mono text-[10px]">
                      instagram_content_publish
                    </code>{" "}
                    alongside Page permissions.
                  </p>
                  <label className="mt-2.5 flex items-center gap-2 text-xs text-[#28234A]">
                    <input
                      type="checkbox"
                      checked={igIncludeFbInsights}
                      onChange={(e) => setIgIncludeFbInsights(e.target.checked)}
                      className="h-4 w-4 rounded border-[#7A7499] text-[#6039F5]"
                    />
                    <span>
                      Include optional{" "}
                      <code className="font-mono text-[10px]">instagram_manage_insights</code>
                    </span>
                  </label>
                  <div className="mt-3">
                    <button
                      type="button"
                      onClick={() => {
                        const caps: MetaCapabilityId[] = [
                          "ig_fb_connect",
                          "ig_fb_messaging",
                          "ig_fb_comments",
                          "ig_fb_publishing",
                          ...(igIncludeFbInsights ? (["ig_fb_insights"] as const) : []),
                        ];
                        void handleOneClickMeta("instagram", { capabilities: caps });
                      }}
                      disabled={oauthBusy !== null}
                      className="inline-flex min-h-[40px] items-center justify-center gap-2 rounded-lg border border-[#C6C0DE] bg-white px-4 text-sm font-semibold text-[#16132B] hover:bg-[#F7F6FC] disabled:opacity-60"
                    >
                      <Sparkles size={15} aria-hidden="true" />
                      <span>
                        {channelsStatus?.instagram.authProvider === "instagram_login" &&
                        channelsStatus.instagram.connected
                          ? "Switch to Facebook Login"
                          : "Continue via Facebook Page"}
                      </span>
                    </button>
                  </div>
                </div>

                <p className="rounded-lg border border-[#FEDF89] bg-[#FFFAEB] px-3 py-2 text-[11px] leading-relaxed text-[#7A4A00]">
                  <strong>Meta App Review note:</strong> Direct Instagram Login scopes (
                  <code className="font-mono">instagram_business_*</code>) and Facebook Login scopes
                  (<code className="font-mono">instagram_basic</code> /{" "}
                  <code className="font-mono">instagram_manage_*</code>) are separate scope families
                  and do not cross-satisfy App Review. Tokens are never reused across hosts.
                </p>
              </div>
            ) : (
              <div className="mt-5 rounded-xl border border-[#C6C0DE] bg-[#F7F6FC] p-4">
                <div className="flex items-start gap-3">
                  <ShieldCheck size={18} className="mt-0.5 shrink-0 text-[#6039F5]" />
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-semibold text-[#16132B]">
                      Recommended: Continue with Meta (Automatic)
                    </p>
                    <p className="mt-1 text-xs leading-relaxed text-[#28234A]">
                      Sign in with your Facebook/Meta business account to request only the
                      allowlisted permissions needed for {channelLabel(modalChannel)}.
                    </p>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => void handleOneClickMeta(modalChannel)}
                        disabled={oauthBusy !== null}
                        className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-lg bg-[#6039F5] px-4 text-sm font-semibold text-white hover:bg-[#4C26DC] disabled:opacity-60"
                      >
                        <Sparkles size={15} aria-hidden="true" />
                        <span>
                          {oauthBusy === modalChannel
                            ? "Connecting with Meta…"
                            : `Continue with Meta for ${channelLabel(modalChannel)}`}
                        </span>
                      </button>
                    </div>
                  </div>
                </div>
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
                        <div>
                          <label className="block text-xs font-semibold text-[#28234A]">
                            Meta Phone Number ID
                          </label>
                          <input
                            type="text"
                            placeholder="Optional"
                            value={waPhoneNumberId}
                            onChange={(e) => setWaPhoneNumberId(e.target.value)}
                            className="mt-1 w-full min-h-[40px] rounded-lg border border-[#C6C0DE] bg-white px-3 font-mono text-xs"
                          />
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
                                : "Optional"
                            }
                            value={waAccessToken}
                            onChange={(e) => setWaAccessToken(e.target.value)}
                            className="mt-1 w-full min-h-[40px] rounded-lg border border-[#C6C0DE] bg-white px-3 text-xs"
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
                      TikTok Business Account (Business API)
                    </p>
                    <p className="mt-1 text-xs leading-relaxed text-[#524E6E]">
                      Unlocks content publishing, live video syncing, automatic Social Leads comment
                      capture, and Business DM replies directly inside Selliboo.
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
                  </p>
                )}
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={tiktokBusy}
                    onClick={() =>
                      void handleConnectTikTok(
                        businessTikTok?.connected ? { forcePrompt: true } : undefined,
                      )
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
                      Fixed OAuth Redirect / Callback URI (registered in TikTok Portal)
                    </span>
                    <div className="mt-1 flex items-center gap-2">
                      <code className="flex-1 truncate rounded border border-[#E5E2F5] bg-white px-2.5 py-1.5 font-mono text-[11px] text-[#16132B]">
                        {TIKTOK_PRODUCTION_REDIRECT_URI}
                      </code>
                      <button
                        type="button"
                        onClick={() => {
                          if (navigator.clipboard) {
                            void navigator.clipboard.writeText(TIKTOK_PRODUCTION_REDIRECT_URI);
                            onToast("TikTok Callback URL copied");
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

      {/* Instagram Conversions API (M09) */}
      <IgConversionsApiCard onToast={onToast} />

      {/* Meta 29 Asset Picker, Embedded Signup & Diagnostics Modals */}
      <MetaAssetPickerModal
        open={assetPickerOpen}
        sessionId={pendingDiscoverySessionId}
        onClose={() => {
          setAssetPickerOpen(false);
          setPendingDiscoverySessionId(null);
        }}
        onConfirmed={async () => {
          setPendingDiscoverySessionId(null);
          await onRefresh();
        }}
        onToast={onToast}
      />
      <WhatsAppEmbeddedSignupModal
        open={embeddedSignupOpen}
        onClose={() => setEmbeddedSignupOpen(false)}
        onCompleted={onRefresh}
        onLaunchEmbeddedOAuth={() => {
          setEmbeddedSignupOpen(false);
          void handleOneClickMeta("whatsapp");
        }}
        onToast={onToast}
      />
      <MetaDiagnosticsDrawer
        open={diagnosticsOpen}
        onClose={() => setDiagnosticsOpen(false)}
        onChanged={onRefresh}
        onToast={onToast}
      />
    </div>
  );
}
