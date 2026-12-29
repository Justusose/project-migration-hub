import { z } from "zod";
import {
  formatAdCurrencyMinor,
  getMetaCurrencyMinorFactor,
  majorBudgetToMinor,
  type MetaAdAccountRecord,
  type MetaAdAuditAction,
  type MetaAdCallToActionType,
  type MetaAdCreationStage,
  type MetaAdEffectiveStatus,
  type MetaAdEntity,
  type MetaAdFormat,
  type MetaAdIssueInfo,
  type MetaAdMediaItem,
  type MetaAdScheduleSpec,
  type MetaAdSetEntity,
  type MetaAdTargetingSpec,
  type MetaCampaignEntity,
} from "./meta-capabilities";

export const META_AD_OBJECTIVES = [
  "OUTCOME_AWARENESS",
  "OUTCOME_TRAFFIC",
  "OUTCOME_ENGAGEMENT",
  "OUTCOME_LEADS",
  "OUTCOME_SALES",
] as const;

export const META_SPECIAL_AD_CATEGORIES = [
  "HOUSING",
  "EMPLOYMENT",
  "CREDIT",
  "ISSUES_ELECTIONS_POLITICS",
] as const;

export const META_DESTINATION_TYPES = [
  "WEBSITE",
  "ON_POST",
  "ON_PAGE",
  "ON_AD",
  "MESSENGER",
  "INSTAGRAM_DIRECT",
  "WHATSAPP",
] as const;

export type MetaDestinationType = (typeof META_DESTINATION_TYPES)[number];

export const META_CONVERSION_EVENTS = [
  "PURCHASE",
  "ADD_TO_CART",
  "INITIATE_CHECKOUT",
  "LEAD",
  "COMPLETE_REGISTRATION",
  "CONTACT",
  "VIEW_CONTENT",
  "SEARCH",
] as const;

export type MetaConversionEventType = (typeof META_CONVERSION_EVENTS)[number];

export const META_OPTIMIZATION_GOALS = [
  "CONVERSATIONS",
  "LINK_CLICKS",
  "LANDING_PAGE_VIEWS",
  "LEAD_GENERATION",
  "OFFSITE_CONVERSIONS",
  "REACH",
  "IMPRESSIONS",
  "POST_ENGAGEMENT",
  "PAGE_LIKES",
  "THRUPLAY",
] as const;

export const META_CTA_TYPES: MetaAdCallToActionType[] = [
  "SHOP_NOW",
  "LEARN_MORE",
  "SIGN_UP",
  "ORDER_NOW",
  "CONTACT_US",
  "MESSAGE_PAGE",
  "SEND_WHATSAPP_MESSAGE",
  "GET_QUOTE",
  "BOOK_TRAVEL",
];

export const META_PUBLISHER_PLATFORMS = [
  "facebook",
  "instagram",
  "audience_network",
  "messenger",
] as const;

export const MetaAdPromotedObjectInputSchema = z.object({
  pageId: z.string().trim().max(80).optional(),
  pixelId: z.string().trim().max(80).optional(),
  customEventType: z.enum(META_CONVERSION_EVENTS).optional(),
  customConversionId: z.string().trim().max(80).optional(),
});

export const MetaAdTargetingInputSchema = z.object({
  countries: z
    .array(
      z
        .string()
        .trim()
        .toUpperCase()
        .regex(/^[A-Z]{2}$/, "Each country must be a 2-letter ISO code (e.g. NG, GH, US)."),
    )
    .min(1, "Select at least one target country.")
    .max(25)
    .default(["NG"]),
  ageMin: z.number().int().min(18).max(65).default(18),
  ageMax: z.number().int().min(18).max(65).default(55),
  genders: z.array(z.number().int().min(0).max(2)).max(2).default([]),
  advantageAudience: z.boolean().optional(),
  advantagePlusPlacements: z.boolean().default(true),
  publisherPlatforms: z.array(z.enum(META_PUBLISHER_PLATFORMS)).max(4).optional(),
});

export const MetaAdScheduleInputSchema = z.object({
  startTime: z.string().trim().max(64).optional(),
  endTime: z.string().trim().max(64).optional(),
});

export const CreateLiveCampaignSchema = z.object({
  idempotencyKey: z.string().trim().min(8).max(120).optional(),
  adAccountId: z.string().trim().min(1).max(80),
  pageId: z.string().trim().min(1).max(80),
  instagramActorId: z.string().trim().max(80).optional(),
  campaignName: z.string().trim().min(2).max(120),
  buyingType: z.enum(["AUCTION"]).default("AUCTION"),
  budgetStrategy: z.enum(["adset", "campaign"]).default("adset"),
  objective: z.enum(META_AD_OBJECTIVES),
  specialAdCategories: z.array(z.string().trim().max(40)).max(5).default([]),
  budgetType: z.enum(["daily", "lifetime"]).default("daily"),
  /** Major currency amount in the Ad Account's own currency (e.g. 5000 NGN, 25 USD, 2500 JPY). */
  dailyBudgetMajor: z.number().finite().positive().max(100_000_000).optional(),
  /** Legacy field alias kept compatible with existing UI/clients. */
  dailyBudgetNaira: z.number().finite().positive().max(100_000_000).optional(),
  /** Optional explicit minor-unit budget in the Ad Account currency. */
  dailyBudgetMinor: z.number().int().positive().max(10_000_000_000).optional(),
  lifetimeBudgetMajor: z.number().finite().positive().max(1_000_000_000).optional(),
  lifetimeBudgetMinor: z.number().int().positive().max(100_000_000_000).optional(),
  bidStrategy: z.enum(["LOWEST_COST_WITHOUT_CAP", "COST_CAP"]).default("LOWEST_COST_WITHOUT_CAP"),
  bidAmountMajor: z.number().finite().positive().max(10_000_000).optional(),
  bidAmountMinor: z.number().int().positive().max(1_000_000_000).optional(),
  adSetName: z.string().trim().min(2).max(120),
  destinationType: z.enum(META_DESTINATION_TYPES).optional(),
  promotedObject: MetaAdPromotedObjectInputSchema.optional(),
  optimizationGoal: z.enum(META_OPTIMIZATION_GOALS).optional(),
  billingEvent: z.enum(["IMPRESSIONS", "LINK_CLICKS"]).default("IMPRESSIONS"),
  targeting: MetaAdTargetingInputSchema.optional(),
  targetingSummary: z.string().trim().max(240).optional(),
  schedule: MetaAdScheduleInputSchema.optional(),
  adName: z.string().trim().min(2).max(120),
  headline: z.string().trim().min(2).max(120),
  primaryText: z.string().trim().min(2).max(500),
  description: z.string().trim().max(250).optional(),
  displayLink: z.string().trim().max(120).optional(),
  urlTags: z.string().trim().max(300).optional(),
  destinationUrl: z.string().trim().min(8).max(500),
  adFormat: z.enum(["single_image", "carousel", "video"]).optional(),
  mediaUrl: z.string().trim().max(500).optional(),
  mediaItems: z
    .array(
      z.object({
        id: z.string().trim().min(1).max(80),
        kind: z.enum(["image", "video"]),
        url: z.string().trim().min(1).max(500),
        label: z.string().trim().max(120).optional(),
        mimeType: z.string().trim().max(100).optional(),
        sizeBytes: z.number().int().nonnegative().max(100_000_000).optional(),
        thumbnailUrl: z.string().trim().max(500).optional(),
        headline: z.string().trim().max(120).optional(),
        description: z.string().trim().max(250).optional(),
        destinationUrl: z.string().trim().max(500).optional(),
        metaImageHash: z.string().trim().max(120).optional(),
        metaVideoId: z.string().trim().max(120).optional(),
      }),
    )
    .max(10)
    .optional(),
  imageHash: z.string().trim().max(120).optional(),
  callToActionType: z
    .enum([
      "SHOP_NOW",
      "LEARN_MORE",
      "SIGN_UP",
      "ORDER_NOW",
      "CONTACT_US",
      "MESSAGE_PAGE",
      "SEND_WHATSAPP_MESSAGE",
      "GET_QUOTE",
      "BOOK_TRAVEL",
    ])
    .default("SHOP_NOW"),
  partnershipGrantId: z.string().trim().min(1).max(160).optional(),
});

