/**
 * Enterprise Meta Asset Webhook Subscription Lifecycle Service (P04).
 *
 * Handles:
 * - Provider-specific `/{asset-id}/subscribed_apps` POST, GET readback, and DELETE unsubscribe
 * - Strictly allowlisted event field mapping (zero unsupported fields ever sent)
 * - In-flight deduplication lock (prevents duplicate subscriptions on concurrent retries)
 * - Idempotent repeat-connect skipping when readback confirms all desired fields are subscribed
 * - Controlled transient retry with exponential backoff, failure budget, and operational alerts
 * - Multi-tenant-safe disconnect (unsubscribes ONLY Selliboo's app, and ONLY if no other
 *   authorized tenant still depends on the Page, IG account, or shared WABA)
 */

import {
  redactSensitiveDiagnosticText,
  type MetaAssetRecord,
  type MetaSubscriptionRecord,
} from "../lib/meta-capabilities";
import { META_GRAPH_API_VERSION } from "../lib/meta-permissions";
import {
  DEFAULT_TRANSIENT_FAILURE_BUDGET,
  buildWebhookCallbackRegistry,
  classifySubscriptionReconnectGuidance,
  computeSubscriptionBackoffMs,
  computeSubscriptionDrift,
  evaluateConnectionWebhookReadiness,
  isTransientMetaWebhookError,
  parseSubscribedAppsReadback,
  resolveWebhookSubscriptionSpec,
  type ConnectionWebhookReadinessReport,
  type MetaWebhookProviderKey,
  type MetaWebhookSubscriptionStatus,
  type ResolvedWebhookSubscriptionSpec,
  type SubscribedAppsReadbackResult,
} from "../lib/meta-webhook-subscriptions";
import { listWebhookEvents, recordWebhookEvent } from "./enterprise-store.server";
import {
  disconnectTenantMetaAssets,
  findOtherTenantsDependingOnMetaAsset,
  getMetaSubscriptionRecord,
  getMetaVaultToken,
  getTenantMetaConnectionsOverview,
  markAssetSubscriptionUnsubscribed,
  recordMetaResponseRateHeaders,
  recordMetaWebhookOperationalAlert,
  setAssetSubscriptionHealth,
} from "./meta-platform.server";
import {
  findOtherTenantUsingFacebookPage,
  findOtherTenantUsingInstagramAccount,
  findOtherTenantUsingWhatsAppPhone,
  findOtherTenantUsingWhatsAppWaba,
  getTenantChannels,
  upsertTenantChannels,
} from "./storefront-store.server";
import { resolveWhatsAppWabaIdFromGraph } from "./merchant-whatsapp.server";

export interface MetaWebhookSubscribeResult {
  ok: boolean;
  status: MetaWebhookSubscriptionStatus;
  providerKey: MetaWebhookProviderKey;
  targetId: string;
  endpointUrl: string;
  subscribedFields: string[];
  desiredFields: string[];
  actualFields: string[];
  missingFields: string[];
  extraFields: string[];
  rejectedFields: Array<{ field: string; reason: string }>;
  drifted: boolean;
  readbackSupported: boolean;
  otherAppsCount: number;
  idempotentSkip: boolean;
  backoffSkipped: boolean;
  attempts: number;
  consecutiveFailures: number;
  retryBudgetExhausted: boolean;
  nextRetryAt?: string | undefined;
  reconnectGuidance?: string | undefined;
  error?: string | undefined;
  record?: MetaSubscriptionRecord | undefined;
}

export interface MetaWebhookUnsubscribeResult {
  ok: boolean;
  assetId: string;
  targetId: string;
  providerKey: MetaWebhookProviderKey;
  unsubscribedRemotely: boolean;
  preservedForOtherTenant: boolean;
  dependentTenantsCount: number;
  error?: string | undefined;
}

/**
 * In-flight subscription deduplication map keyed by `${userId}:${providerKey}:${targetId}:${appId}`.
 * Prevents overlapping retries or double-clicks from issuing duplicate POST /subscribed_apps calls.
 */
const inFlightSubscriptions = new Map<string, Promise<MetaWebhookSubscribeResult>>();

function isPageMentionsFeatureApproved(): boolean {
  const v = (process.env["META_FEATURE_PAGE_MENTIONS_APPROVED"] || "").trim().toLowerCase();
  return v === "1" || v === "true" || v === "yes";
}

function resolveAppIdForProvider(
  providerKey: MetaWebhookProviderKey,
  explicitAppId?: string | undefined,
): string {
  if (explicitAppId?.trim()) return explicitAppId.trim();
  if (providerKey === "instagram_direct") {
    return process.env["INSTAGRAM_APP_ID"]?.trim() || process.env["META_APP_ID"]?.trim() || "";
  }
  return process.env["META_APP_ID"]?.trim() || "";
}

function isCallbackConfiguredForProvider(providerKey: MetaWebhookProviderKey): boolean {
  const items = buildWebhookCallbackRegistry("https://selliboo.com.ng");
  const hit = items.find((i) => i.providerKey === providerKey);
  return Boolean(hit?.verifyTokenConfigured);
}

async function sleepMs(ms: number): Promise<void> {
  if (ms <= 0) return;
  await new Promise((resolve) => setTimeout(resolve, ms));
}

export async function readMetaAssetSubscription(params: {
  spec: ResolvedWebhookSubscriptionSpec;
  token: string;
  appId?: string | undefined;
}): Promise<{
  ok: boolean;
  httpStatus?: number | undefined;
  parsed: SubscribedAppsReadbackResult;
  error?: string | undefined;
  errorCode?: number | undefined;
}> {
  try {
    const res = await fetch(params.spec.endpointUrl, {
      method: "GET",
      headers: { Authorization: `Bearer ${params.token}` },
    });
    await recordMetaResponseRateHeaders(res.headers).catch(() => undefined);
    const json = (await res.json().catch(() => ({}))) as {
      data?: unknown;
      error?: { message?: string; code?: number; error_subcode?: number };
    };
    if (!res.ok) {
      return {
        ok: false,
        httpStatus: res.status,
        parsed: parseSubscribedAppsReadback(null, params.appId),
        error: redactSensitiveDiagnosticText(
          json.error?.message || `Webhook readback returned HTTP ${res.status}`,
        ),
        ...(json.error?.code !== undefined ? { errorCode: json.error.code } : {}),
      };
    }
    const parsed = parseSubscribedAppsReadback(json, params.appId);
    return { ok: true, httpStatus: res.status, parsed };
  } catch (err) {
    return {
      ok: false,
      parsed: parseSubscribedAppsReadback(null, params.appId),
      error: redactSensitiveDiagnosticText(
        err instanceof Error ? err.message : "Could not read back Meta webhook subscriptions.",
      ),
    };
  }
}

