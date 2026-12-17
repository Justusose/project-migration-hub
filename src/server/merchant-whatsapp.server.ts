import { redactSensitiveDiagnosticText } from "../lib/meta-capabilities";
import {
  buildMetaReconnectUrl,
  checkMetaCapabilityAccess,
  classifyMetaGraphError,
  META_GRAPH_API_VERSION,
  type MetaChannelCapabilitySnapshot,
} from "../lib/meta-permissions";
import { normalizeNigerianWhatsApp } from "../lib/storefront-types";
import { getTenantMetaConnectionsOverview } from "./meta-platform.server";
import { recordMetaGraphErrorIntoSnapshot } from "./meta-permissions.server";
import { matchesPlatformWhatsAppCredential } from "./platform-whatsapp.server";
import {
  findOtherTenantUsingWhatsAppPhone,
  getTenantChannels,
  type TenantSocialChannels,
  type TenantWhatsAppChannel,
} from "./storefront-store.server";

/**
 * Isolated Merchant WhatsApp Credential-Set Validator & Cloud API Client.
 *
 * ZERO GLOBAL CREDENTIAL FALLBACK:
 * Every merchant-facing WhatsApp operation validates `(accessToken, wabaId, phoneNumberId)`
 * as a single cohesive, tenant-owned credential set. It never reads or falls back to
 * global platform WhatsApp environment variables, and actively rejects any merchant
 * record attempting to reuse Selliboo's platform operational credentials.
 */

export interface AuthorizedMerchantWhatsAppCredentials {
  merchantId: string;
  accessToken: string;
  wabaId: string;
  phoneNumberId: string;
  displayPhone: string;
  connectionMode: "oauth" | "manual";
  capabilitiesSnapshot?: MetaChannelCapabilitySnapshot | undefined;
}

export type MerchantWhatsAppCredentialFailureCode =
  | "wa_not_connected"
  | "wa_easy_link_mode"
  | "wa_credential_set_incomplete"
  | "wa_platform_credential_forbidden"
  | "meta_asset_conflict"
  | "wa_credential_set_mismatch"
  | "meta_permission_missing"
  | "meta_permission_declined"
  | "meta_token_revoked"
  | "meta_token_expired";

export type MerchantWhatsAppCredentialResolution =
  | {
      ok: true;
      cloudApiConfigured: true;
      credentials: AuthorizedMerchantWhatsAppCredentials;
    }
  | {
      ok: false;
      cloudApiConfigured: false;
      blocked: boolean;
      code: MerchantWhatsAppCredentialFailureCode;
      error: string;
      missingFields?: Array<"accessToken" | "wabaId" | "phoneNumberId"> | undefined;
      missingPermissions?: string[] | undefined;
      declinedPermissions?: string[] | undefined;
      reconnectUrl?: string | undefined;
    };

/**
 * Fast synchronous check indicating whether a merchant's WhatsApp channel
 * holds a complete, non-platform `(accessToken, wabaId, phoneNumberId)` set.
 * Never checks global platform environment variables for fallback availability.
 */
export function hasCompleteMerchantWhatsAppCredentialSet(
  wa: TenantWhatsAppChannel | null | undefined,
): boolean {
  if (!wa?.connected || wa.connectionMode === "easy") return false;
  const accessToken = wa.accessToken?.trim() ?? "";
  const wabaId = wa.wabaId?.trim() ?? "";
  const phoneNumberId = wa.phoneNumberId?.trim() ?? "";
  if (!accessToken || !wabaId || !phoneNumberId) return false;
  if (matchesPlatformWhatsAppCredential({ accessToken, phoneNumberId }).matchesAny) {
    return false;
  }
  return true;
}

/**
 * Validates that a merchant's WhatsApp `accessToken`, `wabaId`, and `phoneNumberId`
 * form one complete, authorized, non-platform credential set belonging exclusively
 * to `userId`.
 */
