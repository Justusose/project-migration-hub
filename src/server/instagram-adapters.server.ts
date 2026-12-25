import {
  buildMetaReconnectUrl,
  checkMetaCapabilityAccess,
  classifyMetaGraphError,
  DIRECT_INSTAGRAM_LOGIN_SCOPES,
  FACEBOOK_LOGIN_INSTAGRAM_SCOPES,
  META_GRAPH_API_VERSION,
  validateMetaTokenFamily,
  type MetaAuthProvider,
  type MetaChannelCapabilitySnapshot,
  type MetaPermissionBlockedDetails,
} from "../lib/meta-permissions";
import { computeInstagramTokenRef, type TenantInstagramChannel } from "./storefront-store.server";

export type InstagramGraphErrorPayload = {
  code?: number | undefined;
  error_subcode?: number | undefined;
  message?: string | undefined;
  error_user_msg?: string | undefined;
};

function isInstagramContainerNotReadyError(error?: InstagramGraphErrorPayload): boolean {
  if (!error) return false;
  if (error.code === 9007 || error.error_subcode === 2207027 || error.error_subcode === 2207032) {
    return true;
  }
  const msg = (error.message || "").toLowerCase();
  return (
    msg.includes("media id is not available") ||
    msg.includes("not ready") ||
    msg.includes("processing") ||
    msg.includes("in_progress")
  );
}

function formatInstagramContainerError(statusDetail?: string, fallbackMsg?: string): string {
  const cleanDetail = (statusDetail || "").trim();
  const base =
    cleanDetail && !/^error$/i.test(cleanDetail)
      ? `Instagram could not process this media (${cleanDetail}).`
      : fallbackMsg || "Instagram is still processing this media or could not process the file.";
  return `${base} Make sure you're using a standard JPEG or PNG image (under 8 MB, aspect ratio between 4:5 and 1.91:1) or an MP4 video, then try publishing again.`;
}

export interface InstagramMediaItem {
  id: string;
  caption: string;
  mediaType: "image" | "video";
  mediaUrl?: string | undefined;
  permalink?: string | undefined;
  timestamp?: string | undefined;
  likes?: number | undefined;
  commentsCount?: number | undefined;
}

export interface InstagramCommentItem {
  id: string;
  text: string;
  timestamp?: string | undefined;
  senderId?: string | undefined;
  username?: string | undefined;
  isReply: boolean;
}

export interface InstagramIdentityResult {
  ok: boolean;
  accountId: string;
  userId?: string | undefined;
  username?: string | undefined;
  name?: string | undefined;
  linkedPageId?: string | undefined;
  code?: string | undefined;
  error?: string | undefined;
  statusCode?: number | undefined;
  tokenStatus?: "expired" | "revoked" | undefined;
  graphError?: InstagramGraphErrorPayload | undefined;
}

export interface InstagramOwnershipResult {
  ok: boolean;
  matchedId?: string | undefined;
  username?: string | undefined;
  expectedId: string;
  remoteId?: string | undefined;
  code?:
    | "ig_ownership_mismatch"
    | "cross_provider_token"
    | "cross_provider_scope"
    | "ig_invalid_binding"
    | "meta_channel_disconnected"
    | "meta_token_expired"
    | "meta_token_revoked"
    | "graph_error"
    | undefined;
  error?: string | undefined;
  remedialAction?: string | undefined;
  graphError?: InstagramGraphErrorPayload | undefined;
}

export interface InstagramMediaListResult {
  ok: boolean;
  posts: InstagramMediaItem[];
  code?: string | undefined;
  error?: string | undefined;
  remedialAction?: string | undefined;
  graphError?: InstagramGraphErrorPayload | undefined;
}

export interface InstagramPublishResult {
  ok: boolean;
  remotePostId?: string | undefined;
  publishedAt?: string | undefined;
  code?: string | undefined;
  error?: string | undefined;
  missingPermissions?: string[] | undefined;
  reconnectUrl?: string | undefined;
  remedialAction?: string | undefined;
  graphError?: InstagramGraphErrorPayload | undefined;
}

export interface InstagramCommentsListResult {
  ok: boolean;
  comments: InstagramCommentItem[];
  code?: string | undefined;
  error?: string | undefined;
  remedialAction?: string | undefined;
  graphError?: InstagramGraphErrorPayload | undefined;
}

export interface InstagramActionResult {
  ok: boolean;
  endpointUsed?: string | undefined;
  messageId?: string | undefined;
  recipientId?: string | undefined;
  code?: string | undefined;
  error?: string | undefined;
  missingPermissions?: string[] | undefined;
  reconnectUrl?: string | undefined;
  remedialAction?: string | undefined;
  graphError?: InstagramGraphErrorPayload | undefined;
}

export interface InstagramInsightsMetric {
  name: string;
  period: string;
  title?: string | undefined;
  description?: string | undefined;
  value: number | null;
}

export interface InstagramInsightsResult {
  ok: boolean;
  provider: MetaAuthProvider;
  host: string;
  metrics: InstagramInsightsMetric[];
  code?: string | undefined;
  error?: string | undefined;
  missingPermissions?: string[] | undefined;
  reconnectUrl?: string | undefined;
  remedialAction?: string | undefined;
  graphError?: InstagramGraphErrorPayload | undefined;
}

export interface InstagramTokenRefreshResult {
  ok: boolean;
  refreshed: boolean;
  accessToken?: string | undefined;
  tokenRef?: string | undefined;
  tokenExpiresAt?: string | undefined;
  lastTokenRefreshAt?: string | undefined;
  code?: string | undefined;
  error?: string | undefined;
  remedialAction?: string | undefined;
  graphError?: InstagramGraphErrorPayload | undefined;
}

export interface InstagramProviderAdapter {
  readonly provider: MetaAuthProvider;
  readonly host: "https://graph.facebook.com" | "https://graph.instagram.com";
  readonly apiBase: "https://graph.facebook.com/v21.0" | "https://graph.instagram.com/v21.0";
  readonly apiVersion: typeof META_GRAPH_API_VERSION;
  readonly tokenType:
    "facebook_page_token" | "meta_user_token" | "instagram_user_token" | "system_user_token";
  readonly scopeFamily: readonly string[];
  readonly accountId: string;
  readonly linkedPageId?: string | undefined;
  readonly dmEndpointPath: string;
  readonly dmEndpointUrl: string;

  validateBinding():
    | { ok: true }
    | {
        ok: false;
        code:
          | "cross_provider_token"
          | "cross_provider_scope"
          | "ig_invalid_binding"
          | "meta_channel_disconnected";
        error: string;
        remedialAction: string;
      };

  getIdentity(): Promise<InstagramIdentityResult>;
  verifyOwnership(): Promise<InstagramOwnershipResult>;
  listMedia(params?: { limit?: number | undefined }): Promise<InstagramMediaListResult>;
  publishMedia(params: {
    caption: string;
    mediaType: "image" | "video";
    mediaUrls: string[];
  }): Promise<InstagramPublishResult>;
  listComments(params: {
    mediaId: string;
    limit?: number | undefined;
  }): Promise<InstagramCommentsListResult>;
  listCommentReplies(params: {
    commentId: string;
    limit?: number | undefined;
  }): Promise<InstagramCommentsListResult>;
  replyToComment(params: { commentId: string; message: string }): Promise<InstagramActionResult>;
  sendDirectMessage(params: {
    recipientId?: string | undefined;
    commentId?: string | undefined;
    preferRecipientIdFirst?: boolean | undefined;
    text?: string | undefined;
    mediaUrl?: string | undefined;
    mediaKind?: "image" | "video" | "audio" | undefined;
  }): Promise<InstagramActionResult>;
  subscribeWebhooks(params?: {
    fields?: readonly string[] | undefined;
    overrideAccessToken?: string | undefined;
  }): Promise<InstagramActionResult>;
  getInsights(params?: {
    metric?: string | undefined;
    period?: string | undefined;
  }): Promise<InstagramInsightsResult>;
  refreshToken(): Promise<InstagramTokenRefreshResult>;
}

