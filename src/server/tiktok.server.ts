import crypto from "node:crypto";
import type { ChannelHealthStatus } from "../lib/storefront-types";
import type { TenantTikTokChannel } from "./storefront-store.server";

export type TikTokAccountType = "standard" | "business";
export type TikTokApiMode = "open_v2" | "business_v1_3";

export interface TikTokRuntimeConfig {
  clientKey: string;
  clientSecret: string;
  standardScopes: string;
  businessAppId: string;
  businessAppSecret: string;
  businessScopes: string;
  businessAuthUrl: string;
}

export const TIKTOK_REDIRECT_URI = "https://selliboo.com.ng/api/oauth/tiktok/callback";
export const TIKTOK_ACCOUNT_HOLDER_AUTH_URL = "https://www.tiktok.com/v2/auth/authorize/";
export const DEFAULT_TIKTOK_BUSINESS_SCOPES =
  "user.info.basic,biz.creator.info,comment.list,comment.list.manage,message.list.send";

const STANDARD_LOGIN_KIT_ALLOWED_SCOPES = new Set([
  "user.info.basic",
  "user.info.profile",
  "user.info.stats",
  "video.list",
  "video.publish",
  "video.upload",
]);

function safeTimingEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function readFirstEnv(names: string[]): string {
  for (const name of names) {
    const val = process.env[name]?.trim();
    if (val) return val;
  }
  return "";
}

export function getTikTokRuntimeConfig(): TikTokRuntimeConfig {
  const clientKey = readFirstEnv(["TIKTOK_CLIENT_KEY", "TIKTOK_APP_ID", "TIKTOK_CLIENT_ID"]);
  const clientSecret = readFirstEnv(["TIKTOK_CLIENT_SECRET", "TIKTOK_APP_SECRET"]);
  const rawStandardScopes = process.env["TIKTOK_SCOPES"]?.trim() || "user.info.basic";
  const businessAppId = readFirstEnv([
    "TIKTOK_BUSINESS_APP_ID",
    "TIKTOK_BUSINESS_CLIENT_KEY",
    "TIKTOK_BUSINESS_CLIENT_ID",
  ]);
  const businessAppSecret = readFirstEnv([
    "TIKTOK_BUSINESS_APP_SECRET",
    "TIKTOK_BUSINESS_CLIENT_SECRET",
    "TIKTOK_BUSINESS_SECRET",
  ]);
  const businessScopes =
    process.env["TIKTOK_BUSINESS_SCOPES"]?.trim() || DEFAULT_TIKTOK_BUSINESS_SCOPES;
  const businessAuthUrl =
    process.env["TIKTOK_BUSINESS_AUTH_URL"]?.trim() || TIKTOK_ACCOUNT_HOLDER_AUTH_URL;

  // Ensure standard/normal TikTok accounts never accidentally request Business-only scopes
  // even if someone entered Business scopes into TIKTOK_SCOPES.
  const filteredStandard = rawStandardScopes
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s && STANDARD_LOGIN_KIT_ALLOWED_SCOPES.has(s));

  return {
    clientKey,
    clientSecret,
    standardScopes: filteredStandard.length > 0 ? filteredStandard.join(",") : "user.info.basic",
    businessAppId,
    businessAppSecret,
    businessScopes,
    businessAuthUrl,
  };
}

export function isStandardTikTokConfigured(): boolean {
  const cfg = getTikTokRuntimeConfig();
  return Boolean(cfg.clientKey && cfg.clientSecret);
}

export function isBusinessTikTokConfigured(): boolean {
  const cfg = getTikTokRuntimeConfig();
  return Boolean(cfg.businessAppId && cfg.businessAppSecret);
}

export function isTikTokOAuthConfigured(): boolean {
  return isStandardTikTokConfigured() || isBusinessTikTokConfigured();
}

