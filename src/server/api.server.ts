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
import { dispatch } from "./http/router";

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

export const ALLOWED_IMAGE_MIMES = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
  "image/gif",
]);
export const ALLOWED_AUDIO_MIMES = new Set([
  "audio/ogg",
  "audio/mpeg",
  "audio/mp3",
  "audio/mp4",
  "audio/webm",
  "audio/wav",
  "audio/aac",
  "audio/amr",
]);
export const MAX_MEDIA_BYTES = 6 * 1024 * 1024;

/** Shared across all instances via PostgreSQL (see rate-limit.server.ts). */
export async function checkRateLimit(bucketKey: string, maxRequests: number, windowMs: number): Promise<boolean> {
  return checkSharedLimit(bucketKey, maxRequests, windowMs, {
    failClosed: bucketKey.startsWith("payout-step-up:") || bucketKey.startsWith("delete:"),
  });
}

export function getClientIp(request: Request): string {
  const fwd = request.headers.get("x-forwarded-for");
  if (fwd) {
    const first = fwd.split(",")[0]?.trim();
    if (first) return first;
  }
  return request.headers.get("x-real-ip")?.trim() || "unknown";
}

export function getSupabasePublicConfig() {
  return {
    url: process.env["SUPABASE_URL"] || process.env["VITE_SUPABASE_URL"] || DEFAULT_SUPABASE_URL,
    key:
      process.env["SUPABASE_PUBLISHABLE_KEY"] ||
      process.env["VITE_SUPABASE_PUBLISHABLE_KEY"] ||
      DEFAULT_SUPABASE_KEY,
  };
}