export type CreateLiveCampaignInput = z.infer<typeof CreateLiveCampaignSchema>;

export const UpdatePartialCampaignCreativeSchema = z.object({
  campaignName: z.string().trim().min(2).max(120).optional(),
  pageId: z.string().trim().min(1).max(80).optional(),
  instagramActorId: z.string().trim().max(80).optional(),
  adName: z.string().trim().min(2).max(120),
  headline: z.string().trim().min(2).max(120),
  primaryText: z.string().trim().min(2).max(500),
  description: z.string().trim().max(250).optional(),
  displayLink: z.string().trim().max(120).optional(),
  urlTags: z.string().trim().max(300).optional(),
  destinationUrl: z.string().trim().min(8).max(500),
  adFormat: z.enum(["single_image", "carousel", "video"]).optional(),
  mediaUrl: z.string().trim().max(500).optional(),
  mediaItems: z
    .array(
      z.object({
        id: z.string().trim().min(1).max(80),
        kind: z.enum(["image", "video"]),
        url: z.string().trim().min(1).max(500),
        label: z.string().trim().max(120).optional(),
        mimeType: z.string().trim().max(100).optional(),
        sizeBytes: z.number().int().nonnegative().max(100_000_000).optional(),
        thumbnailUrl: z.string().trim().max(500).optional(),
        headline: z.string().trim().max(120).optional(),
        description: z.string().trim().max(250).optional(),
        destinationUrl: z.string().trim().max(500).optional(),
        metaImageHash: z.string().trim().max(120).optional(),
        metaVideoId: z.string().trim().max(120).optional(),
      }),
    )
    .max(10)
    .optional(),
  callToActionType: z
    .enum([
      "SHOP_NOW",
      "LEARN_MORE",
      "SIGN_UP",
      "ORDER_NOW",
      "CONTACT_US",
      "MESSAGE_PAGE",
      "SEND_WHATSAPP_MESSAGE",
      "GET_QUOTE",
      "BOOK_TRAVEL",
    ])
    .optional(),
});

export type UpdatePartialCampaignCreativeInput = z.infer<
  typeof UpdatePartialCampaignCreativeSchema
>;

export const MutateLiveAdSchema = z.object({
  idempotencyKey: z.string().trim().min(8).max(120).optional(),
  entityType: z.enum(["campaign", "adset", "ad"]),
  entityId: z.string().trim().min(1).max(120),
  action: z.enum(["activate", "pause", "update_budget"]),
  dailyBudgetMajor: z.number().finite().positive().max(100_000_000).optional(),
  dailyBudgetNaira: z.number().finite().positive().max(100_000_000).optional(),
  dailyBudgetMinor: z.number().int().positive().max(10_000_000_000).optional(),
  expectedCurrency: z.string().trim().toUpperCase().max(8).optional(),
  confirmedSpendModal: z.boolean().default(false),
});

export const SyncLiveAdsSchema = z.object({
  adAccountId: z.string().trim().max(80).optional(),
  campaignId: z.string().trim().max(120).optional(),
});

const PRIVATE_HOST_PATTERNS: RegExp[] = [
  /^localhost$/i,
  /\.local$/i,
  /\.internal$/i,
  /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/,
  /^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/,
  /^192\.168\.\d{1,3}\.\d{1,3}$/,
  /^169\.254\.\d{1,3}\.\d{1,3}$/,
  /^0\.0\.0\.0$/,
  /^::1$/,
  /^fe80:/i,
  /^fc00:/i,
  /^fd[0-9a-f]{2}:/i,
];

function isPrivate172Ipv4(hostname: string): boolean {
  const m = hostname.match(/^172\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/);
  if (!m?.[1]) return false;
  const second = Number(m[1]);
  return second >= 16 && second <= 31;
}

export function validatePublicHttpsUrl(rawUrl: string): {
  valid: boolean;
  normalizedUrl?: string | undefined;
  reason?: string | undefined;
} {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { valid: false, reason: "URL is required." };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, reason: "Enter a valid public https:// URL." };
  }
  if (parsed.protocol !== "https:") {
    return {
      valid: false,
      reason: "Meta Ads requires an https:// URL for destination and creative media.",
    };
  }
  if (parsed.username || parsed.password) {
    return { valid: false, reason: "URLs containing credentials are not permitted." };
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!host || !host.includes(".")) {
    return { valid: false, reason: "Enter a publicly routable domain name." };
  }
  if (isPrivate172Ipv4(host) || PRIVATE_HOST_PATTERNS.some((rx) => rx.test(host))) {
    return {
      valid: false,
      reason: "Localhost and private network URLs are blocked for Meta creative delivery.",
    };
  }
  return { valid: true, normalizedUrl: parsed.toString() };
}

const SAFE_INTERNAL_CATALOG_MEDIA_RX = /^\/api\/catalog\/media\/([A-Za-z0-9_-]{6,80})$/;

export function extractInternalCatalogMediaId(rawUrl: string | undefined): string | null {
  if (!rawUrl) return null;
  const match = rawUrl.trim().match(SAFE_INTERNAL_CATALOG_MEDIA_RX);
  return match?.[1] ?? null;
}

export function validateAdMediaRef(rawUrl: string): {
  valid: boolean;
  normalizedUrl?: string | undefined;
  isInternalUpload?: boolean | undefined;
  reason?: string | undefined;
} {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { valid: false, reason: "Media URL is required." };
  }
  if (SAFE_INTERNAL_CATALOG_MEDIA_RX.test(trimmed)) {
    return { valid: true, normalizedUrl: trimmed, isInternalUpload: true };
  }
  const httpsCheck = validatePublicHttpsUrl(trimmed);
  return httpsCheck.valid
    ? { valid: true, normalizedUrl: httpsCheck.normalizedUrl, isInternalUpload: false }
    : { valid: false, reason: httpsCheck.reason };
}

