import crypto from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { Database } from "../integrations/supabase/types";
import {
  META_29_CAPABILITIES,
  META_INSIGHTS_METRIC_CATALOG,
  MESSENGER_UTILITY_LIBRARY_SAMPLES,
  buildStructuredMetaError,
  extractPageMentionIds,
  getMetaAdAccountNumericId,
  parseMetaAdAccountGraphNode,
  redactSensitiveDiagnosticText,
  type MetaAssetRecord,
  type MetaLeadFormRecord,
  type MetaSocialInsightRow,
} from "../lib/meta-capabilities";
import {
  isValidMetaLoginConfigId,
  isWhatsAppCoexistenceEligible,
  resolveMetaLoginConfig,
  summarizeMetaLoginConfigs,
} from "../lib/meta-login-config";
import {
  META_GRAPH_API_VERSION,
  evaluateMetaChannelCapabilitySnapshot,
  type MetaCapabilityId,
} from "../lib/meta-permissions";
import { HIGH_RISK_AD_DAILY_BUDGET_NGN } from "../lib/mfa-security";
import { buildWebhookCallbackRegistry } from "../lib/meta-webhook-subscriptions";
import { extractFacebookPageIdentifier } from "../lib/page-mentions";
import { introspectMetaAccessToken } from "./meta-permissions.server";
import { requireMfaAssurance } from "./mfa-assurance.server";
import {
  resolveWhatsAppWabaIdFromGraph,
  verifyRemoteWhatsAppCredentialSet,
} from "./merchant-whatsapp.server";
import { matchesPlatformWhatsAppCredential } from "./platform-whatsapp.server";
import { resolveAdminActor } from "./admin.server";
import { hasPermission } from "../lib/admin-permissions";
import {
  buildTenantMetaWebhookHealthReport,
  ensureMetaAssetWebhookSubscription,
  reconcileTenantMetaWebhookSubscriptions,
  safeUnsubscribeMetaAssetOnDisconnect,
  type MetaWebhookSubscribeResult,
} from "./meta-webhook-lifecycle.server";
import {
  CreateLiveCampaignSchema,
  MutateLiveAdSchema,
  SyncLiveAdsSchema,
  UpdatePartialCampaignCreativeSchema,
} from "../lib/meta-ads";
import { MetaAdReportingQuerySchema, buildMetaAdReportingCsv } from "../lib/meta-ads-reporting";
import {
  createLiveMetaCampaignHierarchy,
  mutateLiveMetaAdEntity,
  resumeLiveMetaCampaignHierarchy,
  rollbackLiveMetaCampaignHierarchy,
  syncLiveMetaAdsHierarchy,
  updatePartialMetaCampaignCreative,
} from "./meta-ads-live.server";
import {
  getMetaAdReportingWorkspace,
  syncMetaAdReportingSnapshots,
} from "./meta-ads-reporting.server";
import {
  META_PLATFORM_POSTGRES_SCHEMA_SQL,
  META_POSTGRES_TABLE_NAMES,
  buildSanitizedMeta29EvidenceBundle,
  buildSocialInsightsCsv,
  cancelMetaDiscoverySession,
  checkUserMetaCapabilityGate,
  confirmSelectedMetaAssets,
  createMetaDiscoverySession,
  createScheduledSocialPost,
  disconnectTenantAdAccount,
  disconnectTenantMetaAssets,
  enqueueAndDispatchIgConversionEvent,
  getAdsWorkspaceForUser,
  getConfiguredMarketingApiTier,
  getConversationPolicyEvaluation,
  getIgConversionConfigForUser,
  getMeta29ApprovalRegistry,
  getMetaDeletionRequestByCode,
  getMetaDiscoverySession,
  getMetaDiscoverySessionWithTokens,
  getMetaPlatformDatabaseStatus,
  getMetaRateLimitSnapshot,
  getMetaVaultToken,
  getOrUpdateScopedContactProfile,
  getSocialInsightsSnapshot,
  getTenantMetaConnectionsOverview,
  getLinkedIdentityForUser,
  ingestPaidLeadRecord,
  isAppFeatureApproved,
  listHumanAgentReplies,
  listIgConversionOutbox,
  listIncomingPageMentions,
  listMessagingConsents,
  listMetaDeletionRequests,
  listMetaLeadForms,
  listMessengerUtilityTemplates,
  listPaidLeadsForUser,
  listPartnershipGrantsForUser,
  listScheduledSocialPosts,
  listUtilityDispatchRecords,
  listUtilityNotificationRules,
  listUtilityPolicyDecisions,
  markIncomingPageMentionReplied,
  markMetaDiscoverySessionConfirmed,
  markPaidLeadConverted,
  recordHumanAgentReply,
  recordMetaDeletionRequest,
  recordMetaResponseRateHeaders,
  recordUtilityPolicyDecision,
  revealDecryptedPaidLeadContact,
  saveSocialInsightRows,
  setAssetSubscriptionHealth,
  setDefaultTenantAdAccount,
  setMessagingConsentRecord,
  syncTenantAdAccounts,
  unlinkFacebookIdentityForUser,
  updateLeadFormMapping,
  updateMeta29ApprovalEntry,
  updatePartnershipGrantStatus,
  updateScheduledSocialPost,
  upsertDiscoveredMetaAssets,
  upsertIgConversionConfig,
  upsertMetaLeadForms,
  upsertPartnershipGrantRecord,
  upsertUtilityNotificationRule,
} from "./meta-platform.server";
import {
  createOrSubmitMessengerUtilityTemplate,
  sendCompliantMessengerUtilityMessage,
  syncMessengerUtilityTemplates,
} from "./messenger-utility.server";
import { evaluateMessengerUtilityTemplateEligibility } from "../lib/messenger-utility";
import { publishAcrossTargets, resolveSafeExternalMediaUrl } from "./social-content.server";
import {
  addPendingOrder,
  computeInstagramTokenRef,
  findOtherTenantUsingFacebookPage,
  findOtherTenantUsingInstagramAccount,
  findOtherTenantUsingWhatsAppPhone,
  getConnectedChannelAssetId,
  getInstagramGraphApiBase,
  getNextOrderNumberForUser,
  getStorefrontByUserId,
  getTenantChannels,
  resolveTenantExternalContact,
  updateStorefrontPhoneForUser,
  upsertTenantChannels,
  type InstagramConnectionHistoryEntry,
} from "./storefront-store.server";

export interface MetaPlatformRouteDeps {
  verifySupabaseUser: (
    request: Request,
  ) => Promise<{ id: string; email?: string | undefined } | null>;
  getUserScopedSupabaseClient: (request: Request) => SupabaseClient<Database> | null;
  jsonResponse: (data: unknown, status?: number) => Response;
}

const ConfirmAssetsSchema = z.object({
  selectedAssetIds: z.array(z.string().trim().min(1)).min(1).max(50),
  subscribeWebhooks: z.boolean().default(true),
  sessionId: z.string().trim().min(4).max(80).optional(),
  confirmSwitch: z.boolean().default(false),
});

const CancelDiscoverySchema = z.object({
  sessionId: z.string().trim().min(4).max(80).optional(),
});

const EmbeddedSignupCompleteSchema = z
  .object({
    wabaId: z.string().trim().max(80).default(""),
    wabaName: z.string().trim().max(120).optional(),
    phoneNumberId: z.string().trim().max(80).default(""),
    displayPhone: z.string().trim().max(40).optional(),
    verifiedName: z.string().trim().max(120).optional(),
    businessId: z.string().trim().max(80).optional(),
    configId: z.string().trim().max(40).optional(),
    coexistenceMode: z.boolean().default(false),
    registerPin: z
      .string()
      .trim()
      .regex(/^\d{6}$/, "Registration PIN must be exactly 6 digits.")
      .optional(),
    code: z.string().trim().max(1000).optional(),
  })
  .refine((d) => Boolean((d.wabaId.length >= 3 && d.phoneNumberId.length >= 3) || d.code), {
    message: "Enter your WABA ID and Phone Number ID, or finish Meta Embedded Signup.",
  });

const HumanAgentReplySchema = z.object({
  channel: z.enum(["Facebook", "Instagram"]),
  customerName: z.string().trim().min(1).max(160),
  conversationId: z.string().trim().max(160).optional(),
  customerIdentityId: z.string().trim().max(160).optional(),
  contactKey: z.string().trim().max(160).optional(),
  recipientId: z.string().trim().max(120).optional(),
  message: z.string().trim().min(1).max(2000),
  supportReason: z
    .string()
    .trim()
    .min(4, "Provide an explicit support reason for 7-day Human Agent routing.")
    .max(400),
  lastCustomerMessageAt: z.string().trim().optional(),
});

const CreateScheduledPostSchema = z.object({
  caption: z.string().trim().max(2200).default(""),
  mediaType: z.enum(["text", "image", "video"]).default("text"),
  mediaUrl: z.string().trim().max(1500).optional(),
  mediaUrls: z.array(z.string().trim().max(1500)).max(10).optional(),
  targets: z
    .array(z.enum(["facebook", "instagram", "tiktok"]))
    .min(1)
    .max(3),
  scheduledFor: z.string().trim().min(10),
  timezone: z.string().trim().max(80).default("Africa/Lagos"),
  idempotencyKey: z.string().trim().max(120).optional(),
});

const ReplyMentionSchema = z.object({
  mentionId: z.string().trim().min(1).max(120),
  message: z.string().trim().min(2).max(1000),
});

const LeadFormMappingSchema = z.object({
  formId: z.string().trim().min(1).max(120),
  fieldMappings: z.array(
    z.object({
      formKey: z.string().trim().min(1).max(120),
      crmField: z.enum(["name", "phone", "email", "city", "notes", "ignore"]),
    }),
  ),
  retentionNoticeConfirmed: z.boolean(),
  subscribed: z.boolean().optional(),
});

const IngestPaidLeadTestSchema = z.object({
  formId: z.string().trim().min(1).max(120),
  formName: z.string().trim().max(160).optional(),
  fullName: z.string().trim().min(1).max(120),
  phone: z.string().trim().max(40).optional(),
  email: z.string().trim().max(160).optional(),
  city: z.string().trim().max(80).optional(),
  marketingConsentGranted: z.boolean().default(true),
  adName: z.string().trim().max(120).optional(),
  campaignName: z.string().trim().max(120).optional(),
});

const UtilityTemplateCreateSchema = z.object({
  pageId: z.string().trim().max(80).optional(),
  name: z.string().trim().min(2).max(64),
  language: z.string().trim().max(20).default("en_US"),
  bodyText: z.string().trim().min(6).max(1024),
  exampleValues: z.array(z.string().trim().max(160)).max(6).default([]),
  buttonLabel: z.string().trim().max(40).optional(),
  buttonUrlPattern: z.string().trim().max(500).optional(),
  source: z.enum(["library", "custom"]).default("custom"),
});

const SendUtilityTemplateSchema = z.object({
  templateId: z.string().trim().min(1).max(120),
  customerName: z.string().trim().min(1).max(160),
  conversationId: z.string().trim().max(160).optional(),
  customerIdentityId: z.string().trim().max(160).optional(),
  recipientId: z.string().trim().max(120).optional(),
  variables: z.array(z.string().trim().max(500)).max(20).default([]),
  buttonVariables: z.array(z.string().trim().max(500)).max(5).optional(),
  orderNumber: z.number().int().positive().optional(),
  trigger: z
    .enum(["order_confirmed", "payment_confirmed", "dispatch_started", "delivered"])
    .optional(),
  requireExplicitConsent: z.boolean().optional(),
});

const UtilityRuleSchema = z.object({
  trigger: z.enum(["order_confirmed", "payment_confirmed", "dispatch_started", "delivered"]),
  provider: z.enum(["messenger", "whatsapp"]),
  templateName: z.string().trim().min(1).max(80),
  enabled: z.boolean(),
  requireExplicitConsent: z.boolean().default(true),
});

const ConsentToggleSchema = z.object({
  channel: z.enum(["messenger", "whatsapp", "instagram"]),
  contactKey: z.string().trim().min(1).max(160),
  purpose: z.enum(["transactional_utility", "conversions_api", "marketing"]),
  granted: z.boolean(),
  source: z.string().trim().max(120).default("merchant_settings"),
});

const RequestPartnershipSchema = z.object({
  contentId: z.string().trim().min(2).max(120),
  platform: z.enum(["instagram", "facebook"]).default("instagram"),
  creatorHandle: z.string().trim().min(2).max(100),
  creatorId: z.string().trim().max(80).optional(),
  captionPreview: z.string().trim().max(300).default(""),
  mediaUrl: z.string().trim().max(500).optional(),
  permalink: z.string().trim().max(500).optional(),
});

const UpdatePartnershipStatusSchema = z.object({
  grantId: z.string().trim().min(1).max(120),
  action: z.enum(["revoke", "approve_sandbox"]),
});

const IgConversionConfigSchema = z.object({
  datasetId: z.string().trim().min(3).max(80),
  pageId: z.string().trim().min(1).max(80),
  instagramAccountId: z.string().trim().min(1).max(80),
  enabled: z.boolean(),
  lawfulConsentBasisConfirmed: z.boolean(),
  testMode: z.boolean().default(true),
  testEventCode: z.string().trim().max(80).optional(),
});

const DispatchConversionSchema = z.object({
  eventName: z.enum([
    "Purchase",
    "LeadSubmitted",
    "AddToCart",
    "ViewContent",
    "AppointmentBooked",
    "InitiateCheckout",
    "Lead",
  ]),
  orderId: z.string().trim().max(120).optional(),
  orderNumber: z.number().int().positive().optional(),
  conversationId: z.string().trim().max(160).optional(),
  customerIdentityId: z.string().trim().max(160).optional(),
  psidOrIgSid: z.string().trim().max(120).optional(),
  customerName: z.string().trim().max(160).optional(),
  valueNgn: z.number().finite().min(0).optional(),
  forceTestMode: z.boolean().optional(),
});

const UpdateApprovalSchema = z.object({
  codeReviewStatus: z.enum(["verified", "pending"]).optional(),
  externalMetaStatus: z
    .enum(["approved_live", "dev_only", "pending_review", "not_submitted"])
    .optional(),
  sanitizedTestAssetAlias: z.string().trim().max(120).optional(),
  uiVerified: z.boolean().optional(),
  serverGateVerified: z.boolean().optional(),
  positiveTestPassed: z.boolean().optional(),
  negativeTestPassed: z.boolean().optional(),
  evidenceReady: z.boolean().optional(),
  reviewerNotes: z.string().trim().max(1000).optional(),
});

const ReconcileWebhooksSchema = z
  .object({
    assetIds: z.array(z.string().trim().min(1).max(120)).max(25).optional(),
    force: z.boolean().optional(),
    readbackOnly: z.boolean().optional(),
  })
  .optional();

const DisconnectAssetSchema = z.object({
  assetType: z.enum(["facebook_page", "instagram_account", "whatsapp_waba"]),
  assetId: z.string().trim().min(1).max(120),
});

async function subscribeMetaAssetWebhook(params: {
  asset: MetaAssetRecord;
  token: string;
  force?: boolean | undefined;
  readbackOnly?: boolean | undefined;
}): Promise<MetaWebhookSubscribeResult> {
  return ensureMetaAssetWebhookSubscription({
    userId: params.asset.userId,
    asset: params.asset,
    token: params.token,
    enableLeadgen: params.asset.grantedScopes.includes("leads_retrieval"),
    enablePageMentions: isAppFeatureApproved("pageMentions"),
    force: params.force,
    readbackOnly: params.readbackOnly,
    maxTransientRetries: 1,
    retryDelayMs: 50,
  });
}