async function executeEnsureSubscription(params: {
  userId: string;
  asset: Pick<
    MetaAssetRecord,
    | "assetId"
    | "assetType"
    | "provider"
    | "wabaId"
    | "parentBusinessId"
    | "grantedScopes"
    | "coexistenceMode"
    | "appId"
    | "apiVersion"
  >;
  token: string;
  requestedFields?: readonly string[] | undefined;
  enableLeadgen?: boolean | undefined;
  enablePageMentions?: boolean | undefined;
  force?: boolean | undefined;
  readbackOnly?: boolean | undefined;
  /** Skip pre-POST idempotency readback when caller explicitly wants immediate POST (still runs post-POST readback unless skipPostReadback is true). */
  skipPreReadback?: boolean | undefined;
  skipPostReadback?: boolean | undefined;
  maxTransientRetries?: number | undefined;
  retryDelayMs?: number | undefined;
  failureBudget?: number | undefined;
}): Promise<MetaWebhookSubscribeResult> {
  if (params.asset.assetType === "ad_account" || params.asset.assetType === "business_portfolio") {
    return {
      ok: true,
      status: "subscribed",
      providerKey: "facebook_page",
      targetId: params.asset.assetId,
      endpointUrl: "",
      subscribedFields: [params.asset.assetType === "ad_account" ? "ads_insights" : "portfolio"],
      desiredFields: [params.asset.assetType === "ad_account" ? "ads_insights" : "portfolio"],
      actualFields: [params.asset.assetType === "ad_account" ? "ads_insights" : "portfolio"],
      missingFields: [],
      extraFields: [],
      rejectedFields: [],
      drifted: false,
      readbackSupported: false,
      otherAppsCount: 0,
      idempotentSkip: true,
      backoffSkipped: false,
      attempts: 0,
      consecutiveFailures: 0,
      retryBudgetExhausted: false,
    };
  }

  const normalizedAssetType: "facebook_page" | "instagram_account" | "whatsapp_waba" =
    params.asset.assetType === "whatsapp_phone" ? "whatsapp_waba" : params.asset.assetType;

  const now = new Date();
  const nowIso = now.toISOString();
  const failureBudget = Math.max(1, params.failureBudget ?? DEFAULT_TRANSIENT_FAILURE_BUDGET);
  const cleanToken = params.token.trim();

  let effectiveWabaId = params.asset.wabaId?.trim() || undefined;
  let wabaRecoveredNow = false;
  if (normalizedAssetType === "whatsapp_waba" && !effectiveWabaId) {
    const ch = await getTenantChannels(params.userId).catch(() => null);
    if (
      ch?.whatsapp?.phoneNumberId?.trim() === params.asset.assetId.trim() &&
      ch.whatsapp.wabaId?.trim()
    ) {
      effectiveWabaId = ch.whatsapp.wabaId.trim();
    } else if (cleanToken) {
      const resolved = await resolveWhatsAppWabaIdFromGraph({
        accessToken: cleanToken,
        phoneNumberId: params.asset.assetId,
        businessId: params.asset.parentBusinessId,
        apiVersion: params.asset.apiVersion || META_GRAPH_API_VERSION,
      }).catch(() => ({ wabaId: null }));
      if (resolved.wabaId) {
        effectiveWabaId = resolved.wabaId;
        wabaRecoveredNow = true;
      }
    }
  }

  let spec = resolveWebhookSubscriptionSpec({
    assetType: normalizedAssetType,
    provider: params.asset.provider,
    assetId: params.asset.assetId,
    wabaId: effectiveWabaId,
    parentBusinessId: params.asset.parentBusinessId,
    requestedFields: params.requestedFields,
    grantedScopes: params.asset.grantedScopes,
    enableLeadgen: params.enableLeadgen,
    enablePageMentions:
      params.enablePageMentions !== undefined
        ? params.enablePageMentions
        : isPageMentionsFeatureApproved(),
    coexistenceMode: params.asset.coexistenceMode,
    apiVersion: params.asset.apiVersion || META_GRAPH_API_VERSION,
  });

  const appId = resolveAppIdForProvider(spec.providerKey, params.asset.appId);
  const existing = await getMetaSubscriptionRecord({
    userId: params.userId,
    assetId: spec.assetId,
  });
  const callbackConfigured = isCallbackConfiguredForProvider(spec.providerKey);

  if (!cleanToken) {
    const nextFailures = (existing?.consecutiveFailures ?? 0) + 1;
    const exhausted = nextFailures >= failureBudget;
    const errMsg = "Access token missing or revoked. Reconnect this account in Settings.";
    const guidance = classifySubscriptionReconnectGuidance({
      providerKey: spec.providerKey,
      status: "failed",
      httpStatus: 401,
      graphErrorCode: 190,
      missingScopes: spec.missingScopes,
      retryBudgetExhausted: exhausted,
    });
    const record = await setAssetSubscriptionHealth({
      userId: params.userId,
      assetId: spec.assetId,
      assetType: params.asset.assetType,
      providerKey: spec.providerKey,
      targetId: spec.targetId,
      appId: appId || undefined,
      endpointHost: spec.host,
      subscriptionScope: spec.scope,
      status: "failed",
      subscribedFields: [],
      desiredFields: spec.desiredFields,
      actualFields: [],
      missingFields: spec.desiredFields,
      extraFields: [],
      rejectedFields: spec.rejectedFields,
      drifted: true,
      requiredScopes: spec.requiredScopes,
      missingScopes: spec.missingScopes,
      healthy: false,
      lastError: errMsg,
      lastVerifiedAt: nowIso,
      consecutiveFailures: nextFailures,
      failureBudget,
      retryBudgetExhausted: exhausted,
      reconnectGuidance: guidance,
      lastProviderResponse: {
        httpStatus: 401,
        success: false,
        appSubscribed: false,
        message: errMsg,
        checkedAt: nowIso,
      },
    });
    await recordMetaWebhookOperationalAlert({
      userId: params.userId,
      assetId: spec.assetId,
      assetType: params.asset.assetType,
      providerKey: spec.providerKey,
      severity: "critical",
      code: "token_expired",
      message: `${spec.label} (${spec.targetId}): ${errMsg}`,
    });
    return {
      ok: false,
      status: "failed",
      providerKey: spec.providerKey,
      targetId: spec.targetId,
      endpointUrl: spec.endpointUrl,
      subscribedFields: [],
      desiredFields: spec.desiredFields,
      actualFields: [],
      missingFields: spec.desiredFields,
      extraFields: [],
      rejectedFields: spec.rejectedFields,
      drifted: true,
      readbackSupported: false,
      otherAppsCount: existing?.otherAppsCount ?? 0,
      idempotentSkip: false,
      backoffSkipped: false,
      attempts: 0,
      consecutiveFailures: nextFailures,
      retryBudgetExhausted: exhausted,
      reconnectGuidance: guidance,
      error: errMsg,
      record,
    };
  }

  // Respect exponential backoff & failure budget during periodic/non-forced reconciles
  if (!params.force && !params.readbackOnly && existing) {
    if (existing.retryBudgetExhausted) {
      return {
        ok: false,
        status: existing.status ?? "failed",
        providerKey: spec.providerKey,
        targetId: spec.targetId,
        endpointUrl: spec.endpointUrl,
        subscribedFields: existing.subscribedFields,
        desiredFields: spec.desiredFields,
        actualFields: existing.actualFields ?? [],
        missingFields: existing.missingFields ?? spec.desiredFields,
        extraFields: existing.extraFields ?? [],
        rejectedFields: spec.rejectedFields,
        drifted: Boolean(existing.drifted),
        readbackSupported: Boolean(existing.readbackSupported),
        otherAppsCount: existing.otherAppsCount ?? 0,
        idempotentSkip: false,
        backoffSkipped: true,
        attempts: 0,
        consecutiveFailures: existing.consecutiveFailures ?? failureBudget,
        retryBudgetExhausted: true,
        ...(existing.nextRetryAt ? { nextRetryAt: existing.nextRetryAt } : {}),
        reconnectGuidance:
          existing.reconnectGuidance ||
          classifySubscriptionReconnectGuidance({
            providerKey: spec.providerKey,
            status: "failed",
            retryBudgetExhausted: true,
          }),
        error: existing.lastError || "Automatic retry budget exhausted. Use Repair to force retry.",
        record: existing,
      };
    }
    if (existing.nextRetryAt && Date.parse(existing.nextRetryAt) > now.getTime()) {
      return {
        ok: false,
        status: existing.status ?? "failed",
        providerKey: spec.providerKey,
        targetId: spec.targetId,
        endpointUrl: spec.endpointUrl,
        subscribedFields: existing.subscribedFields,
        desiredFields: spec.desiredFields,
        actualFields: existing.actualFields ?? [],
        missingFields: existing.missingFields ?? spec.desiredFields,
        extraFields: existing.extraFields ?? [],
        rejectedFields: spec.rejectedFields,
        drifted: Boolean(existing.drifted),
        readbackSupported: Boolean(existing.readbackSupported),
        otherAppsCount: existing.otherAppsCount ?? 0,
        idempotentSkip: false,
        backoffSkipped: true,
        attempts: 0,
        consecutiveFailures: existing.consecutiveFailures ?? 0,
        retryBudgetExhausted: false,
        nextRetryAt: existing.nextRetryAt,
        reconnectGuidance: existing.reconnectGuidance,
        error: `Retry deferred by exponential backoff until ${existing.nextRetryAt}.`,
        record: existing,
      };
    }
  }

  // Readback-only drift check OR pre-POST idempotency check
  if (params.readbackOnly || (!params.force && !params.skipPreReadback && spec.supportsReadback)) {
    const rb = await readMetaAssetSubscription({ spec, token: cleanToken, appId });
    if (rb.ok && rb.parsed.readbackSupported) {
      const drift = computeSubscriptionDrift({
        desiredFields: spec.desiredFields,
        actualFields: rb.parsed.actualFields,
        appSubscribed: rb.parsed.appSubscribed,
        readbackSupported: true,
        supportsFieldMutation: spec.supportsFieldMutation,
      });

      // Already cleanly subscribed with all desired fields -> idempotent skip!
      if (rb.parsed.appSubscribed && !drift.needsSubscribe) {
        const effectiveActual =
          rb.parsed.actualFields.length > 0 ? rb.parsed.actualFields : spec.desiredFields;
        const record = await setAssetSubscriptionHealth({
          userId: params.userId,
          assetId: spec.assetId,
          assetType: params.asset.assetType,
          providerKey: spec.providerKey,
          targetId: spec.targetId,
          appId: appId || undefined,
          endpointHost: spec.host,
          subscriptionScope: spec.scope,
          status: "subscribed",
          subscribedFields: effectiveActual,
          desiredFields: spec.desiredFields,
          actualFields: effectiveActual,
          missingFields: [],
          extraFields: drift.extraFields,
          rejectedFields: spec.rejectedFields,
          otherAppsCount: rb.parsed.otherApps.length,
          drifted: false,
          readbackSupported: true,
          requiredScopes: spec.requiredScopes,
          missingScopes: spec.missingScopes,
          healthy: true,
          lastVerifiedAt: nowIso,
          consecutiveFailures: 0,
          failureBudget,
          retryBudgetExhausted: false,
          lastProviderResponse: {
            httpStatus: rb.httpStatus,
            success: true,
            appSubscribed: true,
            checkedAt: nowIso,
          },
        });
        return {
          ok: true,
          status: "subscribed",
          providerKey: spec.providerKey,
          targetId: spec.targetId,
          endpointUrl: spec.endpointUrl,
          subscribedFields: effectiveActual,
          desiredFields: spec.desiredFields,
          actualFields: effectiveActual,
          missingFields: [],
          extraFields: drift.extraFields,
          rejectedFields: spec.rejectedFields,
          drifted: false,
          readbackSupported: true,
          otherAppsCount: rb.parsed.otherApps.length,
          idempotentSkip: !params.readbackOnly,
          backoffSkipped: false,
          attempts: 0,
          consecutiveFailures: 0,
          retryBudgetExhausted: false,
          record,
        };
      }

      if (params.readbackOnly) {
        const nextStatus: MetaWebhookSubscriptionStatus = rb.parsed.appSubscribed
          ? "degraded"
          : "failed";
        const guidance = classifySubscriptionReconnectGuidance({
          providerKey: spec.providerKey,
          status: nextStatus,
          missingFields: drift.missingFields,
          missingScopes: spec.missingScopes,
          callbackConfigured,
        });
        const errMsg = rb.parsed.appSubscribed
          ? `Webhook drift detected: missing field(s) ${drift.missingFields.join(", ")}.`
          : "App is not currently listed in asset subscribed_apps.";
        const record = await setAssetSubscriptionHealth({
          userId: params.userId,
          assetId: spec.assetId,
          assetType: params.asset.assetType,
          providerKey: spec.providerKey,
          targetId: spec.targetId,
          appId: appId || undefined,
          endpointHost: spec.host,
          subscriptionScope: spec.scope,
          status: nextStatus,
          subscribedFields: rb.parsed.actualFields,
          desiredFields: spec.desiredFields,
          actualFields: rb.parsed.actualFields,
          missingFields: drift.missingFields,
          extraFields: drift.extraFields,
          rejectedFields: spec.rejectedFields,
          otherAppsCount: rb.parsed.otherApps.length,
          drifted: true,
          readbackSupported: true,
          requiredScopes: spec.requiredScopes,
          missingScopes: spec.missingScopes,
          healthy: false,
          lastError: errMsg,
          lastVerifiedAt: nowIso,
          failureBudget,
          reconnectGuidance: guidance,
          lastProviderResponse: {
            httpStatus: rb.httpStatus,
            success: false,
            appSubscribed: rb.parsed.appSubscribed,
            message: errMsg,
            checkedAt: nowIso,
          },
        });
        await recordMetaWebhookOperationalAlert({
          userId: params.userId,
          assetId: spec.assetId,
          assetType: params.asset.assetType,
          providerKey: spec.providerKey,
          severity: "warning",
          code: "drift_detected",
          message: `${spec.label} (${spec.targetId}): ${errMsg}`,
        });
        return {
          ok: false,
          status: nextStatus,
          providerKey: spec.providerKey,
          targetId: spec.targetId,
          endpointUrl: spec.endpointUrl,
          subscribedFields: rb.parsed.actualFields,
          desiredFields: spec.desiredFields,
          actualFields: rb.parsed.actualFields,
          missingFields: drift.missingFields,
          extraFields: drift.extraFields,
          rejectedFields: spec.rejectedFields,
          drifted: true,
          readbackSupported: true,
          otherAppsCount: rb.parsed.otherApps.length,
          idempotentSkip: false,
          backoffSkipped: false,
          attempts: 0,
          consecutiveFailures: existing?.consecutiveFailures ?? 0,
          retryBudgetExhausted: Boolean(existing?.retryBudgetExhausted),
          reconnectGuidance: guidance,
          error: errMsg,
          record,
        };
      }
    } else if (params.readbackOnly) {
      const errMsg = rb.error || "Readback unavailable on this asset endpoint.";
      const record = await setAssetSubscriptionHealth({
        userId: params.userId,
        assetId: spec.assetId,
        assetType: params.asset.assetType,
        providerKey: spec.providerKey,
        targetId: spec.targetId,
        appId: appId || undefined,
        endpointHost: spec.host,
        subscriptionScope: spec.scope,
        status: rb.ok ? (existing?.status ?? "pending") : "degraded",
        subscribedFields: existing?.subscribedFields ?? [],
        desiredFields: spec.desiredFields,
        actualFields: existing?.actualFields ?? [],
        missingFields: existing?.missingFields ?? [],
        rejectedFields: spec.rejectedFields,
        drifted: Boolean(existing?.drifted),
        readbackSupported: false,
        requiredScopes: spec.requiredScopes,
        missingScopes: spec.missingScopes,
        healthy: rb.ok ? Boolean(existing?.healthy) : false,
        ...(rb.ok ? {} : { lastError: errMsg }),
        lastVerifiedAt: nowIso,
        failureBudget,
        lastProviderResponse: {
          httpStatus: rb.httpStatus,
          success: rb.ok,
          ...(rb.errorCode !== undefined ? { errorCode: rb.errorCode } : {}),
          ...(rb.ok ? {} : { message: errMsg }),
          checkedAt: nowIso,
        },
      });
      return {
        ok: rb.ok ? Boolean(existing?.healthy) : false,
        status: record.status ?? "pending",
        providerKey: spec.providerKey,
        targetId: spec.targetId,
        endpointUrl: spec.endpointUrl,
        subscribedFields: record.subscribedFields,
        desiredFields: spec.desiredFields,
        actualFields: record.actualFields ?? [],
        missingFields: record.missingFields ?? [],
        extraFields: record.extraFields ?? [],
        rejectedFields: spec.rejectedFields,
        drifted: Boolean(record.drifted),
        readbackSupported: false,
        otherAppsCount: existing?.otherAppsCount ?? 0,
        idempotentSkip: false,
        backoffSkipped: false,
        attempts: 0,
        consecutiveFailures: record.consecutiveFailures ?? 0,
        retryBudgetExhausted: Boolean(record.retryBudgetExhausted),
        ...(rb.ok ? {} : { error: errMsg }),
        record,
      };
    }
  }

  // Execute POST /{targetId}/subscribed_apps with bounded transient retries
  const maxRetries = Math.max(0, Math.min(3, params.maxTransientRetries ?? 0));
  const retryDelayMs = Math.max(0, Math.min(2_000, params.retryDelayMs ?? 150));

  let attempts = 0;
  let postOk = false;
  let lastHttpStatus: number | undefined;
  let lastGraphErrorCode: number | undefined;
  let lastGraphSubcode: number | undefined;
  let lastErrorMsg = "";
  let wasNetworkError = false;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    attempts++;
    wasNetworkError = false;
    try {
      const headers: Record<string, string> = {
        Authorization: `Bearer ${cleanToken}`,
      };
      let body: string | undefined;
      if (spec.transport === "json_body") {
        headers["content-type"] = "application/json";
        body = JSON.stringify({ subscribed_fields: spec.desiredFields });
      }
      const res = await fetch(spec.postUrl, {
        method: "POST",
        headers,
        ...(body ? { body } : {}),
      });
      await recordMetaResponseRateHeaders(res.headers).catch(() => undefined);
      lastHttpStatus = res.status;
      const json = (await res.json().catch(() => ({}))) as {
        success?: boolean;
        error?: { message?: string; code?: number; error_subcode?: number };
      };
      if (res.ok && json.success !== false) {
        postOk = true;
        break;
      }
      lastGraphErrorCode = json.error?.code;
      lastGraphSubcode = json.error?.error_subcode;
      lastErrorMsg = redactSensitiveDiagnosticText(
        json.error?.message || `Webhook subscription returned HTTP ${res.status}`,
      );
      const transient = isTransientMetaWebhookError({
        httpStatus: res.status,
        graphErrorCode: lastGraphErrorCode,
      });
      if (!transient || attempt >= maxRetries) {
        break;
      }
      await sleepMs(retryDelayMs * Math.pow(2, attempt));
    } catch (err) {
      wasNetworkError = true;
      lastErrorMsg = redactSensitiveDiagnosticText(
        err instanceof Error ? err.message : "Could not reach Meta subscribed_apps endpoint",
      );
      if (attempt >= maxRetries) break;
      await sleepMs(retryDelayMs * Math.pow(2, attempt));
    }
  }

  // If WABA POST /subscribed_apps failed with #100 / unsupported post request
  // (common when a Business Portfolio ID was previously stored in place of WABA ID),
  // dynamically resolve the real WABA ID from Meta Graph API and retry once.
  if (
    !postOk &&
    normalizedAssetType === "whatsapp_waba" &&
    cleanToken &&
    (lastGraphErrorCode === 100 || lastErrorMsg.toLowerCase().includes("unsupported post request"))
  ) {
    const recovered = await resolveWhatsAppWabaIdFromGraph({
      accessToken: cleanToken,
      phoneNumberId: params.asset.assetId,
      businessId: params.asset.parentBusinessId,
      apiVersion: spec.apiVersion,
    }).catch(() => ({ wabaId: null }));
    if (recovered.wabaId && recovered.wabaId !== spec.targetId) {
      effectiveWabaId = recovered.wabaId;
      wabaRecoveredNow = true;
      spec = resolveWebhookSubscriptionSpec({
        assetType: normalizedAssetType,
        provider: params.asset.provider,
        assetId: params.asset.assetId,
        wabaId: effectiveWabaId,
        parentBusinessId: params.asset.parentBusinessId,
        requestedFields: params.requestedFields,
        grantedScopes: params.asset.grantedScopes,
        enableLeadgen: params.enableLeadgen,
        enablePageMentions:
          params.enablePageMentions !== undefined
            ? params.enablePageMentions
            : isPageMentionsFeatureApproved(),
        coexistenceMode: params.asset.coexistenceMode,
        apiVersion: spec.apiVersion,
      });
      try {
        attempts++;
        const retryRes = await fetch(spec.postUrl, {
          method: "POST",
          headers: { Authorization: `Bearer ${cleanToken}` },
        });
        await recordMetaResponseRateHeaders(retryRes.headers).catch(() => undefined);
        lastHttpStatus = retryRes.status;
        const retryJson = (await retryRes.json().catch(() => ({}))) as {
          success?: boolean;
          error?: { message?: string; code?: number; error_subcode?: number };
        };
        if (retryRes.ok && retryJson.success !== false) {
          postOk = true;
        } else {
          lastGraphErrorCode = retryJson.error?.code;
          lastGraphSubcode = retryJson.error?.error_subcode;
          lastErrorMsg = redactSensitiveDiagnosticText(
            retryJson.error?.message || `Webhook subscription returned HTTP ${retryRes.status}`,
          );
        }
      } catch (retryErr) {
        lastErrorMsg = redactSensitiveDiagnosticText(
          retryErr instanceof Error ? retryErr.message : "Could not reach Meta subscribed_apps endpoint",
        );
      }
    }
  }

  if (postOk && wabaRecoveredNow && effectiveWabaId) {
    await upsertTenantChannels(params.userId, (cur) => {
      if (!cur.whatsapp || cur.whatsapp.phoneNumberId?.trim() !== params.asset.assetId.trim()) {
        return cur;
      }
      return {
        ...cur,
        whatsapp: {
          ...cur.whatsapp,
          wabaId: effectiveWabaId,
          ...(cur.whatsapp.lastHealthCheck?.detail?.toLowerCase().includes("webhook")
            ? {
                lastHealthCheck: {
                  status: "healthy",
                  detail: `Cloud API verified (${cur.whatsapp.displayPhone || params.asset.assetId}) · WABA webhooks active`,
                  checkedAt: nowIso,
                },
              }
            : {}),
        },
      };
    }).catch(() => undefined);
  }

  if (!postOk) {
    const transient = isTransientMetaWebhookError({
      httpStatus: lastHttpStatus,
      graphErrorCode: lastGraphErrorCode,
      networkError: wasNetworkError,
    });
    const nextFailures = (existing?.consecutiveFailures ?? 0) + 1;
    const exhausted = nextFailures >= failureBudget;
    const nextRetryAt =
      transient && !exhausted
        ? new Date(now.getTime() + computeSubscriptionBackoffMs(nextFailures)).toISOString()
        : undefined;
    const guidance = classifySubscriptionReconnectGuidance({
      providerKey: spec.providerKey,
      status: "failed",
      httpStatus: lastHttpStatus,
      graphErrorCode: lastGraphErrorCode,
      missingScopes: spec.missingScopes,
      retryBudgetExhausted: exhausted,
      callbackConfigured,
    });
    const record = await setAssetSubscriptionHealth({
      userId: params.userId,
      assetId: spec.assetId,
      assetType: params.asset.assetType,
      providerKey: spec.providerKey,
      targetId: spec.targetId,
      appId: appId || undefined,
      endpointHost: spec.host,
      subscriptionScope: spec.scope,
      status: "failed",
      subscribedFields: existing?.actualFields ?? [],
      desiredFields: spec.desiredFields,
      actualFields: existing?.actualFields ?? [],
      missingFields: spec.desiredFields,
      extraFields: [],
      rejectedFields: spec.rejectedFields,
      drifted: true,
      requiredScopes: spec.requiredScopes,
      missingScopes: spec.missingScopes,
      healthy: false,
      lastError: lastErrorMsg,
      lastVerifiedAt: nowIso,
      consecutiveFailures: nextFailures,
      failureBudget,
      retryBudgetExhausted: exhausted,
      nextRetryAt,
      reconnectGuidance: guidance,
      lastProviderResponse: {
        ...(lastHttpStatus !== undefined ? { httpStatus: lastHttpStatus } : {}),
        success: false,
        appSubscribed: false,
        ...(lastGraphErrorCode !== undefined ? { errorCode: lastGraphErrorCode } : {}),
        ...(lastGraphSubcode !== undefined ? { errorSubcode: lastGraphSubcode } : {}),
        message: lastErrorMsg,
        checkedAt: nowIso,
      },
    });

    const isUnsupportedIgMetaNodeError =
      spec.providerKey === "instagram_via_meta" &&
      (lastGraphErrorCode === 3 ||
        lastGraphErrorCode === 100 ||
        /nonexisting field|subscribed_apps|unsupported post request|granular permission|does not have the capability/i.test(
          lastErrorMsg,
        ));

    if (!isUnsupportedIgMetaNodeError && (exhausted || !transient)) {
      const alertCode =
        lastGraphErrorCode === 190 || lastHttpStatus === 401
          ? "token_expired"
          : [10, 200, 294].includes(lastGraphErrorCode ?? -1) || lastHttpStatus === 403
            ? "permission_denied"
            : "retry_budget_exhausted";
      await recordMetaWebhookOperationalAlert({
        userId: params.userId,
        assetId: spec.assetId,
        assetType: params.asset.assetType,
        providerKey: spec.providerKey,
        severity: exhausted || alertCode === "token_expired" ? "critical" : "warning",
        code: alertCode,
        message: `${spec.label} (${spec.targetId}): ${lastErrorMsg}`,
      });
    }

    await recordWebhookEvent({
      provider: spec.providerKey === "whatsapp_waba" ? "whatsapp" : "meta",
      eventType: isUnsupportedIgMetaNodeError ? "subscription.degraded" : "subscription.failed",
      tenantUserId: params.userId,
      status: isUnsupportedIgMetaNodeError ? "skipped" : "failed",
      httpStatus: lastHttpStatus ?? 502,
      payloadSummary: redactSensitiveDiagnosticText(
        isUnsupportedIgMetaNodeError
          ? `${spec.providerKey}:${spec.targetId} uses linked Facebook Page webhooks (direct IG subscribed_apps not permitted)`
          : `${spec.providerKey}:${spec.targetId} subscribe failed (attempts=${attempts}, failures=${nextFailures}/${failureBudget})`,
      ),
      rawPayload: JSON.stringify({
        providerKey: spec.providerKey,
        targetId: spec.targetId,
        desiredFields: spec.desiredFields,
        errorCode: lastGraphErrorCode ?? null,
      }),
      errorMessage: lastErrorMsg,
    }).catch(() => undefined);

    return {
      ok: false,
      status: "failed",
      providerKey: spec.providerKey,
      targetId: spec.targetId,
      endpointUrl: spec.endpointUrl,
      subscribedFields: existing?.actualFields ?? [],
      desiredFields: spec.desiredFields,
      actualFields: existing?.actualFields ?? [],
      missingFields: spec.desiredFields,
      extraFields: [],
      rejectedFields: spec.rejectedFields,
      drifted: true,
      readbackSupported: Boolean(existing?.readbackSupported),
      otherAppsCount: existing?.otherAppsCount ?? 0,
      idempotentSkip: false,
      backoffSkipped: false,
      attempts,
      consecutiveFailures: nextFailures,
      retryBudgetExhausted: exhausted,
      nextRetryAt,
      reconnectGuidance: guidance,
      error: lastErrorMsg,
      record,
    };
  }

  // Post-POST readback verification (when supported & enabled)
  let readbackSupported = false;
  let actualFields = [...spec.desiredFields];
  let missingFields: string[] = [];
  let extraFields: string[] = [];
  let otherAppsCount = existing?.otherAppsCount ?? 0;
  let drifted = false;
  let appSubscribed = true;

  if (!params.skipPostReadback && spec.supportsReadback) {
    const rb = await readMetaAssetSubscription({ spec, token: cleanToken, appId });
    if (rb.ok && rb.parsed.readbackSupported) {
      readbackSupported = true;
      appSubscribed = rb.parsed.appSubscribed;
      otherAppsCount = rb.parsed.otherApps.length;
      const drift = computeSubscriptionDrift({
        desiredFields: spec.desiredFields,
        actualFields: rb.parsed.actualFields,
        appSubscribed: rb.parsed.appSubscribed,
        readbackSupported: true,
        supportsFieldMutation: spec.supportsFieldMutation,
      });
      actualFields =
        rb.parsed.actualFields.length > 0
          ? rb.parsed.actualFields
          : rb.parsed.appSubscribed && !spec.supportsFieldMutation
            ? [...spec.desiredFields]
            : [];
      missingFields = drift.missingFields;
      extraFields = drift.extraFields;
      drifted = drift.drifted;
    }
  }

  const finalStatus: MetaWebhookSubscriptionStatus = !appSubscribed
    ? "failed"
    : drifted
      ? "degraded"
      : "subscribed";
  const isHealthy = finalStatus === "subscribed";
  const driftError =
    finalStatus === "failed"
      ? "POST /subscribed_apps succeeded, but readback confirmed this app is not listed as subscribed."
      : finalStatus === "degraded"
        ? `Subscribed with missing webhook field(s): ${missingFields.join(", ")}.`
        : undefined;
  const guidance = classifySubscriptionReconnectGuidance({
    providerKey: spec.providerKey,
    status: finalStatus,
    missingFields,
    missingScopes: spec.missingScopes,
    callbackConfigured,
  });

  const record = await setAssetSubscriptionHealth({
    userId: params.userId,
    assetId: spec.assetId,
    assetType: params.asset.assetType,
    providerKey: spec.providerKey,
    targetId: spec.targetId,
    appId: appId || undefined,
    endpointHost: spec.host,
    subscriptionScope: spec.scope,
    status: finalStatus,
    subscribedFields: actualFields,
    desiredFields: spec.desiredFields,
    actualFields,
    missingFields,
    extraFields,
    rejectedFields: spec.rejectedFields,
    otherAppsCount,
    drifted,
    readbackSupported,
    requiredScopes: spec.requiredScopes,
    missingScopes: spec.missingScopes,
    healthy: isHealthy,
    ...(driftError ? { lastError: driftError } : {}),
    lastVerifiedAt: nowIso,
    consecutiveFailures: isHealthy ? 0 : (existing?.consecutiveFailures ?? 0) + 1,
    failureBudget,
    retryBudgetExhausted: false,
    ...(guidance ? { reconnectGuidance: guidance } : {}),
    lastProviderResponse: {
      ...(lastHttpStatus !== undefined ? { httpStatus: lastHttpStatus } : {}),
      success: isHealthy,
      appSubscribed,
      ...(driftError ? { message: driftError } : {}),
      checkedAt: nowIso,
    },
  });

  if (finalStatus === "degraded") {
    await recordMetaWebhookOperationalAlert({
      userId: params.userId,
      assetId: spec.assetId,
      assetType: params.asset.assetType,
      providerKey: spec.providerKey,
      severity: "warning",
      code: "drift_detected",
      message: `${spec.label} (${spec.targetId}): ${driftError}`,
    });
  }

  await recordWebhookEvent({
    provider: spec.providerKey === "whatsapp_waba" ? "whatsapp" : "meta",
    eventType: isHealthy ? "subscription.verified" : "subscription.degraded",
    tenantUserId: params.userId,
    status: isHealthy ? "ok" : "skipped",
    httpStatus: lastHttpStatus ?? 200,
    payloadSummary: `${spec.providerKey}:${spec.targetId} status=${finalStatus} fields=${actualFields.join(",")}`,
    rawPayload: JSON.stringify({
      providerKey: spec.providerKey,
      targetId: spec.targetId,
      desiredFields: spec.desiredFields,
      actualFields,
      missingFields,
      otherAppsCount,
    }),
  }).catch(() => undefined);

  return {
    ok: isHealthy,
    status: finalStatus,
    providerKey: spec.providerKey,
    targetId: spec.targetId,
    endpointUrl: spec.endpointUrl,
    subscribedFields: actualFields,
    desiredFields: spec.desiredFields,
    actualFields,
    missingFields,
    extraFields,
    rejectedFields: spec.rejectedFields,
    drifted,
    readbackSupported,
    otherAppsCount,
    idempotentSkip: false,
    backoffSkipped: false,
    attempts,
    consecutiveFailures: record.consecutiveFailures ?? 0,
    retryBudgetExhausted: false,
    ...(guidance ? { reconnectGuidance: guidance } : {}),
    ...(driftError ? { error: driftError } : {}),
    record,
  };
}