export function allowedDestinationTypesForObjective(
  objective: CreateLiveCampaignInput["objective"],
): MetaDestinationType[] {
  switch (objective) {
    case "OUTCOME_AWARENESS":
      return ["WEBSITE", "ON_PAGE", "ON_POST"];
    case "OUTCOME_TRAFFIC":
      return ["WEBSITE", "MESSENGER", "INSTAGRAM_DIRECT", "WHATSAPP"];
    case "OUTCOME_ENGAGEMENT":
      return ["ON_POST", "ON_PAGE", "MESSENGER", "INSTAGRAM_DIRECT", "WHATSAPP", "WEBSITE"];
    case "OUTCOME_LEADS":
      return ["ON_AD", "WEBSITE", "MESSENGER", "INSTAGRAM_DIRECT", "WHATSAPP"];
    case "OUTCOME_SALES":
    default:
      return ["WEBSITE", "MESSENGER", "INSTAGRAM_DIRECT", "WHATSAPP"];
  }
}

export function defaultDestinationTypeForObjective(
  objective: CreateLiveCampaignInput["objective"],
): MetaDestinationType {
  switch (objective) {
    case "OUTCOME_ENGAGEMENT":
      return "ON_POST";
    case "OUTCOME_LEADS":
      return "ON_AD";
    case "OUTCOME_AWARENESS":
    case "OUTCOME_TRAFFIC":
    case "OUTCOME_SALES":
    default:
      return "WEBSITE";
  }
}

export function allowedOptimizationGoalsForObjective(
  objective: CreateLiveCampaignInput["objective"],
  destinationType?: MetaDestinationType | string,
): (typeof META_OPTIMIZATION_GOALS)[number][] {
  const dest = (destinationType || defaultDestinationTypeForObjective(objective)).toUpperCase();
  if (objective === "OUTCOME_AWARENESS") {
    return ["REACH", "IMPRESSIONS"];
  }
  if (objective === "OUTCOME_TRAFFIC") {
    if (dest === "MESSENGER" || dest === "INSTAGRAM_DIRECT" || dest === "WHATSAPP") {
      return ["CONVERSATIONS", "LINK_CLICKS", "REACH", "IMPRESSIONS"];
    }
    return ["LINK_CLICKS", "LANDING_PAGE_VIEWS", "REACH", "IMPRESSIONS"];
  }
  if (objective === "OUTCOME_ENGAGEMENT") {
    if (dest === "ON_PAGE") return ["PAGE_LIKES", "REACH", "IMPRESSIONS"];
    if (dest === "MESSENGER" || dest === "INSTAGRAM_DIRECT" || dest === "WHATSAPP") {
      return ["CONVERSATIONS", "LINK_CLICKS", "REACH"];
    }
    if (dest === "WEBSITE") return ["LINK_CLICKS", "LANDING_PAGE_VIEWS", "POST_ENGAGEMENT"];
    return ["POST_ENGAGEMENT", "THRUPLAY", "REACH", "IMPRESSIONS"];
  }
  if (objective === "OUTCOME_LEADS") {
    if (dest === "ON_AD") return ["LEAD_GENERATION"];
    if (dest === "MESSENGER" || dest === "INSTAGRAM_DIRECT" || dest === "WHATSAPP") {
      return ["CONVERSATIONS", "LINK_CLICKS"];
    }
    return ["OFFSITE_CONVERSIONS", "LINK_CLICKS", "LANDING_PAGE_VIEWS"];
  }
  // OUTCOME_SALES
  if (dest === "MESSENGER" || dest === "INSTAGRAM_DIRECT" || dest === "WHATSAPP") {
    return ["CONVERSATIONS", "LINK_CLICKS"];
  }
  return ["OFFSITE_CONVERSIONS", "LINK_CLICKS", "LANDING_PAGE_VIEWS"];
}

export function defaultOptimizationGoalForObjective(
  objective: CreateLiveCampaignInput["objective"],
  destinationType?: MetaDestinationType | string,
): (typeof META_OPTIMIZATION_GOALS)[number] {
  const dest = destinationType ?? defaultDestinationTypeForObjective(objective);
  const allowed = allowedOptimizationGoalsForObjective(objective, dest);
  if (objective === "OUTCOME_SALES" && dest === "WEBSITE") {
    return "LINK_CLICKS";
  }
  return allowed[0] ?? "LINK_CLICKS";
}

export function buildMetaPromotedObject(params: {
  objective?: string | undefined;
  destinationType?: string | undefined;
  optimizationGoal: string;
  pageId?: string | undefined;
  pixelId?: string | undefined;
  customEventType?: string | undefined;
  customConversionId?: string | undefined;
}): Record<string, unknown> | undefined {
  const pixelId = params.pixelId?.trim();
  const customConversionId = params.customConversionId?.trim();
  const pageId = params.pageId?.trim();
  const dest = (params.destinationType || "").toUpperCase();
  const goal = params.optimizationGoal.toUpperCase();
  const obj = (params.objective || "").toUpperCase();

  if (customConversionId) {
    return { custom_conversion_id: customConversionId };
  }
  if (pixelId && (goal === "OFFSITE_CONVERSIONS" || dest === "WEBSITE" || obj === "OUTCOME_SALES")) {
    return {
      pixel_id: pixelId,
      custom_event_type: (params.customEventType || "PURCHASE").toUpperCase(),
    };
  }
  if (pageId) {
    if (
      dest === "ON_PAGE" ||
      dest === "ON_POST" ||
      dest === "ON_AD" ||
      dest === "MESSENGER" ||
      dest === "INSTAGRAM_DIRECT" ||
      dest === "WHATSAPP" ||
      goal === "PAGE_LIKES" ||
      goal === "POST_ENGAGEMENT" ||
      goal === "LEAD_GENERATION" ||
      goal === "CONVERSATIONS" ||
      obj === "OUTCOME_ENGAGEMENT" ||
      obj === "OUTCOME_LEADS"
    ) {
      return { page_id: pageId };
    }
  }
  return undefined;
}

export function normalizeTargetingSpec(
  input: Partial<MetaAdTargetingSpec> | undefined,
  specialAdCategories: string[],
): MetaAdTargetingSpec {
  const hasRestrictedCategory = specialAdCategories.some((c) =>
    ["HOUSING", "EMPLOYMENT", "CREDIT", "ISSUES_ELECTIONS_POLITICS"].includes(c.toUpperCase()),
  );
  const countries =
    input?.countries && input.countries.length > 0
      ? Array.from(new Set(input.countries.map((c) => c.trim().toUpperCase()).filter(Boolean)))
      : ["NG"];
  const rawAgeMin = Math.max(18, Math.min(65, Math.round(input?.ageMin ?? 18)));
  const rawAgeMax = Math.max(rawAgeMin, Math.min(65, Math.round(input?.ageMax ?? 55)));
  const advantagePlusPlacements = input?.advantagePlusPlacements ?? true;
  const advantageAudience = input?.advantageAudience ?? advantagePlusPlacements;
  const publisherPlatforms =
    !advantagePlusPlacements && input?.publisherPlatforms && input.publisherPlatforms.length > 0
      ? Array.from(new Set(input.publisherPlatforms))
      : undefined;

  return {
    countries,
    ageMin: hasRestrictedCategory ? 18 : rawAgeMin,
    ageMax: hasRestrictedCategory ? 65 : rawAgeMax,
    genders: hasRestrictedCategory
      ? []
      : (input?.genders ?? []).filter((g) => g === 1 || g === 2).slice(0, 2),
    advantageAudience,
    advantagePlusPlacements,
    ...(publisherPlatforms ? { publisherPlatforms } : {}),
  };
}

