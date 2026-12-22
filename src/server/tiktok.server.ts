import crypto from "node:crypto";
import type { ChannelHealthStatus } from "../lib/storefront-types";
import type { TenantTikTokChannel } from "./storefront-store.server";

export type TikTokAccountType = "business";
export type TikTokAuthMode = "account_holder" | "advertiser";
export type TikTokApiMode = "business_v1_3";

export interface TikTokRuntimeConfig {
  businessAppId: string;
  businessAppSecret: string;
  businessScopes: string;
  businessAuthUrl: string;
  advertiserAuthUrl: string;
}

export const TIKTOK_REDIRECT_URI = "https://selliboo.com.ng/api/auth/tiktok/callback";
export const TIKTOK_ACCOUNT_HOLDER_AUTH_URL = "https://www.tiktok.com/v2/auth/authorize";
export const TIKTOK_ADVERTISER_AUTH_URL = "https://business-api.tiktok.com/portal/auth";
export const DEFAULT_TIKTOK_BUSINESS_SCOPES =
  "user.info.basic,biz.creator.info,biz.creator.insights,video.list,tto.campaign.link,user.info.username,user.info.stats,user.info.profile,user.account.type,user.insights,video.insights,comment.list,comment.list.manage,video.publish,video.upload,biz.spark.auth,discovery.search.words,biz.brand.insights";
export const TIKTOK_MESSAGING_SCOPES = "message.list.read,message.list.send,message.list.manage";
export const DEFAULT_TIKTOK_WEBHOOK_APP_URL = "https://www.selliboo.com.ng";

export function isTikTokMessagingEnabled(): boolean {
  const raw = process.env["TIKTOK_MESSAGING_ENABLED"]?.trim().toLowerCase() ?? "";
  return raw === "1" || raw === "true" || raw === "yes" || raw === "on";
}

function mergeTikTokScopes(baseScopes: string, extraScopes: string): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of `${baseScopes},${extraScopes}`.split(/[,\s]+/)) {
    const scope = part.trim();
    if (!scope || seen.has(scope)) continue;
    seen.add(scope);
    out.push(scope);
  }
  return out.join(",");
}

function redactSecret(text: string, secret: string): string {
  if (!secret || !text) return text;
  return text.split(secret).join("[REDACTED]");
}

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
  const businessAppId = readFirstEnv([
    "TIKTOK_BUSINESS_APP_ID",
    "TIKTOK_APP_ID",
    "TIKTOK_BUSINESS_CLIENT_KEY",
    "TIKTOK_BUSINESS_CLIENT_ID",
    "TIKTOK_CLIENT_KEY",
  ]);
  const businessAppSecret = readFirstEnv([
    "TIKTOK_BUSINESS_APP_SECRET",
    "TIKTOK_APP_SECRET",
    "TIKTOK_BUSINESS_CLIENT_SECRET",
    "TIKTOK_BUSINESS_SECRET",
    "TIKTOK_CLIENT_SECRET",
    "TIKTOK_SECRET",
  ]);
  const explicitScopes =
    process.env["TIKTOK_BUSINESS_SCOPES"]?.trim() || process.env["TIKTOK_SCOPES"]?.trim() || "";
  const businessScopes = explicitScopes
    ? mergeTikTokScopes(explicitScopes, "")
    : isTikTokMessagingEnabled()
      ? mergeTikTokScopes(DEFAULT_TIKTOK_BUSINESS_SCOPES, TIKTOK_MESSAGING_SCOPES)
      : DEFAULT_TIKTOK_BUSINESS_SCOPES;
  const businessAuthUrl =
    process.env["TIKTOK_BUSINESS_AUTH_URL"]?.trim() || TIKTOK_ACCOUNT_HOLDER_AUTH_URL;
  const advertiserAuthUrl =
    process.env["TIKTOK_ADVERTISER_AUTH_URL"]?.trim() || TIKTOK_ADVERTISER_AUTH_URL;

  return {
    businessAppId,
    businessAppSecret,
    businessScopes,
    businessAuthUrl,
    advertiserAuthUrl,
  };
}

export function tiktokWebhookCallbackUrl(): string {
  const base = (process.env["APP_URL"]?.trim() || DEFAULT_TIKTOK_WEBHOOK_APP_URL).replace(
    /\/+$/,
    "",
  );
  return `${base}/api/webhooks/tiktok`;
}

export type TikTokWebhookEventType = "DIRECT_MESSAGE" | "COMMENT";

function extractTikTokWebhookCallback(
  data: unknown,
  eventType: TikTokWebhookEventType,
): string {
  if (!data || typeof data !== "object") return "";
  const obj = data as Record<string, unknown>;
  const directCallback = String(obj["callback_url"] ?? obj["webhook_url"] ?? "").trim();
  if (directCallback && !Array.isArray(obj["list"])) {
    const directType = String(obj["event_type"] ?? "").trim().toUpperCase();
    if (!directType || directType === eventType) return directCallback;
  }

  const arraysToCheck: unknown[] = [];
  for (const key of ["list", "webhook_list", "webhooks", "event_list", "configs"]) {
    if (Array.isArray(obj[key])) arraysToCheck.push(obj[key]);
  }
  for (const val of Object.values(obj)) {
    if (Array.isArray(val)) arraysToCheck.push(val);
  }
  for (const arr of arraysToCheck) {
    const items = arr as Array<Record<string, unknown>>;
    const matched = items.find((item) => {
      if (!item || typeof item !== "object") return false;
      const itemType = String(item["event_type"] ?? item["event"] ?? "").trim().toUpperCase();
      return !itemType || itemType === eventType;
    });
    if (matched) {
      const url = String(matched["callback_url"] ?? matched["webhook_url"] ?? "").trim();
      if (url) return url;
    }
  }
  return directCallback;
}

