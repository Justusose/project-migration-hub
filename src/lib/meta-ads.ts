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
  type MetaAdIssueInfo,
  type MetaAdScheduleSpec,
  type MetaAdSetEntity,
  type MetaAdTargetingSpec,
  type MetaCampaignEntity,
} from "./meta-capabilities";

export const META_AD_OBJECTIVES = [
  "OUTCOME_SALES",
  "OUTCOME_LEADS",
  "OUTCOME_ENGAGEMENT",
  "OUTCOME_TRAFFIC",
] as const;

export const META_SPECIAL_AD_CATEGORIES = [
  "HOUSING",
  "EMPLOYMENT",
  "CREDIT",
  "ISSUES_ELECTIONS_POLITICS",
] as const;

export const META_OPTIMIZATION_GOALS = [
  "CONVERSATIONS",
  "LINK_CLICKS",
  "LANDING_PAGE_VIEWS",
  "LEAD_GENERATION",
  "OFFSITE_CONVERSIONS",
  "REACH",
  "IMPRESSIONS",
  "POST_ENGAGEMENT",
] as const;

export const META_CTA_TYPES: MetaAdCallToActionType[] = [
  "SHOP_NOW",
  "LEARN_MORE",
  "SIGN_UP",
  "ORDER_NOW",
  "CONTACT_US",
  "MESSAGE_PAGE",
];

export const META_PUBLISHER_PLATFORMS = [
  "facebook",
  "instagram",
  "audience_network",
  "messenger",
] as const;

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
  objective: z.enum(META_AD_OBJECTIVES),
  specialAdCategories: z.array(z.string().trim().max(40)).max(5).default([]),
  /** Major currency amount in the Ad Account's own currency (e.g. 5000 NGN, 25 USD, 2500 JPY). */
  dailyBudgetMajor: z.number().finite().positive().max(100_000_000).optional(),
  /** Legacy field alias kept compatible with existing UI/clients. */
  dailyBudgetNaira: z.number().finite().positive().max(100_000_000).optional(),
  /** Optional explicit minor-unit budget in the Ad Account currency. */
  dailyBudgetMinor: z.number().int().positive().max(10_000_000_000).optional(),
  adSetName: z.string().trim().min(2).max(120),
  optimizationGoal: z.enum(META_OPTIMIZATION_GOALS).optional(),
  billingEvent: z.enum(["IMPRESSIONS", "LINK_CLICKS"]).default("IMPRESSIONS"),
  targeting: MetaAdTargetingInputSchema.optional(),
  targetingSummary: z.string().trim().max(240).optional(),
  schedule: MetaAdScheduleInputSchema.optional(),
  adName: z.string().trim().min(2).max(120),
  headline: z.string().trim().min(2).max(120),
  primaryText: z.string().trim().min(2).max(500),
  destinationUrl: z.string().trim().min(8).max(500),
  mediaUrl: z.string().trim().max(500).optional(),
  imageHash: z.string().trim().max(120).optional(),
  callToActionType: z
    .enum(["SHOP_NOW", "LEARN_MORE", "SIGN_UP", "ORDER_NOW", "CONTACT_US", "MESSAGE_PAGE"])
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
  destinationUrl: z.string().trim().min(8).max(500),
  mediaUrl: z.string().trim().max(500).optional(),
  callToActionType: z
    .enum(["SHOP_NOW", "LEARN_MORE", "SIGN_UP", "ORDER_NOW", "CONTACT_US", "MESSAGE_PAGE"])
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