export function formatMetaTargetingSummary(targeting: MetaAdTargetingSpec): string {
  const countriesText =
    targeting.countries.length <= 3
      ? targeting.countries.join(", ")
      : `${targeting.countries.slice(0, 3).join(", ")} +${targeting.countries.length - 3}`;
  const genderText =
    targeting.genders.length === 1
      ? targeting.genders[0] === 1
        ? "Men"
        : targeting.genders[0] === 2
          ? "Women"
          : "All genders"
      : "All genders";
  const placementText = targeting.advantagePlusPlacements
    ? "Advantage+ Placements"
    : targeting.publisherPlatforms && targeting.publisherPlatforms.length > 0
      ? targeting.publisherPlatforms.map((p) => p.replace("_", " ")).join(", ")
      : "Manual Placements";
  return `${countriesText} · Ages ${targeting.ageMin}–${targeting.ageMax} · ${genderText} · ${placementText}`;
}

export function resolveValidatedDailyBudgetMinor(params: {
  currency: string;
  dailyBudgetMinor?: number | undefined;
  dailyBudgetMajor?: number | undefined;
  dailyBudgetNaira?: number | undefined;
  accountMinDailyBudgetMinor?: number | undefined;
}): {
  ok: boolean;
  dailyBudgetMinor?: number | undefined;
  error?: string | undefined;
  remediation?: string | undefined;
} {
  const currency = (params.currency || "NGN").trim().toUpperCase() || "NGN";
  const majorInput = params.dailyBudgetMajor ?? params.dailyBudgetNaira;
  const minor =
    params.dailyBudgetMinor !== undefined
      ? Math.round(params.dailyBudgetMinor)
      : majorInput !== undefined
        ? majorBudgetToMinor(majorInput, currency)
        : 0;

  if (!Number.isFinite(minor) || minor <= 0) {
    return {
      ok: false,
      error: `Daily budget must be greater than zero in ${currency}.`,
      remediation: `Enter a positive daily budget denominated in ${currency}.`,
    };
  }

  // Fallback sensible floor when Meta hasn't returned min_daily_budget yet:
  // 1 minor unit is invalid on Meta for most currencies; require at least 100 minor (e.g. 1.00 USD or 100 JPY) unless Meta account states lower.
  const defaultFloorMinor =
    getMetaCurrencyMinorFactor(currency) === 1
      ? currency === "JPY"
        ? 100
        : 500
      : currency === "NGN"
        ? 50_000
        : 100;
  const minRequiredMinor =
    params.accountMinDailyBudgetMinor && params.accountMinDailyBudgetMinor > 0
      ? params.accountMinDailyBudgetMinor
      : defaultFloorMinor;

  if (minor < minRequiredMinor) {
    return {
      ok: false,
      error: `Daily budget (${formatAdCurrencyMinor(minor, currency)}) is below Meta's minimum daily budget of ${formatAdCurrencyMinor(minRequiredMinor, currency)} for this ${currency} ad account.`,
      remediation: `Increase the daily budget to at least ${formatAdCurrencyMinor(minRequiredMinor, currency)}.`,
    };
  }

  return { ok: true, dailyBudgetMinor: minor };
}

const DISALLOWED_AD_COPY_PATTERNS: Array<{ rx: RegExp; reason: string }> = [
  {
    rx: /\b(guaranteed?\s+income|get\s+rich\s+quick|100%\s+cure)\b/i,
    reason: "Copy contains prohibited misleading financial or medical guarantee claims.",
  },
  {
    rx: /<\s*script\b/i,
    reason: "HTML script tags are not permitted in ad copy.",
  },
];

export interface PolicyValidationResult {
  valid: boolean;
  issues: string[];
  normalizedDestinationUrl?: string | undefined;
  normalizedMediaUrl?: string | undefined;
  normalizedAdFormat?: MetaAdFormat | undefined;
  normalizedMediaItems?: MetaAdMediaItem[] | undefined;
  resolvedDailyBudgetMinor?: number | undefined;
  resolvedLifetimeBudgetMinor?: number | undefined;
  resolvedBidAmountMinor?: number | undefined;
  targeting?: MetaAdTargetingSpec | undefined;
  optimizationGoal?: (typeof META_OPTIMIZATION_GOALS)[number] | undefined;
  destinationType?: MetaDestinationType | undefined;
  promotedObject?: {
    pageId?: string | undefined;
    pixelId?: string | undefined;
    customEventType?: string | undefined;
    customConversionId?: string | undefined;
  } | undefined;
}