export async function registerTikTokMessagingWebhook(
  callbackUrl?: string,
  eventType: TikTokWebhookEventType = "DIRECT_MESSAGE",
): Promise<{
  ok: boolean;
  eventType: TikTokWebhookEventType;
  callbackUrl: string;
  message: string;
}> {
  const resolvedCallbackUrl = (callbackUrl?.trim() || tiktokWebhookCallbackUrl()).replace(
    /\/+$/,
    "",
  );
  const cfg = getTikTokRuntimeConfig();
  if (!cfg.businessAppId || !cfg.businessAppSecret) {
    return {
      ok: false,
      eventType,
      callbackUrl: resolvedCallbackUrl,
      message: "TikTok Business API credentials are not configured.",
    };
  }

  try {
    const res = await fetch(
      "https://business-api.tiktok.com/open_api/v1.3/business/webhook/update/",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          app_id: cfg.businessAppId,
          secret: cfg.businessAppSecret,
          event_type: eventType,
          callback_url: resolvedCallbackUrl,
        }),
      },
    );
    const json = (await res.json().catch(() => ({}))) as {
      code?: number;
      message?: string;
    };
    if (res.ok && json.code === 0) {
      return {
        ok: true,
        eventType,
        callbackUrl: resolvedCallbackUrl,
        message: `TikTok ${eventType} webhook registered.`,
      };
    }
    const rawMessage = json.message || `TikTok webhook update failed (HTTP ${res.status}).`;
    return {
      ok: false,
      eventType,
      callbackUrl: resolvedCallbackUrl,
      message: redactSecret(rawMessage, cfg.businessAppSecret),
    };
  } catch (err) {
    const rawMessage =
      err instanceof Error && err.message
        ? `Could not reach TikTok webhook endpoint: ${err.message}`
        : "Could not reach TikTok webhook endpoint.";
    return {
      ok: false,
      eventType,
      callbackUrl: resolvedCallbackUrl,
      message: redactSecret(rawMessage, cfg.businessAppSecret),
    };
  }
}

export async function getTikTokMessagingWebhook(
  eventType: TikTokWebhookEventType = "DIRECT_MESSAGE",
): Promise<{
  ok: boolean;
  eventType: TikTokWebhookEventType;
  registered: boolean;
  callbackUrl?: string;
  message: string;
  rawDetails?: string;
}> {
  const cfg = getTikTokRuntimeConfig();
  if (!cfg.businessAppId || !cfg.businessAppSecret) {
    return {
      ok: false,
      eventType,
      registered: false,
      message: "TikTok Business API credentials are not configured.",
    };
  }

  try {
    const url = new URL("https://business-api.tiktok.com/open_api/v1.3/business/webhook/list/");
    url.searchParams.set("app_id", cfg.businessAppId);
    url.searchParams.set("secret", cfg.businessAppSecret);
    url.searchParams.set("event_type", eventType);

    const res = await fetch(url.toString(), { method: "GET" });
    const json = (await res.json().catch(() => ({}))) as {
      code?: number;
      message?: string;
      data?: Record<string, unknown>;
    };

    if (!res.ok || json.code !== 0) {
      const rawMessage = json.message || `TikTok webhook list failed (HTTP ${res.status}).`;
      return {
        ok: false,
        eventType,
        registered: false,
        message: redactSecret(rawMessage, cfg.businessAppSecret),
      };
    }

    const resolvedCallback = extractTikTokWebhookCallback(json.data, eventType);

    if (resolvedCallback) {
      return {
        ok: true,
        eventType,
        registered: true,
        callbackUrl: resolvedCallback,
        message: `TikTok ${eventType} webhook registered at ${resolvedCallback}.`,
      };
    }

    const rawDetails = safeRawDetails(json.data, cfg.businessAppSecret);
    return {
      ok: true,
      eventType,
      registered: false,
      ...(rawDetails ? { rawDetails } : {}),
      message: `No TikTok ${eventType} webhook callback is registered.`,
    };
  } catch (err) {
    const rawMessage =
      err instanceof Error && err.message
        ? `Could not reach TikTok webhook endpoint: ${err.message}`
        : "Could not reach TikTok webhook endpoint.";
    return {
      ok: false,
      eventType,
      registered: false,
      message: redactSecret(rawMessage, cfg.businessAppSecret),
    };
  }
}

export interface TikTokUrlPropertyEntry {
  url: string;
  propertyType: number;
  status: number;
  statusLabel: "Pending" | "Verified" | "Failed" | "Unknown";
  signature?: string;
}

function tikTokPropertyStatusLabel(
  status: number,
): "Pending" | "Verified" | "Failed" | "Unknown" {
  if (status === 0) return "Pending";
  if (status === 1) return "Verified";
  if (status === 2) return "Failed";
  return "Unknown";
}

export function normalizeTikTokPropertyDomain(raw?: string): string {
  const fallback = (() => {
    const appUrl = process.env["APP_URL"]?.trim();
    if (appUrl) {
      try {
        return new URL(appUrl).hostname.replace(/^www\./i, "").toLowerCase();
      } catch {
        // Fall through to default domain
      }
    }
    return "selliboo.com.ng";
  })();
  const trimmed = (raw || "").trim();
  if (!trimmed) return fallback;
  try {
    if (trimmed.includes("://")) {
      return new URL(trimmed).hostname.replace(/^www\./i, "").toLowerCase();
    }
  } catch {
    // Fall through to plain string cleanup
  }
  return trimmed
    .replace(/\/.*$/, "")
    .replace(/^www\./i, "")
    .toLowerCase()
    .trim();
}

function extractTikTokVerificationSignature(value: unknown, secret: string, depth = 0): string {
  if (depth > 5 || value == null) return "";
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (/tiktok-(?:developers-)?site-verification=/i.test(trimmed)) {
      return redactSecret(trimmed, secret);
    }
    return "";
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = extractTikTokVerificationSignature(item, secret, depth + 1);
      if (found) return found;
    }
    return "";
  }
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;
    for (const key of [
      "signature",
      "verify_code",
      "verification_code",
      "property_signature",
      "dns_txt",
      "txt_record",
      "verification_token",
      "verify_token",
      "file_content",
      "url_signature",
    ]) {
      const candidate = obj[key];
      if (typeof candidate === "string" && candidate.trim()) {
        return redactSecret(candidate.trim(), secret);
      }
    }
    for (const nestedVal of Object.values(obj)) {
      const found = extractTikTokVerificationSignature(nestedVal, secret, depth + 1);
      if (found) return found;
    }
  }
  return "";
}

function safeRawDetails(data: unknown, secret: string): string | undefined {
  if (data == null) return undefined;
  try {
    const serialized = redactSecret(JSON.stringify(data, null, 2), secret);
    return serialized && serialized !== "{}" && serialized !== "[]"
      ? serialized.slice(0, 1500)
      : undefined;
  } catch {
    return undefined;
  }
}

