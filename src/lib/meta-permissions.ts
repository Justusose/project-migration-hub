import { z } from "zod";

export const META_GRAPH_API_VERSION = "v21.0" as const;
export const META_PERMISSION_REGISTRY_VERSION = "2026-12-04.v21" as const;

export type MetaChannelKey = "facebook" | "instagram" | "whatsapp";
export type MetaLoginConfigKey = "facebook" | "instagram" | "whatsapp" | "all" | "instagram_login";
export type MetaAuthProvider = "meta" | "instagram_login";

export const MetaCapabilityIdSchema = z.enum([
  "fb_connect",
  "fb_messaging",
  "fb_publishing",
  "fb_comments_read",
  "fb_comments_reply",
  "ig_fb_connect",
  "ig_fb_messaging",
  "ig_fb_comments",
  "ig_fb_publishing",
  "ig_fb_insights",
  "ig_direct_connect",
  "ig_direct_messaging",
  "ig_direct_comments",
  "ig_direct_publishing",
  "ig_direct_insights",
  "wa_connect",
  "wa_messaging",
]);
export type MetaCapabilityId = z.infer<typeof MetaCapabilityIdSchema>;

export interface MetaCapabilityDefinition {
  id: MetaCapabilityId;
  channel: MetaChannelKey;
  provider: MetaAuthProvider;
  label: string;
  description: string;
  requiredPermissions: readonly string[];
  recommendedPermissions?: readonly string[] | undefined;
  dependsOn?: readonly MetaCapabilityId[] | undefined;
  /** Facebook Page task names accepted for this action (any match or MANAGE satisfies). */
  requiredAnyPageTasks?: readonly string[] | undefined;
  defaultOptIn: boolean;
  apiVersion: typeof META_GRAPH_API_VERSION;
  dashboardNote: string;
}