const FB_GRAPH_HOST = "https://graph.facebook.com" as const;
const FB_GRAPH_BASE = `https://graph.facebook.com/${META_GRAPH_API_VERSION}` as const;
const IG_GRAPH_HOST = "https://graph.instagram.com" as const;
const IG_GRAPH_BASE = `https://graph.instagram.com/${META_GRAPH_API_VERSION}` as const;

export function isInstagramTokenExpiringSoon(
  tokenExpiresAt?: string | null,
  windowDays = 7,
): boolean {
  if (!tokenExpiresAt) return false;
  const expMs = Date.parse(tokenExpiresAt);
  if (!Number.isFinite(expMs)) return false;
  const nowMs = Date.now();
  const windowMs = Math.max(1, windowDays) * 24 * 60 * 60 * 1000;
  return expMs <= nowMs + windowMs;
}

export function isInstagramTokenExpired(tokenExpiresAt?: string | null): boolean {
  if (!tokenExpiresAt) return false;
  const expMs = Date.parse(tokenExpiresAt);
  if (!Number.isFinite(expMs)) return false;
  return expMs <= Date.now();
}

function buildPermissionErrorFields(params: {
  graphError?: InstagramGraphErrorPayload | undefined;
  capability:
    | "ig_fb_connect"
    | "ig_fb_messaging"
    | "ig_fb_comments"
    | "ig_fb_publishing"
    | "ig_fb_insights"
    | "ig_direct_connect"
    | "ig_direct_messaging"
    | "ig_direct_comments"
    | "ig_direct_publishing"
    | "ig_direct_insights";
  fallbackAction: string;
}): Partial<{
  code: string;
  missingPermissions: string[];
  reconnectUrl: string;
  remedialAction: string;
}> {
  if (!params.graphError) return {};
  const classified = classifyMetaGraphError(params.graphError);
  if (!classified.isPermissionError && !classified.tokenStatus) return {};
  return {
    code:
      classified.tokenStatus === "revoked"
        ? "meta_token_revoked"
        : classified.tokenStatus === "expired"
          ? "meta_token_expired"
          : "meta_permission_missing",
    missingPermissions: classified.missingPermissions,
    reconnectUrl: buildMetaReconnectUrl("instagram", [params.capability]),
    remedialAction: params.fallbackAction,
  };
}

class BaseInstagramAdapter implements InstagramProviderAdapter {
  readonly provider: MetaAuthProvider;
  readonly host: "https://graph.facebook.com" | "https://graph.instagram.com";
  readonly apiBase: "https://graph.facebook.com/v21.0" | "https://graph.instagram.com/v21.0";
  readonly apiVersion = META_GRAPH_API_VERSION;
  readonly tokenType:
    "facebook_page_token" | "meta_user_token" | "instagram_user_token" | "system_user_token";
  readonly scopeFamily: readonly string[];
  readonly accountId: string;
  readonly linkedPageId?: string | undefined;
  readonly dmEndpointPath: string;
  readonly dmEndpointUrl: string;

  protected readonly accessToken: string;
  protected readonly grantedScopes: string[];
  protected readonly snapshot?: MetaChannelCapabilitySnapshot | undefined;

  constructor(params: { provider: MetaAuthProvider; channel: TenantInstagramChannel }) {
    const ch = params.channel;
    this.provider = params.provider;
    this.accountId = (ch.accountId || "").trim();
    this.accessToken = (ch.accessToken || "").trim();
    this.linkedPageId = ch.linkedPageId?.trim() || undefined;
    this.snapshot = ch.capabilitiesSnapshot;

    const scopes =
      ch.grantedScopes && ch.grantedScopes.length > 0
        ? ch.grantedScopes
        : (ch.capabilitiesSnapshot?.grantedScopes ?? []);
    this.grantedScopes = scopes.map((s) => s.trim().toLowerCase()).filter(Boolean);

    if (params.provider === "instagram_login") {
      this.host = IG_GRAPH_HOST;
      this.apiBase = IG_GRAPH_BASE;
      this.tokenType = "instagram_user_token";
      this.scopeFamily = [...DIRECT_INSTAGRAM_LOGIN_SCOPES, "instagram_business_manage_insights"];
      this.dmEndpointPath = "/me/messages";
      this.dmEndpointUrl = `${IG_GRAPH_BASE}/me/messages`;
    } else {
      this.host = FB_GRAPH_HOST;
      this.apiBase = FB_GRAPH_BASE;
      this.tokenType =
        ch.tokenType || (this.linkedPageId ? "facebook_page_token" : "meta_user_token");
      this.scopeFamily = [...FACEBOOK_LOGIN_INSTAGRAM_SCOPES, "instagram_manage_insights"];
      this.dmEndpointPath = `/${encodeURIComponent(this.accountId)}/messages`;
      this.dmEndpointUrl = `${FB_GRAPH_BASE}/${encodeURIComponent(this.accountId)}/messages`;
    }
  }

  validateBinding():
    | { ok: true }
    | {
        ok: false;
        code:
          | "cross_provider_token"
          | "cross_provider_scope"
          | "ig_invalid_binding"
          | "meta_channel_disconnected";
        error: string;
        remedialAction: string;
      } {
    if (!this.accountId || !this.accessToken) {
      return {
        ok: false,
        code: "meta_channel_disconnected",
        error: "Instagram account is missing an active account ID or access token.",
        remedialAction: "Connect Instagram in Settings > Channels.",
      };
    }

    if (
      this.provider === "meta" &&
      this.linkedPageId &&
      this.linkedPageId.trim() === this.accountId
    ) {
      return {
        ok: false,
        code: "ig_invalid_binding",
        error:
          "Invalid Instagram binding: linked Facebook Page ID cannot be identical to Instagram Business Account ID.",
        remedialAction:
          "Reconnect Facebook Login to resolve the Page-linked Instagram Business ID.",
      };
    }

    const familyCheck = validateMetaTokenFamily({
      provider: this.provider,
      accessToken: this.accessToken,
      grantedScopes: this.grantedScopes,
    });
    if (!familyCheck.ok) {
      return {
        ok: false,
        code: familyCheck.code,
        error: familyCheck.reason,
        remedialAction: familyCheck.remedialAction,
      };
    }

    return { ok: true };
  }

  protected checkCap(
    suffix: "connect" | "messaging" | "comments" | "publishing" | "insights",
  ): { allowed: true } | { allowed: false; details: MetaPermissionBlockedDetails } {
    const capId =
      this.provider === "instagram_login"
        ? (`ig_direct_${suffix}` as const)
        : (`ig_fb_${suffix}` as const);
    return checkMetaCapabilityAccess({
      snapshot: this.snapshot,
      channel: "instagram",
      capability: capId,
    });
  }

