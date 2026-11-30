import {
  isSafeHttpOrLocalUrl,
  type ChannelHealthStatus,
  type TikTokCreatorPublishInfo,
  type TikTokCreatorStats,
  type TikTokPersonalVideo,
} from "../lib/storefront-types";
import type { TenantTikTokChannel } from "./storefront-store.server";

export const TIKTOK_PERSONAL_REDIRECT_URI = "https://selliboo.com.ng/api/oauth/tiktok/callback";
export const TIKTOK_PERSONAL_AUTH_URL = "https://www.tiktok.com/v2/auth/authorize/";

export const STANDARD_LOGIN_KIT_ALLOWED_SCOPES = new Set([
  "user.info.basic",
  "user.info.profile",
  "user.info.stats",
  "video.list",
  "video.publish",
  "video.upload",
]);

function readFirstEnv(names: string[]): string {
  for (const name of names) {
    const val = process.env[name]?.trim();
    if (val) return val;
  }
  return "";
}

function parseScopesList(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.map((v) => String(v).trim()).filter(Boolean);
  }
  if (typeof raw === "string") {
    return raw
      .split(/[,\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

function isSafeExternalHttpsUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:") return false;
    const host = u.hostname.toLowerCase();
    if (
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "::1" ||
      host === "169.254.169.254" ||
      host.startsWith("10.") ||
      host.startsWith("192.168.") ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export interface PersonalTikTokRuntimeConfig {
  clientKey: string;
  clientSecret: string;
  standardScopes: string;
}

export function getPersonalTikTokConfig(): PersonalTikTokRuntimeConfig {
  const clientKey = readFirstEnv(["TIKTOK_CLIENT_KEY", "TIKTOK_APP_ID", "TIKTOK_CLIENT_ID"]);
  const clientSecret = readFirstEnv(["TIKTOK_CLIENT_SECRET", "TIKTOK_APP_SECRET"]);
  const rawStandardScopes = process.env["TIKTOK_SCOPES"]?.trim() || "user.info.basic";

  const filteredStandard = rawStandardScopes
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s && STANDARD_LOGIN_KIT_ALLOWED_SCOPES.has(s));

  return {
    clientKey,
    clientSecret,
    standardScopes: filteredStandard.length > 0 ? filteredStandard.join(",") : "user.info.basic",
  };
}

export function isPersonalTikTokConfigured(): boolean {
  const cfg = getPersonalTikTokConfig();
  return Boolean(cfg.clientKey && cfg.clientSecret);
}

export function assertRegisteredPersonalTikTokRedirectUri(
  outgoingAuthorizeUrl: string,
  expectedRedirectUri: string = TIKTOK_PERSONAL_REDIRECT_URI,
): { ok: true; redirectUri: string } | { ok: false; error: string } {
  if (expectedRedirectUri !== TIKTOK_PERSONAL_REDIRECT_URI) {
    return {
      ok: false,
      error: `TikTok redirect_uri must match the registered production callback URL (${TIKTOK_PERSONAL_REDIRECT_URI}).`,
    };
  }
  try {
    const parsed = new URL(outgoingAuthorizeUrl);
    const actualRedirectUri = parsed.searchParams.get("redirect_uri") ?? "";
    if (actualRedirectUri !== TIKTOK_PERSONAL_REDIRECT_URI) {
      return {
        ok: false,
        error: `Outgoing TikTok OAuth redirect_uri (${actualRedirectUri || "missing"}) does not match registered URI (${TIKTOK_PERSONAL_REDIRECT_URI}).`,
      };
    }
    return { ok: true, redirectUri: actualRedirectUri };
  } catch {
    return {
      ok: false,
      error: "Outgoing TikTok authorization URL is invalid.",
    };
  }
}

export function formatPersonalTikTokError(errCode: string, errDesc?: string): string {
  const code = errCode.trim().toLowerCase();
  const desc = (errDesc || "").trim();

  if (code === "access_denied" || code === "user_cancelled") {
    return "TikTok authorization was cancelled before approval.";
  }
  if (code.includes("redirect_uri") || desc.toLowerCase().includes("redirect_uri")) {
    return "TikTok redirect URI mismatch. Confirm this app's /api/oauth/tiktok/callback URL is registered in your TikTok Developer Portal.";
  }
  if (code.includes("scope") || desc.toLowerCase().includes("scope")) {
    return "TikTok rejected a requested Login Kit scope. Confirm the requested scopes in TIKTOK_SCOPES are enabled for your Login Kit app.";
  }
  if (desc.toLowerCase().includes("sandbox") || desc.toLowerCase().includes("target user")) {
    return "This TikTok app is still in Sandbox mode or only allows approved tester accounts. Promote the app to Live or add this TikTok user as a Sandbox Target User.";
  }
  if (desc) return desc;
  if (errCode) return `TikTok Login Kit authorization failed (${errCode}).`;
  return "TikTok did not confirm the connection. Please try again.";
}

export function resolvePersonalTikTokAuthorizeUrl(params: {
  redirectUri?: string;
  state: string;
  forcePrompt?: boolean;
}): {
  configured: boolean;
  accountType: "standard";
  apiMode: "open_v2";
  redirectUri: string;
  url?: string;
  error?: string;
} {
  const cfg = getPersonalTikTokConfig();
  const redirectUri = params.redirectUri ?? TIKTOK_PERSONAL_REDIRECT_URI;

  if (redirectUri !== TIKTOK_PERSONAL_REDIRECT_URI) {
    return {
      configured: false,
      accountType: "standard",
      apiMode: "open_v2",
      redirectUri,
      error: `TikTok redirect_uri validation failed: expected ${TIKTOK_PERSONAL_REDIRECT_URI}.`,
    };
  }

  if (!cfg.clientKey || !cfg.clientSecret) {
    return {
      configured: false,
      accountType: "standard",
      apiMode: "open_v2",
      redirectUri,
      error:
        "TikTok Login Kit is waiting on TIKTOK_CLIENT_KEY and TIKTOK_CLIENT_SECRET in server Secrets.",
    };
  }

  const authUrl = new URL(TIKTOK_PERSONAL_AUTH_URL);
  authUrl.searchParams.set("client_key", cfg.clientKey);
  authUrl.searchParams.set("redirect_uri", redirectUri);
  authUrl.searchParams.set("state", params.state);
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("scope", cfg.standardScopes);
  if (params.forcePrompt) {
    authUrl.searchParams.set("disable_auto_auth", "1");
  }

  const outgoing = authUrl.toString();
  const verified = assertRegisteredPersonalTikTokRedirectUri(outgoing, redirectUri);
  if (!verified.ok) {
    return {
      configured: false,
      accountType: "standard",
      apiMode: "open_v2",
      redirectUri,
      error: verified.error,
    };
  }

  return {
    configured: true,
    accountType: "standard",
    apiMode: "open_v2",
    redirectUri,
    url: outgoing,
  };
}

export async function exchangePersonalTikTokCode(params: {
  code: string;
  redirectUri?: string;
}): Promise<
  | {
      ok: true;
      apiMode: "open_v2";
      accessToken: string;
      refreshToken?: string;
      openId: string;
      expiresInSec: number;
      refreshExpiresInSec?: number;
      scopes: string[];
    }
  | { ok: false; message: string }
> {
  const cfg = getPersonalTikTokConfig();
  const redirectUri = params.redirectUri ?? TIKTOK_PERSONAL_REDIRECT_URI;

  if (redirectUri !== TIKTOK_PERSONAL_REDIRECT_URI) {
    return {
      ok: false,
      message: `TikTok redirect URI mismatch during token exchange. Expected ${TIKTOK_PERSONAL_REDIRECT_URI}.`,
    };
  }

  if (!cfg.clientKey || !cfg.clientSecret) {
    return { ok: false, message: "TikTok Login Kit credentials are not configured." };
  }

  try {
    const res = await fetch("https://open.tiktokapis.com/v2/oauth/token/", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_key: cfg.clientKey,
        client_secret: cfg.clientSecret,
        code: params.code,
        grant_type: "authorization_code",
        redirect_uri: redirectUri,
      }).toString(),
    });

    const json = (await res.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      refresh_expires_in?: number;
      open_id?: string;
      scope?: string;
      error?: string;
      error_description?: string;
    };

    if (!res.ok || !json.access_token || !json.open_id) {
      return {
        ok: false,
        message: formatPersonalTikTokError(json.error || "", json.error_description),
      };
    }

    return {
      ok: true,
      apiMode: "open_v2",
      accessToken: json.access_token,
      ...(json.refresh_token ? { refreshToken: json.refresh_token } : {}),
      openId: json.open_id,
      expiresInSec: typeof json.expires_in === "number" ? json.expires_in : 86400,
      ...(typeof json.refresh_expires_in === "number"
        ? { refreshExpiresInSec: json.refresh_expires_in }
        : {}),
      scopes: parseScopesList(json.scope),
    };
  } catch {
    return {
      ok: false,
      message: "Could not reach TikTok Login Kit token endpoint.",
    };
  }
}

