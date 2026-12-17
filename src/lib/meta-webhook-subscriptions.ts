/**
 * Typed Meta Webhook Subscription Registry, Drift Evaluation, Backoff & Readiness (P04).
 *
 * Pure, framework-agnostic definitions shared between backend lifecycle services,
 * Settings UI health drawers, and unit/integration tests.
 * Never embeds credentials or raw tokens.
 */

import { META_GRAPH_API_VERSION } from "./meta-permissions";

export type MetaWebhookSubscriptionStatus =
  "pending" | "subscribed" | "degraded" | "failed" | "unsubscribed";

export type MetaWebhookProviderKey =
  "facebook_page" | "instagram_via_meta" | "instagram_direct" | "whatsapp_waba";

export type MetaWebhookSubscriptionScope = "asset" | "waba" | "app_and_asset";

export type MetaConnectionReadinessStatus =
  "ready" | "awaiting_events" | "degraded" | "failed" | "pending";

export interface MetaWebhookProviderDefinition {
  readonly providerKey: MetaWebhookProviderKey;
  readonly label: string;
  readonly host: "https://graph.facebook.com" | "https://graph.instagram.com";
  readonly apiVersion: string;
  readonly scope: MetaWebhookSubscriptionScope;
  readonly callbackPath: string;
  readonly tenantCallbackPathTemplate: string;
  readonly verifyTokenEnvVars: readonly string[];
  readonly appSecretEnvVars: readonly string[];
  readonly supportedFields: readonly string[];
  readonly defaultCoreFields: readonly string[];
  readonly requiredBaseScopes: readonly string[];
  readonly fieldScopeRequirements: Readonly<Record<string, readonly string[]>>;
  readonly supportsFieldMutation: boolean;
  readonly supportsReadback: boolean;
  readonly supportsUnsubscribe: boolean;
  readonly transport: "json_body" | "query_param" | "waba_app_only";
}

export const DEFAULT_TRANSIENT_FAILURE_BUDGET = 5;
export const BASE_RETRY_BACKOFF_MS = 30_000;
export const MAX_RETRY_BACKOFF_MS = 30 * 60 * 1000;

export const META_WEBHOOK_PROVIDER_REGISTRY: Readonly<
  Record<MetaWebhookProviderKey, MetaWebhookProviderDefinition>
