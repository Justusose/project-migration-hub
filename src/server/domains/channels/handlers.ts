// Extracted from api.server.ts — behaviour unchanged.
import { normalizeCustomerProvider } from "../../../lib/customer-identity";
import { parseMetaAdAccountGraphNode, redactSensitiveDiagnosticText } from "../../../lib/meta-capabilities";
import { MetaConfigValidationError, isValidMetaLoginConfigId, resolveMetaLoginConfig, type MetaLoginConfigDescriptor, type MetaLoginTokenType } from "../../../lib/meta-login-config";
import { META_GRAPH_API_VERSION, MetaScopeValidationError, buildMetaReconnectUrl, checkMetaCapabilityAccess, classifyMetaGraphError, evaluateMetaChannelCapabilitySnapshot, type MetaCapabilityId, type MetaChannelCapabilitySnapshot, validateMetaTokenFamily } from "../../../lib/meta-permissions";
import { type ChannelHealthStatus, type TenantChannelsPublicStatus } from "../../../lib/storefront-types";
import { createInstagramAdapter, sendFacebookPageMessengerMessage } from "../../instagram-adapters.server";
import { verifyRemoteWhatsAppCredentialSet } from "../../merchant-whatsapp.server";
import { inspectMetaPageTasks, introspectMetaAccessToken, recordMetaGraphErrorIntoSnapshot, resolveValidatedInstagramEnvScopes } from "../../meta-permissions.server";
import { disconnectTenantMetaAssets, findLinkedIdentityByMetaUserId, getConfiguredMarketingApiTier, linkFacebookIdentityToUser, recordMetaDeletionRequest, recordMetaResponseRateHeaders, syncTenantAdAccounts, unlinkFacebookIdentityForUser, upsertDiscoveredMetaAssets } from "../../meta-platform.server";
import { completeMetaAssetDiscoveryFromOAuth } from "../../meta-routes.server";
import { ensureMetaAssetWebhookSubscription } from "../../meta-webhook-lifecycle.server";
import { OAuthSessionStoreUnavailableError } from "../../oauth-sessions.server";
import { matchesPlatformWhatsAppCredential } from "../../platform-whatsapp.server";
import { ChannelAssetConflictError, computeInstagramTokenRef, disconnectInstagramByAccountId, disconnectMetaOAuthByMetaUserId, findOtherTenantUsingFacebookPage, findOtherTenantUsingInstagramAccount, findOtherTenantUsingTikTokAccount, findOtherTenantUsingWhatsAppPhone, getConnectedChannelAssetId, getTenantBusinessTikTok, getTenantChannels, isPersistentStorageConfigured, resolveTenantExternalContact, type InstagramConnectionHistoryEntry, type TenantInstagramChannel, type TenantSocialChannels, type TenantTikTokChannel, updateStorefrontPhoneForUser, upsertTenantChannels } from "../../storefront-store.server";
import { TIKTOK_REDIRECT_URI, assertRegisteredTikTokRedirectUri, checkTikTokChannelHealth, exchangeTikTokOAuthCode, fetchTikTokAdvertiserProfile, fetchTikTokUserProfile, formatTikTokOAuthError, isAllowedTikTokCallbackUri, isTikTokMessagingEnabled, registerTikTokMessagingWebhook, resolveTikTokAuthorizeUrl, resolveTikTokRedirectUri, sendTikTokBusinessDirectMessage, type TikTokAccountType, type TikTokAuthMode } from "../../tiktok.server";
import crypto from "node:crypto";
import { verifySupabaseUser } from "../../shared/auth.server";
import { jsonResponse, safeTimingEqual } from "../../shared/http.server";
import { buildMetaUnifiedOAuthResponse, buildPublicChannelsStatus, checkRateLimit, consumeOAuthStateNonce, disconnectTenantChannelById, escapeHtml, extractMetaSignedRequest, fetchAllMetaGraphPages, generatePkcePair, getMetaOAuthSigningKey, isAllowedInstagramCallbackUri, isAllowedMetaCallbackUri, isAllowedOAuthOrigin, isMetaOAuthConfigured, isMetaPkceEnabled, oauthSessionUnavailableResponse, parseAndVerifyMetaSignedRequest, parseRequestedCapabilitiesParam, resolveInstagramRedirectUri, resolveMetaLoginConfigId, resolveMetaOAuthScopes, resolveMetaRedirectUri, resolveOAuthBaseOrigin, sanitizeSafeMetaGraphNextUrl, signOAuthState } from "../../api.server";
import { buildUnifiedFourChannelDiagnostics } from "../../channel-diagnostics.server";
import { ConnectWhatsAppSchema, ConnectInstagramSchema, ConnectFacebookSchema, ConnectTikTokSchema, ChannelReplySchema } from "./schemas";

function isChannelActiveAccountConflictError(err: unknown): boolean {
  if (err instanceof ChannelAssetConflictError) return true;
  const raw = err instanceof Error ? err.message : String(err ?? "");
  const lower = raw.toLowerCase();
  return (
    raw.includes("23505") ||
    lower.includes("duplicate key") ||
    lower.includes("tenant_channel_configs_active_account_uidx")
  );
}

function formatChannelAssetConflictMessage(err: unknown, fallbackMessage: string): string {
  if (err instanceof ChannelAssetConflictError && err.platform) {
    const label = err.accountLabel || err.accountId || "";
    const formattedAccount =
      err.platform === "instagram" || err.platform === "tiktok" || err.platform === "tiktok_business"
        ? label && !label.startsWith("@") && !label.includes(" ")
          ? `@${label}`
          : label
        : label;
    const platformName =
      err.platform === "whatsapp"
        ? "WhatsApp number"
        : err.platform === "instagram"
          ? "Instagram account"
          : err.platform === "facebook"
            ? "Facebook Page"
            : "TikTok account";
    const subject = formattedAccount ? `${platformName} ${formattedAccount}` : `This ${platformName}`;
    return `${subject} is already connected to another Selliboo workspace. Disconnect it from that workspace first, then try connecting here again.`;
  }
  return fallbackMessage;
}

export async function handleGetChannels(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);
  const status = await buildPublicChannelsStatus(user.id, resolveOAuthBaseOrigin(request, ""));
  return jsonResponse({ channels: status });
}

export async function handleGetChannelPermissions(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);
  const [status, diagnostics] = await Promise.all([
    buildPublicChannelsStatus(user.id),
    buildUnifiedFourChannelDiagnostics(user.id),
  ]);
  return jsonResponse({
    apiVersion: META_GRAPH_API_VERSION,
    checkedAt: new Date().toISOString(),
    channels: {
      whatsapp: status.whatsapp,
      instagram: status.instagram,
      facebook: status.facebook,
    },
    diagnostics,
  });
}

export async function handleRefreshInstagramToken(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  const cur = await getTenantChannels(user.id);
  const ig = cur?.instagram;
  if (!ig?.connected || !ig.accessToken?.trim()) {
    return jsonResponse(
      {
        ok: false,
        code: "meta_channel_disconnected",
        error: "Connect an Instagram account before refreshing its token.",
      },
      400,
    );
  }

  if (ig.authProvider !== "instagram_login") {
    return jsonResponse(
      {
        ok: false,
        code: "unsupported_for_facebook_login",
        error:
          "Facebook Login Instagram connections renew via Facebook OAuth reauthorization rather than ig_refresh_token.",
        remedialAction: "Use Reconnect via Facebook Login in Settings > Channels.",
      },
      400,
    );
  }

  const adapter = createInstagramAdapter(ig);
  const res = await adapter.refreshToken();
  if (!res.ok || !res.accessToken) {
    if (res.graphError) {
      await recordMetaGraphErrorIntoSnapshot({
        userId: user.id,
        channel: "instagram",
        error: res.graphError,
      });
    }
    const status =
      res.code === "meta_token_revoked" || res.code === "meta_token_expired"
        ? 403
        : res.code === "cross_provider_token" || res.code === "cross_provider_scope"
          ? 400
          : 502;
    return jsonResponse(
      {
        ok: false,
        code: res.code || "refresh_failed",
        error: res.error || "Could not refresh Direct Instagram Login token.",
        remedialAction:
          res.remedialAction || "Reconnect via Direct Instagram Login in Settings > Channels.",
        reconnectUrl: buildMetaReconnectUrl("instagram", ["ig_direct_connect"]),
      },
      status,
    );
  }

  const nowIso = res.lastTokenRefreshAt || new Date().toISOString();
  const nextTokenRef = res.tokenRef || computeInstagramTokenRef(res.accessToken, "instagram_login");

  await upsertTenantChannels(user.id, (prev) => {
    if (!prev.instagram) return prev;
    return {
      ...prev,
      instagram: {
        ...prev.instagram,
        accessToken: res.accessToken,
        tokenRef: nextTokenRef,
        tokenType: "instagram_user_token",
        tokenExpiresAt: res.tokenExpiresAt,
        lastTokenRefreshAt: nowIso,
        ...(prev.instagram.capabilitiesSnapshot
          ? {
              capabilitiesSnapshot: {
                ...prev.instagram.capabilitiesSnapshot,
                tokenStatus: "valid",
                tokenExpiresAt: res.tokenExpiresAt,
                checkedAt: nowIso,
              },
            }
          : {}),
        lastHealthCheck: {
          status: "healthy",
          detail: `Direct Instagram token refreshed (@${prev.instagram.handle || prev.instagram.accountId})`,
          checkedAt: nowIso,
        },
        updatedAt: nowIso,
      },
    };
  });

  const channels = await buildPublicChannelsStatus(user.id);
  return jsonResponse({
    ok: true,
    tokenRef: nextTokenRef,
    tokenExpiresAt: res.tokenExpiresAt,
    lastTokenRefreshAt: nowIso,
    channels,
  });
}

export async function handleGetInstagramInsights(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  const cur = await getTenantChannels(user.id);
  const ig = cur?.instagram;
  if (!ig?.connected || !ig.accessToken?.trim()) {
    return jsonResponse(
      {
        ok: false,
        code: "meta_channel_disconnected",
        error: "Connect an Instagram account to view insights.",
      },
      400,
    );
  }

  const url = new URL(request.url);
  const metric = url.searchParams.get("metric")?.trim() || undefined;
  const period = url.searchParams.get("period")?.trim() || undefined;

  const adapter = createInstagramAdapter(ig);
  const res = await adapter.getInsights({ metric, period });
  if (!res.ok) {
    if (res.graphError) {
      await recordMetaGraphErrorIntoSnapshot({
        userId: user.id,
        channel: "instagram",
        error: res.graphError,
      });
    }
    const status =
      res.code === "meta_permission_missing" ||
      res.code === "meta_permission_declined" ||
      res.code === "meta_token_revoked" ||
      res.code === "meta_token_expired"
        ? 403
        : res.code === "cross_provider_token" || res.code === "cross_provider_scope"
          ? 400
          : 502;
    return jsonResponse(
      {
        ok: false,
        code: res.code || "insights_unavailable",
        error: res.error || "Could not load Instagram insights.",
        ...(res.missingPermissions ? { missingPermissions: res.missingPermissions } : {}),
        ...(res.reconnectUrl ? { reconnectUrl: res.reconnectUrl } : {}),
        ...(res.remedialAction ? { remedialAction: res.remedialAction } : {}),
      },
      status,
    );
  }

  return jsonResponse({
    ok: true,
    provider: adapter.provider,
    host: res.host,
    metrics: res.metrics ?? [],
  });
}

export async function handleConnectChannel(
  request: Request,
  channel: "whatsapp" | "instagram" | "facebook" | "tiktok",
): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON payload." }, 400);
  }

  const now = new Date().toISOString();

  try {
    if (channel === "whatsapp") {
    const parsed = ConnectWhatsAppSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonResponse(
        { error: parsed.error.issues[0]?.message || "Invalid WhatsApp details." },
        400,
      );
    }
    const d = parsed.data;
    const existingChannels = await getTenantChannels(user.id);
    const cleanPhoneNumberId = d.phoneNumberId.trim();
    const cleanDisplayInput = d.displayPhone.trim();
    const mode =
      d.connectionMode ??
      (cleanPhoneNumberId || d.accessToken?.trim() || d.wabaId.trim() ? "manual" : "easy");

    if (mode === "manual") {
      if (!cleanPhoneNumberId) {
        return jsonResponse(
          {
            error:
              "Enter your Meta WhatsApp Phone Number ID (from Meta WhatsApp Manager) to connect via Cloud API.",
          },
          400,
        );
      }

      const cleanWabaInput = d.wabaId.trim();
      const existingWa = existingChannels?.whatsapp;
      const existingToken = existingWa?.accessToken?.trim() ?? "";
      const samePhoneAsExisting = cleanPhoneNumberId === (existingWa?.phoneNumberId?.trim() ?? "");
      const sameWabaAsExisting =
        !cleanWabaInput || cleanWabaInput === (existingWa?.wabaId?.trim() ?? "");
      const canReuseExistingToken =
        samePhoneAsExisting &&
        sameWabaAsExisting &&
        Boolean(existingToken) &&
        !matchesPlatformWhatsAppCredential({ accessToken: existingToken }).matchesAny;

      const submittedToken = d.accessToken?.trim() ?? "";
      if (!submittedToken && existingToken && (!samePhoneAsExisting || !sameWabaAsExisting)) {
        return jsonResponse(
          {
            error:
              "Provide an Access Token belonging to the new WhatsApp Phone Number ID and WABA ID instead of reusing the previous number's token.",
            code: "wa_credential_set_incomplete",
          },
          400,
        );
      }

      const nextToken = submittedToken || (canReuseExistingToken ? existingToken : "");
      if (!nextToken) {
        return jsonResponse(
          {
            error: "Enter your Permanent Cloud API Access Token alongside your Phone Number ID.",
            code: "wa_credential_set_incomplete",
          },
          400,
        );
      }

      const platformCheck = matchesPlatformWhatsAppCredential({
        accessToken: nextToken,
        phoneNumberId: cleanPhoneNumberId,
      });
      if (platformCheck.matchesAny) {
        return jsonResponse(
          {
            error:
              "Platform operational WhatsApp credentials cannot be saved to a merchant workspace. Use your own WhatsApp Business Account credentials.",
            code: "wa_platform_credential_forbidden",
          },
          400,
        );
      }

      const dupWa = await findOtherTenantUsingWhatsAppPhone(cleanPhoneNumberId, user.id);
      if (dupWa) {
        return jsonResponse(
          {
            error: `WhatsApp Phone Number ID ${cleanPhoneNumberId} is already connected to another Selliboo workspace.`,
            code: "meta_asset_conflict",
          },
          409,
        );
      }

      let resolvedDisplayPhone = cleanDisplayInput;
      let resolvedVerifiedName = "";
      let resolvedQualityRating = "";
      const expectedWabaId =
        cleanWabaInput || (samePhoneAsExisting ? existingWa?.wabaId?.trim() || "" : "");

      const verifyRes = await verifyRemoteWhatsAppCredentialSet({
        accessToken: nextToken,
        phoneNumberId: cleanPhoneNumberId,
        expectedWabaId: expectedWabaId || undefined,
        requireResolvedWabaId: true,
        apiVersion: META_GRAPH_API_VERSION,
      });
      if (!verifyRes.ok) {
        return jsonResponse(
          {
            error: verifyRes.error,
            code: verifyRes.code,
          },
          verifyRes.httpStatus,
        );
      }
      if (verifyRes.displayPhone) {
        resolvedDisplayPhone = verifyRes.displayPhone;
      }
      if (verifyRes.verifiedName) {
        resolvedVerifiedName = verifyRes.verifiedName;
      }
      if (verifyRes.qualityRating) {
        resolvedQualityRating = verifyRes.qualityRating;
      }
      const resolvedWabaId = verifyRes.wabaId;

      const pin = d.registerPin?.trim();
      let regSuffix = "";
      if (pin) {
        try {
          const regRes = await fetch(
            `https://graph.facebook.com/${META_GRAPH_API_VERSION}/${encodeURIComponent(cleanPhoneNumberId)}/register`,
            {
              method: "POST",
              headers: {
                Authorization: `Bearer ${nextToken}`,
                "content-type": "application/json",
              },
              body: JSON.stringify({
                messaging_product: "whatsapp",
                pin,
              }),
            },
          );
          const regJson = (await regRes.json()) as {
            success?: boolean;
            error?: { message?: string };
          };
          if (!regRes.ok || regJson.success === false) {
            return jsonResponse(
              {
                error: redactSensitiveDiagnosticText(
                  regJson.error?.message ||
                    `WhatsApp number registration with PIN failed (HTTP ${regRes.status}).`,
                ),
              },
              400,
            );
          }
          regSuffix = " · Number registered";
        } catch (err) {
          return jsonResponse(
            {
              error: redactSensitiveDiagnosticText(
                err instanceof Error
                  ? `Could not register WhatsApp number: ${err.message}`
                  : "Could not reach Meta WhatsApp registration endpoint.",
              ),
            },
            502,
          );
        }
      }

      let waWebhookSuffix = "";
      let waWebhookFailed = false;
      if (resolvedWabaId) {
        const subRes = await ensureMetaAssetWebhookSubscription({
          userId: user.id,
          asset: {
            assetId: cleanPhoneNumberId,
            assetType: "whatsapp_waba",
            provider: "whatsapp_embedded",
            wabaId: resolvedWabaId,
            grantedScopes: ["whatsapp_business_management", "whatsapp_business_messaging"],
            apiVersion: META_GRAPH_API_VERSION,
          },
          token: nextToken,
        }).catch(() => null);
        if (subRes?.ok) {
          waWebhookSuffix = " · WABA webhooks active";
        } else if (subRes?.error) {
          waWebhookFailed = true;
          waWebhookSuffix = ` · Webhook warning: ${subRes.error}`;
        }
      }

      const finalDisplayPhone =
        resolvedDisplayPhone || cleanDisplayInput || resolvedVerifiedName || cleanPhoneNumberId;
      const waGrantedScopes = [
        "whatsapp_business_management",
        "whatsapp_business_messaging",
        ...(resolvedWabaId ? ["business_management"] : []),
      ];
      const waSnapshot = evaluateMetaChannelCapabilitySnapshot({
        channel: "whatsapp",
        provider: "meta",
        assetId: cleanPhoneNumberId,
        assetName: resolvedVerifiedName || finalDisplayPhone,
        tokenStatus: "valid",
        grantedScopes: waGrantedScopes,
        declinedScopes: [],
        optedInCapabilities: ["wa_connect", "wa_messaging"] as MetaCapabilityId[],
        checkedAt: now,
      });

      await upsertDiscoveredMetaAssets({
        userId: user.id,
        provider: "whatsapp_embedded",
        grantedScopes: waGrantedScopes,
        assets: [
          {
            id: `asset_wa_${cleanPhoneNumberId}`,
            assetId: cleanPhoneNumberId,
            ...(resolvedWabaId ? { wabaId: resolvedWabaId } : {}),
            assetType: "whatsapp_waba",
            provider: "whatsapp_embedded",
            name: resolvedVerifiedName || finalDisplayPhone,
            handle: finalDisplayPhone,
            ...(resolvedWabaId ? { parentBusinessId: resolvedWabaId } : {}),
            tokenType: "system_user_token",
            tasks: ["MANAGE", "MESSAGING"],
            selected: true,
            state: waWebhookFailed ? "discovered" : "subscribed_healthy",
            ...(resolvedVerifiedName ? { verifiedName: resolvedVerifiedName } : {}),
            ...(resolvedQualityRating ? { qualityRating: resolvedQualityRating } : {}),
            apiVersion: META_GRAPH_API_VERSION,
            lastCheckedAt: now,
            rawToken: nextToken,
          },
        ],
      }).catch(() => null);

      await upsertTenantChannels(user.id, (cur) => ({
        ...cur,
        whatsapp: {
          connected: true,
          connectionMode: "manual",
          phoneNumberId: cleanPhoneNumberId,
          ...(resolvedWabaId ? { wabaId: resolvedWabaId } : {}),
          displayPhone: finalDisplayPhone,
          accessToken: nextToken,
          verifyToken: d.verifyToken || cur.whatsapp?.verifyToken,
          appSecret: d.appSecret || cur.whatsapp?.appSecret,
          capabilitiesSnapshot: waSnapshot,
          lastHealthCheck: {
            status: waWebhookFailed ? "warning" : "healthy",
            detail: `Cloud API verified (${resolvedVerifiedName || finalDisplayPhone}${resolvedQualityRating ? ` · Quality ${resolvedQualityRating}` : ""})${regSuffix}${waWebhookSuffix}`,
            checkedAt: now,
          },
          updatedAt: now,
        },
      }));
      await updateStorefrontPhoneForUser(user.id, finalDisplayPhone);
    } else {
      if (cleanDisplayInput.replace(/\D/g, "").length < 7) {
        return jsonResponse(
          { error: "Enter a valid WhatsApp phone number (at least 7 digits)." },
          400,
        );
      }
      await upsertTenantChannels(user.id, (cur) => ({
        ...cur,
        whatsapp: {
          connected: true,
          connectionMode: "easy",
          phoneNumberId: "",
          displayPhone: cleanDisplayInput,
          verifyToken: d.verifyToken || cur.whatsapp?.verifyToken,
          appSecret: d.appSecret || cur.whatsapp?.appSecret,
          lastHealthCheck: {
            status: "warning",
            detail: "Easy Link Mode active · Customers can order & pay on WhatsApp",
            checkedAt: now,
          },
          updatedAt: now,
        },
      }));
      await updateStorefrontPhoneForUser(user.id, cleanDisplayInput);
    }
  } else if (channel === "instagram") {
    const parsed = ConnectInstagramSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonResponse(
        { error: parsed.error.issues[0]?.message || "Invalid Instagram details." },
        400,
      );
    }
    const d = parsed.data;
    const existingChannels = await getTenantChannels(user.id);
    const existingIg = existingChannels?.instagram;
    const targetProvider: "meta" | "instagram_login" =
      d.authProvider ?? existingIg?.authProvider ?? "meta";
    const nextToken = d.accessToken || existingIg?.accessToken || "";
    const cleanAccountId = d.accountId.trim();
    const cleanLinkedPageId =
      targetProvider === "instagram_login"
        ? undefined
        : d.linkedPageId?.trim() || existingIg?.linkedPageId?.trim() || undefined;
    const cleanLinkedPageName =
      targetProvider === "instagram_login"
        ? undefined
        : d.linkedPageName?.trim() || existingIg?.linkedPageName?.trim() || undefined;

    if (nextToken) {
      const tokenCheck = validateMetaTokenFamily({
        provider: targetProvider,
        accessToken: nextToken,
      });
      if (!tokenCheck.ok) {
        return jsonResponse(
          {
            code: tokenCheck.code,
            error: tokenCheck.reason,
            remedialAction: tokenCheck.remedialAction,
          },
          400,
        );
      }
    }

    if (cleanAccountId && cleanLinkedPageId && cleanAccountId === cleanLinkedPageId) {
      return jsonResponse(
        {
          code: "ig_invalid_binding",
          error: "Instagram Account ID and linked Facebook Page ID must be distinct remote IDs.",
        },
        400,
      );
    }

    if (
      existingIg?.connected &&
      existingIg.accountId &&
      existingIg.authProvider &&
      existingIg.authProvider !== targetProvider &&
      !d.confirmSwitch
    ) {
      return jsonResponse(
        {
          code: "ig_switch_confirmation_required",
          currentProvider: existingIg.authProvider,
          targetProvider,
          currentHandle: existingIg.handle || existingIg.accountId,
          historyPreserved: true,
          error: `Instagram is currently connected via ${existingIg.authProvider === "instagram_login" ? "Direct Instagram Login" : "Facebook Login"}. Confirm switching providers to preserve tenant history.`,
        },
        409,
      );
    }

    if (cleanAccountId) {
      const conflict = await findOtherTenantUsingInstagramAccount(cleanAccountId, user.id);
      if (conflict) {
        return jsonResponse(
          {
            code: "ig_duplicate_account",
            error: `Instagram account ${cleanAccountId} is already connected to another Selliboo store. Disconnect it there first before linking here.`,
          },
          409,
        );
      }
    }

    const mode = d.connectionMode ?? (d.accountId || d.accessToken ? "manual" : "easy");
    await upsertTenantChannels(user.id, (cur) => {
      const prevIg = cur.instagram;
      const isSwitching =
        Boolean(prevIg?.connected) &&
        Boolean(prevIg?.accountId) &&
        (prevIg?.authProvider || "meta") !== targetProvider;
      const prevHistory: InstagramConnectionHistoryEntry[] = [...(prevIg?.connectionHistory ?? [])];
      if (isSwitching && prevIg) {
        prevHistory.push({
          authProvider: prevIg.authProvider === "instagram_login" ? "instagram_login" : "meta",
          accountId: prevIg.accountId,
          handle: prevIg.handle,
          ...(prevIg.linkedPageId ? { linkedPageId: prevIg.linkedPageId } : {}),
          ...(prevIg.linkedPageName ? { linkedPageName: prevIg.linkedPageName } : {}),
          connectedAt: prevIg.updatedAt || now,
          replacedAt: now,
          reason:
            targetProvider === "instagram_login"
              ? "Switched to Direct Instagram Login (history preserved)"
              : "Switched to Facebook Login (history preserved)",
        });
      }
      const tokenType =
        targetProvider === "instagram_login"
          ? "instagram_user_token"
          : cleanLinkedPageId
            ? "facebook_page_token"
            : "meta_user_token";
      const tokenRef = computeInstagramTokenRef(nextToken, targetProvider);
      return {
        ...cur,
        instagram: {
          connected: true,
          connectionMode: mode,
          authProvider: targetProvider,
          accountId: cleanAccountId,
          handle: d.handle.replace(/^@/, ""),
          ...(cleanLinkedPageId ? { linkedPageId: cleanLinkedPageId } : {}),
          ...(cleanLinkedPageName ? { linkedPageName: cleanLinkedPageName } : {}),
          tokenType,
          ...(tokenRef ? { tokenRef } : {}),
          ...(prevHistory.length > 0 ? { connectionHistory: prevHistory } : {}),
          accessToken: nextToken || undefined,
          verifyToken: d.verifyToken || prevIg?.verifyToken,
          appSecret: d.appSecret || prevIg?.appSecret,
          lastHealthCheck:
            cleanAccountId && nextToken
              ? {
                  status: "healthy",
                  detail:
                    targetProvider === "instagram_login"
                      ? "Direct Instagram Login credentials saved"
                      : "Instagram Messaging API (Facebook Login) saved",
                  checkedAt: now,
                }
              : {
                  status: "warning",
                  detail: "Instagram handle linked · Connect Meta to auto-sync DMs",
                  checkedAt: now,
                },
          updatedAt: now,
        },
      };
    });
  } else if (channel === "facebook") {
    const parsed = ConnectFacebookSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonResponse(
        { error: parsed.error.issues[0]?.message || "Invalid Facebook details." },
        400,
      );
    }
    const d = parsed.data;
    const cleanPageId = d.pageId.trim();
    if (cleanPageId) {
      const dupFb = await findOtherTenantUsingFacebookPage(cleanPageId, user.id);
      if (dupFb) {
        return jsonResponse(
          {
            error: `Facebook Page "${d.pageName || cleanPageId}" is already connected to another Selliboo workspace. Disconnect it there first before linking here.`,
            code: "meta_asset_conflict",
          },
          409,
        );
      }
    }
    const mode = d.connectionMode ?? (d.pageId || d.accessToken ? "manual" : "easy");
    await upsertTenantChannels(user.id, (cur) => {
      const nextToken = d.accessToken || cur.facebook?.accessToken;
      return {
        ...cur,
        facebook: {
          connected: true,
          connectionMode: mode,
          pageId: cleanPageId,
          pageName: d.pageName,
          accessToken: nextToken,
          verifyToken: d.verifyToken || cur.facebook?.verifyToken,
          appSecret: d.appSecret || cur.facebook?.appSecret,
          lastHealthCheck:
            cleanPageId && nextToken
              ? { status: "healthy", detail: "Messenger Page credentials saved", checkedAt: now }
              : {
                  status: "warning",
                  detail: "Page linked · Connect Meta to auto-sync Messenger",
                  checkedAt: now,
                },
          updatedAt: now,
        },
      };
    });
  } else {
    const parsed = ConnectTikTokSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonResponse(
        { error: parsed.error.issues[0]?.message || "Invalid TikTok Business details." },
        400,
      );
    }
    const d = parsed.data;
    const cleanHandle = d.handle.replace(/^@/, "").trim();
    const resolvedDisplayName =
      d.displayName.trim() || (cleanHandle ? `@${cleanHandle}` : "TikTok Business");
    const existingChannels = await getTenantChannels(user.id);
    const existingSlot = getTenantBusinessTikTok(existingChannels);
    const candidateOpenId = existingSlot?.openId || `handle:${cleanHandle || user.id.slice(0, 8)}`;

    const dupTikTok = await findOtherTenantUsingTikTokAccount(candidateOpenId, user.id);
    if (dupTikTok) {
      return jsonResponse(
        {
          error: `TikTok account ${cleanHandle ? `@${cleanHandle}` : resolvedDisplayName} is already connected to another Selliboo workspace. Disconnect it there first before linking here.`,
          code: "tiktok_account_conflict",
        },
        409,
      );
    }

    await upsertTenantChannels(user.id, (cur) => {
      const curSlot = getTenantBusinessTikTok(cur);
      const nextSlot: TenantTikTokChannel = {
        connected: true,
        connectionMode: "easy",
        accountType: "business",
        apiMode: "business_v1_3",
        openId: curSlot?.openId || candidateOpenId,
        displayName: resolvedDisplayName,
        ...(cleanHandle ? { username: cleanHandle } : {}),
        ...(curSlot?.accessToken ? { accessToken: curSlot.accessToken } : {}),
        ...(curSlot?.refreshToken ? { refreshToken: curSlot.refreshToken } : {}),
        ...(curSlot?.scopes ? { scopes: curSlot.scopes } : {}),
        lastHealthCheck: {
          status: "warning",
          detail: cleanHandle
            ? `Handle linked (@${cleanHandle}) · Connect TikTok Business OAuth for live sync`
            : "TikTok handle linked · Connect TikTok Business OAuth for live sync",
          checkedAt: now,
        },
        updatedAt: now,
      };
      return {
        ...cur,
        tiktokBusiness: nextSlot,
        tiktok: nextSlot,
      };
    });
  }
  } catch (err) {
    if ((err as { name?: string })?.name === "PostgresRequiredError") throw err;
    if (isChannelActiveAccountConflictError(err)) {
      const fallbackMsg =
        channel === "tiktok"
          ? "This TikTok account is already connected to another Selliboo workspace. Disconnect it from that workspace first, then try connecting here again."
          : `This ${channel.charAt(0).toUpperCase() + channel.slice(1)} account is already connected to another Selliboo workspace.`;
      return jsonResponse(
        {
          error: formatChannelAssetConflictMessage(err, fallbackMsg),
          code: channel === "tiktok" ? "tiktok_account_conflict" : "meta_asset_conflict",
        },
        409,
      );
    }
    throw err;
  }

  const status = await buildPublicChannelsStatus(user.id, resolveOAuthBaseOrigin(request, ""));
  return jsonResponse({ channels: status });
}