export function validateMetaAdCreationPolicy(params: {
  input: CreateLiveCampaignInput;
  adAccount: Pick<
    MetaAdAccountRecord,
    "currency" | "minDailyBudgetMinor" | "accountStatus" | "name"
  >;
}): PolicyValidationResult {
  const issues: string[] = [];
  const currency = (params.adAccount.currency || "NGN").trim().toUpperCase();

  const budgetCheck = resolveValidatedDailyBudgetMinor({
    currency,
    dailyBudgetMinor: params.input.dailyBudgetMinor,
    dailyBudgetMajor: params.input.dailyBudgetMajor,
    dailyBudgetNaira: params.input.dailyBudgetNaira,
    accountMinDailyBudgetMinor: params.adAccount.minDailyBudgetMinor,
  });
  if (!budgetCheck.ok && budgetCheck.error) {
    issues.push(budgetCheck.error);
  }

  const destCheck = validatePublicHttpsUrl(params.input.destinationUrl);
  if (!destCheck.valid && destCheck.reason) {
    issues.push(`Destination URL: ${destCheck.reason}`);
  }

  let normalizedMediaUrl: string | undefined;
  if (params.input.mediaUrl?.trim()) {
    const mediaCheck = validateAdMediaRef(params.input.mediaUrl);
    if (!mediaCheck.valid && mediaCheck.reason) {
      issues.push(`Creative Media URL: ${mediaCheck.reason}`);
    } else {
      normalizedMediaUrl = mediaCheck.normalizedUrl;
    }
  }

  let normalizedMediaItems: MetaAdMediaItem[] | undefined;
  const rawItems = params.input.mediaItems ?? [];
  const requestedFormat: MetaAdFormat | undefined = params.input.adFormat;
  if (rawItems.length > 0) {
    const checkedItems: MetaAdMediaItem[] = [];
    for (let i = 0; i < rawItems.length; i++) {
      const item = rawItems[i]!;
      const mediaCheck = validateAdMediaRef(item.url);
      if (!mediaCheck.valid || !mediaCheck.normalizedUrl) {
        issues.push(`Media item #${i + 1}: ${mediaCheck.reason || "Invalid media URL."}`);
        continue;
      }
      let normalizedThumb: string | undefined;
      if (item.thumbnailUrl?.trim()) {
        const thumbCheck = validateAdMediaRef(item.thumbnailUrl);
        if (!thumbCheck.valid || !thumbCheck.normalizedUrl) {
          issues.push(
            `Media item #${i + 1} thumbnail: ${thumbCheck.reason || "Invalid thumbnail URL."}`,
          );
          continue;
        }
        normalizedThumb = thumbCheck.normalizedUrl;
      }
      let normalizedCardDest: string | undefined;
      if (item.destinationUrl?.trim()) {
        const cardUrlCheck = validatePublicHttpsUrl(item.destinationUrl);
        if (!cardUrlCheck.valid || !cardUrlCheck.normalizedUrl) {
          issues.push(
            `Carousel card #${i + 1} URL: ${cardUrlCheck.reason || "Enter a valid https:// URL."}`,
          );
          continue;
        }
        normalizedCardDest = cardUrlCheck.normalizedUrl;
      }
      checkedItems.push({
        id: item.id,
        kind: item.kind,
        url: mediaCheck.normalizedUrl,
        ...(item.label ? { label: item.label } : {}),
        ...(item.mimeType ? { mimeType: item.mimeType } : {}),
        ...(item.sizeBytes !== undefined ? { sizeBytes: item.sizeBytes } : {}),
        ...(normalizedThumb ? { thumbnailUrl: normalizedThumb } : {}),
        ...(item.headline?.trim() ? { headline: item.headline.trim() } : {}),
        ...(item.description?.trim() ? { description: item.description.trim() } : {}),
        ...(normalizedCardDest ? { destinationUrl: normalizedCardDest } : {}),
        ...(item.metaImageHash ? { metaImageHash: item.metaImageHash } : {}),
        ...(item.metaVideoId ? { metaVideoId: item.metaVideoId } : {}),
      });
    }
    normalizedMediaItems = checkedItems;
  }

  const imageCount = (normalizedMediaItems ?? []).filter((m) => m.kind === "image").length;
  const videoCount = (normalizedMediaItems ?? []).filter((m) => m.kind === "video").length;
  const normalizedAdFormat: MetaAdFormat =
    requestedFormat ??
    (videoCount > 0 ? "video" : imageCount >= 2 ? "carousel" : "single_image");

  if (normalizedAdFormat === "carousel") {
    if (videoCount > 0) {
      issues.push("Carousel ads currently support photos only (2 to 10 images).");
    }
    if (imageCount < 2) {
      issues.push("Upload at least 2 photos to create a Carousel ad, or switch to Single Image.");
    }
    if (imageCount > 10) {
      issues.push("Meta Carousel ads support a maximum of 10 photos.");
    }
  } else if (normalizedAdFormat === "video") {
    if (videoCount === 0 && !normalizedMediaUrl) {
      issues.push("Upload a video (MP4, MOV, or WebM) or paste a video URL for a Video ad.");
    }
    if (videoCount > 1) {
      issues.push("Upload 1 video per Video ad.");
    }
  }

  if (!normalizedMediaUrl && normalizedMediaItems && normalizedMediaItems[0]) {
    normalizedMediaUrl =
      normalizedMediaItems[0].kind === "video"
        ? normalizedMediaItems[0].thumbnailUrl || normalizedMediaItems[0].url
        : normalizedMediaItems[0].url;
  }

  for (const pat of DISALLOWED_AD_COPY_PATTERNS) {
    if (pat.rx.test(params.input.headline) || pat.rx.test(params.input.primaryText)) {
      issues.push(pat.reason);
    }
  }

  const normalizedCategories = params.input.specialAdCategories.map((c) => c.trim().toUpperCase());
  const rawAgeMin = params.input.targeting?.ageMin ?? 18;
  const rawAgeMax = params.input.targeting?.ageMax ?? 55;
  if (rawAgeMin > rawAgeMax) {
    issues.push("Minimum target age cannot exceed maximum target age.");
  }
  if (
    normalizedCategories.some((c) =>
      ["HOUSING", "EMPLOYMENT", "CREDIT", "ISSUES_ELECTIONS_POLITICS"].includes(c),
    ) &&
    ((params.input.targeting?.genders?.length ?? 0) > 0 || rawAgeMin !== 18 || rawAgeMax !== 65)
  ) {
    // Normalize automatically on build, or require compliant selection
    if ((params.input.targeting?.genders?.length ?? 0) > 0) {
      issues.push(
        "Special Ad Category campaigns (Housing, Employment, Credit, Politics) cannot restrict targeting by gender.",
      );
    }
  }

  const targeting = normalizeTargetingSpec(params.input.targeting, normalizedCategories);
  if (
    !targeting.advantagePlusPlacements &&
    (!targeting.publisherPlatforms || targeting.publisherPlatforms.length === 0)
  ) {
    issues.push("Select at least one placement platform or enable Advantage+ Placements.");
  }

  if (params.input.schedule?.startTime && params.input.schedule?.endTime) {
    const startMs = Date.parse(params.input.schedule.startTime);
    const endMs = Date.parse(params.input.schedule.endTime);
    if (Number.isNaN(startMs) || Number.isNaN(endMs)) {
      issues.push("Schedule start and end dates must be valid ISO timestamps.");
    } else if (endMs <= startMs) {
      issues.push("Campaign schedule end time must be after the start time.");
    } else if (endMs <= Date.now()) {
      issues.push("Campaign schedule end time must be in the future.");
    }
  }

  const destinationType =
    params.input.destinationType ?? defaultDestinationTypeForObjective(params.input.objective);
  const optimizationGoal =
    params.input.optimizationGoal ??
    defaultOptimizationGoalForObjective(params.input.objective, destinationType);
  if (params.input.billingEvent === "LINK_CLICKS" && optimizationGoal !== "LINK_CLICKS") {
    issues.push("Billing event LINK_CLICKS requires optimization goal LINK_CLICKS.");
  }

  const budgetType = params.input.budgetType ?? "daily";
  let resolvedLifetimeBudgetMinor: number | undefined;
  if (budgetType === "lifetime") {
    const minor =
      params.input.lifetimeBudgetMinor !== undefined
        ? Math.round(params.input.lifetimeBudgetMinor)
        : params.input.lifetimeBudgetMajor !== undefined
          ? majorBudgetToMinor(params.input.lifetimeBudgetMajor, currency)
          : 0;
    if (!Number.isFinite(minor) || minor <= 0) {
      issues.push(`Lifetime budget must be greater than zero in ${currency}.`);
    } else {
      resolvedLifetimeBudgetMinor = minor;
    }
    if (!params.input.schedule?.endTime) {
      issues.push("Lifetime budget requires a Schedule End date and time.");
    }
  }

  let resolvedBidAmountMinor: number | undefined;
  if (params.input.bidStrategy === "COST_CAP") {
    const bidMinor =
      params.input.bidAmountMinor !== undefined
        ? Math.round(params.input.bidAmountMinor)
        : params.input.bidAmountMajor !== undefined
          ? majorBudgetToMinor(params.input.bidAmountMajor, currency)
          : 0;
    if (!Number.isFinite(bidMinor) || bidMinor <= 0) {
      issues.push(`Cost cap bid amount must be greater than zero in ${currency}.`);
    } else {
      resolvedBidAmountMinor = bidMinor;
    }
  }

  const pixelId = params.input.promotedObject?.pixelId?.trim() || undefined;
  const customConversionId = params.input.promotedObject?.customConversionId?.trim() || undefined;
  if (optimizationGoal === "OFFSITE_CONVERSIONS" && !pixelId && !customConversionId) {
    issues.push(
      "Offsite Conversions requires a Meta Dataset / Pixel ID (or switch Performance Goal to Link Clicks / Landing Page Views).",
    );
  }

  const promotedObject = {
    pageId: params.input.promotedObject?.pageId?.trim() || params.input.pageId,
    ...(pixelId ? { pixelId } : {}),
    ...(params.input.promotedObject?.customEventType
      ? { customEventType: params.input.promotedObject.customEventType }
      : {}),
    ...(customConversionId ? { customConversionId } : {}),
  };

  return {
    valid: issues.length === 0,
    issues,
    normalizedDestinationUrl: destCheck.normalizedUrl,
    normalizedMediaUrl,
    normalizedAdFormat,
    ...(normalizedMediaItems?.length ? { normalizedMediaItems } : {}),
    resolvedDailyBudgetMinor: budgetCheck.dailyBudgetMinor,
    resolvedLifetimeBudgetMinor,
    resolvedBidAmountMinor,
    targeting,
    optimizationGoal,
    destinationType,
    promotedObject,
  };
}

