import crypto from "node:crypto";
import {
  buildStructuredMetaError,
  checkAdAccountBillingReadiness,
  formatAdCurrencyMinor,
  getMetaAdAccountNumericId,
  majorBudgetToMinor,
  redactSensitiveDiagnosticText,
  type MetaAdAccountRecord,
  type MetaAdAuditAction,
  type MetaAdCallToActionType,
  type MetaAdEffectiveStatus,
  type MetaAdEntity,
  type MetaAdFormat,
  type MetaAdIssueInfo,
  type MetaAdMediaItem,
  type MetaAdSetEntity,
  type MetaAssetRecord,
  type MetaCampaignEntity,
  type MetaGrantRecord,
} from "../lib/meta-capabilities";
import {
  buildMetaAdCreatePayload,
  buildMetaAdCreativeCreatePayload,
  buildMetaAdSetCreatePayload,
  buildMetaCampaignCreatePayload,
  defaultOptimizationGoalForObjective,
  extractInternalCatalogMediaId,
  formatMetaTargetingSummary,
  normalizeTargetingSpec,
  resolveValidatedDailyBudgetMinor,
  validateAdMediaRef,
  validateMetaAdCreationPolicy,
  validatePublicHttpsUrl,
  type CreateLiveCampaignInput,
  type UpdatePartialCampaignCreativeInput,
} from "../lib/meta-ads";
import { readPublicCatalogMedia } from "./storefront-store.server";
import {
  checkPartnershipBoostEligibility,
  checkUserMetaCapabilityGate,
  createPausedCampaignHierarchy,
  getAdsWorkspaceForUser,
  getMetaVaultToken,
  getTenantMetaConnectionsOverview,
  persistResumedCampaignHierarchy,
  persistRollbackPartialCampaignHierarchy,
  persistSyncedAdsWorkspace,
  persistUpdatedAdCreativeDraft,
  persistVerifiedAdEntityMutation,
  recordMetaResponseRateHeaders,
} from "./meta-platform.server";

const META_GRAPH_BASE = "https://graph.facebook.com/v21.0";
const META_GRAPH_VIDEO_BASE = "https://graph-video.facebook.com/v21.0";

export interface MetaGraphErrorInfo {
  status: number;
  message: string;
  userTitle?: string | undefined;
  userMessage?: string | undefined;
  code?: number | undefined;
  subcode?: number | undefined;
  fbtraceId?: string | undefined;
}

export function parseMetaGraphErrorPayload(
  status: number,
  body: unknown,
  fallbackMessage = "Meta Marketing API request failed.",
): MetaGraphErrorInfo {
  const errObj =
    body && typeof body === "object" && "error" in body
      ? ((body as Record<string, unknown>)["error"] as Record<string, unknown> | undefined)
      : undefined;
  const rawMessage =
    typeof errObj?.["error_user_msg"] === "string" && errObj["error_user_msg"]
      ? errObj["error_user_msg"]
      : typeof errObj?.["message"] === "string" && errObj["message"]
        ? errObj["message"]
        : fallbackMessage;
  return {
    status,
    message: redactSensitiveDiagnosticText(rawMessage),
    ...(typeof errObj?.["error_user_title"] === "string"
      ? { userTitle: redactSensitiveDiagnosticText(errObj["error_user_title"]) }
      : {}),
    ...(typeof errObj?.["error_user_msg"] === "string"
      ? { userMessage: redactSensitiveDiagnosticText(errObj["error_user_msg"]) }
      : {}),
    ...(typeof errObj?.["code"] === "number" ? { code: errObj["code"] } : {}),
    ...(typeof errObj?.["error_subcode"] === "number" ? { subcode: errObj["error_subcode"] } : {}),
    ...(typeof errObj?.["fbtrace_id"] === "string" ? { fbtraceId: errObj["fbtrace_id"] } : {}),
  };
}

async function metaGraphRequest<T = Record<string, unknown>>(params: {
  path: string;
  method?: "GET" | "POST" | "DELETE" | undefined;
  token: string;
  body?: Record<string, unknown> | undefined;
}): Promise<{ ok: true; data: T } | { ok: false; error: MetaGraphErrorInfo }> {
  const method = params.method ?? "GET";
  const url = params.path.startsWith("http")
    ? params.path
    : `${META_GRAPH_BASE}/${params.path.replace(/^\/+/, "")}`;

  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${params.token}`,
        ...(params.body ? { "content-type": "application/json" } : {}),
      },
      ...(params.body ? { body: JSON.stringify(params.body) } : {}),
    });
  } catch (err) {
    return {
      ok: false,
      error: {
        status: 502,
        message: redactSensitiveDiagnosticText(
          err instanceof Error ? err.message : "Network error reaching Meta Graph API.",
        ),
      },
    };
  }

  try {
    await recordMetaResponseRateHeaders(res.headers);
  } catch {
    // Rate header recording must never fail primary Meta operation
  }

  let parsedBody: unknown = {};
  try {
    parsedBody = await res.json();
  } catch {
    parsedBody = {};
  }

  if (!res.ok) {
    return {
      ok: false,
      error: parseMetaGraphErrorPayload(
        res.status,
        parsedBody,
        `Meta Marketing API returned HTTP ${res.status}.`,
      ),
    };
  }

  return { ok: true, data: parsedBody as T };
}

export async function resolveAdAccountVaultToken(
  userId: string,
  targetAdAccountId: string,
  assets: MetaAssetRecord[],
): Promise<string | null> {
  const numeric = getMetaAdAccountNumericId(targetAdAccountId);
  const adAssets = assets.filter((a) => a.assetType === "ad_account" && a.state !== "disconnected");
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

function toGraphActId(adAccountId: string): string {
  const numeric = getMetaAdAccountNumericId(adAccountId);
  return numeric ? `act_${numeric}` : adAccountId.trim();
}

function normalizeEffectiveStatus(
  raw: unknown,
  fallback: string = "PAUSED",
): MetaAdEffectiveStatus {
  const val = typeof raw === "string" ? raw.trim().toUpperCase() : fallback;
  const known = new Set<MetaAdEffectiveStatus>([
    "ACTIVE",
    "PAUSED",
    "DELETED",
    "ARCHIVED",
    "IN_PROCESS",
    "WITH_ISSUES",
    "CAMPAIGN_PAUSED",
    "ADSET_PAUSED",
    "DISAPPROVED",
    "PENDING_REVIEW",
    "PREAPPROVED",
    "PENDING_BILLING_INFO",
  ]);
  return known.has(val as MetaAdEffectiveStatus) ? (val as MetaAdEffectiveStatus) : "UNKNOWN";
}

function normalizeConfiguredStatus(raw: unknown): "PAUSED" | "ACTIVE" | "ARCHIVED" {
  const val = typeof raw === "string" ? raw.trim().toUpperCase() : "PAUSED";
  if (val === "ACTIVE") return "ACTIVE";
  if (val === "ARCHIVED" || val === "DELETED") return "ARCHIVED";
  return "PAUSED";
}

function parseIssuesInfo(raw: unknown, level: MetaAdIssueInfo["level"]): MetaAdIssueInfo[] {
  if (!Array.isArray(raw)) return [];
  const items: MetaAdIssueInfo[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const obj = entry as Record<string, unknown>;
    const msg =
      typeof obj["error_message"] === "string"
        ? obj["error_message"]
        : typeof obj["error_summary"] === "string"
          ? obj["error_summary"]
          : "";
    if (!msg) continue;
    items.push({
      ...(typeof obj["error_code"] === "number" ? { errorCode: obj["error_code"] } : {}),
      errorMessage: redactSensitiveDiagnosticText(msg),
      ...(typeof obj["error_summary"] === "string"
        ? { errorSummary: redactSensitiveDiagnosticText(obj["error_summary"]) }
        : {}),
      level,
    });
  }
  return items;
}

function findMatchingGrantScopes(
  grants: MetaGrantRecord[],
  asset: MetaAssetRecord | null,
): Set<string> {
  const scopes = new Set<string>();
  for (const g of grants) {
    if (!asset || g.provider === asset.provider) {
      for (const s of g.grantedScopes) scopes.add(s);
    }
  }
  if (scopes.size === 0) {
    for (const g of grants) {
      for (const s of g.grantedScopes) scopes.add(s);
    }
  }
  return scopes;
}

export interface SpendAuthorizationContext {
  ok: true;
  token: string;
  adAccount: MetaAdAccountRecord;
  pageAsset: MetaAssetRecord | null;
  assets: MetaAssetRecord[];
  marketingTier: "development" | "standard";
}

export async function verifyServerSpendAuthorization(params: {
  userId: string;
  adAccountId: string;
  pageId?: string | undefined;
  instagramActorId?: string | undefined;
  action: "create_paused" | "resume" | "rollback" | "activate" | "pause" | "update_budget" | "sync";
  confirmedSpendModal?: boolean | undefined;
  requiredDailyBudgetMinor?: number | undefined;
  expectedCurrency?: string | undefined;
  partnershipGrantId?: string | undefined;
}): Promise<
  | SpendAuthorizationContext
  | {
      ok: false;
      statusCode: number;
      error: ReturnType<typeof buildStructuredMetaError>;
    }
> {
  const [workspace, overview] = await Promise.all([
    getAdsWorkspaceForUser(params.userId),
    getTenantMetaConnectionsOverview(params.userId),
  ]);

  const numericTarget = getMetaAdAccountNumericId(params.adAccountId);
  const adAccount = workspace.adAccounts.find(
    (a) =>
      a.adAccountId === params.adAccountId ||
      (numericTarget && getMetaAdAccountNumericId(a.adAccountId) === numericTarget),
  );
  const adAsset =
    overview.assets.find(
      (a) =>
        a.assetType === "ad_account" &&
        a.state !== "disconnected" &&
        (a.assetId === params.adAccountId ||
          (numericTarget && getMetaAdAccountNumericId(a.assetId) === numericTarget)),
    ) ?? null;

  if (!adAccount) {
    return {
      ok: false,
      statusCode: 403,
      error: buildStructuredMetaError(
        "ASSET_NOT_AUTHORIZED",
        "Target Meta Ad Account is not connected or authorized for this merchant workspace.",
        "Connect and select an authorized Meta Ad Account in Connections before managing campaigns.",
      ),
    };
  }

  if (
    params.expectedCurrency &&
    adAccount.currency.toUpperCase() !== params.expectedCurrency.toUpperCase()
  ) {
    return {
      ok: false,
      statusCode: 400,
      error: buildStructuredMetaError(
        "VALIDATION_FAILED",
        `Currency mismatch: Ad Account uses ${adAccount.currency}, not ${params.expectedCurrency}.`,
        `Submit budgets denominated strictly in ${adAccount.currency}.`,
      ),
    };
  }

  const token = await resolveAdAccountVaultToken(
    params.userId,
    adAccount.adAccountId,
    overview.assets,
  );
  if (!token) {
    return {
      ok: false,
      statusCode: 401,
      error: buildStructuredMetaError(
        "ASSET_NOT_AUTHORIZED",
        "No active Meta Marketing API OAuth token is stored for this Ad Account.",
        "Reconnect your Meta account to restore encrypted Marketing API credentials before performing live ad operations.",
      ),
    };
  }

  const grantedScopes = findMatchingGrantScopes(overview.grants, adAsset);
  const requiredScopes = params.action === "sync" ? ["ads_read"] : ["ads_management"];
  if (overview.grants.length > 0) {
    const missingScopes = requiredScopes.filter((s) => !grantedScopes.has(s));
    if (missingScopes.length > 0) {
      return {
        ok: false,
        statusCode: 403,
        error: buildStructuredMetaError(
          "MISSING_SCOPE",
          `Missing required Meta Marketing API permission(s): ${missingScopes.join(", ")}.`,
          "Reconnect Meta and grant ads_management and ads_read permissions.",
        ),
      };
    }
  }

  let pageAsset: MetaAssetRecord | null = null;
  if (params.pageId && (params.action === "create_paused" || params.action === "resume")) {
    const fbPages = overview.assets.filter(
      (a) => a.assetType === "facebook_page" && a.state !== "disconnected",
    );
    pageAsset = fbPages.find((p) => p.assetId === params.pageId) ?? null;
    if (!pageAsset) {
      return {
        ok: false,
        statusCode: 403,
        error: buildStructuredMetaError(
          "ASSET_NOT_AUTHORIZED",
          "Selected Facebook Page identity is not connected or authorized for this merchant.",
          "Connect an authorized Facebook Page with ADVERTISE permission in Connections and select it for your ad creative.",
        ),
      };
    }
    if (
      pageAsset.tasks.length > 0 &&
      !pageAsset.tasks.some((t) => t === "ADVERTISE" || t === "MANAGE")
    ) {
      return {
        ok: false,
        statusCode: 403,
        error: buildStructuredMetaError(
          "ASSET_NOT_AUTHORIZED",
          `Facebook Page "${pageAsset.name}" is missing ADVERTISE task permission.`,
          "Grant ADVERTISE task access on this Facebook Page inside Meta Business Manager and re-sync assets.",
        ),
      };
    }
  }

  if (
    params.instagramActorId &&
    (params.action === "create_paused" || params.action === "resume")
  ) {
    const igMatch = overview.assets.find(
      (a) =>
        a.assetType === "instagram_account" &&
        a.state !== "disconnected" &&
        a.assetId === params.instagramActorId,
    );
    if (!igMatch) {
      return {
        ok: false,
        statusCode: 403,
        error: buildStructuredMetaError(
          "ASSET_NOT_AUTHORIZED",
          "Selected Instagram identity is not connected to this merchant workspace.",
          "Choose a connected Instagram Business account or omit Instagram placement identity.",
        ),
      };
    }
  }

  if (params.partnershipGrantId && params.action === "create_paused") {
    return {
      ok: false,
      statusCode: 403,
      error: buildStructuredMetaError(
        "FEATURE_NOT_APPROVED",
        "Creator Partnership Ads are excluded from this workspace configuration.",
        "Launch standard brand campaigns using your connected Facebook Page and Instagram Business Account.",
      ),
    };
  }

  if (params.action === "activate" || params.action === "update_budget") {
    if (!params.confirmedSpendModal) {
      return {
        ok: false,
        statusCode: 400,
        error: buildStructuredMetaError(
          "VALIDATION_FAILED",
          "Explicit owner spend authorization modal confirmation is required before activating spend or modifying ad budgets.",
          "Confirm the budget & billing disclosure modal before submitting.",
        ),
      };
    }
  }

  if (params.action === "activate") {
    if (overview.featureFlags.marketingApiTier !== "standard") {
      return {
        ok: false,
        statusCode: 403,
        error: buildStructuredMetaError(
          "FEATURE_NOT_APPROVED",
          "Live campaign activation requires Marketing API Standard Access.",
          "Configure META_MARKETING_API_TIER=standard after Meta App Review approval before activating spend.",
          { requiredFeature: "Marketing API Standard Access" },
        ),
      };
    }

    const tierGate = await checkUserMetaCapabilityGate({
      userId: params.userId,
      assetType: "ad_account",
      requiredScopes: ["ads_management"],
      requireMarketingStandardTier: true,
    });
    if (!tierGate.gate.allowed && tierGate.gate.error) {
      return {
        ok: false,
        statusCode: 403,
        error: tierGate.gate.error,
      };
    }

    const billingCheck = checkAdAccountBillingReadiness(adAccount, params.requiredDailyBudgetMinor);
    if (!billingCheck.ready) {
      return {
        ok: false,
        statusCode: 402,
        error: buildStructuredMetaError(
          "POLICY_BLOCKED",
          billingCheck.blockingReason ||
            "Meta Ad Account is not active or funded for live ad spend.",
          billingCheck.remediation ||
            "Open Meta Billing Hub to pay any due balance or add funds, then re-sync your Ad Account.",
          billingCheck.billingUrl ? { billingUrl: billingCheck.billingUrl } : undefined,
        ),
      };
    }
  }

  return {
    ok: true,
    token,
    adAccount,
    pageAsset,
    assets: overview.assets,
    marketingTier: overview.featureFlags.marketingApiTier,
  };
}

async function metaGraphMultipartRequest<T = Record<string, unknown>>(params: {
  url: string;
  token: string;
  formData: FormData;
}): Promise<{ ok: true; data: T } | { ok: false; error: MetaGraphErrorInfo }> {
  let res: Response;
  try {
    res = await fetch(params.url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${params.token}`,
      },
      body: params.formData,
    });
  } catch (err) {
    return {
      ok: false,
      error: {
        status: 502,
        message: redactSensitiveDiagnosticText(
          err instanceof Error ? err.message : "Network error uploading media to Meta Graph API.",
        ),
      },
    };
  }
  try {
    await recordMetaResponseRateHeaders(res.headers);
  } catch {
    // Non-fatal
  }
  let parsedBody: unknown = {};
  try {
    parsedBody = await res.json();
  } catch {
    parsedBody = {};
  }
  if (!res.ok) {
    return {
      ok: false,
      error: parseMetaGraphErrorPayload(
        res.status,
        parsedBody,
        `Meta media upload returned HTTP ${res.status}.`,
      ),
    };
  }
  return { ok: true, data: parsedBody as T };
}

