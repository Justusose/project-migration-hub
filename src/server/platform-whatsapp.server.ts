import crypto from "node:crypto";
import { META_GRAPH_API_VERSION } from "../lib/meta-permissions";
import { redactSensitiveDiagnosticText } from "../lib/meta-capabilities";
import { normalizeNigerianWhatsApp } from "../lib/storefront-types";

/**
 * Selliboo Platform-Owned Operational WhatsApp Service.
 *
 * STRICT ISOLATION BOUNDARY:
 * This module owns Selliboo's platform-level WhatsApp Cloud API credentials.
 * It MUST ONLY be invoked for authorized Selliboo operational communications
 * (security alerts, billing/platform notices, admin notifications, or platform
 * onboarding verification). Merchant-facing messaging, receipts, follow-ups,
 * inbox replies, webhook media downloads, health checks, and template sync
 * MUST NEVER import or fall back to this service.
 */

export const PLATFORM_WHATSAPP_ALLOWED_PURPOSES = [
  "platform_security_alert",
  "platform_billing_notice",
  "platform_system_alert",
  "platform_admin_notification",
  "platform_onboarding_verification",
] as const;

export type PlatformWhatsAppOperationalPurpose =
  (typeof PLATFORM_WHATSAPP_ALLOWED_PURPOSES)[number];

const ALLOWED_PURPOSE_SET = new Set<string>(PLATFORM_WHATSAPP_ALLOWED_PURPOSES);

export type PlatformWhatsAppCallerAuthorization =
  | { kind: "super_admin"; email: string }
  | { kind: "system_job"; jobName: string };

interface PlatformWhatsAppCredentialSet {
  accessToken: string;
  wabaId: string;
  phoneNumberId: string;
}

function readRawPlatformEnv(): {
  tokens: string[];
  phoneNumberIds: string[];
  wabaIds: string[];
  active: { accessToken: string; phoneNumberId: string; wabaId: string };
} {
  const platformToken = process.env["PLATFORM_WHATSAPP_ACCESS_TOKEN"]?.trim() ?? "";
  const legacyToken = process.env["WHATSAPP_ACCESS_TOKEN"]?.trim() ?? "";
  const platformPhoneId = process.env["PLATFORM_WHATSAPP_PHONE_NUMBER_ID"]?.trim() ?? "";
  const legacyPhoneId = process.env["WHATSAPP_PHONE_NUMBER_ID"]?.trim() ?? "";
  const platformWabaId = process.env["PLATFORM_WHATSAPP_WABA_ID"]?.trim() ?? "";
  const legacyWabaId = process.env["WHATSAPP_WABA_ID"]?.trim() ?? "";

  const tokens = Array.from(new Set([platformToken, legacyToken].filter(Boolean)));
  const phoneNumberIds = Array.from(new Set([platformPhoneId, legacyPhoneId].filter(Boolean)));
  const wabaIds = Array.from(new Set([platformWabaId, legacyWabaId].filter(Boolean)));

  return {
    tokens,
    phoneNumberIds,
    wabaIds,
    active: {
      accessToken: platformToken || legacyToken,
      phoneNumberId: platformPhoneId || legacyPhoneId,
      wabaId: platformWabaId || legacyWabaId,
    },
  };
}

