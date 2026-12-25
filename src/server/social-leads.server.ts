import crypto from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { Database } from "../integrations/supabase/types";
import { isSafeHttpOrLocalUrl, type InboxMessageDelivery } from "../lib/storefront-types";
import {
  classifyCommentIntent,
  getLeadLastActionMs,
  normalizeHandle,
  SocialLeadIntentCategorySchema,
  SocialLeadPlatformSchema,
  SocialLeadStatusSchema,
  type MetaLeadSyncStatus,
  type SocialLeadCatalogOption,
  type SocialLeadIntentCategory,
  type SocialLeadMetrics,
  type SocialLeadPlatform,
  type SocialLeadPostSummary,
  type SocialLeadRecord,
  type SocialLeadReplyEntry,
  type SocialLeadThreadCommentReply,
  type SocialLeadThreadResponse,
  type TikTokLeadSyncStatus,
} from "../lib/social-leads";
import {
  buildMetaReconnectUrl,
  checkMetaCapabilityAccess,
  classifyMetaGraphError,
  type MetaCapabilityId,
  type MetaPermissionBlockedDetails,
} from "../lib/meta-permissions";
import { recordMetaGraphErrorIntoSnapshot } from "./meta-permissions.server";
import {
  appendInboxWhisperNote,
  appendTenantSocialLead,
  bindConversationCustomerIdentity,
  findConversationIdForCustomerIdentity,
  getConnectedChannelAssetId,
  getInstagramGraphApiBase,
  getStorefrontByUserId,
  getSupabaseAdminConfig,
  getTenantBusinessTikTok,
  getTenantCatalogWorkspace,
  getTenantChannels,
  getTenantInboxWorkspace,
  getTenantSocialLeadsWorkspace,
  incrementTenantSuppressedNoise,
  recordInboxMessageDelivery,
  resolveTenantExternalContact,
  saveTenantExternalContactIdentity,
  updateTenantSocialLeadsWorkspace,
  upsertTenantChannels,
} from "./storefront-store.server";
import {
  createInstagramAdapter,
  sendFacebookPageMessengerMessage,
} from "./instagram-adapters.server";
import {
  fetchTikTokBusinessRecentComments,
  sendTikTokBusinessCommentReply,
  sendTikTokBusinessDirectMessage,
} from "./tiktok.server";

export interface SocialLeadsRouteDeps {
  verifySupabaseUser: (
    request: Request,
  ) => Promise<{ id: string; email?: string | undefined } | null>;
  getUserScopedSupabaseClient: (request: Request) => SupabaseClient<Database> | null;
  jsonResponse: (data: unknown, status?: number) => Response;
}

const IngestManualCommentSchema = z.object({
  platform: SocialLeadPlatformSchema,
  commenterHandle: z.string().trim().min(1, "Enter the commenter's handle").max(100),
  commenterName: z.string().trim().max(120).optional(),
  commentText: z.string().trim().min(1, "Enter the comment text").max(2000),
  postId: z.string().trim().max(180).optional(),
  postCaption: z.string().trim().max(400).optional(),
  postMediaUrl: z.string().trim().max(1500).optional(),
  productId: z.string().trim().max(120).optional(),
});

const ReplyDmSchema = z.object({
  leadId: z.string().min(1).max(120),
  message: z.string().trim().min(2, "Enter a DM reply").max(2000),
  productId: z.string().trim().max(120).nullable().optional(),
  manualConfirm: z.boolean().optional(),
});

const ReplyPublicSchema = z.object({
  leadId: z.string().min(1).max(120),
  message: z.string().trim().min(2, "Enter a public reply").max(1000),
  manualConfirm: z.boolean().optional(),
});

const ConvertCustomerSchema = z.object({
  leadId: z.string().min(1).max(120),
});

const UpdateLeadStatusSchema = z.object({
  leadId: z.string().min(1).max(120),
  status: SocialLeadStatusSchema.optional(),
  productId: z.string().trim().max(120).nullable().optional(),
  applyProductToPost: z.boolean().optional(),
});

const ModerateCommentSchema = z.object({
  leadId: z.string().min(1).max(120),
  action: z.enum(["hide", "unhide"]),
});

function platformDisplayName(platform: SocialLeadPlatform): "Instagram" | "TikTok" | "Facebook" {
  if (platform === "instagram") return "Instagram";
  if (platform === "tiktok") return "TikTok";
  return "Facebook";
}

function autoMatchCatalogProduct(params: {
  commentText: string;
  postCaption: string;
  postId: string;
  existingLeads: SocialLeadRecord[];
  products: SocialLeadCatalogOption[];
}): SocialLeadCatalogOption | undefined {
  const samePostLead = params.existingLeads.find((l) => l.postId === params.postId && l.productId);
  if (samePostLead?.productId) {
    const matched = params.products.find((p) => p.id === samePostLead.productId);
    if (matched) return matched;
  }

  const haystack = `${params.postCaption} ${params.commentText}`.toLowerCase();
  if (!haystack.trim()) return undefined;

  let bestProduct: SocialLeadCatalogOption | undefined;
  let bestScore = 0;

  for (const prod of params.products) {
    if (!prod.visible) continue;
    const cleanName = prod.name.trim().toLowerCase();
    if (!cleanName) continue;
    if (haystack.includes(cleanName)) {
      return prod;
    }
    const tokens = cleanName
      .split(/\s+/)
      .map((t) => t.replace(/[^a-z0-9]/g, ""))
      .filter((t) => t.length >= 4);
    if (tokens.length === 0) continue;
    const hits = tokens.filter((tok) => haystack.includes(tok)).length;
    if (hits > 0 && hits > bestScore) {
      bestScore = hits;
      bestProduct = prod;
    }
  }

  return bestScore >= 1 ? bestProduct : undefined;
}

async function loadCatalogOptionsForUser(
  userId: string,
  db?: SupabaseClient<Database> | null,
): Promise<{
  products: SocialLeadCatalogOption[];
  storefrontSlug: string;
  businessName: string;
}> {
  const [catalogWs, storefront] = await Promise.all([
    getTenantCatalogWorkspace(userId),
    getStorefrontByUserId(userId),
  ]);

  const byId = new Map<string, SocialLeadCatalogOption>();

  if (db) {
    try {
      const { data: sbProducts } = await db
        .from("products")
        .select("id, name, price, visible")
        .eq("user_id", userId)
        .order("created_at", { ascending: false });
      for (const row of sbProducts ?? []) {
        byId.set(row.id, {
          id: row.id,
          name: row.name,
          price: Math.max(0, Math.round(row.price || 0)),
          visible: row.visible,
        });
      }
    } catch {
      // Fall back cleanly to catalog/storefront snapshot
    }
  }

  for (const p of storefront?.products ?? []) {
    const existing = byId.get(p.id);
    byId.set(p.id, {
      id: p.id,
      name: p.name || existing?.name || "Product",
      price:
        typeof p.price === "number" ? Math.max(0, Math.round(p.price)) : (existing?.price ?? 0),
      visible: p.visible ?? existing?.visible ?? true,
      ...(p.imageUrl && isSafeHttpOrLocalUrl(p.imageUrl) ? { imageUrl: p.imageUrl } : {}),
    });
  }

  for (const prod of Object.values(catalogWs.products)) {
    const existing = byId.get(prod.id);
    const coverImg =
      prod.photos?.find((ph) => isSafeHttpOrLocalUrl(ph.url))?.url ?? existing?.imageUrl;
    byId.set(prod.id, {
      id: prod.id,
      name: prod.name || existing?.name || "Product",
      price:
        typeof prod.price === "number"
          ? Math.max(0, Math.round(prod.price))
          : (existing?.price ?? 0),
      visible: existing?.visible ?? prod.available ?? true,
      ...(coverImg ? { imageUrl: coverImg } : {}),
    });
  }

  return {
    products: Array.from(byId.values()),
    storefrontSlug: storefront?.slug ?? "",
    businessName: storefront?.businessName ?? "Your shop",
  };
}