function guessMediaExtension(mimeType: string, kind: "image" | "video"): string {
  const lower = mimeType.toLowerCase();
  if (lower.includes("png")) return "png";
  if (lower.includes("webp")) return "webp";
  if (lower.includes("gif")) return "gif";
  if (lower.includes("quicktime") || lower.includes("mov")) return "mov";
  if (lower.includes("webm")) return "webm";
  return kind === "video" ? "mp4" : "jpg";
}

async function uploadAdImageIfNeeded(params: {
  userId?: string | undefined;
  actId: string;
  token: string;
  mediaUrl?: string | undefined;
  imageHash?: string | undefined;
}): Promise<
  { ok: true; imageHash?: string | undefined } | { ok: false; error: MetaGraphErrorInfo }
> {
  if (params.imageHash?.trim()) {
    return { ok: true, imageHash: params.imageHash.trim() };
  }
  const url = params.mediaUrl?.trim();
  if (!url) {
    return { ok: true };
  }

  const internalId = extractInternalCatalogMediaId(url);
  let uploadRes:
    | { ok: true; data: { images?: Record<string, { hash?: string; url?: string }> } }
    | { ok: false; error: MetaGraphErrorInfo };

  if (internalId) {
    const loaded = await readPublicCatalogMedia(internalId);
    if (!loaded || (params.userId && loaded.meta.userId !== params.userId)) {
      return {
        ok: false,
        error: {
          status: loaded ? 403 : 404,
          message: loaded
            ? "You do not have access to this uploaded media file."
            : "Uploaded ad photo could not be found. Please re-upload it and try again.",
        },
      };
    }
    const ext = guessMediaExtension(loaded.meta.mimeType, "image");
    const formData = new FormData();
    formData.append(
      "filename",
      new Blob([new Uint8Array(loaded.bytes)], { type: loaded.meta.mimeType }),
      `${internalId}.${ext}`,
    );
    uploadRes = await metaGraphMultipartRequest<{
      images?: Record<string, { hash?: string; url?: string }>;
    }>({
      url: `${META_GRAPH_BASE}/${encodeURIComponent(params.actId)}/adimages`,
      token: params.token,
      formData,
    });
  } else {
    uploadRes = await metaGraphRequest<{
      images?: Record<string, { hash?: string; url?: string }>;
    }>({
      path: `${encodeURIComponent(params.actId)}/adimages`,
      method: "POST",
      token: params.token,
      body: { url },
    });
  }

  if (!uploadRes.ok) {
    return uploadRes;
  }
  const firstEntry = uploadRes.data.images ? Object.values(uploadRes.data.images)[0] : undefined;
  if (!firstEntry?.hash) {
    return {
      ok: false,
      error: {
        status: 502,
        message: "Meta Marketing API did not return an approved image_hash for the uploaded media.",
      },
    };
  }
  return { ok: true, imageHash: firstEntry.hash };
}

async function uploadAdVideoIfNeeded(params: {
  userId?: string | undefined;
  actId: string;
  token: string;
  mediaUrl?: string | undefined;
  videoId?: string | undefined;
  title?: string | undefined;
}): Promise<
  | { ok: true; videoId?: string | undefined; thumbnailUrl?: string | undefined }
  | { ok: false; error: MetaGraphErrorInfo }
> {
  if (params.videoId?.trim()) {
    return { ok: true, videoId: params.videoId.trim() };
  }
  const url = params.mediaUrl?.trim();
  if (!url) {
    return { ok: true };
  }

  const internalId = extractInternalCatalogMediaId(url);
  let uploadRes: { ok: true; data: { id?: string } } | { ok: false; error: MetaGraphErrorInfo };

  if (internalId) {
    const loaded = await readPublicCatalogMedia(internalId);
    if (!loaded || (params.userId && loaded.meta.userId !== params.userId)) {
      return {
        ok: false,
        error: {
          status: loaded ? 403 : 404,
          message: loaded
            ? "You do not have access to this uploaded video file."
            : "Uploaded ad video could not be found. Please re-upload it and try again.",
        },
      };
    }
    const ext = guessMediaExtension(loaded.meta.mimeType, "video");
    const formData = new FormData();
    formData.append(
      "source",
      new Blob([new Uint8Array(loaded.bytes)], { type: loaded.meta.mimeType }),
      `${internalId}.${ext}`,
    );
    if (params.title?.trim()) {
      formData.append("title", params.title.trim().slice(0, 120));
    }
    uploadRes = await metaGraphMultipartRequest<{ id?: string }>({
      url: `${META_GRAPH_VIDEO_BASE}/${encodeURIComponent(params.actId)}/advideos`,
      token: params.token,
      formData,
    });
  } else {
    uploadRes = await metaGraphRequest<{ id?: string }>({
      path: `${META_GRAPH_VIDEO_BASE}/${encodeURIComponent(params.actId)}/advideos`,
      method: "POST",
      token: params.token,
      body: {
        file_url: url,
        ...(params.title?.trim() ? { title: params.title.trim().slice(0, 120) } : {}),
      },
    });
  }

  if (!uploadRes.ok || !uploadRes.data.id) {
    return uploadRes.ok
      ? {
          ok: false,
          error: {
            status: 502,
            message: "Meta Marketing API did not return a video ID for the uploaded video.",
          },
        }
      : uploadRes;
  }

  const videoId = uploadRes.data.id;
  let thumbnailUrl: string | undefined;
  try {
    const thumbRes = await metaGraphRequest<{
      thumbnails?: { data?: Array<{ uri?: string; is_preferred?: boolean }> };
    }>({
      path: `${encodeURIComponent(videoId)}?fields=thumbnails{uri,is_preferred}`,
      method: "GET",
      token: params.token,
    });
    if (thumbRes.ok) {
      const list = thumbRes.data.thumbnails?.data ?? [];
      thumbnailUrl = list.find((t) => t.is_preferred && t.uri)?.uri ?? list.find((t) => t.uri)?.uri;
    }
  } catch {
    // Thumbnail lookup is best-effort while Meta processes video frames
  }

  return { ok: true, videoId, thumbnailUrl };
}