  async getIdentity(): Promise<InstagramIdentityResult> {
    const binding = this.validateBinding();
    if (!binding.ok) {
      return {
        ok: false,
        accountId: this.accountId,
        code: binding.code,
        error: binding.error,
      };
    }

    const endpoint =
      this.provider === "instagram_login"
        ? `${this.apiBase}/me?fields=id,user_id,username,name`
        : `${this.apiBase}/${encodeURIComponent(this.accountId)}?fields=id,username,name`;

    try {
      const res = await fetch(endpoint, {
        headers: { Authorization: `Bearer ${this.accessToken}` },
      });
      const json = (await res.json()) as {
        id?: string;
        user_id?: string;
        username?: string;
        name?: string;
        error?: InstagramGraphErrorPayload;
      };
      if (res.ok && (json.id || json.user_id)) {
        return {
          ok: true,
          accountId: (json.user_id || json.id || "").trim(),
          ...(json.user_id ? { userId: json.user_id.trim() } : {}),
          ...(json.username ? { username: json.username.trim() } : {}),
          ...(json.name ? { name: json.name.trim() } : {}),
          ...(this.linkedPageId ? { linkedPageId: this.linkedPageId } : {}),
        };
      }
      const classified = json.error ? classifyMetaGraphError(json.error) : null;
      return {
        ok: false,
        accountId: this.accountId,
        statusCode: res.status,
        ...(classified?.tokenStatus ? { tokenStatus: classified.tokenStatus } : {}),
        code:
          classified?.tokenStatus === "revoked"
            ? "meta_token_revoked"
            : classified?.tokenStatus === "expired"
              ? "meta_token_expired"
              : "graph_error",
        error: json.error?.message || `Instagram profile check returned HTTP ${res.status}.`,
        ...(json.error ? { graphError: json.error } : {}),
      };
    } catch {
      return {
        ok: false,
        accountId: this.accountId,
        code: "graph_unreachable",
        error: `Could not reach ${this.host} to verify Instagram profile.`,
      };
    }
  }

  async verifyOwnership(): Promise<InstagramOwnershipResult> {
    const binding = this.validateBinding();
    if (!binding.ok) {
      return {
        ok: false,
        expectedId: this.accountId,
        code: binding.code,
        error: binding.error,
        remedialAction: binding.remedialAction,
      };
    }

    const identity = await this.getIdentity();
    if (!identity.ok) {
      return {
        ok: false,
        expectedId: this.accountId,
        code:
          identity.tokenStatus === "revoked"
            ? "meta_token_revoked"
            : identity.tokenStatus === "expired"
              ? "meta_token_expired"
              : "graph_error",
        error: identity.error || "Failed to verify Instagram token ownership.",
        remedialAction: "Reconnect Instagram in Settings > Channels.",
        ...(identity.graphError ? { graphError: identity.graphError } : {}),
      };
    }

    const candidateIds = [identity.accountId, identity.userId]
      .filter((v): v is string => Boolean(v && v.trim()))
      .map((v) => v.trim());

    if (!candidateIds.includes(this.accountId)) {
      return {
        ok: false,
        expectedId: this.accountId,
        remoteId: identity.accountId,
        code: "ig_ownership_mismatch",
        error: `Token belongs to Instagram account ${identity.accountId} (${identity.username ? `@${identity.username}` : "different user"}), not connected account ${this.accountId}.`,
        remedialAction:
          "Reconnect using the matching Instagram account in Settings > Channels or confirm provider switch.",
      };
    }

    return {
      ok: true,
      matchedId: identity.accountId,
      expectedId: this.accountId,
      ...(identity.username ? { username: identity.username } : {}),
    };
  }

  async listMedia(params?: { limit?: number | undefined }): Promise<InstagramMediaListResult> {
    const binding = this.validateBinding();
    if (!binding.ok) {
      return {
        ok: false,
        posts: [],
        code: binding.code,
        error: binding.error,
        remedialAction: binding.remedialAction,
      };
    }

    const capCheck = this.checkCap("connect");
    if (!capCheck.allowed) {
      return {
        ok: false,
        posts: [],
        code: capCheck.details.code,
        error: capCheck.details.error,
        remedialAction: capCheck.details.remedialAction,
      };
    }

    const limit = Math.min(25, Math.max(1, params?.limit ?? 12));
    const headers = { Authorization: `Bearer ${this.accessToken}` };

    const tryFetch = async (fields: string, targetPath = encodeURIComponent(this.accountId)) => {
      const url = new URL(`${this.apiBase}/${targetPath}/media`);
      url.searchParams.set("fields", fields);
      url.searchParams.set("limit", String(limit));
      const res = await fetch(url.toString(), { headers });
      const json = (await res.json()) as {
        data?: Array<{
          id?: string;
          caption?: string;
          media_type?: string;
          media_url?: string;
          thumbnail_url?: string;
          permalink?: string;
          timestamp?: string;
          like_count?: number;
          comments_count?: number;
        }>;
        error?: InstagramGraphErrorPayload;
      };
      if (res.ok && Array.isArray(json.data)) {
        const posts: InstagramMediaItem[] = json.data
          .filter((m): m is NonNullable<typeof json.data>[number] & { id: string } => Boolean(m.id))
          .map((m) => {
            const isVideo = m.media_type === "VIDEO" || m.media_type === "REELS";
            const mediaUrl = m.thumbnail_url || m.media_url;
            return {
              id: m.id,
              caption: (m.caption ?? "").trim(),
              mediaType: isVideo ? "video" : "image",
              ...(mediaUrl ? { mediaUrl } : {}),
              ...(m.permalink ? { permalink: m.permalink } : {}),
              ...(m.timestamp ? { timestamp: m.timestamp } : {}),
              ...(typeof m.like_count === "number" ? { likes: m.like_count } : {}),
              ...(typeof m.comments_count === "number" ? { commentsCount: m.comments_count } : {}),
            };
          });
        return { ok: true as const, posts };
      }
      return {
        ok: false as const,
        posts: [] as InstagramMediaItem[],
        ...(json.error?.message ? { error: json.error.message } : {}),
        ...(json.error ? { graphError: json.error } : {}),
      };
    };

    try {
      const richFields =
        "id,caption,media_type,media_url,thumbnail_url,permalink,timestamp,like_count,comments_count";
      const rich = await tryFetch(richFields);
      if (rich.ok) return rich;

      const minimal = await tryFetch("id,caption,timestamp");
      if (minimal.ok) return minimal;

      // Direct Instagram Login tokens always resolve the connected account via /me/media,
      // even if a legacy connection stored the app-scoped id instead of user_id.
      let lastRes = minimal;
      if (this.provider === "instagram_login") {
        const meRich = await tryFetch(richFields, "me");
        if (meRich.ok) return meRich;
        const meMinimal = await tryFetch("id,caption,timestamp", "me");
        if (meMinimal.ok) return meMinimal;
        lastRes = meMinimal;
      }

      const graphError =
        lastRes.graphError || minimal.graphError || rich.graphError;
      const fallbackAction =
        this.provider === "instagram_login"
          ? "Reconnect Instagram (Direct Login) in Settings > Channels with instagram_business_basic and instagram_business_manage_comments, and confirm this account is added as an Instagram Tester while the app is in Development mode."
          : "Reconnect Instagram in Settings > Channels with instagram_basic, instagram_manage_comments, pages_show_list, and pages_read_engagement, and confirm the Instagram account is linked to your Facebook Page.";
      const errMeta = buildPermissionErrorFields({
        graphError,
        capability: this.provider === "instagram_login" ? "ig_direct_connect" : "ig_fb_connect",
        fallbackAction,
      });
      return {
        ok: false,
        posts: [],
        ...(lastRes.error || minimal.error || rich.error
          ? { error: lastRes.error || minimal.error || rich.error }
          : {}),
        ...(graphError ? { graphError } : {}),
        ...errMeta,
      };
    } catch {
      return {
        ok: false,
        posts: [],
        code: "graph_unreachable",
        error: `Could not reach ${this.host} to read Instagram media.`,
      };
    }
  }