> = {
  facebook_page: {
    providerKey: "facebook_page",
    label: "Facebook Page (Messenger & Feed)",
    host: "https://graph.facebook.com",
    apiVersion: META_GRAPH_API_VERSION,
    scope: "app_and_asset",
    callbackPath: "/api/webhooks/meta",
    tenantCallbackPathTemplate: "/api/webhooks/meta/:slug",
    verifyTokenEnvVars: ["META_VERIFY_TOKEN", "WHATSAPP_VERIFY_TOKEN"],
    appSecretEnvVars: ["META_APP_SECRET"],
    supportedFields: [
      "messages",
      "messaging_postbacks",
      "messaging_optins",
      "messaging_handovers",
      "message_deliveries",
      "message_reads",
      "message_echoes",
      "message_template_status_update",
      "feed",
      "leadgen",
      "mention",
    ],
    defaultCoreFields: ["messages", "messaging_postbacks", "feed"],
    requiredBaseScopes: ["pages_manage_metadata"],
    fieldScopeRequirements: {
      messages: ["pages_messaging"],
      messaging_postbacks: ["pages_messaging"],
      messaging_optins: ["pages_messaging"],
      messaging_handovers: ["pages_messaging"],
      message_deliveries: ["pages_messaging"],
      message_reads: ["pages_messaging"],
      message_echoes: ["pages_messaging"],
      message_template_status_update: ["pages_utility_messaging", "pages_manage_metadata"],
      feed: ["pages_read_engagement"],
      leadgen: ["leads_retrieval"],
      mention: ["pages_manage_engagement"],
    },
    supportsFieldMutation: true,
    supportsReadback: true,
    supportsUnsubscribe: true,
    transport: "json_body",
  },
  instagram_via_meta: {
    providerKey: "instagram_via_meta",
    label: "Instagram (via Facebook Login)",
    host: "https://graph.facebook.com",
    apiVersion: META_GRAPH_API_VERSION,
    scope: "app_and_asset",
    callbackPath: "/api/webhooks/meta",
    tenantCallbackPathTemplate: "/api/webhooks/meta/:slug",
    verifyTokenEnvVars: ["META_VERIFY_TOKEN", "WHATSAPP_VERIFY_TOKEN"],
    appSecretEnvVars: ["META_APP_SECRET"],
    supportedFields: [
      "messages",
      "comments",
      "messaging_postbacks",
      "mentions",
      "story_insights",
      "live_comments",
      "message_reactions",
    ],
    defaultCoreFields: ["messages", "comments"],
    requiredBaseScopes: ["instagram_basic"],
    fieldScopeRequirements: {
      messages: ["instagram_manage_messages"],
      messaging_postbacks: ["instagram_manage_messages"],
      message_reactions: ["instagram_manage_messages"],
      comments: ["instagram_manage_comments"],
      live_comments: ["instagram_manage_comments"],
      mentions: ["instagram_manage_comments"],
      story_insights: ["instagram_manage_insights"],
    },
    supportsFieldMutation: true,
    supportsReadback: true,
    supportsUnsubscribe: true,
    transport: "query_param",
  },
  instagram_direct: {
    providerKey: "instagram_direct",
    label: "Instagram (Direct Instagram Login)",
    host: "https://graph.instagram.com",
    apiVersion: META_GRAPH_API_VERSION,
    scope: "app_and_asset",
    callbackPath: "/api/webhooks/instagram",
    tenantCallbackPathTemplate: "/api/webhooks/instagram/:slug",
    verifyTokenEnvVars: ["INSTAGRAM_VERIFY_TOKEN", "META_VERIFY_TOKEN"],
    appSecretEnvVars: ["INSTAGRAM_APP_SECRET"],
    supportedFields: [
      "messages",
      "comments",
      "messaging_postbacks",
      "mentions",
      "message_reactions",
      "live_comments",
    ],
    defaultCoreFields: ["messages", "comments"],
    requiredBaseScopes: ["instagram_business_basic"],
    fieldScopeRequirements: {
      messages: ["instagram_business_manage_messages"],
      messaging_postbacks: ["instagram_business_manage_messages"],
      message_reactions: ["instagram_business_manage_messages"],
      comments: ["instagram_business_manage_comments"],
      live_comments: ["instagram_business_manage_comments"],
      mentions: ["instagram_business_manage_comments"],
    },
    supportsFieldMutation: true,
    supportsReadback: true,
    supportsUnsubscribe: true,
    transport: "query_param",
  },
  whatsapp_waba: {
    providerKey: "whatsapp_waba",
    label: "WhatsApp Business Account (Cloud API)",
    host: "https://graph.facebook.com",
    apiVersion: META_GRAPH_API_VERSION,
    scope: "waba",
    callbackPath: "/api/webhooks/whatsapp",
    tenantCallbackPathTemplate: "/api/webhooks/whatsapp/:slug",
    verifyTokenEnvVars: ["WHATSAPP_VERIFY_TOKEN"],
    appSecretEnvVars: ["WHATSAPP_APP_SECRET"],
    supportedFields: [
      "messages",
      "message_template_status_update",
      "message_template_quality_update",
      "phone_number_name_update",
      "phone_number_quality_update",
      "account_update",
      "account_alerts",
      "smb_message_echoes",
      "smb_app_state_sync",
      "history",
    ],
    defaultCoreFields: [
      "messages",
      "message_template_status_update",
      "phone_number_quality_update",
    ],
    requiredBaseScopes: ["whatsapp_business_management"],
    fieldScopeRequirements: {
      messages: ["whatsapp_business_messaging"],
      message_template_status_update: ["whatsapp_business_management"],
      message_template_quality_update: ["whatsapp_business_management"],
      phone_number_name_update: ["whatsapp_business_management"],
      phone_number_quality_update: ["whatsapp_business_management"],
      account_update: ["whatsapp_business_management"],
      account_alerts: ["whatsapp_business_management"],
      smb_message_echoes: ["whatsapp_business_messaging"],
      smb_app_state_sync: ["whatsapp_business_management"],
      history: ["whatsapp_business_management"],
    },
    supportsFieldMutation: false,
    supportsReadback: true,
    supportsUnsubscribe: true,
    transport: "waba_app_only",
  },
};