export async function handleDisconnectChannel(
  request: Request,
  channel: "whatsapp" | "instagram" | "facebook" | "tiktok",
): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  const status = await disconnectTenantChannelById(user.id, channel);
  return jsonResponse({ channels: status });
}

export async function handleChannelReply(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON payload." }, 400);
  }

  const parsed = ChannelReplySchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse({ error: parsed.error.issues[0]?.message || "Invalid reply." }, 400);
  }

  const {
    channel,
    customerName: rawCustomerName,
    conversationId,
    customerIdentityId,
    recipientId: explicitRecipientId,
    message,
  } = parsed.data;
  const customerName = rawCustomerName || "this customer";
  const tenantCh = await getTenantChannels(user.id);
  const provider = normalizeCustomerProvider(channel);
  const resolution = await resolveTenantExternalContact({
    userId: user.id,
    channelOrProvider: provider,
    assetId: getConnectedChannelAssetId(tenantCh, provider),
    customerIdentityId,
    conversationId,
    explicitRecipientId,
    customerName: rawCustomerName,
  });

  if (resolution.status === "ambiguous") {
    return jsonResponse(
      {
        ok: false,
        delivered: false,
        code: resolution.code,
        error: resolution.reason,
        reason: resolution.reason,
        candidateCount: resolution.candidateCount,
        candidates: resolution.candidates,
      },
      409,
    );
  }

  const recipientId = resolution.status === "resolved" ? resolution.recipientId : null;

  if (channel === "TikTok") {
    const bizTt = getTenantBusinessTikTok(tenantCh);
    if (!bizTt?.connected) {
      return jsonResponse({
        ok: true,
        delivered: false,
        reason:
          "Connect a TikTok Business account in Settings to send Business Messaging DMs automatically.",
      });
    }
    const ttRes = await sendTikTokBusinessDirectMessage({
      channel: bizTt,
      recipientId: recipientId || undefined,
      text: message,
    });
    if (ttRes.updatedChannel) {
      await upsertTenantChannels(user.id, (cur) => ({
        ...cur,
        tiktokBusiness: ttRes.updatedChannel,
        ...(cur.tiktok?.accountType === "business" || cur.tiktok?.apiMode === "business_v1_3"
          ? { tiktok: ttRes.updatedChannel }
          : {}),
      }));
    }
    return jsonResponse({
      ok: true,
      delivered: ttRes.delivered,
      ...(ttRes.reason ? { reason: ttRes.reason } : {}),
    });
  }

  if (channel === "Instagram") {
    const ig = tenantCh?.instagram;
    if (ig?.capabilitiesSnapshot) {
      const capId: MetaCapabilityId =
        ig.authProvider === "instagram_login" ? "ig_direct_messaging" : "ig_fb_messaging";
      const gate = checkMetaCapabilityAccess({
        snapshot: ig.capabilitiesSnapshot,
        channel: "instagram",
        capability: capId,
      });
      if (!gate.allowed) {
        return jsonResponse({ ok: false, delivered: false, ...gate.details }, 403);
      }
    }
    if (!ig?.accessToken?.trim()) {
      return jsonResponse({
        ok: true,
        delivered: false,
        reason: "Connect your Instagram access token in Settings to send replies automatically.",
      });
    }
    if (!recipientId) {
      return jsonResponse({
        ok: true,
        delivered: false,
        reason: `No Instagram sender ID is linked to ${customerName} yet (replies are automatic once they message your connected account).`,
      });
    }
    const adapter = createInstagramAdapter(ig);
    const binding = adapter.validateBinding();
    if (!binding.ok) {
      return jsonResponse(
        {
          ok: false,
          delivered: false,
          code: binding.code,
          error: binding.error,
          remedialAction: binding.remedialAction,
        },
        400,
      );
    }
    const sendRes = await adapter.sendDirectMessage({ recipientId, text: message });
    if (sendRes.ok) {
      return jsonResponse({
        ok: true,
        delivered: true,
        provider: adapter.provider,
        ...(sendRes.endpointUsed ? { endpointUsed: sendRes.endpointUsed } : {}),
      });
    }
    if (sendRes.graphError) {
      await recordMetaGraphErrorIntoSnapshot({
        userId: user.id,
        channel: "instagram",
        error: sendRes.graphError,
      });
    }
    if (
      sendRes.code === "cross_provider_token" ||
      sendRes.code === "cross_provider_scope" ||
      sendRes.code === "ig_invalid_binding"
    ) {
      return jsonResponse(
        {
          ok: false,
          delivered: false,
          code: sendRes.code,
          error: sendRes.error,
          remedialAction: sendRes.remedialAction,
        },
        400,
      );
    }
    if (
      sendRes.code === "meta_permission_missing" ||
      sendRes.code === "meta_permission_declined" ||
      sendRes.code === "meta_token_revoked" ||
      sendRes.code === "meta_token_expired"
    ) {
      return jsonResponse(
        {
          ok: false,
          delivered: false,
          code: sendRes.code,
          error: sendRes.error,
          ...(sendRes.missingPermissions ? { missingPermissions: sendRes.missingPermissions } : {}),
          ...(sendRes.reconnectUrl ? { reconnectUrl: sendRes.reconnectUrl } : {}),
          ...(sendRes.remedialAction ? { remedialAction: sendRes.remedialAction } : {}),
        },
        403,
      );
    }
    return jsonResponse({
      ok: true,
      delivered: false,
      reason: sendRes.error || "Meta Instagram API could not deliver this message.",
    });
  }

  // Facebook Page Messenger (strictly /{pageId}/messages, never /me/messages)
  const fb = tenantCh?.facebook;
  if (fb?.capabilitiesSnapshot) {
    const gate = checkMetaCapabilityAccess({
      snapshot: fb.capabilitiesSnapshot,
      channel: "facebook",
      capability: "fb_messaging",
    });
    if (!gate.allowed) {
      return jsonResponse({ ok: false, delivered: false, ...gate.details }, 403);
    }
  }
  if (!fb?.accessToken?.trim() || !fb.pageId?.trim()) {
    return jsonResponse({
      ok: true,
      delivered: false,
      reason: "Connect your Facebook Page access token in Settings to send replies automatically.",
    });
  }
  if (!recipientId) {
    return jsonResponse({
      ok: true,
      delivered: false,
      reason: `No Facebook sender ID is linked to ${customerName} yet (replies are automatic once they message your connected account).`,
    });
  }

  const fbSend = await sendFacebookPageMessengerMessage({
    pageId: fb.pageId,
    pageAccessToken: fb.accessToken,
    recipientId,
    text: message,
  });
  if (fbSend.ok) {
    return jsonResponse({
      ok: true,
      delivered: true,
      ...(fbSend.endpointUsed ? { endpointUsed: fbSend.endpointUsed } : {}),
    });
  }
  if (fbSend.graphError) {
    await recordMetaGraphErrorIntoSnapshot({
      userId: user.id,
      channel: "facebook",
      error: fbSend.graphError,
    });
  }
  if (fbSend.code === "cross_provider_token" || fbSend.code === "cross_provider_scope") {
    return jsonResponse(
      {
        ok: false,
        delivered: false,
        code: fbSend.code,
        error: fbSend.error,
        remedialAction: fbSend.remedialAction,
      },
      400,
    );
  }
  if (
    fbSend.code === "meta_permission_missing" ||
    fbSend.code === "meta_permission_declined" ||
    fbSend.code === "meta_token_revoked" ||
    fbSend.code === "meta_token_expired"
  ) {
    return jsonResponse(
      {
        ok: false,
        delivered: false,
        code: fbSend.code,
        error: fbSend.error,
        ...(fbSend.missingPermissions ? { missingPermissions: fbSend.missingPermissions } : {}),
        ...(fbSend.reconnectUrl
          ? { reconnectUrl: fbSend.reconnectUrl }
          : { reconnectUrl: buildMetaReconnectUrl("facebook", ["fb_messaging"]) }),
        ...(fbSend.remedialAction ? { remedialAction: fbSend.remedialAction } : {}),
      },
      403,
    );
  }
  return jsonResponse({
    ok: true,
    delivered: false,
    reason: fbSend.error || "Meta Facebook API could not deliver this message.",
  });
}

export function verifyOAuthState(token: string): {
  nonce?: string;
  userId: string;
  channel: string;
  accountType?: TikTokAccountType;
  authMode?: TikTokAuthMode;
  capabilities?: string[];
  confirmSwitch?: boolean;
  configId?: string;
  tokenType?: MetaLoginTokenType;
  explicitSelection?: boolean;
  returnOrigin: string;
  redirectUri: string;
  exp: number;
} | null {
  const dot = token.indexOf(".");
  if (dot <= 0) return null;
  const encoded = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expected = crypto
    .createHmac("sha256", getMetaOAuthSigningKey())
    .update(encoded)
    .digest("base64url");
  if (!safeTimingEqual(sig, expected)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as {
      nonce?: unknown;
      userId?: string;
      channel?: string;
      accountType?: TikTokAccountType;
      authMode?: unknown;
      capabilities?: unknown;
      confirmSwitch?: unknown;
      configId?: unknown;
      tokenType?: unknown;
      explicitSelection?: unknown;
      returnOrigin?: string;
      redirectUri?: string;
      exp?: number;
    };
    if (!parsed.userId || !parsed.redirectUri || !parsed.exp || Date.now() > parsed.exp) {
      return null;
    }
    const cleanCaps = Array.isArray(parsed.capabilities)
      ? parsed.capabilities.filter((c): c is string => typeof c === "string" && c.trim().length > 0)
      : undefined;
    const cleanNonce =
      typeof parsed.nonce === "string" && parsed.nonce.trim().length >= 8
        ? parsed.nonce.trim()
        : undefined;
    const cleanConfigId =
      typeof parsed.configId === "string" && /^\d{5,32}$/.test(parsed.configId.trim())
        ? parsed.configId.trim()
        : undefined;
    const cleanTokenType: MetaLoginTokenType | undefined =
      parsed.tokenType === "system_user_token" || parsed.tokenType === "user_token"
        ? parsed.tokenType
        : undefined;
    const cleanAuthMode: TikTokAuthMode | undefined =
      parsed.authMode === "advertiser" || parsed.authMode === "account_holder"
        ? parsed.authMode
        : undefined;
    return {
      ...(cleanNonce ? { nonce: cleanNonce } : {}),
      userId: parsed.userId,
      channel: parsed.channel || "all",
      ...(parsed.accountType ? { accountType: parsed.accountType } : {}),
      ...(cleanAuthMode ? { authMode: cleanAuthMode } : {}),
      ...(cleanCaps && cleanCaps.length > 0 ? { capabilities: cleanCaps } : {}),
      ...(parsed.confirmSwitch === true ? { confirmSwitch: true } : {}),
      ...(cleanConfigId ? { configId: cleanConfigId } : {}),
      ...(cleanTokenType ? { tokenType: cleanTokenType } : {}),
      ...(parsed.explicitSelection === true ? { explicitSelection: true } : {}),
      returnOrigin: parsed.returnOrigin || "",
      redirectUri: parsed.redirectUri,
      exp: parsed.exp,
    };
  } catch {
    return null;
  }
}

