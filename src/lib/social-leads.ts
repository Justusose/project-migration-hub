import { z } from "zod";
import { buildStorefrontLiveUrl, formatNaira, isSafeHttpOrLocalUrl } from "./storefront-types";

export const SocialLeadPlatformSchema = z.enum(["instagram", "tiktok", "facebook"]);
export type SocialLeadPlatform = z.infer<typeof SocialLeadPlatformSchema>;

export const SocialLeadIntentCategorySchema = z.enum([
  "price",
  "purchase",
  "stock_size",
  "delivery",
  "contact_dm",
  "wholesale",
]);
export type SocialLeadIntentCategory = z.infer<typeof SocialLeadIntentCategorySchema>;

export const SocialLeadConfidenceSchema = z.enum(["high", "medium"]);
export type SocialLeadConfidence = z.infer<typeof SocialLeadConfidenceSchema>;

export const SocialLeadStatusSchema = z.enum([
  "pending",
  "replied_dm",
  "replied_public",
  "converted",
  "dismissed",
]);
export type SocialLeadStatus = z.infer<typeof SocialLeadStatusSchema>;

export const SocialLeadReplyEntrySchema = z.object({
  id: z.string().min(1).max(120),
  kind: z.enum(["public", "dm"]),
  text: z.string().min(1).max(2000),
  provider: z.string().max(80),
  delivered: z.boolean(),
  remoteMessageId: z.string().max(180).optional(),
  createdAt: z.string(),
});
export type SocialLeadReplyEntry = z.infer<typeof SocialLeadReplyEntrySchema>;

export const SocialLeadRecordSchema = z.object({
  id: z.string().min(1).max(120),
  userId: z.string().min(1).max(120),
  platform: SocialLeadPlatformSchema,
  postId: z.string().max(180).default("general"),
  postCaption: z.string().max(400).default(""),
  postMediaUrl: z.string().max(1500).optional(),
  postTimestamp: z.string().optional(),
  postViewCount: z.number().int().min(0).optional(),
  commentId: z.string().min(1).max(180),
  commenterHandle: z.string().min(1).max(120),
  commenterName: z.string().max(140).default(""),
  commenterAvatar: z.string().max(1500).optional(),
  commenterId: z.string().max(160).optional(),
  assetId: z.string().max(160).optional(),
  customerIdentityId: z.string().max(100).optional(),
  commentText: z.string().min(1).max(2000),
  intentCategory: SocialLeadIntentCategorySchema,
  secondaryCategories: z.array(SocialLeadIntentCategorySchema).default([]),
  matchedKeywords: z.array(z.string().max(80)).default([]),
  confidence: SocialLeadConfidenceSchema,
  status: SocialLeadStatusSchema.default("pending"),
  productId: z.string().max(120).optional(),
  productName: z.string().max(180).optional(),
  productPrice: z.number().int().min(0).optional(),
  customerId: z.string().max(120).optional(),
  dmReplyText: z.string().max(2000).optional(),
  publicReplyText: z.string().max(1000).optional(),
  dmDeliveryProvider: z.string().max(80).optional(),
  publicDeliveryProvider: z.string().max(80).optional(),
  dmMessageId: z.string().max(180).optional(),
  publicReplyId: z.string().max(180).optional(),
  replyHistory: z.array(SocialLeadReplyEntrySchema).optional(),
  createdAt: z.string(),
  repliedAt: z.string().optional(),
  updatedAt: z.string(),
});

export type SocialLeadRecord = z.infer<typeof SocialLeadRecordSchema>;

export interface SocialLeadThreadCommentReply {
  id: string;
  text: string;
  authorHandle: string;
  isOwnAccount: boolean;
  createdAt?: string | undefined;
  source: "live_api" | "selliboo_log";
}