export async function ingestSocialCommentWebhook(params: {
  userId: string;
  platform: SocialLeadPlatform;
  assetId?: string | undefined;
  postId?: string | undefined;
  postCaption?: string | undefined;
  postMediaUrl?: string | undefined;
  postTimestamp?: string | undefined;
  postViewCount?: number | undefined;
  commentId: string;
  commenterHandle: string;
  commenterName?: string | undefined;
  commenterAvatar?: string | undefined;
  commenterId?: string | undefined;
  commentText: string;
  explicitProductId?: string | undefined;
}): Promise<{
  stored: boolean;
  inserted?: boolean | undefined;
  lead?: SocialLeadRecord | undefined;
  suppressedReason?: string | undefined;
  suppressedLabel?: string | undefined;
}> {
  const classification = classifyCommentIntent(params.commentText);
  if (!classification.isLead || !classification.category || !classification.confidence) {
    await incrementTenantSuppressedNoise(params.userId, 1);
    return {
      stored: false,
      suppressedReason: classification.suppressedReason,
      suppressedLabel: classification.suppressedLabel,
    };
  }

  const [existingWs, catalogInfo, tenantChannels] = await Promise.all([
    getTenantSocialLeadsWorkspace(params.userId),
    loadCatalogOptionsForUser(params.userId),
    params.assetId?.trim() ? Promise.resolve(null) : getTenantChannels(params.userId),
  ]);

  const resolvedAssetId =
    params.assetId?.trim() || getConnectedChannelAssetId(tenantChannels, params.platform);

  const cleanPostId = (params.postId || "").trim() || "general";
  const cleanCaption = (params.postCaption || "").trim().slice(0, 400);
  const explicitProduct = params.explicitProductId
    ? catalogInfo.products.find((p) => p.id === params.explicitProductId)
    : undefined;
  const matchedProduct =
    explicitProduct ??
    autoMatchCatalogProduct({
      commentText: params.commentText,
      postCaption: cleanCaption,
      postId: cleanPostId,
      existingLeads: existingWs.leads,
      products: catalogInfo.products,
    });

  const handle = normalizeHandle(params.commenterHandle || params.commenterName || "buyer");
  const displayName = (params.commenterName || "").trim() || handle;

  const savedIdentity = params.commenterId
    ? await saveTenantExternalContactIdentity({
        userId: params.userId,
        channelOrProvider: params.platform,
        assetId: resolvedAssetId,
        providerScopedId: params.commenterId,
        displayName,
        handle,
      })
    : null;

  const nowIso = new Date().toISOString();
  const safePostMediaUrl =
    params.postMediaUrl && isSafeHttpOrLocalUrl(params.postMediaUrl)
      ? params.postMediaUrl.trim()
      : matchedProduct?.imageUrl;
  const safeAvatarUrl =
    params.commenterAvatar && isSafeHttpOrLocalUrl(params.commenterAvatar)
      ? params.commenterAvatar.trim()
      : undefined;

  const lead: SocialLeadRecord = {
    id: `sl_${crypto.createHash("sha256").update(`${params.userId}:${params.platform}:${params.commentId.trim()}`).digest("hex").slice(0, 16)}`,
    userId: params.userId,
    platform: params.platform,
    ...(resolvedAssetId && resolvedAssetId !== "default" ? { assetId: resolvedAssetId } : {}),
    ...(savedIdentity ? { customerIdentityId: savedIdentity.id } : {}),
    postId: cleanPostId,
    postCaption: cleanCaption,
    ...(safePostMediaUrl ? { postMediaUrl: safePostMediaUrl } : {}),
    ...(params.postTimestamp ? { postTimestamp: params.postTimestamp } : {}),
    ...(typeof params.postViewCount === "number" ? { postViewCount: params.postViewCount } : {}),
    commentId: params.commentId.trim(),
    commenterHandle: handle,
    commenterName: displayName,
    ...(safeAvatarUrl ? { commenterAvatar: safeAvatarUrl } : {}),
    ...(params.commenterId ? { commenterId: params.commenterId.trim() } : {}),
    commentText: params.commentText.trim().slice(0, 2000),
    intentCategory: classification.category,
    secondaryCategories: classification.secondaryCategories,
    matchedKeywords: classification.matchedKeywords,
    confidence: classification.confidence,
    status: "pending",
    ...(matchedProduct
      ? {
          productId: matchedProduct.id,
          productName: matchedProduct.name,
          productPrice: matchedProduct.price,
        }
      : {}),
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  const { saved, inserted } = await appendTenantSocialLead(params.userId, lead);
  return { stored: true, inserted, lead: saved };
}

function buildMetricsAndPosts(
  leads: SocialLeadRecord[],
  suppressedNoiseCount: number,
): {
  metrics: SocialLeadMetrics;
  posts: SocialLeadPostSummary[];
} {
  const categoryBreakdown: Record<SocialLeadIntentCategory, number> = {
    price: 0,
    purchase: 0,
    stock_size: 0,
    delivery: 0,
    contact_dm: 0,
    wholesale: 0,
  };

  let activeLeadsCount = 0;
  let handledCount = 0;
  let potentialPipelineValue = 0;
  let pricedLeadCount = 0;
  let totalResponseMinutes = 0;
  let responseSamples = 0;

  const postMap = new Map<string, SocialLeadPostSummary>();

  for (const lead of leads) {
    if (lead.status === "pending") {
      activeLeadsCount++;
    } else {
      handledCount++;
    }

    if (lead.status !== "dismissed") {
      const parsedCat = SocialLeadIntentCategorySchema.safeParse(lead.intentCategory);
      if (parsedCat.success) {
        categoryBreakdown[parsedCat.data]++;
      }
      if (typeof lead.productPrice === "number" && lead.productPrice > 0) {
        potentialPipelineValue += lead.productPrice;
        pricedLeadCount++;
      }
    }

    if (lead.repliedAt) {
      const diffMs = new Date(lead.repliedAt).getTime() - new Date(lead.createdAt).getTime();
      if (Number.isFinite(diffMs) && diffMs >= 0) {
        totalResponseMinutes += diffMs / 60_000;
        responseSamples++;
      }
    }

    const postKey = `${lead.platform}:${lead.postId}`;
    const existingPost = postMap.get(postKey);
    if (!existingPost) {
      postMap.set(postKey, {
        postId: lead.postId,
        platform: lead.platform,
        caption:
          lead.postCaption ||
          (lead.postId === "general" ? "Direct / General Post" : `Post ${lead.postId.slice(-8)}`),
        ...(lead.postMediaUrl ? { mediaUrl: lead.postMediaUrl } : {}),
        ...(lead.postTimestamp ? { postTimestamp: lead.postTimestamp } : {}),
        ...(typeof lead.postViewCount === "number" ? { postViewCount: lead.postViewCount } : {}),
        leadCount: 1,
        pendingCount: lead.status === "pending" ? 1 : 0,
        ...(lead.productId ? { productId: lead.productId } : {}),
        ...(lead.productName ? { productName: lead.productName } : {}),
        ...(typeof lead.productPrice === "number" ? { productPrice: lead.productPrice } : {}),
      });
    } else {
      existingPost.leadCount++;
      if (lead.status === "pending") existingPost.pendingCount++;
      if (!existingPost.productId && lead.productId) {
        existingPost.productId = lead.productId;
        existingPost.productName = lead.productName;
        existingPost.productPrice = lead.productPrice;
      }
      if (!existingPost.mediaUrl && lead.postMediaUrl) {
        existingPost.mediaUrl = lead.postMediaUrl;
      }
    }
  }

  return {
    metrics: {
      activeLeadsCount,
      totalLeadsCount: leads.length,
      handledCount,
      suppressedNoiseCount,
      categoryBreakdown,
      potentialPipelineValue,
      pricedLeadCount,
      avgResponseMinutes: responseSamples > 0 ? totalResponseMinutes / responseSamples : null,
    },
    posts: Array.from(postMap.values()),
  };
}

type GraphErrorPayload = {
  code?: number | undefined;
  error_subcode?: number | undefined;
  message?: string | undefined;
};

function isRealSocialCommentId(commentId?: string | null): boolean {
  const clean = (commentId || "").trim();
  if (!clean) return false;
  return (
    !clean.startsWith("manual_") &&
    !clean.startsWith("test_") &&
    !clean.startsWith("meta_c_") &&
    !clean.startsWith("tt_c_")
  );
}

async function sendFacebookPrivateDm(params: {
  pageAccessToken: string;
  pageId: string;
  commentId: string;
  commenterId?: string | undefined;
  preferRecipientIdFirst?: boolean | undefined;
  message: string;
}): Promise<{
  delivered: boolean;
  provider: string;
  messageId?: string | undefined;
  recipientId?: string | undefined;
  reason?: string | undefined;
  code?: string | undefined;
  remedialAction?: string | undefined;
  reconnectUrl?: string | undefined;
  graphError?: GraphErrorPayload | undefined;
}> {
  const hasRealCommentId = isRealSocialCommentId(params.commentId);

  if (!hasRealCommentId && !params.commenterId) {
    return {
      delivered: false,
      provider: "facebook_manual",
      reason:
        "No live Facebook comment ID or Messenger PSID was captured for this comment. Sync comments or reply after a live webhook event.",
    };
  }

  const res = await sendFacebookPageMessengerMessage({
    pageId: params.pageId,
    pageAccessToken: params.pageAccessToken,
    commentId: hasRealCommentId ? params.commentId : undefined,
    recipientId: params.commenterId,
    preferRecipientIdFirst: params.preferRecipientIdFirst,
    text: params.message,
  });
  if (res.ok) {
    return {
      delivered: true,
      provider: "facebook_graph_api",
      ...(res.messageId ? { messageId: res.messageId } : {}),
      ...(res.recipientId ? { recipientId: res.recipientId } : {}),
    };
  }
  return {
    delivered: false,
    provider: "facebook_manual",
    reason:
      res.error ||
      "Meta Facebook API did not accept this private reply. Copy the DM below to send directly.",
    ...(res.code ? { code: res.code } : {}),
    ...(res.remedialAction ? { remedialAction: res.remedialAction } : {}),
    ...(res.reconnectUrl ? { reconnectUrl: res.reconnectUrl } : {}),
    ...(res.graphError ? { graphError: res.graphError } : {}),
  };
}

async function sendFacebookPublicReply(params: {
  accessToken: string;
  commentId: string;
  message: string;
}): Promise<{
  delivered: boolean;
  provider: string;
  messageId?: string | undefined;
  reason?: string | undefined;
  code?: string | undefined;
  remedialAction?: string | undefined;
  reconnectUrl?: string | undefined;
  graphError?: GraphErrorPayload | undefined;
}> {
  if (!isRealSocialCommentId(params.commentId)) {
    return {
      delivered: false,
      provider: "facebook_manual",
      reason: "Automatic public comment replies require a live Facebook comment ID.",
    };
  }

  try {
    // Facebook Page comment replies MUST hit /{comment-id}/comments (not /replies).
    const endpoint = `https://graph.facebook.com/v21.0/${encodeURIComponent(params.commentId)}/comments`;
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${params.accessToken}`,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ message: params.message.trim() }).toString(),
    });
    const json = (await res.json().catch(() => ({}))) as {
      id?: string;
      error?: GraphErrorPayload;
    };
    if (res.ok && !json.error) {
      return {
        delivered: true,
        provider: "facebook_graph_api",
        ...(json.id ? { messageId: json.id } : {}),
      };
    }
    return {
      delivered: false,
      provider: "facebook_manual",
      reason:
        json.error?.message ||
        "Meta Facebook comment reply failed. Copy the reply below to post manually.",
      remedialAction:
        json.error?.code === 100
          ? "Confirm this Facebook comment still exists and your Page access token has pages_manage_engagement."
          : "Reconnect your Facebook Page with pages_manage_engagement and MODERATE/MANAGE task.",
      ...(json.error ? { graphError: json.error } : {}),
    };
  } catch {
    return {
      delivered: false,
      provider: "facebook_manual",
      code: "graph_unreachable",
      reason: "Could not reach Meta Facebook comment API.",
    };
  }
}

async function fetchFacebookCommentReplies(
  commentId: string,
  accessToken: string,
): Promise<{
  replies: Array<{
    id: string;
    text: string;
    createdTime?: string | undefined;
    senderId?: string | undefined;
    senderName?: string | undefined;
  }>;
  error?: string | undefined;
}> {
  const cleanId = encodeURIComponent(commentId.trim());
  const headers = { Authorization: `Bearer ${accessToken.trim()}` };
  const tryFetch = async (fields: string) => {
    const url = new URL(`https://graph.facebook.com/v21.0/${cleanId}/comments`);
    url.searchParams.set("fields", fields);
    url.searchParams.set("limit", "25");
    const res = await fetch(url.toString(), { headers });
    const json = (await res.json()) as {
      data?: Array<{
        id?: string;
        message?: string;
        created_time?: string;
        from?: { id?: string; name?: string };
      }>;
      error?: GraphErrorPayload;
    };
    if (res.ok && Array.isArray(json.data)) {
      return {
        ok: true as const,
        replies: json.data
          .filter((c) => Boolean(c.id && (c.message ?? "").trim()))
          .map((c) => ({
            id: c.id!,
            text: (c.message ?? "").trim(),
            ...(c.created_time ? { createdTime: c.created_time } : {}),
            ...(c.from?.id ? { senderId: c.from.id } : {}),
            ...(c.from?.name ? { senderName: c.from.name } : {}),
          })),
      };
    }
    return { ok: false as const, replies: [], error: json.error?.message };
  };

  try {
    const withFrom = await tryFetch("id,message,created_time,from{id,name}");
    if (withFrom.ok) return { replies: withFrom.replies };
    const minimal = await tryFetch("id,message,created_time");
    if (minimal.ok) return { replies: minimal.replies };
    return { replies: [], error: minimal.error || withFrom.error };
  } catch {
    return { replies: [], error: "Could not reach Facebook comment thread endpoint." };
  }
}

function getEffectiveLeadReplyHistory(lead: SocialLeadRecord): SocialLeadReplyEntry[] {
  if (Array.isArray(lead.replyHistory) && lead.replyHistory.length > 0) {
    return [...lead.replyHistory].sort(
      (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
    );
  }
  const fallback: SocialLeadReplyEntry[] = [];
  if (lead.publicReplyText?.trim()) {
    fallback.push({
      id: `pub_${lead.id}`,
      kind: "public",
      text: lead.publicReplyText.trim(),
      provider: lead.publicDeliveryProvider || `${lead.platform}_manual`,
      delivered: !lead.publicDeliveryProvider?.endsWith("_manual"),
      ...(lead.publicReplyId ? { remoteMessageId: lead.publicReplyId } : {}),
      createdAt: lead.repliedAt || lead.updatedAt,
    });
  }
  if (lead.dmReplyText?.trim()) {
    fallback.push({
      id: `dm_${lead.id}`,
      kind: "dm",
      text: lead.dmReplyText.trim(),
      provider: lead.dmDeliveryProvider || `${lead.platform}_manual`,
      delivered: !lead.dmDeliveryProvider?.endsWith("_manual"),
      ...(lead.dmMessageId ? { remoteMessageId: lead.dmMessageId } : {}),
      createdAt: lead.repliedAt || lead.updatedAt,
    });
  }
  return fallback;
}

const SELLER_REPLY_TEXT_PATTERN =
  /^(?:sent\s+you\s+a\s+(?:dm|message)|check\s+(?:your\s+)?(?:dm|dms|inbox|message)|just\s+sent\s+you\s+a\s+dm|dm\s+sent|inbox\s+sent|replied\s+via\s+dm|thank\s+you\s+for\s+ordering|yes\s+we\s+deliver!\s+sent\s+you|still\s+available!\s+just\s+sent)/i;

export function isOwnSellerReplyComment(params: {
  senderId?: string | undefined;
  senderHandle?: string | undefined;
  ownAccountId?: string | undefined;
  ownHandle?: string | undefined;
  targetId?: string | undefined;
  isReply?: boolean | undefined;
  text: string;
}): boolean {
  const senderId = (params.senderId || "").trim();
  const senderHandle = (params.senderHandle || "").trim().replace(/^@/, "").toLowerCase();
  const ownId = (params.ownAccountId || "").trim();
  const ownHandle = (params.ownHandle || "").trim().replace(/^@/, "").toLowerCase();
  const targetId = (params.targetId || "").trim();

  const matchesOwnAccount =
    (senderId !== "" &&
      ((ownId !== "" && senderId === ownId) || (targetId !== "" && senderId === targetId))) ||
    (senderHandle !== "" && ownHandle !== "" && senderHandle === ownHandle);

  if (!matchesOwnAccount) return false;
  if (params.isReply) return true;
  if (SELLER_REPLY_TEXT_PATTERN.test(params.text.trim())) return true;
  // Allow top-level comments from the business's own account when testing buyer trigger words.
  return false;
}

const tiktokSyncTimestampByUser = new Map<string, number>();
const tiktokSeenCommentIdsByUser = new Map<string, Set<string>>();
const TIKTOK_AUTO_SYNC_INTERVAL_MS = 25_000;

const metaSyncTimestampByUser = new Map<string, number>();
const metaSeenCommentIdsByUser = new Map<string, Set<string>>();
const META_AUTO_SYNC_INTERVAL_MS = 25_000;

type MetaPostCandidate = {
  id: string;
  caption: string;
  mediaUrl?: string;
  timestamp?: string;
};

async function fetchFacebookPagePostsForLeads(
  pageId: string,
  accessToken: string,
): Promise<{
  posts: MetaPostCandidate[];
  error?: string;
  graphError?: GraphErrorPayload;
}> {
  const headers = { Authorization: `Bearer ${accessToken.trim()}` };
  const cleanId = encodeURIComponent(pageId.trim());
  const tryFetch = async (edge: "posts" | "published_posts", fields: string) => {
    const url = new URL(`https://graph.facebook.com/v21.0/${cleanId}/${edge}`);
    url.searchParams.set("fields", fields);
    url.searchParams.set("limit", "10");
    const res = await fetch(url.toString(), { headers });
    const json = (await res.json()) as {
      data?: Array<{
        id?: string;
        message?: string;
        created_time?: string;
        full_picture?: string;
      }>;
      error?: GraphErrorPayload;
    };
    if (res.ok && Array.isArray(json.data)) {
      return {
        ok: true,
        posts: json.data
          .filter(
            (
              p,
            ): p is {
              id: string;
              message?: string;
              created_time?: string;
              full_picture?: string;
            } => Boolean(p.id),
          )
          .map((p) => ({
            id: p.id,
            caption: (p.message ?? "").trim(),
            ...(p.full_picture ? { mediaUrl: p.full_picture } : {}),
            ...(p.created_time ? { timestamp: p.created_time } : {}),
          })),
      };
    }
    return {
      ok: false,
      posts: [] as MetaPostCandidate[],
      ...(json.error?.message ? { error: json.error.message } : {}),
      ...(json.error ? { graphError: json.error } : {}),
    };
  };

  let lastError: string | undefined;
  let lastGraphError: GraphErrorPayload | undefined;
  for (const edge of ["posts", "published_posts"] as const) {
    const rich = await tryFetch(edge, "id,message,created_time,full_picture");
    if (rich.ok && rich.posts.length > 0) return { posts: rich.posts };
    if (rich.error) lastError = rich.error;
    if (rich.graphError) lastGraphError = rich.graphError;
    if (!rich.ok) {
      const minimal = await tryFetch(edge, "id,message,created_time");
      if (minimal.ok && minimal.posts.length > 0) return { posts: minimal.posts };
      if (minimal.error) lastError = minimal.error;
      if (minimal.graphError) lastGraphError = minimal.graphError;
    }
  }
  return {
    posts: [],
    ...(lastError ? { error: lastError } : {}),
    ...(lastGraphError ? { graphError: lastGraphError } : {}),
  };
}

async function fetchFacebookPostCommentsForLeads(
  postId: string,
  accessToken: string,
): Promise<{
  comments: Array<{
    id: string;
    text: string;
    createdTime?: string;
    senderId?: string;
    senderName?: string;
    isReply: boolean;
  }>;
  error?: string;
  graphError?: GraphErrorPayload;
}> {
  const headers = { Authorization: `Bearer ${accessToken.trim()}` };
  const cleanPostId = encodeURIComponent(postId);
  const tryComments = async (
    fields: string,
  ): Promise<{
    ok: boolean;
    comments: Array<{
      id: string;
      text: string;
      createdTime?: string;
      senderId?: string;
      senderName?: string;
      isReply: boolean;
    }>;
    error?: string;
    graphError?: GraphErrorPayload;
  }> => {
    const url = new URL(`https://graph.facebook.com/v21.0/${cleanPostId}/comments`);
    url.searchParams.set("fields", fields);
    url.searchParams.set("order", "reverse_chronological");
    url.searchParams.set("limit", "25");
    const res = await fetch(url.toString(), { headers });
    const json = (await res.json()) as {
      data?: Array<{
        id?: string;
        message?: string;
        created_time?: string;
        from?: { id?: string; name?: string };
        parent?: { id?: string };
      }>;
      error?: GraphErrorPayload;
    };
    if (res.ok && Array.isArray(json.data)) {
      return {
        ok: true,
        comments: json.data
          .filter((c) => Boolean(c.id && (c.message ?? "").trim()))
          .map((c) => ({
            id: c.id!,
            text: (c.message ?? "").trim(),
            ...(c.created_time ? { createdTime: c.created_time } : {}),
            ...(c.from?.id ? { senderId: c.from.id } : {}),
            ...(c.from?.name ? { senderName: c.from.name } : {}),
            isReply: Boolean(c.parent?.id),
          })),
      };
    }
    return {
      ok: false,
      comments: [],
      ...(json.error?.message ? { error: json.error.message } : {}),
      ...(json.error ? { graphError: json.error } : {}),
    };
  };

  const withFrom = await tryComments("id,message,created_time,from{id,name},parent{id}");
  if (withFrom.ok) return { comments: withFrom.comments };

  const withoutFrom = await tryComments("id,message,created_time,parent{id}");
  if (withoutFrom.ok) return { comments: withoutFrom.comments };

  const graphErr = withoutFrom.graphError || withFrom.graphError;
  return {
    comments: [],
    ...(withoutFrom.error || withFrom.error ? { error: withoutFrom.error || withFrom.error } : {}),
    ...(graphErr ? { graphError: graphErr } : {}),
  };
}

async function fetchInstagramMediaForLeads(
  ig: NonNullable<Awaited<ReturnType<typeof getTenantChannels>>>["instagram"],
): Promise<{
  posts: MetaPostCandidate[];
  error?: string;
  remedialAction?: string;
  graphError?: GraphErrorPayload;
}> {
  if (!ig?.accountId?.trim() || !ig.accessToken?.trim()) return { posts: [] };
  const res = await createInstagramAdapter(ig).listMedia({ limit: 10 });
  if (res.ok) {
    return {
      posts: res.posts.map((m) => ({
        id: m.id,
        caption: m.caption,
        ...(m.mediaUrl ? { mediaUrl: m.mediaUrl } : {}),
        ...(m.timestamp ? { timestamp: m.timestamp } : {}),
      })),
    };
  }
  return {
    posts: [],
    ...(res.error ? { error: res.error } : {}),
    ...(res.remedialAction ? { remedialAction: res.remedialAction } : {}),
    ...(res.graphError ? { graphError: res.graphError } : {}),
  };
}

async function fetchInstagramMediaCommentsForLeads(
  ig: NonNullable<Awaited<ReturnType<typeof getTenantChannels>>>["instagram"],
  mediaId: string,
): Promise<{
  comments: Array<{
    id: string;
    text: string;
    timestamp?: string | undefined;
    senderId?: string | undefined;
    username?: string | undefined;
    isReply: boolean;
  }>;
  error?: string | undefined;
  graphError?: GraphErrorPayload | undefined;
}> {
  if (!ig?.accessToken?.trim()) return { comments: [] };
  const res = await createInstagramAdapter(ig).listComments({ mediaId, limit: 25 });
  if (res.ok) {
    return { comments: res.comments };
  }
  return {
    comments: [],
    ...(res.error ? { error: res.error } : {}),
    ...(res.graphError ? { graphError: res.graphError } : {}),
  };
}

function toPermissionIssue(
  channel: "facebook" | "instagram",
  capability: MetaCapabilityId,
  message: string,
  graphErr: GraphErrorPayload,
): MetaPermissionBlockedDetails | null {
  const classified = classifyMetaGraphError(graphErr);
  if (!classified.isPermissionError && !classified.tokenStatus) return null;
  return {
    error: message,
    code:
      classified.tokenStatus === "revoked"
        ? "meta_token_revoked"
        : classified.tokenStatus === "expired"
          ? "meta_token_expired"
          : "meta_permission_missing",
    channel,
    capability,
    missingPermissions: classified.missingPermissions,
    declinedPermissions: classified.missingPermissions,
    missingTasks: [],
    reconnectUrl: buildMetaReconnectUrl(channel, [capability]),
    remedialAction: `Reconnect ${channel === "facebook" ? "Facebook Page" : "Instagram"} with consent to approve ${
      classified.missingPermissions.length > 0
        ? classified.missingPermissions.join(", ")
        : "required permissions"
    }.`,
  };
}

async function syncMetaCommentsForUser(
  userId: string,
  channels: Awaited<ReturnType<typeof getTenantChannels>>,
  existingLeads: SocialLeadRecord[],
  forceSync: boolean,
): Promise<{ status: MetaLeadSyncStatus; workspaceChanged: boolean }> {
  const fb = channels?.facebook;
  const ig = channels?.instagram;
  const fbReady = Boolean(fb?.connected && fb.pageId?.trim() && fb.accessToken?.trim());
  const igReady = Boolean(ig?.connected && ig.accountId?.trim() && ig.accessToken?.trim());

  if (!fbReady && !igReady) {
    return {
      status: {
        facebookConnected: Boolean(fb?.connected),
        instagramConnected: Boolean(ig?.connected),
        synced: false,
        importedCount: 0,
        postsScanned: 0,
      },
      workspaceChanged: false,
    };
  }

  const fbConnectGate = fbReady
    ? checkMetaCapabilityAccess({
        snapshot: fb?.capabilitiesSnapshot,
        channel: "facebook",
        capability: "fb_connect",
      })
    : null;
  const fbCommentsGate = fbReady
    ? checkMetaCapabilityAccess({
        snapshot: fb?.capabilitiesSnapshot,
        channel: "facebook",
        capability: "fb_comments_read",
      })
    : null;
  const igCommentCap: MetaCapabilityId =
    ig?.authProvider === "instagram_login" ? "ig_direct_comments" : "ig_fb_comments";
  const igCommentsGate = igReady
    ? checkMetaCapabilityAccess({
        snapshot: ig?.capabilitiesSnapshot,
        channel: "instagram",
        capability: igCommentCap,
      })
    : null;

  const now = Date.now();
  const lastSyncMs = metaSyncTimestampByUser.get(userId) ?? 0;
  const hasCachedPermissionBlocks = Boolean(
    (fbConnectGate && !fbConnectGate.allowed) ||
    (fbCommentsGate && !fbCommentsGate.allowed) ||
    (igCommentsGate && !igCommentsGate.allowed),
  );
  if (!forceSync && !hasCachedPermissionBlocks && now - lastSyncMs < META_AUTO_SYNC_INTERVAL_MS) {
    return {
      status: {
        facebookConnected: fbReady,
        instagramConnected: igReady,
        synced: true,
        importedCount: 0,
        postsScanned: 0,
        lastSyncedAt: new Date(lastSyncMs).toISOString(),
      },
      workspaceChanged: false,
    };
  }

  metaSyncTimestampByUser.set(userId, now);

  let seenSet = metaSeenCommentIdsByUser.get(userId);
  if (!seenSet) {
    seenSet = new Set<string>();
    metaSeenCommentIdsByUser.set(userId, seenSet);
  }
  const existingKeys = new Set(existingLeads.map((l) => `${l.platform}:${l.commentId}`));

  let importedCount = 0;
  let suppressedAdded = 0;
  let postsScanned = 0;
  let anySucceeded = false;
  const notes: string[] = [];
  const permissionIssues: Partial<Record<SocialLeadPlatform, MetaPermissionBlockedDetails>> = {};

  if (fbReady && fb?.pageId && fb.accessToken) {
    if (fbConnectGate && !fbConnectGate.allowed) {
      permissionIssues.facebook = fbConnectGate.details;
      notes.push(`Facebook: ${fbConnectGate.details.error}`);
    } else if (fbCommentsGate && !fbCommentsGate.allowed) {
      permissionIssues.facebook = fbCommentsGate.details;
      notes.push(`Facebook comments: ${fbCommentsGate.details.error}`);
    } else {
      try {
        const fbPostsRes = await fetchFacebookPagePostsForLeads(fb.pageId, fb.accessToken);
        if (fbPostsRes.posts.length > 0) {
          anySucceeded = true;
          postsScanned += fbPostsRes.posts.length;
          for (const post of fbPostsRes.posts) {
            const commentsRes = await fetchFacebookPostCommentsForLeads(post.id, fb.accessToken);
            if (commentsRes.error) {
              if (!notes.some((n) => n.includes(commentsRes.error!))) {
                notes.push(`Facebook comments: ${commentsRes.error}`);
              }
              if (commentsRes.graphError) {
                await recordMetaGraphErrorIntoSnapshot({
                  userId,
                  channel: "facebook",
                  error: commentsRes.graphError,
                });
                const issue = toPermissionIssue(
                  "facebook",
                  "fb_comments_read",
                  `Facebook comments: ${commentsRes.error}`,
                  commentsRes.graphError,
                );
                if (issue && !permissionIssues.facebook) {
                  permissionIssues.facebook = issue;
                }
              }
            }
            for (const c of commentsRes.comments) {
              const key = `facebook:${c.id}`;
              if (existingKeys.has(key) || seenSet.has(key)) continue;
              if (
                isOwnSellerReplyComment({
                  senderId: c.senderId,
                  senderHandle: c.senderName,
                  ownAccountId: fb.pageId,
                  ownHandle: fb.pageName,
                  isReply: c.isReply,
                  text: c.text,
                })
              ) {
                continue;
              }
              if (seenSet.size >= 2000) seenSet.clear();
              seenSet.add(key);

              const handle =
                c.senderName?.trim() ||
                (c.senderId ? `fb_${c.senderId.slice(-6)}` : "facebook_buyer");
              const outcome = await ingestSocialCommentWebhook({
                userId,
                platform: "facebook",
                assetId: fb.pageId,
                postId: post.id,
                postCaption: post.caption,
                postMediaUrl: post.mediaUrl,
                postTimestamp: post.timestamp,
                commentId: c.id,
                commenterHandle: handle,
                commenterName: c.senderName?.trim() || handle,
                commenterId: c.senderId,
                commentText: c.text,
              });
              if (outcome.stored && outcome.inserted) importedCount++;
              else if (!outcome.stored) suppressedAdded++;
            }
          }
        } else if (fbPostsRes.error) {
          notes.push(`Facebook: ${fbPostsRes.error}`);
          if (fbPostsRes.graphError) {
            await recordMetaGraphErrorIntoSnapshot({
              userId,
              channel: "facebook",
              error: fbPostsRes.graphError,
            });
            const issue = toPermissionIssue(
              "facebook",
              "fb_connect",
              `Facebook: ${fbPostsRes.error}`,
              fbPostsRes.graphError,
            );
            if (issue) permissionIssues.facebook = issue;
          }
        } else {
          anySucceeded = true;
        }
      } catch {
        notes.push("Could not reach Facebook Graph API to check Page comments.");
      }
    }
  }

  if (igReady && ig?.accountId && ig.accessToken) {
    if (igCommentsGate && !igCommentsGate.allowed) {
      permissionIssues.instagram = igCommentsGate.details;
      notes.push(`Instagram: ${igCommentsGate.details.error}`);
    } else {
      try {
        const igMediaRes = await fetchInstagramMediaForLeads(ig);
        if (igMediaRes.posts.length > 0) {
          anySucceeded = true;
          postsScanned += igMediaRes.posts.length;
          for (const media of igMediaRes.posts) {
            const commentsRes = await fetchInstagramMediaCommentsForLeads(ig, media.id);
            if (commentsRes.error) {
              if (!notes.some((n) => n.includes(commentsRes.error!))) {
                notes.push(`Instagram comments: ${commentsRes.error}`);
              }
              if (commentsRes.graphError) {
                await recordMetaGraphErrorIntoSnapshot({
                  userId,
                  channel: "instagram",
                  error: commentsRes.graphError,
                });
                const issue = toPermissionIssue(
                  "instagram",
                  igCommentCap,
                  `Instagram comments: ${commentsRes.error}`,
                  commentsRes.graphError,
                );
                if (issue && !permissionIssues.instagram) {
                  permissionIssues.instagram = issue;
                }
              }
            }
            for (const c of commentsRes.comments) {
              const key = `instagram:${c.id}`;
              if (existingKeys.has(key) || seenSet.has(key)) continue;
              if (
                isOwnSellerReplyComment({
                  senderId: c.senderId,
                  senderHandle: c.username,
                  ownAccountId: ig.accountId,
                  ownHandle: ig.handle,
                  isReply: c.isReply,
                  text: c.text,
                })
              ) {
                continue;
              }
              if (seenSet.size >= 2000) seenSet.clear();
              seenSet.add(key);

              const handle =
                c.username?.trim() ||
                (c.senderId ? `ig_${c.senderId.slice(-6)}` : "instagram_buyer");
              const outcome = await ingestSocialCommentWebhook({
                userId,
                platform: "instagram",
                assetId: ig.accountId,
                postId: media.id,
                postCaption: media.caption,
                postMediaUrl: media.mediaUrl,
                postTimestamp: media.timestamp,
                commentId: c.id,
                commenterHandle: handle,
                commenterName: handle,
                commenterId: c.senderId,
                commentText: c.text,
              });
              if (outcome.stored && outcome.inserted) importedCount++;
              else if (!outcome.stored) suppressedAdded++;
            }
          }
        } else if (igMediaRes.error) {
          const modeLabel =
            ig.authProvider === "instagram_login"
              ? "Instagram (Direct Login)"
              : "Instagram (Facebook Login)";
          const errText = `${modeLabel}: ${igMediaRes.error}${
            igMediaRes.remedialAction ? ` — ${igMediaRes.remedialAction}` : ""
          }`;
          notes.push(errText);
          if (igMediaRes.graphError) {
            await recordMetaGraphErrorIntoSnapshot({
              userId,
              channel: "instagram",
              error: igMediaRes.graphError,
            });
            const issue = toPermissionIssue(
              "instagram",
              igCommentCap,
              errText,
              igMediaRes.graphError,
            );
            if (issue) permissionIssues.instagram = issue;
          }
        } else {
          anySucceeded = true;
        }
      } catch {
        notes.push("Could not reach Instagram Graph API to check media comments.");
      }
    }
  }

  if (notes.length === 0 && importedCount === 0 && suppressedAdded > 0) {
    notes.push(`Filtered ${suppressedAdded} non-buying comments during sync.`);
  }

  return {
    status: {
      facebookConnected: fbReady,
      instagramConnected: igReady,
      synced: anySucceeded,
      importedCount,
      postsScanned,
      lastSyncedAt: new Date(now).toISOString(),
      ...(notes.length > 0 ? { note: notes.join(" · ") } : {}),
      ...(Object.keys(permissionIssues).length > 0 ? { permissionIssues } : {}),
    },
    workspaceChanged: importedCount > 0 || suppressedAdded > 0,
  };
}

async function syncTikTokCommentsForUser(
  userId: string,
  channels: Awaited<ReturnType<typeof getTenantChannels>>,
  existingLeads: SocialLeadRecord[],
  forceSync: boolean,
): Promise<{ status: TikTokLeadSyncStatus; workspaceChanged: boolean }> {
  // Only run TikTok Business API comment sync when a TikTok Business account is connected.
  const tt = getTenantBusinessTikTok(channels);
  if (!tt?.connected) {
    return {
      status: {
        connected: false,
        canAutoSync: false,
        synced: false,
        importedCount: 0,
      },
      workspaceChanged: false,
    };
  }

  if (!tt.accessToken) {
    return {
      status: {
        connected: true,
        accountType: "business",
        canAutoSync: false,
        synced: false,
        importedCount: 0,
        note: "TikTok Business handle is linked without OAuth access. Connect TikTok Business API in Settings to auto-fetch comments.",
      },
      workspaceChanged: false,
    };
  }

  const now = Date.now();
  const lastSyncMs = tiktokSyncTimestampByUser.get(userId) ?? 0;
  if (!forceSync && now - lastSyncMs < TIKTOK_AUTO_SYNC_INTERVAL_MS) {
    return {
      status: {
        connected: true,
        accountType: "business",
        canAutoSync: true,
        synced: true,
        importedCount: 0,
        lastSyncedAt: new Date(lastSyncMs).toISOString(),
      },
      workspaceChanged: false,
    };
  }

  tiktokSyncTimestampByUser.set(userId, now);
  const fetched = await fetchTikTokBusinessRecentComments(tt);
  if (fetched.updatedChannel) {
    await upsertTenantChannels(userId, (cur) => ({
      ...cur,
      tiktokBusiness: fetched.updatedChannel,
      ...(cur.tiktok?.accountType === "business" || cur.tiktok?.apiMode === "business_v1_3"
        ? { tiktok: fetched.updatedChannel }
        : {}),
    }));
  }

  if (!fetched.ok) {
    return {
      status: {
        connected: true,
        accountType: "business",
        canAutoSync: fetched.canAutoSync,
        synced: false,
        importedCount: 0,
        videoCount: fetched.videoCount,
        lastSyncedAt: new Date(now).toISOString(),
        ...(fetched.reason ? { note: fetched.reason } : {}),
      },
      workspaceChanged: false,
    };
  }

  let seenSet = tiktokSeenCommentIdsByUser.get(userId);
  if (!seenSet) {
    seenSet = new Set<string>();
    tiktokSeenCommentIdsByUser.set(userId, seenSet);
  }
  const existingTikTokCommentIds = new Set(
    existingLeads.filter((l) => l.platform === "tiktok").map((l) => l.commentId),
  );

  let importedCount = 0;
  let suppressedAdded = 0;

  for (const item of fetched.comments) {
    if (existingTikTokCommentIds.has(item.commentId) || seenSet.has(item.commentId)) {
      continue;
    }
    if (seenSet.size >= 1500) {
      seenSet.clear();
    }
    seenSet.add(item.commentId);

    const outcome = await ingestSocialCommentWebhook({
      userId,
      platform: "tiktok",
      postId: item.postId,
      postCaption: item.postCaption,
      postMediaUrl: item.postMediaUrl,
      postTimestamp: item.postTimestamp,
      postViewCount: item.postViewCount,
      commentId: item.commentId,
      commenterHandle: item.commenterHandle,
      commenterName: item.commenterName,
      commenterAvatar: item.commenterAvatar,
      commenterId: item.commenterId,
      commentText: item.commentText,
    });
    if (outcome.stored && outcome.inserted) {
      importedCount++;
    } else if (!outcome.stored) {
      suppressedAdded++;
    }
  }

  return {
    status: {
      connected: true,
      accountType: "business",
      canAutoSync: true,
      synced: true,
      importedCount,
      videoCount: fetched.videoCount,
      lastSyncedAt: new Date(now).toISOString(),
      ...(fetched.videoCount === 0
        ? { note: "No TikTok videos found on this account yet." }
        : importedCount === 0 && suppressedAdded > 0
          ? { note: `Filtered ${suppressedAdded} non-buying comments during sync.` }
          : {}),
    },
    workspaceChanged: importedCount > 0 || suppressedAdded > 0,
  };
}

function normalizeInboxMatchName(value?: string | null): string {
  return (value ?? "").trim().toLowerCase().replace(/^@+/, "").replace(/\s+/g, " ");
}

async function mirrorSocialLeadDmToInbox(params: {
  userId: string;
  db: SupabaseClient<Database>;
  lead: SocialLeadRecord;
  message: string;
  delivered: boolean;
  remoteMessageId?: string | undefined;
  identity: {
    id: string;
    provider: "whatsapp" | "instagram" | "facebook" | "tiktok";
    assetId: string;
    providerScopedId: string;
    handle?: string | undefined;
  } | null;
  nowIso: string;
}): Promise<string | null> {
  const { userId, db, lead, message, delivered, remoteMessageId, identity, nowIso } = params;
  try {
    const platformLabel = platformDisplayName(lead.platform);
    const customerName = (lead.commenterName || lead.commenterHandle || `${platformLabel} buyer`).trim();

    let conversationId: string | null = null;
    let isNewConversation = false;

    if (identity?.id) {
      const boundId = await findConversationIdForCustomerIdentity(userId, identity.id);
      if (boundId) {
        const { data: owned } = await db
          .from("conversations")
          .select("id")
          .eq("id", boundId)
          .eq("user_id", userId)
          .maybeSingle();
        if (owned?.id) {
          conversationId = owned.id;
        }
      }
      // Never fall back to display-name matching when an external identity exists,
      // so distinct buyers sharing a name stay separated.
    } else {
      const { data: candidates } = await db
        .from("conversations")
        .select("id,customer_name")
        .eq("user_id", userId)
        .eq("channel", platformLabel)
        .order("updated_at", { ascending: false })
        .limit(25);
      if (Array.isArray(candidates) && candidates.length > 0) {
        const targetNames = new Set(
          [normalizeInboxMatchName(lead.commenterName), normalizeInboxMatchName(lead.commenterHandle)].filter(
            Boolean,
          ),
        );
        if (targetNames.size > 0) {
          const ws = await getTenantInboxWorkspace(userId);
          for (const row of candidates) {
            const meta = ws.threadMeta[row.id];
            if (meta?.customerIdentityId || meta?.externalCustomerId) continue;
            if (targetNames.has(normalizeInboxMatchName(row.customer_name))) {
              conversationId = row.id;
              break;
            }
          }
        }
      }
    }

    if (!conversationId) {
      const { data: insertedConvo, error: convoErr } = await db
        .from("conversations")
        .insert({
          user_id: userId,
          customer_name: customerName,
          channel: platformLabel,
          mode: "oja",
          updated_at: nowIso,
        })
        .select("id")
        .single();
      if (convoErr || !insertedConvo?.id) {
        console.warn("[social-leads] failed to create inbox conversation:", convoErr?.message);
        return null;
      }
      conversationId = insertedConvo.id;
      isNewConversation = true;
    } else {
      await db
        .from("conversations")
        .update({ mode: "oja", updated_at: nowIso })
        .eq("id", conversationId)
        .eq("user_id", userId);
    }

    if (identity) {
      await bindConversationCustomerIdentity({
        userId,
        conversationId,
        identity,
      });
    }

    const { data: insertedMsg, error: msgErr } = await db
      .from("messages")
      .insert({
        conversation_id: conversationId,
        user_id: userId,
        sender: "you",
        body: message,
      })
      .select("id")
      .single();
    if (msgErr || !insertedMsg?.id) {
      console.warn("[social-leads] failed to mirror DM message to inbox:", msgErr?.message);
      return conversationId;
    }

    const deliveryRecord: InboxMessageDelivery = {
      messageId: insertedMsg.id,
      conversationId,
      status: "sent",
      provider: delivered ? lead.platform : "manual",
      ...(remoteMessageId ? { providerMessageId: remoteMessageId } : {}),
      attemptCount: 1,
      sentAt: nowIso,
      updatedAt: nowIso,
    };
    await recordInboxMessageDelivery(userId, conversationId, deliveryRecord, {
      statusLabel: "waiting_customer",
    });

    if (isNewConversation && lead.commentText?.trim()) {
      await appendInboxWhisperNote(userId, conversationId, {
        id: `wn_sl_${lead.id}`,
        body: `Started from ${platformLabel} comment (${lead.commenterHandle || customerName}): "${lead.commentText.trim().slice(0, 500)}"`,
        authorLabel: "Social Leads",
        createdAt: lead.createdAt || nowIso,
      });
    }

    return conversationId;
  } catch (err) {
    console.warn(
      "[social-leads] inbox mirror failed:",
      err instanceof Error ? err.message : String(err),
    );
    return null;
  }
}

export async function mirrorSocialCommentReplyToInbox(params: {
  userId: string;
  platform: SocialLeadPlatform;
  commentId: string;
  parentId?: string | undefined;
  postId?: string | undefined;
  commenterId?: string | undefined;
  commenterHandle?: string | undefined;
  commentText: string;
  createdAt?: string | undefined;
  leadId?: string | undefined;
  db?: SupabaseClient<Database> | null | undefined;
}): Promise<{ mirrored: boolean; conversationId?: string | undefined }> {
  const cleanCommentId = params.commentId.trim();
  const cleanText = params.commentText.trim();
  if (!cleanCommentId || !cleanText || !params.userId.trim()) {
    return { mirrored: false };
  }

  try {
    const db =
      params.db ??
      (() => {
        const cfg = getSupabaseAdminConfig();
        if (!cfg) return null;
        return createClient<Database>(cfg.url, cfg.serviceKey, {
          auth: { persistSession: false, autoRefreshToken: false },
          global: { fetch: (input, init) => fetch(input, { ...init, cache: "no-store" }) },
        });
      })();
    if (!db) return { mirrored: false };

    const workspace = await getTenantSocialLeadsWorkspace(params.userId);
    const leads = workspace.leads.filter((l) => l.platform === params.platform);
    const cleanParentId = params.parentId?.trim();
    const cleanCommenterId = params.commenterId?.trim();
    const cleanPostId = params.postId?.trim();

    const matchedLead =
      (params.leadId ? leads.find((l) => l.id === params.leadId) : undefined) ??
      (cleanParentId ? leads.find((l) => l.commentId === cleanParentId) : undefined) ??
      leads.find((l) => l.commentId === cleanCommentId && Boolean(l.customerIdentityId)) ??
      (cleanCommenterId && cleanPostId
        ? leads.find(
            (l) =>
              l.commenterId === cleanCommenterId &&
              l.postId === cleanPostId &&
              Boolean(l.customerIdentityId),
          )
        : undefined) ??
      (cleanCommenterId
        ? leads.find((l) => l.commenterId === cleanCommenterId && Boolean(l.customerIdentityId))
        : undefined);

    if (!matchedLead?.customerIdentityId) {
      return { mirrored: false };
    }
    // Skip re-mirroring the lead's very first comment — already noted on thread creation.
    if (matchedLead.commentId === cleanCommentId && !cleanParentId) {
      return { mirrored: false };
    }

    const boundId = await findConversationIdForCustomerIdentity(
      params.userId,
      matchedLead.customerIdentityId,
    );
    if (!boundId) return { mirrored: false };

    const { data: owned } = await db
      .from("conversations")
      .select("id")
      .eq("id", boundId)
      .eq("user_id", params.userId)
      .maybeSingle();
    if (!owned?.id) return { mirrored: false };
    const conversationId = owned.id;

    const ws = await getTenantInboxWorkspace(params.userId);
    const existingDeliveries = ws.threadMeta[conversationId]?.messageDeliveries ?? {};
    if (Object.values(existingDeliveries).some((d) => d.providerMessageId === cleanCommentId)) {
      return { mirrored: false, conversationId };
    }

    const nowIso = new Date().toISOString();
    const createdAtIso = params.createdAt || nowIso;
    const prefix = cleanParentId ? "Comment reply" : "Comment feedback";
    const body = `${prefix}: "${cleanText.slice(0, 1500)}"`;

    const { data: insertedMsg, error: msgErr } = await db
      .from("messages")
      .insert({
        conversation_id: conversationId,
        user_id: params.userId,
        sender: "customer",
        body,
      })
      .select("id")
      .single();
    if (msgErr || !insertedMsg?.id) {
      console.warn("[social-leads] failed to mirror comment reply to inbox:", msgErr?.message);
      return { mirrored: false, conversationId };
    }

    await db
      .from("conversations")
      .update({ mode: "you", updated_at: nowIso })
      .eq("id", conversationId)
      .eq("user_id", params.userId);

    const deliveryRecord: InboxMessageDelivery = {
      messageId: insertedMsg.id,
      conversationId,
      status: "delivered",
      provider: params.platform,
      providerMessageId: cleanCommentId,
      attemptCount: 1,
      deliveredAt: createdAtIso,
      updatedAt: nowIso,
    };
    // Intentionally do NOT update lastCustomerMessageAt: public comment replies
    // do not open Meta's 24-hour private DM messaging window.
    await recordInboxMessageDelivery(params.userId, conversationId, deliveryRecord, {
      statusLabel: "needs_action",
    });

    return { mirrored: true, conversationId };
  } catch (err) {
    console.warn(
      "[social-leads] comment reply inbox mirror failed:",
      err instanceof Error ? err.message : String(err),
    );
    return { mirrored: false };
  }
}

export async function handleSocialLeadsRoute(
  request: Request,
  deps: SocialLeadsRouteDeps,
): Promise<Response | null> {
  const url = new URL(request.url);
  const { pathname } = url;
  if (!pathname.startsWith("/api/social-leads")) return null;

  const method = request.method.toUpperCase();
  const { verifySupabaseUser, getUserScopedSupabaseClient, jsonResponse } = deps;

  if (pathname === "/api/social-leads" && method === "GET") {
    const user = await verifySupabaseUser(request);
    const db = getUserScopedSupabaseClient(request);
    if (!user || !db) return jsonResponse({ error: "Authentication required." }, 401);

    const countOnly = url.searchParams.get("countOnly") === "1";
    const forceSync = url.searchParams.get("sync") === "1";

    let workspace = await getTenantSocialLeadsWorkspace(user.id);
    const channels = await getTenantChannels(user.id);

    let tiktokSyncStatus: TikTokLeadSyncStatus | undefined;
    let metaSyncStatus: MetaLeadSyncStatus | undefined;
    if (!countOnly || forceSync) {
      const metaSyncResult = await syncMetaCommentsForUser(
        user.id,
        channels,
        workspace.leads,
        forceSync,
      );
      metaSyncStatus = metaSyncResult.status;
      if (metaSyncResult.workspaceChanged) {
        workspace = await getTenantSocialLeadsWorkspace(user.id);
      }

      const syncResult = await syncTikTokCommentsForUser(
        user.id,
        channels,
        workspace.leads,
        forceSync,
      );
      tiktokSyncStatus = syncResult.status;
      if (syncResult.workspaceChanged) {
        workspace = await getTenantSocialLeadsWorkspace(user.id);
      }
    }

    if (countOnly) {
      const pendingCount = workspace.leads.filter((l) => l.status === "pending").length;
      return jsonResponse({ pendingCount });
    }

    const catalogInfo = await loadCatalogOptionsForUser(user.id, db);

    const sortedLeads = [...workspace.leads].sort(
      (a, b) => getLeadLastActionMs(b) - getLeadLastActionMs(a),
    );
    const { metrics, posts } = buildMetricsAndPosts(sortedLeads, workspace.suppressedNoiseCount);

    return jsonResponse({
      leads: sortedLeads,
      posts,
      metrics,
      catalogProducts: catalogInfo.products,
      storefrontSlug: catalogInfo.storefrontSlug,
      businessName: catalogInfo.businessName,
      connectedChannels: {
        instagram: Boolean(channels?.instagram?.connected),
        tiktok: Boolean(getTenantBusinessTikTok(channels)?.connected),
        facebook: Boolean(channels?.facebook?.connected),
      },
      suppressedNoiseCount: workspace.suppressedNoiseCount,
      ...(tiktokSyncStatus ? { tiktokSyncStatus } : {}),
      ...(metaSyncStatus ? { metaSyncStatus } : {}),
    });
  }

  if (pathname === "/api/social-leads/thread" && method === "GET") {
    const user = await verifySupabaseUser(request);
    if (!user) return jsonResponse({ error: "Authentication required." }, 401);

    const leadId = (url.searchParams.get("leadId") || "").trim();
    if (!leadId) return jsonResponse({ error: "leadId is required." }, 400);

    const [workspace, channels] = await Promise.all([
      getTenantSocialLeadsWorkspace(user.id),
      getTenantChannels(user.id),
    ]);
    const target = workspace.leads.find((l) => l.id === leadId);
    if (!target) return jsonResponse({ error: "Lead not found." }, 404);

    const samePostLeads = workspace.leads
      .filter((l) => l.platform === target.platform && l.postId === target.postId)
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    const { metrics: postMetrics } = buildMetricsAndPosts(samePostLeads, 0);

    const normalizedTargetHandle = target.commenterHandle.replace(/^@/, "").toLowerCase();
    const commenterHistory = workspace.leads
      .filter((l) => {
        if (l.id === target.id) return false;
        if (target.commenterId && l.commenterId && l.commenterId === target.commenterId) {
          return true;
        }
        return (
          l.platform === target.platform &&
          l.commenterHandle.replace(/^@/, "").toLowerCase() === normalizedTargetHandle
        );
      })
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      .slice(0, 10);

    const platformLabel = platformDisplayName(target.platform);
    const threadIdentityRes = await resolveTenantExternalContact({
      userId: user.id,
      channelOrProvider: target.platform,
      assetId: target.assetId || getConnectedChannelAssetId(channels, target.platform),
      customerIdentityId: target.customerIdentityId,
      explicitRecipientId: target.commenterId?.trim() || undefined,
      customerName: target.commenterName,
      handle: target.commenterHandle,
    });
    const resolvedRecipientId =
      threadIdentityRes.status === "resolved" ? threadIdentityRes.recipientId : undefined;

    const hasRealCommentId = isRealSocialCommentId(target.commentId);
    const commentAgeMs = Date.now() - new Date(target.createdAt).getTime();
    const privateReplyWindowExpired =
      Number.isFinite(commentAgeMs) && commentAgeMs > 7 * 24 * 60 * 60 * 1000;

    let liveReplies: SocialLeadThreadCommentReply[] = [];
    let remoteThreadNote: string | undefined;

    let channelConnected = false;
    let canAutoPublicReply = false;
    let canAutoPrivateDm = false;

    if (target.platform === "instagram") {
      const ig = channels?.instagram;
      channelConnected = Boolean(ig?.connected && ig.accessToken);
      if (ig?.connected && ig.accessToken) {
        const commentCap: MetaCapabilityId =
          ig.authProvider === "instagram_login" ? "ig_direct_comments" : "ig_fb_comments";
        const msgCap: MetaCapabilityId =
          ig.authProvider === "instagram_login" ? "ig_direct_messaging" : "ig_fb_messaging";
        const pubAllowed = checkMetaCapabilityAccess({
          snapshot: ig.capabilitiesSnapshot,
          channel: "instagram",
          capability: commentCap,
        }).allowed;
        const dmAllowed = checkMetaCapabilityAccess({
          snapshot: ig.capabilitiesSnapshot,
          channel: "instagram",
          capability: msgCap,
        }).allowed;
        canAutoPublicReply = hasRealCommentId && pubAllowed;
        canAutoPrivateDm =
          dmAllowed &&
          ((hasRealCommentId && !privateReplyWindowExpired) || Boolean(resolvedRecipientId));

        if (hasRealCommentId && pubAllowed) {
          const repliesRes = await createInstagramAdapter(ig).listCommentReplies({
            commentId: target.commentId,
          });
          if (repliesRes.ok) {
            const ownId = ig.accountId?.trim() || "";
            const ownHandle = (ig.handle || "").replace(/^@/, "").toLowerCase();
            liveReplies = repliesRes.comments.map((r) => ({
              id: r.id,
              text: r.text,
              authorHandle: r.username ? normalizeHandle(r.username) : "@user",
              isOwnAccount:
                (Boolean(ownId) && r.senderId === ownId) ||
                (Boolean(ownHandle) &&
                  (r.username || "").replace(/^@/, "").toLowerCase() === ownHandle),
              ...(r.timestamp ? { createdAt: r.timestamp } : {}),
              source: "live_api",
            }));
          } else if (repliesRes.error) {
            remoteThreadNote = repliesRes.error;
          }
        }
      }
    } else if (target.platform === "facebook") {
      const fb = channels?.facebook;
      channelConnected = Boolean(fb?.connected && fb.accessToken);
      if (fb?.connected && fb.accessToken) {
        const pubAllowed = checkMetaCapabilityAccess({
          snapshot: fb.capabilitiesSnapshot,
          channel: "facebook",
          capability: "fb_comments_reply",
        }).allowed;
        const dmAllowed = checkMetaCapabilityAccess({
          snapshot: fb.capabilitiesSnapshot,
          channel: "facebook",
          capability: "fb_messaging",
        }).allowed;
        canAutoPublicReply = hasRealCommentId && pubAllowed;
        canAutoPrivateDm =
          dmAllowed &&
          ((hasRealCommentId && !privateReplyWindowExpired) || Boolean(resolvedRecipientId));

        if (hasRealCommentId && pubAllowed) {
          const fbRepliesRes = await fetchFacebookCommentReplies(target.commentId, fb.accessToken);
          if (fbRepliesRes.error && fbRepliesRes.replies.length === 0) {
            remoteThreadNote = fbRepliesRes.error;
          }
          const ownId = fb.pageId?.trim() || "";
          const ownName = (fb.pageName || "").trim().toLowerCase();
          liveReplies = fbRepliesRes.replies.map((r) => ({
            id: r.id,
            text: r.text,
            authorHandle: r.senderName || "Facebook user",
            isOwnAccount:
              (Boolean(ownId) && r.senderId === ownId) ||
              (Boolean(ownName) && (r.senderName || "").trim().toLowerCase() === ownName),
            ...(r.createdTime ? { createdAt: r.createdTime } : {}),
            source: "live_api",
          }));
        }
      }
    } else if (target.platform === "tiktok") {
      const bizTt = getTenantBusinessTikTok(channels);
      channelConnected = Boolean(bizTt?.connected && bizTt.accessToken);
      canAutoPublicReply = Boolean(channelConnected && hasRealCommentId);
      canAutoPrivateDm = Boolean(channelConnected && resolvedRecipientId);
    }

    const threadDb = getUserScopedSupabaseClient(request);
    if (liveReplies.length > 0 && target.customerIdentityId) {
      const customerReplies = liveReplies.filter((r) => !r.isOwnAccount && r.text.trim());
      for (const reply of customerReplies) {
        await mirrorSocialCommentReplyToInbox({
          userId: user.id,
          platform: target.platform,
          commentId: reply.id,
          parentId: target.commentId,
          postId: target.postId,
          commenterHandle: reply.authorHandle,
          commentText: reply.text,
          createdAt: reply.createdAt,
          leadId: target.id,
          db: threadDb,
        });
      }
    }

    let summary = "Connected and ready for live replies.";
    if (!channelConnected) {
      summary = `${platformLabel} is not connected with OAuth. Connect in Settings > Channels or log replies manually.`;
    } else if (!hasRealCommentId && !resolvedRecipientId) {
      summary =
        "Logged sample comment (no live social comment ID). Live API replies require synced comments from your connected page.";
    } else if (privateReplyWindowExpired && !resolvedRecipientId) {
      summary =
        "Meta's 7-day Private Reply window has passed for this comment and no sender ID is stored yet. Public replies still work.";
    }

    const threadPayload: SocialLeadThreadResponse = {
      lead: target,
      liveReplies,
      replyHistory: getEffectiveLeadReplyHistory(target),
      relatedPostLeads: samePostLeads.filter((l) => l.id !== target.id).slice(0, 20),
      commenterHistory,
      postTrend: {
        totalLeads: postMetrics.totalLeadsCount,
        pendingCount: postMetrics.activeLeadsCount,
        repliedCount: postMetrics.handledCount,
        categoryBreakdown: postMetrics.categoryBreakdown,
        avgResponseMinutes: postMetrics.avgResponseMinutes,
      },
      deliveryReadiness: {
        channelConnected,
        canAutoPublicReply,
        canAutoPrivateDm,
        privateReplyWindowExpired,
        hasRecipientId: Boolean(resolvedRecipientId),
        summary,
      },
      ...(remoteThreadNote ? { remoteThreadNote } : {}),
    };

    return jsonResponse(threadPayload);
  }

  if (pathname === "/api/social-leads/ingest-comment" && method === "POST") {
    const user = await verifySupabaseUser(request);
    if (!user) return jsonResponse({ error: "Authentication required." }, 401);

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return jsonResponse({ error: "Invalid JSON payload." }, 400);
    }

    const parsed = IngestManualCommentSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonResponse(
        { error: parsed.error.issues[0]?.message || "Invalid comment payload." },
        400,
      );
    }

    const input = parsed.data;
    const outcome = await ingestSocialCommentWebhook({
      userId: user.id,
      platform: input.platform,
      postId: input.postId || `post_${Date.now().toString(36)}`,
      postCaption: input.postCaption || "",
      postMediaUrl: input.postMediaUrl,
      postTimestamp: new Date().toISOString(),
      commentId: `manual_${crypto.randomUUID().slice(0, 10)}`,
      commenterHandle: input.commenterHandle,
      commenterName: input.commenterName || input.commenterHandle,
      commentText: input.commentText,
      explicitProductId: input.productId,
    });

    return jsonResponse(outcome, outcome.stored ? 201 : 200);
  }

  if (pathname === "/api/social-leads/reply-dm" && method === "POST") {
    const user = await verifySupabaseUser(request);
    const db = getUserScopedSupabaseClient(request);
    if (!user || !db) return jsonResponse({ error: "Authentication required." }, 401);

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return jsonResponse({ error: "Invalid JSON payload." }, 400);
    }
    const parsed = ReplyDmSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonResponse(
        { error: parsed.error.issues[0]?.message || "Invalid DM reply request." },
        400,
      );
    }

    const input = parsed.data;
    const [workspace, channels, catalogInfo] = await Promise.all([
      getTenantSocialLeadsWorkspace(user.id),
      getTenantChannels(user.id),
      loadCatalogOptionsForUser(user.id, db),
    ]);

    const target = workspace.leads.find((l) => l.id === input.leadId);
    if (!target) return jsonResponse({ error: "Lead not found." }, 404);

    const selectedProduct =
      input.productId === null
        ? null
        : input.productId
          ? catalogInfo.products.find((p) => p.id === input.productId)
          : target.productId
            ? catalogInfo.products.find((p) => p.id === target.productId)
            : undefined;

    const platformLabel = platformDisplayName(target.platform);
    const dmAssetId = target.assetId || getConnectedChannelAssetId(channels, target.platform);
    const dmIdentityRes = await resolveTenantExternalContact({
      userId: user.id,
      channelOrProvider: target.platform,
      assetId: dmAssetId,
      customerIdentityId: target.customerIdentityId,
      explicitRecipientId: target.commenterId?.trim() || undefined,
      customerName: target.commenterName,
      handle: target.commenterHandle,
    });
    const hasRealLeadCommentId = isRealSocialCommentId(target.commentId);
    const alreadySentLiveDm = Boolean(
      target.dmReplyText &&
      target.dmDeliveryProvider &&
      !target.dmDeliveryProvider.endsWith("_manual"),
    );
    const needsRecipientId =
      target.platform === "tiktok" || !hasRealLeadCommentId || alreadySentLiveDm;
    if (!input.manualConfirm && dmIdentityRes.status === "ambiguous" && needsRecipientId) {
      return jsonResponse(
        {
          lead: target,
          delivered: false,
          provider: `${target.platform}_manual`,
          code: dmIdentityRes.code,
          error: dmIdentityRes.reason,
          reason: dmIdentityRes.reason,
          candidateCount: dmIdentityRes.candidateCount,
          candidates: dmIdentityRes.candidates,
          canSaveManualFallback: true,
        },
        409,
      );
    }
    const resolvedRecipientId =
      dmIdentityRes.status === "resolved" ? dmIdentityRes.recipientId : undefined;
    const preferRecipientIdFirst = alreadySentLiveDm && Boolean(resolvedRecipientId);

    let delivery: {
      delivered: boolean;
      provider: string;
      messageId?: string;
      recipientId?: string;
      reason?: string;
      code?: string;
      remedialAction?: string;
      reconnectUrl?: string;
    } = {
      delivered: false,
      provider: `${target.platform}_manual`,
      reason: `${platformLabel} is not connected with an OAuth access token. Connect it in Settings > Channels to send DMs automatically, or copy & send manually.`,
    };
    let liveAttempted = false;

    if (!input.manualConfirm) {
      if (target.platform === "instagram" || target.platform === "facebook") {
        const ch = target.platform === "instagram" ? channels?.instagram : channels?.facebook;
        if (ch?.connected && ch.accessToken) {
          liveAttempted = true;
          const capId: MetaCapabilityId =
            target.platform === "facebook"
              ? "fb_messaging"
              : channels?.instagram?.authProvider === "instagram_login"
                ? "ig_direct_messaging"
                : "ig_fb_messaging";
          const dmGate = checkMetaCapabilityAccess({
            snapshot: ch.capabilitiesSnapshot,
            channel: target.platform,
            capability: capId,
          });
          if (!dmGate.allowed) {
            return jsonResponse({ ...dmGate.details, canSaveManualFallback: true }, 403);
          }

          const igChannelForDm = target.platform === "instagram" ? channels?.instagram : undefined;
          const dmRes: {
            delivered: boolean;
            provider: string;
            messageId?: string | undefined;
            recipientId?: string | undefined;
            reason?: string | undefined;
            code?: string | undefined;
            remedialAction?: string | undefined;
            reconnectUrl?: string | undefined;
            graphError?: GraphErrorPayload | undefined;
          } = igChannelForDm
            ? await (async () => {
                const hasRealCommentId = isRealSocialCommentId(target.commentId);
                if (!hasRealCommentId && !resolvedRecipientId) {
                  return {
                    delivered: false,
                    provider: "instagram_manual",
                    code: "missing_comment_context",
                    reason:
                      "No live Instagram comment ID or sender IGSID is linked to this comment. Sync live comments or copy & send manually.",
                  };
                }
                const igOutcome = await createInstagramAdapter(igChannelForDm).sendDirectMessage({
                  commentId: hasRealCommentId ? target.commentId : undefined,
                  recipientId: resolvedRecipientId,
                  preferRecipientIdFirst,
                  text: input.message,
                });
                if (igOutcome.ok) {
                  return {
                    delivered: true,
                    provider: "instagram_graph_api",
                    ...(igOutcome.messageId ? { messageId: igOutcome.messageId } : {}),
                    ...(igOutcome.recipientId ? { recipientId: igOutcome.recipientId } : {}),
                  };
                }
                return {
                  delivered: false,
                  provider: "instagram_manual",
                  ...(igOutcome.error ? { reason: igOutcome.error } : {}),
                  ...(igOutcome.code ? { code: igOutcome.code } : {}),
                  ...(igOutcome.remedialAction ? { remedialAction: igOutcome.remedialAction } : {}),
                  ...(igOutcome.reconnectUrl ? { reconnectUrl: igOutcome.reconnectUrl } : {}),
                  ...(igOutcome.graphError ? { graphError: igOutcome.graphError } : {}),
                };
              })()
            : await sendFacebookPrivateDm({
                pageAccessToken: ch.accessToken,
                pageId: channels?.facebook?.pageId ?? "",
                commentId: target.commentId,
                commenterId: resolvedRecipientId,
                preferRecipientIdFirst,
                message: input.message,
              });
          if (
            !dmRes.delivered &&
            (dmRes.code === "cross_provider_token" ||
              dmRes.code === "cross_provider_scope" ||
              dmRes.code === "ig_invalid_binding")
          ) {
            return jsonResponse(
              {
                error: dmRes.reason || "Instagram provider binding mismatch.",
                code: dmRes.code,
                remedialAction:
                  dmRes.remedialAction || "Reconnect Instagram in Settings > Channels.",
                reconnectUrl: buildMetaReconnectUrl("instagram", [capId]),
              },
              400,
            );
          }
          if (!dmRes.delivered && dmRes.graphError) {
            await recordMetaGraphErrorIntoSnapshot({
              userId: user.id,
              channel: target.platform,
              error: dmRes.graphError,
            });
            const issue = toPermissionIssue(
              target.platform,
              capId,
              dmRes.reason || "Meta messaging permission is required.",
              dmRes.graphError,
            );
            if (issue) {
              return jsonResponse({ ...issue, canSaveManualFallback: true }, 403);
            }
          }
          delivery = {
            delivered: dmRes.delivered,
            provider: dmRes.provider,
            ...(dmRes.messageId ? { messageId: dmRes.messageId } : {}),
            ...(dmRes.recipientId ? { recipientId: dmRes.recipientId } : {}),
            ...(dmRes.reason ? { reason: dmRes.reason } : {}),
            ...(dmRes.code ? { code: dmRes.code } : {}),
            ...(dmRes.remedialAction ? { remedialAction: dmRes.remedialAction } : {}),
            ...(dmRes.reconnectUrl ? { reconnectUrl: dmRes.reconnectUrl } : {}),
          };
        }
      } else if (target.platform === "tiktok") {
        const bizTt = getTenantBusinessTikTok(channels);
        if (bizTt?.connected && bizTt.accessToken) {
          liveAttempted = true;
          const ttDelivery = await sendTikTokBusinessDirectMessage({
            channel: bizTt,
            recipientId: resolvedRecipientId,
            text: input.message,
          });
          delivery = {
            delivered: ttDelivery.delivered,
            provider: ttDelivery.provider,
            ...(ttDelivery.reason ? { reason: ttDelivery.reason } : {}),
          };
          if (ttDelivery.updatedChannel) {
            await upsertTenantChannels(user.id, (cur) => ({
              ...cur,
              tiktokBusiness: ttDelivery.updatedChannel,
              ...(cur.tiktok?.accountType === "business" || cur.tiktok?.apiMode === "business_v1_3"
                ? { tiktok: ttDelivery.updatedChannel }
                : {}),
            }));
          }
        }
      }
    }

    // Never mark a lead as "DM sent" when live social delivery failed.
    if (!delivery.delivered && !input.manualConfirm) {
      if (liveAttempted) {
        return jsonResponse(
          {
            error: delivery.reason || "Private DM could not be delivered on the social platform.",
            reason: delivery.reason,
            delivered: false,
            provider: delivery.provider,
            code: delivery.code || "social_delivery_failed",
            ...(delivery.remedialAction ? { remedialAction: delivery.remedialAction } : {}),
            ...(delivery.reconnectUrl ? { reconnectUrl: delivery.reconnectUrl } : {}),
            canSaveManualFallback: true,
          },
          400,
        );
      }
      return jsonResponse({
        lead: target,
        delivered: false,
        provider: delivery.provider,
        reason: delivery.reason,
        canSaveManualFallback: true,
      });
    }

    const hasStrongIdentityMatch =
      dmIdentityRes.status === "resolved" &&
      (dmIdentityRes.matchedBy === "identity_id" ||
        dmIdentityRes.matchedBy === "scoped_key" ||
        dmIdentityRes.matchedBy === "explicit_recipient_id" ||
        dmIdentityRes.matchedBy === "conversation_id");
    const resolvedIdentityFromLookup =
      dmIdentityRes.status === "resolved" && (delivery.delivered || hasStrongIdentityMatch)
        ? (dmIdentityRes.identity ?? null)
        : null;
    const identityRecipientId =
      delivery.recipientId ||
      (dmIdentityRes.status === "resolved" && (delivery.delivered || hasStrongIdentityMatch)
        ? dmIdentityRes.recipientId
        : undefined);
    const persistedDeliveryIdentity =
      delivery.delivered &&
      identityRecipientId &&
      (delivery.recipientId || !resolvedIdentityFromLookup)
        ? await saveTenantExternalContactIdentity({
            userId: user.id,
            channelOrProvider: target.platform,
            assetId: dmAssetId,
            providerScopedId: identityRecipientId,
            displayName: target.commenterName || target.commenterHandle,
            handle: target.commenterHandle,
          })
        : null;
    const identityForInbox = persistedDeliveryIdentity ?? resolvedIdentityFromLookup;

    const nowIso = new Date().toISOString();
    const resolvedProvider = delivery.delivered ? delivery.provider : `${target.platform}_manual`;
    const newEntry: SocialLeadReplyEntry = {
      id: `sr_${crypto.randomUUID().slice(0, 10)}`,
      kind: "dm",
      text: input.message,
      provider: resolvedProvider,
      delivered: delivery.delivered,
      ...(delivery.messageId ? { remoteMessageId: delivery.messageId } : {}),
      createdAt: nowIso,
    };
    let updatedLead: SocialLeadRecord = target;

    await updateTenantSocialLeadsWorkspace(user.id, (cur) => ({
      ...cur,
      leads: cur.leads.map((l) => {
        if (l.id !== target.id) return l;
        const nextStatus = l.status === "converted" ? "converted" : "replied_dm";
        const base = { ...l };
        if (input.productId === null) {
          delete base.productId;
          delete base.productName;
          delete base.productPrice;
        } else if (selectedProduct) {
          base.productId = selectedProduct.id;
          base.productName = selectedProduct.name;
          base.productPrice = selectedProduct.price;
        }
        const existingHistory = getEffectiveLeadReplyHistory(l);
        updatedLead = {
          ...base,
          ...(delivery.recipientId && !l.commenterId ? { commenterId: delivery.recipientId } : {}),
          ...(persistedDeliveryIdentity
            ? {
                customerIdentityId: persistedDeliveryIdentity.id,
                ...(persistedDeliveryIdentity.assetId !== "default"
                  ? { assetId: persistedDeliveryIdentity.assetId }
                  : {}),
              }
            : {}),
          status: nextStatus,
          dmReplyText: input.message,
          dmDeliveryProvider: resolvedProvider,
          ...(delivery.messageId ? { dmMessageId: delivery.messageId } : {}),
          replyHistory: [...existingHistory, newEntry].slice(-25),
          repliedAt: l.repliedAt || nowIso,
          updatedAt: nowIso,
        };
        return updatedLead;
      }),
    }));

    const inboxConversationId = await mirrorSocialLeadDmToInbox({
      userId: user.id,
      db,
      lead: updatedLead,
      message: input.message,
      delivered: delivery.delivered,
      remoteMessageId: delivery.messageId,
      identity: identityForInbox,
      nowIso,
    });

    return jsonResponse({
      lead: updatedLead,
      delivered: delivery.delivered,
      provider: resolvedProvider,
      ...(delivery.messageId ? { messageId: delivery.messageId } : {}),
      ...(inboxConversationId ? { conversationId: inboxConversationId } : {}),
      reason: delivery.reason,
    });
  }

  if (pathname === "/api/social-leads/reply-public" && method === "POST") {
    const user = await verifySupabaseUser(request);
    if (!user) return jsonResponse({ error: "Authentication required." }, 401);

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return jsonResponse({ error: "Invalid JSON payload." }, 400);
    }
    const parsed = ReplyPublicSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonResponse(
        { error: parsed.error.issues[0]?.message || "Invalid public reply request." },
        400,
      );
    }

    const input = parsed.data;
    const [workspace, channels] = await Promise.all([
      getTenantSocialLeadsWorkspace(user.id),
      getTenantChannels(user.id),
    ]);

    const target = workspace.leads.find((l) => l.id === input.leadId);
    if (!target) return jsonResponse({ error: "Lead not found." }, 404);

    let delivery: {
      delivered: boolean;
      provider: string;
      messageId?: string;
      reason?: string;
      code?: string;
      remedialAction?: string;
      reconnectUrl?: string;
    } = {
      delivered: false,
      provider: `${target.platform}_manual`,
      reason: `${platformDisplayName(target.platform)} is not connected with an OAuth access token. Connect it in Settings > Channels to post public replies automatically.`,
    };
    let liveAttempted = false;

    if (!input.manualConfirm) {
      if (target.platform === "instagram" || target.platform === "facebook") {
        const ch = target.platform === "instagram" ? channels?.instagram : channels?.facebook;
        if (ch?.connected && ch.accessToken) {
          liveAttempted = true;
          const capId: MetaCapabilityId =
            target.platform === "facebook"
              ? "fb_comments_reply"
              : channels?.instagram?.authProvider === "instagram_login"
                ? "ig_direct_comments"
                : "ig_fb_comments";
          const pubGate = checkMetaCapabilityAccess({
            snapshot: ch.capabilitiesSnapshot,
            channel: target.platform,
            capability: capId,
          });
          if (!pubGate.allowed) {
            return jsonResponse({ ...pubGate.details, canSaveManualFallback: true }, 403);
          }

          const igChannelForPublic =
            target.platform === "instagram" ? channels?.instagram : undefined;
          const pubRes: {
            delivered: boolean;
            provider: string;
            messageId?: string | undefined;
            reason?: string | undefined;
            code?: string | undefined;
            remedialAction?: string | undefined;
            reconnectUrl?: string | undefined;
            graphError?: GraphErrorPayload | undefined;
          } = igChannelForPublic
            ? await (async () => {
                if (!isRealSocialCommentId(target.commentId)) {
                  return {
                    delivered: false,
                    provider: "instagram_manual",
                    code: "missing_comment_context",
                    reason: "Automatic public comment replies require a live Instagram comment ID.",
                  };
                }
                const igOutcome = await createInstagramAdapter(igChannelForPublic).replyToComment({
                  commentId: target.commentId,
                  message: input.message,
                });
                if (igOutcome.ok) {
                  return {
                    delivered: true,
                    provider: "instagram_graph_api",
                    ...(igOutcome.messageId ? { messageId: igOutcome.messageId } : {}),
                  };
                }
                return {
                  delivered: false,
                  provider: "instagram_manual",
                  ...(igOutcome.error ? { reason: igOutcome.error } : {}),
                  ...(igOutcome.code ? { code: igOutcome.code } : {}),
                  ...(igOutcome.remedialAction ? { remedialAction: igOutcome.remedialAction } : {}),
                  ...(igOutcome.reconnectUrl ? { reconnectUrl: igOutcome.reconnectUrl } : {}),
                  ...(igOutcome.graphError ? { graphError: igOutcome.graphError } : {}),
                };
              })()
            : await sendFacebookPublicReply({
                accessToken: ch.accessToken,
                commentId: target.commentId,
                message: input.message,
              });
          if (
            !pubRes.delivered &&
            (pubRes.code === "cross_provider_token" ||
              pubRes.code === "cross_provider_scope" ||
              pubRes.code === "ig_invalid_binding")
          ) {
            return jsonResponse(
              {
                error: pubRes.reason || "Instagram provider binding mismatch.",
                code: pubRes.code,
                remedialAction:
                  pubRes.remedialAction || "Reconnect Instagram in Settings > Channels.",
                reconnectUrl: buildMetaReconnectUrl("instagram", [capId]),
              },
              400,
            );
          }
          if (!pubRes.delivered && pubRes.graphError) {
            await recordMetaGraphErrorIntoSnapshot({
              userId: user.id,
              channel: target.platform,
              error: pubRes.graphError,
            });
            const issue = toPermissionIssue(
              target.platform,
              capId,
              pubRes.reason || "Meta comment reply permission is required.",
              pubRes.graphError,
            );
            if (issue) {
              return jsonResponse({ ...issue, canSaveManualFallback: true }, 403);
            }
          }
          delivery = {
            delivered: pubRes.delivered,
            provider: pubRes.provider,
            ...(pubRes.messageId ? { messageId: pubRes.messageId } : {}),
            ...(pubRes.reason ? { reason: pubRes.reason } : {}),
            ...(pubRes.code ? { code: pubRes.code } : {}),
            ...(pubRes.remedialAction ? { remedialAction: pubRes.remedialAction } : {}),
            ...(pubRes.reconnectUrl ? { reconnectUrl: pubRes.reconnectUrl } : {}),
          };
        }
      } else if (target.platform === "tiktok") {
        const bizTt = getTenantBusinessTikTok(channels);
        if (bizTt?.connected && bizTt.accessToken) {
          liveAttempted = true;
          const ttReply = await sendTikTokBusinessCommentReply({
            channel: bizTt,
            videoId: target.postId,
            commentId: target.commentId,
            text: input.message,
          });
          delivery = {
            delivered: ttReply.delivered,
            provider: ttReply.provider,
            ...(ttReply.reason ? { reason: ttReply.reason } : {}),
          };
          if (ttReply.updatedChannel) {
            await upsertTenantChannels(user.id, (cur) => ({
              ...cur,
              tiktokBusiness: ttReply.updatedChannel,
              ...(cur.tiktok?.accountType === "business" || cur.tiktok?.apiMode === "business_v1_3"
                ? { tiktok: ttReply.updatedChannel }
                : {}),
            }));
          }
        }
      }
    }

    if (!delivery.delivered && !input.manualConfirm) {
      if (liveAttempted) {
        return jsonResponse(
          {
            error: delivery.reason || "Public reply could not be posted on the social platform.",
            reason: delivery.reason,
            delivered: false,
            provider: delivery.provider,
            code: delivery.code || "social_delivery_failed",
            ...(delivery.remedialAction ? { remedialAction: delivery.remedialAction } : {}),
            ...(delivery.reconnectUrl ? { reconnectUrl: delivery.reconnectUrl } : {}),
            canSaveManualFallback: true,
          },
          400,
        );
      }
      return jsonResponse({
        lead: target,
        delivered: false,
        provider: delivery.provider,
        reason: delivery.reason,
        canSaveManualFallback: true,
      });
    }

    const nowIso = new Date().toISOString();
    const resolvedProvider = delivery.delivered ? delivery.provider : `${target.platform}_manual`;
    const newEntry: SocialLeadReplyEntry = {
      id: `sr_${crypto.randomUUID().slice(0, 10)}`,
      kind: "public",
      text: input.message,
      provider: resolvedProvider,
      delivered: delivery.delivered,
      ...(delivery.messageId ? { remoteMessageId: delivery.messageId } : {}),
      createdAt: nowIso,
    };
    let updatedLead: SocialLeadRecord = target;

    await updateTenantSocialLeadsWorkspace(user.id, (cur) => ({
      ...cur,
      leads: cur.leads.map((l) => {
        if (l.id !== target.id) return l;
        const nextStatus = l.status === "pending" ? "replied_public" : l.status;
        const existingHistory = getEffectiveLeadReplyHistory(l);
        updatedLead = {
          ...l,
          status: nextStatus,
          publicReplyText: input.message,
          publicDeliveryProvider: resolvedProvider,
          ...(delivery.messageId ? { publicReplyId: delivery.messageId } : {}),
          replyHistory: [...existingHistory, newEntry].slice(-25),
          repliedAt: l.repliedAt || nowIso,
          updatedAt: nowIso,
        };
        return updatedLead;
      }),
    }));

    return jsonResponse({
      lead: updatedLead,
      delivered: delivery.delivered,
      provider: resolvedProvider,
      ...(delivery.messageId ? { messageId: delivery.messageId } : {}),
      reason: delivery.reason,
    });
  }

  if (pathname === "/api/social-leads/convert-customer" && method === "POST") {
    const user = await verifySupabaseUser(request);
    const db = getUserScopedSupabaseClient(request);
    if (!user || !db) return jsonResponse({ error: "Authentication required." }, 401);

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return jsonResponse({ error: "Invalid JSON payload." }, 400);
    }
    const parsed = ConvertCustomerSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonResponse({ error: "Select a lead to add to Customers." }, 400);
    }

    const workspace = await getTenantSocialLeadsWorkspace(user.id);
    const target = workspace.leads.find((l) => l.id === parsed.data.leadId);
    if (!target) return jsonResponse({ error: "Lead not found." }, 404);

    const platformName = platformDisplayName(target.platform);
    const candidateName =
      target.commenterName && target.commenterName !== target.commenterHandle
        ? `${target.commenterName} (${target.commenterHandle})`
        : target.commenterHandle;
    const noteLine = `[Social Lead · ${platformName}] "${target.commentText}"${target.productName ? ` (Product: ${target.productName})` : ""}`;

    const { data: existingRows } = await db
      .from("customers")
      .select("id, name, tags, notes")
      .eq("user_id", user.id);

    const handleLower = target.commenterHandle.toLowerCase();
    const candidateLower = candidateName.toLowerCase();
    const existing = (existingRows ?? []).find(
      (c) =>
        c.name.trim().toLowerCase() === candidateLower ||
        c.name.trim().toLowerCase() === handleLower ||
        c.name.toLowerCase().includes(handleLower),
    );

    let customerId = existing?.id;

    if (existing) {
      const mergedTags = Array.from(
        new Set([...(existing.tags ?? []), "Social Lead", platformName]),
      );
      const mergedNotes = existing.notes?.includes(target.commentText)
        ? existing.notes
        : [existing.notes, noteLine].filter(Boolean).join("\n");
      const { error: updErr } = await db
        .from("customers")
        .update({ tags: mergedTags, notes: mergedNotes.slice(0, 2000) })
        .eq("id", existing.id)
        .eq("user_id", user.id);
      if (updErr) {
        console.error("[social-leads] failed to update customer:", updErr.message);
        return jsonResponse({ error: "Could not update customer." }, 500);
      }
    } else {
      const { data: created, error: insErr } = await db
        .from("customers")
        .insert({
          user_id: user.id,
          name: candidateName.slice(0, 120),
          phone: "",
          channel: platformName,
          notes: noteLine.slice(0, 2000),
          tags: ["Social Lead", platformName],
        })
        .select("id")
        .single();
      if (insErr || !created) {
        if (insErr) console.error("[social-leads] failed to create customer:", insErr.message);
        return jsonResponse({ error: "Could not create customer." }, 500);
      }
      customerId = created.id;
    }

    const nowIso = new Date().toISOString();
    let updatedLead: SocialLeadRecord = target;
    await updateTenantSocialLeadsWorkspace(user.id, (cur) => ({
      ...cur,
      leads: cur.leads.map((l) => {
        if (l.id !== target.id) return l;
        updatedLead = {
          ...l,
          status: "converted",
          ...(customerId ? { customerId } : {}),
          updatedAt: nowIso,
        };
        return updatedLead;
      }),
    }));

    return jsonResponse({
      lead: updatedLead,
      customerId,
      alreadyExisted: Boolean(existing),
    });
  }

  if (pathname === "/api/social-leads/status" && method === "POST") {
    const user = await verifySupabaseUser(request);
    const db = getUserScopedSupabaseClient(request);
    if (!user || !db) return jsonResponse({ error: "Authentication required." }, 401);

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return jsonResponse({ error: "Invalid JSON payload." }, 400);
    }
    const parsed = UpdateLeadStatusSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonResponse(
        { error: parsed.error.issues[0]?.message || "Invalid lead update." },
        400,
      );
    }

    const input = parsed.data;
    const [workspace, catalogInfo] = await Promise.all([
      getTenantSocialLeadsWorkspace(user.id),
      loadCatalogOptionsForUser(user.id, db),
    ]);

    const target = workspace.leads.find((l) => l.id === input.leadId);
    if (!target) return jsonResponse({ error: "Lead not found." }, 404);

    const chosenProduct =
      input.productId === null
        ? null
        : input.productId
          ? catalogInfo.products.find((p) => p.id === input.productId)
          : undefined;

    if (input.productId && !chosenProduct) {
      return jsonResponse({ error: "Selected product not found." }, 404);
    }

    const nowIso = new Date().toISOString();
    let updatedLead: SocialLeadRecord = target;

    await updateTenantSocialLeadsWorkspace(user.id, (cur) => ({
      ...cur,
      leads: cur.leads.map((l) => {
        const shouldUpdateProduct =
          input.productId !== undefined &&
          (l.id === target.id ||
            (Boolean(input.applyProductToPost) &&
              l.platform === target.platform &&
              l.postId === target.postId));

        if (l.id !== target.id && !shouldUpdateProduct) return l;

        const next = { ...l };
        if (shouldUpdateProduct) {
          if (chosenProduct === null) {
            delete next.productId;
            delete next.productName;
            delete next.productPrice;
          } else if (chosenProduct) {
            next.productId = chosenProduct.id;
            next.productName = chosenProduct.name;
            next.productPrice = chosenProduct.price;
          }
        }
        if (l.id === target.id && input.status) {
          next.status = input.status;
          if (
            (input.status === "replied_dm" || input.status === "replied_public") &&
            !next.repliedAt
          ) {
            next.repliedAt = nowIso;
          }
        }
        next.updatedAt = nowIso;
        if (l.id === target.id) updatedLead = next;
        return next;
      }),
    }));

    return jsonResponse({ lead: updatedLead });
  }

  if (pathname === "/api/social-leads/moderate-comment" && method === "POST") {
    const user = await verifySupabaseUser(request);
    if (!user) return jsonResponse({ error: "Authentication required." }, 401);

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return jsonResponse({ error: "Invalid JSON payload." }, 400);
    }
    const parsed = ModerateCommentSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonResponse({ error: "Invalid comment moderation request." }, 400);
    }

    const [workspace, channels] = await Promise.all([
      getTenantSocialLeadsWorkspace(user.id),
      getTenantChannels(user.id),
    ]);
    const target = workspace.leads.find((l) => l.id === parsed.data.leadId);
    if (!target) return jsonResponse({ error: "Lead not found." }, 404);

    if (target.platform !== "facebook" && target.platform !== "instagram") {
      return jsonResponse({
        ok: true,
        delivered: false,
        reason: "Hide/unhide comment moderation applies to Facebook and Instagram comments.",
      });
    }

    const hideFlag = parsed.data.action === "hide";
    const ch = target.platform === "instagram" ? channels?.instagram : channels?.facebook;
    let delivered = false;
    let reason: string | undefined;

    if (ch?.connected && ch.accessToken) {
      try {
        const apiBase =
          target.platform === "instagram"
            ? getInstagramGraphApiBase(channels?.instagram)
            : "https://graph.facebook.com/v21.0";
        const endpoint =
          target.platform === "instagram"
            ? `${apiBase}/${encodeURIComponent(target.commentId)}?hide=${hideFlag ? "true" : "false"}`
            : `${apiBase}/${encodeURIComponent(target.commentId)}`;
        const res = await fetch(endpoint, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${ch.accessToken}`,
            "content-type": "application/json",
          },
          ...(target.platform === "facebook"
            ? { body: JSON.stringify({ is_hidden: hideFlag }) }
            : {}),
        });
        const json = (await res.json()) as { success?: boolean; error?: { message?: string } };
        if (res.ok && json.success !== false) {
          delivered = true;
        } else {
          reason = json.error?.message || `Meta Graph API returned HTTP ${res.status}`;
        }
      } catch {
        reason = `Could not reach ${target.platform} moderation endpoint.`;
      }
    } else {
      reason = `Connect ${target.platform} with comment moderation permissions in Settings.`;
    }

    const nowIso = new Date().toISOString();
    let updatedLead: SocialLeadRecord = target;
    await updateTenantSocialLeadsWorkspace(user.id, (cur) => ({
      ...cur,
      leads: cur.leads.map((l) => {
        if (l.id !== target.id) return l;
        updatedLead = {
          ...l,
          status: hideFlag ? "dismissed" : l.status === "dismissed" ? "pending" : l.status,
          updatedAt: nowIso,
        };
        return updatedLead;
      }),
    }));

    return jsonResponse({
      ok: true,
      delivered,
      action: parsed.data.action,
      lead: updatedLead,
      ...(reason ? { reason } : {}),
    });
  }

  return null;
}