/**
 * Subscribe and verify an asset's Meta webhook subscription with concurrent deduplication.
 */
export function ensureMetaAssetWebhookSubscription(
  params: Parameters<typeof executeEnsureSubscription>[0],
): Promise<MetaWebhookSubscribeResult> {
  if (params.asset.assetType === "ad_account" || params.asset.assetType === "business_portfolio") {
    return executeEnsureSubscription(params);
  }
  const targetId =
    params.asset.assetType === "whatsapp_waba" || params.asset.assetType === "whatsapp_phone"
      ? (params.asset.wabaId || params.asset.parentBusinessId || params.asset.assetId).trim()
      : params.asset.assetId.trim();
  const modeTag = params.readbackOnly ? "rb" : params.force ? "force" : "sub";
  const dedupeKey = `${params.userId}:${params.asset.assetType}:${params.asset.provider}:${targetId}:${modeTag}`;
  const active = inFlightSubscriptions.get(dedupeKey);
  if (active) return active;

  const promise = executeEnsureSubscription(params).finally(() => {
    if (inFlightSubscriptions.get(dedupeKey) === promise) {
      inFlightSubscriptions.delete(dedupeKey);
    }
  });
  inFlightSubscriptions.set(dedupeKey, promise);
  return promise;
}

/**
 * Reconcile all connected/selected Meta assets for a tenant (combining meta-platform registry
 * AND active storefront-store channels so no connected account is skipped).
 */