export async function refreshPersonalTikTokToken(channel: TenantTikTokChannel): Promise<{
  refreshed: boolean;
  accessToken?: string;
  refreshToken?: string;
  tokenExpiresAt?: string;
  refreshExpiresAt?: string;
  scopes?: string[];
  error?: string;
}> {
  if (!channel.refreshToken) {
    return {
      refreshed: false,
      error:
        "No TikTok Login Kit refresh token saved. Please reconnect your Personal / Creator account.",
    };
  }

  const cfg = getPersonalTikTokConfig();
  if (!cfg.clientKey || !cfg.clientSecret) {
    return {
      refreshed: false,
      error: "TikTok Login Kit credentials are not configured on the server.",
    };
  }

  try {
    const res = await fetch("https://open.tiktokapis.com/v2/oauth/token/", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_key: cfg.clientKey,
        client_secret: cfg.clientSecret,
        grant_type: "refresh_token",
        refresh_token: channel.refreshToken,
      }).toString(),
    });
    const json = (await res.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      refresh_expires_in?: number;
      scope?: string;
      error_description?: string;
    };
    if (!res.ok || !json.access_token) {
      return {
        refreshed: false,
        error:
          json.error_description ||
          "TikTok Login Kit refresh token expired. Click Reconnect to sign in again.",
      };
    }

    const out: {
      refreshed: boolean;
      accessToken: string;
      tokenExpiresAt: string;
      refreshToken?: string;
      refreshExpiresAt?: string;
      scopes?: string[];
    } = {
      refreshed: true,
      accessToken: json.access_token,
      tokenExpiresAt: new Date(Date.now() + (json.expires_in ?? 86400) * 1000).toISOString(),
    };
    if (json.refresh_token || channel.refreshToken) {
      out.refreshToken = json.refresh_token || channel.refreshToken;
    }
    if (typeof json.refresh_expires_in === "number") {
      out.refreshExpiresAt = new Date(Date.now() + json.refresh_expires_in * 1000).toISOString();
    }
    const scopes = parseScopesList(json.scope);
    if (scopes.length > 0) {
      out.scopes = scopes;
    }
    return out;
  } catch {
    return {
      refreshed: false,
      error: "Could not reach TikTok Login Kit to refresh your session.",
    };
  }
}