export async function handleMetaOAuthStart(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  const reqUrl = new URL(request.url);
  const channel = reqUrl.searchParams.get("channel") || "all";
  const clientOrigin = (reqUrl.searchParams.get("origin") || "").trim();
  const explicitRedirectParam = (reqUrl.searchParams.get("redirect_uri") || "").trim();
  const rerequest =
    reqUrl.searchParams.get("rerequest") === "1" || reqUrl.searchParams.get("rerequest") === "true";
  const confirmSwitch =
    reqUrl.searchParams.get("confirmSwitch") === "1" ||
    reqUrl.searchParams.get("confirmSwitch") === "true";
  const explicitSelection =
    reqUrl.searchParams.get("select") === "1" || reqUrl.searchParams.get("select") === "true";
  const switchAccount =
    reqUrl.searchParams.get("switch_account") === "1" ||
    reqUrl.searchParams.get("switch_account") === "true";
  const importExisting =
    reqUrl.searchParams.get("import_existing") === "1" ||
    reqUrl.searchParams.get("import_existing") === "true";
  const coexistenceParam =
    reqUrl.searchParams.get("coexistence") !== "0" &&
    reqUrl.searchParams.get("coexistence") !== "false";
  const requestedCapabilities = parseRequestedCapabilitiesParam(
    reqUrl.searchParams.get("capabilities"),
  );

  if (clientOrigin && !isAllowedOAuthOrigin(clientOrigin)) {
    return jsonResponse(
      {
        configured: false,
        code: "invalid_origin",
        error: "Requested origin is not on the approved Selliboo allowlist.",
      },
      400,
    );
  }

  if (explicitRedirectParam && !isAllowedMetaCallbackUri(explicitRedirectParam)) {
    return jsonResponse(
      {
        configured: false,
        code: "invalid_redirect_uri",
        error: "Requested redirect_uri is not on the approved Meta callback allowlist.",
      },
      400,
    );
  }

  const returnOrigin = resolveOAuthBaseOrigin(request, clientOrigin);
  const redirectUri = explicitRedirectParam
    ? `${new URL(explicitRedirectParam).origin}/api/oauth/meta/callback`
    : resolveMetaRedirectUri(returnOrigin);

  const metaAppId = process.env["META_APP_ID"]?.trim() || "";
  const metaAppSecret = process.env["META_APP_SECRET"]?.trim() || "";
  if (!metaAppId || !metaAppSecret) {
    return jsonResponse({
      configured: false,
      callbackUrl: redirectUri,
      error: "One-click Meta login is waiting on META_APP_ID and META_APP_SECRET.",
    });
  }

  // Require explicit confirmation when switching an active Direct Instagram Login binding to Facebook Login
  if (channel === "instagram" && !confirmSwitch) {
    const existingCh = await getTenantChannels(user.id);
    if (
      existingCh?.instagram?.connected &&
      existingCh.instagram.authProvider === "instagram_login"
    ) {
      return jsonResponse(
        {
          configured: true,
          code: "ig_switch_confirmation_required",
          currentProvider: "instagram_login",
          targetProvider: "meta",
          currentHandle: existingCh.instagram.handle || existingCh.instagram.accountId,
          historyPreserved: true,
          error:
            "Instagram is currently connected via Direct Instagram Login. Confirm switching to Facebook Login (your inbox, leads, and posts stay preserved).",
        },
        409,
      );
    }
  }

  let configDesc: MetaLoginConfigDescriptor;
  try {
    configDesc = resolveMetaLoginConfig(channel, { appId: metaAppId, strict: true });
  } catch (err) {
    if (err instanceof MetaConfigValidationError) {
      return jsonResponse(
        {
          configured: false,
          code: err.code,
          ...(err.envVar ? { envVar: err.envVar } : {}),
          error: err.message,
        },
        400,
      );
    }
    return jsonResponse(
      {
        configured: false,
        code: "invalid_config_id",
        error: err instanceof Error ? err.message : "Invalid Meta Login configuration.",
      },
      400,
    );
  }

  // When importing an already-existing WhatsApp Business Account (WABA), skip the Embedded
  // Signup creation config unless a dedicated non-embedded META_WHATSAPP_IMPORT_CONFIG_ID is set,
  // so Meta lets the merchant select their existing WABA instead of prompting to create a new number.
  const appScopedImportCfg = /^\d{5,32}$/.test(metaAppId)
    ? (process.env[`META_WHATSAPP_IMPORT_CONFIG_ID_${metaAppId}`] || "").trim()
    : "";
  const globalImportCfg = (process.env["META_WHATSAPP_IMPORT_CONFIG_ID"] || "").trim();
  const rawImportCfg = appScopedImportCfg || globalImportCfg;
  const importConfigId =
    channel === "whatsapp" && importExisting && rawImportCfg && isValidMetaLoginConfigId(rawImportCfg)
      ? rawImportCfg
      : "";

  const effectiveConfigId =
    channel === "whatsapp" && importExisting ? importConfigId : configDesc.configId;
  const effectiveTokenType: MetaLoginTokenType = effectiveConfigId
    ? configDesc.tokenType
    : "user_token";
  const effectiveUsesEmbeddedSignup =
    channel === "whatsapp" && importExisting ? false : configDesc.usesEmbeddedSignup;

  // Login for Business (config_id) pulls permissions from the Meta Dashboard configuration
  // and does not emit scope=, so keep config_id active unless explicitly re-requesting declined scopes
  // or importing an existing WABA without an import config_id.
  if (effectiveConfigId && !rerequest) {
    return await buildMetaUnifiedOAuthResponse({
      userId: user.id,
      channel,
      returnOrigin,
      redirectUri,
      metaAppId,
      configId: effectiveConfigId,
      tokenType: effectiveTokenType,
      flowIntent: configDesc.flowIntent,
      usesEmbeddedSignup: effectiveUsesEmbeddedSignup,
      coexistence: coexistenceParam,
      explicitSelection,
      confirmSwitch,
      switchAccount,
      capabilities: requestedCapabilities,
    });
  }

  let scopesList: string[];
  try {
    scopesList = resolveMetaOAuthScopes(channel, requestedCapabilities)
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  } catch (err) {
    if (err instanceof MetaScopeValidationError) {
      return jsonResponse(
        {
          configured: false,
          code: err.code,
          invalidTokens: err.invalidTokens,
          error: err.message,
        },
        400,
      );
    }
    return jsonResponse(
      {
        configured: false,
        code: "invalid_scope_config",
        error: err instanceof Error ? err.message : "Invalid Meta OAuth scope configuration.",
      },
      400,
    );
  }

  const usePkce = isMetaPkceEnabled();
  const pkce = usePkce ? generatePkcePair() : null;
  let state: string;
  try {
  state = await signOAuthState(
    {
      userId: user.id,
      channel,
      tokenType: "user_token",
      ...(explicitSelection ? { explicitSelection: true } : {}),
      ...(requestedCapabilities ? { capabilities: requestedCapabilities } : {}),
      ...(confirmSwitch ? { confirmSwitch: true } : {}),
      returnOrigin,
      redirectUri,
      exp: Date.now() + 15 * 60_000,
    },
    pkce ? { codeVerifier: pkce.codeVerifier } : undefined,
  );
  } catch (err) {
    if (err instanceof OAuthSessionStoreUnavailableError) return oauthSessionUnavailableResponse();
    throw err;
  }

  const params = new URLSearchParams({
    client_id: metaAppId,
    redirect_uri: redirectUri,
    ...(pkce
      ? {
          code_challenge: pkce.codeChallenge,
          code_challenge_method: pkce.codeChallengeMethod,
        }
      : {}),
    state,
    response_type: "code",
    scope: scopesList.join(","),
  });
  if (rerequest) {
    params.set("auth_type", "rerequest");
  } else if (switchAccount) {
    params.set("auth_type", "reauthenticate");
  }

  return jsonResponse({
    configured: true,
    mode: "oauth_scopes",
    tokenType: "user_token",
    flowIntent: configDesc.flowIntent,
    ...(pkce ? { pkceMethod: pkce.codeChallengeMethod } : {}),
    callbackUrl: redirectUri,
    scopes: scopesList,
    url: `https://www.facebook.com/${META_GRAPH_API_VERSION}/dialog/oauth?${params.toString()}`,
  });
}