async function resolveAdCreativeMediaForMeta(params: {
  userId: string;
  actId: string;
  token: string;
  adFormat: MetaAdFormat;
  mediaUrl?: string | undefined;
  mediaItems?: MetaAdMediaItem[] | undefined;
  metaImageHash?: string | undefined;
  metaVideoId?: string | undefined;
  adName: string;
}): Promise<
  | {
      ok: true;
      metaImageHash?: string | undefined;
      metaVideoId?: string | undefined;
      videoThumbnailHash?: string | undefined;
      videoThumbnailUrl?: string | undefined;
      mediaItems?: MetaAdMediaItem[] | undefined;
    }
  | { ok: false; error: MetaGraphErrorInfo }
> {
  const items = params.mediaItems ? params.mediaItems.map((m) => ({ ...m })) : [];

  if (params.adFormat === "video") {
    const videoItem = items.find((m) => m.kind === "video");
    const vidRes = await uploadAdVideoIfNeeded({
      userId: params.userId,
      actId: params.actId,
      token: params.token,
      mediaUrl: videoItem?.url ?? params.mediaUrl,
      videoId: videoItem?.metaVideoId ?? params.metaVideoId,
      title: params.adName,
    });
    if (!vidRes.ok) return vidRes;
    if (videoItem && vidRes.videoId) {
      videoItem.metaVideoId = vidRes.videoId;
    }
    let videoThumbnailHash: string | undefined;
    const videoThumbnailUrl = vidRes.thumbnailUrl;
    if (videoItem?.thumbnailUrl) {
      const thumbImg = await uploadAdImageIfNeeded({
        userId: params.userId,
        actId: params.actId,
        token: params.token,
        mediaUrl: videoItem.thumbnailUrl,
      });
      if (!thumbImg.ok) return thumbImg;
      videoThumbnailHash = thumbImg.imageHash;
    }
    return {
      ok: true,
      metaVideoId: vidRes.videoId,
      videoThumbnailHash,
      videoThumbnailUrl,
      ...(items.length ? { mediaItems: items } : {}),
    };
  }

  if (params.adFormat === "carousel" && items.length > 0) {
    for (let i = 0; i < items.length; i++) {
      const item = items[i]!;
      if (item.kind !== "image") continue;
      const imgRes = await uploadAdImageIfNeeded({
        userId: params.userId,
        actId: params.actId,
        token: params.token,
        mediaUrl: item.url,
        imageHash: item.metaImageHash,
      });
      if (!imgRes.ok) {
        return {
          ok: false,
          error: {
            ...imgRes.error,
            message: `Carousel photo #${i + 1}: ${imgRes.error.message}`,
          },
        };
      }
      if (imgRes.imageHash) item.metaImageHash = imgRes.imageHash;
    }
    return {
      ok: true,
      metaImageHash: items.find((m) => m.metaImageHash)?.metaImageHash,
      mediaItems: items,
    };
  }

  // Single image (either from mediaItems[0] or legacy mediaUrl)
  const primaryImageUrl = items.find((m) => m.kind === "image")?.url ?? params.mediaUrl;
  const primaryHash = items.find((m) => m.kind === "image")?.metaImageHash ?? params.metaImageHash;
  if (primaryImageUrl || primaryHash) {
    const imgRes = await uploadAdImageIfNeeded({
      userId: params.userId,
      actId: params.actId,
      token: params.token,
      mediaUrl: primaryImageUrl,
      imageHash: primaryHash,
    });
    if (!imgRes.ok) return imgRes;
    if (items[0] && items[0].kind === "image" && imgRes.imageHash) {
      items[0].metaImageHash = imgRes.imageHash;
    }
    return {
      ok: true,
      metaImageHash: imgRes.imageHash,
      ...(items.length ? { mediaItems: items } : {}),
    };
  }

  return { ok: true, ...(items.length ? { mediaItems: items } : {}) };
}