export async function ensureFreshPersonalTikTokChannel(
  channel: TenantTikTokChannel,
  forceRefresh = false,
): Promise<{
  channel: TenantTikTokChannel;
  didMutate: boolean;
  refreshError?: string;
}> {
  if (!channel.connected || !channel.accessToken) {
    return { channel, didMutate: false };
  }

  const expiresMs = channel.tokenExpiresAt ? Date.parse(channel.tokenExpiresAt) : NaN;
  const needsRefresh =
    forceRefresh || (Number.isFinite(expiresMs) && Date.now() >= expiresMs - 5 * 60_000);
  if (!needsRefresh) {
    return { channel, didMutate: false };
  }

  const refreshed = await refreshPersonalTikTokToken(channel);
  if (!refreshed.refreshed || !refreshed.accessToken) {
    return {
      channel,
      didMutate: false,
      ...(refreshed.error ? { refreshError: refreshed.error } : {}),
    };
  }

  const updated: TenantTikTokChannel = {
    ...channel,
    accessToken: refreshed.accessToken,
    ...(refreshed.refreshToken ? { refreshToken: refreshed.refreshToken } : {}),
    ...(refreshed.tokenExpiresAt ? { tokenExpiresAt: refreshed.tokenExpiresAt } : {}),
    ...(refreshed.refreshExpiresAt ? { refreshExpiresAt: refreshed.refreshExpiresAt } : {}),
    ...(refreshed.scopes && refreshed.scopes.length > 0 ? { scopes: refreshed.scopes } : {}),
    updatedAt: new Date().toISOString(),
  };

  return { channel: updated, didMutate: true };
}

