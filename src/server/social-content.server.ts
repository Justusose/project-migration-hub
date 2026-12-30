import crypto from "node:crypto";
import { z } from "zod";
import {
  buildProductPostCaption,
  SocialContentMediaTypeSchema,
  SocialPublishPlatformSchema,
  TikTokPostOptionsSchema,
  type ConnectedSocialAccountSummary,
  type SocialChannelTargetResult,
  type SocialContentCatalogOption,
  type SocialContentItem,
  type SocialContentStatus,
  type SocialContentWorkspaceResponse,
  type SocialPermissionIssue,
  type SocialPublishPlatform,
  type TenantSocialContentWorkspace,
} from "../lib/social-content";
import { buildStorefrontLiveUrl } from "../lib/storefront-types";
import {
  getStorefrontByUserId,
  getTenantBusinessTikTok,
  getTenantCatalogWorkspace,
  getTenantChannels,
  getTenantSocialContentWorkspace,
  savePublicCatalogMedia,
  updateTenantSocialContentWorkspace,
  upsertTenantChannels,
  type TenantSocialChannels,
} from "./storefront-store.server";
import {
  buildMetaReconnectUrl,
  checkMetaCapabilityAccess,
  classifyMetaGraphError,
} from "../lib/meta-permissions";
import { recordMetaGraphErrorIntoSnapshot } from "./meta-permissions.server";
import { createInstagramAdapter } from "./instagram-adapters.server";
import { extractPageMentionIds } from "../lib/meta-capabilities";
import { isAppFeatureApproved, recordMetaResponseRateHeaders } from "./meta-platform.server";
import {
  fetchTikTokBusinessVideos,
  publishTikTokBusinessPhoto,
  publishTikTokBusinessVideo,
} from "./tiktok.server";

interface SocialContentRouteDeps {
  verifySupabaseUser: (
    request: Request,
  ) => Promise<{ id: string; email?: string | undefined } | null>;
  getUserScopedSupabaseClient: (request: Request) => unknown;
  jsonResponse: (body: unknown, status?: number) => Response;
}

const CreateSocialContentSchema = z.object({
  action: z.enum(["save_draft", "publish"]).default("save_draft"),
  caption: z.string().trim().max(2200).default(""),
  mediaType: SocialContentMediaTypeSchema.default("text"),
  mediaUrl: z.string().trim().max(1500).optional(),
  mediaUrls: z.array(z.string().trim().max(1500)).max(10).optional(),
  targets: z.array(SocialPublishPlatformSchema).min(1).max(3),
  linkedProductId: z.string().trim().max(120).optional(),
  note: z.string().trim().max(600).optional(),
  tiktokOptions: TikTokPostOptionsSchema.optional(),
});

const UpdateSocialContentSchema = z.object({
  caption: z.string().trim().max(2200).optional(),
  mediaType: SocialContentMediaTypeSchema.optional(),
  mediaUrl: z.string().trim().max(1500).optional(),
  mediaUrls: z.array(z.string().trim().max(1500)).max(10).optional(),
  targets: z.array(SocialPublishPlatformSchema).min(1).max(3).optional(),
  linkedProductId: z.string().trim().max(120).nullable().optional(),
  note: z.string().trim().max(600).nullable().optional(),
  publishNow: z.boolean().optional(),
  tiktokOptions: TikTokPostOptionsSchema.optional(),
});

const SocialMediaUploadSchema = z.object({
  kind: z.enum(["image", "video"]).default("image"),
  mimeType: z.string().trim().min(3).max(80),
  base64Data: z.string().min(8).max(26_000_000),
  label: z.string().trim().max(100).optional(),
});

const ALLOWED_SOCIAL_IMAGE_MIMES = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
  "image/gif",
]);
const ALLOWED_SOCIAL_VIDEO_MIMES = new Set(["video/mp4", "video/webm", "video/quicktime"]);
const MAX_SOCIAL_IMAGE_BYTES = 6 * 1024 * 1024;
const MAX_SOCIAL_VIDEO_BYTES = 18 * 1024 * 1024;

function normalizeSocialMime(raw: string): string {
  const clean = raw.split(";")[0]?.trim().toLowerCase() ?? "";
  return clean === "image/jpg" ? "image/jpeg" : clean;
}

function isPrivateOrLocalHostname(rawHost: string): boolean {
  const host = rawHost.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host === "::1" ||
    host.startsWith("fe80:") ||
    host.startsWith("fc") ||
    host.startsWith("fd")
  ) {
    return true;
  }
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4Match) {
    const a = Number(ipv4Match[1]);
    const b = Number(ipv4Match[2]);
    if (a === 127 || a === 10 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a >= 224) return true;
  }
  return false;
}

export function resolveSafeExternalMediaUrl(
  rawUrl: string | undefined,
  requestUrl: string,
  options?: { allowLocalRelative?: boolean },
): { ok: true; url?: string } | { ok: false; error: string } {
  const trimmed = (rawUrl ?? "").trim();
  if (!trimmed) return { ok: true };

  if (trimmed.startsWith("/")) {
    if (trimmed.startsWith("//")) {
      return { ok: false, error: "Invalid media URL." };
    }
    if (options?.allowLocalRelative && trimmed.startsWith("/api/catalog/media/")) {
      return { ok: true, url: trimmed };
    }
    const configuredAppUrl = process.env["APP_URL"]?.trim();
    let reqOrigin = "";
    let envOrigin = "";
    try {
      reqOrigin = new URL(requestUrl).origin;
    } catch {
      reqOrigin = "";
    }
    try {
      envOrigin = configuredAppUrl ? new URL(configuredAppUrl).origin : "";
    } catch {
      envOrigin = "";
    }
    let baseOrigin = "";
    try {
      const reqLocal = !reqOrigin || isPrivateOrLocalHostname(new URL(reqOrigin).hostname);
      const envLocal = !envOrigin || isPrivateOrLocalHostname(new URL(envOrigin).hostname);
      baseOrigin = !reqLocal ? reqOrigin : !envLocal ? envOrigin : envOrigin || reqOrigin;
    } catch {
      baseOrigin = envOrigin || reqOrigin;
    }
    try {
      const resolved = new URL(trimmed, baseOrigin || "https://selliboo.com.ng");
      if (resolved.protocol !== "https:" && resolved.protocol !== "http:") {
        return { ok: false, error: "Media URL must use HTTPS or HTTP." };
      }
      if (isPrivateOrLocalHostname(resolved.hostname)) {
        return {
          ok: false,
          error:
            "Uploaded media cannot be fetched from localhost when publishing live. Save as Draft or publish from your live app domain.",
        };
      }
      return { ok: true, url: resolved.toString() };
    } catch {
      return { ok: false, error: "Invalid media URL." };
    }
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return { ok: false, error: "Media URL must start with https:// or http://." };
    }
    if (parsed.username || parsed.password) {
      return { ok: false, error: "Media URL cannot include embedded credentials." };
    }
    if (isPrivateOrLocalHostname(parsed.hostname)) {
      return {
        ok: false,
        error: "Private, loopback, and internal network media URLs are blocked.",
      };
    }
    return { ok: true, url: parsed.toString() };
  } catch {
    return { ok: false, error: "Provide a valid public HTTPS media URL." };
  }
}

export function resolveSafeExternalMediaUrls(params: {
  mediaUrl?: string | undefined;
  mediaUrls?: string[] | undefined;
  requestUrl: string;
  allowLocalRelative?: boolean | undefined;
}): { ok: true; urls: string[] } | { ok: false; error: string } {
  const candidates =
    params.mediaUrls !== undefined ? params.mediaUrls : params.mediaUrl ? [params.mediaUrl] : [];
  const urls: string[] = [];
  const seen = new Set<string>();
  for (const raw of candidates) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const checked = resolveSafeExternalMediaUrl(trimmed, params.requestUrl, {
      ...(params.allowLocalRelative ? { allowLocalRelative: true } : {}),
    });
    if (!checked.ok) return checked;
    if (checked.url && !seen.has(checked.url)) {
      seen.add(checked.url);
      urls.push(checked.url);
    }
  }
  return { ok: true, urls: urls.slice(0, 10) };
}