  async publishMedia(params: {
    caption: string;
    mediaType: "image" | "video";
    mediaUrls: string[];
  }): Promise<InstagramPublishResult> {
    const binding = this.validateBinding();
    if (!binding.ok) {
      return {
        ok: false,
        code: binding.code,
        error: binding.error,
        remedialAction: binding.remedialAction,
      };
    }

    const capId = this.provider === "instagram_login" ? "ig_direct_publishing" : "ig_fb_publishing";
    const capCheck = this.checkCap("publishing");
    if (!capCheck.allowed) {
      return {
        ok: false,
        code: capCheck.details.code,
        error: capCheck.details.error,
        missingPermissions: capCheck.details.missingPermissions,
        reconnectUrl: capCheck.details.reconnectUrl,
        remedialAction: capCheck.details.remedialAction,
      };
    }

    if (params.mediaUrls.length === 0) {
      return {
        ok: false,
        error:
          "Instagram requires an image or video to publish (text-only posts are not supported).",
      };
    }

    const headers = {
      Authorization: `Bearer ${this.accessToken}`,
      "content-type": "application/json",
    };

    try {
      let creationId: string | undefined;

      if (params.mediaType === "image" && params.mediaUrls.length > 1) {
        const childIds: string[] = [];
        for (const imgUrl of params.mediaUrls.slice(0, 10)) {
          const childRes = await fetch(
            `${this.apiBase}/${encodeURIComponent(this.accountId)}/media`,
            {
              method: "POST",
              headers,
              body: JSON.stringify({
                image_url: imgUrl,
                is_carousel_item: true,
              }),
            },
          );
          const childJson = (await childRes.json()) as {
            id?: string;
            error?: InstagramGraphErrorPayload;
          };
          if (!childRes.ok || !childJson.id) {
            const errMeta = buildPermissionErrorFields({
              graphError: childJson.error,
              capability: capId,
              fallbackAction: "Reconnect Instagram with consent to grant publishing permissions.",
            });
            return {
              ok: false,
              error:
                childJson.error?.message ||
                "Instagram could not prepare one of the carousel images.",
              ...(childJson.error ? { graphError: childJson.error } : {}),
              ...errMeta,
            };
          }
          childIds.push(childJson.id);
        }

        const createCarouselContainer = async () => {
          const res = await fetch(`${this.apiBase}/${encodeURIComponent(this.accountId)}/media`, {
            method: "POST",
            headers,
            body: JSON.stringify({
              media_type: "CAROUSEL",
              children: childIds,
              caption: params.caption,
            }),
          });
          const json = (await res.json()) as {
            id?: string;
            error?: InstagramGraphErrorPayload;
          };
          return { res, json };
        };

        let { res: carouselRes, json: carouselJson } = await createCarouselContainer();
        for (const delayMs of [1500, 2500, 3500, 4500, 5000, 5000]) {
          if (carouselRes.ok && carouselJson.id) break;
          if (!isInstagramContainerNotReadyError(carouselJson.error)) break;
          await new Promise((r) => setTimeout(r, delayMs));
          ({ res: carouselRes, json: carouselJson } = await createCarouselContainer());
        }

        if (!carouselRes.ok || !carouselJson.id) {
          const errMeta = buildPermissionErrorFields({
            graphError: carouselJson.error,
            capability: capId,
            fallbackAction: "Reconnect Instagram with consent to grant publishing permissions.",
          });
          const carouselDetail = carouselJson.error?.error_user_msg?.trim();
          return {
            ok: false,
            error: isInstagramContainerNotReadyError(carouselJson.error)
              ? carouselDetail
                ? `Instagram is still processing one of the carousel images (${carouselDetail}). Wait a few seconds and click Publish again.`
                : "Instagram is still processing one of the carousel images. Wait a few seconds and try publishing again."
              : carouselJson.error?.message ||
                "Instagram could not create the multi-photo carousel container.",
            ...(carouselJson.error ? { graphError: carouselJson.error } : {}),
            ...errMeta,
          };
        }
        creationId = carouselJson.id;
      } else {
        const createBody =
          params.mediaType === "video"
            ? {
                media_type: "REELS",
                video_url: params.mediaUrls[0],
                caption: params.caption,
              }
            : {
                image_url: params.mediaUrls[0],
                caption: params.caption,
              };

        const createRes = await fetch(
          `${this.apiBase}/${encodeURIComponent(this.accountId)}/media`,
          {
            method: "POST",
            headers,
            body: JSON.stringify(createBody),
          },
        );
        const createJson = (await createRes.json()) as {
          id?: string;
          error?: InstagramGraphErrorPayload;
        };
        if (!createRes.ok || !createJson.id) {
          const errMeta = buildPermissionErrorFields({
            graphError: createJson.error,
            capability: capId,
            fallbackAction: "Reconnect Instagram with consent to grant publishing permissions.",
          });
          return {
            ok: false,
            error:
              createJson.error?.message ||
              `Instagram could not prepare the media container. Confirm ${this.provider === "instagram_login" ? "instagram_business_content_publish" : "instagram_content_publish"} permission.`,
            ...(createJson.error ? { graphError: createJson.error } : {}),
            ...errMeta,
          };
        }
        creationId = createJson.id;
      }

      const attemptPublish = async () => {
        const res = await fetch(
          `${this.apiBase}/${encodeURIComponent(this.accountId)}/media_publish`,
          {
            method: "POST",
            headers,
            body: JSON.stringify({ creation_id: creationId }),
          },
        );
        const json = (await res.json()) as {
          id?: string;
          error?: InstagramGraphErrorPayload;
        };
        return { res, json };
      };

      const checkContainerStatus = async (): Promise<{
        statusCode?: string | undefined;
        status?: string | undefined;
      }> => {
        try {
          const statusRes = await fetch(
            `${this.apiBase}/${encodeURIComponent(creationId!)}?fields=status_code,status`,
            {
              method: "GET",
              headers: { Authorization: `Bearer ${this.accessToken}` },
            },
          );
          if (!statusRes.ok) return {};
          const statusJson = (await statusRes.json()) as {
            status_code?: string;
            status?: string;
          };
          return {
            statusCode: statusJson.status_code?.trim().toUpperCase(),
            status: statusJson.status?.trim(),
          };
        } catch {
          return {};
        }
      };

      let { res: publishRes, json: publishJson } = await attemptPublish();

      if (!publishRes.ok && isInstagramContainerNotReadyError(publishJson.error)) {
        const retryDelaysMs =
          params.mediaType === "video"
            ? [1500, 2500, 3500, 4500, 5000, 6000, 6000, 6000, 6000, 6000]
            : [1200, 2000, 3000, 3500, 4000, 4500, 5000, 5000, 5000];

        for (let i = 0; i < retryDelaysMs.length; i++) {
          const delayMs = retryDelaysMs[i]!;
          const isLastAttempt = i === retryDelaysMs.length - 1;
          await new Promise((r) => setTimeout(r, delayMs));

          const container = await checkContainerStatus();
          if (container.statusCode === "ERROR" || container.statusCode === "EXPIRED") {
            return {
              ok: false,
              error: formatInstagramContainerError(
                container.status,
                container.statusCode === "EXPIRED"
                  ? "Instagram's media upload expired before publishing."
                  : "Instagram rejected this media file while processing it.",
              ),
              ...(publishJson.error ? { graphError: publishJson.error } : {}),
            };
          }
          if (container.statusCode === "IN_PROGRESS" && !isLastAttempt) {
            continue;
          }

          ({ res: publishRes, json: publishJson } = await attemptPublish());
          if (publishRes.ok && publishJson.id) break;
          if (!isInstagramContainerNotReadyError(publishJson.error)) break;
        }
      }

      if (!publishRes.ok || !publishJson.id) {
        const errMeta = buildPermissionErrorFields({
          graphError: publishJson.error,
          capability: capId,
          fallbackAction: "Reconnect Instagram with consent to grant publishing permissions.",
        });
        const pendingDetail = publishJson.error?.error_user_msg?.trim();
        const friendlyError = isInstagramContainerNotReadyError(publishJson.error)
          ? pendingDetail
            ? `Instagram is still processing this media (${pendingDetail}). Wait a few seconds and click Publish again.`
            : "Instagram is still processing this media and wasn't ready to publish it yet. Wait a few seconds and try again."
          : publishJson.error?.message ||
            "Instagram created the media container but publish failed.";
        return {
          ok: false,
          error: friendlyError,
          ...(publishJson.error ? { graphError: publishJson.error } : {}),
          ...errMeta,
        };
      }

      return {
        ok: true,
        remotePostId: publishJson.id,
        publishedAt: new Date().toISOString(),
      };
    } catch {
      return {
        ok: false,
        code: "graph_unreachable",
        error: "Could not reach Instagram Graph API to publish post.",
      };
    }
  }