export function assertRegisteredTikTokRedirectUri(
  outgoingAuthorizeUrl: string,
  expectedRedirectUri: string = TIKTOK_REDIRECT_URI,
): { ok: true; redirectUri: string } | { ok: false; error: string } {
  if (expectedRedirectUri !== TIKTOK_REDIRECT_URI) {
    return {
      ok: false,
      error: `TikTok redirect_uri must match the registered production callback URL (${TIKTOK_REDIRECT_URI}).`,
    };
  }
  try {
    const parsed = new URL(outgoingAuthorizeUrl);
    const actualRedirectUri = parsed.searchParams.get("redirect_uri") ?? "";
    if (actualRedirectUri !== TIKTOK_REDIRECT_URI) {
      return {
        ok: false,
        error: `Outgoing TikTok OAuth redirect_uri (${actualRedirectUri || "missing"}) does not match registered URI (${TIKTOK_REDIRECT_URI}).`,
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

export function resolveTikTokAuthorizeUrl(params: {
  accountType: TikTokAccountType;
  redirectUri?: string;
  state: string;
}): {
  configured: boolean;
  accountType: TikTokAccountType;
  apiMode: TikTokApiMode;
  redirectUri: string;
  url?: string;
  error?: string;
} {
  const cfg = getTikTokRuntimeConfig();
  const redirectUri = params.redirectUri ?? TIKTOK_REDIRECT_URI;

  if (redirectUri !== TIKTOK_REDIRECT_URI) {
    return {
      configured: false,
      accountType: params.accountType,
      apiMode: params.accountType === "business" ? "business_v1_3" : "open_v2",
      redirectUri,
      error: `TikTok redirect_uri validation failed: expected ${TIKTOK_REDIRECT_URI}.`,
    };
  }

  if (params.accountType === "standard") {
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

    const authUrl = new URL(TIKTOK_ACCOUNT_HOLDER_AUTH_URL);
    authUrl.searchParams.set("client_key", cfg.clientKey);
    authUrl.searchParams.set("redirect_uri", redirectUri);
    authUrl.searchParams.set("state", params.state);
    authUrl.searchParams.set("response_type", "code");
    authUrl.searchParams.set("scope", cfg.standardScopes);

    const outgoing = authUrl.toString();
    const verified = assertRegisteredTikTokRedirectUri(outgoing, redirectUri);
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

  // Business account path — strictly isolated from standard Login Kit credentials
  if (!cfg.businessAppId || !cfg.businessAppSecret) {
    return {
      configured: false,
      accountType: "business",
      apiMode: "business_v1_3",
      redirectUri,
      error:
        "TikTok for Business is waiting on TIKTOK_BUSINESS_APP_ID and TIKTOK_BUSINESS_APP_SECRET in server Secrets.",
    };
  }

  const businessAuthUrl = new URL(TIKTOK_ACCOUNT_HOLDER_AUTH_URL);
  businessAuthUrl.searchParams.set("client_key", cfg.businessAppId);
  businessAuthUrl.searchParams.set("redirect_uri", redirectUri);
  businessAuthUrl.searchParams.set("state", params.state);
  businessAuthUrl.searchParams.set("response_type", "code");
  businessAuthUrl.searchParams.set("scope", cfg.businessScopes);

  const outgoing = businessAuthUrl.toString();
  const verified = assertRegisteredTikTokRedirectUri(outgoing, redirectUri);
  if (!verified.ok) {
    return {
      configured: false,
      accountType: "business",
      apiMode: "business_v1_3",
      redirectUri,
      error: verified.error,
    };
  }

  return {
    configured: true,
    accountType: "business",
    apiMode: "business_v1_3",
    redirectUri,
    url: outgoing,
  };
}

export function formatTikTokOAuthError(errCode: string, errDesc?: string): string {
  const code = errCode.trim().toLowerCase();
  const desc = (errDesc || "").trim();

  if (code === "access_denied" || code === "user_cancelled") {
    return "TikTok authorization was cancelled before approval.";
  }
  if (code.includes("redirect_uri") || desc.toLowerCase().includes("redirect_uri")) {
    return "TikTok redirect URI mismatch. Confirm this app's /api/oauth/tiktok/callback URL is registered in your TikTok Portal.";
  }
  if (code.includes("scope") || desc.toLowerCase().includes("scope")) {
    return "TikTok rejected a requested permission scope. For personal/creator accounts, use Normal TikTok Connect; for Business scopes, ensure your TikTok app has Business approval.";
  }
  if (desc.toLowerCase().includes("sandbox") || desc.toLowerCase().includes("target user")) {
    return "This TikTok app is still in Sandbox mode or only allows approved tester accounts. Promote the app to Live or add this TikTok user as a Sandbox Tester.";
  }
  if (desc) return desc;
  if (errCode) return `TikTok authorization failed (${errCode}).`;
  return "TikTok did not confirm the connection. Please try again.";
}

export interface TikTokTokenExchangeSuccess {
  ok: true;
  apiMode: TikTokApiMode;
  accessToken: string;
  refreshToken?: string;
  openId: string;
  expiresInSec: number;
  refreshExpiresInSec?: number;
  scopes: string[];
  displayName?: string;
  username?: string;
}

export interface TikTokTokenExchangeFailure {
  ok: false;
  message: string;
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

async function exchangeOpenV2Code(params: {
  clientKey: string;
  clientSecret: string;
  code: string;
  redirectUri: string;
}): Promise<TikTokTokenExchangeSuccess | TikTokTokenExchangeFailure> {
  const res = await fetch("https://open.tiktokapis.com/v2/oauth/token/", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_key: params.clientKey,
      client_secret: params.clientSecret,
      code: params.code,
      grant_type: "authorization_code",
      redirect_uri: params.redirectUri,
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
      message: formatTikTokOAuthError(json.error || "", json.error_description),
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
}

async function exchangeBusinessAccountCode(params: {
  appId: string;
  appSecret: string;
  authCode: string;
  redirectUri: string;
}): Promise<TikTokTokenExchangeSuccess | TikTokTokenExchangeFailure> {
  try {
    const res = await fetch("https://business-api.tiktok.com/open_api/v1.3/tt_user/oauth2/token/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_id: params.appId,
        client_secret: params.appSecret,
        auth_code: params.authCode,
        grant_type: "authorization_code",
        redirect_uri: params.redirectUri,
      }),
    });
    const json = (await res.json()) as {
      code?: number;
      message?: string;
      data?: {
        access_token?: string;
        refresh_token?: string;
        expires_in?: number;
        refresh_token_expires_in?: number;
        refresh_expires_in?: number;
        open_id?: string;
        creator_id?: string;
        advertiser_ids?: string[];
        scope?: string | string[];
        scope_list?: string[];
      };
    };

    const data = json.data;
    const openId =
      data?.open_id?.trim() || data?.creator_id?.trim() || data?.advertiser_ids?.[0]?.trim() || "";

    if (res.ok && json.code === 0 && data?.access_token && openId) {
      return {
        ok: true,
        apiMode: "business_v1_3",
        accessToken: data.access_token,
        ...(data.refresh_token ? { refreshToken: data.refresh_token } : {}),
        openId,
        expiresInSec: typeof data.expires_in === "number" ? data.expires_in : 86400,
        ...(typeof (data.refresh_token_expires_in ?? data.refresh_expires_in) === "number"
          ? { refreshExpiresInSec: data.refresh_token_expires_in ?? data.refresh_expires_in }
          : {}),
        scopes: parseScopesList(data.scope_list ?? data.scope),
      };
    }

    return {
      ok: false,
      message: json.message
        ? formatTikTokOAuthError(String(json.code ?? ""), json.message)
        : "TikTok Business API did not confirm the authorization code.",
    };
  } catch {
    return {
      ok: false,
      message: "Could not reach TikTok Business API token endpoint.",
    };
  }
}

export async function exchangeTikTokOAuthCode(params: {
  accountType: TikTokAccountType;
  code: string;
  redirectUri?: string;
}): Promise<TikTokTokenExchangeSuccess | TikTokTokenExchangeFailure> {
  const cfg = getTikTokRuntimeConfig();
  const redirectUri = params.redirectUri ?? TIKTOK_REDIRECT_URI;

  if (redirectUri !== TIKTOK_REDIRECT_URI) {
    return {
      ok: false,
      message: `TikTok redirect URI mismatch during token exchange. Expected ${TIKTOK_REDIRECT_URI}.`,
    };
  }

  if (params.accountType === "business") {
    if (!cfg.businessAppId || !cfg.businessAppSecret) {
      return { ok: false, message: "TikTok Business API credentials are not configured." };
    }
    return exchangeBusinessAccountCode({
      appId: cfg.businessAppId,
      appSecret: cfg.businessAppSecret,
      authCode: params.code,
      redirectUri,
    });
  }

  if (!cfg.clientKey || !cfg.clientSecret) {
    return { ok: false, message: "TikTok Login Kit credentials are not configured." };
  }

  return exchangeOpenV2Code({
    clientKey: cfg.clientKey,
    clientSecret: cfg.clientSecret,
    code: params.code,
    redirectUri,
  });
}

export async function fetchTikTokUserProfile(params: {
  accessToken: string;
  openId: string;
  apiMode: TikTokApiMode;
  scopes: string[];
}): Promise<{ ok: boolean; displayName: string; username: string; errorMessage?: string }> {
  if (params.apiMode === "business_v1_3") {
    try {
      const url = new URL("https://business-api.tiktok.com/open_api/v1.3/business/get/");
      url.searchParams.set("business_id", params.openId);
      url.searchParams.set("fields", JSON.stringify(["username", "display_name", "profile_image"]));
      const res = await fetch(url.toString(), {
        headers: { "Access-Token": params.accessToken },
      });
      const json = (await res.json()) as {
        code?: number;
        message?: string;
        data?: { display_name?: string; username?: string };
      };
      if (res.ok && json.code === 0 && json.data) {
        const username = json.data.username?.trim().replace(/^@/, "") || "";
        const displayName = json.data.display_name?.trim() || (username ? `@${username}` : "");
        return { ok: true, displayName, username };
      }
      return {
        ok: false,
        displayName: "",
        username: "",
        errorMessage: json.message || "TikTok Business token could not be verified.",
      };
    } catch {
      return {
        ok: false,
        displayName: "",
        username: "",
        errorMessage: "Could not reach TikTok Business API.",
      };
    }
  }

  const fields = params.scopes.includes("user.info.profile")
    ? "open_id,display_name,username,avatar_url"
    : "open_id,display_name,avatar_url";

  try {
    const res = await fetch(`https://open.tiktokapis.com/v2/user/info/?fields=${fields}`, {
      headers: { Authorization: `Bearer ${params.accessToken}` },
    });
    const json = (await res.json()) as {
      data?: { user?: { display_name?: string; username?: string } };
      error?: { code?: string; message?: string };
    };

    if (!res.ok || (json.error?.code && json.error.code !== "ok")) {
      return {
        ok: false,
        displayName: "",
        username: "",
        errorMessage: json.error?.message || "TikTok token could not be verified.",
      };
    }

    const username = json.data?.user?.username?.trim().replace(/^@/, "") || "";
    const displayName = json.data?.user?.display_name?.trim() || (username ? `@${username}` : "");
    return { ok: true, displayName, username };
  } catch {
    return {
      ok: false,
      displayName: "",
      username: "",
      errorMessage: "Could not reach TikTok API.",
    };
  }
}

export async function refreshTikTokChannelToken(channel: TenantTikTokChannel): Promise<{
  refreshed: boolean;
  accessToken?: string;
  refreshToken?: string;
  tokenExpiresAt?: string;
  refreshExpiresAt?: string;
  error?: string;
}> {
  if (!channel.refreshToken) {
    return { refreshed: false, error: "No TikTok refresh token saved. Please reconnect TikTok." };
  }

  const cfg = getTikTokRuntimeConfig();
  if (channel.accountType === "business" || channel.apiMode === "business_v1_3") {
    if (!cfg.businessAppId || !cfg.businessAppSecret) {
      return {
        refreshed: false,
        error: "TikTok Business API credentials are not configured on the server.",
      };
    }
    try {
      const res = await fetch(
        "https://business-api.tiktok.com/open_api/v1.3/tt_user/oauth2/refresh_token/",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            client_id: cfg.businessAppId,
            client_secret: cfg.businessAppSecret,
            grant_type: "refresh_token",
            refresh_token: channel.refreshToken,
          }),
        },
      );
      const json = (await res.json()) as {
        code?: number;
        message?: string;
        data?: {
          access_token?: string;
          refresh_token?: string;
          expires_in?: number;
          refresh_token_expires_in?: number;
        };
      };
      if (res.ok && json.code === 0 && json.data?.access_token) {
        const out: {
          refreshed: boolean;
          accessToken: string;
          tokenExpiresAt: string;
          refreshToken?: string;
          refreshExpiresAt?: string;
        } = {
          refreshed: true,
          accessToken: json.data.access_token,
          tokenExpiresAt: new Date(
            Date.now() + (json.data.expires_in ?? 86400) * 1000,
          ).toISOString(),
        };
        if (json.data.refresh_token || channel.refreshToken) {
          out.refreshToken = json.data.refresh_token || channel.refreshToken;
        }
        if (typeof json.data.refresh_token_expires_in === "number") {
          out.refreshExpiresAt = new Date(
            Date.now() + json.data.refresh_token_expires_in * 1000,
          ).toISOString();
        }
        return out;
      }
      return {
        refreshed: false,
        error: json.message || "TikTok Business refresh token expired. Click Reconnect.",
      };
    } catch {
      return { refreshed: false, error: "Could not reach TikTok Business API to refresh session." };
    }
  }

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
      error_description?: string;
    };
    if (!res.ok || !json.access_token) {
      return {
        refreshed: false,
        error: json.error_description || "TikTok refresh token expired. Click Reconnect.",
      };
    }

    const out: {
      refreshed: boolean;
      accessToken: string;
      tokenExpiresAt: string;
      refreshToken?: string;
      refreshExpiresAt?: string;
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
    return out;
  } catch {
    return { refreshed: false, error: "Could not reach TikTok to refresh session." };
  }
}