export async function createLiveMetaCampaignHierarchy(params: {
  userId: string;
  actorId: string;
  actorEmail: string;
  input: CreateLiveCampaignInput;
}): Promise<{
  ok: boolean;
  statusCode: number;
  deduplicated?: boolean | undefined;
  partialFailure?: boolean | undefined;
  failedStage?: "campaign" | "adset" | "creative" | "ad" | undefined;
  campaign?: MetaCampaignEntity | undefined;
  adSet?: MetaAdSetEntity | undefined;
  ad?: MetaAdEntity | undefined;
  error?: string | undefined;
  structuredError?: ReturnType<typeof buildStructuredMetaError> | undefined;
}> {
  const workspace = await getAdsWorkspaceForUser(params.userId);
  const idempotencyKey =
    params.input.idempotencyKey?.trim() ||
    `idem_${crypto
      .createHash("sha256")
      .update(
        JSON.stringify({
          u: params.userId,
          a: params.input.adAccountId,
          p: params.input.pageId,
          c: params.input.campaignName,
          s: params.input.adSetName,
          ad: params.input.adName,
          b:
            params.input.dailyBudgetMinor ??
            params.input.dailyBudgetMajor ??
            params.input.dailyBudgetNaira,
          dest: params.input.destinationUrl,
        }),
      )
      .digest("hex")
      .slice(0, 24)}`;

  // Idempotent replay / auto-resume check
  const existingCamp = workspace.campaigns.find(
    (c) => c.idempotencyKey && c.idempotencyKey === idempotencyKey,
  );
  if (existingCamp) {
    const existingSet = workspace.adSets.find((s) => s.campaignId === existingCamp.id);
    const existingAd = workspace.ads.find((a) => a.campaignId === existingCamp.id);
    if (existingCamp.creationStage === "partial_failure" && existingSet && existingAd) {
      return resumeLiveMetaCampaignHierarchy({
        userId: params.userId,
        actorId: params.actorId,
        actorEmail: params.actorEmail,
        campaignId: existingCamp.id,
      });
    }
    return {
      ok: true,
      statusCode: 200,
      deduplicated: true,
      campaign: existingCamp,
      adSet: existingSet,
      ad: existingAd,
    };
  }

  const auth = await verifyServerSpendAuthorization({
    userId: params.userId,
    adAccountId: params.input.adAccountId,
    pageId: params.input.pageId,
    instagramActorId: params.input.instagramActorId,
    action: "create_paused",
    partnershipGrantId: params.input.partnershipGrantId,
  });
  if (!auth.ok) {
    return {
      ok: false,
      statusCode: auth.statusCode,
      error: auth.error.message,
      structuredError: auth.error,
    };
  }

  const policy = validateMetaAdCreationPolicy({
    input: params.input,
    adAccount: auth.adAccount,
  });
  if (
    !policy.valid ||
    !policy.resolvedDailyBudgetMinor ||
    !policy.targeting ||
    !policy.optimizationGoal
  ) {
    const msg = policy.issues[0] || "Advertising policy or currency validation failed.";
    return {
      ok: false,
      statusCode: 400,
      error: msg,
      structuredError: buildStructuredMetaError("POLICY_BLOCKED", msg, policy.issues.join(" ")),
    };
  }

  const actId = toGraphActId(auth.adAccount.adAccountId);
  const destinationUrl = policy.normalizedDestinationUrl!;
  const mediaUrl = policy.normalizedMediaUrl;
  const adFormat: MetaAdFormat = policy.normalizedAdFormat ?? "single_image";
  let uploadedMediaItems: MetaAdMediaItem[] | undefined = policy.normalizedMediaItems;
  const targetingSummary =
    params.input.targetingSummary?.trim() || formatMetaTargetingSummary(policy.targeting);
  const schedule =
    params.input.schedule?.startTime || params.input.schedule?.endTime
      ? params.input.schedule
      : undefined;

  // Step 1: Create Campaign on Meta (PAUSED). Fail closed -> NO local persistence on failure!
  const campPayload = buildMetaCampaignCreatePayload({
    name: params.input.campaignName,
    objective: params.input.objective,
    specialAdCategories: params.input.specialAdCategories,
    budgetStrategy: params.input.budgetStrategy,
    dailyBudgetMinor: policy.resolvedDailyBudgetMinor,
    lifetimeBudgetMinor: policy.resolvedLifetimeBudgetMinor,
    bidStrategy: params.input.bidStrategy,
  });
  const campRes = await metaGraphRequest<{ id?: string }>({
    path: `${encodeURIComponent(actId)}/campaigns`,
    method: "POST",
    token: auth.token,
    body: campPayload,
  });
  if (!campRes.ok || !campRes.data.id) {
    const errMsg = campRes.ok
      ? "Meta Marketing API did not return a campaign ID."
      : campRes.error.message;
    return {
      ok: false,
      statusCode: campRes.ok
        ? 502
        : campRes.error.status >= 400 && campRes.error.status < 500
          ? 422
          : 502,
      failedStage: "campaign",
      error: `Campaign creation rejected by Meta: ${errMsg}`,
      structuredError: buildStructuredMetaError(
        "VALIDATION_FAILED",
        `Campaign creation rejected by Meta: ${errMsg}`,
        `Check Ad Account status, objective, special ad categories, and Meta token permissions. Nothing was saved locally.${!campRes.ok && campRes.error.fbtraceId ? ` (Meta trace: ${campRes.error.fbtraceId})` : ""}`,
      ),
    };
  }
  const metaCampaignId = campRes.data.id;

  // Step 2: Create Ad Set on Meta (PAUSED)
  const adSetPayload = buildMetaAdSetCreatePayload({
    name: params.input.adSetName,
    metaCampaignId,
    objective: params.input.objective,
    budgetStrategy: params.input.budgetStrategy,
    budgetType: params.input.budgetType,
    dailyBudgetMinor: policy.resolvedDailyBudgetMinor,
    lifetimeBudgetMinor: policy.resolvedLifetimeBudgetMinor,
    optimizationGoal: policy.optimizationGoal,
    billingEvent: params.input.billingEvent,
    bidStrategy: params.input.bidStrategy,
    bidAmountMinor: policy.resolvedBidAmountMinor,
    destinationType: policy.destinationType,
    pageId: params.input.pageId,
    promotedObject: policy.promotedObject,
    targeting: policy.targeting,
    schedule,
  });
  const setRes = await metaGraphRequest<{ id?: string }>({
    path: `${encodeURIComponent(actId)}/adsets`,
    method: "POST",
    token: auth.token,
    body: adSetPayload,
  });
  if (!setRes.ok || !setRes.data.id) {
    const errMsg = setRes.ok ? "Meta did not return an ad set ID." : setRes.error.message;
    const saved = await createPausedCampaignHierarchy({
      userId: params.userId,
      actorId: params.actorId,
      actorEmail: params.actorEmail,
      adAccountId: auth.adAccount.adAccountId,
      pageId: params.input.pageId,
      instagramActorId: params.input.instagramActorId,
      campaignName: params.input.campaignName,
      objective: params.input.objective,
      buyingType: params.input.buyingType,
      budgetStrategy: params.input.budgetStrategy,
      budgetType: params.input.budgetType,
      specialAdCategories: params.input.specialAdCategories,
      dailyBudgetMinor: policy.resolvedDailyBudgetMinor,
      lifetimeBudgetMinor: policy.resolvedLifetimeBudgetMinor,
      bidStrategy: params.input.bidStrategy,
      bidAmountMinor: policy.resolvedBidAmountMinor,
      currency: auth.adAccount.currency,
      adSetName: params.input.adSetName,
      destinationType: policy.destinationType,
      promotedObject: policy.promotedObject,
      optimizationGoal: policy.optimizationGoal,
      billingEvent: params.input.billingEvent,
      targetingSummary,
      targeting: policy.targeting,
      schedule,
      adName: params.input.adName,
      headline: params.input.headline,
      primaryText: params.input.primaryText,
      description: params.input.description,
      displayLink: params.input.displayLink,
      urlTags: params.input.urlTags,
      destinationUrl,
      mediaUrl,
      callToActionType: params.input.callToActionType as MetaAdCallToActionType,
      partnershipContentId: params.input.partnershipGrantId,
      metaCampaignId,
      creationStage: "partial_failure",
      failedStage: "adset",
      failureMessage: errMsg,
      idempotencyKey,
    });
    return {
      ok: false,
      statusCode: 502,
      partialFailure: true,
      failedStage: "adset",
      ...saved,
      error: `Meta created Campaign (${metaCampaignId}), but Ad Set creation failed: ${errMsg}`,
      structuredError: buildStructuredMetaError(
        "VALIDATION_FAILED",
        `Meta created Campaign (${metaCampaignId}), but Ad Set creation failed: ${errMsg}`,
        `Click Resume Setup to finish creating the Ad Set & Ad without duplicating the Campaign, or Rollback on Meta to archive it cleanly.${!setRes.ok && setRes.error.fbtraceId ? ` (Meta trace: ${setRes.error.fbtraceId})` : ""}`,
      ),
    };
  }
  const metaAdSetId = setRes.data.id;

  // Step 3: Upload approved media (single image, carousel photos, or video) + Create Ad Creative
  let metaImageHash = params.input.imageHash?.trim() || undefined;
  let metaVideoId: string | undefined;
  let videoThumbnailHash: string | undefined;
  let videoThumbnailUrl: string | undefined;

  if (mediaUrl || (uploadedMediaItems && uploadedMediaItems.length > 0)) {
    const mediaRes = await resolveAdCreativeMediaForMeta({
      userId: params.userId,
      actId,
      token: auth.token,
      adFormat,
      mediaUrl,
      mediaItems: uploadedMediaItems,
      metaImageHash,
      adName: params.input.adName,
    });
    if (!mediaRes.ok) {
      const saved = await createPausedCampaignHierarchy({
        userId: params.userId,
        actorId: params.actorId,
        actorEmail: params.actorEmail,
        adAccountId: auth.adAccount.adAccountId,
        pageId: params.input.pageId,
        instagramActorId: params.input.instagramActorId,
        campaignName: params.input.campaignName,
        objective: params.input.objective,
        specialAdCategories: params.input.specialAdCategories,
        dailyBudgetMinor: policy.resolvedDailyBudgetMinor,
        lifetimeBudgetMinor: policy.resolvedLifetimeBudgetMinor,
        buyingType: params.input.buyingType,
        budgetStrategy: params.input.budgetStrategy,
        budgetType: params.input.budgetType,
        bidStrategy: params.input.bidStrategy,
        bidAmountMinor: policy.resolvedBidAmountMinor,
        currency: auth.adAccount.currency,
        adSetName: params.input.adSetName,
        destinationType: policy.destinationType,
        promotedObject: policy.promotedObject,
        optimizationGoal: policy.optimizationGoal,
        billingEvent: params.input.billingEvent,
        targetingSummary,
        targeting: policy.targeting,
        schedule,
        adName: params.input.adName,
        headline: params.input.headline,
        primaryText: params.input.primaryText,
        description: params.input.description,
        displayLink: params.input.displayLink,
        urlTags: params.input.urlTags,
        destinationUrl,
        adFormat,
        mediaUrl,
        mediaItems: uploadedMediaItems,
        callToActionType: params.input.callToActionType as MetaAdCallToActionType,
        partnershipContentId: params.input.partnershipGrantId,
        metaCampaignId,
        metaAdSetId,
        creationStage: "partial_failure",
        failedStage: "creative",
        failureMessage: mediaRes.error.message,
        idempotencyKey,
      });
      return {
        ok: false,
        statusCode: 502,
        partialFailure: true,
        failedStage: "creative",
        ...saved,
        error: `Campaign & Ad Set created on Meta, but media upload failed: ${mediaRes.error.message}`,
        structuredError: buildStructuredMetaError(
          "VALIDATION_FAILED",
          `Campaign & Ad Set created on Meta, but media upload failed: ${mediaRes.error.message}`,
          "Verify your uploaded photos/video or public HTTPS media URL, then click Resume Setup or Rollback.",
        ),
      };
    }
    metaImageHash = mediaRes.metaImageHash ?? metaImageHash;
    metaVideoId = mediaRes.metaVideoId;
    videoThumbnailHash = mediaRes.videoThumbnailHash;
    videoThumbnailUrl = mediaRes.videoThumbnailUrl;
    if (mediaRes.mediaItems) uploadedMediaItems = mediaRes.mediaItems;
  }

  const creativePayload = buildMetaAdCreativeCreatePayload({
    name: params.input.adName,
    pageId: params.input.pageId,
    instagramActorId: params.input.instagramActorId,
    headline: params.input.headline,
    primaryText: params.input.primaryText,
    description: params.input.description,
    displayLink: params.input.displayLink,
    urlTags: params.input.urlTags,
    destinationUrl,
    adFormat,
    mediaItems: uploadedMediaItems,
    imageHash: metaImageHash,
    videoId: metaVideoId,
    videoThumbnailHash,
    videoThumbnailUrl,
    mediaUrl: metaImageHash || metaVideoId ? undefined : mediaUrl,
    callToActionType: params.input.callToActionType as MetaAdCallToActionType,
    partnershipContentId: params.input.partnershipGrantId,
  });
  const creativeRes = await metaGraphRequest<{ id?: string }>({
    path: `${encodeURIComponent(actId)}/adcreatives`,
    method: "POST",
    token: auth.token,
    body: creativePayload,
  });
  if (!creativeRes.ok || !creativeRes.data.id) {
    const errMsg = creativeRes.ok
      ? "Meta did not return an ad creative ID."
      : creativeRes.error.message;
    const saved = await createPausedCampaignHierarchy({
      userId: params.userId,
      actorId: params.actorId,
      actorEmail: params.actorEmail,
      adAccountId: auth.adAccount.adAccountId,
      pageId: params.input.pageId,
      instagramActorId: params.input.instagramActorId,
      campaignName: params.input.campaignName,
      objective: params.input.objective,
      buyingType: params.input.buyingType,
      budgetStrategy: params.input.budgetStrategy,
      budgetType: params.input.budgetType,
      specialAdCategories: params.input.specialAdCategories,
      dailyBudgetMinor: policy.resolvedDailyBudgetMinor,
      lifetimeBudgetMinor: policy.resolvedLifetimeBudgetMinor,
      bidStrategy: params.input.bidStrategy,
      bidAmountMinor: policy.resolvedBidAmountMinor,
      currency: auth.adAccount.currency,
      adSetName: params.input.adSetName,
      destinationType: policy.destinationType,
      promotedObject: policy.promotedObject,
      optimizationGoal: policy.optimizationGoal,
      billingEvent: params.input.billingEvent,
      targetingSummary,
      targeting: policy.targeting,
      schedule,
      adName: params.input.adName,
      headline: params.input.headline,
      primaryText: params.input.primaryText,
      description: params.input.description,
      displayLink: params.input.displayLink,
      urlTags: params.input.urlTags,
      destinationUrl,
      adFormat,
      mediaUrl,
      mediaItems: uploadedMediaItems,
      metaImageHash,
      metaVideoId,
      callToActionType: params.input.callToActionType as MetaAdCallToActionType,
      partnershipContentId: params.input.partnershipGrantId,
      metaCampaignId,
      metaAdSetId,
      creationStage: "partial_failure",
      failedStage: "creative",
      failureMessage: errMsg,
      idempotencyKey,
    });
    return {
      ok: false,
      statusCode: 502,
      partialFailure: true,
      failedStage: "creative",
      ...saved,
      error: `Campaign & Ad Set created on Meta, but Creative creation failed: ${errMsg}`,
      structuredError: buildStructuredMetaError(
        "VALIDATION_FAILED",
        `Campaign & Ad Set created on Meta, but Creative creation failed: ${errMsg}`,
        "Check Facebook Page ADVERTISE authorization and creative fields, then Resume Setup or Rollback.",
      ),
    };
  }
  const metaCreativeId = creativeRes.data.id;

  // Step 4: Create Advertisement (PAUSED)
  const adPayload = buildMetaAdCreatePayload({
    name: params.input.adName,
    metaAdSetId,
    metaCreativeId,
  });
  const adRes = await metaGraphRequest<{ id?: string }>({
    path: `${encodeURIComponent(actId)}/ads`,
    method: "POST",
    token: auth.token,
    body: adPayload,
  });
  if (!adRes.ok || !adRes.data.id) {
    const errMsg = adRes.ok ? "Meta did not return an ad ID." : adRes.error.message;
    const saved = await createPausedCampaignHierarchy({
      userId: params.userId,
      actorId: params.actorId,
      actorEmail: params.actorEmail,
      adAccountId: auth.adAccount.adAccountId,
      pageId: params.input.pageId,
      instagramActorId: params.input.instagramActorId,
      campaignName: params.input.campaignName,
      objective: params.input.objective,
      buyingType: params.input.buyingType,
      budgetStrategy: params.input.budgetStrategy,
      budgetType: params.input.budgetType,
      specialAdCategories: params.input.specialAdCategories,
      dailyBudgetMinor: policy.resolvedDailyBudgetMinor,
      lifetimeBudgetMinor: policy.resolvedLifetimeBudgetMinor,
      bidStrategy: params.input.bidStrategy,
      bidAmountMinor: policy.resolvedBidAmountMinor,
      currency: auth.adAccount.currency,
      adSetName: params.input.adSetName,
      destinationType: policy.destinationType,
      promotedObject: policy.promotedObject,
      optimizationGoal: policy.optimizationGoal,
      billingEvent: params.input.billingEvent,
      targetingSummary,
      targeting: policy.targeting,
      schedule,
      adName: params.input.adName,
      headline: params.input.headline,
      primaryText: params.input.primaryText,
      description: params.input.description,
      displayLink: params.input.displayLink,
      urlTags: params.input.urlTags,
      destinationUrl,
      mediaUrl,
      metaCreativeId,
      metaImageHash,
      callToActionType: params.input.callToActionType as MetaAdCallToActionType,
      partnershipContentId: params.input.partnershipGrantId,
      metaCampaignId,
      metaAdSetId,
      creationStage: "partial_failure",
      failedStage: "ad",
      failureMessage: errMsg,
      idempotencyKey,
    });
    return {
      ok: false,
      statusCode: 502,
      partialFailure: true,
      failedStage: "ad",
      ...saved,
      error: `Campaign, Ad Set & Creative created on Meta, but Advertisement creation failed: ${errMsg}`,
      structuredError: buildStructuredMetaError(
        "VALIDATION_FAILED",
        `Campaign, Ad Set & Creative created on Meta, but Advertisement creation failed: ${errMsg}`,
        "Click Resume Setup to finish creating the Ad, or Rollback on Meta.",
      ),
    };
  }
  const metaAdId = adRes.data.id;

  // Readback confirmation of remote campaign status
  let effectiveStatus: MetaAdEffectiveStatus = "PAUSED";
  const readback = await metaGraphRequest<{
    id?: string;
    status?: string;
    effective_status?: string;
  }>({
    path: `${encodeURIComponent(metaCampaignId)}?fields=id,status,effective_status`,
    method: "GET",
    token: auth.token,
  });
  if (readback.ok && readback.data.effective_status) {
    effectiveStatus = normalizeEffectiveStatus(readback.data.effective_status, "PAUSED");
  }

  const created = await createPausedCampaignHierarchy({
    userId: params.userId,
    actorId: params.actorId,
    actorEmail: params.actorEmail,
    adAccountId: auth.adAccount.adAccountId,
    pageId: params.input.pageId,
    instagramActorId: params.input.instagramActorId,
    campaignName: params.input.campaignName,
    objective: params.input.objective,
    buyingType: params.input.buyingType,
    budgetStrategy: params.input.budgetStrategy,
    budgetType: params.input.budgetType,
    specialAdCategories: params.input.specialAdCategories,
    dailyBudgetMinor: policy.resolvedDailyBudgetMinor,
    lifetimeBudgetMinor: policy.resolvedLifetimeBudgetMinor,
    bidStrategy: params.input.bidStrategy,
    bidAmountMinor: policy.resolvedBidAmountMinor,
    currency: auth.adAccount.currency,
    adSetName: params.input.adSetName,
    destinationType: policy.destinationType,
    promotedObject: policy.promotedObject,
    optimizationGoal: policy.optimizationGoal,
    billingEvent: params.input.billingEvent,
    targetingSummary,
    targeting: policy.targeting,
    schedule,
    adName: params.input.adName,
    headline: params.input.headline,
    primaryText: params.input.primaryText,
    description: params.input.description,
    displayLink: params.input.displayLink,
    urlTags: params.input.urlTags,
    destinationUrl,
    adFormat,
    mediaUrl,
    mediaItems: uploadedMediaItems,
    callToActionType: params.input.callToActionType as MetaAdCallToActionType,
    partnershipContentId: params.input.partnershipGrantId,
    metaCampaignId,
    metaAdSetId,
    metaCreativeId,
    metaImageHash,
    metaVideoId,
    metaAdId,
    effectiveStatus,
    creationStage: "complete",
    idempotencyKey,
  });

  return {
    ok: true,
    statusCode: 201,
    ...created,
  };
}