export async function revokePersonalTikTokToken(channel?: TenantTikTokChannel | null): Promise<{
  revoked: boolean;
  reason?: string;
}> {
  if (!channel?.accessToken) {
    return { revoked: false, reason: "No access token stored." };
  }
  const cfg = getPersonalTikTokConfig();
  if (!cfg.clientKey || !cfg.clientSecret) {
    return { revoked: false, reason: "Login Kit credentials missing." };
  }

  try {
    const res = await fetch("https://open.tiktokapis.com/v2/oauth/revoke/", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_key: cfg.clientKey,
        client_secret: cfg.clientSecret,
        token: channel.accessToken,
      }).toString(),
    });
    if (res.ok) {
      return { revoked: true };
    }
    const json = (await res.json().catch(() => ({}))) as { error_description?: string };
    return {
      revoked: false,
      reason: json.error_description || "TikTok token was already revoked or expired.",
    };
  } catch {
    return { revoked: false, reason: "Could not reach TikTok revoke endpoint." };
  }
}

export interface PersonalTikTokUserInfoResult {
  ok: boolean;
  displayName: string;
  username: string;
  unionId?: string;
  avatarUrl?: string;
  bioDescription?: string;
  profileDeepLink?: string;
  isVerified?: boolean;
  stats?: TikTokCreatorStats;
  errorMessage?: string;
}

export async function fetchPersonalTikTokUserInfo(params: {
  accessToken: string;
  scopes: string[];
}): Promise<PersonalTikTokUserInfoResult> {
  // Exact field-to-scope mapping per official TikTok Login Kit / Display API v2 docs
  const fields = ["open_id", "union_id", "avatar_url", "display_name"];
  if (params.scopes.includes("user.info.profile")) {
    fields.push("username", "bio_description", "profile_deep_link", "is_verified");
  }
  if (params.scopes.includes("user.info.stats")) {
    fields.push("follower_count", "following_count", "likes_count", "video_count");
  }

  try {
    const res = await fetch(
      `https://open.tiktokapis.com/v2/user/info/?fields=${encodeURIComponent(fields.join(","))}`,
      {
        headers: { Authorization: `Bearer ${params.accessToken}` },
      },
    );
    const json = (await res.json()) as {
      data?: {
        user?: {
          open_id?: string;
          union_id?: string;
          avatar_url?: string;
          display_name?: string;
          username?: string;
          bio_description?: string;
          profile_deep_link?: string;
          is_verified?: boolean;
          follower_count?: number;
          following_count?: number;
          likes_count?: number;
          video_count?: number;
        };
      };
      error?: { code?: string; message?: string };
    };

    if (!res.ok || (json.error?.code && json.error.code !== "ok")) {
      return {
        ok: false,
        displayName: "",
        username: "",
        errorMessage: json.error?.message || "TikTok Login Kit token could not be verified.",
      };
    }

    const user = json.data?.user;
    const username = user?.username?.trim().replace(/^@/, "") || "";
    const displayName = user?.display_name?.trim() || (username ? `@${username}` : "");
    const avatarUrl =
      user?.avatar_url && isSafeHttpOrLocalUrl(user.avatar_url)
        ? user.avatar_url.trim()
        : undefined;
    const profileDeepLink =
      user?.profile_deep_link && isSafeHttpOrLocalUrl(user.profile_deep_link)
        ? user.profile_deep_link.trim()
        : undefined;
    const bioDescription =
      typeof user?.bio_description === "string" ? user.bio_description.trim() : undefined;
    const unionId = user?.union_id?.trim() || undefined;
    const isVerified = typeof user?.is_verified === "boolean" ? user.is_verified : undefined;

    const stats: TikTokCreatorStats | undefined =
      typeof user?.follower_count === "number" ||
      typeof user?.following_count === "number" ||
      typeof user?.likes_count === "number" ||
      typeof user?.video_count === "number"
        ? {
            ...(typeof user.follower_count === "number"
              ? { followerCount: Math.max(0, Math.round(user.follower_count)) }
              : {}),
            ...(typeof user.following_count === "number"
              ? { followingCount: Math.max(0, Math.round(user.following_count)) }
              : {}),
            ...(typeof user.likes_count === "number"
              ? { likesCount: Math.max(0, Math.round(user.likes_count)) }
              : {}),
            ...(typeof user.video_count === "number"
              ? { videoCount: Math.max(0, Math.round(user.video_count)) }
              : {}),
          }
        : undefined;

    return {
      ok: true,
      displayName,
      username,
      ...(unionId ? { unionId } : {}),
      ...(avatarUrl ? { avatarUrl } : {}),
      ...(bioDescription !== undefined ? { bioDescription } : {}),
      ...(profileDeepLink ? { profileDeepLink } : {}),
      ...(isVerified !== undefined ? { isVerified } : {}),
      ...(stats ? { stats } : {}),
    };
  } catch {
    return {
      ok: false,
      displayName: "",
      username: "",
      errorMessage: "Could not reach TikTok Open API.",
    };
  }
}