export interface SocialLeadThreadResponse {
  lead: SocialLeadRecord;
  liveReplies: SocialLeadThreadCommentReply[];
  replyHistory: SocialLeadReplyEntry[];
  relatedPostLeads: SocialLeadRecord[];
  commenterHistory: SocialLeadRecord[];
  postTrend: {
    totalLeads: number;
    pendingCount: number;
    repliedCount: number;
    categoryBreakdown: Record<SocialLeadIntentCategory, number>;
    avgResponseMinutes: number | null;
  };
  deliveryReadiness: {
    channelConnected: boolean;
    canAutoPublicReply: boolean;
    canAutoPrivateDm: boolean;
    privateReplyWindowExpired: boolean;
    hasRecipientId: boolean;
    summary: string;
  };
  remoteThreadNote?: string | undefined;
}

export interface TenantSocialLeadsWorkspace {
  leads: SocialLeadRecord[];
  suppressedNoiseCount: number;
  updatedAt: string;
}

export interface SocialLeadPostSummary {
  postId: string;
  platform: SocialLeadPlatform;
  caption: string;
  mediaUrl?: string | undefined;
  postTimestamp?: string | undefined;
  postViewCount?: number | undefined;
  leadCount: number;
  pendingCount: number;
  productId?: string | undefined;
  productName?: string | undefined;
  productPrice?: number | undefined;
}

export interface SocialLeadCatalogOption {
  id: string;
  name: string;
  price: number;
  visible: boolean;
  imageUrl?: string | undefined;
}

export interface SocialLeadMetrics {
  activeLeadsCount: number;
  totalLeadsCount: number;
  handledCount: number;
  suppressedNoiseCount: number;
  categoryBreakdown: Record<SocialLeadIntentCategory, number>;
  potentialPipelineValue: number;
  pricedLeadCount: number;
  avgResponseMinutes: number | null;
}

export interface TikTokLeadSyncStatus {
  connected: boolean;
  accountType?: "business" | undefined;
  canAutoSync: boolean;
  synced: boolean;
  importedCount: number;
  videoCount?: number | undefined;
  lastSyncedAt?: string | undefined;
  note?: string | undefined;
}

export interface MetaLeadPermissionIssue {
  error: string;
  code: string;
  capability: string;
  missingPermissions: string[];
  reconnectUrl: string;
  remedialAction: string;
}

export interface MetaLeadSyncStatus {
  facebookConnected: boolean;
  instagramConnected: boolean;
  synced: boolean;
  importedCount: number;
  postsScanned: number;
  lastSyncedAt?: string | undefined;
  note?: string | undefined;
  permissionIssues?: Partial<Record<SocialLeadPlatform, MetaLeadPermissionIssue>> | undefined;
}

export interface SocialLeadsWorkspaceResponse {
  leads: SocialLeadRecord[];
  posts: SocialLeadPostSummary[];
  metrics: SocialLeadMetrics;
  catalogProducts: SocialLeadCatalogOption[];
  storefrontSlug: string;
  businessName: string;
  connectedChannels: {
    instagram: boolean;
    tiktok: boolean;
    facebook: boolean;
  };
  suppressedNoiseCount: number;
  tiktokSyncStatus?: TikTokLeadSyncStatus | undefined;
  metaSyncStatus?: MetaLeadSyncStatus | undefined;
}

export const INTENT_CATEGORY_META: Record<
  SocialLeadIntentCategory,
  {
    label: string;
    shortLabel: string;
    accentText: string;
    accentBg: string;
    priority: number;
  }