export function jsonResponse(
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

export async function verifySupabaseUser(request: Request): Promise<{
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

export function getUserScopedSupabaseClient(request: Request): SupabaseClient<Database> | null {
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

export async function tryMirrorOrderToSupabaseAdmin(order: PendingStorefrontOrder): Promise<boolean> {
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

export async function tryMirrorInquiryToSupabaseAdmin(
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

export async function lookupProfileByUserIdFromSupabasePostgres(userId: string): Promise<{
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

export function safeTimingEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}


export function getPlatformSupportInfo() {
  return {
    name: "selliboo",
    supportPhone: process.env["PLATFORM_SUPPORT_PHONE"]?.trim() || "+234 800 652 7467",
    supportEmail: process.env["PLATFORM_SUPPORT_EMAIL"]?.trim() || "support@selliboo.com.ng",
  };
}

export function createDocumentToken(params: {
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

export function maskPhone(v: string): string {
  const d = v.replace(/\s+/g, "");
  return d.length <= 6 ? d.replace(/.(?=.{2})/g, "•") : `${d.slice(0, 4)}•••${d.slice(-3)}`;
}

export function maskEmail(v: string): string {
  const [name, domain] = v.split("@");
  if (!name || !domain) return v ? "•••" : "";
  return `${name.slice(0, 2)}•••@${domain}`;
}

export function resolvePublicPayerEmail(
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

export async function requireVerifiedPayoutDestination(userId: string): Promise<PayoutDestinationCheck> {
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

export function payoutAccountErrorResponse(error: unknown): Response {
  if (error instanceof PayoutAccountError) {
    return jsonResponse({ error: error.message, code: error.code }, error.status);
  }
  console.error("[payments/subaccount] activation failed", error);
  return jsonResponse(
    { error: "Could not activate the payout account. Online checkout remains disabled." },
    503,
  );
}

export function buildPaystackSubaccountFields(params: {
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

export const AckPendingBodySchema = z.object({
  orderIds: z.array(z.string().min(1)).max(100).default([]),
  inquiryIds: z.array(z.string().min(1)).max(100).default([]),
});

export const CheckoutBodySchema = z.object({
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

export const InquirySubmitSchema = z.object({
  sectionId: z.string().min(1).max(80),
  customerName: z.string().trim().min(2, "Enter your name").max(120),
  contact: z.string().trim().max(80).optional(),
  answers: z.record(z.string().max(500)).default({}),
});

export const SendWhatsAppBodySchema = z.object({
  customerName: z.string().trim().min(1, "Customer name is required").max(120),
  customerPhone: z.string().trim().max(30).optional(),
  message: z.string().trim().min(1, "Message is required").max(1600),
  orderNumber: z.number().int().positive().optional(),
  itemsSummary: z.string().trim().max(500).optional(),
  amount: z.number().int().min(0).optional(),
  attachPaystackLink: z.boolean().default(false),
});

export const ConnectWhatsAppSchema = z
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

export const ConnectInstagramSchema = z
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

export const ConnectFacebookSchema = z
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

export const ConnectTikTokSchema = z
  .object({
    handle: z.string().trim().max(80).default(""),
    displayName: z.string().trim().max(120).default(""),
    accountType: z.literal("business").default("business"),
    connectionMode: z.enum(["oauth", "easy", "manual"]).optional(),
  })
  .refine((d) => d.handle.replace(/^@/, "").length >= 2 || d.displayName.length >= 2, {
    message: "Enter your TikTok Business @handle (e.g. @mybrand)",
  });

export const ChannelReplySchema = z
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

export const ThreadMetaSchema = z.object({
  conversationId: z.string().trim().min(1).max(120),
  internalNote: z.string().max(1500).optional(),
  assignedToId: z.string().max(80).optional(),
  statusLabel: z.enum(["needs_action", "waiting_customer", "handled"]).optional(),
  customerIdentityId: z.string().trim().min(1).max(160).optional(),
});

export const QuickRepliesSaveSchema = z.object({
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

export const StaffSaveSchema = z.object({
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

export const SuggestReplySchema = z.object({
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

export const ResolveSuggestReplySchema = z.object({
  conversationId: z.string().trim().min(1).max(120),
  action: z.enum(["approve", "dismiss"]),
});

export const UploadMediaSchema = z.object({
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

export const ValidateCouponBodySchema = z.object({
  code: z.string().trim().min(1, "Enter a promo code").max(40),
  itemsSubtotal: z.number().min(0).max(100_000_000),
});

export const TrackOrderBodySchema = z.object({
  orderQuery: z.string().trim().min(1, "Enter your order number or payment reference").max(80),
  phone: z.string().trim().min(7, "Enter the phone number used for this order").max(30),
});

export function extractPhoneTail(phone?: string | null): string {
  const d = (phone || "").replace(/\D/g, "");
  return d.length >= 10 ? d.slice(-10) : d;
}

export const AbandonedBagBodySchema = z.object({
  customerName: z.string().trim().max(120).default(""),
  customerPhone: z.string().trim().min(7, "Enter a valid phone number").max(30),
  customerEmail: z.string().trim().max(160).default(""),
  itemsSummary: z.string().trim().min(1).max(600),
  subtotal: z.number().int().min(0).max(100_000_000),
});

export const PublicReviewBodySchema = z.object({
  productId: z.string().trim().max(100).optional(),
  orderNumber: z.coerce.number().int().min(1).max(9_999_999),
  phone: z.string().trim().min(7, "Enter the phone number used on your order").max(30),
  rating: z.number().int().min(1).max(5),
  comment: z.string().trim().min(5, "Write a brief review (at least 5 characters)").max(800),
});

export const TrackEventBodySchema = z.object({
  event: StorefrontAnalyticsEventTypeSchema.exclude(["purchase"]),
  productId: z.string().trim().max(100).optional(),
});

export const UpdateAbandonedBagStatusSchema = z.object({
  bagId: z.string().trim().min(1).max(80),
  status: z.enum(["open", "recovered", "dismissed"]),
});

export async function sendWhatsAppCloudTextForUser(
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

export async function syncPaymentOutcomeToSupabaseAndReceipt(params: {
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

export function parseOrderNumberFromReference(reference: string): number | undefined {
  const m = /^OJA-(\d+)-/i.exec(reference.trim());
  if (!m?.[1]) return undefined;
  const num = Number.parseInt(m[1], 10);
  return Number.isFinite(num) && num > 0 ? num : undefined;
}

type PaystackIntentCheck =
  | { ok: true; userId: string; record: PaymentRecord; data: PaystackVerificationData }
  | { ok: false; status: 403 | 404 | 409 | 502; error: string };

/** Stored intent lookup shared by every Paystack entry point; never creates records. */
export async function loadPaystackIntentForReference(params: {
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
export async function verifyPaystackReferenceAgainstIntent(params: {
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

/** Ledger gate for any refund event, from a webhook or a reconciliation read. */
export async function applyPaystackRefundEvent(p: {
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
  const userId = await (await paymentsDomain()).applyRefundOutcomeToPayment({
    reference: p.reference,
    kind: p.status,
    amount,
    providerRefundId: p.providerRefundId,
    failure: p.failure,
  });
  return { userId, ledger: result.outcome };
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

export function normalizeMime(raw?: string): string {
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

export function isMetaOAuthConfigured(): boolean {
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

export async function buildPublicChannelsStatus(userId: string): Promise<TenantChannelsPublicStatus> {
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

export async function disconnectTenantChannelById(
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

let ephemeralOAuthSecret: string | null = null;

function getEphemeralOAuthSecret(): string {
  if (!ephemeralOAuthSecret) {
    ephemeralOAuthSecret = crypto.randomBytes(32).toString("hex");
  }
  return ephemeralOAuthSecret;
}

export function getMetaOAuthSigningKey(): string {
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

export function isMetaPkceEnabled(): boolean {
  const raw = (process.env["META_DISABLE_PKCE"] || "").trim().toLowerCase();
  return raw !== "1" && raw !== "true" && raw !== "yes";
}

export function isAllowedOAuthOrigin(rawOrigin: string): boolean {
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

export function resolveOAuthBaseOrigin(request: Request, clientOrigin: string): string {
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

export function escapeHtml(text: string): string {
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
export async function consumeOAuthStateNonce(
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

export function oauthSessionUnavailableResponse(): Response {
  return jsonResponse(
    {
      configured: false,
      code: "oauth_session_store_unavailable",
      error: "Could not start a secure connection right now. Please try again shortly.",
    },
    503,
  );
}

export async function signOAuthState(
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

export function isAllowedMetaCallbackUri(rawUri: string): boolean {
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

export function parseRequestedCapabilitiesParam(raw: string | null): string[] | undefined {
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

export function sanitizeSafeMetaGraphNextUrl(rawNext: unknown): string | null {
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

export async function buildMetaUnifiedOAuthResponse(opts: {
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

export function isAllowedInstagramCallbackUri(rawUri: string): boolean {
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

function decodeBase64UrlToBuffer(input: string): Buffer {
  const normalized = input.replace(/-/g, "+").replace(/_/g, "/");
  const padLen = (4 - (normalized.length % 4)) % 4;
  return Buffer.from(`${normalized}${"=".repeat(padLen)}`, "base64");
}

export function parseAndVerifyMetaSignedRequest(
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

export async function extractMetaSignedRequest(request: Request): Promise<string> {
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

export const CreateOrderPipelineSchema = z.object({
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

export const UpdateOrderPipelineSchema = z.object({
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

export async function ensureCustomerInUserSupabase(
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

export const GeneratePaymentLinkSchema = z.object({
  key: z.string().trim().min(1).max(140),
  balanceOnly: z.boolean().optional(),
});

export const VerifyOrderPaymentSchema = z.object({
  key: z.string().trim().min(1).max(140),
  reference: z.string().trim().min(2).max(120).optional(),
});

export const SendPaymentNudgeSchema = z.object({
  key: z.string().trim().min(1).max(140),
  kind: z.enum(["nudge", "receipt"]),
  message: z.string().trim().min(2).max(2000),
  conversationId: z.string().trim().max(160).optional(),
  customerIdentityId: z.string().trim().max(160).optional(),
});

export const ConnectPaystackSubaccountSchema = z.object({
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

export const IssuePaymentRefundSchema = z.object({
  key: z.string().trim().min(1).max(140),
  refundType: z.enum(["partial", "full"]),
  amount: z.number().int().min(1).max(100000000),
  reason: z.string().trim().min(2).max(300),
  idempotencyKey: z.string().trim().min(8).max(120).optional(),
});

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
export async function reconcileOpenRefunds(userId: string, paymentKey: string, paystackKey: string): Promise<void> {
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
export async function updateRefundAttempt(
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

export async function markRefundAttemptFailed(userId: string, paymentKey: string, ledgerId: string, failure: string) {
  await updateRefundAttempt(userId, paymentKey, `RFND-${ledgerId}`, (rec) => ({
    ...rec,
    refundStatus: "failed",
    refundPendingAmount: 0,
    refundFailureReason: failure.slice(0, 300),
    updatedAt: new Date().toISOString(),
  }));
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
      const outcome = await (await paymentsDomain()).processPaystackWebhookPayload(ev.rawPayload);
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


const paymentsDomain = () => import("./domains/payments/handlers");

const storefrontDomain = () => import("./domains/storefront/handlers");

const ordersDomain = () => import("./domains/orders/handlers");

const inboxDomain = () => import("./domains/inbox/handlers");

const channelsDomain = () => import("./domains/channels/handlers");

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
    checkTenantChannelsHealth: async (...args: Parameters<typeof import("./domains/channels/handlers").runTenantChannelsHealthCheck>) =>
      (await channelsDomain()).runTenantChannelsHealthCheck(...args),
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
    return (await channelsDomain()).handleMetaOAuthStart(request);
  }

  if (
    (pathname === "/api/oauth/meta/callback" || pathname === "/api/oauth/meta/callback/") &&
    method === "GET"
  ) {
    return (await channelsDomain()).handleMetaOAuthCallback(request);
  }

  if (
    (pathname === "/api/oauth/meta/deauthorize" || pathname === "/api/oauth/meta/deauthorize/") &&
    (method === "POST" || method === "GET" || method === "HEAD")
  ) {
    return (await channelsDomain()).handleMetaDeauthorizeCallback(request);
  }

  if (
    (pathname === "/api/oauth/meta/data-deletion" ||
      pathname === "/api/oauth/meta/data-deletion/") &&
    (method === "POST" || method === "GET" || method === "HEAD")
  ) {
    return (await channelsDomain()).handleMetaDataDeletionCallback(request);
  }

  if (pathname === "/api/oauth/instagram/start" && method === "GET") {
    return (await channelsDomain()).handleInstagramOAuthStart(request);
  }

  if (
    (pathname === "/api/oauth/instagram/callback" ||
      pathname === "/api/oauth/instagram/callback/") &&
    method === "GET"
  ) {
    return (await channelsDomain()).handleInstagramOAuthCallback(request);
  }

  if (
    (pathname === "/api/oauth/instagram/deauthorize" ||
      pathname === "/api/oauth/instagram/deauthorize/") &&
    (method === "POST" || method === "GET" || method === "HEAD")
  ) {
    return (await channelsDomain()).handleInstagramDeauthorizeCallback(request);
  }

  if (pathname === "/api/oauth/tiktok/start" && method === "GET") {
    return (await channelsDomain()).handleTikTokOAuthStart(request);
  }

  if (
    (pathname === "/api/oauth/tiktok/callback" || pathname === "/api/oauth/tiktok/callback/") &&
    method === "GET"
  ) {
    return (await channelsDomain()).handleTikTokOAuthCallback(request);
  }

  if (pathname === "/api/webhooks/tiktok" && method === "GET") {
    return handleTikTokWebhookGet(request);
  }

  if (pathname === "/api/webhooks/tiktok" && method === "POST") {
    return handleTikTokWebhookPost(request);
  }

  if (pathname === "/api/channels/tiktok" && method === "POST") {
    return (await channelsDomain()).handleConnectChannel(request, "tiktok");
  }

  if (pathname === "/api/channels/tiktok" && method === "DELETE") {
    return (await channelsDomain()).handleDisconnectChannel(request, "tiktok");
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
    return (await inboxDomain()).handleGetInboxWorkspace(request);
  }

  if (pathname === "/api/inbox/thread-meta" && method === "POST") {
    return (await inboxDomain()).handleSaveThreadMeta(request);
  }

  if (pathname === "/api/inbox/quick-replies" && method === "POST") {
    return (await inboxDomain()).handleSaveQuickReplies(request);
  }

  if (pathname === "/api/inbox/team" && method === "POST") {
    return (await inboxDomain()).handleSaveStaffTeam(request);
  }

  if (pathname === "/api/inbox/suggest-reply" && method === "POST") {
    return (await inboxDomain()).handleSuggestReply(request);
  }

  if (pathname === "/api/inbox/suggest-reply/resolve" && method === "POST") {
    return (await inboxDomain()).handleResolveSuggestedReply(request);
  }

  if (pathname === "/api/inbox/media" && method === "POST") {
    return (await inboxDomain()).handleUploadInboxMedia(request);
  }

  const inboxMediaMatch = /^\/api\/inbox\/media\/([^/]+)$/.exec(pathname);
  if (inboxMediaMatch?.[1] && method === "GET") {
    return (await inboxDomain()).handleGetInboxMedia(request, decodeURIComponent(inboxMediaMatch[1]));
  }

  if (pathname === "/api/whatsapp/send" && method === "POST") {
    return (await inboxDomain()).handleSendWhatsApp(request);
  }

  if (pathname === "/api/channels" && method === "GET") {
    return (await channelsDomain()).handleGetChannels(request);
  }

  if (pathname === "/api/channels/permissions" && method === "GET") {
    return (await channelsDomain()).handleGetChannelPermissions(request);
  }

  if (pathname === "/api/channels/health" && method === "POST") {
    return (await channelsDomain()).handleCheckChannelsHealth(request);
  }

  if (pathname === "/api/channels/instagram/refresh" && method === "POST") {
    return (await channelsDomain()).handleRefreshInstagramToken(request);
  }

  if (pathname === "/api/channels/instagram/insights" && method === "GET") {
    return (await channelsDomain()).handleGetInstagramInsights(request);
  }

  if (pathname === "/api/channels/reply" && method === "POST") {
    return (await channelsDomain()).handleChannelReply(request);
  }

  const channelMatch = /^\/api\/channels\/(whatsapp|instagram|facebook)$/.exec(pathname);
  if (channelMatch?.[1]) {
    const ch = channelMatch[1] as "whatsapp" | "instagram" | "facebook";
    if (method === "POST") return (await channelsDomain()).handleConnectChannel(request, ch);
    if (method === "DELETE") return (await channelsDomain()).handleDisconnectChannel(request, ch);
  }

  if (pathname === "/api/storefront/mine" && method === "GET") {
    return (await storefrontDomain()).handleGetMine(request);
  }

  if (pathname === "/api/storefront/sync" && method === "POST") {
    return (await storefrontDomain()).handleSyncStorefront(request);
  }

  if (pathname === "/api/storefront/ack-pending" && method === "POST") {
    return (await storefrontDomain()).handleAckPending(request);
  }

  if (pathname === "/api/storefront/analytics" && method === "GET") {
    return (await storefrontDomain()).handleGetStorefrontAnalytics(request);
  }

  if (pathname === "/api/storefront/abandoned-bag/status" && method === "POST") {
    return (await storefrontDomain()).handleUpdateAbandonedBagStatus(request);
  }

  if (pathname === "/api/orders/workspace" && method === "GET") {
    return (await ordersDomain()).handleGetOrdersWorkspace(request);
  }

  if (pathname === "/api/orders/create" && method === "POST") {
    return (await ordersDomain()).handleCreateOrderPipeline(request);
  }

  if (pathname === "/api/orders/pipeline" && method === "PUT") {
    return (await ordersDomain()).handleUpdateOrderPipeline(request);
  }

  if (pathname === "/api/payments/workspace" && method === "GET") {
    return (await paymentsDomain()).handleGetPaymentsWorkspace(request);
  }

  if (pathname === "/api/payments/link" && method === "POST") {
    return (await paymentsDomain()).handleGenerateOrderPaymentLink(request);
  }

  if (pathname === "/api/payments/verify-order" && method === "POST") {
    return (await paymentsDomain()).handleVerifyOrderPayment(request);
  }

  if (pathname === "/api/payments/send-nudge" && method === "POST") {
    return (await paymentsDomain()).handleSendPaymentNudgeOrReceipt(request);
  }

  if (pathname === "/api/payments/banks" && method === "GET") {
    return (await paymentsDomain()).handleGetPaystackBanks(request);
  }

  if (pathname === "/api/payments/subaccount" && method === "POST") {
    return (await paymentsDomain()).handleConnectPaystackSubaccount(request);
  }

  if (pathname === "/api/payments/refund/reconcile" && method === "POST") {
    return (await paymentsDomain()).handleReconcilePaymentRefunds(request);
  }
  if (pathname === "/api/payments/refund" && method === "POST") {
    return (await paymentsDomain()).handleIssuePaymentRefund(request);
  }

  if (pathname === "/api/payments/settlements/reconcile" && method === "POST") {
    return (await paymentsDomain()).handleReconcileMerchantSettlements(request);
  }

  if (pathname === "/api/payments/verify" && method === "GET") {
    return (await paymentsDomain()).handleVerifyPayment(request);
  }

  if (pathname.startsWith("/api/documents/")) {
    const { documentRoutes } = await import("./domains/documents/routes");
    const res = await dispatch(documentRoutes, request);
    if (res) return res;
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
    return (await paymentsDomain()).handlePaystackWebhook(request);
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
    return (await storefrontDomain()).handlePublicStorefrontLogo(decodeURIComponent(storefrontLogoMatch[1]), method);
  }

  const storefrontMatch = /^\/api\/storefront\/([^/]+)$/.exec(pathname);
  if (storefrontMatch?.[1] && method === "GET") {
    return (await storefrontDomain()).handlePublicGetStorefront(decodeURIComponent(storefrontMatch[1]), request);
  }

  const orderMatch = /^\/api\/storefront\/([^/]+)\/order$/.exec(pathname);
  if (orderMatch?.[1] && method === "POST") {
    return (await storefrontDomain()).handlePublicCreateOrder(request, decodeURIComponent(orderMatch[1]));
  }

  const inquiryMatch = /^\/api\/storefront\/([^/]+)\/inquiry$/.exec(pathname);
  if (inquiryMatch?.[1] && method === "POST") {
    return (await storefrontDomain()).handlePublicInquiry(request, decodeURIComponent(inquiryMatch[1]));
  }

  const validateCouponMatch = /^\/api\/storefront\/([^/]+)\/validate-coupon$/.exec(pathname);
  if (validateCouponMatch?.[1] && method === "POST") {
    return (await storefrontDomain()).handlePublicValidateCoupon(request, decodeURIComponent(validateCouponMatch[1]));
  }

  const trackOrderMatch = /^\/api\/storefront\/([^/]+)\/track-order$/.exec(pathname);
  if (trackOrderMatch?.[1] && method === "POST") {
    return (await storefrontDomain()).handlePublicTrackOrder(request, decodeURIComponent(trackOrderMatch[1]));
  }

  const abandonedBagMatch = /^\/api\/storefront\/([^/]+)\/abandoned-bag$/.exec(pathname);
  if (abandonedBagMatch?.[1] && method === "POST") {
    return (await storefrontDomain()).handlePublicCaptureAbandonedBag(request, decodeURIComponent(abandonedBagMatch[1]));
  }

  const reviewMatch = /^\/api\/storefront\/([^/]+)\/reviews$/.exec(pathname);
  if (reviewMatch?.[1] && method === "POST") {
    return (await storefrontDomain()).handlePublicSubmitReview(request, decodeURIComponent(reviewMatch[1]));
  }

  const trackEventMatch = /^\/api\/storefront\/([^/]+)\/track-event$/.exec(pathname);
  if (trackEventMatch?.[1] && method === "POST") {
    return (await storefrontDomain()).handlePublicTrackEvent(request, decodeURIComponent(trackEventMatch[1]));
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