export function buildConnectedSocialAccounts(
  channels: TenantSocialChannels | null | undefined,
): ConnectedSocialAccountSummary[] {
  const fb = channels?.facebook;
  const ig = channels?.instagram;
  const tt = getTenantBusinessTikTok(channels);

  const fbBaseLive = Boolean(fb?.connected && fb.pageId?.trim() && fb.accessToken?.trim());
  const fbPubGate = fbBaseLive
    ? checkMetaCapabilityAccess({
        snapshot: fb?.capabilitiesSnapshot,
        channel: "facebook",
        capability: "fb_publishing",
      })
    : null;
  const fbReadGate = fbBaseLive
    ? checkMetaCapabilityAccess({
        snapshot: fb?.capabilitiesSnapshot,
        channel: "facebook",
        capability: "fb_connect",
      })
    : null;
  const fbCanPublish = fbBaseLive && (fbPubGate?.allowed ?? true);
  const fbCanSync = fbBaseLive && (fbReadGate?.allowed ?? true);

  const igBaseLive = Boolean(ig?.connected && ig.accountId?.trim() && ig.accessToken?.trim());
  const igDirect = ig?.authProvider === "instagram_login";
  const igPubGate = igBaseLive
    ? checkMetaCapabilityAccess({
        snapshot: ig?.capabilitiesSnapshot,
        channel: "instagram",
        capability: igDirect ? "ig_direct_publishing" : "ig_fb_publishing",
      })
    : null;
  const igReadGate = igBaseLive
    ? checkMetaCapabilityAccess({
        snapshot: ig?.capabilitiesSnapshot,
        channel: "instagram",
        capability: igDirect ? "ig_direct_connect" : "ig_fb_connect",
      })
    : null;
  const igCanPublish = igBaseLive && (igPubGate?.allowed ?? true);
  const igCanSync = igBaseLive && (igReadGate?.allowed ?? true);

  const ttLive = Boolean(tt?.connected && tt.openId?.trim() && tt.accessToken?.trim());

  return [
    {
      platform: "facebook",
      label: "Facebook Page",
      connected: Boolean(fb?.connected),
      canPublishLive: fbCanPublish,
      canSyncPosts: fbCanSync,
      canEditLive: fbCanPublish,
      canDeleteLive: fbCanPublish,
      accountName: fb?.connected ? fb.pageName || fb.pageId || "Facebook Page" : "Not connected",
      accountId: fb?.pageId ?? "",
      modeLabel: fbCanPublish
        ? "Graph API ready"
        : fbBaseLive && fbPubGate && !fbPubGate.allowed
          ? fbPubGate.details.code === "meta_token_revoked" ||
            fbPubGate.details.code === "meta_token_expired"
            ? "Reconnect required"
            : "Publishing permission missing"
          : fb?.connected
            ? "Page linked (connect Meta for live posting)"
            : "Disconnected",
      statusNote: fbCanPublish
        ? "Supports publishing text, images, and videos, editing post captions, and deleting posts."
        : fbBaseLive && fbPubGate && !fbPubGate.allowed
          ? fbPubGate.details.error
          : fb?.connected
            ? "Connect Meta in Settings → Channels to publish, edit, and sync live Facebook Page posts."
            : "Connect your Facebook Page in Settings → Channels to publish and manage Page posts.",
      ...(fb?.capabilitiesSnapshot?.tokenStatus
        ? { tokenStatus: fb.capabilitiesSnapshot.tokenStatus }
        : {}),
      ...(fbPubGate && !fbPubGate.allowed
        ? {
            missingPermissions: fbPubGate.details.missingPermissions,
            ...(fbPubGate.details.missingTasks?.length
              ? { missingTasks: fbPubGate.details.missingTasks }
              : {}),
            reconnectUrl: fbPubGate.details.reconnectUrl,
          }
        : {}),
    },
    {
      platform: "instagram",
      label: "Instagram Business",
      connected: Boolean(ig?.connected),
      canPublishLive: igCanPublish,
      canSyncPosts: igCanSync,
      canEditLive: false,
      canDeleteLive: false,
      accountName: ig?.connected
        ? ig.handle
          ? `@${ig.handle.replace(/^@/, "")}`
          : ig.accountId || "Instagram Business"
        : "Not connected",
      accountId: ig?.accountId ?? "",
      modeLabel: igCanPublish
        ? igDirect
          ? "Direct IG Login ready"
          : "Facebook Login ready"
        : igBaseLive && igPubGate && !igPubGate.allowed
          ? igPubGate.details.code === "meta_token_revoked" ||
            igPubGate.details.code === "meta_token_expired"
            ? "Reconnect required"
            : "Publishing permission missing"
          : ig?.connected
            ? "Handle linked (connect Meta for live posting)"
            : "Disconnected",
      statusNote: igCanPublish
        ? "Publishes photo & Reel posts and syncs your feed. Instagram API restricts post-publish caption edits or remote deletion."
        : igBaseLive && igPubGate && !igPubGate.allowed
          ? igPubGate.details.error
          : ig?.connected
            ? "Connect Meta in Settings → Channels with an Instagram Business account to publish and sync."
            : "Connect your Instagram Business account via Meta or Direct Instagram Login in Settings → Channels.",
      requiresMediaNote:
        "Requires a public image or video URL (Instagram does not allow text-only posts).",
      ...(ig?.capabilitiesSnapshot?.tokenStatus
        ? { tokenStatus: ig.capabilitiesSnapshot.tokenStatus }
        : {}),
      ...(igPubGate && !igPubGate.allowed
        ? {
            missingPermissions: igPubGate.details.missingPermissions,
            reconnectUrl: igPubGate.details.reconnectUrl,
          }
        : {}),
    },
    {
      platform: "tiktok",
      label: "TikTok (Business Account)",
      connected: Boolean(tt?.connected),
      canPublishLive: ttLive,
      canSyncPosts: ttLive,
      canEditLive: false,
      canDeleteLive: false,
      accountName: tt?.connected
        ? tt.username
          ? `@${tt.username.replace(/^@/, "")}`
          : tt.displayName || "TikTok Business"
        : "Not connected",
      accountId: tt?.openId ?? "",
      modeLabel: ttLive
        ? "Business API v1.3 ready"
        : tt?.connected
          ? "Handle linked (connect Business OAuth)"
          : "Disconnected",
      statusNote: ttLive
        ? "Publishes videos & photo carousels and syncs live videos. TikTok blocks editing or deleting published videos via third-party APIs."
        : "Requires a free TikTok Business Account connected in Settings → Channels.",
      requiresMediaNote:
        "Requires a public video or image URL (TikTok does not allow text-only posts).",
    },
  ];
}

function buildCatalogOptions(
  catalog: Awaited<ReturnType<typeof getTenantCatalogWorkspace>>,
  storefront: Awaited<ReturnType<typeof getStorefrontByUserId>>,
): SocialContentCatalogOption[] {
  const fromCatalog = Object.values(catalog.products).map((p) => ({
    id: p.id,
    name: p.name,
    price: p.price,
    description: p.description,
    visible: p.available,
    ...(p.photos[0]?.url ? { imageUrl: p.photos[0].url } : {}),
    ...(p.videos[0]?.url ? { videoUrl: p.videos[0].url } : {}),
  }));
  if (fromCatalog.length > 0) return fromCatalog;

  return (storefront?.products ?? []).map((p) => ({
    id: p.id,
    name: p.name,
    price: p.price,
    description: p.description,
    visible: p.visible,
    ...(p.imageUrl ? { imageUrl: p.imageUrl } : {}),
  }));
}

function deriveAggregateStatus(
  targets: SocialPublishPlatform[],
  results: Record<string, SocialChannelTargetResult>,
): SocialContentStatus {
  const targetResults = targets.map((t) => results[t]).filter(Boolean);
  if (targetResults.length === 0) return "draft";
  const publishedCount = targetResults.filter((r) => r?.status === "published").length;
  const failedCount = targetResults.filter((r) => r?.status === "failed").length;
  if (publishedCount === targets.length) return "published";
  if (publishedCount > 0 && failedCount > 0) return "partial";
  if (publishedCount > 0) return "published";
  if (failedCount > 0) return "failed";
  return "draft";
}

const META_FORBIDDEN_CODES = new Set([
  "meta_permission_declined",
  "meta_permission_missing",
  "meta_token_revoked",
  "meta_token_expired",
  "meta_task_missing",
]);