export async function ensureFreshTikTokChannel(channel: TenantTikTokChannel): Promise<{
  channel: TenantTikTokChannel;
  didMutate: boolean;
  refreshError?: string;
}> {
  if (!channel.connected || !channel.accessToken) {
    return { channel, didMutate: false };
  }

  const expiresMs = channel.tokenExpiresAt ? Date.parse(channel.tokenExpiresAt) : NaN;
  const needsRefresh = Number.isFinite(expiresMs) && Date.now() >= expiresMs - 5 * 60_000;
  if (!needsRefresh) {
    return { channel, didMutate: false };
  }

  const refreshed = await refreshTikTokChannelToken(channel);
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
    updatedAt: new Date().toISOString(),
  };

  return { channel: updated, didMutate: true };
}

export async function checkTikTokChannelHealth(channel: TenantTikTokChannel): Promise<{
  health: ChannelHealthStatus;
  updatedChannel: TenantTikTokChannel;
}> {
  const now = new Date().toISOString();
  if (channel.connected && channel.connectionMode === "easy" && !channel.accessToken) {
    const label = channel.username ? `@${channel.username}` : channel.displayName || "TikTok";
    return {
      health: {
        status: "warning",
        detail: `Handle linked (${label}) · Connect TikTok OAuth for live auto-sync`,
        checkedAt: now,
      },
      updatedChannel: channel,
    };
  }
  if (!channel.connected || !channel.accessToken) {
    return {
      health: {
        status: "error",
        detail: "TikTok access token missing — click Reconnect.",
        checkedAt: now,
      },
      updatedChannel: channel,
    };
  }

  const { channel: freshChannel, refreshError } = await ensureFreshTikTokChannel(channel);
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

  const profile = await fetchTikTokUserProfile({
    accessToken: freshChannel.accessToken!,
    openId: freshChannel.openId,
    apiMode:
      freshChannel.apiMode ??
      (freshChannel.accountType === "business" ? "business_v1_3" : "open_v2"),
    scopes: freshChannel.scopes ?? ["user.info.basic"],
  });

  if (!profile.ok) {
    const health: ChannelHealthStatus = {
      status: "error",
      detail: profile.errorMessage || "TikTok token needs reconnection",
      checkedAt: now,
    };
    return {
      health,
      updatedChannel: { ...freshChannel, lastHealthCheck: health },
    };
  }

  const resolvedName = profile.displayName || freshChannel.displayName || "TikTok account";
  const modeLabel =
    freshChannel.accountType === "business"
      ? "TikTok Business API verified"
      : "TikTok Login Kit verified";
  const health: ChannelHealthStatus = {
    status: "healthy",
    detail: `${modeLabel} (${resolvedName})`,
    checkedAt: now,
  };

  return {
    health,
    updatedChannel: {
      ...freshChannel,
      displayName: resolvedName,
      ...(profile.username ? { username: profile.username } : {}),
      lastHealthCheck: health,
    },
  };
}