export interface ResolvedWebhookSubscriptionSpec {
  providerKey: MetaWebhookProviderKey;
  label: string;
  host: "https://graph.facebook.com" | "https://graph.instagram.com";
  apiVersion: string;
  scope: MetaWebhookSubscriptionScope;
  assetId: string;
  targetId: string;
  endpointUrl: string;
  postUrl: string;
  transport: "json_body" | "query_param" | "waba_app_only";
  desiredFields: string[];
  rejectedFields: Array<{ field: string; reason: string }>;
  requiredScopes: string[];
  missingScopes: string[];
  supportsFieldMutation: boolean;
  supportsReadback: boolean;
  supportsUnsubscribe: boolean;
  callbackPath: string;
}

export function resolveWebhookProviderKey(params: {
  assetType: "facebook_page" | "instagram_account" | "whatsapp_waba";
  provider?: string | undefined;
}): MetaWebhookProviderKey {
  if (params.assetType === "facebook_page") return "facebook_page";
  if (params.assetType === "whatsapp_waba") return "whatsapp_waba";
  return params.provider === "instagram_direct" || params.provider === "instagram_login"
    ? "instagram_direct"
    : "instagram_via_meta";
}

/**
 * Deterministically resolve host, target ID, allowlisted fields, rejected unsupported fields,
 * and missing token scopes for an asset webhook subscription.
 *
 * Strictly filters out any unsupported event field so invalid events are never sent to Meta.
 */