export async function reconcileTenantMetaWebhookSubscriptions(params: {
  userId: string;
  assetIds?: readonly string[] | undefined;
  force?: boolean | undefined;
  readbackOnly?: boolean | undefined;
  maxTransientRetries?: number | undefined;
  retryDelayMs?: number | undefined;
  failureBudget?: number | undefined;
}): Promise<{
  results: Record<string, MetaWebhookSubscribeResult>;
  overview: Awaited<ReturnType<typeof getTenantMetaConnectionsOverview>>;
}> {
  const overview = await getTenantMetaConnectionsOverview(params.userId);
  const channels = await getTenantChannels(params.userId);
  const filterSet =
    params.assetIds && params.assetIds.length > 0
      ? new Set(params.assetIds.map((s) => s.trim()).filter(Boolean))
      : null;

  const candidates = new Map<
    string,
    {
      asset: Parameters<typeof executeEnsureSubscription>[0]["asset"];
      token: string;
    }
  >();

  for (const a of overview.assets.filter((x) => x.selected || x.state !== "disconnected")) {
    if (a.assetType === "ad_account" || a.assetType === "business_portfolio") continue;
    const vaultTok = await getMetaVaultToken({ userId: params.userId, assetId: a.assetId });
    const fallbackTok =
      a.assetType === "facebook_page"
        ? channels?.facebook?.accessToken
        : a.assetType === "instagram_account"
          ? channels?.instagram?.accessToken
          : a.assetType === "whatsapp_waba" || a.assetType === "whatsapp_phone"
            ? channels?.whatsapp?.accessToken
            : undefined;
    const recoveredWabaId =
      a.assetType === "whatsapp_waba" || a.assetType === "whatsapp_phone"
        ? a.wabaId ||
          (channels?.whatsapp?.phoneNumberId?.trim() === a.assetId.trim()
            ? channels.whatsapp.wabaId
            : undefined)
        : a.wabaId;
    candidates.set(a.assetId, {
      asset: recoveredWabaId && !a.wabaId ? { ...a, wabaId: recoveredWabaId } : a,
      token: vaultTok || fallbackTok || "",
    });
  }

  // Also include directly connected channels missing from meta-platform asset registry
  if (channels?.facebook?.connected && channels.facebook.pageId) {
    const pid = channels.facebook.pageId.trim();
    if (!candidates.has(pid)) {
      candidates.set(pid, {
        asset: {
          assetId: pid,
          assetType: "facebook_page",
          provider: "facebook_business",
          grantedScopes: channels.facebook.capabilitiesSnapshot?.grantedScopes ?? [],
          appId: channels.facebook.appId,
          apiVersion: META_GRAPH_API_VERSION,
        },
        token: channels.facebook.accessToken || "",
      });
    }
  }
  if (channels?.instagram?.connected && channels.instagram.accountId) {
    const igId = channels.instagram.accountId.trim();
    if (!candidates.has(igId)) {
      candidates.set(igId, {
        asset: {
          assetId: igId,
          assetType: "instagram_account",
          provider:
            channels.instagram.authProvider === "instagram_login"
              ? "instagram_direct"
              : "instagram_via_meta",
          grantedScopes:
            channels.instagram.grantedScopes ??
            channels.instagram.capabilitiesSnapshot?.grantedScopes ??
            [],
          appId: channels.instagram.appId,
          apiVersion: META_GRAPH_API_VERSION,
        },
        token: channels.instagram.accessToken || "",
      });
    }
  }
  if (channels?.whatsapp?.connected && channels.whatsapp.phoneNumberId) {
    const phoneId = channels.whatsapp.phoneNumberId.trim();
    if (!candidates.has(phoneId)) {
      candidates.set(phoneId, {
        asset: {
          assetId: phoneId,
          assetType: "whatsapp_waba",
          provider: "whatsapp_embedded",
          wabaId: channels.whatsapp.wabaId,
          parentBusinessId: channels.whatsapp.businessId,
          grantedScopes: channels.whatsapp.capabilitiesSnapshot?.grantedScopes ?? [],
          coexistenceMode: channels.whatsapp.coexistenceMode,
          appId: channels.whatsapp.appId,
          apiVersion: META_GRAPH_API_VERSION,
        },
        token: channels.whatsapp.accessToken || "",
      });
    }
  }

  const results: Record<string, MetaWebhookSubscribeResult> = {};
  for (const [assetId, entry] of candidates.entries()) {
    if (
      filterSet &&
      !filterSet.has(assetId) &&
      !(entry.asset.wabaId && filterSet.has(entry.asset.wabaId))
    ) {
      continue;
    }
    const res = await ensureMetaAssetWebhookSubscription({
      userId: params.userId,
      asset: entry.asset,
      token: entry.token,
      force: params.force,
      readbackOnly: params.readbackOnly,
      maxTransientRetries: params.maxTransientRetries ?? (params.force ? 1 : 0),
      retryDelayMs: params.retryDelayMs,
      failureBudget: params.failureBudget,
    });
    results[assetId] = res;
  }

  const nextOverview = await getTenantMetaConnectionsOverview(params.userId);
  return { results, overview: nextOverview };
}