export function verifyTikTokWebhookSignature(header: string, rawBody: string): boolean {
  const cfg = getTikTokRuntimeConfig();
  const secrets = [cfg.clientSecret, cfg.businessAppSecret].filter(Boolean);
  if (secrets.length === 0) return false;

  const parts = Object.fromEntries(
    header.split(",").map((p) => {
      const [k, ...rest] = p.trim().split("=");
      return [k ?? "", rest.join("=")];
    }),
  ) as Record<string, string>;
  const t = parts["t"] ?? "";
  const sig = parts["s"] ?? "";
  if (!t || !sig) return false;

  const ageSec = Math.abs(Date.now() / 1000 - Number(t));
  if (!Number.isFinite(ageSec) || ageSec > 600) return false;

  return secrets.some((secret) => {
    const expected = crypto.createHmac("sha256", secret).update(`${t}.${rawBody}`).digest("hex");
    return safeTimingEqual(sig, expected);
  });
}

export async function sendTikTokBusinessCommentReply(params: {
  channel: TenantTikTokChannel;
  videoId: string;
  commentId: string;
  text: string;
}): Promise<{
  delivered: boolean;
  provider: string;
  reason?: string;
  updatedChannel?: TenantTikTokChannel;
}> {
  if (!params.channel.connected || !params.channel.accessToken) {
    return {
      delivered: false,
      provider: "tiktok_manual",
      reason:
        "Connect your TikTok Business account in Settings to post comment replies automatically.",
    };
  }

  if (params.channel.accountType !== "business") {
    return {
      delivered: false,
      provider: "tiktok_manual",
      reason:
        "Normal TikTok accounts save replies locally. Connect with a TikTok Business account in Settings for automatic comment posting.",
    };
  }

  if (!params.videoId || params.videoId === "general" || params.commentId.startsWith("manual_")) {
    return {
      delivered: false,
      provider: "tiktok_manual",
      reason:
        "Reply saved (manual comments without a live TikTok comment ID cannot be pushed to TikTok).",
    };
  }

  const { channel: freshChannel, didMutate } = await ensureFreshTikTokChannel(params.channel);

  try {
    const res = await fetch(
      "https://business-api.tiktok.com/open_api/v1.3/business/comment/reply/create/",
      {
        method: "POST",
        headers: {
          "Access-Token": freshChannel.accessToken!,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          business_id: freshChannel.openId,
          video_id: params.videoId,
          comment_id: params.commentId,
          text: params.text,
        }),
      },
    );
    const json = (await res.json()) as { code?: number; message?: string };
    if (res.ok && json.code === 0) {
      return {
        delivered: true,
        provider: "tiktok_business_api",
        ...(didMutate ? { updatedChannel: freshChannel } : {}),
      };
    }

    return {
      delivered: false,
      provider: "tiktok_manual",
      reason: json.message || "TikTok Business API could not post the comment reply.",
      ...(didMutate ? { updatedChannel: freshChannel } : {}),
    };
  } catch {
    return {
      delivered: false,
      provider: "tiktok_manual",
      reason: "Could not reach TikTok Business comment API.",
      ...(didMutate ? { updatedChannel: freshChannel } : {}),
    };
  }
}