async function publishToFacebookPage(params: {
  userId?: string;
  channels: TenantSocialChannels | null | undefined;
  caption: string;
  mediaType: "text" | "image" | "video";
  resolvedMediaUrl?: string;
  resolvedMediaUrls?: string[];
  linkUrl?: string;
}): Promise<SocialChannelTargetResult> {
  const fb = params.channels?.facebook;
  const nowIso = new Date().toISOString();
  if (!fb?.connected || !fb.pageId?.trim() || !fb.accessToken?.trim()) {
    return {
      platform: "facebook",
      status: "failed",
      error: "Facebook Page is not connected with Meta OAuth / Page access token in Settings.",
    };
  }

  const fbGate = checkMetaCapabilityAccess({
    snapshot: fb.capabilitiesSnapshot,
    channel: "facebook",
    capability: "fb_publishing",
  });
  if (!fbGate.allowed) {
    return {
      platform: "facebook",
      status: "failed",
      error: fbGate.details.error,
      code: fbGate.details.code,
      missingPermissions: fbGate.details.missingPermissions,
      reconnectUrl: fbGate.details.reconnectUrl,
      remedialAction: fbGate.details.remedialAction,
    };
  }

  const pageId = fb.pageId.trim();
  const token = fb.accessToken.trim();
  const mentionIds = extractPageMentionIds(params.caption);
  if (mentionIds.length > 0 && !isAppFeatureApproved("pageMentions")) {
    return {
      platform: "facebook",
      status: "failed",
      error:
        "Verified @[PAGE_ID] Page Mentions require Meta Page Mentions feature approval. Remove @[PAGE_ID] tags or enable Page Mentions approval.",
    };
  }
  const mediaList =
    params.resolvedMediaUrls && params.resolvedMediaUrls.length > 0
      ? params.resolvedMediaUrls
      : params.resolvedMediaUrl
        ? [params.resolvedMediaUrl]
        : [];

  try {
    let endpoint = `https://graph.facebook.com/v21.0/${encodeURIComponent(pageId)}/feed`;
    let payload: Record<string, unknown> = {
      message: params.caption,
      ...(params.linkUrl ? { link: params.linkUrl } : {}),
    };

    if (params.mediaType === "image") {
      if (mediaList.length === 0) {
        return {
          platform: "facebook",
          status: "failed",
          error: "Upload an image to publish a Facebook photo post.",
        };
      }
      // Single-photo posts with @[PAGE_ID] mentions must publish via /{pageId}/feed
      // with attached_media so Meta parses mention tokens into message_tags.
      if (mediaList.length === 1 && mentionIds.length === 0) {
        endpoint = `https://graph.facebook.com/v21.0/${encodeURIComponent(pageId)}/photos`;
        payload = {
          url: mediaList[0],
          caption: params.caption,
          published: true,
        };
      } else {
        const attachedMedia: Array<{ media_fbid: string }> = [];
        for (const photoUrl of mediaList) {
          const uploadRes = await fetch(
            `https://graph.facebook.com/v21.0/${encodeURIComponent(pageId)}/photos`,
            {
              method: "POST",
              headers: {
                Authorization: `Bearer ${token}`,
                "content-type": "application/json",
              },
              body: JSON.stringify({ url: photoUrl, published: false }),
            },
          );
          const uploadJson = (await uploadRes.json()) as {
            id?: string;
            error?: { message?: string };
          };
          if (!uploadRes.ok || !uploadJson.id) {
            return {
              platform: "facebook",
              status: "failed",
              error:
                uploadJson.error?.message ||
                "Facebook Graph API rejected one of the uploaded photos.",
            };
          }
          attachedMedia.push({ media_fbid: uploadJson.id });
        }
        endpoint = `https://graph.facebook.com/v21.0/${encodeURIComponent(pageId)}/feed`;
        payload = {
          message: params.caption,
          attached_media: attachedMedia,
        };
      }
    } else if (params.mediaType === "video") {
      if (!mediaList[0]) {
        return {
          platform: "facebook",
          status: "failed",
          error: "Upload an MP4 video to publish a Facebook video.",
        };
      }
      endpoint = `https://graph.facebook.com/v21.0/${encodeURIComponent(pageId)}/videos`;
      payload = {
        file_url: mediaList[0],
        description: params.caption,
      };
    }

    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(payload),
    });
    await recordMetaResponseRateHeaders(res.headers);
    const json = (await res.json()) as {
      id?: string;
      post_id?: string;
      error?: { code?: number; error_subcode?: number; message?: string };
    };
    const remotePostId = json.post_id || json.id;
    if (!res.ok || !remotePostId) {
      const classified = json.error ? classifyMetaGraphError(json.error) : null;
      if (
        json.error &&
        params.userId &&
        (classified?.isPermissionError || classified?.tokenStatus)
      ) {
        await recordMetaGraphErrorIntoSnapshot({
          userId: params.userId,
          channel: "facebook",
          error: json.error,
        });
      }
      const errCode =
        classified?.tokenStatus === "revoked"
          ? "meta_token_revoked"
          : classified?.tokenStatus === "expired"
            ? "meta_token_expired"
            : classified?.isPermissionError
              ? "meta_permission_missing"
              : undefined;
      return {
        platform: "facebook",
        status: "failed",
        error:
          json.error?.message ||
          "Facebook Graph API rejected the post. Confirm pages_manage_posts permission is granted.",
        ...(errCode
          ? {
              code: errCode,
              missingPermissions: classified?.missingPermissions ?? ["pages_manage_posts"],
              reconnectUrl: buildMetaReconnectUrl("facebook", ["fb_publishing"]),
              remedialAction: "Reconnect your Facebook Page with publishing consent in Settings.",
            }
          : {}),
      };
    }

    // Verify whether Meta actually kept the requested Page mentions in message_tags
    let mentionNotice: string | undefined;
    if (mentionIds.length > 0) {
      try {
        const verifyRes = await fetch(
          `https://graph.facebook.com/v21.0/${encodeURIComponent(remotePostId)}?fields=message_tags`,
          { headers: { Authorization: `Bearer ${token}` } },
        );
        if (verifyRes.ok) {
          const verifyJson = (await verifyRes.json()) as {
            message_tags?: Array<{ id?: string; name?: string }>;
          };
          const keptIds = new Set((verifyJson.message_tags ?? []).map((t) => String(t.id || "")));
          const missingIds = mentionIds.filter((id) => !keptIds.has(id));
          if (missingIds.length > 0) {
            console.warn(
              `[social-content] Meta dropped Page mention tag(s) on post ${remotePostId}: missing=${missingIds.join(",")}`,
            );
            mentionNotice =
              "Post published, but Facebook did not attach the clickable Page mention. Confirm the Meta Page Mentioning feature is approved, you are not mentioning your own Page, and the target Page allows tagging.";
          }
        }
      } catch {
        // Non-fatal diagnostic check
      }
    }

    return {
      platform: "facebook",
      status: "published",
      remotePostId,
      permalink: `https://www.facebook.com/${encodeURIComponent(remotePostId)}`,
      publishedAt: nowIso,
      ...(mentionNotice ? { error: mentionNotice } : {}),
    };
  } catch {
    return {
      platform: "facebook",
      status: "failed",
      error: "Could not reach Facebook Graph API to publish post.",
    };
  }
}

async function publishToInstagramBusiness(params: {
  userId?: string;
  channels: TenantSocialChannels | null | undefined;
  caption: string;
  mediaType: "text" | "image" | "video";
  resolvedMediaUrl?: string;
  resolvedMediaUrls?: string[];
}): Promise<SocialChannelTargetResult> {
  const ig = params.channels?.instagram;
  const nowIso = new Date().toISOString();
  if (!ig?.connected || !ig.accountId?.trim() || !ig.accessToken?.trim()) {
    return {
      platform: "instagram",
      status: "failed",
      error: "Instagram Business is not connected with Meta OAuth / access token in Settings.",
    };
  }

  const mediaList =
    params.resolvedMediaUrls && params.resolvedMediaUrls.length > 0
      ? params.resolvedMediaUrls
      : params.resolvedMediaUrl
        ? [params.resolvedMediaUrl]
        : [];

  if (params.mediaType === "text" || mediaList.length === 0) {
    return {
      platform: "instagram",
      status: "failed",
      error: "Instagram requires an image or video to publish (text-only posts are not supported).",
    };
  }

  const adapter = createInstagramAdapter(ig);
  const res = await adapter.publishMedia({
    caption: params.caption,
    mediaType: params.mediaType,
    mediaUrls: mediaList,
  });

  if (!res.ok || !res.remotePostId) {
    if (res.graphError && params.userId) {
      await recordMetaGraphErrorIntoSnapshot({
        userId: params.userId,
        channel: "instagram",
        error: res.graphError,
      });
    }
    return {
      platform: "instagram",
      status: "failed",
      error: res.error || "Instagram Graph API rejected this post.",
      ...(res.code ? { code: res.code } : {}),
      ...(res.missingPermissions?.length ? { missingPermissions: res.missingPermissions } : {}),
      ...(res.reconnectUrl ? { reconnectUrl: res.reconnectUrl } : {}),
      ...(res.remedialAction ? { remedialAction: res.remedialAction } : {}),
    };
  }

  return {
    platform: "instagram",
    status: "published",
    remotePostId: res.remotePostId,
    publishedAt: res.publishedAt || nowIso,
  };
}