export async function checkPersonalTikTokHealth(channel: TenantTikTokChannel): Promise<{
  health: ChannelHealthStatus;
  updatedChannel: TenantTikTokChannel;
}> {
  const now = new Date().toISOString();
  if (channel.connected && channel.connectionMode === "easy" && !channel.accessToken) {
    const label = channel.username ? `@${channel.username}` : channel.displayName || "TikTok";
    return {
      health: {
        status: "warning",
        detail: `Handle linked (${label}) · Connect TikTok Login Kit to manage profile & videos`,
        checkedAt: now,
      },
      updatedChannel: channel,
    };
  }

  if (!channel.connected || !channel.accessToken) {
    return {
      health: {
        status: "error",
        detail: "Personal TikTok access token missing — click Reconnect.",
        checkedAt: now,
      },
      updatedChannel: channel,
    };
  }

  const { channel: freshChannel, refreshError } = await ensureFreshPersonalTikTokChannel(channel);
  if (
    refreshError &&
    (!freshChannel.accessToken || Date.parse(freshChannel.tokenExpiresAt || "") <= Date.now())
  ) {
    const health: ChannelHealthStatus = {
      status: "error",
      detail: refreshError,
      checkedAt: now,
    };
    return {
      health,
      updatedChannel: { ...freshChannel, lastHealthCheck: health },
    };
  }

  const profile = await fetchPersonalTikTokUserInfo({
    accessToken: freshChannel.accessToken!,
    scopes: freshChannel.scopes ?? ["user.info.basic"],
  });

  if (!profile.ok) {
    const health: ChannelHealthStatus = {
      status: "error",
      detail: profile.errorMessage || "Personal TikTok session needs reconnection.",
      checkedAt: now,
    };
    return {
      health,
      updatedChannel: { ...freshChannel, lastHealthCheck: health },
    };
  }

  const resolvedName = profile.displayName || freshChannel.displayName || "TikTok Creator";
  const health: ChannelHealthStatus = {
    status: "healthy",
    detail: `TikTok Login Kit verified (${resolvedName})`,
    checkedAt: now,
  };

  return {
    health,
    updatedChannel: {
      ...freshChannel,
      accountType: "standard",
      apiMode: "open_v2",
      displayName: resolvedName,
      ...(profile.username ? { username: profile.username } : {}),
      ...(profile.unionId ? { unionId: profile.unionId } : {}),
      ...(profile.avatarUrl ? { avatarUrl: profile.avatarUrl } : {}),
      ...(profile.bioDescription !== undefined ? { bioDescription: profile.bioDescription } : {}),
      ...(profile.profileDeepLink ? { profileDeepLink: profile.profileDeepLink } : {}),
      ...(profile.isVerified !== undefined ? { isVerified: profile.isVerified } : {}),
      ...(profile.stats ? { stats: profile.stats } : {}),
      lastHealthCheck: health,
    },
  };
}