export async function sendTikTokBusinessDirectMessage(params: {
  channel: TenantTikTokChannel;
  recipientId?: string | undefined;
  text: string;
}): Promise<{
  delivered: boolean;
  provider: string;
  reason?: string;
  updatedChannel?: TenantTikTokChannel;
}> {
  if (!params.channel.connected || !params.channel.accessToken) {
    return {
      delivered: false,
      provider: "tiktok_manual",
      reason: "Connect your TikTok account in Settings to send replies.",
    };
  }

  if (params.channel.accountType !== "business") {
    return {
      delivered: false,
      provider: "tiktok_manual",
      reason:
        "Personal/Creator TikTok accounts don't support Business Messaging DMs. Message saved — copy & send in TikTok DM.",
    };
  }

  if (!params.recipientId) {
    return {
      delivered: false,
      provider: "tiktok_manual",
      reason:
        "TikTok Business DM API requires a buyer conversation/sender ID (from a buyer DM opt-in). Message saved — copy & paste into TikTok DM.",
    };
  }

  const { channel: freshChannel, didMutate } = await ensureFreshTikTokChannel(params.channel);

  try {
    const res = await fetch(
      "https://business-api.tiktok.com/open_api/v1.3/business/message/send/",
      {
        method: "POST",
        headers: {
          "Access-Token": freshChannel.accessToken!,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          business_id: freshChannel.openId,
          recipient_type: "USER_OPEN_ID",
          recipient: params.recipientId,
          message_type: "TEXT",
          text: { body: params.text },
        }),
      },
    );
    const json = (await res.json()) as { code?: number; message?: string };
    if (res.ok && json.code === 0) {
      return {
        delivered: true,
        provider: "tiktok_business_api",
        ...(didMutate ? { updatedChannel: freshChannel } : {}),
      };
    }

    return {
      delivered: false,
      provider: "tiktok_manual",
      reason:
        json.message ||
        "TikTok Business DM API requires an active buyer conversation window. Message saved — copy and send manually.",
      ...(didMutate ? { updatedChannel: freshChannel } : {}),
    };
  } catch {
    return {
      delivered: false,
      provider: "tiktok_manual",
      reason: "Could not reach TikTok Business Messaging API.",
      ...(didMutate ? { updatedChannel: freshChannel } : {}),
    };
  }
}