export function buildMetaCampaignCreatePayload(params: {
  name: string;
  objective: CreateLiveCampaignInput["objective"];
  specialAdCategories: string[];
  budgetStrategy?: "adset" | "campaign" | undefined;
  dailyBudgetMinor?: number | undefined;
  lifetimeBudgetMinor?: number | undefined;
  bidStrategy?: "LOWEST_COST_WITHOUT_CAP" | "COST_CAP" | undefined;
}): Record<string, unknown> {
  const categories = params.specialAdCategories
    .map((c) => c.trim().toUpperCase())
    .filter((c) => c.length > 0 && c !== "NONE");
  const isCbo = params.budgetStrategy === "campaign";
  const body: Record<string, unknown> = {
    name: params.name.trim(),
    objective: params.objective,
    status: "PAUSED",
    buying_type: "AUCTION",
    special_ad_categories: categories,
  };
  if (isCbo) {
    if (params.lifetimeBudgetMinor && params.lifetimeBudgetMinor > 0) {
      body["lifetime_budget"] = String(Math.round(params.lifetimeBudgetMinor));
    } else if (params.dailyBudgetMinor && params.dailyBudgetMinor > 0) {
      body["daily_budget"] = String(Math.round(params.dailyBudgetMinor));
    }
    body["bid_strategy"] = params.bidStrategy ?? "LOWEST_COST_WITHOUT_CAP";
  } else {
    body["is_adset_budget_sharing_enabled"] = false;
  }
  return body;
}

export function buildMetaAdSetCreatePayload(params: {
  name: string;
  metaCampaignId: string;
  objective?: string | undefined;
  budgetStrategy?: "adset" | "campaign" | undefined;
  budgetType?: "daily" | "lifetime" | undefined;
  dailyBudgetMinor: number;
  lifetimeBudgetMinor?: number | undefined;
  optimizationGoal: string;
  billingEvent: "IMPRESSIONS" | "LINK_CLICKS";
  bidStrategy?: "LOWEST_COST_WITHOUT_CAP" | "COST_CAP" | undefined;
  bidAmountMinor?: number | undefined;
  destinationType?: string | undefined;
  pageId?: string | undefined;
  promotedObject?: {
    pageId?: string | undefined;
    pixelId?: string | undefined;
    customEventType?: string | undefined;
    customConversionId?: string | undefined;
  } | undefined;
  targeting: MetaAdTargetingSpec;
  schedule?: MetaAdScheduleSpec | undefined;
}): Record<string, unknown> {
  const useAdvantageAudience =
    params.targeting.advantageAudience !== undefined
      ? params.targeting.advantageAudience
      : !(!params.targeting.advantagePlusPlacements && params.targeting.publisherPlatforms?.length);
  const targetingPayload: Record<string, unknown> = {
    geo_locations: {
      countries: params.targeting.countries,
    },
    age_min: useAdvantageAudience ? Math.min(params.targeting.ageMin, 25) : params.targeting.ageMin,
    age_max: useAdvantageAudience ? 65 : params.targeting.ageMax,
  };
  if (useAdvantageAudience && (params.targeting.ageMax < 65 || params.targeting.ageMin > 25)) {
    targetingPayload["age_range"] = [params.targeting.ageMin, params.targeting.ageMax];
  }
  if (params.targeting.genders.length > 0) {
    targetingPayload["genders"] = params.targeting.genders;
  }
  if (!params.targeting.advantagePlusPlacements && params.targeting.publisherPlatforms?.length) {
    targetingPayload["publisher_platforms"] = params.targeting.publisherPlatforms;
  }
  targetingPayload["targeting_automation"] = {
    advantage_audience: useAdvantageAudience ? 1 : 0,
  };

  const body: Record<string, unknown> = {
    name: params.name.trim(),
    campaign_id: params.metaCampaignId,
    billing_event: params.billingEvent,
    optimization_goal: params.optimizationGoal,
    targeting: targetingPayload,
    status: "PAUSED",
  };

  if (params.budgetStrategy !== "campaign") {
    if (params.budgetType === "lifetime" && params.lifetimeBudgetMinor && params.lifetimeBudgetMinor > 0) {
      body["lifetime_budget"] = String(Math.round(params.lifetimeBudgetMinor));
    } else {
      body["daily_budget"] = String(Math.round(params.dailyBudgetMinor));
    }
    const strategy = params.bidStrategy ?? "LOWEST_COST_WITHOUT_CAP";
    body["bid_strategy"] = strategy;
    if (strategy === "COST_CAP" && params.bidAmountMinor && params.bidAmountMinor > 0) {
      body["bid_amount"] = Math.round(params.bidAmountMinor);
    }
  }

  if (params.destinationType) {
    body["destination_type"] = params.destinationType;
  }

  const promotedObjectPayload = buildMetaPromotedObject({
    objective: params.objective,
    destinationType: params.destinationType,
    optimizationGoal: params.optimizationGoal,
    pageId: params.promotedObject?.pageId ?? params.pageId,
    pixelId: params.promotedObject?.pixelId,
    customEventType: params.promotedObject?.customEventType,
    customConversionId: params.promotedObject?.customConversionId,
  });
  if (promotedObjectPayload) {
    body["promoted_object"] = promotedObjectPayload;
  }

  if (params.schedule?.startTime) {
    body["start_time"] = new Date(params.schedule.startTime).toISOString();
  }
  if (params.schedule?.endTime) {
    body["end_time"] = new Date(params.schedule.endTime).toISOString();
  }
  return body;
}