async function publishToTikTokBusiness(params: {
  userId: string;
  channels: TenantSocialChannels | null | undefined;
  caption: string;
  mediaType: "text" | "image" | "video";
  resolvedMediaUrl?: string;
  resolvedMediaUrls?: string[];
  tiktokOptions?: {
    disableComment?: boolean;
    disableDuet?: boolean;
    disableStitch?: boolean;
  };
}): Promise<SocialChannelTargetResult> {
  const tt = getTenantBusinessTikTok(params.channels);
  const nowIso = new Date().toISOString();
  if (!tt?.connected || !tt.accessToken?.trim()) {
    return {
      platform: "tiktok",
      status: "failed",
      error: "TikTok Business Account is not connected via Business OAuth in Settings.",
    };
  }

  const mediaList =
    params.resolvedMediaUrls && params.resolvedMediaUrls.length > 0
      ? params.resolvedMediaUrls
      : params.resolvedMediaUrl
        ? [params.resolvedMediaUrl]
        : [];

  if (params.mediaType === "text" || mediaList.length === 0) {
    return {
      platform: "tiktok",
      status: "failed",
      error: "TikTok Business requires a video or image to publish.",
    };
  }

  const res =
    params.mediaType === "video"
      ? await publishTikTokBusinessVideo({
          channel: tt,
          videoUrl: mediaList[0]!,
          caption: params.caption,
          disableComment: params.tiktokOptions?.disableComment,
          disableDuet: params.tiktokOptions?.disableDuet,
          disableStitch: params.tiktokOptions?.disableStitch,
        })
      : await publishTikTokBusinessPhoto({
          channel: tt,
          photoUrls: mediaList,
          caption: params.caption,
          disableComment: params.tiktokOptions?.disableComment,
        });

  if (res.updatedChannel) {
    await upsertTenantChannels(params.userId, (cur) => ({
      ...cur,
      tiktokBusiness: res.updatedChannel,
      tiktok: res.updatedChannel,
    }));
  }

  if (!res.ok || !res.itemId) {
    return {
      platform: "tiktok",
      status: "failed",
      error: res.reason || "TikTok Business API could not publish this post.",
    };
  }

  return {
    platform: "tiktok",
    status: "published",
    remotePostId: res.itemId,
    publishedAt: nowIso,
  };
}

type FacebookGraphPost = {
  id?: string;
  message?: string;
  story?: string;
  created_time?: string;
  permalink_url?: string;
  full_picture?: string;
  from?: { id?: string };
  attachments?: {
    data?: Array<{
      media_type?: string;
      url?: string;
      media?: { image?: { src?: string } };
    }>;
  };
};

async function fetchFacebookPageRecentPosts(
  pageId: string,
  accessToken: string,
): Promise<{ posts: FacebookGraphPost[]; error?: string }> {
  const cleanPageId = encodeURIComponent(pageId.trim());
  const headers = { Authorization: `Bearer ${accessToken.trim()}` };
  const richFields =
    "id,message,created_time,permalink_url,full_picture,attachments{media_type,url,media{image{src}}}";
  const minimalFields = "id,message,created_time,permalink_url";

  const tryEdge = async (
    edge: "posts" | "published_posts" | "feed",
    fields: string,
  ): Promise<{ ok: boolean; posts: FacebookGraphPost[]; error?: string }> => {
    const url = new URL(`https://graph.facebook.com/v21.0/${cleanPageId}/${edge}`);
    url.searchParams.set("fields", fields);
    url.searchParams.set("limit", "20");
    const res = await fetch(url.toString(), { headers });
    const json = (await res.json()) as {
      data?: FacebookGraphPost[];
      error?: { message?: string };
    };
    if (res.ok && Array.isArray(json.data)) {
      const items =
        edge === "feed"
          ? json.data.filter((p) => !p.from?.id || p.from.id === pageId.trim())
          : json.data;
      return { ok: true, posts: items };
    }
    return {
      ok: false,
      posts: [],
      ...(json.error?.message ? { error: json.error.message } : {}),
    };
  };

  let lastError: string | undefined;
  for (const edge of ["posts", "published_posts", "feed"] as const) {
    const rich = await tryEdge(edge, richFields);
    if (rich.ok && rich.posts.length > 0) {
      return { posts: rich.posts };
    }
    if (rich.error) lastError = rich.error;

    if (!rich.ok) {
      const minimal = await tryEdge(edge, minimalFields);
      if (minimal.ok && minimal.posts.length > 0) {
        return { posts: minimal.posts };
      }
      if (minimal.error) lastError = minimal.error;
    }
  }

  return lastError ? { posts: [], error: lastError } : { posts: [] };
}