export function resolveWebhookSubscriptionSpec(params: {
  assetType: "facebook_page" | "instagram_account" | "whatsapp_waba";
  provider?: string | undefined;
  assetId: string;
  wabaId?: string | undefined;
  parentBusinessId?: string | undefined;
  requestedFields?: readonly string[] | undefined;
  grantedScopes?: readonly string[] | undefined;
  enableLeadgen?: boolean | undefined;
  enablePageMentions?: boolean | undefined;
  coexistenceMode?: boolean | undefined;
  apiVersion?: string | undefined;
}): ResolvedWebhookSubscriptionSpec {
  const providerKey = resolveWebhookProviderKey({
    assetType: params.assetType,
    provider: params.provider,
  });
  const def = META_WEBHOOK_PROVIDER_REGISTRY[providerKey];
  const apiVersion = (params.apiVersion || def.apiVersion).trim() || META_GRAPH_API_VERSION;
  const assetId = params.assetId.trim();
  const targetId =
    providerKey === "whatsapp_waba"
      ? (params.wabaId || params.parentBusinessId || assetId).trim()
      : assetId;

  const grantedSet = new Set(
    (params.grantedScopes ?? []).map((s) => s.trim().toLowerCase()).filter(Boolean),
  );
  const hasKnownGrants = grantedSet.size > 0;
  const supportedSet = new Set(def.supportedFields);
  const rejectedFields: Array<{ field: string; reason: string }> = [];
  const desiredSet = new Set<string>();

  let candidates: string[];
  if (params.requestedFields && params.requestedFields.length > 0) {
    candidates = params.requestedFields.map((f) => f.trim().toLowerCase()).filter(Boolean);
  } else if (providerKey === "facebook_page") {
    candidates = [];
    if (!hasKnownGrants || grantedSet.has("pages_messaging")) {
      candidates.push("messages", "messaging_postbacks");
    }
    if (grantedSet.has("pages_utility_messaging")) {
      candidates.push(
        "message_deliveries",
        "message_reads",
        "messaging_optins",
        "message_template_status_update",
      );
    }
    if (
      !hasKnownGrants ||
      grantedSet.has("pages_read_engagement") ||
      grantedSet.has("pages_read_user_content") ||
      grantedSet.has("pages_manage_engagement")
    ) {
      candidates.push("feed");
    }
    if (candidates.length === 0) {
      candidates.push(...def.defaultCoreFields);
    }
    if (params.enableLeadgen && (!hasKnownGrants || grantedSet.has("leads_retrieval"))) {
      candidates.push("leadgen");
    }
    if (
      params.enablePageMentions &&
      (!hasKnownGrants || grantedSet.has("pages_manage_engagement"))
    ) {
      candidates.push("mention");
    }
  } else if (providerKey === "instagram_via_meta") {
    candidates = [];
    if (!hasKnownGrants || grantedSet.has("instagram_manage_messages")) {
      candidates.push("messages");
    }
    if (!hasKnownGrants || grantedSet.has("instagram_manage_comments")) {
      candidates.push("comments");
    }
    if (candidates.length === 0) {
      candidates.push(...def.defaultCoreFields);
    }
  } else if (providerKey === "instagram_direct") {
    candidates = [];
    if (!hasKnownGrants || grantedSet.has("instagram_business_manage_messages")) {
      candidates.push("messages");
    }
    if (!hasKnownGrants || grantedSet.has("instagram_business_manage_comments")) {
      candidates.push("comments");
    }
    if (candidates.length === 0) {
      candidates.push(...def.defaultCoreFields);
    }
  } else {
    candidates = [...def.defaultCoreFields];
    if (params.coexistenceMode) {
      candidates.push("smb_message_echoes", "smb_app_state_sync", "history");
    }
  }

  for (const field of candidates) {
    if (!supportedSet.has(field)) {
      rejectedFields.push({
        field,
        reason: `Field "${field}" is not supported for ${def.label}.`,
      });
      continue;
    }
    if (providerKey === "facebook_page" && field === "mention" && !params.enablePageMentions) {
      rejectedFields.push({
        field,
        reason: `Page Mentions feature is not approved/enabled (META_FEATURE_PAGE_MENTIONS_APPROVED).`,
      });
      continue;
    }
    if (
      providerKey === "facebook_page" &&
      field === "leadgen" &&
      hasKnownGrants &&
      !grantedSet.has("leads_retrieval")
    ) {
      rejectedFields.push({
        field,
        reason: `Field "leadgen" requires granted "leads_retrieval" permission.`,
      });
      continue;
    }
    desiredSet.add(field);
  }

  const desiredFields = Array.from(desiredSet);
  const requiredScopeSet = new Set<string>(def.requiredBaseScopes);
  for (const f of desiredFields) {
    const reqs = def.fieldScopeRequirements[f];
    if (reqs) {
      for (const r of reqs) requiredScopeSet.add(r);
    }
  }
  const requiredScopes = Array.from(requiredScopeSet);
  const missingScopes = hasKnownGrants ? requiredScopes.filter((s) => !grantedSet.has(s)) : [];

  const endpointUrl = `${def.host}/${apiVersion}/${encodeURIComponent(targetId)}/subscribed_apps`;
  const postUrl =
    def.transport === "query_param" && desiredFields.length > 0
      ? `${endpointUrl}?subscribed_fields=${encodeURIComponent(desiredFields.join(","))}`
      : endpointUrl;

  return {
    providerKey,
    label: def.label,
    host: def.host,
    apiVersion,
    scope: def.scope,
    assetId,
    targetId,
    endpointUrl,
    postUrl,
    transport: def.transport,
    desiredFields,
    rejectedFields,
    requiredScopes,
    missingScopes,
    supportsFieldMutation: def.supportsFieldMutation,
    supportsReadback: def.supportsReadback,
    supportsUnsubscribe: def.supportsUnsubscribe,
    callbackPath: def.callbackPath,
  };
}

export interface SubscribedAppsReadbackResult {
  readbackSupported: boolean;
  appSubscribed: boolean;
  actualFields: string[];
  otherApps: Array<{ id: string; name?: string | undefined }>;
  rawEntryCount: number;
}