export async function fetchPersonalTikTokVideos(params: {
  channel: TenantTikTokChannel;
  cursor?: number;
  maxCount?: number;
}): Promise<{
  ok: boolean;
  videos: TikTokPersonalVideo[];
  hasMore: boolean;
  cursor?: number;
  notice?: string;
  updatedChannel?: TenantTikTokChannel;
}> {
  if (!params.channel.connected || !params.channel.accessToken) {
    return {
      ok: false,
      videos: [],
      hasMore: false,
      notice: "Connect your Personal / Creator TikTok account via Login Kit first.",
    };
  }

  const {
    channel: freshChannel,
    didMutate,
    refreshError,
  } = await ensureFreshPersonalTikTokChannel(params.channel);
  if (refreshError && !freshChannel.accessToken) {
    return {
      ok: false,
      videos: [],
      hasMore: false,
      notice: refreshError,
      ...(didMutate ? { updatedChannel: freshChannel } : {}),
    };
  }

  const scopes = freshChannel.scopes ?? [];
  if (!scopes.includes("video.list")) {
    return {
      ok: false,
      videos: [],
      hasMore: false,
      notice:
        "Video list requires the Display API `video.list` scope in TIKTOK_SCOPES and user authorization.",
      ...(didMutate ? { updatedChannel: freshChannel } : {}),
    };
  }

  const fields = [
    "id",
    "title",
    "video_description",
    "cover_image_url",
    "share_url",
    "embed_link",
    "duration",
    "create_time",
    "view_count",
    "like_count",
    "comment_count",
    "share_count",
  ].join(",");

  const maxCount = Math.min(20, Math.max(1, params.maxCount ?? 12));
  const body: { max_count: number; cursor?: number } = { max_count: maxCount };
  if (typeof params.cursor === "number" && Number.isFinite(params.cursor) && params.cursor > 0) {
    body.cursor = params.cursor;
  }

  try {
    const res = await fetch(
      `https://open.tiktokapis.com/v2/video/list/?fields=${encodeURIComponent(fields)}`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${freshChannel.accessToken!}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      },
    );
    const json = (await res.json()) as {
      data?: {
        videos?: Array<{
          id?: string;
          title?: string;
          video_description?: string;
          cover_image_url?: string;
          share_url?: string;
          embed_link?: string;
          duration?: number;
          create_time?: number;
          view_count?: number;
          like_count?: number;
          comment_count?: number;
          share_count?: number;
        }>;
        has_more?: boolean;
        cursor?: number;
      };
      error?: { code?: string; message?: string };
    };

    if (!res.ok || (json.error?.code && json.error.code !== "ok")) {
      return {
        ok: false,
        videos: [],
        hasMore: false,
        notice:
          json.error?.message || "Could not load videos from TikTok Display API (/v2/video/list/).",
        ...(didMutate ? { updatedChannel: freshChannel } : {}),
      };
    }

    const videos: TikTokPersonalVideo[] = [];
    for (const v of json.data?.videos ?? []) {
      const id = typeof v.id === "string" ? v.id.trim() : "";
      if (!id) continue;
      const coverImageUrl =
        v.cover_image_url && isSafeHttpOrLocalUrl(v.cover_image_url)
          ? v.cover_image_url.trim()
          : undefined;
      const shareUrl =
        v.share_url && isSafeHttpOrLocalUrl(v.share_url) ? v.share_url.trim() : undefined;
      const embedLink =
        v.embed_link && isSafeHttpOrLocalUrl(v.embed_link) ? v.embed_link.trim() : undefined;

      videos.push({
        id,
        title: (v.title || "").trim(),
        videoDescription: (v.video_description || "").trim(),
        ...(coverImageUrl ? { coverImageUrl } : {}),
        ...(shareUrl ? { shareUrl } : {}),
        ...(embedLink ? { embedLink } : {}),
        ...(typeof v.duration === "number" ? { duration: Math.max(0, v.duration) } : {}),
        ...(typeof v.create_time === "number" ? { createTime: v.create_time } : {}),
        ...(typeof v.view_count === "number" ? { viewCount: Math.max(0, v.view_count) } : {}),
        ...(typeof v.like_count === "number" ? { likeCount: Math.max(0, v.like_count) } : {}),
        ...(typeof v.comment_count === "number"
          ? { commentCount: Math.max(0, v.comment_count) }
          : {}),
        ...(typeof v.share_count === "number" ? { shareCount: Math.max(0, v.share_count) } : {}),
      });
    }

    return {
      ok: true,
      videos,
      hasMore: Boolean(json.data?.has_more),
      ...(typeof json.data?.cursor === "number" ? { cursor: json.data.cursor } : {}),
      ...(didMutate ? { updatedChannel: freshChannel } : {}),
    };
  } catch {
    return {
      ok: false,
      videos: [],
      hasMore: false,
      notice: "Could not reach TikTok Display API to list creator videos.",
      ...(didMutate ? { updatedChannel: freshChannel } : {}),
    };
  }
}