  async listComments(params: {
    mediaId: string;
    limit?: number | undefined;
  }): Promise<InstagramCommentsListResult> {
    const binding = this.validateBinding();
    if (!binding.ok) {
      return {
        ok: false,
        comments: [],
        code: binding.code,
        error: binding.error,
        remedialAction: binding.remedialAction,
      };
    }

    const capId = this.provider === "instagram_login" ? "ig_direct_comments" : "ig_fb_comments";
    const capCheck = this.checkCap("comments");
    if (!capCheck.allowed) {
      return {
        ok: false,
        comments: [],
        code: capCheck.details.code,
        error: capCheck.details.error,
        remedialAction: capCheck.details.remedialAction,
      };
    }

    const headers = { Authorization: `Bearer ${this.accessToken}` };
    const cleanMediaId = encodeURIComponent(params.mediaId);
    const limit = Math.min(50, Math.max(1, params.limit ?? 25));

    const tryComments = async (fields: string) => {
      const url = new URL(`${this.apiBase}/${cleanMediaId}/comments`);
      url.searchParams.set("fields", fields);
      url.searchParams.set("limit", String(limit));
      const res = await fetch(url.toString(), { headers });
      const json = (await res.json()) as {
        data?: Array<{
          id?: string;
          text?: string;
          timestamp?: string;
          username?: string;
          parent_id?: string;
          from?: { id?: string; username?: string };
        }>;
        error?: InstagramGraphErrorPayload;
      };
      if (res.ok && Array.isArray(json.data)) {
        const comments: InstagramCommentItem[] = json.data
          .filter((c) => Boolean(c.id && (c.text ?? "").trim()))
          .map((c) => ({
            id: c.id!,
            text: (c.text ?? "").trim(),
            ...(c.timestamp ? { timestamp: c.timestamp } : {}),
            ...(c.from?.id ? { senderId: c.from.id } : {}),
            ...(c.from?.username || c.username
              ? { username: (c.from?.username || c.username)! }
              : {}),
            isReply: Boolean(c.parent_id),
          }));
        return { ok: true as const, comments };
      }
      return {
        ok: false as const,
        comments: [] as InstagramCommentItem[],
        ...(json.error?.message ? { error: json.error.message } : {}),
        ...(json.error ? { graphError: json.error } : {}),
      };
    };

    try {
      const withFrom = await tryComments("id,text,timestamp,username,from{id,username},parent_id");
      if (withFrom.ok) return withFrom;

      const minimal = await tryComments("id,text,timestamp,username,parent_id");
      if (minimal.ok) return minimal;

      const graphError = minimal.graphError || withFrom.graphError;
      const errMeta = buildPermissionErrorFields({
        graphError,
        capability: capId,
        fallbackAction: "Reconnect Instagram to grant comment moderation permissions.",
      });
      return {
        ok: false,
        comments: [],
        ...(minimal.error || withFrom.error ? { error: minimal.error || withFrom.error } : {}),
        ...(graphError ? { graphError } : {}),
        ...errMeta,
      };
    } catch {
      return {
        ok: false,
        comments: [],
        code: "graph_unreachable",
        error: `Could not reach ${this.host} to sync Instagram comments.`,
      };
    }
  }

  async listCommentReplies(params: {
    commentId: string;
    limit?: number | undefined;
  }): Promise<InstagramCommentsListResult> {
    const binding = this.validateBinding();
    if (!binding.ok) {
      return {
        ok: false,
        comments: [],
        code: binding.code,
        error: binding.error,
        remedialAction: binding.remedialAction,
      };
    }

    const capCheck = this.checkCap("comments");
    if (!capCheck.allowed) {
      return {
        ok: false,
        comments: [],
        code: capCheck.details.code,
        error: capCheck.details.error,
        remedialAction: capCheck.details.remedialAction,
      };
    }

    const headers = { Authorization: `Bearer ${this.accessToken}` };
    const cleanCommentId = encodeURIComponent(params.commentId.trim());
    const limit = Math.min(50, Math.max(1, params.limit ?? 25));

    const tryReplies = async (fields: string) => {
      const url = new URL(`${this.apiBase}/${cleanCommentId}/replies`);
      url.searchParams.set("fields", fields);
      url.searchParams.set("limit", String(limit));
      const res = await fetch(url.toString(), { headers });
      const json = (await res.json()) as {
        data?: Array<{
          id?: string;
          text?: string;
          timestamp?: string;
          username?: string;
          from?: { id?: string; username?: string };
        }>;
        error?: InstagramGraphErrorPayload;
      };
      if (res.ok && Array.isArray(json.data)) {
        const comments: InstagramCommentItem[] = json.data
          .filter((c) => Boolean(c.id && (c.text ?? "").trim()))
          .map((c) => ({
            id: c.id!,
            text: (c.text ?? "").trim(),
            ...(c.timestamp ? { timestamp: c.timestamp } : {}),
            ...(c.from?.id ? { senderId: c.from.id } : {}),
            ...(c.from?.username || c.username
              ? { username: (c.from?.username || c.username)! }
              : {}),
            isReply: true,
          }));
        return { ok: true as const, comments };
      }
      return {
        ok: false as const,
        comments: [] as InstagramCommentItem[],
        ...(json.error?.message ? { error: json.error.message } : {}),
        ...(json.error ? { graphError: json.error } : {}),
      };
    };

    try {
      const withFrom = await tryReplies("id,text,timestamp,username,from{id,username}");
      if (withFrom.ok) return withFrom;
      const minimal = await tryReplies("id,text,timestamp,username");
      if (minimal.ok) return minimal;
      const graphError = minimal.graphError || withFrom.graphError;
      return {
        ok: false,
        comments: [],
        ...(minimal.error || withFrom.error ? { error: minimal.error || withFrom.error } : {}),
        ...(graphError ? { graphError } : {}),
      };
    } catch {
      return {
        ok: false,
        comments: [],
        code: "graph_unreachable",
        error: `Could not reach ${this.host} to load comment replies.`,
      };
    }
  }

