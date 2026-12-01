import { useEffect, useState } from "react";
import {
  AlertTriangle,
  BadgeCheck,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  Globe,
  Instagram,
  Loader2,
  MessageSquare,
  Music2,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  X,
  XCircle,
} from "lucide-react";
import {
  isSafeHttpOrLocalUrl,
  type ChannelHealthStatus,
  type TenantChannelsPublicStatus,
  type TikTokPublicChannelSlot,
} from "@/lib/storefront-types";
import {
  connectTenantChannel,
  disconnectTenantChannel,
  runChannelsHealthCheck,
  startMetaOAuth,
  startTikTokOAuth,
} from "@/lib/storefront-sync";
import { TikTokPersonalModal } from "@/components/tiktok-personal-modal";
import { supabase } from "@/integrations/supabase/client";
import { Link } from "@tanstack/react-router";

type SocialKey = "whatsapp" | "instagram" | "facebook";
type DisconnectKey = SocialKey | "tiktok_personal" | "tiktok_business";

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
}: ChannelsSubPageProps) {
  const [checkingHealth, setCheckingHealth] = useState(false);
  const [oauthBusy, setOauthBusy] = useState<SocialKey | "all" | null>(null);
  const [modalChannel, setModalChannel] = useState<SocialKey | null>(null);
  const [disconnectTarget, setDisconnectTarget] = useState<DisconnectKey | null>(null);
  const [tiktokPersonalManagerOpen, setTiktokPersonalManagerOpen] = useState(false);
  const [tiktokModalMode, setTiktokModalMode] = useState<"standard" | "business" | null>(null);
  const [showTikTokUrls, setShowTikTokUrls] = useState(false);
  const [tiktokBusy, setTiktokBusy] = useState<"standard" | "business" | null>(null);
  const [tiktokConfigNotice, setTiktokConfigNotice] = useState<string | null>(null);
  const [tiktokHandle, setTiktokHandle] = useState("");
  const [savingTiktokHandle, setSavingTiktokHandle] = useState(false);
  const [saving, setSaving] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);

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
        setTiktokBusy(null);
        setModalChannel(null);
        setTiktokModalMode(null);
        onToast(event.data?.message || "Channel connected automatically.");
        void onRefresh();
      } else if (event.data?.type === "OJA_META_OAUTH_ERROR") {
        setOauthBusy(null);
        setTiktokBusy(null);
        onToast(event.data?.message || "Channel sign-in did not complete.");
      }
    };
    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, [onRefresh, onToast]);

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
      setIgAccessToken("");
      setIgVerifyToken("");
    } else {
      setFbPageName(channelsStatus?.facebook.pageName || "");
      setFbPageId(channelsStatus?.facebook.pageId || "");
      setFbAccessToken("");
      setFbVerifyToken("");
    }
  };

  async function handleOneClickMeta(target: SocialKey | "all") {
    setOauthBusy(target);
    try {
      const res = await startMetaOAuth(target);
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
        setOauthBusy(null);
        onToast("Please allow popups for this site so you can sign in with Meta.");
      }
    } catch {
      setOauthBusy(null);
      onToast("Could not start Meta sign-in. Try Quick Connect below.");
    }
  }

  async function handleConnectTikTok(
    accountType: "standard" | "business",
    options?: { forcePrompt?: boolean },
  ) {
    setTiktokBusy(accountType);
    setTiktokConfigNotice(null);
    try {
      const res = await startTikTokOAuth(accountType, options);
      if (!res.configured || !res.url) {
        setTiktokBusy(null);
        setTiktokModalMode(accountType);
        setShowTikTokUrls(true);
        setTiktokConfigNotice(
          res.error ||
            "1-click TikTok sign-in is waiting on server environment variables. Add your TikTok keys to server Secrets, or link your Personal @handle in the meantime.",
        );
        return;
      }
      const popup = window.open(res.url, "selliboo_tiktok_oauth", "width=620,height=760");
      if (!popup) {
        if (window.self === window.top) {
          window.location.assign(res.url);
          return;
        }
        setTiktokBusy(null);
        onToast("Please allow popups for this site so you can sign in with TikTok.");
        return;
      }
      const watch = window.setInterval(() => {
        if (popup.closed) {
          window.clearInterval(watch);
          setTiktokBusy(null);
        }
      }, 600);
    } catch {
      setTiktokBusy(null);
      onToast("Could not start TikTok sign-in. Please try again.");
    }
  }

  async function handleSaveTikTokHandle() {
    const clean = tiktokHandle.trim().replace(/^@/, "");
    if (clean.length < 2) {
      onToast("Enter your TikTok @handle (e.g. @mybrand).");
      return;
    }
    setSavingTiktokHandle(true);
    try {
      const res = await connectTenantChannel("tiktok", {
        handle: clean,
        displayName: `@${clean}`,
        connectionMode: "easy",
        accountType: "standard",
      });
      if (res.error) {
        onToast(res.error);
        return;
      }
      await onRefresh();
      setTiktokModalMode(null);
      setTiktokConfigNotice(null);
      onToast(`Personal TikTok handle @${clean} linked.`);
    } finally {
      setSavingTiktokHandle(false);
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

  async function handleSaveConnection() {
    if (!modalChannel) return;
    setSaving(true);
    try {
      let payload: Record<string, string>;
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
        payload = {
          handle: igHandle.trim().replace(/^@/, ""),
          accountId: igAccountId.trim(),
          connectionMode: igAccountId.trim() || igAccessToken.trim() ? "manual" : "easy",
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

  async function handleDisconnect() {
    if (!disconnectTarget) return;
    setSaving(true);
    try {
      const res =
        disconnectTarget === "tiktok_personal"
          ? await disconnectTenantChannel("tiktok", "personal")
          : disconnectTarget === "tiktok_business"
            ? await disconnectTenantChannel("tiktok", "business")
            : await disconnectTenantChannel(disconnectTarget);
      if (res.error) {
        onToast(res.error);
        return;
      }
      await onRefresh();
      onToast(`${channelLabel(disconnectTarget)} disconnected.`);
      if (disconnectTarget === "tiktok_personal") {
        setTiktokPersonalManagerOpen(false);
      }
      setDisconnectTarget(null);
    } finally {
      setSaving(false);
    }
  }

  function channelLabel(ch: DisconnectKey): string {
    if (ch === "tiktok_personal") return "TikTok (Personal / Creator)";
    if (ch === "tiktok_business") return "TikTok Business API";
    if (ch === "whatsapp") return "WhatsApp Business";
    if (ch === "instagram") return "Instagram";
    return "Facebook Page";
  }

  const personalTikTok: TikTokPublicChannelSlot | undefined =
    channelsStatus?.tiktokPersonal ??
    (channelsStatus?.tiktok?.connected && channelsStatus.tiktok.accountType !== "business"
      ? channelsStatus.tiktok
      : undefined);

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
    personalTikTok?.connected,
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
              onClick={() => void handleOneClickMeta("all")}
              disabled={oauthBusy !== null}
              className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-lg bg-[#6039F5] px-4 text-sm font-semibold text-white hover:bg-[#4C26DC] disabled:opacity-60 whitespace-nowrap"
            >
              <Sparkles size={15} aria-hidden="true" />
              <span>{oauthBusy === "all" ? "Opening Meta…" : "1-Click Meta Connect"}</span>
            </button>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-[#F2EEFE] pt-3.5 text-xs text-[#524E6E]">
          <span className="font-semibold text-[#16132B] tabular-nums">
            {connectedCount} of 6 channels active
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
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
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
              </div>
              <p className="mt-1 text-sm text-[#524E6E]">
                {channelsStatus?.instagram.connected
                  ? `${
                      channelsStatus.instagram.handle
                        ? `@${channelsStatus.instagram.handle}`
                        : channelsStatus.instagram.accountId
                    } · ${
                      channelsStatus.instagram.connectionMode === "oauth"
                        ? "Connected with Meta"
                        : channelsStatus.instagram.hasAccessToken
                          ? "DM Sync active"
                          : "Profile linked"
                    }`
                  : "Bring Instagram direct messages and story replies straight into your Inbox."}
              </p>
              {channelsStatus?.instagram.health?.detail && channelsStatus.instagram.connected && (
                <p className="mt-1 text-xs text-[#524E6E]">
                  {channelsStatus.instagram.health.detail}
                </p>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => openModal("instagram")}
              className="min-h-[42px] rounded-lg border border-[#C6C0DE] bg-white px-4 text-sm font-semibold text-[#16132B] hover:bg-[#F7F6FC] whitespace-nowrap"
            >
              {channelsStatus?.instagram.connected ? "Manage" : "Connect Instagram"}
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
                  : "Reply to Messenger questions sent from your Facebook business page."}
              </p>
              {channelsStatus?.facebook.health?.detail && channelsStatus.facebook.connected && (
                <p className="mt-1 text-xs text-[#524E6E]">
                  {channelsStatus.facebook.health.detail}
                </p>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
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

        {/* TikTok Personal / Creator (Login Kit + Open API v2 — Isolated from Business API) */}
        <div className="p-5 sm:p-6 flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
          <div className="flex items-start gap-3.5 min-w-0">
            {personalTikTok?.connected &&
            personalTikTok.avatarUrl &&
            isSafeHttpOrLocalUrl(personalTikTok.avatarUrl) ? (
              <img
                src={personalTikTok.avatarUrl}
                alt={personalTikTok.displayName || "Personal TikTok avatar"}
                referrerPolicy="no-referrer"
                className="h-11 w-11 shrink-0 rounded-xl border border-[#E5E2F5] object-cover"
              />
            ) : (
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#16132B] text-white">
                <Music2 size={20} aria-hidden="true" />
              </div>
            )}
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                <h3 className="text-base font-semibold text-[#16132B]">
                  TikTok (Personal / Creator)
                </h3>
                {personalTikTok?.isVerified && (
                  <BadgeCheck
                    size={15}
                    className="text-[#6039F5]"
                    aria-label="Verified TikTok account"
                  />
                )}
                <span aria-hidden="true" className="text-[#C6C0DE]">
                  ·
                </span>
                <HealthBadge health={personalTikTok?.health} />
                <span className="inline-flex items-center rounded-md bg-[#F7F6FC] px-2 py-0.5 text-[11px] font-semibold text-[#28234A] border border-[#E5E2F5]">
                  Login Kit v2
                </span>
              </div>
              <p className="mt-1 text-sm text-[#524E6E]">
                {personalTikTok?.connected
                  ? `${personalTikTok.displayName || "TikTok creator"}${
                      personalTikTok.username &&
                      personalTikTok.displayName !== `@${personalTikTok.username}`
                        ? ` (@${personalTikTok.username})`
                        : ""
                    } · ${
                      personalTikTok.connectionMode === "easy" && !personalTikTok.hasAccessToken
                        ? "Handle linked"
                        : "Open API v2 active"
                    }${
                      personalTikTok.stats?.followerCount !== undefined
                        ? ` · ${personalTikTok.stats.followerCount.toLocaleString("en-US")} followers`
                        : ""
                    }`
                  : channelsStatus?.tiktokStandardOAuthAvailable === false
                    ? "Link your Personal @handle right away, or add Login Kit keys (TIKTOK_CLIENT_KEY) for profile, videos & drafts."
                    : "Manage your personal/creator TikTok profile, creator videos, and video drafts/publishing independently of Business API."}
              </p>
              {personalTikTok?.connected &&
                personalTikTok.scopes &&
                personalTikTok.scopes.length > 0 && (
                  <div
                    className="mt-2 flex flex-wrap items-center gap-1.5"
                    aria-label="Granted Personal TikTok capabilities"
                  >
                    <span className="text-[11px] font-semibold text-[#524E6E]">Capabilities:</span>
                    {personalTikTok.scopes.map((scope) => (
                      <span
                        key={scope}
                        className="inline-flex items-center rounded-md border border-[#E5E2F5] bg-[#F7F6FC] px-2 py-0.5 text-[11px] font-medium text-[#28234A]"
                      >
                        {formatTikTokCapability(scope)}
                      </span>
                    ))}
                  </div>
                )}
              {personalTikTok?.health?.detail && personalTikTok.connected && (
                <p className="mt-1 text-xs text-[#524E6E]">
                  {personalTikTok.health.detail}
                  {personalTikTok.health.checkedAt && (
                    <span className="ml-2 font-mono tabular-nums text-[#524E6E]">
                      · Checked{" "}
                      {new Date(personalTikTok.health.checkedAt).toLocaleTimeString([], {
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
            {personalTikTok?.connected ? (
              <>
                <button
                  type="button"
                  onClick={() => setTiktokPersonalManagerOpen(true)}
                  className="inline-flex min-h-[42px] items-center gap-2 rounded-lg bg-[#6039F5] px-4 text-sm font-semibold text-white hover:bg-[#4C26DC] whitespace-nowrap"
                >
                  <span>Manage Account</span>
                </button>
                <button
                  type="button"
                  onClick={() => setDisconnectTarget("tiktok_personal")}
                  className="min-h-[42px] rounded-lg border border-[#E5B8B2] bg-white px-3.5 text-sm font-semibold text-[#B42318] hover:bg-[#FEF3F2] whitespace-nowrap"
                >
                  Disconnect
                </button>
              </>
            ) : (
              <button
                type="button"
                disabled={tiktokBusy !== null}
                onClick={() => {
                  setTiktokHandle("");
                  setTiktokConfigNotice(null);
                  setShowTikTokUrls(channelsStatus?.tiktokStandardOAuthAvailable === false);
                  setTiktokModalMode("standard");
                }}
                className="inline-flex min-h-[42px] items-center gap-2 rounded-lg border border-[#C6C0DE] bg-white px-4 text-sm font-semibold text-[#16132B] hover:bg-[#F7F6FC] whitespace-nowrap disabled:opacity-60"
              >
                {tiktokBusy === "standard" && (
                  <Loader2 size={16} className="animate-spin" aria-hidden="true" />
                )}
                <span>Connect Personal</span>
              </button>
            )}
          </div>
        </div>

        {/* TikTok Business API (Social Leads & Business Messaging — Isolated from Personal) */}
        <div className="p-5 sm:p-6 flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
          <div className="flex items-start gap-3.5 min-w-0">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#F2EEFE] text-[#4C26DC]">
              <Music2 size={20} aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                <h3 className="text-base font-semibold text-[#16132B]">TikTok Business API</h3>
                <span aria-hidden="true" className="text-[#C6C0DE]">
                  ·
                </span>
                <HealthBadge health={businessTikTok?.health} />
                <span className="inline-flex items-center rounded-md bg-[#F2EEFE] px-2 py-0.5 text-[11px] font-semibold text-[#4C26DC]">
                  Social Leads &amp; DMs
                </span>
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
                    : "Connect an approved TikTok Business account for automatic Social Leads comment sync and Business DMs."}
              </p>
              {businessTikTok?.connected &&
                businessTikTok.scopes &&
                businessTikTok.scopes.length > 0 && (
                  <div
                    className="mt-2 flex flex-wrap items-center gap-1.5"
                    aria-label="Granted TikTok Business capabilities"
                  >
                    <span className="text-[11px] font-semibold text-[#524E6E]">Capabilities:</span>
                    {businessTikTok.scopes.map((scope) => (
                      <span
                        key={scope}
                        className="inline-flex items-center rounded-md border border-[#E5E2F5] bg-[#F7F6FC] px-2 py-0.5 text-[11px] font-medium text-[#28234A]"
                      >
                        {formatTikTokCapability(scope)}
                      </span>
                    ))}
                  </div>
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
              disabled={tiktokBusy !== null}
              onClick={() => {
                setTiktokConfigNotice(null);
                setShowTikTokUrls(channelsStatus?.tiktokBusinessOAuthAvailable === false);
                setTiktokModalMode("business");
              }}
              className="inline-flex min-h-[42px] items-center gap-2 rounded-lg bg-[#16132B] px-4 text-sm font-semibold text-white hover:bg-[#28234A] whitespace-nowrap disabled:opacity-60"
            >
              {tiktokBusy === "business" && (
                <Loader2 size={16} className="animate-spin" aria-hidden="true" />
              )}
              <span>{businessTikTok?.connected ? "Manage Business" : "Connect Business"}</span>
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

            {/* Step 1: Enterprise 1-Click Meta OAuth */}
            <div className="mt-5 rounded-xl border border-[#C6C0DE] bg-[#F7F6FC] p-4">
              <div className="flex items-start gap-3">
                <ShieldCheck size={18} className="mt-0.5 shrink-0 text-[#6039F5]" />
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-semibold text-[#16132B]">
                    Recommended: Continue with Meta (Automatic)
                  </p>
                  <p className="mt-1 text-xs leading-relaxed text-[#28234A]">
                    Sign in with your Facebook/Meta business account to automatically link your
                    number, Instagram handle, and two-way Inbox message sync.
                  </p>
                  <button
                    type="button"
                    onClick={() => void handleOneClickMeta(modalChannel)}
                    disabled={oauthBusy !== null}
                    className="mt-3 inline-flex min-h-[42px] items-center justify-center gap-2 rounded-lg bg-[#6039F5] px-4 text-sm font-semibold text-white hover:bg-[#4C26DC] disabled:opacity-60"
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
                        <div>
                          <label className="block text-xs font-semibold text-[#28234A]">
                            Instagram Access Token
                          </label>
                          <input
                            type="password"
                            placeholder={
                              channelsStatus?.instagram.hasAccessToken
                                ? "Saved — leave blank to keep"
                                : "Optional"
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

      {/* Dedicated Personal / Creator Account Management Modal */}
      <TikTokPersonalModal
        open={tiktokPersonalManagerOpen}
        slot={personalTikTok}
        onClose={() => setTiktokPersonalManagerOpen(false)}
        onSwitchOrReauthorize={() => handleConnectTikTok("standard", { forcePrompt: true })}
        onRequestDisconnect={() => setDisconnectTarget("tiktok_personal")}
        onOpenBusinessConnect={() => {
          setTiktokPersonalManagerOpen(false);
          setTiktokModalMode("business");
        }}
        onRefreshChannels={onRefresh}
        onToast={onToast}
      />

      {/* TikTok Connect Modal (Scoped cleanly to Personal OR Business) */}
      {tiktokModalMode && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
          onClick={() => setTiktokModalMode(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={
              tiktokModalMode === "business"
                ? "Connect TikTok Business API"
                : "Connect Personal / Creator TikTok"
            }
            onClick={(e) => e.stopPropagation()}
            className="max-h-[90vh] w-full max-w-[540px] overflow-y-auto rounded-2xl border border-[#E5E2F5] bg-white p-6 shadow-xl"
          >
            <div className="flex items-start justify-between gap-4">
              <div>
                <h3 className="text-xl font-bold text-[#16132B]">
                  {tiktokModalMode === "business"
                    ? "Connect TikTok Business API"
                    : "Connect Personal / Creator TikTok"}
                </h3>
                <p className="mt-1 text-sm text-[#524E6E]">
                  {tiktokModalMode === "business"
                    ? "Uses your Business API app keys independently for Social Leads comment ingestion and Business DMs."
                    : "Uses TikTok Login Kit & Open API v2 independently to manage your profile, creator stats, video catalog, and drafts/publishing."}
                </p>
              </div>
              <button
                type="button"
                aria-label="Close modal"
                onClick={() => setTiktokModalMode(null)}
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[#E5E2F5] text-[#524E6E] hover:bg-[#F7F6FC]"
              >
                <X size={18} />
              </button>
            </div>

            <div className="mt-5 space-y-3.5">
              {tiktokModalMode === "business" ? (
                <div className="rounded-xl border border-[#C6C0DE] bg-[#F7F6FC] p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="text-sm font-semibold text-[#16132B]">
                        TikTok Business Account (Business API)
                      </p>
                      <p className="mt-1 text-xs leading-relaxed text-[#524E6E]">
                        Unlocks live video comment ingestion for Social Leads, automated public
                        replies, and Business Messaging DM sync without affecting your Personal
                        TikTok connection.
                      </p>
                    </div>
                    <span
                      className={`shrink-0 text-[11px] font-semibold ${
                        channelsStatus?.tiktokBusinessOAuthAvailable
                          ? "text-[#4C26DC]"
                          : "text-[#8A5300]"
                      }`}
                    >
                      {channelsStatus?.tiktokBusinessOAuthAvailable
                        ? "Ready"
                        : "Needs Business Keys"}
                    </span>
                  </div>
                  {businessTikTok?.connected && (
                    <p className="mt-2 text-xs font-semibold text-[#16132B]">
                      Currently connected: {businessTikTok.displayName}
                      {businessTikTok.username ? ` (@${businessTikTok.username})` : ""}
                    </p>
                  )}
                  <button
                    type="button"
                    disabled={tiktokBusy !== null}
                    onClick={() => void handleConnectTikTok("business")}
                    className="mt-3 inline-flex min-h-[42px] items-center justify-center gap-2 rounded-lg bg-[#16132B] px-4 text-sm font-semibold text-white hover:bg-[#28234A] disabled:opacity-60"
                  >
                    {tiktokBusy === "business" && (
                      <Loader2 size={15} className="animate-spin" aria-hidden="true" />
                    )}
                    <span>
                      {businessTikTok?.connected
                        ? "Reconnect / Switch Business Account"
                        : "Connect TikTok Business"}
                    </span>
                  </button>
                </div>
              ) : (
                <>
                  <div className="rounded-xl border border-[#C6C0DE] bg-[#F7F6FC] p-4">
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <p className="text-sm font-semibold text-[#16132B]">
                          Personal / Creator Account (Login Kit v2)
                        </p>
                        <p className="mt-1 text-xs leading-relaxed text-[#524E6E]">
                          Signs in with TikTok Open API v2 (
                          <code className="font-mono">user.info.*</code>,{" "}
                          <code className="font-mono">video.list</code>,{" "}
                          <code className="font-mono">video.upload</code> /{" "}
                          <code className="font-mono">video.publish</code>). Kept strictly separate
                          from Business API logic.
                        </p>
                      </div>
                      <span
                        className={`shrink-0 text-[11px] font-semibold ${
                          channelsStatus?.tiktokStandardOAuthAvailable
                            ? "text-[#4C26DC]"
                            : "text-[#8A5300]"
                        }`}
                      >
                        {channelsStatus?.tiktokStandardOAuthAvailable
                          ? "Ready"
                          : "Needs Login Kit Keys"}
                      </span>
                    </div>
                    <button
                      type="button"
                      disabled={tiktokBusy !== null}
                      onClick={() => void handleConnectTikTok("standard")}
                      className="mt-3 inline-flex min-h-[42px] items-center justify-center gap-2 rounded-lg bg-[#6039F5] px-4 text-sm font-semibold text-white hover:bg-[#4C26DC] disabled:opacity-60"
                    >
                      {tiktokBusy === "standard" && (
                        <Loader2 size={15} className="animate-spin" aria-hidden="true" />
                      )}
                      <span>Continue with TikTok (Personal / Creator)</span>
                    </button>
                  </div>

                  {/* Quick Connect Fallback by @handle (Personal/Creator only) */}
                  <div className="rounded-xl border border-[#E5E2F5] bg-white p-4">
                    <p className="text-xs font-semibold uppercase tracking-wider text-[#524E6E]">
                      Or Quick Link your Personal @handle
                    </p>
                    <p className="mt-1 text-xs text-[#524E6E]">
                      Link your public creator handle on your storefront profile while Login Kit
                      keys are being finalized.
                    </p>
                    <div className="mt-2.5 flex flex-col gap-2 sm:flex-row">
                      <input
                        type="text"
                        placeholder="e.g. @adanna.lagos"
                        value={tiktokHandle}
                        onChange={(e) => setTiktokHandle(e.target.value)}
                        className="min-h-[42px] flex-1 rounded-lg border border-[#7A7499] bg-white px-3.5 text-sm text-[#16132B] focus:border-[#6039F5] focus:outline-none focus:ring-2 focus:ring-[#6039F5]/25"
                      />
                      <button
                        type="button"
                        disabled={savingTiktokHandle}
                        onClick={() => void handleSaveTikTokHandle()}
                        className="min-h-[42px] shrink-0 rounded-lg border border-[#C6C0DE] bg-white px-4 text-sm font-semibold text-[#16132B] hover:bg-[#F7F6FC] disabled:opacity-60"
                      >
                        {savingTiktokHandle ? "Saving…" : "Link @handle"}
                      </button>
                    </div>
                  </div>
                </>
              )}

              {(tiktokConfigNotice ||
                (tiktokModalMode === "standard" &&
                  channelsStatus?.tiktokStandardOAuthAvailable === false) ||
                (tiktokModalMode === "business" &&
                  channelsStatus?.tiktokBusinessOAuthAvailable === false)) && (
                <div className="rounded-xl border border-[#F5D0A9] bg-[#FFFBEB] p-3.5 text-xs leading-relaxed text-[#7A4A00]">
                  <p className="font-semibold text-[#5C3600]">
                    1-Click TikTok OAuth needs server Secrets on this deployment
                  </p>
                  <p className="mt-1">
                    {tiktokConfigNotice ||
                      "Add the required TikTok app keys to your deployment Secrets, then refresh:"}
                  </p>
                  <p className="mt-1.5 font-mono text-[11px]">
                    {tiktokModalMode === "business" ? (
                      <>
                        Business API: <strong>TIKTOK_BUSINESS_APP_ID</strong> &amp;{" "}
                        <strong>TIKTOK_BUSINESS_APP_SECRET</strong>
                      </>
                    ) : (
                      <>
                        Personal / Creator Login Kit: <strong>TIKTOK_CLIENT_KEY</strong> &amp;{" "}
                        <strong>TIKTOK_CLIENT_SECRET</strong>
                      </>
                    )}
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
                <span>TikTok Developer &amp; Business Portal Redirect / Webhook URLs</span>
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

                  {tiktokModalMode === "business" && (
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
                  )}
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
    </div>
  );
}