export function defaultOptimizationGoalForObjective(
  objective: CreateLiveCampaignInput["objective"],
): (typeof META_OPTIMIZATION_GOALS)[number] {
  switch (objective) {
    case "OUTCOME_LEADS":
      return "LEAD_GENERATION";
    case "OUTCOME_SALES":
      return "LINK_CLICKS";
    case "OUTCOME_ENGAGEMENT":
      return "POST_ENGAGEMENT";
    case "OUTCOME_TRAFFIC":
    default:
      return "LINK_CLICKS";
  }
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
  resolvedDailyBudgetMinor?: number | undefined;
  targeting?: MetaAdTargetingSpec | undefined;
  optimizationGoal?: (typeof META_OPTIMIZATION_GOALS)[number] | undefined;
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
    const mediaCheck = validatePublicHttpsUrl(params.input.mediaUrl);
    if (!mediaCheck.valid && mediaCheck.reason) {
      issues.push(`Creative Media URL: ${mediaCheck.reason}`);
    } else {
      normalizedMediaUrl = mediaCheck.normalizedUrl;
    }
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

  const optimizationGoal =
    params.input.optimizationGoal ?? defaultOptimizationGoalForObjective(params.input.objective);
  if (params.input.billingEvent === "LINK_CLICKS" && optimizationGoal !== "LINK_CLICKS") {
    issues.push("Billing event LINK_CLICKS requires optimization goal LINK_CLICKS.");
  }

  return {
    valid: issues.length === 0,
    issues,
    normalizedDestinationUrl: destCheck.normalizedUrl,
    normalizedMediaUrl,
    resolvedDailyBudgetMinor: budgetCheck.dailyBudgetMinor,
    targeting,
    optimizationGoal,
  };
}

export function buildMetaCampaignCreatePayload(params: {
  name: string;
  objective: CreateLiveCampaignInput["objective"];
  specialAdCategories: string[];
}): Record<string, unknown> {
  const categories = params.specialAdCategories
    .map((c) => c.trim().toUpperCase())
    .filter((c) => c.length > 0 && c !== "NONE");
  return {
    name: params.name.trim(),
    objective: params.objective,
    status: "PAUSED",
    buying_type: "AUCTION",
    special_ad_categories: categories,
    is_adset_budget_sharing_enabled: false,
  };
}

export function buildMetaAdSetCreatePayload(params: {
  name: string;
  metaCampaignId: string;
  dailyBudgetMinor: number;
  optimizationGoal: string;
  billingEvent: "IMPRESSIONS" | "LINK_CLICKS";
  targeting: MetaAdTargetingSpec;
  schedule?: MetaAdScheduleSpec | undefined;
}): Record<string, unknown> {
  const useAdvantageAudience = !(
    !params.targeting.advantagePlusPlacements && params.targeting.publisherPlatforms?.length
  );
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
  if (!useAdvantageAudience) {
    targetingPayload["publisher_platforms"] = params.targeting.publisherPlatforms;
    targetingPayload["targeting_automation"] = { advantage_audience: 0 };
  } else {
    targetingPayload["targeting_automation"] = { advantage_audience: 1 };
  }

  const body: Record<string, unknown> = {
    name: params.name.trim(),
    campaign_id: params.metaCampaignId,
    daily_budget: String(Math.round(params.dailyBudgetMinor)),
    billing_event: params.billingEvent,
    optimization_goal: params.optimizationGoal,
    bid_strategy: "LOWEST_COST_WITHOUT_CAP",
    targeting: targetingPayload,
    status: "PAUSED",
  };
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
  destinationUrl: string;
  imageHash?: string | undefined;
  mediaUrl?: string | undefined;
  callToActionType?: MetaAdCallToActionType | undefined;
  partnershipContentId?: string | undefined;
}): Record<string, unknown> {
  const linkData: Record<string, unknown> = {
    link: params.destinationUrl,
    message: params.primaryText.trim(),
    name: params.headline.trim(),
    call_to_action: {
      type: params.callToActionType || "SHOP_NOW",
      value: { link: params.destinationUrl },
    },
  };
  if (params.imageHash) {
    linkData["image_hash"] = params.imageHash;
  } else if (params.mediaUrl) {
    linkData["picture"] = params.mediaUrl;
  }

  const objectStorySpec: Record<string, unknown> = {
    page_id: params.pageId,
    link_data: linkData,
  };
  if (params.instagramActorId) {
    objectStorySpec["instagram_user_id"] = params.instagramActorId;
  }

  return {
    name: `${params.name.trim()} Creative`,
    object_story_spec: objectStorySpec,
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
        if (typeof after["callToActionType"] === "string") {
          aNext.callToActionType = after["callToActionType"] as MetaAdCallToActionType;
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