> = {
  purchase: {
    label: "Ready to Buy",
    shortLabel: "Purchase",
    accentText: "text-[#065F46]",
    accentBg: "bg-[#ECFDF5]",
    priority: 6,
  },
  wholesale: {
    label: "Wholesale & Discount",
    shortLabel: "Wholesale",
    accentText: "text-[#4C26DC]",
    accentBg: "bg-[#F2EEFE]",
    priority: 5,
  },
  price: {
    label: "Price Inquiry",
    shortLabel: "Price",
    accentText: "text-[#92400E]",
    accentBg: "bg-[#FEF3C7]",
    priority: 4,
  },
  stock_size: {
    label: "Size & Stock",
    shortLabel: "Size & Stock",
    accentText: "text-[#1D4ED8]",
    accentBg: "bg-[#EFF6FF]",
    priority: 3,
  },
  delivery: {
    label: "Delivery & Location",
    shortLabel: "Delivery",
    accentText: "text-[#0F766E]",
    accentBg: "bg-[#F0FDFA]",
    priority: 2,
  },
  contact_dm: {
    label: "DM & WhatsApp",
    shortLabel: "DM / WhatsApp",
    accentText: "text-[#524E6E]",
    accentBg: "bg-[#F7F6FC]",
    priority: 1,
  },
};

export interface CommentIntentClassification {
  isLead: boolean;
  suppressedReason?: "empty" | "pure_emoji" | "social_mention" | "compliment" | "no_buying_signal";
  suppressedLabel?: string;
  category: SocialLeadIntentCategory | null;
  secondaryCategories: SocialLeadIntentCategory[];
  matchedKeywords: string[];
  confidence: SocialLeadConfidence | null;
}

interface IntentRule {
  category: SocialLeadIntentCategory;
  weight: number;
  patterns: RegExp[];
}