export async function listTikTokUrlProperties(): Promise<{
  ok: boolean;
  properties: TikTokUrlPropertyEntry[];
  message: string;
  rawDetails?: string;
}> {
  const cfg = getTikTokRuntimeConfig();
  if (!cfg.businessAppId || !cfg.businessAppSecret) {
    return {
      ok: false,
      properties: [],
      message: "TikTok Business API credentials are not configured.",
    };
  }

  try {
    const url = new URL("https://business-api.tiktok.com/open_api/v1.3/business/property/list/");
    url.searchParams.set("app_id", cfg.businessAppId);
    url.searchParams.set("secret", cfg.businessAppSecret);

    const res = await fetch(url.toString(), { method: "GET" });
    const json = (await res.json().catch(() => ({}))) as {
      code?: number;
      message?: string;
      data?: Record<string, unknown> | Array<Record<string, unknown>>;
    };

    if (!res.ok || json.code !== 0) {
      const rawMessage = json.message || `TikTok property list failed (HTTP ${res.status}).`;
      return {
        ok: false,
        properties: [],
        message: redactSecret(rawMessage, cfg.businessAppSecret),
      };
    }

    const dataObj =
      json.data && typeof json.data === "object" && !Array.isArray(json.data)
        ? json.data
        : {};
    const rawItems = Array.isArray(json.data)
      ? json.data
      : Array.isArray(dataObj["url_property_info_list"])
        ? (dataObj["url_property_info_list"] as Array<Record<string, unknown>>)
        : Array.isArray(dataObj["url_properties"])
          ? (dataObj["url_properties"] as Array<Record<string, unknown>>)
          : Array.isArray(dataObj["property_list"])
            ? (dataObj["property_list"] as Array<Record<string, unknown>>)
            : Array.isArray(dataObj["properties"])
              ? (dataObj["properties"] as Array<Record<string, unknown>>)
              : Array.isArray(dataObj["list"])
                ? (dataObj["list"] as Array<Record<string, unknown>>)
                : [];

    const properties: TikTokUrlPropertyEntry[] = rawItems.map((prop) => {
      const meta =
        prop["url_property_meta"] && typeof prop["url_property_meta"] === "object"
          ? (prop["url_property_meta"] as Record<string, unknown>)
          : prop;
      const statusRaw =
        typeof prop["property_status"] === "number"
          ? prop["property_status"]
          : typeof meta["property_status"] === "number"
            ? meta["property_status"]
            : -1;
      const signature = extractTikTokVerificationSignature(prop, cfg.businessAppSecret);
      const propertyType =
        typeof meta["property_type"] === "number" ? meta["property_type"] : 1;
      const targetUrl = String(meta["url"] ?? meta["domain"] ?? prop["url"] ?? "").trim();
      const entry: TikTokUrlPropertyEntry = {
        url: targetUrl,
        propertyType,
        status: statusRaw,
        statusLabel: tikTokPropertyStatusLabel(statusRaw),
      };
      if (signature) entry.signature = signature;
      return entry;
    });

    const missingAnySig = properties.some((p) => p.status !== 1 && !p.signature);
    const rawDetails =
      (properties.length === 0 && json.data != null) || missingAnySig
        ? safeRawDetails(json.data, cfg.businessAppSecret)
        : undefined;

    return {
      ok: true,
      properties,
      ...(rawDetails ? { rawDetails } : {}),
      message:
        properties.length > 0
          ? `Found ${properties.length} registered URL propert${properties.length === 1 ? "y" : "ies"}.`
          : "No URL properties registered on this TikTok Business app yet.",
    };
  } catch (err) {
    const rawMessage =
      err instanceof Error && err.message
        ? `Could not reach TikTok property endpoint: ${err.message}`
        : "Could not reach TikTok property endpoint.";
    return {
      ok: false,
      properties: [],
      message: redactSecret(rawMessage, cfg.businessAppSecret),
    };
  }
}

export async function addTikTokUrlProperty(rawDomain?: string): Promise<{
  ok: boolean;
  domain: string;
  status: number;
  statusLabel: "Pending" | "Verified" | "Failed" | "Unknown";
  signature?: string;
  message: string;
  rawDetails?: string;
}> {
  const domain = normalizeTikTokPropertyDomain(rawDomain);
  const cfg = getTikTokRuntimeConfig();
  if (!cfg.businessAppId || !cfg.businessAppSecret) {
    return {
      ok: false,
      domain,
      status: -1,
      statusLabel: "Unknown",
      message: "TikTok Business API credentials are not configured.",
    };
  }

  try {
    const res = await fetch("https://business-api.tiktok.com/open_api/v1.3/business/property/add/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        app_id: cfg.businessAppId,
        secret: cfg.businessAppSecret,
        url_property_meta: {
          property_type: 1,
          url: domain,
        },
      }),
    });
    const json = (await res.json().catch(() => ({}))) as {
      code?: number;
      message?: string;
      data?: Record<string, unknown>;
    };

    if (!res.ok || json.code !== 0) {
      const rawMessage = json.message || `TikTok property add failed (HTTP ${res.status}).`;
      return {
        ok: false,
        domain,
        status: -1,
        statusLabel: "Unknown",
        message: redactSecret(rawMessage, cfg.businessAppSecret),
      };
    }

    const data = json.data ?? {};
    const status = typeof data["property_status"] === "number" ? data["property_status"] : 0;
    let signature = extractTikTokVerificationSignature(data, cfg.businessAppSecret);
    let rawDetails: string | undefined;

    if (!signature) {
      const listed = await listTikTokUrlProperties();
      const matched = listed.properties.find((p) => p.url.toLowerCase().includes(domain));
      if (matched?.signature) {
        signature = matched.signature;
      } else {
        rawDetails = safeRawDetails(
          {
            addResponse: data,
            listProperties: listed.properties,
            ...(listed.rawDetails ? { listRaw: listed.rawDetails } : {}),
          },
          cfg.businessAppSecret,
        );
      }
    }

    return {
      ok: true,
      domain,
      status,
      statusLabel: tikTokPropertyStatusLabel(status),
      ...(signature ? { signature } : {}),
      ...(!signature && rawDetails ? { rawDetails } : {}),
      message: signature
        ? `Added ${domain}. Add the DNS TXT record below, then click Verify.`
        : `Added ${domain} (status: ${tikTokPropertyStatusLabel(status)}). Check the TikTok response below for the verification token.`,
    };
  } catch (err) {
    const rawMessage =
      err instanceof Error && err.message
        ? `Could not reach TikTok property endpoint: ${err.message}`
        : "Could not reach TikTok property endpoint.";
    return {
      ok: false,
      domain,
      status: -1,
      statusLabel: "Unknown",
      message: redactSecret(rawMessage, cfg.businessAppSecret),
    };
  }
}