export async function updatePartialMetaCampaignCreative(params: {
  userId: string;
  actorId: string;
  actorEmail: string;
  campaignId: string;
  input: UpdatePartialCampaignCreativeInput;
}): Promise<{
  ok: boolean;
  statusCode: number;
  campaign?: MetaCampaignEntity;
  adSet?: MetaAdSetEntity;
  ad?: MetaAdEntity;
  error?: string;
  structuredError?: ReturnType<typeof buildStructuredMetaError>;
}> {
  const workspace = await getAdsWorkspaceForUser(params.userId);
  const campaign = workspace.campaigns.find((c) => c.id === params.campaignId);
  const adSet = workspace.adSets.find((s) => s.campaignId === params.campaignId);
  const ad = workspace.ads.find((a) => a.campaignId === params.campaignId);
  if (!campaign || !adSet || !ad) {
    return {
      ok: false,
      statusCode: 404,
      error: "Campaign hierarchy not found.",
      structuredError: buildStructuredMetaError(
        "ASSET_NOT_AUTHORIZED",
        "Campaign hierarchy not found.",
        "Refresh Ads Manager.",
      ),
    };
  }
  if (ad.metaCreativeId || ad.metaAdId) {
    return {
      ok: false,
      statusCode: 409,
      error: "This ad creative has already been created on Meta and cannot be overwritten here.",
      structuredError: buildStructuredMetaError(
        "VALIDATION_FAILED",
        "Creative already exists on Meta.",
        "Use Pause/Budget controls or create a new campaign to change live creative copy.",
      ),
    };
  }

  const nextPageId = params.input.pageId?.trim() || ad.pageId;
  const nextInstagramActorId =
    params.input.instagramActorId !== undefined
      ? params.input.instagramActorId.trim() || undefined
      : ad.instagramActorId;

  const auth = await verifyServerSpendAuthorization({
    userId: params.userId,
    adAccountId: campaign.adAccountId,
    pageId: nextPageId,
    instagramActorId: nextInstagramActorId,
    action: "resume",
  });
  if (!auth.ok) {
    return {
      ok: false,
      statusCode: auth.statusCode,
      error: auth.error.message,
      structuredError: auth.error,
    };
  }

  const destCheck = validatePublicHttpsUrl(params.input.destinationUrl);
  if (!destCheck.valid || !destCheck.normalizedUrl) {
    const msg = destCheck.reason || "Destination URL must be a valid public https:// URL.";
    return {
      ok: false,
      statusCode: 400,
      error: msg,
      structuredError: buildStructuredMetaError("POLICY_BLOCKED", msg, "Use a public https:// URL."),
    };
  }

  let normalizedMediaUrl: string | undefined;
  if (params.input.mediaUrl !== undefined) {
    const trimmedMedia = params.input.mediaUrl.trim();
    if (trimmedMedia) {
      const mediaCheck = validateAdMediaRef(trimmedMedia);
      if (!mediaCheck.valid || !mediaCheck.normalizedUrl) {
        const msg =
          mediaCheck.reason || "Media URL must be a valid public https:// URL or uploaded asset.";
        return {
          ok: false,
          statusCode: 400,
          error: msg,
          structuredError: buildStructuredMetaError(
            "POLICY_BLOCKED",
            msg,
            "Upload media or use a public https:// URL.",
          ),
        };
      }
      normalizedMediaUrl = mediaCheck.normalizedUrl;
    } else {
      normalizedMediaUrl = undefined;
    }
  } else {
    normalizedMediaUrl = ad.mediaUrl;
  }

  const beforeState = {
    campaignName: campaign.name,
    pageId: ad.pageId,
    instagramActorId: ad.instagramActorId ?? null,
    adName: ad.name,
    headline: ad.headline,
    primaryText: ad.primaryText,
    destinationUrl: ad.destinationUrl,
    mediaUrl: ad.mediaUrl ?? null,
    callToActionType: ad.callToActionType ?? "SHOP_NOW",
  };

  const now = new Date().toISOString();
  const mediaChanged = (normalizedMediaUrl ?? "") !== (ad.mediaUrl ?? "");
  const updatedCampaign: MetaCampaignEntity = {
    ...campaign,
    name: params.input.campaignName?.trim() || campaign.name,
    pageId: nextPageId,
    updatedAt: now,
  };
  const updatedAd: MetaAdEntity = {
    ...ad,
    name: params.input.adName.trim(),
    pageId: nextPageId,
    ...(nextInstagramActorId ? { instagramActorId: nextInstagramActorId } : {}),
    headline: params.input.headline.trim(),
    primaryText: params.input.primaryText.trim(),
    ...(params.input.description?.trim() ? { description: params.input.description.trim() } : {}),
    ...(params.input.displayLink?.trim() ? { displayLink: params.input.displayLink.trim() } : {}),
    ...(params.input.urlTags?.trim() ? { urlTags: params.input.urlTags.trim() } : {}),
    destinationUrl: destCheck.normalizedUrl,
    ...(normalizedMediaUrl ? { mediaUrl: normalizedMediaUrl } : {}),
    callToActionType: (params.input.callToActionType ?? ad.callToActionType ?? "SHOP_NOW") as MetaAdCallToActionType,
    updatedAt: now,
  };
  if (!nextInstagramActorId) delete updatedAd.instagramActorId;
  if (!normalizedMediaUrl) delete updatedAd.mediaUrl;
  if (params.input.description !== undefined && !params.input.description.trim()) {
    delete updatedAd.description;
  }
  if (params.input.displayLink !== undefined && !params.input.displayLink.trim()) {
    delete updatedAd.displayLink;
  }
  if (params.input.urlTags !== undefined && !params.input.urlTags.trim()) {
    delete updatedAd.urlTags;
  }
  if (mediaChanged) delete updatedAd.metaImageHash;

  await persistUpdatedAdCreativeDraft({
    userId: params.userId,
    actorId: params.actorId,
    actorEmail: params.actorEmail,
    campaign: updatedCampaign,
    ad: updatedAd,
    beforeState,
  });

  return {
    ok: true,
    statusCode: 200,
    campaign: updatedCampaign,
    adSet,
    ad: updatedAd,
  };
}