const INTENT_RULES: IntentRule[] = [
  {
    category: "purchase",
    weight: 3,
    patterns: [
      /\b(?:i\s+want\s+to\s+buy|i\s+will\s+buy|i['’]?d\s+like\s+to\s+(?:buy|order|get)|i\s+would\s+like\s+to\s+(?:buy|order|get)|want\s+to\s+(?:buy|order|get|pay)|looking\s+to\s+(?:buy|order)|i['’]?ll\s+take\s+(?:it|one|this|two|\d+)|i\s+want\s+to\s+order|how\s+(?:do|can)\s+i\s+(?:order|buy|get|pay)|where\s+(?:can|do)\s+i\s+(?:buy|order|get|pay)|how\s+to\s+(?:order|buy|pay)|can\s+i\s+(?:order|buy|get\s+(?:this|one|it|\d+))|place\s+(?:an\s+)?order|order\s+(?:now|this)|ready\s+to\s+buy|i['’]?m\s+buying|sold\s+to\s+me|i\s+want\s+to\s+pay\s+now|i['’]?m\s+interested|interested\s+in\s+this|interested|still\s+selling|order\s+link|buy\s+link|store\s+link|shop\s+link|website\s+link|checkout\s+link|send\s+(?:the\s+)?link|drop\s+(?:the\s+)?link|link\s+pls|send\s+details|more\s+details|pay\s+on\s+delivery|cash\s+on\s+delivery)\b/i,
      /\b(?:i\s+want\s+this|i\s+need\s+this|want\s+(?:it|one)|need\s+(?:it|one)|i\s+want\s+(?:\d+|one|two|three)|i\s+need\s+(?:\d+|one|two|three)|get\s+me\s+(?:\d+|one|two)|pack\s+(?:\d+|one|two)\s+for\s+me|keep\s+(?:\d+|one|two)\s+for\s+me|save\s+(?:\d+|one|two)\s+for\s+me|reserve\s+(?:\d+|one|two)\s+for\s+me|send\s+me\s+(?:this|one|\d+)|i\s+want|i\s+need)\b/i,
      /\b(?:send\s+account\s+details|send\s+acct|account\s+details(?:\s+pls)?|acct\s+details|drop\s+acct|acct\s+no|account\s+(?:no|number)|send\s+account\s+number|send\s+link\s+to\s+pay|link\s+to\s+(?:buy|order|pay)|payment\s+link|where\s+do\s+i\s+pay|can\s+i\s+transfer|bank\s+(?:details|transfer|account)|send\s+acc|send\s+bank\s+details)\b/i,
      /\b(?:abeg\s+keep\s+this\s+for\s+me|abeg\s+i\s+want|abeg\s+send\s+am|i\s+dey\s+buy|abeg\s+how\s+i\s+fit\s+order|i\s+wan\s+buy|i\s+wan\s+get\s+this|how\s+i\s+fit\s+get\s+am|oya\s+send\s+am|pack\s+am\s+for\s+me)\b/i,
    ],
  },
  {
    category: "price",
    weight: 3,
    patterns: [
      /\b(?:what['’]?s\s+the\s+price|whats\s+the\s+price|what\s+is\s+the\s+price|how\s+much\s+(?:is\s+this|is\s+it|for\s+it|does\s+it\s+cost|are\s+they|be\s+this|be|to\s+\w+)|tell\s+me\s+the\s+price|how\s+much\s+last|last\s+price|how\s+much\s+pls|how\s+much|send\s+price|dm\s+(?:me\s+)?(?:the\s+)?price|price\s+pls|drop\s+price|price\s+check|pricing|price|cost|rate|amount)\b/i,
      /\b(?:how\s+mch|hw\s+much|hw\s+mch|hm\s+pls|h\s+m|hm|prc)\b/i,
      /\b(?:how\s+much\s+in\s+naira|how\s+many\s+k|is\s+it\s+up\s+to\s+10k|in\s+box\s+price|naira)\b/i,
      /\b(?:how\s+much\s+be\s+this|abeg\s+how\s+much|na\s+how\s+much|wetin\s+be\s+the\s+price)\b/i,
      /₦\s*\d*|\b\d+\s*k\b\??/i,
    ],
  },
  {
    category: "stock_size",
    weight: 2,
    patterns: [
      /\b(?:is\s+it\s+still\s+(?:available|up|there)|is\s+it\s+available|still\s+available|is\s+this\s+available|still\s+in\s+stock|is\s+it\s+in\s+stock|any\s+(?:in\s+)?stock|in\s+stock|any\s+left|still\s+on\s+ground|how\s+many\s+left|do\s+you\s+(?:still\s+)?(?:have|sell)(?:\s+(?:it|this|these|size|sizes))?|e\s+still\s+dey|remain|available|avail)\b\??/i,
      /\b(?:what\s+sizes|what\s+size|does\s+it\s+have\s+size|got\s+size|have\s+size|plus\s+size|small\s+size|medium\s+size|big\s+size|sizes|size\s*(?:3[6-9]|4[0-6]|[6-9]|1\d|2[0-2]|xs|s|m|l|xl|xxl)|size|fitted|stretchy|oversized|length)\b/i,
      /\b(?:what\s+colou?rs|other\s+colou?rs|do\s+you\s+have\s+black|black\s+available|white\s+available|red\s+available|other\s+designs|other\s+styles|which\s+colou?r\s+remain|is\s+there\s+other\s+colou?r)\b/i,
    ],
  },
  {
    category: "delivery",
    weight: 2,
    patterns: [
      /\b(?:do\s+you\s+deliver|can\s+you\s+deliver|delivery\s+to|can\s+you\s+waybill|waybill\s+to|dispatch\s+to|send\s+to|ship\s+to|interstate\s+delivery|same\s+day\s+delivery|instant\s+delivery|how\s+much\s+is\s+delivery|delivery\s+fee|delivery\s+rate|delivery\s+timeline|how\s+many\s+days|delivery|deliver|waybill|dispatch|shipping)\b/i,
      /\b(?:where\s+is\s+your\s+shop|where\s+are\s+you\s+located|shop\s+address|office\s+address|where\s+in\s+lagos|can\s+i\s+pickup|can\s+i\s+come\s+to\s+your\s+shop|walk\s+in|pickup\s+today|address\s+pls|location)\b/i,
      /\b(?:port\s+harcourt|lagos|abuja|ph|ibadan|enugu|benin|asaba|warri|kano|kaduna|owerri|calabar|ilorin|uyo|jos|abeokuta|lekki|ikeja|mainland|island|yaba|surulere)\b/i,
    ],
  },
  {
    category: "contact_dm",
    weight: 1,
    patterns: [
      /\b(?:check\s+your\s+dm|sent\s+you\s+a\s+dm|check\s+dm|dm\s+me|dm\s+sent|check\s+inbox|inbox\s+me|pm\s+me|send\s+a\s+message|i\s+sent\s+you\s+a\s+message|how\s+(?:do|can)\s+i\s+(?:reach|contact|message)\s+you|drop\s+(?:your\s+)?(?:contact|number|digits)|send\s+(?:your\s+)?(?:number|contact)|inbox|dm)\b/i,
      /\b(?:what['’]?s\s+your\s+whatsapp|whatsapp\s+number|send\s+your\s+whatsapp|can\s+i\s+message\s+on\s+whatsapp|drop\s+(?:your\s+)?whatsapp|drop\s+your\s+number|phone\s+number|whatsapp)\b/i,
    ],
  },
  {
    category: "wholesale",
    weight: 3,
    patterns: [
      /\b(?:wholesale\s+price|bulk\s+purchase|bulk\s+price|distributor\s+price|i\s+want\s+to\s+resell|wholesale|bulk|carton|pack|dozen|resell)\b/i,
      /\b(?:can\s+it\s+go\s+for|cheaper\s+price|discount|last\s+price|negotiable|reduction|promo|slash)\b/i,
    ],
  },
];

const GENERIC_COMPLIMENT_PATTERNS = [
  /\b(?:nice\s+one|well\s+done|beautiful|gorgeous|fine\s+work|proud\s+of\s+you|congratulations|congrats|clean\s+shot|too\s+sweet|lovely|stunning|so\s+pretty|so\s+clean|amazing|love\s+this|love\s+it|keep\s+it\s+up|more\s+grace|god\s+bless)\b/i,
];

function stripEmojisAndPunctuation(text: string): string {
  return text
    .replace(/(?:\p{Emoji_Presentation}|\p{Extended_Pictographic}|\u200d|\ufe0f)/gu, " ")
    .replace(/[^\p{L}\p{N}@._]+/gu, " ")
    .trim();
}

export function classifyCommentIntent(commentText: string): CommentIntentClassification {
  const text = (commentText || "").trim();
  if (!text) {
    return {
      isLead: false,
      suppressedReason: "empty",
      suppressedLabel: "Empty comment",
      category: null,
      secondaryCategories: [],
      matchedKeywords: [],
      confidence: null,
    };
  }

  const categoryMatches = new Map<SocialLeadIntentCategory, { score: number; terms: string[] }>();
  const matchedKeywords: string[] = [];
  const seenLower = new Set<string>();

  for (const rule of INTENT_RULES) {
    const terms: string[] = [];
    for (const pattern of rule.patterns) {
      const globalRegex = new RegExp(
        pattern.source,
        pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`,
      );
      let match: RegExpExecArray | null;
      while ((match = globalRegex.exec(text)) !== null) {
        const snippet = match[0].trim();
        if (!snippet) {
          if (globalRegex.lastIndex === match.index) globalRegex.lastIndex++;
          continue;
        }
        terms.push(snippet);
        const lower = snippet.toLowerCase();
        if (!seenLower.has(lower)) {
          seenLower.add(lower);
          matchedKeywords.push(snippet);
        }
      }
    }
    if (terms.length > 0) {
      categoryMatches.set(rule.category, {
        score: rule.weight + Math.min(terms.length, 3),
        terms,
      });
    }
  }

  if (categoryMatches.size > 0) {
    const orderedCategories = Array.from(categoryMatches.entries())
      .sort((a, b) => {
        const weightDiff = b[1].score - a[1].score;
        if (weightDiff !== 0) return weightDiff;
        return INTENT_CATEGORY_META[b[0]].priority - INTENT_CATEGORY_META[a[0]].priority;
      })
      .map(([cat]) => cat);

    const primary = orderedCategories[0] ?? "price";
    const secondaryCategories = orderedCategories.slice(1);
    const primaryScore = categoryMatches.get(primary)?.score ?? 1;
    const totalSignals = matchedKeywords.length;
    const hasHighSignalCategory =
      primary === "purchase" || primary === "price" || primary === "wholesale";
    const confidence: SocialLeadConfidence =
      totalSignals >= 2 || hasHighSignalCategory || primaryScore >= 4 ? "high" : "medium";

    return {
      isLead: true,
      category: primary,
      secondaryCategories,
      matchedKeywords: matchedKeywords.slice(0, 10),
      confidence,
    };
  }

  // Evaluate suppression rules when no buying signal was found
  const stripped = stripEmojisAndPunctuation(text);
  const tokens = stripped.split(/\s+/).filter(Boolean);
  const hasMention = tokens.some((tok) => tok.startsWith("@") && tok.length > 1);
  const tokensWithoutMentions = tokens.filter((tok) => !tok.startsWith("@"));

  if (!stripped || (tokensWithoutMentions.length === 0 && !hasMention)) {
    return {
      isLead: false,
      suppressedReason: "pure_emoji",
      suppressedLabel: "Emoji reaction",
      category: null,
      secondaryCategories: [],
      matchedKeywords: [],
      confidence: null,
    };
  }

  if (hasMention && tokensWithoutMentions.length === 0) {
    return {
      isLead: false,
      suppressedReason: "social_mention",
      suppressedLabel: "Social Mention",
      category: null,
      secondaryCategories: [],
      matchedKeywords: [],
      confidence: null,
    };
  }

  const isCompliment = GENERIC_COMPLIMENT_PATTERNS.some((rx) => rx.test(text));
  return {
    isLead: false,
    suppressedReason: isCompliment ? "compliment" : "no_buying_signal",
    suppressedLabel: isCompliment ? "Compliment / Praise" : "General engagement",
    category: null,
    secondaryCategories: [],
    matchedKeywords: [],
    confidence: null,
  };
}

export interface CommentHighlightSegment {
  text: string;
  highlighted: boolean;
}

export function splitCommentByMatches(
  commentText: string,
  matchedKeywords: string[],
): CommentHighlightSegment[] {
  const cleanKeywords = Array.from(
    new Set(matchedKeywords.map((k) => k.trim()).filter((k) => k.length > 0)),
  ).sort((a, b) => b.length - a.length);

  if (!commentText || cleanKeywords.length === 0) {
    return commentText ? [{ text: commentText, highlighted: false }] : [];
  }

  const escaped = cleanKeywords.map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const regex = new RegExp(`(${escaped.join("|")})`, "gi");
  const segments: CommentHighlightSegment[] = [];
  let cursor = 0;

  let match: RegExpExecArray | null;
  while ((match = regex.exec(commentText)) !== null) {
    const start = match.index;
    const hit = match[0];
    if (!hit) {
      if (regex.lastIndex === start) regex.lastIndex++;
      continue;
    }
    if (start > cursor) {
      segments.push({ text: commentText.slice(cursor, start), highlighted: false });
    }
    segments.push({ text: hit, highlighted: true });
    cursor = start + hit.length;
  }

  if (cursor < commentText.length) {
    segments.push({ text: commentText.slice(cursor), highlighted: false });
  }

  return segments;
}

export function normalizeHandle(handle: string): string {
  const clean = (handle || "").trim();
  if (!clean) return "@buyer";
  return clean.startsWith("@") ? clean : `@${clean}`;
}

export function buildSocialLeadDmDraft(params: {
  lead: Pick<
    SocialLeadRecord,
    "commenterHandle" | "intentCategory" | "productName" | "productPrice"
  >;
  businessName: string;
  product?: SocialLeadCatalogOption | null | undefined;
  storefrontSlug?: string | undefined;
  baseDomain?: string | undefined;
}): string {
  const handle = normalizeHandle(params.lead.commenterHandle);
  const prodName = params.product?.name ?? params.lead.productName;
  const prodPrice = params.product?.price ?? params.lead.productPrice;
  const shopUrl = params.storefrontSlug
    ? buildStorefrontLiveUrl(
        params.storefrontSlug,
        params.product?.id ? `/products/${encodeURIComponent(params.product.id)}` : "/",
        params.baseDomain,
      )
    : "";

  const priceSegment =
    typeof prodPrice === "number" && prodPrice > 0
      ? `The price${prodName ? ` for ${prodName}` : ""} is ${formatNaira(prodPrice)}.`
      : prodName
        ? `Here are the full details for ${prodName}.`
        : "";

  let opener = `Hi ${handle}, thanks for asking!`;
  if (params.lead.intentCategory === "purchase") {
    opener = `Hi ${handle}, we have this ready for you!`;
  } else if (params.lead.intentCategory === "stock_size") {
    opener = `Hi ${handle}, yes it's currently available!`;
  } else if (params.lead.intentCategory === "delivery") {
    opener = `Hi ${handle}, yes we deliver straight to your location!`;
  } else if (params.lead.intentCategory === "wholesale") {
    opener = `Hi ${handle}, thanks for reaching out about bulk orders!`;
  }

  const orderCta = shopUrl
    ? `You can view full details and order directly here: ${shopUrl}`
    : `Let us know your quantity and delivery location so we can process your order right away.`;

  return [opener, priceSegment, orderCta].filter(Boolean).join(" ");
}

export function buildSocialLeadPublicReplyDraft(
  lead: Pick<SocialLeadRecord, "intentCategory" | "commenterHandle">,
): string {
  if (lead.intentCategory === "delivery") {
    return "Yes we deliver! Sent you a DM with delivery rates & details ❤️";
  }
  if (lead.intentCategory === "stock_size") {
    return "Still available! Just sent you a DM with sizes & order link ❤️";
  }
  return "Sent you a DM with the full details! ❤️";
}

export function formatRelativeLeadAge(iso: string, nowMs = Date.now()): string {
  const ts = new Date(iso).getTime();
  if (Number.isNaN(ts)) return "just now";
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 60) return "just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `${diffHours}h ago`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays < 30) return `${diffDays}d ago`;
  return new Date(ts).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

export function formatAverageResponseTime(minutes: number | null): string {
  if (minutes === null || !Number.isFinite(minutes)) return "—";
  if (minutes < 1) return "< 1m";
  if (minutes < 60) return `${Math.round(minutes)}m`;
  const hours = minutes / 60;
  if (hours < 24) return `${hours.toFixed(1).replace(/\.0$/, "")}h`;
  return `${Math.round(hours / 24)}d`;
}

export function sanitizeLeadAvatarUrl(url?: string): string | undefined {
  if (!url) return undefined;
  return isSafeHttpOrLocalUrl(url) ? url.trim() : undefined;
}

export function getLeadLastActionMs(
  lead: Pick<SocialLeadRecord, "createdAt" | "updatedAt" | "repliedAt" | "replyHistory">,
): number {
  let maxMs = 0;
  const candidates: Array<string | undefined> = [
    lead.createdAt,
    lead.updatedAt,
    lead.repliedAt,
    ...(lead.replyHistory?.map((entry) => entry.createdAt) ?? []),
  ];
  for (const iso of candidates) {
    if (!iso) continue;
    const ms = new Date(iso).getTime();
    if (Number.isFinite(ms) && ms > maxMs) {
      maxMs = ms;
    }
  }
  return maxMs;
}

export function getLeadLastActionIso(
  lead: Pick<SocialLeadRecord, "createdAt" | "updatedAt" | "repliedAt" | "replyHistory">,
): string {
  const ms = getLeadLastActionMs(lead);
  return ms > 0 ? new Date(ms).toISOString() : lead.updatedAt || lead.createdAt;
}