export async function resolveAuthorizedMerchantWhatsAppCredentials(
  userId: string,
  options?: {
    channels?: TenantSocialChannels | null | undefined;
    requireMessagingCapability?: boolean | undefined;
  },
): Promise<MerchantWhatsAppCredentialResolution> {
  const cleanUserId = (userId || "").trim();
  if (!cleanUserId) {
    return {
      ok: false,
      cloudApiConfigured: false,
      blocked: false,
      code: "wa_not_connected",
      error: "Merchant workspace identifier is required for WhatsApp Cloud API access.",
    };
  }

  const tenantCh =
    options?.channels !== undefined ? options.channels : await getTenantChannels(cleanUserId);
  const wa = tenantCh?.whatsapp;

  if (!wa?.connected) {
    return {
      ok: false,
      cloudApiConfigured: false,
      blocked: false,
      code: "wa_not_connected",
      error: "Connect your own WhatsApp Business Cloud API account in Settings → Channels.",
    };
  }

  if (wa.connectionMode === "easy") {
    return {
      ok: false,
      cloudApiConfigured: false,
      blocked: false,
      code: "wa_easy_link_mode",
      error:
        "WhatsApp is in Easy Link Mode. Connect your WhatsApp Business Account (WABA ID, Phone Number ID, and Access Token) for Cloud API messaging.",
    };
  }

  const accessToken = wa.accessToken?.trim() ?? "";
  const wabaId = wa.wabaId?.trim() ?? "";
  const phoneNumberId = wa.phoneNumberId?.trim() ?? "";

  const missingFields: Array<"accessToken" | "wabaId" | "phoneNumberId"> = [];
  if (!accessToken) missingFields.push("accessToken");
  if (!wabaId) missingFields.push("wabaId");
  if (!phoneNumberId) missingFields.push("phoneNumberId");

  if (missingFields.length > 0) {
    const labels: Record<"accessToken" | "wabaId" | "phoneNumberId", string> = {
      accessToken: "Access Token",
      wabaId: "WABA ID",
      phoneNumberId: "Phone Number ID",
    };
    return {
      ok: false,
      cloudApiConfigured: false,
      blocked: false,
      code: "wa_credential_set_incomplete",
      missingFields,
      error: `WhatsApp Cloud API credentials are incomplete for this workspace (missing: ${missingFields.map((f) => labels[f]).join(", ")}). Reconnect WhatsApp in Settings → Channels.`,
      reconnectUrl: buildMetaReconnectUrl("whatsapp", ["wa_messaging"]),
    };
  }

  // Defense-in-depth: refuse any merchant record carrying Selliboo's platform operational credentials.
  const platformMatch = matchesPlatformWhatsAppCredential({ accessToken, phoneNumberId });
  if (platformMatch.matchesAny) {
    return {
      ok: false,
      cloudApiConfigured: false,
      blocked: true,
      code: "wa_platform_credential_forbidden",
      error:
        "This workspace cannot use Selliboo's platform WhatsApp credentials. Connect your own WhatsApp Business Account, Phone Number ID, and Access Token in Settings → Channels.",
      reconnectUrl: buildMetaReconnectUrl("whatsapp", ["wa_messaging"]),
    };
  }

  // Ensure the WhatsApp Phone Number ID is not actively owned by a different merchant workspace.
  const otherOwner = await findOtherTenantUsingWhatsAppPhone(phoneNumberId, cleanUserId);
  if (otherOwner) {
    return {
      ok: false,
      cloudApiConfigured: false,
      blocked: true,
      code: "meta_asset_conflict",
      error:
        "This WhatsApp Phone Number ID is bound to another Selliboo workspace. Reconnect your own WhatsApp Business number in Settings → Channels.",
      reconnectUrl: buildMetaReconnectUrl("whatsapp", ["wa_messaging"]),
    };
  }

  // Ensure capability snapshot asset binding matches the active phoneNumberId when recorded.
  if (
    wa.capabilitiesSnapshot?.assetId &&
    wa.capabilitiesSnapshot.assetId.trim() !== phoneNumberId
  ) {
    return {
      ok: false,
      cloudApiConfigured: false,
      blocked: true,
      code: "wa_credential_set_mismatch",
      error:
        "Saved WhatsApp permission snapshot does not match the active Phone Number ID. Reconnect WhatsApp in Settings → Channels to re-verify ownership.",
      reconnectUrl: buildMetaReconnectUrl("whatsapp", ["wa_messaging"]),
    };
  }

  // Ensure discovered/connected Meta asset registry agrees on `(userId, wabaId, phoneNumberId)`.
  const overview = await getTenantMetaConnectionsOverview(cleanUserId).catch(() => null);
  const matchingAsset = overview?.assets.find(
    (a) => a.assetType === "whatsapp_waba" && a.assetId.trim() === phoneNumberId,
  );
  if (matchingAsset) {
    if (matchingAsset.userId !== cleanUserId) {
      return {
        ok: false,
        cloudApiConfigured: false,
        blocked: true,
        code: "meta_asset_conflict",
        error: "WhatsApp asset ownership mismatch for this workspace.",
        reconnectUrl: buildMetaReconnectUrl("whatsapp", ["wa_messaging"]),
      };
    }
    const assetWaba = matchingAsset.wabaId?.trim() ?? "";
    if (assetWaba && assetWaba !== wabaId) {
      return {
        ok: false,
        cloudApiConfigured: false,
        blocked: true,
        code: "wa_credential_set_mismatch",
        error:
          "WhatsApp Phone Number ID and WABA ID do not belong to the same connected asset set. Reconnect WhatsApp in Settings → Channels.",
        reconnectUrl: buildMetaReconnectUrl("whatsapp", ["wa_messaging"]),
      };
    }
  }

  // Enforce verified Meta messaging permission gate when requested.
  if (options?.requireMessagingCapability !== false && wa.capabilitiesSnapshot) {
    const gate = checkMetaCapabilityAccess({
      snapshot: wa.capabilitiesSnapshot,
      channel: "whatsapp",
      capability: "wa_messaging",
    });
    if (!gate.allowed) {
      const code: MerchantWhatsAppCredentialFailureCode =
        gate.details.code === "meta_permission_declined" ||
        gate.details.code === "meta_token_revoked" ||
        gate.details.code === "meta_token_expired"
          ? gate.details.code
          : "meta_permission_missing";
      return {
        ok: false,
        cloudApiConfigured: false,
        blocked: true,
        code,
        error: gate.details.error,
        missingPermissions: gate.details.missingPermissions,
        declinedPermissions: gate.details.declinedPermissions,
        reconnectUrl: gate.details.reconnectUrl,
      };
    }
  }

  return {
    ok: true,
    cloudApiConfigured: true,
    credentials: {
      merchantId: cleanUserId,
      accessToken,
      wabaId,
      phoneNumberId,
      displayPhone: wa.displayPhone || phoneNumberId,
      connectionMode: wa.connectionMode === "oauth" ? "oauth" : "manual",
      ...(wa.capabilitiesSnapshot ? { capabilitiesSnapshot: wa.capabilitiesSnapshot } : {}),
    },
  };
}