export function oauthPopupHtml(opts: {
  ok: boolean;
  channel: string;
  message: string;
  targetOrigin: string;
  grantedScopes?: string[] | undefined;
  requiresAssetConfirmation?: boolean | undefined;
  discoverySessionId?: string | undefined;
  discoveredAssetsCount?: number | undefined;
}): Response {
  const payload = JSON.stringify({
    type: opts.ok ? "OJA_META_OAUTH_SUCCESS" : "OJA_META_OAUTH_ERROR",
    channel: opts.channel,
    message: opts.message,
    ...(opts.grantedScopes ? { scopes: opts.grantedScopes } : {}),
    ...(opts.requiresAssetConfirmation ? { requiresAssetConfirmation: true } : {}),
    ...(opts.discoverySessionId ? { discoverySessionId: opts.discoverySessionId } : {}),
    ...(opts.discoveredAssetsCount !== undefined
      ? { discoveredAssetsCount: opts.discoveredAssetsCount }
      : {}),
  });
  const originLiteral = JSON.stringify(
    opts.targetOrigin && isAllowedOAuthOrigin(opts.targetOrigin) ? opts.targetOrigin : "*",
  );
  const fallbackOrigin = (() => {
    const envApp = process.env["APP_URL"]?.trim();
    if (envApp && isAllowedOAuthOrigin(envApp)) return envApp.replace(/\/$/, "");
    return new URL(TIKTOK_REDIRECT_URI).origin;
  })();
  const safeOrigin =
    opts.targetOrigin && isAllowedOAuthOrigin(opts.targetOrigin)
      ? opts.targetOrigin.replace(/\/$/, "")
      : fallbackOrigin;
  const settingsUrlObj = new URL("/settings", safeOrigin);
  settingsUrlObj.searchParams.set("tab", "channels");
  if (opts.channel === "tiktok") {
    settingsUrlObj.searchParams.set("tiktok", opts.ok ? "connected" : "error");
    if (opts.message) {
      settingsUrlObj.searchParams.set("tiktok_msg", opts.message);
    }
  } else {
    settingsUrlObj.searchParams.set("meta", opts.ok ? "connected" : "error");
    if (opts.message) {
      settingsUrlObj.searchParams.set("meta_msg", opts.message);
    }
    if (opts.requiresAssetConfirmation && opts.discoverySessionId) {
      settingsUrlObj.searchParams.set("meta_session", opts.discoverySessionId);
    }
  }
  const settingsUrl = settingsUrlObj.toString();
  const settingsUrlLiteral = JSON.stringify(settingsUrl);
  const html = `<!doctype html>
<html>
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Selliboo Channel Connection</title></head>
<body style="font-family:system-ui,sans-serif;padding:32px;text-align:center;color:#16132B;background:#F7F6FC;">
  <div style="max-width:440px;margin:40px auto;background:#fff;border:1px solid #E5E2F5;border-radius:14px;padding:24px;">
    <h2 style="margin:0 0 8px;font-size:18px;">${
      !opts.ok
        ? "Connection not completed"
        : opts.requiresAssetConfirmation
          ? "One last step — select your account"
          : "Connected to Selliboo"
    }</h2>
    <p style="margin:0 0 18px;font-size:14px;line-height:1.5;color:#524E6E;">${escapeHtml(opts.message)}</p>
    <a href="${escapeHtml(settingsUrl)}" style="display:inline-block;padding:10px 18px;border-radius:8px;background:#6039F5;color:#fff;text-decoration:none;font-size:14px;font-weight:600;">Return to Selliboo Settings</a>
  </div>
  <script>
    (function() {
      var hasOpener = false;
      try {
        hasOpener = Boolean(window.opener && !window.opener.closed);
      } catch (e) {
        hasOpener = Boolean(window.opener);
      }
      if (hasOpener) {
        window.opener.postMessage(${payload}, ${originLiteral});
        setTimeout(function() { window.close(); }, 600);
        setTimeout(function() { window.location.replace(${settingsUrlLiteral}); }, 1800);
      } else {
        setTimeout(function() { window.location.replace(${settingsUrlLiteral}); }, 350);
      }
    })();
  </script>
</body>
</html>`;
  return new Response(html, {
    status: opts.ok ? 200 : 400,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

export async function handleMetaOAuthCallback(request: Request): Promise<Response> {
  const reqUrl = new URL(request.url);
  const code = reqUrl.searchParams.get("code") || "";
  const stateParam = reqUrl.searchParams.get("state") || "";
  const oauthErr =
    reqUrl.searchParams.get("error_description") || reqUrl.searchParams.get("error") || "";

  const verifiedState = verifyOAuthState(stateParam);
  if (!verifiedState) {
    return oauthPopupHtml({
      ok: false,
      channel: "all",
      message:
        "Authorization session expired or invalid. Please return to Selliboo Settings and try again.",
      targetOrigin: "",
    });
  }

  if (!isAllowedMetaCallbackUri(verifiedState.redirectUri)) {
    return oauthPopupHtml({
      ok: false,
      channel: verifiedState.channel,
      message: `Meta redirect_uri validation failed. Expected ${resolveMetaRedirectUri(verifiedState.returnOrigin)}.`,
      targetOrigin: verifiedState.returnOrigin,
    });
  }

  const nonceCheck = await consumeOAuthStateNonce(verifiedState, stateParam);
  if (!nonceCheck.ok) {
    return oauthPopupHtml({
      ok: false,
      channel: verifiedState.channel,
      message:
        nonceCheck.reason === "replay"
          ? "This authorization session has already been used. Please start a fresh connection from Selliboo Settings."
          : "Authorization session expired or invalid. Please return to Selliboo Settings and try again.",
      targetOrigin: verifiedState.returnOrigin,
    });
  }

  if (oauthErr || !code) {
    return oauthPopupHtml({
      ok: false,
      channel: verifiedState.channel,
      message: redactSensitiveDiagnosticText(oauthErr || "Meta authorization was cancelled."),
      targetOrigin: verifiedState.returnOrigin,
    });
  }

  const metaAppId = process.env["META_APP_ID"]?.trim() || "";
  const metaAppSecret = process.env["META_APP_SECRET"]?.trim() || "";
  if (!metaAppId || !metaAppSecret) {
    return oauthPopupHtml({
      ok: false,
      channel: verifiedState.channel,
      message: "Meta OAuth credentials are not configured on this server.",
      targetOrigin: verifiedState.returnOrigin,
    });
  }

  try {
    const tokenParams = new URLSearchParams({
      client_id: metaAppId,
      client_secret: metaAppSecret,
      redirect_uri: verifiedState.redirectUri,
      code,
    });
    if (nonceCheck.codeVerifier) {
      tokenParams.set("code_verifier", nonceCheck.codeVerifier);
    }
    const tokenRes = await fetch(
      `https://graph.facebook.com/v21.0/oauth/access_token?${tokenParams.toString()}`,
    );
    const tokenJson = (await tokenRes.json()) as {
      access_token?: string;
      error?: { message?: string };
    };
    if (!tokenRes.ok || !tokenJson.access_token) {
      return oauthPopupHtml({
        ok: false,
        channel: verifiedState.channel,
        message: redactSensitiveDiagnosticText(
          tokenJson.error?.message || "Could not complete Meta sign-in.",
        ),
        targetOrigin: verifiedState.returnOrigin,
      });
    }

    // Upgrade to long-lived user access token when supported
    let accessToken = tokenJson.access_token;
    try {
      const longParams = new URLSearchParams({
        grant_type: "fb_exchange_token",
        client_id: metaAppId,
        client_secret: metaAppSecret,
        fb_exchange_token: accessToken,
      });
      const longRes = await fetch(
        `https://graph.facebook.com/v21.0/oauth/access_token?${longParams.toString()}`,
      );
      if (longRes.ok) {
        const longJson = (await longRes.json()) as { access_token?: string };
        if (longJson.access_token) accessToken = longJson.access_token;
      }
    } catch {
      // Keep initial token if exchange is unavailable
    }

    const now = new Date().toISOString();
    let discoveredCount = 0;
    let connectedFbName = "";
    let connectedIgHandle = "";
    let connectedWaPhone = "";

    // Resolve Meta user ID
    let metaUserId = "";
    let fbName = "";
    try {
      const meRes = await fetch("https://graph.facebook.com/v21.0/me?fields=id,name", {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      await recordMetaResponseRateHeaders(meRes.headers);
      if (meRes.ok) {
        const meJson = (await meRes.json()) as { id?: string; name?: string };
        metaUserId = (meJson.id || "").trim();
        fbName = (meJson.name || "").trim();
      }
    } catch {
      // Non-fatal
    }

    const introspected = await introspectMetaAccessToken({
      accessToken,
      provider: "meta",
    });
    const grantedScopesList: string[] = [...introspected.grantedScopes];
    const declinedScopesList: string[] = [...introspected.declinedScopes];

    if (verifiedState.channel === "identity") {
      if (!metaUserId) {
        return oauthPopupHtml({
          ok: false,
          channel: "identity",
          message: "Facebook did not return an identity profile ID.",
          targetOrigin: verifiedState.returnOrigin,
        });
      }
      const linked = await linkFacebookIdentityToUser({
        userId: verifiedState.userId,
        metaUserId,
        displayName: fbName || "Facebook User",
        emailDeclined: false,
      });
      if (!linked.ok) {
        return oauthPopupHtml({
          ok: false,
          channel: "identity",
          message: linked.conflictMessage || "Could not link Facebook identity.",
          targetOrigin: verifiedState.returnOrigin,
        });
      }
      return oauthPopupHtml({
        ok: true,
        channel: "identity",
        grantedScopes: grantedScopesList,
        message: `Linked Facebook account (${fbName || metaUserId}) to your Selliboo workspace.`,
        targetOrigin: verifiedState.returnOrigin,
      });
    }

    // Discover ALL Facebook Pages + linked Instagram Business Accounts (paginated, SSRF-safe)
    type MetaIgNode = { id?: string; username?: string };
    type MetaPageNode = {
      id?: string;
      name?: string;
      access_token?: string;
      tasks?: string[];
      business?: { id?: string; name?: string };
      businessId?: string;
      businessName?: string;
      instagram_business_account?: MetaIgNode;
      connected_instagram_account?: MetaIgNode;
    };

    const isBundleChannel = verifiedState.channel === "all" || verifiedState.channel === "full_29";
    const isIncrementalAdsFlow = verifiedState.channel === "ads";
    const isWhatsAppChannel =
      verifiedState.channel === "whatsapp" || verifiedState.channel === "whatsapp_embedded";
    const isFacebookOnlyChannel =
      verifiedState.channel === "facebook" || verifiedState.channel === "leads";
    const isInstagramOnlyChannel = verifiedState.channel === "instagram";
    const shouldCheckPages = !isIncrementalAdsFlow && !isWhatsAppChannel;
    const shouldCheckInstagram = isBundleChannel || isInstagramOnlyChannel;
    const shouldCheckWhatsApp = isBundleChannel || isWhatsAppChannel;

    const pageFieldsWithIg =
      "id,name,access_token,tasks,instagram_business_account{id,username},connected_instagram_account{id,username}";
    const pageFieldsWithoutIg = "id,name,access_token,tasks";
    const primaryPageFields = shouldCheckInstagram ? pageFieldsWithIg : pageFieldsWithoutIg;

    let pages: MetaPageNode[] = [];
    if (shouldCheckPages) {
      const primaryPages = await fetchAllMetaGraphPages<MetaPageNode>(
        `https://graph.facebook.com/v21.0/me/accounts?fields=${primaryPageFields}&limit=50`,
        accessToken,
        10,
      );
      if (primaryPages.ok) {
        pages = primaryPages.items;
      } else {
        const secondaryPages = shouldCheckInstagram
          ? await fetchAllMetaGraphPages<MetaPageNode>(
              `https://graph.facebook.com/v21.0/me/accounts?fields=${pageFieldsWithoutIg}&limit=50`,
              accessToken,
              10,
            )
          : null;
        if (secondaryPages?.ok) {
          pages = secondaryPages.items;
        } else {
          const basicPages = await fetchAllMetaGraphPages<MetaPageNode>(
            "https://graph.facebook.com/v21.0/me/accounts?fields=id,name,access_token&limit=50",
            accessToken,
            10,
          );
          if (basicPages.ok) {
            pages = basicPages.items;
          }
        }
      }

      // Fallback for Business Portfolio / SUAT tokens where Pages live under /me/assigned_pages
      if (pages.length === 0) {
        try {
          const assignedPages = await fetchAllMetaGraphPages<MetaPageNode>(
            `https://graph.facebook.com/v21.0/me/assigned_pages?fields=${primaryPageFields}&limit=50`,
            accessToken,
            5,
          );
          if (assignedPages.ok && assignedPages.items.length > 0) {
            pages = assignedPages.items;
          } else if (!assignedPages.ok) {
            const basicAssignedPages = await fetchAllMetaGraphPages<MetaPageNode>(
              "https://graph.facebook.com/v21.0/me/assigned_pages?fields=id,name,access_token&limit=50",
              accessToken,
              5,
            );
            if (basicAssignedPages.ok && basicAssignedPages.items.length > 0) {
              pages = basicAssignedPages.items;
            }
          }
        } catch {
          // Non-fatal fallback
        }
      }
    }

    // Normalize inline business metadata if Meta returned it
    for (const page of pages) {
      if (page.business?.id) page.businessId = page.business.id;
      if (page.business?.name) page.businessName = page.business.name;
    }

    // Enrich any Page missing inline Instagram linkage via a direct Page lookup (only when IG is needed)
    for (const page of shouldCheckInstagram ? pages : []) {
      if (!page.id) continue;
      if (page.instagram_business_account?.id || page.connected_instagram_account?.id) continue;
      const pToken = page.access_token || accessToken;
      try {
        let igLookupRes = await fetch(
          `https://graph.facebook.com/v21.0/${encodeURIComponent(page.id)}?fields=instagram_business_account{id,username},connected_instagram_account{id,username}`,
          { headers: { Authorization: `Bearer ${pToken}` } },
        );
        if (!igLookupRes.ok) {
          igLookupRes = await fetch(
            `https://graph.facebook.com/v21.0/${encodeURIComponent(page.id)}?fields=instagram_business_account,connected_instagram_account`,
            { headers: { Authorization: `Bearer ${pToken}` } },
          );
        }
        if (igLookupRes.ok) {
          const igLookup = (await igLookupRes.json()) as {
            instagram_business_account?: MetaIgNode;
            connected_instagram_account?: MetaIgNode;
          };
          const foundIg =
            igLookup.instagram_business_account ?? igLookup.connected_instagram_account;
          if (foundIg?.id) {
            if (!foundIg.username) {
              try {
                const igProfileRes = await fetch(
                  `https://graph.facebook.com/v21.0/${encodeURIComponent(foundIg.id)}?fields=id,username`,
                  { headers: { Authorization: `Bearer ${pToken}` } },
                );
                if (igProfileRes.ok) {
                  const igProfile = (await igProfileRes.json()) as MetaIgNode;
                  if (igProfile.username) foundIg.username = igProfile.username;
                }
              } catch {
                // Non-fatal: keep IG account ID
              }
            }
            page.instagram_business_account = foundIg;
          }
        }
      } catch {
        // Ignore single-page IG lookup error
      }
    }

    const pagesWithId = pages.filter((p): p is MetaPageNode & { id: string } => Boolean(p.id));
    const linkedIgIds = new Set<string>();
    for (const p of pagesWithId) {
      const ig = p.instagram_business_account ?? p.connected_instagram_account;
      if (ig?.id) linkedIgIds.add(ig.id);
    }

    // Discover standalone SUAT / Business assigned Instagram accounts (only for Instagram or bundle connect)
    const assignedIgList: MetaIgNode[] = [];
    if (shouldCheckInstagram && (Boolean(verifiedState.configId) || linkedIgIds.size === 0)) {
      try {
        const assignedPages = await fetchAllMetaGraphPages<MetaIgNode>(
          "https://graph.facebook.com/v21.0/me/assigned_instagram_accounts?fields=id,username",
          accessToken,
          10,
        );
        if (assignedPages.ok) {
          for (const ig of assignedPages.items) {
            if (!ig.id) continue;
            if (!ig.username && assignedPages.items.length <= 10) {
              try {
                const igProfileRes = await fetch(
                  `https://graph.facebook.com/v21.0/${encodeURIComponent(ig.id)}?fields=id,username`,
                  { headers: { Authorization: `Bearer ${accessToken}` } },
                );
                if (igProfileRes.ok) {
                  const igProfile = (await igProfileRes.json()) as MetaIgNode;
                  if (igProfile.username) ig.username = igProfile.username;
                }
              } catch {
                // Keep ID fallback
              }
            }
            if (!assignedIgList.some((x) => x.id === ig.id)) {
              assignedIgList.push(ig);
            }
          }
        }
      } catch {
        // Non-fatal
      }
    }

    const needsDeepPageDiscovery = shouldCheckPages && pages.length === 0;
    const needsDeepIgDiscovery =
      shouldCheckInstagram && linkedIgIds.size === 0 && assignedIgList.length === 0;

    // Deep Page & Instagram discovery fallbacks (granular_scopes target IDs, /page/instagram_accounts, user-token retry, /me/businesses)
    // Executes when primary Page discovery yielded zero Pages or when Instagram is requested and primary discovery yielded zero Instagram accounts.
    if (needsDeepPageDiscovery || needsDeepIgDiscovery) {
      const addDiscoveredPage = (candidate: MetaPageNode) => {
        if (!candidate.id) return;
        const existing = pages.find((p) => p.id === candidate.id);
        if (existing) {
          if (!existing.access_token && candidate.access_token) existing.access_token = candidate.access_token;
          if (!existing.name && candidate.name) existing.name = candidate.name;
          if (!existing.instagram_business_account?.id && candidate.instagram_business_account?.id) {
            existing.instagram_business_account = candidate.instagram_business_account;
          }
          if (!existing.connected_instagram_account?.id && candidate.connected_instagram_account?.id) {
            existing.connected_instagram_account = candidate.connected_instagram_account;
          }
          const resolvedBizId = candidate.business?.id || candidate.businessId;
          const resolvedBizName = candidate.business?.name || candidate.businessName;
          if (!existing.businessId && resolvedBizId) {
            existing.businessId = resolvedBizId;
          }
          if (!existing.businessName && resolvedBizName) {
            existing.businessName = resolvedBizName;
          }
        } else {
          if (candidate.business?.id && !candidate.businessId) candidate.businessId = candidate.business.id;
          if (candidate.business?.name && !candidate.businessName) candidate.businessName = candidate.business.name;
          pages.push(candidate);
        }
        const ig = candidate.instagram_business_account ?? candidate.connected_instagram_account;
        if (ig?.id) linkedIgIds.add(ig.id);
      };

      const addAssignedIg = (ig?: MetaIgNode | null) => {
        if (!ig?.id) return;
        if (linkedIgIds.has(ig.id)) return;
        if (!assignedIgList.some((x) => x.id === ig.id)) {
          assignedIgList.push(ig);
        }
      };

      const enrichPageInstagram = async (page: MetaPageNode) => {
        if (!page.id || !shouldCheckInstagram) return;
        const existingIg = page.instagram_business_account ?? page.connected_instagram_account;
        if (existingIg?.id) {
          linkedIgIds.add(existingIg.id);
          return;
        }
        const tokensToTry = page.access_token && page.access_token !== accessToken
          ? [accessToken, page.access_token]
          : [page.access_token || accessToken];
        for (const tok of tokensToTry) {
          // 1. Direct Page node lookup with alternate token (e.g. User Token when Page Token lacks IG access)
          if (tok === accessToken && page.access_token && page.access_token !== accessToken) {
            try {
              const res = await fetch(
                `https://graph.facebook.com/${META_GRAPH_API_VERSION}/${encodeURIComponent(page.id)}?fields=instagram_business_account{id,username},connected_instagram_account{id,username}`,
                { headers: { Authorization: `Bearer ${tok}` } },
              );
              if (res.ok) {
                const json = (await res.json()) as {
                  instagram_business_account?: MetaIgNode;
                  connected_instagram_account?: MetaIgNode;
                };
                const ig = json.instagram_business_account ?? json.connected_instagram_account;
                if (ig?.id) {
                  page.instagram_business_account = ig;
                  linkedIgIds.add(ig.id);
                  return;
                }
              }
            } catch {
              // Ignore
            }
          }
          // 2. Page /instagram_accounts edge (Business Integration / Portfolio Page grants)
          try {
            const edgeRes = await fetch(
              `https://graph.facebook.com/${META_GRAPH_API_VERSION}/${encodeURIComponent(page.id)}/instagram_accounts?fields=id,username`,
              { headers: { Authorization: `Bearer ${tok}` } },
            );
            if (edgeRes.ok) {
              const edgeJson = (await edgeRes.json()) as { data?: MetaIgNode[] };
              const ig = edgeJson.data?.find((item) => Boolean(item?.id));
              if (ig?.id) {
                page.instagram_business_account = ig;
                linkedIgIds.add(ig.id);
                return;
              }
            }
          } catch {
            // Ignore
          }
        }
      };

      // Step A: Re-check any already-discovered pages via user token & /instagram_accounts edge
      if (needsDeepIgDiscovery) {
        for (const page of pages) {
          await enrichPageInstagram(page);
        }
      }

      // Step B: Inspect debug_token granular_scopes target IDs for Pages and Instagram accounts
      const needStepB =
        (shouldCheckPages && pages.length === 0) ||
        (shouldCheckInstagram && linkedIgIds.size === 0 && assignedIgList.length === 0);
      if (needStepB) {
        const granularPageIds = new Set<string>();
        const granularIgIds = new Set<string>();
        for (const gs of introspected.granularScopes ?? []) {
          const isPageScope =
            gs.scope === "pages_show_list" ||
            gs.scope === "pages_read_engagement" ||
            gs.scope === "pages_messaging" ||
            gs.scope === "pages_manage_metadata" ||
            gs.scope === "pages_manage_posts" ||
            gs.scope === "pages_read_user_content" ||
            gs.scope === "pages_manage_engagement" ||
            gs.scope === "pages_manage_ads" ||
            gs.scope === "leads_retrieval";
          const isIgScope =
            gs.scope === "instagram_basic" ||
            gs.scope === "instagram_manage_messages" ||
            gs.scope === "instagram_manage_comments" ||
            gs.scope === "instagram_content_publish";
          for (const targetId of gs.targetIds ?? []) {
            const cleanId = String(targetId || "").trim();
            if (!cleanId) continue;
            if (shouldCheckPages && isPageScope && !pages.some((p) => p.id === cleanId)) {
              granularPageIds.add(cleanId);
            }
            if (shouldCheckInstagram && isIgScope && !linkedIgIds.has(cleanId)) {
              granularIgIds.add(cleanId);
            }
          }
        }

        for (const pageId of granularPageIds) {
          try {
            let pRes = await fetch(
              `https://graph.facebook.com/${META_GRAPH_API_VERSION}/${encodeURIComponent(pageId)}?fields=${primaryPageFields}`,
              { headers: { Authorization: `Bearer ${accessToken}` } },
            );
            if (!pRes.ok) {
              pRes = await fetch(
                `https://graph.facebook.com/${META_GRAPH_API_VERSION}/${encodeURIComponent(pageId)}?fields=id,name,access_token`,
                { headers: { Authorization: `Bearer ${accessToken}` } },
              );
            }
            if (!pRes.ok) {
              pRes = await fetch(
                `https://graph.facebook.com/${META_GRAPH_API_VERSION}/${encodeURIComponent(pageId)}?fields=id,name`,
                { headers: { Authorization: `Bearer ${accessToken}` } },
              );
            }
            if (pRes.ok) {
              const pJson = (await pRes.json()) as MetaPageNode;
              if (pJson.id) {
                addDiscoveredPage(pJson);
                if (shouldCheckInstagram) {
                  await enrichPageInstagram(pJson);
                }
              }
            }
          } catch {
            // Non-fatal
          }
        }

        for (const igId of granularIgIds) {
          if (linkedIgIds.has(igId)) continue;
          try {
            const igRes = await fetch(
              `https://graph.facebook.com/${META_GRAPH_API_VERSION}/${encodeURIComponent(igId)}?fields=id,username`,
              { headers: { Authorization: `Bearer ${accessToken}` } },
            );
            if (igRes.ok) {
              const igJson = (await igRes.json()) as MetaIgNode;
              addAssignedIg({ id: igJson.id || igId, ...(igJson.username ? { username: igJson.username } : {}) });
            }
          } catch {
            // Non-fatal
          }
        }
      }

      // Step C: Business Portfolio discovery (/me/businesses owned_pages, client_pages & Instagram accounts)
      const needStepC =
        (shouldCheckPages && pages.length === 0) ||
        (shouldCheckInstagram && linkedIgIds.size === 0 && assignedIgList.length === 0);
      if (needStepC) {
        type BizIgNode = {
          id?: string;
          name?: string;
          owned_pages?: { data?: MetaPageNode[]; paging?: { next?: string } };
          client_pages?: { data?: MetaPageNode[]; paging?: { next?: string } };
          owned_instagram_accounts?: { data?: MetaIgNode[]; paging?: { next?: string } };
          client_instagram_accounts?: { data?: MetaIgNode[]; paging?: { next?: string } };
          instagram_accounts?: { data?: MetaIgNode[]; paging?: { next?: string } };
        };
        try {
          const bizFields = shouldCheckInstagram
            ? `id,name,owned_pages{${pageFieldsWithIg}},client_pages{${pageFieldsWithIg}},owned_instagram_accounts{id,username},client_instagram_accounts{id,username},instagram_accounts{id,username}`
            : `id,name,owned_pages{${pageFieldsWithoutIg}},client_pages{${pageFieldsWithoutIg}}`;
          let bizRes = await fetchAllMetaGraphPages<BizIgNode>(
            `https://graph.facebook.com/${META_GRAPH_API_VERSION}/me/businesses?fields=${bizFields}`,
            accessToken,
            5,
          );
          if (!bizRes.ok) {
            bizRes = await fetchAllMetaGraphPages<BizIgNode>(
              `https://graph.facebook.com/${META_GRAPH_API_VERSION}/me/businesses?fields=id,name`,
              accessToken,
              5,
            );
          }
          if (bizRes.ok) {
            for (const b of bizRes.items) {
              const bizMeta = b.id
                ? { businessId: b.id, ...(b.name ? { businessName: b.name } : {}) }
                : {};
              const pageBatches: MetaPageNode[] = [
                ...(b.owned_pages?.data ?? []),
                ...(b.client_pages?.data ?? []),
              ];
              const igBatches: MetaIgNode[] = [
                ...(b.owned_instagram_accounts?.data ?? []),
                ...(b.client_instagram_accounts?.data ?? []),
                ...(b.instagram_accounts?.data ?? []),
              ];

              const hasInlineEdges = Boolean(
                b.owned_pages ||
                  b.client_pages ||
                  (shouldCheckInstagram &&
                    (b.owned_instagram_accounts ||
                      b.client_instagram_accounts ||
                      b.instagram_accounts)),
              );
              if (b.id && !hasInlineEdges) {
                for (const pageEdge of ["owned_pages", "client_pages"]) {
                  let ep = await fetchAllMetaGraphPages<MetaPageNode>(
                    `https://graph.facebook.com/${META_GRAPH_API_VERSION}/${encodeURIComponent(b.id)}/${pageEdge}?fields=${primaryPageFields}`,
                    accessToken,
                    5,
                  ).catch(() => ({ ok: false as const, items: [] as MetaPageNode[] }));
                  if (!ep.ok) {
                    ep = await fetchAllMetaGraphPages<MetaPageNode>(
                      `https://graph.facebook.com/${META_GRAPH_API_VERSION}/${encodeURIComponent(b.id)}/${pageEdge}?fields=id,name,access_token`,
                      accessToken,
                      5,
                    ).catch(() => ({ ok: false as const, items: [] as MetaPageNode[] }));
                  }
                  if (ep.ok) pageBatches.push(...ep.items);
                }
                if (shouldCheckInstagram) {
                  for (const igEdge of [
                    "owned_instagram_accounts",
                    "client_instagram_accounts",
                    "instagram_accounts",
                  ]) {
                    const eig = await fetchAllMetaGraphPages<MetaIgNode>(
                      `https://graph.facebook.com/${META_GRAPH_API_VERSION}/${encodeURIComponent(b.id)}/${igEdge}?fields=id,username`,
                      accessToken,
                      5,
                    ).catch(() => ({ ok: false as const, items: [] as MetaIgNode[] }));
                    if (eig.ok) igBatches.push(...eig.items);
                  }
                }
              }

              for (const p of pageBatches) {
                if (!p.id) continue;
                const enrichedPage: MetaPageNode = { ...p, ...bizMeta };
                addDiscoveredPage(enrichedPage);
                if (shouldCheckInstagram) {
                  await enrichPageInstagram(enrichedPage);
                }
              }
              if (shouldCheckInstagram) {
                for (const ig of igBatches) {
                  addAssignedIg(ig);
                }
              }
            }
          }
        } catch {
          // Non-fatal
        }
      }

      // Refresh pagesWithId / linkedIgIds snapshot after fallbacks
      pagesWithId.length = 0;
      for (const p of pages) {
        if (p.id) pagesWithId.push(p as MetaPageNode & { id: string });
      }
      if (shouldCheckInstagram) {
        for (const p of pagesWithId) {
          const ig = p.instagram_business_account ?? p.connected_instagram_account;
          if (ig?.id) linkedIgIds.add(ig.id);
        }
      }
    }

    // Discover Authorized Businesses, WABAs (owned + client), and Phone Numbers (paginated)
    type WaPhoneNode = {
      id?: string;
      display_phone_number?: string;
      verified_name?: string;
      quality_rating?: string;
    };
    type WaWabaNode = {
      id?: string;
      name?: string;
      phone_numbers?: { data?: WaPhoneNode[]; paging?: { next?: string } };
    };
    type MetaBusinessNode = {
      id?: string;
      name?: string;
      owned_whatsapp_business_accounts?: { data?: WaWabaNode[]; paging?: { next?: string } };
      client_whatsapp_business_accounts?: { data?: WaWabaNode[]; paging?: { next?: string } };
    };

    const discoveredBusinesses: Array<{ id: string; name: string }> = [];
    const discoveredWabas: Array<{
      businessId?: string;
      businessName?: string;
      id?: string;
      name?: string;
      phone_numbers?: WaPhoneNode[];
    }> = [];

    if (shouldCheckWhatsApp) {
      const seenWabaIds = new Set<string>();
      const pushWabaNode = async (
        w: WaWabaNode,
        bizMeta?: { id?: string; name?: string },
      ): Promise<void> => {
        if (!w.id && !w.phone_numbers?.data?.length) return;
        const phoneNodes: WaPhoneNode[] = [...(w.phone_numbers?.data ?? [])];
        const phoneNext = sanitizeSafeMetaGraphNextUrl(w.phone_numbers?.paging?.next);
        if (phoneNext) {
          const extraPhones = await fetchAllMetaGraphPages<WaPhoneNode>(phoneNext, accessToken, 5);
          if (extraPhones.ok) phoneNodes.push(...extraPhones.items);
        }
        if (w.id && phoneNodes.length === 0) {
          try {
            const directPhones = await fetchAllMetaGraphPages<WaPhoneNode>(
              `https://graph.facebook.com/${META_GRAPH_API_VERSION}/${encodeURIComponent(w.id)}/phone_numbers?fields=id,display_phone_number,verified_name,quality_rating`,
              accessToken,
              5,
            );
            if (directPhones.ok) {
              for (const p of directPhones.items) {
                if (p.id && !phoneNodes.some((x) => x.id === p.id)) {
                  phoneNodes.push(p);
                }
              }
            }
          } catch {
            // Non-fatal
          }
        }
        if (w.id) seenWabaIds.add(w.id);
        discoveredWabas.push({
          ...(bizMeta?.id ? { businessId: bizMeta.id } : {}),
          ...(bizMeta?.name ? { businessName: bizMeta.name } : {}),
          ...(w.id ? { id: w.id } : {}),
          ...(w.name ? { name: w.name } : {}),
          phone_numbers: phoneNodes,
        });
      };

      try {
        let bizPages = await fetchAllMetaGraphPages<MetaBusinessNode>(
          `https://graph.facebook.com/${META_GRAPH_API_VERSION}/me/businesses?fields=id,name,owned_whatsapp_business_accounts{id,name,phone_numbers{id,display_phone_number,verified_name,quality_rating}},client_whatsapp_business_accounts{id,name,phone_numbers{id,display_phone_number,verified_name,quality_rating}}`,
          accessToken,
          10,
        );
        if (!bizPages.ok) {
          bizPages = await fetchAllMetaGraphPages<MetaBusinessNode>(
            `https://graph.facebook.com/${META_GRAPH_API_VERSION}/me/businesses?fields=id,name,owned_whatsapp_business_accounts{id,name,phone_numbers{id,display_phone_number,verified_name,quality_rating}}`,
            accessToken,
            10,
          );
        }
        if (!bizPages.ok) {
          bizPages = await fetchAllMetaGraphPages<MetaBusinessNode>(
            `https://graph.facebook.com/${META_GRAPH_API_VERSION}/me/businesses?fields=id,name`,
            accessToken,
            10,
          );
        }
        if (bizPages.ok) {
          for (const b of bizPages.items) {
            if (b.id && !discoveredBusinesses.some((x) => x.id === b.id)) {
              discoveredBusinesses.push({ id: b.id, name: b.name || `Business ${b.id}` });
            }
            const wabaNodes: WaWabaNode[] = [
              ...(b.owned_whatsapp_business_accounts?.data ?? []),
              ...(b.client_whatsapp_business_accounts?.data ?? []),
            ];
            const ownedNext = sanitizeSafeMetaGraphNextUrl(
              b.owned_whatsapp_business_accounts?.paging?.next,
            );
            if (ownedNext) {
              const extraWabas = await fetchAllMetaGraphPages<WaWabaNode>(
                ownedNext,
                accessToken,
                5,
              );
              if (extraWabas.ok) wabaNodes.push(...extraWabas.items);
            }
            const clientNext = sanitizeSafeMetaGraphNextUrl(
              b.client_whatsapp_business_accounts?.paging?.next,
            );
            if (clientNext) {
              const extraClientWabas = await fetchAllMetaGraphPages<WaWabaNode>(
                clientNext,
                accessToken,
                5,
              );
              if (extraClientWabas.ok) wabaNodes.push(...extraClientWabas.items);
            }
            if (
              b.id &&
              !b.owned_whatsapp_business_accounts &&
              !b.client_whatsapp_business_accounts
            ) {
              for (const edge of [
                "owned_whatsapp_business_accounts",
                "client_whatsapp_business_accounts",
              ]) {
                const edgePages = await fetchAllMetaGraphPages<WaWabaNode>(
                  `https://graph.facebook.com/${META_GRAPH_API_VERSION}/${encodeURIComponent(b.id)}/${edge}?fields=id,name,phone_numbers{id,display_phone_number,verified_name,quality_rating}`,
                  accessToken,
                  5,
                ).catch(() => ({ ok: false as const, items: [] as WaWabaNode[] }));
                if (edgePages.ok) wabaNodes.push(...edgePages.items);
              }
            }
            for (const w of wabaNodes) {
              if (w.id && seenWabaIds.has(w.id)) continue;
              await pushWabaNode(w, {
                ...(b.id ? { id: b.id } : {}),
                ...(b.name ? { name: b.name } : {}),
              });
            }
          }
        }

        // Direct fallback via debug_token granular_scopes target_ids (Embedded Signup / client WABAs)
        const granularWabaIds = new Set<string>();
        for (const gs of introspected.granularScopes ?? []) {
          if (
            gs.scope === "whatsapp_business_management" ||
            gs.scope === "whatsapp_business_messaging"
          ) {
            for (const targetId of gs.targetIds ?? []) {
              const cleanTargetId = String(targetId || "").trim();
              if (cleanTargetId && !seenWabaIds.has(cleanTargetId)) {
                granularWabaIds.add(cleanTargetId);
              }
            }
          }
        }
        for (const wabaId of granularWabaIds) {
          if (seenWabaIds.has(wabaId)) continue;
          try {
            const wabaRes = await fetch(
              `https://graph.facebook.com/${META_GRAPH_API_VERSION}/${encodeURIComponent(wabaId)}?fields=id,name,owner_business_info{id,name},phone_numbers{id,display_phone_number,verified_name,quality_rating}`,
              { headers: { Authorization: `Bearer ${accessToken}` } },
            );
            if (wabaRes.ok) {
              const wabaJson = (await wabaRes.json()) as WaWabaNode & {
                owner_business_info?: { id?: string; name?: string };
              };
              const ownerBizId = wabaJson.owner_business_info?.id;
              const ownerBizName = wabaJson.owner_business_info?.name;
              if (ownerBizId && !discoveredBusinesses.some((x) => x.id === ownerBizId)) {
                discoveredBusinesses.push({
                  id: ownerBizId,
                  name: ownerBizName || `Business ${ownerBizId}`,
                });
              }
              await pushWabaNode(
                { ...wabaJson, id: wabaJson.id || wabaId },
                {
                  ...(ownerBizId ? { id: ownerBizId } : {}),
                  ...(ownerBizName ? { name: ownerBizName } : {}),
                },
              );
            }
          } catch {
            // Non-fatal
          }
        }

        // System User / Business Login fallback for directly assigned WhatsApp Business Accounts
        if (discoveredWabas.length === 0) {
          try {
            const assignedWabas = await fetchAllMetaGraphPages<
              WaWabaNode & { owner_business_info?: { id?: string; name?: string } }
            >(
              `https://graph.facebook.com/${META_GRAPH_API_VERSION}/me/assigned_whatsapp_business_accounts?fields=id,name,owner_business_info{id,name},phone_numbers{id,display_phone_number,verified_name,quality_rating}`,
              accessToken,
              5,
            );
            if (assignedWabas.ok) {
              for (const aw of assignedWabas.items) {
                if (!aw.id || seenWabaIds.has(aw.id)) continue;
                const ownerBizId = aw.owner_business_info?.id;
                const ownerBizName = aw.owner_business_info?.name;
                if (ownerBizId && !discoveredBusinesses.some((x) => x.id === ownerBizId)) {
                  discoveredBusinesses.push({
                    id: ownerBizId,
                    name: ownerBizName || `Business ${ownerBizId}`,
                  });
                }
                await pushWabaNode(
                  aw,
                  ownerBizId
                    ? { id: ownerBizId, ...(ownerBizName ? { name: ownerBizName } : {}) }
                    : undefined,
                );
              }
            }
          } catch {
            // Non-fatal
          }
        }
      } catch {
        // Non-fatal
      }
    }

    // Discover Ad Accounts only when Ads channel (or full bundle with ads scope) is requested
    interface DiscoveredAdAccountNode {
      id?: string;
      name?: string;
      business?: { id?: string; name?: string };
      currency?: string;
      timezone_name?: string;
      account_status?: number;
      disable_reason?: number;
      amount_spent?: string | number;
      balance?: string | number;
      spend_cap?: string | number;
      is_prepay_account?: boolean;
      min_daily_budget?: number;
      funding_source_details?: { id?: string; display_string?: string; type?: number };
    }
    const discoveredAdAccounts: DiscoveredAdAccountNode[] = [];
    const shouldCheckAds =
      isIncrementalAdsFlow ||
      verifiedState.channel === "full_29" ||
      (isBundleChannel &&
        (grantedScopesList.includes("ads_read") || grantedScopesList.includes("ads_management")));
    if (shouldCheckAds) {
      try {
        const adFields = [
          "id",
          "name",
          "business{id,name}",
          "currency",
          "timezone_name",
          "account_status",
          "disable_reason",
          "amount_spent",
          "balance",
          "spend_cap",
          "is_prepay_account",
          "min_daily_budget",
          "funding_source_details{id,display_string,type}",
        ].join(",");
        let adPages = await fetchAllMetaGraphPages<DiscoveredAdAccountNode>(
          `https://graph.facebook.com/${META_GRAPH_API_VERSION}/me/adaccounts?fields=${encodeURIComponent(adFields)}&limit=25`,
          accessToken,
          10,
        );
        if (!adPages.ok) {
          const coreAdFields = [
            "id",
            "name",
            "currency",
            "timezone_name",
            "account_status",
            "disable_reason",
            "amount_spent",
            "balance",
            "spend_cap",
            "is_prepay_account",
            "min_daily_budget",
          ].join(",");
          adPages = await fetchAllMetaGraphPages<DiscoveredAdAccountNode>(
            `https://graph.facebook.com/${META_GRAPH_API_VERSION}/me/adaccounts?fields=${encodeURIComponent(coreAdFields)}&limit=25`,
            accessToken,
            10,
          );
        }
        if (adPages.ok) {
          discoveredAdAccounts.push(...adPages.items);
        }
      } catch {
        // Non-fatal
      }
    }

    let fallbackScopes: string[] = [];
    if (grantedScopesList.length === 0) {
      try {
        fallbackScopes = resolveMetaOAuthScopes(verifiedState.channel, verifiedState.capabilities)
          .split(",")
          .filter(Boolean);
      } catch {
        fallbackScopes = [];
      }
    }
    const effectiveGranted = grantedScopesList.length > 0 ? grantedScopesList : fallbackScopes;

    const uniqueIgIds = new Set<string>([...linkedIgIds]);
    for (const ig of assignedIgList) {
      if (ig.id) uniqueIgIds.add(ig.id);
    }
    const allWaPhones = discoveredWabas.flatMap((w) =>
      (w.phone_numbers ?? [])
        .filter((ph): ph is WaPhoneNode & { id: string } => Boolean(ph.id))
        .map((ph) => ({ waba: w, phone: ph })),
    );
    const totalAssetCandidates =
      pagesWithId.length + uniqueIgIds.size + allWaPhones.length + discoveredAdAccounts.length;

    const pagesWithIgCount = pagesWithId.filter((p) =>
      Boolean(p.instagram_business_account?.id || p.connected_instagram_account?.id),
    ).length;

    // Never silently auto-select when multiple candidate assets exist (except legacy non-config_id single-IG secondary page flow)
    const isLegacySingleIgSecondaryPage =
      !verifiedState.configId &&
      !verifiedState.explicitSelection &&
      pagesWithId.length > 1 &&
      pagesWithIgCount === 1 &&
      uniqueIgIds.size === 1 &&
      allWaPhones.length === 0 &&
      discoveredAdAccounts.length === 0;

    const requiresSelection =
      totalAssetCandidates > 0 &&
      (Boolean(verifiedState.explicitSelection) ||
        (isIncrementalAdsFlow
          ? false
          : isFacebookOnlyChannel
            ? pagesWithId.length > 1 && !isLegacySingleIgSecondaryPage
            : isInstagramOnlyChannel
              ? uniqueIgIds.size > 1
              : isWhatsAppChannel
                ? allWaPhones.length > 1
                : uniqueIgIds.size > 1 ||
                  allWaPhones.length > 1 ||
                  (pagesWithId.length > 1 && !isLegacySingleIgSecondaryPage) ||
                  (Boolean(verifiedState.configId) && discoveredAdAccounts.length > 1)));

    const effectiveTokenType: MetaLoginTokenType =
      verifiedState.tokenType ?? (verifiedState.configId ? "system_user_token" : "user_token");

    if (requiresSelection) {
      // Persist short-lived server-side discovery session ONLY — leave existing tenant connections 100% intact!
      const discoveryRes = await completeMetaAssetDiscoveryFromOAuth({
        userId: verifiedState.userId,
        provider: "meta",
        useCase: verifiedState.channel,
        appId: metaAppId,
        ...(verifiedState.configId ? { configId: verifiedState.configId } : {}),
        tokenType: effectiveTokenType,
        metaUserId,
        accessToken,
        grantedScopes: effectiveGranted,
        declinedScopes: declinedScopesList,
        ...(introspected.tokenExpiresAt ? { tokenExpiresAt: introspected.tokenExpiresAt } : {}),
        ...(introspected.dataAccessExpiresAt
          ? { dataAccessExpiresAt: introspected.dataAccessExpiresAt }
          : {}),
        requiresSelection: true,
        businesses: discoveredBusinesses,
        pages: isWhatsAppChannel || isIncrementalAdsFlow ? [] : pagesWithId,
        assignedInstagram: shouldCheckInstagram ? assignedIgList : [],
        wabas: shouldCheckWhatsApp ? discoveredWabas : [],
        adAccounts: shouldCheckAds ? discoveredAdAccounts : [],
      });

      const foundCount = discoveryRes.assets.length;
      const pickMessage = isFacebookOnlyChannel
        ? `Found ${foundCount} Facebook Pages. Pick the Page to connect in Selliboo, then click Connect selected.`
        : isInstagramOnlyChannel
          ? `Found ${foundCount} Instagram accounts. Pick the account to connect in Selliboo, then click Connect selected.`
          : isWhatsAppChannel
            ? `Found ${foundCount} WhatsApp Business numbers. Pick the number to connect in Selliboo, then click Connect selected.`
            : `Found ${foundCount} Meta accounts. Tick the ones you want to connect, then click Connect selected.`;
      return oauthPopupHtml({
        ok: true,
        channel: verifiedState.channel,
        message: pickMessage,
        targetOrigin: verifiedState.returnOrigin,
        grantedScopes: effectiveGranted,
        requiresAssetConfirmation: true,
        discoverySessionId: discoveryRes.session.id,
        discoveredAssetsCount: foundCount,
      });
    }

    // Unambiguous single-asset path (check cross-tenant conflicts before activating)
    const confirmedAssetIds: string[] = [];
    const conflictWarnings: string[] = [];

    const pageWithIg = pagesWithId.find((p) =>
      Boolean(p.instagram_business_account?.id || p.connected_instagram_account?.id),
    );
    const selectedPage = pageWithIg ?? pagesWithId[0];
    const shouldSaveFacebook = shouldCheckPages && !isInstagramOnlyChannel;
    const shouldSaveLinkedIg = shouldCheckInstagram;

    // Single-channel auto-connect leaves unrelated already-connected channels untouched
    if (shouldCheckPages && selectedPage?.id) {
      const pageToken = selectedPage.access_token || accessToken;
      const igNode =
        selectedPage.instagram_business_account ?? selectedPage.connected_instagram_account;
      const dupPage = shouldSaveFacebook
        ? await findOtherTenantUsingFacebookPage(selectedPage.id, verifiedState.userId)
        : null;
      if (shouldSaveFacebook && dupPage) {
        conflictWarnings.push(
          `Facebook Page "${selectedPage.name || selectedPage.id}" is already connected to another Selliboo workspace.`,
        );
      } else {
        const inlineTasks = Array.isArray(selectedPage.tasks)
          ? selectedPage.tasks
              .filter((t): t is string => typeof t === "string" && t.trim().length > 0)
              .map((t) => t.trim().toUpperCase())
          : [];
        const pageTasks =
          inlineTasks.length > 0
            ? inlineTasks
            : await inspectMetaPageTasks(selectedPage.id, pageToken);

        let fbSnapshot: ReturnType<typeof evaluateMetaChannelCapabilitySnapshot> | undefined;
        if (shouldSaveFacebook) {
          connectedFbName = selectedPage.name || selectedPage.id;
          confirmedAssetIds.push(selectedPage.id);
          fbSnapshot = evaluateMetaChannelCapabilitySnapshot({
            channel: "facebook",
            provider: "meta",
            assetId: selectedPage.id,
            assetName: selectedPage.name || "Facebook Page",
            tokenStatus:
              introspected.tokenStatus === "missing" ? "valid" : introspected.tokenStatus,
            tokenExpiresAt: introspected.tokenExpiresAt,
            dataAccessExpiresAt: introspected.dataAccessExpiresAt,
            grantedScopes: effectiveGranted,
            declinedScopes: declinedScopesList,
            assetTasks: pageTasks,
            optedInCapabilities: verifiedState.capabilities as MetaCapabilityId[] | undefined,
            checkedAt: now,
          });
        }

        let igChannelToSave: TenantInstagramChannel | undefined;
        if (shouldSaveLinkedIg && igNode?.id) {
          const dupIg = await findOtherTenantUsingInstagramAccount(igNode.id, verifiedState.userId);
          const existingTenant = await getTenantChannels(verifiedState.userId, {
            bypassCache: true,
          });
          const prevIg = existingTenant?.instagram;
          const keepExistingDirect =
            prevIg?.connected &&
            prevIg.authProvider === "instagram_login" &&
            !isInstagramOnlyChannel &&
            !verifiedState.confirmSwitch;

          if (dupIg) {
            conflictWarnings.push(
              `Instagram @${igNode.username || igNode.id} is already connected to another Selliboo workspace.`,
            );
          } else if (!keepExistingDirect) {
            connectedIgHandle = (igNode.username || igNode.id).replace(/^@/, "");
            confirmedAssetIds.push(igNode.id);
            const isSwitchingFromDirect =
              Boolean(prevIg?.connected) &&
              Boolean(prevIg?.accountId) &&
              prevIg?.authProvider === "instagram_login";
            const nextHistory: InstagramConnectionHistoryEntry[] = [
              ...(prevIg?.connectionHistory ?? []),
            ];
            if (isSwitchingFromDirect && prevIg) {
              nextHistory.push({
                authProvider: "instagram_login",
                accountId: prevIg.accountId,
                handle: prevIg.handle,
                connectedAt: prevIg.updatedAt || now,
                replacedAt: now,
                reason: "Switched to Facebook Login (history preserved)",
              });
            }
            const igSnapshot = evaluateMetaChannelCapabilitySnapshot({
              channel: "instagram",
              provider: "meta",
              assetId: igNode.id,
              assetName: connectedIgHandle,
              tokenStatus:
                introspected.tokenStatus === "missing" ? "valid" : introspected.tokenStatus,
              tokenExpiresAt: introspected.tokenExpiresAt,
              dataAccessExpiresAt: introspected.dataAccessExpiresAt,
              grantedScopes: effectiveGranted,
              declinedScopes: declinedScopesList,
              assetTasks: pageTasks,
              optedInCapabilities: verifiedState.capabilities as MetaCapabilityId[] | undefined,
              checkedAt: now,
            });
            igChannelToSave = {
              connected: true,
              connectionMode: "oauth",
              authProvider: "meta",
              accountId: igNode.id,
              handle: (igNode.username || "").replace(/^@/, ""),
              linkedPageId: selectedPage.id,
              linkedPageName: selectedPage.name || "Facebook Page",
              appId: metaAppId,
              ...(verifiedState.configId ? { configId: verifiedState.configId } : {}),
              tokenType: "facebook_page_token",
              tokenRef: computeInstagramTokenRef(pageToken, "meta"),
              grantedScopes: effectiveGranted,
              ...(introspected.tokenExpiresAt
                ? { tokenExpiresAt: introspected.tokenExpiresAt }
                : {}),
              ...(nextHistory.length > 0 ? { connectionHistory: nextHistory } : {}),
              accessToken: pageToken,
              capabilitiesSnapshot: igSnapshot,
              lastHealthCheck: {
                status: declinedScopesList.length > 0 ? "warning" : "healthy",
                detail:
                  declinedScopesList.length > 0
                    ? `Connected via Facebook Login (@${igNode.username || igNode.id}) with declined permissions: ${declinedScopesList.join(", ")}`
                    : `Connected via Facebook Login (@${igNode.username || igNode.id})`,
                checkedAt: now,
              },
              updatedAt: now,
            };
          }
        }

        if (shouldSaveFacebook || igChannelToSave) {
          await upsertTenantChannels(verifiedState.userId, (cur) => ({
            ...cur,
            ...(metaUserId ? { metaUserId } : {}),
            ...(shouldSaveFacebook && fbSnapshot
              ? {
                  facebook: {
                    connected: true,
                    connectionMode: "oauth",
                    pageId: selectedPage.id,
                    pageName: selectedPage.name || "Facebook Page",
                    appId: metaAppId,
                    ...(verifiedState.configId ? { configId: verifiedState.configId } : {}),
                    ...(selectedPage.businessId ? { businessId: selectedPage.businessId } : {}),
                    tokenType: "facebook_page_token",
                    accessToken: pageToken,
                    capabilitiesSnapshot: fbSnapshot,
                    lastHealthCheck: {
                      status: declinedScopesList.length > 0 ? "warning" : "healthy",
                      detail:
                        declinedScopesList.length > 0
                          ? `Connected via Meta (${selectedPage.name || selectedPage.id}) with declined permissions: ${declinedScopesList.join(", ")}`
                          : `Connected via Meta (${selectedPage.name || selectedPage.id})`,
                      checkedAt: now,
                    },
                    updatedAt: now,
                  },
                }
              : {}),
            ...(igChannelToSave ? { instagram: igChannelToSave } : {}),
          }));
        }

        // Automatic verified webhook subscriptions (with allowlisted fields, readback & drift state)
        let linkedPageSubHealthy = false;
        if (shouldSaveFacebook) {
          const fbSubRes = await ensureMetaAssetWebhookSubscription({
            userId: verifiedState.userId,
            asset: {
              assetId: selectedPage.id,
              assetType: "facebook_page",
              provider: "facebook_business",
              grantedScopes: effectiveGranted,
              appId: metaAppId,
              apiVersion: META_GRAPH_API_VERSION,
            },
            token: pageToken,
            enableLeadgen: effectiveGranted.includes("leads_retrieval"),
          }).catch(() => null);
          if (fbSubRes?.ok) {
            linkedPageSubHealthy = true;
          } else if (fbSubRes && !fbSubRes.ok && fbSubRes.record?.lastProviderResponse?.httpStatus) {
            await upsertTenantChannels(verifiedState.userId, (cur) => ({
              ...cur,
              ...(cur.facebook
                ? {
                    facebook: {
                      ...cur.facebook,
                      lastHealthCheck: {
                        status: "warning",
                        detail: `Connected (${selectedPage.name || selectedPage.id}), but webhook subscription needs repair: ${fbSubRes.error || "failed"}`,
                        checkedAt: now,
                      },
                    },
                  }
                : {}),
            }));
          }
          discoveredCount++;
        }
        if (igChannelToSave) {
          let resolvedViaLinkedPage =
            shouldSaveFacebook &&
            linkedPageSubHealthy &&
            igChannelToSave.linkedPageId === selectedPage.id;
          const igSubRes = resolvedViaLinkedPage
            ? null
            : await ensureMetaAssetWebhookSubscription({
                userId: verifiedState.userId,
                asset: {
                  assetId: igChannelToSave.accountId,
                  assetType: "instagram_account",
                  provider: "instagram_via_meta",
                  grantedScopes: effectiveGranted,
                  appId: metaAppId,
                  apiVersion: META_GRAPH_API_VERSION,
                },
                token: igChannelToSave.accessToken || pageToken,
              }).catch(() => null);
          if (
            !resolvedViaLinkedPage &&
            igSubRes &&
            !igSubRes.ok &&
            igChannelToSave.linkedPageId &&
            isUnsupportedLinkedIgWebhookSubscriptionError(igSubRes.error)
          ) {
            if (shouldSaveFacebook) {
              resolvedViaLinkedPage = linkedPageSubHealthy;
            } else {
              const fallbackPageSub = await ensureMetaAssetWebhookSubscription({
                userId: verifiedState.userId,
                asset: {
                  assetId: igChannelToSave.linkedPageId,
                  assetType: "facebook_page",
                  provider: "facebook_business",
                  grantedScopes: effectiveGranted,
                  appId: metaAppId,
                  apiVersion: META_GRAPH_API_VERSION,
                },
                token: pageToken,
              }).catch(() => null);
              resolvedViaLinkedPage = Boolean(fallbackPageSub?.ok);
            }
          }
          if (
            igSubRes &&
            !igSubRes.ok &&
            igSubRes.record?.lastProviderResponse?.httpStatus &&
            !resolvedViaLinkedPage
          ) {
            await upsertTenantChannels(verifiedState.userId, (cur) => ({
              ...cur,
              ...(cur.instagram
                ? {
                    instagram: {
                      ...cur.instagram,
                      lastHealthCheck: {
                        status: "warning",
                        detail: `Connected (@${igChannelToSave.handle || igChannelToSave.accountId}), but webhook subscription needs repair: ${igSubRes.error || "failed"}`,
                        checkedAt: now,
                      },
                    },
                  }
                : {}),
            }));
          }
          if (!shouldSaveFacebook) discoveredCount++;
        }
      }
    }

    // Single standalone SUAT assigned Instagram account (without a linked Facebook Page)
    if (
      shouldSaveLinkedIg &&
      !connectedIgHandle &&
      assignedIgList.length === 1 &&
      assignedIgList[0]?.id
    ) {
      const assignedIg = assignedIgList[0];
      const dupAssigned = await findOtherTenantUsingInstagramAccount(
        assignedIg.id!,
        verifiedState.userId,
      );
      if (dupAssigned) {
        conflictWarnings.push(
          `Instagram @${assignedIg.username || assignedIg.id} is already connected to another Selliboo workspace.`,
        );
      } else {
        const cleanHandle = (assignedIg.username || assignedIg.id!).replace(/^@/, "");
        connectedIgHandle = cleanHandle;
        confirmedAssetIds.push(assignedIg.id!);
        const igSnapshot = evaluateMetaChannelCapabilitySnapshot({
          channel: "instagram",
          provider: "meta",
          assetId: assignedIg.id!,
          assetName: cleanHandle,
          tokenStatus: introspected.tokenStatus === "missing" ? "valid" : introspected.tokenStatus,
          tokenExpiresAt: introspected.tokenExpiresAt,
          dataAccessExpiresAt: introspected.dataAccessExpiresAt,
          grantedScopes: effectiveGranted,
          declinedScopes: declinedScopesList,
          optedInCapabilities: verifiedState.capabilities as MetaCapabilityId[] | undefined,
          checkedAt: now,
        });
        await upsertTenantChannels(verifiedState.userId, (cur) => ({
          ...cur,
          ...(metaUserId ? { metaUserId } : {}),
          instagram: {
            connected: true,
            connectionMode: "oauth",
            authProvider: "meta",
            accountId: assignedIg.id!,
            handle: (assignedIg.username || "").replace(/^@/, ""),
            appId: metaAppId,
            ...(verifiedState.configId ? { configId: verifiedState.configId } : {}),
            tokenType:
              effectiveTokenType === "system_user_token" ? "system_user_token" : "meta_user_token",
            tokenRef: computeInstagramTokenRef(accessToken, "meta"),
            grantedScopes: effectiveGranted,
            ...(introspected.tokenExpiresAt ? { tokenExpiresAt: introspected.tokenExpiresAt } : {}),
            accessToken,
            capabilitiesSnapshot: igSnapshot,
            lastHealthCheck: {
              status: declinedScopesList.length > 0 ? "warning" : "healthy",
              detail: `Connected via Meta (@${cleanHandle})`,
              checkedAt: now,
            },
            updatedAt: now,
          },
        }));
        const assignedSubRes = await ensureMetaAssetWebhookSubscription({
          userId: verifiedState.userId,
          asset: {
            assetId: assignedIg.id!,
            assetType: "instagram_account",
            provider: "instagram_via_meta",
            grantedScopes: effectiveGranted,
            appId: metaAppId,
            apiVersion: META_GRAPH_API_VERSION,
          },
          token: accessToken,
        }).catch(() => null);
        if (
          assignedSubRes &&
          !assignedSubRes.ok &&
          assignedSubRes.record?.lastProviderResponse?.httpStatus
        ) {
          await upsertTenantChannels(verifiedState.userId, (cur) => ({
            ...cur,
            ...(cur.instagram
              ? {
                  instagram: {
                    ...cur.instagram,
                    lastHealthCheck: {
                      status: "warning",
                      detail: `Connected (@${cleanHandle}), but webhook subscription needs repair: ${assignedSubRes.error || "failed"}`,
                      checkedAt: now,
                    },
                  },
                }
              : {}),
          }));
        }
        discoveredCount++;
      }
    }

    // Single unambiguous WhatsApp phone number
    if (shouldCheckWhatsApp && allWaPhones.length === 1 && allWaPhones[0]) {
      const { waba, phone: firstPhone } = allWaPhones[0];
      const dupWa = await findOtherTenantUsingWhatsAppPhone(firstPhone.id, verifiedState.userId);
      const isPlatformWa = matchesPlatformWhatsAppCredential({
        accessToken,
        phoneNumberId: firstPhone.id,
      }).matchesAny;
      if (isPlatformWa) {
        conflictWarnings.push(
          `WhatsApp number ${firstPhone.display_phone_number || firstPhone.id} uses Selliboo platform operational credentials and cannot be assigned to a merchant workspace.`,
        );
      } else if (!waba.id?.trim()) {
        conflictWarnings.push(
          `WhatsApp number ${firstPhone.display_phone_number || firstPhone.id} is missing a verified WhatsApp Business Account ID (WABA ID).`,
        );
      } else if (dupWa) {
        conflictWarnings.push(
          `WhatsApp number ${firstPhone.display_phone_number || firstPhone.id} is already connected to another Selliboo workspace.`,
        );
      } else {
        const displayPhone = firstPhone.display_phone_number || "";
        connectedWaPhone = firstPhone.verified_name || displayPhone || firstPhone.id;
        confirmedAssetIds.push(firstPhone.id);
        const waSnapshot = evaluateMetaChannelCapabilitySnapshot({
          channel: "whatsapp",
          provider: "meta",
          assetId: firstPhone.id,
          assetName: firstPhone.verified_name || displayPhone || firstPhone.id,
          tokenStatus: introspected.tokenStatus === "missing" ? "valid" : introspected.tokenStatus,
          tokenExpiresAt: introspected.tokenExpiresAt,
          dataAccessExpiresAt: introspected.dataAccessExpiresAt,
          grantedScopes: effectiveGranted,
          declinedScopes: declinedScopesList,
          optedInCapabilities: verifiedState.capabilities as MetaCapabilityId[] | undefined,
          checkedAt: now,
        });
        await upsertTenantChannels(verifiedState.userId, (cur) => ({
          ...cur,
          ...(metaUserId ? { metaUserId } : {}),
          whatsapp: {
            connected: true,
            connectionMode: "oauth",
            phoneNumberId: firstPhone.id,
            ...(waba.id ? { wabaId: waba.id } : {}),
            ...(waba.businessId ? { businessId: waba.businessId } : {}),
            appId: metaAppId,
            ...(verifiedState.configId ? { configId: verifiedState.configId } : {}),
            tokenType:
              effectiveTokenType === "system_user_token" ? "system_user_token" : "meta_user_token",
            displayPhone,
            accessToken,
            capabilitiesSnapshot: waSnapshot,
            lastHealthCheck: {
              status: declinedScopesList.length > 0 ? "warning" : "healthy",
              detail: `Connected via Meta (${firstPhone.verified_name || displayPhone})`,
              checkedAt: now,
            },
            updatedAt: now,
          },
        }));
        if (displayPhone) {
          await updateStorefrontPhoneForUser(verifiedState.userId, displayPhone);
        }
        if (waba.id) {
          const waSubRes = await ensureMetaAssetWebhookSubscription({
            userId: verifiedState.userId,
            asset: {
              assetId: firstPhone.id,
              assetType: "whatsapp_waba",
              provider: "whatsapp_embedded",
              wabaId: waba.id,
              parentBusinessId: waba.businessId,
              grantedScopes: effectiveGranted,
              appId: metaAppId,
              apiVersion: META_GRAPH_API_VERSION,
            },
            token: accessToken,
          }).catch(() => null);
          if (waSubRes && !waSubRes.ok && waSubRes.record?.lastProviderResponse?.httpStatus) {
            await upsertTenantChannels(verifiedState.userId, (cur) => ({
              ...cur,
              ...(cur.whatsapp
                ? {
                    whatsapp: {
                      ...cur.whatsapp,
                      lastHealthCheck: {
                        status: "warning",
                        detail: `Connected (${firstPhone.verified_name || displayPhone}), but WABA webhook subscription needs repair: ${waSubRes.error || "failed"}`,
                        checkedAt: now,
                      },
                    },
                  }
                : {}),
            }));
          }
        }
        discoveredCount++;
      }
    }

    const validDiscoveredAdAccounts = discoveredAdAccounts.filter(
      (a): a is DiscoveredAdAccountNode & { id: string } =>
        typeof a.id === "string" && a.id.trim().length > 0,
    );
    let syncedAdAccountsCount = 0;
    let firstAdAccountName = "";
    if (validDiscoveredAdAccounts.length > 0) {
      const marketingTier = getConfiguredMarketingApiTier();
      const synced = await syncTenantAdAccounts(
        verifiedState.userId,
        validDiscoveredAdAccounts.map((acc, idx) => ({
          ...parseMetaAdAccountGraphNode(acc as unknown as Record<string, unknown>),
          accessTier: marketingTier,
          selected: validDiscoveredAdAccounts.length === 1 || idx === 0,
        })),
        { preserveSelection: true },
      ).catch(() => []);
      syncedAdAccountsCount = synced.length || validDiscoveredAdAccounts.length;
      firstAdAccountName =
        validDiscoveredAdAccounts[0]?.name?.trim() || validDiscoveredAdAccounts[0]?.id.trim() || "";
      if (isIncrementalAdsFlow) {
        for (const acc of validDiscoveredAdAccounts) {
          confirmedAssetIds.push(acc.id.trim());
        }
        discoveredCount += validDiscoveredAdAccounts.length;
      }
    }

    const discoveryRes = await completeMetaAssetDiscoveryFromOAuth({
      userId: verifiedState.userId,
      provider: "meta",
      useCase: verifiedState.channel,
      appId: metaAppId,
      ...(verifiedState.configId ? { configId: verifiedState.configId } : {}),
      tokenType: effectiveTokenType,
      metaUserId,
      accessToken,
      grantedScopes: effectiveGranted,
      declinedScopes: declinedScopesList,
      ...(introspected.tokenExpiresAt ? { tokenExpiresAt: introspected.tokenExpiresAt } : {}),
      ...(introspected.dataAccessExpiresAt
        ? { dataAccessExpiresAt: introspected.dataAccessExpiresAt }
        : {}),
      requiresSelection: false,
      confirmedAssetIds,
      businesses: discoveredBusinesses,
      pages: pagesWithId,
      assignedInstagram: assignedIgList,
      wabas: discoveredWabas,
      adAccounts: discoveredAdAccounts,
    }).catch(() => null);

    if (discoveredCount === 0 && conflictWarnings.length > 0) {
      return oauthPopupHtml({
        ok: false,
        channel: verifiedState.channel,
        message: conflictWarnings.join(" "),
        targetOrigin: verifiedState.returnOrigin,
      });
    }

    const connectedSummary: string[] = [];
    if (connectedFbName) connectedSummary.push(`Facebook (${connectedFbName})`);
    if (connectedIgHandle) connectedSummary.push(`Instagram (@${connectedIgHandle})`);
    if (connectedWaPhone) connectedSummary.push(`WhatsApp (${connectedWaPhone})`);
    if (isIncrementalAdsFlow && syncedAdAccountsCount > 0) {
      connectedSummary.push(
        syncedAdAccountsCount === 1
          ? `Meta Ads (${firstAdAccountName})`
          : `Meta Ads (${syncedAdAccountsCount} ad accounts)`,
      );
    }

    let finalMessage =
      discoveredCount > 0
        ? `Connected ${connectedSummary.join(", ")} to Selliboo.`
        : isIncrementalAdsFlow
          ? "Meta sign-in completed, but Meta returned 0 active Ad Accounts on that profile. Make sure you have an active Meta Ad Account with advertiser permission and try again."
          : verifiedState.channel === "facebook"
            ? "Facebook sign-in completed, but Meta did not share any Facebook Page. Click Connect Facebook again, tap “Edit access” (or “Opt in to current Pages”), tick the checkbox beside your Facebook Page, and continue."
            : verifiedState.channel === "instagram"
              ? pagesWithId.length > 0
                ? `Meta sign-in completed and returned Facebook Page (${pagesWithId.map((p) => p.name || p.id).slice(0, 2).join(", ")}), but no Instagram Professional account is linked to it. Switch your Instagram account to Business/Creator, link it to that Facebook Page in Meta Business Suite or Instagram Settings, and reconnect.`
                : "Meta sign-in completed, but Meta did not share any Facebook Page or Instagram Professional account. Click Connect Instagram again, tap “Edit access” in Meta's consent screen, and tick both your Instagram Business/Creator account and its linked Facebook Page."
              : verifiedState.channel === "whatsapp"
                ? "Meta sign-in completed, but no WhatsApp Business phone number was found on your authorized WABA. Use 'Existing WhatsApp Business App' in the WhatsApp setup modal to link your existing mobile number via QR, or enter your existing Phone Number ID, WABA ID, and Access Token directly."
                : "Meta sign-in completed, but Meta returned 0 active Facebook Pages, Instagram accounts, or WhatsApp numbers. Try again and make sure your business asset checkboxes are ticked.";
    if (isBundleChannel && connectedFbName && !connectedIgHandle) {
      finalMessage +=
        " No linked Instagram Business account was returned yet—ensure your Instagram Professional account is linked to your Facebook Page or use Direct Instagram Login.";
    }
    if (conflictWarnings.length > 0) {
      finalMessage += ` Skipped: ${conflictWarnings.join(" ")}`;
    }
    if (!isPersistentStorageConfigured() && discoveredCount > 0) {
      finalMessage +=
        " Warning: Server persistent storage is not configured (add SUPABASE_SERVICE_ROLE_KEY in Vercel) so this connection may reset on reload.";
    }

    return oauthPopupHtml({
      ok: discoveredCount > 0,
      channel: verifiedState.channel,
      message: finalMessage,
      targetOrigin: verifiedState.returnOrigin,
      grantedScopes: effectiveGranted,
      requiresAssetConfirmation: false,
      ...(discoveryRes?.session?.id ? { discoverySessionId: discoveryRes.session.id } : {}),
      discoveredAssetsCount: discoveryRes?.assets.length ?? discoveredCount,
    });
  } catch (err) {
    if (isChannelActiveAccountConflictError(err)) {
      const conflictMessage = formatChannelAssetConflictMessage(
        err,
        "One of these Meta accounts is already connected to another Selliboo workspace. Disconnect it from that workspace first, then try connecting here again.",
      );
      return oauthPopupHtml({
        ok: false,
        channel: verifiedState.channel,
        message: conflictMessage,
        targetOrigin: verifiedState.returnOrigin,
      });
    }
    const rawDetail = err instanceof Error ? err.message.trim() : "";
    const safeDetail = rawDetail ? redactSensitiveDiagnosticText(rawDetail).slice(0, 220) : "";
    console.error("[meta-oauth-callback] failed:", safeDetail || "unknown error");
    return oauthPopupHtml({
      ok: false,
      channel: verifiedState.channel,
      message: safeDetail
        ? `Could not complete Meta connection: ${safeDetail}`
        : "Could not complete Meta connection. Please try again.",
      targetOrigin: verifiedState.returnOrigin,
    });
  }
}

export async function handleInstagramOAuthStart(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  const reqUrl = new URL(request.url);
  const clientOrigin = reqUrl.searchParams.get("origin") || "";
  const confirmSwitch =
    reqUrl.searchParams.get("confirmSwitch") === "1" ||
    reqUrl.searchParams.get("confirmSwitch") === "true";
  const requestedCapabilities = parseRequestedCapabilitiesParam(
    reqUrl.searchParams.get("capabilities"),
  );
  const returnOrigin = resolveOAuthBaseOrigin(request, clientOrigin);
  const redirectUri = resolveInstagramRedirectUri(returnOrigin);

  const igAppId = process.env["INSTAGRAM_APP_ID"]?.trim() || "";
  const igAppSecret = process.env["INSTAGRAM_APP_SECRET"]?.trim() || "";
  const metaAppId = process.env["META_APP_ID"]?.trim() || "";
  const unifiedConfigId = resolveMetaLoginConfigId("instagram");

  const existingCh = await getTenantChannels(user.id);
  const existingIg = existingCh?.instagram;

  const fallbackToUnified = () => {
    if (existingIg?.connected && existingIg.authProvider === "instagram_login" && !confirmSwitch) {
      return jsonResponse(
        {
          configured: true,
          code: "ig_switch_confirmation_required",
          currentProvider: "instagram_login",
          targetProvider: "meta",
          currentHandle: existingIg.handle || existingIg.accountId,
          historyPreserved: true,
          error:
            "Instagram is currently connected via Direct Instagram Login. Confirm switching to Meta Unified Login (your history stays preserved).",
        },
        409,
      );
    }
    return buildMetaUnifiedOAuthResponse({
      userId: user.id,
      channel: "instagram",
      returnOrigin,
      redirectUri: resolveMetaRedirectUri(returnOrigin),
      metaAppId,
      configId: unifiedConfigId,
      confirmSwitch,
      capabilities: requestedCapabilities,
    });
  };

  if (metaAppId && igAppId === metaAppId) {
    if (isMetaOAuthConfigured() && unifiedConfigId) {
      return fallbackToUnified();
    }
    return jsonResponse({
      configured: false,
      provider: "instagram_login",
      callbackUrl: redirectUri,
      error:
        "Invalid platform app: INSTAGRAM_APP_ID matches your Facebook/Meta App ID. Use your separate Instagram App ID from Instagram Login or configure META_INSTAGRAM_CONFIG_ID.",
    });
  }

  if (!igAppId || !igAppSecret) {
    if (isMetaOAuthConfigured() && unifiedConfigId) {
      return fallbackToUnified();
    }
    return jsonResponse({
      configured: false,
      provider: "instagram_login",
      callbackUrl: redirectUri,
      error:
        "Direct Instagram login needs INSTAGRAM_APP_ID and INSTAGRAM_APP_SECRET on server Secrets.",
    });
  }

  if (
    existingIg?.connected &&
    existingIg.accountId &&
    (existingIg.authProvider || "meta") !== "instagram_login" &&
    !confirmSwitch
  ) {
    return jsonResponse(
      {
        configured: true,
        provider: "instagram_login",
        code: "ig_switch_confirmation_required",
        currentProvider: "meta",
        targetProvider: "instagram_login",
        currentHandle: existingIg.handle || existingIg.accountId,
        historyPreserved: true,
        error:
          "Instagram is currently connected via Facebook Login. Confirm switching to Direct Instagram Login (your inbox, leads, and posts stay preserved).",
      },
      409,
    );
  }

  let scopesList: string[];
  try {
    scopesList = resolveValidatedInstagramEnvScopes(requestedCapabilities);
  } catch (err) {
    if (err instanceof MetaScopeValidationError) {
      return jsonResponse(
        {
          configured: false,
          provider: "instagram_login",
          code: err.code,
          invalidTokens: err.invalidTokens,
          error: err.message,
        },
        400,
      );
    }
    return jsonResponse(
      {
        configured: false,
        provider: "instagram_login",
        code: "invalid_scope_config",
        error: err instanceof Error ? err.message : "Invalid Instagram OAuth scope configuration.",
      },
      400,
    );
  }

  let state: string;
  try {
  state = await signOAuthState({
    userId: user.id,
    channel: "instagram",
    ...(requestedCapabilities ? { capabilities: requestedCapabilities } : {}),
    ...(confirmSwitch ? { confirmSwitch: true } : {}),
    returnOrigin,
    redirectUri,
    exp: Date.now() + 15 * 60_000,
  });
  } catch (err) {
    if (err instanceof OAuthSessionStoreUnavailableError) return oauthSessionUnavailableResponse();
    throw err;
  }

  const params = new URLSearchParams({
    client_id: igAppId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: scopesList.join(","),
    state,
  });

  return jsonResponse({
    configured: true,
    provider: "instagram_login",
    callbackUrl: redirectUri,
    scopes: scopesList,
    url: `https://www.instagram.com/oauth/authorize?${params.toString()}`,
  });
}

export async function handleInstagramOAuthCallback(request: Request): Promise<Response> {
  const reqUrl = new URL(request.url);
  const rawCode = reqUrl.searchParams.get("code") || "";
  const code = rawCode.replace(/#_$/, "");
  const stateParam = reqUrl.searchParams.get("state") || "";
  const oauthErr =
    reqUrl.searchParams.get("error_description") ||
    reqUrl.searchParams.get("error_reason") ||
    reqUrl.searchParams.get("error") ||
    "";

  const verifiedState = verifyOAuthState(stateParam);
  if (!verifiedState || verifiedState.channel !== "instagram") {
    return oauthPopupHtml({
      ok: false,
      channel: "instagram",
      message:
        "Instagram authorization session expired or invalid. Please return to Selliboo Settings and try again.",
      targetOrigin: "",
    });
  }

  if (!isAllowedInstagramCallbackUri(verifiedState.redirectUri)) {
    return oauthPopupHtml({
      ok: false,
      channel: "instagram",
      message: `Instagram redirect_uri validation failed. Expected ${resolveInstagramRedirectUri(verifiedState.returnOrigin)}.`,
      targetOrigin: verifiedState.returnOrigin,
    });
  }

  const igNonceCheck = await consumeOAuthStateNonce(verifiedState, stateParam);
  if (!igNonceCheck.ok) {
    return oauthPopupHtml({
      ok: false,
      channel: "instagram",
      message:
        igNonceCheck.reason === "replay"
          ? "This Instagram authorization session has already been used. Please try again from Selliboo Settings."
          : "Instagram authorization session expired or invalid. Please return to Selliboo Settings and try again.",
      targetOrigin: verifiedState.returnOrigin,
    });
  }

  if (oauthErr || !code) {
    return oauthPopupHtml({
      ok: false,
      channel: "instagram",
      message: redactSensitiveDiagnosticText(oauthErr || "Instagram authorization was cancelled."),
      targetOrigin: verifiedState.returnOrigin,
    });
  }

  const igAppId = process.env["INSTAGRAM_APP_ID"]?.trim() || "";
  const igAppSecret = process.env["INSTAGRAM_APP_SECRET"]?.trim() || "";
  if (!igAppId || !igAppSecret) {
    return oauthPopupHtml({
      ok: false,
      channel: "instagram",
      message: "Instagram OAuth credentials are not configured on this server.",
      targetOrigin: verifiedState.returnOrigin,
    });
  }

  try {
    const tokenRes = await fetch("https://api.instagram.com/oauth/access_token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: igAppId,
        client_secret: igAppSecret,
        grant_type: "authorization_code",
        redirect_uri: verifiedState.redirectUri,
        code,
      }).toString(),
    });
    const tokenJson = (await tokenRes.json()) as {
      access_token?: string;
      user_id?: string | number;
      permissions?: string | string[];
      data?: Array<{
        access_token?: string;
        user_id?: string | number;
        permissions?: string | string[];
      }>;
      error_message?: string;
    };
    const shortToken = tokenJson.access_token || tokenJson.data?.[0]?.access_token || "";
    const rawIgUserId = tokenJson.user_id ?? tokenJson.data?.[0]?.user_id;
    const rawPerms = tokenJson.permissions ?? tokenJson.data?.[0]?.permissions;
    let accessToken = shortToken;
    let igUserId = rawIgUserId !== undefined ? String(rawIgUserId) : "";
    let tokenExpiresAt: string | undefined;

    if (!tokenRes.ok || !accessToken) {
      return oauthPopupHtml({
        ok: false,
        channel: "instagram",
        message: tokenJson.error_message || "Could not complete Instagram sign-in.",
        targetOrigin: verifiedState.returnOrigin,
      });
    }

    // Upgrade short-lived Instagram token to 60-day long-lived token when supported
    try {
      const longParams = new URLSearchParams({
        grant_type: "ig_exchange_token",
        client_secret: igAppSecret,
        access_token: accessToken,
      });
      const longRes = await fetch(
        `https://graph.instagram.com/access_token?${longParams.toString()}`,
      );
      if (longRes.ok) {
        const longJson = (await longRes.json()) as { access_token?: string; expires_in?: number };
        if (longJson.access_token) accessToken = longJson.access_token;
        if (typeof longJson.expires_in === "number" && longJson.expires_in > 0) {
          tokenExpiresAt = new Date(Date.now() + longJson.expires_in * 1000).toISOString();
        }
      }
    } catch {
      // Keep short-lived token if exchange fails
    }

    let handle = "";
    try {
      const meParams = new URLSearchParams({
        fields: "user_id,username,name",
        access_token: accessToken,
      });
      const meRes = await fetch(
        `https://graph.instagram.com/${META_GRAPH_API_VERSION}/me?${meParams.toString()}`,
      );
      if (meRes.ok) {
        const meJson = (await meRes.json()) as {
          id?: string;
          user_id?: string;
          username?: string;
        };
        const resolvedId = (meJson.user_id || meJson.id || "").trim();
        if (resolvedId) igUserId = resolvedId;
        if (meJson.username) handle = meJson.username.replace(/^@/, "").trim();
      }
    } catch {
      // Keep user_id from token exchange
    }

    if (!igUserId) {
      return oauthPopupHtml({
        ok: false,
        channel: "instagram",
        message: "Instagram did not return an account ID. Please try again.",
        targetOrigin: verifiedState.returnOrigin,
      });
    }

    const dupIg = await findOtherTenantUsingInstagramAccount(igUserId, verifiedState.userId);
    if (dupIg) {
      return oauthPopupHtml({
        ok: false,
        channel: "instagram",
        message: `Instagram account @${handle || igUserId} is already connected to another Selliboo store. Disconnect it there first before linking here.`,
        targetOrigin: verifiedState.returnOrigin,
      });
    }

    const requestedScopes = resolveValidatedInstagramEnvScopes(verifiedState.capabilities);
    const parsedPerms = Array.isArray(rawPerms)
      ? rawPerms.map((p) => String(p).trim().toLowerCase()).filter(Boolean)
      : typeof rawPerms === "string"
        ? rawPerms
            .split(/[\s,]+/)
            .map((p) => p.trim().toLowerCase())
            .filter(Boolean)
        : [];
    const grantedScopes = parsedPerms.length > 0 ? parsedPerms : requestedScopes;
    const declinedScopes = requestedScopes.filter((s) => !grantedScopes.includes(s));

    const now = new Date().toISOString();
    const igSnapshot = evaluateMetaChannelCapabilitySnapshot({
      channel: "instagram",
      provider: "instagram_login",
      assetId: igUserId,
      assetName: handle || igUserId,
      tokenStatus: "valid",
      tokenExpiresAt,
      grantedScopes,
      declinedScopes,
      optedInCapabilities: verifiedState.capabilities as MetaCapabilityId[] | undefined,
      checkedAt: now,
    });

    let savedIgChannel: TenantInstagramChannel | undefined;
    await upsertTenantChannels(verifiedState.userId, (cur) => {
      const prevIg = cur.instagram;
      const isSwitchingFromMeta =
        Boolean(prevIg?.connected) &&
        Boolean(prevIg?.accountId) &&
        (prevIg?.authProvider || "meta") !== "instagram_login";
      const nextHistory: InstagramConnectionHistoryEntry[] = [...(prevIg?.connectionHistory ?? [])];
      if (isSwitchingFromMeta && prevIg) {
        nextHistory.push({
          authProvider: "meta",
          accountId: prevIg.accountId,
          handle: prevIg.handle,
          ...(prevIg.linkedPageId ? { linkedPageId: prevIg.linkedPageId } : {}),
          ...(prevIg.linkedPageName ? { linkedPageName: prevIg.linkedPageName } : {}),
          connectedAt: prevIg.updatedAt || now,
          replacedAt: now,
          reason: "Switched to Direct Instagram Login (history preserved)",
        });
      }
      savedIgChannel = {
        connected: true,
        connectionMode: "oauth",
        authProvider: "instagram_login",
        accountId: igUserId,
        handle,
        appId: igAppId,
        tokenType: "instagram_user_token",
        tokenRef: computeInstagramTokenRef(accessToken, "instagram_login"),
        grantedScopes,
        ...(tokenExpiresAt ? { tokenExpiresAt } : {}),
        ...(nextHistory.length > 0 ? { connectionHistory: nextHistory } : {}),
        accessToken,
        capabilitiesSnapshot: igSnapshot,
        lastHealthCheck: {
          status: "healthy",
          detail: `Connected via Direct Instagram Login (@${handle || igUserId})`,
          checkedAt: now,
        },
        updatedAt: now,
      };
      return {
        ...cur,
        instagram: savedIgChannel,
      };
    });

    let directIgSubOk = true;
    if (savedIgChannel) {
      const directSub = await ensureMetaAssetWebhookSubscription({
        userId: verifiedState.userId,
        asset: {
          assetId: igUserId,
          assetType: "instagram_account",
          provider: "instagram_direct",
          grantedScopes,
          appId: igAppId,
          apiVersion: META_GRAPH_API_VERSION,
        },
        token: accessToken,
      }).catch(() => null);
      if (directSub && !directSub.ok && directSub.record?.lastProviderResponse?.httpStatus) {
        directIgSubOk = false;
        await upsertTenantChannels(verifiedState.userId, (cur) => ({
          ...cur,
          ...(cur.instagram
            ? {
                instagram: {
                  ...cur.instagram,
                  lastHealthCheck: {
                    status: "warning",
                    detail: `Connected (@${handle || igUserId}), but Instagram webhook subscription needs repair: ${directSub.error || "failed"}`,
                    checkedAt: now,
                  },
                },
              }
            : {}),
        }));
      }
    }

    await upsertDiscoveredMetaAssets({
      userId: verifiedState.userId,
      provider: "instagram_direct",
      grantedScopes,
      assets: [
        {
          id: `asset_ig_direct_${igUserId}`,
          assetId: igUserId,
          assetType: "instagram_account",
          provider: "instagram_direct",
          name: handle ? `@${handle}` : `Instagram ${igUserId}`,
          handle,
          appId: igAppId,
          tasks: ["MANAGE", "MESSAGING", "CREATE_CONTENT", "MODERATE"],
          selected: true,
          state: directIgSubOk ? "subscribed_healthy" : "degraded_reconnect",
          apiVersion: META_GRAPH_API_VERSION,
          lastCheckedAt: now,
          rawToken: accessToken,
        },
      ],
    }).catch(() => undefined);

    return oauthPopupHtml({
      ok: true,
      channel: "instagram",
      grantedScopes,
      message: `Connected Instagram (@${handle || igUserId}) via Direct Instagram Login.`,
      targetOrigin: verifiedState.returnOrigin,
    });
  } catch (err) {
    const rawDetail = err instanceof Error ? err.message.trim() : "";
    const safeDetail = rawDetail ? redactSensitiveDiagnosticText(rawDetail).slice(0, 220) : "";
    console.error("[instagram-oauth-callback] failed:", safeDetail || "unknown error");
    return oauthPopupHtml({
      ok: false,
      channel: "instagram",
      message: safeDetail
        ? `Could not complete Instagram connection: ${safeDetail}`
        : "Could not complete Instagram connection. Please try again.",
      targetOrigin: verifiedState.returnOrigin,
    });
  }
}

export async function handleMetaDeauthorizeCallback(request: Request): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method === "GET" || method === "HEAD") {
    return method === "HEAD"
      ? new Response(null, { status: 200 })
      : jsonResponse({ ok: true, endpoint: "meta-deauthorize" });
  }

  const metaAppSecret = process.env["META_APP_SECRET"]?.trim() || "";
  if (!metaAppSecret) {
    return jsonResponse({ error: "META_APP_SECRET is not configured." }, 503);
  }

  const signedRequest = await extractMetaSignedRequest(request);
  const payload = parseAndVerifyMetaSignedRequest(signedRequest, metaAppSecret);
  if (!payload) {
    return jsonResponse({ error: "Invalid Meta signed_request." }, 400);
  }

  if (payload.user_id) {
    const [channelUids, linkedIdent] = await Promise.all([
      disconnectMetaOAuthByMetaUserId(payload.user_id),
      findLinkedIdentityByMetaUserId(payload.user_id),
    ]);
    const allUids = Array.from(
      new Set([...channelUids, ...(linkedIdent ? [linkedIdent.userId] : [])]),
    );
    await Promise.all(allUids.map((uid) => disconnectTenantMetaAssets({ userId: uid })));
  }

  return jsonResponse({ ok: true });
}

export async function handleInstagramDeauthorizeCallback(request: Request): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method === "GET" || method === "HEAD") {
    return method === "HEAD"
      ? new Response(null, { status: 200 })
      : jsonResponse({ ok: true, endpoint: "instagram-deauthorize" });
  }

  const igAppSecret = process.env["INSTAGRAM_APP_SECRET"]?.trim() || "";
  if (!igAppSecret) {
    return jsonResponse({ error: "INSTAGRAM_APP_SECRET is not configured." }, 503);
  }

  const signedRequest = await extractMetaSignedRequest(request);
  const payload = parseAndVerifyMetaSignedRequest(signedRequest, igAppSecret);
  if (!payload) {
    return jsonResponse({ error: "Invalid Instagram signed_request." }, 400);
  }

  if (payload.user_id) {
    await disconnectInstagramByAccountId(payload.user_id);
  }

  return jsonResponse({ ok: true });
}