export async function handleMetaPlatformRoute(
  request: Request,
  deps: MetaPlatformRouteDeps,
): Promise<Response | null> {
  const url = new URL(request.url);
  const { pathname } = url;
  const method = request.method.toUpperCase();

  // Public deletion confirmation status lookup (M10 Meta Data Deletion Callback URL target)
  const delStatusMatch = /^\/api\/meta\/deletion-status\/([^/]+)$/.exec(pathname);
  if (delStatusMatch?.[1] && method === "GET") {
    const code = decodeURIComponent(delStatusMatch[1]);
    const rec = await getMetaDeletionRequestByCode(code);
    if (!rec) {
      return deps.jsonResponse(
        {
          found: false,
          confirmationCode: code,
          error: "No deletion request found for that confirmation code.",
        },
        404,
      );
    }
    return deps.jsonResponse({
      found: true,
      record: {
        confirmationCode: rec.confirmationCode,
        status: rec.status,
        source: rec.source,
        purgedDomains: rec.purgedDomains,
        createdAt: rec.createdAt,
        completedAt: rec.completedAt,
      },
    });
  }

  if (pathname.startsWith("/api/admin/meta-29")) {
    const { user, actor } = await resolveAdminActor(request, deps);
    if (!user) return deps.jsonResponse({ error: "Authentication required." }, 401);
    if (!actor) return deps.jsonResponse({ error: "Admin role required." }, 403);
    if (method !== "GET" && !hasPermission(actor.staffRole, "platform.manage")) {
      return deps.jsonResponse({ error: "Your staff role does not allow this action." }, 403);
    }

    if (pathname === "/api/admin/meta-29/registry" && method === "GET") {
      const [rows, dbStatus, rateLimit] = await Promise.all([
        getMeta29ApprovalRegistry(),
        getMetaPlatformDatabaseStatus(),
        getMetaRateLimitSnapshot(),
      ]);
      return deps.jsonResponse({
        capabilities: rows,
        totalCount: META_29_CAPABILITIES.length,
        dbStatus,
        rateLimit,
        postgresTables: META_POSTGRES_TABLE_NAMES,
      });
    }

    const capPatchMatch = /^\/api\/admin\/meta-29\/registry\/([^/]+)$/.exec(pathname);
    if (capPatchMatch?.[1] && method === "PUT") {
      let body: unknown;
      try {
        body = await request.json();
      } catch {
        return deps.jsonResponse({ error: "Invalid JSON payload." }, 400);
      }
      const parsed = UpdateApprovalSchema.safeParse(body);
      if (!parsed.success) {
        return deps.jsonResponse(
          { error: parsed.error.issues[0]?.message || "Invalid capability update." },
          400,
        );
      }
      const code = decodeURIComponent(capPatchMatch[1]);
      const updated = await updateMeta29ApprovalEntry(code, parsed.data);
      if (!updated) {
        return deps.jsonResponse({ error: "Capability entry not found." }, 404);
      }
      return deps.jsonResponse({ entry: updated });
    }

    if (pathname === "/api/admin/meta-29/evidence-bundle" && method === "GET") {
      const bundle = await buildSanitizedMeta29EvidenceBundle();
      return deps.jsonResponse(bundle);
    }

    if (pathname === "/api/admin/meta-29/postgres-sql" && method === "GET") {
      const dbStatus = await getMetaPlatformDatabaseStatus();
      return deps.jsonResponse({
        sql: META_PLATFORM_POSTGRES_SCHEMA_SQL,
        tables: META_POSTGRES_TABLE_NAMES,
        dbStatus,
      });
    }

    return deps.jsonResponse({ error: "Admin Meta-29 route not found." }, 404);
  }

  if (!pathname.startsWith("/api/meta")) {
    return null;
  }

  const user = await deps.verifySupabaseUser(request);
  if (!user) return deps.jsonResponse({ error: "Authentication required." }, 401);

  // ── M01: Overview, Discovery Sessions, Asset Confirmation, Repair & Embedded Signup ──
  if (pathname === "/api/meta/overview" && method === "GET") {
    const [overview, identity, deletionHistory, channels, pendingDiscoverySession] =
      await Promise.all([
        getTenantMetaConnectionsOverview(user.id),
        getLinkedIdentityForUser(user.id),
        listMetaDeletionRequests(user.id),
        getTenantChannels(user.id),
        getMetaDiscoverySession({ userId: user.id }),
      ]);
    const requestOrigin = url.origin.startsWith("http") ? url.origin : "https://selliboo.com.ng";
    return deps.jsonResponse({
      ...overview,
      webhookCallbacks: buildWebhookCallbackRegistry(requestOrigin),
      pendingDiscoverySession,
      loginConfigs: summarizeMetaLoginConfigs(),
      linkedIdentity: identity,
      deletionHistory,
      connectedSummary: {
        facebookConnected: Boolean(channels?.facebook?.connected),
        facebookPageId: channels?.facebook?.pageId || null,
        facebookPageName: channels?.facebook?.pageName || null,
        facebookConfigId: channels?.facebook?.configId || null,
        instagramConnected: Boolean(channels?.instagram?.connected),
        instagramAccountId: channels?.instagram?.accountId || null,
        instagramHandle: channels?.instagram?.handle || null,
        instagramAuthProvider: channels?.instagram?.authProvider || null,
        instagramConfigId: channels?.instagram?.configId || null,
        whatsappConnected: Boolean(channels?.whatsapp?.connected),
        whatsappPhoneNumberId: channels?.whatsapp?.phoneNumberId || null,
        whatsappWabaId: channels?.whatsapp?.wabaId || null,
        whatsappDisplayPhone: channels?.whatsapp?.displayPhone || null,
        whatsappCoexistenceMode: Boolean(channels?.whatsapp?.coexistenceMode),
        whatsappConfigId: channels?.whatsapp?.configId || null,
      },
    });
  }

  const discoverySessionIdMatch = /^\/api\/meta\/discovery\/session\/([^/]+)$/.exec(pathname);
  if (
    (pathname === "/api/meta/discovery/session" || discoverySessionIdMatch?.[1]) &&
    method === "GET"
  ) {
    const requestedId =
      (discoverySessionIdMatch?.[1] ? decodeURIComponent(discoverySessionIdMatch[1]) : "") ||
      url.searchParams.get("sessionId")?.trim() ||
      undefined;
    if (requestedId) {
      const session = await getMetaDiscoverySession({
        userId: user.id,
        sessionId: requestedId,
        includeInactive: true,
      });
      if (!session) {
        return deps.jsonResponse(
          { error: "Discovery session not found.", code: "discovery_session_not_found" },
          404,
        );
      }
      if (session.status === "expired") {
        return deps.jsonResponse(
          {
            error: "Discovery session expired. Please reconnect Meta to fetch fresh assets.",
            code: "discovery_session_expired",
            session,
          },
          410,
        );
      }
      return deps.jsonResponse({ session });
    }
    const pending = await getMetaDiscoverySession({ userId: user.id });
    return deps.jsonResponse({ session: pending });
  }

  if (pathname === "/api/meta/discovery/cancel" && method === "POST") {
    let rawBody: unknown = {};
    try {
      const text = await request.text();
      rawBody = text.trim() ? JSON.parse(text) : {};
    } catch {
      return deps.jsonResponse({ error: "Invalid JSON payload." }, 400);
    }
    const parsed = CancelDiscoverySchema.safeParse(rawBody);
    if (!parsed.success) {
      return deps.jsonResponse({ error: "Invalid discovery session identifier." }, 400);
    }
    const result = await cancelMetaDiscoverySession({
      userId: user.id,
      sessionId: parsed.data.sessionId,
    });
    const overview = await getTenantMetaConnectionsOverview(user.id);
    return deps.jsonResponse({
      ok: true,
      cancelled: result.cancelled,
      sessionId: result.sessionId,
      priorConnectionsIntact: true,
      overview,
    });
  }

  if (pathname === "/api/meta/assets/confirm" && method === "POST") {
    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return deps.jsonResponse({ error: "Invalid JSON payload." }, 400);
    }
    const parsed = ConfirmAssetsSchema.safeParse(rawBody);
    if (!parsed.success) {
      return deps.jsonResponse({ error: "Select at least one discovered Meta asset." }, 400);
    }

    const requestedIds = Array.from(
      new Set(parsed.data.selectedAssetIds.map((s) => s.trim()).filter(Boolean)),
    );
    const now = new Date().toISOString();
    const metaAppId = process.env["META_APP_ID"]?.trim() || "";

    let sessionMeta: {
      id: string;
      appId: string;
      configId?: string | undefined;
      tokenType: "system_user_token" | "user_token";
      metaUserId?: string | undefined;
      grantedScopes: string[];
      declinedScopes: string[];
      tokenExpiresAt?: string | undefined;
      dataAccessExpiresAt?: string | undefined;
    } | null = null;
    let selectedCandidates: MetaAssetRecord[] = [];
    const sessionTokensByAssetId = new Map<string, string>();

    if (parsed.data.sessionId) {
      const lookup = await getMetaDiscoverySessionWithTokens({
        userId: user.id,
        sessionId: parsed.data.sessionId,
      });
      if (lookup.outcome === "not_found") {
        return deps.jsonResponse(
          { error: "Discovery session not found.", code: "discovery_session_not_found" },
          404,
        );
      }
      if (lookup.outcome === "expired") {
        return deps.jsonResponse(
          {
            error: "Discovery session expired. Reconnect Meta to select your assets.",
            code: "discovery_session_expired",
          },
          410,
        );
      }
      if (lookup.outcome === "confirmed") {
        return deps.jsonResponse(
          {
            error: "This discovery session has already been confirmed.",
            code: "discovery_session_already_confirmed",
          },
          409,
        );
      }
      if (lookup.outcome === "cancelled") {
        return deps.jsonResponse(
          {
            error: "This discovery session was cancelled. Reconnect Meta to select assets.",
            code: "discovery_session_cancelled",
          },
          409,
        );
      }
      if (lookup.outcome !== "found") {
        return deps.jsonResponse(
          { error: "Discovery session not found.", code: "discovery_session_not_found" },
          404,
        );
      }

      const session = lookup.session;
      const matched = new Map<string, (typeof session.assets)[number]>();
      const invalidAssetIds: string[] = [];
      for (const reqId of requestedIds) {
        const hit = session.assets.find((a) => a.assetId === reqId || a.id === reqId);
        if (!hit) {
          invalidAssetIds.push(reqId);
        } else {
          matched.set(hit.assetId, hit);
        }
      }
      if (invalidAssetIds.length > 0) {
        return deps.jsonResponse(
          {
            error:
              "One or more selected asset IDs do not belong to your authorized Meta discovery session.",
            code: "meta_asset_tampered",
            invalidAssetIds,
          },
          400,
        );
      }

      sessionMeta = {
        id: session.id,
        appId: session.appId || metaAppId,
        ...(session.configId ? { configId: session.configId } : {}),
        tokenType: session.tokenType,
        ...(session.metaUserId ? { metaUserId: session.metaUserId } : {}),
        grantedScopes: session.grantedScopes,
        declinedScopes: session.declinedScopes,
        ...(session.tokenExpiresAt ? { tokenExpiresAt: session.tokenExpiresAt } : {}),
        ...(session.dataAccessExpiresAt
          ? { dataAccessExpiresAt: session.dataAccessExpiresAt }
          : {}),
      };

      selectedCandidates = Array.from(matched.values()).map((a) => {
        const rawTok = lookup.getRawToken(a.assetId);
        if (rawTok) sessionTokensByAssetId.set(a.assetId, rawTok);
        return {
          id: a.id,
          userId: user.id,
          assetId: a.assetId,
          assetType: a.assetType,
          provider: a.provider,
          name: a.name,
          ...(a.handle ? { handle: a.handle } : {}),
          ...(a.parentBusinessId ? { parentBusinessId: a.parentBusinessId } : {}),
          ...(a.businessName ? { businessName: a.businessName } : {}),
          ...(a.wabaId ? { wabaId: a.wabaId } : {}),
          ...(a.linkedPageId ? { linkedPageId: a.linkedPageId } : {}),
          ...(a.linkedPageName ? { linkedPageName: a.linkedPageName } : {}),
          ...(a.isAssignedOnly !== undefined ? { isAssignedOnly: a.isAssignedOnly } : {}),
          appId: session.appId || metaAppId,
          ...(session.configId ? { configId: session.configId } : {}),
          tokenType:
            a.assetType === "facebook_page" ||
            (a.assetType === "instagram_account" && a.linkedPageId)
              ? "facebook_page_token"
              : session.tokenType === "system_user_token"
                ? "system_user_token"
                : "meta_user_token",
          tasks: a.tasks,
          ...(a.missingTasks.length > 0 ? { missingTasks: a.missingTasks } : {}),
          grantedScopes: a.grantedScopes,
          declinedScopes: a.declinedScopes,
          selected: true,
          state: a.declinedScopes.length > 0 ? "grants_incomplete" : "discovered",
          ...(a.verifiedName ? { verifiedName: a.verifiedName } : {}),
          ...(a.qualityRating ? { qualityRating: a.qualityRating } : {}),
          ...(a.currency ? { currency: a.currency } : {}),
          ...(a.timezoneName ? { timezoneName: a.timezoneName } : {}),
          apiVersion: session.apiVersion || META_GRAPH_API_VERSION,
          ...(session.tokenExpiresAt ? { tokenExpiresAt: session.tokenExpiresAt } : {}),
          lastCheckedAt: now,
          updatedAt: now,
        };
      });
    } else {
      const existingOverview = await getTenantMetaConnectionsOverview(user.id);
      const invalidAssetIds: string[] = [];
      const matched = new Map<string, MetaAssetRecord>();
      for (const reqId of requestedIds) {
        const hit = existingOverview.assets.find((a) => a.assetId === reqId || a.id === reqId);
        if (!hit) {
          invalidAssetIds.push(reqId);
        } else {
          matched.set(hit.assetId, hit);
        }
      }
      if (invalidAssetIds.length > 0) {
        return deps.jsonResponse(
          {
            error: "One or more selected asset IDs were not discovered for this workspace.",
            code: "meta_asset_tampered",
            invalidAssetIds,
          },
          400,
        );
      }
      selectedCandidates = Array.from(matched.values());
    }

    // Cross-tenant conflict protection BEFORE mutating any connection or registry state
    const conflicts: Array<{ assetType: string; assetId: string; message: string }> = [];
    for (const candidate of selectedCandidates) {
      if (candidate.assetType === "facebook_page") {
        const other = await findOtherTenantUsingFacebookPage(candidate.assetId, user.id);
        if (other) {
          conflicts.push({
            assetType: "facebook_page",
            assetId: candidate.assetId,
            message: `Facebook Page "${candidate.name}" is already connected to another Selliboo workspace.`,
          });
        }
      } else if (candidate.assetType === "instagram_account") {
        const other = await findOtherTenantUsingInstagramAccount(candidate.assetId, user.id);
        if (other) {
          conflicts.push({
            assetType: "instagram_account",
            assetId: candidate.assetId,
            message: `Instagram account @${candidate.handle || candidate.assetId} is already connected to another Selliboo workspace.`,
          });
        }
      } else if (candidate.assetType === "whatsapp_waba") {
        const other = await findOtherTenantUsingWhatsAppPhone(candidate.assetId, user.id);
        if (other) {
          conflicts.push({
            assetType: "whatsapp_waba",
            assetId: candidate.assetId,
            message: `WhatsApp number ${candidate.handle || candidate.assetId} is already connected to another Selliboo workspace.`,
          });
        }
      }
    }

    if (conflicts.length > 0) {
      return deps.jsonResponse(
        {
          error:
            conflicts[0]?.message || "One or more selected assets belong to another workspace.",
          code: "meta_asset_conflict",
          conflicts,
        },
        409,
      );
    }

    try {
      // Promote confirmed discovery session assets & encrypted tokens into asset registry + vault
      if (sessionMeta) {
        await upsertDiscoveredMetaAssets({
          userId: user.id,
          provider: "facebook_business",
          grantedScopes: sessionMeta.grantedScopes,
          declinedScopes: sessionMeta.declinedScopes,
          assets: selectedCandidates.map((c) => {
            const { userId: _u, updatedAt: _up, grantedScopes: _g, declinedScopes: _d, ...rest } =
              c;
            const rawTok = sessionTokensByAssetId.get(c.assetId);
            return {
              ...rest,
              selected: true,
              ...(rawTok ? { rawToken: rawTok } : {}),
            };
          }),
        });
        const adAssets = selectedCandidates.filter((c) => c.assetType === "ad_account");
        if (adAssets.length > 0) {
          await syncTenantAdAccounts(
            user.id,
            adAssets.map((a) => ({
              adAccountId: a.assetId,
              name: a.name,
              currency: a.currency || "NGN",
              timezoneName: a.timezoneName || "Africa/Lagos",
              accountStatus: 1,
              accessTier: "development" as const,
              selected: true,
            })),
          );
        }
      }

      const existingTenant = await getTenantChannels(user.id);
      const candidateWabaByAssetId = new Map<string, string>();
      for (const c of selectedCandidates) {
        if (c.assetType === "whatsapp_waba" && c.wabaId?.trim()) {
          candidateWabaByAssetId.set(c.assetId, c.wabaId.trim());
        }
      }
      if (
        existingTenant?.whatsapp?.phoneNumberId &&
        existingTenant.whatsapp.wabaId?.trim() &&
        !candidateWabaByAssetId.has(existingTenant.whatsapp.phoneNumberId)
      ) {
        candidateWabaByAssetId.set(
          existingTenant.whatsapp.phoneNumberId,
          existingTenant.whatsapp.wabaId.trim(),
        );
      }

      const rawUpdatedAssets = await confirmSelectedMetaAssets({
        userId: user.id,
        selectedAssetIds: selectedCandidates.map((c) => c.assetId),
      });
      const updatedAssets = rawUpdatedAssets.map((a) => {
        if (a.assetType !== "whatsapp_waba") return a;
        const preservedWabaId = a.wabaId?.trim() || candidateWabaByAssetId.get(a.assetId);
        return preservedWabaId ? { ...a, wabaId: preservedWabaId } : a;
      });

      const selected = updatedAssets.filter((a) => a.selected);
      const fbAsset = selected.find((a) => a.assetType === "facebook_page");
      const igAsset = selected.find((a) => a.assetType === "instagram_account");
      const waAsset = selected.find((a) => a.assetType === "whatsapp_waba");

      const [fbToken, igToken, waToken] = await Promise.all([
        fbAsset
          ? Promise.resolve(sessionTokensByAssetId.get(fbAsset.assetId) ?? null).then(
              (t) => t || getMetaVaultToken({ userId: user.id, assetId: fbAsset.assetId }),
            )
          : Promise.resolve(null),
        igAsset
          ? Promise.resolve(sessionTokensByAssetId.get(igAsset.assetId) ?? null).then(
              (t) => t || getMetaVaultToken({ userId: user.id, assetId: igAsset.assetId }),
            )
          : Promise.resolve(null),
        waAsset
          ? Promise.resolve(sessionTokensByAssetId.get(waAsset.assetId) ?? null).then(
              (t) => t || getMetaVaultToken({ userId: user.id, assetId: waAsset.assetId }),
            )
          : Promise.resolve(null),
      ]);

      // Ensure every selected WhatsApp asset has its real WABA ID resolved before subscribing webhooks
      for (const asset of selected) {
        if (asset.assetType !== "whatsapp_waba" || asset.wabaId?.trim()) continue;
        const tok =
          sessionTokensByAssetId.get(asset.assetId) ||
          (asset.assetId === waAsset?.assetId ? waToken : null) ||
          (await getMetaVaultToken({ userId: user.id, assetId: asset.assetId }));
        if (tok) {
          const resolved = await resolveWhatsAppWabaIdFromGraph({
            accessToken: tok,
            phoneNumberId: asset.assetId,
            businessId: asset.parentBusinessId,
            apiVersion: asset.apiVersion || META_GRAPH_API_VERSION,
          });
          if (resolved.wabaId) {
            asset.wabaId = resolved.wabaId;
          }
        }
      }

      const subscriptionResults: Record<
        string,
        {
          ok: boolean;
          status?: string;
          subscribedFields: string[];
          desiredFields?: string[];
          actualFields?: string[];
          missingFields?: string[];
          drifted?: boolean;
          idempotentSkip?: boolean;
          otherAppsCount?: number;
          error?: string | undefined;
        }
      > = {};
      if (parsed.data.subscribeWebhooks) {
        for (const asset of selected) {
          const tok =
            sessionTokensByAssetId.get(asset.assetId) ||
            (await getMetaVaultToken({ userId: user.id, assetId: asset.assetId }));
          const subRes = await subscribeMetaAssetWebhook({ asset, token: tok || "" });
          subscriptionResults[asset.assetId] = subRes;
        }
      }

      const isUnsupportedLinkedIgWebhookErr = (errMsg: string | undefined): boolean => {
        if (!errMsg) return false;
        const lower = errMsg.toLowerCase();
        return (
          lower.includes("nonexisting field") ||
          lower.includes("subscribed_apps") ||
          lower.includes("unsupported post request") ||
          lower.includes("(#100)") ||
          lower.includes("(#3)") ||
          lower.includes("granular permission") ||
          lower.includes("does not have the capability")
        );
      };

      const resolveHealthStatus = (
        asset: MetaAssetRecord,
        hasToken: boolean,
      ): { status: "healthy" | "warning" | "error"; detail: string } => {
        if (!hasToken) {
          return {
            status: "error",
            detail: "Access token missing for selected asset. Please reconnect Meta.",
          };
        }
        const sub = subscriptionResults[asset.assetId];
        if (parsed.data.subscribeWebhooks && sub && !sub.ok) {
          const linkedPageSubOk =
            asset.assetType === "instagram_account" &&
            asset.provider !== "instagram_direct" &&
            Boolean(asset.linkedPageId && subscriptionResults[asset.linkedPageId]?.ok);
          if (!(linkedPageSubOk && isUnsupportedLinkedIgWebhookErr(sub.error))) {
            return {
              status: "warning",
              detail: `Connected (${asset.name}), webhook subscription warning: ${sub.error || "failed"}`,
            };
          }
        }
        if (asset.declinedScopes.length > 0) {
          return {
            status: "warning",
            detail: `Connected with declined permissions: ${asset.declinedScopes.join(", ")}`,
          };
        }
        if (asset.missingTasks && asset.missingTasks.length > 0) {
          return {
            status: "warning",
            detail: `Connected with missing Page tasks: ${asset.missingTasks.join(", ")}`,
          };
        }
        return {
          status: "healthy",
          detail: `Confirmed ${asset.assetType === "facebook_page" ? "Facebook Page" : asset.assetType === "instagram_account" ? "Instagram" : "WhatsApp"} (${asset.verifiedName || asset.handle || asset.name})`,
        };
      };

      if (fbAsset || igAsset || waAsset) {
        await upsertTenantChannels(user.id, (cur) => {
          const next: typeof cur = {
            ...cur,
            ...(sessionMeta?.metaUserId ? { metaUserId: sessionMeta.metaUserId } : {}),
          };
          if (fbAsset && fbToken) {
            const fbHealth = resolveHealthStatus(fbAsset, true);
            const fbSnapshot = evaluateMetaChannelCapabilitySnapshot({
              channel: "facebook",
              provider: "meta",
              assetId: fbAsset.assetId,
              assetName: fbAsset.name,
              tokenStatus: "valid",
              tokenExpiresAt: fbAsset.tokenExpiresAt ?? sessionMeta?.tokenExpiresAt,
              dataAccessExpiresAt: sessionMeta?.dataAccessExpiresAt,
              grantedScopes: fbAsset.grantedScopes,
              declinedScopes: fbAsset.declinedScopes,
              assetTasks: fbAsset.tasks,
              checkedAt: now,
            });
            next.facebook = {
              connected: true,
              connectionMode: "oauth",
              pageId: fbAsset.assetId,
              pageName: fbAsset.name,
              ...(fbAsset.appId || sessionMeta?.appId || metaAppId
                ? { appId: fbAsset.appId || sessionMeta?.appId || metaAppId }
                : {}),
              ...(fbAsset.configId || sessionMeta?.configId
                ? { configId: fbAsset.configId || sessionMeta?.configId }
                : {}),
              ...(fbAsset.parentBusinessId ? { businessId: fbAsset.parentBusinessId } : {}),
              tokenType: "facebook_page_token",
              accessToken: fbToken,
              capabilitiesSnapshot: fbSnapshot,
              lastHealthCheck: {
                status: fbHealth.status,
                detail: fbHealth.detail,
                checkedAt: now,
              },
              updatedAt: now,
            };
          }
          if (igAsset && igToken) {
            const prevIg = existingTenant?.instagram;
            const nextProvider: "meta" | "instagram_login" =
              igAsset.provider === "instagram_direct" ? "instagram_login" : "meta";
            const nextHistory: InstagramConnectionHistoryEntry[] = [
              ...(prevIg?.connectionHistory ?? []),
            ];
            if (
              prevIg?.connected &&
              prevIg.accountId &&
              (prevIg.accountId !== igAsset.assetId ||
                (prevIg.authProvider || "meta") !== nextProvider)
            ) {
              nextHistory.push({
                authProvider: prevIg.authProvider === "instagram_login" ? "instagram_login" : "meta",
                accountId: prevIg.accountId,
                handle: prevIg.handle,
                ...(prevIg.linkedPageId ? { linkedPageId: prevIg.linkedPageId } : {}),
                ...(prevIg.linkedPageName ? { linkedPageName: prevIg.linkedPageName } : {}),
                connectedAt: prevIg.updatedAt || now,
                replacedAt: now,
                reason: "Replaced via merchant asset confirmation (history preserved)",
              });
            }
            const igHealth = resolveHealthStatus(igAsset, true);
            const igSnapshot = evaluateMetaChannelCapabilitySnapshot({
              channel: "instagram",
              provider: nextProvider,
              assetId: igAsset.assetId,
              assetName: igAsset.handle || igAsset.name,
              tokenStatus: "valid",
              tokenExpiresAt: igAsset.tokenExpiresAt ?? sessionMeta?.tokenExpiresAt,
              dataAccessExpiresAt: sessionMeta?.dataAccessExpiresAt,
              grantedScopes: igAsset.grantedScopes,
              declinedScopes: igAsset.declinedScopes,
              assetTasks: igAsset.tasks,
              checkedAt: now,
            });
            const resolvedTokenType =
              nextProvider === "instagram_login"
                ? ("instagram_user_token" as const)
                : igAsset.linkedPageId
                  ? ("facebook_page_token" as const)
                  : sessionMeta?.tokenType === "system_user_token" ||
                      igAsset.tokenType === "system_user_token"
                    ? ("system_user_token" as const)
                    : ("meta_user_token" as const);
            next.instagram = {
              connected: true,
              connectionMode: "oauth",
              authProvider: nextProvider,
              accountId: igAsset.assetId,
              handle: (igAsset.handle || "").replace(/^@/, ""),
              ...(igAsset.linkedPageId ? { linkedPageId: igAsset.linkedPageId } : {}),
              ...(igAsset.linkedPageName ? { linkedPageName: igAsset.linkedPageName } : {}),
              ...(igAsset.appId || sessionMeta?.appId || metaAppId
                ? { appId: igAsset.appId || sessionMeta?.appId || metaAppId }
                : {}),
              ...(igAsset.configId || sessionMeta?.configId
                ? { configId: igAsset.configId || sessionMeta?.configId }
                : {}),
              tokenType: resolvedTokenType,
              tokenRef: computeInstagramTokenRef(igToken, nextProvider),
              grantedScopes: igAsset.grantedScopes,
              ...(igAsset.tokenExpiresAt || sessionMeta?.tokenExpiresAt
                ? { tokenExpiresAt: igAsset.tokenExpiresAt || sessionMeta?.tokenExpiresAt }
                : {}),
              ...(nextHistory.length > 0 ? { connectionHistory: nextHistory } : {}),
              accessToken: igToken,
              capabilitiesSnapshot: igSnapshot,
              lastHealthCheck: {
                status: igHealth.status,
                detail: igHealth.detail,
                checkedAt: now,
              },
              updatedAt: now,
            };
          }
          if (waAsset && waToken) {
            const waHealth = resolveHealthStatus(waAsset, true);
            const waSnapshot = evaluateMetaChannelCapabilitySnapshot({
              channel: "whatsapp",
              provider: "meta",
              assetId: waAsset.assetId,
              assetName: waAsset.verifiedName || waAsset.handle || waAsset.name,
              tokenStatus: "valid",
              tokenExpiresAt: waAsset.tokenExpiresAt ?? sessionMeta?.tokenExpiresAt,
              dataAccessExpiresAt: sessionMeta?.dataAccessExpiresAt,
              grantedScopes: waAsset.grantedScopes,
              declinedScopes: waAsset.declinedScopes,
              checkedAt: now,
            });
            next.whatsapp = {
              connected: true,
              connectionMode: "oauth",
              phoneNumberId: waAsset.assetId,
              ...(waAsset.wabaId ? { wabaId: waAsset.wabaId } : {}),
              ...(waAsset.parentBusinessId ? { businessId: waAsset.parentBusinessId } : {}),
              ...(waAsset.appId || sessionMeta?.appId || metaAppId
                ? { appId: waAsset.appId || sessionMeta?.appId || metaAppId }
                : {}),
              ...(waAsset.configId || sessionMeta?.configId
                ? { configId: waAsset.configId || sessionMeta?.configId }
                : {}),
              tokenType:
                sessionMeta?.tokenType === "system_user_token"
                  ? "system_user_token"
                  : "meta_user_token",
              displayPhone: waAsset.handle || waAsset.name,
              accessToken: waToken,
              capabilitiesSnapshot: waSnapshot,
              lastHealthCheck: {
                status: waHealth.status,
                detail: waHealth.detail,
                checkedAt: now,
              },
              updatedAt: now,
            };
          }
          return next;
        });

        if (waAsset?.handle) {
          await updateStorefrontPhoneForUser(user.id, waAsset.handle);
        }
      }

      if (sessionMeta) {
        await markMetaDiscoverySessionConfirmed({
          userId: user.id,
          sessionId: sessionMeta.id,
          confirmedAssetIds: selected.map((a) => a.assetId),
        });
      }

      const overview = await getTenantMetaConnectionsOverview(user.id);
      const healthProof = selected.map((a) => ({
        assetId: a.assetId,
        assetType: a.assetType,
        name: a.name,
        subscribed: Boolean(subscriptionResults[a.assetId]?.ok),
        ...(subscriptionResults[a.assetId]?.error
          ? { subscriptionError: subscriptionResults[a.assetId]?.error }
          : {}),
        declinedScopes: a.declinedScopes,
        missingTasks: a.missingTasks ?? [],
        checkedAt: now,
      }));
      return deps.jsonResponse({
        ok: true,
        ...(sessionMeta ? { sessionId: sessionMeta.id } : {}),
        overview,
        subscriptionResults,
        healthProof,
      });
    } catch (err) {
      if ((err as { name?: string })?.name === "PostgresRequiredError") throw err;
      const raw = err instanceof Error ? err.message : "Could not confirm Meta asset connection.";
      const safe = redactSensitiveDiagnosticText(raw).slice(0, 220);
      if (raw.includes("23505") || raw.toLowerCase().includes("duplicate key")) {
        return deps.jsonResponse(
          {
            error: "One of these Meta assets is already connected to another Selliboo workspace.",
            code: "meta_asset_conflict",
          },
          409,
        );
      }
      return deps.jsonResponse(
        {
          error: `Could not complete Meta connection: ${safe}`,
          code: "meta_persistence_failed",
        },
        500,
      );
    }
  }

  if (pathname === "/api/meta/webhooks/health" && method === "GET") {
    const requestOrigin = url.origin.startsWith("http") ? url.origin : "https://selliboo.com.ng";
    const report = await buildTenantMetaWebhookHealthReport({
      userId: user.id,
      baseOrigin: requestOrigin,
    });
    return deps.jsonResponse({ ok: true, ...report });
  }

  if (
    (pathname === "/api/meta/assets/subscribe" ||
      pathname === "/api/meta/assets/repair" ||
      pathname === "/api/meta/webhooks/reconcile") &&
    method === "POST"
  ) {
    let rawBody: unknown = undefined;
    try {
      const text = await request.text();
      if (text.trim()) rawBody = JSON.parse(text);
    } catch {
      return deps.jsonResponse({ error: "Invalid JSON payload." }, 400);
    }
    const parsed = ReconcileWebhooksSchema.safeParse(rawBody);
    if (!parsed.success) {
      return deps.jsonResponse(
        { error: parsed.error.issues[0]?.message || "Invalid webhook reconcile options." },
        400,
      );
    }
    const isRepair = pathname === "/api/meta/assets/repair";
    const { results, overview: nextOverview } = await reconcileTenantMetaWebhookSubscriptions({
      userId: user.id,
      assetIds: parsed.data?.assetIds,
      force: parsed.data?.force ?? isRepair,
      readbackOnly: parsed.data?.readbackOnly ?? false,
      maxTransientRetries: isRepair ? 1 : 0,
      retryDelayMs: 50,
    });
    const requestOrigin = url.origin.startsWith("http") ? url.origin : "https://selliboo.com.ng";
    const healthReport = await buildTenantMetaWebhookHealthReport({
      userId: user.id,
      baseOrigin: requestOrigin,
    });
    return deps.jsonResponse({
      ok: true,
      results,
      overview: {
        ...nextOverview,
        webhookCallbacks: healthReport.callbacks,
      },
      webhookHealth: healthReport,
    });
  }

  if (pathname === "/api/meta/assets/disconnect" && method === "POST") {
    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return deps.jsonResponse({ error: "Invalid JSON payload." }, 400);
    }
    const parsed = DisconnectAssetSchema.safeParse(rawBody);
    if (!parsed.success) {
      return deps.jsonResponse(
        { error: parsed.error.issues[0]?.message || "Invalid disconnect payload." },
        400,
      );
    }
    const { assetType, assetId } = parsed.data;
    const channels = await getTenantChannels(user.id);
    const overview = await getTenantMetaConnectionsOverview(user.id);
    const matchedAsset = overview.assets.find(
      (a) => a.assetId === assetId && a.assetType === assetType,
    );
    const channelToken =
      assetType === "facebook_page" && channels?.facebook?.pageId === assetId
        ? channels.facebook.accessToken
        : assetType === "instagram_account" && channels?.instagram?.accountId === assetId
          ? channels.instagram.accessToken
          : assetType === "whatsapp_waba" && channels?.whatsapp?.phoneNumberId === assetId
            ? channels.whatsapp.accessToken
            : undefined;
    const wabaId =
      assetType === "whatsapp_waba"
        ? matchedAsset?.wabaId ||
          (channels?.whatsapp?.phoneNumberId === assetId ? channels.whatsapp.wabaId : undefined)
        : undefined;
    const provider =
      matchedAsset?.provider ||
      (assetType === "instagram_account" && channels?.instagram?.authProvider === "instagram_login"
        ? "instagram_direct"
        : undefined);

    if (!matchedAsset && !channelToken) {
      return deps.jsonResponse(
        { error: "Asset not found in this workspace.", code: "asset_not_found" },
        404,
      );
    }

    const unsubResult = await safeUnsubscribeMetaAssetOnDisconnect({
      userId: user.id,
      assetType,
      assetId,
      wabaId,
      provider,
      token: channelToken,
      appId: matchedAsset?.appId,
    });

    await upsertTenantChannels(user.id, (cur) => {
      const next = { ...cur };
      if (assetType === "facebook_page" && next.facebook?.pageId === assetId) {
        delete next.facebook;
      } else if (assetType === "instagram_account" && next.instagram?.accountId === assetId) {
        delete next.instagram;
      } else if (assetType === "whatsapp_waba" && next.whatsapp?.phoneNumberId === assetId) {
        delete next.whatsapp;
      }
      return next;
    });

    const nextOverview = await getTenantMetaConnectionsOverview(user.id);
    return deps.jsonResponse({
      ok: true,
      unsubscribe: unsubResult,
      overview: nextOverview,
    });
  }

  if (pathname === "/api/meta/embedded-signup/config" && method === "GET") {
    const metaAppId = process.env["META_APP_ID"]?.trim() || "";
    const metaAppSecret = process.env["META_APP_SECRET"]?.trim() || "";
    const desc = resolveMetaLoginConfig("whatsapp_embedded", { strict: false });
    return deps.jsonResponse({
      configured: Boolean(metaAppId && metaAppSecret),
      hasEmbeddedConfigId: desc.configured,
      appId: metaAppId || null,
      configId: desc.configId || null,
      envVarUsed: desc.envVarUsed,
      tokenType: desc.tokenType,
      flowIntent: desc.flowIntent,
      coexistenceEligible: desc.coexistenceEligible,
      apiVersion: desc.apiVersion,
      requiredScopes: [
        "whatsapp_business_management",
        "whatsapp_business_messaging",
        "business_management",
      ],
    });
  }

  if (pathname === "/api/meta/embedded-signup/complete" && method === "POST") {
    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return deps.jsonResponse({ error: "Invalid JSON payload." }, 400);
    }
    const parsed = EmbeddedSignupCompleteSchema.safeParse(rawBody);
    if (!parsed.success) {
      return deps.jsonResponse(
        { error: parsed.error.issues[0]?.message || "Invalid WhatsApp Embedded Signup payload." },
        400,
      );
    }
    const d = parsed.data;
    const now = new Date().toISOString();

    if (d.coexistenceMode && !isWhatsAppCoexistenceEligible()) {
      return deps.jsonResponse(
        {
          error:
            "WhatsApp Business App coexistence mode is not enabled on this server configuration.",
          code: "wa_coexistence_ineligible",
        },
        400,
      );
    }

    if (d.configId && !isValidMetaLoginConfigId(d.configId)) {
      return deps.jsonResponse(
        {
          error: "Provided configId must be a numeric Meta Embedded Signup configuration ID.",
          code: "invalid_config_id",
        },
        400,
      );
    }

    let resolvedWabaId = d.wabaId.trim();
    let resolvedPhoneNumberId = d.phoneNumberId.trim();

    if (resolvedPhoneNumberId) {
      const conflict = await findOtherTenantUsingWhatsAppPhone(resolvedPhoneNumberId, user.id);
      if (conflict) {
        return deps.jsonResponse(
          {
            error: `WhatsApp phone number ${d.displayPhone || resolvedPhoneNumberId} is already connected to another Selliboo workspace.`,
            code: "meta_asset_conflict",
          },
          409,
        );
      }
    }

    const metaAppId = process.env["META_APP_ID"]?.trim() || "";
    const metaAppSecret = process.env["META_APP_SECRET"]?.trim() || "";
    const resolvedCfg = resolveMetaLoginConfig("whatsapp_embedded", { strict: false });
    const effectiveConfigId = d.configId || resolvedCfg.configId || undefined;
    let token = "";

    if (d.code) {
      if (!metaAppId || !metaAppSecret) {
        return deps.jsonResponse(
          {
            error: "META_APP_ID and META_APP_SECRET must be configured to exchange signup codes.",
            code: "meta_oauth_not_configured",
          },
          400,
        );
      }
      try {
        const tokenParams = new URLSearchParams({
          client_id: metaAppId,
          client_secret: metaAppSecret,
          code: d.code,
        });
        const tokenRes = await fetch(
          `https://graph.facebook.com/${META_GRAPH_API_VERSION}/oauth/access_token?${tokenParams.toString()}`,
        );
        const tokenJson = (await tokenRes.json()) as {
          access_token?: string;
          error?: { message?: string; code?: number };
        };
        if (!tokenRes.ok || !tokenJson.access_token) {
          return deps.jsonResponse(
            {
              error: redactSensitiveDiagnosticText(
                tokenJson.error?.message ||
                  `WhatsApp Embedded Signup code exchange failed (HTTP ${tokenRes.status}).`,
              ),
              code: "meta_code_exchange_failed",
            },
            400,
          );
        }
        token = tokenJson.access_token;
      } catch (err) {
        return deps.jsonResponse(
          {
            error: redactSensitiveDiagnosticText(
              err instanceof Error
                ? err.message
                : "Could not complete WhatsApp Embedded Signup code exchange.",
            ),
            code: "meta_code_exchange_failed",
          },
          502,
        );
      }
    }

    // Auto-resolve missing WABA ID or Phone Number ID from exchanged Embedded Signup token when Meta omits them (e.g. FINISH_ONLY_WABA)
    if (token && (!resolvedWabaId || !resolvedPhoneNumberId)) {
      if (!resolvedWabaId && metaAppId && metaAppSecret) {
        const introspected = await introspectMetaAccessToken({
          accessToken: token,
          provider: "meta",
          fallbackGrantedScopes: [
            "whatsapp_business_management",
            "whatsapp_business_messaging",
            "business_management",
          ],
        }).catch(() => null);
        for (const gs of introspected?.granularScopes ?? []) {
          if (
            gs.scope === "whatsapp_business_management" ||
            gs.scope === "whatsapp_business_messaging"
          ) {
            const target = gs.targetIds?.find((id) => Boolean(String(id || "").trim()));
            if (target) {
              resolvedWabaId = target.trim();
              break;
            }
          }
        }
      }
      if (resolvedWabaId && !resolvedPhoneNumberId) {
        try {
          const phonesRes = await fetch(
            `https://graph.facebook.com/${META_GRAPH_API_VERSION}/${encodeURIComponent(resolvedWabaId)}/phone_numbers?fields=id,display_phone_number,verified_name,quality_rating`,
            { headers: { Authorization: `Bearer ${token}` } },
          );
          const phonesJson = (await phonesRes.json()) as {
            data?: Array<{ id?: string; display_phone_number?: string; verified_name?: string }>;
          };
          const firstPhone = phonesJson.data?.find((p) => Boolean(p.id));
          if (firstPhone?.id) {
            resolvedPhoneNumberId = firstPhone.id.trim();
          }
        } catch {
          // Handled below if still missing
        }
      }
    }

    if (!resolvedWabaId || !resolvedPhoneNumberId) {
      return deps.jsonResponse(
        {
          error:
            "Meta completed the login step, but did not return a WhatsApp Business phone number yet. Finish adding/verifying your phone number in Meta WhatsApp Manager or enter your WABA ID and Phone Number ID below.",
          code: "wa_asset_ids_missing",
        },
        400,
      );
    }

    if (!d.phoneNumberId.trim()) {
      const conflictAfterResolve = await findOtherTenantUsingWhatsAppPhone(
        resolvedPhoneNumberId,
        user.id,
      );
      if (conflictAfterResolve) {
        return deps.jsonResponse(
          {
            error: `WhatsApp phone number ${d.displayPhone || resolvedPhoneNumberId} is already connected to another Selliboo workspace.`,
            code: "meta_asset_conflict",
          },
          409,
        );
      }
    }

    if (
      matchesPlatformWhatsAppCredential({
        accessToken: token || undefined,
        phoneNumberId: resolvedPhoneNumberId,
      }).matchesAny
    ) {
      return deps.jsonResponse(
        {
          error:
            "Platform operational WhatsApp credentials cannot be connected to a merchant workspace. Use your own WhatsApp Business Account credentials.",
          code: "wa_platform_credential_forbidden",
        },
        400,
      );
    }

    let resolvedDisplayPhone = d.displayPhone || "";
    let resolvedVerifiedName = d.verifiedName || "";
    let resolvedQualityRating: string | undefined;
    let phoneCheck: { ok: boolean; error?: string } = {
      ok: false,
      error: "No access token available to verify phone number.",
    };
    let subscriptionResult: {
      ok: boolean;
      status?: string;
      subscribedFields: string[];
      error?: string | undefined;
    } = {
      ok: false,
      status: "failed",
      subscribedFields: ["messages"],
      error: "No access token available to subscribe WABA webhooks.",
    };
    let registrationResult: {
      attempted: boolean;
      ok?: boolean;
      skippedReason?: string;
      error?: string;
    } = {
      attempted: false,
      ...(d.coexistenceMode && d.registerPin
        ? { skippedReason: "Skipped Cloud API PIN registration while Coexistence mode is active." }
        : {}),
    };

    if (token) {
      // 1. Verify phone number identity, WABA cohesion, and quality rating as one credential set
      const verifyRes = await verifyRemoteWhatsAppCredentialSet({
        accessToken: token,
        phoneNumberId: resolvedPhoneNumberId,
        expectedWabaId: resolvedWabaId,
        apiVersion: META_GRAPH_API_VERSION,
      });
      if (verifyRes.responseHeaders) {
        await recordMetaResponseRateHeaders(verifyRes.responseHeaders);
      }
      if (verifyRes.ok) {
        phoneCheck = { ok: true };
        if (verifyRes.displayPhone) resolvedDisplayPhone = verifyRes.displayPhone;
        if (verifyRes.verifiedName) resolvedVerifiedName = verifyRes.verifiedName;
        if (verifyRes.qualityRating) resolvedQualityRating = verifyRes.qualityRating;
      } else if (
        verifyRes.code === "wa_platform_credential_forbidden" ||
        verifyRes.code === "wa_credential_set_mismatch"
      ) {
        return deps.jsonResponse(
          {
            error: verifyRes.error,
            code: verifyRes.code,
          },
          400,
        );
      } else {
        phoneCheck = {
          ok: false,
          error: verifyRes.error,
        };
      }

      // 2. Subscribe app to WABA webhooks (with readback & drift persistence)
      subscriptionResult = await subscribeMetaAssetWebhook({
        asset: {
          id: `asset_wa_${resolvedPhoneNumberId}`,
          userId: user.id,
          assetId: resolvedPhoneNumberId,
          wabaId: resolvedWabaId,
          assetType: "whatsapp_waba",
          provider: "whatsapp_embedded",
          name: d.wabaName || resolvedVerifiedName || `WABA ${resolvedWabaId}`,
          tasks: ["MANAGE", "MESSAGING"],
          grantedScopes: [
            "whatsapp_business_management",
            "whatsapp_business_messaging",
            "business_management",
          ],
          declinedScopes: [],
          coexistenceMode: d.coexistenceMode,
          ...(metaAppId ? { appId: metaAppId } : {}),
          selected: true,
          state: "discovered",
          apiVersion: META_GRAPH_API_VERSION,
          updatedAt: now,
        },
        token,
      });

      // 3. Register Cloud API phone number when PIN provided and NOT coexistence
      if (d.registerPin && !d.coexistenceMode) {
        registrationResult = { attempted: true };
        try {
          const regRes = await fetch(
            `https://graph.facebook.com/${META_GRAPH_API_VERSION}/${encodeURIComponent(resolvedPhoneNumberId)}/register`,
            {
              method: "POST",
              headers: {
                Authorization: `Bearer ${token}`,
                "content-type": "application/json",
              },
              body: JSON.stringify({
                messaging_product: "whatsapp",
                pin: d.registerPin,
              }),
            },
          );
          await recordMetaResponseRateHeaders(regRes.headers);
          const regJson = (await regRes.json()) as {
            success?: boolean;
            error?: { message?: string };
          };
          if (regRes.ok && regJson.success !== false) {
            registrationResult = { attempted: true, ok: true };
          } else {
            registrationResult = {
              attempted: true,
              ok: false,
              error: redactSensitiveDiagnosticText(
                regJson.error?.message || `Phone registration returned HTTP ${regRes.status}`,
              ),
            };
          }
        } catch (err) {
          registrationResult = {
            attempted: true,
            ok: false,
            error: redactSensitiveDiagnosticText(
              err instanceof Error ? err.message : "Could not reach WhatsApp register endpoint.",
            ),
          };
        }
      }
    }

    const grantedWaScopes = [
      "whatsapp_business_management",
      "whatsapp_business_messaging",
      "business_management",
    ];
    const fullyHealthy =
      Boolean(token) &&
      phoneCheck.ok &&
      subscriptionResult.ok &&
      (!registrationResult.attempted || Boolean(registrationResult.ok));

    const healthDetailParts: string[] = [];
    if (!token) {
      healthDetailParts.push("Saved WABA identifiers without an active access token.");
    } else if (fullyHealthy) {
      healthDetailParts.push(
        d.coexistenceMode
          ? `WhatsApp Embedded Signup verified (Coexistence active · SMB App + Cloud API)`
          : `WhatsApp Embedded Signup verified (${resolvedVerifiedName || resolvedDisplayPhone || resolvedPhoneNumberId})`,
      );
    } else {
      if (!phoneCheck.ok) healthDetailParts.push(`Phone check: ${phoneCheck.error}`);
      if (!subscriptionResult.ok)
        healthDetailParts.push(`Webhook subscription: ${subscriptionResult.error}`);
      if (registrationResult.attempted && !registrationResult.ok) {
        healthDetailParts.push(`Registration: ${registrationResult.error}`);
      }
    }

    const waSnapshot = evaluateMetaChannelCapabilitySnapshot({
      channel: "whatsapp",
      provider: "meta",
      assetId: resolvedPhoneNumberId,
      assetName: resolvedVerifiedName || resolvedDisplayPhone || resolvedPhoneNumberId,
      tokenStatus: token ? (phoneCheck.ok ? "valid" : "unverified") : "missing",
      grantedScopes: token ? grantedWaScopes : [],
      declinedScopes: [],
      optedInCapabilities: ["wa_connect", "wa_messaging"] as MetaCapabilityId[],
      checkedAt: now,
    });

    try {
      await upsertDiscoveredMetaAssets({
        userId: user.id,
        provider: "whatsapp_embedded",
        grantedScopes: token ? grantedWaScopes : [],
        assets: [
          {
            id: `asset_wa_${resolvedPhoneNumberId}`,
            assetId: resolvedPhoneNumberId,
            wabaId: resolvedWabaId,
            assetType: "whatsapp_waba",
            provider: "whatsapp_embedded",
            name: d.wabaName || resolvedVerifiedName || `WABA ${resolvedWabaId}`,
            handle: resolvedDisplayPhone || resolvedPhoneNumberId,
            parentBusinessId: d.businessId || resolvedWabaId,
            ...(metaAppId ? { appId: metaAppId } : {}),
            ...(effectiveConfigId ? { configId: effectiveConfigId } : {}),
            tokenType:
              resolvedCfg.tokenType === "system_user_token" ? "system_user_token" : "meta_user_token",
            tasks: ["MANAGE", "MESSAGING"],
            selected: true,
            state: fullyHealthy ? "subscribed_healthy" : "discovered",
            coexistenceMode: d.coexistenceMode,
            ...(resolvedVerifiedName ? { verifiedName: resolvedVerifiedName } : {}),
            ...(resolvedQualityRating ? { qualityRating: resolvedQualityRating } : {}),
            apiVersion: META_GRAPH_API_VERSION,
            lastCheckedAt: now,
            ...(token ? { rawToken: token } : {}),
          },
        ],
      });

      if (!token) {
        await setAssetSubscriptionHealth({
          userId: user.id,
          assetId: resolvedPhoneNumberId,
          assetType: "whatsapp_waba",
          providerKey: "whatsapp_waba",
          targetId: resolvedWabaId,
          subscriptionScope: "waba",
          status: "failed",
          subscribedFields: [],
          desiredFields: subscriptionResult.subscribedFields,
          actualFields: [],
          healthy: false,
          ...(subscriptionResult.error ? { lastError: subscriptionResult.error } : {}),
        });
      }

      await upsertTenantChannels(user.id, (cur) => ({
        ...cur,
        whatsapp: {
          connected: true,
          connectionMode: "oauth",
          phoneNumberId: resolvedPhoneNumberId,
          wabaId: resolvedWabaId,
          ...(d.businessId ? { businessId: d.businessId } : {}),
          ...(metaAppId ? { appId: metaAppId } : {}),
          ...(effectiveConfigId ? { configId: effectiveConfigId } : {}),
          tokenType:
            resolvedCfg.tokenType === "system_user_token" ? "system_user_token" : "meta_user_token",
          coexistenceMode: d.coexistenceMode,
          displayPhone: resolvedDisplayPhone || resolvedVerifiedName || resolvedPhoneNumberId,
          ...(token ? { accessToken: token } : {}),
          capabilitiesSnapshot: waSnapshot,
          lastHealthCheck: {
            status: fullyHealthy ? "healthy" : "warning",
            detail: healthDetailParts.join(" · "),
            checkedAt: now,
          },
          updatedAt: now,
        },
      }));

      if (resolvedDisplayPhone) {
        await updateStorefrontPhoneForUser(user.id, resolvedDisplayPhone);
      }

      const overview = await getTenantMetaConnectionsOverview(user.id);
      return deps.jsonResponse({
        ok: true,
        coexistenceMode: d.coexistenceMode,
        appId: metaAppId || null,
        configId: effectiveConfigId || null,
        wabaId: resolvedWabaId,
        phoneNumberId: resolvedPhoneNumberId,
        subscriptionResult,
        registrationResult,
        healthProof: {
          status: fullyHealthy ? "healthy" : "warning",
          tokenPresent: Boolean(token),
          phoneVerified: phoneCheck.ok,
          ...(phoneCheck.error ? { phoneError: phoneCheck.error } : {}),
          webhookSubscribed: subscriptionResult.ok,
          ...(subscriptionResult.error ? { subscriptionError: subscriptionResult.error } : {}),
          displayPhone: resolvedDisplayPhone || null,
          verifiedName: resolvedVerifiedName || null,
          qualityRating: resolvedQualityRating || null,
          checkedAt: now,
        },
        overview,
      });
    } catch (err) {
      if ((err as { name?: string })?.name === "PostgresRequiredError") throw err;
      const raw = err instanceof Error ? err.message : "Could not save WhatsApp Embedded Signup connection.";
      const safe = redactSensitiveDiagnosticText(raw).slice(0, 220);
      if (raw.includes("23505") || raw.toLowerCase().includes("duplicate key")) {
        return deps.jsonResponse(
          {
            error: `WhatsApp phone number ${resolvedDisplayPhone || resolvedPhoneNumberId} is already connected to another Selliboo workspace.`,
            code: "meta_asset_conflict",
          },
          409,
        );
      }
      return deps.jsonResponse(
        {
          error: `Could not save WhatsApp connection: ${safe}`,
          code: "wa_persistence_failed",
        },
        500,
      );
    }
  }

  // ── M02: Scoped Customer Profile Cache, Policy Window & Human Agent ────────
  if (pathname === "/api/meta/inbox/profile" && method === "GET") {
    const providerParam = (url.searchParams.get("provider") || "facebook").toLowerCase();
    const provider: "facebook" | "instagram" | "whatsapp" =
      providerParam === "instagram"
        ? "instagram"
        : providerParam === "whatsapp"
          ? "whatsapp"
          : "facebook";
    const customerName = url.searchParams.get("customerName")?.trim() || "Customer";
    const explicitId = url.searchParams.get("scopedUserId")?.trim() || "";
    const conversationId = url.searchParams.get("conversationId")?.trim() || undefined;
    const customerIdentityId = url.searchParams.get("customerIdentityId")?.trim() || undefined;
    const channels = await getTenantChannels(user.id);
    const connectedAssetId = getConnectedChannelAssetId(channels, provider);
    const resolution = await resolveTenantExternalContact({
      userId: user.id,
      channelOrProvider: provider,
      assetId: connectedAssetId,
      customerIdentityId,
      conversationId,
      explicitRecipientId: explicitId || undefined,
      customerName,
    });
    if (resolution.status === "ambiguous") {
      return deps.jsonResponse(
        {
          error: resolution.reason,
          code: resolution.code,
          candidateCount: resolution.candidateCount,
          candidates: resolution.candidates,
        },
        409,
      );
    }

    const assetId =
      provider === "instagram"
        ? channels?.instagram?.accountId || "ig_unconnected"
        : provider === "whatsapp"
          ? channels?.whatsapp?.phoneNumberId || "wa_unconnected"
          : channels?.facebook?.pageId || "fb_unconnected";

    const fallbackSeed = conversationId
      ? `${user.id}:${provider}:${assetId}:conv:${conversationId}`
      : `${user.id}:${provider}:${assetId}:name:${customerName.toLowerCase()}`;
    const storedExternal =
      resolution.status === "resolved"
        ? resolution.recipientId
        : `scoped_${crypto.createHash("sha256").update(fallbackSeed).digest("hex").slice(0, 10)}`;

    let displayName = customerName;
    let username: string | undefined;
    let avatarUrl: string | undefined;

    if (
      provider !== "whatsapp" &&
      isAppFeatureApproved("businessAssetUserProfileAccess") &&
      explicitId
    ) {
      const tok =
        (await getMetaVaultToken({ userId: user.id, assetId })) ||
        (provider === "instagram"
          ? channels?.instagram?.accessToken
          : channels?.facebook?.accessToken);
      if (tok) {
        try {
          const base =
            provider === "instagram"
              ? getInstagramGraphApiBase(channels?.instagram)
              : "https://graph.facebook.com/v21.0";
          const res = await fetch(
            `${base}/${encodeURIComponent(storedExternal)}?fields=name,username,profile_pic`,
            { headers: { Authorization: `Bearer ${tok}` } },
          );
          await recordMetaResponseRateHeaders(res.headers);
          if (res.ok) {
            const prof = (await res.json()) as {
              name?: string;
              username?: string;
              profile_pic?: string;
            };
            if (prof.name) displayName = prof.name;
            if (prof.username) username = prof.username;
            if (prof.profile_pic) avatarUrl = prof.profile_pic;
          }
        } catch {
          // Graceful cached/scoped fallback
        }
      }
    }

    const profile = await getOrUpdateScopedContactProfile({
      userId: user.id,
      provider,
      assetId,
      scopedUserId: storedExternal,
      displayName,
      username,
      avatarUrl,
      forceRefresh: url.searchParams.get("refresh") === "1",
    });

    return deps.jsonResponse({ profile });
  }

  if (pathname === "/api/meta/inbox/policy" && method === "GET") {
    const channelRaw = url.searchParams.get("channel") || "Facebook";
    const channel: "Facebook" | "Instagram" | "WhatsApp" =
      channelRaw === "Instagram"
        ? "Instagram"
        : channelRaw === "WhatsApp"
          ? "WhatsApp"
          : "Facebook";
    const contactKey =
      url.searchParams.get("contactKey") || url.searchParams.get("customerName") || "";
    const lastCustomerMessageAt = url.searchParams.get("lastCustomerMessageAt") || undefined;
    const evaluation = await getConversationPolicyEvaluation({
      userId: user.id,
      channel,
      contactKey,
      lastCustomerMessageAt,
    });
    const history = await listHumanAgentReplies(user.id);
    return deps.jsonResponse({
      policy: evaluation,
      recentHumanAgentReplies: history.slice(0, 15),
    });
  }

  if (pathname === "/api/meta/inbox/human-agent-reply" && method === "POST") {
    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return deps.jsonResponse({ error: "Invalid JSON payload." }, 400);
    }
    const parsed = HumanAgentReplySchema.safeParse(rawBody);
    if (!parsed.success) {
      return deps.jsonResponse(
        { error: parsed.error.issues[0]?.message || "Invalid Human Agent reply request." },
        400,
      );
    }
    const d = parsed.data;
    const contactKey = d.contactKey || d.customerName;

    const gate = await checkUserMetaCapabilityGate({
      userId: user.id,
      assetType: d.channel === "Instagram" ? "instagram_account" : "facebook_page",
      requiredScopes:
        d.channel === "Instagram" ? ["instagram_manage_messages"] : ["pages_messaging"],
      requiredFeature: "humanAgent",
    });
    if (!gate.gate.allowed && gate.gate.error) {
      return deps.jsonResponse(
        { error: gate.gate.error.message, structuredError: gate.gate.error },
        403,
      );
    }

    const evaluation = await getConversationPolicyEvaluation({
      userId: user.id,
      channel: d.channel,
      contactKey,
      lastCustomerMessageAt: d.lastCustomerMessageAt,
    });
    if (
      evaluation.recommendedMode !== "human_agent" &&
      evaluation.recommendedMode !== "standard_reply"
    ) {
      const err = buildStructuredMetaError(
        evaluation.optedOut ? "POLICY_BLOCKED" : "FEATURE_NOT_APPROVED",
        evaluation.optedOut
          ? "Customer has opted out of Messenger/Instagram outreach."
          : evaluation.blockedReason?.message ||
              "Human Agent manual reply is not available outside the 7-day window.",
        evaluation.optedOut
          ? "Respect opt-out consent in Settings → Privacy & Consent."
          : "Only manual replies within 7 days of the last customer message are permitted for Human Agent.",
      );
      return deps.jsonResponse({ error: err.message, structuredError: err }, 403);
    }

    const channels = await getTenantChannels(user.id);
    const haProvider = d.channel === "Instagram" ? "instagram" : "facebook";
    const haResolution = await resolveTenantExternalContact({
      userId: user.id,
      channelOrProvider: haProvider,
      assetId: getConnectedChannelAssetId(channels, haProvider),
      customerIdentityId: d.customerIdentityId,
      conversationId: d.conversationId,
      explicitRecipientId: d.recipientId,
      customerName: d.customerName,
    });
    if (haResolution.status === "ambiguous") {
      return deps.jsonResponse(
        {
          ok: false,
          delivered: false,
          code: haResolution.code,
          error: haResolution.reason,
          candidateCount: haResolution.candidateCount,
          candidates: haResolution.candidates,
        },
        409,
      );
    }
    const recipientId = haResolution.status === "resolved" ? haResolution.recipientId : null;
    const token =
      d.channel === "Instagram"
        ? channels?.instagram?.accessToken
        : channels?.facebook?.accessToken;

    let delivered = false;
    let deliveryError: string | undefined;

    if (token && recipientId) {
      try {
        let sendUrl: string | null = null;
        if (d.channel === "Instagram") {
          const ig = channels?.instagram;
          const apiBase = getInstagramGraphApiBase(ig);
          if (ig?.authProvider === "instagram_login") {
            sendUrl = `${apiBase}/me/messages`;
          } else if (ig?.accountId?.trim()) {
            sendUrl = `${apiBase}/${encodeURIComponent(ig.accountId.trim())}/messages`;
          } else {
            deliveryError = "Instagram Business Account ID is missing for Facebook Login delivery.";
          }
        } else {
          const pageId = channels?.facebook?.pageId?.trim();
          if (pageId) {
            sendUrl = `https://graph.facebook.com/v21.0/${encodeURIComponent(pageId)}/messages`;
          } else {
            deliveryError = "Facebook Page ID is missing for Messenger delivery.";
          }
        }

        if (sendUrl) {
          const res = await fetch(sendUrl, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${token}`,
              "content-type": "application/json",
            },
            body: JSON.stringify({
              recipient: { id: recipientId },
              messaging_type: "MESSAGE_TAG",
              tag: "HUMAN_AGENT",
              message: { text: d.message },
            }),
          });
          await recordMetaResponseRateHeaders(res.headers);
          const json = (await res.json()) as { error?: { message?: string } };
          if (res.ok) {
            delivered = true;
          } else {
            deliveryError = json.error?.message || `Meta Graph HTTP ${res.status}`;
          }
        }
      } catch {
        deliveryError = "Could not reach Meta Messaging API.";
      }
    } else {
      deliveryError = "Recipient PSID/IGSID or channel token is not available yet.";
    }

    const auditEntry = await recordHumanAgentReply({
      userId: user.id,
      conversationId: contactKey,
      assetId:
        (d.channel === "Instagram" ? channels?.instagram?.accountId : channels?.facebook?.pageId) ||
        recipientId ||
        "asset_unlinked",
      provider: d.channel === "Instagram" ? "instagram" : "facebook",
      agentUserId: user.id,
      agentLabel: user.email || "merchant",
      supportReason: d.supportReason,
      messagePreview: d.message.slice(0, 120),
      deliveryStatus: delivered ? "sent" : "failed",
    });

    const db = deps.getUserScopedSupabaseClient(request);
    if (db) {
      try {
        const { data: convo } = await db
          .from("conversations")
          .select("id")
          .eq("user_id", user.id)
          .ilike("customer_name", d.customerName.trim())
          .limit(1)
          .maybeSingle();
        if (convo) {
          await db.from("messages").insert({
            user_id: user.id,
            conversation_id: convo.id,
            sender: "you",
            body: `[Human Agent] ${d.message}`,
          });
        }
      } catch {
        // Non-fatal
      }
    }

    return deps.jsonResponse({
      ok: true,
      delivered,
      ...(deliveryError ? { reason: deliveryError } : {}),
      auditEntry,
    });
  }

  // ── M03: Scheduled Posts Queue & Page Mentions ─────────────────────────────
  if (pathname === "/api/meta/scheduled-posts" && method === "GET") {
    const [posts, mentions, overview] = await Promise.all([
      listScheduledSocialPosts(user.id),
      listIncomingPageMentions(user.id),
      getTenantMetaConnectionsOverview(user.id),
    ]);
    return deps.jsonResponse({
      scheduledPosts: posts,
      incomingMentions: mentions,
      pageMentionsApproved: overview.featureFlags.pageMentions,
    });
  }

  if (pathname === "/api/meta/scheduled-posts" && method === "POST") {
    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return deps.jsonResponse({ error: "Invalid JSON payload." }, 400);
    }
    const parsed = CreateScheduledPostSchema.safeParse(rawBody);
    if (!parsed.success) {
      return deps.jsonResponse(
        { error: parsed.error.issues[0]?.message || "Invalid scheduled post payload." },
        400,
      );
    }
    const d = parsed.data;
    const schedTime = new Date(d.scheduledFor).getTime();
    if (!Number.isFinite(schedTime)) {
      return deps.jsonResponse({ error: "Provide a valid ISO timestamp for scheduledFor." }, 400);
    }

    const mentionIds = extractPageMentionIds(d.caption);
    if (mentionIds.length > 0 && !isAppFeatureApproved("pageMentions")) {
      const err = buildStructuredMetaError(
        "FEATURE_NOT_APPROVED",
        "Verified @[PAGE_ID] Page Mentions require Meta's Page Mentions feature approval.",
        "Remove @[PAGE_ID] tokens or wait until Page Mentions is approved.",
      );
      return deps.jsonResponse({ error: err.message, structuredError: err }, 403);
    }

    const mediaList: string[] = [];
    for (const raw of d.mediaUrls ?? (d.mediaUrl ? [d.mediaUrl] : [])) {
      const safe = resolveSafeExternalMediaUrl(raw, request.url, { allowLocalRelative: true });
      if (safe.ok && safe.url) mediaList.push(safe.url);
    }

    const record = await createScheduledSocialPost({
      userId: user.id,
      postId: `post_${crypto.randomUUID().slice(0, 10)}`,
      caption: d.caption,
      mediaType: d.mediaType,
      mediaUrls: mediaList,
      targets: d.targets,
      mentionPageIds: mentionIds,
      scheduledFor: new Date(schedTime).toISOString(),
      timezone: d.timezone || "Africa/Lagos",
      idempotencyKey: d.idempotencyKey,
    });

    return deps.jsonResponse({ scheduledPost: record }, 201);
  }

  const cancelSchedMatch = /^\/api\/meta\/scheduled-posts\/([^/]+)$/.exec(pathname);
  if (cancelSchedMatch?.[1] && method === "DELETE") {
    const updated = await updateScheduledSocialPost(
      user.id,
      decodeURIComponent(cancelSchedMatch[1]),
      { status: "cancelled" },
    );
    if (!updated) return deps.jsonResponse({ error: "Scheduled post not found." }, 404);
    return deps.jsonResponse({ ok: true, scheduledPost: updated });
  }

  if (pathname === "/api/meta/scheduled-posts/run-due" && method === "POST") {
    const [posts, channels] = await Promise.all([
      listScheduledSocialPosts(user.id),
      getTenantChannels(user.id),
    ]);
    const nowMs = Date.now();
    const due = posts.filter(
      (p) => p.status === "scheduled" && new Date(p.scheduledFor).getTime() <= nowMs,
    );
    const processed: Array<{ id: string; status: string; channelResults: unknown }> = [];

    for (const item of due) {
      await updateScheduledSocialPost(user.id, item.id, {
        status: "processing",
        attemptCount: item.attemptCount + 1,
      });
      const resolvedUrls: string[] = [];
      for (const m of item.mediaUrls) {
        const res = resolveSafeExternalMediaUrl(m, request.url);
        if (res.ok && res.url) resolvedUrls.push(res.url);
      }
      const results = await publishAcrossTargets({
        userId: user.id,
        channels,
        targets: item.targets,
        caption: item.caption,
        mediaType: item.mediaType,
        ...(resolvedUrls[0] ? { resolvedMediaUrl: resolvedUrls[0] } : {}),
        ...(resolvedUrls.length > 0 ? { resolvedMediaUrls: resolvedUrls } : {}),
      });
      const vals = Object.values(results);
      const anyOk = vals.some((r) => r.status === "published");
      const firstErr = vals.find((r) => r.error)?.error;
      const finalStatus = anyOk ? "published" : "failed";
      await updateScheduledSocialPost(user.id, item.id, {
        status: finalStatus,
        channelResults: results as Record<
          string,
          { status: string; remotePostId?: string; error?: string }
        >,
        ...(firstErr ? { lastError: firstErr } : {}),
      });
      processed.push({ id: item.id, status: finalStatus, channelResults: results });
    }

    return deps.jsonResponse({ ok: true, processedCount: processed.length, processed });
  }

  if (pathname === "/api/meta/mentions" && method === "GET") {
    const query = (url.searchParams.get("q") || "").trim();
    const qLower = query.toLowerCase().replace(/^@/, "");
    const [mentions, channels, overview] = await Promise.all([
      listIncomingPageMentions(user.id),
      getTenantChannels(user.id),
      getTenantMetaConnectionsOverview(user.id),
    ]);
    type MentionSuggestionOut = {
      id: string;
      name: string;
      category?: string;
      username?: string;
      pictureUrl?: string;
      source?: "search" | "url" | "connected";
    };
    const pages: MentionSuggestionOut[] = [];
    const seenIds = new Set<string>();
    const mentionsApproved = isAppFeatureApproved("pageMentions");
    let searchError: string | undefined;

    const pushSuggestion = (
      node: {
        id?: string;
        name?: string;
        category?: string;
        username?: string;
        picture?: { data?: { url?: string } };
      },
      source: "search" | "url" | "connected",
    ) => {
      if (!node.id || !node.name || seenIds.has(node.id)) return;
      seenIds.add(node.id);
      const rawPic = node.picture?.data?.url;
      const pictureUrl =
        typeof rawPic === "string" && rawPic.startsWith("https://") ? rawPic : undefined;
      pages.push({
        id: node.id,
        name: node.name,
        source,
        ...(node.category ? { category: node.category } : {}),
        ...(node.username ? { username: node.username } : {}),
        ...(pictureUrl ? { pictureUrl } : {}),
      });
    };

    const matchesQuery = (name: string, id: string, handle?: string) => {
      if (!qLower) return true;
      return (
        name.toLowerCase().includes(qLower) ||
        id.includes(qLower) ||
        (handle?.toLowerCase().includes(qLower) ?? false)
      );
    };

    const fbToken = channels?.facebook?.accessToken;
    if (query && fbToken && mentionsApproved) {
      // 1) Direct URL, @handle, or numeric ID lookup
      const directId = extractFacebookPageIdentifier(query);
      if (directId) {
        try {
          const directRes = await fetch(
            `https://graph.facebook.com/v21.0/${encodeURIComponent(directId)}?fields=id,name,category,username,picture.type(small){url}`,
            { headers: { Authorization: `Bearer ${fbToken}` } },
          );
          await recordMetaResponseRateHeaders(directRes.headers);
          if (directRes.ok) {
            const directJson = (await directRes.json()) as {
              id?: string;
              name?: string;
              category?: string;
              username?: string;
              picture?: { data?: { url?: string } };
            };
            if (directJson.id && directJson.name) {
              pushSuggestion(directJson, "url");
            }
          }
        } catch {
          // Non-fatal fallback to search
        }
      }

      // 2) Live Graph API Page search as user types letters
      // Note: Meta requires a User Access Token + Page Public Metadata Access for /pages/search.
      const searchToken =
        channels?.instagram?.authProvider === "meta" &&
        channels.instagram.tokenType === "meta_user_token" &&
        channels.instagram.accessToken
          ? channels.instagram.accessToken
          : fbToken;
      const searchQuery = query.replace(/^@/, "").trim();
      const looksLikeFullUrl =
        /^https?:\/\//i.test(query) || /^(?:www\.)?(?:facebook|fb)\.com\//i.test(query);
      if (searchQuery && !looksLikeFullUrl) {
        try {
          const res = await fetch(
            `https://graph.facebook.com/v21.0/pages/search?q=${encodeURIComponent(searchQuery)}&fields=id,name,category,username,picture.type(small){url}&limit=8`,
            { headers: { Authorization: `Bearer ${searchToken}` } },
          );
          await recordMetaResponseRateHeaders(res.headers);
          const json = (await res.json()) as {
            data?: Array<{
              id?: string;
              name?: string;
              category?: string;
              username?: string;
              picture?: { data?: { url?: string } };
            }>;
            error?: { code?: number; message?: string };
          };
          if (res.ok && Array.isArray(json.data)) {
            for (const p of json.data) {
              pushSuggestion(p, "search");
            }
          } else if (json.error?.message) {
            const rawMsg = json.error.message;
            const isAuthBlocked =
              /authorization error|requires.*page public metadata|permission/i.test(rawMsg) ||
              json.error.code === 10 ||
              json.error.code === 200 ||
              json.error.code === 100;
            searchError = isAuthBlocked
              ? "Searching other public Facebook Pages requires Meta approval for Page Public Metadata Access (and a Meta user token). You can still tag your connected Pages or use “Add by link instead”."
              : redactSensitiveDiagnosticText(rawMsg);
          }
        } catch {
          searchError = "Could not reach Facebook Page search right now.";
        }
      }
    }

    // 3) Include connected Facebook Page and any other discovered Pages owned by the merchant
    if (channels?.facebook?.pageId && !seenIds.has(channels.facebook.pageId)) {
      const ownName = channels.facebook.pageName || "Your connected Page";
      if (matchesQuery(ownName, channels.facebook.pageId)) {
        pages.unshift({
          id: channels.facebook.pageId,
          name: ownName,
          source: "connected",
        });
        seenIds.add(channels.facebook.pageId);
      }
    }

    for (const asset of overview.assets ?? []) {
      if (asset.assetType !== "facebook_page") continue;
      const name = asset.verifiedName || asset.name;
      if (!asset.assetId || !name || seenIds.has(asset.assetId)) continue;
      if (matchesQuery(name, asset.assetId, asset.handle)) {
        seenIds.add(asset.assetId);
        pages.push({
          id: asset.assetId,
          name,
          source: "connected",
          ...(asset.handle ? { username: asset.handle } : {}),
        });
      }
    }

    // 4) Include Pages that previously mentioned the merchant
    for (const m of mentions) {
      if (!m.authorId || !/^\d{5,25}$/.test(m.authorId) || !m.authorName) continue;
      if (seenIds.has(m.authorId)) continue;
      if (matchesQuery(m.authorName, m.authorId)) {
        seenIds.add(m.authorId);
        pages.push({
          id: m.authorId,
          name: m.authorName,
          source: "search",
        });
      }
    }

    return deps.jsonResponse({
      mentions,
      pageSuggestions: pages,
      pageMentionsApproved: mentionsApproved,
      ...(searchError ? { searchError } : {}),
    });
  }

  if (pathname === "/api/meta/mentions/reply" && method === "POST") {
    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return deps.jsonResponse({ error: "Invalid JSON payload." }, 400);
    }
    const parsed = ReplyMentionSchema.safeParse(rawBody);
    if (!parsed.success) {
      return deps.jsonResponse({ error: "Provide a mentionId and reply message." }, 400);
    }
    const gate = await checkUserMetaCapabilityGate({
      userId: user.id,
      assetType: "facebook_page",
      requiredScopes: ["pages_manage_engagement", "pages_read_user_content"],
      requiredFeature: "pageMentions",
    });
    if (!gate.gate.allowed && gate.gate.error) {
      return deps.jsonResponse(
        { error: gate.gate.error.message, structuredError: gate.gate.error },
        403,
      );
    }
    const mentions = await listIncomingPageMentions(user.id);
    const target = mentions.find((m) => m.id === parsed.data.mentionId);
    if (!target) return deps.jsonResponse({ error: "Mention not found." }, 404);

    const channels = await getTenantChannels(user.id);
    let delivered = false;
    if (channels?.facebook?.accessToken) {
      try {
        const res = await fetch(
          `https://graph.facebook.com/v21.0/${encodeURIComponent(target.mentionPostId)}/comments`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${channels.facebook.accessToken}`,
              "content-type": "application/json",
            },
            body: JSON.stringify({ message: parsed.data.message }),
          },
        );
        await recordMetaResponseRateHeaders(res.headers);
        delivered = res.ok;
      } catch {
        delivered = false;
      }
    }
    const updated = await markIncomingPageMentionReplied(
      user.id,
      parsed.data.mentionId,
      parsed.data.message,
    );
    return deps.jsonResponse({ ok: true, delivered, mention: updated });
  }

  // ── M04: Paid Instant Forms & Encrypted Leads ──────────────────────────────
  if (pathname === "/api/meta/lead-forms" && method === "GET") {
    const [forms, leads] = await Promise.all([
      listMetaLeadForms(user.id),
      listPaidLeadsForUser(user.id),
    ]);
    return deps.jsonResponse({ forms, paidLeads: leads });
  }

  if (pathname === "/api/meta/lead-forms/sync" && method === "POST") {
    const gate = await checkUserMetaCapabilityGate({
      userId: user.id,
      assetType: "facebook_page",
      requiredScopes: ["leads_retrieval", "pages_read_engagement"],
      requiredTasks: ["MANAGE"],
    });
    if (!gate.gate.allowed && gate.gate.error) {
      return deps.jsonResponse(
        { error: gate.gate.error.message, structuredError: gate.gate.error },
        403,
      );
    }
    const channels = await getTenantChannels(user.id);
    const pageId = channels?.facebook?.pageId || gate.asset?.assetId || "";
    const token =
      (pageId ? await getMetaVaultToken({ userId: user.id, assetId: pageId }) : null) ||
      channels?.facebook?.accessToken ||
      "";
    if (!pageId || !token) {
      const err = buildStructuredMetaError(
        "ASSET_NOT_AUTHORIZED",
        "Connect and confirm a Facebook Page with leads_retrieval before syncing Instant Forms.",
        "Open Settings → Channels → Connect Meta.",
      );
      return deps.jsonResponse({ error: err.message, structuredError: err }, 400);
    }

    const syncedForms: Awaited<ReturnType<typeof upsertMetaLeadForms>> = [];
    try {
      const res = await fetch(
        `https://graph.facebook.com/v21.0/${encodeURIComponent(pageId)}/leadgen_forms?fields=id,name,status,leads_count,questions&limit=25`,
        { headers: { Authorization: `Bearer ${token}` } },
      );
      await recordMetaResponseRateHeaders(res.headers);
      const json = (await res.json()) as {
        data?: Array<{
          id?: string;
          name?: string;
          status?: string;
          leads_count?: number;
          questions?: Array<{ key?: string; type?: string; label?: string }>;
        }>;
        error?: { message?: string };
      };
      if (!res.ok) {
        return deps.jsonResponse(
          {
            error: json.error?.message || "Meta Graph API rejected leadgen_forms sync.",
          },
          400,
        );
      }
      const now = new Date().toISOString();
      const mapped: MetaLeadFormRecord[] = (json.data ?? [])
        .filter((f) => Boolean(f.id))
        .map((f) => ({
          id: `lf_${user.id}_${f.id}`,
          userId: user.id,
          pageId,
          pageName: channels?.facebook?.pageName || "Connected Facebook Page",
          formId: f.id!,
          formName: f.name || `Instant Form ${f.id}`,
          status: f.status === "ACTIVE" ? "ACTIVE" : "ARCHIVED",
          fieldMappings: [],
          retentionNoticeConfirmed: false,
          subscribed: false,
          leadsCount: f.leads_count ?? 0,
          createdAt: now,
          updatedAt: now,
        }));
      const saved = await upsertMetaLeadForms(user.id, mapped);
      return deps.jsonResponse({ ok: true, forms: saved });
    } catch {
      return deps.jsonResponse(
        { error: "Could not reach Facebook Graph API to fetch leadgen forms.", forms: syncedForms },
        502,
      );
    }
  }

  if (pathname === "/api/meta/lead-forms/mapping" && method === "PUT") {
    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return deps.jsonResponse({ error: "Invalid JSON payload." }, 400);
    }
    const parsed = LeadFormMappingSchema.safeParse(rawBody);
    if (!parsed.success) {
      return deps.jsonResponse({ error: "Invalid form field mapping payload." }, 400);
    }
    if (!parsed.data.retentionNoticeConfirmed) {
      return deps.jsonResponse(
        { error: "Confirm Meta Lead Ads data-use & retention policy before activating this form." },
        400,
      );
    }
    const updated = await updateLeadFormMapping({
      userId: user.id,
      formId: parsed.data.formId,
      fieldMappings: parsed.data.fieldMappings,
      retentionNoticeConfirmed: parsed.data.retentionNoticeConfirmed,
      subscribed: parsed.data.subscribed ?? true,
    });
    if (!updated) return deps.jsonResponse({ error: "Lead form not found." }, 404);
    return deps.jsonResponse({ ok: true, form: updated });
  }

  if (pathname === "/api/meta/lead-forms/backfill" && method === "POST") {
    let rawBody: { formId?: string } = {};
    try {
      rawBody = (await request.json()) as { formId?: string };
    } catch {
      rawBody = {};
    }
    const formId = (rawBody.formId || "").trim();
    if (!formId) return deps.jsonResponse({ error: "Specify formId to backfill." }, 400);

    const forms = await listMetaLeadForms(user.id);
    const targetForm = forms.find((f) => f.formId === formId);
    if (!targetForm) return deps.jsonResponse({ error: "Lead form not found." }, 404);

    const channels = await getTenantChannels(user.id);
    const token =
      (await getMetaVaultToken({ userId: user.id, assetId: targetForm.pageId })) ||
      channels?.facebook?.accessToken ||
      "";
    if (!token) {
      return deps.jsonResponse({ error: "Page token unavailable for backfill." }, 400);
    }

    let insertedCount = 0;
    try {
      const res = await fetch(
        `https://graph.facebook.com/v21.0/${encodeURIComponent(formId)}/leads?fields=id,created_time,ad_id,ad_name,campaign_id,campaign_name,field_data&limit=25`,
        { headers: { Authorization: `Bearer ${token}` } },
      );
      await recordMetaResponseRateHeaders(res.headers);
      const json = (await res.json()) as {
        data?: Array<{
          id?: string;
          ad_id?: string;
          ad_name?: string;
          campaign_id?: string;
          campaign_name?: string;
          field_data?: Array<{ name?: string; values?: string[] }>;
        }>;
        error?: { message?: string };
      };
      if (!res.ok) {
        return deps.jsonResponse(
          { error: json.error?.message || "Meta Graph API rejected lead backfill." },
          400,
        );
      }
      for (const item of json.data ?? []) {
        if (!item.id) continue;
        const answers = (item.field_data ?? []).map((fd) => ({
          question: fd.name || "field",
          answer: fd.values?.[0] || "",
        }));
        const fullName =
          answers.find((a) => a.question.toLowerCase().includes("name"))?.answer || "Meta Lead";
        const phone = answers.find((a) => a.question.toLowerCase().includes("phone"))?.answer;
        const email = answers.find((a) => a.question.toLowerCase().includes("email"))?.answer;
        const city = answers.find((a) => a.question.toLowerCase().includes("city"))?.answer;
        const outcome = await ingestPaidLeadRecord({
          userId: user.id,
          pageId: targetForm.pageId,
          formId: targetForm.formId,
          formName: targetForm.formName,
          leadgenId: item.id,
          adId: item.ad_id,
          adName: item.ad_name,
          campaignId: item.campaign_id,
          campaignName: item.campaign_name,
          fullName,
          phone,
          email,
          city,
          answers,
          marketingConsentGranted: targetForm.retentionNoticeConfirmed,
        });
        if (outcome.inserted) insertedCount += 1;
      }
    } catch {
      return deps.jsonResponse(
        { error: "Could not reach Facebook Graph API for lead backfill." },
        502,
      );
    }

    const paidLeads = await listPaidLeadsForUser(user.id);
    return deps.jsonResponse({ ok: true, insertedCount, paidLeads });
  }

  if (pathname === "/api/meta/paid-leads/ingest-manual" && method === "POST") {
    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return deps.jsonResponse({ error: "Invalid JSON payload." }, 400);
    }
    const parsed = IngestPaidLeadTestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return deps.jsonResponse({ error: "Invalid paid lead payload." }, 400);
    }
    const d = parsed.data;
    const channels = await getTenantChannels(user.id);
    const pageId = channels?.facebook?.pageId || "sandbox_page";
    const result = await ingestPaidLeadRecord({
      userId: user.id,
      pageId,
      formId: d.formId,
      formName: d.formName || `Instant Form ${d.formId}`,
      leadgenId: `lg_${crypto.randomUUID().slice(0, 12)}`,
      adName: d.adName,
      campaignName: d.campaignName,
      fullName: d.fullName,
      phone: d.phone,
      email: d.email,
      city: d.city,
      answers: [
        { question: "full_name", answer: d.fullName },
        ...(d.phone ? [{ question: "phone_number", answer: d.phone }] : []),
        ...(d.email ? [{ question: "email", answer: d.email }] : []),
        ...(d.city ? [{ question: "city", answer: d.city }] : []),
      ],
      marketingConsentGranted: d.marketingConsentGranted,
    });
    return deps.jsonResponse(result, result.inserted ? 201 : 200);
  }

  const revealMatch = /^\/api\/meta\/paid-leads\/([^/]+)\/reveal$/.exec(pathname);
  if (revealMatch?.[1] && method === "POST") {
    const leads = await listPaidLeadsForUser(user.id);
    const lead = leads.find((l) => l.id === decodeURIComponent(revealMatch[1]!));
    if (!lead) return deps.jsonResponse({ error: "Paid lead not found." }, 404);
    const decrypted = revealDecryptedPaidLeadContact(lead);
    return deps.jsonResponse({ ok: true, contact: decrypted });
  }

  const convertLeadMatch = /^\/api\/meta\/paid-leads\/([^/]+)\/convert$/.exec(pathname);
  if (convertLeadMatch?.[1] && method === "POST") {
    const db = deps.getUserScopedSupabaseClient(request);
    if (!db) return deps.jsonResponse({ error: "Authentication required." }, 401);
    const leadId = decodeURIComponent(convertLeadMatch[1]);
    const leads = await listPaidLeadsForUser(user.id);
    const lead = leads.find((l) => l.id === leadId);
    if (!lead) return deps.jsonResponse({ error: "Paid lead not found." }, 404);
    const contact = revealDecryptedPaidLeadContact(lead);

    let createOrder = false;
    try {
      const body = (await request.json()) as { createOrder?: boolean };
      createOrder = Boolean(body.createOrder);
    } catch {
      createOrder = false;
    }

    const noteLine = `[Meta Instant Form · ${lead.formName}]${lead.campaignName ? ` Campaign: ${lead.campaignName}` : ""}`;
    const { data: created, error: custErr } = await db
      .from("customers")
      .insert({
        user_id: user.id,
        name: lead.fullName.slice(0, 120),
        phone: contact.phone.slice(0, 40),
        channel: "Facebook Ads",
        notes: noteLine.slice(0, 2000),
        tags: ["Paid Lead", "Instant Form"],
      })
      .select("id")
      .single();
    if (custErr || !created) {
      return deps.jsonResponse(
        { error: custErr?.message || "Could not create CRM customer." },
        500,
      );
    }

    let orderNumber: number | undefined;
    if (createOrder) {
      const storefront = await getStorefrontByUserId(user.id);
      orderNumber = await getNextOrderNumberForUser(user.id);
      await db.from("orders").insert({
        user_id: user.id,
        order_number: orderNumber,
        customer_name: lead.fullName.slice(0, 120),
        items: `${lead.formName} Inquiry`,
        total: 0,
        status: "quoted",
        channel: "Facebook Ads",
      });
      await addPendingOrder({
        id: `plord_${crypto.randomUUID().slice(0, 10)}`,
        slug: storefront?.slug || "shop",
        userId: user.id,
        orderNumber,
        customerName: lead.fullName,
        customerPhone: contact.phone,
        ...(contact.email ? { customerEmail: contact.email } : {}),
        deliveryAddress: contact.city || "",
        itemsSummary: `${lead.formName} Inquiry`,
        total: 0,
        status: "awaiting",
        channel: "Facebook Ads",
        createdAt: new Date().toISOString(),
        syncedToSupabase: true,
      });
    }

    const updated = await markPaidLeadConverted({
      userId: user.id,
      paidLeadId: lead.id,
      customerId: created.id,
      orderNumber,
    });
    return deps.jsonResponse({ ok: true, lead: updated, customerId: created.id, orderNumber });
  }

  // ── M05: Messenger Utility Templates, Lifecycle Rules & Consent Ledger ──────
  if (pathname === "/api/meta/utility-templates" && method === "GET") {
    const [templates, rules, consents, dispatches, policyDecisions] = await Promise.all([
      listMessengerUtilityTemplates(user.id),
      listUtilityNotificationRules(user.id),
      listMessagingConsents(user.id),
      listUtilityDispatchRecords(user.id),
      listUtilityPolicyDecisions(user.id),
    ]);
    return deps.jsonResponse({
      librarySamples: MESSENGER_UTILITY_LIBRARY_SAMPLES,
      templates,
      rules,
      consents,
      dispatches,
      policyDecisions,
    });
  }

  if (pathname === "/api/meta/utility-templates" && method === "POST") {
    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return deps.jsonResponse({ error: "Invalid JSON payload." }, 400);
    }
    const parsed = UtilityTemplateCreateSchema.safeParse(rawBody);
    if (!parsed.success) {
      return deps.jsonResponse(
        { error: parsed.error.issues[0]?.message || "Invalid utility template." },
        400,
      );
    }
    const result = await createOrSubmitMessengerUtilityTemplate({
      userId: user.id,
      ...parsed.data,
    });
    if (!result.ok) {
      return deps.jsonResponse(
        {
          ok: false,
          error: result.error,
          ...(result.structuredError ? { structuredError: result.structuredError } : {}),
        },
        result.httpStatus,
      );
    }
    return deps.jsonResponse({ ok: true, template: result.template }, result.httpStatus);
  }

  if (pathname === "/api/meta/utility-templates/sync" && method === "POST") {
    let pageId: string | undefined;
    try {
      const rawBody = (await request.json().catch(() => ({}))) as { pageId?: string };
      if (typeof rawBody.pageId === "string" && rawBody.pageId.trim()) {
        pageId = rawBody.pageId.trim();
      }
    } catch {
      // Optional body
    }
    const syncRes = await syncMessengerUtilityTemplates(user.id, pageId);
    return deps.jsonResponse(
      {
        ok: syncRes.ok,
        pageId: syncRes.pageId,
        syncedFromMeta: syncRes.syncedFromMeta,
        count: syncRes.count,
        templates: syncRes.templates,
        message: syncRes.message,
        ...(syncRes.error ? { error: syncRes.error } : {}),
        ...(syncRes.structuredError ? { structuredError: syncRes.structuredError } : {}),
      },
      syncRes.httpStatus,
    );
  }

  if (pathname === "/api/meta/utility-templates/send" && method === "POST") {
    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return deps.jsonResponse({ error: "Invalid JSON payload." }, 400);
    }
    const parsed = SendUtilityTemplateSchema.safeParse(rawBody);
    if (!parsed.success) {
      return deps.jsonResponse(
        { error: parsed.error.issues[0]?.message || "Invalid utility template send request." },
        400,
      );
    }
    const result = await sendCompliantMessengerUtilityMessage({
      userId: user.id,
      ...parsed.data,
    });
    return deps.jsonResponse(
      {
        ok: result.ok,
        accepted: result.accepted,
        delivered: result.delivered,
        deliveryStatus: result.deliveryStatus,
        ...(result.providerMessageId ? { providerMessageId: result.providerMessageId } : {}),
        ...(result.providerRecipientId ? { providerRecipientId: result.providerRecipientId } : {}),
        ...(result.dispatch ? { dispatch: result.dispatch } : {}),
        ...(result.policyDecision ? { policyDecision: result.policyDecision } : {}),
        ...(result.code ? { code: result.code } : {}),
        ...(result.error ? { error: result.error, reason: result.error } : {}),
        ...(result.structuredError ? { structuredError: result.structuredError } : {}),
        ...(result.candidateCount !== undefined ? { candidateCount: result.candidateCount } : {}),
        ...(result.candidates !== undefined ? { candidates: result.candidates } : {}),
      },
      result.httpStatus,
    );
  }

  if (pathname === "/api/meta/utility-templates/rules" && method === "PUT") {
    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return deps.jsonResponse({ error: "Invalid JSON payload." }, 400);
    }
    const parsed = UtilityRuleSchema.safeParse(rawBody);
    if (!parsed.success) {
      return deps.jsonResponse({ error: "Invalid notification rule payload." }, 400);
    }
    if (parsed.data.enabled && parsed.data.provider === "messenger") {
      const [templates, channels] = await Promise.all([
        listMessengerUtilityTemplates(user.id),
        getTenantChannels(user.id),
      ]);
      const tpl = templates.find(
        (t) => t.name.toLowerCase() === parsed.data.templateName.trim().toLowerCase(),
      );
      if (!tpl) {
        const err = buildStructuredMetaError(
          "VALIDATION_FAILED",
          `Cannot enable rule for missing Messenger template "${parsed.data.templateName}".`,
          "Create and sync an APPROVED Messenger Utility template before enabling an automated trigger.",
        );
        await recordUtilityPolicyDecision(user.id, {
          action: "rule_update",
          templateName: parsed.data.templateName,
          outcome: "blocked_rule_violation",
          allowed: false,
          reason: err.message,
          structuredCode: err.code,
        });
        return deps.jsonResponse({ error: err.message, structuredError: err }, 400);
      }
      const eligibility = evaluateMessengerUtilityTemplateEligibility({
        template: tpl,
        connectedPageId: channels?.facebook?.pageId || undefined,
      });
      if (!eligibility.eligible) {
        const err = buildStructuredMetaError(
          "POLICY_BLOCKED",
          eligibility.reason,
          "Only remotely verified, APPROVED, non-promotional templates can be bound to automated utility rules.",
        );
        await recordUtilityPolicyDecision(user.id, {
          action: "rule_update",
          templateId: tpl.id,
          templateName: tpl.name,
          pageId: tpl.pageId,
          outcome: "blocked_rule_violation",
          allowed: false,
          reason: err.message,
          structuredCode: err.code,
        });
        return deps.jsonResponse({ error: err.message, structuredError: err }, 403);
      }
    }
    const rule = await upsertUtilityNotificationRule({
      userId: user.id,
      ...parsed.data,
    });
    return deps.jsonResponse({ ok: true, rule });
  }

  if (pathname === "/api/meta/consents" && (method === "GET" || method === "POST")) {
    if (method === "GET") {
      const consents = await listMessagingConsents(user.id);
      return deps.jsonResponse({ consents });
    }
    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return deps.jsonResponse({ error: "Invalid JSON payload." }, 400);
    }
    const parsed = ConsentToggleSchema.safeParse(rawBody);
    if (!parsed.success) {
      return deps.jsonResponse({ error: "Invalid consent record payload." }, 400);
    }
    const record = await setMessagingConsentRecord({
      userId: user.id,
      ...parsed.data,
    });
    return deps.jsonResponse({ ok: true, record });
  }

  // ── M06: Versioned Meta Insights (Separated from Paystack Sales) ───────────
  if (pathname === "/api/meta/insights" && method === "GET") {
    const snapshot = await getSocialInsightsSnapshot(user.id);
    return deps.jsonResponse(snapshot);
  }

  if (pathname === "/api/meta/insights/export" && method === "GET") {
    const snapshot = await getSocialInsightsSnapshot(user.id);
    const csv = buildSocialInsightsCsv(snapshot.rows);
    return new Response(csv, {
      status: 200,
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="selliboo-meta-insights-${new Date().toISOString().slice(0, 10)}.csv"`,
        "cache-control": "no-store",
      },
    });
  }

  if (pathname === "/api/meta/insights/sync" && method === "POST") {
    const channels = await getTenantChannels(user.id);
    const now = new Date().toISOString();
    const rows: MetaSocialInsightRow[] = [];

    const activeCatalog = META_INSIGHTS_METRIC_CATALOG.filter((m) => m.status === "supported");

    // Facebook Page Insights (fetched individually so one rejected metric cannot fail the others)
    if (
      channels?.facebook?.connected &&
      channels.facebook.pageId &&
      channels.facebook.accessToken
    ) {
      const fbMetrics = activeCatalog.filter((m) => m.platform === "facebook");
      const fbPageId = channels.facebook.pageId;
      const fbAccessToken = channels.facebook.accessToken;

      const fetchFbMetric = async (spec: (typeof fbMetrics)[number]): Promise<MetaSocialInsightRow> => {
        const periodsToTry = spec.period === "day" ? ["day"] : [spec.period, "day"];
        let numericVal: number | null = null;
        let syncErr: string | undefined;

        for (const period of periodsToTry) {
          try {
            const res = await fetch(
              `https://graph.facebook.com/v21.0/${encodeURIComponent(fbPageId)}/insights?metric=${encodeURIComponent(spec.key)}&period=${encodeURIComponent(period)}`,
              { headers: { Authorization: `Bearer ${fbAccessToken}` } },
            );
            await recordMetaResponseRateHeaders(res.headers);
            const json = (await res.json()) as {
              data?: Array<{
                name?: string;
                total_value?: { value?: unknown };
                values?: Array<{ value?: unknown }>;
              }>;
              error?: { message?: string };
            };
            if (res.ok && Array.isArray(json.data)) {
              const entry = json.data.find((d) => d.name === spec.key) ?? json.data[0];
              const lastVal = entry?.values?.[entry.values.length - 1]?.value;
              if (typeof lastVal === "number") {
                numericVal = lastVal;
              } else if (typeof entry?.total_value?.value === "number") {
                numericVal = entry.total_value.value;
              }
              syncErr = undefined;
              break;
            }
            const errMsg = json.error?.message || `HTTP ${res.status}`;
            syncErr = errMsg;
            if (!/\bperiod\b/i.test(errMsg)) {
              break;
            }
          } catch {
            syncErr = "Could not reach Facebook Insights Graph API";
            break;
          }
        }

        return {
          metricKey: spec.key,
          label: spec.label,
          platform: "facebook",
          assetId: fbPageId,
          value: numericVal,
          availability:
            numericVal === null ? "unavailable" : numericVal === 0 ? "zero" : "available",
          ...(syncErr ? { reason: redactSensitiveDiagnosticText(syncErr) } : {}),
          points: numericVal === null ? [] : [{ date: now.slice(0, 10), value: numericVal }],
          fetchedAt: now,
        };
      };

      const fbRows = await Promise.all(fbMetrics.map(fetchFbMetric));
      rows.push(...fbRows);
    }

    // Instagram Insights (fetched individually so one rejected metric cannot fail the others)
    if (
      channels?.instagram?.connected &&
      channels.instagram.accountId &&
      channels.instagram.accessToken
    ) {
      const igMetrics = activeCatalog.filter((m) => m.platform === "instagram");
      const igAccountId = channels.instagram.accountId;
      const igAccessToken = channels.instagram.accessToken;
      const igBase = getInstagramGraphApiBase(channels.instagram);

      const fetchIgMetric = async (spec: (typeof igMetrics)[number]): Promise<MetaSocialInsightRow> => {
        let numericVal: number | null = null;
        let syncErr: string | undefined;

        try {
          const res = await fetch(
            `${igBase}/${encodeURIComponent(igAccountId)}/insights?metric=${encodeURIComponent(spec.key)}&period=${encodeURIComponent(spec.period)}&metric_type=total_value`,
            { headers: { Authorization: `Bearer ${igAccessToken}` } },
          );
          await recordMetaResponseRateHeaders(res.headers);
          const json = (await res.json()) as {
            data?: Array<{
              name?: string;
              total_value?: { value?: number };
              values?: Array<{ value?: number }>;
            }>;
            error?: { message?: string };
          };
          if (res.ok && Array.isArray(json.data)) {
            const entry = json.data.find((d) => d.name === spec.key) ?? json.data[0];
            if (typeof entry?.total_value?.value === "number") {
              numericVal = entry.total_value.value;
            } else if (typeof entry?.values?.[0]?.value === "number") {
              numericVal = entry.values[0].value;
            }
          } else {
            syncErr = json.error?.message || `HTTP ${res.status}`;
          }
        } catch {
          syncErr = "Could not reach Instagram Insights Graph API";
        }

        return {
          metricKey: spec.key,
          label: spec.label,
          platform: "instagram",
          assetId: igAccountId,
          value: numericVal,
          availability:
            numericVal === null ? "unavailable" : numericVal === 0 ? "zero" : "available",
          ...(syncErr ? { reason: redactSensitiveDiagnosticText(syncErr) } : {}),
          points: numericVal === null ? [] : [{ date: now.slice(0, 10), value: numericVal }],
          fetchedAt: now,
        };
      };

      const igRows = await Promise.all(igMetrics.map(fetchIgMetric));
      rows.push(...igRows);
    }

    if (rows.length > 0) {
      await saveSocialInsightRows(user.id, rows);
    }
    const snapshot = await getSocialInsightsSnapshot(user.id);
    return deps.jsonResponse({ ok: true, ...snapshot });
  }

  async function resolveAdAccountVaultToken(
    userId: string,
    targetAdAccountId: string,
    adAssets: MetaAssetRecord[],
  ): Promise<string | null> {
    const numeric = getMetaAdAccountNumericId(targetAdAccountId);
    const candidateIds = [
      targetAdAccountId,
      ...(numeric ? [`act_${numeric}`, numeric] : []),
      ...adAssets.map((a) => a.assetId),
    ];
    const seen = new Set<string>();
    for (const id of candidateIds) {
      const clean = id.trim();
      if (!clean || seen.has(clean)) continue;
      seen.add(clean);
      const tok = await getMetaVaultToken({ userId, assetId: clean });
      if (tok) return tok;
    }
    return null;
  }

  async function syncUserAdAccountsFromGraph(userId: string, targetAdAccountId?: string) {
    const [overview, workspace] = await Promise.all([
      getTenantMetaConnectionsOverview(userId),
      getAdsWorkspaceForUser(userId),
    ]);
    const existingById = new Map(workspace.adAccounts.map((a) => [a.adAccountId, a]));
    const adAssets = overview.assets.filter(
      (a) => a.assetType === "ad_account" && a.state !== "disconnected",
    );

    const targetsMap = new Map<
      string,
      {
        adAccountId: string;
        name: string;
        currency: string;
        timezoneName: string;
        selected: boolean;
      }
    >();
    for (const a of adAssets) {
      const prev = existingById.get(a.assetId);
      targetsMap.set(a.assetId, {
        adAccountId: a.assetId,
        name: prev?.name || a.name,
        currency: prev?.currency || a.currency || "NGN",
        timezoneName: prev?.timezoneName || a.timezoneName || "Africa/Lagos",
        selected: prev ? prev.selected : a.selected,
      });
    }
    for (const acc of workspace.adAccounts) {
      if (!targetsMap.has(acc.adAccountId)) {
        targetsMap.set(acc.adAccountId, {
          adAccountId: acc.adAccountId,
          name: acc.name,
          currency: acc.currency || "NGN",
          timezoneName: acc.timezoneName || "Africa/Lagos",
          selected: acc.selected,
        });
      }
    }

    const targets = Array.from(targetsMap.values()).filter(
      (t) => !targetAdAccountId || t.adAccountId === targetAdAccountId,
    );

    const fullFields = [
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
    const fallbackFields = [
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
      "funding_source_details",
    ].join(",");
    const minimalFields = [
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
    ].join(",");

    const synced: Array<Parameters<typeof syncTenantAdAccounts>[1][number]> = [];
    for (const target of targets) {
      const prev = existingById.get(target.adAccountId);
      const tok = await resolveAdAccountVaultToken(userId, target.adAccountId, adAssets);
      let parsedNode = parseMetaAdAccountGraphNode(
        {
          id: target.adAccountId,
          name: target.name,
          currency: target.currency,
          timezone_name: target.timezoneName,
        },
        prev,
      );

      if (tok) {
        const numeric = getMetaAdAccountNumericId(target.adAccountId);
        const graphAccountId = numeric ? `act_${numeric}` : target.adAccountId;
        for (const fields of [fullFields, fallbackFields, minimalFields]) {
          try {
            const res = await fetch(
              `https://graph.facebook.com/v21.0/${encodeURIComponent(graphAccountId)}?fields=${encodeURIComponent(fields)}`,
              { headers: { Authorization: `Bearer ${tok}` } },
            );
            await recordMetaResponseRateHeaders(res.headers);
            if (res.ok) {
              const j = (await res.json()) as Record<string, unknown>;
              parsedNode = parseMetaAdAccountGraphNode(j, {
                ...prev,
                adAccountId: target.adAccountId,
              });
              break;
            }
          } catch {
            // Try fallback field set or keep cached metadata
            break;
          }
        }
      }

      synced.push({
        ...parsedNode,
        accessTier: overview.featureFlags.marketingApiTier,
        selected: target.selected,
      });
    }

    const adAccounts =
      synced.length > 0
        ? await syncTenantAdAccounts(userId, synced, { preserveSelection: true })
        : workspace.adAccounts;
    return { adAccounts, workspace, overview };
  }

  // ── M07: Ads Manager ───────────────────────────────────────────────────────
  if (pathname === "/api/meta/ads/workspace" && method === "GET") {
    const [initialWorkspace, overview] = await Promise.all([
      getAdsWorkspaceForUser(user.id),
      getTenantMetaConnectionsOverview(user.id),
    ]);
    let workspace = initialWorkspace;

    const adAssets = overview.assets.filter(
      (a) => a.assetType === "ad_account" && a.state !== "disconnected",
    );
    const staleThresholdMs = 2 * 60 * 1000;
    const nowMs = Date.now();
    const needsFreshSync =
      (adAssets.length > 0 && workspace.adAccounts.length === 0) ||
      workspace.adAccounts.some(
        (acc) =>
          !acc.lastSyncedAt ||
          !Number.isFinite(Date.parse(acc.lastSyncedAt)) ||
          nowMs - Date.parse(acc.lastSyncedAt) > staleThresholdMs,
      );

    if (needsFreshSync) {
      const sampleId = workspace.adAccounts[0]?.adAccountId || adAssets[0]?.assetId || "";
      const hasToken = sampleId
        ? await resolveAdAccountVaultToken(user.id, sampleId, adAssets)
        : null;
      if (hasToken) {
        try {
          const syncedRes = await syncUserAdAccountsFromGraph(user.id);
          workspace = {
            ...workspace,
            adAccounts: syncedRes.adAccounts,
          };
        } catch {
          // Non-fatal; return cached workspace
        }
      }
    }

    return deps.jsonResponse({
      ...workspace,
      assets: overview.assets,
    });
  }

  if (pathname === "/api/meta/ads/accounts/sync" && method === "POST") {
    let targetAdAccountId: string | undefined;
    try {
      const text = await request.text();
      if (text.trim()) {
        const parsed = JSON.parse(text) as { adAccountId?: unknown };
        if (typeof parsed.adAccountId === "string" && parsed.adAccountId.trim()) {
          targetAdAccountId = parsed.adAccountId.trim();
        }
      }
    } catch {
      return deps.jsonResponse({ error: "Invalid JSON payload." }, 400);
    }

    const { adAccounts } = await syncUserAdAccountsFromGraph(user.id, targetAdAccountId);
    return deps.jsonResponse({ ok: true, adAccounts });
  }

  if (pathname === "/api/meta/ads/accounts/default" && method === "POST") {
    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return deps.jsonResponse({ error: "Invalid JSON payload." }, 400);
    }
    const adAccountId =
      rawBody &&
      typeof rawBody === "object" &&
      typeof (rawBody as { adAccountId?: unknown }).adAccountId === "string"
        ? (rawBody as { adAccountId: string }).adAccountId.trim()
        : "";
    if (!adAccountId) {
      return deps.jsonResponse({ error: "adAccountId is required." }, 400);
    }
    const updated = await setDefaultTenantAdAccount(user.id, adAccountId);
    if (!updated) {
      return deps.jsonResponse({ error: "Ad account not found in this workspace." }, 404);
    }
    return deps.jsonResponse({ ok: true, adAccounts: updated });
  }

  if (pathname === "/api/meta/ads/accounts/disconnect" && method === "POST") {
    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return deps.jsonResponse({ error: "Invalid JSON payload." }, 400);
    }
    const adAccountId =
      rawBody &&
      typeof rawBody === "object" &&
      typeof (rawBody as { adAccountId?: unknown }).adAccountId === "string"
        ? (rawBody as { adAccountId: string }).adAccountId.trim()
        : "";
    if (!adAccountId) {
      return deps.jsonResponse({ error: "adAccountId is required." }, 400);
    }
    const res = await disconnectTenantAdAccount(user.id, adAccountId);
    if (!res.removed) {
      return deps.jsonResponse({ error: "Ad account not found in this workspace." }, 404);
    }
    return deps.jsonResponse({
      ok: true,
      removed: true,
      adAccounts: res.adAccounts,
    });
  }

  if (pathname === "/api/meta/ads/campaigns" && method === "POST") {
    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return deps.jsonResponse({ error: "Invalid JSON payload." }, 400);
    }
    const parsed = CreateLiveCampaignSchema.safeParse(rawBody);
    if (!parsed.success) {
      return deps.jsonResponse(
        { error: parsed.error.issues[0]?.message || "Invalid campaign wizard payload." },
        400,
      );
    }

    if ((parsed.data.dailyBudgetNaira ?? 0) >= HIGH_RISK_AD_DAILY_BUDGET_NGN) {
      const mfa = await requireMfaAssurance(request, {
        action: "high_risk_ad_spend",
        targetUserId: user.id,
        isImpersonated: Boolean(request.headers.get("x-impersonation-token")?.trim()),
        allowImpersonation: false,
      });
      if (!mfa.ok) return mfa.response;
    }

    const res = await createLiveMetaCampaignHierarchy({
      userId: user.id,
      actorId: user.id,
      actorEmail: user.email || "merchant",
      input: parsed.data,
    });
    if (!res.ok) {
      return deps.jsonResponse(
        {
          ok: false,
          error: res.error || "Meta campaign creation failed.",
          ...(res.structuredError ? { structuredError: res.structuredError } : {}),
          ...(res.partialFailure ? { partialFailure: true } : {}),
          ...(res.failedStage ? { failedStage: res.failedStage } : {}),
          ...(res.campaign ? { campaign: res.campaign } : {}),
          ...(res.adSet ? { adSet: res.adSet } : {}),
          ...(res.ad ? { ad: res.ad } : {}),
        },
        res.statusCode,
      );
    }

    return deps.jsonResponse(
      {
        ok: true,
        ...(res.deduplicated ? { deduplicated: true } : {}),
        campaign: res.campaign,
        adSet: res.adSet,
        ad: res.ad,
      },
      res.statusCode,
    );
  }

  const editCampaignDraftMatch = pathname.match(/^\/api\/meta\/ads\/campaigns\/([^/]+)$/);
  if (editCampaignDraftMatch && method === "PATCH") {
    const campaignId = decodeURIComponent(editCampaignDraftMatch[1] || "");
    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return deps.jsonResponse({ error: "Invalid JSON payload." }, 400);
    }
    const parsed = UpdatePartialCampaignCreativeSchema.safeParse(rawBody);
    if (!parsed.success) {
      return deps.jsonResponse(
        { error: parsed.error.issues[0]?.message || "Invalid campaign edit payload." },
        400,
      );
    }
    const res = await updatePartialMetaCampaignCreative({
      userId: user.id,
      actorId: user.id,
      actorEmail: user.email || "merchant",
      campaignId,
      input: parsed.data,
    });
    if (!res.ok) {
      return deps.jsonResponse(
        {
          ok: false,
          error: res.error || "Failed to update ad draft.",
          ...(res.structuredError ? { structuredError: res.structuredError } : {}),
        },
        res.statusCode,
      );
    }
    return deps.jsonResponse({
      ok: true,
      campaign: res.campaign,
      adSet: res.adSet,
      ad: res.ad,
    });
  }

  const resumeCampaignMatch = pathname.match(/^\/api\/meta\/ads\/campaigns\/([^/]+)\/resume$/);
  if (resumeCampaignMatch && method === "POST") {
    const campaignId = decodeURIComponent(resumeCampaignMatch[1] || "");
    const res = await resumeLiveMetaCampaignHierarchy({
      userId: user.id,
      actorId: user.id,
      actorEmail: user.email || "merchant",
      campaignId,
    });
    if (!res.ok) {
      return deps.jsonResponse(
        {
          ok: false,
          error: res.error || "Failed to resume Meta campaign setup.",
          ...(res.structuredError ? { structuredError: res.structuredError } : {}),
          ...(res.partialFailure ? { partialFailure: true } : {}),
          ...(res.failedStage ? { failedStage: res.failedStage } : {}),
          ...(res.campaign ? { campaign: res.campaign } : {}),
          ...(res.adSet ? { adSet: res.adSet } : {}),
          ...(res.ad ? { ad: res.ad } : {}),
        },
        res.statusCode,
      );
    }
    return deps.jsonResponse({
      ok: true,
      campaign: res.campaign,
      adSet: res.adSet,
      ad: res.ad,
    });
  }

  const rollbackCampaignMatch = pathname.match(/^\/api\/meta\/ads\/campaigns\/([^/]+)\/rollback$/);
  if (rollbackCampaignMatch && method === "POST") {
    const campaignId = decodeURIComponent(rollbackCampaignMatch[1] || "");
    const res = await rollbackLiveMetaCampaignHierarchy({
      userId: user.id,
      actorId: user.id,
      actorEmail: user.email || "merchant",
      campaignId,
    });
    if (!res.ok) {
      return deps.jsonResponse(
        {
          ok: false,
          error: res.error || "Failed to archive partial campaign on Meta.",
          ...(res.structuredError ? { structuredError: res.structuredError } : {}),
        },
        res.statusCode,
      );
    }
    return deps.jsonResponse({
      ok: true,
      archivedRemoteIds: res.archivedRemoteIds ?? [],
    });
  }

  if (pathname === "/api/meta/ads/mutate" && method === "POST") {
    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return deps.jsonResponse({ error: "Invalid JSON payload." }, 400);
    }
    const parsed = MutateLiveAdSchema.safeParse(rawBody);
    if (!parsed.success) {
      return deps.jsonResponse(
        { error: parsed.error.issues[0]?.message || "Invalid ad mutation request." },
        400,
      );
    }
    const d = parsed.data;
    if (d.action === "activate" || d.action === "update_budget") {
      const mfa = await requireMfaAssurance(request, {
        action: "high_risk_ad_spend",
        targetUserId: user.id,
        isImpersonated: Boolean(request.headers.get("x-impersonation-token")?.trim()),
        allowImpersonation: false,
      });
      if (!mfa.ok) return mfa.response;
    }

    const res = await mutateLiveMetaAdEntity({
      userId: user.id,
      actorId: user.id,
      actorEmail: user.email || "merchant",
      entityType: d.entityType,
      entityId: d.entityId,
      action: d.action,
      dailyBudgetMinor: d.dailyBudgetMinor,
      dailyBudgetMajor: d.dailyBudgetMajor ?? d.dailyBudgetNaira,
      expectedCurrency: d.expectedCurrency,
      confirmedSpendModal: d.confirmedSpendModal,
    });
    if (!res.ok) {
      return deps.jsonResponse(
        {
          error: res.error || "Action blocked",
          ...(res.structuredError ? { structuredError: res.structuredError } : {}),
        },
        res.statusCode,
      );
    }
    return deps.jsonResponse({ ok: true, entity: res.entity });
  }

  if (pathname === "/api/meta/ads/sync" && method === "POST") {
    let rawBody: unknown = {};
    try {
      const text = await request.text();
      if (text.trim()) rawBody = JSON.parse(text);
    } catch {
      return deps.jsonResponse({ error: "Invalid JSON payload." }, 400);
    }
    const parsed = SyncLiveAdsSchema.safeParse(rawBody);
    if (!parsed.success) {
      return deps.jsonResponse({ error: "Invalid sync request." }, 400);
    }
    const d = parsed.data;
    const syncedAccounts = await syncUserAdAccountsFromGraph(user.id, d.adAccountId);
    const syncRes = await syncLiveMetaAdsHierarchy({
      userId: user.id,
      actorId: user.id,
      actorEmail: user.email || "merchant",
      adAccountId: d.adAccountId,
      campaignId: d.campaignId,
    });
    if (!syncRes.ok) {
      return deps.jsonResponse(
        {
          ok: false,
          error: syncRes.error || "Failed to synchronize Ads Manager state with Meta.",
          adAccounts: syncedAccounts.adAccounts,
        },
        syncRes.statusCode,
      );
    }
    return deps.jsonResponse({
      ok: true,
      syncedCampaigns: syncRes.syncedCampaigns,
      syncedAdSets: syncRes.syncedAdSets,
      syncedAds: syncRes.syncedAds,
      driftDetected: syncRes.driftDetected,
      adAccounts: syncedAccounts.adAccounts,
      campaigns: syncRes.campaigns,
      adSets: syncRes.adSets,
      ads: syncRes.ads,
    });
  }

  // ── Ads Manager Reporting ──────────────────────────────────────────────────
  const extractReportingInput = (raw: Record<string, unknown>) => {
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(raw)) {
      if (typeof v === "string") {
        const trimmed = v.trim();
        if (trimmed) clean[k] = trimmed;
      } else if (v !== undefined && v !== null) {
        clean[k] = v;
      }
    }
    return clean;
  };

  if (pathname === "/api/meta/ads/reporting" && method === "GET") {
    const rawParams = Object.fromEntries(url.searchParams.entries());
    const parsed = MetaAdReportingQuerySchema.safeParse(extractReportingInput(rawParams));
    if (!parsed.success) {
      return deps.jsonResponse(
        { error: parsed.error.issues[0]?.message || "Invalid Ads reporting query parameters." },
        400,
      );
    }
    const res = await getMetaAdReportingWorkspace({
      userId: user.id,
      options: parsed.data,
    });
    if (!res.ok) {
      return deps.jsonResponse({ ok: false, error: res.error }, res.statusCode);
    }
    return deps.jsonResponse(res.report);
  }

  if (pathname === "/api/meta/ads/reporting/sync" && method === "POST") {
    let rawBody: Record<string, unknown> = {};
    try {
      const text = await request.text();
      if (text.trim()) {
        const parsedJson = JSON.parse(text) as unknown;
        if (parsedJson && typeof parsedJson === "object" && !Array.isArray(parsedJson)) {
          rawBody = parsedJson as Record<string, unknown>;
        }
      }
    } catch {
      return deps.jsonResponse({ error: "Invalid JSON payload." }, 400);
    }
    const parsed = MetaAdReportingQuerySchema.safeParse(extractReportingInput(rawBody));
    if (!parsed.success) {
      return deps.jsonResponse(
        { error: parsed.error.issues[0]?.message || "Invalid Ads reporting sync request." },
        400,
      );
    }
    const res = await syncMetaAdReportingSnapshots({
      userId: user.id,
      options: parsed.data,
    });
    if (!res.ok) {
      return deps.jsonResponse(
        {
          ok: false,
          error: res.error,
          ...(res.structuredError ? { structuredError: res.structuredError } : {}),
        },
        res.statusCode,
      );
    }
    return deps.jsonResponse(res.report);
  }

  if (pathname === "/api/meta/ads/reporting/export" && method === "GET") {
    const rawParams = Object.fromEntries(url.searchParams.entries());
    const parsed = MetaAdReportingQuerySchema.safeParse(extractReportingInput(rawParams));
    if (!parsed.success) {
      return deps.jsonResponse(
        { error: parsed.error.issues[0]?.message || "Invalid Ads reporting export parameters." },
        400,
      );
    }
    const res = await getMetaAdReportingWorkspace({
      userId: user.id,
      options: parsed.data,
    });
    if (!res.ok) {
      return deps.jsonResponse({ ok: false, error: res.error }, res.statusCode);
    }
    const csv = buildMetaAdReportingCsv(res.report);
    const filename = `selliboo-ads-reporting-${res.report.query.level}-${res.report.query.dateStart}-to-${res.report.query.dateEnd}.csv`;
    return new Response(csv, {
      status: 200,
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="${filename}"`,
      },
    });
  }

  // ── Creator Partnerships disabled (Branded Content scopes excluded) ─────────
  if (pathname === "/api/meta/partnerships" && method === "GET") {
    return deps.jsonResponse({ grants: [] });
  }

  if (pathname === "/api/meta/partnerships/request" && method === "POST") {
    return deps.jsonResponse(
      {
        error:
          "Creator Partnership Authorization is excluded from Selliboo's current Meta integration.",
      },
      410,
    );
  }

  if (pathname === "/api/meta/partnerships/status" && method === "POST") {
    return deps.jsonResponse(
      {
        error:
          "Creator Partnership Authorization is excluded from Selliboo's current Meta integration.",
      },
      410,
    );
  }

  // ── M09: Instagram Business Messaging Conversions API ──────────────────────
  if (pathname === "/api/meta/conversions/config" && method === "GET") {
    const [config, outbox] = await Promise.all([
      getIgConversionConfigForUser(user.id),
      listIgConversionOutbox(user.id),
    ]);
    return deps.jsonResponse({ config, outbox });
  }

  if (pathname === "/api/meta/conversions/config" && method === "PUT") {
    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return deps.jsonResponse({ error: "Invalid JSON payload." }, 400);
    }
    const parsed = IgConversionConfigSchema.safeParse(rawBody);
    if (!parsed.success) {
      return deps.jsonResponse({ error: "Invalid IG Conversions API configuration." }, 400);
    }
    const config = await upsertIgConversionConfig({
      userId: user.id,
      ...parsed.data,
      mappings: {
        paystackPaidEvent: "Purchase",
        leadQualifiedEvent: "LeadSubmitted",
        cartStartEvent: "AddToCart",
      },
    });
    return deps.jsonResponse({ ok: true, config });
  }

  if (pathname === "/api/meta/conversions/dispatch" && method === "POST") {
    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return deps.jsonResponse({ error: "Invalid JSON payload." }, 400);
    }
    const parsed = DispatchConversionSchema.safeParse(rawBody);
    if (!parsed.success) {
      return deps.jsonResponse({ error: "Invalid IG conversion dispatch request." }, 400);
    }
    const d = parsed.data;
    const gate = await checkUserMetaCapabilityGate({
      userId: user.id,
      assetType: "instagram_account",
      requiredScopes: ["instagram_manage_events"],
    });
    if (!gate.gate.allowed && gate.gate.error) {
      return deps.jsonResponse(
        { error: gate.gate.error.message, structuredError: gate.gate.error },
        403,
      );
    }

    let psidOrIgSid: string | undefined = d.psidOrIgSid || undefined;
    if (!psidOrIgSid && (d.customerIdentityId || d.conversationId || d.customerName)) {
      const channels = await getTenantChannels(user.id);
      const convResolution = await resolveTenantExternalContact({
        userId: user.id,
        channelOrProvider: "instagram",
        assetId: getConnectedChannelAssetId(channels, "instagram"),
        customerIdentityId: d.customerIdentityId,
        conversationId: d.conversationId,
        customerName: d.customerName,
      });
      if (convResolution.status === "ambiguous") {
        return deps.jsonResponse(
          {
            error: convResolution.reason,
            code: convResolution.code,
            candidateCount: convResolution.candidateCount,
            candidates: convResolution.candidates,
          },
          409,
        );
      }
      psidOrIgSid = convResolution.status === "resolved" ? convResolution.recipientId : undefined;
    }

    const mappedEventName =
      d.eventName === "InitiateCheckout"
        ? "AddToCart"
        : d.eventName === "Lead"
          ? "LeadSubmitted"
          : d.eventName;

    const eventId = d.orderId
      ? `sb_${mappedEventName.toLowerCase()}_${d.orderId}`
      : `sb_${mappedEventName.toLowerCase()}_${d.orderNumber || crypto.randomUUID().slice(0, 8)}`;

    const item = await enqueueAndDispatchIgConversionEvent({
      userId: user.id,
      eventName: mappedEventName,
      eventId,
      orderId: d.orderId,
      orderNumber: d.orderNumber,
      psidOrIgSid,
      valueNgn: d.valueNgn,
      currency: "NGN",
      forceTestMode: d.forceTestMode,
    });
    if (!item) {
      return deps.jsonResponse(
        { error: "Enable Instagram Conversions API and save a Dataset ID first." },
        400,
      );
    }
    return deps.jsonResponse({ ok: true, item });
  }

  // ── M10: Optional Facebook Identity & Self-Serve Deletion ──────────────────
  if (pathname === "/api/meta/identity" && method === "GET") {
    const identity = await getLinkedIdentityForUser(user.id);
    return deps.jsonResponse({ identity });
  }

  if (pathname === "/api/meta/identity" && method === "DELETE") {
    const removed = await unlinkFacebookIdentityForUser(user.id);
    return deps.jsonResponse({ ok: true, unlinked: removed });
  }

  if (pathname === "/api/meta/deletion-request" && method === "POST") {
    const channels = await getTenantChannels(user.id);
    const metaUserId = channels?.metaUserId || "self_serve";
    const confirmationCode = `sb_del_${crypto.randomBytes(6).toString("hex")}`;
    await disconnectTenantMetaAssets({ userId: user.id });
    const record = await recordMetaDeletionRequest({
      confirmationCode,
      metaUserId,
      userId: user.id,
      source: "self_serve",
      purgedDomains: [
        "meta_assets",
        "meta_token_vault",
        "meta_grants",
        "meta_subscriptions",
        "meta_linked_identities",
        "meta_contact_identities",
        "meta_paid_leads",
        "meta_conversion_outbox",
      ],
    });
    return deps.jsonResponse({
      ok: true,
      confirmationCode: record.confirmationCode,
      statusUrl: `${url.origin}/data-deletion?code=${encodeURIComponent(record.confirmationCode)}`,
      record,
    });
  }

  return null;
}

export async function completeMetaAssetDiscoveryFromOAuth(params: {
  userId: string;
  provider: "meta" | "instagram_login";
  useCase?: string | undefined;
  appId?: string | undefined;
  configId?: string | undefined;
  tokenType?: "system_user_token" | "user_token" | undefined;
  metaUserId?: string | undefined;
  accessToken: string;
  grantedScopes: string[];
  declinedScopes: string[];
  tokenExpiresAt?: string | undefined;
  dataAccessExpiresAt?: string | undefined;
  requiresSelection?: boolean | undefined;
  confirmedAssetIds?: string[] | undefined;
  businesses?: Array<{ id: string; name: string }> | undefined;
  pages: Array<{
    id?: string;
    name?: string;
    businessId?: string;
    businessName?: string;
    access_token?: string;
    tasks?: string[];
    instagram_business_account?: { id?: string; username?: string };
    connected_instagram_account?: { id?: string; username?: string };
  }>;
  assignedInstagram?: Array<{
    id?: string;
    username?: string;
    businessId?: string;
    businessName?: string;
  }>;
  wabas?: Array<{
    businessId?: string;
    businessName?: string;
    id?: string;
    name?: string;
    phone_numbers?: Array<{
      id?: string;
      display_phone_number?: string;
      verified_name?: string;
      quality_rating?: string;
    }>;
  }>;
  adAccounts?: Array<{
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
  }>;
}) {
  const now = new Date().toISOString();
  const normalizedProvider =
    params.provider === "instagram_login"
      ? ("instagram_direct" as const)
      : ("facebook_business" as const);
  const confirmedSet = new Set(params.confirmedAssetIds ?? []);
  const pendingSelection = Boolean(params.requiresSelection);
  const effectiveAppId = params.appId || process.env["META_APP_ID"]?.trim() || "";
  const effectiveTokenType =
    params.tokenType ?? (params.configId ? "system_user_token" : "user_token");
  const grantedSet = new Set(params.grantedScopes);

  const computeMissingPageTasks = (tasks: string[]): string[] => {
    if (tasks.length === 0) return [];
    const upper = new Set(tasks.map((t) => t.toUpperCase()));
    const missing: string[] = [];
    if (
      grantedSet.has("pages_manage_posts") &&
      !upper.has("CREATE_CONTENT") &&
      !upper.has("MANAGE")
    ) {
      missing.push("CREATE_CONTENT");
    }
    if (grantedSet.has("pages_messaging") && !upper.has("MESSAGING") && !upper.has("MANAGE")) {
      missing.push("MESSAGING");
    }
    if (
      grantedSet.has("pages_manage_engagement") &&
      !upper.has("MODERATE") &&
      !upper.has("MANAGE")
    ) {
      missing.push("MODERATE");
    }
    return missing;
  };

  const discovered: Array<
    Omit<MetaAssetRecord, "userId" | "updatedAt" | "grantedScopes" | "declinedScopes"> & {
      rawToken?: string;
    }
  > = [];

  for (const p of params.pages) {
    if (!p.id) continue;
    const pToken = p.access_token || params.accessToken;
    const pageTasks = Array.isArray(p.tasks)
      ? p.tasks.map((t) => t.trim().toUpperCase()).filter(Boolean)
      : ["MANAGE", "CREATE_CONTENT", "MODERATE", "MESSAGING", "ADVERTISE"];
    const missingTasks = Array.isArray(p.tasks) ? computeMissingPageTasks(pageTasks) : [];
    const isConfirmed =
      !pendingSelection &&
      (confirmedSet.size > 0 ? confirmedSet.has(p.id) : params.pages.length === 1);

    discovered.push({
      id: `asset_fb_${p.id}`,
      assetId: p.id,
      assetType: "facebook_page",
      provider: normalizedProvider,
      name: p.name || `Page ${p.id}`,
      ...(p.businessId ? { parentBusinessId: p.businessId } : {}),
      ...(p.businessName ? { businessName: p.businessName } : {}),
      ...(effectiveAppId ? { appId: effectiveAppId } : {}),
      ...(params.configId ? { configId: params.configId } : {}),
      tokenType: "facebook_page_token",
      tasks: pageTasks,
      ...(missingTasks.length > 0 ? { missingTasks } : {}),
      selected: isConfirmed,
      state:
        params.declinedScopes.length > 0 || missingTasks.length > 0
          ? "grants_incomplete"
          : isConfirmed
            ? "subscribed_healthy"
            : "discovered",
      apiVersion: META_GRAPH_API_VERSION,
      ...(params.tokenExpiresAt ? { tokenExpiresAt: params.tokenExpiresAt } : {}),
      lastCheckedAt: now,
      rawToken: pToken,
    });

    const ig = p.instagram_business_account ?? p.connected_instagram_account;
    if (ig?.id) {
      const igConfirmed =
        !pendingSelection &&
        (confirmedSet.size > 0 ? confirmedSet.has(ig.id) : params.pages.length === 1);
      discovered.push({
        id: `asset_ig_${ig.id}`,
        assetId: ig.id,
        assetType: "instagram_account",
        provider:
          normalizedProvider === "instagram_direct" ? "instagram_direct" : "instagram_via_meta",
        name: ig.username ? `@${ig.username.replace(/^@/, "")}` : `Instagram ${ig.id}`,
        handle: (ig.username || "").replace(/^@/, ""),
        linkedPageId: p.id,
        linkedPageName: p.name || `Page ${p.id}`,
        isAssignedOnly: false,
        ...(p.businessId ? { parentBusinessId: p.businessId } : {}),
        ...(p.businessName ? { businessName: p.businessName } : {}),
        ...(effectiveAppId ? { appId: effectiveAppId } : {}),
        ...(params.configId ? { configId: params.configId } : {}),
        tokenType: "facebook_page_token",
        tasks:
          pageTasks.length > 0 ? pageTasks : ["MANAGE", "MESSAGING", "CREATE_CONTENT", "MODERATE"],
        ...(missingTasks.length > 0 ? { missingTasks } : {}),
        selected: igConfirmed,
        state:
          params.declinedScopes.length > 0 || missingTasks.length > 0
            ? "grants_incomplete"
            : igConfirmed
              ? "subscribed_healthy"
              : "discovered",
        apiVersion: META_GRAPH_API_VERSION,
        ...(params.tokenExpiresAt ? { tokenExpiresAt: params.tokenExpiresAt } : {}),
        lastCheckedAt: now,
        rawToken: pToken,
      });
    }
  }

  for (const ig of params.assignedInstagram ?? []) {
    if (!ig.id) continue;
    if (discovered.some((a) => a.assetId === ig.id)) continue;
    const igConfirmed =
      !pendingSelection &&
      (confirmedSet.size > 0
        ? confirmedSet.has(ig.id)
        : (params.assignedInstagram?.length ?? 0) === 1 && discovered.length === 0);
    discovered.push({
      id: `asset_ig_${ig.id}`,
      assetId: ig.id,
      assetType: "instagram_account",
      provider:
        normalizedProvider === "instagram_direct" ? "instagram_direct" : "instagram_via_meta",
      name: ig.username ? `@${ig.username.replace(/^@/, "")}` : `Instagram ${ig.id}`,
      handle: (ig.username || "").replace(/^@/, ""),
      isAssignedOnly: true,
      ...(ig.businessId ? { parentBusinessId: ig.businessId } : {}),
      ...(ig.businessName ? { businessName: ig.businessName } : {}),
      ...(effectiveAppId ? { appId: effectiveAppId } : {}),
      ...(params.configId ? { configId: params.configId } : {}),
      tokenType:
        effectiveTokenType === "system_user_token" ? "system_user_token" : "meta_user_token",
      tasks: ["MANAGE", "MESSAGING", "CREATE_CONTENT", "MODERATE"],
      selected: igConfirmed,
      state:
        params.declinedScopes.length > 0
          ? "grants_incomplete"
          : igConfirmed
            ? "subscribed_healthy"
            : "discovered",
      apiVersion: META_GRAPH_API_VERSION,
      ...(params.tokenExpiresAt ? { tokenExpiresAt: params.tokenExpiresAt } : {}),
      lastCheckedAt: now,
      rawToken: params.accessToken,
    });
  }

  const totalWaPhones = (params.wabas ?? []).reduce(
    (sum, w) => sum + (w.phone_numbers?.filter((ph) => Boolean(ph.id)).length ?? 0),
    0,
  );
  for (const waba of params.wabas ?? []) {
    for (const phone of waba.phone_numbers ?? []) {
      if (!phone.id) continue;
      if (discovered.some((a) => a.assetId === phone.id)) continue;
      const waConfirmed =
        !pendingSelection &&
        (confirmedSet.size > 0
          ? confirmedSet.has(phone.id)
          : totalWaPhones === 1 && params.pages.length <= 1);
      discovered.push({
        id: `asset_wa_${phone.id}`,
        assetId: phone.id,
        ...(waba.id ? { wabaId: waba.id } : {}),
        assetType: "whatsapp_waba",
        provider: "whatsapp_embedded",
        name: waba.name || phone.verified_name || `WhatsApp ${phone.id}`,
        handle: phone.display_phone_number || phone.id,
        parentBusinessId: waba.businessId || waba.id,
        ...(waba.businessName ? { businessName: waba.businessName } : {}),
        ...(effectiveAppId ? { appId: effectiveAppId } : {}),
        ...(params.configId ? { configId: params.configId } : {}),
        tokenType:
          effectiveTokenType === "system_user_token" ? "system_user_token" : "meta_user_token",
        verifiedName: phone.verified_name,
        qualityRating: phone.quality_rating,
        tasks: ["MANAGE", "MESSAGING"],
        selected: waConfirmed,
        state:
          params.declinedScopes.length > 0
            ? "grants_incomplete"
            : waConfirmed
              ? "subscribed_healthy"
              : "discovered",
        apiVersion: META_GRAPH_API_VERSION,
        ...(params.tokenExpiresAt ? { tokenExpiresAt: params.tokenExpiresAt } : {}),
        lastCheckedAt: now,
        rawToken: params.accessToken,
      });
    }
  }

  for (const acc of params.adAccounts ?? []) {
    if (!acc.id) continue;
    if (discovered.some((a) => a.assetId === acc.id)) continue;
    const adConfirmed =
      !pendingSelection &&
      (confirmedSet.size > 0 ? confirmedSet.has(acc.id) : (params.adAccounts?.length ?? 0) === 1);
    discovered.push({
      id: `asset_ad_${acc.id}`,
      assetId: acc.id,
      assetType: "ad_account",
      provider: normalizedProvider,
      name: acc.name || acc.id,
      ...(effectiveAppId ? { appId: effectiveAppId } : {}),
      ...(params.configId ? { configId: params.configId } : {}),
      tokenType:
        effectiveTokenType === "system_user_token" ? "system_user_token" : "meta_user_token",
      currency: acc.currency || "NGN",
      timezoneName: acc.timezone_name || "Africa/Lagos",
      tasks: ["ADVERTISE", "ANALYZE"],
      selected: adConfirmed,
      state: params.declinedScopes.length > 0 ? "grants_incomplete" : "discovered",
      apiVersion: META_GRAPH_API_VERSION,
      ...(params.tokenExpiresAt ? { tokenExpiresAt: params.tokenExpiresAt } : {}),
      lastCheckedAt: now,
      rawToken: params.accessToken,
    });
  }

  const pickerAssets = (() => {
    if (!pendingSelection) return discovered;
    const uc = (params.useCase || "all").toLowerCase();
    if (uc === "facebook" || uc === "leads") {
      const onlyFb = discovered.filter((a) => a.assetType === "facebook_page");
      return onlyFb.length > 0 ? onlyFb : discovered;
    }
    if (uc === "instagram") {
      const onlyIg = discovered.filter((a) => a.assetType === "instagram_account");
      return onlyIg.length > 0 ? onlyIg : discovered;
    }
    if (uc === "whatsapp" || uc === "whatsapp_embedded") {
      const onlyWa = discovered.filter(
        (a) => a.assetType === "whatsapp_waba" || a.assetType === "whatsapp_phone",
      );
      return onlyWa.length > 0 ? onlyWa : discovered;
    }
    if (uc === "ads") {
      const onlyAds = discovered.filter((a) => a.assetType === "ad_account");
      return onlyAds.length > 0 ? onlyAds : discovered;
    }
    return discovered;
  })();

  const discoverySession = await createMetaDiscoverySession({
    userId: params.userId,
    useCase: params.useCase || "all",
    appId: effectiveAppId,
    ...(params.configId ? { configId: params.configId } : {}),
    tokenType: effectiveTokenType,
    ...(params.metaUserId ? { metaUserId: params.metaUserId } : {}),
    apiVersion: META_GRAPH_API_VERSION,
    grantedScopes: params.grantedScopes,
    declinedScopes: params.declinedScopes,
    ...(params.tokenExpiresAt ? { tokenExpiresAt: params.tokenExpiresAt } : {}),
    ...(params.dataAccessExpiresAt ? { dataAccessExpiresAt: params.dataAccessExpiresAt } : {}),
    businesses: params.businesses ?? [],
    requiresSelection: pendingSelection,
    initialStatus: pendingSelection ? "pending" : "confirmed",
    ...(!pendingSelection
      ? { confirmedAssetIds: discovered.filter((a) => a.selected).map((a) => a.assetId) }
      : {}),
    assets: pickerAssets.map((a) => ({
      id: a.id,
      assetId: a.assetId,
      assetType: a.assetType,
      provider: a.provider,
      name: a.name,
      ...(a.handle ? { handle: a.handle } : {}),
      ...(a.parentBusinessId ? { parentBusinessId: a.parentBusinessId } : {}),
      ...(a.businessName ? { businessName: a.businessName } : {}),
      ...(a.wabaId ? { wabaId: a.wabaId } : {}),
      ...(a.linkedPageId ? { linkedPageId: a.linkedPageId } : {}),
      ...(a.linkedPageName ? { linkedPageName: a.linkedPageName } : {}),
      ...(a.isAssignedOnly !== undefined ? { isAssignedOnly: a.isAssignedOnly } : {}),
      ...(a.verifiedName ? { verifiedName: a.verifiedName } : {}),
      ...(a.qualityRating ? { qualityRating: a.qualityRating } : {}),
      ...(a.currency ? { currency: a.currency } : {}),
      ...(a.timezoneName ? { timezoneName: a.timezoneName } : {}),
      tasks: a.tasks,
      missingTasks: a.missingTasks ?? [],
      grantedScopes: params.grantedScopes,
      declinedScopes: params.declinedScopes,
      ...(a.rawToken ? { rawToken: a.rawToken } : {}),
    })),
  });

  // When awaiting explicit merchant asset confirmation, DO NOT overwrite active asset registry or vault tokens!
  if (pendingSelection) {
    return {
      assets: discoverySession.assets,
      session: discoverySession,
      grant: null,
    };
  }

  const res = await upsertDiscoveredMetaAssets({
    userId: params.userId,
    provider: normalizedProvider,
    grantedScopes: params.grantedScopes,
    declinedScopes: params.declinedScopes,
    assets: discovered,
  });

  if ((params.adAccounts?.length ?? 0) > 0) {
    const tier = getConfiguredMarketingApiTier();
    await syncTenantAdAccounts(
      params.userId,
      (params.adAccounts ?? [])
        .filter((a) => Boolean(a.id))
        .map((a) => ({
          ...parseMetaAdAccountGraphNode(a as unknown as Record<string, unknown>),
          accessTier: tier,
          selected: (params.adAccounts?.length ?? 0) === 1,
        })),
      { preserveSelection: true },
    );
  }

  return {
    ...res,
    session: discoverySession,
  };
}