async function syncLiveSocialPosts(
  userId: string,
  channels: TenantSocialChannels | null | undefined,
): Promise<{
  syncedPosts: SocialContentItem[];
  notices: Partial<Record<SocialPublishPlatform, string>>;
  permissionIssues: Partial<Record<SocialPublishPlatform, SocialPermissionIssue>>;
}> {
  const syncedPosts: SocialContentItem[] = [];
  const notices: Partial<Record<SocialPublishPlatform, string>> = {};
  const permissionIssues: Partial<Record<SocialPublishPlatform, SocialPermissionIssue>> = {};
  const nowIso = new Date().toISOString();

  // 1. Facebook Page posts (gated by fb_connect snapshot + progressive field/edge fallbacks)
  const fb = channels?.facebook;
  if (fb?.connected && fb.pageId?.trim() && fb.accessToken?.trim()) {
    const fbReadGate = checkMetaCapabilityAccess({
      snapshot: fb.capabilitiesSnapshot,
      channel: "facebook",
      capability: "fb_connect",
    });
    if (!fbReadGate.allowed) {
      notices.facebook = fbReadGate.details.error;
      permissionIssues.facebook = {
        error: fbReadGate.details.error,
        code: fbReadGate.details.code,
        capability: fbReadGate.details.capability,
        missingPermissions: fbReadGate.details.missingPermissions,
        reconnectUrl: fbReadGate.details.reconnectUrl,
        remedialAction: fbReadGate.details.remedialAction,
      };
    } else {
      try {
        const fbResult = await fetchFacebookPageRecentPosts(fb.pageId, fb.accessToken);
        if (fbResult.posts.length > 0) {
          for (const p of fbResult.posts) {
            if (!p.id) continue;
            const firstAttachment = p.attachments?.data?.[0];
            const attachType = firstAttachment?.media_type?.toLowerCase() ?? "";
            const previewImage = p.full_picture || firstAttachment?.media?.image?.src || "";
            const mediaType: "text" | "image" | "video" =
              attachType === "video" || attachType === "video_inline"
                ? "video"
                : previewImage || attachType === "photo"
                  ? "image"
                  : "text";
            const created = p.created_time ? new Date(p.created_time).toISOString() : nowIso;
            const captionText = (p.message ?? p.story ?? "").trim() || "(Facebook Page post)";
            syncedPosts.push({
              id: `fb:${p.id}`,
              userId,
              source: "synced",
              caption: captionText,
              mediaType,
              ...(previewImage ? { mediaUrl: previewImage } : {}),
              targets: ["facebook"],
              status: "published",
              channelResults: {
                facebook: {
                  platform: "facebook",
                  status: "published",
                  remotePostId: p.id,
                  ...(p.permalink_url ? { permalink: p.permalink_url } : {}),
                  publishedAt: created,
                },
              },
              createdAt: created,
              updatedAt: created,
              publishedAt: created,
            });
          }
        } else if (fbResult.error) {
          notices.facebook = fbResult.error;
        }
      } catch {
        notices.facebook = "Could not reach Facebook Graph API to sync Page posts.";
      }
    }
  }

  // 2. Instagram Business media (routed strictly via provider-specific adapter)
  const ig = channels?.instagram;
  if (ig?.connected && ig.accountId?.trim() && ig.accessToken?.trim()) {
    const adapter = createInstagramAdapter(ig);
    const igList = await adapter.listMedia({ limit: 12 });
    if (igList.ok) {
      for (const m of igList.posts) {
        const created = m.timestamp ? new Date(m.timestamp).toISOString() : nowIso;
        syncedPosts.push({
          id: `ig:${m.id}`,
          userId,
          source: "synced",
          caption: m.caption || "(Instagram post)",
          mediaType: m.mediaType,
          ...(m.mediaUrl ? { mediaUrl: m.mediaUrl } : {}),
          targets: ["instagram"],
          status: "published",
          channelResults: {
            instagram: {
              platform: "instagram",
              status: "published",
              remotePostId: m.id,
              ...(m.permalink ? { permalink: m.permalink } : {}),
              publishedAt: created,
            },
          },
          ...(typeof m.likes === "number" || typeof m.commentsCount === "number"
            ? {
                metrics: {
                  ...(typeof m.likes === "number" ? { likes: m.likes } : {}),
                  ...(typeof m.commentsCount === "number" ? { comments: m.commentsCount } : {}),
                },
              }
            : {}),
          createdAt: created,
          updatedAt: created,
          publishedAt: created,
        });
      }
    } else {
      if (igList.graphError) {
        await recordMetaGraphErrorIntoSnapshot({
          userId,
          channel: "instagram",
          error: igList.graphError,
        });
      }
      if (igList.error) {
        notices.instagram = igList.error;
      }
      if (igList.code && META_FORBIDDEN_CODES.has(igList.code)) {
        const cap = ig.authProvider === "instagram_login" ? "ig_direct_connect" : "ig_fb_connect";
        permissionIssues.instagram = {
          error: igList.error || "Instagram authorization needs attention.",
          code: igList.code,
          capability: cap,
          missingPermissions: [
            ig.authProvider === "instagram_login" ? "instagram_business_basic" : "instagram_basic",
          ],
          reconnectUrl: buildMetaReconnectUrl("instagram", [cap]),
          remedialAction: igList.remedialAction || "Reconnect Instagram in Settings → Channels.",
        };
      }
    }
  }

  // 3. TikTok Business videos
  const tt = getTenantBusinessTikTok(channels);
  if (tt?.connected && tt.accessToken?.trim()) {
    const ttRes = await fetchTikTokBusinessVideos(tt, { maxCount: 15 });
    if (ttRes.updatedChannel) {
      await upsertTenantChannels(userId, (cur) => ({
        ...cur,
        tiktokBusiness: ttRes.updatedChannel,
        tiktok: ttRes.updatedChannel,
      }));
    }
    if (ttRes.ok) {
      for (const v of ttRes.videos) {
        const created = v.createdAt || nowIso;
        syncedPosts.push({
          id: `tt:${v.itemId}`,
          userId,
          source: "synced",
          caption: v.caption || "(TikTok video)",
          mediaType: "video",
          ...(v.mediaUrl ? { mediaUrl: v.mediaUrl } : {}),
          targets: ["tiktok"],
          status: "published",
          channelResults: {
            tiktok: {
              platform: "tiktok",
              status: "published",
              remotePostId: v.itemId,
              ...(v.shareUrl ? { permalink: v.shareUrl } : {}),
              publishedAt: created,
            },
          },
          metrics: {
            ...(typeof v.views === "number" ? { views: v.views } : {}),
            ...(typeof v.likes === "number" ? { likes: v.likes } : {}),
            ...(typeof v.comments === "number" ? { comments: v.comments } : {}),
            ...(typeof v.shares === "number" ? { shares: v.shares } : {}),
          },
          createdAt: created,
          updatedAt: created,
          publishedAt: created,
        });
      }
    } else if (ttRes.reason) {
      notices.tiktok = ttRes.reason;
    }
  }

  syncedPosts.sort((a, b) =>
    (b.publishedAt || b.createdAt).localeCompare(a.publishedAt || a.createdAt),
  );
  return { syncedPosts, notices, permissionIssues };
}

function mergeWorkspaceItems(ws: TenantSocialContentWorkspace): SocialContentItem[] {
  const remoteIds = new Set<string>();
  for (const post of ws.posts) {
    for (const r of Object.values(post.channelResults ?? {})) {
      if (r?.remotePostId) {
        remoteIds.add(`${r.platform}:${r.remotePostId}`);
      }
    }
  }
  const merged = [...ws.posts];
  for (const s of ws.syncedPosts) {
    const r = Object.values(s.channelResults ?? {})[0];
    if (r?.remotePostId && remoteIds.has(`${r.platform}:${r.remotePostId}`)) {
      continue;
    }
    merged.push(s);
  }
  return merged.sort((a, b) =>
    (b.publishedAt || b.updatedAt).localeCompare(a.publishedAt || a.updatedAt),
  );
}

export async function publishAcrossTargets(params: {
  userId: string;
  channels: TenantSocialChannels | null | undefined;
  targets: SocialPublishPlatform[];
  caption: string;
  mediaType: "text" | "image" | "video";
  resolvedMediaUrl?: string;
  resolvedMediaUrls?: string[];
  linkUrl?: string;
  tiktokOptions?: {
    disableComment?: boolean;
    disableDuet?: boolean;
    disableStitch?: boolean;
  };
}): Promise<Record<string, SocialChannelTargetResult>> {
  const results: Record<string, SocialChannelTargetResult> = {};
  for (const target of params.targets) {
    if (target === "facebook") {
      results["facebook"] = await publishToFacebookPage({
        userId: params.userId,
        channels: params.channels,
        caption: params.caption,
        mediaType: params.mediaType,
        ...(params.resolvedMediaUrl ? { resolvedMediaUrl: params.resolvedMediaUrl } : {}),
        ...(params.resolvedMediaUrls ? { resolvedMediaUrls: params.resolvedMediaUrls } : {}),
        ...(params.linkUrl ? { linkUrl: params.linkUrl } : {}),
      });
    } else if (target === "instagram") {
      results["instagram"] = await publishToInstagramBusiness({
        userId: params.userId,
        channels: params.channels,
        caption: params.caption,
        mediaType: params.mediaType,
        ...(params.resolvedMediaUrl ? { resolvedMediaUrl: params.resolvedMediaUrl } : {}),
        ...(params.resolvedMediaUrls ? { resolvedMediaUrls: params.resolvedMediaUrls } : {}),
      });
    } else if (target === "tiktok") {
      results["tiktok"] = await publishToTikTokBusiness({
        userId: params.userId,
        channels: params.channels,
        caption: params.caption,
        mediaType: params.mediaType,
        ...(params.resolvedMediaUrl ? { resolvedMediaUrl: params.resolvedMediaUrl } : {}),
        ...(params.resolvedMediaUrls ? { resolvedMediaUrls: params.resolvedMediaUrls } : {}),
        ...(params.tiktokOptions ? { tiktokOptions: params.tiktokOptions } : {}),
      });
    }
  }
  return results;
}