export async function handleMetaDataDeletionCallback(request: Request): Promise<Response> {
  const method = request.method.toUpperCase();
  const reqOrigin = new URL(request.url).origin;
  const origin = resolveOAuthBaseOrigin(request, reqOrigin);
  const statusUrl = `${origin}/privacy#data-deletion-disconnection`;

  if (method === "GET" || method === "HEAD") {
    return method === "HEAD"
      ? new Response(null, { status: 200 })
      : jsonResponse({ ok: true, url: statusUrl });
  }

  const metaAppSecret = process.env["META_APP_SECRET"]?.trim() || "";
  if (!metaAppSecret) {
    return jsonResponse({ error: "META_APP_SECRET is not configured." }, 503);
  }

  const signedRequest = await extractMetaSignedRequest(request);
  const payload = parseAndVerifyMetaSignedRequest(signedRequest, metaAppSecret);
  if (!payload) {
    return jsonResponse({ error: "Invalid Meta signed_request." }, 400);
  }

  let affectedUsers: string[] = [];
  if (payload.user_id) {
    const [channelUids, linkedIdent] = await Promise.all([
      disconnectMetaOAuthByMetaUserId(payload.user_id),
      findLinkedIdentityByMetaUserId(payload.user_id),
    ]);
    affectedUsers = Array.from(
      new Set([...channelUids, ...(linkedIdent ? [linkedIdent.userId] : [])]),
    );
    await Promise.all(
      affectedUsers.flatMap((uid) => [
        disconnectTenantMetaAssets({ userId: uid }),
        unlinkFacebookIdentityForUser(uid),
      ]),
    );
  }

  const confirmationCode = `sb_del_${crypto.randomBytes(6).toString("hex")}`;
  await recordMetaDeletionRequest({
    confirmationCode,
    metaUserId: payload.user_id || "meta_callback",
    userId: affectedUsers[0],
    source: "meta_signed_callback",
    purgedDomains: [
      "meta_assets",
      "meta_token_vault",
      "meta_grants",
      "meta_subscriptions",
      "meta_linked_identities",
      "meta_contact_identities",
      "meta_paid_leads",
    ],
  }).catch(() => undefined);

  return jsonResponse({
    url: `${origin}/data-deletion?code=${encodeURIComponent(confirmationCode)}`,
    confirmation_code: confirmationCode,
  });
}

