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

export function getTikTokRuntimeConfig(): TikTokRuntimeConfig {
  const clientKey = process.env["TIKTOK_CLIENT_KEY"]?.trim() || "";
  const clientSecret = process.env["TIKTOK_CLIENT_SECRET"]?.trim() || "";
  const rawStandardScopes = process.env["TIKTOK_SCOPES"]?.trim() || "user.info.basic";
  const businessAppId = process.env["TIKTOK_BUSINESS_APP_ID"]?.trim() || "";
  const businessAppSecret = process.env["TIKTOK_BUSINESS_APP_SECRET"]?.trim() || "";
  const businessScopes = process.env["TIKTOK_BUSINESS_SCOPES"]?.trim() || "";
  const businessAuthUrl = process.env["TIKTOK_BUSINESS_AUTH_URL"]?.trim() || "";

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
  return Boolean(
    (cfg.businessAppId && cfg.businessAppSecret) ||
    (cfg.clientKey && cfg.clientSecret && cfg.businessScopes),
  );
}

export function isTikTokOAuthConfigured(): boolean {
  return isStandardTikTokConfigured() || isBusinessTikTokConfigured();
}

export function resolveTikTokAuthorizeUrl(params: {
  accountType: TikTokAccountType;
  redirectUri: string;
  state: string;
}): {
  configured: boolean;
  accountType: TikTokAccountType;
  apiMode: TikTokApiMode;
  url?: string;
  error?: string;
} {
  const cfg = getTikTokRuntimeConfig();

  if (params.accountType === "standard") {
    if (!cfg.clientKey || !cfg.clientSecret) {
      if (cfg.businessAppId && cfg.businessAppSecret) {
        return {
          configured: false,
          accountType: "standard",
          apiMode: "open_v2",
          error:
            "Normal (personal/creator) TikTok accounts require TIKTOK_CLIENT_KEY and TIKTOK_CLIENT_SECRET from TikTok for Developers (Login Kit). Use Business Connect for TikTok Business API accounts.",
        };
      }
      return {
        configured: false,
        accountType: "standard",
        apiMode: "open_v2",
        error:
          "TikTok Login Kit is waiting on TIKTOK_CLIENT_KEY and TIKTOK_CLIENT_SECRET in server Secrets.",
      };
    }

    const q = new URLSearchParams({
      client_key: cfg.clientKey,
      redirect_uri: params.redirectUri,
      state: params.state,
      response_type: "code",
      scope: cfg.standardScopes,
    });

    return {
      configured: true,
      accountType: "standard",
      apiMode: "open_v2",
      url: `https://www.tiktok.com/v2/auth/authorize/?${q.toString()}`,
    };
  }

  // Business account path
  if (cfg.businessAppId && cfg.businessAppSecret) {
    // Custom portal URL or Business Account Holder OAuth
    if (cfg.businessAuthUrl) {
      try {
        const authUrl = new URL(cfg.businessAuthUrl);
        authUrl.searchParams.set(
          authUrl.hostname.includes("business-api.tiktok.com") ? "app_id" : "client_key",
          cfg.businessAppId,
        );
        authUrl.searchParams.set("redirect_uri", params.redirectUri);
        authUrl.searchParams.set("state", params.state);
        if (!authUrl.hostname.includes("business-api.tiktok.com")) {
          authUrl.searchParams.set("response_type", "code");
          if (cfg.businessScopes) authUrl.searchParams.set("scope", cfg.businessScopes);
        }
        return {
          configured: true,
          accountType: "business",
          apiMode: "business_v1_3",
          url: authUrl.toString(),
        };
      } catch {
        // Fall through to standard Business URL builder
      }
    }

    if (cfg.businessScopes) {
      const q = new URLSearchParams({
        client_key: cfg.businessAppId,
        redirect_uri: params.redirectUri,
        state: params.state,
        response_type: "code",
        scope: cfg.businessScopes,
      });
      return {
        configured: true,
        accountType: "business",
        apiMode: "business_v1_3",
        url: `https://www.tiktok.com/v2/auth/authorize/?${q.toString()}`,
      };
    }

    const portalParams = new URLSearchParams({
      app_id: cfg.businessAppId,
      redirect_uri: params.redirectUri,
      state: params.state,
    });
    return {
      configured: true,
      accountType: "business",
      apiMode: "business_v1_3",
      url: `https://business-api.tiktok.com/portal/auth?${portalParams.toString()}`,
    };
  }

  // Fallback when Business scopes are configured on the main TikTok Developer app keypair
  if (cfg.clientKey && cfg.clientSecret) {
    const scope = cfg.businessScopes || cfg.standardScopes;
    const q = new URLSearchParams({
      client_key: cfg.clientKey,
      redirect_uri: params.redirectUri,
      state: params.state,
      response_type: "code",
      scope,
    });
    return {
      configured: true,
      accountType: "business",
      apiMode: cfg.businessScopes ? "business_v1_3" : "open_v2",
      url: `https://www.tiktok.com/v2/auth/authorize/?${q.toString()}`,
    };
  }

  return {
    configured: false,
    accountType: "business",
    apiMode: "business_v1_3",
    error:
      "TikTok Business API needs TIKTOK_BUSINESS_APP_ID and TIKTOK_BUSINESS_APP_SECRET (or TIKTOK_CLIENT_KEY / TIKTOK_CLIENT_SECRET) in server Secrets.",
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

async function exchangeBusinessPortalCode(params: {
  appId: string;
  appSecret: string;
  authCode: string;
  redirectUri: string;
  preferTtUserEndpoint: boolean;
}): Promise<TikTokTokenExchangeSuccess | TikTokTokenExchangeFailure> {
  const endpoints: Array<{
    url: string;
    body: Record<string, string>;
  }> = params.preferTtUserEndpoint
    ? [
        {
          url: "https://business-api.tiktok.com/open_api/v1.3/tt_user/oauth2/token/",
          body: {
            client_id: params.appId,
            client_secret: params.appSecret,
            auth_code: params.authCode,
            grant_type: "authorization_code",
            redirect_uri: params.redirectUri,
          },
        },
        {
          url: "https://business-api.tiktok.com/open_api/v1.3/oauth2/access_token/",
          body: {
            app_id: params.appId,
            secret: params.appSecret,
            auth_code: params.authCode,
          },
        },
      ]
    : [
        {
          url: "https://business-api.tiktok.com/open_api/v1.3/oauth2/access_token/",
          body: {
            app_id: params.appId,
            secret: params.appSecret,
            auth_code: params.authCode,
          },
        },
        {
          url: "https://business-api.tiktok.com/open_api/v1.3/tt_user/oauth2/token/",
          body: {
            client_id: params.appId,
            client_secret: params.appSecret,
            auth_code: params.authCode,
            grant_type: "authorization_code",
            redirect_uri: params.redirectUri,
          },
        },
      ];

  let lastMessage = "TikTok Business API did not confirm the authorization code.";

  for (const attempt of endpoints) {
    try {
      const res = await fetch(attempt.url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(attempt.body),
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
        data?.open_id?.trim() ||
        data?.creator_id?.trim() ||
        data?.advertiser_ids?.[0]?.trim() ||
        "";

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

      if (json.message) {
        lastMessage = formatTikTokOAuthError(String(json.code ?? ""), json.message);
      }
    } catch {
      lastMessage = "Could not reach TikTok Business API token endpoint.";
    }
  }

  return { ok: false, message: lastMessage };
}

export async function exchangeTikTokOAuthCode(params: {
  accountType: TikTokAccountType;
  code: string;
  cameFromPortalAuthCode: boolean;
  redirectUri: string;
}): Promise<TikTokTokenExchangeSuccess | TikTokTokenExchangeFailure> {
  const cfg = getTikTokRuntimeConfig();

  if (params.accountType === "business") {
    if (cfg.businessAppId && cfg.businessAppSecret) {
      const bizRes = await exchangeBusinessPortalCode({
        appId: cfg.businessAppId,
        appSecret: cfg.businessAppSecret,
        authCode: params.code,
        redirectUri: params.redirectUri,
        preferTtUserEndpoint: !params.cameFromPortalAuthCode,
      });
      if (bizRes.ok) return bizRes;

      // Some TikTok Business apps issued via developers.tiktok.com exchange via open.tiktokapis.com/v2
      if (!params.cameFromPortalAuthCode) {
        const openFallback = await exchangeOpenV2Code({
          clientKey: cfg.businessAppId,
          clientSecret: cfg.businessAppSecret,
          code: params.code,
          redirectUri: params.redirectUri,
        });
        if (openFallback.ok) {
          return { ...openFallback, apiMode: "business_v1_3" };
        }
      }
      return bizRes;
    }

    if (cfg.clientKey && cfg.clientSecret) {
      return exchangeOpenV2Code({
        clientKey: cfg.clientKey,
        clientSecret: cfg.clientSecret,
        code: params.code,
        redirectUri: params.redirectUri,
      });
    }

    return { ok: false, message: "TikTok Business API credentials are not configured." };
  }

  if (!cfg.clientKey || !cfg.clientSecret) {
    return { ok: false, message: "TikTok Login Kit credentials are not configured." };
  }

  return exchangeOpenV2Code({
    clientKey: cfg.clientKey,
    clientSecret: cfg.clientSecret,
    code: params.code,
    redirectUri: params.redirectUri,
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
      // Fall through to open_v2 user info in case the token was issued by Login Kit
    } catch {
      // Try open_v2 fallback below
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
  const isBiz = channel.accountType === "business" && cfg.businessAppId && cfg.businessAppSecret;

  if (isBiz && channel.apiMode === "business_v1_3") {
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
    } catch {
      // Fallback below to open.tiktokapis.com
    }
  }

  const clientKey = isBiz ? cfg.businessAppId : cfg.clientKey;
  const clientSecret = isBiz ? cfg.businessAppSecret : cfg.clientSecret;
  if (!clientKey || !clientSecret) {
    return { refreshed: false, error: "TikTok app credentials are not configured on the server." };
  }

  try {
    const res = await fetch("https://open.tiktokapis.com/v2/oauth/token/", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_key: clientKey,
        client_secret: clientSecret,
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
  const secrets = [
    process.env["TIKTOK_CLIENT_SECRET"]?.trim() || "",
    process.env["TIKTOK_BUSINESS_APP_SECRET"]?.trim() || "",
  ].filter(Boolean);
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