export async function resumeLiveMetaCampaignHierarchy(params: {
  userId: string;
  actorId: string;
  actorEmail: string;
  campaignId: string;
}): Promise<{
  ok: boolean;
  statusCode: number;
  partialFailure?: boolean | undefined;
  failedStage?: "adset" | "creative" | "ad" | undefined;
  campaign?: MetaCampaignEntity | undefined;
  adSet?: MetaAdSetEntity | undefined;
  ad?: MetaAdEntity | undefined;
  error?: string | undefined;
  structuredError?: ReturnType<typeof buildStructuredMetaError> | undefined;
}> {
  const workspace = await getAdsWorkspaceForUser(params.userId);
  const campaign = workspace.campaigns.find((c) => c.id === params.campaignId);
  const adSet = workspace.adSets.find((s) => s.campaignId === params.campaignId);
  const ad = workspace.ads.find((a) => a.campaignId === params.campaignId);

  if (!campaign || !adSet || !ad) {
    return {
      ok: false,
      statusCode: 404,
      error: "Campaign hierarchy not found.",
      structuredError: buildStructuredMetaError(
        "ASSET_NOT_AUTHORIZED",
        "Campaign hierarchy not found.",
        "Refresh Ads Manager.",
      ),
    };
  }
  if (!campaign.metaCampaignId) {
    return {
      ok: false,
      statusCode: 400,
      error: "Campaign does not have a remote Meta campaign ID to resume.",
      structuredError: buildStructuredMetaError(
        "VALIDATION_FAILED",
        "Campaign has no remote Meta campaign ID.",
        "Create a new PAUSED campaign hierarchy.",
      ),
    };
  }

  const auth = await verifyServerSpendAuthorization({
    userId: params.userId,
    adAccountId: campaign.adAccountId,
    pageId: campaign.pageId,
    instagramActorId: ad.instagramActorId,
    action: "resume",
  });
  if (!auth.ok) {
    return {
      ok: false,
      statusCode: auth.statusCode,
      error: auth.error.message,
      structuredError: auth.error,
    };
  }

  const beforeState = {
    metaCampaignId: campaign.metaCampaignId ?? null,
    metaAdSetId: adSet.metaAdSetId ?? null,
    metaCreativeId: ad.metaCreativeId ?? null,
    metaAdId: ad.metaAdId ?? null,
    creationStage: campaign.creationStage ?? "partial_failure",
  };
  const actId = toGraphActId(campaign.adAccountId);
  const now = new Date().toISOString();

  let metaAdSetId = adSet.metaAdSetId;
  let metaCreativeId = ad.metaCreativeId;
  let metaImageHash = ad.metaImageHash;
  let metaAdId = ad.metaAdId;

  const targeting = normalizeTargetingSpec(adSet.targeting, campaign.specialAdCategories);

  if (!metaAdSetId) {
    const setPayload = buildMetaAdSetCreatePayload({
      name: adSet.name,
      metaCampaignId: campaign.metaCampaignId,
      objective: campaign.objective,
      budgetStrategy: campaign.budgetStrategy,
      budgetType: adSet.budgetType,
      dailyBudgetMinor: adSet.dailyBudgetMinor || campaign.dailyBudgetMinor,
      lifetimeBudgetMinor: adSet.lifetimeBudgetMinor,
      optimizationGoal: adSet.optimizationGoal,
      billingEvent: adSet.billingEvent,
      bidStrategy: adSet.bidStrategy,
      bidAmountMinor: adSet.bidAmountMinor,
      destinationType: adSet.destinationType,
      pageId: ad.pageId || campaign.pageId,
      promotedObject: adSet.promotedObject,
      targeting,
      schedule: adSet.schedule,
    });
    const setRes = await metaGraphRequest<{ id?: string }>({
      path: `${encodeURIComponent(actId)}/adsets`,
      method: "POST",
      token: auth.token,
      body: setPayload,
    });
    if (!setRes.ok || !setRes.data.id) {
      const errMsg = setRes.ok ? "Meta did not return an ad set ID." : setRes.error.message;
      const updatedCamp: MetaCampaignEntity = {
        ...campaign,
        failedStage: "adset",
        failureMessage: errMsg,
        updatedAt: now,
      };
      await persistResumedCampaignHierarchy({
        userId: params.userId,
        actorId: params.actorId,
        actorEmail: params.actorEmail,
        campaign: updatedCamp,
        adSet,
        ad,
        beforeState,
        creationStage: "partial_failure",
        failedStage: "adset",
        failureMessage: errMsg,
      });
      return {
        ok: false,
        statusCode: 502,
        partialFailure: true,
        failedStage: "adset",
        campaign: updatedCamp,
        adSet,
        ad,
        error: errMsg,
      };
    }
    metaAdSetId = setRes.data.id;
  }

  let metaVideoId = ad.metaVideoId;
  let updatedMediaItems = ad.mediaItems ? ad.mediaItems.map((m) => ({ ...m })) : undefined;

  if (!metaCreativeId) {
    const resumeFormat: MetaAdFormat =
      ad.adFormat ??
      (updatedMediaItems?.some((m) => m.kind === "video")
        ? "video"
        : (updatedMediaItems?.filter((m) => m.kind === "image").length ?? 0) >= 2
          ? "carousel"
          : "single_image");
    let videoThumbnailHash: string | undefined;
    let videoThumbnailUrl: string | undefined;

    if (ad.mediaUrl || (updatedMediaItems && updatedMediaItems.length > 0)) {
      const mediaRes = await resolveAdCreativeMediaForMeta({
        userId: params.userId,
        actId,
        token: auth.token,
        adFormat: resumeFormat,
        mediaUrl: ad.mediaUrl,
        mediaItems: updatedMediaItems,
        metaImageHash,
        metaVideoId,
        adName: ad.name,
      });
      if (!mediaRes.ok) {
        const updatedSet: MetaAdSetEntity = { ...adSet, metaAdSetId, updatedAt: now };
        const updatedCamp: MetaCampaignEntity = {
          ...campaign,
          failedStage: "creative",
          failureMessage: mediaRes.error.message,
          updatedAt: now,
        };
        await persistResumedCampaignHierarchy({
          userId: params.userId,
          actorId: params.actorId,
          actorEmail: params.actorEmail,
          campaign: updatedCamp,
          adSet: updatedSet,
          ad,
          beforeState,
          creationStage: "partial_failure",
          failedStage: "creative",
          failureMessage: mediaRes.error.message,
        });
        return {
          ok: false,
          statusCode: 502,
          partialFailure: true,
          failedStage: "creative",
          campaign: updatedCamp,
          adSet: updatedSet,
          ad,
          error: mediaRes.error.message,
        };
      }
      metaImageHash = mediaRes.metaImageHash ?? metaImageHash;
      metaVideoId = mediaRes.metaVideoId ?? metaVideoId;
      videoThumbnailHash = mediaRes.videoThumbnailHash;
      videoThumbnailUrl = mediaRes.videoThumbnailUrl;
      if (mediaRes.mediaItems) updatedMediaItems = mediaRes.mediaItems;
    }

    const creativePayload = buildMetaAdCreativeCreatePayload({
      name: ad.name,
      pageId: ad.pageId,
      instagramActorId: ad.instagramActorId,
      headline: ad.headline,
      primaryText: ad.primaryText,
      description: ad.description,
      displayLink: ad.displayLink,
      urlTags: ad.urlTags,
      destinationUrl: ad.destinationUrl,
      adFormat: resumeFormat,
      mediaItems: updatedMediaItems,
      imageHash: metaImageHash,
      videoId: metaVideoId,
      videoThumbnailHash,
      videoThumbnailUrl,
      mediaUrl: metaImageHash || metaVideoId ? undefined : ad.mediaUrl,
      callToActionType: ad.callToActionType ?? "SHOP_NOW",
      partnershipContentId: ad.partnershipContentId,
    });
    const creativeRes = await metaGraphRequest<{ id?: string }>({
      path: `${encodeURIComponent(actId)}/adcreatives`,
      method: "POST",
      token: auth.token,
      body: creativePayload,
    });
    if (!creativeRes.ok || !creativeRes.data.id) {
      const errMsg = creativeRes.ok
        ? "Meta did not return an ad creative ID."
        : creativeRes.error.message;
      const updatedSet: MetaAdSetEntity = { ...adSet, metaAdSetId, updatedAt: now };
      const updatedAd: MetaAdEntity = {
        ...ad,
        ...(metaImageHash ? { metaImageHash } : {}),
        updatedAt: now,
      };
      const updatedCamp: MetaCampaignEntity = {
        ...campaign,
        failedStage: "creative",
        failureMessage: errMsg,
        updatedAt: now,
      };
      await persistResumedCampaignHierarchy({
        userId: params.userId,
        actorId: params.actorId,
        actorEmail: params.actorEmail,
        campaign: updatedCamp,
        adSet: updatedSet,
        ad: updatedAd,
        beforeState,
        creationStage: "partial_failure",
        failedStage: "creative",
        failureMessage: errMsg,
      });
      return {
        ok: false,
        statusCode: 502,
        partialFailure: true,
        failedStage: "creative",
        campaign: updatedCamp,
        adSet: updatedSet,
        ad: updatedAd,
        error: errMsg,
      };
    }
    metaCreativeId = creativeRes.data.id;
  }

  if (!metaAdId) {
    const adPayload = buildMetaAdCreatePayload({
      name: ad.name,
      metaAdSetId,
      metaCreativeId,
    });
    const adRes = await metaGraphRequest<{ id?: string }>({
      path: `${encodeURIComponent(actId)}/ads`,
      method: "POST",
      token: auth.token,
      body: adPayload,
    });
    if (!adRes.ok || !adRes.data.id) {
      const errMsg = adRes.ok ? "Meta did not return an ad ID." : adRes.error.message;
      const updatedSet: MetaAdSetEntity = { ...adSet, metaAdSetId, updatedAt: now };
      const updatedAd: MetaAdEntity = {
        ...ad,
        metaCreativeId,
        ...(metaImageHash ? { metaImageHash } : {}),
        updatedAt: now,
      };
      const updatedCamp: MetaCampaignEntity = {
        ...campaign,
        failedStage: "ad",
        failureMessage: errMsg,
        updatedAt: now,
      };
      await persistResumedCampaignHierarchy({
        userId: params.userId,
        actorId: params.actorId,
        actorEmail: params.actorEmail,
        campaign: updatedCamp,
        adSet: updatedSet,
        ad: updatedAd,
        beforeState,
        creationStage: "partial_failure",
        failedStage: "ad",
        failureMessage: errMsg,
      });
      return {
        ok: false,
        statusCode: 502,
        partialFailure: true,
        failedStage: "ad",
        campaign: updatedCamp,
        adSet: updatedSet,
        ad: updatedAd,
        error: errMsg,
      };
    }
    metaAdId = adRes.data.id;
  }

  const finalCamp: MetaCampaignEntity = {
    ...campaign,
    creationStage: "complete",
    effectiveStatus: campaign.effectiveStatus ?? "PAUSED",
    lastSyncedAt: now,
    updatedAt: now,
  };
  delete finalCamp.failedStage;
  delete finalCamp.failureMessage;
  const finalSet: MetaAdSetEntity = {
    ...adSet,
    metaAdSetId,
    effectiveStatus: adSet.effectiveStatus ?? "PAUSED",
    lastSyncedAt: now,
    updatedAt: now,
  };
  const finalAd: MetaAdEntity = {
    ...ad,
    metaCreativeId,
    ...(metaImageHash ? { metaImageHash } : {}),
    ...(metaVideoId ? { metaVideoId } : {}),
    ...(updatedMediaItems?.length ? { mediaItems: updatedMediaItems } : {}),
    metaAdId,
    effectiveStatus: ad.effectiveStatus ?? "PAUSED",
    lastSyncedAt: now,
    updatedAt: now,
  };

  await persistResumedCampaignHierarchy({
    userId: params.userId,
    actorId: params.actorId,
    actorEmail: params.actorEmail,
    campaign: finalCamp,
    adSet: finalSet,
    ad: finalAd,
    beforeState,
    creationStage: "complete",
  });

  return {
    ok: true,
    statusCode: 200,
    campaign: finalCamp,
    adSet: finalSet,
    ad: finalAd,
  };
}

export async function rollbackLiveMetaCampaignHierarchy(params: {
  userId: string;
  actorId: string;
  actorEmail: string;
  campaignId: string;
}): Promise<{
  ok: boolean;
  statusCode: number;
  archivedRemoteIds?: string[] | undefined;
  error?: string | undefined;
  structuredError?: ReturnType<typeof buildStructuredMetaError> | undefined;
}> {
  const workspace = await getAdsWorkspaceForUser(params.userId);
  const campaign = workspace.campaigns.find((c) => c.id === params.campaignId);
  if (!campaign) {
    return {
      ok: false,
      statusCode: 404,
      error: "Campaign not found.",
    };
  }
  const adSet = workspace.adSets.find((s) => s.campaignId === campaign.id);
  const ad = workspace.ads.find((a) => a.campaignId === campaign.id);

  const auth = await verifyServerSpendAuthorization({
    userId: params.userId,
    adAccountId: campaign.adAccountId,
    action: "rollback",
  });
  if (!auth.ok) {
    return {
      ok: false,
      statusCode: auth.statusCode,
      error: auth.error.message,
      structuredError: auth.error,
    };
  }

  const remoteIds = [ad?.metaAdId, adSet?.metaAdSetId, campaign.metaCampaignId].filter(
    (x): x is string => Boolean(x && x.trim()),
  );
  const archivedRemoteIds: string[] = [];

  for (const rid of remoteIds) {
    const res = await metaGraphRequest({
      path: encodeURIComponent(rid),
      method: "POST",
      token: auth.token,
      body: { status: "ARCHIVED" },
    });
    if (!res.ok) {
      // Allow cleanup if Meta reports object is already missing/deleted (code 100 / 803)
      if (res.error.code === 100 || res.error.code === 803 || res.error.status === 404) {
        archivedRemoteIds.push(rid);
        continue;
      }
      return {
        ok: false,
        statusCode: 502,
        error: `Could not archive remote Meta object ${rid}: ${res.error.message}. Local record kept so no orphaned campaign is hidden.`,
        structuredError: buildStructuredMetaError(
          "VALIDATION_FAILED",
          `Could not archive remote Meta object ${rid}: ${res.error.message}.`,
          "Retry rollback or archive directly inside Meta Ads Manager before removing.",
        ),
      };
    }
    archivedRemoteIds.push(rid);
  }

  await persistRollbackPartialCampaignHierarchy({
    userId: params.userId,
    actorId: params.actorId,
    actorEmail: params.actorEmail,
    campaign,
    archivedRemoteIds,
  });

  return {
    ok: true,
    statusCode: 200,
    archivedRemoteIds,
  };
}