export interface FetchedTikTokComment {
  postId: string;
  postCaption: string;
  postMediaUrl?: string | undefined;
  postTimestamp?: string | undefined;
  postViewCount?: number | undefined;
  commentId: string;
  commenterHandle: string;
  commenterName: string;
  commenterAvatar?: string | undefined;
  commenterId?: string | undefined;
  commentText: string;
  isReply: boolean;
}

interface RawTikTokBusinessComment {
  comment_id?: string | number;
  id?: string | number;
  video_id?: string | number;
  text?: string;
  create_time?: number | string;
  parent_comment_id?: string | number;
  user_id?: string;
  unique_identifier?: string;
  username?: string;
  display_name?: string;
  profile_image?: string;
  owner?: boolean;
  user_info?: {
    user_id?: string;
    username?: string;
    display_name?: string;
    profile_image?: string;
  };
}

function parseTikTokEpochToIso(raw: number | string | undefined): string | undefined {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    const ms = raw > 1e12 ? raw : raw * 1000;
    return new Date(ms).toISOString();
  }
  if (typeof raw === "string" && raw.trim()) {
    const num = Number(raw);
    if (Number.isFinite(num) && num > 0) {
      const ms = num > 1e12 ? num : num * 1000;
      return new Date(ms).toISOString();
    }
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed)) return new Date(parsed).toISOString();
  }
  return undefined;
}