/**
 * Resolves the parent WhatsApp Business Account ID (`wabaId`) for a WhatsApp
 * Phone Number ID using the merchant's own Meta token. Checks the phone node
 * first, then business WABA edges so a Business Portfolio ID is never mistaken
 * for a WABA ID during webhook subscriptions.
 */
export async function resolveWhatsAppWabaIdFromGraph(params: {
  accessToken: string;
  phoneNumberId?: string | undefined;
  businessId?: string | undefined;
  expectedWabaId?: string | undefined;
  apiVersion?: string | undefined;
}): Promise<{ wabaId: string | null; responseHeaders?: Headers | undefined }> {
  const accessToken = params.accessToken.trim();
  const phoneNumberId = params.phoneNumberId?.trim() ?? "";
  const businessId = params.businessId?.trim() ?? "";
  const expectedWabaId = params.expectedWabaId?.trim() ?? "";
  const apiVersion = params.apiVersion ?? META_GRAPH_API_VERSION;

  if (!accessToken || (!phoneNumberId && !businessId && !expectedWabaId)) {
    return { wabaId: null };
  }

  let lastHeaders: Headers | undefined;

  if (phoneNumberId) {
    try {
      const phoneRes = await fetch(
        `https://graph.facebook.com/${apiVersion}/${encodeURIComponent(phoneNumberId)}?fields=id,whatsapp_business_account`,
        { headers: { Authorization: `Bearer ${accessToken}` } },
      );
      lastHeaders = phoneRes.headers;
      const phoneJson = (await phoneRes.json().catch(() => ({}))) as {
        whatsapp_business_account?: { id?: string };
      };
      const directWaba = phoneJson.whatsapp_business_account?.id?.trim() ?? "";
      if (phoneRes.ok && directWaba && directWaba !== phoneNumberId) {
        return { wabaId: directWaba, responseHeaders: phoneRes.headers };
      }
    } catch {
      // Continue to business edge lookups
    }
  }

  const findWabaInList = (
    wabas: Array<{ id?: string; phone_numbers?: { data?: Array<{ id?: string }> } }> | undefined,
  ): string | null => {
    for (const w of wabas ?? []) {
      const wid = w.id?.trim() ?? "";
      if (!wid) continue;
      if (phoneNumberId) {
        if ((w.phone_numbers?.data ?? []).some((p) => p.id?.trim() === phoneNumberId)) {
          return wid;
        }
      } else {
        return wid;
      }
    }
    return null;
  };

  if (businessId) {
    for (const edge of ["owned_whatsapp_business_accounts", "client_whatsapp_business_accounts"]) {
      try {
        const edgeRes = await fetch(
          `https://graph.facebook.com/${apiVersion}/${encodeURIComponent(businessId)}/${edge}?fields=id,phone_numbers{id}`,
          { headers: { Authorization: `Bearer ${accessToken}` } },
        );
        lastHeaders = edgeRes.headers;
        const edgeJson = (await edgeRes.json().catch(() => ({}))) as {
          data?: Array<{ id?: string; phone_numbers?: { data?: Array<{ id?: string }> } }>;
        };
        if (edgeRes.ok) {
          const matched = findWabaInList(edgeJson.data);
          if (matched) return { wabaId: matched, responseHeaders: edgeRes.headers };
        }
      } catch {
        // Try next edge
      }
    }
  }

  if (phoneNumberId) {
    try {
      const bizRes = await fetch(
        `https://graph.facebook.com/${apiVersion}/me/businesses?fields=id,owned_whatsapp_business_accounts{id,phone_numbers{id}},client_whatsapp_business_accounts{id,phone_numbers{id}}`,
        { headers: { Authorization: `Bearer ${accessToken}` } },
      );
      lastHeaders = bizRes.headers;
      const bizJson = (await bizRes.json().catch(() => ({}))) as {
        data?: Array<{
          id?: string;
          owned_whatsapp_business_accounts?: {
            data?: Array<{ id?: string; phone_numbers?: { data?: Array<{ id?: string }> } }>;
          };
          client_whatsapp_business_accounts?: {
            data?: Array<{ id?: string; phone_numbers?: { data?: Array<{ id?: string }> } }>;
          };
        }>;
      };
      if (bizRes.ok) {
        for (const biz of bizJson.data ?? []) {
          const matched =
            findWabaInList(biz.owned_whatsapp_business_accounts?.data) ??
            findWabaInList(biz.client_whatsapp_business_accounts?.data);
          if (matched) return { wabaId: matched, responseHeaders: bizRes.headers };
        }
      }
    } catch {
      // Ignore fallback error
    }

    try {
      const assignedRes = await fetch(
        `https://graph.facebook.com/${apiVersion}/me/assigned_whatsapp_business_accounts?fields=id,phone_numbers{id}`,
        { headers: { Authorization: `Bearer ${accessToken}` } },
      );
      lastHeaders = assignedRes.headers;
      const assignedJson = (await assignedRes.json().catch(() => ({}))) as {
        data?: Array<{ id?: string; phone_numbers?: { data?: Array<{ id?: string }> } }>;
      };
      if (assignedRes.ok) {
        const matched = findWabaInList(assignedJson.data);
        if (matched) return { wabaId: matched, responseHeaders: assignedRes.headers };
      }
    } catch {
      // Ignore assigned WABA fallback error
    }

    if (expectedWabaId && expectedWabaId !== phoneNumberId && expectedWabaId !== businessId) {
      try {
        const wabaPhonesRes = await fetch(
          `https://graph.facebook.com/${apiVersion}/${encodeURIComponent(expectedWabaId)}/phone_numbers?fields=id`,
          { headers: { Authorization: `Bearer ${accessToken}` } },
        );
        lastHeaders = wabaPhonesRes.headers;
        const wabaPhonesJson = (await wabaPhonesRes.json().catch(() => ({}))) as {
          data?: Array<{ id?: string }>;
        };
        if (
          wabaPhonesRes.ok &&
          (wabaPhonesJson.data ?? []).some((p) => p.id?.trim() === phoneNumberId)
        ) {
          return { wabaId: expectedWabaId, responseHeaders: wabaPhonesRes.headers };
        }
      } catch {
        // Ignore expected WABA phone_numbers check error
      }
    }
  }

  return { wabaId: null, ...(lastHeaders ? { responseHeaders: lastHeaders } : {}) };
}

