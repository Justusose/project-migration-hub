import { z } from "zod";
import { buildStorefrontLiveUrl, formatNaira, isSafeHttpOrLocalUrl } from "./storefront-types";

export const SocialPublishPlatformSchema = z.enum(["facebook", "instagram", "tiktok"]);
export type SocialPublishPlatform = z.infer<typeof SocialPublishPlatformSchema>;

export const SocialContentMediaTypeSchema = z.enum(["text", "image", "video"]);
export type SocialContentMediaType = z.infer<typeof SocialContentMediaTypeSchema>;

export const SocialContentStatusSchema = z.enum(["draft", "published", "partial", "failed"]);
export type SocialContentStatus = z.infer<typeof SocialContentStatusSchema>;

export const SocialChannelTargetResultSchema = z.object({
  platform: SocialPublishPlatformSchema,
  status: z.enum(["draft", "published", "failed"]),
  remotePostId: z.string().max(220).optional(),
  permalink: z.string().max(1500).optional(),
  error: z.string().max(600).optional(),
  code: z.string().max(80).optional(),
  missingPermissions: z.array(z.string().max(120)).optional(),
  reconnectUrl: z.string().max(400).optional(),
  remedialAction: z.string().max(300).optional(),
  publishedAt: z.string().optional(),
});
export type SocialChannelTargetResult = z.infer<typeof SocialChannelTargetResultSchema>;

export const SocialPostMetricsSchema = z.object({
  views: z.number().int().min(0).optional(),
  likes: z.number().int().min(0).optional(),
  comments: z.number().int().min(0).optional(),
  shares: z.number().int().min(0).optional(),
});
export type SocialPostMetrics = z.infer<typeof SocialPostMetricsSchema>;

export const TikTokPostOptionsSchema = z.object({
  disableComment: z.boolean().default(false),
  disableDuet: z.boolean().default(false),
  disableStitch: z.boolean().default(false),
});
export type TikTokPostOptions = z.infer<typeof TikTokPostOptionsSchema>;

export const SocialContentItemSchema = z.object({
  id: z.string().min(1).max(140),
  userId: z.string().min(1).max(120),
  source: z.enum(["selliboo", "synced"]).default("selliboo"),
  caption: z.string().max(2200).default(""),
  mediaType: SocialContentMediaTypeSchema.default("text"),
  mediaUrl: z.string().max(1500).optional(),
  mediaUrls: z.array(z.string().max(1500)).max(10).optional(),
  targets: z.array(SocialPublishPlatformSchema).min(1).max(3),
  status: SocialContentStatusSchema.default("draft"),
  linkedProductId: z.string().max(120).optional(),
  linkedProductName: z.string().max(180).optional(),
  linkedProductPrice: z.number().int().min(0).optional(),
  channelResults: z.record(z.string(), SocialChannelTargetResultSchema).default({}),
  metrics: SocialPostMetricsSchema.optional(),
  tiktokOptions: TikTokPostOptionsSchema.optional(),
  note: z.string().max(600).optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
  publishedAt: z.string().optional(),
});
export type SocialContentItem = z.infer<typeof SocialContentItemSchema>;

export interface TenantSocialContentWorkspace {
  posts: SocialContentItem[];
  syncedPosts: SocialContentItem[];
  lastSyncedAt?: string | undefined;
  updatedAt: string;
}

export interface SocialPermissionIssue {
  error: string;
  code: string;
  capability: string;
  missingPermissions: string[];
  reconnectUrl: string;
  remedialAction: string;
}

export interface ConnectedSocialAccountSummary {
  platform: SocialPublishPlatform;
  label: string;
  connected: boolean;
  canPublishLive: boolean;
  canSyncPosts: boolean;
  canEditLive: boolean;
  canDeleteLive: boolean;
  accountName: string;
  accountId: string;
  modeLabel: string;
  statusNote: string;
  requiresMediaNote?: string | undefined;
  tokenStatus?: string | undefined;
  missingPermissions?: string[] | undefined;
  missingTasks?: string[] | undefined;
  reconnectUrl?: string | undefined;
}

export interface SocialContentCatalogOption {
  id: string;
  name: string;
  price: number;
  description: string;
  visible: boolean;
  imageUrl?: string | undefined;
  videoUrl?: string | undefined;
}

export interface SocialContentWorkspaceResponse {
  accounts: ConnectedSocialAccountSummary[];
  items: SocialContentItem[];
  catalogProducts: SocialContentCatalogOption[];
  storefrontSlug: string;
  businessName: string;
  lastSyncedAt?: string | undefined;
  syncNotices?: Partial<Record<SocialPublishPlatform, string>> | undefined;
  permissionIssues?: Partial<Record<SocialPublishPlatform, SocialPermissionIssue>> | undefined;
}

export function buildProductPostCaption(params: {
  product: SocialContentCatalogOption;
  storefrontSlug: string;
  businessName: string;
}): string {
  const buyUrl = buildStorefrontLiveUrl(
    params.storefrontSlug,
    `/products/${encodeURIComponent(params.product.id)}`,
  );
  const lines = [
    `${params.product.name} — ${formatNaira(params.product.price)}`,
    params.product.description.trim()
      ? params.product.description.trim().slice(0, 220)
      : `Fresh stock available from ${params.businessName || "our store"}.`,
    `Order & pay directly here: ${buyUrl}`,
  ];
  return lines.join("\n\n");
}

export function sanitizeSocialMediaUrl(url?: string): string | undefined {
  if (!url) return undefined;
  const trimmed = url.trim();
  if (!trimmed) return undefined;
  return isSafeHttpOrLocalUrl(trimmed) ? trimmed : undefined;
}

export function getSocialItemMediaUrls(
  item: Pick<SocialContentItem, "mediaUrl" | "mediaUrls">,
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const candidate of [...(item.mediaUrls ?? []), ...(item.mediaUrl ? [item.mediaUrl] : [])]) {
    const clean = sanitizeSocialMediaUrl(candidate);
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}