export async function verifyTikTokUrlProperty(rawDomain?: string): Promise<{
  ok: boolean;
  domain: string;
  status: number;
  statusLabel: "Pending" | "Verified" | "Failed" | "Unknown";
  message: string;
}> {
  const domain = normalizeTikTokPropertyDomain(rawDomain);
  const cfg = getTikTokRuntimeConfig();
  if (!cfg.businessAppId || !cfg.businessAppSecret) {
    return {
      ok: false,
      domain,
      status: -1,
      statusLabel: "Unknown",
      message: "TikTok Business API credentials are not configured.",
    };
  }

  try {
    const res = await fetch(
      "https://business-api.tiktok.com/open_api/v1.3/business/property/verify/",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          app_id: cfg.businessAppId,
          secret: cfg.businessAppSecret,
          url_property_meta: {
            property_type: 1,
            url: domain,
          },
        }),
      },
    );
    const json = (await res.json().catch(() => ({}))) as {
      code?: number;
      message?: string;
      data?: Record<string, unknown>;
    };

    if (!res.ok || json.code !== 0) {
      const rawMessage = json.message || `TikTok property verify failed (HTTP ${res.status}).`;
      return {
        ok: false,
        domain,
        status: -1,
        statusLabel: "Unknown",
        message: redactSecret(rawMessage, cfg.businessAppSecret),
      };
    }

    const data = json.data ?? {};
    const status = typeof data["property_status"] === "number" ? data["property_status"] : -1;
    const statusLabel = tikTokPropertyStatusLabel(status);
    return {
      ok: true,
      domain,
      status,
      statusLabel,
      message:
        status === 1
          ? `${domain} is verified! Social Studio can now publish media to TikTok.`
          : `Verification status for ${domain}: ${statusLabel}. Ensure the DNS TXT record has propagated and try again.`,
    };
  } catch (err) {
    const rawMessage =
      err instanceof Error && err.message
        ? `Could not reach TikTok property endpoint: ${err.message}`
        : "Could not reach TikTok property endpoint.";
    return {
      ok: false,
      domain,
      status: -1,
      statusLabel: "Unknown",
      message: redactSecret(rawMessage, cfg.businessAppSecret),
    };
  }
}

export function isBusinessTikTokConfigured(): boolean {
  const cfg = getTikTokRuntimeConfig();
  return Boolean(cfg.businessAppId && cfg.businessAppSecret);
}

export function isTikTokOAuthConfigured(): boolean {
  return isBusinessTikTokConfigured();
}

const ALLOWED_TIKTOK_OAUTH_DOMAINS = [
  "run.app",
  "vercel.app",
  "lovable.app",
  "lovableproject.com",
  "netlify.app",
  "selliboo.com.ng",
  "selliboo.ng",
  "selliboo.app",
  "selliboo.com",
];

function isLocalLoopbackOrigin(rawOrigin: string): boolean {
  try {
    const parsed = new URL(rawOrigin);
    const host = parsed.hostname.toLowerCase();
    return parsed.protocol === "http:" && (host === "localhost" || host === "127.0.0.1");
  } catch {
    return false;
  }
}