function isUnsupportedLinkedIgWebhookSubscriptionError(errorMessage?: string): boolean {
  const lower = (errorMessage ?? "").toLowerCase();
  if (!lower) return false;
  return (
    lower.includes("nonexisting field") ||
    lower.includes("subscribed_apps") ||
    lower.includes("unsupported post request") ||
    lower.includes("(#100)") ||
    lower.includes("(#3)") ||
    lower.includes("granular permission") ||
    lower.includes("does not have the capability")
  );
}

export async function runTenantChannelsHealthCheck(
  userId: string,
  platformFilter?: "whatsapp" | "instagram" | "facebook" | "tiktok",
): Promise<{
  channels: TenantChannelsPublicStatus;
  results: Record<string, ChannelHealthStatus>;
}> {
  const cur = await getTenantChannels(userId);
  const now = new Date().toISOString();
  const checkPlatform = (p: "whatsapp" | "instagram" | "facebook" | "tiktok") =>
    !platformFilter || platformFilter === p;

  let waHealth: ChannelHealthStatus | undefined;
  let waResolvedDisplayPhone: string | undefined;
  let waResolvedWabaId: string | undefined;
  if (checkPlatform("whatsapp") && cur?.whatsapp?.connected) {
    const token = cur.whatsapp.accessToken?.trim() ?? "";
    const phoneId = cur.whatsapp.phoneNumberId?.trim() ?? "";
    const savedWabaId = cur.whatsapp.wabaId?.trim() ?? "";
    if (cur.whatsapp.connectionMode === "easy") {
      waHealth = {
        status: "warning",
        detail: "Easy Link Mode active · Customers can order & pay via WhatsApp links",
        checkedAt: now,
      };
    } else if (
      matchesPlatformWhatsAppCredential({ accessToken: token, phoneNumberId: phoneId }).matchesAny
    ) {
      waHealth = {
        status: "error",
        detail:
          "This workspace cannot use Selliboo's platform WhatsApp credentials. Reconnect your own WhatsApp Business Account in Settings → Channels.",
        checkedAt: now,
      };
    } else if (phoneId && token) {
      const bizId = cur.whatsapp.businessId?.trim() ?? "";
      const verifyRes = await verifyRemoteWhatsAppCredentialSet({
        accessToken: token,
        phoneNumberId: phoneId,
        expectedWabaId: savedWabaId && savedWabaId !== bizId ? savedWabaId : undefined,
        requireResolvedWabaId: true,
        apiVersion: META_GRAPH_API_VERSION,
      });
      if (verifyRes.ok) {
        if (verifyRes.displayPhone) {
          waResolvedDisplayPhone = verifyRes.displayPhone;
        }
        const effectiveWabaId = verifyRes.wabaId || savedWabaId;
        if (effectiveWabaId && (!savedWabaId || savedWabaId === bizId)) {
          waResolvedWabaId = effectiveWabaId;
        }
        let waWebhookSuffix = "";
        let waSubDegraded = false;
        if (effectiveWabaId) {
          const waSub = await ensureMetaAssetWebhookSubscription({
            userId,
            asset: {
              assetId: phoneId,
              assetType: "whatsapp_waba",
              provider: "whatsapp_embedded",
              wabaId: effectiveWabaId,
              parentBusinessId: cur.whatsapp.businessId,
              grantedScopes: cur.whatsapp.capabilitiesSnapshot?.grantedScopes ?? [],
              coexistenceMode: cur.whatsapp.coexistenceMode,
              appId: cur.whatsapp.appId,
              apiVersion: META_GRAPH_API_VERSION,
            },
            token,
            force: cur.whatsapp.lastHealthCheck?.status === "warning",
          }).catch(() => null);
          if (waSub?.ok) {
            waWebhookSuffix = " · WABA webhooks active";
            if (waSub.targetId && (!savedWabaId || savedWabaId === bizId)) {
              waResolvedWabaId = waSub.targetId;
            }
          } else if (waSub && waSub.record?.lastProviderResponse?.httpStatus) {
            waSubDegraded = true;
            waWebhookSuffix = ` · Webhook repair needed (${waSub.error || "failed"})`;
          }
        }
        waHealth = {
          status: waSubDegraded ? "warning" : "healthy",
          detail: `Cloud API verified (${verifyRes.verifiedName || verifyRes.displayPhone || phoneId}${verifyRes.qualityRating ? ` · Quality ${verifyRes.qualityRating}` : ""})${waWebhookSuffix}`,
          checkedAt: now,
        };
      } else {
        waHealth = {
          status: "error",
          detail: verifyRes.error,
          checkedAt: now,
        };
      }
    } else if (cur.whatsapp.tokenDecryptFailed) {
      waHealth = {
        status: "error",
        detail:
          "Stored WhatsApp token could not be decrypted. Restore META_TOKEN_ENCRYPTION_KEY or reconnect WhatsApp.",
        checkedAt: now,
      };
    } else if (phoneId || token || savedWabaId) {
      waHealth = {
        status: "warning",
        detail:
          "WhatsApp Cloud API credentials are incomplete (requires WABA ID, Phone Number ID, and Access Token). Reconnect WhatsApp in Settings → Channels.",
        checkedAt: now,
      };
    } else {
      waHealth = {
        status: "warning",
        detail: "Easy Link Mode active · Customers can order & pay via WhatsApp links",
        checkedAt: now,
      };
    }
  }

  let fbHealth: ChannelHealthStatus | undefined;
  let fbSnapshotUpdate: MetaChannelCapabilitySnapshot | undefined;
  let verifiedFbPageSubHealthy: boolean | null = null;
  if (checkPlatform("facebook") && cur?.facebook?.connected) {
    const token = cur.facebook.accessToken?.trim();
    const pageId = cur.facebook.pageId?.trim();
    if (pageId && token) {
      const prevSnap = cur.facebook.capabilitiesSnapshot;
      const introspected = await introspectMetaAccessToken({
        accessToken: token,
        provider: "meta",
        fallbackGrantedScopes: prevSnap?.grantedScopes,
      });
      const pageTasks = await inspectMetaPageTasks(pageId, token);
      const effectiveTasks = pageTasks.length > 0 ? pageTasks : (prevSnap?.assetTasks ?? []);
      try {
        const r = await fetch(
          `https://graph.facebook.com/${META_GRAPH_API_VERSION}/${encodeURIComponent(pageId)}?fields=name`,
          { headers: { Authorization: `Bearer ${token}` } },
        );
        const j = (await r.json()) as {
          name?: string;
          error?: { code?: number; error_subcode?: number; message?: string };
        };
        const introspectionDisagreed =
          introspected.tokenStatus === "revoked" ||
          introspected.tokenStatus === "expired" ||
          introspected.tokenStatus === "invalid";
        if (r.ok) {
          let fbWebhookSuffix = "";
          let fbSubDegraded = false;
          const subRes = await ensureMetaAssetWebhookSubscription({
            userId,
            asset: {
              assetId: pageId,
              assetType: "facebook_page",
              provider: "facebook_business",
              grantedScopes: introspected.grantedScopes,
              appId: cur.facebook.appId,
              apiVersion: META_GRAPH_API_VERSION,
            },
            token,
            enableLeadgen: introspected.grantedScopes.includes("leads_retrieval"),
          }).catch(() => null);
          if (subRes?.ok) {
            verifiedFbPageSubHealthy = true;
            fbWebhookSuffix = " · Page webhooks active";
          } else if (subRes && subRes.record?.lastProviderResponse?.httpStatus) {
            verifiedFbPageSubHealthy = false;
            fbSubDegraded = true;
            fbWebhookSuffix = ` · Webhook repair needed (${subRes.error || "failed"})`;
          }
          const introspectionWarning = introspectionDisagreed
            ? introspected.debugTokenAppMismatch
              ? " · Token check app mismatch (verify META_APP_ID / META_APP_SECRET)"
              : " · Secondary token check disagreed (Page API responded OK)"
            : "";
          fbSnapshotUpdate = evaluateMetaChannelCapabilitySnapshot({
            channel: "facebook",
            provider: "meta",
            assetId: pageId,
            assetName: j.name || cur.facebook.pageName || pageId,
            tokenStatus:
              introspectionDisagreed || !introspected.introspectionSucceeded
                ? "unverified"
                : "valid",
            tokenExpiresAt: introspected.tokenExpiresAt ?? prevSnap?.tokenExpiresAt,
            dataAccessExpiresAt: introspected.dataAccessExpiresAt ?? prevSnap?.dataAccessExpiresAt,
            grantedScopes: introspected.grantedScopes,
            declinedScopes: introspected.declinedScopes,
            assetTasks: effectiveTasks,
            optedInCapabilities: prevSnap?.optedInCapabilities as MetaCapabilityId[] | undefined,
            checkedAt: now,
          });
          fbHealth = {
            status: fbSubDegraded || introspectionDisagreed ? "warning" : "healthy",
            detail: `Messenger API verified (${j.name || cur.facebook.pageName || pageId})${fbWebhookSuffix}${introspectionWarning}`,
            checkedAt: now,
          };
        } else {
          verifiedFbPageSubHealthy = false;
          const classified = j.error ? classifyMetaGraphError(j.error) : null;
          const finalTokenStatus =
            introspected.tokenStatus === "revoked" || classified?.tokenStatus === "revoked"
              ? "revoked"
              : introspected.tokenStatus === "expired" || classified?.tokenStatus === "expired"
                ? "expired"
                : "invalid";
          fbSnapshotUpdate = evaluateMetaChannelCapabilitySnapshot({
            channel: "facebook",
            provider: "meta",
            assetId: pageId,
            assetName: cur.facebook.pageName || pageId,
            tokenStatus: finalTokenStatus,
            tokenExpiresAt: introspected.tokenExpiresAt ?? prevSnap?.tokenExpiresAt,
            dataAccessExpiresAt: introspected.dataAccessExpiresAt ?? prevSnap?.dataAccessExpiresAt,
            grantedScopes: introspected.grantedScopes,
            declinedScopes: introspected.declinedScopes,
            assetTasks: effectiveTasks,
            lastErrorCode: j.error?.code ?? introspected.lastErrorCode,
            lastErrorMessage: j.error?.message ?? introspected.lastErrorMessage,
            checkedAt: now,
          });
          fbHealth = {
            status: "error",
            detail:
              j.error?.message ||
              introspected.lastErrorMessage ||
              "Facebook Page token needs reconnection",
            checkedAt: now,
          };
        }
      } catch {
        verifiedFbPageSubHealthy = false;
        fbHealth = { status: "error", detail: "Could not reach Meta Graph API", checkedAt: now };
      }
    } else if (cur.facebook.tokenDecryptFailed) {
      fbHealth = {
        status: "error",
        detail:
          "Stored Facebook token could not be decrypted. Restore META_TOKEN_ENCRYPTION_KEY or reconnect Facebook.",
        checkedAt: now,
      };
    } else {
      fbHealth = {
        status: "warning",
        detail: "Page linked · Connect Meta to auto-sync Messenger",
        checkedAt: now,
      };
    }
  }

  let igHealth: ChannelHealthStatus | undefined;
  let igSnapshotUpdate: MetaChannelCapabilitySnapshot | undefined;
  let igResolvedLinkedPageId: string | undefined;
  if (checkPlatform("instagram") && cur?.instagram?.connected) {
    const token = cur.instagram.accessToken?.trim();
    const accId = cur.instagram.accountId?.trim();
    const isDirect = cur.instagram.authProvider === "instagram_login";
    if (accId && token) {
      const adapter = createInstagramAdapter(cur.instagram);
      const ownership = await adapter.verifyOwnership();
      if (ownership.ok) {
        let webhookSuffix = "";
        let igSubDegraded = false;
        const igGrantedScopes =
          cur.instagram.grantedScopes ?? cur.instagram.capabilitiesSnapshot?.grantedScopes ?? [];
        let effectiveLinkedPageId = !isDirect ? cur.instagram.linkedPageId?.trim() || "" : "";
        let linkedPageSubHealthy = false;
        if (
          !isDirect &&
          !effectiveLinkedPageId &&
          cur.facebook?.connected &&
          cur.facebook.pageId?.trim() &&
          cur.facebook.accessToken?.trim()
        ) {
          const fbPageId = cur.facebook.pageId.trim();
          try {
            const linkRes = await fetch(
              `https://graph.facebook.com/${META_GRAPH_API_VERSION}/${encodeURIComponent(fbPageId)}?fields=instagram_business_account{id}`,
              { headers: { Authorization: `Bearer ${cur.facebook.accessToken.trim()}` } },
            );
            if (linkRes.ok) {
              const linkJson = (await linkRes.json()) as {
                instagram_business_account?: { id?: string };
              };
              if (linkJson.instagram_business_account?.id?.trim() === accId) {
                effectiveLinkedPageId = fbPageId;
                igResolvedLinkedPageId = fbPageId;
              }
            }
          } catch {
            // Leave empty and continue checking subscription directly
          }
        }
        const checkLinkedPageSub = async (): Promise<boolean> => {
          if (!effectiveLinkedPageId) return false;
          if (
            cur.facebook?.pageId === effectiveLinkedPageId &&
            verifiedFbPageSubHealthy !== null
          ) {
            return verifiedFbPageSubHealthy;
          }
          const fbFallbackToken =
            cur.facebook?.pageId === effectiveLinkedPageId && cur.facebook.accessToken?.trim()
              ? cur.facebook.accessToken.trim()
              : token;
          const fbFallbackScopes =
            cur.facebook?.pageId === effectiveLinkedPageId &&
            cur.facebook.capabilitiesSnapshot?.grantedScopes?.length
              ? cur.facebook.capabilitiesSnapshot.grantedScopes
              : igGrantedScopes;
          const linkedPageSub = await ensureMetaAssetWebhookSubscription({
            userId,
            asset: {
              assetId: effectiveLinkedPageId,
              assetType: "facebook_page",
              provider: "facebook_business",
              grantedScopes: fbFallbackScopes,
              appId: cur.instagram?.appId || cur.facebook?.appId,
              apiVersion: META_GRAPH_API_VERSION,
            },
            token: fbFallbackToken,
          }).catch(() => null);
          return Boolean(linkedPageSub?.ok);
        };

        if (!isDirect && effectiveLinkedPageId) {
          linkedPageSubHealthy = await checkLinkedPageSub();
        }
        if (linkedPageSubHealthy) {
          webhookSuffix = " · Live webhooks via linked Facebook Page";
        } else {
          const subRes = await ensureMetaAssetWebhookSubscription({
            userId,
            asset: {
              assetId: accId,
              assetType: "instagram_account",
              provider: isDirect ? "instagram_direct" : "instagram_via_meta",
              grantedScopes: igGrantedScopes,
              appId: cur.instagram.appId,
              apiVersion: META_GRAPH_API_VERSION,
            },
            token,
          }).catch(() => null);
          if (subRes?.ok) {
            webhookSuffix = " · Live webhooks active";
          } else if (subRes && subRes.record?.lastProviderResponse?.httpStatus) {
            const isUnsupportedIgSub = isUnsupportedLinkedIgWebhookSubscriptionError(subRes.error);
            if (!isDirect && isUnsupportedIgSub && effectiveLinkedPageId) {
              linkedPageSubHealthy = await checkLinkedPageSub();
            }
            if (linkedPageSubHealthy) {
              webhookSuffix = " · Live webhooks via linked Facebook Page";
            } else if (isDirect && isUnsupportedIgSub) {
              igSubDegraded = true;
              webhookSuffix =
                " · Webhooks managed in Meta App Dashboard (API auto-subscribe unavailable)";
            } else {
              igSubDegraded = true;
              webhookSuffix = ` · Webhook repair needed (${subRes.error || "failed"})`;
            }
          }
        }
        const prevSnap = cur.instagram.capabilitiesSnapshot;
        if (prevSnap) {
          igSnapshotUpdate = evaluateMetaChannelCapabilitySnapshot({
            channel: "instagram",
            provider: isDirect ? "instagram_login" : "meta",
            assetId: accId,
            assetName: ownership.username || cur.instagram.handle || accId,
            tokenStatus: "valid",
            tokenExpiresAt: cur.instagram.tokenExpiresAt ?? prevSnap.tokenExpiresAt,
            dataAccessExpiresAt: prevSnap.dataAccessExpiresAt,
            grantedScopes:
              cur.instagram.grantedScopes && cur.instagram.grantedScopes.length > 0
                ? cur.instagram.grantedScopes
                : prevSnap.grantedScopes,
            declinedScopes: prevSnap.declinedScopes,
            assetTasks: prevSnap.assetTasks,
            optedInCapabilities: prevSnap.optedInCapabilities as MetaCapabilityId[] | undefined,
            checkedAt: now,
          });
        }
        igHealth = {
          status: igSubDegraded ? "warning" : "healthy",
          detail: `Instagram DM API verified (@${ownership.username || cur.instagram.handle || accId})${webhookSuffix}`,
          checkedAt: now,
        };
      } else {
        const nextStatus =
          ownership.code === "meta_token_revoked"
            ? "revoked"
            : ownership.code === "meta_token_expired"
              ? "expired"
              : "invalid";
        igSnapshotUpdate = evaluateMetaChannelCapabilitySnapshot({
          channel: "instagram",
          provider: isDirect ? "instagram_login" : "meta",
          assetId: accId,
          assetName: cur.instagram.handle || accId,
          tokenStatus: nextStatus,
          tokenExpiresAt:
            cur.instagram.tokenExpiresAt ?? cur.instagram.capabilitiesSnapshot?.tokenExpiresAt,
          grantedScopes:
            cur.instagram.grantedScopes ?? cur.instagram.capabilitiesSnapshot?.grantedScopes ?? [],
          declinedScopes: cur.instagram.capabilitiesSnapshot?.declinedScopes ?? [],
          lastErrorMessage: ownership.error,
          checkedAt: now,
        });
        igHealth = {
          status: "error",
          detail: ownership.error || "Instagram token needs reconnection",
          checkedAt: now,
        };
      }
    } else if (cur.instagram.tokenDecryptFailed) {
      igHealth = {
        status: "error",
        detail:
          "Stored Instagram token could not be decrypted. Restore META_TOKEN_ENCRYPTION_KEY or reconnect Instagram.",
        checkedAt: now,
      };
    } else {
      igHealth = {
        status: "warning",
        detail: "Handle linked · Connect Meta to auto-sync Instagram DMs",
        checkedAt: now,
      };
    }
  }

  const businessTt = getTenantBusinessTikTok(cur);
  let updatedBusinessTikTok = checkPlatform("tiktok") ? businessTt : undefined;
  if (checkPlatform("tiktok") && businessTt?.connected) {
    if (businessTt.tokenDecryptFailed) {
      updatedBusinessTikTok = {
        ...businessTt,
        lastHealthCheck: {
          status: "error",
          detail:
            "Stored TikTok token could not be decrypted. Restore META_TOKEN_ENCRYPTION_KEY or reconnect TikTok.",
          checkedAt: now,
        },
      };
    } else {
      const bizCheck = await checkTikTokChannelHealth(businessTt);
      updatedBusinessTikTok = bizCheck.updatedChannel;
    }
  }

  if (
    cur &&
    (waHealth ||
      igHealth ||
      fbHealth ||
      igSnapshotUpdate ||
      fbSnapshotUpdate ||
      updatedBusinessTikTok)
  ) {
    await upsertTenantChannels(userId, (prev) => ({
      ...prev,
      ...(prev.whatsapp && (waHealth || waResolvedDisplayPhone || waResolvedWabaId)
        ? {
            whatsapp: {
              ...prev.whatsapp,
              ...(waHealth ? { lastHealthCheck: waHealth } : {}),
              ...(waResolvedDisplayPhone && !prev.whatsapp.displayPhone
                ? { displayPhone: waResolvedDisplayPhone }
                : {}),
              ...(waResolvedWabaId && !prev.whatsapp.wabaId ? { wabaId: waResolvedWabaId } : {}),
            },
          }
        : {}),
      ...(prev.instagram && (igHealth || igSnapshotUpdate || igResolvedLinkedPageId)
        ? {
            instagram: {
              ...prev.instagram,
              ...(igHealth ? { lastHealthCheck: igHealth } : {}),
              ...(igSnapshotUpdate ? { capabilitiesSnapshot: igSnapshotUpdate } : {}),
              ...(igResolvedLinkedPageId && !prev.instagram.linkedPageId
                ? { linkedPageId: igResolvedLinkedPageId }
                : {}),
            },
          }
        : {}),
      ...(prev.facebook && (fbHealth || fbSnapshotUpdate)
        ? {
            facebook: {
              ...prev.facebook,
              ...(fbHealth ? { lastHealthCheck: fbHealth } : {}),
              ...(fbSnapshotUpdate ? { capabilitiesSnapshot: fbSnapshotUpdate } : {}),
            },
          }
        : {}),
      ...(updatedBusinessTikTok
        ? { tiktokBusiness: updatedBusinessTikTok, tiktok: updatedBusinessTikTok }
        : {}),
    }));
  }

  const channels = await buildPublicChannelsStatus(userId);
  const results: Record<string, ChannelHealthStatus> = {};
  if (waHealth) results["whatsapp"] = waHealth;
  if (igHealth) results["instagram"] = igHealth;
  if (fbHealth) results["facebook"] = fbHealth;
  if (updatedBusinessTikTok?.lastHealthCheck) {
    results["tiktok"] = updatedBusinessTikTok.lastHealthCheck;
  }
  return { channels, results };
}