/**
 * Parse Meta Graph `GET /{asset-id}/subscribed_apps` responses across Pages, IG, and WABAs.
 * Distinguishes THIS app (`appId`) from unrelated third-party app subscriptions so we never
 * confuse or overwrite unrelated apps.
 */
export function parseSubscribedAppsReadback(
  rawJson: unknown,
  appId?: string | undefined,
): SubscribedAppsReadbackResult {
  if (!rawJson || typeof rawJson !== "object") {
    return {
      readbackSupported: false,
      appSubscribed: false,
      actualFields: [],
      otherApps: [],
      rawEntryCount: 0,
    };
  }
  const obj = rawJson as { data?: unknown };
  if (!Array.isArray(obj.data)) {
    return {
      readbackSupported: false,
      appSubscribed: false,
      actualFields: [],
      otherApps: [],
      rawEntryCount: 0,
    };
  }

  const normalizedAppId = (appId || "").trim();
  const entries = obj.data as Array<{
    id?: string | number;
    name?: string;
    subscribed_fields?: unknown;
    whatsapp_business_api_data?: {
      id?: string | number;
      name?: string;
      link?: string;
    };
  }>;

  let appSubscribed = false;
  const actualFieldSet = new Set<string>();
  const otherApps: Array<{ id: string; name?: string | undefined }> = [];

  for (const entry of entries) {
    if (!entry || typeof entry !== "object") continue;
    const entryId = String(entry.whatsapp_business_api_data?.id ?? entry.id ?? "").trim();
    const entryName = entry.whatsapp_business_api_data?.name ?? entry.name;
    const isThisApp = normalizedAppId
      ? entryId === normalizedAppId
      : entries.length === 1 && Boolean(entryId);

    if (isThisApp) {
      appSubscribed = true;
      if (Array.isArray(entry.subscribed_fields)) {
        for (const f of entry.subscribed_fields) {
          if (typeof f === "string" && f.trim()) {
            actualFieldSet.add(f.trim().toLowerCase());
          }
        }
      }
    } else if (entryId) {
      otherApps.push({
        id: entryId,
        ...(typeof entryName === "string" && entryName.trim() ? { name: entryName.trim() } : {}),
      });
    }
  }

  return {
    readbackSupported: true,
    appSubscribed,
    actualFields: Array.from(actualFieldSet),
    otherApps,
    rawEntryCount: entries.length,
  };
}

export interface SubscriptionDriftReport {
  drifted: boolean;
  missingFields: string[];
  extraFields: string[];
  needsSubscribe: boolean;
}

/**
 * Compare desired webhook fields against readback actual fields.
 * For WABA subscriptions (`supportsFieldMutation === false`), app attachment (`appSubscribed`)
 * determines subscription state because field checkboxes live in Meta App Dashboard.
 */
export function computeSubscriptionDrift(params: {
  desiredFields: readonly string[];
  actualFields: readonly string[];
  appSubscribed: boolean;
  readbackSupported: boolean;
  supportsFieldMutation: boolean;
}): SubscriptionDriftReport {
  if (!params.readbackSupported) {
    return {
      drifted: false,
      missingFields: [],
      extraFields: [],
      needsSubscribe: !params.appSubscribed,
    };
  }
  if (!params.appSubscribed) {
    return {
      drifted: true,
      missingFields: [...params.desiredFields],
      extraFields: [],
      needsSubscribe: true,
    };
  }
  if (!params.supportsFieldMutation && params.actualFields.length === 0) {
    // WABA `GET /{wabaId}/subscribed_apps` returns app attachment without per-field arrays
    return {
      drifted: false,
      missingFields: [],
      extraFields: [],
      needsSubscribe: false,
    };
  }
  const desiredSet = new Set(params.desiredFields.map((f) => f.toLowerCase()));
  const actualSet = new Set(params.actualFields.map((f) => f.toLowerCase()));
  const missingFields = Array.from(desiredSet).filter((f) => !actualSet.has(f));
  const extraFields = Array.from(actualSet).filter((f) => !desiredSet.has(f));
  const drifted = missingFields.length > 0;
  return {
    drifted,
    missingFields,
    extraFields,
    needsSubscribe: drifted,
  };
}