export async function mutateLiveMetaAdEntity(params: {
  userId: string;
  actorId: string;
  actorEmail: string;
  entityType: "campaign" | "adset" | "ad";
  entityId: string;
  action: "activate" | "pause" | "update_budget";
  dailyBudgetMinor?: number | undefined;
  dailyBudgetMajor?: number | undefined;
  expectedCurrency?: string | undefined;
  confirmedSpendModal: boolean;
}): Promise<{
  ok: boolean;
  statusCode: number;
  entity?: MetaCampaignEntity | MetaAdSetEntity | MetaAdEntity | null | undefined;
  error?: string | undefined;
  structuredError?: ReturnType<typeof buildStructuredMetaError> | undefined;
}> {
  const workspace = await getAdsWorkspaceForUser(params.userId);
  const entity =
    params.entityType === "campaign"
      ? workspace.campaigns.find((c) => c.id === params.entityId)
      : params.entityType === "adset"
        ? workspace.adSets.find((s) => s.id === params.entityId)
        : workspace.ads.find((a) => a.id === params.entityId);

  if (!entity) {
    return {
      ok: false,
      statusCode: 404,
      error: `${params.entityType} not found.`,
      structuredError: buildStructuredMetaError(
        "ASSET_NOT_AUTHORIZED",
        `${params.entityType} not found.`,
        "Refresh Ads Manager.",
      ),
    };
  }

  if (params.entityType === "ad" && params.action === "update_budget") {
    return {
      ok: false,
      statusCode: 400,
      error: "Budgets can only be updated on a Campaign or Ad Set, not an individual Ad.",
      structuredError: buildStructuredMetaError(
        "VALIDATION_FAILED",
        "Budgets are configured at Campaign or Ad Set level.",
        "Update the budget on the parent Ad Set or Campaign.",
      ),
    };
  }

  const remoteId =
    params.entityType === "campaign"
      ? (entity as MetaCampaignEntity).metaCampaignId
      : params.entityType === "adset"
        ? (entity as MetaAdSetEntity).metaAdSetId
        : (entity as MetaAdEntity).metaAdId;

  if (!remoteId) {
    return {
      ok: false,
      statusCode: 409,
      error:
        "This item does not have a verified Meta remote ID yet. Complete creation or sync with Meta before modifying live delivery or budget.",
      structuredError: buildStructuredMetaError(
        "VALIDATION_FAILED",
        "Missing verified Meta remote entity ID.",
        "Use Resume Setup or Sync with Meta before activating, pausing, or updating budget.",
      ),
    };
  }

  if (
    params.entityType === "campaign" &&
    (entity as MetaCampaignEntity).creationStage === "partial_failure"
  ) {
    return {
      ok: false,
      statusCode: 409,
      error:
        "Cannot activate or edit a partially created campaign hierarchy. Resume Setup or Rollback first.",
      structuredError: buildStructuredMetaError(
        "VALIDATION_FAILED",
        "Campaign hierarchy is incomplete on Meta.",
        "Click Resume Setup to complete the Ad Set, Creative, and Ad before changing status.",
      ),
    };
  }

  const auth = await verifyServerSpendAuthorization({
    userId: params.userId,
    adAccountId: entity.adAccountId,
    action: params.action,
    confirmedSpendModal: params.confirmedSpendModal,
    requiredDailyBudgetMinor:
      params.entityType !== "ad"
        ? (entity as MetaCampaignEntity | MetaAdSetEntity).dailyBudgetMinor
        : undefined,
    expectedCurrency: params.expectedCurrency,
  });
  if (!auth.ok) {
    return {
      ok: false,
      statusCode: auth.statusCode,
      error: auth.error.message,
      structuredError: auth.error,
    };
  }

  let validatedBudgetMinor: number | undefined;
  if (params.action === "update_budget") {
    const budgetCheck = resolveValidatedDailyBudgetMinor({
      currency: auth.adAccount.currency,
      dailyBudgetMinor: params.dailyBudgetMinor,
      dailyBudgetMajor: params.dailyBudgetMajor,
      accountMinDailyBudgetMinor: auth.adAccount.minDailyBudgetMinor,
    });
    if (!budgetCheck.ok || !budgetCheck.dailyBudgetMinor) {
      const msg = budgetCheck.error || "Invalid daily budget.";
      return {
        ok: false,
        statusCode: 400,
        error: msg,
        structuredError: buildStructuredMetaError(
          "VALIDATION_FAILED",
          msg,
          budgetCheck.remediation || `Provide a valid daily budget in ${auth.adAccount.currency}.`,
        ),
      };
    }
    validatedBudgetMinor = budgetCheck.dailyBudgetMinor;
  }

  const graphBody: Record<string, unknown> =
    params.action === "activate"
      ? { status: "ACTIVE" }
      : params.action === "pause"
        ? { status: "PAUSED" }
        : { daily_budget: String(validatedBudgetMinor!) };

  const remoteUpdate = await metaGraphRequest({
    path: encodeURIComponent(remoteId),
    method: "POST",
    token: auth.token,
    body: graphBody,
  });
  if (!remoteUpdate.ok) {
    return {
      ok: false,
      statusCode: remoteUpdate.error.status >= 400 && remoteUpdate.error.status < 500 ? 422 : 502,
      error: `Meta rejected ${params.action}: ${remoteUpdate.error.message}. Local state was NOT modified.`,
      structuredError: buildStructuredMetaError(
        "VALIDATION_FAILED",
        `Meta rejected ${params.action}: ${remoteUpdate.error.message}`,
        `Local campaign status/budget was kept unchanged to match Meta Ads Manager. Resolve the Meta error and retry.${remoteUpdate.error.fbtraceId ? ` (Meta trace: ${remoteUpdate.error.fbtraceId})` : ""}`,
      ),
    };
  }

  // Mandatory readback confirmation from Meta Graph API before committing local state
  const readback = await metaGraphRequest<{
    id?: string;
    status?: string;
    effective_status?: string;
    configured_status?: string;
    daily_budget?: string | number;
    issues_info?: unknown;
  }>({
    path: `${encodeURIComponent(remoteId)}?fields=id,status,effective_status,configured_status,daily_budget,issues_info`,
    method: "GET",
    token: auth.token,
  });
  if (!readback.ok) {
    return {
      ok: false,
      statusCode: 502,
      error: `Meta accepted the update request, but status verification readback failed: ${readback.error.message}. Click Sync with Meta to verify provider state.`,
      structuredError: buildStructuredMetaError(
        "VALIDATION_FAILED",
        `Verification readback failed after ${params.action}: ${readback.error.message}`,
        "Click Sync with Meta to retrieve authoritative provider state before retrying.",
      ),
    };
  }

  const verifiedStatus = normalizeConfiguredStatus(
    readback.data.status ??
      (params.action === "activate"
        ? "ACTIVE"
        : params.action === "pause"
          ? "PAUSED"
          : entity.status),
  );
  if (params.action === "pause" && verifiedStatus !== "PAUSED") {
    return {
      ok: false,
      statusCode: 502,
      error: `Safety halt: Meta returned status "${verifiedStatus}" after pause request instead of "PAUSED".`,
      structuredError: buildStructuredMetaError(
        "VALIDATION_FAILED",
        `Meta readback reported status "${verifiedStatus}" after pause request.`,
        "Check Meta Ads Manager directly and click Sync with Meta.",
      ),
    };
  }
  if (params.action === "activate" && verifiedStatus !== "ACTIVE") {
    return {
      ok: false,
      statusCode: 422,
      error: `Meta did not confirm ACTIVE status (reported "${verifiedStatus}").`,
      structuredError: buildStructuredMetaError(
        "POLICY_BLOCKED",
        `Meta returned status "${verifiedStatus}" after activation request.`,
        "Review billing or ad policy status inside Meta Ads Manager.",
      ),
    };
  }

  const verifiedBudgetMinor =
    params.action === "update_budget" && readback.data.daily_budget !== undefined
      ? Math.round(Number(readback.data.daily_budget))
      : undefined;
  if (
    params.action === "update_budget" &&
    verifiedBudgetMinor !== undefined &&
    Number.isFinite(verifiedBudgetMinor) &&
    verifiedBudgetMinor !== validatedBudgetMinor
  ) {
    return {
      ok: false,
      statusCode: 502,
      error: `Meta budget readback (${formatAdCurrencyMinor(verifiedBudgetMinor, auth.adAccount.currency)}) did not match requested budget (${formatAdCurrencyMinor(validatedBudgetMinor, auth.adAccount.currency)}).`,
    };
  }

  const verifiedEffectiveStatus = normalizeEffectiveStatus(
    readback.data.effective_status,
    verifiedStatus,
  );
  const issuesInfo = parseIssuesInfo(
    readback.data.issues_info,
    params.entityType === "campaign" ? "CAMPAIGN" : params.entityType === "adset" ? "ADSET" : "AD",
  );

  const beforeState: Record<string, unknown> = {
    status: entity.status,
    ...(entity.effectiveStatus ? { effectiveStatus: entity.effectiveStatus } : {}),
    ...(params.entityType !== "ad"
      ? { dailyBudgetMinor: (entity as MetaCampaignEntity | MetaAdSetEntity).dailyBudgetMinor }
      : {}),
  };
  const afterState: Record<string, unknown> = {
    status: verifiedStatus,
    effectiveStatus: verifiedEffectiveStatus,
    ...(params.entityType !== "ad"
      ? {
          dailyBudgetMinor:
            validatedBudgetMinor ??
            (entity as MetaCampaignEntity | MetaAdSetEntity).dailyBudgetMinor,
        }
      : {}),
    remoteId,
    currency: auth.adAccount.currency,
  };

  const persisted = await persistVerifiedAdEntityMutation({
    userId: params.userId,
    actorId: params.actorId,
    actorEmail: params.actorEmail,
    entityType: params.entityType,
    adAccountId: entity.adAccountId,
    entityId: entity.id,
    action: params.action,
    confirmedSpendModal: params.confirmedSpendModal,
    beforeState,
    afterState,
    nextStatus: verifiedStatus,
    nextDailyBudgetMinor: validatedBudgetMinor,
    nextEffectiveStatus: verifiedEffectiveStatus,
    issuesInfo,
  });

  return {
    ok: true,
    statusCode: 200,
    entity: persisted.entity,
  };
}