export async function handleCheckChannelsHealth(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  if (!(await checkRateLimit(`health:${user.id}`, 12, 60_000))) {
    return jsonResponse({ error: "Please wait a moment before running health checks again." }, 429);
  }

  const { channels } = await runTenantChannelsHealthCheck(user.id);
  const diagnostics = await buildUnifiedFourChannelDiagnostics(user.id);
  return jsonResponse({ channels, diagnostics });
}

export async function handleTikTokOAuthStart(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  const reqUrl = new URL(request.url);
  const clientOrigin = reqUrl.searchParams.get("origin") || "";
  if (clientOrigin && !isAllowedOAuthOrigin(clientOrigin)) {
    return jsonResponse(
      {
        configured: false,
        code: "invalid_origin",
        error: "Origin is not allowlisted for TikTok OAuth.",
      },
      400,
    );
  }
  const rawType = (reqUrl.searchParams.get("accountType") || "business").trim().toLowerCase();
  if (rawType === "standard" || rawType === "personal") {
    return jsonResponse(
      {
        configured: false,
        error:
          "Personal / Creator TikTok accounts are not supported. Switch to a free TikTok Business Account in TikTok (Settings → Account → Switch to Business Account) and connect TikTok Business.",
      },
      400,
    );
  }
  const rawAuthMode = (reqUrl.searchParams.get("authMode") || "account_holder").trim().toLowerCase();
  if (rawAuthMode !== "account_holder" && rawAuthMode !== "advertiser") {
    return jsonResponse(
      {
        configured: false,
        error: "Unsupported TikTok Business authMode. Use account_holder or advertiser.",
      },
      400,
    );
  }
  const accountType: TikTokAccountType = "business";
  const authMode: TikTokAuthMode = rawAuthMode === "advertiser" ? "advertiser" : "account_holder";
  const forcePrompt =
    reqUrl.searchParams.get("forcePrompt") !== "0" &&
    reqUrl.searchParams.get("switch_account") !== "0";
  const returnOrigin = resolveOAuthBaseOrigin(request, clientOrigin);
  const redirectUri = resolveTikTokRedirectUri(returnOrigin);

  let state: string;
  try {
    state = await signOAuthState({
      userId: user.id,
      channel: "tiktok",
      accountType,
      authMode,
      returnOrigin,
      redirectUri,
      exp: Date.now() + 15 * 60_000,
    });
  } catch (err) {
    if (err instanceof OAuthSessionStoreUnavailableError) return oauthSessionUnavailableResponse();
    throw err;
  }

  const resolved = resolveTikTokAuthorizeUrl({
    accountType,
    authMode,
    redirectUri,
    returnOrigin,
    state,
    forcePrompt,
  });
  if (!resolved.configured || !resolved.url) {
    return jsonResponse({
      configured: false,
      accountType,
      authMode,
      callbackUrl: redirectUri,
      error: resolved.error || "TikTok Business connection is not configured yet.",
    });
  }

  const verifiedOutgoing = assertRegisteredTikTokRedirectUri(resolved.url, redirectUri);
  if (!verifiedOutgoing.ok) {
    return jsonResponse({
      configured: false,
      accountType,
      authMode,
      callbackUrl: redirectUri,
      error: verifiedOutgoing.error,
    });
  }

  return jsonResponse({
    configured: true,
    accountType,
    authMode,
    callbackUrl: redirectUri,
    url: resolved.url,
  });
}