/**
 * Safely remove ONLY Selliboo's own app subscription when a tenant disconnects a channel,
 * AND ONLY when no other authorized Selliboo tenant still depends on that Page, IG account,
 * or shared WABA. Unrelated third-party apps on the asset are never modified because Meta's
 * `DELETE /{asset-id}/subscribed_apps` scopes removal strictly to the calling app token.
 */
export async function safeUnsubscribeMetaAssetOnDisconnect(params: {
  userId: string;
  assetType: "facebook_page" | "instagram_account" | "whatsapp_waba";
  assetId: string;
  wabaId?: string | undefined;
  provider?: string | undefined;
  token?: string | undefined;
  appId?: string | undefined;
}): Promise<MetaWebhookUnsubscribeResult> {
  const spec = resolveWebhookSubscriptionSpec({
    assetType: params.assetType,
    provider: params.provider,
    assetId: params.assetId,
    wabaId: params.wabaId,
  });

  // Check cross-tenant dependencies across BOTH storefront-store and meta-platform store
  const dependentUserIds = new Set<string>(
    await findOtherTenantsDependingOnMetaAsset({
      assetType: params.assetType,
      assetId: spec.assetId,
      wabaId: params.wabaId,
      excludeUserId: params.userId,
    }),
  );

  if (params.assetType === "facebook_page") {
    const other = await findOtherTenantUsingFacebookPage(spec.assetId, params.userId);
    if (other) dependentUserIds.add(other.userId);
  } else if (params.assetType === "instagram_account") {
    const other = await findOtherTenantUsingInstagramAccount(spec.assetId, params.userId);
    if (other) dependentUserIds.add(other.userId);
  } else if (params.assetType === "whatsapp_waba") {
    const otherPhone = await findOtherTenantUsingWhatsAppPhone(spec.assetId, params.userId);
    if (otherPhone) dependentUserIds.add(otherPhone.userId);
    if (params.wabaId?.trim()) {
      const otherWaba = await findOtherTenantUsingWhatsAppWaba(params.wabaId, params.userId);
      if (otherWaba) dependentUserIds.add(otherWaba.userId);
    }
  }

  if (dependentUserIds.size > 0) {
    await markAssetSubscriptionUnsubscribed({
      userId: params.userId,
      assetId: spec.assetId,
      assetType: params.assetType,
      targetId: spec.targetId,
      providerKey: spec.providerKey,
      note: "Disconnected from this workspace. Remote app subscription was preserved because another authorized workspace depends on this asset.",
    });
    await disconnectTenantMetaAssets({
      userId: params.userId,
      assetId: spec.assetId,
      assetType: params.assetType,
    });
    return {
      ok: true,
      assetId: spec.assetId,
      targetId: spec.targetId,
      providerKey: spec.providerKey,
      unsubscribedRemotely: false,
      preservedForOtherTenant: true,
      dependentTenantsCount: dependentUserIds.size,
    };
  }

  const vaultTok = await getMetaVaultToken({ userId: params.userId, assetId: spec.assetId }).catch(
    () => null,
  );
  const cleanToken = (params.token || vaultTok || "").trim();

  let unsubscribedRemotely = false;
  let error: string | undefined;

  if (cleanToken && spec.supportsUnsubscribe) {
    try {
      const timeoutSignal =
        typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
          ? AbortSignal.timeout(4500)
          : undefined;
      const res = await fetch(spec.endpointUrl, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${cleanToken}` },
        ...(timeoutSignal ? { signal: timeoutSignal } : {}),
      });
      await recordMetaResponseRateHeaders(res.headers).catch(() => undefined);
      const json = (await res.json().catch(() => ({}))) as {
        success?: boolean;
        error?: { message?: string };
      };
      if (res.ok && json.success !== false) {
        unsubscribedRemotely = true;
      } else {
        error = redactSensitiveDiagnosticText(
          json.error?.message || `Remote unsubscribe returned HTTP ${res.status}`,
        );
      }
    } catch (err) {
      error = redactSensitiveDiagnosticText(
        err instanceof Error ? err.message : "Could not reach Meta to remove app subscription.",
      );
    }
  }

  await markAssetSubscriptionUnsubscribed({
    userId: params.userId,
    assetId: spec.assetId,
    assetType: params.assetType,
    targetId: spec.targetId,
    providerKey: spec.providerKey,
    note: unsubscribedRemotely
      ? "Selliboo app webhook subscription removed. Unrelated third-party apps were not affected."
      : error
        ? `Channel disconnected locally (${error}).`
        : "Channel disconnected locally.",
  });

  await disconnectTenantMetaAssets({
    userId: params.userId,
    assetId: spec.assetId,
    assetType: params.assetType,
  });

  await recordWebhookEvent({
    provider: spec.providerKey === "whatsapp_waba" ? "whatsapp" : "meta",
    eventType: "subscription.unsubscribed",
    tenantUserId: params.userId,
    status: unsubscribedRemotely ? "ok" : "skipped",
    httpStatus: 200,
    payloadSummary: `${spec.providerKey}:${spec.targetId} unsubscribedRemotely=${unsubscribedRemotely}`,
    rawPayload: JSON.stringify({
      providerKey: spec.providerKey,
      targetId: spec.targetId,
      unsubscribedRemotely,
      preservedForOtherTenant: false,
    }),
  }).catch(() => undefined);

  return {
    ok: true,
    assetId: spec.assetId,
    targetId: spec.targetId,
    providerKey: spec.providerKey,
    unsubscribedRemotely,
    preservedForOtherTenant: false,
    dependentTenantsCount: 0,
    ...(error ? { error } : {}),
  };
}

export interface WhatsAppWebhookDiagnostics {
  recommendedCallbackUrl: string;
  standaloneReady: boolean;
  appScopedReady: boolean;
  metaUnifiedReady: boolean;
  anyInboundReady: boolean;
  missingServerEnv: string[];
  recentTenantEvents: Array<{
    id: string;
    eventType: string;
    status: "ok" | "skipped" | "failed";
    httpStatus: number;
    createdAt: string;
    summary: string;
  }>;
  recentGlobalRejects: {
    missingSecretCount: number;
    signatureErrorCount: number;
    invalidSchemaCount: number;
    lastRejectedAt?: string | undefined;
  };
}

/**
 * Build full P04 webhook health report for Settings > Channels > Webhook Health drawer.
 */
export async function buildTenantMetaWebhookHealthReport(params: {
  userId: string;
  baseOrigin: string;
}): Promise<{
  callbacks: ReturnType<typeof buildWebhookCallbackRegistry>;
  subscriptions: Array<
    MetaSubscriptionRecord & {
      readiness: ConnectionWebhookReadinessReport;
      assetName?: string | undefined;
    }
  >;
  alerts: Awaited<ReturnType<typeof getTenantMetaConnectionsOverview>>["webhookAlerts"];
  whatsappDiagnostics: WhatsAppWebhookDiagnostics;
  checkedAt: string;
}> {
  const overview = await getTenantMetaConnectionsOverview(params.userId);
  const channels = await getTenantChannels(params.userId);
  const callbacks = buildWebhookCallbackRegistry(params.baseOrigin);
  const callbackMap = new Map(callbacks.map((c) => [c.providerKey, c]));
  const assetNameMap = new Map(overview.assets.map((a) => [a.assetId, a.name]));

  const cleanOrigin = params.baseOrigin.replace(/\/+$/, "");
  const waAppId =
    channels?.whatsapp?.appId?.trim() ||
    process.env["META_APP_ID"]?.trim() ||
    process.env["WHATSAPP_APP_ID"]?.trim() ||
    "";
  const waCb = callbackMap.get("whatsapp_waba");
  const metaCb = callbackMap.get("facebook_page");
  const appScopedVerifyConfigured = Boolean(
    (waAppId && process.env[`WHATSAPP_VERIFY_TOKEN_${waAppId}`]?.trim()) ||
      (waAppId &&
        process.env["WHATSAPP_APP_ID"]?.trim() === waAppId &&
        process.env["WHATSAPP_VERIFY_TOKEN"]?.trim()) ||
      (waAppId && process.env[`META_VERIFY_TOKEN_${waAppId}`]?.trim()) ||
      (waAppId &&
        process.env["META_APP_ID"]?.trim() === waAppId &&
        process.env["META_VERIFY_TOKEN"]?.trim()) ||
      process.env["WHATSAPP_VERIFY_TOKEN"]?.trim(),
  );
  const appScopedSecretConfigured = Boolean(
    (waAppId && process.env[`WHATSAPP_APP_SECRET_${waAppId}`]?.trim()) ||
      (waAppId &&
        process.env["WHATSAPP_APP_ID"]?.trim() === waAppId &&
        process.env["WHATSAPP_APP_SECRET"]?.trim()) ||
      (waAppId && process.env[`META_APP_SECRET_${waAppId}`]?.trim()) ||
      (waAppId &&
        process.env["META_APP_ID"]?.trim() === waAppId &&
        process.env["META_APP_SECRET"]?.trim()),
  );
  const standaloneReady = Boolean(waCb?.ready);
  const appScopedReady = Boolean(waAppId && appScopedVerifyConfigured && appScopedSecretConfigured);
  const metaUnifiedReady = Boolean(metaCb?.ready);
  const anyInboundReady = standaloneReady || appScopedReady || metaUnifiedReady;

  const isOAuthWa = channels?.whatsapp?.connectionMode === "oauth";
  const recommendedPath = isOAuthWa
    ? appScopedReady && waAppId
      ? `/api/webhooks/whatsapp/app/${waAppId}`
      : metaUnifiedReady
        ? "/api/webhooks/meta"
        : standaloneReady
          ? "/api/webhooks/whatsapp"
          : waAppId
            ? `/api/webhooks/whatsapp/app/${waAppId}`
            : "/api/webhooks/meta"
    : standaloneReady
      ? "/api/webhooks/whatsapp"
      : metaUnifiedReady
        ? "/api/webhooks/meta"
        : waAppId
          ? `/api/webhooks/whatsapp/app/${waAppId}`
          : "/api/webhooks/whatsapp";

  const missingServerEnv: string[] = [];
  if (!anyInboundReady) {
    const hasAnyVerify = Boolean(
      process.env["WHATSAPP_VERIFY_TOKEN"]?.trim() ||
        process.env["META_VERIFY_TOKEN"]?.trim() ||
        (waAppId && process.env[`META_VERIFY_TOKEN_${waAppId}`]?.trim()) ||
        (waAppId && process.env[`WHATSAPP_VERIFY_TOKEN_${waAppId}`]?.trim()),
    );
    const hasAnySecret = Boolean(
      process.env["WHATSAPP_APP_SECRET"]?.trim() ||
        process.env["META_APP_SECRET"]?.trim() ||
        (waAppId && process.env[`META_APP_SECRET_${waAppId}`]?.trim()) ||
        (waAppId && process.env[`WHATSAPP_APP_SECRET_${waAppId}`]?.trim()),
    );
    if (!hasAnyVerify) {
      missingServerEnv.push(
        isOAuthWa ? "META_VERIFY_TOKEN (or WHATSAPP_VERIFY_TOKEN)" : "WHATSAPP_VERIFY_TOKEN",
      );
    }
    if (!hasAnySecret) {
      missingServerEnv.push(
        isOAuthWa ? "META_APP_SECRET (or WHATSAPP_APP_SECRET)" : "WHATSAPP_APP_SECRET",
      );
    }
    if (isOAuthWa && !process.env["META_APP_ID"]?.trim() && !waAppId) {
      missingServerEnv.push("META_APP_ID");
    }
  }

  const recentEvents = await listWebhookEvents(80).catch(() => []);
  const cutoffMs = Date.now() - 24 * 60 * 60 * 1000;
  const recentTenantEvents = recentEvents
    .filter((e) => e.tenantUserId === params.userId && e.provider === "whatsapp")
    .slice(0, 5)
    .map((e) => ({
      id: e.id,
      eventType: e.eventType,
      status: e.status,
      httpStatus: e.httpStatus,
      createdAt: e.createdAt,
      summary: redactSensitiveDiagnosticText(e.payloadSummary || e.eventType),
    }));

  let missingSecretCount = 0;
  let signatureErrorCount = 0;
  let invalidSchemaCount = 0;
  let lastRejectedAt: string | undefined;
  for (const e of recentEvents) {
    if (e.provider !== "whatsapp" || e.status !== "failed") continue;
    const t = Date.parse(e.createdAt);
    if (Number.isFinite(t) && t < cutoffMs) continue;
    if (e.eventType === "missing_secret") missingSecretCount++;
    else if (e.eventType === "signature_error") signatureErrorCount++;
    else if (e.eventType === "invalid_schema" || e.eventType === "parse_error") invalidSchemaCount++;
    else continue;
    if (!lastRejectedAt || e.createdAt > lastRejectedAt) {
      lastRejectedAt = e.createdAt;
    }
  }

  const whatsappDiagnostics: WhatsAppWebhookDiagnostics = {
    recommendedCallbackUrl: `${cleanOrigin}${recommendedPath}`,
    standaloneReady,
    appScopedReady,
    metaUnifiedReady,
    anyInboundReady,
    missingServerEnv,
    recentTenantEvents,
    recentGlobalRejects: {
      missingSecretCount,
      signatureErrorCount,
      invalidSchemaCount,
      ...(lastRejectedAt ? { lastRejectedAt } : {}),
    },
  };

  const enriched = overview.subscriptions.map((sub) => {
    const providerKey: MetaWebhookProviderKey =
      sub.providerKey ??
      (sub.assetType === "facebook_page"
        ? "facebook_page"
        : sub.assetType === "whatsapp_waba"
          ? "whatsapp_waba"
          : channels?.instagram?.authProvider === "instagram_login"
            ? "instagram_direct"
            : "instagram_via_meta");
    const cb = callbackMap.get(providerKey);
    const callbackConfigured =
      providerKey === "whatsapp_waba"
        ? Boolean(cb?.ready || (isOAuthWa && (appScopedReady || metaUnifiedReady)))
        : Boolean(cb?.ready);
    const tokenValid =
      sub.assetType === "facebook_page"
        ? Boolean(channels?.facebook?.connected && channels.facebook.accessToken)
        : sub.assetType === "instagram_account"
          ? Boolean(channels?.instagram?.connected && channels.instagram.accessToken)
          : sub.assetType === "whatsapp_waba"
            ? Boolean(channels?.whatsapp?.connected && channels.whatsapp.accessToken)
            : true;
    const status: MetaWebhookSubscriptionStatus =
      sub.status ?? (sub.healthy ? (sub.drifted ? "degraded" : "subscribed") : "failed");
    const readiness = evaluateConnectionWebhookReadiness({
      callbackConfigured,
      status,
      drifted: sub.drifted,
      missingFields: sub.missingFields,
      missingScopes: sub.missingScopes,
      tokenValid,
      lastEventAt: sub.lastEventAt ?? sub.lastWebhookAt,
    });
    return {
      ...sub,
      providerKey,
      status,
      assetName: assetNameMap.get(sub.assetId),
      readiness,
    };
  });

  return {
    callbacks,
    subscriptions: enriched,
    alerts: overview.webhookAlerts,
    whatsappDiagnostics,
    checkedAt: new Date().toISOString(),
  };
}