export function buildMetaAdCreativeCreatePayload(params: {
  name: string;
  pageId: string;
  instagramActorId?: string | undefined;
  headline: string;
  primaryText: string;
  description?: string | undefined;
  displayLink?: string | undefined;
  urlTags?: string | undefined;
  destinationUrl: string;
  adFormat?: MetaAdFormat | undefined;
  mediaItems?: MetaAdMediaItem[] | undefined;
  imageHash?: string | undefined;
  videoId?: string | undefined;
  videoThumbnailHash?: string | undefined;
  videoThumbnailUrl?: string | undefined;
  mediaUrl?: string | undefined;
  callToActionType?: MetaAdCallToActionType | undefined;
  partnershipContentId?: string | undefined;
}): Record<string, unknown> {
  const ctaType = params.callToActionType || "SHOP_NOW";
  const imageItems = (params.mediaItems ?? []).filter((m) => m.kind === "image");
  const isCarousel = params.adFormat === "carousel" || imageItems.length >= 2;
  const isVideo =
    params.adFormat === "video" ||
    Boolean(params.videoId) ||
    (params.mediaItems ?? []).some((m) => m.kind === "video");

  const objectStorySpec: Record<string, unknown> = {
    page_id: params.pageId,
  };
  if (params.instagramActorId) {
    objectStorySpec["instagram_user_id"] = params.instagramActorId;
  }

  if (isVideo && params.videoId) {
    const videoData: Record<string, unknown> = {
      video_id: params.videoId,
      message: params.primaryText.trim(),
      title: params.headline.trim(),
      call_to_action: {
        type: ctaType,
        value: { link: params.destinationUrl },
      },
    };
    if (params.description?.trim()) {
      videoData["link_description"] = params.description.trim();
    }
    if (params.videoThumbnailHash) {
      videoData["image_hash"] = params.videoThumbnailHash;
    } else if (params.videoThumbnailUrl) {
      videoData["image_url"] = params.videoThumbnailUrl;
    }
    objectStorySpec["video_data"] = videoData;
  } else if (isCarousel && imageItems.length >= 2) {
    const childAttachments = imageItems.slice(0, 10).map((item, idx) => {
      const cardLink = item.destinationUrl?.trim() || params.destinationUrl;
      const card: Record<string, unknown> = {
        link: cardLink,
        name: item.headline?.trim() || `${params.headline.trim()} (${idx + 1})`,
        call_to_action: {
          type: ctaType,
          value: { link: cardLink },
        },
      };
      const cardDesc = item.description?.trim() || params.description?.trim();
      if (cardDesc) card["description"] = cardDesc;
      if (item.metaImageHash) {
        card["image_hash"] = item.metaImageHash;
      } else if (item.url && /^https:\/\//i.test(item.url)) {
        card["picture"] = item.url;
      }
      return card;
    });
    const linkData: Record<string, unknown> = {
      link: params.destinationUrl,
      message: params.primaryText.trim(),
      child_attachments: childAttachments,
      multi_share_optimized: true,
    };
    if (params.displayLink?.trim()) {
      linkData["caption"] = params.displayLink.trim();
    }
    objectStorySpec["link_data"] = linkData;
  } else {
    const linkData: Record<string, unknown> = {
      link: params.destinationUrl,
      message: params.primaryText.trim(),
      name: params.headline.trim(),
      call_to_action: {
        type: ctaType,
        value: { link: params.destinationUrl },
      },
    };
    if (params.description?.trim()) {
      linkData["description"] = params.description.trim();
    }
    if (params.displayLink?.trim()) {
      linkData["caption"] = params.displayLink.trim();
    }
    const singleHash = params.imageHash || imageItems[0]?.metaImageHash;
    if (singleHash) {
      linkData["image_hash"] = singleHash;
    } else if (params.mediaUrl && /^https:\/\//i.test(params.mediaUrl)) {
      linkData["picture"] = params.mediaUrl;
    }
    objectStorySpec["link_data"] = linkData;
  }

  return {
    name: `${params.name.trim()} Creative`,
    object_story_spec: objectStorySpec,
    ...(params.urlTags?.trim() ? { url_tags: params.urlTags.trim() } : {}),
    ...(params.partnershipContentId
      ? { partnership_content_id: params.partnershipContentId }
      : {}),
  };
}

export function buildMetaAdCreatePayload(params: {
  name: string;
  metaAdSetId: string;
  metaCreativeId: string;
}): Record<string, unknown> {
  return {
    name: params.name.trim(),
    adset_id: params.metaAdSetId,
    creative: { creative_id: params.metaCreativeId },
    status: "PAUSED",
  };
}

/**
 * Reconstructs live extended hierarchy state (effectiveStatus, creativeId, targeting,
 * schedule, partial-failure stage, and policy issues) onto workspace rows from the
 * append-only `meta_ad_actions` ledger so PostgreSQL storage stays 100% schema-safe.
 */