export async function queryPersonalTikTokCreatorInfo(channel: TenantTikTokChannel): Promise<{
  ok: boolean;
  creatorInfo?: TikTokCreatorPublishInfo;
  notice?: string;
  updatedChannel?: TenantTikTokChannel;
}> {
  if (!channel.connected || !channel.accessToken) {
    return { ok: false, notice: "Connect your Personal / Creator TikTok account first." };
  }
  const scopes = channel.scopes ?? [];
  if (!scopes.includes("video.publish") && !scopes.includes("video.upload")) {
    return {
      ok: false,
      notice:
        "Posting controls require `video.publish` or `video.upload` scope approval in TIKTOK_SCOPES.",
    };
  }

  const {
    channel: freshChannel,
    didMutate,
    refreshError,
  } = await ensureFreshPersonalTikTokChannel(channel);
  if (refreshError && !freshChannel.accessToken) {
    return {
      ok: false,
      notice: refreshError,
      ...(didMutate ? { updatedChannel: freshChannel } : {}),
    };
  }

  try {
    const res = await fetch("https://open.tiktokapis.com/v2/post/publish/creator_info/query/", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${freshChannel.accessToken!}`,
        "content-type": "application/json; charset=UTF-8",
      },
    });
    const json = (await res.json()) as {
      data?: {
        creator_avatar_url?: string;
        creator_username?: string;
        creator_nickname?: string;
        privacy_level_options?: string[];
        stitch_disabled?: boolean;
        comment_disabled?: boolean;
        duet_disabled?: boolean;
        max_video_post_duration_sec?: number;
      };
      error?: { code?: string; message?: string };
    };

    if (!res.ok || (json.error?.code && json.error.code !== "ok") || !json.data) {
      return {
        ok: false,
        notice:
          json.error?.message ||
          "Could not load creator posting constraints from TikTok Content Posting API.",
        ...(didMutate ? { updatedChannel: freshChannel } : {}),
      };
    }

    const d = json.data;
    const creatorInfo: TikTokCreatorPublishInfo = {
      ...(d.creator_avatar_url && isSafeHttpOrLocalUrl(d.creator_avatar_url)
        ? { creatorAvatarUrl: d.creator_avatar_url.trim() }
        : {}),
      ...(d.creator_username ? { creatorUsername: d.creator_username.trim() } : {}),
      ...(d.creator_nickname ? { creatorNickname: d.creator_nickname.trim() } : {}),
      privacyLevelOptions: Array.isArray(d.privacy_level_options)
        ? d.privacy_level_options.map((p) => String(p).trim()).filter(Boolean)
        : ["SELF_ONLY"],
      ...(typeof d.stitch_disabled === "boolean" ? { stitchDisabled: d.stitch_disabled } : {}),
      ...(typeof d.comment_disabled === "boolean" ? { commentDisabled: d.comment_disabled } : {}),
      ...(typeof d.duet_disabled === "boolean" ? { duetDisabled: d.duet_disabled } : {}),
      ...(typeof d.max_video_post_duration_sec === "number"
        ? { maxVideoPostDurationSec: d.max_video_post_duration_sec }
        : {}),
    };

    return {
      ok: true,
      creatorInfo,
      ...(didMutate ? { updatedChannel: freshChannel } : {}),
    };
  } catch {
    return {
      ok: false,
      notice: "Could not reach TikTok Content Posting API.",
      ...(didMutate ? { updatedChannel: freshChannel } : {}),
    };
  }
}

export async function initPersonalTikTokVideoPost(params: {
  channel: TenantTikTokChannel;
  mode: "direct" | "inbox_draft";
  videoUrl: string;
  title?: string;
  privacyLevel?: string;
  disableComment?: boolean;
  disableDuet?: boolean;
  disableStitch?: boolean;
}): Promise<{
  ok: boolean;
  publishId?: string;
  message?: string;
  updatedChannel?: TenantTikTokChannel;
}> {
  if (!params.channel.connected || !params.channel.accessToken) {
    return { ok: false, message: "Connect your Personal / Creator TikTok account first." };
  }

  const scopes = params.channel.scopes ?? [];
  if (params.mode === "direct" && !scopes.includes("video.publish")) {
    return {
      ok: false,
      message: "Direct posting requires the `video.publish` scope on your Personal TikTok app.",
    };
  }
  if (params.mode === "inbox_draft" && !scopes.includes("video.upload")) {
    return {
      ok: false,
      message: "Draft uploads require the `video.upload` scope on your Personal TikTok app.",
    };
  }

  if (!isSafeExternalHttpsUrl(params.videoUrl.trim())) {
    return {
      ok: false,
      message: "Provide a valid public HTTPS video URL from a TikTok-verified domain.",
    };
  }

  const {
    channel: freshChannel,
    didMutate,
    refreshError,
  } = await ensureFreshPersonalTikTokChannel(params.channel);
  if (refreshError && !freshChannel.accessToken) {
    return {
      ok: false,
      message: refreshError,
      ...(didMutate ? { updatedChannel: freshChannel } : {}),
    };
  }

  const endpoint =
    params.mode === "direct"
      ? "https://open.tiktokapis.com/v2/post/publish/video/init/"
      : "https://open.tiktokapis.com/v2/post/publish/inbox/video/init/";

  const payload =
    params.mode === "direct"
      ? {
          post_info: {
            title: (params.title || "").trim().slice(0, 150),
            privacy_level: (params.privacyLevel || "SELF_ONLY").trim(),
            disable_comment: Boolean(params.disableComment),
            disable_duet: Boolean(params.disableDuet),
            disable_stitch: Boolean(params.disableStitch),
          },
          source_info: {
            source: "PULL_FROM_URL",
            video_url: params.videoUrl.trim(),
          },
        }
      : {
          source_info: {
            source: "PULL_FROM_URL",
            video_url: params.videoUrl.trim(),
          },
        };

  try {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${freshChannel.accessToken!}`,
        "content-type": "application/json; charset=UTF-8",
      },
      body: JSON.stringify(payload),
    });
    const json = (await res.json()) as {
      data?: { publish_id?: string };
      error?: { code?: string; message?: string };
    };

    if (!res.ok || (json.error?.code && json.error.code !== "ok") || !json.data?.publish_id) {
      return {
        ok: false,
        message:
          json.error?.message ||
          "TikTok rejected the video post request. Ensure the video URL domain is verified in your TikTok Developer Portal.",
        ...(didMutate ? { updatedChannel: freshChannel } : {}),
      };
    }

    return {
      ok: true,
      publishId: json.data.publish_id,
      ...(didMutate ? { updatedChannel: freshChannel } : {}),
    };
  } catch {
    return {
      ok: false,
      message: "Could not reach TikTok Content Posting API.",
      ...(didMutate ? { updatedChannel: freshChannel } : {}),
    };
  }
}

