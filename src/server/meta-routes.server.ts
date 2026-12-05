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
  isNonPromotionalUtilityTemplate,
  redactSensitiveDiagnosticText,
  type MetaAssetRecord,
  type MetaLeadFormRecord,
  type MetaSocialInsightRow,
} from "../lib/meta-capabilities";
import { resolveAdminActor } from "./admin.server";
import {
  META_PLATFORM_POSTGRES_SCHEMA_SQL,
  META_POSTGRES_TABLE_NAMES,
  buildSanitizedMeta29EvidenceBundle,
  buildSocialInsightsCsv,
  checkPartnershipBoostEligibility,
  checkUserMetaCapabilityGate,
  confirmSelectedMetaAssets,
  createPausedCampaignHierarchy,
  createScheduledSocialPost,
  disconnectTenantMetaAssets,
  enqueueAndDispatchIgConversionEvent,
  getAdsWorkspaceForUser,
  getConfiguredMarketingApiTier,
  getConversationPolicyEvaluation,
  getIgConversionConfigForUser,
  getMeta29ApprovalRegistry,
  getMetaDeletionRequestByCode,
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
  listUtilityNotificationRules,
  markIncomingPageMentionReplied,
  markPaidLeadConverted,
  mutateAdCampaignEntity,
  recordHumanAgentReply,
  recordMetaDeletionRequest,
  recordMetaResponseRateHeaders,
  revealDecryptedPaidLeadContact,
  saveSocialInsightRows,
  setAssetSubscriptionHealth,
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
  upsertMessengerUtilityTemplate,
  upsertPartnershipGrantRecord,
  upsertUtilityNotificationRule,
} from "./meta-platform.server";
import { publishAcrossTargets, resolveSafeExternalMediaUrl } from "./social-content.server";
import {
  addPendingOrder,
  getInstagramGraphApiBase,
  getNextOrderNumberForUser,
  getStorefrontByUserId,
  getTenantChannels,
  getTenantExternalContact,
  saveTenantExternalContact,
  updateStorefrontPhoneForUser,
  upsertTenantChannels,
} from "./storefront-store.server";

export interface MetaPlatformRouteDeps {
  verifySupabaseUser: (
    request: Request,
  ) => Promise<{ id: string; email?: string | undefined } | null>;
  getUserScopedSupabaseClient: (request: Request) => SupabaseClient<Database> | null;
  jsonResponse: (data: unknown, status?: number) => Response;
}

const ConfirmAssetsSchema = z.object({
  selectedAssetIds: z.array(z.string().trim().min(1)).max(50),
  subscribeWebhooks: z.boolean().default(true),
});

const EmbeddedSignupCompleteSchema = z.object({
  wabaId: z.string().trim().min(3).max(80),
  wabaName: z.string().trim().max(120).optional(),
  phoneNumberId: z.string().trim().min(3).max(80),
  displayPhone: z.string().trim().max(40).optional(),
  verifiedName: z.string().trim().max(120).optional(),
  businessId: z.string().trim().max(80).optional(),
  coexistenceMode: z.boolean().default(false),
  code: z.string().trim().max(1000).optional(),
});