export async function syncLiveMetaAdsHierarchy(params: {
  userId: string;
  actorId: string;
  actorEmail: string;
  adAccountId?: string | undefined;
  campaignId?: string | undefined;
}): Promise<{
  ok: boolean;
  statusCode: number;
  syncedCampaigns: number;
  syncedAdSets: number;
  syncedAds: number;
  driftDetected: number;
  campaigns: MetaCampaignEntity[];
  adSets: MetaAdSetEntity[];
  ads: MetaAdEntity[];
  error?: string | undefined;
  structuredError?: ReturnType<typeof buildStructuredMetaError> | undefined;
}> {
  const [workspace, overview] = await Promise.all([
    getAdsWorkspaceForUser(params.userId),
    getTenantMetaConnectionsOverview(params.userId),
  ]);

  const targetCampaign = params.campaignId
    ? workspace.campaigns.find((c) => c.id === params.campaignId)
    : undefined;
  const accountsToSync = workspace.adAccounts.filter((acc) => {
    if (targetCampaign) return acc.adAccountId === targetCampaign.adAccountId;
    if (params.adAccountId) {
      return (
        acc.adAccountId === params.adAccountId ||
        getMetaAdAccountNumericId(acc.adAccountId) === getMetaAdAccountNumericId(params.adAccountId)
      );
    }
    return true;
  });

  if (accountsToSync.length === 0) {
    return {
      ok: false,
      statusCode: 404,
      syncedCampaigns: 0,
      syncedAdSets: 0,
      syncedAds: 0,
      driftDetected: 0,
      campaigns: workspace.campaigns,
      adSets: workspace.adSets,
      ads: workspace.ads,
      error: "No connected Meta Ad Account found to synchronize.",
    };
  }

  const now = new Date().toISOString();
  const updatedCampaigns: MetaCampaignEntity[] = [];
  const updatedAdSets: MetaAdSetEntity[] = [];
  const updatedAds: MetaAdEntity[] = [];
  const audits: MetaAdAuditAction[] = [];
  let driftDetected = 0;

  for (const acc of accountsToSync) {
    const token = await resolveAdAccountVaultToken(params.userId, acc.adAccountId, overview.assets);
    if (!token) {
      return {
        ok: false,
        statusCode: 401,
        syncedCampaigns: 0,
        syncedAdSets: 0,
        syncedAds: 0,
        driftDetected: 0,
        campaigns: workspace.campaigns,
        adSets: workspace.adSets,
        ads: workspace.ads,
        error: `No active Meta OAuth token stored for Ad Account ${acc.name}. Reconnect Meta to synchronize live status.`,
      };
    }

    const actId = toGraphActId(acc.adAccountId);
    const [campRes, setRes, adRes] = await Promise.all([
      metaGraphRequest<{ data?: Array<Record<string, unknown>> }>({
        path: `${encodeURIComponent(actId)}/campaigns?fields=${encodeURIComponent(
          "id,name,objective,status,effective_status,configured_status,daily_budget,special_ad_categories,issues_info,insights.date_preset(maximum){spend,impressions,clicks}",
        )}&limit=100`,
        method: "GET",
        token,
      }),
      metaGraphRequest<{ data?: Array<Record<string, unknown>> }>({
        path: `${encodeURIComponent(actId)}/adsets?fields=${encodeURIComponent(
          "id,name,campaign_id,status,effective_status,daily_budget,optimization_goal,billing_event,issues_info",
        )}&limit=200`,
        method: "GET",
        token,
      }),
      metaGraphRequest<{ data?: Array<Record<string, unknown>> }>({
        path: `${encodeURIComponent(actId)}/ads?fields=${encodeURIComponent(
          "id,name,adset_id,campaign_id,status,effective_status,creative{id},issues_info",
        )}&limit=200`,
        method: "GET",
        token,
      }),
    ]);

    if (!campRes.ok) {
      return {
        ok: false,
        statusCode: 502,
        syncedCampaigns: 0,
        syncedAdSets: 0,
        syncedAds: 0,
        driftDetected: 0,
        campaigns: workspace.campaigns,
        adSets: workspace.adSets,
        ads: workspace.ads,
        error: `Meta campaign sync failed: ${campRes.error.message}`,
      };
    }

    const remoteCampMap = new Map<string, Record<string, unknown>>();
    for (const rc of campRes.data.data ?? []) {
      if (typeof rc["id"] === "string") remoteCampMap.set(rc["id"], rc);
    }
    const remoteSetMap = new Map<string, Record<string, unknown>>();
    if (setRes.ok) {
      for (const rs of setRes.data.data ?? []) {
        if (typeof rs["id"] === "string") remoteSetMap.set(rs["id"], rs);
      }
    }
    const remoteAdMap = new Map<string, Record<string, unknown>>();
    if (adRes.ok) {
      for (const ra of adRes.data.data ?? []) {
        if (typeof ra["id"] === "string") remoteAdMap.set(ra["id"], ra);
      }
    }

    for (const localCamp of workspace.campaigns.filter((c) => c.adAccountId === acc.adAccountId)) {
      if (targetCampaign && localCamp.id !== targetCampaign.id) continue;
      if (!localCamp.metaCampaignId) continue;
      const rc = remoteCampMap.get(localCamp.metaCampaignId);
      if (!rc) continue;

      const remoteStatus = normalizeConfiguredStatus(rc["status"]);
      const remoteEffective = normalizeEffectiveStatus(rc["effective_status"], remoteStatus);
      const remoteIssues = parseIssuesInfo(rc["issues_info"], "CAMPAIGN");
      const remoteBudget =
        rc["daily_budget"] !== undefined && Number.isFinite(Number(rc["daily_budget"]))
          ? Math.round(Number(rc["daily_budget"]))
          : localCamp.dailyBudgetMinor;

      const insightsWrapper = rc["insights"] as
        { data?: Array<Record<string, unknown>> } | undefined;
      const insightRow = insightsWrapper?.data?.[0];
      const remoteSpendMajor =
        insightRow && insightRow["spend"] !== undefined ? Number(insightRow["spend"]) : undefined;
      const spendMinor =
        remoteSpendMajor !== undefined && Number.isFinite(remoteSpendMajor)
          ? majorBudgetToMinor(remoteSpendMajor, localCamp.currency || acc.currency)
          : localCamp.spendMinor;
      const impressions =
        insightRow && insightRow["impressions"] !== undefined
          ? Math.round(Number(insightRow["impressions"]))
          : localCamp.impressions;
      const clicks =
        insightRow && insightRow["clicks"] !== undefined
          ? Math.round(Number(insightRow["clicks"]))
          : localCamp.clicks;

      const changed =
        localCamp.status !== remoteStatus ||
        localCamp.effectiveStatus !== remoteEffective ||
        (remoteBudget > 0 && localCamp.dailyBudgetMinor !== remoteBudget) ||
        localCamp.spendMinor !== spendMinor;

      if (
        localCamp.status !== remoteStatus ||
        (remoteBudget > 0 && localCamp.dailyBudgetMinor !== remoteBudget)
      ) {
        driftDetected++;
      }

      const nextCamp: MetaCampaignEntity = {
        ...localCamp,
        status: remoteStatus,
        effectiveStatus: remoteEffective,
        ...(typeof rc["configured_status"] === "string"
          ? { configuredStatus: rc["configured_status"] }
          : {}),
        dailyBudgetMinor: remoteBudget > 0 ? remoteBudget : localCamp.dailyBudgetMinor,
        spendMinor,
        impressions,
        clicks,
        issuesInfo: remoteIssues,
        lastSyncedAt: now,
        updatedAt: now,
      };
      updatedCampaigns.push(nextCamp);

      if (changed || remoteIssues.length > 0) {
        audits.push({
          id: `adaud_${crypto.randomUUID().slice(0, 12)}`,
          userId: params.userId,
          actorId: params.actorId,
          actorEmail: params.actorEmail,
          adAccountId: acc.adAccountId,
          entityType: "campaign",
          entityId: localCamp.id,
          action: "sync_reconcile",
          beforeState: {
            status: localCamp.status,
            effectiveStatus: localCamp.effectiveStatus ?? localCamp.status,
            dailyBudgetMinor: localCamp.dailyBudgetMinor,
          },
          afterState: {
            status: nextCamp.status,
            effectiveStatus: remoteEffective,
            dailyBudgetMinor: nextCamp.dailyBudgetMinor,
            spendMinor,
            impressions,
            clicks,
            issuesInfo: remoteIssues,
            lastSyncedAt: now,
          },
          confirmedSpendModal: false,
          createdAt: now,
        });
      }
    }

    for (const localSet of workspace.adSets.filter((s) => s.adAccountId === acc.adAccountId)) {
      if (targetCampaign && localSet.campaignId !== targetCampaign.id) continue;
      if (!localSet.metaAdSetId) continue;
      const rs = remoteSetMap.get(localSet.metaAdSetId);
      if (!rs) continue;

      const remoteStatus = normalizeConfiguredStatus(rs["status"]);
      const remoteEffective = normalizeEffectiveStatus(rs["effective_status"], remoteStatus);
      const remoteIssues = parseIssuesInfo(rs["issues_info"], "ADSET");
      const remoteBudget =
        rs["daily_budget"] !== undefined && Number.isFinite(Number(rs["daily_budget"]))
          ? Math.round(Number(rs["daily_budget"]))
          : localSet.dailyBudgetMinor;

      const statusDrift =
        localSet.status !== remoteStatus ||
        (remoteBudget > 0 && localSet.dailyBudgetMinor !== remoteBudget);
      if (statusDrift) driftDetected++;

      const nextSet: MetaAdSetEntity = {
        ...localSet,
        status: remoteStatus,
        effectiveStatus: remoteEffective,
        dailyBudgetMinor: remoteBudget > 0 ? remoteBudget : localSet.dailyBudgetMinor,
        issuesInfo: remoteIssues,
        lastSyncedAt: now,
        updatedAt: now,
      };
      updatedAdSets.push(nextSet);

      if (statusDrift || localSet.effectiveStatus !== remoteEffective || remoteIssues.length > 0) {
        audits.push({
          id: `adaud_${crypto.randomUUID().slice(0, 12)}`,
          userId: params.userId,
          actorId: params.actorId,
          actorEmail: params.actorEmail,
          adAccountId: acc.adAccountId,
          entityType: "adset",
          entityId: localSet.id,
          action: "sync_reconcile",
          beforeState: {
            status: localSet.status,
            effectiveStatus: localSet.effectiveStatus ?? localSet.status,
            dailyBudgetMinor: localSet.dailyBudgetMinor,
          },
          afterState: {
            status: nextSet.status,
            effectiveStatus: remoteEffective,
            dailyBudgetMinor: nextSet.dailyBudgetMinor,
            issuesInfo: remoteIssues,
            lastSyncedAt: now,
          },
          confirmedSpendModal: false,
          createdAt: now,
        });
      }
    }

    for (const localAd of workspace.ads.filter((a) => a.adAccountId === acc.adAccountId)) {
      if (targetCampaign && localAd.campaignId !== targetCampaign.id) continue;
      if (!localAd.metaAdId) continue;
      const ra = remoteAdMap.get(localAd.metaAdId);
      if (!ra) continue;

      const remoteStatus = normalizeConfiguredStatus(ra["status"]);
      const remoteEffective = normalizeEffectiveStatus(ra["effective_status"], remoteStatus);
      const remoteIssues = parseIssuesInfo(ra["issues_info"], "AD");
      const creativeObj = ra["creative"] as { id?: string } | undefined;
      const metaCreativeId =
        typeof creativeObj?.id === "string" ? creativeObj.id : localAd.metaCreativeId;

      const statusDrift = localAd.status !== remoteStatus;
      if (statusDrift) driftDetected++;

      const nextAd: MetaAdEntity = {
        ...localAd,
        status: remoteStatus,
        effectiveStatus: remoteEffective,
        ...(metaCreativeId ? { metaCreativeId } : {}),
        issuesInfo: remoteIssues,
        lastSyncedAt: now,
        updatedAt: now,
      };
      updatedAds.push(nextAd);

      if (statusDrift || localAd.effectiveStatus !== remoteEffective || remoteIssues.length > 0) {
        audits.push({
          id: `adaud_${crypto.randomUUID().slice(0, 12)}`,
          userId: params.userId,
          actorId: params.actorId,
          actorEmail: params.actorEmail,
          adAccountId: acc.adAccountId,
          entityType: "ad",
          entityId: localAd.id,
          action: "sync_reconcile",
          beforeState: {
            status: localAd.status,
            effectiveStatus: localAd.effectiveStatus ?? localAd.status,
          },
          afterState: {
            status: nextAd.status,
            effectiveStatus: remoteEffective,
            ...(metaCreativeId ? { metaCreativeId } : {}),
            issuesInfo: remoteIssues,
            lastSyncedAt: now,
          },
          confirmedSpendModal: false,
          createdAt: now,
        });
      }
    }
  }

  await persistSyncedAdsWorkspace({
    userId: params.userId,
    campaigns: updatedCampaigns,
    adSets: updatedAdSets,
    ads: updatedAds,
    audits,
  });

  const refreshed = await getAdsWorkspaceForUser(params.userId);
  return {
    ok: true,
    statusCode: 200,
    syncedCampaigns: updatedCampaigns.length,
    syncedAdSets: updatedAdSets.length,
    syncedAds: updatedAds.length,
    driftDetected,
    campaigns: refreshed.campaigns,
    adSets: refreshed.adSets,
    ads: refreshed.ads,
  };
}