/**
 * Verifies `(accessToken, phoneNumberId, expectedWabaId)` against Meta Graph API
 * as a single cohesive credential set using the merchant's own token.
 * Rejects platform credentials before issuing any remote request, and rejects
 * any WABA ID or Phone Number ID mismatch reported by Meta.
 */
export async function verifyRemoteWhatsAppCredentialSet(params: {
  accessToken: string;
  phoneNumberId: string;
  expectedWabaId?: string | undefined;
  requireResolvedWabaId?: boolean | undefined;
  apiVersion?: string | undefined;
}): Promise<
  | {
      ok: true;
      phoneNumberId: string;
      wabaId: string;
      displayPhone: string;
      verifiedName: string;
      qualityRating: string;
      wabaVerifiedByGraph: boolean;
      responseHeaders: Headers;
    }
  | {
      ok: false;
      httpStatus: 400 | 502;
      code:
        | "wa_platform_credential_forbidden"
        | "wa_credential_set_incomplete"
        | "wa_credential_set_mismatch"
        | "wa_graph_rejected"
        | "wa_graph_unreachable";
      error: string;
      responseHeaders?: Headers | undefined;
    }
> {
  const accessToken = params.accessToken.trim();
  const phoneNumberId = params.phoneNumberId.trim();
  const expectedWabaId = params.expectedWabaId?.trim() ?? "";
  const apiVersion = params.apiVersion ?? META_GRAPH_API_VERSION;

  if (!accessToken || !phoneNumberId) {
    return {
      ok: false,
      httpStatus: 400,
      code: "wa_credential_set_incomplete",
      error: "Both a merchant WhatsApp Phone Number ID and Access Token are required.",
    };
  }

  const platformMatch = matchesPlatformWhatsAppCredential({ accessToken, phoneNumberId });
  if (platformMatch.matchesAny) {
    return {
      ok: false,
      httpStatus: 400,
      code: "wa_platform_credential_forbidden",
      error:
        "Platform operational WhatsApp credentials cannot be saved to a merchant workspace. Use your own WhatsApp Business Account credentials.",
    };
  }

  try {
    const phoneRes = await fetch(
      `https://graph.facebook.com/${apiVersion}/${encodeURIComponent(phoneNumberId)}?fields=id,display_phone_number,verified_name,quality_rating`,
      { headers: { Authorization: `Bearer ${accessToken}` } },
    );
    const phoneJson = (await phoneRes.json()) as {
      id?: string;
      display_phone_number?: string;
      verified_name?: string;
      quality_rating?: string;
      whatsapp_business_account?: { id?: string; name?: string };
      error?: { message?: string; code?: number };
    };

    if (!phoneRes.ok || phoneJson.error || !phoneJson.id) {
      return {
        ok: false,
        httpStatus: 400,
        code: "wa_graph_rejected",
        error: redactSensitiveDiagnosticText(
          phoneJson.error?.message ||
            `Meta rejected this WhatsApp Phone Number ID or Access Token (HTTP ${phoneRes.status}).`,
        ),
        responseHeaders: phoneRes.headers,
      };
    }

    const remoteId = String(phoneJson.id).trim();
    if (remoteId !== phoneNumberId) {
      return {
        ok: false,
        httpStatus: 400,
        code: "wa_credential_set_mismatch",
        error:
          "Meta returned a different Phone Number ID than requested. Verify your WhatsApp Phone Number ID and Access Token match the same account.",
        responseHeaders: phoneRes.headers,
      };
    }

    let remoteWabaId = phoneJson.whatsapp_business_account?.id?.trim() ?? "";
    if (!remoteWabaId) {
      const graphWaba = await resolveWhatsAppWabaIdFromGraph({
        accessToken,
        phoneNumberId: remoteId,
        expectedWabaId: expectedWabaId || undefined,
        apiVersion,
      });
      if (graphWaba.wabaId) remoteWabaId = graphWaba.wabaId;
    }
    if (remoteWabaId && expectedWabaId && remoteWabaId !== expectedWabaId) {
      return {
        ok: false,
        httpStatus: 400,
        code: "wa_credential_set_mismatch",
        error: `This WhatsApp Phone Number ID belongs to WABA ${remoteWabaId}, not ${expectedWabaId}. Provide an Access Token, WABA ID, and Phone Number ID from the same WhatsApp Business Account.`,
        responseHeaders: phoneRes.headers,
      };
    }

    const resolvedWabaId = remoteWabaId || expectedWabaId;
    if (params.requireResolvedWabaId && !resolvedWabaId) {
      return {
        ok: false,
        httpStatus: 400,
        code: "wa_credential_set_incomplete",
        error:
          "Enter your WhatsApp Business Account ID (WABA ID) alongside your Phone Number ID and Access Token so the full credential set can be verified.",
        responseHeaders: phoneRes.headers,
      };
    }

    return {
      ok: true,
      phoneNumberId: remoteId,
      wabaId: resolvedWabaId,
      displayPhone: phoneJson.display_phone_number?.trim() ?? "",
      verifiedName: phoneJson.verified_name?.trim() ?? "",
      qualityRating: phoneJson.quality_rating?.trim() ?? "",
      wabaVerifiedByGraph: Boolean(remoteWabaId),
      responseHeaders: phoneRes.headers,
    };
  } catch (err) {
    return {
      ok: false,
      httpStatus: 502,
      code: "wa_graph_unreachable",
      error: redactSensitiveDiagnosticText(
        err instanceof Error
          ? `Could not reach Meta Graph API to verify WhatsApp number: ${err.message}`
          : "Could not reach Meta Graph API to verify your WhatsApp Phone Number ID.",
      ),
    };
  }
}