export const META_CAPABILITY_DEFINITIONS: Record<MetaCapabilityId, MetaCapabilityDefinition> = {
  fb_connect: {
    id: "fb_connect",
    channel: "facebook",
    provider: "meta",
    label: "Facebook Page Connection",
    description:
      "Discover owned Facebook Pages, read Page profile metadata, and subscribe Page webhooks.",
    requiredPermissions: ["pages_show_list", "pages_read_engagement"],
    requiredAnyPageTasks: ["MANAGE", "CREATE_CONTENT", "MODERATE", "MESSAGING", "ANALYZE"],
    defaultOptIn: true,
    apiVersion: META_GRAPH_API_VERSION,
    dashboardNote: "Core Page discovery & post reading permission pair.",
  },
  fb_messaging: {
    id: "fb_messaging",
    channel: "facebook",
    provider: "meta",
    label: "Messenger & Private Replies",
    description:
      "Send Messenger inbox replies, private DMs from comments, and manage Page webhook subscriptions.",
    requiredPermissions: ["pages_messaging", "pages_manage_metadata"],
    dependsOn: ["fb_connect"],
    requiredAnyPageTasks: ["MANAGE", "MESSAGING", "MODERATE"],
    defaultOptIn: true,
    apiVersion: META_GRAPH_API_VERSION,
    dashboardNote: "Requires Messenger webhook subscription + pages_manage_metadata on the Page.",
  },
  fb_publishing: {
    id: "fb_publishing",
    channel: "facebook",
    provider: "meta",
    label: "Facebook Page Publishing",
    description:
      "Publish posts, photos, and videos to your connected Facebook Page and edit/delete Page posts.",
    requiredPermissions: ["pages_manage_posts"],
    dependsOn: ["fb_connect"],
    requiredAnyPageTasks: ["MANAGE", "CREATE_CONTENT"],
    defaultOptIn: true,
    apiVersion: META_GRAPH_API_VERSION,
    dashboardNote: "Must hold CREATE_CONTENT or MANAGE task on the selected Page.",
  },
  fb_comments_read: {
    id: "fb_comments_read",
    channel: "facebook",
    provider: "meta",
    label: "Facebook Comment Sync & Social Leads",
    description:
      "Read post comments and commenter identities from your Page posts into Social Leads.",
    requiredPermissions: ["pages_read_user_content"],
    dependsOn: ["fb_connect"],
    requiredAnyPageTasks: ["MANAGE", "MODERATE", "CREATE_CONTENT"],
    defaultOptIn: true,
    apiVersion: META_GRAPH_API_VERSION,
    dashboardNote:
      "Reads user comments on your managed Page; do not pass 'Page Public Content Access' in OAuth scope.",
  },
  fb_comments_reply: {
    id: "fb_comments_reply",
    channel: "facebook",
    provider: "meta",
    label: "Facebook Public Comment Replies",
    description: "Post public replies and moderate comments on your Facebook Page posts.",
    requiredPermissions: ["pages_manage_engagement"],
    dependsOn: ["fb_connect", "fb_comments_read"],
    requiredAnyPageTasks: ["MANAGE", "MODERATE"],
    defaultOptIn: true,
    apiVersion: META_GRAPH_API_VERSION,
    dashboardNote: "Required to create or hide public replies under Page comments.",
  },
  ig_fb_connect: {
    id: "ig_fb_connect",
    channel: "instagram",
    provider: "meta",
    label: "Instagram Business Connection (via Facebook)",
    description:
      "Discover and link your Instagram Professional account via Facebook Page or Meta Unified Login.",
    requiredPermissions: ["instagram_basic", "pages_show_list", "pages_read_engagement"],
    recommendedPermissions: ["business_management"],
    defaultOptIn: true,
    apiVersion: META_GRAPH_API_VERSION,
    dashboardNote:
      "Uses Facebook Login / Meta Unified Login (never mix instagram_business_* scopes here).",
  },
  ig_fb_messaging: {
    id: "ig_fb_messaging",
    channel: "instagram",
    provider: "meta",
    label: "Instagram Direct Messages",
    description:
      "Send and receive Instagram DM replies and private comment DMs via Meta Graph API.",
    requiredPermissions: ["instagram_manage_messages"],
    dependsOn: ["ig_fb_connect"],
    defaultOptIn: true,
    apiVersion: META_GRAPH_API_VERSION,
    dashboardNote: "Requires Connected Tools / Allow access to messages in Instagram app settings.",
  },
  ig_fb_comments: {
    id: "ig_fb_comments",
    channel: "instagram",
    provider: "meta",
    label: "Instagram Comments & Social Leads",
    description: "Read media comments and post public replies for Social Leads.",
    requiredPermissions: ["instagram_manage_comments"],
    dependsOn: ["ig_fb_connect"],
    defaultOptIn: true,
    apiVersion: META_GRAPH_API_VERSION,
    dashboardNote: "Reads and replies to comments on owned Instagram Business media.",
  },
  ig_fb_publishing: {
    id: "ig_fb_publishing",
    channel: "instagram",
    provider: "meta",
    label: "Instagram Content Publishing",
    description: "Create and publish Instagram photo, carousel, and Reel posts from Social Studio.",
    requiredPermissions: ["instagram_content_publish"],
    dependsOn: ["ig_fb_connect"],
    defaultOptIn: true,
    apiVersion: META_GRAPH_API_VERSION,
    dashboardNote: "Requires Instagram Professional (Business or Creator) account.",
  },
  ig_fb_insights: {
    id: "ig_fb_insights",
    channel: "instagram",
    provider: "meta",
    label: "Instagram Insights (via Facebook)",
    description: "Read reach, impressions, and media insights when opted in and entitled.",
    requiredPermissions: ["instagram_manage_insights"],
    dependsOn: ["ig_fb_connect"],
    defaultOptIn: false,
    apiVersion: META_GRAPH_API_VERSION,
    dashboardNote:
      "Opt-in only when merchant requests Insights and holds instagram_manage_insights.",
  },
  ig_direct_connect: {
    id: "ig_direct_connect",
    channel: "instagram",
    provider: "instagram_login",
    label: "Direct Instagram Login Profile",
    description: "Authenticate standalone Instagram Professional account via Instagram Login API.",
    requiredPermissions: ["instagram_business_basic"],
    defaultOptIn: true,
    apiVersion: META_GRAPH_API_VERSION,
    dashboardNote: "Standalone Instagram Login app only (never mix Facebook pages_* scopes).",
  },
  ig_direct_messaging: {
    id: "ig_direct_messaging",
    channel: "instagram",
    provider: "instagram_login",
    label: "Instagram DMs (Direct Login)",
    description: "Send and receive Instagram Direct messages over graph.instagram.com.",
    requiredPermissions: ["instagram_business_manage_messages"],
    dependsOn: ["ig_direct_connect"],
    defaultOptIn: true,
    apiVersion: META_GRAPH_API_VERSION,
    dashboardNote: "Standalone Instagram Login messaging permission.",
  },
  ig_direct_comments: {
    id: "ig_direct_comments",
    channel: "instagram",
    provider: "instagram_login",
    label: "Instagram Comments (Direct Login)",
    description: "Sync comments and post public replies via graph.instagram.com.",
    requiredPermissions: ["instagram_business_manage_comments"],
    dependsOn: ["ig_direct_connect"],
    defaultOptIn: true,
    apiVersion: META_GRAPH_API_VERSION,
    dashboardNote: "Standalone Instagram Login comment moderation permission.",
  },
  ig_direct_publishing: {
    id: "ig_direct_publishing",
    channel: "instagram",
    provider: "instagram_login",
    label: "Instagram Publishing (Direct Login)",
    description: "Publish photos, carousels, and Reels via graph.instagram.com.",
    requiredPermissions: ["instagram_business_content_publish"],
    dependsOn: ["ig_direct_connect"],
    defaultOptIn: true,
    apiVersion: META_GRAPH_API_VERSION,
    dashboardNote: "Standalone Instagram Login publishing permission.",
  },
  ig_direct_insights: {
    id: "ig_direct_insights",
    channel: "instagram",
    provider: "instagram_login",
    label: "Instagram Insights (Direct Login)",
    description:
      "Read account & media insights via graph.instagram.com when opted in and entitled.",
    requiredPermissions: ["instagram_business_manage_insights"],
    dependsOn: ["ig_direct_connect"],
    defaultOptIn: false,
    apiVersion: META_GRAPH_API_VERSION,
    dashboardNote:
      "Opt-in Direct Login insights scope; never grants Facebook Login App Review approval.",
  },
  wa_connect: {
    id: "wa_connect",
    channel: "whatsapp",
    provider: "meta",
    label: "WhatsApp Business Account Discovery",
    description: "Discover WhatsApp Business Accounts, phone numbers, and message templates.",
    requiredPermissions: ["whatsapp_business_management", "business_management"],
    defaultOptIn: true,
    apiVersion: META_GRAPH_API_VERSION,
    dashboardNote: "Required to list WABA phone numbers and sync approved templates.",
  },
  wa_messaging: {
    id: "wa_messaging",
    channel: "whatsapp",
    provider: "meta",
    label: "WhatsApp Cloud API Messaging",
    description:
      "Send order updates, Paystack checkout links, and customer replies via WhatsApp Cloud API.",
    requiredPermissions: ["whatsapp_business_messaging"],
    dependsOn: ["wa_connect"],
    defaultOptIn: true,
    apiVersion: META_GRAPH_API_VERSION,
    dashboardNote: "Required to send WhatsApp Cloud API outbound messages.",
  },
};