export function enrichAdsWorkspaceFromAudits(params: {
  campaigns: MetaCampaignEntity[];
  adSets: MetaAdSetEntity[];
  ads: MetaAdEntity[];
  audits: MetaAdAuditAction[];
}): {
  campaigns: MetaCampaignEntity[];
  adSets: MetaAdSetEntity[];
  ads: MetaAdEntity[];
} {
  // Process chronologically oldest -> newest so latest state wins per entity
  const chronological = [...params.audits].sort(
    (a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt),
  );

  const campMeta = new Map<string, Partial<MetaCampaignEntity>>();
  const setMeta = new Map<string, Partial<MetaAdSetEntity>>();
  const adMeta = new Map<string, Partial<MetaAdEntity>>();

  for (const act of chronological) {
    const after = (act.afterState ?? {}) as Record<string, unknown>;
    if (act.entityType === "campaign") {
      const prev = campMeta.get(act.entityId) ?? {};
      const next: Partial<MetaCampaignEntity> = { ...prev };
      if (typeof after["effectiveStatus"] === "string") {
        next.effectiveStatus = after["effectiveStatus"] as MetaAdEffectiveStatus;
      }
      if (typeof after["configuredStatus"] === "string") {
        next.configuredStatus = after["configuredStatus"];
      }
      if (Array.isArray(after["issuesInfo"])) {
        next.issuesInfo = after["issuesInfo"] as MetaAdIssueInfo[];
      }
      if (typeof after["creationStage"] === "string") {
        next.creationStage = after["creationStage"] as MetaAdCreationStage;
      }
      if (typeof after["failedStage"] === "string") {
        next.failedStage = after["failedStage"] as "adset" | "creative" | "ad";
      } else if (after["creationStage"] === "complete") {
        delete next.failedStage;
        delete next.failureMessage;
      }
      if (typeof after["failureMessage"] === "string") {
        next.failureMessage = after["failureMessage"];
      }
      if (typeof after["idempotencyKey"] === "string") {
        next.idempotencyKey = after["idempotencyKey"];
      }
      if (typeof after["lastSyncedAt"] === "string") {
        next.lastSyncedAt = after["lastSyncedAt"];
      }
      if (typeof after["budgetStrategy"] === "string") {
        next.budgetStrategy = after["budgetStrategy"] as "adset" | "campaign";
      }
      if (typeof after["buyingType"] === "string") {
        next.buyingType = after["buyingType"] as "AUCTION";
      }
      campMeta.set(act.entityId, next);

      // Also propagate nested targeting/schedule/creative metadata captured at campaign creation/resume
      const adSetId = typeof after["adSetId"] === "string" ? after["adSetId"] : undefined;
      if (adSetId) {
        const sPrev = setMeta.get(adSetId) ?? {};
        const sNext: Partial<MetaAdSetEntity> = { ...sPrev };
        if (after["targeting"] && typeof after["targeting"] === "object") {
          sNext.targeting = after["targeting"] as MetaAdTargetingSpec;
        }
        if (after["schedule"] && typeof after["schedule"] === "object") {
          sNext.schedule = after["schedule"] as MetaAdScheduleSpec;
        }
        if (typeof after["destinationType"] === "string") {
          sNext.destinationType = after["destinationType"];
        }
        if (after["promotedObject"] && typeof after["promotedObject"] === "object") {
          sNext.promotedObject = after["promotedObject"] as MetaAdSetEntity["promotedObject"];
        }
        if (typeof after["bidStrategy"] === "string") {
          sNext.bidStrategy = after["bidStrategy"] as "LOWEST_COST_WITHOUT_CAP" | "COST_CAP";
        }
        if (typeof after["bidAmountMinor"] === "number") {
          sNext.bidAmountMinor = after["bidAmountMinor"];
        }
        if (typeof after["budgetType"] === "string") {
          sNext.budgetType = after["budgetType"] as "daily" | "lifetime";
        }
        if (typeof after["lifetimeBudgetMinor"] === "number") {
          sNext.lifetimeBudgetMinor = after["lifetimeBudgetMinor"];
        }
        if (typeof after["adSetEffectiveStatus"] === "string") {
          sNext.effectiveStatus = after["adSetEffectiveStatus"] as MetaAdEffectiveStatus;
        }
        setMeta.set(adSetId, sNext);
      }

      const adId = typeof after["adId"] === "string" ? after["adId"] : undefined;
      if (adId) {
        const aPrev = adMeta.get(adId) ?? {};
        const aNext: Partial<MetaAdEntity> = { ...aPrev };
        if (typeof after["metaCreativeId"] === "string") {
          aNext.metaCreativeId = after["metaCreativeId"];
        }
        if (typeof after["metaImageHash"] === "string") {
          aNext.metaImageHash = after["metaImageHash"];
        }
        if (typeof after["metaVideoId"] === "string") {
          aNext.metaVideoId = after["metaVideoId"];
        }
        if (typeof after["adFormat"] === "string") {
          aNext.adFormat = after["adFormat"] as MetaAdFormat;
        }
        if (Array.isArray(after["mediaItems"])) {
          aNext.mediaItems = after["mediaItems"] as MetaAdMediaItem[];
        }
        if (typeof after["callToActionType"] === "string") {
          aNext.callToActionType = after["callToActionType"] as MetaAdCallToActionType;
        }
        if (typeof after["description"] === "string") {
          aNext.description = after["description"];
        }
        if (typeof after["displayLink"] === "string") {
          aNext.displayLink = after["displayLink"];
        }
        if (typeof after["urlTags"] === "string") {
          aNext.urlTags = after["urlTags"];
        }
        if (typeof after["adEffectiveStatus"] === "string") {
          aNext.effectiveStatus = after["adEffectiveStatus"] as MetaAdEffectiveStatus;
        }
        adMeta.set(adId, aNext);
      }
    } else if (act.entityType === "adset") {
      const prev = setMeta.get(act.entityId) ?? {};
      const next: Partial<MetaAdSetEntity> = { ...prev };
      if (typeof after["effectiveStatus"] === "string") {
        next.effectiveStatus = after["effectiveStatus"] as MetaAdEffectiveStatus;
      }
      if (Array.isArray(after["issuesInfo"])) {
        next.issuesInfo = after["issuesInfo"] as MetaAdIssueInfo[];
      }
      if (after["targeting"] && typeof after["targeting"] === "object") {
        next.targeting = after["targeting"] as MetaAdTargetingSpec;
      }
      if (after["schedule"] && typeof after["schedule"] === "object") {
        next.schedule = after["schedule"] as MetaAdScheduleSpec;
      }
      if (typeof after["lastSyncedAt"] === "string") {
        next.lastSyncedAt = after["lastSyncedAt"];
      }
      setMeta.set(act.entityId, next);
    } else if (act.entityType === "ad") {
      const prev = adMeta.get(act.entityId) ?? {};
      const next: Partial<MetaAdEntity> = { ...prev };
      if (typeof after["effectiveStatus"] === "string") {
        next.effectiveStatus = after["effectiveStatus"] as MetaAdEffectiveStatus;
      }
      if (typeof after["metaCreativeId"] === "string") {
        next.metaCreativeId = after["metaCreativeId"];
      }
      if (typeof after["metaImageHash"] === "string") {
        next.metaImageHash = after["metaImageHash"];
      }
      if (typeof after["metaVideoId"] === "string") {
        next.metaVideoId = after["metaVideoId"];
      }
      if (typeof after["adFormat"] === "string") {
        next.adFormat = after["adFormat"] as MetaAdFormat;
      }
      if (Array.isArray(after["mediaItems"])) {
        next.mediaItems = after["mediaItems"] as MetaAdMediaItem[];
      }
      if (typeof after["callToActionType"] === "string") {
        next.callToActionType = after["callToActionType"] as MetaAdCallToActionType;
      }
      if (Array.isArray(after["issuesInfo"])) {
        next.issuesInfo = after["issuesInfo"] as MetaAdIssueInfo[];
      }
      if (typeof after["lastSyncedAt"] === "string") {
        next.lastSyncedAt = after["lastSyncedAt"];
      }
      adMeta.set(act.entityId, next);
    }
  }

  return {
    campaigns: params.campaigns.map((c) => ({
      ...c,
      ...(campMeta.get(c.id) ?? {}),
    })),
    adSets: params.adSets.map((s) => ({
      ...s,
      ...(setMeta.get(s.id) ?? {}),
    })),
    ads: params.ads.map((a) => ({
      ...a,
      ...(adMeta.get(a.id) ?? {}),
    })),
  };
}