/**
 * Sends a WhatsApp Cloud API text message strictly using the merchant's own
 * validated `(accessToken, wabaId, phoneNumberId)` credential set.
 * Never falls back to global/platform environment credentials.
 */
export async function sendMerchantWhatsAppCloudText(
  userId: string,
  customerPhone: string,
  text: string,
): Promise<{
  sent: boolean;
  cloudApiConfigured: boolean;
  wabaMessageId?: string | undefined;
  error?: string | undefined;
  code?: string | undefined;
  missingPermissions?: string[] | undefined;
  declinedPermissions?: string[] | undefined;
  reconnectUrl?: string | undefined;
  blocked?: boolean | undefined;
  waDigits: string;
}> {
  const waDigits = normalizeNigerianWhatsApp(customerPhone);
  const credRes = await resolveAuthorizedMerchantWhatsAppCredentials(userId, {
    requireMessagingCapability: true,
  });

  if (!credRes.ok) {
    if (credRes.blocked) {
      return {
        sent: false,
        cloudApiConfigured: false,
        blocked: true,
        error: credRes.error,
        code: credRes.code,
        ...(credRes.missingPermissions ? { missingPermissions: credRes.missingPermissions } : {}),
        ...(credRes.declinedPermissions
          ? { declinedPermissions: credRes.declinedPermissions }
          : {}),
        ...(credRes.reconnectUrl ? { reconnectUrl: credRes.reconnectUrl } : {}),
        waDigits,
      };
    }
    return {
      sent: false,
      cloudApiConfigured: false,
      ...(credRes.code === "wa_credential_set_incomplete"
        ? {
            code: credRes.code,
            error: credRes.error,
            ...(credRes.reconnectUrl ? { reconnectUrl: credRes.reconnectUrl } : {}),
          }
        : {}),
      waDigits,
    };
  }

  if (!waDigits) {
    return { sent: false, cloudApiConfigured: true, waDigits };
  }

  const { accessToken, phoneNumberId } = credRes.credentials;
  try {
    const waRes = await fetch(
      `https://graph.facebook.com/${META_GRAPH_API_VERSION}/${encodeURIComponent(phoneNumberId)}/messages`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          messaging_product: "whatsapp",
          to: waDigits,
          type: "text",
          text: { body: text },
        }),
      },
    );
    const waJson = (await waRes.json()) as {
      messages?: Array<{ id?: string }>;
      error?: { code?: number; error_subcode?: number; message?: string };
    };
    if (waRes.ok) {
      const wabaMessageId = waJson.messages?.[0]?.id?.trim() || undefined;
      return {
        sent: true,
        cloudApiConfigured: true,
        ...(wabaMessageId ? { wabaMessageId } : {}),
        waDigits,
      };
    }
    if (waJson.error) {
      await recordMetaGraphErrorIntoSnapshot({
        userId,
        channel: "whatsapp",
        error: waJson.error,
      });
    }
    const classified = waJson.error ? classifyMetaGraphError(waJson.error) : null;
    return {
      sent: false,
      cloudApiConfigured: true,
      error: redactSensitiveDiagnosticText(
        waJson.error?.message || "Meta WhatsApp API could not deliver this message.",
      ),
      ...(classified?.isPermissionError || classified?.tokenStatus
        ? {
            code:
              classified.tokenStatus === "revoked"
                ? "meta_token_revoked"
                : classified.tokenStatus === "expired"
                  ? "meta_token_expired"
                  : "meta_permission_missing",
            missingPermissions: classified.missingPermissions,
            reconnectUrl: buildMetaReconnectUrl("whatsapp", ["wa_messaging"]),
          }
        : {}),
      waDigits,
    };
  } catch {
    return {
      sent: false,
      cloudApiConfigured: true,
      error: "Could not reach WhatsApp Cloud API.",
      waDigits,
    };
  }
}