export const META_PERMISSION_DESCRIPTIONS: Record<string, string> = {
  pages_show_list: "List managed Facebook Pages",
  pages_read_engagement: "Read Page posts and engagement counts",
  pages_messaging: "Send and receive Messenger DMs and private replies",
  pages_manage_metadata: "Subscribe Page webhooks and manage Page settings",
  pages_manage_posts: "Create, edit, and delete Facebook Page posts",
  pages_read_user_content: "Read user comments on owned Facebook Page posts",
  pages_manage_engagement: "Reply publicly to and moderate Facebook Page comments",
  instagram_basic: "Read linked Instagram Professional profile and media",
  instagram_manage_messages: "Send and receive Instagram Direct messages",
  instagram_manage_comments: "Read and reply to Instagram media comments",
  instagram_manage_engagement:
    "Manage engagement interactions on linked Instagram Professional media",
  instagram_content_publish: "Publish Instagram photos, carousels, and Reels",
  instagram_manage_insights: "Read Instagram Professional insights (Facebook Login)",
  business_management: "Discover Business Portfolio assets and WhatsApp accounts",
  whatsapp_business_management: "Read WhatsApp Business Accounts, phone numbers, and templates",
  whatsapp_business_messaging: "Send WhatsApp Cloud API messages",
  instagram_business_basic: "Read Instagram Professional profile and media (Direct Login)",
  instagram_business_manage_messages: "Send and receive Instagram DMs (Direct Login)",
  instagram_business_manage_comments: "Read and reply to Instagram comments (Direct Login)",
  instagram_business_content_publish: "Publish Instagram posts and Reels (Direct Login)",
  instagram_business_manage_insights:
    "Read Instagram insights via graph.instagram.com (Direct Login)",
};

/**
 * Dashboard Features are App Review / Dashboard configuration items and must NEVER
 * be sent in the OAuth `scope=` parameter.
 */
export const DASHBOARD_FEATURE_NAMES = [
  "Page Public Content Access",
  "Page Public Metadata Access",
  "Instagram Public Content Access",
  "Creator Partnership Authorization",
  "Business Asset User Profile Access",
  "Live Video API",
] as const;

export const EXCLUDED_META_SCOPES = [
  "email",
  "facebook_branded_content_ads_brand",
  "instagram_branded_content_ads_brand",
  "instagram_branded_content_brand",
  "instagram_branded_content_creator",
  "instagram_creator_marketplace_discovery",
  "facebook_creator_marketplace_discovery",
  "instagram_creator_marketplace_messaging",
  "user_friends",
  "user_birthday",
  "user_location",
  "user_photos",
  "user_videos",
  "user_posts",
] as const;

const EXCLUDED_META_SCOPE_SET = new Set<string>(EXCLUDED_META_SCOPES);

const NORMALIZED_DASHBOARD_FEATURE_SET = new Set(
  DASHBOARD_FEATURE_NAMES.flatMap((name) => [
    name.toLowerCase(),
    name.toLowerCase().replace(/[^a-z0-9]+/g, "_"),
    name.toLowerCase().replace(/\s+/g, ""),
  ]),
);

export const FACEBOOK_LOGIN_INSTAGRAM_SCOPES = [
  "instagram_basic",
  "instagram_manage_messages",
  "instagram_manage_comments",
  "instagram_content_publish",
] as const;

export const DIRECT_INSTAGRAM_LOGIN_SCOPES = [
  "instagram_business_basic",
  "instagram_business_manage_messages",
  "instagram_business_manage_comments",
  "instagram_business_content_publish",
] as const;

export const ALLOWLISTED_SCOPES_BY_CONFIG: Record<MetaLoginConfigKey, readonly string[]> = {
  facebook: [
    "pages_show_list",
    "pages_read_engagement",
    "pages_messaging",
    "pages_manage_metadata",
    "pages_manage_posts",
    "pages_read_user_content",
    "pages_manage_engagement",
  ],
  instagram: [
    "instagram_basic",
    "instagram_manage_messages",
    "instagram_manage_comments",
    "instagram_content_publish",
    "instagram_manage_insights",
    "pages_show_list",
    "pages_read_engagement",
    "business_management",
  ],
  whatsapp: ["whatsapp_business_management", "whatsapp_business_messaging", "business_management"],
  all: [
    "pages_show_list",
    "pages_read_engagement",
    "pages_messaging",
    "pages_manage_metadata",
    "pages_manage_posts",
    "pages_read_user_content",
    "pages_manage_engagement",
    "instagram_basic",
    "instagram_manage_messages",
    "instagram_manage_comments",
    "instagram_content_publish",
    "instagram_manage_insights",
    "whatsapp_business_management",
    "whatsapp_business_messaging",
    "business_management",
  ],
  instagram_login: [...DIRECT_INSTAGRAM_LOGIN_SCOPES, "instagram_business_manage_insights"],
};

/**
 * Additional official Meta Facebook Login scopes that operators legitimately include in
 * environment variable allowlists (e.g. META_SCOPES / META_FACEBOOK_SCOPES / META_ALL_SCOPES)
 * without expanding the default least-privilege capability scopes requested by resolveScopesForCapabilities.
 */
export const EXTENDED_ENV_ALLOWLIST_SCOPES_BY_CONFIG: Record<
  MetaLoginConfigKey,
  readonly string[]
> = {
  facebook: [
    ...ALLOWLISTED_SCOPES_BY_CONFIG.facebook,
    "public_profile",
    "business_management",
    "pages_utility_messaging",
    "pages_manage_ads",
    "read_insights",
    "leads_retrieval",
  ],
  instagram: [
    ...ALLOWLISTED_SCOPES_BY_CONFIG.instagram,
    "pages_manage_metadata",
    "pages_messaging",
    "pages_manage_posts",
    "pages_read_user_content",
    "pages_manage_engagement",
    "read_insights",
    "public_profile",
    "instagram_manage_engagement",
    "instagram_manage_events",
  ],
  whatsapp: [...ALLOWLISTED_SCOPES_BY_CONFIG.whatsapp, "public_profile"],
  all: [
    ...ALLOWLISTED_SCOPES_BY_CONFIG.all,
    "public_profile",
    "pages_utility_messaging",
    "pages_manage_ads",
    "read_insights",
    "leads_retrieval",
    "instagram_manage_engagement",
    "instagram_manage_events",
    "ads_read",
    "ads_management",
  ],
  instagram_login: [...ALLOWLISTED_SCOPES_BY_CONFIG.instagram_login],
};