function normalizeRawTikTokComment(
  c: RawTikTokBusinessComment,
  videoMeta: {
    postId: string;
    postCaption: string;
    postMediaUrl?: string | undefined;
    postTimestamp?: string | undefined;
    postViewCount?: number | undefined;
  },
): FetchedTikTokComment | null {
  const commentId = String(c.comment_id ?? c.id ?? "").trim();
  const commentText = typeof c.text === "string" ? c.text.trim() : "";
  if (!commentId || !commentText) return null;

  const parentId = String(c.parent_comment_id ?? "").trim();
  const isReply = Boolean(parentId && parentId !== "0");
  const commenterId = String(c.user_id ?? c.unique_identifier ?? c.user_info?.user_id ?? "").trim();
  const rawUsername = String(
    c.username ?? c.user_info?.username ?? c.display_name ?? c.user_info?.display_name ?? "",
  )
    .trim()
    .replace(/^@/, "");
  const commenterHandle = rawUsername || "tiktok_buyer";
  const commenterName =
    String(c.display_name ?? c.user_info?.display_name ?? commenterHandle).trim() ||
    commenterHandle;
  const commenterAvatar = String(c.profile_image ?? c.user_info?.profile_image ?? "").trim();

  return {
    postId: videoMeta.postId,
    postCaption: videoMeta.postCaption,
    ...(videoMeta.postMediaUrl ? { postMediaUrl: videoMeta.postMediaUrl } : {}),
    ...(videoMeta.postTimestamp ? { postTimestamp: videoMeta.postTimestamp } : {}),
    ...(typeof videoMeta.postViewCount === "number"
      ? { postViewCount: videoMeta.postViewCount }
      : {}),
    commentId,
    commenterHandle,
    commenterName,
    ...(commenterAvatar ? { commenterAvatar } : {}),
    ...(commenterId ? { commenterId } : {}),
    commentText,
    isReply,
  };
}

export async function fetchTikTokBusinessRecentComments(channel: TenantTikTokChannel): Promise<{
  ok: boolean;
  canAutoSync: boolean;
  comments: FetchedTikTokComment[];
  videoCount: number;
  reason?: string | undefined;
  updatedChannel?: TenantTikTokChannel | undefined;
}> {
  if (!channel.connected || !channel.accessToken) {
    return {
      ok: false,
      canAutoSync: false,
      comments: [],
      videoCount: 0,
      reason: "Connect TikTok in Settings to sync post comments.",
    };
  }

  if (channel.accountType !== "business" && channel.apiMode !== "business_v1_3") {
    return {
      ok: false,
      canAutoSync: false,
      comments: [],
      videoCount: 0,
      reason:
        "Connected via Normal TikTok (Login Kit). Connect with TikTok Business API in Settings to auto-fetch live post comments, or use Log comment.",
    };
  }

  const {
    channel: freshChannel,
    didMutate,
    refreshError,
  } = await ensureFreshTikTokChannel(channel);
  if (refreshError && !freshChannel.accessToken) {
    return {
      ok: false,
      canAutoSync: true,
      comments: [],
      videoCount: 0,
      reason: refreshError,
      ...(didMutate ? { updatedChannel: freshChannel } : {}),
    };
  }

  try {
    const videoUrl = new URL("https://business-api.tiktok.com/open_api/v1.3/business/video/list/");
    videoUrl.searchParams.set("business_id", freshChannel.openId);
    videoUrl.searchParams.set(
      "fields",
      JSON.stringify([
        "item_id",
        "caption",
        "create_time",
        "thumbnail_url",
        "cover_image_url",
        "video_views",
      ]),
    );
    videoUrl.searchParams.set("max_count", "15");

    const videoRes = await fetch(videoUrl.toString(), {
      headers: { "Access-Token": freshChannel.accessToken! },
    });
    const videoJson = (await videoRes.json()) as {
      code?: number;
      message?: string;
      data?: {
        videos?: Array<{
          item_id?: string | number;
          video_id?: string | number;
          id?: string | number;
          caption?: string;
          title?: string;
          video_description?: string;
          create_time?: number | string;
          thumbnail_url?: string;
          cover_image_url?: string;
          video_views?: number;
        }>;
      };
    };

    if (!videoRes.ok || videoJson.code !== 0) {
      return {
        ok: false,
        canAutoSync: true,
        comments: [],
        videoCount: 0,
        reason:
          videoJson.message ||
          "Could not list TikTok Business videos. Confirm video/comment permissions are approved.",
        ...(didMutate ? { updatedChannel: freshChannel } : {}),
      };
    }

    const rawVideos = Array.isArray(videoJson.data?.videos) ? videoJson.data.videos : [];
    const targetVideos = rawVideos.slice(0, 10);
    const collected: FetchedTikTokComment[] = [];
    let commentApiError: string | undefined;
    let successfulCommentCalls = 0;

    for (const v of targetVideos) {
      const videoId = String(v.item_id ?? v.video_id ?? v.id ?? "").trim();
      if (!videoId) continue;

      const postCaption = String(v.caption ?? v.title ?? v.video_description ?? "").trim();
      const postMediaUrl = String(v.thumbnail_url ?? v.cover_image_url ?? "").trim() || undefined;
      const postTimestamp = parseTikTokEpochToIso(v.create_time);
      const postViewCount =
        typeof v.video_views === "number" && Number.isFinite(v.video_views)
          ? Math.max(0, Math.round(v.video_views))
          : undefined;

      const commentUrl = new URL(
        "https://business-api.tiktok.com/open_api/v1.3/business/comment/list/",
      );
      commentUrl.searchParams.set("business_id", freshChannel.openId);
      commentUrl.searchParams.set("video_id", videoId);
      commentUrl.searchParams.set("max_count", "30");
      commentUrl.searchParams.set("include_replies", "false");

      const commentRes = await fetch(commentUrl.toString(), {
        headers: { "Access-Token": freshChannel.accessToken! },
      });
      const commentJson = (await commentRes.json()) as {
        code?: number;
        message?: string;
        data?: { comments?: RawTikTokBusinessComment[] };
      };

      if (!commentRes.ok || commentJson.code !== 0) {
        if (!commentApiError && commentJson.message) {
          commentApiError = commentJson.message;
        }
        continue;
      }

      successfulCommentCalls++;
      const rawComments = Array.isArray(commentJson.data?.comments)
        ? commentJson.data.comments
        : [];
      for (const c of rawComments) {
        const normalized = normalizeRawTikTokComment(c, {
          postId: videoId,
          postCaption,
          postMediaUrl,
          postTimestamp,
          postViewCount,
        });
        if (!normalized || normalized.isReply) continue;
        collected.push(normalized);
      }
    }

    if (targetVideos.length > 0 && successfulCommentCalls === 0 && commentApiError) {
      return {
        ok: false,
        canAutoSync: true,
        comments: [],
        videoCount: targetVideos.length,
        reason: commentApiError,
        ...(didMutate ? { updatedChannel: freshChannel } : {}),
      };
    }

    return {
      ok: true,
      canAutoSync: true,
      comments: collected,
      videoCount: targetVideos.length,
      ...(didMutate ? { updatedChannel: freshChannel } : {}),
    };
  } catch {
    return {
      ok: false,
      canAutoSync: true,
      comments: [],
      videoCount: 0,
      reason: "Could not reach TikTok Business API to sync comments.",
      ...(didMutate ? { updatedChannel: freshChannel } : {}),
    };
  }
}