/**
 * Uploads an image or audio file to WhatsApp Cloud Media API using the merchant's
 * own verified credential set and dispatches it to the recipient phone number.
 */
export async function sendMerchantWhatsAppCloudMedia(params: {
  userId: string;
  customerPhone: string;
  kind: "image" | "audio";
  mimeType: string;
  bytes: Buffer;
  filename?: string | undefined;
  caption?: string | undefined;
}): Promise<{
  sent: boolean;
  cloudApiConfigured: boolean;
  wabaMessageId?: string | undefined;
  error?: string | undefined;
  code?: string | undefined;
  missingPermissions?: string[] | undefined;
  declinedPermissions?: string[] | undefined;
  reconnectUrl?: string | undefined;
  blocked?: boolean | undefined;
  waDigits: string;
}> {
  const waDigits = normalizeNigerianWhatsApp(params.customerPhone);
  const credRes = await resolveAuthorizedMerchantWhatsAppCredentials(params.userId, {
    requireMessagingCapability: true,
  });

  if (!credRes.ok) {
    if (credRes.blocked) {
      return {
        sent: false,
        cloudApiConfigured: false,
        blocked: true,
        error: credRes.error,
        code: credRes.code,
        ...(credRes.missingPermissions ? { missingPermissions: credRes.missingPermissions } : {}),
        ...(credRes.declinedPermissions
          ? { declinedPermissions: credRes.declinedPermissions }
          : {}),
        ...(credRes.reconnectUrl ? { reconnectUrl: credRes.reconnectUrl } : {}),
        waDigits,
      };
    }
    return {
      sent: false,
      cloudApiConfigured: false,
      ...(credRes.code === "wa_credential_set_incomplete"
        ? {
            code: credRes.code,
            error: credRes.error,
            ...(credRes.reconnectUrl ? { reconnectUrl: credRes.reconnectUrl } : {}),
          }
        : {}),
      waDigits,
    };
  }

  if (!waDigits) {
    return {
      sent: false,
      cloudApiConfigured: true,
      error: "Add the customer's WhatsApp phone number to send media.",
      waDigits,
    };
  }

  const { accessToken, phoneNumberId } = credRes.credentials;
  const cleanMime = params.mimeType.split(";")[0]?.trim().toLowerCase() ||
    (params.kind === "image" ? "image/jpeg" : "audio/ogg");

  try {
    const form = new FormData();
    form.append("messaging_product", "whatsapp");
    form.append("type", cleanMime);
    form.append(
      "file",
      new Blob([new Uint8Array(params.bytes)], { type: cleanMime }),
      params.filename || (params.kind === "image" ? "photo.jpg" : "voice-note.ogg"),
    );

    const uploadRes = await fetch(
      `https://graph.facebook.com/${META_GRAPH_API_VERSION}/${encodeURIComponent(phoneNumberId)}/media`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
        body: form,
      },
    );
    const uploadJson = (await uploadRes.json().catch(() => ({}))) as {
      id?: string;
      error?: { code?: number; error_subcode?: number; message?: string };
    };
    if (!uploadRes.ok || !uploadJson.id) {
      if (uploadJson.error) {
        await recordMetaGraphErrorIntoSnapshot({
          userId: params.userId,
          channel: "whatsapp",
          error: uploadJson.error,
        });
      }
      const classified = uploadJson.error ? classifyMetaGraphError(uploadJson.error) : null;
      return {
        sent: false,
        cloudApiConfigured: true,
        error: redactSensitiveDiagnosticText(
          uploadJson.error?.message || "WhatsApp Cloud API could not upload this media file.",
        ),
        ...(classified?.isPermissionError || classified?.tokenStatus
          ? {
              code:
                classified.tokenStatus === "revoked"
                  ? "meta_token_revoked"
                  : classified.tokenStatus === "expired"
                    ? "meta_token_expired"
                    : "meta_permission_missing",
              missingPermissions: classified.missingPermissions,
              reconnectUrl: buildMetaReconnectUrl("whatsapp", ["wa_messaging"]),
            }
          : {}),
        waDigits,
      };
    }

    const mediaPayload =
      params.kind === "image"
        ? {
            id: uploadJson.id,
            ...(params.caption?.trim() ? { caption: params.caption.trim().slice(0, 1024) } : {}),
          }
        : { id: uploadJson.id };

    const msgRes = await fetch(
      `https://graph.facebook.com/${META_GRAPH_API_VERSION}/${encodeURIComponent(phoneNumberId)}/messages`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          messaging_product: "whatsapp",
          to: waDigits,
          type: params.kind,
          [params.kind]: mediaPayload,
        }),
      },
    );
    const msgJson = (await msgRes.json().catch(() => ({}))) as {
      messages?: Array<{ id?: string }>;
      error?: { code?: number; error_subcode?: number; message?: string };
    };
    if (msgRes.ok) {
      const wabaMessageId = msgJson.messages?.[0]?.id?.trim() || undefined;
      return {
        sent: true,
        cloudApiConfigured: true,
        ...(wabaMessageId ? { wabaMessageId } : {}),
        waDigits,
      };
    }
    if (msgJson.error) {
      await recordMetaGraphErrorIntoSnapshot({
        userId: params.userId,
        channel: "whatsapp",
        error: msgJson.error,
      });
    }
    const classified = msgJson.error ? classifyMetaGraphError(msgJson.error) : null;
    return {
      sent: false,
      cloudApiConfigured: true,
      error: redactSensitiveDiagnosticText(
        msgJson.error?.message || "WhatsApp Cloud API could not deliver this media message.",
      ),
      ...(classified?.isPermissionError || classified?.tokenStatus
        ? {
            code:
              classified.tokenStatus === "revoked"
                ? "meta_token_revoked"
                : classified.tokenStatus === "expired"
                  ? "meta_token_expired"
                  : "meta_permission_missing",
            missingPermissions: classified.missingPermissions,
            reconnectUrl: buildMetaReconnectUrl("whatsapp", ["wa_messaging"]),
          }
        : {}),
      waDigits,
    };
  } catch {
    return {
      sent: false,
      cloudApiConfigured: true,
      error: "Could not reach WhatsApp Cloud API to send media.",
      waDigits,
    };
  }
}