  async replyToComment(params: {
    commentId: string;
    message: string;
  }): Promise<InstagramActionResult> {
    const binding = this.validateBinding();
    if (!binding.ok) {
      return {
        ok: false,
        code: binding.code,
        error: binding.error,
        remedialAction: binding.remedialAction,
      };
    }

    const capId = this.provider === "instagram_login" ? "ig_direct_comments" : "ig_fb_comments";
    const capCheck = this.checkCap("comments");
    if (!capCheck.allowed) {
      return {
        ok: false,
        code: capCheck.details.code,
        error: capCheck.details.error,
        missingPermissions: capCheck.details.missingPermissions,
        reconnectUrl: capCheck.details.reconnectUrl,
        remedialAction: capCheck.details.remedialAction,
      };
    }

    const endpoint = `${this.apiBase}/${encodeURIComponent(params.commentId)}/replies`;
    try {
      const formBody = new URLSearchParams({ message: params.message.trim() }).toString();
      const res = await fetch(endpoint, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.accessToken}`,
          "content-type": "application/x-www-form-urlencoded",
        },
        body: formBody,
      });
      const json = (await res.json().catch(() => ({}))) as {
        id?: string;
        error?: InstagramGraphErrorPayload;
      };
      if (res.ok && !json.error) {
        return {
          ok: true,
          endpointUsed: endpoint,
          ...(json.id ? { messageId: json.id } : {}),
        };
      }
      const errMsg = json.error?.message || "Instagram comment reply failed.";
      const lowerMsg = errMsg.toLowerCase();
      const defaultAction =
        json.error?.code === 2 || lowerMsg.includes("spam")
          ? "Edit the reply wording slightly and avoid sending identical comment replies back-to-back."
          : json.error?.code === 100
            ? "Confirm this is a valid, non-deleted comment ID on your connected Instagram media (Live video comments cannot receive public replies)."
            : "Reconnect Instagram to grant comment moderation permissions.";
      const errMeta = buildPermissionErrorFields({
        graphError: json.error,
        capability: capId,
        fallbackAction: defaultAction,
      });
      return {
        ok: false,
        endpointUsed: endpoint,
        error: errMsg,
        ...(json.error ? { graphError: json.error } : {}),
        ...(errMeta.code ? {} : { remedialAction: defaultAction }),
        ...errMeta,
      };
    } catch {
      return {
        ok: false,
        endpointUsed: endpoint,
        code: "graph_unreachable",
        error: `Could not reach ${this.host} Instagram comment API.`,
      };
    }
  }

  async sendDirectMessage(params: {
    recipientId?: string | undefined;
    commentId?: string | undefined;
    preferRecipientIdFirst?: boolean | undefined;
    text?: string | undefined;
    mediaUrl?: string | undefined;
    mediaKind?: "image" | "video" | "audio" | undefined;
  }): Promise<InstagramActionResult> {
    const binding = this.validateBinding();
    if (!binding.ok) {
      return {
        ok: false,
        code: binding.code,
        error: binding.error,
        remedialAction: binding.remedialAction,
      };
    }

    const capId = this.provider === "instagram_login" ? "ig_direct_messaging" : "ig_fb_messaging";
    const capCheck = this.checkCap("messaging");
    if (!capCheck.allowed) {
      return {
        ok: false,
        code: capCheck.details.code,
        error: capCheck.details.error,
        missingPermissions: capCheck.details.missingPermissions,
        reconnectUrl: capCheck.details.reconnectUrl,
        remedialAction: capCheck.details.remedialAction,
      };
    }

    const cleanCommentId = params.commentId?.trim() || "";
    const cleanRecipientId = params.recipientId?.trim() || "";
    if (!cleanCommentId && !cleanRecipientId) {
      return {
        ok: false,
        error: "Instagram recipient ID or comment ID is required to send a DM.",
      };
    }

    const messagePayload: Record<string, unknown> = params.mediaUrl?.trim()
      ? {
          attachment: {
            type:
              params.mediaKind === "video"
                ? "video"
                : params.mediaKind === "audio"
                  ? "audio"
                  : "image",
            payload: { url: params.mediaUrl.trim() },
          },
        }
      : { text: (params.text || "").trim() };

    const headers = {
      Authorization: `Bearer ${this.accessToken}`,
      "content-type": "application/json",
    };

    const attemptSend = async (endpoint: string, recipient: Record<string, string>) => {
      const res = await fetch(endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify({
          recipient,
          message: messagePayload,
        }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        message_id?: string;
        id?: string;
        recipient_id?: string;
        error?: InstagramGraphErrorPayload;
      };
      const messageId = (json.message_id || json.id || "").trim() || undefined;
      if (res.ok && !json.error && (messageId || json.recipient_id)) {
        return {
          ok: true as const,
          endpointUsed: endpoint,
          ...(messageId ? { messageId } : {}),
          ...(json.recipient_id ? { recipientId: json.recipient_id } : {}),
        };
      }
      return {
        ok: false as const,
        endpointUsed: endpoint,
        graphError: json.error,
        error:
          json.error?.message ||
          (res.ok
            ? "Instagram API accepted the request without returning a message ID (delivery not confirmed)."
            : "Instagram DM delivery failed."),
      };
    };

    try {
      const attempts: Array<{ endpoint: string; recipient: Record<string, string> }> = [];
      const pushCommentAttempts = () => {
        if (!cleanCommentId) return;
        attempts.push({ endpoint: this.dmEndpointUrl, recipient: { comment_id: cleanCommentId } });
        if (this.provider === "meta" && this.linkedPageId && this.linkedPageId !== this.accountId) {
          attempts.push({
            endpoint: `${FB_GRAPH_BASE}/${encodeURIComponent(this.linkedPageId)}/messages`,
            recipient: { comment_id: cleanCommentId },
          });
        } else if (this.provider === "instagram_login" && this.accountId) {
          attempts.push({
            endpoint: `${IG_GRAPH_BASE}/${encodeURIComponent(this.accountId)}/messages`,
            recipient: { comment_id: cleanCommentId },
          });
        }
      };
      const pushRecipientAttempts = () => {
        if (!cleanRecipientId) return;
        attempts.push({ endpoint: this.dmEndpointUrl, recipient: { id: cleanRecipientId } });
        if (this.provider === "meta" && this.linkedPageId && this.linkedPageId !== this.accountId) {
          attempts.push({
            endpoint: `${FB_GRAPH_BASE}/${encodeURIComponent(this.linkedPageId)}/messages`,
            recipient: { id: cleanRecipientId },
          });
        }
      };
      if (params.preferRecipientIdFirst && cleanRecipientId) {
        pushRecipientAttempts();
        pushCommentAttempts();
      } else {
        pushCommentAttempts();
        pushRecipientAttempts();
      }

      let primaryFailure: {
        endpointUsed: string;
        graphError?: InstagramGraphErrorPayload | undefined;
        error: string;
      } | null = null;

      for (let idx = 0; idx < attempts.length; idx++) {
        const attempt = attempts[idx]!;
        const outcome = await attemptSend(attempt.endpoint, attempt.recipient);
        if (outcome.ok) {
          return {
            ok: true,
            endpointUsed: outcome.endpointUsed,
            ...(outcome.messageId ? { messageId: outcome.messageId } : {}),
            ...(outcome.recipientId ? { recipientId: outcome.recipientId } : {}),
          };
        }
        if (!primaryFailure) {
          primaryFailure = outcome;
        }
        // Stop retrying immediately if token is invalid/revoked/expired
        const classified = outcome.graphError ? classifyMetaGraphError(outcome.graphError) : null;
        if (classified?.tokenStatus) {
          break;
        }
      }

      const finalFailure = primaryFailure!;
      const gErr = finalFailure.graphError;
      const lowerErrMsg = (gErr?.message || finalFailure.error || "").toLowerCase();
      const isConnectedToolsDisabled =
        gErr?.error_subcode === 2534041 ||
        lowerErrMsg.includes("disabled access to instagram direct messages") ||
        lowerErrMsg.includes("connected tools");
      const isMissingIgMessagesPerm =
        gErr?.code === 230 || lowerErrMsg.includes("instagram_manage_messages");
      const fallbackAction = isConnectedToolsDisabled
        ? "In Instagram mobile app, go to Settings > Messages and story replies > Message controls > Connected Tools and enable 'Allow access to messages'."
        : gErr?.error_subcode === 2534025 || gErr?.error_subcode === 2534022
          ? "Instagram allows only 1 Private Reply per comment within 7 days of the comment. Copy the DM and send manually once the buyer replies."
          : isMissingIgMessagesPerm
            ? "Disconnect and reconnect Instagram in Settings > Channels so Meta issues a new token with instagram_manage_messages. If using a Login for Business Configuration, confirm instagram_manage_messages is included in it, and ensure the Meta app is Live (with Advanced Access) or the recipient is an app Tester/Developer."
            : "Reconnect Instagram to grant DM messaging permissions and confirm Connected Tools access is turned on.";
      const errMeta = buildPermissionErrorFields({
        graphError: gErr,
        capability: capId,
        fallbackAction,
      });
      return {
        ok: false,
        endpointUsed: finalFailure.endpointUsed,
        error: finalFailure.error,
        ...(gErr ? { graphError: gErr } : {}),
        ...(errMeta.code ? {} : { remedialAction: fallbackAction }),
        ...errMeta,
      };
    } catch {
      return {
        ok: false,
        endpointUsed: this.dmEndpointUrl,
        code: "graph_unreachable",
        error: `Could not reach ${this.host} Instagram Messaging API.`,
      };
    }
  }

  async subscribeWebhooks(params?: {
    fields?: readonly string[] | undefined;
    overrideAccessToken?: string | undefined;
  }): Promise<InstagramActionResult> {
    const token = (params?.overrideAccessToken || this.accessToken).trim();
    if (!this.accountId || !token) {
      return {
        ok: false,
        code: "meta_channel_disconnected",
        error: "Instagram account ID or token missing for webhook subscription.",
      };
    }

    const fields = (
      params?.fields && params.fields.length > 0
        ? params.fields
        : this.provider === "instagram_login"
          ? ["comments", "messages", "messaging_postbacks", "mentions"]
          : ["comments", "messages", "messaging_postbacks"]
    ).join(",");

    const endpoint = `${this.apiBase}/${encodeURIComponent(this.accountId)}/subscribed_apps?subscribed_fields=${encodeURIComponent(fields)}`;
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      const json = (await res.json().catch(() => ({}))) as {
        success?: boolean;
        error?: InstagramGraphErrorPayload;
      };
      if (res.ok && json.success !== false) {
        return { ok: true, endpointUsed: endpoint };
      }
      return {
        ok: false,
        endpointUsed: endpoint,
        error:
          json.error?.message ||
          `Instagram webhook subscription on ${this.host} returned HTTP ${res.status}.`,
        ...(json.error ? { graphError: json.error } : {}),
      };
    } catch {
      return {
        ok: false,
        endpointUsed: endpoint,
        code: "graph_unreachable",
        error: `Could not reach ${this.host} to subscribe Instagram webhooks.`,
      };
    }
  }

  async getInsights(params?: {
    metric?: string | undefined;
    period?: string | undefined;
  }): Promise<InstagramInsightsResult> {
    const binding = this.validateBinding();
    if (!binding.ok) {
      return {
        ok: false,
        provider: this.provider,
        host: this.host,
        metrics: [],
        code: binding.code,
        error: binding.error,
        remedialAction: binding.remedialAction,
      };
    }

    const insightsScope =
      this.provider === "instagram_login"
        ? "instagram_business_manage_insights"
        : "instagram_manage_insights";
    const insightsCap =
      this.provider === "instagram_login" ? "ig_direct_insights" : "ig_fb_insights";

    const capCheck = this.checkCap("insights");
    if (!capCheck.allowed) {
      return {
        ok: false,
        provider: this.provider,
        host: this.host,
        metrics: [],
        code: capCheck.details.code,
        error: capCheck.details.error,
        missingPermissions: capCheck.details.missingPermissions,
        reconnectUrl: capCheck.details.reconnectUrl,
        remedialAction: capCheck.details.remedialAction,
      };
    }

    // Opt-in insights strictly requires explicit entitlement in grantedScopes when recorded.
    if (this.grantedScopes.length === 0 || !this.grantedScopes.includes(insightsScope)) {
      return {
        ok: false,
        provider: this.provider,
        host: this.host,
        metrics: [],
        code: "meta_permission_missing",
        error: `Instagram Insights requires the opt-in '${insightsScope}' permission on this ${this.provider === "instagram_login" ? "Direct Login" : "Facebook Login"} connection.`,
        missingPermissions: [insightsScope],
        reconnectUrl: buildMetaReconnectUrl("instagram", [insightsCap]),
        remedialAction: `Opt in to Instagram Insights (${insightsScope}) in Settings > Channels > Permissions when entitled.`,
      };
    }

    const metric = params?.metric || "reach,profile_views";
    const period = params?.period || "day";
    const url = new URL(`${this.apiBase}/${encodeURIComponent(this.accountId)}/insights`);
    url.searchParams.set("metric", metric);
    url.searchParams.set("period", period);

    try {
      const res = await fetch(url.toString(), {
        headers: { Authorization: `Bearer ${this.accessToken}` },
      });
      const json = (await res.json()) as {
        data?: Array<{
          name?: string;
          period?: string;
          title?: string;
          description?: string;
          total_value?: { value?: number };
          values?: Array<{ value?: number }>;
        }>;
        error?: InstagramGraphErrorPayload;
      };
      if (!res.ok || !Array.isArray(json.data)) {
        const errMeta = buildPermissionErrorFields({
          graphError: json.error,
          capability: insightsCap,
          fallbackAction: `Verify ${insightsScope} entitlement and reconnect Instagram.`,
        });
        return {
          ok: false,
          provider: this.provider,
          host: this.host,
          metrics: [],
          error: json.error?.message || "Instagram Insights endpoint returned an error.",
          ...(json.error ? { graphError: json.error } : {}),
          ...errMeta,
        };
      }

      const metrics: InstagramInsightsMetric[] = json.data.map((m) => {
        const latestVal =
          typeof m.total_value?.value === "number"
            ? m.total_value.value
            : Array.isArray(m.values) && m.values.length > 0
              ? Number(m.values[m.values.length - 1]?.value ?? 0)
              : null;
        return {
          name: m.name || "metric",
          period: m.period || period,
          ...(m.title ? { title: m.title } : {}),
          ...(m.description ? { description: m.description } : {}),
          value: typeof latestVal === "number" && Number.isFinite(latestVal) ? latestVal : null,
        };
      });

      return {
        ok: true,
        provider: this.provider,
        host: this.host,
        metrics,
      };
    } catch {
      return {
        ok: false,
        provider: this.provider,
        host: this.host,
        metrics: [],
        code: "graph_unreachable",
        error: `Could not reach ${this.host} Insights endpoint.`,
      };
    }
  }

  async refreshToken(): Promise<InstagramTokenRefreshResult> {
    if (this.provider !== "instagram_login") {
      return {
        ok: false,
        refreshed: false,
        code: "unsupported_for_facebook_login",
        error:
          "Facebook Login Instagram connections renew via Facebook OAuth reauthorization rather than ig_refresh_token.",
        remedialAction: "Use Reconnect via Facebook Login in Settings > Channels if expired.",
      };
    }

    const binding = this.validateBinding();
    if (!binding.ok) {
      return {
        ok: false,
        refreshed: false,
        code: binding.code,
        error: binding.error,
        remedialAction: binding.remedialAction,
      };
    }

    try {
      const refreshUrl = new URL(`${IG_GRAPH_HOST}/refresh_access_token`);
      refreshUrl.searchParams.set("grant_type", "ig_refresh_token");
      refreshUrl.searchParams.set("access_token", this.accessToken);
      const res = await fetch(refreshUrl.toString());
      const json = (await res.json()) as {
        access_token?: string;
        token_type?: string;
        expires_in?: number;
        error?: InstagramGraphErrorPayload;
      };
      if (!res.ok || !json.access_token) {
        const classified = json.error ? classifyMetaGraphError(json.error) : null;
        return {
          ok: false,
          refreshed: false,
          code:
            classified?.tokenStatus === "revoked"
              ? "meta_token_revoked"
              : classified?.tokenStatus === "expired"
                ? "meta_token_expired"
                : "refresh_failed",
          error:
            json.error?.message ||
            "Direct Instagram Login token could not be refreshed. Reconnect your Instagram account.",
          remedialAction: "Reconnect via Direct Instagram Login in Settings > Channels.",
          ...(json.error ? { graphError: json.error } : {}),
        };
      }

      const nowIso = new Date().toISOString();
      const expiresSec =
        typeof json.expires_in === "number" && json.expires_in > 0 ? json.expires_in : 5184000;
      const tokenExpiresAt = new Date(Date.now() + expiresSec * 1000).toISOString();
      return {
        ok: true,
        refreshed: true,
        accessToken: json.access_token.trim(),
        tokenRef: computeInstagramTokenRef(json.access_token.trim(), "instagram_login"),
        tokenExpiresAt,
        lastTokenRefreshAt: nowIso,
      };
    } catch {
      return {
        ok: false,
        refreshed: false,
        code: "graph_unreachable",
        error: "Could not reach graph.instagram.com/refresh_access_token.",
        remedialAction: "Retry token refresh or reconnect Instagram.",
      };
    }
  }
}

export class InstagramFacebookAdapter extends BaseInstagramAdapter {
  constructor(channel: TenantInstagramChannel) {
    super({ provider: "meta", channel });
  }
}

export class InstagramDirectAdapter extends BaseInstagramAdapter {
  constructor(channel: TenantInstagramChannel) {
    super({ provider: "instagram_login", channel });
  }
}

export function createInstagramAdapter(channel: TenantInstagramChannel): InstagramProviderAdapter {
  return channel.authProvider === "instagram_login"
    ? new InstagramDirectAdapter(channel)
    : new InstagramFacebookAdapter(channel);
}

/**
 * Sends a Facebook Page Messenger DM or Private Comment Reply via the Page-specific
 * `https://graph.facebook.com/v21.0/{pageId}/messages` endpoint (never `/me/messages`).
 */
export async function sendFacebookPageMessengerMessage(params: {
  pageId: string;
  pageAccessToken: string;
  recipientId?: string | undefined;
  commentId?: string | undefined;
  preferRecipientIdFirst?: boolean | undefined;
  text?: string | undefined;
  mediaUrl?: string | undefined;
  mediaKind?: "image" | "video" | "audio" | undefined;
}): Promise<InstagramActionResult> {
  const pageId = params.pageId.trim();
  const token = params.pageAccessToken.trim();
  if (!pageId || !token) {
    return {
      ok: false,
      code: "meta_channel_disconnected",
      error: "Facebook Page ID or Page access token is missing.",
      remedialAction: "Connect your Facebook Page in Settings > Channels.",
    };
  }

  const tokenCheck = validateMetaTokenFamily({ provider: "meta", accessToken: token });
  if (!tokenCheck.ok) {
    return {
      ok: false,
      code: tokenCheck.code,
      error: tokenCheck.reason,
      remedialAction: tokenCheck.remedialAction,
    };
  }

  const cleanCommentId = params.commentId?.trim() || "";
  const cleanRecipientId = params.recipientId?.trim() || "";
  if (!cleanCommentId && !cleanRecipientId) {
    return {
      ok: false,
      error: "Facebook Messenger recipient ID or comment ID is required.",
    };
  }

  const endpoint = `${FB_GRAPH_BASE}/${encodeURIComponent(pageId)}/messages`;
  const messagePayload: Record<string, unknown> = params.mediaUrl?.trim()
    ? {
        attachment: {
          type:
            params.mediaKind === "video"
              ? "video"
              : params.mediaKind === "audio"
                ? "audio"
                : "image",
          payload: { url: params.mediaUrl.trim() },
        },
      }
    : { text: (params.text || "").trim() };

  const attemptFbSend = async (recipient: Record<string, string>) => {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        recipient,
        message: messagePayload,
      }),
    });
    const json = (await res.json().catch(() => ({}))) as {
      message_id?: string;
      id?: string;
      recipient_id?: string;
      error?: InstagramGraphErrorPayload;
    };
    const messageId = (json.message_id || json.id || "").trim() || undefined;
    if (res.ok && !json.error && (messageId || json.recipient_id)) {
      return {
        ok: true as const,
        ...(messageId ? { messageId } : {}),
        ...(json.recipient_id ? { recipientId: json.recipient_id } : {}),
      };
    }
    return {
      ok: false as const,
      graphError: json.error,
      error:
        json.error?.message ||
        (res.ok
          ? "Facebook Messenger accepted the request without confirming a message ID."
          : "Facebook Messenger API rejected this message."),
    };
  };

  try {
    const candidates: Array<Record<string, string>> = [];
    if (params.preferRecipientIdFirst && cleanRecipientId) {
      candidates.push({ id: cleanRecipientId });
      if (cleanCommentId) candidates.push({ comment_id: cleanCommentId });
    } else {
      if (cleanCommentId) candidates.push({ comment_id: cleanCommentId });
      if (cleanRecipientId) candidates.push({ id: cleanRecipientId });
    }

    let primaryFailure: {
      graphError?: InstagramGraphErrorPayload | undefined;
      error: string;
    } | null = null;

    for (const recipient of candidates) {
      const outcome = await attemptFbSend(recipient);
      if (outcome.ok) {
        return {
          ok: true,
          endpointUsed: endpoint,
          ...(outcome.messageId ? { messageId: outcome.messageId } : {}),
          ...(outcome.recipientId ? { recipientId: outcome.recipientId } : {}),
        };
      }
      if (!primaryFailure) primaryFailure = outcome;
      const classified = outcome.graphError ? classifyMetaGraphError(outcome.graphError) : null;
      if (classified?.tokenStatus) break;
    }

    const gErr = primaryFailure?.graphError;
    const classified = gErr ? classifyMetaGraphError(gErr) : null;
    const fallbackAction =
      gErr?.error_subcode === 2534025 || gErr?.error_subcode === 2534022
        ? "Facebook Page allows 1 Private Reply per comment within 7 days. Copy the DM and send once the buyer replies."
        : "Reconnect Facebook Page to restore Messenger access.";
    return {
      ok: false,
      endpointUsed: endpoint,
      error: primaryFailure?.error || "Facebook Messenger API rejected this message.",
      ...(gErr ? { graphError: gErr } : {}),
      ...(classified && (classified.isPermissionError || classified.tokenStatus)
        ? {
            code:
              classified.tokenStatus === "revoked"
                ? "meta_token_revoked"
                : classified.tokenStatus === "expired"
                  ? "meta_token_expired"
                  : "meta_permission_missing",
            missingPermissions: classified.missingPermissions,
            reconnectUrl: buildMetaReconnectUrl("facebook", ["fb_messaging"]),
            remedialAction: fallbackAction,
          }
        : { remedialAction: fallbackAction }),
    };
  } catch {
    return {
      ok: false,
      endpointUsed: endpoint,
      code: "graph_unreachable",
      error: "Could not reach Facebook Graph API to send Messenger message.",
    };
  }
}