function isAllowedTikTokOrigin(rawOrigin: string): boolean {
  try {
    const parsed = new URL(rawOrigin);
    const host = parsed.hostname.toLowerCase();
    const envAppUrl = process.env["APP_URL"]?.trim();
    if (envAppUrl) {
      try {
        const appHost = new URL(envAppUrl).hostname.toLowerCase();
        if (parsed.protocol === "https:" && host === appHost) return true;
      } catch {
        // Ignore malformed APP_URL
      }
    }
    if (parsed.protocol === "https:") {
      return ALLOWED_TIKTOK_OAUTH_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`));
    }
    if (parsed.protocol === "http:") {
      return host === "localhost" || host === "127.0.0.1";
    }
    return false;
  } catch {
    return false;
  }
}

const ALLOWED_TIKTOK_CALLBACK_PATHS = new Set([
  "/api/auth/tiktok/callback",
  "/api/oauth/tiktok/callback",
]);

export function isAllowedTikTokCallbackUri(rawUri: string): boolean {
  try {
    const parsed = new URL(rawUri);
    const cleanPath = parsed.pathname.replace(/\/+$/, "");
    return isAllowedTikTokOrigin(parsed.origin) && ALLOWED_TIKTOK_CALLBACK_PATHS.has(cleanPath);
  } catch {
    return false;
  }
}

export function resolveTikTokRedirectUri(returnOrigin: string = ""): string {
  const configured = process.env["TIKTOK_REDIRECT_URI"]?.trim() || "";
  if (configured) {
    try {
      const parsed = new URL(configured);
      const cleanPath = parsed.pathname.replace(/\/+$/, "");
      if (isAllowedTikTokOrigin(parsed.origin) && ALLOWED_TIKTOK_CALLBACK_PATHS.has(cleanPath)) {
        return `${parsed.origin}${cleanPath}`;
      }
    } catch {
      // Fall through when TIKTOK_REDIRECT_URI is malformed
    }
  }
  if (returnOrigin && isLocalLoopbackOrigin(returnOrigin)) {
    return `${returnOrigin.replace(/\/+$/, "")}/api/auth/tiktok/callback`;
  }
  return TIKTOK_REDIRECT_URI;
}

export function assertRegisteredTikTokRedirectUri(
  outgoingAuthorizeUrl: string,
  expectedRedirectUri: string = resolveTikTokRedirectUri(),
): { ok: true; redirectUri: string } | { ok: false; error: string } {
  if (!isAllowedTikTokCallbackUri(expectedRedirectUri)) {
    return {
      ok: false,
      error: `TikTok redirect_uri must be an allowlisted /api/auth/tiktok/callback URL (expected ${resolveTikTokRedirectUri()}).`,
    };
  }
  try {
    const parsed = new URL(outgoingAuthorizeUrl);
    const actualRedirectUri = parsed.searchParams.get("redirect_uri") ?? "";
    if (actualRedirectUri !== expectedRedirectUri) {
      return {
        ok: false,
        error: `Outgoing TikTok OAuth redirect_uri (${actualRedirectUri || "missing"}) does not match expected URI (${expectedRedirectUri}).`,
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
  accountType?: TikTokAccountType;
  authMode?: TikTokAuthMode;
  redirectUri?: string;
  returnOrigin?: string;
  state: string;
  forcePrompt?: boolean;
}): {
  configured: boolean;
  accountType: TikTokAccountType;
  authMode: TikTokAuthMode;
  apiMode: TikTokApiMode;
  redirectUri: string;
  url?: string;
  error?: string;
} {
  const cfg = getTikTokRuntimeConfig();
  const authMode: TikTokAuthMode = params.authMode === "advertiser" ? "advertiser" : "account_holder";
  const expectedRedirectUri = resolveTikTokRedirectUri(params.returnOrigin ?? "");
  const redirectUri = params.redirectUri ?? expectedRedirectUri;

  if (redirectUri !== expectedRedirectUri || !isAllowedTikTokCallbackUri(redirectUri)) {
    return {
      configured: false,
      accountType: "business",
      authMode,
      apiMode: "business_v1_3",
      redirectUri,
      error: `TikTok redirect_uri validation failed: expected ${expectedRedirectUri}.`,
    };
  }

  if (!cfg.businessAppId || !cfg.businessAppSecret) {
    return {
      configured: false,
      accountType: "business",
      authMode,
      apiMode: "business_v1_3",
      redirectUri,
      error:
        "TikTok for Business is waiting on TIKTOK_BUSINESS_APP_ID and TIKTOK_BUSINESS_APP_SECRET in server Secrets.",
    };
  }

  let outgoing: string;
  if (authMode === "advertiser") {
    let advertiserBase = TIKTOK_ADVERTISER_AUTH_URL;
    if (cfg.advertiserAuthUrl) {
      try {
        const candidate = new URL(cfg.advertiserAuthUrl);
        if (
          candidate.protocol === "https:" &&
          candidate.hostname.toLowerCase() === "business-api.tiktok.com" &&
          candidate.pathname.toLowerCase().includes("/portal/auth")
        ) {
          advertiserBase = `${candidate.origin}${candidate.pathname}`;
        }
      } catch {
        // Fall back to canonical Advertiser Authorization URL
      }
    }
    const advertiserUrl = new URL(advertiserBase);
    advertiserUrl.searchParams.set("app_id", cfg.businessAppId);
    advertiserUrl.searchParams.set("state", params.state);
    advertiserUrl.searchParams.set("redirect_uri", redirectUri);
    outgoing = advertiserUrl.toString();
  } else {
    let authorizeBase = TIKTOK_ACCOUNT_HOLDER_AUTH_URL;
    if (cfg.businessAuthUrl) {
      try {
        const candidate = new URL(cfg.businessAuthUrl);
        const isTikTokHost =
          candidate.protocol === "https:" &&
          (candidate.hostname === "www.tiktok.com" || candidate.hostname === "tiktok.com");
        const isLegacyPortal = candidate.pathname.toLowerCase().includes("/portal/auth");
        if (isTikTokHost && !isLegacyPortal) {
          authorizeBase = `${candidate.origin}${candidate.pathname.replace(/\/+$/, "") || "/"}`;
        }
      } catch {
        // Fall back to canonical Account Holder Authorization URL
      }
    }
    const businessAuthUrl = new URL(authorizeBase);
    businessAuthUrl.searchParams.set("client_key", cfg.businessAppId);
    businessAuthUrl.searchParams.set("scope", cfg.businessScopes);
    businessAuthUrl.searchParams.set("response_type", "code");
    businessAuthUrl.searchParams.set("redirect_uri", redirectUri);
    businessAuthUrl.searchParams.set("state", params.state);
    if (params.forcePrompt !== false) {
      businessAuthUrl.searchParams.set("disable_auto_auth", "1");
    }
    outgoing = businessAuthUrl.toString();
  }

  const verified = assertRegisteredTikTokRedirectUri(outgoing, redirectUri);
  if (!verified.ok) {
    return {
      configured: false,
      accountType: "business",
      authMode,
      apiMode: "business_v1_3",
      redirectUri,
      error: verified.error,
    };
  }

  return {
    configured: true,
    accountType: "business",
    authMode,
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
    return "TikTok redirect URI mismatch. Confirm https://selliboo.com.ng/api/auth/tiktok/callback is registered in your TikTok Business Portal.";
  }
  if (code.includes("scope") || desc.toLowerCase().includes("scope")) {
    return "TikTok Business API rejected a requested permission scope. Ensure your TikTok Business app has the required Business scopes approved and that you are signing in with a TikTok Business Account.";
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
  authMode: TikTokAuthMode;
  accessToken: string;
  refreshToken?: string;
  openId: string;
  advertiserIds?: string[];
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
        authMode: "account_holder",
        accessToken: data.access_token,
        ...(data.refresh_token ? { refreshToken: data.refresh_token } : {}),
        openId,
        ...(Array.isArray(data.advertiser_ids) && data.advertiser_ids.length > 0
          ? { advertiserIds: data.advertiser_ids.map(String).filter(Boolean) }
          : {}),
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

async function exchangeBusinessAdvertiserCode(params: {
  appId: string;
  appSecret: string;
  authCode: string;
}): Promise<TikTokTokenExchangeSuccess | TikTokTokenExchangeFailure> {
  try {
    const res = await fetch("https://business-api.tiktok.com/open_api/v1.3/oauth2/access_token/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        app_id: params.appId,
        secret: params.appSecret,
        auth_code: params.authCode,
      }),
    });
    const json = (await res.json()) as {
      code?: number;
      message?: string;
      data?: {
        access_token?: string;
        advertiser_ids?: Array<string | number>;
        scope?: string | Array<string | number>;
      };
    };

    const data = json.data;
    const advertiserIds = Array.isArray(data?.advertiser_ids)
      ? data.advertiser_ids.map((id) => String(id).trim()).filter(Boolean)
      : [];
    const primaryId = advertiserIds[0] ?? "";

    if (res.ok && json.code === 0 && data?.access_token && primaryId) {
      return {
        ok: true,
        apiMode: "business_v1_3",
        authMode: "advertiser",
        accessToken: data.access_token,
        openId: primaryId,
        advertiserIds,
        // Advertiser API tokens are long-lived (non-expiring until revoked); store 365d display horizon
        expiresInSec: 365 * 86400,
        scopes: parseScopesList(data.scope),
      };
    }

    return {
      ok: false,
      message: json.message
        ? formatTikTokOAuthError(String(json.code ?? ""), json.message)
        : "TikTok Business Advertiser API did not confirm the authorization code.",
    };
  } catch {
    return {
      ok: false,
      message: "Could not reach TikTok Business Advertiser token endpoint.",
    };
  }
}

export async function exchangeTikTokOAuthCode(params: {
  accountType?: TikTokAccountType;
  authMode?: TikTokAuthMode;
  code: string;
  redirectUri?: string;
  returnOrigin?: string;
}): Promise<TikTokTokenExchangeSuccess | TikTokTokenExchangeFailure> {
  const cfg = getTikTokRuntimeConfig();
  const authMode: TikTokAuthMode = params.authMode === "advertiser" ? "advertiser" : "account_holder";
  const expectedRedirectUri = resolveTikTokRedirectUri(params.returnOrigin ?? "");
  const redirectUri = params.redirectUri ?? expectedRedirectUri;

  if (redirectUri !== expectedRedirectUri || !isAllowedTikTokCallbackUri(redirectUri)) {
    return {
      ok: false,
      message: `TikTok redirect URI mismatch during token exchange. Expected ${expectedRedirectUri}.`,
    };
  }

  if (!cfg.businessAppId || !cfg.businessAppSecret) {
    return { ok: false, message: "TikTok Business API credentials are not configured." };
  }
  if (authMode === "advertiser") {
    return exchangeBusinessAdvertiserCode({
      appId: cfg.businessAppId,
      appSecret: cfg.businessAppSecret,
      authCode: params.code,
    });
  }
  return exchangeBusinessAccountCode({
    appId: cfg.businessAppId,
    appSecret: cfg.businessAppSecret,
    authCode: params.code,
    redirectUri,
  });
}

export async function fetchTikTokAdvertiserProfile(params: {
  accessToken: string;
  advertiserIds: string[];
}): Promise<{
  ok: boolean;
  displayName: string;
  advertiserId?: string;
  errorMessage?: string;
}> {
  const ids = params.advertiserIds.map((id) => id.trim()).filter(Boolean);
  if (ids.length === 0) {
    return {
      ok: false,
      displayName: "",
      errorMessage: "No TikTok Advertiser IDs returned.",
    };
  }
  try {
    const url = new URL("https://business-api.tiktok.com/open_api/v1.3/advertiser/info/");
    url.searchParams.set("advertiser_ids", JSON.stringify(ids.slice(0, 10)));
    url.searchParams.set("fields", JSON.stringify(["advertiser_id", "name", "company", "status"]));
    const res = await fetch(url.toString(), {
      headers: { "Access-Token": params.accessToken },
    });
    const json = (await res.json()) as {
      code?: number;
      message?: string;
      data?: {
        list?: Array<{ advertiser_id?: string | number; name?: string; company?: string }>;
      };
    };
    if (res.ok && json.code === 0) {
      const first = Array.isArray(json.data?.list) ? json.data.list[0] : undefined;
      const advertiserId = String(first?.advertiser_id ?? ids[0] ?? "").trim();
      const displayName =
        first?.name?.trim() ||
        first?.company?.trim() ||
        (advertiserId ? `TikTok Advertiser (${advertiserId})` : "TikTok Advertiser");
      return {
        ok: true,
        displayName,
        ...(advertiserId ? { advertiserId } : {}),
      };
    }
    return {
      ok: false,
      displayName: "",
      errorMessage: json.message || "TikTok Advertiser token could not be verified.",
    };
  } catch {
    return {
      ok: false,
      displayName: "",
      errorMessage: "Could not reach TikTok Business Advertiser API.",
    };
  }
}

export async function fetchTikTokUserProfile(params: {
  accessToken: string;
  openId: string;
  apiMode?: TikTokApiMode;
  scopes?: string[];
}): Promise<{
  ok: boolean;
  displayName: string;
  username: string;
  avatarUrl?: string;
  errorMessage?: string;
}> {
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
      data?: { display_name?: string; username?: string; profile_image?: string };
    };
    if (res.ok && json.code === 0 && json.data) {
      const username = json.data.username?.trim().replace(/^@/, "") || "";
      const displayName = json.data.display_name?.trim() || (username ? `@${username}` : "");
      const avatarUrl = json.data.profile_image?.trim() || undefined;
      return {
        ok: true,
        displayName,
        username,
        ...(avatarUrl ? { avatarUrl } : {}),
      };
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

export async function refreshTikTokChannelToken(channel: TenantTikTokChannel): Promise<{
  refreshed: boolean;
  accessToken?: string;
  refreshToken?: string;
  tokenExpiresAt?: string;
  refreshExpiresAt?: string;
  error?: string;
}> {
  if (!channel.refreshToken) {
    return { refreshed: false, error: "No TikTok Business refresh token saved. Please reconnect." };
  }

  const cfg = getTikTokRuntimeConfig();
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
        tokenExpiresAt: new Date(Date.now() + (json.data.expires_in ?? 86400) * 1000).toISOString(),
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
    accountType: "business",
    apiMode: "business_v1_3",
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
        detail: `Handle linked (${label}) · Connect TikTok Business OAuth for live auto-sync`,
        checkedAt: now,
      },
      updatedChannel: channel,
    };
  }
  if (!channel.connected || !channel.accessToken) {
    return {
      health: {
        status: "error",
        detail: "TikTok Business access token missing — click Reconnect.",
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

  if (freshChannel.authMode === "advertiser") {
    const advertiserIds =
      freshChannel.advertiserIds && freshChannel.advertiserIds.length > 0
        ? freshChannel.advertiserIds
        : [freshChannel.openId];
    const advProfile = await fetchTikTokAdvertiserProfile({
      accessToken: freshChannel.accessToken!,
      advertiserIds,
    });
    if (!advProfile.ok) {
      const health: ChannelHealthStatus = {
        status: "error",
        detail: advProfile.errorMessage || "TikTok Business Advertiser token needs reconnection",
        checkedAt: now,
      };
      return {
        health,
        updatedChannel: { ...freshChannel, lastHealthCheck: health },
      };
    }
    const resolvedName =
      advProfile.displayName || freshChannel.displayName || "TikTok Business Advertiser";
    const health: ChannelHealthStatus = {
      status: "healthy",
      detail: `TikTok Business Advertiser API verified (${resolvedName})`,
      checkedAt: now,
    };
    return {
      health,
      updatedChannel: {
        ...freshChannel,
        accountType: "business",
        authMode: "advertiser",
        apiMode: "business_v1_3",
        displayName: resolvedName,
        lastHealthCheck: health,
      },
    };
  }

  const profile = await fetchTikTokUserProfile({
    accessToken: freshChannel.accessToken!,
    openId: freshChannel.openId,
    apiMode: "business_v1_3",
    scopes: freshChannel.scopes ?? ["biz.creator.info"],
  });

  if (!profile.ok) {
    const health: ChannelHealthStatus = {
      status: "error",
      detail: profile.errorMessage || "TikTok Business token needs reconnection",
      checkedAt: now,
    };
    return {
      health,
      updatedChannel: { ...freshChannel, lastHealthCheck: health },
    };
  }

  const resolvedName = profile.displayName || freshChannel.displayName || "TikTok Business Account";
  const health: ChannelHealthStatus = {
    status: "healthy",
    detail: `TikTok Business API verified (${resolvedName})`,
    checkedAt: now,
  };

  return {
    health,
    updatedChannel: {
      ...freshChannel,
      accountType: "business",
      apiMode: "business_v1_3",
      displayName: resolvedName,
      ...(profile.username ? { username: profile.username } : {}),
      ...(profile.avatarUrl ? { avatarUrl: profile.avatarUrl } : {}),
      lastHealthCheck: health,
    },
  };
}

function parseTikTokSignatureHeader(header: string, rawBody: string, secrets: string[]): boolean {
  if (secrets.length === 0) return false;

  const parts = Object.fromEntries(
    header.split(",").map((p) => {
      const [k, ...rest] = p.trim().split("=");
      return [k ?? "", rest.join("=")];
    }),
  ) as Record<string, string>;
  const t = parts["t"] ?? "";
  const sig = (parts["s"] ?? "").toLowerCase();
  if (!t || !sig) return false;

  const ageSec = Math.abs(Date.now() / 1000 - Number(t));
  if (!Number.isFinite(ageSec) || ageSec > 600) return false;

  return secrets.some((secret) => {
    const expected = crypto.createHmac("sha256", secret).update(`${t}.${rawBody}`).digest("hex");
    return safeTimingEqual(sig, expected);
  });
}

export function verifyTikTokWebhookSignature(header: string, rawBody: string): boolean {
  const cfg = getTikTokRuntimeConfig();
  return parseTikTokSignatureHeader(header, rawBody, [cfg.businessAppSecret].filter(Boolean));
}

export function verifyTikTokBusinessWebhookSignature(header: string, rawBody: string): boolean {
  return verifyTikTokWebhookSignature(header, rawBody);
}

export interface TikTokBusinessVideoSummary {
  itemId: string;
  caption: string;
  mediaUrl?: string | undefined;
  shareUrl?: string | undefined;
  createdAt?: string | undefined;
  views?: number | undefined;
  likes?: number | undefined;
  comments?: number | undefined;
  shares?: number | undefined;
}

export async function fetchTikTokBusinessVideos(
  channel: TenantTikTokChannel,
  options?: { maxCount?: number },
): Promise<{
  ok: boolean;
  videos: TikTokBusinessVideoSummary[];
  reason?: string;
  updatedChannel?: TenantTikTokChannel;
}> {
  if (!channel.connected || !channel.accessToken) {
    return {
      ok: false,
      videos: [],
      reason: "Connect your TikTok Business account in Settings to sync videos.",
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
      videos: [],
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
        "share_url",
        "thumbnail_url",
        "create_time",
        "video_views",
        "likes",
        "comments",
        "shares",
      ]),
    );
    videoUrl.searchParams.set(
      "max_count",
      String(Math.min(20, Math.max(1, options?.maxCount ?? 15))),
    );

    const res = await fetch(videoUrl.toString(), {
      headers: { "Access-Token": freshChannel.accessToken! },
    });
    const json = (await res.json()) as {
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
          share_url?: string;
          thumbnail_url?: string;
          cover_image_url?: string;
          create_time?: number | string;
          video_views?: number;
          likes?: number;
          comments?: number;
          shares?: number;
        }>;
      };
    };

    if (!res.ok || json.code !== 0) {
      return {
        ok: false,
        videos: [],
        reason:
          json.message ||
          "Could not load TikTok Business videos. Confirm video.list permission is approved.",
        ...(didMutate ? { updatedChannel: freshChannel } : {}),
      };
    }

    const rawVideos = Array.isArray(json.data?.videos) ? json.data.videos : [];
    const videos: TikTokBusinessVideoSummary[] = [];
    for (const v of rawVideos) {
      const itemId = String(v.item_id ?? v.video_id ?? v.id ?? "").trim();
      if (!itemId) continue;
      const caption = String(v.caption ?? v.title ?? v.video_description ?? "").trim();
      const mediaUrl = String(v.thumbnail_url ?? v.cover_image_url ?? "").trim() || undefined;
      const shareUrl = String(v.share_url ?? "").trim() || undefined;
      const createdAt = parseTikTokEpochToIso(v.create_time);
      videos.push({
        itemId,
        caption,
        ...(mediaUrl ? { mediaUrl } : {}),
        ...(shareUrl ? { shareUrl } : {}),
        ...(createdAt ? { createdAt } : {}),
        ...(typeof v.video_views === "number"
          ? { views: Math.max(0, Math.round(v.video_views)) }
          : {}),
        ...(typeof v.likes === "number" ? { likes: Math.max(0, Math.round(v.likes)) } : {}),
        ...(typeof v.comments === "number"
          ? { comments: Math.max(0, Math.round(v.comments)) }
          : {}),
        ...(typeof v.shares === "number" ? { shares: Math.max(0, Math.round(v.shares)) } : {}),
      });
    }

    return {
      ok: true,
      videos,
      ...(didMutate ? { updatedChannel: freshChannel } : {}),
    };
  } catch {
    return {
      ok: false,
      videos: [],
      reason: "Could not reach TikTok Business video list API.",
      ...(didMutate ? { updatedChannel: freshChannel } : {}),
    };
  }
}

export async function publishTikTokBusinessVideo(params: {
  channel: TenantTikTokChannel;
  videoUrl: string;
  caption?: string | undefined;
  disableComment?: boolean | undefined;
  disableDuet?: boolean | undefined;
  disableStitch?: boolean | undefined;
  isBrandOrganic?: boolean | undefined;
  isBrandedContent?: boolean | undefined;
}): Promise<{
  ok: boolean;
  shareId?: string | undefined;
  itemId?: string | undefined;
  reason?: string | undefined;
  updatedChannel?: TenantTikTokChannel | undefined;
}> {
  if (!params.channel.connected || !params.channel.accessToken) {
    return {
      ok: false,
      reason: "Connect your TikTok Business account via OAuth in Settings to publish videos.",
    };
  }

  const {
    channel: freshChannel,
    didMutate,
    refreshError,
  } = await ensureFreshTikTokChannel(params.channel);
  if (refreshError && !freshChannel.accessToken) {
    return {
      ok: false,
      reason: refreshError,
      ...(didMutate ? { updatedChannel: freshChannel } : {}),
    };
  }

  try {
    const res = await fetch(
      "https://business-api.tiktok.com/open_api/v1.3/business/video/publish/",
      {
        method: "POST",
        headers: {
          "Access-Token": freshChannel.accessToken!,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          business_id: freshChannel.openId,
          video_url: params.videoUrl,
          post_info: {
            caption: (params.caption || "").slice(0, 2200),
            disable_comment: Boolean(params.disableComment),
            disable_duet: Boolean(params.disableDuet),
            disable_stitch: Boolean(params.disableStitch),
            is_brand_organic: Boolean(params.isBrandOrganic),
            is_branded_content: Boolean(params.isBrandedContent),
          },
        }),
      },
    );
    const json = (await res.json()) as {
      code?: number;
      message?: string;
      data?: {
        share_id?: string;
        item_id?: string;
        publish_id?: string;
      };
    };

    const shareId = json.data?.share_id || json.data?.publish_id || undefined;
    const itemId = json.data?.item_id || shareId;
    if (res.ok && json.code === 0 && itemId) {
      return {
        ok: true,
        itemId,
        ...(shareId ? { shareId } : {}),
        ...(didMutate ? { updatedChannel: freshChannel } : {}),
      };
    }

    return {
      ok: false,
      reason:
        json.message ||
        "TikTok Business API could not publish the video. Confirm video.publish scope and public MP4 URL.",
      ...(didMutate ? { updatedChannel: freshChannel } : {}),
    };
  } catch {
    return {
      ok: false,
      reason: "Could not reach TikTok Business video publish endpoint.",
      ...(didMutate ? { updatedChannel: freshChannel } : {}),
    };
  }
}

export async function publishTikTokBusinessPhoto(params: {
  channel: TenantTikTokChannel;
  photoUrls: string[];
  caption?: string | undefined;
  disableComment?: boolean | undefined;
  photoCoverIndex?: number | undefined;
  isBrandOrganic?: boolean | undefined;
  isBrandedContent?: boolean | undefined;
}): Promise<{
  ok: boolean;
  shareId?: string | undefined;
  itemId?: string | undefined;
  reason?: string | undefined;
  updatedChannel?: TenantTikTokChannel | undefined;
}> {
  if (!params.channel.connected || !params.channel.accessToken) {
    return {
      ok: false,
      reason: "Connect your TikTok Business account via OAuth in Settings to publish photo posts.",
    };
  }

  const {
    channel: freshChannel,
    didMutate,
    refreshError,
  } = await ensureFreshTikTokChannel(params.channel);
  if (refreshError && !freshChannel.accessToken) {
    return {
      ok: false,
      reason: refreshError,
      ...(didMutate ? { updatedChannel: freshChannel } : {}),
    };
  }

  try {
    const res = await fetch(
      "https://business-api.tiktok.com/open_api/v1.3/business/photo/publish/",
      {
        method: "POST",
        headers: {
          "Access-Token": freshChannel.accessToken!,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          business_id: freshChannel.openId,
          photo_images: params.photoUrls,
          photo_cover_index: params.photoCoverIndex ?? 0,
          post_info: {
            caption: (params.caption || "").slice(0, 2200),
            disable_comment: Boolean(params.disableComment),
            auto_add_music: true,
            is_brand_organic: Boolean(params.isBrandOrganic),
            is_branded_content: Boolean(params.isBrandedContent),
          },
        }),
      },
    );
    const json = (await res.json()) as {
      code?: number;
      message?: string;
      data?: {
        share_id?: string;
        item_id?: string;
        publish_id?: string;
      };
    };

    const shareId = json.data?.share_id || json.data?.publish_id || undefined;
    const itemId = json.data?.item_id || shareId;
    if (res.ok && json.code === 0 && itemId) {
      return {
        ok: true,
        itemId,
        ...(shareId ? { shareId } : {}),
        ...(didMutate ? { updatedChannel: freshChannel } : {}),
      };
    }

    return {
      ok: false,
      reason:
        json.message ||
        "TikTok Business API could not publish the photo post. Confirm video.publish scope and public HTTPS image URL.",
      ...(didMutate ? { updatedChannel: freshChannel } : {}),
    };
  } catch {
    return {
      ok: false,
      reason: "Could not reach TikTok Business photo publish endpoint.",
      ...(didMutate ? { updatedChannel: freshChannel } : {}),
    };
  }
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

  if (params.channel.accountType !== "business" && params.channel.apiMode !== "business_v1_3") {
    return {
      delivered: false,
      provider: "tiktok_manual",
      reason: "TikTok Business API connection required to post automatic comment replies.",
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
  providerMessageId?: string | undefined;
  errorCode?: string | undefined;
  reconnectRequired?: boolean | undefined;
  reason?: string | undefined;
  updatedChannel?: TenantTikTokChannel | undefined;
}> {
  if (!params.channel.connected || !params.channel.accessToken) {
    return {
      delivered: false,
      provider: "tiktok_manual",
      errorCode: "tiktok_disconnected",
      reconnectRequired: true,
      reason: "Connect your TikTok Business account in Settings to send replies.",
    };
  }

  if (params.channel.authMode === "advertiser") {
    return {
      delivered: false,
      provider: "tiktok_manual",
      errorCode: "tiktok_advertiser_dm_unsupported",
      reconnectRequired: true,
      reason:
        "TikTok Advertiser authorization cannot send Business DMs. Reconnect TikTok Business in Account Holder mode in Settings → Channels.",
    };
  }

  if (params.channel.accountType !== "business" && params.channel.apiMode !== "business_v1_3") {
    return {
      delivered: false,
      provider: "tiktok_manual",
      errorCode: "tiktok_business_required",
      reconnectRequired: true,
      reason:
        "TikTok Business API connection required to send TikTok DMs. Message saved — copy & send manually.",
    };
  }

  if (!params.recipientId) {
    return {
      delivered: false,
      provider: "tiktok_manual",
      errorCode: "tiktok_recipient_unlinked",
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
          recipient_type: "CONVERSATION",
          recipient: params.recipientId,
          message_type: "TEXT",
          text: { body: params.text },
        }),
      },
    );
    const json = (await res.json()) as {
      code?: number;
      message?: string;
      data?: { message_id?: string };
    };
    if (res.ok && json.code === 0) {
      return {
        delivered: true,
        provider: "tiktok_business_api",
        ...(json.data?.message_id ? { providerMessageId: String(json.data.message_id) } : {}),
        ...(didMutate ? { updatedChannel: freshChannel } : {}),
      };
    }

    const msg = json.message || "";
    const lower = msg.toLowerCase();
    const isAuthError =
      json.code === 40100 ||
      json.code === 40101 ||
      json.code === 40102 ||
      json.code === 40105 ||
      lower.includes("access token") ||
      lower.includes("token expired") ||
      lower.includes("invalid token") ||
      lower.includes("unauthorized");
    const isScopeError = lower.includes("scope") || lower.includes("permission");

    return {
      delivered: false,
      provider: "tiktok_manual",
      errorCode: isAuthError
        ? "tiktok_token_expired"
        : isScopeError
          ? "tiktok_scope_missing"
          : "tiktok_send_failed",
      ...(isAuthError || isScopeError ? { reconnectRequired: true } : {}),
      reason:
        msg ||
        "TikTok Business DM API requires an active buyer conversation window. Message saved — copy and send manually.",
      ...(didMutate ? { updatedChannel: freshChannel } : {}),
    };
  } catch {
    return {
      delivered: false,
      provider: "tiktok_manual",
      errorCode: "tiktok_network_error",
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
        "Connect a TikTok Business account in Settings to auto-fetch live post comments, or use Log comment.",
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