export async function handleSocialContentRoute(
  request: Request,
  deps: SocialContentRouteDeps,
): Promise<Response | null> {
  const url = new URL(request.url);
  const { pathname } = url;
  if (!pathname.startsWith("/api/social-content")) return null;

  const user = await deps.verifySupabaseUser(request);
  if (!user) return deps.jsonResponse({ error: "Authentication required." }, 401);

  const method = request.method.toUpperCase();

  // GET /api/social-content (?sync=1)
  if (pathname === "/api/social-content" && method === "GET") {
    const sync = url.searchParams.get("sync") === "1";
    const [channels, catalog, storefront, existingWs] = await Promise.all([
      getTenantChannels(user.id),
      getTenantCatalogWorkspace(user.id),
      getStorefrontByUserId(user.id),
      getTenantSocialContentWorkspace(user.id),
    ]);

    let workspace = existingWs;
    let syncNotices: Partial<Record<SocialPublishPlatform, string>> | undefined;
    let permissionIssues: Partial<Record<SocialPublishPlatform, SocialPermissionIssue>> | undefined;

    if (sync) {
      const synced = await syncLiveSocialPosts(user.id, channels);
      if (Object.keys(synced.notices).length > 0) {
        syncNotices = synced.notices;
      }
      if (Object.keys(synced.permissionIssues).length > 0) {
        permissionIssues = synced.permissionIssues;
      }
      const syncTime = new Date().toISOString();
      // Preserve edits/notes on previously synced items when refreshing metrics/feed
      const prevSyncedById = new Map(existingWs.syncedPosts.map((s) => [s.id, s]));
      const mergedSynced = synced.syncedPosts.map((item) => {
        const prev = prevSyncedById.get(item.id);
        return prev
          ? {
              ...item,
              ...(prev.note ? { note: prev.note } : {}),
              ...(prev.linkedProductId ? { linkedProductId: prev.linkedProductId } : {}),
              ...(prev.linkedProductName ? { linkedProductName: prev.linkedProductName } : {}),
              ...(prev.linkedProductPrice !== undefined
                ? { linkedProductPrice: prev.linkedProductPrice }
                : {}),
            }
          : item;
      });
      workspace = await updateTenantSocialContentWorkspace(user.id, (cur) => ({
        ...cur,
        syncedPosts: mergedSynced,
        lastSyncedAt: syncTime,
        updatedAt: syncTime,
      }));
    }

    const payload: SocialContentWorkspaceResponse = {
      accounts: buildConnectedSocialAccounts(channels),
      items: mergeWorkspaceItems(workspace),
      catalogProducts: buildCatalogOptions(catalog, storefront),
      storefrontSlug: storefront?.slug || `shop-${user.id.slice(0, 6)}`,
      businessName: storefront?.businessName || "Your Shop",
      ...(workspace.lastSyncedAt ? { lastSyncedAt: workspace.lastSyncedAt } : {}),
      ...(syncNotices ? { syncNotices } : {}),
      ...(permissionIssues ? { permissionIssues } : {}),
    };
    return deps.jsonResponse(payload);
  }

  // POST /api/social-content/media (Direct file upload for posts)
  if (pathname === "/api/social-content/media" && method === "POST") {
    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return deps.jsonResponse({ error: "Invalid JSON payload." }, 400);
    }

    const parsed = SocialMediaUploadSchema.safeParse(rawBody);
    if (!parsed.success) {
      return deps.jsonResponse({ error: "Invalid media upload payload." }, 400);
    }

    const mime = normalizeSocialMime(parsed.data.mimeType);
    const isImage = parsed.data.kind === "image";
    const allowed = isImage ? ALLOWED_SOCIAL_IMAGE_MIMES : ALLOWED_SOCIAL_VIDEO_MIMES;
    if (!allowed.has(mime)) {
      return deps.jsonResponse(
        {
          error: isImage
            ? `Unsupported photo format (${mime}). Upload a JPG, PNG, WebP, or GIF image.`
            : `Unsupported video format (${mime}). Upload an MP4, WebM, or MOV video.`,
        },
        400,
      );
    }

    const base64Clean = parsed.data.base64Data.replace(/^data:.*?;base64,/i, "");
    const bytes = Buffer.from(base64Clean, "base64");
    const maxBytes = isImage ? MAX_SOCIAL_IMAGE_BYTES : MAX_SOCIAL_VIDEO_BYTES;
    if (bytes.byteLength <= 0 || bytes.byteLength > maxBytes) {
      return deps.jsonResponse(
        {
          error: isImage ? "Image must be under 6 MB." : "Video must be under 18 MB.",
        },
        400,
      );
    }

    const mediaId = `scm_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    await savePublicCatalogMedia({
      userId: user.id,
      mediaId,
      kind: parsed.data.kind,
      mimeType: mime,
      bytes,
    });

    return deps.jsonResponse({
      ok: true,
      id: mediaId,
      kind: parsed.data.kind,
      mimeType: mime,
      url: `/api/catalog/media/${mediaId}`,
      label: parsed.data.label || (isImage ? "Post photo" : "Post video"),
      sizeBytes: bytes.byteLength,
    });
  }

  // POST /api/social-content (Create Draft or Publish)
  if (pathname === "/api/social-content" && method === "POST") {
    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return deps.jsonResponse({ error: "Invalid JSON payload." }, 400);
    }

    const parsed = CreateSocialContentSchema.safeParse(rawBody);
    if (!parsed.success) {
      return deps.jsonResponse(
        { error: parsed.error.issues[0]?.message || "Invalid post details." },
        400,
      );
    }

    const d = parsed.data;
    const [channels, catalog, storefront] = await Promise.all([
      getTenantChannels(user.id),
      getTenantCatalogWorkspace(user.id),
      getStorefrontByUserId(user.id),
    ]);

    const catalogOptions = buildCatalogOptions(catalog, storefront);
    const linkedProduct = d.linkedProductId
      ? catalogOptions.find((p) => p.id === d.linkedProductId)
      : undefined;

    const slug = storefront?.slug || `shop-${user.id.slice(0, 6)}`;
    const businessName = storefront?.businessName || "Your Shop";

    const resolvedCaption =
      d.caption ||
      (linkedProduct
        ? buildProductPostCaption({
            product: linkedProduct,
            storefrontSlug: slug,
            businessName,
          })
        : "");

    if (!resolvedCaption && d.mediaType === "text") {
      return deps.jsonResponse(
        { error: "Write a caption or attach a media URL before saving or publishing." },
        400,
      );
    }

    const mediaCheck = resolveSafeExternalMediaUrls({
      mediaUrl: d.mediaUrl,
      mediaUrls: d.mediaUrls,
      requestUrl: request.url,
      allowLocalRelative: d.action === "save_draft",
    });
    if (!mediaCheck.ok) {
      return deps.jsonResponse({ error: mediaCheck.error }, 400);
    }

    const resolvedUrls = mediaCheck.urls;
    const primaryMediaUrl = resolvedUrls[0];

    if (d.mediaType !== "text" && !primaryMediaUrl) {
      return deps.jsonResponse(
        { error: `Upload an ${d.mediaType} or switch media type to Text only.` },
        400,
      );
    }

    const nowIso = new Date().toISOString();
    const id = `sc_${crypto.randomUUID().slice(0, 12)}`;
    const uniqueTargets = Array.from(new Set(d.targets));

    if (d.action === "save_draft") {
      const draftResults: Record<string, SocialChannelTargetResult> = {};
      for (const target of uniqueTargets) {
        draftResults[target] = { platform: target, status: "draft" };
      }
      const item: SocialContentItem = {
        id,
        userId: user.id,
        source: "selliboo",
        caption: resolvedCaption,
        mediaType: d.mediaType,
        ...(primaryMediaUrl ? { mediaUrl: primaryMediaUrl } : {}),
        ...(resolvedUrls.length > 0 ? { mediaUrls: resolvedUrls } : {}),
        targets: uniqueTargets,
        status: "draft",
        ...(linkedProduct
          ? {
              linkedProductId: linkedProduct.id,
              linkedProductName: linkedProduct.name,
              linkedProductPrice: linkedProduct.price,
            }
          : {}),
        channelResults: draftResults,
        ...(d.tiktokOptions ? { tiktokOptions: d.tiktokOptions } : {}),
        ...(d.note ? { note: d.note } : {}),
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      await updateTenantSocialContentWorkspace(user.id, (cur) => ({
        ...cur,
        posts: [item, ...cur.posts],
        updatedAt: nowIso,
      }));
      return deps.jsonResponse({ item, ok: true }, 201);
    }

    // Publishing live to selected platforms
    const productLink = linkedProduct
      ? buildStorefrontLiveUrl(slug, `/products/${encodeURIComponent(linkedProduct.id)}`)
      : undefined;

    const results = await publishAcrossTargets({
      userId: user.id,
      channels,
      targets: uniqueTargets,
      caption: resolvedCaption,
      mediaType: d.mediaType,
      ...(primaryMediaUrl ? { resolvedMediaUrl: primaryMediaUrl } : {}),
      ...(resolvedUrls.length > 0 ? { resolvedMediaUrls: resolvedUrls } : {}),
      ...(productLink ? { linkUrl: productLink } : {}),
      ...(d.tiktokOptions ? { tiktokOptions: d.tiktokOptions } : {}),
    });

    const status = deriveAggregateStatus(uniqueTargets, results);
    const hasSuccess = status === "published" || status === "partial";
    const item: SocialContentItem = {
      id,
      userId: user.id,
      source: "selliboo",
      caption: resolvedCaption,
      mediaType: d.mediaType,
      ...(primaryMediaUrl ? { mediaUrl: primaryMediaUrl } : {}),
      ...(resolvedUrls.length > 0 ? { mediaUrls: resolvedUrls } : {}),
      targets: uniqueTargets,
      status,
      ...(linkedProduct
        ? {
            linkedProductId: linkedProduct.id,
            linkedProductName: linkedProduct.name,
            linkedProductPrice: linkedProduct.price,
          }
        : {}),
      channelResults: results,
      ...(d.tiktokOptions ? { tiktokOptions: d.tiktokOptions } : {}),
      ...(d.note ? { note: d.note } : {}),
      createdAt: nowIso,
      updatedAt: nowIso,
      ...(hasSuccess ? { publishedAt: nowIso } : {}),
    };

    await updateTenantSocialContentWorkspace(user.id, (cur) => ({
      ...cur,
      posts: [item, ...cur.posts],
      updatedAt: nowIso,
    }));

    const failureMessages = uniqueTargets
      .map((t) => {
        const err = results[t]?.error;
        if (!err) return "";
        const label = t === "tiktok" ? "TikTok" : t.charAt(0).toUpperCase() + t.slice(1);
        return `${label}: ${err}`;
      })
      .filter(Boolean);

    const primaryStructuredFailure = !hasSuccess
      ? uniqueTargets.map((t) => results[t]).find((r) => Boolean(r?.code))
      : undefined;
    const isForbiddenFailure =
      !hasSuccess &&
      Boolean(
        primaryStructuredFailure?.code && META_FORBIDDEN_CODES.has(primaryStructuredFailure.code),
      );

    return deps.jsonResponse(
      {
        item,
        ok: hasSuccess,
        results,
        ...(!hasSuccess
          ? {
              error:
                failureMessages.length > 0
                  ? failureMessages.join(" · ")
                  : "Live publishing failed on the selected channels. Connect your channel OAuth in Settings → Channels and try again.",
              ...(primaryStructuredFailure?.code ? { code: primaryStructuredFailure.code } : {}),
              ...(primaryStructuredFailure?.missingPermissions?.length
                ? { missingPermissions: primaryStructuredFailure.missingPermissions }
                : {}),
              ...(primaryStructuredFailure?.reconnectUrl
                ? { reconnectUrl: primaryStructuredFailure.reconnectUrl }
                : {}),
              ...(primaryStructuredFailure?.remedialAction
                ? { remedialAction: primaryStructuredFailure.remedialAction }
                : {}),
            }
          : {}),
      },
      hasSuccess ? 201 : isForbiddenFailure ? 403 : 400,
    );
  }

  // PUT & DELETE /api/social-content/:id
  const itemMatch = /^\/api\/social-content\/([^/]+)$/.exec(pathname);
  if (itemMatch?.[1]) {
    const itemId = decodeURIComponent(itemMatch[1]);

    if (method === "PUT") {
      let rawBody: unknown;
      try {
        rawBody = await request.json();
      } catch {
        return deps.jsonResponse({ error: "Invalid JSON payload." }, 400);
      }
      const parsed = UpdateSocialContentSchema.safeParse(rawBody);
      if (!parsed.success) {
        return deps.jsonResponse(
          { error: parsed.error.issues[0]?.message || "Invalid update payload." },
          400,
        );
      }

      const [existingWs, channels, catalog, storefront] = await Promise.all([
        getTenantSocialContentWorkspace(user.id),
        getTenantChannels(user.id),
        getTenantCatalogWorkspace(user.id),
        getStorefrontByUserId(user.id),
      ]);

      const inPostsIdx = existingWs.posts.findIndex((p) => p.id === itemId);
      const inSyncedIdx = existingWs.syncedPosts.findIndex((p) => p.id === itemId);
      const existingItem =
        inPostsIdx >= 0 ? existingWs.posts[inPostsIdx] : existingWs.syncedPosts[inSyncedIdx];

      if (!existingItem) {
        return deps.jsonResponse({ error: "Social post not found." }, 404);
      }

      const d = parsed.data;
      const nextCaption = d.caption !== undefined ? d.caption : existingItem.caption;
      const nextMediaType = d.mediaType !== undefined ? d.mediaType : existingItem.mediaType;
      const rawNextMediaUrls =
        d.mediaUrls !== undefined
          ? d.mediaUrls
          : d.mediaUrl !== undefined
            ? d.mediaUrl
              ? [d.mediaUrl]
              : []
            : existingItem.mediaUrls && existingItem.mediaUrls.length > 0
              ? existingItem.mediaUrls
              : existingItem.mediaUrl
                ? [existingItem.mediaUrl]
                : [];
      const mediaCheck = resolveSafeExternalMediaUrls({
        mediaUrls: rawNextMediaUrls,
        requestUrl: request.url,
        allowLocalRelative: !parsed.data.publishNow,
      });
      if (!mediaCheck.ok) {
        return deps.jsonResponse({ error: mediaCheck.error }, 400);
      }
      const nextUrls = mediaCheck.urls;
      const nextPrimaryMediaUrl = nextUrls[0];
      if (nextMediaType !== "text" && !nextPrimaryMediaUrl) {
        return deps.jsonResponse(
          { error: `Upload an ${nextMediaType} or set media type to Text only.` },
          400,
        );
      }

      const nextTargets = d.targets ? Array.from(new Set(d.targets)) : existingItem.targets;
      const catalogOptions = buildCatalogOptions(catalog, storefront);
      const linkedProduct =
        d.linkedProductId === null
          ? undefined
          : d.linkedProductId
            ? catalogOptions.find((p) => p.id === d.linkedProductId)
            : existingItem.linkedProductId
              ? catalogOptions.find((p) => p.id === existingItem.linkedProductId)
              : undefined;

      const nowIso = new Date().toISOString();
      const remoteNotices: string[] = [];

      // Case 1: Draft or Failed item -> edit freely, or publish now if requested
      if (existingItem.status === "draft" || existingItem.status === "failed") {
        let nextResults = { ...existingItem.channelResults };
        let nextStatus: SocialContentStatus = existingItem.status;
        let nextPublishedAt = existingItem.publishedAt;

        if (d.publishNow) {
          const slug = storefront?.slug || `shop-${user.id.slice(0, 6)}`;
          const productLink = linkedProduct
            ? buildStorefrontLiveUrl(slug, `/products/${encodeURIComponent(linkedProduct.id)}`)
            : undefined;
          nextResults = await publishAcrossTargets({
            userId: user.id,
            channels,
            targets: nextTargets,
            caption: nextCaption,
            mediaType: nextMediaType,
            ...(nextPrimaryMediaUrl ? { resolvedMediaUrl: nextPrimaryMediaUrl } : {}),
            ...(nextUrls.length > 0 ? { resolvedMediaUrls: nextUrls } : {}),
            ...(productLink ? { linkUrl: productLink } : {}),
            ...(d.tiktokOptions
              ? { tiktokOptions: d.tiktokOptions }
              : existingItem.tiktokOptions
                ? { tiktokOptions: existingItem.tiktokOptions }
                : {}),
          });
          nextStatus = deriveAggregateStatus(nextTargets, nextResults);
          if (nextStatus === "published" || nextStatus === "partial") {
            nextPublishedAt = nowIso;
          }
          if (nextStatus === "failed" || nextStatus === "partial") {
            for (const target of nextTargets) {
              const targetErr = nextResults[target]?.error;
              if (targetErr) {
                const label =
                  target === "tiktok" ? "TikTok" : target.charAt(0).toUpperCase() + target.slice(1);
                remoteNotices.push(`${label}: ${targetErr}`);
              }
            }
          }
        } else {
          const rebuilt: Record<string, SocialChannelTargetResult> = {};
          for (const target of nextTargets) {
            rebuilt[target] = { platform: target, status: "draft" };
          }
          nextResults = rebuilt;
          nextStatus = "draft";
        }

        const updated: SocialContentItem = {
          ...existingItem,
          caption: nextCaption,
          mediaType: nextMediaType,
          ...(nextPrimaryMediaUrl
            ? { mediaUrl: nextPrimaryMediaUrl, mediaUrls: nextUrls }
            : { mediaUrl: undefined, mediaUrls: undefined }),
          targets: nextTargets,
          status: nextStatus,
          channelResults: nextResults,
          ...(linkedProduct
            ? {
                linkedProductId: linkedProduct.id,
                linkedProductName: linkedProduct.name,
                linkedProductPrice: linkedProduct.price,
              }
            : d.linkedProductId === null
              ? {
                  linkedProductId: undefined,
                  linkedProductName: undefined,
                  linkedProductPrice: undefined,
                }
              : {}),
          ...(d.note !== undefined ? (d.note ? { note: d.note } : { note: undefined }) : {}),
          ...(d.tiktokOptions ? { tiktokOptions: d.tiktokOptions } : {}),
          ...(nextPublishedAt ? { publishedAt: nextPublishedAt } : {}),
          updatedAt: nowIso,
        };

        await updateTenantSocialContentWorkspace(user.id, (cur) => ({
          ...cur,
          posts: cur.posts.map((p) => (p.id === itemId ? updated : p)),
          updatedAt: nowIso,
        }));

        const putPrimaryFail =
          d.publishNow && nextStatus === "failed"
            ? nextTargets.map((t) => nextResults[t]).find((r) => Boolean(r?.code))
            : undefined;
        const putForbidden = Boolean(
          putPrimaryFail?.code && META_FORBIDDEN_CODES.has(putPrimaryFail.code),
        );

        return deps.jsonResponse(
          {
            item: updated,
            ok: !putForbidden,
            notices: remoteNotices,
            remoteNotices,
            ...(putForbidden
              ? {
                  error: remoteNotices.join(" · ") || putPrimaryFail?.error,
                  code: putPrimaryFail?.code,
                  ...(putPrimaryFail?.missingPermissions?.length
                    ? { missingPermissions: putPrimaryFail.missingPermissions }
                    : {}),
                  ...(putPrimaryFail?.reconnectUrl
                    ? { reconnectUrl: putPrimaryFail.reconnectUrl }
                    : {}),
                  ...(putPrimaryFail?.remedialAction
                    ? { remedialAction: putPrimaryFail.remedialAction }
                    : {}),
                }
              : {}),
          },
          putForbidden ? 403 : 200,
        );
      }

      // Case 2: Published / Synced item -> push live Facebook caption edit where allowed & note IG/TikTok API limits
      let finalCaption = existingItem.caption;
      if (d.caption !== undefined && d.caption !== existingItem.caption) {
        const fbTarget = existingItem.channelResults["facebook"];
        if (fbTarget?.remotePostId && channels?.facebook?.accessToken) {
          const fbEditGate = checkMetaCapabilityAccess({
            snapshot: channels.facebook.capabilitiesSnapshot,
            channel: "facebook",
            capability: "fb_publishing",
          });
          if (!fbEditGate.allowed) {
            return deps.jsonResponse(
              {
                error: fbEditGate.details.error,
                code: fbEditGate.details.code,
                missingPermissions: fbEditGate.details.missingPermissions,
                reconnectUrl: fbEditGate.details.reconnectUrl,
                remedialAction: fbEditGate.details.remedialAction,
              },
              403,
            );
          }
          try {
            const fbRes = await fetch(
              `https://graph.facebook.com/v21.0/${encodeURIComponent(fbTarget.remotePostId)}`,
              {
                method: "POST",
                headers: {
                  Authorization: `Bearer ${channels.facebook.accessToken}`,
                  "content-type": "application/json",
                },
                body: JSON.stringify({ message: d.caption }),
              },
            );
            const fbJson = (await fbRes.json()) as {
              success?: boolean;
              error?: { code?: number; error_subcode?: number; message?: string };
            };
            if (fbRes.ok) {
              finalCaption = d.caption;
              remoteNotices.push("Updated live Facebook Page post caption.");
            } else {
              if (fbJson.error) {
                await recordMetaGraphErrorIntoSnapshot({
                  userId: user.id,
                  channel: "facebook",
                  error: fbJson.error,
                });
              }
              remoteNotices.push(
                fbJson.error?.message || "Facebook did not allow updating this post caption.",
              );
            }
          } catch {
            remoteNotices.push("Could not reach Facebook Graph API to update post.");
          }
        }
        if (existingItem.targets.includes("tiktok")) {
          remoteNotices.push(
            "TikTok does not allow third-party APIs to edit published video captions — saved note locally.",
          );
        }
        if (existingItem.targets.includes("instagram")) {
          remoteNotices.push(
            "Instagram Graph API does not allow editing published captions remotely — saved note locally.",
          );
        }
      }

      const updated: SocialContentItem = {
        ...existingItem,
        caption: finalCaption,
        ...(linkedProduct
          ? {
              linkedProductId: linkedProduct.id,
              linkedProductName: linkedProduct.name,
              linkedProductPrice: linkedProduct.price,
            }
          : d.linkedProductId === null
            ? {
                linkedProductId: undefined,
                linkedProductName: undefined,
                linkedProductPrice: undefined,
              }
            : {}),
        ...(d.note !== undefined ? (d.note ? { note: d.note } : { note: undefined }) : {}),
        updatedAt: nowIso,
      };

      await updateTenantSocialContentWorkspace(user.id, (cur) => ({
        ...cur,
        posts: inPostsIdx >= 0 ? cur.posts.map((p) => (p.id === itemId ? updated : p)) : cur.posts,
        syncedPosts:
          inSyncedIdx >= 0
            ? cur.syncedPosts.map((p) => (p.id === itemId ? updated : p))
            : cur.syncedPosts,
        updatedAt: nowIso,
      }));

      return deps.jsonResponse({
        item: updated,
        ok: true,
        notices: remoteNotices,
        remoteNotices,
      });
    }

    if (method === "DELETE") {
      const deleteRemote = url.searchParams.get("deleteRemote") === "1";
      const [existingWs, channels] = await Promise.all([
        getTenantSocialContentWorkspace(user.id),
        getTenantChannels(user.id),
      ]);

      const existingItem =
        existingWs.posts.find((p) => p.id === itemId) ??
        existingWs.syncedPosts.find((p) => p.id === itemId);
      if (!existingItem) {
        return deps.jsonResponse({ error: "Social post not found." }, 404);
      }

      const remoteNotices: string[] = [];
      if (deleteRemote) {
        const fbTarget = existingItem.channelResults["facebook"];
        if (fbTarget?.remotePostId && channels?.facebook?.accessToken) {
          const fbDelGate = checkMetaCapabilityAccess({
            snapshot: channels.facebook.capabilitiesSnapshot,
            channel: "facebook",
            capability: "fb_publishing",
          });
          if (!fbDelGate.allowed) {
            return deps.jsonResponse(
              {
                error: fbDelGate.details.error,
                code: fbDelGate.details.code,
                missingPermissions: fbDelGate.details.missingPermissions,
                reconnectUrl: fbDelGate.details.reconnectUrl,
                remedialAction: fbDelGate.details.remedialAction,
              },
              403,
            );
          }
          try {
            const fbDelRes = await fetch(
              `https://graph.facebook.com/v21.0/${encodeURIComponent(fbTarget.remotePostId)}`,
              {
                method: "DELETE",
                headers: { Authorization: `Bearer ${channels.facebook.accessToken}` },
              },
            );
            const fbDelJson = (await fbDelRes.json()) as {
              success?: boolean;
              error?: { code?: number; error_subcode?: number; message?: string };
            };
            if (fbDelRes.ok && fbDelJson.success !== false) {
              remoteNotices.push("Deleted live post from Facebook Page.");
            } else {
              if (fbDelJson.error) {
                await recordMetaGraphErrorIntoSnapshot({
                  userId: user.id,
                  channel: "facebook",
                  error: fbDelJson.error,
                });
              }
              remoteNotices.push(
                fbDelJson.error?.message || "Facebook rejected remote post deletion.",
              );
            }
          } catch {
            remoteNotices.push("Could not reach Facebook Graph API to delete remote post.");
          }
        }
        if (existingItem.channelResults["tiktok"]?.remotePostId) {
          remoteNotices.push(
            "TikTok API does not allow third-party deletion of published videos; delete in TikTok app if needed.",
          );
        }
        if (existingItem.channelResults["instagram"]?.remotePostId) {
          remoteNotices.push(
            "Instagram Graph API does not allow third-party deletion of published posts; delete in Instagram if needed.",
          );
        }
      }

      await updateTenantSocialContentWorkspace(user.id, (cur) => ({
        ...cur,
        posts: cur.posts.filter((p) => p.id !== itemId),
        syncedPosts: cur.syncedPosts.filter((p) => p.id !== itemId),
        updatedAt: new Date().toISOString(),
      }));

      return deps.jsonResponse({
        ok: true,
        deleted: true,
        deletedId: itemId,
        notices: remoteNotices,
        remoteNotices,
      });
    }
  }

  return null;
}