export async function fetchPersonalTikTokPublishStatus(params: {
  channel: TenantTikTokChannel;
  publishId: string;
}): Promise<{
  ok: boolean;
  status?: string;
  failReason?: string;
  publicPostIds?: string[];
  message?: string;
  updatedChannel?: TenantTikTokChannel;
}> {
  if (!params.channel.connected || !params.channel.accessToken) {
    return { ok: false, message: "Connect your Personal / Creator TikTok account first." };
  }

  const { channel: freshChannel, didMutate } = await ensureFreshPersonalTikTokChannel(
    params.channel,
  );
  try {
    const res = await fetch("https://open.tiktokapis.com/v2/post/publish/status/fetch/", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${freshChannel.accessToken!}`,
        "content-type": "application/json; charset=UTF-8",
      },
      body: JSON.stringify({ publish_id: params.publishId.trim() }),
    });
    const json = (await res.json()) as {
      data?: {
        status?: string;
        fail_reason?: string;
        publicaly_available_post_id?: Array<string | number>;
      };
      error?: { code?: string; message?: string };
    };

    if (!res.ok || (json.error?.code && json.error.code !== "ok") || !json.data) {
      return {
        ok: false,
        message: json.error?.message || "Could not check TikTok publish status.",
        ...(didMutate ? { updatedChannel: freshChannel } : {}),
      };
    }

    return {
      ok: true,
      ...(json.data.status ? { status: json.data.status } : {}),
      ...(json.data.fail_reason ? { failReason: json.data.fail_reason } : {}),
      ...(Array.isArray(json.data.publicaly_available_post_id)
        ? {
            publicPostIds: json.data.publicaly_available_post_id.map((id) => String(id)),
          }
        : {}),
      ...(didMutate ? { updatedChannel: freshChannel } : {}),
    };
  } catch {
    return {
      ok: false,
      message: "Could not reach TikTok publish status endpoint.",
      ...(didMutate ? { updatedChannel: freshChannel } : {}),
    };
  }
}