export const CAPABILITY_IDS_BY_CHANNEL: Record<MetaChannelKey, readonly MetaCapabilityId[]> = {
  facebook: [
    "fb_connect",
    "fb_messaging",
    "fb_publishing",
    "fb_comments_read",
    "fb_comments_reply",
  ],
  instagram: [
    "ig_fb_connect",
    "ig_fb_messaging",
    "ig_fb_comments",
    "ig_fb_publishing",
    "ig_fb_insights",
    "ig_direct_connect",
    "ig_direct_messaging",
    "ig_direct_comments",
    "ig_direct_publishing",
    "ig_direct_insights",
  ],
  whatsapp: ["wa_connect", "wa_messaging"],
};

export const MetaEnvScopeConfigSchema = z.object({
  META_SCOPES: z.string().optional(),
  META_ALL_SCOPES: z.string().optional(),
  META_FACEBOOK_SCOPES: z.string().optional(),
  META_PAGE_SCOPES: z.string().optional(),
  META_INSTAGRAM_SCOPES: z.string().optional(),
  META_WHATSAPP_SCOPES: z.string().optional(),
  INSTAGRAM_SCOPES: z.string().optional(),
});

export function isMetaDashboardFeatureName(raw: string): boolean {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return false;
  const snake = trimmed.replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  const compact = trimmed.replace(/\s+/g, "");
  return (
    NORMALIZED_DASHBOARD_FEATURE_SET.has(trimmed) ||
    NORMALIZED_DASHBOARD_FEATURE_SET.has(snake) ||
    NORMALIZED_DASHBOARD_FEATURE_SET.has(compact)
  );
}

export class MetaScopeValidationError extends Error {
  readonly code:
    "unknown_scope" | "feature_not_oauth_scope" | "cross_provider_scope" | "empty_scope_list";
  readonly invalidTokens: string[];
  readonly configKey: MetaLoginConfigKey;

  constructor(params: {
    code: "unknown_scope" | "feature_not_oauth_scope" | "cross_provider_scope" | "empty_scope_list";
    message: string;
    invalidTokens: string[];
    configKey: MetaLoginConfigKey;
  }) {
    super(params.message);
    this.name = "MetaScopeValidationError";
    this.code = params.code;
    this.invalidTokens = params.invalidTokens;
    this.configKey = params.configKey;
  }
}

export function getCapabilityIdsForLoginConfig(
  configKey: MetaLoginConfigKey,
  requestedCapabilities?: readonly string[],
): MetaCapabilityId[] {
  const allowedDefs = Object.values(META_CAPABILITY_DEFINITIONS).filter((def) => {
    if (configKey === "instagram_login") return def.provider === "instagram_login";
    if (configKey === "facebook") return def.provider === "meta" && def.channel === "facebook";
    if (configKey === "instagram") return def.provider === "meta" && def.channel === "instagram";
    if (configKey === "whatsapp") return def.provider === "meta" && def.channel === "whatsapp";
    return def.provider === "meta";
  });
  const allowedIdSet = new Set(allowedDefs.map((d) => d.id));

  const expanded = new Set<MetaCapabilityId>();
  const addWithDeps = (id: MetaCapabilityId) => {
    if (!allowedIdSet.has(id) || expanded.has(id)) return;
    const def = META_CAPABILITY_DEFINITIONS[id];
    for (const dep of def.dependsOn ?? []) {
      addWithDeps(dep);
    }
    expanded.add(id);
  };

  if (requestedCapabilities && requestedCapabilities.length > 0) {
    for (const rawId of requestedCapabilities) {
      const clean = rawId.trim() as MetaCapabilityId;
      if (allowedIdSet.has(clean)) {
        addWithDeps(clean);
      }
    }
  }

  if (expanded.size === 0) {
    for (const def of allowedDefs) {
      if (def.defaultOptIn) {
        addWithDeps(def.id);
      }
    }
  }

  return Array.from(expanded);
}

export function resolveScopesForCapabilities(
  configKey: MetaLoginConfigKey,
  requestedCapabilities?: readonly string[],
): string[] {
  const capabilities = getCapabilityIdsForLoginConfig(configKey, requestedCapabilities);
  const collected: string[] = [];
  const seen = new Set<string>();
  const allowlist = new Set(ALLOWLISTED_SCOPES_BY_CONFIG[configKey]);

  for (const capId of capabilities) {
    const def = META_CAPABILITY_DEFINITIONS[capId];
    const perms = [...def.requiredPermissions, ...(def.recommendedPermissions ?? [])];
    for (const perm of perms) {
      if (allowlist.has(perm) && !seen.has(perm)) {
        seen.add(perm);
        collected.push(perm);
      }
    }
  }

  // Filter strictly in canonical allowlist order so emitted lists are deterministic
  return ALLOWLISTED_SCOPES_BY_CONFIG[configKey].filter((s) => seen.has(s));
}