export function isTransientMetaWebhookError(params: {
  httpStatus?: number | undefined;
  graphErrorCode?: number | undefined;
  networkError?: boolean | undefined;
}): boolean {
  if (params.networkError) return true;
  const code = params.graphErrorCode;
  if (code !== undefined) {
    // Permanent permission / auth / validation errors
    if ([10, 100, 190, 200, 210, 294, 803].includes(code)) return false;
    // Transient Meta Graph service / rate-limit errors
    if ([1, 2, 4, 17, 32, 341, 613].includes(code)) return true;
  }
  const status = params.httpStatus;
  if (status === undefined) return false;
  return status === 408 || status === 429 || (status >= 500 && status <= 599);
}

export function computeSubscriptionBackoffMs(consecutiveFailures: number): number {
  const n = Math.max(1, Math.floor(consecutiveFailures));
  const ms = BASE_RETRY_BACKOFF_MS * Math.pow(2, n - 1);
  return Math.min(MAX_RETRY_BACKOFF_MS, ms);
}

export function classifySubscriptionReconnectGuidance(params: {
  providerKey: MetaWebhookProviderKey;
  status: MetaWebhookSubscriptionStatus;
  httpStatus?: number | undefined;
  graphErrorCode?: number | undefined;
  missingScopes?: readonly string[] | undefined;
  missingFields?: readonly string[] | undefined;
  retryBudgetExhausted?: boolean | undefined;
  callbackConfigured?: boolean | undefined;
}): string | undefined {
  if (params.status === "unsubscribed") {
    return "Disconnected from Selliboo. Reconnect this channel to restore real-time webhooks.";
  }
  if (params.callbackConfigured === false) {
    return "Configure the webhook verify token and callback URL in Meta App Dashboard before verifying live events.";
  }
  if (params.graphErrorCode === 190 || params.httpStatus === 401) {
    return "Access token expired or was revoked. Reconnect this account in Settings > Channels to renew authorization.";
  }
  if (
    params.graphErrorCode === 10 ||
    params.graphErrorCode === 200 ||
    params.graphErrorCode === 294 ||
    params.httpStatus === 403
  ) {
    const scopeHint =
      params.missingScopes && params.missingScopes.length > 0
        ? ` (${params.missingScopes.join(", ")})`
        : params.providerKey === "facebook_page"
          ? " (pages_manage_metadata)"
          : "";
    return `Missing required Meta permission${scopeHint} or Page task. Reconnect and approve permissions, then click Repair.`;
  }
  if (params.retryBudgetExhausted) {
    return "Automatic retry budget exhausted after repeated failures. Check Meta App Dashboard webhook status and click Repair.";
  }
  if (params.status === "degraded" && params.missingFields && params.missingFields.length > 0) {
    return `Webhook field drift detected (missing: ${params.missingFields.join(", ")}). Click Repair to re-subscribe missing fields.`;
  }
  if (params.missingScopes && params.missingScopes.length > 0 && params.status !== "subscribed") {
    return `Grant missing scopes (${params.missingScopes.join(", ")}) via Reconnect to receive all events.`;
  }
  if (params.status === "failed") {
    return "Subscription failed. Retry with the Repair action or reconnect this channel if the error persists.";
  }
  return undefined;
}

export interface WebhookCallbackReadinessItem {
  providerKey: MetaWebhookProviderKey;
  label: string;
  callbackPath: string;
  callbackUrl: string;
  tenantCallbackUrlExample: string;
  verifyTokenConfigured: boolean;
  verifyTokenEnvVar: string | null;
  appSecretConfigured: boolean;
  appSecretEnvVar: string | null;
  recommendedFields: readonly string[];
  ready: boolean;
}

