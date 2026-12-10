import {
  checkDocumentAccess,
  DOCUMENT_PRIVATE_HEADERS,
  DocumentLinksUnavailableError,
  issueDocumentToken,
  peekDocumentToken,
  retypeDocumentToken,
  revokeDocumentLinks,
} from "./document-links.server";
import type { DocumentType } from "@/lib/document-token";
import crypto from "node:crypto";
import { aggregateInventoryLines, resolveCheckoutDeliveryFee } from "../lib/checkout-inventory";
import { pgAbortCheckout } from "./storefront-pg-repo.server";
import { PostgresRequiredError, getPgAdminClient as getRlAdminClient } from "./postgres-db.server";
import { checkSharedLimit, enforceRateLimits, installProviderBudgetFetch, setProviderCallObserver } from "./rate-limit.server";
import { recordProviderCall } from "./health.server";
import { logEvent, requestIdFor, withRequestId } from "./request-log.server";

installProviderBudgetFetch();
setProviderCallObserver((provider, ok, status, ms) => {
  recordProviderCall(provider, ok, status, ms);
  if (!ok) logEvent("warn", "provider.call_failed", { provider, status, latencyMs: ms });
});
import type { MerchantLimit } from "../lib/rate-limit-policy";

const planCache = new Map<string, { plan: string | null; at: number }>();
async function planForUser(userId: string): Promise<string | null> {
  const hit = planCache.get(userId);
  if (hit && Date.now() - hit.at < 60_000) return hit.plan;
  const admin = getRlAdminClient();
  const { data } = admin
    ? await admin.from("workspace_controls").select("plan").eq("user_id", userId).maybeSingle()
    : { data: null };
  const plan = (data as { plan?: string | null } | null)?.plan ?? null;
  planCache.set(userId, { plan, at: Date.now() });
  return plan;
}

const merchantLimitCache = new Map<string, { limits: MerchantLimit[]; at: number }>();
export function invalidateMerchantLimitCache(userId: string) {
  merchantLimitCache.delete(userId);
}
async function merchantLimitsForUser(userId: string): Promise<MerchantLimit[]> {
  const hit = merchantLimitCache.get(userId);
  if (hit && Date.now() - hit.at < 30_000) return hit.limits;
  const admin = getRlAdminClient();
  if (!admin) return [];
  const { data, error } = await admin
    .from("merchant_rate_limits" as "orders")
    .select("id, policy, period, max_requests, active")
    .eq("user_id", userId)
    .eq("active", true);
  if (error) throw new Error(error.message);
  const limits = (data ?? []) as unknown as MerchantLimit[];
  merchantLimitCache.set(userId, { limits, at: Date.now() });
  return limits;
}
import {
  getRefundLedgerStore,
  type ProviderEventResult,
  type ReserveRefundResult,
} from "./refund-ledger.server";
import {
  OAuthSessionStoreUnavailableError,
  digestOAuthState,
  getOAuthSessionStore,
} from "./oauth-sessions.server";
import { GoogleGenAI, Type } from "@google/genai";
import { z } from "zod";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../integrations/supabase/types";
import {
  hasPermission,
  impersonationDenialReason,
  type ImpersonationScope,
} from "../lib/admin-permissions";
import { getActiveStaffRecord, readTokenAssurance } from "./platform-staff.server";
import { normalizeCustomerProvider } from "../lib/customer-identity";
import {
  buildStorefrontHostname,
  BusinessProfileSettingsSchema,
  extractStoreSlugFromHost,
  extractSubdomainSlugFromSavedDomain,
  formatNaira,
  getStorefrontBaseDomain,
  getTrustModuleCompletion,
  isReservedSubdomain,
  isSafeHttpOrLocalUrl,
  normalizeNigerianWhatsApp,
  normalizeStorefrontThemeConfig,
  normalizeStorefrontTrustConfig,
  NotificationPreferencesSchema,
  OrderDeliveryMethodSchema,
  OrderLineItemSchema,
  OrderPipelineStageSchema,
  OrderRefundFlagSchema,
  PaymentsSetupSchema,
  PrivacyGovernanceSchema,
  RegionPreferencesSchema,
  sanitizeApprovedStorefrontTrust,
  sanitizePublicPixels,
  serializeMediaToken,
  SLUG_REGEX,
  slugifyShopName,
  StorefrontAnalyticsEventTypeSchema,
  StorefrontSnapshotSchema,
  StoreSectionSchema,
  UnifiedPlanIdSchema,
  validateAndApplyCoupon,
  WhatsAppTemplateItemSchema,
  type BillingInvoice,
  type ChannelHealthStatus,
  type OrderLineItem,
  type OrderPipelineRecord,
  type PaymentRecord,
  type PendingStorefrontInquiry,
  type PendingStorefrontOrder,
  type PublicStorefrontPayload,
  type PublicStorefrontProduct,
  type PublicStorefrontReview,
  type StoreSection,
  type TenantChannelsPublicStatus,
  type TikTokPublicChannelSlot,
} from "../lib/storefront-types";
import {
  getUnifiedPlanSpec,
  normalizePlanId,
  UNIFIED_PLAN_SPECS,
  UNIFIED_TOPUP_PACKS,
  type UnifiedPlanId,
} from "../lib/plans";
import {
  isStorefrontBlocked,
  loadPublicStorefrontPayload,
  resolvePublishedStorefront,
} from "./storefront-public.server";
import { handleAdminRoute } from "./admin.server";
import {
  appendEnterpriseAuditDiff,
  createMerchantAppeal,
  dismissBroadcastForUser,
  getActiveBroadcastsForMerchant,
  getDynamicPlanSpec,
  getEffectiveMerchantFeePolicy,
  getPlatformGlobalSettings,
  getPlatformPlansConfig,
  getWebhookEventById,
  listMerchantAppeals,
  markWebhookEventReplayed,
  recordWebhookEvent,
  savePlatformPlansConfig,
  verifyImpersonationToken,
} from "./enterprise-store.server";
import {
  validatePaystackTransactionForIntent,
  type PaystackVerificationData,
} from "../lib/paystack-verification";
import {
  reconcileConfirmedRefund,
  remainingRefundableAmount,
  validateRefundRequest,
} from "../lib/refunds";
import {
  computeOrderTotals,
  createTimelineEvent,
  formatLineItemsSummary,
  hydrateOrdersPipelineWorkspace,
  parseItemsSummaryToLineItems,
  resolveStorefrontEffectiveOrderStatus,
  stageToDefaultSupabaseStatus,
  stripStorefrontSummarySuffix,
} from "../lib/orders-pipeline";
import {
  validatePaystackSubaccountEvidence,
  type MerchantPayoutAccount,
  type PaystackSubaccountEvidence,
} from "../lib/payout-security";
import {
  activateVerifiedMerchantPayoutAccount,
  assertSubaccountNotOwnedByAnotherMerchant,
  getMerchantPayoutState,
  getVerifiedMerchantPayoutAccount,
  PayoutAccountError,
  verifyMerchantPasswordStepUp,
} from "./payout-accounts.server";
import {
  buildAutomaticReceiptMessage,
  buildPaymentNudgeMessage,
  computeSettlementStatus,
  computeSharedFeeSplit,
  DEFAULT_PLATFORM_FEE_PERCENT,
  isConfirmedSettlementStatus,
  isPaymentCompletedStatus,
  matchPaymentStatus,
  NIGERIAN_BANK_DIRECTORY,
  type HydratedPaymentRow,
  type PaymentsWorkspaceSummary,
  type PaystackBankOption,
  type PublicDocumentLineItem,
  type PublicOrderDocument,
} from "../lib/payments-ledger";
import type { PaystackSettlementApiRecord } from "../lib/paystack-settlements";
import {
  reconcilePaystackSettlementsForMerchant,
  reconcilePaystackSettlementWebhook,
} from "./paystack-settlements.server";
import {
  ackPendingItemsForUser,
  addPendingInquiry,
  addPendingOrder,
  bindConversationCustomerIdentity,
  computeInstagramTokenRef,
  deleteAllTenantData,
  disconnectInstagramByAccountId,
  disconnectMetaOAuthByMetaUserId,
  findConversationIdForCustomerIdentity,
  findOtherTenantUsingFacebookPage,
  findOtherTenantUsingInstagramAccount,
  findOtherTenantUsingWhatsAppPhone,
  findTenantByMetaChannelId,
  findTenantByTikTokOpenId,
  findTenantByWhatsAppMetadata,
  getAbandonedBagsForUser,
  getAllWorkspaceControlsLocal,
  getConnectedChannelAssetId,
  getNextOrderNumberForUser,
  getOrdersForGuestTracking,
  getPaymentDocumentKeyByReference,
  getPendingItemsForUser,
  getPendingOrderByNumber,
  getPendingOrderByReference,
  getStorefrontBySlug,
  getStorefrontByUserId,
  getSupabaseAdminClient,
  getSupabaseAdminConfig,
  getTenantBusinessTikTok,
  getTenantCatalogWorkspace,
  getTenantChannels,
  getTenantCustomerIdentityById,
  getTenantCustomersWorkspace,
  getTenantFullExportData,
  getTenantInboxWorkspace,
  getTenantOrdersWorkspace,
  getTenantPaymentsWorkspace,
  getTenantSettingsWorkspace,
  getTenantStorefrontAnalytics,
  isPersistentStorageConfigured,
  isWorkspaceSuspended,
  readPublicCatalogMedia,
  readTenantInboxMedia,
  recordPaystackVerificationOutcome,
  recordStorefrontAnalyticsEvent,
  recordStorefrontCheckoutBundle,
  resolveTenantExternalContact,
  saveTenantExternalContactIdentity,
  saveTenantInboxMedia,
  saveTenantQuickReplies,
  saveTenantStaff,
  saveTenantSuggestedReply,
  setWorkspaceControlLocal,
  updateAbandonedBagStatus,
  updateStorefrontPhoneForUser,
  updateTenantCustomersWorkspace,
  updateTenantFollowUpsWorkspace,
  updateTenantOrdersWorkspace,
  updateTenantPaymentsWorkspace,
  updateTenantSettingsWorkspace,
  updateTenantThreadMeta,
  upsertAbandonedBagRecord,
  upsertStorefront,
  upsertTenantChannels,
  type InstagramConnectionHistoryEntry,
  type TenantInstagramChannel,
  type TenantSocialChannels,
  type TenantTikTokChannel,
} from "./storefront-store.server";
import {
  buildMetaReconnectUrl,
  checkMetaCapabilityAccess,
  classifyMetaGraphError,
  evaluateMetaChannelCapabilitySnapshot,
  META_GRAPH_API_VERSION,
  MetaScopeValidationError,
  validateMetaTokenFamily,
  type MetaCapabilityId,
  type MetaChannelCapabilitySnapshot,
} from "../lib/meta-permissions";
import {
  parseMetaAdAccountGraphNode,
  redactSensitiveDiagnosticText,
} from "../lib/meta-capabilities";
import {
  MetaConfigValidationError,
  resolveMetaLoginConfig,
  summarizeMetaLoginConfigs,
  type MetaLoginConfigDescriptor,
  type MetaLoginTokenType,
  type MetaLoginUseCase,
} from "../lib/meta-login-config";
export {
  MetaConfigValidationError,
  resolveMetaLoginConfig,
  summarizeMetaLoginConfigs,
  type MetaLoginConfigDescriptor,
  type MetaLoginTokenType,
  type MetaLoginUseCase,
};
import {
  inspectMetaPageTasks,
  introspectMetaAccessToken,
  recordMetaGraphErrorIntoSnapshot,
  resolveValidatedInstagramEnvScopes,
  resolveValidatedMetaEnvScopes,
} from "./meta-permissions.server";
import {
  createInstagramAdapter,
  isInstagramTokenExpiringSoon,
  sendFacebookPageMessengerMessage,
} from "./instagram-adapters.server";
import {
  computeEffectiveStock,
  computePriceRange,
  formatCatalogContextForAi,
} from "../lib/catalog";
import { handleCatalogRoute } from "./catalog.server";
import { handleCustomersAndFollowUpsRoute } from "./customers-followups.server";
import { handleInsightsRoute } from "./insights.server";
import { handleSocialContentRoute } from "./social-content.server";
import { handleSocialLeadsRoute, ingestSocialCommentWebhook } from "./social-leads.server";
import {
  hasCompleteMerchantWhatsAppCredentialSet,
  resolveAuthorizedMerchantWhatsAppCredentials,
  sendMerchantWhatsAppCloudText,
  verifyRemoteWhatsAppCredentialSet,
} from "./merchant-whatsapp.server";
import { matchesPlatformWhatsAppCredential } from "./platform-whatsapp.server";
import {
  disconnectTenantMetaAssets,
  enqueueAndDispatchIgConversionEvent,
  findLinkedIdentityByMetaUserId,
  getConfiguredMarketingApiTier,
  ingestPaidLeadRecord,
  linkFacebookIdentityToUser,
  recordInboundWebhookAssetEvent,
  recordMetaDeletionRequest,
  recordMetaResponseRateHeaders,
  setMessagingConsentRecord,
  syncTenantAdAccounts,
  unlinkFacebookIdentityForUser,
  updateMessengerTemplateReviewStatus,
  upsertDiscoveredMetaAssets,
  upsertIncomingPageMention,
} from "./meta-platform.server";
import { completeMetaAssetDiscoveryFromOAuth, handleMetaPlatformRoute } from "./meta-routes.server";
import {
  ensureMetaAssetWebhookSubscription,
  safeUnsubscribeMetaAssetOnDisconnect,
} from "./meta-webhook-lifecycle.server";
import {
  StrictInstagramDirectWebhookPayloadSchema,
  StrictMetaWebhookPayloadSchema,
  StrictWhatsAppWebhookPayloadSchema,
  redactWebhookAuditPayload,
} from "../lib/webhook-security";
import {
  WebhookDurabilityError,
  claimDurableWebhookEventIdempotency,
  drainWebhookQueue,
  enqueueVerifiedWebhookBatch,
  readBoundedRawBodyBytes,
  recordWebhookSecurityReject,
  recoverStuckWebhookJobs,
  registerWebhookJobExecutor,
  replayVerifiedWebhookJob,
  resolveExpectedWebhookSecrets,
  sha256Hex,
  validateWebhookContentType,
  verifyXHubSignature256RawBytes,
  type EnqueueVerifiedWebhookItemInput,
} from "./webhook-reliability.server";
import {
  assertRegisteredTikTokRedirectUri,
  checkTikTokChannelHealth,
  exchangeTikTokOAuthCode,
  fetchTikTokUserProfile,
  findTikTokCommentFromVideo,
  formatTikTokOAuthError,
  getTikTokRuntimeConfig,
  isBusinessTikTokConfigured,
  isTikTokOAuthConfigured,
  resolveTikTokAuthorizeUrl,
  sendTikTokBusinessDirectMessage,
  TIKTOK_REDIRECT_URI,
  verifyTikTokBusinessWebhookSignature,
  type TikTokAccountType,
} from "./tiktok.server";

const DEFAULT_SUPABASE_URL = "https://vjmftozvmglitnkeikiz.supabase.co";
const DEFAULT_SUPABASE_KEY = "sb_publishable_m0T17Vd-N3l67Yb3LUwGWQ_6xbkOZcl";

const ALLOWED_IMAGE_MIMES = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
  "image/gif",
]);
const ALLOWED_AUDIO_MIMES = new Set([
  "audio/ogg",
  "audio/mpeg",
  "audio/mp3",
  "audio/mp4",
  "audio/webm",
  "audio/wav",
  "audio/aac",
  "audio/amr",
]);
const MAX_MEDIA_BYTES = 6 * 1024 * 1024;

/** Shared across all instances via PostgreSQL (see rate-limit.server.ts). */
async function checkRateLimit(bucketKey: string, maxRequests: number, windowMs: number): Promise<boolean> {
  return checkSharedLimit(bucketKey, maxRequests, windowMs, {
    failClosed: bucketKey.startsWith("payout-step-up:") || bucketKey.startsWith("delete:"),
  });
}

function getClientIp(request: Request): string {
  const fwd = request.headers.get("x-forwarded-for");
  if (fwd) {
    const first = fwd.split(",")[0]?.trim();
    if (first) return first;
  }
  return request.headers.get("x-real-ip")?.trim() || "unknown";
}

function getSupabasePublicConfig() {
  return {
    url: process.env["SUPABASE_URL"] || process.env["VITE_SUPABASE_URL"] || DEFAULT_SUPABASE_URL,
    key:
      process.env["SUPABASE_PUBLISHABLE_KEY"] ||
      process.env["VITE_SUPABASE_PUBLISHABLE_KEY"] ||
      DEFAULT_SUPABASE_KEY,
  };
}

function jsonResponse(
  data: unknown,
  status = 200,
  extraHeaders?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "referrer-policy": "same-origin",
      ...(extraHeaders ?? {}),
    },
  });
}

async function verifyRawSupabaseUser(
  request: Request,
): Promise<{ id: string; email?: string | undefined } | null> {
  const authHeader = request.headers.get("authorization") ?? "";
  if (!authHeader.toLowerCase().startsWith("bearer ")) return null;
  const token = authHeader.slice(7).trim();
  if (!token) return null;

  const { url, key } = getSupabasePublicConfig();
  try {
    const res = await fetch(`${url}/auth/v1/user`, {
      headers: {
        apikey: key,
        Authorization: `Bearer ${token}`,
      },
    });
    if (!res.ok) return null;
    const user = (await res.json()) as { id?: string; email?: string };
    if (!user.id) return null;
    return { id: user.id, email: user.email };
  } catch {
    return null;
  }
}

async function verifySupabaseUser(request: Request): Promise<{
  id: string;
  email?: string | undefined;
  impersonatedBy?:
    | {
        adminId: string;
        adminEmail: string;
        sessionId: string;
        expiresAt: string;
        reason: string;
        scope: ImpersonationScope;
        ticketRef: string;
      }
    | undefined;
} | null> {
  const raw = await verifyRawSupabaseUser(request);
  if (!raw) return null;
  const impToken = request.headers.get("x-impersonation-token")?.trim();
  if (!impToken) return raw;
  try {
    const pathname = new URL(request.url).pathname;
    if (pathname.startsWith("/api/admin/")) return raw;
  } catch {
    // Ignore URL parse error
  }
  // Fail closed: a presented impersonation token that cannot be fully verified
  // never falls back to the admin's own identity.
  const session = await verifyImpersonationToken(impToken, raw.id).catch(() => null);
  if (!session) return null;
  try {
    const staff = await getActiveStaffRecord(raw.id);
    if (!staff || !hasPermission(staff.role, "merchants.impersonate")) return null;
    if (readTokenAssurance(request).aal !== "aal2") return null;
  } catch {
    return null;
  }
  return {
    id: session.targetUserId,
    email: session.targetEmail || raw.email,
    impersonatedBy: {
      adminId: session.adminId,
      adminEmail: session.adminEmail,
      sessionId: session.id,
      expiresAt: session.expiresAt,
      reason: session.reason,
      scope: session.scope === "support_edit" ? "support_edit" : "read_only",
      ticketRef: session.ticketRef,
    },
  };
}

function getUserScopedSupabaseClient(request: Request): SupabaseClient<Database> | null {
  const authHeader = request.headers.get("authorization") ?? "";
  if (!authHeader.toLowerCase().startsWith("bearer ")) return null;
  const { url, key } = getSupabasePublicConfig();
  return createClient<Database>(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      headers: { Authorization: authHeader },
      fetch: (input, init) => fetch(input, { ...init, cache: "no-store" }),
    },
  });
}

async function ensureCustomerInSupabaseAdmin(
  admin: SupabaseClient<Database>,
  params: {
    userId: string;
    name: string;
    phone?: string | undefined;
    channel: string;
    notes?: string | undefined;
    tag?: string | undefined;
  },
): Promise<void> {
  const cleanName = params.name.trim();
  if (!cleanName) return;
  try {
    const { data: existing } = await admin
      .from("customers")
      .select("id,phone")
      .eq("user_id", params.userId)
      .ilike("name", cleanName)
      .limit(1)
      .maybeSingle();

    if (existing) {
      if (params.phone && !existing.phone) {
        await admin.from("customers").update({ phone: params.phone }).eq("id", existing.id);
      }
      return;
    }

    await admin.from("customers").insert({
      user_id: params.userId,
      name: cleanName,
      phone: params.phone ?? "",
      channel: params.channel,
      notes: params.notes ?? "",
      tags: params.tag ? [params.tag] : [],
    });
  } catch {
    // Non-fatal; browser sync also ensures customer record
  }
}

async function tryMirrorOrderToSupabaseAdmin(order: PendingStorefrontOrder): Promise<boolean> {
  const cfg = getSupabaseAdminConfig();
  if (!cfg) return false;
  try {
    const admin = createClient<Database>(cfg.url, cfg.serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const { data: existingMatches } = await admin
      .from("orders")
      .select("id,customer_name,status")
      .eq("user_id", order.userId)
      .eq("order_number", order.orderNumber)
      .limit(5);

    const sameCustomerOrder = (existingMatches ?? []).find(
      (row) => row.customer_name.trim().toLowerCase() === order.customerName.trim().toLowerCase(),
    );

    if (sameCustomerOrder) {
      if (
        order.status === "paid" &&
        (sameCustomerOrder.status === "awaiting" || sameCustomerOrder.status === "quoted")
      ) {
        await admin
          .from("orders")
          .update({ status: "paid" })
          .eq("id", sameCustomerOrder.id)
          .eq("user_id", order.userId);
      }
    } else {
      let orderNumberToInsert = order.orderNumber;
      if ((existingMatches ?? []).length > 0) {
        const { data: maxRow } = await admin
          .from("orders")
          .select("order_number")
          .eq("user_id", order.userId)
          .order("order_number", { ascending: false })
          .limit(1)
          .maybeSingle();
        orderNumberToInsert = Math.max((maxRow?.order_number ?? 1000) + 1, order.orderNumber + 1);
      }
      const { error } = await admin.from("orders").insert({
        user_id: order.userId,
        order_number: orderNumberToInsert,
        customer_name: order.customerName,
        items: order.itemsSummary,
        total: order.total,
        status: order.status,
        channel: order.channel,
      });
      if (error) return false;
    }

    await ensureCustomerInSupabaseAdmin(admin, {
      userId: order.userId,
      name: order.customerName,
      phone: order.customerPhone,
      channel: "Website",
      notes: order.deliveryAddress ? `Delivery: ${order.deliveryAddress}` : "",
      tag: "Website shopper",
    });

    return true;
  } catch {
    return false;
  }
}

async function tryMirrorInquiryToSupabaseAdmin(
  inquiry: PendingStorefrontInquiry,
): Promise<boolean> {
  const cfg = getSupabaseAdminConfig();
  if (!cfg) return false;
  try {
    const admin = createClient<Database>(cfg.url, cfg.serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    let conversationId = "";
    if (inquiry.customerIdentityId) {
      // Strictly resolve by immutable customerIdentityId — never merge same-name social buyers.
      const boundId =
        inquiry.conversationId ||
        (await findConversationIdForCustomerIdentity(inquiry.userId, inquiry.customerIdentityId));
      if (boundId) {
        const { data: boundConvo } = await admin
          .from("conversations")
          .select("id")
          .eq("id", boundId)
          .eq("user_id", inquiry.userId)
          .maybeSingle();
        conversationId = boundConvo?.id ?? "";
      }
    } else {
      // Storefront web inquiry without an external social identity ID
      const { data: existingConvo } = await admin
        .from("conversations")
        .select("id")
        .eq("user_id", inquiry.userId)
        .eq("channel", inquiry.channel)
        .ilike("customer_name", inquiry.customerName.trim())
        .order("updated_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      conversationId = existingConvo?.id ?? "";
    }

    if (conversationId) {
      await admin
        .from("conversations")
        .update({
          mode: "you",
          customer_name: inquiry.customerName.trim(),
          updated_at: new Date().toISOString(),
        })
        .eq("id", conversationId)
        .eq("user_id", inquiry.userId);
    } else {
      const { data: created, error: convoErr } = await admin
        .from("conversations")
        .insert({
          user_id: inquiry.userId,
          customer_name: inquiry.customerName.trim(),
          channel: inquiry.channel,
          mode: "you",
        })
        .select("id")
        .single();
      if (convoErr || !created) return false;
      conversationId = created.id;
    }

    inquiry.conversationId = conversationId;
    if (inquiry.customerIdentityId && inquiry.externalCustomerId) {
      await bindConversationCustomerIdentity({
        userId: inquiry.userId,
        conversationId,
        identity: {
          id: inquiry.customerIdentityId,
          provider: inquiry.provider ?? normalizeCustomerProvider(inquiry.channel),
          assetId: inquiry.assetId || "default",
          providerScopedId: inquiry.externalCustomerId,
          ...(inquiry.customerHandle ? { handle: inquiry.customerHandle } : {}),
        },
      }).catch(() => undefined);
    }

    const { error: msgErr } = await admin.from("messages").insert({
      user_id: inquiry.userId,
      conversation_id: conversationId,
      sender: "customer",
      body: inquiry.body,
    });
    if (msgErr) return false;

    if (inquiry.customerPhone) {
      await ensureCustomerInSupabaseAdmin(admin, {
        userId: inquiry.userId,
        name: inquiry.customerName,
        phone: inquiry.customerPhone,
        channel: inquiry.channel,
      });
    }

    return true;
  } catch {
    return false;
  }
}

async function lookupProfileByUserIdFromSupabasePostgres(userId: string): Promise<{
  userId: string;
  slug: string;
  businessName: string;
  phone: string;
  published: boolean;
} | null> {
  const cfg = getSupabaseAdminConfig();
  if (!cfg) return null;
  try {
    const admin = createClient<Database>(cfg.url, cfg.serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: profile } = await admin
      .from("profiles")
      .select("id,business_name,phone,site_domain,site_published")
      .eq("id", userId)
      .maybeSingle();
    if (!profile) return null;
    return {
      userId: profile.id,
      slug: slugifyShopName(
        profile.site_domain || profile.business_name || `shop-${userId.slice(0, 6)}`,
      ),
      businessName: profile.business_name || "Oja Shop",
      phone: profile.phone || "",
      published: Boolean(profile.site_published),
    };
  } catch {
    return null;
  }
}

async function lookupTenantBySlugFromSupabasePostgres(cleanSlug: string): Promise<{
  userId: string;
  slug: string;
  businessName: string;
  whatsappPhone: string;
} | null> {
  const cfg = getSupabaseAdminConfig();
  if (!cfg) return null;
  try {
    const admin = createClient<Database>(cfg.url, cfg.serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: profiles } = await admin
      .from("profiles")
      .select("id,business_name,phone,site_domain");
    const matched = (profiles ?? []).find((p) => {
      const bizSlug = slugifyShopName(p.business_name || "");
      const domSlug = slugifyShopName(p.site_domain || "");
      return (
        bizSlug === cleanSlug ||
        (p.site_domain &&
          (p.site_domain.toLowerCase().trim() === cleanSlug || domSlug === cleanSlug))
      );
    });
    if (!matched) return null;
    return {
      userId: matched.id,
      slug: cleanSlug,
      businessName: matched.business_name || "Oja Shop",
      whatsappPhone: matched.phone || "",
    };
  } catch {
    return null;
  }
}

async function lookupTenantByPhoneFromSupabasePostgres(phoneDigits: string): Promise<{
  userId: string;
  slug: string;
  businessName: string;
  whatsappPhone: string;
} | null> {
  const digits = phoneDigits.replace(/\D/g, "");
  if (digits.length < 10) return null;
  const tail = digits.slice(-10);
  const cfg = getSupabaseAdminConfig();
  if (!cfg) return null;
  try {
    const admin = createClient<Database>(cfg.url, cfg.serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: profiles } = await admin
      .from("profiles")
      .select("id,business_name,phone,site_domain");
    const matched = (profiles ?? []).find((p) => {
      const d = (p.phone || "").replace(/\D/g, "");
      return d.length >= 10 && d.slice(-10) === tail;
    });
    if (!matched) return null;
    return {
      userId: matched.id,
      slug: slugifyShopName(matched.site_domain || matched.business_name || "shop"),
      businessName: matched.business_name || "Oja Shop",
      whatsappPhone: matched.phone || "",
    };
  } catch {
    return null;
  }
}

function safeTimingEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}


function getPlatformSupportInfo() {
  return {
    name: "selliboo",
    supportPhone: process.env["PLATFORM_SUPPORT_PHONE"]?.trim() || "+234 800 652 7467",
    supportEmail: process.env["PLATFORM_SUPPORT_EMAIL"]?.trim() || "support@selliboo.com.ng",
  };
}

function createDocumentToken(params: {
  userId: string;
  key: string;
  orderNumber?: number | undefined;
  type?: DocumentType | undefined;
}): string {
  return issueDocumentToken({
    userId: params.userId,
    key: params.key,
    type: params.type ?? "invoice",
    ...(params.orderNumber !== undefined ? { orderNumber: params.orderNumber } : {}),
  });
}

function maskPhone(v: string): string {
  const d = v.replace(/\s+/g, "");
  return d.length <= 6 ? d.replace(/.(?=.{2})/g, "•") : `${d.slice(0, 4)}•••${d.slice(-3)}`;
}

function maskEmail(v: string): string {
  const [name, domain] = v.split("@");
  if (!name || !domain) return v ? "•••" : "";
  return `${name.slice(0, 2)}•••@${domain}`;
}

function resolvePublicPayerEmail(
  rawEmail: string | undefined,
  slug: string,
  orderNum: number,
): string {
  const trimmed = (rawEmail || "").trim();
  if (/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(trimmed)) {
    return trimmed;
  }
  const cleanSlugPart =
    slug
      .toLowerCase()
      .replace(/[^a-z0-9-]/g, "")
      .replace(/^-+|-+$/g, "")
      .slice(0, 24) || "shop";
  return `orders+${cleanSlugPart}-${orderNum}@selliboo.com.ng`;
}

type PayoutDestinationCheck =
  { ok: true; account: MerchantPayoutAccount } | { ok: false; response: Response };

async function requireVerifiedPayoutDestination(userId: string): Promise<PayoutDestinationCheck> {
  try {
    const account = await getVerifiedMerchantPayoutAccount(userId);
    if (!account) {
      return {
        ok: false,
        response: jsonResponse(
          {
            error:
              "Verify your Paystack payout account before using online checkout. No payment link was created.",
            code: "PAYOUT_ACCOUNT_UNVERIFIED",
          },
          409,
        ),
      };
    }
    return { ok: true, account };
  } catch (error) {
    if (error instanceof PayoutAccountError) {
      return {
        ok: false,
        response: jsonResponse({ error: error.message, code: error.code }, error.status),
      };
    }
    return {
      ok: false,
      response: jsonResponse(
        {
          error: "Payout verification is unavailable. Online checkout remains disabled.",
          code: "PAYOUT_VERIFICATION_UNAVAILABLE",
        },
        503,
      ),
    };
  }
}

function payoutAccountErrorResponse(error: unknown): Response {
  if (error instanceof PayoutAccountError) {
    return jsonResponse({ error: error.message, code: error.code }, error.status);
  }
  console.error("[payments/subaccount] activation failed", error);
  return jsonResponse(
    { error: "Could not activate the payout account. Online checkout remains disabled." },
    503,
  );
}

function buildPaystackSubaccountFields(params: {
  subaccountCode: string;
  chargeAmountNaira: number;
  platformFeeNaira: number;
}): Record<string, unknown> {
  const cleanCode = params.subaccountCode.trim();
  if (!/^ACCT_/i.test(cleanCode)) return {};
  const chargeKobo = Math.round(params.chargeAmountNaira * 100);
  const rawTxChargeKobo = Math.round(params.platformFeeNaira * 100);
  const safeTxChargeKobo = Math.max(0, Math.min(chargeKobo - 100, rawTxChargeKobo));
  const result: Record<string, unknown> = {
    subaccount: cleanCode,
    bearer: "subaccount",
  };
  if (safeTxChargeKobo > 0 && safeTxChargeKobo < chargeKobo) {
    result["transaction_charge"] = safeTxChargeKobo;
  }
  return result;
}

const GenerateSectionBodySchema = z.object({
  prompt: z.string().trim().min(3, "Describe the section you want to add").max(600),
  shopName: z.string().trim().max(160).default("Oja Shop"),
  businessType: z.string().trim().max(80).default("General retail"),
});

const AckPendingBodySchema = z.object({
  orderIds: z.array(z.string().min(1)).max(100).default([]),
  inquiryIds: z.array(z.string().min(1)).max(100).default([]),
});

const CheckoutBodySchema = z.object({
  customerName: z.string().trim().min(2, "Enter your full name").max(120),
  customerPhone: z.string().trim().min(7, "Enter a valid phone or WhatsApp number").max(25),
  customerEmail: z
    .string()
    .trim()
    .email("Enter a valid email address")
    .optional()
    .or(z.literal("")),
  deliveryMethod: z.enum(["delivery", "pickup"]).default("delivery"),
  deliveryAreaId: z.string().trim().max(80).optional(),
  deliveryAddress: z.string().trim().min(2, "Enter a delivery address or pickup note").max(300),
  note: z.string().trim().max(400).optional(),
  couponCode: z.string().trim().max(40).optional(),
  paymentMethod: z.enum(["paystack", "whatsapp"]),
  items: z
    .array(
      z.object({
        productId: z.string().min(1),
        variantId: z.string().trim().max(100).optional(),
        variantTitle: z.string().trim().max(140).optional(),
        quantity: z.number().int().min(1).max(99),
      }),
    )
    .min(1, "Add at least one item to your bag"),
});

const InquirySubmitSchema = z.object({
  sectionId: z.string().min(1).max(80),
  customerName: z.string().trim().min(2, "Enter your name").max(120),
  contact: z.string().trim().max(80).optional(),
  answers: z.record(z.string().max(500)).default({}),
});

const SendWhatsAppBodySchema = z.object({
  customerName: z.string().trim().min(1, "Customer name is required").max(120),
  customerPhone: z.string().trim().max(30).optional(),
  message: z.string().trim().min(1, "Message is required").max(1600),
  orderNumber: z.number().int().positive().optional(),
  itemsSummary: z.string().trim().max(500).optional(),
  amount: z.number().int().min(0).optional(),
  attachPaystackLink: z.boolean().default(false),
});

const ConnectWhatsAppSchema = z
  .object({
    displayPhone: z.string().trim().max(30).default(""),
    phoneNumberId: z.string().trim().max(80).default(""),
    wabaId: z.string().trim().max(80).default(""),
    connectionMode: z.enum(["oauth", "easy", "manual"]).optional(),
    accessToken: z.string().trim().max(500).optional(),
    verifyToken: z.string().trim().max(120).optional(),
    appSecret: z.string().trim().max(120).optional(),
    registerPin: z.string().trim().max(10).optional(),
  })
  .refine(
    (d) => d.displayPhone.replace(/\D/g, "").length >= 7 || d.phoneNumberId.trim().length >= 3,
    {
      message: "Enter your business WhatsApp number or Cloud API Phone Number ID",
    },
  )
  .refine((d) => !d.registerPin || /^\d{6}$/.test(d.registerPin.trim()), {
    message: "Cloud API registration PIN must be exactly 6 digits",
  });

const ConnectInstagramSchema = z
  .object({
    accountId: z.string().trim().max(80).default(""),
    handle: z.string().trim().max(80).default(""),
    connectionMode: z.enum(["oauth", "easy", "manual"]).optional(),
    authProvider: z.enum(["meta", "instagram_login"]).optional(),
    linkedPageId: z.string().trim().max(80).optional(),
    linkedPageName: z.string().trim().max(120).optional(),
    confirmSwitch: z.boolean().optional(),
    accessToken: z.string().trim().max(500).optional(),
    verifyToken: z.string().trim().max(120).optional(),
    appSecret: z.string().trim().max(120).optional(),
  })
  .refine((d) => d.handle.replace(/^@/, "").length >= 2 || d.accountId.length >= 2, {
    message: "Enter your Instagram handle (e.g. @mybrand) or connect with Meta",
  });

const ConnectFacebookSchema = z
  .object({
    pageId: z.string().trim().max(80).default(""),
    pageName: z.string().trim().max(120).default(""),
    connectionMode: z.enum(["oauth", "easy", "manual"]).optional(),
    accessToken: z.string().trim().max(500).optional(),
    verifyToken: z.string().trim().max(120).optional(),
    appSecret: z.string().trim().max(120).optional(),
  })
  .refine((d) => d.pageName.length >= 2 || d.pageId.length >= 2, {
    message: "Enter your Facebook Page name or connect with Meta",
  });

const ConnectTikTokSchema = z
  .object({
    handle: z.string().trim().max(80).default(""),
    displayName: z.string().trim().max(120).default(""),
    accountType: z.literal("business").default("business"),
    connectionMode: z.enum(["oauth", "easy", "manual"]).optional(),
  })
  .refine((d) => d.handle.replace(/^@/, "").length >= 2 || d.displayName.length >= 2, {
    message: "Enter your TikTok Business @handle (e.g. @mybrand)",
  });

const ChannelReplySchema = z
  .object({
    channel: z.enum(["Instagram", "Facebook", "TikTok"]),
    customerName: z.string().trim().max(120).optional(),
    conversationId: z.string().trim().max(160).optional(),
    customerIdentityId: z.string().trim().max(160).optional(),
    recipientId: z.string().trim().max(160).optional(),
    message: z.string().trim().min(1).max(1600),
  })
  .refine(
    (d) => Boolean(d.customerIdentityId || d.conversationId || d.recipientId || d.customerName),
    { message: "Specify a customerIdentityId, conversationId, recipientId, or customerName." },
  );

const ThreadMetaSchema = z.object({
  conversationId: z.string().trim().min(1).max(120),
  internalNote: z.string().max(1500).optional(),
  assignedToId: z.string().max(80).optional(),
  statusLabel: z.enum(["needs_action", "waiting_customer", "handled"]).optional(),
  customerIdentityId: z.string().trim().min(1).max(160).optional(),
});

const QuickRepliesSaveSchema = z.object({
  quickReplies: z
    .array(
      z.object({
        id: z.string().trim().min(1).max(80),
        title: z.string().trim().min(1).max(80),
        body: z.string().trim().min(1).max(1000),
        channel: z.enum(["all", "WhatsApp", "Instagram", "Facebook"]).optional(),
      }),
    )
    .max(40),
});

const StaffSaveSchema = z.object({
  staff: z
    .array(
      z.object({
        id: z.string().trim().min(1).max(80),
        name: z.string().trim().min(1).max(80),
        role: z.string().trim().min(1).max(60),
      }),
    )
    .max(25),
});

const SuggestReplySchema = z.object({
  conversationId: z.string().trim().min(1).max(120),
  customerName: z.string().trim().min(1).max(120),
  channel: z.string().trim().min(1).max(40),
  orderSummary: z.string().max(600).default(""),
  recentMessages: z
    .array(
      z.object({
        sender: z.string().max(30),
        body: z.string().max(1200),
      }),
    )
    .max(12)
    .default([]),
});

const ResolveSuggestReplySchema = z.object({
  conversationId: z.string().trim().min(1).max(120),
  action: z.enum(["approve", "dismiss"]),
});

const UploadMediaSchema = z.object({
  kind: z.enum(["image", "audio"]),
  mimeType: z.string().trim().min(3).max(80),
  base64Data: z.string().min(4).max(9_000_000),
  label: z.string().trim().max(120).optional(),
});

async function handleGenerateSection(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON payload." }, 400);
  }

  const parsedInput = GenerateSectionBodySchema.safeParse(rawBody);
  if (!parsedInput.success) {
    return jsonResponse(
      { error: parsedInput.error.issues[0]?.message || "Invalid section request." },
      400,
    );
  }

  const apiKey = process.env["GEMINI_API_KEY"];
  if (!apiKey) {
    return jsonResponse(
      {
        error:
          "GEMINI_API_KEY is not configured. Add GEMINI_API_KEY in Settings > Secrets to generate storefront sections with AI.",
      },
      503,
    );
  }

  const { prompt, shopName, businessType } = parsedInput.data;

  try {
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { "User-Agent": "aistudio-build" } },
    });

    const response = await ai.models.generateContent({
      model: "gemini-4-hydrogen",
      contents: `Shop name: ${shopName}
Business focus: ${businessType}
Merchant request: ${prompt}

Choose the single best storefront section type for this request and populate ONLY the matching typed field plus title.`,
      config: {
        systemInstruction:
          "You design clean, trustworthy storefront sections for Nigerian SME retail shops. Use plain Nigerian English, Naira (₦) formatting for any prices or delivery fees, and practical copy without hype or placeholder lorem ipsum. Pick exactly one section type from: promo_banner, info_table, faq_accordion, highlight_grid, inquiry_form, announcement_strip. For ctaTarget or linkTarget use '#catalog' or '#contact'.",
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            type: {
              type: Type.STRING,
              enum: [
                "promo_banner",
                "info_table",
                "faq_accordion",
                "highlight_grid",
                "inquiry_form",
                "announcement_strip",
              ],
            },
            title: { type: Type.STRING },
            promo_banner: {
              type: Type.OBJECT,
              properties: {
                eyebrow: { type: Type.STRING },
                headline: { type: Type.STRING },
                body: { type: Type.STRING },
                ctaLabel: { type: Type.STRING },
                ctaTarget: { type: Type.STRING },
              },
              required: ["headline", "body", "ctaLabel", "ctaTarget"],
            },
            info_table: {
              type: Type.OBJECT,
              properties: {
                subtitle: { type: Type.STRING },
                col1Label: { type: Type.STRING },
                col2Label: { type: Type.STRING },
                rows: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      label: { type: Type.STRING },
                      detail: { type: Type.STRING },
                      note: { type: Type.STRING },
                    },
                    required: ["label", "detail"],
                  },
                },
              },
              required: ["col1Label", "col2Label", "rows"],
            },
            faq_accordion: {
              type: Type.OBJECT,
              properties: {
                subtitle: { type: Type.STRING },
                items: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      question: { type: Type.STRING },
                      answer: { type: Type.STRING },
                    },
                    required: ["question", "answer"],
                  },
                },
              },
              required: ["items"],
            },
            highlight_grid: {
              type: Type.OBJECT,
              properties: {
                subtitle: { type: Type.STRING },
                items: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      heading: { type: Type.STRING },
                      description: { type: Type.STRING },
                    },
                    required: ["heading", "description"],
                  },
                },
              },
              required: ["items"],
            },
            inquiry_form: {
              type: Type.OBJECT,
              properties: {
                subtitle: { type: Type.STRING },
                fields: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      label: { type: Type.STRING },
                      placeholder: { type: Type.STRING },
                      required: { type: Type.BOOLEAN },
                    },
                    required: ["label", "placeholder", "required"],
                  },
                },
                submitLabel: { type: Type.STRING },
                successMessage: { type: Type.STRING },
              },
              required: ["fields", "submitLabel", "successMessage"],
            },
            announcement_strip: {
              type: Type.OBJECT,
              properties: {
                message: { type: Type.STRING },
                linkLabel: { type: Type.STRING },
                linkTarget: { type: Type.STRING },
              },
              required: ["message"],
            },
          },
          required: ["type", "title"],
        },
      },
    });

    const text = response.text;
    if (!text) {
      return jsonResponse({ error: "AI returned an empty response. Please try again." }, 502);
    }

    const generated = JSON.parse(text) as Record<string, unknown>;
    const secType = generated["type"] as StoreSection["type"];
    const rawTitle = generated["title"];
    const candidate = {
      id: `sec_${crypto.randomUUID().slice(0, 8)}`,
      type: secType,
      title: typeof rawTitle === "string" && rawTitle.trim() ? rawTitle.trim() : "Custom section",
      visible: true,
      order: 0,
      promptOrigin: prompt,
      data: generated[secType],
    };

    const validated = StoreSectionSchema.safeParse(candidate);
    if (!validated.success) {
      return jsonResponse(
        {
          error: "Generated section did not match expected format. Try rephrasing your prompt.",
        },
        502,
      );
    }

    return jsonResponse({ section: validated.data });
  } catch (err) {
    console.error("[ai/generate-section]", err);
    return jsonResponse(
      {
        error:
          err instanceof Error
            ? `Could not generate section: ${err.message}`
            : "Could not generate section right now.",
      },
      502,
    );
  }
}

async function handleGetMine(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  const [storefront, pending, tenantChannels] = await Promise.all([
    getStorefrontByUserId(user.id),
    getPendingItemsForUser(user.id),
    getTenantChannels(user.id),
  ]);

  return jsonResponse({
    storefront,
    pendingOrders: pending.orders,
    pendingInquiries: pending.inquiries,
    baseDomain: getStorefrontBaseDomain(),
    envStatus: {
      geminiConfigured: Boolean(process.env["GEMINI_API_KEY"]),
      paystackConfigured: Boolean(process.env["PAYSTACK_SECRET_KEY"]),
      whatsappConfigured: Boolean(process.env["WHATSAPP_VERIFY_TOKEN"]?.trim()),
      whatsappCloudApiConfigured: hasCompleteMerchantWhatsAppCredentialSet(
        tenantChannels?.whatsapp,
      ),
      storagePersistent: isPersistentStorageConfigured(),
    },
  });
}

async function handleSyncStorefront(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  if (!isPersistentStorageConfigured()) {
    return jsonResponse(
      {
        error:
          "SUPABASE_SERVICE_ROLE_KEY is missing in Vercel Environment Variables. Add it and redeploy so your published storefront persists.",
      },
      503,
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON payload." }, 400);
  }

  const parsed = StorefrontSnapshotSchema.safeParse(body);
  if (!parsed.success) {
    return jsonResponse(
      { error: parsed.error.issues[0]?.message || "Invalid storefront data." },
      400,
    );
  }

  if (parsed.data.userId !== user.id) {
    return jsonResponse({ error: "You can only update your own storefront." }, 403);
  }

  const normalizedSlug = parsed.data.slug.toLowerCase().trim();
  if (isReservedSubdomain(normalizedSlug)) {
    return jsonResponse(
      { error: "That subdomain name is reserved. Choose another store subdomain." },
      400,
    );
  }

  // Sanitize any unsafe product or link URLs before persisting
  const cleanCustomDomain = parsed.data.customDomain
    ? parsed.data.customDomain
        .trim()
        .toLowerCase()
        .replace(/^https?:\/\//, "")
        .replace(/\/.*$/, "")
    : undefined;
  let normalizedTrust = parsed.data.trust
    ? normalizeStorefrontTrustConfig(parsed.data.trust)
    : undefined;
  if (normalizedTrust) {
    const completion = getTrustModuleCompletion(normalizedTrust);
    normalizedTrust = {
      identity: {
        ...normalizedTrust.identity,
        approved: completion.identity.isLive,
      },
      returnsPolicy: {
        ...normalizedTrust.returnsPolicy,
        approved: completion.returnsPolicy.isLive,
      },
      dispatchPolicy: {
        ...normalizedTrust.dispatchPolicy,
        approved: completion.dispatchPolicy.isLive,
      },
      paymentTrust: {
        ...normalizedTrust.paymentTrust,
        approved: completion.paymentTrust.isLive,
      },
      productProof: {
        ...normalizedTrust.productProof,
        approved: completion.productProof.isLive,
      },
      trackRecordAndFaq: {
        ...normalizedTrust.trackRecordAndFaq,
        approved: completion.trackRecordAndFaq.isLive,
      },
    };
  }

  const normalizedTheme = parsed.data.theme
    ? normalizeStorefrontThemeConfig(parsed.data.theme)
    : undefined;
  const sanitizedPixels = parsed.data.pixels ? sanitizePublicPixels(parsed.data.pixels) : undefined;

  const sanitizedSnapshot = {
    ...parsed.data,
    slug: normalizedSlug,
    ...(cleanCustomDomain ? { customDomain: cleanCustomDomain } : {}),
    ...(normalizedTrust ? { trust: normalizedTrust } : {}),
    ...(normalizedTheme ? { theme: normalizedTheme } : {}),
    ...(parsed.data.coupons !== undefined ? { coupons: parsed.data.coupons } : {}),
    ...(sanitizedPixels
      ? { pixels: sanitizedPixels }
      : parsed.data.pixels !== undefined
        ? { pixels: { metaPixelId: "", ga4MeasurementId: "" } }
        : {}),
    products: parsed.data.products.map((p) => ({
      ...p,
      imageUrl: p.imageUrl && isSafeHttpOrLocalUrl(p.imageUrl) ? p.imageUrl.trim() : undefined,
    })),
  };

  try {
    const result = await upsertStorefront(sanitizedSnapshot);
    if (!result.ok) {
      return jsonResponse({ error: result.conflict }, 409);
    }

    return jsonResponse({ storefront: result.snapshot });
  } catch (err) {
    console.error("[storefront/sync]", err);
    return jsonResponse(
      {
        error:
          err instanceof Error
            ? err.message
            : "Could not persist storefront data. Check server logs.",
      },
      500,
    );
  }
}

async function handleAckPending(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON payload." }, 400);
  }

  const parsed = AckPendingBodySchema.safeParse(body);
  if (!parsed.success) {
    return jsonResponse({ error: "Invalid acknowledgment payload." }, 400);
  }

  await ackPendingItemsForUser(user.id, parsed.data.orderIds, parsed.data.inquiryIds);
  return jsonResponse({ ok: true });
}

async function handlePublicGetStorefront(slug: string, request?: Request): Promise<Response> {
  const cleanSlug = slug.toLowerCase().trim();
  if (!SLUG_REGEX.test(cleanSlug)) {
    return jsonResponse({ error: "Shop not found." }, 404);
  }

  const hasAuth = Boolean(request?.headers.get("authorization"));
  const viewer = hasAuth && request ? await verifySupabaseUser(request) : null;

  const payload = await loadPublicStorefrontPayload(cleanSlug, viewer?.id);
  if (!payload) {
    return jsonResponse({ error: "This shop is not live yet." }, 404);
  }

  return jsonResponse(payload);
}

async function handlePublicCreateOrder(request: Request, slug: string): Promise<Response> {
  const cleanSlug = slug.toLowerCase().trim();
  if (!SLUG_REGEX.test(cleanSlug)) {
    return jsonResponse({ error: "Shop not found." }, 404);
  }

  const snapshot = await resolvePublishedStorefront(cleanSlug);
  if (!snapshot) {
    return jsonResponse({ error: "This shop is not live right now." }, 404);
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid order request." }, 400);
  }

  const parsed = CheckoutBodySchema.safeParse(body);
  if (!parsed.success) {
    return jsonResponse(
      { error: parsed.error.issues[0]?.message || "Please check your order details." },
      400,
    );
  }

  const input = parsed.data;
  const [catalogWs, settingsWs] = await Promise.all([
    getTenantCatalogWorkspace(snapshot.userId),
    getTenantSettingsWorkspace(snapshot.userId),
  ]);

  const legacyProducts = new Map(snapshot.products.filter((p) => p.visible).map((p) => [p.id, p]));

  let itemsSubtotal = 0;
  const lineSummaries: string[] = [];
  const stockDecrements: Array<{ productId: string; variantId?: string | undefined; qty: number }> =
    [];

  for (const item of input.items) {
    const catProd = catalogWs.products[item.productId];
    if (catProd) {
      if (!catProd.available) {
        return jsonResponse({ error: `${catProd.name} is currently unavailable.` }, 400);
      }

      if (catProd.variants.length > 0) {
        const variant = item.variantId
          ? catProd.variants.find((v) => v.id === item.variantId && v.available)
          : catProd.variants.find((v) => v.available);

        if (!variant) {
          return jsonResponse(
            { error: `Please select an available option for ${catProd.name}.` },
            400,
          );
        }
        if (typeof variant.stockCount === "number" && variant.stockCount < item.quantity) {
          return jsonResponse(
            {
              error: `Only ${variant.stockCount} left in stock for ${catProd.name} (${variant.title}).`,
            },
            400,
          );
        }
        itemsSubtotal += variant.price * item.quantity;
        lineSummaries.push(`${item.quantity} × ${catProd.name} (${variant.title})`);
        if (typeof variant.stockCount === "number") {
          stockDecrements.push({
            productId: catProd.id,
            variantId: variant.id,
            qty: item.quantity,
          });
        }
      } else {
        if (
          catProd.trackStock &&
          typeof catProd.stockCount === "number" &&
          catProd.stockCount < item.quantity
        ) {
          return jsonResponse(
            { error: `Only ${catProd.stockCount} left in stock for ${catProd.name}.` },
            400,
          );
        }
        itemsSubtotal += catProd.price * item.quantity;
        lineSummaries.push(
          item.variantTitle
            ? `${item.quantity} × ${catProd.name} (${item.variantTitle})`
            : `${item.quantity} × ${catProd.name}`,
        );
        if (catProd.trackStock && typeof catProd.stockCount === "number") {
          stockDecrements.push({ productId: catProd.id, qty: item.quantity });
        }
      }
      continue;
    }

    const legProd = legacyProducts.get(item.productId);
    if (!legProd) {
      return jsonResponse({ error: "One of the items in your bag is no longer available." }, 400);
    }
    if (typeof legProd.stockCount === "number") {
      return jsonResponse({ error: "This item needs a catalog update before checkout. Please contact the seller." }, 409);
    }
    itemsSubtotal += legProd.price * item.quantity;
    lineSummaries.push(`${item.quantity} × ${legProd.name}`);
  }

  // Authoritative delivery fee calculation from store delivery areas
  const selectedArea =
    input.deliveryMethod === "delivery" && input.deliveryAreaId
      ? settingsWs.businessProfile.deliveryAreas.find((a) => a.id === input.deliveryAreaId)
      : undefined;
  let deliveryFee: number;
  try {
    deliveryFee = resolveCheckoutDeliveryFee(input.deliveryMethod, input.deliveryAreaId, settingsWs.businessProfile.deliveryAreas);
  } catch {
    return jsonResponse({ error: "Please select a supported delivery area." }, 400);
  }


  let discountAmount = 0;
  let appliedCouponCode = "";
  if (input.couponCode && input.couponCode.trim()) {
    const couponCheck = validateAndApplyCoupon({
      coupons: snapshot.coupons,
      code: input.couponCode,
      itemsSubtotal,
    });
    if (!couponCheck.valid) {
      return jsonResponse({ error: couponCheck.reason || "Invalid promo code." }, 400);
    }
    discountAmount = couponCheck.discountAmount;
    appliedCouponCode = couponCheck.code;
  }

  const authoritativeTotal = Math.max(0, itemsSubtotal - discountAmount + deliveryFee);

  if (authoritativeTotal <= 0 && input.paymentMethod === "paystack") {
    return jsonResponse(
      {
        error:
          "Paystack requires an order total above ₦0. Use WhatsApp checkout for free/quote items.",
      },
      400,
    );
  }

  let orderNumber = await getNextOrderNumberForUser(snapshot.userId);
  const adminCfg = getSupabaseAdminConfig();
  if (adminCfg) {
    try {
      const admin = createClient<Database>(adminCfg.url, adminCfg.serviceKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const { data: maxSupa } = await admin
        .from("orders")
        .select("order_number")
        .eq("user_id", snapshot.userId)
        .order("order_number", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (maxSupa?.order_number) {
        orderNumber = Math.max(orderNumber, maxSupa.order_number + 1);
      }
    } catch {
      // Non-fatal fallback to store-derived order number
    }
  }
  const reference = `OJA-${orderNumber}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
  const orderId = `ord_${crypto.randomUUID()}`;
  const deliveryZoneText =
    input.deliveryMethod === "pickup"
      ? "Store pickup (₦0)"
      : selectedArea
        ? `Delivery: ${selectedArea.zone} (${formatNaira(deliveryFee)})`
        : "";
  const promoSummaryText = appliedCouponCode
    ? `Promo ${appliedCouponCode} (-${formatNaira(discountAmount)})`
    : "";
  const summaryParts = [lineSummaries.join(", "), deliveryZoneText, promoSummaryText].filter(
    Boolean,
  );
  const itemsSummary = summaryParts.join(" · ");
  const formattedDeliveryAddress =
    input.deliveryMethod === "pickup"
      ? `Store Pickup — ${input.deliveryAddress}`
      : selectedArea
        ? `${selectedArea.zone} — ${input.deliveryAddress}`
        : input.deliveryAddress;

  const tenantCh = await getTenantChannels(snapshot.userId);
  const activeWaPhone =
    (tenantCh?.whatsapp?.connected ? tenantCh.whatsapp.displayPhone : "") || snapshot.whatsappPhone;
  const waDigits = normalizeNigerianWhatsApp(activeWaPhone);
  const waText = [
    `Hello ${snapshot.businessName}, I placed Order #${orderNumber}:`,
    lineSummaries.join(", "),
    deliveryZoneText || undefined,
    promoSummaryText || undefined,
    `Total: ${formatNaira(authoritativeTotal)}`,
    `Name: ${input.customerName}`,
    `Phone: ${input.customerPhone}`,
    `Delivery: ${formattedDeliveryAddress}`,
    input.note ? `Note: ${input.note}` : "",
  ]
    .filter(Boolean)
    .join("\n");
  const whatsappUrl = waDigits
    ? `https://wa.me/${waDigits}?text=${encodeURIComponent(waText)}`
    : null;

  const reqUrl = new URL(request.url);
  const rawHostHeader =
    request.headers.get("x-forwarded-host") || request.headers.get("host") || reqUrl.host;
  const hostHeader = rawHostHeader.split(",")[0]?.trim() || reqUrl.host;
  const protoHeader =
    request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() ||
    reqUrl.protocol.replace(":", "") ||
    "https";
  const publicOrigin = hostHeader ? `${protoHeader}://${hostHeader}` : reqUrl.origin;
  const onSubdomain = extractStoreSlugFromHost(hostHeader) === cleanSlug;
  const feePolicy = await getEffectiveMerchantFeePolicy(snapshot.userId);
  const feeSplit = computeSharedFeeSplit(authoritativeTotal, feePolicy.feePercent);
  const expiresAt = new Date(Date.now() + 30 * 60 * 1000).toISOString();
  const docKey = `ref:${orderId}`;
  const documentToken = createDocumentToken({
    userId: snapshot.userId,
    key: docKey,
    orderNumber,
  });
  const invoicePath = `/doc/${encodeURIComponent(documentToken)}?type=invoice`;
  const receiptPath = `/doc/${encodeURIComponent(retypeDocumentToken(documentToken, "receipt"))}?type=receipt`;
  const invoiceFullUrl = `${publicOrigin}${invoicePath}`;
  let effectiveReference = reference;
  let paymentUrl: string | undefined;
  let verifiedPayoutAccount: MerchantPayoutAccount | null = null;

  if (input.paymentMethod === "paystack") {
    const payoutCheck = await requireVerifiedPayoutDestination(snapshot.userId);
    if (!payoutCheck.ok) return payoutCheck.response;
    verifiedPayoutAccount = payoutCheck.account;
    const globalSettings = await getPlatformGlobalSettings();
    if (globalSettings.pausePaystackCheckouts) {
      return jsonResponse(
        {
          error:
            "Online Paystack checkout is temporarily paused for maintenance. Please choose Order via WhatsApp.",
        },
        503,
      );
    }
    const paystackKey = process.env["PAYSTACK_SECRET_KEY"]?.trim();
    if (!paystackKey) {
      return jsonResponse(
        {
          error:
            "Online Paystack checkout requires PAYSTACK_SECRET_KEY in Settings > Secrets. Please choose Order via WhatsApp for now.",
        },
        503,
      );
    }

  }

  const nowIso = new Date().toISOString();
  const pendingOrder: PendingStorefrontOrder = {
    id: orderId,
    slug: cleanSlug,
    userId: snapshot.userId,
    orderNumber,
    customerName: input.customerName,
    customerPhone: input.customerPhone,
    ...(input.customerEmail ? { customerEmail: input.customerEmail } : {}),
    deliveryAddress: formattedDeliveryAddress,
    ...(input.note ? { note: input.note } : {}),
    itemsSummary,
    total: authoritativeTotal,
    status: "awaiting",
    channel: input.paymentMethod === "paystack" ? "Website · Paystack" : "Website · WhatsApp",
    paymentReference: effectiveReference,
    ...(paymentUrl ? { paymentUrl } : {}),
    createdAt: nowIso,
    syncedToSupabase: false,
  };

  // Record in Payments ledger immediately so seller sees fee breakdown & Paystack link
  const initPaymentRecord: PaymentRecord = {
    key: docKey,
    orderId,
    orderNumber,
    customerName: input.customerName,
    customerPhone: input.customerPhone,
    customerEmail: input.customerEmail ?? "",
    channel: pendingOrder.channel,
    itemsSummary,
    orderAmount: authoritativeTotal,
    platformFee: feeSplit.platformFee,
    providerFee: feeSplit.providerFee,
    customerFeeShare: feeSplit.customerFeeShare,
    sellerFeeShare: feeSplit.sellerFeeShare,
    checkoutAmount: feeSplit.checkoutAmount,
    netSettlement: feeSplit.netSettlement,
    subaccountCode: verifiedPayoutAccount?.subaccountCode || "",
    reference: input.paymentMethod === "paystack" ? reference : "",
    paymentUrl: paymentUrl ?? "",
    expiresAt,
    amountPaid: 0,
    status: "awaiting",
    paystackStatus: "pending",
    paystackChannel: "",
    receiptSent: false,
    receiptMessage: "",
    receiptChannel: "",
    nudgeDraft: buildPaymentNudgeMessage({
      businessName: snapshot.businessName,
      customerName: input.customerName,
      orderNumber,
      itemsSummary,
      status: "awaiting",
      checkoutAmount: feeSplit.checkoutAmount,
      amountPaid: 0,
      paymentUrl,
      invoiceUrl: invoiceFullUrl,
    }),
    settlementStatus: "pending",
    settlementBatchId: "",
    refundStatus: "none",
    refundAmount: 0,
    refundReference: "",
    refundReason: "",
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  const inboxLines = [
    `Order #${orderNumber} (${pendingOrder.channel})`,
    `Items: ${itemsSummary}`,
    ...(appliedCouponCode
      ? [`Promo applied: ${appliedCouponCode} (-${formatNaira(discountAmount)})`]
      : []),
    `Total: ${formatNaira(authoritativeTotal)}`,
    `Phone: ${input.customerPhone}`,
    `Delivery: ${input.deliveryAddress}`,
    input.note ? `Note: ${input.note}` : "",
    paymentUrl ? `Paystack link: ${paymentUrl}` : "",
    `Invoice: ${invoiceFullUrl}`,
  ]
    .filter(Boolean)
    .join("\n");

  const orderInquiry: PendingStorefrontInquiry = {
    id: `ord_inq_${crypto.randomUUID()}`,
    slug: cleanSlug,
    userId: snapshot.userId,
    customerName: input.customerName,
    customerPhone: input.customerPhone,
    channel: input.paymentMethod === "whatsapp" ? "WhatsApp" : "Website",
    sectionTitle: `Order #${orderNumber}`,
    body: inboxLines,
    createdAt: nowIso,
    syncedToSupabase: false,
  };

  try {
    await recordStorefrontCheckoutBundle({
      pendingOrder,
      paymentRecord: initPaymentRecord,
      inquiry: orderInquiry,
      ...(appliedCouponCode ? { appliedCouponCode } : {}),
      stockDecrements: aggregateInventoryLines(stockDecrements),
    });
  } catch (error) {
    console.error("[checkout/reserve]", error);
    return jsonResponse({ error: "Stock changed or checkout is unavailable. Please review your bag and try again." }, 409);
  }

  if (input.paymentMethod === "paystack" && verifiedPayoutAccount) {
    const payoutCheck = { account: verifiedPayoutAccount };
    const paystackKey = process.env["PAYSTACK_SECRET_KEY"]?.trim();
    if (!paystackKey) {
      await pgAbortCheckout(snapshot.userId, orderId);
      return jsonResponse({ error: "Online checkout is unavailable." }, 503);
    }
    const callbackUrl = onSubdomain
      ? `${publicOrigin}/?reference=${encodeURIComponent(reference)}`
      : `${publicOrigin}/shop/${encodeURIComponent(cleanSlug)}?reference=${encodeURIComponent(reference)}`;
    const payerEmail = resolvePublicPayerEmail(input.customerEmail, cleanSlug, orderNumber);
    const subaccountCode = payoutCheck.account.subaccountCode;

    try {
      const psBody: Record<string, unknown> = {
        email: payerEmail,
        amount: feeSplit.checkoutAmount * 100,
        currency: payoutCheck.account.currency,
        reference,
        callback_url: callbackUrl,
        metadata: {
          slug: cleanSlug,
          userId: snapshot.userId,
          orderId,
          orderNumber,
          customerName: input.customerName,
          customerPhone: input.customerPhone,
          deliveryAddress: formattedDeliveryAddress,
          itemsSummary: itemsSummary.slice(0, 400),
          orderAmount: authoritativeTotal,
          customerFeeShare: feeSplit.customerFeeShare,
          sellerFeeShare: feeSplit.sellerFeeShare,
          platformFee: feeSplit.platformFee,
        },
        ...buildPaystackSubaccountFields({
          subaccountCode,
          chargeAmountNaira: feeSplit.checkoutAmount,
          platformFeeNaira: feeSplit.platformFee,
        }),
      };

      const psRes = await fetch("https://api.paystack.co/transaction/initialize", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${paystackKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(psBody),
      });

      const psJson = (await psRes.json()) as {
        status?: boolean;
        message?: string;
        data?: { authorization_url?: string; reference?: string };
      };

      if (!psRes.ok || !psJson.status || !psJson.data?.authorization_url) {
        await pgAbortCheckout(snapshot.userId, orderId);
        return jsonResponse({ error: psJson.message || "Could not start Paystack checkout." }, 502);
      }

      paymentUrl = psJson.data.authorization_url;
      if (psJson.data.reference && psJson.data.reference !== reference) {
        await pgAbortCheckout(snapshot.userId, orderId);
        return jsonResponse({ error: "Payment reference mismatch. Please try again." }, 502);
      }
      effectiveReference = reference;
    } catch (err) {
      await pgAbortCheckout(snapshot.userId, orderId);
      console.error("[paystack/initialize]", err);
      return jsonResponse({ error: "Could not reach Paystack. Try again or use WhatsApp." }, 502);
    }
    pendingOrder.paymentUrl = paymentUrl;
    await updateTenantPaymentsWorkspace(snapshot.userId, (current) => ({
      ...current,
      transactions: {
        ...current.transactions,
        [docKey]: { ...initPaymentRecord, paymentUrl: paymentUrl || "", reference: effectiveReference },
      },
    }));
  }

  // Optional mirrors may only run after the order and its stock hold commit.
  await Promise.all([
    tryMirrorOrderToSupabaseAdmin(pendingOrder),
    tryMirrorInquiryToSupabaseAdmin(orderInquiry),
  ]);

  return jsonResponse(
    {
      order: {
        id: pendingOrder.id,
        orderNumber: pendingOrder.orderNumber,
        itemsSummary: pendingOrder.itemsSummary,
        total: pendingOrder.total,
        discountAmount,
        ...(appliedCouponCode ? { couponCode: appliedCouponCode } : {}),
        checkoutAmount: feeSplit.checkoutAmount,
        customerFeeShare: feeSplit.customerFeeShare,
        status: pendingOrder.status,
        reference,
      },
      paymentUrl: paymentUrl ?? null,
      reference,
      whatsappUrl,
      documentToken,
      invoicePath,
      receiptPath,
    },
    201,
  );
}

const ValidateCouponBodySchema = z.object({
  code: z.string().trim().min(1, "Enter a promo code").max(40),
  itemsSubtotal: z.number().min(0).max(100_000_000),
});

async function handlePublicValidateCoupon(request: Request, slug: string): Promise<Response> {
  const cleanSlug = slug.toLowerCase().trim();
  if (!SLUG_REGEX.test(cleanSlug)) {
    return jsonResponse({ error: "Shop not found." }, 404);
  }
  const snapshot = await resolvePublishedStorefront(cleanSlug);
  if (!snapshot) {
    return jsonResponse({ error: "This shop is not live yet." }, 404);
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid request." }, 400);
  }
  const parsed = ValidateCouponBodySchema.safeParse(body);
  if (!parsed.success) {
    return jsonResponse(
      { error: parsed.error.issues[0]?.message || "Enter a valid promo code." },
      400,
    );
  }

  const res = validateAndApplyCoupon({
    coupons: snapshot.coupons,
    code: parsed.data.code,
    itemsSubtotal: parsed.data.itemsSubtotal,
  });
  return jsonResponse(
    {
      valid: res.valid,
      code: res.code,
      discountAmount: res.discountAmount,
      ...(res.coupon
        ? {
            kind: res.coupon.kind,
            value: res.coupon.value,
            description: res.coupon.description,
          }
        : {}),
      ...(res.reason ? { reason: res.reason } : {}),
    },
    res.valid ? 200 : 400,
  );
}

const TrackOrderBodySchema = z.object({
  orderQuery: z.string().trim().min(1, "Enter your order number or payment reference").max(80),
  phone: z.string().trim().min(7, "Enter the phone number used for this order").max(30),
});

function extractPhoneTail(phone?: string | null): string {
  const d = (phone || "").replace(/\D/g, "");
  return d.length >= 10 ? d.slice(-10) : d;
}

async function handlePublicTrackOrder(request: Request, slug: string): Promise<Response> {
  const cleanSlug = slug.toLowerCase().trim();
  if (!SLUG_REGEX.test(cleanSlug)) {
    return jsonResponse({ error: "Shop not found." }, 404);
  }
  if (!(await checkRateLimit(`track:${cleanSlug}:${getClientIp(request)}`, 20, 60_000))) {
    return jsonResponse({ error: "Too many tracking attempts. Please wait a minute." }, 429);
  }

  const snapshot = await resolvePublishedStorefront(cleanSlug);
  if (!snapshot) {
    return jsonResponse({ error: "This shop is not live yet." }, 404);
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid request." }, 400);
  }
  const parsed = TrackOrderBodySchema.safeParse(body);
  if (!parsed.success) {
    return jsonResponse(
      { error: parsed.error.issues[0]?.message || "Enter order number and phone." },
      400,
    );
  }

  const targetTail = extractPhoneTail(parsed.data.phone);
  if (targetTail.length < 7) {
    return jsonResponse({ error: "Enter a valid phone number." }, 400);
  }

  const rawQuery = parsed.data.orderQuery.trim();
  const strippedNumStr = rawQuery.replace(/^#/, "");
  const queryOrderNum = /^\d{1,8}$/.test(strippedNumStr)
    ? Number.parseInt(strippedNumStr, 10)
    : null;
  const queryRef = rawQuery.toUpperCase();

  const { pendingOrders, pipelineRecords, paymentRecords } = await getOrdersForGuestTracking(
    snapshot.userId,
  );

  // Check optional Supabase orders table as well so orders created via dashboard/WhatsApp match
  let supaOrders: Database["public"]["Tables"]["orders"]["Row"][] = [];
  const supaCustomerPhonesByName = new Map<string, string[]>();
  const cfg = getSupabaseAdminConfig();
  if (cfg) {
    try {
      const admin = createClient<Database>(cfg.url, cfg.serviceKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const [{ data: ordRows }, { data: custRows }] = await Promise.all([
        admin.from("orders").select("*").eq("user_id", snapshot.userId),
        admin.from("customers").select("id,name,phone").eq("user_id", snapshot.userId),
      ]);
      supaOrders = ordRows ?? [];
      for (const c of custRows ?? []) {
        if (c.name && c.phone) {
          const key = c.name.trim().toLowerCase();
          const list = supaCustomerPhonesByName.get(key) ?? [];
          list.push(c.phone);
          supaCustomerPhonesByName.set(key, list);
        }
      }
    } catch {
      // Non-fatal fallback to store records
    }
  }

  // Match candidate orders cleanly by orderNumber or reference AND strictly verify phone tail
  const matchedPending = pendingOrders.find((o) => {
    const idOk =
      (queryOrderNum !== null && o.orderNumber === queryOrderNum) ||
      (o.paymentReference && o.paymentReference.trim().toUpperCase() === queryRef);
    return idOk && extractPhoneTail(o.customerPhone) === targetTail;
  });

  const matchedPayment = paymentRecords.find((t) => {
    const idOk =
      (queryOrderNum !== null && t.orderNumber === queryOrderNum) ||
      (t.reference && t.reference.trim().toUpperCase() === queryRef);
    return idOk && extractPhoneTail(t.customerPhone) === targetTail;
  });

  const matchedPipeline = pipelineRecords.find((r) => {
    const idOk =
      (queryOrderNum !== null && r.orderNumber === queryOrderNum) ||
      (matchedPayment?.orderId && r.orderId === matchedPayment.orderId) ||
      (matchedPending && r.orderNumber === matchedPending.orderNumber);
    if (!idOk) return false;
    const phoneOk =
      extractPhoneTail(r.customerPhone) === targetTail ||
      Boolean(matchedPending) ||
      Boolean(matchedPayment);
    return phoneOk;
  });

  const resolvedOrderNum =
    matchedPending?.orderNumber ??
    matchedPayment?.orderNumber ??
    matchedPipeline?.orderNumber ??
    queryOrderNum;

  const matchedSupa =
    resolvedOrderNum !== null
      ? supaOrders.find((so) => {
          if (so.order_number !== resolvedOrderNum) return false;
          if (matchedPending || matchedPayment || matchedPipeline) return true;
          const candidatePhones =
            supaCustomerPhonesByName.get((so.customer_name || "").trim().toLowerCase()) ?? [];
          return candidatePhones.some((p) => extractPhoneTail(p) === targetTail);
        })
      : undefined;

  if (!matchedPending && !matchedPayment && !matchedPipeline && !matchedSupa) {
    return jsonResponse({ error: "No matching order found for that number and phone." }, 404);
  }

  const orderNumber =
    matchedPending?.orderNumber ??
    matchedPayment?.orderNumber ??
    matchedPipeline?.orderNumber ??
    matchedSupa?.order_number ??
    0;

  const isCancelled = Boolean(matchedPipeline?.cancelled);
  const pipelineStage = matchedPipeline?.useManualOverride
    ? matchedPipeline.manualStage || matchedPipeline.autoStage
    : matchedPipeline?.autoStage;
  const supaStatus =
    matchedSupa?.status ?? (matchedPending?.status === "paid" ? "paid" : undefined);
  const paymentConfirmed =
    matchedPayment?.status === "confirmed" ||
    matchedPayment?.status === "overpaid" ||
    matchedPending?.status === "paid" ||
    supaStatus === "paid" ||
    supaStatus === "delivery" ||
    supaStatus === "delivered";

  let statusStage: "awaiting_payment" | "paid" | "out_for_delivery" | "delivered" | "cancelled" =
    "awaiting_payment";
  if (isCancelled) {
    statusStage = "cancelled";
  } else if (pipelineStage === "delivered" || supaStatus === "delivered") {
    statusStage = "delivered";
  } else if (supaStatus === "delivery") {
    statusStage = "out_for_delivery";
  } else if (
    pipelineStage === "paid" ||
    pipelineStage === "follow_up_due" ||
    pipelineStage === "repeat" ||
    paymentConfirmed
  ) {
    statusStage = "paid";
  }

  const stageLabelMap = {
    awaiting_payment: "Awaiting payment confirmation",
    paid: "Payment confirmed · Preparing dispatch",
    out_for_delivery: "Out for delivery",
    delivered: "Delivered",
    cancelled: "Order cancelled",
  } as const;

  const docKey =
    matchedPayment?.key ??
    matchedPipeline?.key ??
    (matchedPending
      ? `ref:${matchedPending.id}`
      : matchedSupa
        ? `ord:${matchedSupa.id}`
        : `ord:${orderNumber}`);
  const documentToken = createDocumentToken({
    userId: snapshot.userId,
    key: docKey,
    ...(orderNumber > 0 ? { orderNumber } : {}),
  });

  const timeline = (matchedPipeline?.timeline ?? [])
    .filter((ev) => ev.type !== "note")
    .slice(0, 12)
    .map((ev) => ({
      id: ev.id,
      at: ev.at,
      label: ev.label,
      type: ev.type,
    }));

  if (timeline.length === 0) {
    const createdAt =
      matchedPending?.createdAt ||
      matchedSupa?.created_at ||
      matchedPayment?.createdAt ||
      new Date().toISOString();
    timeline.push({
      id: "tl_placed",
      at: createdAt,
      label: `Order #${orderNumber} placed`,
      type: "awaiting_payment",
    });
    if (paymentConfirmed) {
      timeline.unshift({
        id: "tl_paid",
        at: matchedPayment?.paidAt || matchedPipeline?.paidAt || createdAt,
        label: "Payment confirmed",
        type: "payment",
      });
    }
  }

  const tenantCh = await getTenantChannels(snapshot.userId);
  const activeWaPhone =
    (tenantCh?.whatsapp?.connected ? tenantCh.whatsapp.displayPhone : "") || snapshot.whatsappPhone;
  const waDigits = normalizeNigerianWhatsApp(activeWaPhone);
  const whatsappUrl = waDigits
    ? `https://wa.me/${waDigits}?text=${encodeURIComponent(
        `Hello ${snapshot.businessName}, I am checking on Order #${orderNumber} (${stageLabelMap[statusStage]}).`,
      )}`
    : null;

  const total =
    matchedPayment?.orderAmount ??
    matchedPipeline?.total ??
    matchedPending?.total ??
    matchedSupa?.total ??
    0;

  return jsonResponse({
    order: {
      orderNumber,
      reference: matchedPayment?.reference || matchedPending?.paymentReference || "",
      customerName:
        matchedPending?.customerName ||
        matchedPayment?.customerName ||
        matchedPipeline?.customerName ||
        matchedSupa?.customer_name ||
        "Customer",
      itemsSummary:
        matchedPayment?.itemsSummary ||
        matchedPending?.itemsSummary ||
        matchedSupa?.items ||
        (matchedPipeline?.items?.length
          ? formatLineItemsSummary(matchedPipeline.items)
          : "Order items"),
      total,
      deliveryMethod: matchedPipeline?.deliveryMethod ?? "delivery",
      deliveryAddress: matchedPipeline?.deliveryAddress || matchedPending?.deliveryAddress || "",
      statusStage,
      stageLabel: stageLabelMap[statusStage],
      isPaid: paymentConfirmed,
      paymentUrl:
        !paymentConfirmed && statusStage === "awaiting_payment"
          ? matchedPayment?.paymentUrl || matchedPending?.paymentUrl || ""
          : "",
      invoicePath: `/doc/${encodeURIComponent(documentToken)}?type=invoice`,
      receiptPath: paymentConfirmed ? `/doc/${encodeURIComponent(retypeDocumentToken(documentToken, "receipt"))}?type=receipt` : "",
      whatsappUrl,
      createdAt:
        matchedPending?.createdAt ||
        matchedPipeline?.createdAt ||
        matchedSupa?.created_at ||
        new Date().toISOString(),
      updatedAt:
        matchedPipeline?.updatedAt ||
        matchedPayment?.updatedAt ||
        matchedPending?.createdAt ||
        new Date().toISOString(),
      timeline,
    },
  });
}

const AbandonedBagBodySchema = z.object({
  customerName: z.string().trim().max(120).default(""),
  customerPhone: z.string().trim().min(7, "Enter a valid phone number").max(30),
  customerEmail: z.string().trim().max(160).default(""),
  itemsSummary: z.string().trim().min(1).max(600),
  subtotal: z.number().int().min(0).max(100_000_000),
});

async function handlePublicCaptureAbandonedBag(request: Request, slug: string): Promise<Response> {
  const cleanSlug = slug.toLowerCase().trim();
  if (!SLUG_REGEX.test(cleanSlug)) {
    return jsonResponse({ error: "Shop not found." }, 404);
  }
  if (!(await checkRateLimit(`bag:${cleanSlug}:${getClientIp(request)}`, 25, 60_000))) {
    return jsonResponse({ error: "Too many requests." }, 429);
  }
  const snapshot = await resolvePublishedStorefront(cleanSlug);
  if (!snapshot) {
    return jsonResponse({ error: "This shop is not live yet." }, 404);
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid request." }, 400);
  }
  const parsed = AbandonedBagBodySchema.safeParse(body);
  if (!parsed.success) {
    return jsonResponse(
      { error: parsed.error.issues[0]?.message || "Invalid bag capture details." },
      400,
    );
  }

  const nowIso = new Date().toISOString();
  const bagId = `bag_${crypto.randomUUID().slice(0, 12)}`;
  const buyerName = parsed.data.customerName.trim() || "Shopper";
  const savedBag = await upsertAbandonedBagRecord({
    id: bagId,
    slug: cleanSlug,
    userId: snapshot.userId,
    customerName: buyerName,
    customerPhone: parsed.data.customerPhone,
    customerEmail: parsed.data.customerEmail,
    itemsSummary: parsed.data.itemsSummary,
    subtotal: parsed.data.subtotal,
    status: "open",
    createdAt: nowIso,
    updatedAt: nowIso,
  });

  // Also add/refresh a ready recovery draft in Follow-ups so the seller can send it in one tap
  const draftId = savedBag.recoveryDraftId || `fud_bag_${savedBag.id}`;
  const storeUrl = `https://${buildStorefrontHostname(cleanSlug)}`;
  const recoveryMessage = `Hi ${buyerName}! We noticed you left items in your bag on ${snapshot.businessName} (${parsed.data.itemsSummary} · ${formatNaira(parsed.data.subtotal)}). Need any help with delivery or payment? Complete your order anytime here: ${storeUrl}`;

  await updateTenantFollowUpsWorkspace(
    snapshot.userId,
    (cur) => {
      const idx = cur.drafts.findIndex((d) => d.id === draftId);
      const nextDraft = {
        id: draftId,
        customerId: "",
        customerName: buyerName,
        customerPhone: parsed.data.customerPhone,
        channel: "WhatsApp" as const,
        category: "unpaid_nudge" as const,
        ruleId: "rule_abandoned_bag",
        ruleName: "Abandoned Bag Recovery",
        orderAmount: parsed.data.subtotal,
        attachPaystackLink: false,
        paymentUrl: "",
        message: recoveryMessage,
        status: "draft" as const,
        isSample: false,
        createdAt: idx >= 0 && cur.drafts[idx] ? cur.drafts[idx].createdAt : nowIso,
        updatedAt: nowIso,
      };
      const nextDrafts = [...cur.drafts];
      if (idx >= 0) {
        nextDrafts[idx] = { ...nextDrafts[idx], ...nextDraft };
      } else {
        nextDrafts.unshift(nextDraft);
      }
      return { ...cur, drafts: nextDrafts.slice(0, 200) };
    },
    snapshot.businessName,
  );

  await updateAbandonedBagStatus(snapshot.userId, savedBag.id, "open", draftId);

  return jsonResponse({ ok: true, bagId: savedBag.id }, 201);
}

const PublicReviewBodySchema = z.object({
  productId: z.string().trim().max(100).optional(),
  orderNumber: z.coerce.number().int().min(1).max(9_999_999),
  phone: z.string().trim().min(7, "Enter the phone number used on your order").max(30),
  rating: z.number().int().min(1).max(5),
  comment: z.string().trim().min(5, "Write a brief review (at least 5 characters)").max(800),
});

async function handlePublicSubmitReview(request: Request, slug: string): Promise<Response> {
  const cleanSlug = slug.toLowerCase().trim();
  if (!SLUG_REGEX.test(cleanSlug)) {
    return jsonResponse({ error: "Shop not found." }, 404);
  }
  if (!(await checkRateLimit(`rev:${cleanSlug}:${getClientIp(request)}`, 10, 60_000))) {
    return jsonResponse({ error: "Too many review attempts. Please try again shortly." }, 429);
  }
  const snapshot = await resolvePublishedStorefront(cleanSlug);
  if (!snapshot) {
    return jsonResponse({ error: "This shop is not live yet." }, 404);
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid review request." }, 400);
  }
  const parsed = PublicReviewBodySchema.safeParse(body);
  if (!parsed.success) {
    return jsonResponse(
      { error: parsed.error.issues[0]?.message || "Check your review details." },
      400,
    );
  }

  const targetTail = extractPhoneTail(parsed.data.phone);
  if (targetTail.length < 7) {
    return jsonResponse({ error: "Enter a valid phone number." }, 400);
  }

  const { pendingOrders, pipelineRecords, paymentRecords } = await getOrdersForGuestTracking(
    snapshot.userId,
  );
  const targetNum = parsed.data.orderNumber;

  const matchedPending = pendingOrders.find(
    (o) => o.orderNumber === targetNum && extractPhoneTail(o.customerPhone) === targetTail,
  );
  const matchedPayment = paymentRecords.find(
    (t) => t.orderNumber === targetNum && extractPhoneTail(t.customerPhone) === targetTail,
  );
  const matchedPipeline = pipelineRecords.find(
    (r) =>
      r.orderNumber === targetNum &&
      (extractPhoneTail(r.customerPhone) === targetTail ||
        Boolean(matchedPending) ||
        Boolean(matchedPayment)),
  );

  let supaCustomerId: string | null = null;
  let supaCustomerName = "";
  let matchedSupa = false;
  const cfg = getSupabaseAdminConfig();
  if (cfg) {
    try {
      const admin = createClient<Database>(cfg.url, cfg.serviceKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const [{ data: ordRow }, { data: custRows }] = await Promise.all([
        admin
          .from("orders")
          .select("id,order_number,customer_name,status")
          .eq("user_id", snapshot.userId)
          .eq("order_number", targetNum)
          .maybeSingle(),
        admin.from("customers").select("id,name,phone").eq("user_id", snapshot.userId),
      ]);
      const matchingCust = (custRows ?? []).find((c) => extractPhoneTail(c.phone) === targetTail);
      if (matchingCust) {
        supaCustomerId = matchingCust.id;
        supaCustomerName = matchingCust.name || "";
      }
      if (ordRow && (matchingCust || matchedPending || matchedPayment || matchedPipeline)) {
        matchedSupa = true;
        if (!supaCustomerName) supaCustomerName = ordRow.customer_name || "";
      }
    } catch {
      // Non-fatal fallback
    }
  }

  if (!matchedPending && !matchedPayment && !matchedPipeline && !matchedSupa) {
    return jsonResponse(
      {
        error:
          "We could not verify that order number and phone. Check your receipt or WhatsApp confirmation.",
      },
      403,
    );
  }

  if (matchedPipeline?.cancelled) {
    return jsonResponse({ error: "Cancelled orders cannot be reviewed." }, 400);
  }

  const rawBuyerName =
    supaCustomerName ||
    matchedPending?.customerName ||
    matchedPayment?.customerName ||
    matchedPipeline?.customerName ||
    "Verified Buyer";
  const parts = rawBuyerName.trim().split(/\s+/).filter(Boolean);
  const anonymizedAuthor =
    parts.length > 1 && parts[0] && parts[1]
      ? `${parts[0]} ${parts[1].charAt(0).toUpperCase()}.`
      : parts[0] || "Verified Buyer";

  const profileKey = supaCustomerId || `storefront_buyer:${targetTail}`;
  const customersWs = await getTenantCustomersWorkspace(snapshot.userId);
  const duplicate = Object.values(customersWs.profiles).some((prof) =>
    (prof.feedbacks ?? []).some(
      (fb) =>
        fb.orderNumber === targetNum && (fb.productId || "") === (parsed.data.productId || ""),
    ),
  );
  if (duplicate) {
    return jsonResponse(
      { error: "A review has already been submitted for this item on this order." },
      409,
    );
  }

  const nowIso = new Date().toISOString();
  const revId = `rev_${crypto.randomUUID().slice(0, 12)}`;
  await updateTenantCustomersWorkspace(snapshot.userId, (cur) => {
    const existing = cur.profiles[profileKey] ?? {
      customerId: profileKey,
      email: "",
      preferences: {
        preferredChannel: "Website" as const,
        deliveryArea: "",
        deliveryAddress: "",
        favoriteItems: "",
        paymentPreference: "Paystack link" as const,
        language: "English",
      },
      feedbacks: [],
      optedOut: false,
      optOutReason: "",
    };
    return {
      ...cur,
      profiles: {
        ...cur.profiles,
        [profileKey]: {
          ...existing,
          customerId: profileKey,
          feedbacks: [
            {
              id: revId,
              customerId: profileKey,
              rating: parsed.data.rating,
              comment: parsed.data.comment,
              orderNumber: targetNum,
              ...(parsed.data.productId ? { productId: parsed.data.productId } : {}),
              verifiedPurchase: true,
              authorName: anonymizedAuthor,
              source: "storefront" as const,
              createdAt: nowIso,
            },
            ...(existing.feedbacks ?? []),
          ].slice(0, 50),
          updatedAt: nowIso,
        },
      },
    };
  });

  return jsonResponse(
    {
      review: {
        id: revId,
        rating: parsed.data.rating,
        comment: parsed.data.comment,
        authorName: anonymizedAuthor,
        createdAt: nowIso,
        ...(parsed.data.productId ? { productId: parsed.data.productId } : {}),
        verifiedPurchase: true,
        orderNumber: targetNum,
      },
    },
    201,
  );
}

const TrackEventBodySchema = z.object({
  event: StorefrontAnalyticsEventTypeSchema.exclude(["purchase"]),
  productId: z.string().trim().max(100).optional(),
});

async function handlePublicTrackEvent(request: Request, slug: string): Promise<Response> {
  const cleanSlug = slug.toLowerCase().trim();
  if (!SLUG_REGEX.test(cleanSlug)) {
    return jsonResponse({ error: "Shop not found." }, 404);
  }
  if (!(await checkRateLimit(`evt:${cleanSlug}:${getClientIp(request)}`, 90, 60_000))) {
    return jsonResponse({ ok: true });
  }
  const snapshot = await resolvePublishedStorefront(cleanSlug);
  if (!snapshot) {
    return jsonResponse({ ok: true });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid event." }, 400);
  }
  const parsed = TrackEventBodySchema.safeParse(body);
  if (!parsed.success) {
    return jsonResponse({ error: "Invalid event." }, 400);
  }

  await recordStorefrontAnalyticsEvent({
    userId: snapshot.userId,
    event: parsed.data.event,
    productId: parsed.data.productId,
  });
  return jsonResponse({ ok: true });
}

async function handleGetStorefrontAnalytics(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  const [analytics, abandonedBags, storefront, catalogWs] = await Promise.all([
    getTenantStorefrontAnalytics(user.id),
    getAbandonedBagsForUser(user.id),
    getStorefrontByUserId(user.id),
    getTenantCatalogWorkspace(user.id),
  ]);

  const nameById = new Map<string, string>();
  for (const p of storefront?.products ?? []) nameById.set(p.id, p.name);
  for (const p of Object.values(catalogWs.products)) nameById.set(p.id, p.name);

  const topProducts = Object.entries(analytics.productViewCounts)
    .map(([productId, views]) => ({
      productId,
      name: nameById.get(productId) || "Product",
      views,
    }))
    .sort((a, b) => b.views - a.views)
    .slice(0, 8);

  const storeViews = Math.max(0, analytics.storeViews);
  const viewToBagPct =
    storeViews > 0 ? Number(((analytics.addToBags / storeViews) * 100).toFixed(1)) : 0;
  const bagToCheckoutPct =
    analytics.addToBags > 0
      ? Number(((analytics.checkoutStarts / analytics.addToBags) * 100).toFixed(1))
      : 0;
  const checkoutToPurchasePct =
    analytics.checkoutStarts > 0
      ? Number(((analytics.purchases / analytics.checkoutStarts) * 100).toFixed(1))
      : 0;

  return jsonResponse({
    analytics,
    abandonedBags,
    topProducts,
    conversion: {
      viewToBagPct,
      bagToCheckoutPct,
      checkoutToPurchasePct,
    },
  });
}

const UpdateAbandonedBagStatusSchema = z.object({
  bagId: z.string().trim().min(1).max(80),
  status: z.enum(["open", "recovered", "dismissed"]),
});

async function handleUpdateAbandonedBagStatus(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON payload." }, 400);
  }
  const parsed = UpdateAbandonedBagStatusSchema.safeParse(body);
  if (!parsed.success) {
    return jsonResponse({ error: "Invalid bag update." }, 400);
  }

  const updated = await updateAbandonedBagStatus(user.id, parsed.data.bagId, parsed.data.status);
  if (!updated) {
    return jsonResponse({ error: "Abandoned bag record not found." }, 404);
  }
  return jsonResponse({ bag: updated });
}

async function sendWhatsAppCloudTextForUser(
  userId: string,
  customerPhone: string,
  text: string,
): Promise<{
  sent: boolean;
  cloudApiConfigured: boolean;
  error?: string | undefined;
  code?: string | undefined;
  missingPermissions?: string[] | undefined;
  declinedPermissions?: string[] | undefined;
  reconnectUrl?: string | undefined;
  blocked?: boolean | undefined;
  waDigits: string;
}> {
  return sendMerchantWhatsAppCloudText(userId, customerPhone, text);
}

async function syncPaymentOutcomeToSupabaseAndReceipt(params: {
  userId: string;
  paymentRecord: PaymentRecord;
  autoSendReceipt: boolean;
  userDb?: SupabaseClient<Database> | null | undefined;
  origin?: string | undefined;
}): Promise<PaymentRecord> {
  const { userId, paymentRecord, autoSendReceipt } = params;
  const isConfirmed = paymentRecord.status === "confirmed" || paymentRecord.status === "overpaid";

  let db: SupabaseClient<Database> | null = params.userDb ?? null;
  if (!db) {
    const cfg = getSupabaseAdminConfig();
    if (cfg) {
      db = createClient<Database>(cfg.url, cfg.serviceKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
    }
  }

  // Update Supabase orders table status cleanly (never upgrade part-paid to paid)
  if (db && isConfirmed) {
    if (paymentRecord.orderId) {
      await db
        .from("orders")
        .update({ status: "paid" })
        .eq("id", paymentRecord.orderId)
        .eq("user_id", userId)
        .in("status", ["quoted", "awaiting"]);
    } else if (paymentRecord.orderNumber) {
      await db
        .from("orders")
        .update({ status: "paid" })
        .eq("user_id", userId)
        .eq("order_number", paymentRecord.orderNumber)
        .in("status", ["quoted", "awaiting"]);
    }
  }

  const docToken = createDocumentToken({
    userId,
    key: paymentRecord.orderId ? `ord:${paymentRecord.orderId}` : paymentRecord.key,
    orderNumber: paymentRecord.orderNumber,
  });
  const receiptPath = `/doc/${encodeURIComponent(retypeDocumentToken(docToken, "receipt"))}?type=receipt`;
  const receiptFullUrl = params.origin ? `${params.origin}${receiptPath}` : receiptPath;
  const outboundReceiptMessage =
    paymentRecord.receiptMessage && !paymentRecord.receiptMessage.includes("/doc/")
      ? `${paymentRecord.receiptMessage}\nOfficial receipt: ${receiptFullUrl}`
      : paymentRecord.receiptMessage;

  if (!isConfirmed || !autoSendReceipt || paymentRecord.receiptSent || !outboundReceiptMessage) {
    return paymentRecord;
  }

  const now = new Date().toISOString();
  const waSend = await sendWhatsAppCloudTextForUser(
    userId,
    paymentRecord.customerPhone,
    outboundReceiptMessage,
  );

  // Log automatic receipt to Inbox + follow_ups
  if (db) {
    try {
      const { data: convo } = await db
        .from("conversations")
        .select("id")
        .eq("user_id", userId)
        .ilike("customer_name", paymentRecord.customerName.trim())
        .order("updated_at", { ascending: false })
        .limit(1)
        .maybeSingle();

      if (convo) {
        await db.from("messages").insert({
          user_id: userId,
          conversation_id: convo.id,
          sender: "you",
          body: outboundReceiptMessage,
        });
      }

      await db.from("follow_ups").insert({
        user_id: userId,
        customer_name: paymentRecord.customerName,
        kind: "Payment receipt",
        message: outboundReceiptMessage,
        status: waSend.sent ? "sent" : "draft",
      });
    } catch {
      // Non-fatal Inbox/follow-up mirror
    }
  }

  if (!waSend.sent) {
    return paymentRecord;
  }

  let updatedRec = paymentRecord;
  await updateTenantPaymentsWorkspace(userId, (cur) => {
    const existing = cur.transactions[paymentRecord.key] ?? paymentRecord;
    updatedRec = {
      ...existing,
      receiptMessage: outboundReceiptMessage,
      receiptSent: true,
      receiptSentAt: now,
      receiptChannel: "WhatsApp",
      updatedAt: now,
    };
    return {
      ...cur,
      transactions: { ...cur.transactions, [paymentRecord.key]: updatedRec },
    };
  });

  return updatedRec;
}

function parseOrderNumberFromReference(reference: string): number | undefined {
  const m = /^OJA-(\d+)-/i.exec(reference.trim());
  if (!m?.[1]) return undefined;
  const num = Number.parseInt(m[1], 10);
  return Number.isFinite(num) && num > 0 ? num : undefined;
}

type PaystackIntentCheck =
  | { ok: true; userId: string; record: PaymentRecord; data: PaystackVerificationData }
  | { ok: false; status: 403 | 404 | 409 | 502; error: string };

/** Stored intent lookup shared by every Paystack entry point; never creates records. */
async function loadPaystackIntentForReference(params: {
  reference: string;
  expectedUserId?: string | undefined;
  expectedKey?: string | undefined;
}): Promise<
  | { ok: true; userId: string; record: PaymentRecord; expectedAmount: number; currency: string }
  | { ok: false; status: 403 | 404 | 409; error: string }
> {
  const ref = params.reference.trim();
  const bound = await getPendingOrderByReference(ref);
  if (!bound) return { ok: false, status: 404, error: "Order reference not found." };
  if (params.expectedUserId && bound.userId !== params.expectedUserId) {
    return { ok: false, status: 403, error: "Transaction does not belong to your workspace." };
  }
  const [pws, settingsWs] = await Promise.all([
    getTenantPaymentsWorkspace(bound.userId),
    getTenantSettingsWorkspace(bound.userId),
  ]);
  const record = Object.values(pws.transactions).find(
    (t) => t.reference?.trim().toLowerCase() === ref.toLowerCase(),
  );
  if (!record) {
    return { ok: false, status: 409, error: "No payment intent exists for this reference." };
  }
  if (params.expectedKey && record.key !== params.expectedKey) {
    return { ok: false, status: 409, error: "Payment reference belongs to a different payment intent." };
  }
  if (
    record.orderNumber !== undefined &&
    bound.orderNumber > 0 &&
    bound.orderNumber !== record.orderNumber
  ) {
    return { ok: false, status: 409, error: "Payment reference belongs to a different order." };
  }
  const expectedAmount =
    record.status === "part-paid"
      ? Math.max(0, record.checkoutAmount - record.amountPaid)
      : record.checkoutAmount;
  if (!Number.isInteger(expectedAmount) || expectedAmount <= 0) {
    return { ok: false, status: 409, error: "Payment intent has an invalid expected amount." };
  }
  return {
    ok: true,
    userId: bound.userId,
    record,
    expectedAmount,
    currency: settingsWs.payments.checkoutCurrency || "NGN",
  };
}

/**
 * The single financial-integrity gate for authenticated verification, public checkout
 * callbacks and webhooks: stored intent + live Paystack evidence + full intent validation.
 */
async function verifyPaystackReferenceAgainstIntent(params: {
  reference: string;
  paystackKey: string;
  expectedUserId?: string | undefined;
  expectedKey?: string | undefined;
}): Promise<PaystackIntentCheck> {
  const intent = await loadPaystackIntentForReference(params);
  if (!intent.ok) return intent;
  const res = await fetch(
    `https://api.paystack.co/transaction/verify/${encodeURIComponent(intent.record.reference)}`,
    { headers: { Authorization: `Bearer ${params.paystackKey}` } },
  );
  const json = (await res.json().catch(() => null)) as {
    status?: boolean;
    message?: string;
    data?: PaystackVerificationData;
  } | null;
  if (!res.ok || !json?.status || !json.data) {
    return { ok: false, status: 502, error: json?.message || "Paystack verification failed." };
  }
  const rec = intent.record;
  const keyOrderId = rec.key.startsWith("ord:") ? rec.key.slice(4) : "";
  const validation = validatePaystackTransactionForIntent(json.data, {
    merchantId: intent.userId,
    key: rec.key,
    orderId: rec.orderId || keyOrderId || undefined,
    orderNumber: rec.orderNumber,
    orderAmount: rec.orderAmount,
    expectedAmount: intent.expectedAmount,
    currency: intent.currency,
    subaccountCode: rec.subaccountCode,
    reference: rec.reference,
  });
  if (!validation.ok) return validation;
  return { ok: true, userId: intent.userId, record: rec, data: json.data };
}

async function handleVerifyPayment(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const reference = (url.searchParams.get("reference") || url.searchParams.get("trxref"))?.trim();
  if (!reference) {
    return jsonResponse({ error: "Missing payment reference." }, 400);
  }

  const hostHeader = request.headers.get("x-forwarded-host") || request.headers.get("host") || "";
  const slugHint =
    url.searchParams.get("slug")?.trim().toLowerCase() ||
    extractStoreSlugFromHost(hostHeader) ||
    "";

  const existing = await getPendingOrderByReference(reference);
  if (existing?.status === "paid") {
    const resolvedKey =
      (await getPaymentDocumentKeyByReference(existing.userId, reference)) || `ref:${existing.id}`;
    const docToken = createDocumentToken({
      userId: existing.userId,
      key: resolvedKey,
      orderNumber: existing.orderNumber,
    });
    return jsonResponse({
      status: "paid",
      paymentStatus: "confirmed",
      documentToken: docToken,
      invoicePath: `/doc/${encodeURIComponent(docToken)}?type=invoice`,
      receiptPath: `/doc/${encodeURIComponent(retypeDocumentToken(docToken, "receipt"))}?type=receipt`,
      order: {
        orderNumber: existing.orderNumber,
        customerName: existing.customerName,
        itemsSummary: existing.itemsSummary,
        total: existing.total,
        reference: existing.paymentReference,
      },
    });
  }

  if (!existing) {
    // Never recover or create an order from a caller-supplied reference.
    return jsonResponse({ error: "Order reference not found." }, 404);
  }
  if (slugHint && existing.slug && existing.slug !== slugHint) {
    return jsonResponse({ error: "Order reference not found." }, 404);
  }

  const paystackKey = process.env["PAYSTACK_SECRET_KEY"]?.trim();
  if (!paystackKey) {
    return jsonResponse({ error: "PAYSTACK_SECRET_KEY is not configured." }, 503);
  }

  try {
    const check = await verifyPaystackReferenceAgainstIntent({
      reference,
      paystackKey,
      expectedUserId: existing.userId,
    });
    if (!check.ok) {
      if (check.status === 502) {
        return jsonResponse({ error: "Could not verify payment with Paystack." }, 502);
      }
      return jsonResponse({ error: check.error }, check.status);
    }
    const paystackStatus = check.data.status || "pending";
    const amountPaidNaira = Math.round((check.data.amount ?? 0) / 100);
    const metaOrderNum = parseOrderNumberFromReference(reference);
    {
      const outcome = await recordPaystackVerificationOutcome({
        reference,
        expectedUserId: check.userId,
        expectedPaymentKey: check.record.key,
        amountPaidNaira: paystackStatus === "success" ? amountPaidNaira : 0,
        paystackStatus,
        paystackChannel: check.data.channel,
        paidAt: check.data.paid_at,
      });

      if (outcome) {
        if (outcome.pendingOrder && outcome.pendingOrder.status === "paid") {
          const mirrored = await tryMirrorOrderToSupabaseAdmin(outcome.pendingOrder);
          if (mirrored && !outcome.pendingOrder.syncedToSupabase) {
            await ackPendingItemsForUser(outcome.userId, [outcome.pendingOrder.id], []);
          }
        }
        const finalRec = await syncPaymentOutcomeToSupabaseAndReceipt({
          userId: outcome.userId,
          paymentRecord: outcome.paymentRecord,
          autoSendReceipt: outcome.autoSendReceipt,
          origin: url.origin,
        });
        const orderNumber =
          existing.orderNumber ??
          outcome.pendingOrder?.orderNumber ??
          finalRec.orderNumber ??
          metaOrderNum ??
          0;
        const finalToken = createDocumentToken({
          userId: outcome.userId,
          key: finalRec.orderId ? `ord:${finalRec.orderId}` : finalRec.key,
          orderNumber,
        });
        const isConfirmed = finalRec.status === "confirmed" || finalRec.status === "overpaid";
        return jsonResponse({
          status: isConfirmed ? "paid" : finalRec.status,
          paymentStatus: finalRec.status,
          amountPaid: finalRec.amountPaid,
          receiptSent: finalRec.receiptSent,
          documentToken: finalToken,
          invoicePath: `/doc/${encodeURIComponent(finalToken)}?type=invoice`,
          receiptPath: `/doc/${encodeURIComponent(retypeDocumentToken(finalToken, "receipt"))}?type=receipt`,
          order: {
            orderNumber,
            customerName:
              existing.customerName || outcome.pendingOrder?.customerName || finalRec.customerName,
            itemsSummary:
              existing.itemsSummary || outcome.pendingOrder?.itemsSummary || finalRec.itemsSummary,
            total: existing.total ?? outcome.pendingOrder?.total ?? finalRec.orderAmount,
            reference,
          },
        });
      }
    }

    const docToken = createDocumentToken({
      userId: existing.userId,
      key: `ref:${existing.id}`,
      orderNumber: existing.orderNumber,
    });
    return jsonResponse({
      status: paystackStatus || "awaiting",
      paymentStatus: "awaiting",
      documentToken: docToken,
      invoicePath: `/doc/${encodeURIComponent(docToken)}?type=invoice`,
      receiptPath: `/doc/${encodeURIComponent(retypeDocumentToken(docToken, "receipt"))}?type=receipt`,
      order: {
        orderNumber: existing.orderNumber,
        customerName: existing.customerName,
        itemsSummary: existing.itemsSummary,
        total: existing.total,
        reference,
      },
    });
  } catch (err) {
    console.error("[payments/verify]", err);
    return jsonResponse({ error: "Could not verify payment with Paystack." }, 502);
  }
}

/**
 * Writes a provider refund outcome onto the payment and order. Callers pass only outcomes the
 * refund ledger has applied exactly once (or legacy refunds the ledger has never seen).
 */
async function applyRefundOutcomeToPayment(p: {
  reference: string;
  kind: "processed" | "failed";
  amount: number;
  providerRefundId: string;
  failure?: string | undefined;
}): Promise<string | undefined> {
  let userId: string | undefined;
    const pending = await getPendingOrderByReference(p.reference);
    if (pending) {
      userId = pending.userId;
      let reconciled: PaymentRecord | undefined;
      await updateTenantPaymentsWorkspace(pending.userId, (cur) => {
        const entry = Object.values(cur.transactions).find(
          (t) => t.reference.trim().toLowerCase() === p.reference.trim().toLowerCase(),
        );
        if (!entry) return cur;
        const now = new Date().toISOString();

        if (p.kind === "failed") {
          reconciled = {
            ...entry,
            refundStatus: "failed",
            refundPendingAmount: 0,
            refundFailureReason:
              p.failure ||
              "Paystack marked the refund as failed.",
            updatedAt: now,
          };
        } else {
          const confirmationId = p.providerRefundId
            ? `PS-RFND-${p.providerRefundId}`
            : entry.refundReference;
          const confirmedIds = entry.refundConfirmationIds ?? [];
          if (confirmationId && confirmedIds.includes(confirmationId)) return cur;
          const confirmationAmount = p.amount || (entry.refundPendingAmount ?? 0);
          if (confirmationAmount <= 0) return cur;
          if (
            !p.providerRefundId &&
            (entry.refundPendingAmount ?? 0) <= 0 &&
            entry.refundAmount > 0
          ) {
            return cur;
          }
          const confirmed = reconcileConfirmedRefund({
            amountPaid: entry.amountPaid,
            confirmedRefundAmount: entry.refundAmount,
            providerConfirmationAmount: confirmationAmount,
          });
          reconciled = {
            ...entry,
            refundStatus: confirmed.refundStatus,
            refundAmount: confirmed.refundAmount,
            refundPendingAmount: 0,
            refundReference: confirmationId || entry.refundReference,
            refundConfirmationIds: confirmationId
              ? [...confirmedIds, confirmationId].slice(-50)
              : confirmedIds,
            refundFailureReason: "",
            refundedAt: now,
            updatedAt: now,
          };
        }

        return {
          ...cur,
          transactions: { ...cur.transactions, [entry.key]: reconciled },
        };
      });

      if (reconciled) {
        const finalRefund = reconciled;
        await updateTenantOrdersWorkspace(pending.userId, (cur) => {
          const ordRec = cur.records[finalRefund.key];
          if (!ordRec) return cur;
          const now = new Date().toISOString();
          const confirmed =
            finalRefund.refundStatus === "partial" || finalRefund.refundStatus === "refunded";
          return {
            ...cur,
            records: {
              ...cur.records,
              [finalRefund.key]: {
                ...ordRec,
                refundFlag: finalRefund.refundStatus,
                refundAmount: confirmed ? finalRefund.refundAmount : ordRec.refundAmount,
                refundNote: finalRefund.refundReason,
                timeline: [
                  createTimelineEvent(
                    "refund",
                    confirmed
                      ? `Paystack confirmed ${finalRefund.refundStatus} refund; cumulative confirmed refund ${formatNaira(finalRefund.refundAmount)}.`
                      : `Paystack refund failed: ${finalRefund.refundFailureReason}`,
                    "auto",
                    now,
                  ),
                  ...ordRec.timeline,
                ].slice(0, 120),
                updatedAt: now,
              },
            },
          };
        });

        if (finalRefund.refundStatus === "refunded" && finalRefund.orderId) {
          const admin = getSupabaseAdminClient();
          if (admin) {
            await admin
              .from("orders")
              .update({ status: "refunded" })
              .eq("id", finalRefund.orderId)
              .eq("user_id", pending.userId);
          }
        }
      }
    }
  return userId;
}

/** Ledger gate for any refund event, from a webhook or a reconciliation read. */
async function applyPaystackRefundEvent(p: {
  reference: string;
  providerRefundId: string;
  amount: number;
  status: "processed" | "failed" | "pending";
  failure?: string | undefined;
}): Promise<{ userId?: string | undefined; ledger: ProviderEventResult["outcome"] }> {
  const result = p.providerRefundId
    ? await getRefundLedgerStore().applyProviderEvent({
        transactionReference: p.reference,
        providerRefundId: p.providerRefundId,
        amount: p.amount,
        status: p.status,
        failure: p.failure,
      })
    : ({ outcome: "unmatched" } as const);
  if (result.outcome === "duplicate" || p.status === "pending") {
    return { ledger: result.outcome };
  }
  const amount = result.outcome === "applied" ? result.refund.amount : p.amount;
  const userId = await applyRefundOutcomeToPayment({
    reference: p.reference,
    kind: p.status,
    amount,
    providerRefundId: p.providerRefundId,
    failure: p.failure,
  });
  return { userId, ledger: result.outcome };
}

async function processPaystackWebhookPayload(rawBody: string): Promise<{
  status: "ok" | "failed";
  eventType: string;
  tenantUserId?: string;
  summary: string;
  errorMessage?: string;
}> {
  const payload = JSON.parse(rawBody) as {
    event?: string;
    data?: {
      id?: number | string;
      reference?: string;
      transaction_reference?: string;
      transaction?: { reference?: string };
      amount?: number;
      status?: string;
      channel?: string;
      paid_at?: string;
      reason?: string;
      message?: string;
    };
  };

  const eventType = payload.event || "unknown";
  if (eventType.trim().toLowerCase().startsWith("settlement.")) {
    const settlementResult = await reconcilePaystackSettlementWebhook({
      eventType,
      settlement: (payload.data ?? {}) as PaystackSettlementApiRecord,
      paystackKey: process.env["PAYSTACK_SECRET_KEY"]?.trim() || "",
    });
    return settlementResult;
  }

  const ref =
    payload.data?.reference ||
    payload.data?.transaction_reference ||
    payload.data?.transaction?.reference ||
    "";
  if (!ref) {
    return { status: "ok", eventType, summary: `${eventType} (no reference)` };
  }

  let tenantUserId: string | undefined;
  if (payload.event === "charge.success") {
    const paystackKey = process.env["PAYSTACK_SECRET_KEY"]?.trim() || "";
    if (!paystackKey) {
      return { status: "failed", eventType, summary: `${eventType} ${ref}`, errorMessage: "PAYSTACK_SECRET_KEY is not configured." };
    }
    // The webhook body is only a hint: re-read the transaction and apply the same gate
    // as authenticated and public verification before any financial write.
    const check = await verifyPaystackReferenceAgainstIntent({ reference: ref, paystackKey });
    if (!check.ok) {
      if (check.status === 502) {
        return { status: "failed", eventType, summary: `${eventType} ${ref}`, errorMessage: check.error };
      }
      return { status: "ok", eventType, summary: `${eventType} ${ref} rejected: ${check.error}` };
    }
    const verifiedStatus = check.data.status || "pending";
    const outcome = await recordPaystackVerificationOutcome({
      reference: ref,
      expectedUserId: check.userId,
      expectedPaymentKey: check.record.key,
      amountPaidNaira: verifiedStatus === "success" ? Math.round((check.data.amount ?? 0) / 100) : 0,
      paystackStatus: verifiedStatus,
      paystackChannel: check.data.channel,
      paidAt: check.data.paid_at,
    });
    if (outcome) {
      tenantUserId = outcome.userId;
      if (outcome.pendingOrder && outcome.pendingOrder.status === "paid") {
        const mirrored = await tryMirrorOrderToSupabaseAdmin(outcome.pendingOrder);
        if (mirrored && !outcome.pendingOrder.syncedToSupabase) {
          await ackPendingItemsForUser(outcome.userId, [outcome.pendingOrder.id], []);
        }
      }
      await syncPaymentOutcomeToSupabaseAndReceipt({
        userId: outcome.userId,
        paymentRecord: outcome.paymentRecord,
        autoSendReceipt: outcome.autoSendReceipt,
      });
      if (
        (outcome.paymentRecord.status === "confirmed" ||
          outcome.paymentRecord.status === "overpaid") &&
        outcome.paymentRecord.channel.toLowerCase().includes("instagram")
      ) {
        const tenantCh = await getTenantChannels(outcome.userId);
        const igRes = await resolveTenantExternalContact({
          userId: outcome.userId,
          channelOrProvider: "instagram",
          assetId:
            outcome.paymentRecord.assetId || getConnectedChannelAssetId(tenantCh, "instagram"),
          customerIdentityId: outcome.paymentRecord.customerIdentityId,
          conversationId: outcome.paymentRecord.conversationId,
          explicitRecipientId: outcome.paymentRecord.externalCustomerId,
          customerName: outcome.paymentRecord.customerName,
        });
        const igSid = igRes.status === "resolved" ? igRes.recipientId : undefined;
        await enqueueAndDispatchIgConversionEvent({
          userId: outcome.userId,
          eventName: "Purchase",
          eventId: `sb_purchase_${outcome.paymentRecord.reference}`,
          orderId: outcome.paymentRecord.orderId,
          orderNumber: outcome.paymentRecord.orderNumber,
          psidOrIgSid: igSid,
          valueNgn: outcome.paymentRecord.amountPaid || outcome.paymentRecord.orderAmount,
          currency: "NGN",
        }).catch(() => undefined);
      }
    }
  } else if (payload.event === "charge.failed" || payload.event === "charge.abandoned") {
    const intent = await loadPaystackIntentForReference({ reference: ref });
    if (!intent.ok) {
      return { status: "ok", eventType, summary: `${eventType} ${ref} ignored: ${intent.error}` };
    }
    tenantUserId = intent.userId;
    await recordPaystackVerificationOutcome({
      reference: ref,
      expectedUserId: intent.userId,
      expectedPaymentKey: intent.record.key,
      amountPaidNaira: 0,
      paystackStatus: payload.event === "charge.abandoned" ? "abandoned" : "failed",
    });
  } else if (
    payload.event === "refund.processed" ||
    payload.event === "refund.failed" ||
    payload.event === "refund.pending"
  ) {
    const applied = await applyPaystackRefundEvent({
      reference: ref,
      providerRefundId: payload.data?.id ? String(payload.data.id) : "",
      amount: Math.round((payload.data?.amount ?? 0) / 100),
      status:
        payload.event === "refund.processed"
          ? "processed"
          : payload.event === "refund.failed"
            ? "failed"
            : "pending",
      failure: payload.data?.reason || payload.data?.message,
    });
    tenantUserId = applied.userId;
  }

  return {
    status: "ok",
    eventType,
    ...(tenantUserId ? { tenantUserId } : {}),
    summary: `${eventType} ref=${ref}`,
  };
}

async function handlePaystackWebhook(request: Request): Promise<Response> {
  const paystackKey = process.env["PAYSTACK_SECRET_KEY"]?.trim();
  if (!paystackKey) {
    await recordWebhookSecurityReject({
      endpoint: "paystack",
      reason: "missing_secret",
      detail: "PAYSTACK_SECRET_KEY is not configured.",
    });
    return jsonResponse({ error: "PAYSTACK_SECRET_KEY is not configured." }, 503);
  }

  const bodyRead = await readBoundedRawBodyBytes(request);
  if (!bodyRead.ok || !bodyRead.bytes) {
    await recordWebhookSecurityReject({
      endpoint: "paystack",
      reason: "oversized_body",
      detail: `Payload exceeded ${bodyRead.maxBytes} bytes.`,
    });
    return jsonResponse({ error: "Webhook payload too large." }, 413);
  }

  const signature = (request.headers.get("x-paystack-signature") ?? "").trim();
  const expected = crypto.createHmac("sha512", paystackKey).update(bodyRead.bytes).digest("hex");

  if (!signature || !safeTimingEqual(signature, expected)) {
    await recordWebhookSecurityReject({
      endpoint: "paystack",
      reason: signature ? "invalid_signature" : "missing_signature",
      detail: "Invalid Paystack HMAC-SHA512 signature.",
    });
    await recordWebhookEvent({
      provider: "paystack",
      eventType: "signature_error",
      status: "failed",
      httpStatus: 401,
      signatureVerified: false,
      payloadSummary: "Invalid Paystack signature",
      rawPayload: "",
      errorMessage: "Signature verification failed",
    });
    return jsonResponse({ error: "Invalid Paystack signature." }, 401);
  }

  const rawBody = bodyRead.bytes.toString("utf8");
  const rawBytesSha256 = sha256Hex(bodyRead.bytes);
  let parsedPaystack: {
    event?: unknown;
    data?: { id?: unknown; reference?: unknown; metadata?: { userId?: unknown } };
  };
  try {
    parsedPaystack = JSON.parse(rawBody) as typeof parsedPaystack;
  } catch (err) {
    await recordWebhookEvent({
      provider: "paystack",
      eventType: "parse_error",
      status: "failed",
      httpStatus: 400,
      signatureVerified: true,
      payloadSummary: "Invalid webhook JSON",
      rawPayload: "",
      errorMessage: err instanceof Error ? err.message : "Invalid JSON",
    });
    return jsonResponse({ error: "Invalid webhook JSON." }, 400);
  }

  const psEvent =
    typeof parsedPaystack?.event === "string" ? parsedPaystack.event.trim() : "unknown";
  const psEventId =
    parsedPaystack?.data?.id !== undefined && parsedPaystack?.data?.id !== null
      ? String(parsedPaystack.data.id).trim()
      : "";
  const psRef =
    typeof parsedPaystack?.data?.reference === "string" ? parsedPaystack.data.reference.trim() : "";
  const psTenantId =
    typeof parsedPaystack?.data?.metadata?.userId === "string"
      ? parsedPaystack.data.metadata.userId.trim()
      : "";
  const psIdemKey = `paystack:${psEvent}:${psEventId || psRef || rawBytesSha256.slice(0, 40)}`;

  let receipt: Awaited<ReturnType<typeof claimDurableWebhookEventIdempotency>>;
  try {
    receipt = await claimDurableWebhookEventIdempotency({
      endpoint: "paystack",
      provider: "paystack",
      idempotencyKey: psIdemKey,
      rawBytesSha256,
      ...(psTenantId ? { tenantUserId: psTenantId } : {}),
    });
  } catch (err) {
    const status = err instanceof WebhookDurabilityError ? 503 : 500;
    const code =
      err instanceof WebhookDurabilityError
        ? "webhook_storage_unavailable"
        : "webhook_persist_failed";
    return jsonResponse(
      {
        error: "Could not durably commit Paystack webhook receipt; please retry.",
        code,
        durable: false,
        detail: err instanceof Error ? err.message : "Persistence error",
      },
      status,
      status === 503 ? { "Retry-After": "30" } : undefined,
    );
  }

  if (receipt.duplicate) {
    return jsonResponse({
      received: true,
      duplicate: true,
      receiptId: receipt.receiptId,
      durable: receipt.durablyCommitted,
      storage: receipt.storageBackend,
    });
  }

  try {
    const result = await processPaystackWebhookPayload(rawBody);
    await recordWebhookEvent({
      provider: "paystack",
      eventType: result.eventType,
      ...(result.tenantUserId ? { tenantUserId: result.tenantUserId } : {}),
      status: "ok",
      httpStatus: 200,
      signatureVerified: true,
      receiptId: receipt.receiptId,
      payloadSummary: result.summary,
      rawPayload: rawBody,
    });
    return jsonResponse({
      received: true,
      duplicate: false,
      receiptId: receipt.receiptId,
      durable: receipt.durablyCommitted,
      storage: receipt.storageBackend,
    });
  } catch (err) {
    await recordWebhookEvent({
      provider: "paystack",
      eventType: "processing_error",
      status: "failed",
      httpStatus: 500,
      signatureVerified: true,
      receiptId: receipt.receiptId,
      payloadSummary: "Paystack webhook processing failed",
      rawPayload: "",
      errorMessage: err instanceof Error ? err.message : "Processing error",
    });
    return jsonResponse({ error: "Failed to process Paystack webhook." }, 500);
  }
}

async function handlePublicInquiry(request: Request, slug: string): Promise<Response> {
  const cleanSlug = slug.toLowerCase().trim();
  if (!SLUG_REGEX.test(cleanSlug)) {
    return jsonResponse({ error: "Shop not found." }, 404);
  }

  const snapshot = await resolvePublishedStorefront(cleanSlug);
  if (!snapshot) {
    return jsonResponse({ error: "This shop is not live right now." }, 404);
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid request payload." }, 400);
  }

  const parsed = InquirySubmitSchema.safeParse(body);
  if (!parsed.success) {
    return jsonResponse(
      { error: parsed.error.issues[0]?.message || "Please complete the form." },
      400,
    );
  }

  const section = snapshot.sections.find(
    (s) => s.id === parsed.data.sectionId && s.type === "inquiry_form" && s.visible,
  );
  if (!section || section.type !== "inquiry_form") {
    return jsonResponse({ error: "Form section not found." }, 404);
  }

  const lines = Object.entries(parsed.data.answers)
    .filter(([, v]) => v.trim())
    .map(([k, v]) => `${k}: ${v.trim()}`);
  if (parsed.data.contact) {
    lines.unshift(`Contact: ${parsed.data.contact}`);
  }
  const summary = `[${section.title}]\n${lines.join("\n")}`;

  const inquiry: PendingStorefrontInquiry = {
    id: `inq_${crypto.randomUUID()}`,
    slug: cleanSlug,
    userId: snapshot.userId,
    customerName: parsed.data.customerName,
    ...(parsed.data.contact ? { customerPhone: parsed.data.contact } : {}),
    channel: "Website form",
    sectionTitle: section.title,
    body: summary,
    createdAt: new Date().toISOString(),
    syncedToSupabase: false,
  };
  inquiry.syncedToSupabase = await tryMirrorInquiryToSupabaseAdmin(inquiry);
  await addPendingInquiry(inquiry);

  const tenantCh = await getTenantChannels(snapshot.userId);
  const activeWaPhone =
    (tenantCh?.whatsapp?.connected ? tenantCh.whatsapp.displayPhone : "") || snapshot.whatsappPhone;
  const waDigits = normalizeNigerianWhatsApp(activeWaPhone);
  const whatsappUrl = waDigits
    ? `https://wa.me/${waDigits}?text=${encodeURIComponent(`Hello ${snapshot.businessName}, my name is ${parsed.data.customerName}.\n${summary}`)}`
    : null;

  return jsonResponse({
    ok: true,
    message: section.data.successMessage,
    whatsappUrl,
  });
}

async function resolveTenantBySlug(cleanSlug: string): Promise<{
  userId: string;
  slug: string;
  channels: TenantSocialChannels | null;
} | null> {
  const sf = await getStorefrontBySlug(cleanSlug);
  if (sf) {
    return {
      userId: sf.userId,
      slug: sf.slug,
      channels: await getTenantChannels(sf.userId),
    };
  }
  const pg = await lookupTenantBySlugFromSupabasePostgres(cleanSlug);
  if (pg) {
    return {
      userId: pg.userId,
      slug: pg.slug,
      channels: await getTenantChannels(pg.userId),
    };
  }
  return null;
}

function buildVerifiedWebhookChallengeResponse(challenge: string): Response {
  const clean = challenge.trim();
  if (!clean || clean.length > 512) {
    return new Response("Invalid webhook challenge parameter", {
      status: 400,
      headers: {
        "content-type": "text/plain; charset=utf-8",
        "x-content-type-options": "nosniff",
        "cache-control": "no-store",
      },
    });
  }
  return new Response(challenge, {
    status: 200,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "x-content-type-options": "nosniff",
      "cache-control": "no-store",
    },
  });
}

async function handleWhatsAppWebhookGet(request: Request, tenantSlug?: string): Promise<Response> {
  const url = new URL(request.url);
  const mode = url.searchParams.get("hub.mode");
  const token = (url.searchParams.get("hub.verify_token") ?? "").trim();
  const challenge = url.searchParams.get("hub.challenge") ?? "";

  let expectedToken = process.env["WHATSAPP_VERIFY_TOKEN"]?.trim() ?? "";

  if (tenantSlug) {
    const cleanSlug = tenantSlug.toLowerCase().trim();
    const tenant = await resolveTenantBySlug(cleanSlug);
    if (!tenant) {
      return new Response("Unknown business webhook endpoint", { status: 404 });
    }
    const tenantToken = tenant.channels?.whatsapp?.verifyToken?.trim();
    if (tenantToken) {
      expectedToken = tenantToken;
    }
  }

  if (!expectedToken) {
    return new Response("WHATSAPP_VERIFY_TOKEN not configured", { status: 503 });
  }

  if (mode === "subscribe" && safeTimingEqual(token, expectedToken)) {
    return buildVerifiedWebhookChallengeResponse(challenge);
  }

  return new Response("Verification failed", { status: 403 });
}

interface WhatsAppWebhookMessage {
  from?: string;
  type?: string;
  text?: { body?: string };
  button?: { text?: string };
  interactive?: {
    button_reply?: { title?: string };
    list_reply?: { title?: string };
  };
  image?: { id?: string; mime_type?: string; caption?: string };
  audio?: { id?: string; mime_type?: string; voice?: boolean };
  video?: { caption?: string };
  document?: { caption?: string; filename?: string };
  order?: {
    text?: string;
    product_items?: Array<{ product_retailer_id?: string; quantity?: number; item_price?: number }>;
  };
}

function normalizeMime(raw?: string): string {
  return (raw || "").split(";")[0]?.trim().toLowerCase() || "";
}

async function ingestWhatsAppMediaToTenantStore(params: {
  userId: string;
  mediaId: string;
  kind: "image" | "audio";
  fallbackMime: string;
  label: string;
  accessToken: string;
}): Promise<string | null> {
  if (!params.accessToken || !params.mediaId) return null;
  try {
    const metaRes = await fetch(
      `https://graph.facebook.com/v21.0/${encodeURIComponent(params.mediaId)}`,
      {
        headers: { Authorization: `Bearer ${params.accessToken}` },
      },
    );
    if (!metaRes.ok) return null;
    const metaJson = (await metaRes.json()) as { url?: string; mime_type?: string };
    if (!metaJson.url) return null;

    const dlRes = await fetch(metaJson.url, {
      headers: { Authorization: `Bearer ${params.accessToken}` },
    });
    if (!dlRes.ok) return null;

    const mimeType =
      normalizeMime(metaJson.mime_type) ||
      normalizeMime(dlRes.headers.get("content-type") ?? undefined) ||
      params.fallbackMime;

    const allowed = params.kind === "image" ? ALLOWED_IMAGE_MIMES : ALLOWED_AUDIO_MIMES;
    if (!allowed.has(mimeType)) return null;

    const ab = await dlRes.arrayBuffer();
    if (ab.byteLength <= 0 || ab.byteLength > MAX_MEDIA_BYTES) return null;

    const storedId = `wa_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    await saveTenantInboxMedia({
      userId: params.userId,
      mediaId: storedId,
      mimeType,
      bytes: Buffer.from(ab),
    });
    return serializeMediaToken({
      kind: params.kind,
      url: `/api/inbox/media/${storedId}`,
      mimeType,
      label: params.label,
    });
  } catch {
    return null;
  }
}

async function extractWhatsAppMessageBody(
  msg: WhatsAppWebhookMessage,
  mediaCtx?: { userId: string; accessToken: string },
): Promise<string> {
  const directText = msg.text?.body?.trim();
  if (directText) return directText;

  const buttonText = msg.button?.text?.trim();
  if (buttonText) return buttonText;

  const interactiveReply =
    msg.interactive?.button_reply?.title?.trim() || msg.interactive?.list_reply?.title?.trim();
  if (interactiveReply) return interactiveReply;

  if (msg.image?.id && mediaCtx) {
    const token = await ingestWhatsAppMediaToTenantStore({
      userId: mediaCtx.userId,
      mediaId: msg.image.id,
      kind: "image",
      fallbackMime: normalizeMime(msg.image.mime_type) || "image/jpeg",
      label: "WhatsApp photo",
      accessToken: mediaCtx.accessToken,
    });
    const caption = msg.image.caption?.trim() || "";
    if (token) {
      return caption ? `${token}\n${caption}` : token;
    }
  }

  if (msg.audio?.id && mediaCtx) {
    const label = msg.audio.voice ? "WhatsApp voice note" : "WhatsApp audio";
    const token = await ingestWhatsAppMediaToTenantStore({
      userId: mediaCtx.userId,
      mediaId: msg.audio.id,
      kind: "audio",
      fallbackMime: normalizeMime(msg.audio.mime_type) || "audio/ogg",
      label,
      accessToken: mediaCtx.accessToken,
    });
    if (token) return token;
  }

  const mediaCaption =
    msg.image?.caption?.trim() || msg.video?.caption?.trim() || msg.document?.caption?.trim();
  if (mediaCaption) return mediaCaption;

  if (msg.order?.product_items?.length) {
    const summary = msg.order.product_items
      .map((item) => `${item.quantity ?? 1} × ${item.product_retailer_id || "item"}`)
      .join(", ");
    return msg.order.text?.trim()
      ? `${msg.order.text.trim()} (${summary})`
      : `WhatsApp order: ${summary}`;
  }

  if (msg.document?.filename) {
    return `[Document: ${msg.document.filename}]`;
  }

  if (msg.audio) {
    return msg.audio.voice ? "[Voice note sent on WhatsApp]" : "[Audio message sent on WhatsApp]";
  }

  if (msg.image) {
    return "[Photo sent on WhatsApp]";
  }

  if (msg.type) {
    return `[${msg.type} message on WhatsApp]`;
  }

  return "";
}

function isAsyncWebhookMode(request: Request): boolean {
  const hdr = (request.headers.get("x-webhook-mode") ?? "").trim().toLowerCase();
  if (hdr === "async") return true;
  if (hdr === "sync") return false;
  const envFlag = (process.env["WEBHOOK_ASYNC_INGEST"] ?? "").trim().toLowerCase();
  return envFlag === "1" || envFlag === "true";
}

function phoneTail10(raw?: string | null): string {
  const digits = (raw ?? "").replace(/\D/g, "");
  return digits.length >= 10 ? digits.slice(-10) : "";
}

async function executeVerifiedWebhookJob(params: {
  job: {
    provider: "facebook_page" | "instagram_via_meta" | "instagram_direct" | "whatsapp_waba";
    assetId: string;
    tenantUserId: string;
    tenantSlug: string;
    eventKind: string;
    field: string;
  };
  payload: Record<string, unknown>;
}): Promise<{ ingested: number }> {
  const { job, payload } = params;

  if (job.eventKind === "wa.message") {
    const msg = payload["msg"] as WhatsAppWebhookMessage;
    const senderName = String(payload["senderName"] || msg.from || "WhatsApp Customer");
    const wabaId = typeof payload["wabaId"] === "string" ? payload["wabaId"] : undefined;
    const tenantChannels = await getTenantChannels(job.tenantUserId);
    const waCreds = await resolveAuthorizedMerchantWhatsAppCredentials(job.tenantUserId, {
      channels: tenantChannels,
      requireMessagingCapability: false,
    });
    const mediaAccessToken =
      waCreds.ok && (!job.assetId || waCreds.credentials.phoneNumberId === job.assetId)
        ? waCreds.credentials.accessToken
        : "";
    const textBody = await extractWhatsAppMessageBody(msg, {
      userId: job.tenantUserId,
      accessToken: mediaAccessToken,
    });
    let ingested = 0;
    if (textBody) {
      const senderPhone = msg.from ? normalizeNigerianWhatsApp(msg.from) : "";
      const waAssetId = job.assetId || tenantChannels?.whatsapp?.phoneNumberId;
      const identity = msg.from
        ? await saveTenantExternalContactIdentity({
            userId: job.tenantUserId,
            channelOrProvider: "whatsapp",
            assetId: waAssetId,
            providerScopedId: msg.from,
            displayName: senderName,
            phone: senderPhone || msg.from,
          })
        : null;
      const inquiry: PendingStorefrontInquiry = {
        id: `wa_${crypto.randomUUID()}`,
        slug: job.tenantSlug,
        userId: job.tenantUserId,
        customerName: senderName,
        ...(senderPhone ? { customerPhone: senderPhone } : {}),
        ...(identity
          ? {
              customerIdentityId: identity.id,
              provider: identity.provider,
              assetId: identity.assetId,
              externalCustomerId: identity.providerScopedId,
            }
          : {}),
        channel: "WhatsApp",
        sectionTitle: "WhatsApp message",
        body: textBody,
        createdAt: new Date().toISOString(),
        syncedToSupabase: false,
      };
      inquiry.syncedToSupabase = await tryMirrorInquiryToSupabaseAdmin(inquiry);
      await addPendingInquiry(inquiry);
      ingested = 1;
    }
    await recordInboundWebhookAssetEvent({
      userId: job.tenantUserId,
      assetId: job.assetId,
      assetType: "whatsapp_waba",
      providerKey: "whatsapp_waba",
      targetId: wabaId || tenantChannels?.whatsapp?.wabaId || undefined,
      eventType: "whatsapp.message",
      field: job.field || "messages",
    }).catch(() => undefined);
    return { ingested };
  }

  if (job.eventKind === "wa.change") {
    const wabaId = typeof payload["wabaId"] === "string" ? payload["wabaId"] : undefined;
    const tenantChannels = await getTenantChannels(job.tenantUserId);
    await recordInboundWebhookAssetEvent({
      userId: job.tenantUserId,
      assetId: job.assetId,
      assetType: "whatsapp_waba",
      providerKey: "whatsapp_waba",
      targetId: wabaId || tenantChannels?.whatsapp?.wabaId || undefined,
      eventType: `whatsapp.${job.field || "messages"}`,
      field: job.field || "messages",
    }).catch(() => undefined);
    return { ingested: 0 };
  }

  const isInstagram = job.provider === "instagram_via_meta" || job.provider === "instagram_direct";
  const channelKind: "Instagram" | "Facebook" = isInstagram ? "Instagram" : "Facebook";
  const storeChannelKey: "instagram" | "facebook" = isInstagram ? "instagram" : "facebook";

  const recordMetaAssetEvent = async () => {
    await recordInboundWebhookAssetEvent({
      userId: job.tenantUserId,
      assetId: job.assetId,
      assetType: isInstagram ? "instagram_account" : "facebook_page",
      providerKey: job.provider,
      targetId: job.assetId,
      eventType: `${storeChannelKey}.${job.field}`,
      field: job.field,
    }).catch(() => undefined);
  };

  if (job.eventKind === "meta.dm") {
    const ev = payload["ev"] as {
      sender?: { id?: string; username?: string; name?: string };
      optin?: { ref?: string; notification_messages_token?: string };
      message?: {
        text?: string;
        is_echo?: boolean;
        attachments?: Array<{ type?: string; payload?: { url?: string } }>;
      };
    };
    if (ev.optin && ev.sender?.id) {
      await setMessagingConsentRecord({
        userId: job.tenantUserId,
        channel: isInstagram ? "instagram" : "messenger",
        contactKey: ev.sender.id,
        purpose: "transactional_utility",
        source: "meta_webhook_optin",
        granted: true,
      }).catch(() => undefined);
    }
    let ingested = 0;
    const senderId = ev.sender?.id ?? "";
    if (!ev.message?.is_echo && senderId && senderId !== job.assetId) {
      const mediaTokens: string[] = [];
      for (const att of ev.message?.attachments ?? []) {
        const attUrl = att.payload?.url?.trim() ?? "";
        if (attUrl && isSafeHttpOrLocalUrl(attUrl)) {
          if (att.type === "image") {
            mediaTokens.push(
              serializeMediaToken({
                kind: "image",
                url: attUrl,
                mimeType: "image/jpeg",
                label: `${channelKind} image`,
              }),
            );
          } else if (att.type === "audio") {
            mediaTokens.push(
              serializeMediaToken({
                kind: "audio",
                url: attUrl,
                mimeType: "audio/mp4",
                label: `${channelKind} voice note`,
              }),
            );
          }
        }
      }
      const rawText = ev.message?.text?.trim() || "";
      const fallbackAtt =
        !rawText && mediaTokens.length === 0 && ev.message?.attachments?.length
          ? `[${ev.message.attachments[0]?.type || "media"} sent on ${channelKind}]`
          : "";
      const textBody = [...mediaTokens, rawText || fallbackAtt].filter(Boolean).join("\n");
      if (textBody) {
        const senderHandle = ev.sender?.username
          ? `@${ev.sender.username.replace(/^@/, "")}`
          : undefined;
        const customerName =
          ev.sender?.name?.trim() || senderHandle || `${channelKind} ${senderId.slice(-6)}`;
        const identity = await saveTenantExternalContactIdentity({
          userId: job.tenantUserId,
          channelOrProvider: channelKind,
          assetId: job.assetId,
          providerScopedId: senderId,
          displayName: customerName,
          handle: senderHandle,
        });
        const inquiry: PendingStorefrontInquiry = {
          id: `meta_${crypto.randomUUID()}`,
          slug: job.tenantSlug,
          userId: job.tenantUserId,
          customerName,
          ...(identity
            ? {
                customerIdentityId: identity.id,
                provider: identity.provider,
                assetId: identity.assetId,
                externalCustomerId: identity.providerScopedId,
                ...(senderHandle ? { customerHandle: senderHandle } : {}),
              }
            : {}),
          channel: channelKind,
          sectionTitle: `${channelKind} message`,
          body: textBody,
          createdAt: new Date().toISOString(),
          syncedToSupabase: false,
        };
        inquiry.syncedToSupabase = await tryMirrorInquiryToSupabaseAdmin(inquiry);
        await addPendingInquiry(inquiry);
        ingested = 1;
      }
    }
    await recordMetaAssetEvent();
    return { ingested };
  }

  if (job.eventKind === "meta.template_status") {
    const tplVal = payload["val"] as {
      event?: string;
      message_template_id?: string | number;
      message_template_name?: string;
      reason?: string;
    };
    const status =
      tplVal.event === "APPROVED"
        ? "APPROVED"
        : tplVal.event === "REJECTED"
          ? "REJECTED"
          : "PENDING";
    await updateMessengerTemplateReviewStatus({
      pageId: job.assetId,
      templateName: tplVal.message_template_name,
      metaTemplateId: tplVal.message_template_id ? String(tplVal.message_template_id) : undefined,
      status,
      rejectionReason: tplVal.reason,
    });
    await recordMetaAssetEvent();
    return { ingested: 0 };
  }

  if (job.eventKind === "meta.leadgen") {
    const lgVal = payload["val"] as {
      leadgen_id?: string;
      form_id?: string;
      page_id?: string;
      ad_id?: string;
    };
    let ingested = 0;
    if (lgVal.leadgen_id) {
      await ingestPaidLeadRecord({
        userId: job.tenantUserId,
        pageId: lgVal.page_id || job.assetId,
        formId: lgVal.form_id || "instant_form",
        formName: `Instant Form ${lgVal.form_id || ""}`.trim(),
        leadgenId: lgVal.leadgen_id,
        adId: lgVal.ad_id,
        fullName: `Meta Lead ${lgVal.leadgen_id.slice(-4)}`,
        answers: [],
        marketingConsentGranted: true,
      });
      ingested = 1;
    }
    await recordMetaAssetEvent();
    return { ingested };
  }

  if (job.eventKind === "meta.mention") {
    const mVal = payload["val"] as {
      post_id?: string;
      sender_id?: string;
      sender_name?: string;
      message?: string;
      permalink_url?: string;
    };
    const pageName =
      typeof payload["pageName"] === "string" ? payload["pageName"] : "Connected Page";
    let ingested = 0;
    if (mVal.post_id || mVal.message) {
      await upsertIncomingPageMention({
        userId: job.tenantUserId,
        pageId: job.assetId,
        pageName,
        mentionPostId: mVal.post_id || `mention_${crypto.randomUUID().slice(0, 8)}`,
        authorName: mVal.sender_name || mVal.sender_id || "Facebook Page",
        message: mVal.message || "(Page mention)",
        ...(mVal.permalink_url ? { permalinkUrl: mVal.permalink_url } : {}),
        replied: false,
      });
      ingested = 1;
    }
    await recordMetaAssetEvent();
    return { ingested };
  }

  if (job.eventKind === "meta.comment") {
    const leadArgs = payload["leadArgs"] as Parameters<typeof ingestSocialCommentWebhook>[0];
    const leadResult = await ingestSocialCommentWebhook({
      ...leadArgs,
      assetId: leadArgs.assetId || job.assetId,
    });
    await recordMetaAssetEvent();
    return { ingested: leadResult.stored && leadResult.inserted ? 1 : 0 };
  }

  await recordMetaAssetEvent();
  return { ingested: 0 };
}

registerWebhookJobExecutor(executeVerifiedWebhookJob);

async function handleWhatsAppWebhookPost(
  request: Request,
  tenantSlug?: string,
  explicitAppId?: string,
): Promise<Response> {
  const reqUrl = new URL(request.url);
  const appIdParam = (explicitAppId ?? reqUrl.searchParams.get("app_id") ?? "").trim() || undefined;

  const globalSettings = await getWebhookPlatformSettings();
  if (globalSettings && !globalSettings.whatsappWebhooksEnabled) {
    await recordWebhookSecurityReject({
      endpoint: "whatsapp",
      reason: "paused_kill_switch",
      detail: "WhatsApp webhooks paused by platform kill switch.",
    });
    await recordWebhookEvent({
      provider: "whatsapp",
      eventType: "message.paused",
      ...(tenantSlug ? { tenantSlug } : {}),
      status: "skipped",
      httpStatus: 503,
      signatureVerified: false,
      payloadSummary: "WhatsApp webhooks paused by platform kill switch",
      rawPayload: "",
    });
    return jsonResponse({ error: "WhatsApp webhooks are paused by platform operations." }, 503);
  }

  if (!validateWebhookContentType(request)) {
    await recordWebhookSecurityReject({
      endpoint: "whatsapp",
      reason: "unsupported_content_type",
      detail: "Unsupported Content-Type header on WhatsApp webhook.",
    });
    return jsonResponse({ error: "Content-Type must be application/json." }, 415);
  }

  const bodyRead = await readBoundedRawBodyBytes(request);
  if (!bodyRead.ok || !bodyRead.bytes) {
    await recordWebhookSecurityReject({
      endpoint: "whatsapp",
      reason: "oversized_body",
      detail: `Payload exceeded max limit of ${bodyRead.maxBytes} bytes.`,
    });
    return jsonResponse(
      { error: "Webhook payload exceeds maximum allowed size.", code: "webhook_payload_too_large" },
      413,
    );
  }

  let scopedTenant: {
    userId: string;
    slug: string;
    channels: TenantSocialChannels | null;
  } | null = null;

  if (tenantSlug) {
    scopedTenant = await resolveTenantBySlug(tenantSlug.toLowerCase().trim());
    if (!scopedTenant) {
      await recordWebhookSecurityReject({
        endpoint: "whatsapp",
        reason: "tenant_not_found",
        detail: "Unknown WhatsApp tenant webhook route.",
      });
      return jsonResponse({ error: "Business webhook route not found." }, 404);
    }
  }

  // Fail closed: select ONLY dedicated WhatsApp secret (no silent cross-provider fallback)
  const secretResolution = resolveExpectedWebhookSecrets({
    endpoint: "whatsapp",
    explicitAppId: appIdParam,
    tenantSecrets: scopedTenant?.channels?.whatsapp?.appSecret
      ? [
          {
            secret: scopedTenant.channels.whatsapp.appSecret,
            appId: scopedTenant.channels.whatsapp.appId,
            label: "tenant.whatsapp.appSecret",
          },
        ]
      : [],
  });

  if (!secretResolution.ok) {
    const isBadAppId = secretResolution.errorCode === "invalid_app_id";
    await recordWebhookSecurityReject({
      endpoint: "whatsapp",
      reason: isBadAppId ? "unauthorized_app" : "missing_secret",
      detail: secretResolution.errorMessage || "Missing WhatsApp webhook signing secret.",
    });
    await recordWebhookEvent({
      provider: "whatsapp",
      eventType: isBadAppId ? "invalid_app_id" : "missing_secret",
      ...(scopedTenant ? { tenantUserId: scopedTenant.userId, tenantSlug: scopedTenant.slug } : {}),
      status: "failed",
      httpStatus: isBadAppId ? 400 : 503,
      signatureVerified: false,
      payloadSummary: secretResolution.errorMessage || "Missing WhatsApp webhook secret",
      rawPayload: "",
    });
    return jsonResponse(
      {
        error: secretResolution.errorMessage || "WhatsApp webhook signing secret not configured.",
        code: isBadAppId ? "webhook_invalid_app_id" : "webhook_secret_missing",
      },
      isBadAppId ? 400 : 503,
    );
  }

  // Verify HMAC-SHA256 over exact raw bytes BEFORE any JSON parsing
  const sigCheck = verifyXHubSignature256RawBytes(
    bodyRead.bytes,
    request.headers.get("x-hub-signature-256"),
    secretResolution.candidates,
  );
  if (!sigCheck.ok || !sigCheck.matched) {
    const reason = sigCheck.reason ?? "invalid_signature";
    await recordWebhookSecurityReject({
      endpoint: "whatsapp",
      reason,
      detail: `WhatsApp webhook failed signature check (${reason}).`,
    });
    await recordWebhookEvent({
      provider: "whatsapp",
      eventType: "signature_error",
      ...(scopedTenant ? { tenantUserId: scopedTenant.userId, tenantSlug: scopedTenant.slug } : {}),
      status: "failed",
      httpStatus: 401,
      signatureVerified: false,
      payloadSummary: `Rejected WhatsApp webhook (${reason})`,
      rawPayload: "",
    });
    return jsonResponse(
      { error: "Invalid WhatsApp webhook signature.", code: `webhook_${reason}` },
      401,
    );
  }

  const rawBody = bodyRead.bytes.toString("utf8");
  const rawBytesSha256 = sha256Hex(bodyRead.bytes);

  let rawParsed: unknown;
  try {
    rawParsed = JSON.parse(rawBody);
  } catch (err) {
    await recordWebhookSecurityReject({
      endpoint: "whatsapp",
      reason: "malformed_json",
      detail: "Invalid JSON after WhatsApp signature verification.",
    });
    await recordWebhookEvent({
      provider: "whatsapp",
      eventType: "parse_error",
      ...(scopedTenant ? { tenantUserId: scopedTenant.userId, tenantSlug: scopedTenant.slug } : {}),
      status: "failed",
      httpStatus: 400,
      signatureVerified: true,
      payloadSummary: "Invalid WhatsApp webhook JSON",
      rawPayload: "",
      errorMessage: err instanceof Error ? err.message : "Invalid JSON",
    });
    return jsonResponse({ error: "Invalid WhatsApp webhook JSON." }, 400);
  }

  const schemaParsed = StrictWhatsAppWebhookPayloadSchema.safeParse(rawParsed);
  if (!schemaParsed.success) {
    await recordWebhookSecurityReject({
      endpoint: "whatsapp",
      reason: "invalid_schema",
      detail: schemaParsed.error.issues[0]?.message || "WhatsApp webhook schema validation failed.",
    });
    return jsonResponse(
      { error: "Invalid WhatsApp webhook payload schema.", code: "webhook_invalid_schema" },
      400,
    );
  }

  const verifiedSecret = sigCheck.matched;
  const itemsToEnqueue: EnqueueVerifiedWebhookItemInput[] = [];
  let ignoredCount = 0;

  for (const entry of schemaParsed.data.entry) {
    const entryWabaId = entry.id?.trim() || "";
    for (const change of entry.changes) {
      const val = change.value;
      const changeField = (change.field ?? "messages").trim() || "messages";
      const bizPhone = val?.metadata?.display_phone_number?.trim() ?? "";
      const phoneNumberId = val?.metadata?.phone_number_id?.trim() ?? "";

      // Authoritative asset lookup: never trust slug alone or sender-supplied tenant claims
      const assetTenant = phoneNumberId
        ? await findTenantByWhatsAppMetadata({ phoneNumberId })
        : bizPhone
          ? ((await findTenantByWhatsAppMetadata({ displayPhone: bizPhone })) ??
            (await lookupTenantByPhoneFromSupabasePostgres(bizPhone)))
          : null;

      let matched: {
        userId: string;
        slug: string;
        channels: TenantSocialChannels | null;
      } | null = null;

      if (scopedTenant) {
        const scopedWa = scopedTenant.channels?.whatsapp;
        const scopedPhoneId = scopedWa?.phoneNumberId?.trim() || "";
        const scopedWabaId = scopedWa?.wabaId?.trim() || "";
        const phoneIdMatches = Boolean(phoneNumberId && scopedPhoneId === phoneNumberId);
        const displayPhoneMatches =
          !phoneNumberId &&
          Boolean(bizPhone) &&
          phoneTail10(scopedWa?.displayPhone) !== "" &&
          phoneTail10(scopedWa?.displayPhone) === phoneTail10(bizPhone);
        const wabaMismatch = Boolean(entryWabaId && scopedWabaId && entryWabaId !== scopedWabaId);
        const crossTenantOwner = Boolean(assetTenant && assetTenant.userId !== scopedTenant.userId);

        if (
          !scopedWa?.connected ||
          crossTenantOwner ||
          wabaMismatch ||
          (!phoneIdMatches && !displayPhoneMatches)
        ) {
          await recordWebhookSecurityReject({
            endpoint: "whatsapp",
            reason: "tenant_mismatch",
            detail: `slug=${scopedTenant.slug} target mismatch`,
          });
          await recordWebhookEvent({
            provider: "whatsapp",
            eventType: "tenant_mismatch",
            tenantUserId: scopedTenant.userId,
            tenantSlug: scopedTenant.slug,
            status: "failed",
            httpStatus: 403,
            signatureVerified: true,
            payloadSummary: `Blocked cross-tenant/unauthorized WhatsApp asset event on slug=${scopedTenant.slug}`,
            rawPayload: "",
          });
          return jsonResponse(
            {
              error: "Webhook asset does not belong to this business endpoint.",
              code: "webhook_tenant_mismatch",
            },
            403,
          );
        }
        matched = scopedTenant;
      } else {
        if (!assetTenant) {
          ignoredCount++;
          continue;
        }
        const channels =
          "channels" in assetTenant
            ? assetTenant.channels
            : await getTenantChannels(assetTenant.userId);
        const boundWabaId = channels?.whatsapp?.wabaId?.trim() || "";
        if (entryWabaId && boundWabaId && entryWabaId !== boundWabaId) {
          ignoredCount++;
          continue;
        }
        if (
          appIdParam &&
          channels?.whatsapp?.appId?.trim() &&
          channels.whatsapp.appId.trim() !== appIdParam
        ) {
          await recordWebhookSecurityReject({
            endpoint: "whatsapp",
            reason: "unauthorized_app",
            detail: `WhatsApp asset app mismatch for app_id=${appIdParam}`,
          });
          ignoredCount++;
          continue;
        }
        matched = { userId: assetTenant.userId, slug: assetTenant.slug, channels };
      }

      if (await isWorkspaceSuspended(matched.userId)) {
        ignoredCount++;
        continue;
      }

      const observedAssetId =
        phoneNumberId || matched.channels?.whatsapp?.phoneNumberId?.trim() || entryWabaId || "wa";
      const effectiveAppId =
        appIdParam ||
        matched.channels?.whatsapp?.appId?.trim() ||
        verifiedSecret.appId ||
        "whatsapp_default";

      const contactMap = new Map(
        (val?.contacts ?? []).map((c) => [c.wa_id ?? "", c.profile?.name ?? "WhatsApp Customer"]),
      );

      const messages = val?.messages ?? [];
      if (messages.length > 0) {
        for (const msg of messages) {
          const senderName = contactMap.get(msg.from ?? "") || msg.from || "WhatsApp Customer";
          itemsToEnqueue.push({
            provider: "whatsapp_waba",
            endpoint: "whatsapp",
            appId: effectiveAppId,
            assetId: observedAssetId,
            tenantUserId: matched.userId,
            tenantSlug: matched.slug,
            eventKind: "wa.message",
            field: changeField,
            remoteEventId: msg.id?.trim() || undefined,
            fallbackFingerprintSource: {
              from: msg.from ?? "",
              timestamp: msg.timestamp ?? "",
              type: msg.type ?? "",
              text: msg.text?.body ?? "",
              button: msg.button?.text ?? "",
              interactive: msg.interactive ?? null,
              imageId: msg.image?.id ?? "",
              audioId: msg.audio?.id ?? "",
              document: msg.document?.filename ?? "",
            },
            conversationKey: `${matched.userId}:whatsapp:${
              msg.from?.trim()
                ? `peer_${crypto.createHash("sha256").update(msg.from.trim()).digest("hex").slice(0, 16)}`
                : observedAssetId
            }`,
            verifiedSecretSource: verifiedSecret.source,
            itemPayload: {
              msg,
              senderName,
              wabaId: entryWabaId || matched.channels?.whatsapp?.wabaId || "",
            },
            payloadSummary: `whatsapp.message asset=${observedAssetId} type=${msg.type || "text"}`,
          });
        }
      } else {
        itemsToEnqueue.push({
          provider: "whatsapp_waba",
          endpoint: "whatsapp",
          appId: effectiveAppId,
          assetId: observedAssetId,
          tenantUserId: matched.userId,
          tenantSlug: matched.slug,
          eventKind: "wa.change",
          field: changeField,
          fallbackFingerprintSource: {
            entryWabaId,
            observedAssetId,
            changeField,
            statuses: val?.statuses ?? null,
          },
          conversationKey: `${matched.userId}:whatsapp:change:${observedAssetId}`,
          verifiedSecretSource: verifiedSecret.source,
          itemPayload: {
            wabaId: entryWabaId || matched.channels?.whatsapp?.wabaId || "",
          },
          payloadSummary: `whatsapp.${changeField} asset=${observedAssetId}`,
        });
      }
    }
  }

  // Durably persist verified batch BEFORE returning HTTP 2xx
  let batch: Awaited<ReturnType<typeof enqueueVerifiedWebhookBatch>>;
  try {
    batch = await enqueueVerifiedWebhookBatch({
      signatureVerified: true,
      endpoint: "whatsapp",
      rawBytesSha256,
      items: itemsToEnqueue,
      ignoredCount,
    });
    if (!batch.durablyCommitted) {
      throw new WebhookDurabilityError("webhook_queue_jobs", "batch commit flag was not confirmed");
    }
  } catch (err) {
    const isDurability = err instanceof WebhookDurabilityError;
    return jsonResponse(
      {
        error: "Could not durably persist webhook receipt; please retry.",
        code: isDurability ? "webhook_storage_unavailable" : "webhook_persist_failed",
        durable: false,
        detail: err instanceof Error ? err.message : "Persistence error",
      },
      isDurability ? 503 : 500,
      isDurability ? { "Retry-After": "30" } : undefined,
    );
  }

  const jobIds = batch.enqueuedJobs.map((j) => j.id);
  const asyncMode = isAsyncWebhookMode(request);

  if (asyncMode) {
    if (jobIds.length > 0) {
      setImmediate(() => {
        void drainWebhookQueue({ jobIds });
      });
    }
    await recordWebhookEvent({
      provider: "whatsapp",
      eventType: "message.queued",
      ...(scopedTenant ? { tenantUserId: scopedTenant.userId, tenantSlug: scopedTenant.slug } : {}),
      status: "ok",
      httpStatus: 202,
      signatureVerified: true,
      receiptId: batch.receiptId,
      payloadSummary: `WhatsApp queued=${jobIds.length} duplicates=${batch.duplicateCount} ignored=${ignoredCount}`,
      rawPayload: redactWebhookAuditPayload(rawBody, 2000),
    });
    return jsonResponse(
      {
        ok: true,
        accepted: jobIds.length,
        ingested: 0,
        queued: jobIds.length,
        duplicates: batch.duplicateCount,
        ignored: ignoredCount,
        receiptId: batch.receiptId,
        durable: batch.durablyCommitted,
        storage: batch.storageBackend,
        jobIds,
      },
      202,
    );
  }

  const drained =
    jobIds.length > 0
      ? await drainWebhookQueue({ jobIds })
      : { ingested: 0, completed: 0, retried: 0, deadLettered: 0, crashed: 0 };

  await recordWebhookEvent({
    provider: "whatsapp",
    eventType: "message",
    ...(scopedTenant ? { tenantUserId: scopedTenant.userId, tenantSlug: scopedTenant.slug } : {}),
    status: "ok",
    httpStatus: 200,
    signatureVerified: true,
    receiptId: batch.receiptId,
    payloadSummary: `WhatsApp ingested=${drained.ingested} queued=${jobIds.length} duplicates=${batch.duplicateCount} ignored=${ignoredCount}`,
    rawPayload: redactWebhookAuditPayload(rawBody, 2000),
  });

  return jsonResponse({
    ok: true,
    ingested: drained.ingested,
    queued: jobIds.length,
    duplicates: batch.duplicateCount,
    ignored: ignoredCount,
    receiptId: batch.receiptId,
    durable: batch.durablyCommitted,
    storage: batch.storageBackend,
    jobIds,
  });
}

async function handleMetaWebhookGet(request: Request, tenantSlug?: string): Promise<Response> {
  const url = new URL(request.url);
  const mode = url.searchParams.get("hub.mode");
  const token = (url.searchParams.get("hub.verify_token") ?? "").trim();
  const challenge = url.searchParams.get("hub.challenge") ?? "";

  let expectedToken =
    process.env["META_VERIFY_TOKEN"]?.trim() || process.env["WHATSAPP_VERIFY_TOKEN"]?.trim() || "";
  if (tenantSlug) {
    const tenant = await resolveTenantBySlug(tenantSlug.toLowerCase().trim());
    if (!tenant) return new Response("Unknown business webhook endpoint", { status: 404 });
    expectedToken =
      tenant.channels?.instagram?.verifyToken?.trim() ||
      tenant.channels?.facebook?.verifyToken?.trim() ||
      expectedToken;
  }

  if (!expectedToken) {
    return new Response("Verify token not configured", { status: 503 });
  }
  if (mode === "subscribe" && safeTimingEqual(token, expectedToken)) {
    return buildVerifiedWebhookChallengeResponse(challenge);
  }
  return new Response("Verification failed", { status: 403 });
}

async function handleInstagramWebhookGet(request: Request, tenantSlug?: string): Promise<Response> {
  const url = new URL(request.url);
  const mode = url.searchParams.get("hub.mode");
  const token = (url.searchParams.get("hub.verify_token") ?? "").trim();
  const challenge = url.searchParams.get("hub.challenge") ?? "";

  let expectedToken =
    process.env["INSTAGRAM_VERIFY_TOKEN"]?.trim() || process.env["META_VERIFY_TOKEN"]?.trim() || "";
  if (tenantSlug) {
    const tenant = await resolveTenantBySlug(tenantSlug.toLowerCase().trim());
    if (!tenant) return new Response("Unknown business webhook endpoint", { status: 404 });
    expectedToken = tenant.channels?.instagram?.verifyToken?.trim() || expectedToken;
  }

  if (!expectedToken) {
    return new Response("INSTAGRAM_VERIFY_TOKEN not configured", { status: 503 });
  }
  if (mode === "subscribe" && safeTimingEqual(token, expectedToken)) {
    return buildVerifiedWebhookChallengeResponse(challenge);
  }
  return new Response("Verification failed", { status: 403 });
}

async function handleMetaWebhookPost(
  request: Request,
  endpoint: "meta" | "instagram" = "meta",
  tenantSlug?: string,
  explicitAppId?: string,
): Promise<Response> {
  const reqUrl = new URL(request.url);
  const appIdParam = (explicitAppId ?? reqUrl.searchParams.get("app_id") ?? "").trim() || undefined;

  const globalSettings = await getWebhookPlatformSettings();
  if (globalSettings && !globalSettings.metaWebhooksEnabled) {
    await recordWebhookSecurityReject({
      endpoint,
      reason: "paused_kill_switch",
      detail: `${endpoint} webhooks paused by platform kill switch.`,
    });
    await recordWebhookEvent({
      provider: "meta",
      eventType: `${endpoint}.paused`,
      ...(tenantSlug ? { tenantSlug } : {}),
      status: "skipped",
      httpStatus: 503,
      signatureVerified: false,
      payloadSummary: `${endpoint} webhooks paused by platform kill switch`,
      rawPayload: "",
    });
    return jsonResponse({ error: "Meta webhooks are paused by platform operations." }, 503);
  }

  if (!validateWebhookContentType(request)) {
    await recordWebhookSecurityReject({
      endpoint,
      reason: "unsupported_content_type",
      detail: `Unsupported Content-Type on ${endpoint} webhook.`,
    });
    return jsonResponse({ error: "Content-Type must be application/json." }, 415);
  }

  const bodyRead = await readBoundedRawBodyBytes(request);
  if (!bodyRead.ok || !bodyRead.bytes) {
    await recordWebhookSecurityReject({
      endpoint,
      reason: "oversized_body",
      detail: `Payload exceeded max limit of ${bodyRead.maxBytes} bytes.`,
    });
    return jsonResponse(
      { error: "Webhook payload exceeds maximum allowed size.", code: "webhook_payload_too_large" },
      413,
    );
  }

  let scopedTenant: {
    userId: string;
    slug: string;
    channels: TenantSocialChannels | null;
  } | null = null;

  if (tenantSlug) {
    scopedTenant = await resolveTenantBySlug(tenantSlug.toLowerCase().trim());
    if (!scopedTenant) {
      await recordWebhookSecurityReject({
        endpoint,
        reason: "tenant_not_found",
        detail: `Unknown ${endpoint} tenant webhook route.`,
      });
      return jsonResponse({ error: "Business webhook route not found." }, 404);
    }
  }

  // Strictly select secrets ONLY for this provider endpoint (never WHATSAPP_APP_SECRET; never mix Meta & Direct IG!)
  const tenantSecrets: Array<{
    secret?: string | undefined;
    appId?: string | undefined;
    label: string;
  }> = [];
  if (scopedTenant?.channels) {
    if (endpoint === "instagram") {
      if (
        scopedTenant.channels.instagram?.authProvider === "instagram_login" &&
        scopedTenant.channels.instagram.appSecret
      ) {
        tenantSecrets.push({
          secret: scopedTenant.channels.instagram.appSecret,
          appId: scopedTenant.channels.instagram.appId,
          label: "tenant.instagram_direct.appSecret",
        });
      }
    } else {
      if (scopedTenant.channels.facebook?.appSecret) {
        tenantSecrets.push({
          secret: scopedTenant.channels.facebook.appSecret,
          appId: scopedTenant.channels.facebook.appId,
          label: "tenant.facebook.appSecret",
        });
      }
      if (
        scopedTenant.channels.instagram?.authProvider !== "instagram_login" &&
        scopedTenant.channels.instagram?.appSecret
      ) {
        tenantSecrets.push({
          secret: scopedTenant.channels.instagram.appSecret,
          appId: scopedTenant.channels.instagram.appId,
          label: "tenant.instagram_meta.appSecret",
        });
      }
    }
  }

  const secretResolution = resolveExpectedWebhookSecrets({
    endpoint,
    explicitAppId: appIdParam,
    tenantSecrets,
  });

  if (!secretResolution.ok) {
    const isBadAppId = secretResolution.errorCode === "invalid_app_id";
    await recordWebhookSecurityReject({
      endpoint,
      reason: isBadAppId ? "unauthorized_app" : "missing_secret",
      detail: secretResolution.errorMessage || `Missing ${endpoint} webhook signing secret.`,
    });
    await recordWebhookEvent({
      provider: "meta",
      eventType: isBadAppId ? "invalid_app_id" : "missing_secret",
      ...(scopedTenant ? { tenantUserId: scopedTenant.userId, tenantSlug: scopedTenant.slug } : {}),
      status: "failed",
      httpStatus: isBadAppId ? 400 : 503,
      signatureVerified: false,
      payloadSummary: secretResolution.errorMessage || `Missing ${endpoint} webhook secret`,
      rawPayload: "",
    });
    return jsonResponse(
      {
        error:
          secretResolution.errorMessage || `${endpoint} webhook signing secret not configured.`,
        code: isBadAppId ? "webhook_invalid_app_id" : "webhook_secret_missing",
      },
      isBadAppId ? 400 : 503,
    );
  }

  // Verify HMAC-SHA256 over exact raw bytes BEFORE parsing JSON
  const sigCheck = verifyXHubSignature256RawBytes(
    bodyRead.bytes,
    request.headers.get("x-hub-signature-256"),
    secretResolution.candidates,
  );
  if (!sigCheck.ok || !sigCheck.matched) {
    const reason = sigCheck.reason ?? "invalid_signature";
    await recordWebhookSecurityReject({
      endpoint,
      reason,
      detail: `${endpoint} webhook failed signature check (${reason}).`,
    });
    await recordWebhookEvent({
      provider: "meta",
      eventType: "signature_error",
      ...(scopedTenant ? { tenantUserId: scopedTenant.userId, tenantSlug: scopedTenant.slug } : {}),
      status: "failed",
      httpStatus: 401,
      signatureVerified: false,
      payloadSummary: `Rejected ${endpoint} webhook (${reason})`,
      rawPayload: "",
    });
    return jsonResponse(
      { error: "Invalid Meta webhook signature.", code: `webhook_${reason}` },
      401,
    );
  }

  const rawBody = bodyRead.bytes.toString("utf8");
  const rawBytesSha256 = sha256Hex(bodyRead.bytes);

  let rawParsed: unknown;
  try {
    rawParsed = JSON.parse(rawBody);
  } catch {
    await recordWebhookSecurityReject({
      endpoint,
      reason: "malformed_json",
      detail: `Invalid JSON after ${endpoint} signature verification.`,
    });
    return jsonResponse({ error: "Invalid Meta webhook JSON." }, 400);
  }

  const schemaResult =
    endpoint === "instagram"
      ? StrictInstagramDirectWebhookPayloadSchema.safeParse(rawParsed)
      : StrictMetaWebhookPayloadSchema.safeParse(rawParsed);

  if (!schemaResult.success) {
    await recordWebhookSecurityReject({
      endpoint,
      reason: "invalid_schema",
      detail: schemaResult.error.issues[0]?.message || `${endpoint} schema validation failed.`,
    });
    return jsonResponse(
      { error: "Invalid Meta webhook payload schema.", code: "webhook_invalid_schema" },
      400,
    );
  }

  const payload = schemaResult.data;
  const channelKind: "Instagram" | "Facebook" =
    payload.object === "instagram" ? "Instagram" : "Facebook";
  const storeChannelKey: "instagram" | "facebook" =
    payload.object === "instagram" ? "instagram" : "facebook";
  const verifiedSecret = sigCheck.matched;

  const itemsToEnqueue: EnqueueVerifiedWebhookItemInput[] = [];
  let ignoredCount = 0;

  for (const entry of payload.entry) {
    const targetId = entry.id.trim();
    const assetTenant = await findTenantByMetaChannelId(storeChannelKey, targetId);

    const providerMatchesEndpoint = (channels: TenantSocialChannels | null): boolean => {
      if (storeChannelKey === "facebook") {
        return endpoint === "meta" && Boolean(channels?.facebook?.connected);
      }
      if (!channels?.instagram?.connected) return false;
      const isDirect = channels.instagram.authProvider === "instagram_login";
      return endpoint === "instagram" ? isDirect : !isDirect;
    };

    let matched: {
      userId: string;
      slug: string;
      channels: TenantSocialChannels | null;
    } | null = null;

    if (scopedTenant) {
      const scopedAssetId =
        storeChannelKey === "instagram"
          ? scopedTenant.channels?.instagram?.accountId?.trim() || ""
          : scopedTenant.channels?.facebook?.pageId?.trim() || "";
      const crossTenantOwner = Boolean(assetTenant && assetTenant.userId !== scopedTenant.userId);
      const assetOwnedByScoped = Boolean(scopedAssetId && scopedAssetId === targetId);
      const modeMatches = providerMatchesEndpoint(scopedTenant.channels);

      if (crossTenantOwner || !assetOwnedByScoped || !modeMatches) {
        await recordWebhookSecurityReject({
          endpoint,
          reason: "tenant_mismatch",
          detail: `slug=${scopedTenant.slug} ${storeChannelKey} target mismatch`,
        });
        await recordWebhookEvent({
          provider: "meta",
          eventType: "tenant_mismatch",
          tenantUserId: scopedTenant.userId,
          tenantSlug: scopedTenant.slug,
          status: "failed",
          httpStatus: 403,
          signatureVerified: true,
          payloadSummary: `Blocked cross-tenant/unauthorized ${endpoint} asset event on slug=${scopedTenant.slug}`,
          rawPayload: "",
        });
        return jsonResponse(
          {
            error: "Webhook asset does not belong to this business endpoint.",
            code: "webhook_tenant_mismatch",
          },
          403,
        );
      }
      matched = scopedTenant;
    } else {
      if (!assetTenant) {
        ignoredCount++;
        continue;
      }
      if (!providerMatchesEndpoint(assetTenant.channels)) {
        await recordWebhookSecurityReject({
          endpoint,
          reason: "unauthorized_app",
          detail: `Cross-mode Instagram event ignored on /api/webhooks/${endpoint}`,
        });
        ignoredCount++;
        continue;
      }
      const boundAppId =
        storeChannelKey === "instagram"
          ? assetTenant.channels.instagram?.appId?.trim()
          : assetTenant.channels.facebook?.appId?.trim();
      if (appIdParam && boundAppId && boundAppId !== appIdParam) {
        await recordWebhookSecurityReject({
          endpoint,
          reason: "unauthorized_app",
          detail: `Asset app mismatch for app_id=${appIdParam}`,
        });
        ignoredCount++;
        continue;
      }
      matched = assetTenant;
    }

    if (await isWorkspaceSuspended(matched.userId)) {
      ignoredCount++;
      continue;
    }

    const matchedChannels = matched.channels ?? (await getTenantChannels(matched.userId));
    const providerKey: "facebook_page" | "instagram_via_meta" | "instagram_direct" =
      storeChannelKey === "instagram"
        ? endpoint === "instagram"
          ? "instagram_direct"
          : "instagram_via_meta"
        : "facebook_page";
    const effectiveAppId =
      appIdParam ||
      (storeChannelKey === "instagram"
        ? matchedChannels?.instagram?.appId?.trim()
        : matchedChannels?.facebook?.appId?.trim()) ||
      verifiedSecret.appId ||
      `${endpoint}_default`;

    let entryQueuedAny = false;

    for (const ev of entry.messaging ?? []) {
      const recipientId = ev.recipient?.id?.trim() ?? "";
      // Verify recipient matches entry.id on non-echo messages to block forged cross-asset injection
      if (!ev.message?.is_echo && recipientId && recipientId !== targetId) {
        if (scopedTenant) {
          await recordWebhookSecurityReject({
            endpoint,
            reason: "tenant_mismatch",
            detail: `slug=${scopedTenant.slug} recipient mismatch`,
          });
          return jsonResponse(
            {
              error: "Webhook message recipient does not match bound asset.",
              code: "webhook_tenant_mismatch",
            },
            403,
          );
        }
        ignoredCount++;
        continue;
      }
      if (ev.message?.is_echo && !ev.optin) continue;
      const senderId = ev.sender?.id?.trim() ?? "";
      if (!ev.optin && (!senderId || senderId === targetId)) continue;

      const remoteMid = ev.message?.mid?.trim() || ev.postback?.mid?.trim() || undefined;
      itemsToEnqueue.push({
        provider: providerKey,
        endpoint,
        appId: effectiveAppId,
        assetId: targetId,
        tenantUserId: matched.userId,
        tenantSlug: matched.slug,
        eventKind: "meta.dm",
        field: "messages",
        remoteEventId: remoteMid,
        fallbackFingerprintSource: {
          senderId,
          recipientId,
          timestamp: ev.timestamp ?? entry.time ?? 0,
          text: ev.message?.text ?? "",
          attachments: (ev.message?.attachments ?? []).map((a) => ({
            type: a.type ?? "",
            url: a.payload?.url ?? "",
          })),
          optinRef: ev.optin?.ref ?? "",
        },
        conversationKey: `${matched.userId}:${storeChannelKey}:${senderId || targetId}`,
        verifiedSecretSource: verifiedSecret.source,
        itemPayload: { ev },
        payloadSummary: `${storeChannelKey}.dm asset=${targetId}`,
      });
      entryQueuedAny = true;
    }

    for (const change of entry.changes ?? []) {
      const field = change.field.trim().toLowerCase();
      const val = change.value;
      if (!val) continue;

      if (field === "message_template_status_update") {
        const tplId = val.message_template_id ? String(val.message_template_id) : "";
        itemsToEnqueue.push({
          provider: providerKey,
          endpoint,
          appId: effectiveAppId,
          assetId: targetId,
          tenantUserId: matched.userId,
          tenantSlug: matched.slug,
          eventKind: "meta.template_status",
          field,
          fallbackFingerprintSource: {
            tplId,
            name: val.message_template_name ?? "",
            event: val.event ?? "",
            time: entry.time ?? 0,
          },
          conversationKey: `${matched.userId}:${storeChannelKey}:template:${tplId || val.message_template_name || targetId}`,
          verifiedSecretSource: verifiedSecret.source,
          itemPayload: { val },
          payloadSummary: `${storeChannelKey}.template_status asset=${targetId}`,
        });
        entryQueuedAny = true;
        continue;
      }

      if (field === "leadgen") {
        if (val.page_id && val.page_id.trim() !== targetId) {
          if (scopedTenant) {
            await recordWebhookSecurityReject({
              endpoint,
              reason: "tenant_mismatch",
              detail: `slug=${scopedTenant.slug} leadgen page_id mismatch`,
            });
            return jsonResponse(
              {
                error: "Webhook leadgen page_id does not match bound asset.",
                code: "webhook_tenant_mismatch",
              },
              403,
            );
          }
          ignoredCount++;
          continue;
        }
        if (val.leadgen_id) {
          itemsToEnqueue.push({
            provider: providerKey,
            endpoint,
            appId: effectiveAppId,
            assetId: targetId,
            tenantUserId: matched.userId,
            tenantSlug: matched.slug,
            eventKind: "meta.leadgen",
            field,
            remoteEventId: val.leadgen_id.trim(),
            fallbackFingerprintSource: {
              formId: val.form_id ?? "",
              adId: val.ad_id ?? "",
              time: entry.time ?? 0,
            },
            conversationKey: `${matched.userId}:${storeChannelKey}:leadgen:${val.form_id || targetId}`,
            verifiedSecretSource: verifiedSecret.source,
            itemPayload: { val },
            payloadSummary: `${storeChannelKey}.leadgen asset=${targetId}`,
          });
          entryQueuedAny = true;
        }
        continue;
      }

      if (field === "mention") {
        if (val.post_id || val.message) {
          itemsToEnqueue.push({
            provider: providerKey,
            endpoint,
            appId: effectiveAppId,
            assetId: targetId,
            tenantUserId: matched.userId,
            tenantSlug: matched.slug,
            eventKind: "meta.mention",
            field,
            remoteEventId: val.post_id?.trim() || undefined,
            fallbackFingerprintSource: {
              senderId: val.sender_id ?? "",
              message: val.message ?? "",
              permalink: val.permalink_url ?? "",
              time: entry.time ?? 0,
            },
            conversationKey: `${matched.userId}:${storeChannelKey}:mention:${val.post_id || targetId}`,
            verifiedSecretSource: verifiedSecret.source,
            itemPayload: {
              val,
              pageName: matchedChannels?.facebook?.pageName || "Connected Page",
            },
            payloadSummary: `${storeChannelKey}.mention asset=${targetId}`,
          });
          entryQueuedAny = true;
        }
        continue;
      }

      const isIgComment = storeChannelKey === "instagram" && field === "comments";
      const isFbComment =
        storeChannelKey === "facebook" &&
        field === "feed" &&
        val.item === "comment" &&
        (!val.verb || val.verb === "add");

      if (!isIgComment && !isFbComment) continue;

      const commentText = (val.text ?? val.message ?? "").trim();
      if (!commentText) continue;

      const senderId = (val.from?.id ?? "").trim();
      const ownAccountId =
        storeChannelKey === "instagram"
          ? matchedChannels?.instagram?.accountId
          : matchedChannels?.facebook?.pageId;
      if (senderId && (senderId === targetId || (ownAccountId && senderId === ownAccountId))) {
        continue;
      }

      const explicitCommentId = (
        (val.id !== undefined ? String(val.id) : "") ||
        val.comment_id ||
        ""
      ).trim();
      const postId = (val.media?.id ?? val.post_id ?? "general").trim();
      const rawHandle =
        val.from?.username?.trim() ||
        val.from?.name?.trim() ||
        `${channelKind.toLowerCase()}_${senderId.slice(-6) || "buyer"}`;
      const createdNum =
        typeof val.created_time === "number"
          ? val.created_time
          : typeof val.created_time === "string" && Number.isFinite(Number(val.created_time))
            ? Number(val.created_time)
            : undefined;
      const fallbackCommentId =
        explicitCommentId ||
        `meta_c_${sha256Hex(`${targetId}:${postId}:${senderId}:${createdNum ?? entry.time ?? 0}:${commentText}`).slice(0, 20)}`;

      itemsToEnqueue.push({
        provider: providerKey,
        endpoint,
        appId: effectiveAppId,
        assetId: targetId,
        tenantUserId: matched.userId,
        tenantSlug: matched.slug,
        eventKind: "meta.comment",
        field,
        remoteEventId: explicitCommentId || undefined,
        fallbackFingerprintSource: {
          postId,
          senderId,
          created: createdNum ?? entry.time ?? 0,
          commentText,
        },
        conversationKey: `${matched.userId}:${storeChannelKey}:post:${postId}:${senderId || "anon"}`,
        verifiedSecretSource: verifiedSecret.source,
        itemPayload: {
          leadArgs: {
            userId: matched.userId,
            platform: storeChannelKey,
            postId,
            postCaption: val.media?.caption ?? "",
            postMediaUrl: val.media?.media_url ?? val.photo_url,
            postTimestamp: createdNum
              ? new Date(createdNum * 1000).toISOString()
              : entry.time
                ? new Date(entry.time * 1000).toISOString()
                : undefined,
            commentId: fallbackCommentId,
            commenterHandle: rawHandle,
            commenterName: val.from?.name?.trim() || rawHandle,
            commenterId: senderId || undefined,
            commentText,
          },
        },
        payloadSummary: `${storeChannelKey}.comment asset=${targetId} field=${field}`,
      });
      entryQueuedAny = true;
    }

    if (
      !entryQueuedAny &&
      ((entry.messaging?.length ?? 0) > 0 || (entry.changes?.length ?? 0) > 0)
    ) {
      const firstField =
        (entry.messaging?.length ?? 0) > 0
          ? "messages"
          : entry.changes?.[0]?.field?.trim() ||
            (storeChannelKey === "instagram" ? "comments" : "feed");
      itemsToEnqueue.push({
        provider: providerKey,
        endpoint,
        appId: effectiveAppId,
        assetId: targetId,
        tenantUserId: matched.userId,
        tenantSlug: matched.slug,
        eventKind: "meta.change_ping",
        field: firstField,
        fallbackFingerprintSource: { targetId, firstField, time: entry.time ?? 0, rawBytesSha256 },
        conversationKey: `${matched.userId}:${storeChannelKey}:ping:${targetId}`,
        verifiedSecretSource: verifiedSecret.source,
        itemPayload: {},
        payloadSummary: `${storeChannelKey}.${firstField} ping asset=${targetId}`,
      });
    }
  }

  // Durably persist verified batch BEFORE returning HTTP 2xx
  let batch: Awaited<ReturnType<typeof enqueueVerifiedWebhookBatch>>;
  try {
    batch = await enqueueVerifiedWebhookBatch({
      signatureVerified: true,
      endpoint,
      rawBytesSha256,
      items: itemsToEnqueue,
      ignoredCount,
    });
    if (!batch.durablyCommitted) {
      throw new WebhookDurabilityError("webhook_queue_jobs", "batch commit flag was not confirmed");
    }
  } catch (err) {
    const isDurability = err instanceof WebhookDurabilityError;
    return jsonResponse(
      {
        error: "Could not durably persist webhook receipt; please retry.",
        code: isDurability ? "webhook_storage_unavailable" : "webhook_persist_failed",
        durable: false,
        detail: err instanceof Error ? err.message : "Persistence error",
      },
      isDurability ? 503 : 500,
      isDurability ? { "Retry-After": "30" } : undefined,
    );
  }

  const jobIds = batch.enqueuedJobs.map((j) => j.id);
  const asyncMode = isAsyncWebhookMode(request);

  if (asyncMode) {
    if (jobIds.length > 0) {
      setImmediate(() => {
        void drainWebhookQueue({ jobIds });
      });
    }
    await recordWebhookEvent({
      provider: "meta",
      eventType: `${endpoint}.queued`,
      ...(scopedTenant ? { tenantUserId: scopedTenant.userId, tenantSlug: scopedTenant.slug } : {}),
      status: "ok",
      httpStatus: 202,
      signatureVerified: true,
      receiptId: batch.receiptId,
      payloadSummary: `${endpoint} queued=${jobIds.length} duplicates=${batch.duplicateCount} ignored=${ignoredCount}`,
      rawPayload: redactWebhookAuditPayload(rawBody, 2000),
    });
    return jsonResponse(
      {
        ok: true,
        accepted: jobIds.length,
        ingested: 0,
        queued: jobIds.length,
        duplicates: batch.duplicateCount,
        ignored: ignoredCount,
        receiptId: batch.receiptId,
        durable: batch.durablyCommitted,
        storage: batch.storageBackend,
        jobIds,
      },
      202,
    );
  }

  const drained =
    jobIds.length > 0
      ? await drainWebhookQueue({ jobIds })
      : { ingested: 0, completed: 0, retried: 0, deadLettered: 0, crashed: 0 };

  await recordWebhookEvent({
    provider: "meta",
    eventType: `${endpoint}.${payload.object}`,
    ...(scopedTenant ? { tenantUserId: scopedTenant.userId, tenantSlug: scopedTenant.slug } : {}),
    status: "ok",
    httpStatus: 200,
    signatureVerified: true,
    receiptId: batch.receiptId,
    payloadSummary: `${endpoint} ingested=${drained.ingested} queued=${jobIds.length} duplicates=${batch.duplicateCount} ignored=${ignoredCount}`,
    rawPayload: redactWebhookAuditPayload(rawBody, 2000),
  });

  return jsonResponse({
    ok: true,
    ingested: drained.ingested,
    queued: jobIds.length,
    duplicates: batch.duplicateCount,
    ignored: ignoredCount,
    receiptId: batch.receiptId,
    durable: batch.durablyCommitted,
    storage: batch.storageBackend,
    jobIds,
  });
}

function isMetaOAuthConfigured(): boolean {
  return Boolean(process.env["META_APP_ID"]?.trim() && process.env["META_APP_SECRET"]?.trim());
}

function isInstagramOAuthConfigured(): boolean {
  const igAppId = process.env["INSTAGRAM_APP_ID"]?.trim() || "";
  const igAppSecret = process.env["INSTAGRAM_APP_SECRET"]?.trim() || "";
  const metaAppId = process.env["META_APP_ID"]?.trim() || "";
  if (!igAppId || !igAppSecret) return false;
  if (metaAppId && igAppId === metaAppId) return false;
  return true;
}

function defaultHealthForChannel(
  ch: "whatsapp" | "instagram" | "facebook",
  tenantCh: TenantSocialChannels | null,
): ChannelHealthStatus {
  if (ch === "whatsapp") {
    if (!tenantCh?.whatsapp?.connected) {
      return { status: "disconnected", detail: "Not connected yet" };
    }
    if (tenantCh.whatsapp.lastHealthCheck) return tenantCh.whatsapp.lastHealthCheck;
    if (hasCompleteMerchantWhatsAppCredentialSet(tenantCh.whatsapp)) {
      return { status: "healthy", detail: "Cloud API connected and ready" };
    }
    if (
      tenantCh.whatsapp.connectionMode !== "easy" &&
      (tenantCh.whatsapp.phoneNumberId || tenantCh.whatsapp.accessToken || tenantCh.whatsapp.wabaId)
    ) {
      const platformMatch = matchesPlatformWhatsAppCredential({
        accessToken: tenantCh.whatsapp.accessToken,
        phoneNumberId: tenantCh.whatsapp.phoneNumberId,
      });
      if (platformMatch.matchesAny) {
        return {
          status: "error",
          detail:
            "Platform WhatsApp credentials are not permitted on a merchant workspace · Reconnect your own WABA",
        };
      }
      return {
        status: "warning",
        detail:
          "Incomplete Cloud API credential set · Provide WABA ID, Phone Number ID, and Access Token",
      };
    }
    return {
      status: "warning",
      detail: "Easy Link Mode active · Connect Meta for automatic two-way Inbox sync",
    };
  }
  if (ch === "instagram") {
    if (!tenantCh?.instagram?.connected) {
      return { status: "disconnected", detail: "Not connected yet" };
    }
    if (tenantCh.instagram.lastHealthCheck) return tenantCh.instagram.lastHealthCheck;
    if (tenantCh.instagram.accountId && tenantCh.instagram.accessToken) {
      return { status: "healthy", detail: "Instagram Messaging API active" };
    }
    return {
      status: "warning",
      detail: "Profile linked · Connect Meta to auto-sync DMs",
    };
  }
  if (!tenantCh?.facebook?.connected) {
    return { status: "disconnected", detail: "Not connected yet" };
  }
  if (tenantCh.facebook.lastHealthCheck) return tenantCh.facebook.lastHealthCheck;
  if (tenantCh.facebook.pageId && tenantCh.facebook.accessToken) {
    return { status: "healthy", detail: "Messenger API active" };
  }
  return {
    status: "warning",
    detail: "Page linked · Connect Meta to auto-sync Messenger",
  };
}

function toPublicTikTokSlot(ch?: TenantTikTokChannel): TikTokPublicChannelSlot {
  const connected = Boolean(ch?.connected);
  return {
    connected,
    ...(ch?.connectionMode ? { connectionMode: ch.connectionMode } : {}),
    ...(ch?.accountType ? { accountType: ch.accountType } : {}),
    openId: ch?.openId ?? "",
    ...(ch?.unionId ? { unionId: ch.unionId } : {}),
    displayName: ch?.displayName ?? "",
    ...(ch?.username ? { username: ch.username } : {}),
    ...(ch?.avatarUrl ? { avatarUrl: ch.avatarUrl } : {}),
    ...(ch?.bioDescription !== undefined ? { bioDescription: ch.bioDescription } : {}),
    ...(ch?.profileDeepLink ? { profileDeepLink: ch.profileDeepLink } : {}),
    ...(ch?.isVerified !== undefined ? { isVerified: ch.isVerified } : {}),
    ...(ch?.stats ? { stats: ch.stats } : {}),
    ...(ch?.scopes ? { scopes: ch.scopes } : {}),
    hasAccessToken: Boolean(ch?.accessToken),
    hasRefreshToken: Boolean(ch?.refreshToken),
    ...(ch?.tokenExpiresAt ? { tokenExpiresAt: ch.tokenExpiresAt } : {}),
    ...(ch?.refreshExpiresAt ? { refreshExpiresAt: ch.refreshExpiresAt } : {}),
    webhookPath: "/api/webhooks/tiktok",
    health: connected
      ? (ch?.lastHealthCheck ??
        (ch?.connectionMode === "easy" && !ch?.accessToken
          ? {
              status: "warning",
              detail: "Handle linked · Connect TikTok Business OAuth for live auto-sync",
            }
          : {
              status: "healthy",
              detail: "TikTok Business API connected · publishing, comments & Business DMs active",
            }))
      : { status: "disconnected", detail: "Not connected" },
  };
}

async function buildPublicChannelsStatus(userId: string): Promise<TenantChannelsPublicStatus> {
  const [storefront, profile, tenantCh] = await Promise.all([
    getStorefrontByUserId(userId),
    lookupProfileByUserIdFromSupabasePostgres(userId),
    getTenantChannels(userId, { bypassCache: true }),
  ]);

  const slug = storefront?.slug || profile?.slug || `shop-${userId.slice(0, 6)}`;
  const published = storefront?.published ?? profile?.published ?? false;

  const businessTt = getTenantBusinessTikTok(tenantCh);
  const businessSlot = toPublicTikTokSlot(businessTt);

  return {
    slug,
    metaOAuthAvailable: isMetaOAuthConfigured(),
    metaRedirectUri: resolveMetaRedirectUri(),
    metaUnifiedInstagramAvailable:
      isMetaOAuthConfigured() && Boolean(resolveMetaLoginConfigId("instagram")),
    metaLoginConfigs: summarizeMetaLoginConfigs(),
    instagramOAuthAvailable: isInstagramOAuthConfigured(),
    instagramRedirectUri: resolveInstagramRedirectUri(),
    whatsapp: {
      connected: Boolean(tenantCh?.whatsapp?.connected),
      connectionMode:
        tenantCh?.whatsapp?.connectionMode ??
        (tenantCh?.whatsapp?.phoneNumberId ? "manual" : "easy"),
      phoneNumberId: tenantCh?.whatsapp?.phoneNumberId ?? "",
      ...(tenantCh?.whatsapp?.wabaId ? { wabaId: tenantCh.whatsapp.wabaId } : {}),
      ...(tenantCh?.whatsapp?.businessId ? { businessId: tenantCh.whatsapp.businessId } : {}),
      ...(tenantCh?.whatsapp?.appId ? { appId: tenantCh.whatsapp.appId } : {}),
      ...(tenantCh?.whatsapp?.configId ? { configId: tenantCh.whatsapp.configId } : {}),
      ...(tenantCh?.whatsapp?.coexistenceMode !== undefined
        ? { coexistenceMode: tenantCh.whatsapp.coexistenceMode }
        : {}),
      displayPhone:
        tenantCh?.whatsapp?.displayPhone || storefront?.whatsappPhone || profile?.phone || "",
      hasAccessToken: Boolean(tenantCh?.whatsapp?.accessToken),
      hasCustomVerifyToken: Boolean(tenantCh?.whatsapp?.verifyToken),
      webhookPath: `/api/webhooks/whatsapp/${encodeURIComponent(slug)}`,
      health: defaultHealthForChannel("whatsapp", tenantCh),
      ...(tenantCh?.whatsapp?.capabilitiesSnapshot
        ? { capabilitiesSnapshot: tenantCh.whatsapp.capabilitiesSnapshot }
        : {}),
    },
    instagram: {
      connected: Boolean(tenantCh?.instagram?.connected),
      connectionMode:
        tenantCh?.instagram?.connectionMode ?? (tenantCh?.instagram?.accountId ? "manual" : "easy"),
      ...(tenantCh?.instagram?.authProvider
        ? { authProvider: tenantCh.instagram.authProvider }
        : {}),
      accountId: tenantCh?.instagram?.accountId ?? "",
      handle: tenantCh?.instagram?.handle ?? "",
      ...(tenantCh?.instagram?.linkedPageId
        ? { linkedPageId: tenantCh.instagram.linkedPageId }
        : {}),
      ...(tenantCh?.instagram?.linkedPageName
        ? { linkedPageName: tenantCh.instagram.linkedPageName }
        : {}),
      ...(tenantCh?.instagram?.appId ? { appId: tenantCh.instagram.appId } : {}),
      ...(tenantCh?.instagram?.configId ? { configId: tenantCh.instagram.configId } : {}),
      ...(tenantCh?.instagram?.tokenType ? { tokenType: tenantCh.instagram.tokenType } : {}),
      ...(tenantCh?.instagram?.tokenRef ||
      (tenantCh?.instagram?.accessToken
        ? computeInstagramTokenRef(
            tenantCh.instagram.accessToken,
            tenantCh.instagram.authProvider === "instagram_login" ? "instagram_login" : "meta",
          )
        : undefined)
        ? {
            tokenRef:
              tenantCh?.instagram?.tokenRef ||
              computeInstagramTokenRef(
                tenantCh?.instagram?.accessToken,
                tenantCh?.instagram?.authProvider === "instagram_login"
                  ? "instagram_login"
                  : "meta",
              ),
          }
        : {}),
      ...(tenantCh?.instagram?.grantedScopes
        ? { grantedScopes: tenantCh.instagram.grantedScopes }
        : {}),
      ...(tenantCh?.instagram?.tokenExpiresAt
        ? { tokenExpiresAt: tenantCh.instagram.tokenExpiresAt }
        : {}),
      ...(tenantCh?.instagram?.lastTokenRefreshAt
        ? { lastTokenRefreshAt: tenantCh.instagram.lastTokenRefreshAt }
        : {}),
      ...(tenantCh?.instagram?.tokenExpiresAt
        ? { expiringSoon: isInstagramTokenExpiringSoon(tenantCh.instagram.tokenExpiresAt, 7) }
        : {}),
      ...(tenantCh?.instagram?.connectionHistory && tenantCh.instagram.connectionHistory.length > 0
        ? { connectionHistory: tenantCh.instagram.connectionHistory }
        : {}),
      hasAccessToken: Boolean(tenantCh?.instagram?.accessToken),
      webhookPath:
        tenantCh?.instagram?.authProvider === "instagram_login"
          ? `/api/webhooks/instagram/${encodeURIComponent(slug)}`
          : `/api/webhooks/meta/${encodeURIComponent(slug)}`,
      health: defaultHealthForChannel("instagram", tenantCh),
      ...(tenantCh?.instagram?.capabilitiesSnapshot
        ? { capabilitiesSnapshot: tenantCh.instagram.capabilitiesSnapshot }
        : {}),
    },
    facebook: {
      connected: Boolean(tenantCh?.facebook?.connected),
      connectionMode:
        tenantCh?.facebook?.connectionMode ?? (tenantCh?.facebook?.pageId ? "manual" : "easy"),
      pageId: tenantCh?.facebook?.pageId ?? "",
      pageName: tenantCh?.facebook?.pageName ?? "",
      ...(tenantCh?.facebook?.appId ? { appId: tenantCh.facebook.appId } : {}),
      ...(tenantCh?.facebook?.configId ? { configId: tenantCh.facebook.configId } : {}),
      ...(tenantCh?.facebook?.businessId ? { businessId: tenantCh.facebook.businessId } : {}),
      hasAccessToken: Boolean(tenantCh?.facebook?.accessToken),
      webhookPath: `/api/webhooks/meta/${encodeURIComponent(slug)}`,
      health: defaultHealthForChannel("facebook", tenantCh),
      ...(tenantCh?.facebook?.capabilitiesSnapshot
        ? { capabilitiesSnapshot: tenantCh.facebook.capabilitiesSnapshot }
        : {}),
    },
    tiktokOAuthAvailable: isTikTokOAuthConfigured(),
    tiktokBusinessOAuthAvailable: isBusinessTikTokConfigured(),
    tiktokBusiness: businessSlot,
    tiktok: businessSlot,
    websiteChat: {
      connected: published,
      shopPath: `/shop/${encodeURIComponent(slug)}`,
    },
  };
}

async function handleGetChannels(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);
  const status = await buildPublicChannelsStatus(user.id);
  return jsonResponse({ channels: status });
}

async function handleGetChannelPermissions(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);
  const status = await buildPublicChannelsStatus(user.id);
  return jsonResponse({
    apiVersion: META_GRAPH_API_VERSION,
    checkedAt: new Date().toISOString(),
    channels: {
      whatsapp: status.whatsapp,
      instagram: status.instagram,
      facebook: status.facebook,
    },
  });
}

async function handleRefreshInstagramToken(request: Request): Promise<Response> {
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

async function handleGetInstagramInsights(request: Request): Promise<Response> {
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

async function handleConnectChannel(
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
    const mode = d.connectionMode ?? (d.pageId || d.accessToken ? "manual" : "easy");
    await upsertTenantChannels(user.id, (cur) => {
      const nextToken = d.accessToken || cur.facebook?.accessToken;
      return {
        ...cur,
        facebook: {
          connected: true,
          connectionMode: mode,
          pageId: d.pageId,
          pageName: d.pageName,
          accessToken: nextToken,
          verifyToken: d.verifyToken || cur.facebook?.verifyToken,
          appSecret: d.appSecret || cur.facebook?.appSecret,
          lastHealthCheck:
            d.pageId && nextToken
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

    await upsertTenantChannels(user.id, (cur) => {
      const existingSlot = getTenantBusinessTikTok(cur);
      const nextSlot: TenantTikTokChannel = {
        connected: true,
        connectionMode: "easy",
        accountType: "business",
        apiMode: "business_v1_3",
        openId: existingSlot?.openId || `handle:${cleanHandle || user.id.slice(0, 8)}`,
        displayName: resolvedDisplayName,
        ...(cleanHandle ? { username: cleanHandle } : {}),
        ...(existingSlot?.accessToken ? { accessToken: existingSlot.accessToken } : {}),
        ...(existingSlot?.refreshToken ? { refreshToken: existingSlot.refreshToken } : {}),
        ...(existingSlot?.scopes ? { scopes: existingSlot.scopes } : {}),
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

  const status = await buildPublicChannelsStatus(user.id);
  return jsonResponse({ channels: status });
}

async function disconnectTenantChannelById(
  userId: string,
  channel: "whatsapp" | "instagram" | "facebook" | "tiktok",
): Promise<TenantChannelsPublicStatus> {
  if (channel === "tiktok") {
    await upsertTenantChannels(userId, (prev) => {
      const next: TenantSocialChannels = { ...prev };
      delete next.tiktok;
      delete next.tiktokBusiness;
      delete (next as unknown as Record<string, unknown>)["tiktokPersonal"];
      return next;
    });
    return buildPublicChannelsStatus(userId);
  }

  const existingChannels = await getTenantChannels(userId);
  if (channel === "facebook" && existingChannels?.facebook?.pageId) {
    await safeUnsubscribeMetaAssetOnDisconnect({
      userId,
      assetType: "facebook_page",
      assetId: existingChannels.facebook.pageId,
      token: existingChannels.facebook.accessToken,
      appId: existingChannels.facebook.appId,
    }).catch(() => undefined);
  } else if (channel === "instagram" && existingChannels?.instagram?.accountId) {
    await safeUnsubscribeMetaAssetOnDisconnect({
      userId,
      assetType: "instagram_account",
      assetId: existingChannels.instagram.accountId,
      provider:
        existingChannels.instagram.authProvider === "instagram_login"
          ? "instagram_direct"
          : "instagram_via_meta",
      token: existingChannels.instagram.accessToken,
      appId: existingChannels.instagram.appId,
    }).catch(() => undefined);
  } else if (channel === "whatsapp" && existingChannels?.whatsapp?.phoneNumberId) {
    await safeUnsubscribeMetaAssetOnDisconnect({
      userId,
      assetType: "whatsapp_waba",
      assetId: existingChannels.whatsapp.phoneNumberId,
      wabaId: existingChannels.whatsapp.wabaId,
      token: existingChannels.whatsapp.accessToken,
      appId: existingChannels.whatsapp.appId,
    }).catch(() => undefined);
  }

  await upsertTenantChannels(userId, (cur) => {
    const next: TenantSocialChannels = { ...cur };
    delete next[channel];
    return next;
  });

  return buildPublicChannelsStatus(userId);
}

async function handleDisconnectChannel(
  request: Request,
  channel: "whatsapp" | "instagram" | "facebook" | "tiktok",
): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  const status = await disconnectTenantChannelById(user.id, channel);
  return jsonResponse({ channels: status });
}

async function handleChannelReply(request: Request): Promise<Response> {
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

async function handleSendWhatsApp(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON payload." }, 400);
  }

  const parsed = SendWhatsAppBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse(
      { error: parsed.error.issues[0]?.message || "Invalid WhatsApp request." },
      400,
    );
  }

  const input = parsed.data;
  let finalMessage = input.message;
  let paymentUrl: string | null = null;

  if (input.attachPaystackLink && input.amount && input.amount > 0) {
    const orderAmount = input.amount;
    const paystackKey = process.env["PAYSTACK_SECRET_KEY"]?.trim();
    const payoutCheck = await requireVerifiedPayoutDestination(user.id);
    if (!payoutCheck.ok) return payoutCheck.response;
    const existingOrder = input.orderNumber
      ? await getPendingOrderByNumber(user.id, input.orderNumber)
      : null;

    if (existingOrder?.paymentUrl && existingOrder.status === "awaiting") {
      paymentUrl = existingOrder.paymentUrl;
    } else if (paystackKey) {
      const [storefront, settingsWs] = await Promise.all([
        getStorefrontByUserId(user.id),
        getTenantSettingsWorkspace(user.id),
      ]);
      const slug = storefront?.slug || "shop";
      const orderNum = input.orderNumber ?? (await getNextOrderNumberForUser(user.id));
      const reference = `OJA-${orderNum}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
      const reqUrl = new URL(request.url);
      const callbackUrl = storefront?.published
        ? `${reqUrl.origin}/shop/${encodeURIComponent(slug)}?reference=${encodeURIComponent(reference)}`
        : `${reqUrl.origin}/payments`;

      const feeSplit = computeSharedFeeSplit(orderAmount);
      const subaccountCode = payoutCheck.account.subaccountCode;
      const expiresAt = new Date(Date.now() + 48 * 3600 * 1000).toISOString();

      try {
        const psBody: Record<string, unknown> = {
          email: resolvePublicPayerEmail(undefined, slug, orderNum),
          amount: feeSplit.checkoutAmount * 100,
          currency: payoutCheck.account.currency,
          reference,
          callback_url: callbackUrl,
          metadata: {
            slug,
            orderNumber: orderNum,
            customerName: input.customerName,
            customerPhone: input.customerPhone || "",
            orderAmount,
            customerFeeShare: feeSplit.customerFeeShare,
            sellerFeeShare: feeSplit.sellerFeeShare,
          },
          ...buildPaystackSubaccountFields({
            subaccountCode,
            chargeAmountNaira: feeSplit.checkoutAmount,
            platformFeeNaira: feeSplit.platformFee,
          }),
        };

        const psRes = await fetch("https://api.paystack.co/transaction/initialize", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${paystackKey}`,
            "content-type": "application/json",
          },
          body: JSON.stringify(psBody),
        });
        const psJson = (await psRes.json()) as {
          status?: boolean;
          data?: { authorization_url?: string };
        };
        if (psRes.ok && psJson.status && psJson.data?.authorization_url) {
          paymentUrl = psJson.data.authorization_url;
          const nowIso = new Date().toISOString();
          const pendingId = `rem_${crypto.randomUUID()}`;
          await addPendingOrder({
            id: pendingId,
            slug,
            userId: user.id,
            orderNumber: orderNum,
            customerName: input.customerName,
            customerPhone: input.customerPhone || "",
            deliveryAddress: "",
            itemsSummary: input.itemsSummary || `Order #${orderNum}`,
            total: orderAmount,
            status: "awaiting",
            channel: "Reminder · Paystack",
            paymentReference: reference,
            paymentUrl,
            createdAt: nowIso,
            syncedToSupabase: true,
          });
          await updateTenantPaymentsWorkspace(user.id, (cur) => ({
            ...cur,
            transactions: {
              ...cur.transactions,
              [`ref:${pendingId}`]: {
                key: `ref:${pendingId}`,
                orderNumber: orderNum,
                customerName: input.customerName,
                customerPhone: input.customerPhone || "",
                customerEmail: "",
                channel: "WhatsApp · Paystack",
                itemsSummary: input.itemsSummary || `Order #${orderNum}`,
                orderAmount,
                platformFee: feeSplit.platformFee,
                providerFee: feeSplit.providerFee,
                customerFeeShare: feeSplit.customerFeeShare,
                sellerFeeShare: feeSplit.sellerFeeShare,
                checkoutAmount: feeSplit.checkoutAmount,
                netSettlement: feeSplit.netSettlement,
                subaccountCode,
                reference,
                paymentUrl: paymentUrl ?? "",
                expiresAt,
                amountPaid: 0,
                status: "awaiting",
                paystackStatus: "pending",
                paystackChannel: "",
                receiptSent: false,
                receiptMessage: "",
                receiptChannel: "",
                nudgeDraft: "",
                settlementStatus: "pending",
                settlementBatchId: "",
                refundStatus: "none",
                refundAmount: 0,
                refundReference: "",
                refundReason: "",
                createdAt: nowIso,
                updatedAt: nowIso,
              },
            },
          }));
        }
      } catch {
        // Non-fatal: still build WhatsApp reminder message without Paystack link
      }
    }

    if (paymentUrl && !finalMessage.includes(paymentUrl)) {
      finalMessage = `${finalMessage}\n\nPay online here: ${paymentUrl}`;
    }
  }

  const waSend = await sendWhatsAppCloudTextForUser(
    user.id,
    input.customerPhone ?? "",
    finalMessage,
  );
  if (waSend.blocked) {
    return jsonResponse(
      {
        ok: false,
        sentViaCloudApi: false,
        error: waSend.error,
        code: waSend.code,
        missingPermissions: waSend.missingPermissions,
        declinedPermissions: waSend.declinedPermissions,
        reconnectUrl: waSend.reconnectUrl,
      },
      403,
    );
  }
  const whatsappUrl = waSend.waDigits
    ? `https://wa.me/${waSend.waDigits}?text=${encodeURIComponent(finalMessage)}`
    : null;

  return jsonResponse({
    ok: true,
    sentViaCloudApi: waSend.sent,
    cloudApiConfigured: waSend.cloudApiConfigured,
    ...(waSend.error ? { cloudApiError: waSend.error } : {}),
    ...(waSend.code ? { code: waSend.code } : {}),
    ...(waSend.missingPermissions ? { missingPermissions: waSend.missingPermissions } : {}),
    ...(waSend.reconnectUrl ? { reconnectUrl: waSend.reconnectUrl } : {}),
    whatsappUrl,
    finalMessage,
    paymentUrl,
  });
}

async function handleGetInboxWorkspace(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  const [workspace, channels] = await Promise.all([
    getTenantInboxWorkspace(user.id),
    buildPublicChannelsStatus(user.id),
  ]);
  return jsonResponse({ workspace, channels });
}

async function handleSaveThreadMeta(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON payload." }, 400);
  }

  const parsed = ThreadMetaSchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse({ error: parsed.error.issues[0]?.message || "Invalid thread data." }, 400);
  }

  const d = parsed.data;
  if (d.customerIdentityId) {
    const identity = await getTenantCustomerIdentityById(user.id, d.customerIdentityId);
    if (!identity) {
      return jsonResponse({ error: "Customer identity not found in your workspace." }, 404);
    }
    await bindConversationCustomerIdentity({
      userId: user.id,
      conversationId: d.conversationId,
      identity,
    });
  }
  const updated = await updateTenantThreadMeta(user.id, d.conversationId, {
    ...(d.internalNote !== undefined ? { internalNote: d.internalNote } : {}),
    ...(d.assignedToId !== undefined ? { assignedToId: d.assignedToId || undefined } : {}),
    ...(d.statusLabel !== undefined ? { statusLabel: d.statusLabel } : {}),
  });
  return jsonResponse({ threadMeta: updated });
}

async function handleSaveQuickReplies(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON payload." }, 400);
  }

  const parsed = QuickRepliesSaveSchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse({ error: "Invalid quick replies." }, 400);
  }

  const saved = await saveTenantQuickReplies(user.id, parsed.data.quickReplies);
  return jsonResponse({ quickReplies: saved });
}

async function handleSaveStaffTeam(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON payload." }, 400);
  }

  const parsed = StaffSaveSchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse({ error: "Invalid team list." }, 400);
  }

  const saved = await saveTenantStaff(user.id, parsed.data.staff);
  return jsonResponse({ staff: saved });
}

async function handleSuggestReply(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  const globalSettings = await getPlatformGlobalSettings();
  if (globalSettings.pauseAiAutoReplies) {
    return jsonResponse(
      { error: "AI reply suggestions are temporarily paused by platform operations." },
      503,
    );
  }

  if (!(await checkRateLimit(`suggest:${user.id}`, 15, 60_000))) {
    return jsonResponse({ error: "Too many AI draft requests. Wait a moment and try again." }, 429);
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON payload." }, 400);
  }

  const parsed = SuggestReplySchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse({ error: "Invalid suggestion request." }, 400);
  }

  const apiKey = process.env["GEMINI_API_KEY"];
  if (!apiKey) {
    return jsonResponse(
      {
        error:
          "GEMINI_API_KEY is not configured. Add GEMINI_API_KEY in Settings > Secrets to generate reply drafts with AI, or use your Saved Quick Replies below.",
      },
      503,
    );
  }

  const [storefront, profile, catalogWs, settingsWs] = await Promise.all([
    getStorefrontByUserId(user.id),
    lookupProfileByUserIdFromSupabasePostgres(user.id),
    getTenantCatalogWorkspace(user.id),
    getTenantSettingsWorkspace(user.id),
  ]);

  const bizName = storefront?.businessName || profile?.businessName || "Oja Shop";
  const catalogProducts = Object.values(catalogWs.products);
  const { catalogText, deliveryText } =
    catalogProducts.length > 0
      ? formatCatalogContextForAi(catalogProducts, settingsWs.businessProfile.deliveryAreas)
      : {
          catalogText:
            (storefront?.products ?? [])
              .filter((p) => p.visible)
              .slice(0, 16)
              .map((p) => `- ${p.name}: ${formatNaira(p.price)}`)
              .join("\n") || "General retail products",
          deliveryText:
            settingsWs.businessProfile.deliveryAreas
              .slice(0, 12)
              .map((d) => `- ${d.zone}: ${formatNaira(d.fee)} (${d.eta})`)
              .join("\n") || "No delivery fees configured yet.",
        };

  const convoText = parsed.data.recentMessages
    .slice(-8)
    .map((m) => `${m.sender === "customer" ? parsed.data.customerName : bizName}: ${m.body}`)
    .join("\n");

  try {
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { "User-Agent": "aistudio-build" } },
    });

    const response = await ai.models.generateContent({
      model: "gemini-4-hydrogen",
      contents: `Business: ${bizName}
Channel: ${parsed.data.channel}
Customer: ${parsed.data.customerName}
Active Order Context: ${parsed.data.orderSummary || "None yet"}

Catalog Items, Variants & Prices:
${catalogText}

Delivery Fees by Area:
${deliveryText}

Recent conversation:
${convoText || "(New customer conversation)"}

Write ONE warm, concise reply from ${bizName} using ONLY the exact item names, variant prices, stock status, and delivery area fees listed above. Wait for seller approval — do not invent prices, tracking numbers, or bank accounts not listed.`,
      config: {
        systemInstruction:
          "You draft concise, polite customer replies and accurate price quotes for Nigerian SME sellers on WhatsApp and Instagram. Use natural Nigerian English, Naira (₦) formatting for any amounts, quote exact Catalog prices and delivery fees when asked, and keep replies under 75 words.",
      },
    });

    const draftText = response.text?.trim();
    if (!draftText) {
      return jsonResponse({ error: "AI returned an empty draft. Please try again." }, 502);
    }

    const suggestion = {
      id: `sug_${crypto.randomUUID().slice(0, 10)}`,
      conversationId: parsed.data.conversationId,
      draft: draftText,
      createdAt: new Date().toISOString(),
      source: "ai" as const,
      status: "pending" as const,
    };

    await saveTenantSuggestedReply(user.id, parsed.data.conversationId, suggestion);
    return jsonResponse({ suggestion });
  } catch (err) {
    console.error("[inbox/suggest-reply]", err);
    return jsonResponse(
      {
        error:
          err instanceof Error
            ? `Could not draft reply: ${err.message}`
            : "Could not draft reply right now.",
      },
      502,
    );
  }
}

async function handleResolveSuggestedReply(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON payload." }, 400);
  }

  const parsed = ResolveSuggestReplySchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse({ error: "Invalid suggestion action." }, 400);
  }

  await saveTenantSuggestedReply(user.id, parsed.data.conversationId, null);
  return jsonResponse({ ok: true });
}

async function handleUploadInboxMedia(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  if (!(await checkRateLimit(`upload:${user.id}`, 20, 60_000))) {
    return jsonResponse({ error: "Upload limit reached. Please wait a moment." }, 429);
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON payload." }, 400);
  }

  const parsed = UploadMediaSchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse({ error: "Invalid media payload." }, 400);
  }

  const mime = normalizeMime(parsed.data.mimeType);
  const allowed = parsed.data.kind === "image" ? ALLOWED_IMAGE_MIMES : ALLOWED_AUDIO_MIMES;
  if (!allowed.has(mime)) {
    return jsonResponse({ error: `Unsupported ${parsed.data.kind} format (${mime}).` }, 400);
  }

  const base64Clean = parsed.data.base64Data.replace(/^data:[^;]+;base64,/, "");
  const bytes = Buffer.from(base64Clean, "base64");
  if (bytes.byteLength <= 0 || bytes.byteLength > MAX_MEDIA_BYTES) {
    return jsonResponse({ error: "Media file must be between 1 byte and 6 MB." }, 400);
  }

  const mediaId = `med_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
  await saveTenantInboxMedia({
    userId: user.id,
    mediaId,
    mimeType: mime,
    bytes,
  });

  const url = `/api/inbox/media/${mediaId}`;
  const token = serializeMediaToken({
    kind: parsed.data.kind,
    url,
    mimeType: mime,
    label: parsed.data.label || (parsed.data.kind === "image" ? "Photo" : "Voice note"),
  });

  return jsonResponse({ url, token, mimeType: mime });
}

async function handleGetInboxMedia(request: Request, mediaId: string): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  const found = await readTenantInboxMedia(user.id, mediaId);
  if (!found) {
    return jsonResponse({ error: "Media not found." }, 404);
  }

  return new Response(new Uint8Array(found.bytes), {
    status: 200,
    headers: {
      "content-type": found.meta.mimeType,
      "content-length": String(found.bytes.byteLength),
      "cache-control": "private, max-age=3600",
      "x-content-type-options": "nosniff",
    },
  });
}

let ephemeralOAuthSecret: string | null = null;

function getEphemeralOAuthSecret(): string {
  if (!ephemeralOAuthSecret) {
    ephemeralOAuthSecret = crypto.randomBytes(32).toString("hex");
  }
  return ephemeralOAuthSecret;
}

function getMetaOAuthSigningKey(): string {
  const ttCfg = getTikTokRuntimeConfig();
  return (
    process.env["SESSION_SECRET"]?.trim() ||
    process.env["DOCUMENT_SIGNING_SECRET"]?.trim() ||
    process.env["META_APP_SECRET"]?.trim() ||
    process.env["INSTAGRAM_APP_SECRET"]?.trim() ||
    ttCfg.businessAppSecret ||
    process.env["SUPABASE_SERVICE_ROLE_KEY"]?.trim() ||
    getEphemeralOAuthSecret()
  );
}

function getOAuthPkceAesKey(): Buffer {
  return crypto
    .createHash("sha256")
    .update(`${getMetaOAuthSigningKey()}:selliboo-oauth-pkce-v1`)
    .digest();
}

function encryptOAuthPkceVerifier(plainVerifier: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", getOAuthPkceAesKey(), iv);
  const encrypted = Buffer.concat([cipher.update(plainVerifier, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString("base64url")}.${tag.toString("base64url")}.${encrypted.toString("base64url")}`;
}

function decryptOAuthPkceVerifier(sealed: string): string | undefined {
  const parts = sealed.split(".");
  if (parts.length !== 3) return undefined;
  const [ivB64, tagB64, dataB64] = parts;
  if (!ivB64 || !tagB64 || !dataB64) return undefined;
  try {
    const decipher = crypto.createDecipheriv(
      "aes-256-gcm",
      getOAuthPkceAesKey(),
      Buffer.from(ivB64, "base64url"),
    );
    decipher.setAuthTag(Buffer.from(tagB64, "base64url"));
    const plain = Buffer.concat([
      decipher.update(Buffer.from(dataB64, "base64url")),
      decipher.final(),
    ]).toString("utf8");
    return plain.length >= 16 ? plain : undefined;
  } catch {
    return undefined;
  }
}

function isMetaPkceEnabled(): boolean {
  const raw = (process.env["META_DISABLE_PKCE"] || "").trim().toLowerCase();
  return raw !== "1" && raw !== "true" && raw !== "yes";
}

function isAllowedOAuthOrigin(rawOrigin: string): boolean {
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
      const allowedDomains = [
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
      return allowedDomains.some((d) => host === d || host.endsWith(`.${d}`));
    }
    if (parsed.protocol === "http:") {
      return host === "localhost" || host === "127.0.0.1";
    }
    return false;
  } catch {
    return false;
  }
}

function resolveOAuthBaseOrigin(request: Request, clientOrigin: string): string {
  if (clientOrigin && isAllowedOAuthOrigin(clientOrigin)) {
    return clientOrigin.replace(/\/$/, "");
  }
  const envAppUrl = process.env["APP_URL"]?.trim();
  if (envAppUrl) {
    return envAppUrl.replace(/\/$/, "");
  }
  const fwdHost = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim() || "";
  const fwdProto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() || "https";
  if (fwdHost && !fwdHost.startsWith("localhost") && !fwdHost.startsWith("127.0.0.1")) {
    const candidate = `${fwdProto}://${fwdHost}`;
    if (isAllowedOAuthOrigin(candidate)) return candidate;
  }
  return new URL(request.url).origin;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function generatePkcePair(): {
  codeVerifier: string;
  codeChallenge: string;
  codeChallengeMethod: "S256";
} {
  const codeVerifier = crypto.randomBytes(32).toString("base64url");
  const codeChallenge = crypto.createHash("sha256").update(codeVerifier).digest("base64url");
  return { codeVerifier, codeChallenge, codeChallengeMethod: "S256" };
}

/**
 * Atomically consumes the PostgreSQL-backed OAuth session bound to this state.
 * Missing, expired, mismatched or already-consumed sessions are rejected on
 * every server instance. A store outage fails closed.
 */
async function consumeOAuthStateNonce(
  state: { nonce?: string | undefined; userId: string; channel: string; exp: number },
  rawStateToken: string,
): Promise<{
  ok: boolean;
  reason?: "replay" | "expired" | "unavailable" | undefined;
  codeVerifier?: string | undefined;
}> {
  if (Date.now() > state.exp) return { ok: false, reason: "expired" };
  const nonce = (state.nonce || "").trim();
  if (!/^[0-9a-f]{32}$/.test(nonce)) return { ok: false, reason: "replay" };
  const encoded = rawStateToken.slice(0, Math.max(0, rawStateToken.indexOf(".")));
  let result: { encryptedPkceVerifier: string | null } | null;
  try {
    result = await getOAuthSessionStore().consume({
      nonce,
      userId: state.userId,
      channel: state.channel,
      stateDigest: digestOAuthState(encoded),
    });
  } catch (err) {
    console.error("[oauth] session consume failed", err instanceof Error ? err.message : err);
    return { ok: false, reason: "unavailable" };
  }
  if (!result) return { ok: false, reason: "replay" };
  const verifier = result.encryptedPkceVerifier
    ? decryptOAuthPkceVerifier(result.encryptedPkceVerifier)
    : undefined;
  if (result.encryptedPkceVerifier && !verifier) return { ok: false, reason: "replay" };
  return { ok: true, ...(verifier ? { codeVerifier: verifier } : {}) };
}

function oauthSessionUnavailableResponse(): Response {
  return jsonResponse(
    {
      configured: false,
      code: "oauth_session_store_unavailable",
      error: "Could not start a secure connection right now. Please try again shortly.",
    },
    503,
  );
}

async function signOAuthState(
  payload: {
    userId: string;
    channel: string;
    accountType?: TikTokAccountType;
    capabilities?: string[];
    confirmSwitch?: boolean;
    configId?: string;
    tokenType?: MetaLoginTokenType;
    explicitSelection?: boolean;
    returnOrigin: string;
    redirectUri: string;
    exp: number;
  },
  serverOptions?: { codeVerifier?: string | undefined },
): Promise<string> {
  const nonce = crypto.randomBytes(16).toString("hex");
  const wirePayload = { ...payload, nonce };
  const encoded = Buffer.from(JSON.stringify(wirePayload), "utf8").toString("base64url");
  const sig = crypto
    .createHmac("sha256", getMetaOAuthSigningKey())
    .update(encoded)
    .digest("base64url");
  await getOAuthSessionStore().create({
    nonce,
    userId: payload.userId,
    channel: payload.channel,
    stateDigest: digestOAuthState(encoded),
    encryptedPkceVerifier: serverOptions?.codeVerifier
      ? encryptOAuthPkceVerifier(serverOptions.codeVerifier)
      : null,
    expiresAt: payload.exp,
  });
  return `${encoded}.${sig}`;
}

function verifyOAuthState(token: string): {
  nonce?: string;
  userId: string;
  channel: string;
  accountType?: TikTokAccountType;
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
    return {
      ...(cleanNonce ? { nonce: cleanNonce } : {}),
      userId: parsed.userId,
      channel: parsed.channel || "all",
      ...(parsed.accountType ? { accountType: parsed.accountType } : {}),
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

export const META_REDIRECT_URI = "https://selliboo.com.ng/api/oauth/meta/callback";

function isLocalLoopbackOrigin(rawOrigin: string): boolean {
  try {
    const parsed = new URL(rawOrigin);
    const host = parsed.hostname.toLowerCase();
    return parsed.protocol === "http:" && (host === "localhost" || host === "127.0.0.1");
  } catch {
    return false;
  }
}

export function resolveMetaRedirectUri(returnOrigin: string = ""): string {
  const configured = process.env["META_REDIRECT_URI"]?.trim() || "";
  if (configured) {
    try {
      const parsed = new URL(configured);
      const cleanPath = parsed.pathname.replace(/\/+$/, "");
      if (isAllowedOAuthOrigin(parsed.origin) && cleanPath === "/api/oauth/meta/callback") {
        return `${parsed.origin}/api/oauth/meta/callback`;
      }
    } catch {
      // Fall back to canonical callback URI when META_REDIRECT_URI is malformed
    }
  }
  if (returnOrigin && isLocalLoopbackOrigin(returnOrigin)) {
    return `${returnOrigin.replace(/\/+$/, "")}/api/oauth/meta/callback`;
  }
  return META_REDIRECT_URI;
}

function isAllowedMetaCallbackUri(rawUri: string): boolean {
  try {
    const parsed = new URL(rawUri);
    const cleanPath = parsed.pathname.replace(/\/+$/, "");
    return isAllowedOAuthOrigin(parsed.origin) && cleanPath === "/api/oauth/meta/callback";
  } catch {
    return false;
  }
}

const DEFAULT_META_IDENTITY_SCOPES = "public_profile,email";
const DEFAULT_META_ADS_SCOPES =
  "ads_read,ads_management,pages_manage_ads,business_management,facebook_branded_content_ads_brand";
const DEFAULT_META_LEADS_SCOPES =
  "leads_retrieval,pages_show_list,pages_read_engagement,pages_read_user_content,pages_manage_engagement";
const DEFAULT_META_FULL_29_SCOPES =
  "public_profile,email,pages_show_list,pages_read_engagement,pages_messaging,pages_manage_posts,pages_read_user_content,pages_manage_engagement,pages_utility_messaging,pages_manage_ads,read_insights,leads_retrieval,instagram_basic,instagram_manage_messages,instagram_content_publish,instagram_manage_comments,instagram_manage_insights,instagram_manage_events,whatsapp_business_management,whatsapp_business_messaging,business_management,ads_read,ads_management,facebook_branded_content_ads_brand";

function parseRequestedCapabilitiesParam(raw: string | null): string[] | undefined {
  if (!raw) return undefined;
  const list = raw
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  return list.length > 0 ? Array.from(new Set(list)) : undefined;
}

export function resolveMetaOAuthScopes(
  channel: string = "all",
  requestedCapabilities?: readonly string[],
): string {
  if (channel === "identity") return DEFAULT_META_IDENTITY_SCOPES;
  if (channel === "ads") return DEFAULT_META_ADS_SCOPES;
  if (channel === "leads") return DEFAULT_META_LEADS_SCOPES;
  if (channel === "full_29") return DEFAULT_META_FULL_29_SCOPES;
  return resolveValidatedMetaEnvScopes(channel, requestedCapabilities).join(",");
}

export function resolveMetaLoginConfigId(channel: string = "all"): string {
  return resolveMetaLoginConfig(channel, { strict: false }).configId;
}

function sanitizeSafeMetaGraphNextUrl(rawNext: unknown): string | null {
  if (typeof rawNext !== "string" || !rawNext.trim()) return null;
  try {
    const parsed = new URL(rawNext.trim());
    if (parsed.protocol !== "https:") return null;
    if (parsed.hostname.toLowerCase() !== "graph.facebook.com") return null;
    if (parsed.username || parsed.password) return null;
    if (!parsed.pathname.startsWith("/")) return null;
    // Strip any embedded access_token query param so tokens stay strictly in Authorization header
    parsed.searchParams.delete("access_token");
    return parsed.toString();
  } catch {
    return null;
  }
}

export async function fetchAllMetaGraphPages<T>(
  initialUrl: string,
  accessToken: string,
  maxPages = 10,
): Promise<{
  ok: boolean;
  items: T[];
  pagesFetched: number;
  blockedNextUrl: boolean;
}> {
  const safeMax = Math.max(1, Math.min(25, maxPages));
  const items: T[] = [];
  let nextUrl: string | null = initialUrl;
  let pagesFetched = 0;
  let firstPageOk = false;
  let blockedNextUrl = false;
  const visited = new Set<string>();

  while (nextUrl && pagesFetched < safeMax) {
    if (visited.has(nextUrl)) break;
    visited.add(nextUrl);

    const res = await fetch(nextUrl, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (res.headers) {
      await recordMetaResponseRateHeaders(res.headers).catch(() => undefined);
    }
    if (!res.ok) {
      if (pagesFetched === 0) {
        return { ok: false, items: [], pagesFetched: 1, blockedNextUrl: false };
      }
      break;
    }
    if (pagesFetched === 0) firstPageOk = true;
    pagesFetched++;

    const json = (await res.json()) as {
      data?: T[];
      paging?: { next?: string };
    };
    if (Array.isArray(json.data)) {
      items.push(...json.data);
    }
    const rawNext = json.paging?.next;
    if (!rawNext) {
      nextUrl = null;
    } else {
      const safeNext = sanitizeSafeMetaGraphNextUrl(rawNext);
      if (!safeNext) {
        blockedNextUrl = true;
        nextUrl = null;
      } else {
        nextUrl = safeNext;
      }
    }
  }

  return { ok: firstPageOk, items, pagesFetched, blockedNextUrl };
}

async function buildMetaUnifiedOAuthResponse(opts: {
  userId: string;
  channel: string;
  returnOrigin: string;
  redirectUri: string;
  metaAppId: string;
  configId: string;
  tokenType?: MetaLoginTokenType | undefined;
  flowIntent?: string | undefined;
  usesEmbeddedSignup?: boolean | undefined;
  explicitSelection?: boolean | undefined;
  confirmSwitch?: boolean | undefined;
  switchAccount?: boolean | undefined;
  capabilities?: string[] | undefined;
}): Promise<Response> {
  const usePkce = isMetaPkceEnabled();
  const pkce = usePkce ? generatePkcePair() : null;
  let state: string;
  try {
  state = await signOAuthState(
    {
      userId: opts.userId,
      channel: opts.channel,
      configId: opts.configId,
      tokenType: opts.tokenType ?? "system_user_token",
      ...(opts.explicitSelection ? { explicitSelection: true } : {}),
      ...(opts.capabilities ? { capabilities: opts.capabilities } : {}),
      ...(opts.confirmSwitch ? { confirmSwitch: true } : {}),
      returnOrigin: opts.returnOrigin,
      redirectUri: opts.redirectUri,
      exp: Date.now() + 15 * 60_000,
    },
    pkce ? { codeVerifier: pkce.codeVerifier } : undefined,
  );
  } catch (err) {
    if (err instanceof OAuthSessionStoreUnavailableError) return oauthSessionUnavailableResponse();
    throw err;
  }
  const params = new URLSearchParams({
    client_id: opts.metaAppId,
    config_id: opts.configId,
    override_default_response_type: "true",
    response_type: "code",
    redirect_uri: opts.redirectUri,
    ...(pkce
      ? {
          code_challenge: pkce.codeChallenge,
          code_challenge_method: pkce.codeChallengeMethod,
        }
      : {}),
    state,
    ...(opts.switchAccount ? { prompt: "login" } : {}),
  });
  return jsonResponse({
    configured: true,
    mode: "unified_login",
    configId: opts.configId,
    tokenType: opts.tokenType ?? "system_user_token",
    ...(opts.flowIntent ? { flowIntent: opts.flowIntent } : {}),
    usesEmbeddedSignup: Boolean(opts.usesEmbeddedSignup),
    ...(pkce ? { pkceMethod: pkce.codeChallengeMethod } : {}),
    callbackUrl: opts.redirectUri,
    url: `https://www.facebook.com/dialog/oauth?${params.toString()}`,
  });
}

async function handleMetaOAuthStart(request: Request): Promise<Response> {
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

  // Login for Business (config_id) pulls permissions from the Meta Dashboard configuration
  // and does not emit scope=, so keep config_id active unless explicitly re-requesting declined scopes.
  if (configDesc.configId && !rerequest) {
    return await buildMetaUnifiedOAuthResponse({
      userId: user.id,
      channel,
      returnOrigin,
      redirectUri,
      metaAppId,
      configId: configDesc.configId,
      tokenType: configDesc.tokenType,
      flowIntent: configDesc.flowIntent,
      usesEmbeddedSignup: configDesc.usesEmbeddedSignup,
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

function oauthPopupHtml(opts: {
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
  const safeOrigin =
    opts.targetOrigin && isAllowedOAuthOrigin(opts.targetOrigin)
      ? opts.targetOrigin.replace(/\/$/, "")
      : new URL(TIKTOK_REDIRECT_URI).origin;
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

async function handleMetaOAuthCallback(request: Request): Promise<Response> {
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

    // Resolve Meta user ID & granted/declined permissions
    let metaUserId = "";
    let fbName = "";
    let fbEmail = "";
    try {
      const meRes = await fetch("https://graph.facebook.com/v21.0/me?fields=id,name,email", {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      await recordMetaResponseRateHeaders(meRes.headers);
      if (meRes.ok) {
        const meJson = (await meRes.json()) as { id?: string; name?: string; email?: string };
        metaUserId = (meJson.id || "").trim();
        fbName = (meJson.name || "").trim();
        fbEmail = (meJson.email || "").trim();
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
        email: fbEmail || undefined,
        emailDeclined: !fbEmail || declinedScopesList.includes("email"),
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
        message: fbEmail
          ? `Linked Facebook account (${fbName || fbEmail}) to your Selliboo workspace.`
          : `Linked Facebook account (${fbName || metaUserId}) without email permission — you can enter or confirm your workspace email anytime.`,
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

    let pages: MetaPageNode[] = [];
    if (shouldCheckPages) {
      const primaryPages = await fetchAllMetaGraphPages<MetaPageNode>(
        "https://graph.facebook.com/v21.0/me/accounts?fields=id,name,access_token,tasks,instagram_business_account{id,username},connected_instagram_account{id,username}&limit=50",
        accessToken,
        10,
      );
      if (primaryPages.ok) {
        pages = primaryPages.items;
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

      // Fallback for Business Portfolio / SUAT tokens where Pages live under /me/assigned_pages
      if (pages.length === 0) {
        try {
          const assignedPages = await fetchAllMetaGraphPages<MetaPageNode>(
            "https://graph.facebook.com/v21.0/me/assigned_pages?fields=id,name,access_token,tasks,instagram_business_account{id,username},connected_instagram_account{id,username}&limit=50",
            accessToken,
            5,
          );
          if (assignedPages.ok && assignedPages.items.length > 0) {
            pages = assignedPages.items;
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
          if (fbSubRes && !fbSubRes.ok && fbSubRes.record?.lastProviderResponse?.httpStatus) {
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
          const igSubRes = await ensureMetaAssetWebhookSubscription({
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
          if (igSubRes && !igSubRes.ok && igSubRes.record?.lastProviderResponse?.httpStatus) {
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
              ? "Meta sign-in completed, but no Instagram Professional account was returned. Make sure your Instagram account is switched to Business/Creator, linked to your Facebook Page, and ticked in Meta's permission screen."
              : verifiedState.channel === "whatsapp"
                ? "Meta sign-in completed, but no WhatsApp Business phone number was found on your authorized WABA. Use WhatsApp Embedded Signup to verify a real phone number, or paste your Cloud API Phone Number ID and token."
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

export const INSTAGRAM_REDIRECT_URI = "https://selliboo.com.ng/api/oauth/instagram/callback";
const DEFAULT_INSTAGRAM_LOGIN_SCOPES =
  "instagram_business_basic,instagram_business_manage_messages,instagram_business_manage_comments,instagram_business_content_publish";

export function resolveInstagramRedirectUri(returnOrigin: string = ""): string {
  const configured = process.env["INSTAGRAM_REDIRECT_URI"]?.trim() || "";
  if (configured) {
    try {
      const parsed = new URL(configured);
      const cleanPath = parsed.pathname.replace(/\/+$/, "");
      if (isAllowedOAuthOrigin(parsed.origin) && cleanPath === "/api/oauth/instagram/callback") {
        return `${parsed.origin}/api/oauth/instagram/callback`;
      }
    } catch {
      // Fall back to canonical callback URI
    }
  }
  if (returnOrigin && isLocalLoopbackOrigin(returnOrigin)) {
    return `${returnOrigin.replace(/\/+$/, "")}/api/oauth/instagram/callback`;
  }
  return INSTAGRAM_REDIRECT_URI;
}

function isAllowedInstagramCallbackUri(rawUri: string): boolean {
  try {
    const parsed = new URL(rawUri);
    const cleanPath = parsed.pathname.replace(/\/+$/, "");
    return isAllowedOAuthOrigin(parsed.origin) && cleanPath === "/api/oauth/instagram/callback";
  } catch {
    return false;
  }
}

export function resolveInstagramOAuthScopes(requestedCapabilities?: readonly string[]): string {
  return resolveValidatedInstagramEnvScopes(requestedCapabilities).join(",");
}

async function handleInstagramOAuthStart(request: Request): Promise<Response> {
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

async function handleInstagramOAuthCallback(request: Request): Promise<Response> {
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

function decodeBase64UrlToBuffer(input: string): Buffer {
  const normalized = input.replace(/-/g, "+").replace(/_/g, "/");
  const padLen = (4 - (normalized.length % 4)) % 4;
  return Buffer.from(`${normalized}${"=".repeat(padLen)}`, "base64");
}

function parseAndVerifyMetaSignedRequest(
  signedRequest: string,
  appSecret: string,
): { user_id?: string; issued_at?: number; algorithm?: string } | null {
  const parts = signedRequest.trim().split(".");
  if (parts.length !== 2) return null;
  const [encodedSig, encodedPayload] = parts;
  if (!encodedSig || !encodedPayload) return null;

  let sigBytes: Buffer;
  let payloadObj: { user_id?: unknown; issued_at?: unknown; algorithm?: unknown };
  try {
    sigBytes = decodeBase64UrlToBuffer(encodedSig);
    payloadObj = JSON.parse(decodeBase64UrlToBuffer(encodedPayload).toString("utf8")) as {
      user_id?: unknown;
      issued_at?: unknown;
      algorithm?: unknown;
    };
  } catch {
    return null;
  }

  if (
    typeof payloadObj.algorithm !== "string" ||
    payloadObj.algorithm.toUpperCase() !== "HMAC-SHA256"
  ) {
    return null;
  }

  const expectedSig = crypto.createHmac("sha256", appSecret).update(encodedPayload).digest();
  if (sigBytes.length !== expectedSig.length || !crypto.timingSafeEqual(sigBytes, expectedSig)) {
    return null;
  }

  return {
    ...(typeof payloadObj.user_id === "string" ? { user_id: payloadObj.user_id } : {}),
    ...(typeof payloadObj.issued_at === "number" ? { issued_at: payloadObj.issued_at } : {}),
    algorithm: payloadObj.algorithm,
  };
}

async function extractMetaSignedRequest(request: Request): Promise<string> {
  const contentType = (request.headers.get("content-type") || "").toLowerCase();
  const rawBody = await request.text();
  if (contentType.includes("application/json")) {
    try {
      const json = JSON.parse(rawBody) as { signed_request?: unknown };
      if (typeof json.signed_request === "string") return json.signed_request.trim();
    } catch {
      return "";
    }
  }
  const params = new URLSearchParams(rawBody);
  const fromForm = params.get("signed_request");
  if (fromForm) return fromForm.trim();
  const url = new URL(request.url);
  return (url.searchParams.get("signed_request") || "").trim();
}

async function handleMetaDeauthorizeCallback(request: Request): Promise<Response> {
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

async function handleInstagramDeauthorizeCallback(request: Request): Promise<Response> {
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

async function handleMetaDataDeletionCallback(request: Request): Promise<Response> {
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

async function runTenantChannelsHealthCheck(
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
      const verifyRes = await verifyRemoteWhatsAppCredentialSet({
        accessToken: token,
        phoneNumberId: phoneId,
        expectedWabaId: savedWabaId || undefined,
        requireResolvedWabaId: true,
        apiVersion: META_GRAPH_API_VERSION,
      });
      if (verifyRes.ok) {
        if (verifyRes.displayPhone) {
          waResolvedDisplayPhone = verifyRes.displayPhone;
        }
        const effectiveWabaId = savedWabaId || verifyRes.wabaId;
        if (!savedWabaId && effectiveWabaId) {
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
          }).catch(() => null);
          if (waSub?.ok) {
            waWebhookSuffix = " · WABA webhooks active";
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

  let igHealth: ChannelHealthStatus | undefined;
  let igSnapshotUpdate: MetaChannelCapabilitySnapshot | undefined;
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
        const subRes = await ensureMetaAssetWebhookSubscription({
          userId,
          asset: {
            assetId: accId,
            assetType: "instagram_account",
            provider: isDirect ? "instagram_direct" : "instagram_via_meta",
            grantedScopes:
              cur.instagram.grantedScopes ??
              cur.instagram.capabilitiesSnapshot?.grantedScopes ??
              [],
            appId: cur.instagram.appId,
            apiVersion: META_GRAPH_API_VERSION,
          },
          token,
        }).catch(() => null);
        if (subRes?.ok) {
          webhookSuffix = " · Live webhooks active";
        } else if (subRes && subRes.record?.lastProviderResponse?.httpStatus) {
          igSubDegraded = true;
          webhookSuffix = ` · Webhook repair needed (${subRes.error || "failed"})`;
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
    } else {
      igHealth = {
        status: "warning",
        detail: "Handle linked · Connect Meta to auto-sync Instagram DMs",
        checkedAt: now,
      };
    }
  }

  let fbHealth: ChannelHealthStatus | undefined;
  let fbSnapshotUpdate: MetaChannelCapabilitySnapshot | undefined;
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
        const isTokenDead =
          introspected.tokenStatus === "revoked" ||
          introspected.tokenStatus === "expired" ||
          introspected.tokenStatus === "invalid";
        if (r.ok && !isTokenDead) {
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
            fbWebhookSuffix = " · Page webhooks active";
          } else if (subRes && subRes.record?.lastProviderResponse?.httpStatus) {
            fbSubDegraded = true;
            fbWebhookSuffix = ` · Webhook repair needed (${subRes.error || "failed"})`;
          }
          fbSnapshotUpdate = evaluateMetaChannelCapabilitySnapshot({
            channel: "facebook",
            provider: "meta",
            assetId: pageId,
            assetName: j.name || cur.facebook.pageName || pageId,
            tokenStatus: introspected.introspectionSucceeded ? "valid" : "unverified",
            tokenExpiresAt: introspected.tokenExpiresAt ?? prevSnap?.tokenExpiresAt,
            dataAccessExpiresAt: introspected.dataAccessExpiresAt ?? prevSnap?.dataAccessExpiresAt,
            grantedScopes: introspected.grantedScopes,
            declinedScopes: introspected.declinedScopes,
            assetTasks: effectiveTasks,
            optedInCapabilities: prevSnap?.optedInCapabilities as MetaCapabilityId[] | undefined,
            checkedAt: now,
          });
          fbHealth = {
            status: fbSubDegraded ? "warning" : "healthy",
            detail: `Messenger API verified (${j.name || cur.facebook.pageName || pageId})${fbWebhookSuffix}`,
            checkedAt: now,
          };
        } else {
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
        fbHealth = { status: "error", detail: "Could not reach Meta Graph API", checkedAt: now };
      }
    } else {
      fbHealth = {
        status: "warning",
        detail: "Page linked · Connect Meta to auto-sync Messenger",
        checkedAt: now,
      };
    }
  }

  const businessTt = getTenantBusinessTikTok(cur);
  let updatedBusinessTikTok = checkPlatform("tiktok") ? businessTt : undefined;
  if (checkPlatform("tiktok") && businessTt?.connected) {
    const bizCheck = await checkTikTokChannelHealth(businessTt);
    updatedBusinessTikTok = bizCheck.updatedChannel;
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
      ...(prev.instagram && (igHealth || igSnapshotUpdate)
        ? {
            instagram: {
              ...prev.instagram,
              ...(igHealth ? { lastHealthCheck: igHealth } : {}),
              ...(igSnapshotUpdate ? { capabilitiesSnapshot: igSnapshotUpdate } : {}),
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

async function handleCheckChannelsHealth(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  if (!(await checkRateLimit(`health:${user.id}`, 12, 60_000))) {
    return jsonResponse({ error: "Please wait a moment before running health checks again." }, 429);
  }

  const { channels } = await runTenantChannelsHealthCheck(user.id);
  return jsonResponse({ channels });
}

const PLAN_CATALOG: Record<
  UnifiedPlanId,
  { name: string; priceNgn: number; credits: number; adDays: number }
> = Object.fromEntries(
  UNIFIED_PLAN_SPECS.map((p) => [
    p.id,
    { name: p.name, priceNgn: p.price, credits: p.monthlyCredits, adDays: p.adDays },
  ]),
) as Record<UnifiedPlanId, { name: string; priceNgn: number; credits: number; adDays: number }>;

const TOPUP_CATALOG = UNIFIED_TOPUP_PACKS;

const SettingsSectionUpdateSchema = z.discriminatedUnion("section", [
  z.object({ section: z.literal("businessProfile"), data: BusinessProfileSettingsSchema }),
  z.object({ section: z.literal("payments"), data: PaymentsSetupSchema }),
  z.object({ section: z.literal("templates"), data: z.array(WhatsAppTemplateItemSchema).max(40) }),
  z.object({ section: z.literal("notifications"), data: NotificationPreferencesSchema }),
  z.object({ section: z.literal("region"), data: RegionPreferencesSchema }),
  z.object({ section: z.literal("privacy"), data: PrivacyGovernanceSchema }),
  z.object({
    section: z.literal("billingPrefs"),
    data: z.object({ autoTopUp: z.boolean() }),
  }),
]);

const BillingCheckoutSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("plan"),
    planId: UnifiedPlanIdSchema,
    promoCode: z.string().max(40).optional(),
  }),
  z.object({
    kind: z.literal("topup"),
    packId: z.enum(["pack_500", "pack_2000", "pack_5000"]),
    promoCode: z.string().max(40).optional(),
  }),
]);

async function handleGetSettingsWorkspace(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  const [settings, channels] = await Promise.all([
    getTenantSettingsWorkspace(user.id),
    buildPublicChannelsStatus(user.id),
  ]);

  const userAgent = request.headers.get("user-agent") || "Browser session";
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "";

  return jsonResponse({
    settings,
    channels,
    envStatus: {
      paystackConfigured: Boolean(process.env["PAYSTACK_SECRET_KEY"]?.trim()),
      geminiConfigured: Boolean(process.env["GEMINI_API_KEY"]?.trim()),
      metaOAuthConfigured: isMetaOAuthConfigured(),
      storagePersistent: isPersistentStorageConfigured(),
    },
    sessionContext: {
      email: user.email || "",
      userAgent,
      ipHint: forwarded,
      serverTime: new Date().toISOString(),
    },
  });
}

async function handleUpdateSettingsSection(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON payload." }, 400);
  }

  const parsed = SettingsSectionUpdateSchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse(
      { error: parsed.error.issues[0]?.message || "Invalid settings values." },
      400,
    );
  }

  const payload = parsed.data;
  const updated = await updateTenantSettingsWorkspace(user.id, (cur) => {
    if (payload.section === "businessProfile") {
      return { ...cur, businessProfile: payload.data };
    }
    if (payload.section === "payments") {
      return {
        ...cur,
        payments: {
          ...cur.payments,
          checkoutCurrency:
            cur.payments.verificationStatus === "verified"
              ? cur.payments.checkoutCurrency
              : payload.data.checkoutCurrency,
          autoSendReceipt: payload.data.autoSendReceipt,
          payoutSchedule: payload.data.payoutSchedule,
        },
      };
    }
    if (payload.section === "templates") {
      return { ...cur, templates: payload.data };
    }
    if (payload.section === "notifications") {
      return { ...cur, notifications: payload.data };
    }
    if (payload.section === "region") {
      return { ...cur, region: payload.data };
    }
    if (payload.section === "privacy") {
      return { ...cur, privacy: payload.data };
    }
    return {
      ...cur,
      billing: {
        ...cur.billing,
        autoTopUp: payload.data.autoTopUp,
      },
    };
  });

  return jsonResponse({ settings: updated });
}

async function handleSyncTemplates(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  const curCh = await getTenantChannels(user.id);
  const currentSettings = await getTenantSettingsWorkspace(user.id);
  const credRes = await resolveAuthorizedMerchantWhatsAppCredentials(user.id, {
    channels: curCh,
    requireMessagingCapability: false,
  });

  if (!credRes.ok) {
    if (credRes.blocked) {
      return jsonResponse(
        {
          templates: currentSettings.templates,
          syncedFromMeta: false,
          code: credRes.code,
          error: credRes.error,
          message: credRes.error,
        },
        403,
      );
    }
    return jsonResponse({
      templates: currentSettings.templates,
      syncedFromMeta: false,
      code: credRes.code,
      message: credRes.error,
    });
  }

  const {
    accessToken: token,
    phoneNumberId: phoneId,
    wabaId: expectedWabaId,
  } = credRes.credentials;

  try {
    const phoneMetaRes = await fetch(
      `https://graph.facebook.com/${META_GRAPH_API_VERSION}/${encodeURIComponent(phoneId)}?fields=whatsapp_business_account`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    const phoneMetaJson = (await phoneMetaRes.json()) as {
      whatsapp_business_account?: { id?: string };
      error?: { message?: string };
    };
    if (!phoneMetaRes.ok || phoneMetaJson.error) {
      return jsonResponse({
        templates: currentSettings.templates,
        syncedFromMeta: false,
        message: redactSensitiveDiagnosticText(
          phoneMetaJson.error?.message ||
            "Meta rejected your WhatsApp credentials during template sync.",
        ),
      });
    }
    const remoteWabaId = phoneMetaJson.whatsapp_business_account?.id?.trim() ?? "";
    if (remoteWabaId && remoteWabaId !== expectedWabaId) {
      return jsonResponse(
        {
          templates: currentSettings.templates,
          syncedFromMeta: false,
          code: "wa_credential_set_mismatch",
          error: `Phone Number ID ${phoneId} belongs to WABA ${remoteWabaId}, not ${expectedWabaId}. Reconnect WhatsApp in Settings → Channels.`,
          message: `Phone Number ID ${phoneId} belongs to WABA ${remoteWabaId}, not ${expectedWabaId}. Reconnect WhatsApp in Settings → Channels.`,
        },
        403,
      );
    }
    const wabaId = remoteWabaId || expectedWabaId;

    const tplRes = await fetch(
      `https://graph.facebook.com/${META_GRAPH_API_VERSION}/${encodeURIComponent(wabaId)}/message_templates?limit=25`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    if (!tplRes.ok) {
      return jsonResponse({
        templates: currentSettings.templates,
        syncedFromMeta: false,
        message: "Meta template API returned an authorization notice; kept local templates.",
      });
    }

    const tplJson = (await tplRes.json()) as {
      data?: Array<{
        id?: string;
        name?: string;
        category?: string;
        language?: string;
        status?: string;
        components?: Array<{ type?: string; text?: string }>;
      }>;
    };

    const metaList = (tplJson.data ?? []).map((item) => {
      const bodyText =
        item.components?.find((c) => c.type === "BODY")?.text ||
        item.components
          ?.map((c) => c.text)
          .filter(Boolean)
          .join("\n") ||
        "Template body";
      const rawStatus = (item.status || "").toUpperCase();
      const mappedStatus: "approved" | "pending" | "rejected" | "link_mode" =
        rawStatus === "APPROVED" ? "approved" : rawStatus === "REJECTED" ? "rejected" : "pending";
      const cat: "UTILITY" | "MARKETING" | "AUTHENTICATION" =
        item.category === "MARKETING"
          ? "MARKETING"
          : item.category === "AUTHENTICATION"
            ? "AUTHENTICATION"
            : "UTILITY";

      return {
        id: item.id || `meta_${item.name || crypto.randomUUID()}`,
        name: item.name || "whatsapp_template",
        category: cat,
        language: item.language || "en",
        status: mappedStatus,
        body: bodyText.slice(0, 1024),
        updatedAt: new Date().toISOString(),
      };
    });

    if (metaList.length > 0) {
      const updated = await updateTenantSettingsWorkspace(user.id, (cur) => ({
        ...cur,
        templates: metaList,
      }));
      return jsonResponse({
        templates: updated.templates,
        syncedFromMeta: true,
        message: `Synced ${metaList.length} templates from Meta WhatsApp Manager.`,
      });
    }

    return jsonResponse({
      templates: currentSettings.templates,
      syncedFromMeta: false,
      message: "No templates returned by Meta yet; kept your Oja templates.",
    });
  } catch {
    return jsonResponse({
      templates: currentSettings.templates,
      syncedFromMeta: false,
      message: "Could not reach Meta template API right now.",
    });
  }
}

async function handleBillingCheckout(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  const globalSettings = await getPlatformGlobalSettings();
  if (globalSettings.pausePaystackCheckouts) {
    return jsonResponse(
      { error: "Platform billing checkouts are temporarily paused for maintenance." },
      503,
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON payload." }, 400);
  }

  const parsed = BillingCheckoutSchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse(
      { error: parsed.error.issues[0]?.message || "Invalid billing request." },
      400,
    );
  }

  const input = parsed.data;
  const now = new Date().toISOString();
  const plansCfg = await getPlatformPlansConfig();
  const dynamicPlanMap = new Map(plansCfg.plans.map((p) => [p.id, p]));
  const dynamicPackMap = new Map(plansCfg.topupPacks.map((p) => [p.id, p]));

  if (input.kind === "plan" && input.planId === "free") {
    const freeSpec = dynamicPlanMap.get("free") ?? getUnifiedPlanSpec("free");
    const updated = await updateTenantSettingsWorkspace(user.id, (cur) => ({
      ...cur,
      billing: {
        ...cur.billing,
        planId: "free",
        monthlyIncludedCredits: freeSpec.monthlyCredits,
      },
    }));
    await setWorkspaceControlLocal(user.id, { plan: "free" });
    const admin = getSupabaseAdminClient();
    if (admin) {
      await admin.from("workspace_controls").upsert({ user_id: user.id, plan: "free" });
    }
    return jsonResponse({ requiresPayment: false, billing: updated.billing });
  }

  const selectedPlanSpec =
    input.kind === "plan"
      ? (dynamicPlanMap.get(input.planId) ?? getUnifiedPlanSpec(input.planId))
      : null;
  const selectedPackSpec =
    input.kind === "topup"
      ? (dynamicPackMap.get(input.packId) ?? { id: input.packId, ...TOPUP_CATALOG[input.packId] })
      : null;

  let amountNgn = input.kind === "plan" ? selectedPlanSpec!.price : selectedPackSpec!.priceNgn;
  let description =
    input.kind === "plan"
      ? `selliboo ${selectedPlanSpec!.name} plan (Monthly)`
      : `selliboo Top-up · ${selectedPackSpec!.label}`;
  const creditsAdded =
    input.kind === "plan" ? selectedPlanSpec!.monthlyCredits : selectedPackSpec!.credits;

  // Apply active platform subscription promo code if supplied
  const promoCodeInput = input.promoCode?.trim().toUpperCase();
  if (promoCodeInput) {
    const matchedPromo = plansCfg.promos.find(
      (p) =>
        p.active &&
        p.code.toUpperCase() === promoCodeInput &&
        (!p.expiresAt || new Date(p.expiresAt).getTime() >= Date.now()) &&
        (p.maxUses === null || p.usedCount < p.maxUses),
    );
    if (!matchedPromo) {
      return jsonResponse({ error: "Promo code is invalid or expired." }, 400);
    }
    const discountAmt = Math.round(amountNgn * (matchedPromo.discountPercent / 100));
    amountNgn = Math.max(0, amountNgn - discountAmt);
    description = `${description} · Promo ${matchedPromo.code} (-${matchedPromo.discountPercent}%)`;
    await savePlatformPlansConfig({
      promos: plansCfg.promos.map((p) =>
        p.id === matchedPromo.id ? { ...p, usedCount: p.usedCount + 1 } : p,
      ),
      updatedBy: `promo:${user.id}`,
    });
  }

  // If 100% promo reduces amount to ₦0, activate directly without Paystack charge
  if (amountNgn <= 0) {
    const updated = await updateTenantSettingsWorkspace(user.id, (cur) => {
      const nextPlan = input.kind === "plan" ? input.planId : normalizePlanId(cur.billing.planId);
      const spec = dynamicPlanMap.get(nextPlan) ?? getUnifiedPlanSpec(nextPlan);
      return {
        ...cur,
        billing: {
          ...cur.billing,
          planId: nextPlan,
          monthlyIncludedCredits: spec.monthlyCredits,
          messageCredits: cur.billing.messageCredits + creditsAdded,
          invoices: [
            {
              id: `inv_${crypto.randomUUID()}`,
              date: now,
              description,
              amount: 0,
              status: "paid" as const,
              reference: `OJA-PRM-${crypto.randomBytes(3).toString("hex").toUpperCase()}`,
              kind: input.kind,
              ...(input.kind === "plan" ? { planId: input.planId } : {}),
              creditsAdded,
            },
            ...cur.billing.invoices,
          ].slice(0, 50),
        },
      };
    });
    if (input.kind === "plan") {
      await setWorkspaceControlLocal(user.id, { plan: input.planId });
      const admin = getSupabaseAdminClient();
      if (admin) {
        await admin.from("workspace_controls").upsert({ user_id: user.id, plan: input.planId });
      }
    }
    return jsonResponse({ requiresPayment: false, billing: updated.billing });
  }

  const paystackKey = process.env["PAYSTACK_SECRET_KEY"]?.trim();
  if (!paystackKey) {
    return jsonResponse(
      { error: "Paystack billing is not configured yet (PAYSTACK_SECRET_KEY missing)." },
      503,
    );
  }

  const reference = `OJA-BIL-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
  const reqUrl = new URL(request.url);
  const callbackUrl = `${reqUrl.origin}/settings?tab=billing&reference=${encodeURIComponent(reference)}`;

  try {
    const psRes = await fetch("https://api.paystack.co/transaction/initialize", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${paystackKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        email: user.email || `${user.id.slice(0, 8)}@oja-merchant.local`,
        amount: amountNgn * 100,
        currency: "NGN",
        reference,
        callback_url: callbackUrl,
      }),
    });
    const psJson = (await psRes.json()) as {
      status?: boolean;
      message?: string;
      data?: { authorization_url?: string };
    };
    if (!psRes.ok || !psJson.status || !psJson.data?.authorization_url) {
      return jsonResponse({ error: psJson.message || "Could not start Paystack checkout." }, 502);
    }

    const invoice: BillingInvoice = {
      id: `inv_${crypto.randomUUID()}`,
      date: now,
      description,
      amount: amountNgn,
      status: "pending",
      reference,
      kind: input.kind,
      ...(input.kind === "plan" ? { planId: input.planId } : {}),
      creditsAdded,
    };

    const updated = await updateTenantSettingsWorkspace(user.id, (cur) => ({
      ...cur,
      billing: {
        ...cur.billing,
        invoices: [invoice, ...cur.billing.invoices].slice(0, 50),
      },
    }));

    return jsonResponse({
      requiresPayment: true,
      paymentUrl: psJson.data.authorization_url,
      reference,
      billing: updated.billing,
    });
  } catch {
    return jsonResponse({ error: "Could not reach Paystack right now." }, 502);
  }
}

async function handleBillingVerify(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON payload." }, 400);
  }
  const ref =
    rawBody &&
    typeof rawBody === "object" &&
    typeof (rawBody as { reference?: unknown }).reference === "string"
      ? (rawBody as { reference: string }).reference.trim()
      : "";
  if (!ref) return jsonResponse({ error: "Missing payment reference." }, 400);

  const curSettings = await getTenantSettingsWorkspace(user.id);
  const inv = curSettings.billing.invoices.find((i) => i.reference === ref);
  if (!inv) return jsonResponse({ error: "Invoice reference not found." }, 404);
  if (inv.status === "paid") {
    return jsonResponse({ status: "paid", billing: curSettings.billing });
  }

  const paystackKey = process.env["PAYSTACK_SECRET_KEY"]?.trim();
  if (!paystackKey) return jsonResponse({ error: "PAYSTACK_SECRET_KEY not configured." }, 503);

  try {
    const res = await fetch(
      `https://api.paystack.co/transaction/verify/${encodeURIComponent(ref)}`,
      { headers: { Authorization: `Bearer ${paystackKey}` } },
    );
    const json = (await res.json()) as {
      status?: boolean;
      data?: { status?: string; amount?: number };
    };
    if (
      !res.ok ||
      !json.status ||
      json.data?.status !== "success" ||
      (json.data.amount ?? 0) < inv.amount * 100
    ) {
      return jsonResponse({ status: json.data?.status || "pending", billing: curSettings.billing });
    }

    const dynSpec = await getDynamicPlanSpec(
      normalizePlanId((inv.planId ?? curSettings.billing.planId) as string),
    ).catch(() =>
      getUnifiedPlanSpec(normalizePlanId((inv.planId ?? curSettings.billing.planId) as string)),
    );

    const updated = await updateTenantSettingsWorkspace(user.id, (cur) => {
      const target = cur.billing.invoices.find((x) => x.reference === ref);
      if (!target || target.status === "paid") return cur;
      const nextInvoices = cur.billing.invoices.map((x) =>
        x.reference === ref ? { ...x, status: "paid" as const } : x,
      );
      const nextPlan = normalizePlanId((target.planId ?? cur.billing.planId) as string);
      const added = target.creditsAdded ?? 0;
      return {
        ...cur,
        billing: {
          ...cur.billing,
          planId: nextPlan,
          monthlyIncludedCredits: dynSpec.monthlyCredits,
          messageCredits: cur.billing.messageCredits + added,
          invoices: nextInvoices,
        },
      };
    });

    const syncedPlan = normalizePlanId(updated.billing.planId);
    await setWorkspaceControlLocal(user.id, { plan: syncedPlan });
    const admin = getSupabaseAdminClient();
    if (admin) {
      await admin.from("workspace_controls").upsert({ user_id: user.id, plan: syncedPlan });
    }

    return jsonResponse({ status: "paid", billing: updated.billing });
  } catch {
    return jsonResponse({ error: "Could not verify billing payment." }, 502);
  }
}

async function handleExportAccountData(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  if (!(await checkRateLimit(`export:${user.id}`, 5, 60_000))) {
    return jsonResponse({ error: "Too many export requests. Please wait a minute." }, 429);
  }

  const storeExport = await getTenantFullExportData(user.id);
  const cfg = getSupabaseAdminConfig();
  let supabaseTables: Record<string, unknown> = {};

  if (cfg) {
    try {
      const admin = createClient<Database>(cfg.url, cfg.serviceKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const [
        profileRes,
        productsRes,
        customersRes,
        ordersRes,
        convosRes,
        msgsRes,
        followUpsRes,
        socialConnsRes,
      ] = await Promise.all([
        admin.from("profiles").select("*").eq("id", user.id).maybeSingle(),
        admin.from("products").select("*").eq("user_id", user.id),
        admin.from("customers").select("*").eq("user_id", user.id),
        admin.from("orders").select("*").eq("user_id", user.id),
        admin.from("conversations").select("*").eq("user_id", user.id),
        admin.from("messages").select("*").eq("user_id", user.id),
        admin.from("follow_ups").select("*").eq("user_id", user.id),
        admin
          .from("social_connections")
          .select(
            "id,platform,account_id,account_name,status,token_expires_at,created_at,updated_at",
          )
          .eq("user_id", user.id),
      ]);
      supabaseTables = {
        profile: profileRes.data ?? null,
        products: productsRes.data ?? [],
        customers: customersRes.data ?? [],
        orders: ordersRes.data ?? [],
        conversations: convosRes.data ?? [],
        messages: msgsRes.data ?? [],
        follow_ups: followUpsRes.data ?? [],
        social_connections: socialConnsRes.data ?? [],
      };
    } catch {
      supabaseTables = {};
    }
  }

  const payload = {
    exportedAt: new Date().toISOString(),
    account: { id: user.id, email: user.email || "" },
    ...supabaseTables,
    workspace: storeExport,
  };

  return new Response(JSON.stringify(payload, null, 2), {
    status: 200,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "content-disposition": `attachment; filename="selliboo-business-export-${new Date().toISOString().slice(0, 10)}.json"`,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

async function revokeExternalChannelTokensBestEffort(userId: string): Promise<void> {
  const channels = await getTenantChannels(userId).catch(() => null);
  if (!channels) return;

  const metaTokens = new Set<string>();
  if (
    channels.facebook?.connected &&
    channels.facebook.connectionMode === "oauth" &&
    channels.facebook.accessToken
  ) {
    metaTokens.add(channels.facebook.accessToken);
  }
  if (
    channels.instagram?.connected &&
    channels.instagram.connectionMode === "oauth" &&
    channels.instagram.authProvider !== "instagram_login" &&
    channels.instagram.accessToken
  ) {
    metaTokens.add(channels.instagram.accessToken);
  }
  for (const token of metaTokens) {
    try {
      await fetch("https://graph.facebook.com/v22.0/me/permissions", {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(2000),
      });
    } catch {
      // Best-effort revocation; local tokens are still wiped permanently
    }
  }

  const bizTikTok = getTenantBusinessTikTok(channels);
  if (bizTikTok?.connected && bizTikTok.connectionMode === "oauth" && bizTikTok.accessToken) {
    const ttCfg = getTikTokRuntimeConfig();
    if (ttCfg.businessAppId && ttCfg.businessAppSecret) {
      try {
        await fetch("https://open.tiktokapis.com/v2/oauth/revoke/", {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            client_key: ttCfg.businessAppId,
            client_secret: ttCfg.businessAppSecret,
            token: bizTikTok.accessToken,
          }),
          signal: AbortSignal.timeout(2000),
        });
      } catch {
        // Best-effort revocation; local tokens are still wiped permanently
      }
    }
  }
}

async function handleDeleteAccount(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  if (!(await checkRateLimit(`delete:${user.id}`, 3, 3600_000))) {
    return jsonResponse({ error: "Too many deletion attempts." }, 429);
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON payload." }, 400);
  }
  const confirmation =
    rawBody &&
    typeof rawBody === "object" &&
    typeof (rawBody as { confirmation?: unknown }).confirmation === "string"
      ? (rawBody as { confirmation: string }).confirmation.trim()
      : "";
  if (confirmation !== "DELETE MY ACCOUNT") {
    return jsonResponse(
      { error: 'Type "DELETE MY ACCOUNT" exactly to confirm permanent deletion.' },
      400,
    );
  }

  await revokeExternalChannelTokensBestEffort(user.id);
  await deleteAllTenantData(user.id);

  const cfg = getSupabaseAdminConfig();
  if (cfg) {
    try {
      const admin = createClient<Database>(cfg.url, cfg.serviceKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      await Promise.all([
        admin.from("messages").delete().eq("user_id", user.id),
        admin.from("conversations").delete().eq("user_id", user.id),
        admin.from("orders").delete().eq("user_id", user.id),
        admin.from("customers").delete().eq("user_id", user.id),
        admin.from("products").delete().eq("user_id", user.id),
        admin.from("follow_ups").delete().eq("user_id", user.id),
        admin.from("social_connections").delete().eq("user_id", user.id),
      ]);
      await admin.from("profiles").delete().eq("id", user.id);
      const { error: authDeleteErr } = await admin.auth.admin.deleteUser(user.id);
      if (
        authDeleteErr &&
        !/not\s*found|does\s*not\s*exist|404/i.test(authDeleteErr.message || "")
      ) {
        return jsonResponse(
          {
            error:
              "Could not finish removing your login credentials. Please try again or email info@selliboo.com.ng.",
          },
          502,
        );
      }
    } catch {
      return jsonResponse(
        {
          error:
            "Could not finish removing your account records. Please try again or email info@selliboo.com.ng.",
        },
        502,
      );
    }
  } else {
    const userClient = getUserScopedSupabaseClient(request);
    if (userClient) {
      await Promise.allSettled([
        userClient.from("messages").delete().eq("user_id", user.id),
        userClient.from("conversations").delete().eq("user_id", user.id),
        userClient.from("orders").delete().eq("user_id", user.id),
        userClient.from("customers").delete().eq("user_id", user.id),
        userClient.from("products").delete().eq("user_id", user.id),
        userClient.from("follow_ups").delete().eq("user_id", user.id),
        userClient.from("profiles").delete().eq("id", user.id),
      ]);
    }
  }

  return jsonResponse({
    deleted: true,
    deletedAt: new Date().toISOString(),
    deletionRef: `DEL-${crypto.randomBytes(4).toString("hex").toUpperCase()}`,
  });
}

const CreateOrderPipelineSchema = z.object({
  initialStage: z.enum(["enquiry", "quoted", "awaiting_payment"]).default("awaiting_payment"),
  customerName: z.string().trim().min(1, "Customer name is required").max(160),
  customerPhone: z.string().trim().max(40).default(""),
  channel: z.string().trim().min(1).max(60).default("WhatsApp"),
  items: z.array(OrderLineItemSchema).max(50).default([]),
  deliveryMethod: OrderDeliveryMethodSchema.default("delivery"),
  deliveryArea: z.string().trim().max(120).default(""),
  deliveryAddress: z.string().trim().max(260).default(""),
  deliveryFee: z.number().int().min(0).max(5000000).default(0),
  discount: z.number().int().min(0).max(50000000).default(0),
  notes: z.string().trim().max(2000).default(""),
  enquiryMessage: z.string().trim().max(1000).default(""),
});

const UpdateOrderPipelineSchema = z.object({
  key: z.string().trim().min(1).max(140),
  action: z
    .enum([
      "save_details",
      "convert_to_quote",
      "convert_to_awaiting",
      "mark_paid",
      "mark_delivered",
      "mark_delivery_transit",
      "set_override",
      "clear_override",
      "set_cancel",
      "set_refund",
      "save_notes",
      "log_reminder",
      "log_followup",
    ])
    .default("save_details"),
  items: z.array(OrderLineItemSchema).max(50).optional(),
  deliveryMethod: OrderDeliveryMethodSchema.optional(),
  deliveryArea: z.string().trim().max(120).optional(),
  deliveryAddress: z.string().trim().max(260).optional(),
  deliveryFee: z.number().int().min(0).max(5000000).optional(),
  discount: z.number().int().min(0).max(50000000).optional(),
  customerPhone: z.string().trim().max(40).optional(),
  notes: z.string().trim().max(2000).optional(),
  manualStage: OrderPipelineStageSchema.optional(),
  useManualOverride: z.boolean().optional(),
  cancelled: z.boolean().optional(),
  cancelledReason: z.string().trim().max(300).optional(),
  refundFlag: OrderRefundFlagSchema.optional(),
  refundAmount: z.number().int().min(0).max(100000000).optional(),
  refundNote: z.string().trim().max(300).optional(),
  reminderLabel: z.string().trim().max(200).optional(),
});

async function ensureCustomerInUserSupabase(
  db: SupabaseClient<Database>,
  params: {
    userId: string;
    name: string;
    phone?: string | undefined;
    channel: string;
  },
): Promise<void> {
  const cleanName = params.name.trim();
  if (!cleanName) return;
  const { data: existing } = await db
    .from("customers")
    .select("id,phone")
    .ilike("name", cleanName)
    .limit(1)
    .maybeSingle();

  if (existing) {
    if (params.phone && params.phone.trim() && existing.phone !== params.phone.trim()) {
      await db.from("customers").update({ phone: params.phone.trim() }).eq("id", existing.id);
    }
    return;
  }

  await db.from("customers").insert({
    user_id: params.userId,
    name: cleanName,
    phone: (params.phone ?? "").trim(),
    channel: params.channel || "WhatsApp",
    notes: "",
    tags: [],
  });
}

async function handleGetOrdersWorkspace(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  const db = getUserScopedSupabaseClient(request);
  if (!user || !db) return jsonResponse({ error: "Authentication required." }, 401);

  const [ordersWs, paymentWs, settingsWs, storefront, pending] = await Promise.all([
    getTenantOrdersWorkspace(user.id),
    getTenantPaymentsWorkspace(user.id),
    getTenantSettingsWorkspace(user.id),
    getStorefrontByUserId(user.id),
    getPendingItemsForUser(user.id),
  ]);

  const [ordersRes, convosRes, msgsRes, customersRes, followUpsRes, productsRes] =
    await Promise.all([
      db.from("orders").select("*").order("order_number", { ascending: false }),
      db.from("conversations").select("*").order("updated_at", { ascending: false }),
      db
        .from("messages")
        .select("conversation_id,body,sender,created_at")
        .order("created_at", { ascending: false })
        .limit(400),
      db.from("customers").select("id,name,phone,channel"),
      db.from("follow_ups").select("id,customer_name,kind,status,scheduled_for,created_at"),
      db.from("products").select("id,name,price").order("created_at", { ascending: true }),
    ]);

  if (ordersRes.error) {
    return jsonResponse({ error: ordersRes.error.message }, 500);
  }

  const orders = ordersRes.data ?? [];
  const conversations = convosRes.data ?? [];
  const messages = msgsRes.data ?? [];
  const customers = customersRes.data ?? [];
  const followUps = followUpsRes.data ?? [];
  const products = productsRes.data ?? [];

  const { cards, ordersToPromoteToPaid } = hydrateOrdersPipelineWorkspace({
    orders,
    conversations,
    messages,
    customers,
    followUps,
    pendingOrders: pending.orders,
    paymentTransactions: paymentWs.transactions,
    ordersRecords: ordersWs.records,
    createDocToken: (key, orderNumber) =>
      createDocumentToken({
        userId: user.id,
        key,
        ...(orderNumber !== undefined ? { orderNumber } : {}),
      }),
  });

  if (ordersToPromoteToPaid.length > 0) {
    await db
      .from("orders")
      .update({ status: "paid" })
      .in("id", ordersToPromoteToPaid)
      .in("status", ["quoted", "awaiting"]);
  }

  const catalogWs = await getTenantCatalogWorkspace(user.id);
  const catalogMap = catalogWs.products;
  const mergedProducts =
    products.length > 0
      ? products.map((p) => {
          const cat = catalogMap[p.id];
          const range = cat ? computePriceRange(cat) : null;
          return {
            id: p.id,
            name: p.name,
            price: range ? range.minPrice : p.price,
          };
        })
      : (storefront?.products ?? []).map((p) => ({ id: p.id, name: p.name, price: p.price }));

  return jsonResponse({
    cards,
    deliveryAreas: settingsWs.businessProfile.deliveryAreas,
    products: mergedProducts,
    currency: settingsWs.region.currency || "NGN",
  });
}

async function handleCreateOrderPipeline(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  const db = getUserScopedSupabaseClient(request);
  if (!user || !db) return jsonResponse({ error: "Authentication required." }, 401);

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON payload." }, 400);
  }

  const parsed = CreateOrderPipelineSchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse(
      { error: parsed.error.issues[0]?.message || "Invalid order details." },
      400,
    );
  }

  const input = parsed.data;
  const now = new Date().toISOString();
  const deliverySettings = await getTenantSettingsWorkspace(user.id);
  let validatedDeliveryFee: number;
  try {
    validatedDeliveryFee = resolveCheckoutDeliveryFee(input.deliveryMethod, input.deliveryArea, deliverySettings.businessProfile.deliveryAreas);
  } catch {
    return jsonResponse({ error: "Please select a supported delivery area." }, 400);
  }
  const totals = computeOrderTotals({
    items: input.items,
    deliveryMethod: input.deliveryMethod,
    deliveryFee: validatedDeliveryFee,
    discount: input.discount,
  });

  await ensureCustomerInUserSupabase(db, {
    userId: user.id,
    name: input.customerName,
    phone: input.customerPhone,
    channel: input.channel,
  });

  if (input.initialStage === "enquiry") {
    const { data: convo, error: convoErr } = await db
      .from("conversations")
      .insert({
        user_id: user.id,
        customer_name: input.customerName,
        channel: input.channel,
        mode: "you",
      })
      .select("id")
      .single();

    if (convoErr || !convo) {
      return jsonResponse({ error: convoErr?.message || "Could not create enquiry." }, 500);
    }

    const introText =
      input.enquiryMessage.trim() ||
      (input.items.length > 0
        ? `Inquiry about: ${formatLineItemsSummary(input.items)}`
        : "New customer inquiry");

    await db.from("messages").insert({
      conversation_id: convo.id,
      user_id: user.id,
      sender: "customer",
      body: introText,
    });

    const key = `inq:${convo.id}`;
    const record: OrderPipelineRecord = {
      key,
      conversationId: convo.id,
      customerName: input.customerName,
      customerPhone: input.customerPhone,
      channel: input.channel,
      items: input.items,
      deliveryMethod: input.deliveryMethod,
      deliveryArea: input.deliveryArea,
      deliveryAddress: input.deliveryAddress,
      deliveryFee: totals.deliveryFee,
      subtotal: totals.subtotal,
      discount: totals.discount,
      total: totals.total,
      autoStage: "enquiry",
      useManualOverride: false,
      notes: input.notes,
      cancelled: false,
      cancelledReason: "",
      refundFlag: "none",
      refundAmount: 0,
      refundNote: "",
      timeline: [
        createTimelineEvent("enquiry", `Enquiry logged via ${input.channel}`, "seller", now),
      ],
      createdAt: now,
      updatedAt: now,
    };

    await updateTenantOrdersWorkspace(user.id, (cur) => ({
      ...cur,
      records: { ...cur.records, [key]: record },
    }));

    return jsonResponse({ key, record }, 201);
  }

  const { data: maxRow } = await db
    .from("orders")
    .select("order_number")
    .order("order_number", { ascending: false })
    .limit(1)
    .maybeSingle();

  const storeNext = await getNextOrderNumberForUser(user.id);
  const nextOrderNumber = Math.max((maxRow?.order_number ?? 1000) + 1, storeNext);
  const supabaseStatus = input.initialStage === "quoted" ? "quoted" : "awaiting";
  const summary = formatLineItemsSummary(input.items);

  const { data: createdOrder, error: orderErr } = await db
    .from("orders")
    .insert({
      user_id: user.id,
      order_number: nextOrderNumber,
      customer_name: input.customerName,
      items: summary,
      total: totals.total,
      status: supabaseStatus,
      channel: input.channel,
    })
    .select("*")
    .single();

  if (orderErr || !createdOrder) {
    return jsonResponse({ error: orderErr?.message || "Could not create order." }, 500);
  }

  const key = `ord:${createdOrder.id}`;
  const record: OrderPipelineRecord = {
    key,
    orderId: createdOrder.id,
    orderNumber: createdOrder.order_number,
    customerName: createdOrder.customer_name,
    customerPhone: input.customerPhone,
    channel: createdOrder.channel,
    items: input.items,
    deliveryMethod: input.deliveryMethod,
    deliveryArea: input.deliveryArea,
    deliveryAddress: input.deliveryAddress,
    deliveryFee: totals.deliveryFee,
    subtotal: totals.subtotal,
    discount: totals.discount,
    total: totals.total,
    autoStage: input.initialStage,
    useManualOverride: false,
    notes: input.notes,
    cancelled: false,
    cancelledReason: "",
    refundFlag: "none",
    refundAmount: 0,
    refundNote: "",
    ...(input.initialStage === "quoted" ? { quotedAt: now } : {}),
    timeline: [
      createTimelineEvent(
        input.initialStage === "quoted" ? "quoted" : "awaiting_payment",
        input.initialStage === "quoted"
          ? `Quote #${createdOrder.order_number} prepared (${formatNaira(totals.total)})`
          : `Order #${createdOrder.order_number} created — awaiting payment (${formatNaira(totals.total)})`,
        "seller",
        now,
      ),
    ],
    createdAt: createdOrder.created_at,
    updatedAt: now,
  };

  await updateTenantOrdersWorkspace(user.id, (cur) => ({
    ...cur,
    records: { ...cur.records, [key]: record },
  }));

  return jsonResponse({ key, record }, 201);
}

async function handleUpdateOrderPipeline(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  const db = getUserScopedSupabaseClient(request);
  if (!user || !db) return jsonResponse({ error: "Authentication required." }, 401);

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON payload." }, 400);
  }

  const parsed = UpdateOrderPipelineSchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse(
      { error: parsed.error.issues[0]?.message || "Invalid update payload." },
      400,
    );
  }

  const input = parsed.data;
  const now = new Date().toISOString();
  const ws = await getTenantOrdersWorkspace(user.id);
  let record: OrderPipelineRecord | undefined = ws.records[input.key];

  // Hydrate missing workspace record cleanly from Supabase if key matches ord:<id> or inq:<id>
  if (!record && input.key.startsWith("ord:")) {
    const orderId = input.key.slice(4);
    const { data: ord, error: ordErr } = await db
      .from("orders")
      .select("*")
      .eq("id", orderId)
      .maybeSingle();
    if (ordErr || !ord) {
      return jsonResponse({ error: "Order not found." }, 404);
    }
    const { data: cust } = await db
      .from("customers")
      .select("phone")
      .ilike("name", ord.customer_name.trim())
      .limit(1)
      .maybeSingle();

    const parsedItems = parseItemsSummaryToLineItems(ord.items, ord.total);
    record = {
      key: input.key,
      orderId: ord.id,
      orderNumber: ord.order_number,
      customerName: ord.customer_name,
      customerPhone: cust?.phone ?? "",
      channel: ord.channel || "WhatsApp",
      items: parsedItems,
      deliveryMethod: "delivery",
      deliveryArea: "",
      deliveryAddress: "",
      deliveryFee: 0,
      subtotal: ord.total,
      discount: 0,
      total: ord.total,
      autoStage:
        ord.status === "delivered"
          ? "delivered"
          : ord.status === "paid" || ord.status === "delivery"
            ? "paid"
            : ord.status === "quoted"
              ? "quoted"
              : "awaiting_payment",
      useManualOverride: false,
      notes: "",
      cancelled: ord.status === "cancelled",
      cancelledReason: "",
      refundFlag: ord.status === "refunded" ? "refunded" : "none",
      refundAmount: 0,
      refundNote: "",
      timeline: [
        createTimelineEvent(
          "system",
          `Order #${ord.order_number} loaded from ${ord.channel}`,
          "auto",
          ord.created_at,
        ),
      ],
      createdAt: ord.created_at,
      updatedAt: ord.updated_at,
    };
  } else if (!record && input.key.startsWith("inq:")) {
    const convoId = input.key.slice(4);
    const { data: convo, error: convoErr } = await db
      .from("conversations")
      .select("*")
      .eq("id", convoId)
      .maybeSingle();
    if (convoErr || !convo) {
      return jsonResponse({ error: "Enquiry conversation not found." }, 404);
    }
    const { data: cust } = await db
      .from("customers")
      .select("phone")
      .ilike("name", convo.customer_name.trim())
      .limit(1)
      .maybeSingle();

    record = {
      key: input.key,
      conversationId: convo.id,
      customerName: convo.customer_name,
      customerPhone: cust?.phone ?? "",
      channel: convo.channel || "WhatsApp",
      items: [],
      deliveryMethod: "delivery",
      deliveryArea: "",
      deliveryAddress: "",
      deliveryFee: 0,
      subtotal: 0,
      discount: 0,
      total: 0,
      autoStage: "enquiry",
      useManualOverride: false,
      notes: "",
      cancelled: false,
      cancelledReason: "",
      refundFlag: "none",
      refundAmount: 0,
      refundNote: "",
      timeline: [
        createTimelineEvent(
          "enquiry",
          `Customer inquiry started on ${convo.channel || "WhatsApp"}`,
          "customer",
          convo.created_at,
        ),
      ],
      createdAt: convo.created_at,
      updatedAt: convo.updated_at,
    };
  } else if (!record && input.key.startsWith("ref:")) {
    const refId = input.key.slice(4);
    const [pending, paymentWs] = await Promise.all([
      getPendingItemsForUser(user.id),
      getTenantPaymentsWorkspace(user.id),
    ]);
    const pendingOrd = pending.orders.find(
      (o) => o.id === refId || o.paymentReference?.trim() === refId,
    );
    const tx =
      paymentWs.transactions[input.key] ??
      (pendingOrd?.paymentReference
        ? Object.values(paymentWs.transactions).find(
            (t) =>
              t.reference.trim().toLowerCase() ===
              pendingOrd.paymentReference?.trim().toLowerCase(),
          )
        : undefined);
    if (pendingOrd || tx) {
      const custName = pendingOrd?.customerName || tx?.customerName || "Customer";
      const targetNum = pendingOrd?.orderNumber ?? tx?.orderNumber;
      const effectiveStatus = resolveStorefrontEffectiveOrderStatus({
        pendingStatus: pendingOrd?.status,
        paymentStatus: tx?.status,
      });
      const summary = pendingOrd?.itemsSummary || tx?.itemsSummary || "Storefront order";
      const total = pendingOrd?.total ?? tx?.orderAmount ?? 0;
      const channel = pendingOrd?.channel || tx?.channel || "Website · Paystack";

      let existingSupa: {
        id: string;
        order_number: number;
        status: string;
        created_at: string;
        updated_at: string;
      } | null = null;
      if (targetNum) {
        const { data: matchRows } = await db
          .from("orders")
          .select("id,order_number,status,created_at,updated_at,customer_name")
          .eq("order_number", targetNum)
          .limit(5);
        existingSupa =
          (matchRows ?? []).find(
            (r) => r.customer_name.trim().toLowerCase() === custName.trim().toLowerCase(),
          ) ?? null;
      }

      let supaId = existingSupa?.id;
      let supaNum = existingSupa?.order_number ?? targetNum ?? 1001;
      let supaCreatedAt = existingSupa?.created_at ?? pendingOrd?.createdAt ?? tx?.createdAt ?? now;
      let supaUpdatedAt = existingSupa?.updated_at ?? tx?.updatedAt ?? now;

      if (!supaId) {
        const { data: maxRow } = await db
          .from("orders")
          .select("order_number")
          .order("order_number", { ascending: false })
          .limit(1)
          .maybeSingle();
        const storeNext = await getNextOrderNumberForUser(user.id);
        const desiredNum = targetNum ?? Math.max((maxRow?.order_number ?? 1000) + 1, storeNext);
        const { data: created } = await db
          .from("orders")
          .insert({
            user_id: user.id,
            order_number: desiredNum,
            customer_name: custName,
            items: summary,
            total,
            status: effectiveStatus,
            channel,
          })
          .select("id,order_number,created_at,updated_at")
          .single();
        if (created) {
          supaId = created.id;
          supaNum = created.order_number;
          supaCreatedAt = created.created_at;
          supaUpdatedAt = created.updated_at;
        }
      } else if (
        effectiveStatus === "paid" &&
        (existingSupa?.status === "awaiting" || existingSupa?.status === "quoted")
      ) {
        await db.from("orders").update({ status: "paid" }).eq("id", supaId);
      }

      if (pendingOrd && supaId) {
        await ackPendingItemsForUser(user.id, [pendingOrd.id], []);
      }

      const parsedItems = parseItemsSummaryToLineItems(
        stripStorefrontSummarySuffix(summary),
        total,
      );
      record = {
        key: supaId ? `ord:${supaId}` : input.key,
        ...(supaId ? { orderId: supaId } : {}),
        orderNumber: supaNum,
        customerName: custName,
        customerPhone: pendingOrd?.customerPhone || tx?.customerPhone || "",
        channel,
        items: parsedItems,
        deliveryMethod:
          /Store pickup\b/i.test(summary) ||
          /^Store Pickup\b/i.test(pendingOrd?.deliveryAddress ?? "")
            ? "pickup"
            : "delivery",
        deliveryArea: "",
        deliveryAddress: pendingOrd?.deliveryAddress ?? "",
        deliveryFee: 0,
        subtotal: total,
        discount: 0,
        total,
        autoStage: effectiveStatus === "paid" ? "paid" : "awaiting_payment",
        useManualOverride: false,
        notes: pendingOrd?.note ? `Checkout note: ${pendingOrd.note}` : "",
        cancelled: false,
        cancelledReason: "",
        refundFlag: "none",
        refundAmount: 0,
        refundNote: "",
        ...(effectiveStatus === "paid" ? { paidAt: tx?.paidAt || now } : {}),
        timeline: [
          createTimelineEvent(
            "awaiting_payment",
            `Order #${supaNum} placed via ${channel}`,
            "customer",
            supaCreatedAt,
          ),
          ...(effectiveStatus === "paid"
            ? [
                createTimelineEvent(
                  "payment",
                  "Paystack payment confirmed",
                  "payment",
                  tx?.paidAt || supaUpdatedAt,
                ),
              ]
            : []),
        ],
        createdAt: supaCreatedAt,
        updatedAt: supaUpdatedAt,
      };
    }
  }

  if (!record) {
    return jsonResponse({ error: "Pipeline record not found." }, 404);
  }

  const nextItems = input.items !== undefined ? input.items : record.items;
  const nextMethod = input.deliveryMethod ?? record.deliveryMethod;
  const nextArea = input.deliveryArea !== undefined ? input.deliveryArea : record.deliveryArea;
  const nextAddress =
    input.deliveryAddress !== undefined ? input.deliveryAddress : record.deliveryAddress;
  let nextFeeInput = record.deliveryFee;
  // Do not recalculate historical/settled orders when unrelated actions are taken.
  if (input.deliveryMethod !== undefined || input.deliveryArea !== undefined || input.deliveryFee !== undefined) {
    const deliverySettings = await getTenantSettingsWorkspace(user.id);
    try {
      nextFeeInput = resolveCheckoutDeliveryFee(nextMethod, nextArea, deliverySettings.businessProfile.deliveryAreas);
    } catch {
      return jsonResponse({ error: "Please select a supported delivery area." }, 400);
    }
  }
  const nextDiscount = input.discount !== undefined ? input.discount : record.discount;

  const totals = computeOrderTotals({
    items: nextItems,
    deliveryMethod: nextMethod,
    deliveryFee: nextFeeInput,
    discount: nextDiscount,
    fallbackSubtotal: nextItems.length === 0 ? record.subtotal : 0,
  });

  const nextPhone = input.customerPhone !== undefined ? input.customerPhone : record.customerPhone;
  const nextNotes = input.notes !== undefined ? input.notes : record.notes;
  const newEvents = [...record.timeline];

  if (nextPhone && nextPhone !== record.customerPhone) {
    await ensureCustomerInUserSupabase(db, {
      userId: user.id,
      name: record.customerName,
      phone: nextPhone,
      channel: record.channel,
    });
  }

  if (input.deliveryFee !== undefined && totals.deliveryFee !== record.deliveryFee) {
    newEvents.unshift(
      createTimelineEvent(
        "delivery_fee",
        nextMethod === "pickup"
          ? "Switched to pickup (₦0 delivery fee)"
          : `Delivery fee updated to ${formatNaira(totals.deliveryFee)}${nextArea ? ` (${nextArea})` : ""}`,
        "seller",
        now,
      ),
    );
  } else if (input.items !== undefined && totals.subtotal !== record.subtotal) {
    newEvents.unshift(
      createTimelineEvent(
        "system",
        `Items updated (${formatLineItemsSummary(nextItems)} · ${formatNaira(totals.total)})`,
        "seller",
        now,
      ),
    );
  }

  let updatedOrderId = record.orderId;
  let updatedOrderNumber = record.orderNumber;
  let finalKey = record.key;
  let quotedAt = record.quotedAt;
  let paidAt = record.paidAt;
  let deliveredAt = record.deliveredAt;
  let lastReminderAt = record.lastReminderAt;
  let cancelled = input.cancelled ?? record.cancelled;
  const cancelledReason =
    input.cancelledReason !== undefined ? input.cancelledReason : record.cancelledReason;
  let cancelledAt = record.cancelledAt;
  let refundFlag = input.refundFlag ?? record.refundFlag;
  const refundAmount = input.refundAmount ?? record.refundAmount;
  const refundNote = input.refundNote !== undefined ? input.refundNote : record.refundNote;
  let useManualOverride =
    input.useManualOverride !== undefined ? input.useManualOverride : record.useManualOverride;
  let manualStage = input.manualStage ?? record.manualStage;
  let autoStage = record.autoStage;

  // Helper to materialize Supabase order if upgrading from Enquiry
  const ensureSupabaseOrder = async (targetStatus: string) => {
    const itemsSummary = formatLineItemsSummary(nextItems);
    if (updatedOrderId) {
      await db
        .from("orders")
        .update({
          status: targetStatus,
          items: itemsSummary,
          total: totals.total,
        })
        .eq("id", updatedOrderId);
      return;
    }

    const { data: maxRow } = await db
      .from("orders")
      .select("order_number")
      .order("order_number", { ascending: false })
      .limit(1)
      .maybeSingle();
    const storeNext = await getNextOrderNumberForUser(user.id);
    const nextNum = Math.max((maxRow?.order_number ?? 1000) + 1, storeNext);
    const { data: created, error: createErr } = await db
      .from("orders")
      .insert({
        user_id: user.id,
        order_number: nextNum,
        customer_name: record.customerName,
        items: itemsSummary,
        total: totals.total,
        status: targetStatus,
        channel: record.channel,
      })
      .select("*")
      .single();
    if (!createErr && created) {
      updatedOrderId = created.id;
      updatedOrderNumber = created.order_number;
      finalKey = `ord:${created.id}`;
    }
  };

  switch (input.action) {
    case "convert_to_quote": {
      quotedAt = now;
      autoStage = "quoted";
      useManualOverride = false;
      await ensureSupabaseOrder("quoted");
      newEvents.unshift(
        createTimelineEvent(
          "quoted",
          `Quote ${updatedOrderNumber ? `#${updatedOrderNumber} ` : ""}prepared (${formatNaira(totals.total)})`,
          "seller",
          now,
        ),
      );
      break;
    }
    case "convert_to_awaiting": {
      autoStage = "awaiting_payment";
      useManualOverride = false;
      await ensureSupabaseOrder("awaiting");
      newEvents.unshift(
        createTimelineEvent(
          "awaiting_payment",
          `Moved to awaiting payment (${formatNaira(totals.total)})`,
          "seller",
          now,
        ),
      );
      break;
    }
    case "mark_paid": {
      paidAt = paidAt || now;
      autoStage = "paid";
      useManualOverride = false;
      await ensureSupabaseOrder("paid");
      newEvents.unshift(
        createTimelineEvent("payment", "Payment received and matched by seller", "seller", now),
      );
      break;
    }
    case "mark_delivery_transit": {
      await ensureSupabaseOrder("delivery");
      newEvents.unshift(
        createTimelineEvent(
          "system",
          `Rider dispatched${nextArea ? ` to ${nextArea}` : ""}`,
          "seller",
          now,
        ),
      );
      break;
    }
    case "mark_delivered": {
      deliveredAt = now;
      autoStage = "delivered";
      useManualOverride = false;
      await ensureSupabaseOrder("delivered");
      newEvents.unshift(createTimelineEvent("delivered", "Marked as delivered", "seller", now));
      break;
    }
    case "set_override": {
      if (input.manualStage) {
        manualStage = input.manualStage;
        useManualOverride = true;
        if (updatedOrderId && !cancelled && refundFlag !== "refunded") {
          const targetStatus = stageToDefaultSupabaseStatus(input.manualStage);
          if (targetStatus !== "enquiry") {
            await ensureSupabaseOrder(targetStatus);
          }
        }
        newEvents.unshift(
          createTimelineEvent(
            "override",
            `Stage manually pinned to ${input.manualStage.replace(/_/g, " ")}`,
            "seller",
            now,
          ),
        );
      }
      break;
    }
    case "clear_override": {
      useManualOverride = false;
      newEvents.unshift(
        createTimelineEvent("override", "Resumed automatic stage progression", "seller", now),
      );
      break;
    }
    case "set_cancel": {
      cancelled = Boolean(input.cancelled);
      cancelledAt = cancelled ? now : undefined;
      if (updatedOrderId) {
        const restoredStatus = deliveredAt
          ? "delivered"
          : paidAt
            ? "paid"
            : quotedAt
              ? "quoted"
              : "awaiting";
        await db
          .from("orders")
          .update({ status: cancelled ? "cancelled" : restoredStatus })
          .eq("id", updatedOrderId);
      }
      newEvents.unshift(
        createTimelineEvent(
          "cancelled",
          cancelled
            ? `Order cancelled${cancelledReason ? `: ${cancelledReason}` : ""}`
            : "Cancellation flag cleared",
          "seller",
          now,
        ),
      );
      break;
    }
    case "set_refund": {
      refundFlag = input.refundFlag ?? "none";
      if (updatedOrderId) {
        const nextStatus =
          refundFlag === "refunded"
            ? "refunded"
            : cancelled
              ? "cancelled"
              : deliveredAt
                ? "delivered"
                : paidAt
                  ? "paid"
                  : "awaiting";
        await db.from("orders").update({ status: nextStatus }).eq("id", updatedOrderId);
      }
      const refundLabel =
        refundFlag === "none"
          ? "Manual refund reconciliation cleared"
          : refundFlag === "requested"
            ? "Manual refund request recorded"
            : refundFlag === "partial"
              ? `Manual partial refund reconciled${refundAmount > 0 ? ` (${formatNaira(refundAmount)})` : ""}`
              : refundFlag === "refunded"
                ? `Manual full refund reconciled${refundAmount > 0 ? ` (${formatNaira(refundAmount)})` : ""}`
                : `Manual refund status: ${refundFlag}`;
      newEvents.unshift(createTimelineEvent("refund", refundLabel, "seller", now));
      break;
    }
    case "save_notes": {
      newEvents.unshift(createTimelineEvent("note", "Internal notes updated", "seller", now));
      break;
    }
    case "log_reminder": {
      lastReminderAt = now;
      newEvents.unshift(
        createTimelineEvent(
          "follow_up",
          input.reminderLabel || "Payment link / reminder sent",
          "seller",
          now,
        ),
      );
      break;
    }
    case "log_followup": {
      lastReminderAt = now;
      newEvents.unshift(
        createTimelineEvent(
          "follow_up",
          input.reminderLabel || "Post-delivery follow-up check-in sent",
          "seller",
          now,
        ),
      );
      break;
    }
    case "save_details": {
      if (updatedOrderId) {
        await db
          .from("orders")
          .update({
            items: formatLineItemsSummary(nextItems),
            total: totals.total,
          })
          .eq("id", updatedOrderId);
      }
      break;
    }
  }

  const updatedRecord: OrderPipelineRecord = {
    ...record,
    key: finalKey,
    ...(updatedOrderId ? { orderId: updatedOrderId } : {}),
    ...(updatedOrderNumber ? { orderNumber: updatedOrderNumber } : {}),
    items: nextItems,
    deliveryMethod: nextMethod,
    deliveryArea: nextArea,
    deliveryAddress: nextAddress,
    deliveryFee: totals.deliveryFee,
    subtotal: totals.subtotal,
    discount: totals.discount,
    total: totals.total,
    customerPhone: nextPhone,
    notes: nextNotes,
    autoStage,
    ...(manualStage ? { manualStage } : {}),
    useManualOverride,
    cancelled,
    cancelledReason,
    ...(cancelledAt ? { cancelledAt } : {}),
    refundFlag,
    refundAmount,
    refundNote,
    ...(quotedAt ? { quotedAt } : {}),
    ...(paidAt ? { paidAt } : {}),
    ...(deliveredAt ? { deliveredAt } : {}),
    ...(lastReminderAt ? { lastReminderAt } : {}),
    timeline: newEvents.slice(0, 120),
    updatedAt: now,
  };

  await updateTenantOrdersWorkspace(user.id, (cur) => {
    const nextRecords = { ...cur.records };
    if (finalKey !== record.key && record.key.startsWith("inq:")) {
      // Mark old inquiry record with linked orderId so it no longer duplicates as an open inquiry
      nextRecords[record.key] = {
        ...record,
        ...(updatedOrderId ? { orderId: updatedOrderId } : {}),
        ...(updatedOrderNumber ? { orderNumber: updatedOrderNumber } : {}),
        updatedAt: now,
      };
    }
    nextRecords[finalKey] = updatedRecord;
    return {
      ...cur,
      records: nextRecords,
    };
  });

  return jsonResponse({ record: updatedRecord });
}

const GeneratePaymentLinkSchema = z.object({
  key: z.string().trim().min(1).max(140),
  balanceOnly: z.boolean().optional(),
});

const VerifyOrderPaymentSchema = z.object({
  key: z.string().trim().min(1).max(140),
  reference: z.string().trim().min(2).max(120).optional(),
});

const SendPaymentNudgeSchema = z.object({
  key: z.string().trim().min(1).max(140),
  kind: z.enum(["nudge", "receipt"]),
  message: z.string().trim().min(2).max(2000),
  conversationId: z.string().trim().max(160).optional(),
  customerIdentityId: z.string().trim().max(160).optional(),
});

const ConnectPaystackSubaccountSchema = z.object({
  mode: z.enum(["create", "link"]),
  businessName: z.string().trim().max(120).optional(),
  bankCode: z.string().trim().max(30).optional(),
  bankName: z.string().trim().max(120).optional(),
  accountNumber: z.string().trim().max(20).optional(),
  existingSubaccountCode: z.string().trim().max(80).optional(),
  payoutSchedule: z.enum(["daily", "weekly", "manual"]).optional(),
  autoSendReceipt: z.boolean().optional(),
  currentPassword: z.string().min(6).max(200),
});

const IssuePaymentRefundSchema = z.object({
  key: z.string().trim().min(1).max(140),
  refundType: z.enum(["partial", "full"]),
  amount: z.number().int().min(1).max(100000000),
  reason: z.string().trim().min(2).max(300),
  idempotencyKey: z.string().trim().min(8).max(120).optional(),
});

async function handleGetPaymentsWorkspace(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  const db = getUserScopedSupabaseClient(request);
  if (!user || !db) return jsonResponse({ error: "Authentication required." }, 401);

  const [
    initialPaymentWs,
    ordersWs,
    settingsWs,
    payoutState,
    storefront,
    pending,
    ordersRes,
    customersRes,
    profileRes,
  ] = await Promise.all([
    getTenantPaymentsWorkspace(user.id),
    getTenantOrdersWorkspace(user.id),
    getTenantSettingsWorkspace(user.id),
    getMerchantPayoutState(user.id),
    getStorefrontByUserId(user.id),
    getPendingItemsForUser(user.id),
    db.from("orders").select("*").order("order_number", { ascending: false }),
    db.from("customers").select("id,name,phone"),
    db.from("profiles").select("business_name").eq("id", user.id).maybeSingle(),
  ]);

  if (ordersRes.error) {
    return jsonResponse({ error: ordersRes.error.message }, 500);
  }

  const businessName = profileRes.data?.business_name || storefront?.businessName || "Oja Store";
  const verifiedPayoutAccount =
    payoutState.account?.status === "verified" ? payoutState.account : null;
  const subaccountCode = verifiedPayoutAccount?.subaccountCode.trim() || "";
  const paystackKey = process.env["PAYSTACK_SECRET_KEY"]?.trim() || "";

  // Reconcile actual Paystack settlement batches & transactions before hydrating rows.
  let paymentWs = initialPaymentWs;
  const settlementSync = await reconcilePaystackSettlementsForMerchant({
    userId: user.id,
    subaccountCode,
    paystackKey,
    bankName: settingsWs.payments.bankName,
    accountNumber: settingsWs.payments.accountNumber,
  }).catch(() => ({
    paymentWorkspace: initialPaymentWs,
    settlements: [],
    reconciledCount: 0,
    syncError: "Could not reconcile Paystack settlements right now.",
  }));
  paymentWs = settlementSync.paymentWorkspace;
  const settlements = settlementSync.settlements;

  const customers = customersRes.data ?? [];
  const customerByLowerName = new Map(customers.map((c) => [c.name.trim().toLowerCase(), c]));

  const pendingByOrderNumber = new Map<number, PendingStorefrontOrder>();
  for (const p of pending.orders) {
    pendingByOrderNumber.set(p.orderNumber, p);
  }

  const txByOrderId = new Map<string, PaymentRecord>();
  const txByOrderNumber = new Map<number, PaymentRecord>();
  for (const tx of Object.values(paymentWs.transactions)) {
    if (tx.orderId) txByOrderId.set(tx.orderId, tx);
    if (tx.orderNumber) txByOrderNumber.set(tx.orderNumber, tx);
  }

  const hydratedRows: HydratedPaymentRow[] = [];
  const usedTxKeys = new Set<string>();

  const reqOrigin = new URL(request.url).origin;

  for (const ord of ordersRes.data ?? []) {
    const orderKey = `ord:${ord.id}`;
    const storedPipeline = ordersWs.records[orderKey];
    const pendingMatch = pendingByOrderNumber.get(ord.order_number);
    const cust = customerByLowerName.get(ord.customer_name.trim().toLowerCase());
    const storedTx =
      paymentWs.transactions[orderKey] ??
      txByOrderId.get(ord.id) ??
      txByOrderNumber.get(ord.order_number);

    if (storedTx) usedTxKeys.add(storedTx.key);

    const documentToken = createDocumentToken({
      userId: user.id,
      key: orderKey,
      orderNumber: ord.order_number,
    });
    const invoicePath = `/doc/${encodeURIComponent(documentToken)}?type=invoice`;
    const receiptPath = `/doc/${encodeURIComponent(retypeDocumentToken(documentToken, "receipt"))}?type=receipt`;
    const invoiceUrl = `${reqOrigin}${invoicePath}`;
    const receiptUrl = `${reqOrigin}${receiptPath}`;

    const orderAmount = Math.max(0, storedTx?.orderAmount || ord.total || 0);
    const feeSplit = computeSharedFeeSplit(orderAmount);
    const checkoutAmount = storedTx?.checkoutAmount || feeSplit.checkoutAmount;
    const customerPhone =
      storedTx?.customerPhone ||
      storedPipeline?.customerPhone ||
      cust?.phone ||
      pendingMatch?.customerPhone ||
      "";
    const itemsSummary =
      storedTx?.itemsSummary ||
      ord.items ||
      pendingMatch?.itemsSummary ||
      `Order #${ord.order_number}`;

    const inferredPaid =
      storedTx?.amountPaid !== undefined && storedTx.amountPaid > 0
        ? storedTx.amountPaid
        : ord.status === "paid" || ord.status === "delivery" || ord.status === "delivered"
          ? orderAmount
          : 0;

    const match = matchPaymentStatus({
      amountPaid: inferredPaid,
      expectedCheckoutAmount: checkoutAmount,
      orderAmount,
      paystackStatus: storedTx?.paystackStatus,
      expiresAt: storedTx?.expiresAt,
      supabaseOrderStatus: ord.status,
    });

    const paidAt =
      storedTx?.paidAt ||
      (match.status === "confirmed" || match.status === "overpaid"
        ? storedPipeline?.paidAt || ord.updated_at || ord.created_at
        : undefined);

    const settlementStatus = computeSettlementStatus({
      paymentStatus: match.status,
      explicitStatus: storedTx?.settlementStatus,
      settlementBatchId: storedTx?.settlementBatchId,
      settledAt: storedTx?.settledAt,
    });

    const reference = storedTx?.reference || pendingMatch?.paymentReference || "";
    const paymentUrl = storedTx?.paymentUrl || pendingMatch?.paymentUrl || "";

    const nudgeDraft =
      storedTx?.nudgeDraft ||
      buildPaymentNudgeMessage({
        businessName,
        customerName: ord.customer_name,
        orderNumber: ord.order_number,
        itemsSummary,
        status: match.status,
        checkoutAmount,
        amountPaid: inferredPaid,
        paymentUrl,
        invoiceUrl,
      });

    const receiptMessage =
      storedTx?.receiptMessage ||
      (match.status === "confirmed" || match.status === "overpaid"
        ? buildAutomaticReceiptMessage({
            businessName,
            customerName: ord.customer_name,
            orderNumber: ord.order_number,
            itemsSummary,
            orderAmount,
            customerFeeShare: storedTx?.customerFeeShare ?? feeSplit.customerFeeShare,
            amountPaid: inferredPaid || checkoutAmount,
            reference,
            paystackChannel: storedTx?.paystackChannel,
            paidAt,
            receiptUrl,
          })
        : "");

    const waDigits = normalizeNigerianWhatsApp(customerPhone);
    const whatsappNudgeUrl = waDigits
      ? `https://wa.me/${waDigits}?text=${encodeURIComponent(nudgeDraft)}`
      : null;
    const whatsappReceiptUrl =
      waDigits && receiptMessage
        ? `https://wa.me/${waDigits}?text=${encodeURIComponent(receiptMessage)}`
        : null;

    const refundStatus =
      storedTx?.refundStatus && storedTx.refundStatus !== "none"
        ? storedTx.refundStatus
        : ord.status === "refunded"
          ? "refunded"
          : (storedPipeline?.refundFlag ?? (match.status === "overpaid" ? "requested" : "none"));

    const refundAmount =
      storedTx?.refundAmount ??
      (storedPipeline?.refundAmount ||
        (refundStatus === "refunded"
          ? inferredPaid || orderAmount
          : match.status === "overpaid"
            ? match.overpaidBy
            : 0));

    hydratedRows.push({
      key: orderKey,
      orderId: ord.id,
      orderNumber: ord.order_number,
      customerName: ord.customer_name,
      customerPhone,
      customerEmail: storedTx?.customerEmail || pendingMatch?.customerEmail || "",
      channel: storedTx?.channel || ord.channel || "WhatsApp",
      itemsSummary,
      orderAmount,
      platformFee: storedTx?.platformFee ?? feeSplit.platformFee,
      providerFee: storedTx?.providerFee ?? feeSplit.providerFee,
      customerFeeShare: storedTx?.customerFeeShare ?? feeSplit.customerFeeShare,
      sellerFeeShare: storedTx?.sellerFeeShare ?? feeSplit.sellerFeeShare,
      checkoutAmount,
      netSettlement: storedTx?.netSettlement ?? feeSplit.netSettlement,
      subaccountCode: storedTx?.subaccountCode || subaccountCode,
      reference,
      paymentUrl,
      ...(storedTx?.expiresAt ? { expiresAt: storedTx.expiresAt } : {}),
      amountPaid: inferredPaid,
      status: match.status,
      paystackStatus:
        storedTx?.paystackStatus || (match.status === "confirmed" ? "success" : "pending"),
      paystackChannel: storedTx?.paystackChannel || "",
      ...(paidAt ? { paidAt } : {}),
      receiptSent: Boolean(storedTx?.receiptSent),
      ...(storedTx?.receiptSentAt ? { receiptSentAt: storedTx.receiptSentAt } : {}),
      receiptMessage,
      receiptChannel: storedTx?.receiptChannel || "",
      nudgeDraft,
      ...(storedTx?.lastNudgeAt ? { lastNudgeAt: storedTx.lastNudgeAt } : {}),
      settlementStatus,
      settlementBatchId: storedTx?.settlementBatchId || "",
      ...(storedTx?.settlementScheduledAt
        ? { settlementScheduledAt: storedTx.settlementScheduledAt }
        : {}),
      ...(settlementStatus === "completed" && storedTx?.settledAt
        ? { settledAt: storedTx.settledAt }
        : {}),
      ...(settlementStatus === "failed" && storedTx?.settlementFailureReason
        ? { settlementFailureReason: storedTx.settlementFailureReason }
        : {}),
      refundStatus,
      refundAmount,
      refundPendingAmount: storedTx?.refundPendingAmount ?? 0,
      refundReference: storedTx?.refundReference || "",
      refundFailureReason: storedTx?.refundFailureReason || "",
      refundConfirmationIds: storedTx?.refundConfirmationIds ?? [],
      refundReason:
        storedTx?.refundReason ||
        (match.status === "overpaid" ? `Overpaid by ${formatNaira(match.overpaidBy)}` : ""),
      ...(storedTx?.refundedAt ? { refundedAt: storedTx.refundedAt } : {}),
      createdAt: storedTx?.createdAt || ord.created_at,
      updatedAt: storedTx?.updatedAt || ord.updated_at,
      balanceDue: match.balanceDue,
      overpaidBy: match.overpaidBy,
      supabaseOrderStatus: ord.status,
      waDigits,
      whatsappNudgeUrl,
      whatsappReceiptUrl,
      documentToken,
      invoicePath,
      receiptPath,
    });
  }

  // Include storefront Paystack transactions not yet in Supabase orders table
  for (const tx of Object.values(paymentWs.transactions)) {
    if (usedTxKeys.has(tx.key)) continue;
    const documentToken = createDocumentToken({
      userId: user.id,
      key: tx.orderId ? `ord:${tx.orderId}` : tx.key,
      orderNumber: tx.orderNumber,
    });
    const invoicePath = `/doc/${encodeURIComponent(documentToken)}?type=invoice`;
    const receiptPath = `/doc/${encodeURIComponent(retypeDocumentToken(documentToken, "receipt"))}?type=receipt`;
    const invoiceUrl = `${reqOrigin}${invoicePath}`;
    const receiptUrl = `${reqOrigin}${receiptPath}`;

    const match = matchPaymentStatus({
      amountPaid: tx.amountPaid,
      expectedCheckoutAmount: tx.checkoutAmount,
      orderAmount: tx.orderAmount,
      paystackStatus: tx.paystackStatus,
      expiresAt: tx.expiresAt,
    });
    const nudgeDraft =
      tx.nudgeDraft ||
      buildPaymentNudgeMessage({
        businessName,
        customerName: tx.customerName,
        orderNumber: tx.orderNumber,
        itemsSummary: tx.itemsSummary,
        status: match.status,
        checkoutAmount: tx.checkoutAmount,
        amountPaid: tx.amountPaid,
        paymentUrl: tx.paymentUrl,
        invoiceUrl,
      });
    const receiptMessage =
      tx.receiptMessage ||
      (match.status === "confirmed" || match.status === "overpaid"
        ? buildAutomaticReceiptMessage({
            businessName,
            customerName: tx.customerName,
            orderNumber: tx.orderNumber,
            itemsSummary: tx.itemsSummary,
            orderAmount: tx.orderAmount,
            customerFeeShare: tx.customerFeeShare,
            amountPaid: tx.amountPaid || tx.checkoutAmount,
            reference: tx.reference,
            paystackChannel: tx.paystackChannel,
            paidAt: tx.paidAt,
            receiptUrl,
          })
        : "");
    const settlementStatus = computeSettlementStatus({
      paymentStatus: match.status,
      explicitStatus: tx.settlementStatus,
      settlementBatchId: tx.settlementBatchId,
      settledAt: tx.settledAt,
    });
    const waDigits = normalizeNigerianWhatsApp(tx.customerPhone);
    const hydratedRow: HydratedPaymentRow = {
      ...tx,
      status: match.status,
      settlementStatus,
      nudgeDraft,
      receiptMessage,
      balanceDue: match.balanceDue,
      overpaidBy: match.overpaidBy,
      supabaseOrderStatus:
        match.status === "confirmed" || match.status === "overpaid" ? "paid" : "awaiting",
      waDigits,
      whatsappNudgeUrl: waDigits
        ? `https://wa.me/${waDigits}?text=${encodeURIComponent(nudgeDraft)}`
        : null,
      whatsappReceiptUrl:
        waDigits && receiptMessage
          ? `https://wa.me/${waDigits}?text=${encodeURIComponent(receiptMessage)}`
          : null,
      documentToken,
      invoicePath,
      receiptPath,
    };
    if (settlementStatus !== "completed") {
      delete hydratedRow.settledAt;
    }
    if (settlementStatus !== "failed") {
      delete hydratedRow.settlementFailureReason;
    }
    hydratedRows.push(hydratedRow);
  }

  hydratedRows.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  const summary: PaymentsWorkspaceSummary = {
    confirmedNetTotal: hydratedRows
      .filter(
        (r) =>
          (r.status === "confirmed" || r.status === "overpaid") && r.refundStatus !== "refunded",
      )
      .reduce((s, r) => s + r.netSettlement, 0),
    confirmedGrossTotal: hydratedRows
      .filter((r) => r.status === "confirmed" || r.status === "overpaid")
      .reduce((s, r) => s + (r.amountPaid || r.checkoutAmount), 0),
    awaitingTotal: hydratedRows
      .filter((r) => r.status === "awaiting")
      .reduce((s, r) => s + r.checkoutAmount, 0),
    awaitingCount: hydratedRows.filter((r) => r.status === "awaiting").length,
    partPaidRemainingTotal: hydratedRows
      .filter((r) => r.status === "part-paid")
      .reduce((s, r) => s + r.balanceDue, 0),
    partPaidCount: hydratedRows.filter((r) => r.status === "part-paid").length,
    overpaidTotal: hydratedRows
      .filter((r) => r.status === "overpaid")
      .reduce((s, r) => s + r.overpaidBy, 0),
    overpaidCount: hydratedRows.filter((r) => r.status === "overpaid").length,
    expiredCount: hydratedRows.filter((r) => r.status === "expired").length,
    refundsTotal: hydratedRows
      .filter((r) => r.refundStatus === "partial" || r.refundStatus === "refunded")
      .reduce((s, r) => s + r.refundAmount, 0),
    refundsCount: hydratedRows.filter((r) => r.refundStatus !== "none").length,
    settlementConfirmedPendingTotal: hydratedRows
      .filter((r) => r.settlementStatus === "payment_confirmed" && r.refundStatus !== "refunded")
      .reduce((s, r) => s + r.netSettlement, 0),
    settlementScheduledTotal: hydratedRows
      .filter((r) => r.settlementStatus === "scheduled" && r.refundStatus !== "refunded")
      .reduce((s, r) => s + r.netSettlement, 0),
    settlementProcessingTotal: hydratedRows
      .filter((r) => r.settlementStatus === "processing" && r.refundStatus !== "refunded")
      .reduce((s, r) => s + r.netSettlement, 0),
    settlementSettledTotal: hydratedRows
      .filter(
        (r) => isConfirmedSettlementStatus(r.settlementStatus) && r.refundStatus !== "refunded",
      )
      .reduce((s, r) => s + r.netSettlement, 0),
    settlementFailedTotal: hydratedRows
      .filter((r) => r.settlementStatus === "failed" && r.refundStatus !== "refunded")
      .reduce((s, r) => s + r.netSettlement, 0),
    settlementFailedCount: hydratedRows.filter(
      (r) => r.settlementStatus === "failed" && r.refundStatus !== "refunded",
    ).length,
    receiptsPendingCount: hydratedRows.filter(
      (r) => (r.status === "confirmed" || r.status === "overpaid") && !r.receiptSent,
    ).length,
  };

  return jsonResponse({
    rows: hydratedRows,
    settlements,
    ...(settlementSync.syncError ? { settlementSyncError: settlementSync.syncError } : {}),
    summary,
    settingsPayments: {
      ...settingsWs.payments,
      verificationStatus: verifiedPayoutAccount ? "verified" : "unverified",
      ...(verifiedPayoutAccount
        ? {
            subaccountCode: verifiedPayoutAccount.subaccountCode,
            bankName: verifiedPayoutAccount.bankName,
            accountName: verifiedPayoutAccount.accountName,
            checkoutCurrency: verifiedPayoutAccount.currency,
            verifiedAt: verifiedPayoutAccount.verifiedAt,
            lastRemoteCheckAt: verifiedPayoutAccount.lastRemoteCheckAt,
          }
        : {}),
    },
    subaccountConfigured: Boolean(verifiedPayoutAccount),
    payoutAccount: payoutState.account,
    payoutHistory: payoutState.history,
    payoutNotifications: payoutState.notifications,
    paystackConfigured: Boolean(paystackKey),
    businessName,
  });
}

async function handleReconcileMerchantSettlements(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  const db = getUserScopedSupabaseClient(request);
  if (!user || !db) return jsonResponse({ error: "Authentication required." }, 401);

  const paystackKey = process.env["PAYSTACK_SECRET_KEY"]?.trim();
  if (!paystackKey) {
    return jsonResponse(
      { error: "PAYSTACK_SECRET_KEY is not configured in Settings > Secrets." },
      503,
    );
  }

  const [verifiedAccount, settingsWs] = await Promise.all([
    getVerifiedMerchantPayoutAccount(user.id),
    getTenantSettingsWorkspace(user.id),
  ]);
  if (!verifiedAccount) {
    return jsonResponse(
      { error: "Connect and verify a Paystack payout subaccount before syncing settlements." },
      409,
    );
  }

  const sync = await reconcilePaystackSettlementsForMerchant({
    userId: user.id,
    subaccountCode: verifiedAccount.subaccountCode,
    paystackKey,
    bankName: verifiedAccount.bankName || settingsWs.payments.bankName,
    accountNumber: settingsWs.payments.accountNumber,
  });

  if (sync.syncError) {
    return jsonResponse(
      {
        error: sync.syncError,
        settlements: sync.settlements,
        reconciledCount: sync.reconciledCount,
      },
      502,
    );
  }

  return jsonResponse({
    ok: true,
    settlements: sync.settlements,
    reconciledCount: sync.reconciledCount,
  });
}

async function handleGenerateOrderPaymentLink(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  const db = getUserScopedSupabaseClient(request);
  if (!user || !db) return jsonResponse({ error: "Authentication required." }, 401);

  const paystackKey = process.env["PAYSTACK_SECRET_KEY"]?.trim();
  if (!paystackKey) {
    return jsonResponse(
      { error: "PAYSTACK_SECRET_KEY is not configured in Settings > Secrets." },
      503,
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON payload." }, 400);
  }

  const parsed = GeneratePaymentLinkSchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse({ error: "Invalid payment link request." }, 400);
  }

  const { key, balanceOnly } = parsed.data;
  const payoutCheck = await requireVerifiedPayoutDestination(user.id);
  if (!payoutCheck.ok) return payoutCheck.response;
  const [paymentWs, ordersWs, settingsWs, storefront, profileRes] = await Promise.all([
    getTenantPaymentsWorkspace(user.id),
    getTenantOrdersWorkspace(user.id),
    getTenantSettingsWorkspace(user.id),
    getStorefrontByUserId(user.id),
    db.from("profiles").select("business_name").eq("id", user.id).maybeSingle(),
  ]);

  let orderId: string | undefined;
  let orderNumber: number | undefined;
  let customerName = "Customer";
  let customerPhone = "";
  let customerEmail = "";
  let channel = "WhatsApp · Paystack";
  let itemsSummary = "Order payment";
  let orderAmount = 0;
  let supabaseOrderStatus = "";

  let existingTx = paymentWs.transactions[key];
  if (key.startsWith("ord:")) {
    const id = key.slice(4);
    const { data: ord } = await db.from("orders").select("*").eq("id", id).maybeSingle();
    if (!ord) return jsonResponse({ error: "Order not found." }, 404);
    orderId = ord.id;
    orderNumber = ord.order_number;
    customerName = ord.customer_name;
    channel = ord.channel || channel;
    itemsSummary = ord.items || itemsSummary;
    orderAmount = ord.total;
    supabaseOrderStatus = ord.status;

    if (!existingTx) {
      existingTx = Object.values(paymentWs.transactions).find(
        (t) => t.orderId === ord.id || t.orderNumber === ord.order_number,
      );
    }

    const storedPipeline = ordersWs.records[key];
    const { data: cust } = await db
      .from("customers")
      .select("phone")
      .ilike("name", ord.customer_name.trim())
      .limit(1)
      .maybeSingle();
    customerPhone = existingTx?.customerPhone || storedPipeline?.customerPhone || cust?.phone || "";
    customerEmail = existingTx?.customerEmail || "";
  } else if (existingTx) {
    orderId = existingTx.orderId;
    orderNumber = existingTx.orderNumber;
    customerName = existingTx.customerName;
    customerPhone = existingTx.customerPhone;
    customerEmail = existingTx.customerEmail;
    channel = existingTx.channel;
    itemsSummary = existingTx.itemsSummary;
    orderAmount = existingTx.orderAmount;
  } else {
    return jsonResponse({ error: "Order not found." }, 404);
  }

  const feePolicy = await getEffectiveMerchantFeePolicy(user.id);
  const feeSplit = computeSharedFeeSplit(orderAmount, feePolicy.feePercent);
  const currentMatch = matchPaymentStatus({
    amountPaid: existingTx?.amountPaid ?? 0,
    expectedCheckoutAmount: existingTx?.checkoutAmount || feeSplit.checkoutAmount,
    orderAmount,
    paystackStatus: existingTx?.paystackStatus,
    expiresAt: existingTx?.expiresAt,
    supabaseOrderStatus,
  });

  if (isPaymentCompletedStatus(currentMatch.status, supabaseOrderStatus)) {
    return jsonResponse(
      { error: "This payment is already confirmed and completed. No payment link is needed." },
      409,
    );
  }

  const previousPaid = existingTx?.amountPaid ?? 0;
  const remainingDue = Math.max(100, feeSplit.checkoutAmount - previousPaid);
  const chargeAmount =
    balanceOnly && currentMatch.status === "part-paid" ? remainingDue : feeSplit.checkoutAmount;

  if (chargeAmount < 100) {
    return jsonResponse(
      { error: "Paystack payment links require an order total of at least ₦100." },
      400,
    );
  }

  const slug = storefront?.slug || "shop";
  const orderNum = orderNumber ?? (await getNextOrderNumberForUser(user.id));
  const reference = `OJA-${orderNum}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
  const reqUrl = new URL(request.url);
  const callbackUrl = storefront?.published
    ? `${reqUrl.origin}/shop/${encodeURIComponent(slug)}?reference=${encodeURIComponent(reference)}`
    : `${reqUrl.origin}/payments?reference=${encodeURIComponent(reference)}`;

  const payerEmail = resolvePublicPayerEmail(customerEmail, slug, orderNum);
  const subaccountCode = payoutCheck.account.subaccountCode;
  const isPartialCharge = balanceOnly && chargeAmount < feeSplit.checkoutAmount;
  const platformFeeNaira = isPartialCharge
    ? Math.min(
        Math.round(chargeAmount * (DEFAULT_PLATFORM_FEE_PERCENT / 100)),
        feeSplit.platformFee,
      )
    : feeSplit.platformFee;

  const psBody: Record<string, unknown> = {
    email: payerEmail,
    amount: chargeAmount * 100,
    currency: payoutCheck.account.currency,
    reference,
    callback_url: callbackUrl,
    ...buildPaystackSubaccountFields({
      subaccountCode,
      chargeAmountNaira: chargeAmount,
      platformFeeNaira,
    }),
    metadata: {
      slug,
      userId: user.id,
      orderKey: key,
      orderId: orderId ?? "",
      orderNumber: orderNum,
      customerName,
      customerPhone,
      orderAmount,
      customerFeeShare: feeSplit.customerFeeShare,
      sellerFeeShare: feeSplit.sellerFeeShare,
      balanceOnly: Boolean(balanceOnly),
    },
  };

  try {
    const psRes = await fetch("https://api.paystack.co/transaction/initialize", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${paystackKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(psBody),
    });
    const psJson = (await psRes.json()) as {
      status?: boolean;
      message?: string;
      data?: { authorization_url?: string };
    };
    if (!psRes.ok || !psJson.status || !psJson.data?.authorization_url) {
      return jsonResponse({ error: psJson.message || "Could not initialize Paystack link." }, 502);
    }

    const paymentUrl = psJson.data.authorization_url;
    const nowIso = new Date().toISOString();
    const expiresAt = new Date(Date.now() + 48 * 3600 * 1000).toISOString();
    const businessName = profileRes.data?.business_name || storefront?.businessName || "Oja Store";

    const documentToken = createDocumentToken({
      userId: user.id,
      key: orderId ? `ord:${orderId}` : key,
      orderNumber: orderNum,
    });
    const invoicePath = `/doc/${encodeURIComponent(documentToken)}?type=invoice`;
    const receiptPath = `/doc/${encodeURIComponent(retypeDocumentToken(documentToken, "receipt"))}?type=receipt`;
    const invoiceUrl = `${reqUrl.origin}${invoicePath}`;

    // Store fresh reference on pendingOrders so public callback & webhook resolve immediately
    await addPendingOrder({
      id: `pay_${crypto.randomUUID()}`,
      slug,
      userId: user.id,
      orderNumber: orderNum,
      customerName,
      customerPhone,
      ...(customerEmail ? { customerEmail } : {}),
      deliveryAddress: ordersWs.records[key]?.deliveryAddress || "",
      itemsSummary,
      total: orderAmount,
      status: "awaiting",
      channel,
      paymentReference: reference,
      paymentUrl,
      createdAt: nowIso,
      syncedToSupabase: true,
    });

    const nextStatus = currentMatch.status === "part-paid" ? "part-paid" : "awaiting";
    const savedRec: PaymentRecord = {
      key,
      ...(orderId ? { orderId } : {}),
      orderNumber: orderNum,
      customerName,
      customerPhone,
      customerEmail,
      channel,
      itemsSummary,
      orderAmount,
      platformFee: feeSplit.platformFee,
      providerFee: feeSplit.providerFee,
      customerFeeShare: feeSplit.customerFeeShare,
      sellerFeeShare: feeSplit.sellerFeeShare,
      checkoutAmount: feeSplit.checkoutAmount,
      netSettlement: feeSplit.netSettlement,
      subaccountCode,
      reference,
      paymentUrl,
      expiresAt,
      amountPaid: existingTx?.amountPaid ?? 0,
      status: nextStatus,
      paystackStatus: "pending",
      paystackChannel: existingTx?.paystackChannel || "",
      ...(existingTx?.paidAt ? { paidAt: existingTx.paidAt } : {}),
      receiptSent: existingTx?.receiptSent ?? false,
      ...(existingTx?.receiptSentAt ? { receiptSentAt: existingTx.receiptSentAt } : {}),
      receiptMessage: existingTx?.receiptMessage || "",
      receiptChannel: existingTx?.receiptChannel || "",
      nudgeDraft: buildPaymentNudgeMessage({
        businessName,
        customerName,
        orderNumber: orderNum,
        itemsSummary,
        status: nextStatus,
        checkoutAmount: feeSplit.checkoutAmount,
        amountPaid: existingTx?.amountPaid ?? 0,
        paymentUrl,
        invoiceUrl,
      }),
      ...(existingTx?.lastNudgeAt ? { lastNudgeAt: existingTx.lastNudgeAt } : {}),
      settlementStatus: existingTx?.settlementStatus ?? "pending",
      settlementBatchId: existingTx?.settlementBatchId || "",
      ...(existingTx?.settledAt ? { settledAt: existingTx.settledAt } : {}),
      refundStatus: existingTx?.refundStatus ?? "none",
      refundAmount: existingTx?.refundAmount ?? 0,
      refundReference: existingTx?.refundReference || "",
      refundReason: existingTx?.refundReason || "",
      ...(existingTx?.refundedAt ? { refundedAt: existingTx.refundedAt } : {}),
      createdAt: existingTx?.createdAt || nowIso,
      updatedAt: nowIso,
    };

    await updateTenantPaymentsWorkspace(user.id, (cur) => ({
      ...cur,
      transactions: { ...cur.transactions, [key]: savedRec },
    }));

    return jsonResponse({
      record: savedRec,
      paymentUrl,
      reference,
      documentToken,
      invoicePath,
      receiptPath,
    });
  } catch (err) {
    console.error("[payments/link]", err);
    return jsonResponse({ error: "Could not reach Paystack to generate link." }, 502);
  }
}

async function handleVerifyOrderPayment(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  const db = getUserScopedSupabaseClient(request);
  if (!user || !db) return jsonResponse({ error: "Authentication required." }, 401);

  const paystackKey = process.env["PAYSTACK_SECRET_KEY"]?.trim();
  if (!paystackKey) {
    return jsonResponse(
      { error: "PAYSTACK_SECRET_KEY is not configured in Settings > Secrets." },
      503,
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON payload." }, 400);
  }

  const parsed = VerifyOrderPaymentSchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse({ error: "Invalid verification request." }, 400);
  }

  // A caller may only verify a persisted intent in their own workspace. Never create
  // a financial record from a caller-supplied reference before this proof exists.
  const pws = await getTenantPaymentsWorkspace(user.id);
  const storedRec = pws.transactions[parsed.data.key];
  if (!storedRec || !storedRec.reference) {
    return jsonResponse({ error: "Generate a Paystack payment link first before verifying." }, 409);
  }

  const ref = storedRec.reference;
  if (parsed.data.reference && parsed.data.reference !== ref) {
    return jsonResponse({ error: "Payment reference does not match this payment intent." }, 409);
  }

  const keyOrderId = parsed.data.key.startsWith("ord:") ? parsed.data.key.slice(4) : "";
  const orderId = storedRec.orderId || keyOrderId;
  if (keyOrderId && storedRec.orderId && keyOrderId !== storedRec.orderId) {
    return jsonResponse({ error: "Payment intent belongs to a different order." }, 409);
  }

  if (orderId) {
    const { data: ord, error: orderError } = await db
      .from("orders")
      .select("id,order_number,total")
      .eq("id", orderId)
      .maybeSingle();
    if (orderError || !ord) {
      return jsonResponse({ error: "Order not found in your workspace." }, 404);
    }
    if (storedRec.orderNumber !== undefined && ord.order_number !== storedRec.orderNumber) {
      return jsonResponse({ error: "Payment intent belongs to a different order." }, 409);
    }
    if (ord.total !== storedRec.orderAmount) {
      return jsonResponse({ error: "Order total does not match this payment intent." }, 409);
    }
  }

  try {
    const check = await verifyPaystackReferenceAgainstIntent({
      reference: ref,
      paystackKey,
      expectedUserId: user.id,
      expectedKey: storedRec.key,
    });
    if (!check.ok) {
      if (check.status === 404) {
        return jsonResponse({ error: "Transaction does not belong to your workspace." }, 403);
      }
      return jsonResponse({ error: check.error }, check.status);
    }
    const psJson = { data: check.data };

    const paystackStatus = psJson.data.status || "pending";
    const amountPaidNaira = Math.round((psJson.data.amount ?? 0) / 100);
    const outcome = await recordPaystackVerificationOutcome({
      reference: ref,
      expectedUserId: user.id,
      expectedPaymentKey: storedRec.key,
      amountPaidNaira: paystackStatus === "success" ? amountPaidNaira : 0,
      paystackStatus,
      paystackChannel: psJson.data.channel,
      paidAt: psJson.data.paid_at,
    });

    // Defense in depth: the storage layer repeats the owner/key check before writing.
    if (!outcome || outcome.userId !== user.id || outcome.paymentRecord.key !== storedRec.key) {
      return jsonResponse({ error: "Transaction does not belong to your workspace." }, 403);
    }

    const finalRec = await syncPaymentOutcomeToSupabaseAndReceipt({
      userId: user.id,
      paymentRecord: outcome.paymentRecord,
      autoSendReceipt: outcome.autoSendReceipt,
      userDb: db,
      origin: new URL(request.url).origin,
    });

    if (
      (finalRec.status === "confirmed" || finalRec.status === "overpaid") &&
      finalRec.channel.toLowerCase().includes("instagram")
    ) {
      const tenantCh = await getTenantChannels(user.id);
      const igRes = await resolveTenantExternalContact({
        userId: user.id,
        channelOrProvider: "instagram",
        assetId: finalRec.assetId || getConnectedChannelAssetId(tenantCh, "instagram"),
        customerIdentityId: finalRec.customerIdentityId,
        conversationId: finalRec.conversationId,
        explicitRecipientId: finalRec.externalCustomerId,
        customerName: finalRec.customerName,
      });
      const igSid = igRes.status === "resolved" ? igRes.recipientId : undefined;
      await enqueueAndDispatchIgConversionEvent({
        userId: user.id,
        eventName: "Purchase",
        eventId: `sb_purchase_${finalRec.reference}`,
        orderId: finalRec.orderId,
        orderNumber: finalRec.orderNumber,
        psidOrIgSid: igSid,
        valueNgn: finalRec.amountPaid || finalRec.orderAmount,
        currency: (psJson.data.currency || "NGN").toUpperCase(),
      }).catch(() => undefined);
    }

    return jsonResponse({ record: finalRec, paystackStatus });
  } catch (err) {
    console.error("[payments/verify-order]", err);
    return jsonResponse({ error: "Could not reach Paystack verification endpoint." }, 502);
  }
}

async function handleSendPaymentNudgeOrReceipt(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  const db = getUserScopedSupabaseClient(request);
  if (!user || !db) return jsonResponse({ error: "Authentication required." }, 401);

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON payload." }, 400);
  }

  const parsed = SendPaymentNudgeSchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse({ error: "Invalid nudge or receipt payload." }, 400);
  }

  const {
    key,
    kind,
    message,
    conversationId: reqConvoId,
    customerIdentityId: reqIdentityId,
  } = parsed.data;
  const pws = await getTenantPaymentsWorkspace(user.id);
  let rec = pws.transactions[key];
  let customerPhone = rec?.customerPhone ?? "";
  let customerName = rec?.customerName ?? "";
  let orderNumber = rec?.orderNumber;
  const effectiveIdentityId = reqIdentityId || rec?.customerIdentityId;

  if (!rec && key.startsWith("ord:")) {
    const id = key.slice(4);
    const { data: ord } = await db.from("orders").select("*").eq("id", id).maybeSingle();
    if (!ord) return jsonResponse({ error: "Order not found." }, 404);
    customerName = ord.customer_name;
    orderNumber = ord.order_number;
    if (effectiveIdentityId) {
      const boundIdentity = await getTenantCustomerIdentityById(user.id, effectiveIdentityId);
      if (boundIdentity?.phone) customerPhone = boundIdentity.phone;
    }
    if (!customerPhone) {
      const { data: custMatches } = await db
        .from("customers")
        .select("phone")
        .ilike("name", ord.customer_name.trim())
        .limit(5);
      const distinctPhones = Array.from(
        new Set(
          (custMatches ?? [])
            .map((c) => normalizeNigerianWhatsApp(c.phone || "") || (c.phone || "").trim())
            .filter(Boolean),
        ),
      );
      if (distinctPhones.length > 1) {
        return jsonResponse(
          {
            error: `Blocked to prevent misrouting: ${distinctPhones.length} distinct phone numbers belong to customers named "${ord.customer_name}". Pass a customerIdentityId or link the payment record directly.`,
            code: "ambiguous_customer_identity",
            candidateCount: distinctPhones.length,
          },
          409,
        );
      }
      customerPhone = distinctPhones[0] ?? "";
    }
  } else if (!rec) {
    return jsonResponse({ error: "Payment record not found." }, 404);
  }

  const waSend = await sendWhatsAppCloudTextForUser(user.id, customerPhone, message);
  const whatsappUrl = waSend.waDigits
    ? `https://wa.me/${waSend.waDigits}?text=${encodeURIComponent(message)}`
    : null;

  const now = new Date().toISOString();

  // Log in Inbox & follow_ups (prefer bound conversationId/customerIdentityId; never guess among same-name threads)
  try {
    let targetConvoId =
      reqConvoId ||
      rec?.conversationId ||
      (effectiveIdentityId
        ? await findConversationIdForCustomerIdentity(user.id, effectiveIdentityId)
        : null) ||
      "";
    if (!targetConvoId) {
      const { data: convoMatches } = await db
        .from("conversations")
        .select("id")
        .ilike("customer_name", customerName.trim())
        .order("updated_at", { ascending: false })
        .limit(2);
      if ((convoMatches ?? []).length === 1) {
        targetConvoId = convoMatches![0]!.id;
      }
    }

    if (targetConvoId) {
      await db.from("messages").insert({
        user_id: user.id,
        conversation_id: targetConvoId,
        sender: "you",
        body: message,
      });
    }

    await db.from("follow_ups").insert({
      user_id: user.id,
      customer_name: customerName,
      kind: kind === "receipt" ? "Payment receipt" : "Payment nudge",
      message,
      status: waSend.sent || Boolean(whatsappUrl) ? "sent" : "draft",
    });
  } catch {
    // Non-fatal mirror
  }

  // Persist update in paymentWorkspaces & ordersWorkspaces
  await updateTenantPaymentsWorkspace(user.id, (cur) => {
    const existing = cur.transactions[key] ?? rec;
    if (!existing) return cur;
    const updated: PaymentRecord =
      kind === "receipt"
        ? {
            ...existing,
            receiptSent: true,
            receiptSentAt: now,
            receiptMessage: message,
            receiptChannel: waSend.sent ? "WhatsApp" : "WhatsApp link",
            updatedAt: now,
          }
        : {
            ...existing,
            nudgeDraft: message,
            lastNudgeAt: now,
            updatedAt: now,
          };
    rec = updated;
    return {
      ...cur,
      transactions: { ...cur.transactions, [key]: updated },
    };
  });

  if (key.startsWith("ord:")) {
    await updateTenantOrdersWorkspace(user.id, (cur) => {
      const ordRec = cur.records[key];
      if (!ordRec) return cur;
      return {
        ...cur,
        records: {
          ...cur.records,
          [key]: {
            ...ordRec,
            lastReminderAt: kind === "nudge" ? now : ordRec.lastReminderAt,
            timeline: [
              createTimelineEvent(
                "follow_up",
                kind === "receipt"
                  ? `Payment receipt sent for ${orderNumber ? `#${orderNumber}` : "order"}`
                  : `Payment nudge sent for ${orderNumber ? `#${orderNumber}` : "order"}`,
                "seller",
                now,
              ),
              ...ordRec.timeline,
            ].slice(0, 120),
            updatedAt: now,
          },
        },
      };
    });
  }

  return jsonResponse({
    ok: true,
    sentViaCloudApi: waSend.sent,
    cloudApiConfigured: waSend.cloudApiConfigured,
    ...(waSend.error ? { cloudApiError: waSend.error } : {}),
    whatsappUrl,
    record: rec ?? null,
  });
}

async function handleGetPaystackBanks(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  const paystackKey = process.env["PAYSTACK_SECRET_KEY"]?.trim();
  if (!paystackKey) {
    return jsonResponse({ banks: NIGERIAN_BANK_DIRECTORY, source: "directory" });
  }

  try {
    const res = await fetch("https://api.paystack.co/bank?currency=NGN&perPage=100", {
      headers: { Authorization: `Bearer ${paystackKey}` },
    });
    const json = (await res.json()) as {
      status?: boolean;
      data?: Array<{ name?: string; code?: string }>;
    };
    if (res.ok && json.status && Array.isArray(json.data) && json.data.length > 0) {
      const banks: PaystackBankOption[] = json.data
        .filter((b): b is { name: string; code: string } => Boolean(b.name && b.code))
        .map((b) => ({ name: b.name, code: b.code }));
      return jsonResponse({ banks, source: "paystack" });
    }
  } catch {
    // Fall back to curated Nigerian bank directory
  }

  return jsonResponse({ banks: NIGERIAN_BANK_DIRECTORY, source: "directory" });
}

async function handleConnectPaystackSubaccount(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON payload." }, 400);
  }

  const parsed = ConnectPaystackSubaccountSchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse(
      { error: parsed.error.issues[0]?.message || "Invalid subaccount setup details." },
      400,
    );
  }

  const input = parsed.data;
  const paystackKey = process.env["PAYSTACK_SECRET_KEY"]?.trim();
  if (!paystackKey) {
    return jsonResponse(
      { error: "Paystack must be configured before a payout account can be verified." },
      503,
    );
  }
  if (!(await checkRateLimit(`payout-step-up:${user.id}`, 5, 15 * 60_000))) {
    return jsonResponse(
      { error: "Too many payout change attempts. Wait 15 minutes and try again." },
      429,
    );
  }

  const currentSettings = await getTenantSettingsWorkspace(user.id);
  const { url: supabaseUrl, key: supabaseKey } = getSupabasePublicConfig();
  let stepUpVerifiedAt: string;
  try {
    stepUpVerifiedAt = await verifyMerchantPasswordStepUp({
      userId: user.id,
      email: user.email,
      impersonated: Boolean(user.impersonatedBy),
      password: input.currentPassword,
      supabaseUrl,
      supabaseKey,
    });
  } catch (error) {
    return payoutAccountErrorResponse(error);
  }

  if (input.mode === "link") {
    const code = (input.existingSubaccountCode || "").trim();
    const accountNumber = (input.accountNumber || "").replace(/\D/g, "");
    const businessName = (input.businessName || "").trim();
    if (!/^ACCT_[A-Za-z0-9]+$/.test(code)) {
      return jsonResponse(
        { error: "Enter a valid Paystack Subaccount code (starts with ACCT_)." },
        400,
      );
    }
    if (!/^\d{10}$/.test(accountNumber) || businessName.length < 2) {
      return jsonResponse(
        {
          error:
            "Enter the exact settlement business name and 10-digit account number registered on this Paystack subaccount.",
        },
        400,
      );
    }

    try {
      await assertSubaccountNotOwnedByAnotherMerchant({ userId: user.id, subaccountCode: code });
    } catch (error) {
      return payoutAccountErrorResponse(error);
    }

    let remoteData: PaystackSubaccountEvidence | undefined;
    try {
      const res = await fetch(`https://api.paystack.co/subaccount/${encodeURIComponent(code)}`, {
        headers: { Authorization: `Bearer ${paystackKey}` },
      });
      const json = (await res.json()) as {
        status?: boolean;
        message?: string;
        data?: PaystackSubaccountEvidence;
      };
      if (!res.ok || !json.status || !json.data) {
        return jsonResponse(
          { error: json.message || "Paystack could not verify this subaccount." },
          res.status === 404 ? 404 : 502,
        );
      }
      remoteData = json.data;
    } catch {
      return jsonResponse(
        {
          error:
            "Paystack verification is unavailable. No payout details were saved and online checkout remains disabled.",
        },
        502,
      );
    }

    const verification = validatePaystackSubaccountEvidence(remoteData, {
      subaccountCode: code,
      accountNumber,
      businessName,
      bankName: input.bankName,
    });
    if (!verification.ok) {
      return jsonResponse(
        { error: verification.error, code: "PAYOUT_OWNERSHIP_MISMATCH" },
        verification.ownershipMismatch ? 409 : 502,
      );
    }

    try {
      const verified = {
        ...verification.value,
        bankName:
          NIGERIAN_BANK_DIRECTORY.find((bank) => bank.code === verification.value.bankCode)?.name ||
          verification.value.bankName,
      };
      const updated = await activateVerifiedMerchantPayoutAccount({
        userId: user.id,
        verified,
        stepUpVerifiedAt,
        currentSettings,
        payoutSchedule: input.payoutSchedule,
        autoSendReceipt: input.autoSendReceipt,
      });
      return jsonResponse({
        payments: updated.payments,
        subaccountCode: verified.subaccountCode,
        verificationStatus: "verified",
        notificationCreated: true,
      });
    } catch (error) {
      return payoutAccountErrorResponse(error);
    }
  }

  const cleanAcctNum = (input.accountNumber || "").replace(/\D/g, "");
  const bizName = (input.businessName || "").trim();
  if (!/^\d{10}$/.test(cleanAcctNum)) {
    return jsonResponse({ error: "Enter a valid 10-digit Nigerian bank account number." }, 400);
  }
  if (!input.bankCode) {
    return jsonResponse({ error: "Select your settlement bank." }, 400);
  }
  if (bizName.length < 2) {
    return jsonResponse({ error: "Enter the settlement business name." }, 400);
  }

  let createdData: PaystackSubaccountEvidence;
  try {
    const psRes = await fetch("https://api.paystack.co/subaccount", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${paystackKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        business_name: bizName,
        settlement_bank: input.bankCode,
        account_number: cleanAcctNum,
        percentage_charge: DEFAULT_PLATFORM_FEE_PERCENT,
        description: `Selliboo merchant subaccount for ${bizName}`,
      }),
    });
    const psJson = (await psRes.json()) as {
      status?: boolean;
      message?: string;
      data?: PaystackSubaccountEvidence;
    };
    if (!psRes.ok || !psJson.status || !psJson.data?.subaccount_code) {
      return jsonResponse(
        { error: psJson.message || "Paystack could not verify and create this subaccount." },
        502,
      );
    }
    createdData = psJson.data;
  } catch {
    return jsonResponse(
      { error: "Could not connect to Paystack. No local payout destination was activated." },
      502,
    );
  }

  const code = (createdData.subaccount_code || "").trim();
  const verification = validatePaystackSubaccountEvidence(createdData, {
    subaccountCode: code,
    accountNumber: cleanAcctNum,
    businessName: bizName,
    bankCode: input.bankCode,
    bankName: input.bankName,
  });
  if (!verification.ok) {
    return jsonResponse(
      { error: verification.error, code: "PAYOUT_OWNERSHIP_MISMATCH" },
      verification.ownershipMismatch ? 409 : 502,
    );
  }

  try {
    await assertSubaccountNotOwnedByAnotherMerchant({
      userId: user.id,
      subaccountCode: verification.value.subaccountCode,
    });
    const verified = {
      ...verification.value,
      bankName:
        NIGERIAN_BANK_DIRECTORY.find((bank) => bank.code === verification.value.bankCode)?.name ||
        verification.value.bankName,
    };
    const updated = await activateVerifiedMerchantPayoutAccount({
      userId: user.id,
      verified,
      stepUpVerifiedAt,
      currentSettings,
      payoutSchedule: input.payoutSchedule,
      autoSendReceipt: input.autoSendReceipt,
    });
    return jsonResponse({
      payments: updated.payments,
      subaccountCode: verified.subaccountCode,
      verificationStatus: "verified",
      notificationCreated: true,
    });
  } catch (error) {
    return payoutAccountErrorResponse(error);
  }
}

type PaystackRefundListItem = {
  id?: number | string;
  amount?: number;
  status?: string;
  transaction_reference?: string;
  transaction?: { reference?: string } | number | string;
};

function mapPaystackRefundStatus(status: string | undefined): "processed" | "failed" | "pending" {
  const s = (status || "").toLowerCase();
  if (s === "processed") return "processed";
  if (s === "failed") return "failed";
  return "pending";
}

const REFUND_RECONCILE_AFTER_MS = 60_000;
const REFUND_GIVE_UP_AFTER_MS = 24 * 3600_000;

/**
 * Resolves refunds whose Paystack reply was lost (or whose webhook never came) by reading
 * Paystack's own refund list and feeding each match through the same ledger gate as webhooks.
 */
async function reconcileOpenRefunds(userId: string, paymentKey: string, paystackKey: string): Promise<void> {
  const ledger = getRefundLedgerStore();
  const open = await ledger.listOpen(userId, paymentKey);
  const now = Date.now();
  const due = open.filter((r) => now - Date.parse(r.createdAt) >= REFUND_RECONCILE_AFTER_MS);
  if (due.length === 0) return;
  const reference = due[0]?.transactionReference ?? "";
  let items: PaystackRefundListItem[] = [];
  try {
    const res = await fetch(
      `https://api.paystack.co/refund?reference=${encodeURIComponent(reference)}&perPage=100`,
      { headers: { Authorization: `Bearer ${paystackKey}` } },
    );
    const json = (await res.json().catch(() => null)) as { status?: boolean; data?: PaystackRefundListItem[] } | null;
    if (!res.ok || !json?.status || !Array.isArray(json.data)) return;
    items = json.data.filter((it) => {
      const txRef =
        it.transaction_reference ??
        (typeof it.transaction === "object" ? it.transaction?.reference : undefined);
      return !txRef || txRef.toLowerCase() === reference.toLowerCase();
    });
  } catch (err) {
    console.error("[payments/refund/reconcile]", err);
    return;
  }
  for (const row of due) {
    const match = row.providerRefundId
      ? items.find((it) => String(it.id) === row.providerRefundId)
      : items.find((it) => Math.round((it.amount ?? 0) / 100) === row.amount && it.id !== undefined);
    if (match?.id !== undefined) {
      await applyPaystackRefundEvent({
        reference: row.transactionReference,
        providerRefundId: String(match.id),
        amount: row.amount,
        status: mapPaystackRefundStatus(match.status),
      });
    } else if (!row.providerRefundId && now - Date.parse(row.createdAt) >= REFUND_GIVE_UP_AFTER_MS) {
      const failure = "Paystack has no record of this refund request.";
      await ledger.recordSubmission({ refundId: row.id, result: "rejected", failure });
      await markRefundAttemptFailed(userId, paymentKey, row.id, failure);
    }
  }
}

/** Payment-record writes for one attempt only touch it while that attempt is still current. */
async function updateRefundAttempt(
  userId: string,
  paymentKey: string,
  attemptRef: string,
  patch: (rec: PaymentRecord) => PaymentRecord,
): Promise<PaymentRecord | undefined> {
  let written: PaymentRecord | undefined;
  await updateTenantPaymentsWorkspace(userId, (cur) => {
    const rec = cur.transactions[paymentKey];
    if (!rec || rec.refundReference !== attemptRef || rec.refundStatus !== "requested") return cur;
    written = patch(rec);
    return { ...cur, transactions: { ...cur.transactions, [paymentKey]: written } };
  });
  return written;
}

async function markRefundAttemptFailed(userId: string, paymentKey: string, ledgerId: string, failure: string) {
  await updateRefundAttempt(userId, paymentKey, `RFND-${ledgerId}`, (rec) => ({
    ...rec,
    refundStatus: "failed",
    refundPendingAmount: 0,
    refundFailureReason: failure.slice(0, 300),
    updatedAt: new Date().toISOString(),
  }));
}

async function handleIssuePaymentRefund(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  const db = getUserScopedSupabaseClient(request);
  if (!user || !db) return jsonResponse({ error: "Authentication required." }, 401);

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON payload." }, 400);
  }

  const parsed = IssuePaymentRefundSchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse(
      { error: parsed.error.issues[0]?.message || "Invalid refund request." },
      400,
    );
  }

  const { key, refundType, amount, reason } = parsed.data;
  const paystackKey = process.env["PAYSTACK_SECRET_KEY"]?.trim();
  if (!paystackKey) {
    return jsonResponse({ error: "Paystack is not configured; no refund was recorded." }, 503);
  }

  const ledger = getRefundLedgerStore();
  try {
    await reconcileOpenRefunds(user.id, key, paystackKey);
  } catch (err) {
    console.error("[payments/refund] reconcile", err);
  }

  const pws = await getTenantPaymentsWorkspace(user.id);
  const existing = pws.transactions[key];
  if (!existing) return jsonResponse({ error: "Payment record not found." }, 404);
  if (!existing.reference) {
    return jsonResponse(
      { error: "This payment has no Paystack reference. Use manual order reconciliation instead." },
      409,
    );
  }

  // In-flight states are left to the ledger, which answers duplicates and concurrent attempts.
  const validation = validateRefundRequest(existing, { amount, refundType });
  if (!validation.ok && existing.refundStatus !== "pending" && existing.refundStatus !== "requested") {
    return jsonResponse({ error: validation.error }, 409);
  }

  // Without a client key, identical submissions within the same minute are one request.
  const idempotencyKey =
    parsed.data.idempotencyKey ||
    `auto:${key}:${amount}:${existing.refundAmount}:${Math.floor(Date.now() / 60_000)}`;

  let reservation: ReserveRefundResult;
  try {
    reservation = await ledger.reserve({
      userId: user.id,
      paymentKey: key,
      amount,
      idempotencyKey,
      reason,
      payment: {
        amountPaid: existing.amountPaid,
        refundAmount: existing.refundAmount,
        reference: existing.reference,
      },
    });
  } catch (err) {
    console.error("[payments/refund] reserve", err);
    return jsonResponse({ error: "Refunds are temporarily unavailable; nothing was submitted." }, 503);
  }

  if (reservation.outcome === "duplicate") {
    const r = reservation.refund;
    const current = (await getTenantPaymentsWorkspace(user.id)).transactions[key];
    if (r.status === "failed") {
      return jsonResponse({ error: r.failureReason || "This refund request failed.", record: current }, 409);
    }
    if (r.status === "reserved") {
      return jsonResponse(
        { error: "This refund is already being submitted.", retrySameRequest: true, record: current },
        409,
      );
    }
    return jsonResponse(
      {
        record: current,
        paystackSynced: r.status !== "unknown",
        refundReference: r.providerRefundId ? `PS-RFND-${r.providerRefundId}` : `RFND-${r.id}`,
        confirmationStatus: r.status === "processed" ? "processed" : r.status === "unknown" ? "unknown" : "pending",
        duplicate: true,
      },
      r.status === "processed" ? 200 : 202,
    );
  }

  if (reservation.outcome === "rejected") {
    const messages: Record<typeof reservation.code, string> = {
      PAYMENT_NOT_FOUND: "Payment record not found.",
      REFUND_IN_FLIGHT: "A refund is already awaiting Paystack confirmation.",
      PAYMENT_NOT_REFUNDABLE: "Only provider-confirmed payments can be refunded online.",
      REFUND_EXCEEDS_REMAINING: `Refund amount exceeds the remaining refundable balance of ₦${(reservation.remaining ?? 0).toLocaleString("en-US")}.`,
    };
    return jsonResponse({ error: messages[reservation.code] }, reservation.code === "PAYMENT_NOT_FOUND" ? 404 : 409);
  }

  const reserved = reservation.refund;
  if (refundType === "full" && reservation.remaining !== 0) {
    await ledger.recordSubmission({ refundId: reserved.id, result: "rejected", failure: "Full refund must equal the remaining balance." });
    return jsonResponse(
      { error: `A full refund must equal the remaining balance of ₦${(reservation.remaining + amount).toLocaleString("en-US")}.` },
      409,
    );
  }

  const attemptRef = `RFND-${reserved.id}`;
  const requestedAt = new Date().toISOString();
  const requestedRec: PaymentRecord = {
    ...existing,
    refundStatus: "requested",
    refundPendingAmount: amount,
    refundReference: attemptRef,
    refundReason: reason,
    refundFailureReason: "",
    updatedAt: requestedAt,
  };
  await updateTenantPaymentsWorkspace(user.id, (cur) => ({
    ...cur,
    transactions: { ...cur.transactions, [key]: requestedRec },
  }));

  const addOrderEvent = async (flag: PaymentRecord["refundStatus"], message: string) => {
    await updateTenantOrdersWorkspace(user.id, (cur) => {
      const ordRec = cur.records[key];
      if (!ordRec) return cur;
      return {
        ...cur,
        records: {
          ...cur.records,
          [key]: {
            ...ordRec,
            refundFlag: flag,
            refundAmount: ordRec.refundAmount,
            refundNote: reason,
            timeline: [
              createTimelineEvent("refund", message, "seller", new Date().toISOString()),
              ...ordRec.timeline,
            ].slice(0, 120),
            updatedAt: new Date().toISOString(),
          },
        },
      };
    });
  };
  await addOrderEvent(
    "requested",
    `Refund requested (${formatNaira(amount)}); awaiting Paystack submission: ${reason}`,
  );

  let rRes: Response;
  let rJson: { status?: boolean; message?: string; data?: { id?: number | string; status?: string } } | null;
  try {
    rRes = await fetch("https://api.paystack.co/refund", {
      method: "POST",
      headers: { Authorization: `Bearer ${paystackKey}`, "content-type": "application/json" },
      body: JSON.stringify({ transaction: existing.reference, amount: amount * 100, merchant_note: reason }),
    });
    rJson = (await rRes.json().catch(() => null)) as typeof rJson;
  } catch (err) {
    // The request may or may not have reached Paystack: hold the balance and reconcile later.
    const failure = err instanceof Error ? err.message : "Paystack could not be reached.";
    await ledger.recordSubmission({ refundId: reserved.id, result: "unknown", failure });
    const held = await updateRefundAttempt(user.id, key, attemptRef, (rec) => ({
      ...rec,
      refundStatus: "pending",
      updatedAt: new Date().toISOString(),
    }));
    await addOrderEvent("pending", `Paystack reply lost (${formatNaira(amount)}); refund held for reconciliation.`);
    return jsonResponse(
      {
        record: held ?? (await getTenantPaymentsWorkspace(user.id)).transactions[key],
        paystackSynced: false,
        refundReference: attemptRef,
        confirmationStatus: "unknown",
      },
      202,
    );
  }

  const definitiveRejection = rRes.status >= 400 && rRes.status < 500 && rJson?.status === false;
  if (!rRes.ok || !rJson?.status || !rJson.data?.id) {
    const failure = rJson?.message || "Paystack did not accept the refund request.";
    if (definitiveRejection) {
      const row = await ledger.recordSubmission({ refundId: reserved.id, result: "rejected", failure });
      if (row.status === "failed") {
        await markRefundAttemptFailed(user.id, key, reserved.id, failure);
        await addOrderEvent("failed", `Paystack refund not accepted: ${failure}`);
        return jsonResponse(
          { error: failure, record: (await getTenantPaymentsWorkspace(user.id)).transactions[key], paystackSynced: false },
          502,
        );
      }
    } else {
      await ledger.recordSubmission({ refundId: reserved.id, result: "unknown", failure });
      await updateRefundAttempt(user.id, key, attemptRef, (rec) => ({ ...rec, refundStatus: "pending", updatedAt: new Date().toISOString() }));
    }
    return jsonResponse(
      {
        record: (await getTenantPaymentsWorkspace(user.id)).transactions[key],
        paystackSynced: false,
        refundReference: attemptRef,
        confirmationStatus: "unknown",
      },
      202,
    );
  }

  const providerRefundId = String(rJson.data.id);
  const row = await ledger.recordSubmission({ refundId: reserved.id, result: "accepted", providerRefundId });
  const refundReference = `PS-RFND-${row.providerRefundId ?? providerRefundId}`;
  if (row.status === "processed" || row.status === "failed") {
    // The webhook won the race and already reconciled this refund.
    return jsonResponse(
      {
        record: (await getTenantPaymentsWorkspace(user.id)).transactions[key],
        paystackSynced: true,
        refundReference,
        confirmationStatus: row.status === "processed" ? "processed" : "pending",
      },
      row.status === "processed" ? 200 : 202,
    );
  }
  const pendingRec = await updateRefundAttempt(user.id, key, attemptRef, (rec) => ({
    ...rec,
    refundStatus: "pending",
    refundReference,
    refundPendingAmount: amount,
    updatedAt: new Date().toISOString(),
  }));
  await addOrderEvent(
    "pending",
    `Paystack accepted refund (${formatNaira(amount)}); confirmation pending: ${reason}`,
  );
  return jsonResponse(
    {
      record: pendingRec ?? (await getTenantPaymentsWorkspace(user.id)).transactions[key],
      paystackSynced: true,
      refundReference,
      confirmationStatus: "pending",
      remainingRefundable: reservation.remaining,
    },
    202,
  );
}

async function handleReconcilePaymentRefunds(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);
  const paystackKey = process.env["PAYSTACK_SECRET_KEY"]?.trim();
  if (!paystackKey) return jsonResponse({ error: "Paystack is not configured." }, 503);
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON payload." }, 400);
  }
  const parsed = z.object({ key: z.string().trim().min(1).max(140) }).safeParse(body);
  if (!parsed.success) return jsonResponse({ error: "Invalid reconcile request." }, 400);
  const record = (await getTenantPaymentsWorkspace(user.id)).transactions[parsed.data.key];
  if (!record) return jsonResponse({ error: "Payment record not found." }, 404);
  try {
    await reconcileOpenRefunds(user.id, parsed.data.key, paystackKey);
    const open = await getRefundLedgerStore().listOpen(user.id, parsed.data.key);
    const after = (await getTenantPaymentsWorkspace(user.id)).transactions[parsed.data.key];
    return jsonResponse({ record: after ?? null, openRefunds: open.length });
  } catch (err) {
    console.error("[payments/refund/reconcile]", err);
    return jsonResponse({ error: "Could not check this refund with Paystack right now." }, 503);
  }
}

type DocumentAccessGrant = {
  verified: { u: string; k: string; n?: number | undefined };
  owner: boolean;
  allowedTypes: DocumentType[];
};

/** Owner session sees every type; everyone else needs a valid, unrevoked, type-bound link. */
async function resolveDocumentAccess(
  request: Request,
  token: string,
  requestedType: DocumentType | null,
): Promise<DocumentAccessGrant | Response> {
  if (request.headers.get("authorization")) {
    const peek = peekDocumentToken(token);
    const user = peek ? await verifySupabaseUser(request) : null;
    if (peek && user && user.id === peek.u) {
      return {
        verified: { u: peek.u, k: peek.k, ...(peek.n !== undefined ? { n: peek.n } : {}) },
        owner: true,
        allowedTypes: ["invoice", "receipt"],
      };
    }
  }
  let res;
  try {
    res = await checkDocumentAccess(token, requestedType);
  } catch (err) {
    if (err instanceof DocumentLinksUnavailableError) {
      console.error("[documents] access check unavailable");
      return jsonResponse({ error: "Documents are temporarily unavailable. Please try again shortly." }, 503, DOCUMENT_PRIVATE_HEADERS);
    }
    throw err;
  }
  if (!res.ok) {
    const code =
      res.reason === "expired" || res.reason === "legacy_retired"
        ? "LINK_EXPIRED"
        : res.reason === "revoked"
          ? "LINK_REVOKED"
          : "LINK_INVALID";
    return jsonResponse(
      { error: "This link is no longer valid. Please ask the seller for a new one.", code },
      code === "LINK_INVALID" ? 404 : 410,
      DOCUMENT_PRIVATE_HEADERS,
    );
  }
  const t = res.token;
  return {
    verified: { u: t.u, k: t.k, ...(t.n !== undefined ? { n: t.n } : {}) },
    owner: false,
    allowedTypes: res.allowedTypes,
  };
}

async function handleGetPublicDocumentLogo(request: Request, token: string): Promise<Response> {
  const grant = await resolveDocumentAccess(request, token, null);
  if (grant instanceof Response) return grant;
  const verified = grant.verified;

  const settingsWs = await getTenantSettingsWorkspace(verified.u);
  const rawLogo = (settingsWs.businessProfile.logoUrl || "").trim();
  const inboxMatch = /^\/api\/inbox\/media\/([^/?#]+)/.exec(rawLogo);
  if (inboxMatch?.[1]) {
    const found = await readTenantInboxMedia(verified.u, decodeURIComponent(inboxMatch[1]));
    if (!found) {
      return jsonResponse({ error: "Merchant logo not found." }, 404);
    }
    return new Response(new Uint8Array(found.bytes), {
      status: 200,
      headers: {
        "content-type": found.meta.mimeType,
        "content-length": String(found.bytes.byteLength),
        "cache-control": "private, max-age=300",
        "x-content-type-options": "nosniff",
      },
    });
  }

  const catalogMatch = /^\/api\/catalog\/media\/([^/?#]+)/.exec(rawLogo);
  if (catalogMatch?.[1]) {
    const found = await readPublicCatalogMedia(decodeURIComponent(catalogMatch[1]));
    if (!found) {
      return jsonResponse({ error: "Merchant logo not found." }, 404);
    }
    return new Response(new Uint8Array(found.bytes), {
      status: 200,
      headers: {
        "content-type": found.meta.mimeType,
        "content-length": String(found.bytes.byteLength),
        "cache-control": "private, max-age=300",
        "x-content-type-options": "nosniff",
      },
    });
  }

  return jsonResponse({ error: "Merchant logo not found." }, 404);
}

async function handlePublicStorefrontLogo(slug: string, method: string): Promise<Response> {
  const cleanSlug = slug.toLowerCase().trim();
  if (!SLUG_REGEX.test(cleanSlug)) {
    return jsonResponse({ error: "Shop not found." }, 404);
  }

  const snapshot = await resolvePublishedStorefront(cleanSlug);
  if (!snapshot) {
    return jsonResponse({ error: "Storefront logo not found." }, 404);
  }

  const settingsWs = await getTenantSettingsWorkspace(snapshot.userId);
  const rawLogo = (settingsWs.businessProfile.logoUrl || "").trim();

  const inboxMatch = /^\/api\/inbox\/media\/([^/?#]+)/.exec(rawLogo);
  if (inboxMatch?.[1]) {
    const found = await readTenantInboxMedia(snapshot.userId, decodeURIComponent(inboxMatch[1]));
    if (!found) {
      return new Response(JSON.stringify({ error: "Storefront logo not found." }), {
        status: 404,
        headers: {
          "content-type": "application/json; charset=utf-8",
          "cache-control": "no-store, no-cache, must-revalidate",
        },
      });
    }
    if (method === "HEAD") {
      return new Response(null, {
        status: 200,
        headers: {
          "content-type": found.meta.mimeType,
          "content-length": String(found.bytes.byteLength),
          "cache-control": "private, max-age=300",
          "x-content-type-options": "nosniff",
        },
      });
    }
    return new Response(new Uint8Array(found.bytes), {
      status: 200,
      headers: {
        "content-type": found.meta.mimeType,
        "content-length": String(found.bytes.byteLength),
        "cache-control": "private, max-age=300",
        "x-content-type-options": "nosniff",
      },
    });
  }

  const catalogMatch = /^\/api\/catalog\/media\/([^/?#]+)/.exec(rawLogo);
  if (catalogMatch?.[1]) {
    const found = await readPublicCatalogMedia(decodeURIComponent(catalogMatch[1]));
    if (!found) {
      return new Response(JSON.stringify({ error: "Storefront logo not found." }), {
        status: 404,
        headers: {
          "content-type": "application/json; charset=utf-8",
          "cache-control": "no-store, no-cache, must-revalidate",
        },
      });
    }
    if (method === "HEAD") {
      return new Response(null, {
        status: 200,
        headers: {
          "content-type": found.meta.mimeType,
          "content-length": String(found.bytes.byteLength),
          "cache-control": "private, max-age=300",
          "x-content-type-options": "nosniff",
        },
      });
    }
    return new Response(new Uint8Array(found.bytes), {
      status: 200,
      headers: {
        "content-type": found.meta.mimeType,
        "content-length": String(found.bytes.byteLength),
        "cache-control": "private, max-age=300",
        "x-content-type-options": "nosniff",
      },
    });
  }

  return new Response(JSON.stringify({ error: "Storefront logo not found." }), {
    status: 404,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store, no-cache, must-revalidate",
    },
  });
}

const DocumentLinkManageSchema = z.object({
  action: z.enum(["revoke", "regenerate"]),
  key: z.string().trim().min(1).max(300),
  type: z.enum(["all", "invoice", "receipt"]).default("all"),
  reason: z.string().trim().max(500).default(""),
  orderNumber: z.number().int().positive().optional(),
});

/** Merchant-only: cancel shared links for one of their documents, optionally issuing fresh ones. */
async function handleManageDocumentLinks(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Sign in required." }, 401);
  const parsed = DocumentLinkManageSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return jsonResponse({ error: "Invalid request." }, 400);
  const { action, key, type, reason } = parsed.data;
  const hintedOrderNumber = parsed.data.orderNumber;

  // Ownership: the document must belong to the signed-in merchant.
  const [paymentWs, ordersWs] = await Promise.all([
    getTenantPaymentsWorkspace(user.id),
    getTenantOrdersWorkspace(user.id),
  ]);
  const tx = paymentWs.transactions[key];
  const rec = ordersWs.records[key];
  let orderNumber: number | undefined = tx?.orderNumber ?? rec?.orderNumber;
  let owned = Boolean(tx || rec);
  if (!owned && key.startsWith("ord:")) {
    const cfg = getSupabaseAdminConfig();
    if (cfg) {
      const admin = createClient<Database>(cfg.url, cfg.serviceKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const { data } = await admin
        .from("orders")
        .select("id,order_number")
        .eq("id", key.slice(4))
        .eq("user_id", user.id)
        .maybeSingle();
      if (data) {
        owned = true;
        orderNumber = orderNumber ?? (data as { order_number?: number }).order_number ?? undefined;
      }
    }
  }
  if (!owned && key.startsWith("ref:") && hintedOrderNumber !== undefined) {
    const pending = await getPendingOrderByNumber(user.id, hintedOrderNumber);
    if (pending && `ref:${pending.id}` === key) {
      owned = true;
      orderNumber = hintedOrderNumber;
    }
  }
  if (!owned) return jsonResponse({ error: "Document not found." }, 404);

  try {
    const revokedAt = await revokeDocumentLinks({
      userId: user.id,
      documentKey: key,
      documentType: type,
      reason: reason || (action === "regenerate" ? "regenerated" : "revoked by merchant"),
      revokedBy: user.impersonatedBy?.adminId ?? user.id,
    });
    if (action === "revoke") return jsonResponse({ ok: true });
    const paid = tx ? isPaymentCompletedStatus(tx.status) : false;
    const issue = (t: DocumentType) =>
      issueDocumentToken({
        userId: user.id,
        key,
        type: t,
        nowMs: revokedAt + 1000,
        ...(orderNumber !== undefined ? { orderNumber } : {}),
      });
    const invoiceToken = issue("invoice");
    const receiptToken = paid ? issue("receipt") : null;
    const origin = new URL(request.url).origin;
    return jsonResponse({
      ok: true,
      invoiceToken,
      invoiceUrl: `${origin}/doc/${encodeURIComponent(invoiceToken)}?type=invoice`,
      receiptUrl: receiptToken
        ? `${origin}/doc/${encodeURIComponent(receiptToken)}?type=receipt`
        : null,
    });
  } catch (err) {
    if (err instanceof DocumentLinksUnavailableError) {
      return jsonResponse({ error: "Could not update document links right now." }, 503);
    }
    throw err;
  }
}

async function handleGetPublicDocument(request: Request, token: string): Promise<Response> {
  const rawType = new URL(request.url).searchParams.get("type");
  const requestedType: DocumentType | null =
    rawType === "invoice" || rawType === "receipt" ? rawType : null;
  const grant = await resolveDocumentAccess(request, token, requestedType);
  if (grant instanceof Response) return grant;
  const verified = grant.verified;

  const [paymentWs, ordersWs, settingsWs, storefront, pendingByNum] = await Promise.all([
    getTenantPaymentsWorkspace(verified.u),
    getTenantOrdersWorkspace(verified.u),
    getTenantSettingsWorkspace(verified.u),
    getStorefrontByUserId(verified.u),
    verified.n !== undefined
      ? getPendingOrderByNumber(verified.u, verified.n)
      : Promise.resolve(null),
  ]);

  let txRecord = paymentWs.transactions[verified.k];
  if (!txRecord && verified.k.startsWith("ord:")) {
    const targetId = verified.k.slice(4);
    txRecord = Object.values(paymentWs.transactions).find((t) => t.orderId === targetId);
  }
  if (!txRecord && verified.n !== undefined) {
    txRecord = Object.values(paymentWs.transactions).find((t) => t.orderNumber === verified.n);
  }

  let pipelineRecord = ordersWs.records[verified.k];
  if (!pipelineRecord && verified.k.startsWith("ord:")) {
    const targetId = verified.k.slice(4);
    pipelineRecord = Object.values(ordersWs.records).find((r) => r.orderId === targetId);
  }
  if (!pipelineRecord && verified.n !== undefined) {
    pipelineRecord = Object.values(ordersWs.records).find((r) => r.orderNumber === verified.n);
  }

  const cfg = getSupabaseAdminConfig();
  let supaOrder: Database["public"]["Tables"]["orders"]["Row"] | null = null;
  let supaProfile: Pick<
    Database["public"]["Tables"]["profiles"]["Row"],
    "business_name" | "phone" | "site_domain"
  > | null = null;
  let customerPhoneFromDb = "";
  let merchantEmail = "";

  if (cfg) {
    try {
      const admin = createClient<Database>(cfg.url, cfg.serviceKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const orderNumHint = txRecord?.orderNumber ?? pipelineRecord?.orderNumber ?? verified.n;

      const [profileRes, orderRes, authUserRes] = await Promise.all([
        admin
          .from("profiles")
          .select("business_name,phone,site_domain")
          .eq("id", verified.u)
          .maybeSingle(),
        verified.k.startsWith("ord:")
          ? admin
              .from("orders")
              .select("*")
              .eq("user_id", verified.u)
              .eq("id", verified.k.slice(4))
              .maybeSingle()
          : orderNumHint !== undefined
            ? admin
                .from("orders")
                .select("*")
                .eq("user_id", verified.u)
                .eq("order_number", orderNumHint)
                .maybeSingle()
            : Promise.resolve({ data: null }),
        admin.auth.admin.getUserById(verified.u),
      ]);

      supaProfile = profileRes.data ?? null;
      supaOrder = orderRes.data ?? null;
      merchantEmail = authUserRes.data?.user?.email || "";

      const lookupName =
        txRecord?.customerName ||
        pipelineRecord?.customerName ||
        supaOrder?.customer_name ||
        pendingByNum?.customerName ||
        "";
      if (
        lookupName &&
        !txRecord?.customerPhone &&
        !pipelineRecord?.customerPhone &&
        !pendingByNum?.customerPhone
      ) {
        const custRes = await admin
          .from("customers")
          .select("phone")
          .eq("user_id", verified.u)
          .ilike("name", lookupName.trim())
          .limit(1)
          .maybeSingle();
        customerPhoneFromDb = custRes.data?.phone || "";
      }
    } catch {
      // Non-fatal: continue hydrating from local JSON/storage records
    }
  }

  const orderNumber =
    txRecord?.orderNumber ??
    pipelineRecord?.orderNumber ??
    supaOrder?.order_number ??
    pendingByNum?.orderNumber ??
    verified.n;

  const pendingOrder =
    pendingByNum ??
    (orderNumber !== undefined ? await getPendingOrderByNumber(verified.u, orderNumber) : null);

  if (!txRecord && !pipelineRecord && !supaOrder && !pendingOrder) {
    return jsonResponse({ error: "Invoice or receipt not found." }, 404);
  }

  const orderAmount = Math.max(
    0,
    txRecord?.orderAmount || pipelineRecord?.total || supaOrder?.total || pendingOrder?.total || 0,
  );
  const feeSplit = computeSharedFeeSplit(orderAmount);
  const checkoutAmount = txRecord?.checkoutAmount || feeSplit.checkoutAmount;
  const customerFeeShare = txRecord?.customerFeeShare ?? feeSplit.customerFeeShare;
  const supabaseStatus =
    supaOrder?.status ?? (pendingOrder?.status === "paid" ? "paid" : undefined);

  const inferredPaid =
    txRecord?.amountPaid !== undefined && txRecord.amountPaid > 0
      ? txRecord.amountPaid
      : supabaseStatus === "paid" || supabaseStatus === "delivery" || supabaseStatus === "delivered"
        ? orderAmount
        : 0;

  const match = matchPaymentStatus({
    amountPaid: inferredPaid,
    expectedCheckoutAmount: checkoutAmount,
    orderAmount,
    paystackStatus: txRecord?.paystackStatus,
    expiresAt: txRecord?.expiresAt,
    supabaseOrderStatus: supabaseStatus,
  });
  const isPaid = isPaymentCompletedStatus(match.status, supabaseStatus);
  const paidAt =
    txRecord?.paidAt ||
    (isPaid ? pipelineRecord?.paidAt || supaOrder?.updated_at || supaOrder?.created_at : undefined);

  const rawItemsSummary =
    txRecord?.itemsSummary ||
    supaOrder?.items ||
    pendingOrder?.itemsSummary ||
    (pipelineRecord?.items?.length ? formatLineItemsSummary(pipelineRecord.items) : "") ||
    "Order items";

  const deliveryFee =
    pipelineRecord && pipelineRecord.deliveryMethod !== "pickup"
      ? Math.max(0, pipelineRecord.deliveryFee)
      : 0;
  const discount = Math.max(0, pipelineRecord?.discount ?? 0);
  const itemsTotalFallback = Math.max(0, orderAmount - deliveryFee + discount);

  const parsedItems =
    pipelineRecord?.items && pipelineRecord.items.length > 0
      ? pipelineRecord.items
      : parseItemsSummaryToLineItems(rawItemsSummary, itemsTotalFallback);

  const items: PublicDocumentLineItem[] = parsedItems.map((it) => {
    const qty = Math.max(1, it.qty || 1);
    const unitPrice = Math.max(0, it.unitPrice || 0);
    return {
      name: it.name || "Item",
      ...(it.size?.trim() ? { size: it.size.trim() } : {}),
      qty,
      unitPrice,
      lineTotal: qty * unitPrice,
    };
  });

  if (items.length === 0) {
    items.push({
      name: rawItemsSummary,
      qty: 1,
      unitPrice: itemsTotalFallback || orderAmount,
      lineTotal: itemsTotalFallback || orderAmount,
    });
  }

  const itemsSum = items.reduce((sum, it) => sum + it.lineTotal, 0);
  const subtotal = pipelineRecord?.subtotal || itemsSum || orderAmount;

  const rawLogoUrl = (settingsWs.businessProfile.logoUrl || "").trim();
  const safeLogoUrl = /^\/api\/inbox\/media\/([^/?#]+)/.test(rawLogoUrl)
    ? `/api/documents/${encodeURIComponent(token)}/logo`
    : rawLogoUrl && isSafeHttpOrLocalUrl(rawLogoUrl)
      ? rawLogoUrl
      : null;

  const doc: PublicOrderDocument = {
    token,
    ...(orderNumber !== undefined ? { orderNumber } : {}),
    reference: txRecord?.reference || pendingOrder?.paymentReference || "",
    status: match.status,
    isPaid,
    channel:
      txRecord?.channel ||
      pipelineRecord?.channel ||
      supaOrder?.channel ||
      pendingOrder?.channel ||
      "WhatsApp",
    issuedAt:
      txRecord?.createdAt ||
      pipelineRecord?.createdAt ||
      supaOrder?.created_at ||
      pendingOrder?.createdAt ||
      new Date().toISOString(),
    ...(paidAt ? { paidAt } : {}),
    ...(txRecord?.expiresAt ? { expiresAt: txRecord.expiresAt } : {}),
    business: {
      name: supaProfile?.business_name || storefront?.businessName || "Oja Merchant",
      tagline: settingsWs.businessProfile.tagline || storefront?.headline || "",
      city: settingsWs.businessProfile.city || "",
      phone: supaProfile?.phone || storefront?.whatsappPhone || "",
      email: merchantEmail,
      logoUrl: safeLogoUrl,
      ...(storefront?.published && storefront.slug ? { slug: storefront.slug } : {}),
    },
    customer: {
      name:
        txRecord?.customerName ||
        pipelineRecord?.customerName ||
        supaOrder?.customer_name ||
        pendingOrder?.customerName ||
        "Customer",
      phone:
        txRecord?.customerPhone ||
        pipelineRecord?.customerPhone ||
        pendingOrder?.customerPhone ||
        customerPhoneFromDb ||
        "",
      email: txRecord?.customerEmail || pendingOrder?.customerEmail || "",
      deliveryMethod: pipelineRecord?.deliveryMethod ?? "delivery",
      deliveryArea: pipelineRecord?.deliveryArea || "",
      deliveryAddress: pipelineRecord?.deliveryAddress || pendingOrder?.deliveryAddress || "",
    },
    items,
    itemsSummary: rawItemsSummary,
    subtotal,
    deliveryFee,
    discount,
    orderAmount,
    customerFeeShare,
    checkoutAmount,
    amountPaid: inferredPaid || (isPaid ? checkoutAmount : 0),
    balanceDue: isPaid ? 0 : match.balanceDue,
    overpaidBy: match.overpaidBy,
    currency: settingsWs.payments.checkoutCurrency || "NGN",
    paymentUrl: isPaid ? "" : txRecord?.paymentUrl || pendingOrder?.paymentUrl || "",
    paystackChannel: txRecord?.paystackChannel || "",
    refundStatus: txRecord?.refundStatus ?? pipelineRecord?.refundFlag ?? "none",
    refundAmount: txRecord?.refundAmount ?? pipelineRecord?.refundAmount ?? 0,
    refundReference: txRecord?.refundReference || "",
    platform: getPlatformSupportInfo(),
  };

  doc.allowedTypes = grant.allowedTypes;
  doc.ownerView = grant.owner;
  if (!grant.owner) {
    doc.customer.phone = maskPhone(doc.customer.phone);
    doc.customer.email = maskEmail(doc.customer.email);
  }
  return jsonResponse(doc, 200, DOCUMENT_PRIVATE_HEADERS);
}

async function createPaystackLinkForFollowUp(params: {
  userId: string;
  origin: string;
  customerName: string;
  customerPhone: string;
  orderNumber?: number | undefined;
  amount: number;
  itemsSummary?: string | undefined;
}): Promise<string | null> {
  const orderAmount = Math.round(params.amount);
  if (orderAmount <= 0) return null;

  const existingOrder = params.orderNumber
    ? await getPendingOrderByNumber(params.userId, params.orderNumber)
    : null;
  if (existingOrder?.paymentUrl && existingOrder.status === "awaiting") {
    return existingOrder.paymentUrl;
  }

  const paystackKey = process.env["PAYSTACK_SECRET_KEY"]?.trim();
  if (!paystackKey) return null;

  const [storefront, settingsWs] = await Promise.all([
    getStorefrontByUserId(params.userId),
    getTenantSettingsWorkspace(params.userId),
  ]);
  const payoutCheck = await requireVerifiedPayoutDestination(params.userId);
  if (!payoutCheck.ok) return null;
  const slug = storefront?.slug || "shop";
  const orderNum = params.orderNumber ?? (await getNextOrderNumberForUser(params.userId));
  const reference = `OJA-${orderNum}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
  const callbackUrl = storefront?.published
    ? `${params.origin}/shop/${encodeURIComponent(slug)}?reference=${encodeURIComponent(reference)}`
    : `${params.origin}/payments`;

  const feePolicy = await getEffectiveMerchantFeePolicy(params.userId);
  const feeSplit = computeSharedFeeSplit(orderAmount, feePolicy.feePercent);
  const subaccountCode = payoutCheck.account.subaccountCode;
  const expiresAt = new Date(Date.now() + 48 * 3600 * 1000).toISOString();

  try {
    const pendingId = `rem_${crypto.randomUUID()}`;
    const psBody: Record<string, unknown> = {
      email: resolvePublicPayerEmail(undefined, slug, orderNum),
      amount: feeSplit.checkoutAmount * 100,
      currency: payoutCheck.account.currency,
      reference,
      callback_url: callbackUrl,
      metadata: {
        slug,
        userId: params.userId,
        orderKey: `ref:${pendingId}`,
        orderNumber: orderNum,
        customerName: params.customerName,
        customerPhone: params.customerPhone || "",
        orderAmount,
        customerFeeShare: feeSplit.customerFeeShare,
        sellerFeeShare: feeSplit.sellerFeeShare,
      },
      ...buildPaystackSubaccountFields({
        subaccountCode,
        chargeAmountNaira: feeSplit.checkoutAmount,
        platformFeeNaira: feeSplit.platformFee,
      }),
    };

    const psRes = await fetch("https://api.paystack.co/transaction/initialize", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${paystackKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(psBody),
    });
    const psJson = (await psRes.json()) as {
      status?: boolean;
      data?: { authorization_url?: string };
    };
    if (!psRes.ok || !psJson.status || !psJson.data?.authorization_url) {
      return null;
    }

    const paymentUrl = psJson.data.authorization_url;
    const nowIso = new Date().toISOString();
    await addPendingOrder({
      id: pendingId,
      slug,
      userId: params.userId,
      orderNumber: orderNum,
      customerName: params.customerName,
      customerPhone: params.customerPhone || "",
      deliveryAddress: "",
      itemsSummary: params.itemsSummary || `Order #${orderNum}`,
      total: orderAmount,
      status: "awaiting",
      channel: "Follow-up · Paystack",
      paymentReference: reference,
      paymentUrl,
      createdAt: nowIso,
      syncedToSupabase: true,
    });
    await updateTenantPaymentsWorkspace(params.userId, (cur) => ({
      ...cur,
      transactions: {
        ...cur.transactions,
        [`ref:${pendingId}`]: {
          key: `ref:${pendingId}`,
          orderNumber: orderNum,
          customerName: params.customerName,
          customerPhone: params.customerPhone || "",
          customerEmail: "",
          channel: "Follow-up · Paystack",
          itemsSummary: params.itemsSummary || `Order #${orderNum}`,
          orderAmount,
          platformFee: feeSplit.platformFee,
          providerFee: feeSplit.providerFee,
          customerFeeShare: feeSplit.customerFeeShare,
          sellerFeeShare: feeSplit.sellerFeeShare,
          checkoutAmount: feeSplit.checkoutAmount,
          netSettlement: feeSplit.netSettlement,
          subaccountCode,
          reference,
          paymentUrl,
          expiresAt,
          amountPaid: 0,
          status: "awaiting",
          paystackStatus: "pending",
          paystackChannel: "",
          receiptSent: false,
          receiptMessage: "",
          receiptChannel: "",
          nudgeDraft: "",
          settlementStatus: "pending",
          settlementBatchId: "",
          refundStatus: "none",
          refundAmount: 0,
          refundReference: "",
          refundReason: "",
          createdAt: nowIso,
          updatedAt: nowIso,
        },
      },
    }));

    return paymentUrl;
  } catch {
    return null;
  }
}

// ---------------- TikTok (Business API v1.3 + webhooks) ----------------

async function handleTikTokOAuthStart(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  const reqUrl = new URL(request.url);
  const clientOrigin = reqUrl.searchParams.get("origin") || "";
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
  const accountType: TikTokAccountType = "business";
  const forcePrompt = reqUrl.searchParams.get("forcePrompt") === "1";
  const returnOrigin = resolveOAuthBaseOrigin(request, clientOrigin);
  const redirectUri = TIKTOK_REDIRECT_URI;

  let state: string;
  try {
  state = await signOAuthState({
    userId: user.id,
    channel: "tiktok",
    accountType,
    returnOrigin,
    redirectUri,
    exp: Date.now() + 15 * 60_000,
  });
  } catch (err) {
    if (err instanceof OAuthSessionStoreUnavailableError) return oauthSessionUnavailableResponse();
    throw err;
  }

  const resolved = resolveTikTokAuthorizeUrl({ accountType, redirectUri, state, forcePrompt });
  if (!resolved.configured || !resolved.url) {
    return jsonResponse({
      configured: false,
      accountType,
      callbackUrl: redirectUri,
      error: resolved.error || "TikTok Business connection is not configured yet.",
    });
  }

  const verifiedOutgoing = assertRegisteredTikTokRedirectUri(resolved.url, TIKTOK_REDIRECT_URI);
  if (!verifiedOutgoing.ok) {
    return jsonResponse({
      configured: false,
      accountType,
      callbackUrl: redirectUri,
      error: verifiedOutgoing.error,
    });
  }

  return jsonResponse({
    configured: true,
    accountType,
    callbackUrl: redirectUri,
    url: resolved.url,
  });
}

async function handleTikTokOAuthCallback(request: Request): Promise<Response> {
  const reqUrl = new URL(request.url);
  const code = reqUrl.searchParams.get("code") || "";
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

  if (verifiedState.redirectUri !== TIKTOK_REDIRECT_URI) {
    return fail(`TikTok redirect_uri validation failed. Expected ${TIKTOK_REDIRECT_URI}.`);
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

  try {
    const exchanged = await exchangeTikTokOAuthCode({
      accountType,
      code,
      redirectUri: verifiedState.redirectUri,
    });

    if (!exchanged.ok) {
      return fail(exchanged.message);
    }

    const nowIso = new Date().toISOString();

    const profile = await fetchTikTokUserProfile({
      accessToken: exchanged.accessToken,
      openId: exchanged.openId,
      apiMode: "business_v1_3",
      scopes: exchanged.scopes,
    });
    const displayName = profile.displayName || "TikTok Business Account";

    const businessChannel: TenantTikTokChannel = {
      connected: true,
      connectionMode: "oauth",
      accountType: "business",
      apiMode: "business_v1_3",
      openId: exchanged.openId,
      displayName,
      ...(profile.username ? { username: profile.username } : {}),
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
        detail: `TikTok Business API verified (${displayName})`,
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

    return oauthPopupHtml({
      ok: true,
      channel: "tiktok",
      message: `${displayName} connected (Business API).`,
      targetOrigin: verifiedState.returnOrigin,
      grantedScopes: exchanged.scopes,
    });
  } catch (err) {
    const rawDetail = err instanceof Error ? err.message.trim() : "";
    const safeDetail = rawDetail ? redactSensitiveDiagnosticText(rawDetail).slice(0, 220) : "";
    console.error("[tiktok-oauth-callback] failed:", safeDetail || "unknown error");
    return fail(
      safeDetail
        ? `Could not complete TikTok connection: ${safeDetail}`
        : "Could not reach TikTok. Please try again.",
    );
  }
}

function handleTikTokWebhookGet(request: Request): Response {
  const reqUrl = new URL(request.url);
  const challenge =
    reqUrl.searchParams.get("challenge") || reqUrl.searchParams.get("hub.challenge") || "";
  if (challenge) {
    return new Response(challenge, {
      status: 200,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  }
  return jsonResponse({ ok: true, webhook: "tiktok" });
}

async function handleTikTokWebhookPost(request: Request): Promise<Response> {
  const globalSettings = await getWebhookPlatformSettings();
  if (globalSettings && !globalSettings.tiktokWebhooksEnabled) {
    await recordWebhookSecurityReject({
      endpoint: "tiktok",
      reason: "paused_kill_switch",
      detail: "TikTok webhooks paused by platform kill switch.",
    });
    await recordWebhookEvent({
      provider: "tiktok",
      eventType: "tiktok.paused",
      status: "skipped",
      httpStatus: 503,
      signatureVerified: false,
      payloadSummary: "TikTok webhooks paused by platform kill switch",
      rawPayload: "",
    });
    return jsonResponse({ error: "TikTok webhooks are paused by platform operations." }, 503);
  }
  const bodyRead = await readBoundedRawBodyBytes(request);
  if (!bodyRead.ok || !bodyRead.bytes) {
    await recordWebhookSecurityReject({
      endpoint: "tiktok",
      reason: "oversized_body",
      detail: `Payload exceeded max limit of ${bodyRead.maxBytes} bytes.`,
    });
    return jsonResponse({ error: "Webhook payload too large." }, 413);
  }
  const ttCfg = getTikTokRuntimeConfig();
  if (!ttCfg.businessAppSecret) {
    await recordWebhookSecurityReject({
      endpoint: "tiktok",
      reason: "missing_secret",
      detail: "TIKTOK_BUSINESS_APP_SECRET is not configured.",
    });
    return jsonResponse({ error: "TikTok Business webhooks not configured." }, 503);
  }
  const rawBody = bodyRead.bytes.toString("utf8");
  const sigHeader = request.headers.get("tiktok-signature") ?? "";
  if (!verifyTikTokBusinessWebhookSignature(sigHeader, rawBody)) {
    await recordWebhookSecurityReject({
      endpoint: "tiktok",
      reason: sigHeader ? "invalid_signature" : "missing_signature",
      detail: "Invalid TikTok Business webhook signature.",
    });
    await recordWebhookEvent({
      provider: "tiktok",
      eventType: "signature_error",
      status: "failed",
      httpStatus: 401,
      signatureVerified: false,
      payloadSummary: "Invalid TikTok webhook signature",
      rawPayload: "",
    });
    return jsonResponse({ error: "Invalid TikTok webhook signature." }, 401);
  }

  let payload: {
    event?: string;
    challenge?: string;
    user_openid?: string;
    business_id?: string;
    open_id?: string;
    content?: unknown;
  };
  try {
    payload = JSON.parse(rawBody) as typeof payload;
  } catch {
    return jsonResponse({ error: "Invalid TikTok webhook JSON." }, 400);
  }

  if (typeof payload.challenge === "string" && payload.challenge) {
    return jsonResponse({ challenge: payload.challenge });
  }

  const event = (payload.event || "").toLowerCase();
  if (!/(message|msg|comment)/.test(event)) return jsonResponse({ ok: true, ingested: 0 });

  let content: Record<string, unknown> = {};
  if (typeof payload.content === "string") {
    try {
      content = JSON.parse(payload.content) as Record<string, unknown>;
    } catch {
      content = { text: payload.content };
    }
  } else if (payload.content && typeof payload.content === "object") {
    content = payload.content as Record<string, unknown>;
  }

  const pickStr = (...vals: unknown[]): string => {
    for (const v of vals) if (typeof v === "string" && v.trim()) return v.trim();
    return "";
  };
  const nested = (key: string) =>
    content[key] && typeof content[key] === "object"
      ? (content[key] as Record<string, unknown>)
      : {};

  const targetAccountId = pickStr(
    payload.business_id,
    payload.user_openid,
    payload.open_id,
    content["business_id"],
    content["user_openid"],
    content["open_id"],
  );
  // Business comment/message webhooks match Business accounts strictly
  const matched = await findTenantByTikTokOpenId(targetAccountId, "business");
  if (!matched || (await isWorkspaceSuspended(matched.userId))) {
    return jsonResponse({ ok: true, ingested: 0 });
  }
  const bizTikTok = getTenantBusinessTikTok(matched.channels);
  if (!bizTikTok) return jsonResponse({ ok: true, ingested: 0 });

  const isCommentEvent = event.includes("comment");
  const rawBytesSha256 = sha256Hex(bodyRead.bytes);
  const remoteTikTokId = pickStr(content["comment_id"], content["message_id"], content["id"]);
  const ttIdemKey = `tiktok:${targetAccountId || "default"}:${event}:${remoteTikTokId || rawBytesSha256.slice(0, 40)}`;
  try {
    const ttReceipt = await claimDurableWebhookEventIdempotency({
      endpoint: "tiktok",
      provider: "tiktok",
      idempotencyKey: ttIdemKey,
      rawBytesSha256,
      tenantUserId: matched.userId,
      tenantSlug: matched.slug,
    });
    if (ttReceipt.duplicate) {
      return jsonResponse({
        ok: true,
        ingested: 0,
        duplicate: true,
        receiptId: ttReceipt.receiptId,
        durable: ttReceipt.durablyCommitted,
        storage: ttReceipt.storageBackend,
      });
    }
  } catch (err) {
    const isDurability = err instanceof WebhookDurabilityError;
    return jsonResponse(
      {
        error: "Could not durably commit TikTok webhook receipt; please retry.",
        code: isDurability ? "webhook_storage_unavailable" : "webhook_persist_failed",
        durable: false,
        detail: err instanceof Error ? err.message : "Persistence error",
      },
      isDurability ? 503 : 500,
      isDurability ? { "Retry-After": "30" } : undefined,
    );
  }

  const commentId = pickStr(content["comment_id"], content["id"]) || `tt_c_${crypto.randomUUID()}`;
  const postId =
    pickStr(content["video_id"], content["item_id"], content["object_id"]) || "general";
  let postCaption = pickStr(content["video_title"], content["title"], content["caption"]);
  let postMediaUrl = pickStr(content["cover_image_url"], content["thumbnail_url"]);

  let text = pickStr(
    content["text"],
    content["message"],
    nested("message")["text"],
    content["comment"],
  );
  const sender = nested("sender");
  let senderId = pickStr(
    content["from_user_id"],
    content["user_id"],
    content["sender_id"],
    sender["id"],
    content["conversation_id"],
  );
  let customerName = pickStr(
    content["from_user_name"],
    content["display_name"],
    sender["display_name"],
    sender["name"],
  );
  let commenterHandle = pickStr(content["from_username"], content["username"], sender["username"]);
  let commenterAvatar = pickStr(content["profile_image"], sender["profile_image"]);
  const parentCommentId = pickStr(content["parent_comment_id"]);
  let isReply = Boolean(parentCommentId && parentCommentId !== "0");

  // TikTok comment.update webhooks often omit text — fetch comment body from Business API if needed
  if (isCommentEvent && !text && postId !== "general") {
    const hydrated = await findTikTokCommentFromVideo({
      channel: bizTikTok,
      videoId: postId,
      commentId,
    });
    if (hydrated.updatedChannel) {
      await upsertTenantChannels(matched.userId, (cur) => ({
        ...cur,
        tiktokBusiness: hydrated.updatedChannel,
        ...(cur.tiktok?.accountType === "business" || cur.tiktok?.apiMode === "business_v1_3"
          ? { tiktok: hydrated.updatedChannel }
          : {}),
      }));
    }
    if (hydrated.comment) {
      text = hydrated.comment.commentText;
      if (!postCaption) postCaption = hydrated.comment.postCaption;
      if (!postMediaUrl && hydrated.comment.postMediaUrl) {
        postMediaUrl = hydrated.comment.postMediaUrl;
      }
      if (!commenterHandle) commenterHandle = hydrated.comment.commenterHandle;
      if (!customerName) customerName = hydrated.comment.commenterName;
      if (!senderId && hydrated.comment.commenterId) senderId = hydrated.comment.commenterId;
      if (!commenterAvatar && hydrated.comment.commenterAvatar) {
        commenterAvatar = hydrated.comment.commenterAvatar;
      }
      isReply = hydrated.comment.isReply;
    }
  }

  if (!text) return jsonResponse({ ok: true, ingested: 0 });
  if (isReply && senderId && senderId === bizTikTok.openId) {
    return jsonResponse({ ok: true, ingested: 0 });
  }
  if (!isCommentEvent && senderId && senderId === bizTikTok.openId) {
    return jsonResponse({ ok: true, ingested: 0 });
  }

  const resolvedCustomerName = customerName || `TikTok ${senderId.slice(-6) || "buyer"}`;
  const resolvedHandle = commenterHandle || resolvedCustomerName;

  const identity = senderId
    ? await saveTenantExternalContactIdentity({
        userId: matched.userId,
        channelOrProvider: "tiktok",
        assetId: bizTikTok.openId,
        providerScopedId: senderId,
        displayName: resolvedCustomerName,
        handle: commenterHandle || undefined,
      })
    : null;

  if (isCommentEvent) {
    if (isReply) return jsonResponse({ ok: true, ingested: 0 });
    const leadOutcome = await ingestSocialCommentWebhook({
      userId: matched.userId,
      platform: "tiktok",
      assetId: bizTikTok.openId,
      postId,
      postCaption,
      postMediaUrl: postMediaUrl || undefined,
      commentId,
      commenterHandle: resolvedHandle,
      commenterName: resolvedCustomerName,
      commenterAvatar: commenterAvatar || undefined,
      commenterId: senderId || undefined,
      commentText: text.slice(0, 2000),
    });

    if (!leadOutcome.stored) {
      return jsonResponse({ ok: true, ingested: 0, suppressed: leadOutcome.suppressedReason });
    }
  }

  const inquiry: PendingStorefrontInquiry = {
    id: `tiktok_${crypto.randomUUID()}`,
    slug: matched.slug,
    userId: matched.userId,
    customerName: resolvedCustomerName,
    ...(identity
      ? {
          customerIdentityId: identity.id,
          provider: identity.provider,
          assetId: identity.assetId,
          externalCustomerId: identity.providerScopedId,
          ...(commenterHandle ? { customerHandle: commenterHandle } : {}),
        }
      : {}),
    channel: "TikTok",
    sectionTitle: isCommentEvent ? "TikTok comment" : "TikTok message",
    body: text.slice(0, 4000),
    createdAt: new Date().toISOString(),
    syncedToSupabase: false,
  };
  inquiry.syncedToSupabase = await tryMirrorInquiryToSupabaseAdmin(inquiry);
  await addPendingInquiry(inquiry);
  return jsonResponse({ ok: true, ingested: 1 });
}

export async function replayWebhookEventById(
  webhookId: string,
  actorEmail = "super-admin",
): Promise<{ ok: boolean; httpStatus: number; detail: string }> {
  if (webhookId.startsWith("whj_")) {
    const res = await replayVerifiedWebhookJob({ jobId: webhookId, actorEmail });
    return { ok: res.ok, httpStatus: res.httpStatus, detail: res.detail };
  }
  const ev = await getWebhookEventById(webhookId);
  if (!ev) return { ok: false, httpStatus: 404, detail: "Webhook event not found." };
  if (
    ev.signatureVerified === false ||
    ev.eventType === "signature_error" ||
    ev.eventType === "missing_secret" ||
    ev.eventType === "invalid_app_id"
  ) {
    return {
      ok: false,
      httpStatus: 403,
      detail: "Refused: unauthenticated webhook events cannot be replayed.",
    };
  }
  if (ev.provider === "paystack") {
    try {
      const outcome = await processPaystackWebhookPayload(ev.rawPayload);
      await markWebhookEventReplayed(ev.id, "ok", 200);
      return { ok: true, httpStatus: 200, detail: outcome.summary };
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Replay failed";
      await markWebhookEventReplayed(ev.id, "failed", 400, msg);
      return { ok: false, httpStatus: 400, detail: msg };
    }
  }
  await markWebhookEventReplayed(ev.id, "ok", 200);
  return {
    ok: true,
    httpStatus: 200,
    detail: `Verified and marked ${ev.provider} webhook (${ev.eventType}) replayed.`,
  };
}

/**
 * Webhook kill switches. When the database is unreachable the switch cannot be read;
 * the handler then still rejects bad signatures and answers 503 at its durable-storage
 * step, so an outage never acknowledges an event it could not store.
 */
async function getWebhookPlatformSettings() {
  try {
    return await getPlatformGlobalSettings();
  } catch (err) {
    if (err instanceof PostgresRequiredError) return null;
    throw err;
  }
}

/**
 * PostgreSQL is the only store: when it cannot be reached, answer 503 instead of
 * crashing the request or falling back to any file-based store.
 */
export async function handleApiRequest(request: Request): Promise<Response | null> {
  const requestId = requestIdFor(request);
  const started = Date.now();
  const path = new URL(request.url).pathname;
  try {
    const res = await handleApiRequestInner(request);
    if (res) {
      if (!path.startsWith("/api/health")) {
        logEvent(res.status >= 500 ? "error" : "info", "http.request", {
          requestId, method: request.method, path, status: res.status, durationMs: Date.now() - started,
        });
      }
      return withRequestId(res, requestId);
    }
    return res;
  } catch (err) {
    logEvent("error", "http.unhandled", { requestId, method: request.method, path, error: (err as Error)?.message, durationMs: Date.now() - started });
    if (err instanceof PostgresRequiredError) {
      console.error("[api] PostgreSQL unavailable:", err.table, err.reason);
      return jsonResponse(
        {
          error: "Service temporarily unavailable. Please try again shortly.",
          code: "DATABASE_UNAVAILABLE",
        },
        503,
      );
    }
    throw err;
  }
}

async function handleApiRequestInner(request: Request): Promise<Response | null> {
  const url = new URL(request.url);
  const { pathname } = url;
  if (!pathname.startsWith("/api/")) return null;

  const method = request.method.toUpperCase();

  if ((pathname === "/api/health" || pathname === "/api/health/live") && method === "GET") {
    return new Response(JSON.stringify({ status: "ok" }), {
      status: 200,
      headers: { "content-type": "application/json", "cache-control": "no-store" },
    });
  }
  if (pathname === "/api/health/ready" && method === "GET") {
    const { runHealthChecks } = await import("./health.server");
    const { publicReadiness } = await import("../lib/health");
    const body = publicReadiness(await runHealthChecks());
    return new Response(JSON.stringify({ status: body.status, checks: body.checks }), {
      status: body.httpStatus,
      headers: { "content-type": "application/json", "cache-control": "no-store" },
    });
  }

  const limited = await enforceRateLimits(request, { planForUser, merchantLimitsForUser });
  if (limited) return limited;

  // External durable execution is served by its signed TanStack endpoint.
  // Impersonation sessions are limited by scope and can never perform financial or security actions.
  if (request.headers.get("x-impersonation-token") && !pathname.startsWith("/api/admin/")) {
    const impUser = await verifySupabaseUser(request);
    if (!impUser?.impersonatedBy) {
      return jsonResponse(
        { error: "This support session is no longer valid.", code: "IMPERSONATION_INVALID" },
        401,
      );
    }
    const denial = impersonationDenialReason(method, pathname, impUser.impersonatedBy.scope);
    if (denial) {
      await appendEnterpriseAuditDiff({
        admin_id: impUser.impersonatedBy.adminId,
        admin_email: impUser.impersonatedBy.adminEmail,
        action: "impersonation_action_blocked",
        target_type: "workspace",
        target_id: impUser.id,
        details: `${method} ${pathname}`,
        impersonated_user_id: impUser.id,
        severity: "high",
        ip_address: getClientIp(request),
      }).catch(() => undefined);
      return jsonResponse({ error: denial, code: "IMPERSONATION_FORBIDDEN" }, 403);
    }
  }

  if (pathname === "/api/public/scheduler") return null;
  if (pathname.startsWith("/api/scheduler") || pathname.startsWith("/api/admin/scheduler")) {
    const { handleSchedulerRoute } = await import("./scheduler-routes.server");
    return handleSchedulerRoute(request, { verifyUser: verifySupabaseUser, verifyRawUser: verifyRawSupabaseUser });
  }
  // The old browser-driven runner has no distributed claim and must never publish.
  if (pathname === "/api/meta/scheduled-posts/run-due" && method === "POST") {
    const user = await verifySupabaseUser(request);
    if (!user) return jsonResponse({ error: "Authentication required." }, 401);
    return jsonResponse({ error: "Use the persistent Scheduler; browser-driven publishing has been retired." }, 410);
  }
  if (method !== "GET" && (/^\/api\/social-content\/[^/]+$/.test(pathname) || pathname.startsWith("/api/follow-ups/drafts/"))) {
    const user = await verifySupabaseUser(request);
    if (!user) return jsonResponse({ error: "Authentication required." }, 401);
    const { guardScheduledSource } = await import("./scheduler-source-sync.server");
    const conflict = await guardScheduledSource(request, user.id);
    if (conflict) return conflict;
  }
  if (pathname.startsWith("/api/meta/scheduled-posts")) {
    const user = await verifySupabaseUser(request);
    if (!user) return jsonResponse({ error: "Authentication required." }, 401);
    const { handlePersistentSocialSchedule } = await import("./scheduler-legacy-social.server");
    return handlePersistentSocialSchedule(request, user.id);
  }

  // Super Admin & Moderator server APIs (always use raw non-impersonated actor identity)
  const adminResponse = await handleAdminRoute(request, {
    verifySupabaseUser: verifyRawSupabaseUser,
    getUserScopedSupabaseClient,
    jsonResponse,
    checkTenantChannelsHealth: runTenantChannelsHealthCheck,
    disconnectTenantChannel: disconnectTenantChannelById,
    replayWebhookEvent: replayWebhookEventById,
  });
  if (adminResponse) return adminResponse;

  // Webhook handlers verify signatures and read their own platform switches, so they
  // must not wait on (or fail because of) this request-wide settings read.
  const isWebhookPath = pathname.startsWith("/api/webhooks/");
  const globalSettings = isWebhookPath ? null : await getPlatformGlobalSettings();

  // Public & authenticated platform endpoints (live plans, status, broadcasts, appeals, impersonation banner)
  if (pathname === "/api/platform/plans" && method === "GET") {
    const cfg = await getPlatformPlansConfig();
    return jsonResponse({
      plans: cfg.plans,
      topupPacks: cfg.topupPacks,
      activePromoCount: cfg.promos.filter((p) => p.active).length,
      updatedAt: cfg.updatedAt,
    });
  }

  if (pathname === "/api/platform/status" && method === "GET") {
    const authUser = request.headers.get("authorization")
      ? await verifySupabaseUser(request)
      : null;
    let broadcasts: Awaited<ReturnType<typeof getActiveBroadcastsForMerchant>> = [];
    if (authUser) {
      const [settingsWs, localCtrls] = await Promise.all([
        getTenantSettingsWorkspace(authUser.id),
        getAllWorkspaceControlsLocal(),
      ]);
      const ctrl = localCtrls[authUser.id];
      const plan = normalizePlanId(ctrl?.plan ?? settingsWs.billing.planId ?? "free");
      const status: "active" | "suspended" = ctrl?.status === "suspended" ? "suspended" : "active";
      broadcasts = await getActiveBroadcastsForMerchant({
        userId: authUser.id,
        plan,
        status,
      });
    }
    return jsonResponse({
      maintenanceMode: globalSettings?.maintenanceMode ?? false,
      maintenanceMessage: globalSettings?.maintenanceMessage ?? "",
      disableNewSignups: globalSettings?.disableNewSignups ?? false,
      pauseAiAutoReplies: globalSettings?.pauseAiAutoReplies ?? false,
      pauseSocialPublishing: globalSettings?.pauseSocialPublishing ?? false,
      pausePaystackCheckouts: globalSettings?.pausePaystackCheckouts ?? false,
      broadcasts,
    });
  }

  const dismissBroadcastMatch = /^\/api\/platform\/broadcasts\/([^/]+)\/dismiss$/.exec(pathname);
  if (dismissBroadcastMatch?.[1] && method === "POST") {
    const user = await verifySupabaseUser(request);
    if (!user) return jsonResponse({ error: "Authentication required." }, 401);
    await dismissBroadcastForUser(decodeURIComponent(dismissBroadcastMatch[1]), user.id);
    return jsonResponse({ ok: true });
  }

  if (pathname === "/api/impersonation/profile" && method === "GET") {
    const user = await verifySupabaseUser(request);
    if (!user) return jsonResponse({ error: "Authentication required." }, 401);
    if (!user.impersonatedBy) {
      return jsonResponse({ impersonating: false });
    }
    const sf = await getStorefrontByUserId(user.id);
    return jsonResponse({
      impersonating: true,
      targetUserId: user.id,
      targetEmail: user.email || "",
      businessName: sf?.businessName || user.email || "Merchant workspace",
      slug: sf?.slug || null,
      ...user.impersonatedBy,
    });
  }

  if (pathname === "/api/appeals/mine") {
    const rawUser = await verifyRawSupabaseUser(request);
    if (!rawUser) return jsonResponse({ error: "Authentication required." }, 401);
    if (method === "GET") {
      const [appeals, suspended, localCtrls] = await Promise.all([
        listMerchantAppeals(rawUser.id),
        isWorkspaceSuspended(rawUser.id),
        getAllWorkspaceControlsLocal(),
      ]);
      const ctrl = localCtrls[rawUser.id];
      return jsonResponse({
        suspended,
        suspensionReason: ctrl?.admin_notes || "",
        appeals,
      });
    }
    if (method === "POST") {
      let body: unknown;
      try {
        body = await request.json();
      } catch {
        return jsonResponse({ error: "Invalid JSON payload." }, 400);
      }
      const message =
        body &&
        typeof body === "object" &&
        typeof (body as { message?: unknown }).message === "string"
          ? (body as { message: string }).message.trim()
          : "";
      if (message.length < 10) {
        return jsonResponse(
          { error: "Please write at least 10 characters explaining your appeal." },
          400,
        );
      }
      const [sf, localCtrls] = await Promise.all([
        getStorefrontByUserId(rawUser.id),
        getAllWorkspaceControlsLocal(),
      ]);
      const ctrl = localCtrls[rawUser.id];
      const appeal = await createMerchantAppeal({
        userId: rawUser.id,
        merchantName: sf?.businessName || rawUser.email || "Merchant",
        merchantEmail: rawUser.email || "",
        suspensionReason: ctrl?.admin_notes || "",
        appealMessage: message,
      });
      return jsonResponse({ ok: true, appeal }, 201);
    }
  }

  // Maintenance kill switch blocks platform writes while allowing public storefront GETs and /api/admin/*
  if (
    globalSettings?.maintenanceMode &&
    method !== "GET" &&
    method !== "HEAD" &&
    method !== "OPTIONS" &&
    !pathname.startsWith("/api/webhooks/") &&
    !pathname.startsWith("/api/internal/")
  ) {
    return jsonResponse(
      {
        error: globalSettings?.maintenanceMessage || "Platform maintenance in progress.",
        code: "MAINTENANCE_MODE",
      },
      503,
    );
  }

  // Hide suspended OR frozen merchant storefronts across all public storefront endpoints
  const publicStorefrontRouteMatch = /^\/api\/storefront\/([^/]+)(\/.*)?$/.exec(pathname);
  if (publicStorefrontRouteMatch?.[1]) {
    const seg1 = decodeURIComponent(publicStorefrontRouteMatch[1]).toLowerCase().trim();
    if (
      seg1 !== "mine" &&
      seg1 !== "sync" &&
      seg1 !== "ack-pending" &&
      seg1 !== "analytics" &&
      seg1 !== "abandoned-bag" &&
      SLUG_REGEX.test(seg1)
    ) {
      const blockReason = await isStorefrontBlocked(seg1);
      if (blockReason) {
        return jsonResponse(
          {
            error:
              blockReason === "frozen"
                ? "This storefront has been frozen by selliboo Trust & Safety."
                : "This storefront is temporarily unavailable.",
            suspended: blockReason === "suspended",
            frozen: blockReason === "frozen",
          },
          403,
        );
      }
    }
  }

  // Reject authenticated merchant writes when workspace is suspended + log impersonated writes
  const isMerchantWrite =
    method !== "GET" &&
    method !== "HEAD" &&
    method !== "OPTIONS" &&
    pathname !== "/api/settings/account/delete" &&
    !pathname.startsWith("/api/admin") &&
    !pathname.startsWith("/api/webhooks/") &&
    !pathname.startsWith("/api/internal/") &&
    !pathname.startsWith("/api/oauth/") &&
    !publicStorefrontRouteMatch;
  if (isMerchantWrite && request.headers.get("authorization")) {
    const authUser = await verifySupabaseUser(request);
    if (authUser && (await isWorkspaceSuspended(authUser.id))) {
      return jsonResponse(
        {
          error: "This workspace is suspended. Contact info@selliboo.com.ng.",
          code: "WORKSPACE_SUSPENDED",
        },
        403,
      );
    }
    if (authUser?.impersonatedBy) {
      await appendEnterpriseAuditDiff({
        admin_id: authUser.impersonatedBy.adminId,
        admin_email: authUser.impersonatedBy.adminEmail,
        action: "impersonated_merchant_write",
        target_type: "workspace",
        target_id: authUser.id,
        details: `${method} ${pathname}`,
        impersonated_user_id: authUser.id,
        severity: "high",
        ip_address: getClientIp(request),
      });
    }
  }

  if (pathname === "/api/ai/generate-section" && method === "POST") {
    return handleGenerateSection(request);
  }

  if (pathname === "/api/oauth/meta/start" && method === "GET") {
    return handleMetaOAuthStart(request);
  }

  if (
    (pathname === "/api/oauth/meta/callback" || pathname === "/api/oauth/meta/callback/") &&
    method === "GET"
  ) {
    return handleMetaOAuthCallback(request);
  }

  if (
    (pathname === "/api/oauth/meta/deauthorize" || pathname === "/api/oauth/meta/deauthorize/") &&
    (method === "POST" || method === "GET" || method === "HEAD")
  ) {
    return handleMetaDeauthorizeCallback(request);
  }

  if (
    (pathname === "/api/oauth/meta/data-deletion" ||
      pathname === "/api/oauth/meta/data-deletion/") &&
    (method === "POST" || method === "GET" || method === "HEAD")
  ) {
    return handleMetaDataDeletionCallback(request);
  }

  if (pathname === "/api/oauth/instagram/start" && method === "GET") {
    return handleInstagramOAuthStart(request);
  }

  if (
    (pathname === "/api/oauth/instagram/callback" ||
      pathname === "/api/oauth/instagram/callback/") &&
    method === "GET"
  ) {
    return handleInstagramOAuthCallback(request);
  }

  if (
    (pathname === "/api/oauth/instagram/deauthorize" ||
      pathname === "/api/oauth/instagram/deauthorize/") &&
    (method === "POST" || method === "GET" || method === "HEAD")
  ) {
    return handleInstagramDeauthorizeCallback(request);
  }

  if (pathname === "/api/oauth/tiktok/start" && method === "GET") {
    return handleTikTokOAuthStart(request);
  }

  if (
    (pathname === "/api/oauth/tiktok/callback" || pathname === "/api/oauth/tiktok/callback/") &&
    method === "GET"
  ) {
    return handleTikTokOAuthCallback(request);
  }

  if (pathname === "/api/webhooks/tiktok" && method === "GET") {
    return handleTikTokWebhookGet(request);
  }

  if (pathname === "/api/webhooks/tiktok" && method === "POST") {
    return handleTikTokWebhookPost(request);
  }

  if (pathname === "/api/channels/tiktok" && method === "POST") {
    return handleConnectChannel(request, "tiktok");
  }

  if (pathname === "/api/channels/tiktok" && method === "DELETE") {
    return handleDisconnectChannel(request, "tiktok");
  }

  if (pathname === "/api/settings/workspace" && method === "GET") {
    return handleGetSettingsWorkspace(request);
  }

  if (pathname === "/api/settings/section" && method === "PUT") {
    return handleUpdateSettingsSection(request);
  }

  if (pathname === "/api/settings/templates/sync" && method === "POST") {
    return handleSyncTemplates(request);
  }

  if (pathname === "/api/settings/billing/checkout" && method === "POST") {
    return handleBillingCheckout(request);
  }

  if (pathname === "/api/settings/billing/verify" && method === "POST") {
    return handleBillingVerify(request);
  }

  if (pathname === "/api/settings/export" && method === "GET") {
    return handleExportAccountData(request);
  }

  if (pathname === "/api/settings/account/delete" && method === "POST") {
    return handleDeleteAccount(request);
  }

  if (pathname === "/api/inbox/workspace" && method === "GET") {
    return handleGetInboxWorkspace(request);
  }

  if (pathname === "/api/inbox/thread-meta" && method === "POST") {
    return handleSaveThreadMeta(request);
  }

  if (pathname === "/api/inbox/quick-replies" && method === "POST") {
    return handleSaveQuickReplies(request);
  }

  if (pathname === "/api/inbox/team" && method === "POST") {
    return handleSaveStaffTeam(request);
  }

  if (pathname === "/api/inbox/suggest-reply" && method === "POST") {
    return handleSuggestReply(request);
  }

  if (pathname === "/api/inbox/suggest-reply/resolve" && method === "POST") {
    return handleResolveSuggestedReply(request);
  }

  if (pathname === "/api/inbox/media" && method === "POST") {
    return handleUploadInboxMedia(request);
  }

  const inboxMediaMatch = /^\/api\/inbox\/media\/([^/]+)$/.exec(pathname);
  if (inboxMediaMatch?.[1] && method === "GET") {
    return handleGetInboxMedia(request, decodeURIComponent(inboxMediaMatch[1]));
  }

  if (pathname === "/api/whatsapp/send" && method === "POST") {
    return handleSendWhatsApp(request);
  }

  if (pathname === "/api/channels" && method === "GET") {
    return handleGetChannels(request);
  }

  if (pathname === "/api/channels/permissions" && method === "GET") {
    return handleGetChannelPermissions(request);
  }

  if (pathname === "/api/channels/health" && method === "POST") {
    return handleCheckChannelsHealth(request);
  }

  if (pathname === "/api/channels/instagram/refresh" && method === "POST") {
    return handleRefreshInstagramToken(request);
  }

  if (pathname === "/api/channels/instagram/insights" && method === "GET") {
    return handleGetInstagramInsights(request);
  }

  if (pathname === "/api/channels/reply" && method === "POST") {
    return handleChannelReply(request);
  }

  const channelMatch = /^\/api\/channels\/(whatsapp|instagram|facebook)$/.exec(pathname);
  if (channelMatch?.[1]) {
    const ch = channelMatch[1] as "whatsapp" | "instagram" | "facebook";
    if (method === "POST") return handleConnectChannel(request, ch);
    if (method === "DELETE") return handleDisconnectChannel(request, ch);
  }

  if (pathname === "/api/storefront/mine" && method === "GET") {
    return handleGetMine(request);
  }

  if (pathname === "/api/storefront/sync" && method === "POST") {
    return handleSyncStorefront(request);
  }

  if (pathname === "/api/storefront/ack-pending" && method === "POST") {
    return handleAckPending(request);
  }

  if (pathname === "/api/storefront/analytics" && method === "GET") {
    return handleGetStorefrontAnalytics(request);
  }

  if (pathname === "/api/storefront/abandoned-bag/status" && method === "POST") {
    return handleUpdateAbandonedBagStatus(request);
  }

  if (pathname === "/api/orders/workspace" && method === "GET") {
    return handleGetOrdersWorkspace(request);
  }

  if (pathname === "/api/orders/create" && method === "POST") {
    return handleCreateOrderPipeline(request);
  }

  if (pathname === "/api/orders/pipeline" && method === "PUT") {
    return handleUpdateOrderPipeline(request);
  }

  if (pathname === "/api/payments/workspace" && method === "GET") {
    return handleGetPaymentsWorkspace(request);
  }

  if (pathname === "/api/payments/link" && method === "POST") {
    return handleGenerateOrderPaymentLink(request);
  }

  if (pathname === "/api/payments/verify-order" && method === "POST") {
    return handleVerifyOrderPayment(request);
  }

  if (pathname === "/api/payments/send-nudge" && method === "POST") {
    return handleSendPaymentNudgeOrReceipt(request);
  }

  if (pathname === "/api/payments/banks" && method === "GET") {
    return handleGetPaystackBanks(request);
  }

  if (pathname === "/api/payments/subaccount" && method === "POST") {
    return handleConnectPaystackSubaccount(request);
  }

  if (pathname === "/api/payments/refund/reconcile" && method === "POST") {
    return handleReconcilePaymentRefunds(request);
  }
  if (pathname === "/api/payments/refund" && method === "POST") {
    return handleIssuePaymentRefund(request);
  }

  if (pathname === "/api/payments/settlements/reconcile" && method === "POST") {
    return handleReconcileMerchantSettlements(request);
  }

  if (pathname === "/api/payments/verify" && method === "GET") {
    return handleVerifyPayment(request);
  }

  if (pathname === "/api/documents/links" && method === "POST") {
    return handleManageDocumentLinks(request);
  }

  const documentLogoMatch = /^\/api\/documents\/([^/]+)\/logo$/.exec(pathname);
  if (documentLogoMatch?.[1] && method === "GET") {
    return handleGetPublicDocumentLogo(request, decodeURIComponent(documentLogoMatch[1]));
  }

  const documentMatch = /^\/api\/documents\/([^/]+)$/.exec(pathname);
  if (documentMatch?.[1] && method === "GET") {
    return handleGetPublicDocument(request, decodeURIComponent(documentMatch[1]));
  }

  if (pathname === "/api/internal/webhooks/drain" && (method === "POST" || method === "GET")) {
    const cronSecret = process.env["CRON_SECRET"]?.trim();
    if (!cronSecret) {
      return jsonResponse({ error: "CRON_SECRET is not configured." }, 503);
    }
    const authHeader = (request.headers.get("authorization") ?? "").trim();
    const provided = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
    if (!provided || !safeTimingEqual(provided, cronSecret)) {
      return jsonResponse({ error: "Unauthorized worker drain request." }, 401);
    }
    const url = new URL(request.url);
    const rawLimit = Number(url.searchParams.get("limit") ?? "100");
    const limit = Number.isFinite(rawLimit)
      ? Math.max(1, Math.min(200, Math.floor(rawLimit)))
      : 100;
    try {
      const recovered = await recoverStuckWebhookJobs();
      const drained = await drainWebhookQueue({ limit });
      return jsonResponse({ ok: true, recovered, drained });
    } catch (err) {
      if (err instanceof WebhookDurabilityError) {
        return jsonResponse({ error: err.message, code: err.code, durable: false }, 503, {
          "Retry-After": "30",
        });
      }
      return jsonResponse(
        { error: err instanceof Error ? err.message : "Failed to drain webhook queue." },
        500,
      );
    }
  }

  if (pathname === "/api/webhooks/paystack" && method === "POST") {
    return handlePaystackWebhook(request);
  }

  const appWaMatch = /^\/api\/webhooks\/whatsapp\/app\/([^/]+)$/.exec(pathname);
  if (appWaMatch?.[1]) {
    const appId = decodeURIComponent(appWaMatch[1]);
    if (method === "GET") return handleWhatsAppWebhookGet(request);
    if (method === "POST") return handleWhatsAppWebhookPost(request, undefined, appId);
  }

  if (pathname === "/api/webhooks/whatsapp") {
    if (method === "GET") return handleWhatsAppWebhookGet(request);
    if (method === "POST") return handleWhatsAppWebhookPost(request);
  }

  const tenantWaMatch = /^\/api\/webhooks\/whatsapp\/([^/]+)$/.exec(pathname);
  if (tenantWaMatch?.[1]) {
    const tenantSlug = decodeURIComponent(tenantWaMatch[1]);
    if (method === "GET") return handleWhatsAppWebhookGet(request, tenantSlug);
    if (method === "POST") return handleWhatsAppWebhookPost(request, tenantSlug);
  }

  const appMetaMatch = /^\/api\/webhooks\/meta\/app\/([^/]+)$/.exec(pathname);
  if (appMetaMatch?.[1]) {
    const appId = decodeURIComponent(appMetaMatch[1]);
    if (method === "GET") return handleMetaWebhookGet(request);
    if (method === "POST") return handleMetaWebhookPost(request, "meta", undefined, appId);
  }

  if (pathname === "/api/webhooks/meta") {
    if (method === "GET") return handleMetaWebhookGet(request);
    if (method === "POST") return handleMetaWebhookPost(request, "meta");
  }

  const tenantMetaMatch = /^\/api\/webhooks\/meta\/([^/]+)$/.exec(pathname);
  if (tenantMetaMatch?.[1]) {
    const tenantSlug = decodeURIComponent(tenantMetaMatch[1]);
    if (method === "GET") return handleMetaWebhookGet(request, tenantSlug);
    if (method === "POST") return handleMetaWebhookPost(request, "meta", tenantSlug);
  }

  const appIgMatch = /^\/api\/webhooks\/instagram\/app\/([^/]+)$/.exec(pathname);
  if (appIgMatch?.[1]) {
    const appId = decodeURIComponent(appIgMatch[1]);
    if (method === "GET") return handleInstagramWebhookGet(request);
    if (method === "POST") return handleMetaWebhookPost(request, "instagram", undefined, appId);
  }

  if (pathname === "/api/webhooks/instagram") {
    if (method === "GET") return handleInstagramWebhookGet(request);
    if (method === "POST") return handleMetaWebhookPost(request, "instagram");
  }

  const tenantIgMatch = /^\/api\/webhooks\/instagram\/([^/]+)$/.exec(pathname);
  if (tenantIgMatch?.[1]) {
    const tenantSlug = decodeURIComponent(tenantIgMatch[1]);
    if (method === "GET") return handleInstagramWebhookGet(request, tenantSlug);
    if (method === "POST") return handleMetaWebhookPost(request, "instagram", tenantSlug);
  }

  const storefrontLogoMatch = /^\/api\/storefront\/([^/]+)\/logo$/.exec(pathname);
  if (storefrontLogoMatch?.[1] && (method === "GET" || method === "HEAD")) {
    return handlePublicStorefrontLogo(decodeURIComponent(storefrontLogoMatch[1]), method);
  }

  const storefrontMatch = /^\/api\/storefront\/([^/]+)$/.exec(pathname);
  if (storefrontMatch?.[1] && method === "GET") {
    return handlePublicGetStorefront(decodeURIComponent(storefrontMatch[1]), request);
  }

  const orderMatch = /^\/api\/storefront\/([^/]+)\/order$/.exec(pathname);
  if (orderMatch?.[1] && method === "POST") {
    return handlePublicCreateOrder(request, decodeURIComponent(orderMatch[1]));
  }

  const inquiryMatch = /^\/api\/storefront\/([^/]+)\/inquiry$/.exec(pathname);
  if (inquiryMatch?.[1] && method === "POST") {
    return handlePublicInquiry(request, decodeURIComponent(inquiryMatch[1]));
  }

  const validateCouponMatch = /^\/api\/storefront\/([^/]+)\/validate-coupon$/.exec(pathname);
  if (validateCouponMatch?.[1] && method === "POST") {
    return handlePublicValidateCoupon(request, decodeURIComponent(validateCouponMatch[1]));
  }

  const trackOrderMatch = /^\/api\/storefront\/([^/]+)\/track-order$/.exec(pathname);
  if (trackOrderMatch?.[1] && method === "POST") {
    return handlePublicTrackOrder(request, decodeURIComponent(trackOrderMatch[1]));
  }

  const abandonedBagMatch = /^\/api\/storefront\/([^/]+)\/abandoned-bag$/.exec(pathname);
  if (abandonedBagMatch?.[1] && method === "POST") {
    return handlePublicCaptureAbandonedBag(request, decodeURIComponent(abandonedBagMatch[1]));
  }

  const reviewMatch = /^\/api\/storefront\/([^/]+)\/reviews$/.exec(pathname);
  if (reviewMatch?.[1] && method === "POST") {
    return handlePublicSubmitReview(request, decodeURIComponent(reviewMatch[1]));
  }

  const trackEventMatch = /^\/api\/storefront\/([^/]+)\/track-event$/.exec(pathname);
  if (trackEventMatch?.[1] && method === "POST") {
    return handlePublicTrackEvent(request, decodeURIComponent(trackEventMatch[1]));
  }

  const catalogResponse = await handleCatalogRoute(request, {
    verifySupabaseUser,
    getUserScopedSupabaseClient,
    jsonResponse,
  });
  if (catalogResponse) return catalogResponse;

  const cfResponse = await handleCustomersAndFollowUpsRoute(request, {
    verifySupabaseUser,
    getUserScopedSupabaseClient,
    jsonResponse,
    sendWhatsAppCloudTextForUser,
    createPaystackLinkForFollowUp,
  });
  if (cfResponse) {
    if (pathname.startsWith("/api/follow-ups/drafts") && ["POST", "PUT", "DELETE"].includes(method) && cfResponse.ok) {
      const user = await verifySupabaseUser(request);
      if (user) {
        const { syncFollowupSchedule } = await import("./scheduler-source-sync.server");
        return syncFollowupSchedule(request, cfResponse, user.id);
      }
    }
    return cfResponse;
  }

  const insightsResponse = await handleInsightsRoute(request, {
    verifySupabaseUser,
    getUserScopedSupabaseClient,
    jsonResponse,
  });
  if (insightsResponse) return insightsResponse;

  const socialLeadsResponse = await handleSocialLeadsRoute(request, {
    verifySupabaseUser,
    getUserScopedSupabaseClient,
    jsonResponse,
  });
  if (socialLeadsResponse) return socialLeadsResponse;

  const socialContentResponse = await handleSocialContentRoute(request, {
    verifySupabaseUser,
    getUserScopedSupabaseClient,
    jsonResponse,
  });
  if (socialContentResponse) return socialContentResponse;

  const metaPlatformResponse = await handleMetaPlatformRoute(request, {
    verifySupabaseUser,
    getUserScopedSupabaseClient,
    jsonResponse,
  });
  if (metaPlatformResponse) return metaPlatformResponse;

  return jsonResponse({ error: "API route not found." }, 404);
}