const HumanAgentReplySchema = z.object({
  channel: z.enum(["Facebook", "Instagram"]),
  customerName: z.string().trim().min(1).max(160),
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
  recipientId: z.string().trim().max(120).optional(),
  variables: z.array(z.string().trim().max(200)).max(6).default([]),
  orderNumber: z.number().int().positive().optional(),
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

const CreatePausedCampaignSchema = z.object({
  adAccountId: z.string().trim().min(1).max(80),
  pageId: z.string().trim().min(1).max(80),
  instagramActorId: z.string().trim().max(80).optional(),
  campaignName: z.string().trim().min(2).max(120),
  objective: z.enum(["OUTCOME_SALES", "OUTCOME_LEADS", "OUTCOME_ENGAGEMENT", "OUTCOME_TRAFFIC"]),
  specialAdCategories: z.array(z.string().trim().max(40)).max(5).default([]),
  dailyBudgetNaira: z.number().finite().min(500).max(50_000_000),
  adSetName: z.string().trim().min(2).max(120),
  targetingSummary: z.string().trim().max(240).default("Nigeria · Ages 18–55"),
  adName: z.string().trim().min(2).max(120),
  headline: z.string().trim().min(2).max(120),
  primaryText: z.string().trim().min(2).max(500),
  destinationUrl: z.string().trim().min(4).max(500),
  mediaUrl: z.string().trim().max(500).optional(),
  partnershipGrantId: z.string().trim().max(120).optional(),
});

const MutateAdSchema = z.object({
  entityType: z.enum(["campaign", "adset", "ad"]),
  entityId: z.string().trim().min(1).max(120),
  action: z.enum(["activate", "pause", "update_budget"]),
  dailyBudgetNaira: z.number().finite().min(500).max(50_000_000).optional(),
  confirmedSpendModal: z.boolean().default(false),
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

async function subscribeMetaAssetWebhook(params: {
  asset: MetaAssetRecord;
  token: string;
}): Promise<{ ok: boolean; subscribedFields: string[]; error?: string }> {
  const fields =
    params.asset.assetType === "facebook_page"
      ? ["messages", "messaging_postbacks", "messaging_optins", "feed", "leadgen", "mention"]
      : params.asset.assetType === "instagram_account"
        ? ["messages", "comments", "mentions"]
        : ["messages"];

  if (params.asset.assetType === "ad_account") {
    return { ok: true, subscribedFields: ["ads_insights"] };
  }

  try {
    const endpoint =
      params.asset.assetType === "whatsapp_waba"
        ? `https://graph.facebook.com/v21.0/${encodeURIComponent(params.asset.assetId)}/subscribed_apps`
        : `https://graph.facebook.com/v21.0/${encodeURIComponent(params.asset.assetId)}/subscribed_apps`;
    const body =
      params.asset.assetType === "facebook_page" ? { subscribed_fields: fields } : undefined;
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${params.token}`,
        "content-type": "application/json",
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    await recordMetaResponseRateHeaders(res.headers);
    const json = (await res.json()) as { success?: boolean; error?: { message?: string } };
    if (res.ok && json.success !== false) {
      return { ok: true, subscribedFields: fields };
    }
    return {
      ok: false,
      subscribedFields: fields,
      error: json.error?.message || `Webhook subscription returned HTTP ${res.status}`,
    };
  } catch (err) {
    return {
      ok: false,
      subscribedFields: fields,
      error: err instanceof Error ? err.message : "Could not reach Meta subscribed_apps endpoint",
    };
  }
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

  // ── M01: Overview, Asset Confirmation, Repair & Embedded Signup ────────────
  if (pathname === "/api/meta/overview" && method === "GET") {
    const [overview, identity, deletionHistory, channels] = await Promise.all([
      getTenantMetaConnectionsOverview(user.id),
      getLinkedIdentityForUser(user.id),
      listMetaDeletionRequests(user.id),
      getTenantChannels(user.id),
    ]);
    return deps.jsonResponse({
      ...overview,
      linkedIdentity: identity,
      deletionHistory,
      connectedSummary: {
        facebookConnected: Boolean(channels?.facebook?.connected),
        facebookPageId: channels?.facebook?.pageId || null,
        facebookPageName: channels?.facebook?.pageName || null,
        instagramConnected: Boolean(channels?.instagram?.connected),
        instagramAccountId: channels?.instagram?.accountId || null,
        instagramHandle: channels?.instagram?.handle || null,
        instagramAuthProvider: channels?.instagram?.authProvider || null,
        whatsappConnected: Boolean(channels?.whatsapp?.connected),
        whatsappPhoneNumberId: channels?.whatsapp?.phoneNumberId || null,
        whatsappDisplayPhone: channels?.whatsapp?.displayPhone || null,
      },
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
    const updatedAssets = await confirmSelectedMetaAssets({
      userId: user.id,
      selectedAssetIds: parsed.data.selectedAssetIds,
    });

    const selected = updatedAssets.filter((a) => a.selected);
    const fbAsset = selected.find((a) => a.assetType === "facebook_page");
    const igAsset = selected.find((a) => a.assetType === "instagram_account");
    const waAsset = selected.find((a) => a.assetType === "whatsapp_waba");
    const now = new Date().toISOString();

    const [fbToken, igToken, waToken] = await Promise.all([
      fbAsset
        ? getMetaVaultToken({ userId: user.id, assetId: fbAsset.assetId })
        : Promise.resolve(null),
      igAsset
        ? getMetaVaultToken({ userId: user.id, assetId: igAsset.assetId })
        : Promise.resolve(null),
      waAsset
        ? getMetaVaultToken({ userId: user.id, assetId: waAsset.assetId })
        : Promise.resolve(null),
    ]);

    if (fbAsset || igAsset || waAsset) {
      await upsertTenantChannels(user.id, (cur) => ({
        ...cur,
        ...(fbAsset && fbToken
          ? {
              facebook: {
                connected: true,
                connectionMode: "oauth",
                pageId: fbAsset.assetId,
                pageName: fbAsset.name,
                accessToken: fbToken,
                lastHealthCheck: {
                  status: "healthy",
                  detail: `Confirmed Facebook Page (${fbAsset.name})`,
                  checkedAt: now,
                },
                updatedAt: now,
              },
            }
          : {}),
        ...(igAsset && igToken
          ? {
              instagram: {
                connected: true,
                connectionMode: "oauth",
                authProvider: igAsset.provider === "instagram_direct" ? "instagram_login" : "meta",
                accountId: igAsset.assetId,
                handle: (igAsset.handle || "").replace(/^@/, ""),
                accessToken: igToken,
                lastHealthCheck: {
                  status: "healthy",
                  detail: `Confirmed Instagram (@${igAsset.handle || igAsset.assetId})`,
                  checkedAt: now,
                },
                updatedAt: now,
              },
            }
          : {}),
        ...(waAsset && waToken
          ? {
              whatsapp: {
                connected: true,
                connectionMode: "oauth",
                phoneNumberId: waAsset.assetId,
                displayPhone: waAsset.handle || waAsset.name,
                accessToken: waToken,
                lastHealthCheck: {
                  status: "healthy",
                  detail: `Confirmed WhatsApp (${waAsset.verifiedName || waAsset.handle || waAsset.assetId})`,
                  checkedAt: now,
                },
                updatedAt: now,
              },
            }
          : {}),
      }));
    }

    const subscriptionResults: Record<string, unknown> = {};
    if (parsed.data.subscribeWebhooks) {
      for (const asset of selected) {
        const tok = await getMetaVaultToken({ userId: user.id, assetId: asset.assetId });
        if (!tok) continue;
        const subRes = await subscribeMetaAssetWebhook({ asset, token: tok });
        await setAssetSubscriptionHealth({
          userId: user.id,
          assetId: asset.assetId,
          assetType: asset.assetType,
          subscribedFields: subRes.subscribedFields,
          healthy: subRes.ok,
          lastError: subRes.error,
        });
        subscriptionResults[asset.assetId] = subRes;
      }
    }

    const overview = await getTenantMetaConnectionsOverview(user.id);
    return deps.jsonResponse({ ok: true, overview, subscriptionResults });
  }

  if (
    (pathname === "/api/meta/assets/subscribe" || pathname === "/api/meta/assets/repair") &&
    method === "POST"
  ) {
    const overview = await getTenantMetaConnectionsOverview(user.id);
    const channels = await getTenantChannels(user.id);
    const results: Record<string, unknown> = {};

    for (const asset of overview.assets.filter((a) => a.selected || a.state !== "disconnected")) {
      const vaultTok = await getMetaVaultToken({ userId: user.id, assetId: asset.assetId });
      const fallbackTok =
        asset.assetType === "facebook_page"
          ? channels?.facebook?.accessToken
          : asset.assetType === "instagram_account"
            ? channels?.instagram?.accessToken
            : asset.assetType === "whatsapp_waba"
              ? channels?.whatsapp?.accessToken
              : undefined;
      const tok = vaultTok || fallbackTok || "";
      if (!tok) {
        await setAssetSubscriptionHealth({
          userId: user.id,
          assetId: asset.assetId,
          assetType: asset.assetType,
          subscribedFields: [],
          healthy: false,
          lastError: "Access token missing or revoked. Reconnect Meta OAuth in Settings.",
        });
        results[asset.assetId] = { ok: false, reason: "missing_token" };
        continue;
      }
      const subRes = await subscribeMetaAssetWebhook({ asset, token: tok });
      await setAssetSubscriptionHealth({
        userId: user.id,
        assetId: asset.assetId,
        assetType: asset.assetType,
        subscribedFields: subRes.subscribedFields,
        healthy: subRes.ok,
        lastError: subRes.error,
      });
      results[asset.assetId] = subRes;
    }

    const nextOverview = await getTenantMetaConnectionsOverview(user.id);
    return deps.jsonResponse({ ok: true, results, overview: nextOverview });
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
    let token = process.env["WHATSAPP_ACCESS_TOKEN"]?.trim() || "";

    const metaAppId = process.env["META_APP_ID"]?.trim() || "";
    const metaAppSecret = process.env["META_APP_SECRET"]?.trim() || "";
    if (d.code && metaAppId && metaAppSecret) {
      try {
        const tokenRes = await fetch(
          `https://graph.facebook.com/v21.0/oauth/access_token?client_id=${encodeURIComponent(metaAppId)}&client_secret=${encodeURIComponent(metaAppSecret)}&code=${encodeURIComponent(d.code)}`,
        );
        const tokenJson = (await tokenRes.json()) as { access_token?: string };
        if (tokenRes.ok && tokenJson.access_token) {
          token = tokenJson.access_token;
        }
      } catch {
        // Non-fatal if running with existing token
      }
    }

    await upsertDiscoveredMetaAssets({
      userId: user.id,
      provider: "whatsapp_embedded",
      grantedScopes: [
        "whatsapp_business_management",
        "whatsapp_business_messaging",
        "business_management",
      ],
      assets: [
        {
          id: `asset_wa_${d.phoneNumberId}`,
          assetId: d.phoneNumberId,
          assetType: "whatsapp_waba",
          provider: "whatsapp_embedded",
          name: d.wabaName || d.verifiedName || `WABA ${d.wabaId}`,
          handle: d.displayPhone || d.phoneNumberId,
          parentBusinessId: d.businessId || d.wabaId,
          tasks: ["MANAGE", "MESSAGING"],
          selected: true,
          state: token ? "subscribed_healthy" : "discovered",
          coexistenceMode: d.coexistenceMode,
          verifiedName: d.verifiedName,
          apiVersion: "v21.0",
          lastCheckedAt: now,
          ...(token ? { rawToken: token } : {}),
        },
      ],
    });

    await upsertTenantChannels(user.id, (cur) => ({
      ...cur,
      whatsapp: {
        connected: true,
        connectionMode: "oauth",
        phoneNumberId: d.phoneNumberId,
        displayPhone: d.displayPhone || d.verifiedName || d.phoneNumberId,
        ...(token ? { accessToken: token } : {}),
        lastHealthCheck: {
          status: token ? "healthy" : "warning",
          detail: d.coexistenceMode
            ? `WhatsApp Embedded Signup (Coexistence active · SMB App + Cloud API)`
            : `WhatsApp Embedded Signup connected (${d.verifiedName || d.displayPhone || d.phoneNumberId})`,
          checkedAt: now,
        },
        updatedAt: now,
      },
    }));

    if (d.displayPhone) {
      await updateStorefrontPhoneForUser(user.id, d.displayPhone);
    }

    const overview = await getTenantMetaConnectionsOverview(user.id);
    return deps.jsonResponse({ ok: true, coexistenceMode: d.coexistenceMode, overview });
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
    const channels = await getTenantChannels(user.id);
    const channelDisplay =
      provider === "instagram" ? "Instagram" : provider === "whatsapp" ? "WhatsApp" : "Facebook";
    const storedExternal =
      explicitId ||
      (await getTenantExternalContact(user.id, channelDisplay, customerName)) ||
      `scoped_${crypto.createHash("sha256").update(customerName.toLowerCase()).digest("hex").slice(0, 10)}`;

    const assetId =
      provider === "instagram"
        ? channels?.instagram?.accountId || "ig_unconnected"
        : provider === "whatsapp"
          ? channels?.whatsapp?.phoneNumberId || "wa_unconnected"
          : channels?.facebook?.pageId || "fb_unconnected";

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
    const recipientId =
      d.recipientId || (await getTenantExternalContact(user.id, d.channel, d.customerName));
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
    const [mentions, channels] = await Promise.all([
      listIncomingPageMentions(user.id),
      getTenantChannels(user.id),
    ]);
    const pages: Array<{ id: string; name: string; category?: string }> = [];
    if (query && channels?.facebook?.accessToken && isAppFeatureApproved("pageMentions")) {
      try {
        const res = await fetch(
          `https://graph.facebook.com/v21.0/pages/search?q=${encodeURIComponent(query)}&fields=id,name,category&limit=8`,
          { headers: { Authorization: `Bearer ${channels.facebook.accessToken}` } },
        );
        await recordMetaResponseRateHeaders(res.headers);
        if (res.ok) {
          const json = (await res.json()) as {
            data?: Array<{ id?: string; name?: string; category?: string }>;
          };
          for (const p of json.data ?? []) {
            if (p.id && p.name) {
              pages.push({
                id: p.id,
                name: p.name,
                ...(p.category ? { category: p.category } : {}),
              });
            }
          }
        }
      } catch {
        // Non-fatal
      }
    }
    if (channels?.facebook?.pageId && !pages.some((p) => p.id === channels.facebook?.pageId)) {
      pages.unshift({
        id: channels.facebook.pageId,
        name: channels.facebook.pageName || "Your connected Page",
      });
    }
    return deps.jsonResponse({
      mentions,
      pageSuggestions: pages,
      pageMentionsApproved: isAppFeatureApproved("pageMentions"),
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
          id: `lf_${f.id}`,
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
    const [templates, rules, consents] = await Promise.all([
      listMessengerUtilityTemplates(user.id),
      listUtilityNotificationRules(user.id),
      listMessagingConsents(user.id),
    ]);
    return deps.jsonResponse({
      librarySamples: MESSENGER_UTILITY_LIBRARY_SAMPLES,
      templates,
      rules,
      consents,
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
    const d = parsed.data;
    const nonPromo = isNonPromotionalUtilityTemplate(d.bodyText);
    if (!nonPromo.valid) {
      const err = buildStructuredMetaError(
        "VALIDATION_FAILED",
        nonPromo.reason || "Template contains promotional copy.",
        "Remove sales/discount language; Messenger Utility Templates must be strictly transactional.",
      );
      return deps.jsonResponse({ error: err.message, structuredError: err }, 400);
    }

    const channels = await getTenantChannels(user.id);
    const pageId = d.pageId || channels?.facebook?.pageId || "unlinked_page";
    const token =
      (pageId !== "unlinked_page"
        ? await getMetaVaultToken({ userId: user.id, assetId: pageId })
        : null) || channels?.facebook?.accessToken;

    let metaStatus: "APPROVED" | "PENDING" | "REJECTED" = "PENDING";
    let metaTemplateId: string | undefined;
    let rejectionReason: string | undefined;

    if (token && pageId !== "unlinked_page") {
      try {
        const res = await fetch(
          `https://graph.facebook.com/v21.0/${encodeURIComponent(pageId)}/message_templates`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${token}`,
              "content-type": "application/json",
            },
            body: JSON.stringify({
              name: d.name
                .trim()
                .toLowerCase()
                .replace(/[^a-z0-9_]/g, "_"),
              language: d.language,
              category: "UTILITY",
              components: [
                {
                  type: "BODY",
                  text: d.bodyText,
                  ...(d.exampleValues.length > 0
                    ? { example: { body_text: [d.exampleValues] } }
                    : {}),
                },
                ...(d.buttonLabel && d.buttonUrlPattern
                  ? [
                      {
                        type: "BUTTONS",
                        buttons: [
                          {
                            type: "URL",
                            text: d.buttonLabel,
                            url: d.buttonUrlPattern,
                          },
                        ],
                      },
                    ]
                  : []),
              ],
            }),
          },
        );
        await recordMetaResponseRateHeaders(res.headers);
        const json = (await res.json()) as {
          id?: string;
          status?: string;
          error?: { message?: string };
        };
        if (res.ok && json.id) {
          metaTemplateId = json.id;
          metaStatus = json.status === "APPROVED" ? "APPROVED" : "PENDING";
        } else {
          rejectionReason = json.error?.message;
        }
      } catch {
        // Persist locally as PENDING when Graph API unavailable
      }
    }

    const saved = await upsertMessengerUtilityTemplate({
      userId: user.id,
      pageId,
      name: d.name,
      language: d.language,
      bodyText: d.bodyText,
      exampleValues: d.exampleValues,
      buttonLabel: d.buttonLabel,
      buttonUrlPattern: d.buttonUrlPattern,
      status: metaStatus,
      metaTemplateId,
      rejectionReason,
      source: d.source,
    });
    if (saved.error) {
      return deps.jsonResponse({ error: saved.error }, 400);
    }
    return deps.jsonResponse({ ok: true, template: saved.template }, 201);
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
      return deps.jsonResponse({ error: "Invalid utility template send request." }, 400);
    }
    const d = parsed.data;
    const gate = await checkUserMetaCapabilityGate({
      userId: user.id,
      assetType: "facebook_page",
      requiredScopes: ["pages_utility_messaging", "pages_messaging"],
    });
    if (!gate.gate.allowed && gate.gate.error) {
      return deps.jsonResponse(
        { error: gate.gate.error.message, structuredError: gate.gate.error },
        403,
      );
    }

    const [templates, consents, channels] = await Promise.all([
      listMessengerUtilityTemplates(user.id),
      listMessagingConsents(user.id),
      getTenantChannels(user.id),
    ]);
    const tpl = templates.find((t) => t.id === d.templateId);
    if (!tpl) return deps.jsonResponse({ error: "Utility template not found." }, 404);
    if (tpl.status === "REJECTED") {
      return deps.jsonResponse({ error: "Cannot dispatch a rejected Messenger template." }, 400);
    }

    const optedOut = consents.some(
      (c) =>
        c.channel === "messenger" &&
        c.contactKey.toLowerCase() === d.customerName.toLowerCase() &&
        Boolean(c.optedOutAt),
    );
    if (optedOut) {
      const err = buildStructuredMetaError(
        "POLICY_BLOCKED",
        "Customer has opted out of Messenger Utility notifications.",
        "Do not send transactional Messenger updates to opted-out customers.",
      );
      return deps.jsonResponse({ error: err.message, structuredError: err }, 403);
    }

    const recipientId =
      d.recipientId || (await getTenantExternalContact(user.id, "Facebook", d.customerName));
    const token =
      (await getMetaVaultToken({ userId: user.id, assetId: tpl.pageId })) ||
      channels?.facebook?.accessToken;

    let delivered = false;
    let deliveryError: string | undefined;
    const utilityPageId = (tpl.pageId || channels?.facebook?.pageId || "").trim();
    if (token && recipientId && utilityPageId) {
      try {
        const res = await fetch(
          `https://graph.facebook.com/v21.0/${encodeURIComponent(utilityPageId)}/messages`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${token}`,
              "content-type": "application/json",
            },
            body: JSON.stringify({
              recipient: { id: recipientId },
              message: {
                template: {
                  name: tpl.name,
                  language: { code: tpl.language },
                  components: [
                    {
                      type: "body",
                      parameters: d.variables.map((v) => ({ type: "text", text: v })),
                    },
                  ],
                },
              },
            }),
          },
        );
        await recordMetaResponseRateHeaders(res.headers);
        const json = (await res.json()) as { error?: { message?: string } };
        if (res.ok) delivered = true;
        else deliveryError = json.error?.message || `Meta Graph HTTP ${res.status}`;
      } catch {
        deliveryError = "Could not reach Messenger Utility send endpoint.";
      }
    } else {
      deliveryError = "Recipient PSID, Page ID, or Page access token unavailable yet.";
    }

    return deps.jsonResponse({
      ok: true,
      delivered,
      ...(deliveryError ? { reason: deliveryError } : {}),
    });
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

    // Facebook Page Insights
    if (
      channels?.facebook?.connected &&
      channels.facebook.pageId &&
      channels.facebook.accessToken
    ) {
      const fbMetrics = activeCatalog.filter((m) => m.platform === "facebook");
      const metricNames = fbMetrics.map((m) => m.key).join(",");
      const valuesByKey: Record<string, number | null> = {};
      let syncErr: string | undefined;

      try {
        const res = await fetch(
          `https://graph.facebook.com/v21.0/${encodeURIComponent(channels.facebook.pageId)}/insights?metric=${encodeURIComponent(metricNames)}&period=days_28`,
          { headers: { Authorization: `Bearer ${channels.facebook.accessToken}` } },
        );
        await recordMetaResponseRateHeaders(res.headers);
        const json = (await res.json()) as {
          data?: Array<{ name?: string; values?: Array<{ value?: unknown }> }>;
          error?: { message?: string };
        };
        if (res.ok && Array.isArray(json.data)) {
          for (const d of json.data) {
            if (!d.name) continue;
            const val = d.values?.[d.values.length - 1]?.value;
            valuesByKey[d.name] = typeof val === "number" ? val : null;
          }
        } else {
          syncErr = json.error?.message || `HTTP ${res.status}`;
        }
      } catch {
        syncErr = "Could not reach Facebook Insights Graph API";
      }

      for (const spec of fbMetrics) {
        const raw = valuesByKey[spec.key];
        const numericVal = typeof raw === "number" ? raw : null;
        rows.push({
          metricKey: spec.key,
          label: spec.label,
          platform: "facebook",
          assetId: channels.facebook.pageId,
          value: numericVal,
          availability:
            numericVal === null ? "unavailable" : numericVal === 0 ? "zero" : "available",
          ...(syncErr ? { reason: redactSensitiveDiagnosticText(syncErr) } : {}),
          points: numericVal === null ? [] : [{ date: now.slice(0, 10), value: numericVal }],
          fetchedAt: now,
        });
      }
    }

    // Instagram Insights
    if (
      channels?.instagram?.connected &&
      channels.instagram.accountId &&
      channels.instagram.accessToken
    ) {
      const igMetrics = activeCatalog.filter((m) => m.platform === "instagram");
      const igBase = getInstagramGraphApiBase(channels.instagram);
      const valuesByKey: Record<string, number | null> = {};
      let syncErr: string | undefined;

      try {
        const metricNames = igMetrics.map((m) => m.key).join(",");
        const res = await fetch(
          `${igBase}/${encodeURIComponent(channels.instagram.accountId)}/insights?metric=${encodeURIComponent(metricNames)}&period=day&metric_type=total_value`,
          { headers: { Authorization: `Bearer ${channels.instagram.accessToken}` } },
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
          for (const d of json.data) {
            if (!d.name) continue;
            const v =
              typeof d.total_value?.value === "number"
                ? d.total_value.value
                : typeof d.values?.[0]?.value === "number"
                  ? d.values[0].value
                  : null;
            valuesByKey[d.name] = v;
          }
        } else {
          syncErr = json.error?.message || `HTTP ${res.status}`;
        }
      } catch {
        syncErr = "Could not reach Instagram Insights Graph API";
      }

      for (const spec of igMetrics) {
        const raw = valuesByKey[spec.key];
        const numericVal = typeof raw === "number" ? raw : null;
        rows.push({
          metricKey: spec.key,
          label: spec.label,
          platform: "instagram",
          assetId: channels.instagram.accountId,
          value: numericVal,
          availability:
            numericVal === null ? "unavailable" : numericVal === 0 ? "zero" : "available",
          ...(syncErr ? { reason: redactSensitiveDiagnosticText(syncErr) } : {}),
          points: numericVal === null ? [] : [{ date: now.slice(0, 10), value: numericVal }],
          fetchedAt: now,
        });
      }
    }

    if (rows.length > 0) {
      await saveSocialInsightRows(user.id, rows);
    }
    const snapshot = await getSocialInsightsSnapshot(user.id);
    return deps.jsonResponse({ ok: true, ...snapshot });
  }

  // ── M07: Ads Manager ───────────────────────────────────────────────────────
  if (pathname === "/api/meta/ads/workspace" && method === "GET") {
    const [workspace, overview] = await Promise.all([
      getAdsWorkspaceForUser(user.id),
      getTenantMetaConnectionsOverview(user.id),
    ]);
    return deps.jsonResponse({
      ...workspace,
      assets: overview.assets,
    });
  }

  if (pathname === "/api/meta/ads/accounts/sync" && method === "POST") {
    const overview = await getTenantMetaConnectionsOverview(user.id);
    const adAssets = overview.assets.filter((a) => a.assetType === "ad_account");
    const synced: Array<{
      adAccountId: string;
      name: string;
      currency: string;
      timezoneName: string;
      accountStatus: number;
      accessTier: "development" | "standard";
      selected: boolean;
    }> = [];

    for (const a of adAssets) {
      const tok = await getMetaVaultToken({ userId: user.id, assetId: a.assetId });
      let status = 1;
      let currency = a.currency || "NGN";
      let timezoneName = a.timezoneName || "Africa/Lagos";
      let name = a.name;

      if (tok) {
        try {
          const res = await fetch(
            `https://graph.facebook.com/v21.0/${encodeURIComponent(a.assetId)}?fields=name,account_status,currency,timezone_name`,
            { headers: { Authorization: `Bearer ${tok}` } },
          );
          await recordMetaResponseRateHeaders(res.headers);
          if (res.ok) {
            const j = (await res.json()) as {
              name?: string;
              account_status?: number;
              currency?: string;
              timezone_name?: string;
            };
            if (j.name) name = j.name;
            if (j.currency) currency = j.currency;
            if (j.timezone_name) timezoneName = j.timezone_name;
            if (typeof j.account_status === "number") status = j.account_status;
          }
        } catch {
          // Keep cached ad account metadata
        }
      }

      synced.push({
        adAccountId: a.assetId,
        name,
        currency,
        timezoneName,
        accountStatus: status,
        accessTier: overview.featureFlags.marketingApiTier,
        selected: a.selected,
      });
    }

    const adAccounts = await syncTenantAdAccounts(user.id, synced);
    return deps.jsonResponse({ ok: true, adAccounts });
  }

  if (pathname === "/api/meta/ads/campaigns" && method === "POST") {
    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return deps.jsonResponse({ error: "Invalid JSON payload." }, 400);
    }
    const parsed = CreatePausedCampaignSchema.safeParse(rawBody);
    if (!parsed.success) {
      return deps.jsonResponse(
        { error: parsed.error.issues[0]?.message || "Invalid campaign wizard payload." },
        400,
      );
    }
    const d = parsed.data;

    const gate = await checkUserMetaCapabilityGate({
      userId: user.id,
      assetType: "ad_account",
      requiredScopes: ["ads_management", "ads_read", "pages_manage_ads"],
    });
    if (!gate.gate.allowed && gate.gate.error) {
      return deps.jsonResponse(
        { error: gate.gate.error.message, structuredError: gate.gate.error },
        403,
      );
    }

    if (d.partnershipGrantId) {
      const pGate = await checkUserMetaCapabilityGate({
        userId: user.id,
        assetType: "facebook_page",
        requiredScopes: ["facebook_branded_content_ads_brand"],
      });
      if (!pGate.gate.allowed && pGate.gate.error) {
        return deps.jsonResponse(
          { error: pGate.gate.error.message, structuredError: pGate.gate.error },
          403,
        );
      }
      const eligibility = await checkPartnershipBoostEligibility({
        userId: user.id,
        grantId: d.partnershipGrantId,
      });
      if (!eligibility.eligible && eligibility.error) {
        return deps.jsonResponse(
          { error: eligibility.error.message, structuredError: eligibility.error },
          403,
        );
      }
    }

    const dailyBudgetMinor = Math.round(d.dailyBudgetNaira * 100);
    const workspace = await getAdsWorkspaceForUser(user.id);
    const adAccount = workspace.adAccounts.find((a) => a.adAccountId === d.adAccountId);
    const tok = await getMetaVaultToken({ userId: user.id, assetId: d.adAccountId });

    let metaCampaignId: string | undefined;
    if (tok) {
      try {
        const res = await fetch(
          `https://graph.facebook.com/v21.0/${encodeURIComponent(d.adAccountId)}/campaigns`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${tok}`,
              "content-type": "application/json",
            },
            body: JSON.stringify({
              name: d.campaignName,
              objective: d.objective,
              status: "PAUSED",
              special_ad_categories: d.specialAdCategories,
            }),
          },
        );
        await recordMetaResponseRateHeaders(res.headers);
        const json = (await res.json()) as { id?: string };
        if (res.ok && json.id) metaCampaignId = json.id;
      } catch {
        // Non-fatal in dev/test sandbox mode; entity persists as PAUSED
      }
    }

    const created = await createPausedCampaignHierarchy({
      userId: user.id,
      actorId: user.id,
      actorEmail: user.email || "merchant",
      adAccountId: d.adAccountId,
      pageId: d.pageId,
      instagramActorId: d.instagramActorId,
      campaignName: d.campaignName,
      objective: d.objective,
      specialAdCategories: d.specialAdCategories,
      dailyBudgetMinor,
      currency: adAccount?.currency || "NGN",
      adSetName: d.adSetName,
      targetingSummary: d.targetingSummary,
      adName: d.adName,
      headline: d.headline,
      primaryText: d.primaryText,
      destinationUrl: d.destinationUrl,
      mediaUrl: d.mediaUrl,
      partnershipContentId: d.partnershipGrantId,
      metaCampaignId,
    });

    return deps.jsonResponse({ ok: true, ...created }, 201);
  }

  if (pathname === "/api/meta/ads/mutate" && method === "POST") {
    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return deps.jsonResponse({ error: "Invalid JSON payload." }, 400);
    }
    const parsed = MutateAdSchema.safeParse(rawBody);
    if (!parsed.success) {
      return deps.jsonResponse({ error: "Invalid ad mutation request." }, 400);
    }
    const d = parsed.data;

    const tierGate = await checkUserMetaCapabilityGate({
      userId: user.id,
      assetType: "ad_account",
      requiredScopes: ["ads_management"],
      requireMarketingStandardTier: d.action === "activate",
    });
    if (d.action === "activate" && !tierGate.gate.allowed && tierGate.gate.error) {
      return deps.jsonResponse(
        { error: tierGate.gate.error.message, structuredError: tierGate.gate.error },
        403,
      );
    }

    const res = await mutateAdCampaignEntity({
      userId: user.id,
      actorId: user.id,
      actorEmail: user.email || "merchant",
      entityType: d.entityType,
      entityId: d.entityId,
      action: d.action,
      dailyBudgetMinor: d.dailyBudgetNaira ? Math.round(d.dailyBudgetNaira * 100) : undefined,
      confirmedSpendModal: d.confirmedSpendModal,
    });
    if (!res.ok) {
      return deps.jsonResponse(
        { error: res.error?.message || "Action blocked", structuredError: res.error },
        400,
      );
    }
    return deps.jsonResponse({ ok: true, entity: res.entity });
  }

  // ── M08: Branded Content Partnerships ──────────────────────────────────────
  if (pathname === "/api/meta/partnerships" && method === "GET") {
    const grants = await listPartnershipGrantsForUser(user.id);
    return deps.jsonResponse({ grants });
  }

  if (pathname === "/api/meta/partnerships/request" && method === "POST") {
    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return deps.jsonResponse({ error: "Invalid JSON payload." }, 400);
    }
    const parsed = RequestPartnershipSchema.safeParse(rawBody);
    if (!parsed.success) {
      return deps.jsonResponse({ error: "Invalid partnership grant request." }, 400);
    }
    const gate = await checkUserMetaCapabilityGate({
      userId: user.id,
      assetType: "facebook_page",
      requiredScopes: ["facebook_branded_content_ads_brand"],
    });
    if (!gate.gate.allowed && gate.gate.error) {
      return deps.jsonResponse(
        { error: gate.gate.error.message, structuredError: gate.gate.error },
        403,
      );
    }
    const channels = await getTenantChannels(user.id);
    const brandPageId = channels?.facebook?.pageId || gate.asset?.assetId || "page_unlinked";
    const d = parsed.data;
    const grant = await upsertPartnershipGrantRecord({
      userId: user.id,
      brandPageId,
      brandPageName: channels?.facebook?.pageName || "Connected Facebook Page",
      creatorId: d.creatorId || d.creatorHandle.replace(/^@/, ""),
      creatorHandle: d.creatorHandle.startsWith("@") ? d.creatorHandle : `@${d.creatorHandle}`,
      contentId: d.contentId,
      captionPreview: d.captionPreview,
      ...(d.permalink ? { permalinkUrl: d.permalink } : {}),
      grantStatus: "pending",
      allowlistStatus: brandPageId !== "page_unlinked" ? "eligible" : "not_allowlisted",
    });
    return deps.jsonResponse({ ok: true, grant }, 201);
  }

  if (pathname === "/api/meta/partnerships/status" && method === "POST") {
    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return deps.jsonResponse({ error: "Invalid JSON payload." }, 400);
    }
    const parsed = UpdatePartnershipStatusSchema.safeParse(rawBody);
    if (!parsed.success) {
      return deps.jsonResponse({ error: "Invalid partnership status action." }, 400);
    }
    const updated = await updatePartnershipGrantStatus({
      userId: user.id,
      grantId: parsed.data.grantId,
      grantStatus: parsed.data.action === "revoke" ? "revoked" : "active",
    });
    if (!updated) return deps.jsonResponse({ error: "Partnership grant not found." }, 404);
    return deps.jsonResponse({ ok: true, grant: updated });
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

    const psidOrIgSid =
      d.psidOrIgSid ||
      (d.customerName
        ? await getTenantExternalContact(user.id, "Instagram", d.customerName)
        : null) ||
      undefined;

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
  metaUserId?: string;
  accessToken: string;
  grantedScopes: string[];
  declinedScopes: string[];
  pages: Array<{
    id?: string;
    name?: string;
    access_token?: string;
    tasks?: string[];
    instagram_business_account?: { id?: string; username?: string };
    connected_instagram_account?: { id?: string; username?: string };
  }>;
  assignedInstagram?: Array<{ id?: string; username?: string }>;
  wabas?: Array<{
    businessId?: string;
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
    currency?: string;
    timezone_name?: string;
  }>;
}) {
  const now = new Date().toISOString();
  const normalizedProvider =
    params.provider === "instagram_login"
      ? ("instagram_direct" as const)
      : ("facebook_business" as const);
  const discovered: Array<
    Omit<MetaAssetRecord, "userId" | "updatedAt" | "grantedScopes" | "declinedScopes"> & {
      rawToken?: string;
    }
  > = [];

  for (const p of params.pages) {
    if (!p.id) continue;
    const pToken = p.access_token || params.accessToken;
    discovered.push({
      id: `asset_fb_${p.id}`,
      assetId: p.id,
      assetType: "facebook_page",
      provider: normalizedProvider,
      name: p.name || `Page ${p.id}`,
      tasks: p.tasks ?? ["MANAGE", "CREATE_CONTENT", "MODERATE", "MESSAGING", "ADVERTISE"],
      selected: params.pages.length === 1,
      state:
        params.declinedScopes.length > 0
          ? "grants_incomplete"
          : params.pages.length === 1
            ? "subscribed_healthy"
            : "discovered",
      apiVersion: "v21.0",
      lastCheckedAt: now,
      rawToken: pToken,
    });

    const ig = p.instagram_business_account ?? p.connected_instagram_account;
    if (ig?.id) {
      discovered.push({
        id: `asset_ig_${ig.id}`,
        assetId: ig.id,
        assetType: "instagram_account",
        provider:
          normalizedProvider === "instagram_direct" ? "instagram_direct" : "instagram_via_meta",
        name: ig.username ? `@${ig.username.replace(/^@/, "")}` : `Instagram ${ig.id}`,
        handle: (ig.username || "").replace(/^@/, ""),
        linkedPageId: p.id,
        tasks: ["MANAGE", "MESSAGING", "CREATE_CONTENT", "MODERATE"],
        selected: params.pages.length === 1,
        state:
          params.declinedScopes.length > 0
            ? "grants_incomplete"
            : params.pages.length === 1
              ? "subscribed_healthy"
              : "discovered",
        apiVersion: "v21.0",
        lastCheckedAt: now,
        rawToken: pToken,
      });
    }
  }

  for (const ig of params.assignedInstagram ?? []) {
    if (!ig.id) continue;
    if (discovered.some((a) => a.assetId === ig.id)) continue;
    discovered.push({
      id: `asset_ig_${ig.id}`,
      assetId: ig.id,
      assetType: "instagram_account",
      provider: normalizedProvider,
      name: ig.username ? `@${ig.username.replace(/^@/, "")}` : `Instagram ${ig.id}`,
      handle: (ig.username || "").replace(/^@/, ""),
      tasks: ["MANAGE", "MESSAGING", "CREATE_CONTENT", "MODERATE"],
      selected: (params.assignedInstagram?.length ?? 0) === 1 && discovered.length === 0,
      state: params.declinedScopes.length > 0 ? "grants_incomplete" : "discovered",
      apiVersion: "v21.0",
      lastCheckedAt: now,
      rawToken: params.accessToken,
    });
  }

  for (const waba of params.wabas ?? []) {
    for (const phone of waba.phone_numbers ?? []) {
      if (!phone.id) continue;
      discovered.push({
        id: `asset_wa_${phone.id}`,
        assetId: phone.id,
        assetType: "whatsapp_waba",
        provider: "whatsapp_embedded",
        name: waba.name || phone.verified_name || `WhatsApp ${phone.id}`,
        handle: phone.display_phone_number || phone.id,
        parentBusinessId: waba.businessId || waba.id,
        verifiedName: phone.verified_name,
        qualityRating: phone.quality_rating,
        tasks: ["MANAGE", "MESSAGING"],
        selected: (waba.phone_numbers?.length ?? 0) === 1 && params.pages.length <= 1,
        state: params.declinedScopes.length > 0 ? "grants_incomplete" : "discovered",
        apiVersion: "v21.0",
        lastCheckedAt: now,
        rawToken: params.accessToken,
      });
    }
  }

  for (const acc of params.adAccounts ?? []) {
    if (!acc.id) continue;
    discovered.push({
      id: `asset_ad_${acc.id}`,
      assetId: acc.id,
      assetType: "ad_account",
      provider: normalizedProvider,
      name: acc.name || acc.id,
      currency: acc.currency || "NGN",
      timezoneName: acc.timezone_name || "Africa/Lagos",
      tasks: ["ADVERTISE", "ANALYZE"],
      selected: (params.adAccounts?.length ?? 0) === 1,
      state: params.declinedScopes.length > 0 ? "grants_incomplete" : "discovered",
      apiVersion: "v21.0",
      lastCheckedAt: now,
      rawToken: params.accessToken,
    });
  }

  const res = await upsertDiscoveredMetaAssets({
    userId: params.userId,
    provider: normalizedProvider,
    grantedScopes: params.grantedScopes,
    declinedScopes: params.declinedScopes,
    assets: discovered,
  });

  if ((params.adAccounts?.length ?? 0) > 0) {
    await syncTenantAdAccounts(
      params.userId,
      (params.adAccounts ?? [])
        .filter((a) => Boolean(a.id))
        .map((a) => ({
          adAccountId: a.id!,
          name: a.name || a.id!,
          currency: a.currency || "NGN",
          timezoneName: a.timezone_name || "Africa/Lagos",
          accountStatus: 1,
          accessTier: "development" as const,
          selected: (params.adAccounts?.length ?? 0) === 1,
        })),
    );
  }

  return res;
}