export async function handleTikTokOAuthCallback(request: Request): Promise<Response> {
  const reqUrl = new URL(request.url);
  // Account Holder v2/auth/authorize sends ?code=..., Advertiser portal/auth sends ?auth_code=...
  const code = (reqUrl.searchParams.get("code") || reqUrl.searchParams.get("auth_code") || "").trim();
  const errCode = reqUrl.searchParams.get("error") || "";
  const errDesc =
    reqUrl.searchParams.get("error_description") || reqUrl.searchParams.get("error_msg") || "";

  const tiktokStateParam = reqUrl.searchParams.get("state") || "";
  const verifiedState = verifyOAuthState(tiktokStateParam);
  if (!verifiedState || verifiedState.channel !== "tiktok") {
    return oauthPopupHtml({
      ok: false,
      channel: "tiktok",
      message: "Sign-in session expired. Return to Settings and try again.",
      targetOrigin: "",
    });
  }
  const fail = (message: string) =>
    oauthPopupHtml({
      ok: false,
      channel: "tiktok",
      message,
      targetOrigin: verifiedState.returnOrigin,
    });

  const expectedCallbackUri = resolveTikTokRedirectUri(verifiedState.returnOrigin);
  if (
    !isAllowedTikTokCallbackUri(verifiedState.redirectUri) ||
    verifiedState.redirectUri !== expectedCallbackUri
  ) {
    return fail(`TikTok redirect_uri validation failed. Expected ${expectedCallbackUri}.`);
  }

  const tiktokNonceCheck = await consumeOAuthStateNonce(verifiedState, tiktokStateParam);
  if (!tiktokNonceCheck.ok) {
    return fail(
      tiktokNonceCheck.reason === "replay"
        ? "This TikTok sign-in session has already been used. Start a fresh connection from Settings."
        : "Sign-in session expired. Return to Settings and try again.",
    );
  }

  if (errCode || errDesc || !code) {
    return fail(
      formatTikTokOAuthError(errCode, errDesc || "TikTok sign-in was cancelled or not approved."),
    );
  }

  const accountType: TikTokAccountType = "business";
  const authMode: TikTokAuthMode =
    verifiedState.authMode === "advertiser" ? "advertiser" : "account_holder";

  let attemptedTikTokLabel = "This TikTok account";
  try {
    const exchanged = await exchangeTikTokOAuthCode({
      accountType,
      authMode,
      code,
      redirectUri: verifiedState.redirectUri,
      returnOrigin: verifiedState.returnOrigin,
    });

    if (!exchanged.ok) {
      return fail(exchanged.message);
    }

    const nowIso = new Date().toISOString();

    let displayName: string;
    let username: string | undefined;
    if (authMode === "advertiser") {
      const advProfile = await fetchTikTokAdvertiserProfile({
        accessToken: exchanged.accessToken,
        advertiserIds: exchanged.advertiserIds ?? [exchanged.openId],
      });
      displayName =
        advProfile.displayName || `TikTok Business Advertiser (${exchanged.openId})`;
    } else {
      const profile = await fetchTikTokUserProfile({
        accessToken: exchanged.accessToken,
        openId: exchanged.openId,
        apiMode: "business_v1_3",
        scopes: exchanged.scopes,
      });
      displayName = profile.displayName || "TikTok Business Account";
      username = profile.username || undefined;
    }

    attemptedTikTokLabel = username ? `@${username}` : displayName;
    const dupTikTok = await findOtherTenantUsingTikTokAccount(exchanged.openId, verifiedState.userId);
    if (dupTikTok) {
      return fail(
        `TikTok account ${attemptedTikTokLabel} is already connected to another Selliboo workspace. Disconnect it from that workspace first, then try connecting here again.`,
      );
    }

    const businessChannel: TenantTikTokChannel = {
      connected: true,
      connectionMode: "oauth",
      accountType: "business",
      authMode,
      apiMode: "business_v1_3",
      openId: exchanged.openId,
      ...(exchanged.advertiserIds && exchanged.advertiserIds.length > 0
        ? { advertiserIds: exchanged.advertiserIds }
        : {}),
      displayName,
      ...(username ? { username } : {}),
      ...(exchanged.scopes.length > 0 ? { scopes: exchanged.scopes } : {}),
      accessToken: exchanged.accessToken,
      ...(exchanged.refreshToken ? { refreshToken: exchanged.refreshToken } : {}),
      tokenExpiresAt: new Date(Date.now() + exchanged.expiresInSec * 1000).toISOString(),
      ...(exchanged.refreshExpiresInSec
        ? {
            refreshExpiresAt: new Date(
              Date.now() + exchanged.refreshExpiresInSec * 1000,
            ).toISOString(),
          }
        : {}),
      lastHealthCheck: {
        status: "healthy",
        detail:
          authMode === "advertiser"
            ? `TikTok Business Advertiser API verified (${displayName})`
            : `TikTok Business API verified (${displayName})`,
        checkedAt: nowIso,
      },
      updatedAt: nowIso,
    };

    await upsertTenantChannels(verifiedState.userId, (cur) => {
      const next: TenantSocialChannels = {
        ...cur,
        tiktokBusiness: businessChannel,
        tiktok: businessChannel,
      };
      delete (next as unknown as Record<string, unknown>)["tiktokPersonal"];
      return next;
    });

    if (authMode !== "advertiser" && isTikTokMessagingEnabled()) {
      const webhookResult = await registerTikTokMessagingWebhook();
      if (!webhookResult.ok) {
        const safeMsg = redactSensitiveDiagnosticText(webhookResult.message || "unknown error").slice(
          0,
          220,
        );
        console.error("[tiktok-oauth-callback] messaging webhook registration failed:", safeMsg);
      }
    }

    return oauthPopupHtml({
      ok: true,
      channel: "tiktok",
      message:
        authMode === "advertiser"
          ? `${displayName} connected (Business Advertiser API).`
          : `${displayName} connected (Business API).`,
      targetOrigin: verifiedState.returnOrigin,
      grantedScopes: exchanged.scopes,
    });
  } catch (err) {
    const rawDetail = err instanceof Error ? err.message.trim() : "";
    const safeDetail = rawDetail ? redactSensitiveDiagnosticText(rawDetail).slice(0, 220) : "";
    console.error("[tiktok-oauth-callback] failed:", safeDetail || "unknown error");
    if (isChannelActiveAccountConflictError(err)) {
      return fail(
        formatChannelAssetConflictMessage(
          err,
          `TikTok account ${attemptedTikTokLabel} is already connected to another Selliboo workspace. Disconnect it from that workspace first, then try connecting here again.`,
        ),
      );
    }
    return fail(
      safeDetail
        ? `Could not complete TikTok connection: ${safeDetail}`
        : "Could not reach TikTok. Please try again.",
    );
  }
}