export function parseValidatedMetaScopes(params: {
  configKey: MetaLoginConfigKey;
  rawValue: string;
}): string[] {
  const { configKey, rawValue } = params;
  const segments = rawValue
    .split(/[,;\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  if (segments.length === 0) {
    throw new MetaScopeValidationError({
      code: "empty_scope_list",
      configKey,
      invalidTokens: [],
      message: `No OAuth scopes were provided for ${configKey}.`,
    });
  }

  const featureHits: string[] = [];
  const crossProviderHits: string[] = [];
  const excludedHits: string[] = [];
  const unknownHits: string[] = [];
  const result: string[] = [];
  const seen = new Set<string>();

  const allowlist = new Set(EXTENDED_ENV_ALLOWLIST_SCOPES_BY_CONFIG[configKey]);
  const allMetaScopesSet = new Set(EXTENDED_ENV_ALLOWLIST_SCOPES_BY_CONFIG.all);
  const directIgSet = new Set<string>([
    ...DIRECT_INSTAGRAM_LOGIN_SCOPES,
    "instagram_business_manage_insights",
  ]);

  for (const seg of segments) {
    if (isMetaDashboardFeatureName(seg)) {
      featureHits.push(seg);
      continue;
    }

    const words = seg
      .split(/\s+/)
      .map((w) => w.trim().toLowerCase())
      .filter(Boolean);

    for (const token of words) {
      if (isMetaDashboardFeatureName(token)) {
        featureHits.push(token);
        continue;
      }

      if (configKey !== "instagram_login" && directIgSet.has(token)) {
        crossProviderHits.push(token);
        continue;
      }
      if (
        configKey === "instagram_login" &&
        !directIgSet.has(token) &&
        allMetaScopesSet.has(token)
      ) {
        crossProviderHits.push(token);
        continue;
      }

      if (EXCLUDED_META_SCOPE_SET.has(token)) {
        excludedHits.push(token);
        continue;
      }
      if (!allowlist.has(token)) {
        unknownHits.push(token);
        continue;
      }

      if (!seen.has(token)) {
        seen.add(token);
        result.push(token);
      }
    }
  }

  if (featureHits.length > 0) {
    throw new MetaScopeValidationError({
      code: "feature_not_oauth_scope",
      configKey,
      invalidTokens: featureHits,
      message: `Excluded Meta Dashboard feature(s) cannot be placed in OAuth scope: ${featureHits.join(", ")}.`,
    });
  }

  if (crossProviderHits.length > 0) {
    throw new MetaScopeValidationError({
      code: "cross_provider_scope",
      configKey,
      invalidTokens: crossProviderHits,
      message:
        configKey === "instagram_login"
          ? `Direct Instagram Login only accepts instagram_business_* scopes; cannot mix ${crossProviderHits.join(", ")}.`
          : `Facebook Login / Meta OAuth cannot mix Direct Instagram Login scopes (${crossProviderHits.join(", ")}).`,
    });
  }

  if (excludedHits.length > 0) {
    throw new MetaScopeValidationError({
      code: "unknown_scope",
      configKey,
      invalidTokens: excludedHits,
      message: `Excluded Meta scope(s) cannot be requested for ${configKey}: ${excludedHits.join(", ")}.`,
    });
  }

  if (unknownHits.length > 0) {
    throw new MetaScopeValidationError({
      code: "unknown_scope",
      configKey,
      invalidTokens: unknownHits,
      message: `Unknown or unauthorized scope(s) for ${configKey}: ${unknownHits.join(", ")}. Allowed: ${EXTENDED_ENV_ALLOWLIST_SCOPES_BY_CONFIG[configKey].join(", ")}.`,
    });
  }

  if (result.length === 0) {
    throw new MetaScopeValidationError({
      code: "empty_scope_list",
      configKey,
      invalidTokens: [],
      message: `No valid OAuth scopes remained for ${configKey}.`,
    });
  }

  return result;
}

export type MetaTokenValidityStatus =
  "valid" | "expired" | "revoked" | "invalid" | "missing" | "unverified";

export type MetaCapabilityGrantStatus =
  "granted" | "partial" | "declined" | "revoked" | "expired" | "task_missing" | "unverified";

export interface MetaCapabilityEvaluation {
  capability: MetaCapabilityId;
  label: string;
  description: string;
  status: MetaCapabilityGrantStatus;
  requiredPermissions: string[];
  grantedPermissions: string[];
  missingPermissions: string[];
  declinedPermissions: string[];
  missingTasks: string[];
  reason?: string | undefined;
  remedialAction?: string | undefined;
}

export interface MetaChannelCapabilitySnapshot {
  registryVersion: string;
  apiVersion: typeof META_GRAPH_API_VERSION;
  channel: MetaChannelKey;
  provider: MetaAuthProvider;
  assetId?: string | undefined;
  assetName?: string | undefined;
  tokenStatus: MetaTokenValidityStatus;
  tokenExpiresAt?: string | undefined;
  dataAccessExpiresAt?: string | undefined;
  optedInCapabilities: MetaCapabilityId[];
  grantedScopes: string[];
  declinedScopes: string[];
  missingScopes: string[];
  assetTasks: string[];
  missingTasks: string[];
  featureEntitlements: {
    pagePublicContentAccessRequired: boolean;
    pagePublicContentAccessNote: string;
  };
  capabilities: Record<string, MetaCapabilityEvaluation>;
  lastCheckedAt: string;
  lastErrorCode?: number | undefined;
  lastErrorMessage?: string | undefined;
}

export interface MetaPermissionBlockedDetails {
  error: string;
  code:
    | "meta_permission_missing"
    | "meta_permission_declined"
    | "meta_token_expired"
    | "meta_token_revoked"
    | "meta_task_missing"
    | "meta_channel_disconnected";
  channel: MetaChannelKey;
  capability: MetaCapabilityId;
  missingPermissions: string[];
  declinedPermissions: string[];
  missingTasks: string[];
  reconnectUrl: string;
  remedialAction: string;
}

export function buildMetaReconnectUrl(
  channel: MetaChannelKey,
  capabilities?: readonly MetaCapabilityId[],
): string {
  const params = new URLSearchParams({
    tab: "channels",
    permissions: channel,
    reconnect: channel,
  });
  if (capabilities && capabilities.length > 0) {
    params.set("capabilities", capabilities.join(","));
  }
  return `/settings?${params.toString()}`;
}

export function getCapabilityIdsForChannelProvider(
  channel: MetaChannelKey,
  provider: MetaAuthProvider = "meta",
): MetaCapabilityId[] {
  if (channel === "facebook") {
    return ["fb_connect", "fb_messaging", "fb_publishing", "fb_comments_read", "fb_comments_reply"];
  }
  if (channel === "whatsapp") {
    return ["wa_connect", "wa_messaging"];
  }
  return provider === "instagram_login"
    ? [
        "ig_direct_connect",
        "ig_direct_messaging",
        "ig_direct_comments",
        "ig_direct_publishing",
        "ig_direct_insights",
      ]
    : ["ig_fb_connect", "ig_fb_messaging", "ig_fb_comments", "ig_fb_publishing", "ig_fb_insights"];
}

export function validateMetaTokenFamily(params: {
  provider: MetaAuthProvider;
  accessToken?: string | undefined;
  grantedScopes?: readonly string[] | undefined;
}):
  | { ok: true }
  | {
      ok: false;
      code: "cross_provider_token" | "cross_provider_scope";
      reason: string;
      remedialAction: string;
    } {
  const token = (params.accessToken || "").trim();
  if (token) {
    const looksDirectIg = /^IG(?:AA|QV|QW|Q)/i.test(token);
    const looksFacebookToken = /^EAA/i.test(token);
    if (params.provider === "meta" && looksDirectIg) {
      return {
        ok: false,
        code: "cross_provider_token",
        reason:
          "A Direct Instagram Login token (IGAA/IGQV) cannot be used with the Facebook Login adapter (graph.facebook.com).",
        remedialAction:
          "Reconnect via Facebook Login or switch cleanly to Direct Instagram Login in Settings > Channels.",
      };
    }
    if (params.provider === "instagram_login" && looksFacebookToken) {
      return {
        ok: false,
        code: "cross_provider_token",
        reason:
          "A Facebook Login token (EAA...) cannot be used with the Direct Instagram Login adapter (graph.instagram.com).",
        remedialAction:
          "Reconnect via Direct Instagram Login or switch to Facebook Login in Settings > Channels.",
      };
    }
  }

  const scopes = (params.grantedScopes ?? []).map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (scopes.length > 0) {
    if (params.provider === "meta") {
      const foreign = scopes.filter((s) => s.startsWith("instagram_business_"));
      if (foreign.length > 0) {
        return {
          ok: false,
          code: "cross_provider_scope",
          reason: `Facebook Login adapter cannot accept Direct Login scope(s): ${foreign.join(", ")}.`,
          remedialAction:
            "Reauthorize using Facebook Login scopes (instagram_basic, instagram_manage_messages, etc.).",
        };
      }
    } else {
      const fbOnly = new Set(ALLOWLISTED_SCOPES_BY_CONFIG.all);
      const foreign = scopes.filter((s) => !s.startsWith("instagram_business_") && fbOnly.has(s));
      if (foreign.length > 0) {
        return {
          ok: false,
          code: "cross_provider_scope",
          reason: `Direct Instagram Login adapter cannot accept Facebook Login scope(s): ${foreign.join(", ")}.`,
          remedialAction: "Reauthorize using Direct Instagram Login scopes (instagram_business_*).",
        };
      }
    }
  }

  return { ok: true };
}

export function evaluateMetaChannelCapabilitySnapshot(params: {
  channel: MetaChannelKey;
  provider: MetaAuthProvider;
  assetId?: string | undefined;
  assetName?: string | undefined;
  tokenStatus: MetaTokenValidityStatus;
  tokenExpiresAt?: string | undefined;
  dataAccessExpiresAt?: string | undefined;
  grantedScopes: readonly string[];
  declinedScopes?: readonly string[] | undefined;
  assetTasks?: readonly string[] | undefined;
  optedInCapabilities?: readonly MetaCapabilityId[] | undefined;
  checkedAt?: string | undefined;
  lastErrorCode?: number | undefined;
  lastErrorMessage?: string | undefined;
}): MetaChannelCapabilitySnapshot {
  const checkedAt = params.checkedAt || new Date().toISOString();
  const channelCapIds = getCapabilityIdsForChannelProvider(params.channel, params.provider);
  const defaultOptInCaps = channelCapIds.filter(
    (id) => META_CAPABILITY_DEFINITIONS[id].defaultOptIn,
  );
  const optedIn =
    params.optedInCapabilities && params.optedInCapabilities.length > 0
      ? params.optedInCapabilities.filter((id) => channelCapIds.includes(id))
      : defaultOptInCaps;

  const grantedSet = new Set(
    params.grantedScopes.map((s) => s.trim().toLowerCase()).filter(Boolean),
  );
  const declinedSet = new Set(
    (params.declinedScopes ?? []).map((s) => s.trim().toLowerCase()).filter(Boolean),
  );
  const upperTasks = (params.assetTasks ?? []).map((t) => t.trim().toUpperCase()).filter(Boolean);
  const taskSet = new Set(upperTasks);

  const capabilities: Record<string, MetaCapabilityEvaluation> = {};
  const allMissingScopes = new Set<string>();
  const allMissingTasks = new Set<string>();

  for (const capId of channelCapIds) {
    const def = META_CAPABILITY_DEFINITIONS[capId];
    const required = [...def.requiredPermissions];
    const grantedForCap = required.filter((p) => grantedSet.has(p));
    const declinedForCap = required.filter((p) => declinedSet.has(p));
    const missingForCap = required.filter((p) => !grantedSet.has(p));

    const capTasksNeeded = def.requiredAnyPageTasks ?? [];
    const checkTasks =
      params.channel === "facebook" && upperTasks.length > 0 && capTasksNeeded.length > 0;
    const hasRequiredTask = !checkTasks || capTasksNeeded.some((task) => taskSet.has(task));
    const missingTasksForCap = hasRequiredTask ? [] : [...capTasksNeeded];

    if (optedIn.includes(capId)) {
      for (const m of missingForCap) allMissingScopes.add(m);
      for (const t of missingTasksForCap) allMissingTasks.add(t);
    }

    let status: MetaCapabilityGrantStatus = "granted";
    let reason: string | undefined;
    let remedialAction: string | undefined;

    if (params.tokenStatus === "expired") {
      status = "expired";
      reason = "Access token expired. Reconnect with Meta to obtain a fresh long-lived token.";
      remedialAction = `Reconnect ${params.channel} in Settings > Channels to refresh token.`;
    } else if (params.tokenStatus === "revoked") {
      status = "revoked";
      reason = "Meta access or permissions were revoked by the user or Page admin.";
      remedialAction = `Reconnect ${params.channel} with consent in Settings > Channels.`;
    } else if (params.tokenStatus === "invalid" || params.tokenStatus === "missing") {
      status = "unverified";
      reason = "No valid OAuth token is stored for this channel.";
      remedialAction = `Connect ${params.channel} via Meta OAuth in Settings > Channels.`;
    } else if (params.tokenStatus === "unverified" && grantedSet.size === 0) {
      status = "unverified";
      reason = "Live grant list has not been verified yet. Run health check or reconnect.";
      remedialAction = `Click Refresh permissions in Settings > Channels > Permissions.`;
    } else if (declinedForCap.length > 0) {
      status = "declined";
      reason = `Declined during Meta consent: ${declinedForCap.join(", ")}.`;
      remedialAction = `Reauthorize ${def.label} with consent to grant ${declinedForCap.join(", ")}.`;
    } else if (missingForCap.length > 0) {
      status = "partial";
      reason = `Missing Meta permission(s): ${missingForCap.join(", ")}.`;
      remedialAction = `Reconnect ${params.channel} and approve ${missingForCap.join(", ")}.`;
    } else if (missingTasksForCap.length > 0) {
      status = "task_missing";
      reason = `Your Facebook user lacks Page task (${missingTasksForCap.join(" or ")}) on ${params.assetName || "this Page"}.`;
      remedialAction =
        "Assign the required Page role/task in Facebook Business Portfolio, then refresh permissions.";
    }

    capabilities[capId] = {
      capability: capId,
      label: def.label,
      description: def.description,
      status,
      requiredPermissions: required,
      grantedPermissions: grantedForCap,
      missingPermissions: missingForCap,
      declinedPermissions: declinedForCap,
      missingTasks: missingTasksForCap,
      ...(reason ? { reason } : {}),
      ...(remedialAction ? { remedialAction } : {}),
    };
  }

  return {
    registryVersion: META_PERMISSION_REGISTRY_VERSION,
    apiVersion: META_GRAPH_API_VERSION,
    channel: params.channel,
    provider: params.provider,
    ...(params.assetId ? { assetId: params.assetId } : {}),
    ...(params.assetName ? { assetName: params.assetName } : {}),
    tokenStatus: params.tokenStatus,
    ...(params.tokenExpiresAt ? { tokenExpiresAt: params.tokenExpiresAt } : {}),
    ...(params.dataAccessExpiresAt ? { dataAccessExpiresAt: params.dataAccessExpiresAt } : {}),
    optedInCapabilities: optedIn,
    grantedScopes: Array.from(grantedSet),
    declinedScopes: Array.from(declinedSet),
    missingScopes: Array.from(allMissingScopes),
    assetTasks: upperTasks,
    missingTasks: Array.from(allMissingTasks),
    featureEntitlements: {
      pagePublicContentAccessRequired: false,
      pagePublicContentAccessNote:
        "Owned Facebook Page publishing, Messenger, and buyer comment sync use Page permissions (pages_show_list, pages_read_engagement, pages_read_user_content, pages_manage_engagement). 'Page Public Content Access' is a Dashboard Feature for unowned Pages and is excluded from OAuth scopes.",
    },
    capabilities,
    lastCheckedAt: checkedAt,
    ...(params.lastErrorCode !== undefined ? { lastErrorCode: params.lastErrorCode } : {}),
    ...(params.lastErrorMessage ? { lastErrorMessage: params.lastErrorMessage } : {}),
  };
}

export function checkMetaCapabilityAccess(params: {
  snapshot: MetaChannelCapabilitySnapshot | null | undefined;
  channel: MetaChannelKey;
  capability: MetaCapabilityId;
}): { allowed: true } | { allowed: false; details: MetaPermissionBlockedDetails } {
  const snap = params.snapshot;
  // Backward compatibility: legacy manually seeded or pre-registry test connections
  // without a capability snapshot continue to hit the Graph API directly unless revoked/blocked.
  if (!snap) {
    return { allowed: true };
  }

  const reconnectUrl = buildMetaReconnectUrl(params.channel, [params.capability]);
  const capEval = snap.capabilities[params.capability];
  const def = META_CAPABILITY_DEFINITIONS[params.capability];

  if (snap.tokenStatus === "expired") {
    return {
      allowed: false,
      details: {
        error: `${def.label} requires reconnecting ${params.channel}: your Meta token has expired.`,
        code: "meta_token_expired",
        channel: params.channel,
        capability: params.capability,
        missingPermissions: capEval?.missingPermissions ?? [],
        declinedPermissions: capEval?.declinedPermissions ?? [],
        missingTasks: [],
        reconnectUrl,
        remedialAction: `Reconnect ${params.channel} in Settings > Channels to renew access.`,
      },
    };
  }

  if (snap.tokenStatus === "revoked") {
    return {
      allowed: false,
      details: {
        error: `${def.label} is blocked because Meta authorization was revoked.`,
        code: "meta_token_revoked",
        channel: params.channel,
        capability: params.capability,
        missingPermissions: capEval?.requiredPermissions ?? [...def.requiredPermissions],
        declinedPermissions: capEval?.declinedPermissions ?? [],
        missingTasks: [],
        reconnectUrl,
        remedialAction: `Reconnect ${params.channel} with consent in Settings > Channels.`,
      },
    };
  }

  if (!capEval || capEval.status === "granted" || capEval.status === "unverified") {
    return { allowed: true };
  }

  if (capEval.status === "declined") {
    return {
      allowed: false,
      details: {
        error: `${def.label} cannot run because required permission(s) were declined: ${capEval.declinedPermissions.join(", ")}.`,
        code: "meta_permission_declined",
        channel: params.channel,
        capability: params.capability,
        missingPermissions: capEval.missingPermissions,
        declinedPermissions: capEval.declinedPermissions,
        missingTasks: capEval.missingTasks,
        reconnectUrl,
        remedialAction: `Approve ${capEval.declinedPermissions.join(", ")} using Reconnect with consent.`,
      },
    };
  }

  if (capEval.status === "partial") {
    return {
      allowed: false,
      details: {
        error: `${def.label} requires ${capEval.missingPermissions.join(", ")} which ${capEval.missingPermissions.length === 1 ? "is" : "are"} not granted on this connection.`,
        code: "meta_permission_missing",
        channel: params.channel,
        capability: params.capability,
        missingPermissions: capEval.missingPermissions,
        declinedPermissions: capEval.declinedPermissions,
        missingTasks: capEval.missingTasks,
        reconnectUrl,
        remedialAction: `Reconnect ${params.channel} with consent to grant ${capEval.missingPermissions.join(", ")}.`,
      },
    };
  }

  return {
    allowed: false,
    details: {
      error:
        capEval.reason ||
        `${def.label} requires a Facebook Page role task (${capEval.missingTasks.join(" or ")}).`,
      code: "meta_task_missing",
      channel: params.channel,
      capability: params.capability,
      missingPermissions: capEval.missingPermissions,
      declinedPermissions: capEval.declinedPermissions,
      missingTasks: capEval.missingTasks,
      reconnectUrl,
      remedialAction:
        capEval.remedialAction ||
        "Update your Page role in Meta Business Portfolio and refresh permissions.",
    },
  };
}

export function classifyMetaGraphError(err: {
  code?: number | undefined;
  error_subcode?: number | undefined;
  message?: string | undefined;
}): {
  tokenStatus?: "expired" | "revoked" | undefined;
  missingPermissions: string[];
  isPermissionError: boolean;
  isDeliveryConstraint: boolean;
} {
  const code = err.code;
  const subcode = err.error_subcode;
  const msg = err.message || "";
  const lower = msg.toLowerCase();

  let tokenStatus: "expired" | "revoked" | undefined;
  if (code === 190) {
    if (
      subcode === 458 ||
      subcode === 466 ||
      lower.includes("not authorized") ||
      lower.includes("revoked") ||
      lower.includes("deauthorized")
    ) {
      tokenStatus = "revoked";
    } else {
      tokenStatus = "expired";
    }
  }

  const nonOAuthDeliverySubcodes = new Set([
    // Instagram / Messenger / WhatsApp delivery-window & recipient constraints
    2534041,
    2534022,
    2534025,
    2534014,
    2018278,
    2018001,
    2018021,
    2018028,
    2018065,
    2018108,
    2018109,
    2018293,
    2018300,
    2018336,
    131047, // WhatsApp re-engagement window closed
    131026, // WhatsApp message undeliverable
    131031, // WhatsApp recipient account restricted
    131051, // Unsupported message type
  ]);

  const nonOAuthDeliveryCodes = new Set([
    551, // This person isn't available right now
    10900, // Activity already replied to
    613, // Rate limit exceeded
    4, // Application request limit reached
    17, // User request limit reached
    32, // Page request limit reached
    80001, // Rate limit
  ]);

  const deliveryMessagePhrases = [
    "outside of allowed window",
    "outside the allowed window",
    "allowed window",
    "24 hour",
    "24-hour",
    "re-engagement",
    "messaging window",
    "recipient cannot receive",
    "user cannot receive",
    "this person isn't available",
    "person isn't available right now",
    "no matching user found",
    "cannot reply to",
    "thread owner",
    "cannot send messages to this user",
    "message cannot be sent",
  ];

  const isDeliveryConstraint =
    (typeof subcode === "number" && nonOAuthDeliverySubcodes.has(subcode)) ||
    (typeof code === "number" && nonOAuthDeliveryCodes.has(code)) ||
    deliveryMessagePhrases.some((phrase) => lower.includes(phrase));

  const missingPermissions: string[] = [];
  if (!isDeliveryConstraint) {
    const allKnown = [
      ...ALLOWLISTED_SCOPES_BY_CONFIG.all,
      ...ALLOWLISTED_SCOPES_BY_CONFIG.instagram_login,
    ];
    for (const scope of allKnown) {
      if (lower.includes(scope)) {
        missingPermissions.push(scope);
      }
    }
  }

  const hasExplicitPermissionPhrase =
    lower.includes("requires the 'pages_") ||
    lower.includes("requires the 'instagram_") ||
    lower.includes("requires the 'whatsapp_") ||
    lower.includes("does not have permission") ||
    lower.includes("missing permission") ||
    lower.includes("permission has not been granted");

  const isPermissionError =
    !isDeliveryConstraint &&
    !tokenStatus &&
    (missingPermissions.length > 0 ||
      hasExplicitPermissionPhrase ||
      ((code === 10 || code === 200 || code === 230) && lower.includes("permission")));

  return {
    ...(tokenStatus ? { tokenStatus } : {}),
    missingPermissions: Array.from(new Set(missingPermissions)),
    isPermissionError,
    isDeliveryConstraint,
  };
}