export async function findTikTokCommentFromVideo(params: {
  channel: TenantTikTokChannel;
  videoId: string;
  commentId: string;
}): Promise<{
  comment: FetchedTikTokComment | null;
  updatedChannel?: TenantTikTokChannel | undefined;
}> {
  if (
    !params.channel.connected ||
    !params.channel.accessToken ||
    (params.channel.accountType !== "business" && params.channel.apiMode !== "business_v1_3") ||
    !params.videoId ||
    params.videoId === "general"
  ) {
    return { comment: null };
  }

  const { channel: freshChannel, didMutate } = await ensureFreshTikTokChannel(params.channel);
  try {
    const commentUrl = new URL(
      "https://business-api.tiktok.com/open_api/v1.3/business/comment/list/",
    );
    commentUrl.searchParams.set("business_id", freshChannel.openId);
    commentUrl.searchParams.set("video_id", params.videoId);
    commentUrl.searchParams.set("max_count", "50");
    commentUrl.searchParams.set("include_replies", "true");

    const res = await fetch(commentUrl.toString(), {
      headers: { "Access-Token": freshChannel.accessToken! },
    });
    const json = (await res.json()) as {
      code?: number;
      data?: { comments?: RawTikTokBusinessComment[] };
    };
    if (!res.ok || json.code !== 0 || !Array.isArray(json.data?.comments)) {
      return { comment: null, ...(didMutate ? { updatedChannel: freshChannel } : {}) };
    }

    const match = json.data.comments.find(
      (c) => String(c.comment_id ?? c.id ?? "").trim() === params.commentId.trim(),
    );
    if (!match) {
      return { comment: null, ...(didMutate ? { updatedChannel: freshChannel } : {}) };
    }

    return {
      comment: normalizeRawTikTokComment(match, {
        postId: params.videoId,
        postCaption: "",
      }),
      ...(didMutate ? { updatedChannel: freshChannel } : {}),
    };
  } catch {
    return { comment: null, ...(didMutate ? { updatedChannel: freshChannel } : {}) };
  }
}