export function buildWebhookCallbackRegistry(
  baseOrigin: string,
  env: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env,
): WebhookCallbackReadinessItem[] {
  const cleanOrigin = baseOrigin.replace(/\/+$/, "");
  const order: MetaWebhookProviderKey[] = [
    "facebook_page",
    "instagram_via_meta",
    "instagram_direct",
    "whatsapp_waba",
  ];
  return order.map((key) => {
    const def = META_WEBHOOK_PROVIDER_REGISTRY[key];
    const waUsesMetaSecret =
      key === "whatsapp_waba" &&
      ["1", "true", "yes"].includes((env["WHATSAPP_USE_META_APP_SECRET"] ?? "").trim().toLowerCase());
    const verifyVar =
      def.verifyTokenEnvVars.find((v) => Boolean(env[v]?.trim())) ??
      (waUsesMetaSecret && env["META_VERIFY_TOKEN"]?.trim() ? "META_VERIFY_TOKEN" : null);
    const secretVar =
      def.appSecretEnvVars.find((v) => Boolean(env[v]?.trim())) ??
      (waUsesMetaSecret && env["META_APP_SECRET"]?.trim() ? "META_APP_SECRET" : null);
    const verifyTokenConfigured = Boolean(verifyVar);
    const appSecretConfigured = Boolean(secretVar);
    return {
      providerKey: key,
      label: def.label,
      callbackPath: def.callbackPath,
      callbackUrl: `${cleanOrigin}${def.callbackPath}`,
      tenantCallbackUrlExample: `${cleanOrigin}${def.tenantCallbackPathTemplate.replace(":slug", "your-store")}`,
      verifyTokenConfigured,
      verifyTokenEnvVar: verifyVar,
      appSecretConfigured,
      appSecretEnvVar: secretVar,
      recommendedFields: def.defaultCoreFields,
      ready: verifyTokenConfigured && appSecretConfigured,
    };
  });
}

export interface ConnectionWebhookReadinessReport {
  overall: MetaConnectionReadinessStatus;
  checks: {
    callbackConfigured: boolean;
    assetSubscribed: boolean;
    requiredFieldsMatched: boolean;
    tokenPermissionValid: boolean;
    eventFlowObserved: boolean;
  };
  summary: string;
}

export function evaluateConnectionWebhookReadiness(params: {
  callbackConfigured: boolean;
  status: MetaWebhookSubscriptionStatus;
  drifted?: boolean | undefined;
  missingFields?: readonly string[] | undefined;
  missingScopes?: readonly string[] | undefined;
  tokenValid: boolean;
  lastEventAt?: string | undefined;
}): ConnectionWebhookReadinessReport {
  const assetSubscribed = params.status === "subscribed" || params.status === "degraded";
  const requiredFieldsMatched =
    params.status === "subscribed" && !params.drifted && (params.missingFields?.length ?? 0) === 0;
  const tokenPermissionValid = params.tokenValid && (params.missingScopes?.length ?? 0) === 0;
  const eventFlowObserved = Boolean(params.lastEventAt);

  const checks = {
    callbackConfigured: params.callbackConfigured,
    assetSubscribed,
    requiredFieldsMatched,
    tokenPermissionValid,
    eventFlowObserved,
  };

  if (params.status === "failed" || params.status === "unsubscribed" || !params.tokenValid) {
    return {
      overall: "failed",
      checks,
      summary: !params.tokenValid
        ? "Token invalid or revoked — reconnect required."
        : params.status === "unsubscribed"
          ? "Webhook subscription removed."
          : "Asset webhook subscription failed — not ready to receive events.",
    };
  }
  if (params.status === "pending") {
    return {
      overall: "pending",
      checks,
      summary: "Webhook subscription pending verification.",
    };
  }
  if (!params.callbackConfigured || !requiredFieldsMatched || !tokenPermissionValid) {
    return {
      overall: "degraded",
      checks,
      summary: !params.callbackConfigured
        ? "App-level webhook verify token or secret not configured."
        : !requiredFieldsMatched
          ? "Subscribed with missing webhook fields — repair recommended."
          : "Subscribed with missing permissions — partial event delivery.",
    };
  }
  if (!eventFlowObserved) {
    return {
      overall: "awaiting_events",
      checks,
      summary: "Subscribed and verified; awaiting first inbound webhook event.",
    };
  }
  return {
    overall: "ready",
    checks,
    summary: "Webhook verified and actively receiving live events.",
  };
}