function constantTimeEquals(a: string, b: string): boolean {
  if (!a || !b) return false;
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function resolvePlatformCredentialSet():
  | { ok: true; credentials: PlatformWhatsAppCredentialSet }
  | { ok: false; missingFields: Array<"accessToken" | "wabaId" | "phoneNumberId"> } {
  const { active } = readRawPlatformEnv();
  const missingFields: Array<"accessToken" | "wabaId" | "phoneNumberId"> = [];
  if (!active.accessToken) missingFields.push("accessToken");
  if (!active.wabaId) missingFields.push("wabaId");
  if (!active.phoneNumberId) missingFields.push("phoneNumberId");
  if (missingFields.length > 0) {
    return { ok: false, missingFields };
  }
  return {
    ok: true,
    credentials: active,
  };
}

/**
 * Returns true only when Selliboo's complete platform operational WhatsApp
 * credential set (`accessToken`, `wabaId`, `phoneNumberId`) is configured.
 * Intended strictly for super-admin diagnostics and platform services.
 */
export function isPlatformWhatsAppConfigured(): boolean {
  return resolvePlatformCredentialSet().ok;
}

/**
 * Constant-time check allowing the merchant credential validator to reject
 * any merchant record or request that attempts to use or reuse Selliboo's
 * platform-owned WhatsApp access token or phone number ID, without exposing
 * secret values.
 */
export function matchesPlatformWhatsAppCredential(candidate: {
  accessToken?: string | null | undefined;
  phoneNumberId?: string | null | undefined;
}): {
  matchesToken: boolean;
  matchesPhoneNumberId: boolean;
  matchesAny: boolean;
} {
  const env = readRawPlatformEnv();
  const cleanToken = (candidate.accessToken ?? "").trim();
  const cleanPhoneId = (candidate.phoneNumberId ?? "").trim();

  const matchesToken = Boolean(
    cleanToken && env.tokens.some((platformTok) => constantTimeEquals(cleanToken, platformTok)),
  );
  const matchesPhoneNumberId = Boolean(
    cleanPhoneId &&
      env.phoneNumberIds.some((platformPhone) => constantTimeEquals(cleanPhoneId, platformPhone)),
  );

  return {
    matchesToken,
    matchesPhoneNumberId,
    matchesAny: matchesToken || matchesPhoneNumberId,
  };
}

function isCallerAuthorized(auth: PlatformWhatsAppCallerAuthorization | undefined): boolean {
  if (!auth) return false;
  if (auth.kind === "super_admin") {
    return Boolean(auth.email && auth.email.trim().includes("@"));
  }
  if (auth.kind === "system_job") {
    return Boolean(auth.jobName && auth.jobName.trim().length >= 2);
  }
  return false;
}

/**
 * Sends a WhatsApp message using Selliboo's platform-owned operational account.
 * Rejects calls without an allowlisted operational purpose, explicit internal
 * caller authorization, and a complete platform credential tuple.
 */
export async function sendPlatformOperationalWhatsAppText(params: {
  purpose: PlatformWhatsAppOperationalPurpose;
  authorizedBy: PlatformWhatsAppCallerAuthorization;
  recipientPhone: string;
  text: string;
}): Promise<{
  sent: boolean;
  messageId?: string | undefined;
  code?: string | undefined;
  error?: string | undefined;
}> {
  if (!ALLOWED_PURPOSE_SET.has(params.purpose)) {
    return {
      sent: false,
      code: "platform_whatsapp_purpose_denied",
      error: "Unauthorized operational purpose for platform WhatsApp messaging.",
    };
  }
  if (!isCallerAuthorized(params.authorizedBy)) {
    return {
      sent: false,
      code: "platform_whatsapp_caller_unauthorized",
      error: "Explicit super-admin or system-job authorization is required.",
    };
  }

  const credRes = resolvePlatformCredentialSet();
  if (!credRes.ok) {
    return {
      sent: false,
      code: "platform_whatsapp_not_configured",
      error: `Platform operational WhatsApp credentials are incomplete (missing: ${credRes.missingFields.join(", ")}).`,
    };
  }

  const recipientDigits = normalizeNigerianWhatsApp(params.recipientPhone);
  const cleanText = params.text.trim();
  if (!recipientDigits || !cleanText || cleanText.length > 4096) {
    return {
      sent: false,
      code: "platform_whatsapp_invalid_payload",
      error: "Provide a valid recipient phone number and message text (1–4096 chars).",
    };
  }

  const { accessToken, phoneNumberId } = credRes.credentials;
  try {
    const res = await fetch(
      `https://graph.facebook.com/${META_GRAPH_API_VERSION}/${encodeURIComponent(phoneNumberId)}/messages`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          messaging_product: "whatsapp",
          to: recipientDigits,
          type: "text",
          text: { body: cleanText },
        }),
      },
    );
    const json = (await res.json()) as {
      messages?: Array<{ id?: string }>;
      error?: { message?: string; code?: number };
    };
    if (res.ok) {
      return {
        sent: true,
        ...(json.messages?.[0]?.id ? { messageId: json.messages[0].id } : {}),
      };
    }
    return {
      sent: false,
      code: "platform_whatsapp_delivery_failed",
      error: redactSensitiveDiagnosticText(
        json.error?.message || `Platform WhatsApp delivery failed (HTTP ${res.status}).`,
      ),
    };
  } catch (err) {
    return {
      sent: false,
      code: "platform_whatsapp_network_error",
      error: redactSensitiveDiagnosticText(
        err instanceof Error ? err.message : "Could not reach Meta WhatsApp Cloud API.",
      ),
    };
  }
}
