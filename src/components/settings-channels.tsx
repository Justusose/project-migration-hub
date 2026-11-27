import { useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  Globe,
  Instagram,
  Loader2,
  MessageSquare,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  X,
  XCircle,
} from "lucide-react";
import type { ChannelHealthStatus, TenantChannelsPublicStatus } from "@/lib/storefront-types";
import {
  connectTenantChannel,
  disconnectTenantChannel,
  runChannelsHealthCheck,
  startMetaOAuth,
} from "@/lib/storefront-sync";
import { supabase } from "@/integrations/supabase/client";
import { Link } from "@tanstack/react-router";

type SocialKey = "whatsapp" | "instagram" | "facebook";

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
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#0B6048]">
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
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#5A6C63]">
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
  const [disconnectTarget, setDisconnectTarget] = useState<SocialKey | null>(null);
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
      const origin = event.origin;
      if (
        !origin.endsWith(".run.app") &&
        !origin.endsWith(".vercel.app") &&
        !origin.endsWith(".oja.ng") &&
        !origin.includes("localhost") &&
        !origin.includes("127.0.0.1")
      ) {
        return;
      }
      if (event.data?.type === "OJA_META_OAUTH_SUCCESS") {
        setOauthBusy(null);
        setModalChannel(null);
        onToast(event.data?.message || "Meta channel connected automatically.");
        void onRefresh();
      } else if (event.data?.type === "OJA_META_OAUTH_ERROR") {
        setOauthBusy(null);
        onToast(event.data?.message || "Meta sign-in did not complete.");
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
      const res = await disconnectTenantChannel(disconnectTarget);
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

  function channelLabel(ch: SocialKey): string {
    if (ch === "whatsapp") return "WhatsApp Business";
    if (ch === "instagram") return "Instagram";
    return "Facebook Page";
  }

  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const activeWebhookUrl =
    modalChannel === "whatsapp"
      ? `${origin}${channelsStatus?.whatsapp.webhookPath || "/api/webhooks/whatsapp"}`
      : `${origin}${channelsStatus?.instagram.webhookPath || "/api/webhooks/meta"}`;

  const connectedCount = [
    channelsStatus?.whatsapp.connected,
    channelsStatus?.instagram.connected,
    channelsStatus?.facebook.connected,
    channelsStatus?.websiteChat.connected,
  ].filter(Boolean).length;

  return (
    <div className="space-y-6">
      {/* Header + 1-click Meta bar */}
      <div className="rounded-xl border border-[#DCE6E0] bg-white p-5 sm:p-6">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-lg font-bold text-[#0E1B16]">Channels & connection health</h2>
            <p className="mt-1 text-sm text-[#4B5B54]">
              Connect your business WhatsApp and Instagram in seconds so replies go out under your
              own brand and number.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => void handleRunHealthCheck()}
              disabled={checkingHealth}
              className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-lg border border-[#C6D5CD] bg-white px-3.5 text-sm font-semibold text-[#0E1B16] hover:bg-[#F4F7F5] disabled:opacity-60 whitespace-nowrap"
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
              className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-lg bg-[#0B7A5A] px-4 text-sm font-semibold text-white hover:bg-[#08614A] disabled:opacity-60 whitespace-nowrap"
            >
              <Sparkles size={15} aria-hidden="true" />
              <span>{oauthBusy === "all" ? "Opening Meta…" : "1-Click Meta Connect"}</span>
            </button>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-[#EEF3F0] pt-3.5 text-xs text-[#4B5B54]">
          <span className="font-semibold text-[#0E1B16] tabular-nums">
            {connectedCount} of 4 channels active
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
      <div className="rounded-xl border border-[#DCE6E0] bg-white divide-y divide-[#EEF3F0]">
        {/* WhatsApp Business */}
        <div className="p-5 sm:p-6 flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
          <div className="flex items-start gap-3.5 min-w-0">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#E7F6EF] text-[#0B7A5A]">
              <MessageSquare size={20} aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                <h3 className="text-base font-semibold text-[#0E1B16]">WhatsApp Business</h3>
                <span aria-hidden="true" className="text-[#B7C6BE]">
                  ·
                </span>
                <HealthBadge health={channelsStatus?.whatsapp.health} />
              </div>
              <p className="mt-1 text-sm text-[#4B5B54]">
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
                <p className="mt-1 text-xs text-[#5A6C63]">
                  {channelsStatus.whatsapp.health.detail}
                  {channelsStatus.whatsapp.health.checkedAt && (
                    <span className="ml-2 font-mono tabular-nums text-[#74857D]">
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
              className="min-h-[42px] rounded-lg bg-[#0B7A5A] px-4 text-sm font-semibold text-white hover:bg-[#08614A] whitespace-nowrap"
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
                <h3 className="text-base font-semibold text-[#0E1B16]">Instagram DMs</h3>
                <span aria-hidden="true" className="text-[#B7C6BE]">
                  ·
                </span>
                <HealthBadge health={channelsStatus?.instagram.health} />
              </div>
              <p className="mt-1 text-sm text-[#4B5B54]">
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
                <p className="mt-1 text-xs text-[#5A6C63]">
                  {channelsStatus.instagram.health.detail}
                </p>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => openModal("instagram")}
              className="min-h-[42px] rounded-lg border border-[#C6D5CD] bg-white px-4 text-sm font-semibold text-[#0E1B16] hover:bg-[#F4F7F5] whitespace-nowrap"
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
                <h3 className="text-base font-semibold text-[#0E1B16]">Facebook Page</h3>
                <span aria-hidden="true" className="text-[#B7C6BE]">
                  ·
                </span>
                <HealthBadge health={channelsStatus?.facebook.health} />
              </div>
              <p className="mt-1 text-sm text-[#4B5B54]">
                {channelsStatus?.facebook.connected
                  ? `${channelsStatus.facebook.pageName || channelsStatus.facebook.pageId}`
                  : "Reply to Messenger questions sent from your Facebook business page."}
              </p>
              {channelsStatus?.facebook.health?.detail && channelsStatus.facebook.connected && (
                <p className="mt-1 text-xs text-[#5A6C63]">
                  {channelsStatus.facebook.health.detail}
                </p>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => openModal("facebook")}
              className="min-h-[42px] rounded-lg border border-[#C6D5CD] bg-white px-4 text-sm font-semibold text-[#0E1B16] hover:bg-[#F4F7F5] whitespace-nowrap"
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

        {/* Storefront */}
        <div className="p-5 sm:p-6 flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
          <div className="flex items-start gap-3.5 min-w-0">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#F2F6F4] text-[#08392C]">
              <ExternalLink size={20} aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                <h3 className="text-base font-semibold text-[#0E1B16]">Website Storefront</h3>
                <span aria-hidden="true" className="text-[#B7C6BE]">
                  ·
                </span>
                <span
                  className={`text-xs font-semibold ${
                    channelsStatus?.websiteChat.connected ? "text-[#0B6048]" : "text-[#5A6C63]"
                  }`}
                >
                  {channelsStatus?.websiteChat.connected ? "Live" : "Unpublished"}
                </span>
              </div>
              <p className="mt-1 text-sm text-[#4B5B54]">
                {channelsStatus?.websiteChat.connected
                  ? `Receiving orders and inquiry forms at ${channelsStatus.websiteChat.shopPath}`
                  : "Publish your storefront in Storefront Setup to accept online orders."}
              </p>
            </div>
          </div>

          <Link
            to="/website"
            className="inline-flex min-h-[42px] items-center justify-center rounded-lg border border-[#C6D5CD] bg-white px-4 text-sm font-semibold text-[#0E1B16] hover:bg-[#F4F7F5] whitespace-nowrap shrink-0"
          >
            Open Storefront Setup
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
            className="max-h-[90vh] w-full max-w-[520px] overflow-y-auto rounded-2xl border border-[#DCE6E0] bg-white p-6 shadow-xl"
          >
            <div className="flex items-start justify-between gap-4">
              <div>
                <h3 className="text-xl font-bold text-[#0E1B16]">
                  Connect {channelLabel(modalChannel)}
                </h3>
                <p className="mt-1 text-sm text-[#4B5B54]">
                  No technical codes needed — connect in one click or enter your public business
                  contact below.
                </p>
              </div>
              <button
                type="button"
                aria-label="Close modal"
                onClick={() => setModalChannel(null)}
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[#DCE6E0] text-[#4B5B54] hover:bg-[#F4F7F5]"
              >
                <X size={18} />
              </button>
            </div>

            {/* Step 1: Enterprise 1-Click Meta OAuth */}
            <div className="mt-5 rounded-xl border border-[#CFE2D8] bg-[#F4FAF7] p-4">
              <div className="flex items-start gap-3">
                <ShieldCheck size={18} className="mt-0.5 shrink-0 text-[#0B7A5A]" />
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-semibold text-[#08392C]">
                    Recommended: Continue with Meta (Automatic)
                  </p>
                  <p className="mt-1 text-xs leading-relaxed text-[#3B5248]">
                    Sign in with your Facebook/Meta business account to automatically link your
                    number, Instagram handle, and two-way Inbox message sync.
                  </p>
                  <button
                    type="button"
                    onClick={() => void handleOneClickMeta(modalChannel)}
                    disabled={oauthBusy !== null}
                    className="mt-3 inline-flex min-h-[42px] items-center justify-center gap-2 rounded-lg bg-[#0B7A5A] px-4 text-sm font-semibold text-white hover:bg-[#08614A] disabled:opacity-60"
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
              <p className="text-xs font-semibold uppercase tracking-wider text-[#5A6C63]">
                Or Quick Connect with your business handle / number
              </p>

              {modalChannel === "whatsapp" && (
                <div>
                  <label
                    htmlFor="easy-wa-phone"
                    className="block text-sm font-semibold text-[#0E1B16]"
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
                    className="mt-1.5 w-full min-h-[46px] rounded-lg border border-[#9DB0A6] px-3.5 text-base text-[#0E1B16] focus:border-[#0B7A5A] focus:outline-none focus:ring-2 focus:ring-[#0B7A5A]/25"
                  />
                  <p className="mt-1.5 text-xs text-[#5A6C63]">
                    Customers can chat with you, confirm orders, and receive Paystack payment links
                    under this number right away.
                  </p>
                </div>
              )}

              {modalChannel === "instagram" && (
                <div>
                  <label
                    htmlFor="easy-ig-handle"
                    className="block text-sm font-semibold text-[#0E1B16]"
                  >
                    Your Instagram Handle
                  </label>
                  <input
                    id="easy-ig-handle"
                    type="text"
                    placeholder="e.g. @adanna.lagos"
                    value={igHandle}
                    onChange={(e) => setIgHandle(e.target.value)}
                    className="mt-1.5 w-full min-h-[46px] rounded-lg border border-[#9DB0A6] px-3.5 text-base text-[#0E1B16] focus:border-[#0B7A5A] focus:outline-none focus:ring-2 focus:ring-[#0B7A5A]/25"
                  />
                </div>
              )}

              {modalChannel === "facebook" && (
                <div>
                  <label
                    htmlFor="easy-fb-name"
                    className="block text-sm font-semibold text-[#0E1B16]"
                  >
                    Your Facebook Page Name
                  </label>
                  <input
                    id="easy-fb-name"
                    type="text"
                    placeholder="e.g. Adanna Fashion Lagos"
                    value={fbPageName}
                    onChange={(e) => setFbPageName(e.target.value)}
                    className="mt-1.5 w-full min-h-[46px] rounded-lg border border-[#9DB0A6] px-3.5 text-base text-[#0E1B16] focus:border-[#0B7A5A] focus:outline-none focus:ring-2 focus:ring-[#0B7A5A]/25"
                  />
                </div>
              )}

              {/* Optional Collapsible Advanced Developer Section */}
              <div className="border-t border-[#E5ECE8] pt-3">
                <button
                  type="button"
                  onClick={() => setShowAdvanced((v) => !v)}
                  className="flex w-full items-center justify-between py-1.5 text-left text-xs font-semibold text-[#4B5B54] hover:text-[#0E1B16]"
                >
                  <span>Advanced: Manual Meta Developer API credentials (optional)</span>
                  {showAdvanced ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                </button>

                {showAdvanced && (
                  <div className="mt-3 space-y-3 rounded-xl border border-[#DCE6E0] bg-[#F8FAF9] p-3.5">
                    <div>
                      <span className="block text-xs font-semibold text-[#33423B]">
                        Dedicated business webhook URL
                      </span>
                      <div className="mt-1 flex items-center gap-2">
                        <code className="flex-1 truncate rounded bg-white px-2.5 py-1.5 font-mono text-[11px] text-[#0E1B16] border border-[#DCE6E0]">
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
                          className="inline-flex min-h-[34px] items-center gap-1 rounded-lg border border-[#C6D5CD] bg-white px-2.5 text-xs font-semibold text-[#0E1B16]"
                        >
                          <Copy size={13} />
                          <span>Copy</span>
                        </button>
                      </div>
                    </div>

                    {modalChannel === "whatsapp" && (
                      <>
                        <div>
                          <label className="block text-xs font-semibold text-[#33423B]">
                            Meta Phone Number ID
                          </label>
                          <input
                            type="text"
                            placeholder="Optional"
                            value={waPhoneNumberId}
                            onChange={(e) => setWaPhoneNumberId(e.target.value)}
                            className="mt-1 w-full min-h-[40px] rounded-lg border border-[#B7C6BE] bg-white px-3 font-mono text-xs"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-semibold text-[#33423B]">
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
                            className="mt-1 w-full min-h-[40px] rounded-lg border border-[#B7C6BE] bg-white px-3 text-xs"
                          />
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                          <div>
                            <label className="block text-xs font-semibold text-[#33423B]">
                              Custom Verify Token
                            </label>
                            <input
                              type="text"
                              placeholder="Optional"
                              value={waVerifyToken}
                              onChange={(e) => setWaVerifyToken(e.target.value)}
                              className="mt-1 w-full min-h-[40px] rounded-lg border border-[#B7C6BE] bg-white px-3 text-xs"
                            />
                          </div>
                          <div>
                            <label className="block text-xs font-semibold text-[#33423B]">
                              Custom Meta App Secret
                            </label>
                            <input
                              type="password"
                              placeholder="Optional"
                              value={waAppSecret}
                              onChange={(e) => setWaAppSecret(e.target.value)}
                              className="mt-1 w-full min-h-[40px] rounded-lg border border-[#B7C6BE] bg-white px-3 text-xs"
                            />
                          </div>
                        </div>
                      </>
                    )}

                    {modalChannel === "instagram" && (
                      <>
                        <div>
                          <label className="block text-xs font-semibold text-[#33423B]">
                            Instagram Account ID
                          </label>
                          <input
                            type="text"
                            placeholder="Optional"
                            value={igAccountId}
                            onChange={(e) => setIgAccountId(e.target.value)}
                            className="mt-1 w-full min-h-[40px] rounded-lg border border-[#B7C6BE] bg-white px-3 font-mono text-xs"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-semibold text-[#33423B]">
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
                            className="mt-1 w-full min-h-[40px] rounded-lg border border-[#B7C6BE] bg-white px-3 text-xs"
                          />
                        </div>
                      </>
                    )}

                    {modalChannel === "facebook" && (
                      <>
                        <div>
                          <label className="block text-xs font-semibold text-[#33423B]">
                            Facebook Page ID
                          </label>
                          <input
                            type="text"
                            placeholder="Optional"
                            value={fbPageId}
                            onChange={(e) => setFbPageId(e.target.value)}
                            className="mt-1 w-full min-h-[40px] rounded-lg border border-[#B7C6BE] bg-white px-3 font-mono text-xs"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-semibold text-[#33423B]">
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
                            className="mt-1 w-full min-h-[40px] rounded-lg border border-[#B7C6BE] bg-white px-3 text-xs"
                          />
                        </div>
                      </>
                    )}
                  </div>
                )}
              </div>
            </div>

            <div className="mt-6 flex flex-wrap justify-end gap-2.5 border-t border-[#EEF3F0] pt-4">
              <button
                type="button"
                onClick={() => setModalChannel(null)}
                className="min-h-[42px] rounded-lg border border-[#C6D5CD] bg-white px-4 text-sm font-semibold text-[#0E1B16] hover:bg-[#F4F7F5]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleSaveConnection()}
                className="min-h-[42px] rounded-lg bg-[#0B7A5A] px-5 text-sm font-semibold text-white hover:bg-[#08614A] disabled:opacity-60"
              >
                {saving ? "Saving…" : `Save ${channelLabel(modalChannel)}`}
              </button>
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
            className="w-full max-w-[420px] rounded-2xl border border-[#DCE6E0] bg-white p-6 shadow-xl"
          >
            <h3 className="text-lg font-bold text-[#0E1B16]">
              Disconnect {channelLabel(disconnectTarget)}?
            </h3>
            <p className="mt-2 text-sm text-[#4B5B54]">
              Existing conversations stay in your Inbox, while new automatic syncs for this channel
              stop until you reconnect.
            </p>
            <div className="mt-5 flex justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setDisconnectTarget(null)}
                className="min-h-[40px] rounded-lg border border-[#C6D5CD] bg-white px-4 text-sm font-semibold text-[#0E1B16]"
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
