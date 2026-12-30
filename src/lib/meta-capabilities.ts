import { z } from "zod";
import { isStrictNonPromotionalUtilityContent } from "./messenger-utility";

export const MetaCapabilityStateSchema = z.enum([
  "not_connected",
  "discovered",
  "grants_incomplete",
  "subscribed_healthy",
  "degraded_reconnect",
  "disconnected",
]);
export type MetaCapabilityState = z.infer<typeof MetaCapabilityStateSchema>;

export const MetaErrorCodeSchema = z.enum([
  "MISSING_SCOPE",
  "ASSET_NOT_AUTHORIZED",
  "FEATURE_NOT_APPROVED",
  "POLICY_BLOCKED",
  "RATE_LIMIT",
  "PROVIDER_UNAVAILABLE",
  "VALIDATION_FAILED",
]);
export type MetaErrorCode = z.infer<typeof MetaErrorCodeSchema>;

export interface MetaCapabilityStructuredError {
  code: MetaErrorCode;
  message: string;
  remediation: string;
  capabilityId?: string | undefined;
  requiredScopes?: string[] | undefined;
  requiredTasks?: string[] | undefined;
  requiredFeature?: string | undefined;
  retryAfterSeconds?: number | undefined;
  billingUrl?: string | undefined;
}

export type MetaDashboardKind = "permission" | "feature" | "access_tier";
export type MetaWaveId = "Wave 1" | "Wave 2" | "Wave 3" | "Wave 4";
export type MetaModuleId =
  "M01" | "M02" | "M03" | "M04" | "M05" | "M06" | "M07" | "M08" | "M09" | "M10";

export interface Meta29CapabilitySpec {
  index: number;
  code: string;
  label: string;
  kind: MetaDashboardKind;
  wave: MetaWaveId;
  module: MetaModuleId;
  dependsOn: string[];
  requiredTasks: string[];
  surfaceRoute: string;
  businessPurpose: string;
  dataAndPolicySummary: string;
  reviewerSteps: string[];
}

export const META_29_CAPABILITIES: readonly Meta29CapabilitySpec[] = [
  {
    index: 1,
    code: "pages_show_list",
    label: "Pages Show List",
    kind: "permission",
    wave: "Wave 1",
    module: "M01",
    dependsOn: [],
    requiredTasks: ["MANAGE", "CREATE_CONTENT", "MODERATE"],
    surfaceRoute: "/settings",
    businessPurpose:
      "Lists Facebook Pages managed by the merchant so the owner can explicitly pick the storefront Page to connect.",
    dataAndPolicySummary:
      "Reads Page ID, name, category, and permitted tasks solely during discovery and picker selection.",
    reviewerSteps: [
      "Open Settings → Channels → Connect Meta.",
      "Complete Facebook Login and inspect the Business & Asset Picker modal.",
      "Verify multiple Pages appear with explicit selection required rather than auto-binding.",
    ],
  },
  {
    index: 2,
    code: "pages_manage_metadata",
    label: "Pages Manage Metadata",
    kind: "permission",
    wave: "Wave 1",
    module: "M01",
    dependsOn: ["pages_show_list"],
    requiredTasks: ["MANAGE"],
    surfaceRoute: "/settings",
    businessPurpose:
      "Subscribes the selected Facebook Page to real-time Messenger, comments, mentions, and leadgen webhooks.",
    dataAndPolicySummary:
      "Calls /{page-id}/subscribed_apps only for explicitly confirmed Pages and logs subscription health.",
    reviewerSteps: [
      "Select a Page in the Asset Picker and confirm connection.",
      "Open Permissions & Diagnostics drawer to inspect active webhook subscription fields.",
    ],
  },
  {
    index: 3,
    code: "pages_utility_messaging",
    label: "Pages Utility Messaging",
    kind: "permission",
    wave: "Wave 2",
    module: "M05",
    dependsOn: ["pages_messaging", "pages_manage_metadata"],
    requiredTasks: ["MESSAGING"],
    surfaceRoute: "/settings",
    businessPurpose:
      "Lets merchants create, sync, and send strictly non-promotional order and payment updates on Messenger via Meta utility templates.",
    dataAndPolicySummary:
      "Enforces category=UTILITY, transactional triggers, and per-customer opt-out checks before dispatch.",
    reviewerSteps: [
      "Open Settings → Templates → Messenger tab to browse or submit a utility template.",
      "Open an order drawer and dispatch an order status utility notification.",
    ],
  },
  {
    index: 4,
    code: "pages_messaging",
    label: "Pages Messaging",
    kind: "permission",
    wave: "Wave 1",
    module: "M02",
    dependsOn: ["pages_show_list", "pages_manage_metadata"],
    requiredTasks: ["MESSAGING"],
    surfaceRoute: "/inbox",
    businessPurpose:
      "Receives customer Messenger conversations in Selliboo Inbox and lets agents send direct order & support replies.",
    dataAndPolicySummary:
      "Stores messages scoped by tenant and Page ID; enforces 24-hour standard messaging window.",
    reviewerSteps: [
      "Open Inbox and filter to Facebook conversations.",
      "Send a reply within an active 24h customer window and verify Graph API delivery state.",
    ],
  },
  {
    index: 5,
    code: "business_management",
    label: "Business Management",
    kind: "permission",
    wave: "Wave 1",
    module: "M01",
    dependsOn: [],
    requiredTasks: [],
    surfaceRoute: "/settings",
    businessPurpose:
      "Discovers Meta Business Portfolios, owned Pages, IG accounts, WABAs, and Ad Accounts under one unified picker.",
    dataAndPolicySummary:
      "Reads Business Portfolio IDs and asset links strictly to populate tenant asset pickers and verification status.",
    reviewerSteps: [
      "Launch Connect Meta in Settings → Channels.",
      "Verify Business Portfolio hierarchy appears in the Asset Picker modal.",
    ],
  },
  {
    index: 6,
    code: "pages_read_engagement",
    label: "Pages Read Engagement",
    kind: "permission",
    wave: "Wave 1",
    module: "M03",
    dependsOn: ["pages_show_list"],
    requiredTasks: ["MODERATE", "ANALYZE"],
    surfaceRoute: "/manage-accounts",
    businessPurpose:
      "Syncs published Facebook Page posts and aggregate Page engagement metrics.",
    dataAndPolicySummary:
      "Fetches Page posts and aggregate counts scoped strictly to the tenant's selected Page.",
    reviewerSteps: [
      "Open Social Studio (/manage-accounts) and sync Page posts.",
      "Inspect synced engagement totals without cross-tenant data leakage.",
    ],
  },
  {
    index: 7,
    code: "instagram_manage_events",
    label: "Instagram Manage Events",
    kind: "permission",
    wave: "Wave 2",
    module: "M09",
    dependsOn: ["instagram_basic", "instagram_manage_messages"],
    requiredTasks: ["MANAGE"],
    surfaceRoute: "/settings",
    businessPurpose:
      "Sends verified Paystack purchase and lead conversion events for Instagram business messaging attribution.",
    dataAndPolicySummary:
      "Uses action_source=business_messaging with explicit dataset linkage, deterministic event_id idempotency, and lawful consent toggle.",
    reviewerSteps: [
      "Open Settings → Integrations → Meta Events and link an IG dataset.",
      "Send a test event or inspect an IG-attributed paid order receipt in Order Detail Drawer.",
    ],
  },
  {
    index: 8,
    code: "instagram_manage_comments",
    label: "Instagram Manage Comments",
    kind: "permission",
    wave: "Wave 1",
    module: "M04",
    dependsOn: ["instagram_basic"],
    requiredTasks: ["MODERATE"],
    surfaceRoute: "/social-leads",
    businessPurpose:
      "Ingests buyer intent comments on Instagram posts/Reels and supports public replies, private replies, and comment moderation.",
    dataAndPolicySummary:
      "Filters out the merchant's own replies and separates organic comments from paid Lead Ads.",
    reviewerSteps: [
      "Open Social Leads → Organic Comments tab.",
      "Reply publicly or moderate (hide/unhide) an Instagram comment.",
    ],
  },
  {
    index: 9,
    code: "instagram_content_publish",
    label: "Instagram Content Publish",
    kind: "permission",
    wave: "Wave 1",
    module: "M03",
    dependsOn: ["instagram_basic"],
    requiredTasks: ["CREATE_CONTENT"],
    surfaceRoute: "/manage-accounts",
    businessPurpose:
      "Creates Instagram feed photo, carousel, and Reel containers from SSRF-checked media and publishes them cleanly.",
    dataAndPolicySummary:
      "Polls media container status with timeout reconciliation so double-publish never occurs on slow processing.",
    reviewerSteps: [
      "Open Social Studio → Compose Post.",
      "Select Instagram with valid image/video media, publish, and verify permalink + container log.",
    ],
  },
  {
    index: 10,
    code: "instagram_manage_messages",
    label: "Instagram Manage Messages",
    kind: "permission",
    wave: "Wave 1",
    module: "M02",
    dependsOn: ["instagram_basic"],
    requiredTasks: ["MESSAGING"],
    surfaceRoute: "/inbox",
    businessPurpose:
      "Handles incoming Instagram Direct Messages in Inbox and sends customer replies within Meta's policy window.",
    dataAndPolicySummary:
      "Enforces 24h standard DM window and Human Agent gating; keeps Facebook Login and Direct IG Login endpoints isolated.",
    reviewerSteps: [
      "Open Inbox → Instagram filter.",
      "Reply to an active Instagram thread and confirm exact Graph endpoint routing.",
    ],
  },
  {
    index: 11,
    code: "ads_read",
    label: "Ads Read",
    kind: "permission",
    wave: "Wave 3",
    module: "M07",
    dependsOn: ["business_management"],
    requiredTasks: ["ADVERTISE", "ANALYZE"],
    surfaceRoute: "/ads-manager",
    businessPurpose:
      "Reads merchant Ad Accounts, campaigns, ad sets, ads, spend caps, and aggregate performance reporting in Ads Manager.",
    dataAndPolicySummary:
      "Separates paid ad reporting strictly from organic Page/IG insights and tracks Marketing API quota headers.",
    reviewerSteps: [
      "Open Ads Manager → Ad Accounts & Overview.",
      "Inspect campaign hierarchy metrics and Marketing API rate-limit status.",
    ],
  },
  {
    index: 12,
    code: "instagram_manage_insights",
    label: "Instagram Manage Insights",
    kind: "permission",
    wave: "Wave 2",
    module: "M06",
    dependsOn: ["instagram_basic"],
    requiredTasks: ["ANALYZE"],
    surfaceRoute: "/insights",
    businessPurpose:
      "Displays supported Instagram reach, impressions, profile views, and Reel insights alongside freshness metadata.",
    dataAndPolicySummary:
      "Versioned catalog suppresses deprecated metrics and keeps real zero distinct from unavailable/privacy-suppressed rows.",
    reviewerSteps: [
      "Open Insights → Instagram tab.",
      "Inspect metric definitions drawer and export non-PII CSV.",
    ],
  },
  {
    index: 13,
    code: "ads_management",
    label: "Ads Management",
    kind: "permission",
    wave: "Wave 3",
    module: "M07",
    dependsOn: ["ads_read", "pages_manage_ads"],
    requiredTasks: ["ADVERTISE"],
    surfaceRoute: "/ads-manager",
    businessPurpose:
      "Lets merchant owners create PAUSED Meta campaigns, ad sets, creatives, and ads with explicit budget confirmation.",
    dataAndPolicySummary:
      "Defaults every newly created campaign/ad set/ad to PAUSED and records an immutable owner-approval audit trail on activation.",
    reviewerSteps: [
      "Open Ads Manager → Create Campaign Wizard.",
      "Create a campaign and verify it lands in PAUSED state; confirm owner budget modal gates activation.",
    ],
  },
  {
    index: 14,
    code: "instagram_basic",
    label: "Instagram Basic",
    kind: "permission",
    wave: "Wave 1",
    module: "M01",
    dependsOn: ["pages_show_list"],
    requiredTasks: ["MANAGE"],
    surfaceRoute: "/settings",
    businessPurpose:
      "Reads Instagram Professional account profile identity (@handle, account ID, connected Page link) during asset onboarding.",
    dataAndPolicySummary:
      "Reads only connected Business/Creator account profile fields selected in the Asset Picker.",
    reviewerSteps: [
      "Connect an Instagram Business account via Meta or Direct IG Login.",
      "Confirm account handle and ID appear in Settings → Channels.",
    ],
  },
  {
    index: 15,
    code: "read_insights",
    label: "Read Insights",
    kind: "permission",
    wave: "Wave 2",
    module: "M06",
    dependsOn: ["pages_show_list", "pages_read_engagement"],
    requiredTasks: ["ANALYZE"],
    surfaceRoute: "/insights",
    businessPurpose:
      "Fetches authorized Facebook Page reach, engagement, and follower trends inside Social Insights.",
    dataAndPolicySummary:
      "Uses versioned Graph metrics and never mixes Page Insights totals with internal Paystack sales totals.",
    reviewerSteps: [
      "Open Insights → Facebook tab.",
      "Check Metric Detail & Sync Status drawers and CSV export.",
    ],
  },
  {
    index: 16,
    code: "pages_read_user_content",
    label: "Pages Read User Content",
    kind: "permission",
    wave: "Wave 1",
    module: "M04",
    dependsOn: ["pages_show_list", "pages_read_engagement"],
    requiredTasks: ["MODERATE"],
    surfaceRoute: "/social-leads",
    businessPurpose:
      "Reads visitor comments and supported public @mentions on the merchant's connected Facebook Page.",
    dataAndPolicySummary:
      "Excludes the Page's own replies and stores only buyer-intent or moderation-relevant items.",
    reviewerSteps: [
      "Open Social Leads → Organic Comments (Facebook filter) or Social Studio → Mentions.",
      "Verify visitor comments sync cleanly with merchant replies excluded.",
    ],
  },
  {
    index: 17,
    code: "pages_manage_engagement",
    label: "Pages Manage Engagement",
    kind: "permission",
    wave: "Wave 1",
    module: "M04",
    dependsOn: ["pages_read_user_content"],
    requiredTasks: ["MODERATE"],
    surfaceRoute: "/social-leads",
    businessPurpose:
      "Enables replying publicly to Facebook Page comments, hiding/unhiding spam, and replying to supported Page mentions.",
    dataAndPolicySummary:
      "Enforces Page MODERATE task and asset ownership before issuing Graph API comment mutations.",
    reviewerSteps: [
      "Open Social Leads → Facebook lead row.",
      "Submit a public comment reply or hide/unhide a comment.",
    ],
  },
  {
    index: 18,
    code: "pages_manage_posts",
    label: "Pages Manage Posts",
    kind: "permission",
    wave: "Wave 1",
    module: "M03",
    dependsOn: ["pages_show_list"],
    requiredTasks: ["CREATE_CONTENT"],
    surfaceRoute: "/manage-accounts",
    businessPurpose:
      "Publishes scheduled text, image, carousel, video posts, and verified Page Mentions to connected Facebook Pages.",
    dataAndPolicySummary:
      "Verifies Page CREATE_CONTENT task, SSRF-safe media URLs, and timezone-aware scheduled queue execution.",
    reviewerSteps: [
      "Open Social Studio (/manage-accounts) and publish or schedule a Facebook Page post.",
      "Edit or delete a Selliboo-created Facebook Page post.",
    ],
  },
  {
    index: 19,
    code: "pages_manage_ads",
    label: "Pages Manage Ads",
    kind: "permission",
    wave: "Wave 3",
    module: "M07",
    dependsOn: ["pages_show_list", "ads_management"],
    requiredTasks: ["ADVERTISE"],
    surfaceRoute: "/ads-manager",
    businessPurpose:
      "Authorizes the merchant's Facebook Page identity as the creative actor when assembling paused Meta ads.",
    dataAndPolicySummary:
      "Checks that the selected Ad Account and Facebook Page both carry verified ADVERTISE authorization for the tenant.",
    reviewerSteps: [
      "Open Ads Manager → Create Campaign Wizard.",
      "Verify only authorized Pages with ADVERTISE task appear in Creative Identity selector.",
    ],
  },
  {
    index: 20,
    code: "leads_retrieval",
    label: "Leads Retrieval",
    kind: "permission",
    wave: "Wave 2",
    module: "M04",
    dependsOn: ["pages_show_list", "pages_manage_metadata"],
    requiredTasks: ["MANAGE", "MODERATE"],
    surfaceRoute: "/social-leads",
    businessPurpose:
      "Connects Facebook Instant Forms, maps form questions to Selliboo CRM fields, and ingests paid leads via leadgen webhooks.",
    dataAndPolicySummary:
      "Encrypts sensitive contact fields at rest, uses bounded cursor backfills, and isolates Paid Leads from organic comments.",
    reviewerSteps: [
      "Open Social Leads → Instant Forms tab and open Connect Forms & Field Mapping modal.",
      "Inspect synced lead attribution, consent state, and one-click customer/order conversion.",
    ],
  },
  {
    index: 21,
    code: "whatsapp_business_messaging",
    label: "WhatsApp Business Messaging",
    kind: "permission",
    wave: "Wave 1",
    module: "M02",
    dependsOn: ["whatsapp_business_management"],
    requiredTasks: ["MESSAGING"],
    surfaceRoute: "/inbox",
    businessPurpose:
      "Receives customer WhatsApp messages and sends free-form 24h replies plus approved WhatsApp Utility templates.",
    dataAndPolicySummary:
      "Validates phone number ownership, 24h customer care window, and approved template variables before sending.",
    reviewerSteps: [
      "Open Inbox → WhatsApp thread and send a reply inside 24h.",
      "Switch to an expired conversation or Order Drawer to send an approved WhatsApp template.",
    ],
  },
  {
    index: 22,
    code: "public_profile",
    label: "Public Profile (Optional Sign-In)",
    kind: "permission",
    wave: "Wave 2",
    module: "M10",
    dependsOn: [],
    requiredTasks: [],
    surfaceRoute: "/signin",
    businessPurpose:
      "Supports optional Facebook identity association without touching business asset permissions or requesting email.",
    dataAndPolicySummary:
      "Stores only OAuth subject ID and display name in linked_identity; safely unlinkable.",
    reviewerSteps: [
      "Open Settings → Profile → Linked Facebook Identity.",
      "Link and unlink a Facebook identity cleanly while retaining primary Selliboo email access.",
    ],
  },
  {
    index: 23,
    code: "whatsapp_business_management",
    label: "WhatsApp Business Management",
    kind: "permission",
    wave: "Wave 1",
    module: "M01",
    dependsOn: ["business_management"],
    requiredTasks: ["MANAGE"],
    surfaceRoute: "/settings",
    businessPurpose:
      "Discovers WABAs & phone numbers via Embedded Signup, detects coexistence mode, and syncs/creates WhatsApp message templates.",
    dataAndPolicySummary:
      "Separates WABA metadata, template review statuses, and webhook health diagnostics cleanly per tenant.",
    reviewerSteps: [
      "Open Settings → Channels → WhatsApp Embedded Signup & Diagnostics.",
      "Open Settings → Templates → WhatsApp tab to sync or create a template.",
    ],
  },
  {
    index: 24,
    code: "Human Agent",
    label: "Human Agent Window Extension",
    kind: "feature",
    wave: "Wave 1",
    module: "M02",
    dependsOn: ["pages_messaging", "instagram_manage_messages"],
    requiredTasks: ["MESSAGING"],
    surfaceRoute: "/inbox",
    businessPurpose:
      "Allows assigned human support agents to reply to unresolved Messenger/IG customer inquiries up to 7 days with explicit reason.",
    dataAndPolicySummary:
      "Strictly blocks AI auto-replies, bulk blasts, promotional tags, or opted-out contacts; disabled cleanly unless feature approved.",
    reviewerSteps: [
      "Open Inbox on a conversation past 24h and under 7 days.",
      "Use the manual Human Agent reply modal (entering support reason) or verify clean block if feature unapproved.",
    ],
  },
  {
    index: 25,
    code: "Page Mentions",
    label: "Page Mentions",
    kind: "feature",
    wave: "Wave 1",
    module: "M03",
    dependsOn: ["pages_manage_posts", "pages_read_engagement"],
    requiredTasks: ["CREATE_CONTENT", "MODERATE"],
    surfaceRoute: "/manage-accounts",
    businessPurpose:
      "Enables verified @[PAGE_ID] partner Page mentions in composer posts and surfaces incoming Page mentions for reply.",
    dataAndPolicySummary:
      "Verifies mentionable Page lookup and blocks tagging cleanly if Page Mentions feature approval is absent.",
    reviewerSteps: [
      "Open Social Studio → Compose Post → Page Mention Selector modal.",
      "Inspect Mentions subpage for incoming mentions on owned Pages.",
    ],
  },
  {
    index: 26,
    code: "Business Asset User Profile Access",
    label: "Business Asset User Profile Access",
    kind: "feature",
    wave: "Wave 1",
    module: "M02",
    dependsOn: ["pages_messaging", "instagram_manage_messages"],
    requiredTasks: ["MESSAGING"],
    surfaceRoute: "/inbox",
    businessPurpose:
      "Populates the Inbox Customer Profile Drawer with minimal scoped sender name & avatar for active conversations.",
    dataAndPolicySummary:
      "Caches minimal fields with TTL strictly keyed by tenant + asset + provider ID; degrades to placeholder if unapproved.",
    reviewerSteps: [
      "Open Inbox → select conversation → open Customer Profile Drawer.",
      "Verify scoped ID, cache timestamp, and clean fallback placeholder when feature unavailable.",
    ],
  },
  {
    index: 27,
    code: "Marketing API Access Tier",
    label: "Marketing API Access Tier",
    kind: "access_tier",
    wave: "Wave 3",
    module: "M07",
    dependsOn: ["ads_read", "ads_management"],
    requiredTasks: ["ADVERTISE"],
    surfaceRoute: "/ads-manager",
    businessPurpose:
      "Enforces Development vs. Standard Marketing API tier limits, active ad account quotas, and rate-limit throttling.",
    dataAndPolicySummary:
      "Reads X-Business-Use-Case-Usage / X-Ad-Account-Usage headers and blocks non-sandbox writes when tier is insufficient.",
    reviewerSteps: [
      "Open Ads Manager → Ad Accounts & Change History / API Limits.",
      "Verify live tier badge, usage percentages, and Development-tier safeguard notice.",
    ],
  },
  {
    index: 28,
    code: "instagram_manage_engagement",
    label: "Instagram Manage Engagement",
    kind: "permission",
    wave: "Wave 2",
    module: "M04",
    dependsOn: ["instagram_basic", "pages_read_user_content", "pages_show_list"],
    requiredTasks: ["MODERATE"],
    surfaceRoute: "/social-leads",
    businessPurpose:
      "Supports managing Instagram Professional media engagement interactions alongside comment moderation in Social Leads.",
    dataAndPolicySummary:
      "Scoped strictly to the merchant's linked Instagram Business/Creator account and connected Facebook Page; requires explicit user consent.",
    reviewerSteps: [
      "Open Settings → Channels and connect an Instagram Business account linked to a Facebook Page with instagram_basic, pages_show_list, pages_read_user_content, and instagram_manage_engagement granted.",
      "Open Social Leads (/social-leads) and verify the Instagram engagement controls appear only when the required scopes are granted.",
    ],
  },
] as const;

export const MetaProviderSchema = z.enum([
  "facebook_business",
  "instagram_via_meta",
  "instagram_direct",
  "whatsapp_embedded",
  "facebook_identity",
]);
export type MetaProviderKind = z.infer<typeof MetaProviderSchema>;

export const MetaAssetTypeSchema = z.enum([
  "business_portfolio",
  "facebook_page",
  "instagram_account",
  "whatsapp_waba",
  "whatsapp_phone",
  "ad_account",
]);
export type MetaAssetType = z.infer<typeof MetaAssetTypeSchema>;

export interface MetaAssetRecord {
  id: string;
  userId: string;
  assetId: string;
  assetType: MetaAssetType;
  provider: MetaProviderKind;
  name: string;
  handle?: string | undefined;
  parentBusinessId?: string | undefined;
  businessName?: string | undefined;
  wabaId?: string | undefined;
  linkedPageId?: string | undefined;
  linkedPageName?: string | undefined;
  isAssignedOnly?: boolean | undefined;
  appId?: string | undefined;
  configId?: string | undefined;
  tokenType?:
    | "facebook_page_token"
    | "meta_user_token"
    | "system_user_token"
    | "instagram_user_token"
    | undefined;
  tasks: string[];
  missingTasks?: string[] | undefined;
  grantedScopes: string[];
  declinedScopes: string[];
  selected: boolean;
  state: MetaCapabilityState;
  coexistenceMode?: boolean | undefined;
  verifiedName?: string | undefined;
  qualityRating?: string | undefined;
  currency?: string | undefined;
  timezoneName?: string | undefined;
  apiVersion: string;
  lastErrorCode?: MetaErrorCode | undefined;
  lastErrorMessage?: string | undefined;
  tokenExpiresAt?: string | undefined;
  lastCheckedAt?: string | undefined;
  updatedAt: string;
}

export type MetaDiscoverySessionStatus = "pending" | "confirmed" | "cancelled" | "expired";

export interface MetaDiscoveryBusinessSummary {
  id: string;
  name: string;
}

export interface MetaDiscoverySessionAsset {
  id: string;
  assetId: string;
  assetType: MetaAssetType;
  provider: MetaProviderKind;
  name: string;
  handle?: string | undefined;
  parentBusinessId?: string | undefined;
  businessName?: string | undefined;
  wabaId?: string | undefined;
  linkedPageId?: string | undefined;
  linkedPageName?: string | undefined;
  isAssignedOnly?: boolean | undefined;
  verifiedName?: string | undefined;
  qualityRating?: string | undefined;
  currency?: string | undefined;
  timezoneName?: string | undefined;
  tasks: string[];
  missingTasks: string[];
  grantedScopes: string[];
  declinedScopes: string[];
  recommended?: boolean | undefined;
  hasToken: boolean;
}

export interface MetaDiscoverySessionPublic {
  id: string;
  useCase: string;
  appId: string;
  configId?: string | undefined;
  tokenType: "system_user_token" | "user_token";
  metaUserId?: string | undefined;
  apiVersion: string;
  grantedScopes: string[];
  declinedScopes: string[];
  tokenExpiresAt?: string | undefined;
  dataAccessExpiresAt?: string | undefined;
  businesses: MetaDiscoveryBusinessSummary[];
  assets: MetaDiscoverySessionAsset[];
  requiresSelection: boolean;
  status: MetaDiscoverySessionStatus;
  confirmedAssetIds?: string[] | undefined;
  createdAt: string;
  expiresAt: string;
  updatedAt: string;
}

export interface MetaGrantRecord {
  id: string;
  userId: string;
  provider: MetaProviderKind;
  assetId: string;
  grantedScopes: string[];
  declinedScopes: string[];
  missingTasks: string[];
  featureApprovals: {
    humanAgent: boolean;
    pageMentions: boolean;
    businessAssetUserProfileAccess: boolean;
    marketingApiTier: "development" | "standard" | "unknown";
  };
  updatedAt: string;
}

export interface MetaSubscriptionProviderResponseSummary {
  httpStatus?: number | undefined;
  success?: boolean | undefined;
  appSubscribed?: boolean | undefined;
  errorCode?: number | undefined;
  errorSubcode?: number | undefined;
  message?: string | undefined;
  checkedAt: string;
}

export interface MetaSubscriptionRecord {
  id: string;
  userId: string;
  assetId: string;
  assetType: MetaAssetType;
  providerKey?:
    "facebook_page" | "instagram_via_meta" | "instagram_direct" | "whatsapp_waba" | undefined;
  targetId?: string | undefined;
  appId?: string | undefined;
  endpointHost?: string | undefined;
  subscriptionScope?: "asset" | "waba" | "app_and_asset" | undefined;
  status?: "pending" | "subscribed" | "degraded" | "failed" | "unsubscribed" | undefined;
  subscribedFields: string[];
  desiredFields?: string[] | undefined;
  actualFields?: string[] | undefined;
  missingFields?: string[] | undefined;
  extraFields?: string[] | undefined;
  rejectedFields?: Array<{ field: string; reason: string }> | undefined;
  otherAppsCount?: number | undefined;
  drifted?: boolean | undefined;
  readbackSupported?: boolean | undefined;
  requiredScopes?: string[] | undefined;
  missingScopes?: string[] | undefined;
  healthy: boolean;
  lastVerifiedAt?: string | undefined;
  lastEventAt?: string | undefined;
  lastEventType?: string | undefined;
  lastEventField?: string | undefined;
  eventCount?: number | undefined;
  /** Legacy alias kept in sync with lastEventAt for backward compatibility. */
  lastWebhookAt?: string | undefined;
  lastError?: string | undefined;
  consecutiveFailures?: number | undefined;
  failureBudget?: number | undefined;
  retryBudgetExhausted?: boolean | undefined;
  nextRetryAt?: string | undefined;
  reconnectGuidance?: string | undefined;
  lastProviderResponse?: MetaSubscriptionProviderResponseSummary | undefined;
  updatedAt: string;
}

export interface MetaWebhookOperationalAlert {
  id: string;
  userId: string;
  assetId: string;
  assetType: MetaAssetType;
  providerKey?: string | undefined;
  severity: "warning" | "critical";
  code: "retry_budget_exhausted" | "permission_denied" | "token_expired" | "drift_detected";
  message: string;
  acknowledged: boolean;
  createdAt: string;
  resolvedAt?: string | undefined;
}

export interface ScopedContactProfile {
  id: string;
  userId: string;
  provider: "facebook" | "instagram" | "whatsapp";
  assetId: string;
  scopedUserId: string;
  displayName: string;
  username?: string | undefined;
  avatarUrl?: string | undefined;
  profileAccessAvailable: boolean;
  cachedAt: string;
  expiresAt: string;
}

export interface MessagingPolicyWindow {
  channel: "Facebook" | "Instagram" | "WhatsApp";
  lastCustomerMessageAt?: string | undefined;
  standardWindowOpen: boolean;
  standardExpiresAt?: string | undefined;
  humanAgentWindowOpen: boolean;
  humanAgentExpiresAt?: string | undefined;
  humanAgentFeatureApproved: boolean;
  optedOut: boolean;
  approvedTemplateAvailable: boolean;
  recommendedMode: "standard_reply" | "human_agent" | "utility_template" | "blocked";
  blockedReason?: MetaCapabilityStructuredError | undefined;
}

export interface HumanAgentReplyRecord {
  id: string;
  userId: string;
  conversationId: string;
  assetId: string;
  provider: "facebook" | "instagram";
  agentUserId: string;
  agentLabel: string;
  supportReason: string;
  messagePreview: string;
  deliveryStatus: "sent" | "failed" | "blocked";
  remoteMessageId?: string | undefined;
  createdAt: string;
}

export interface ScheduledSocialPost {
  id: string;
  userId: string;
  postId: string;
  caption: string;
  mediaType: "text" | "image" | "video";
  mediaUrls: string[];
  targets: Array<"facebook" | "instagram" | "tiktok">;
  mentionPageIds: string[];
  scheduledFor: string;
  timezone: string;
  status: "scheduled" | "processing" | "published" | "partial" | "failed" | "cancelled";
  attemptCount: number;
  idempotencyKey: string;
  lastError?: string | undefined;
  channelResults?:
    Record<string, { status: string; remotePostId?: string; error?: string }> | undefined;
  createdAt: string;
  updatedAt: string;
}

export interface IncomingPageMentionRecord {
  id: string;
  userId: string;
  pageId: string;
  pageName: string;
  mentionPostId: string;
  authorName: string;
  authorId?: string | undefined;
  message: string;
  permalinkUrl?: string | undefined;
  replied: boolean;
  replyMessage?: string | undefined;
  createdAt: string;
}

export interface MetaLeadFormRecord {
  id: string;
  userId: string;
  pageId: string;
  pageName: string;
  formId: string;
  formName: string;
  status: string;
  leadsCount: number;
  subscribed: boolean;
  retentionNoticeConfirmed: boolean;
  fieldMappings: Array<{
    formKey: string;
    crmField: "name" | "phone" | "email" | "city" | "notes" | "ignore";
  }>;
  syncCursor?: string | undefined;
  lastSyncedAt?: string | undefined;
  createdAt: string;
  updatedAt: string;
}

export interface PaidLeadRecord {
  id: string;
  userId: string;
  source: "instant_form";
  pageId: string;
  formId: string;
  formName: string;
  leadgenId: string;
  adId?: string | undefined;
  adName?: string | undefined;
  campaignId?: string | undefined;
  campaignName?: string | undefined;
  fullName: string;
  encryptedContactPayload: string;
  contactPreview: {
    phoneMasked?: string | undefined;
    emailMasked?: string | undefined;
    city?: string | undefined;
  };
  answers: Array<{ question: string; answer: string }>;
  marketingConsentGranted: boolean;
  status: "new" | "contacted" | "converted" | "archived";
  customerId?: string | undefined;
  orderNumber?: number | undefined;
  createdAt: string;
  updatedAt: string;
}

export interface MessengerUtilityTemplateRecord {
  id: string;
  userId: string;
  pageId: string;
  name: string;
  language: string;
  category: "UTILITY";
  status:
    | "APPROVED"
    | "PENDING"
    | "IN_APPEAL"
    | "REJECTED"
    | "PAUSED"
    | "DISABLED"
    | "LIMIT_EXCEEDED"
    | "UNKNOWN";
  bodyText: string;
  exampleValues: string[];
  buttonLabel?: string | undefined;
  buttonUrlPattern?: string | undefined;
  metaTemplateId?: string | undefined;
  rejectionReason?: string | undefined;
  qualityScore?: string | undefined;
  lastSyncedAt?: string | undefined;
  source: "library" | "custom" | "synced";
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface UtilityNotificationRule {
  id: string;
  userId: string;
  trigger: "order_confirmed" | "payment_confirmed" | "dispatch_started" | "delivered";
  provider: "messenger" | "whatsapp";
  templateName: string;
  enabled: boolean;
  requireExplicitConsent: boolean;
  updatedAt: string;
}

export interface MessagingConsentRecord {
  id: string;
  userId: string;
  channel: "messenger" | "whatsapp" | "instagram";
  contactKey: string;
  purpose: "transactional_utility" | "conversions_api" | "marketing";
  source: string;
  granted: boolean;
  optedOutAt?: string | undefined;
  updatedAt: string;
}

export interface MetaMetricCatalogItem {
  key: string;
  platform: "facebook" | "instagram";
  label: string;
  unit: "count" | "percentage" | "seconds";
  apiVersion: string;
  period: "day" | "week" | "days_28" | "lifetime";
  status: "supported" | "deprecated" | "restricted";
  description: string;
  replacementKey?: string | undefined;
}

export interface MetaSocialInsightRow {
  metricKey: string;
  label: string;
  platform: "facebook" | "instagram";
  assetId: string;
  value: number | null;
  availability: "available" | "zero" | "unavailable" | "privacy_suppressed" | "deprecated";
  reason?: string | undefined;
  points: Array<{ date: string; value: number }>;
  fetchedAt: string;
}

export interface MetaAdAccountRecord {
  id: string;
  userId: string;
  adAccountId: string;
  name: string;
  businessId?: string | undefined;
  businessName?: string | undefined;
  currency: string;
  timezoneName: string;
  accountStatus: number;
  disableReason?: number | undefined;
  spendCapNairaOrMinor?: number | undefined;
  amountSpentMinor?: number | undefined;
  balanceMinor?: number | undefined;
  minDailyBudgetMinor?: number | undefined;
  isPrepayAccount?: boolean | undefined;
  fundingSourceDisplay?: string | undefined;
  fundingSourceType?: number | undefined;
  hasPaymentMethod?: boolean | undefined;
  lastSyncedAt?: string | undefined;
  accessTier: "development" | "standard";
  selected: boolean;
  updatedAt: string;
}

export type MetaAdEffectiveStatus =
  | "ACTIVE"
  | "PAUSED"
  | "DELETED"
  | "ARCHIVED"
  | "IN_PROCESS"
  | "WITH_ISSUES"
  | "CAMPAIGN_PAUSED"
  | "ADSET_PAUSED"
  | "DISAPPROVED"
  | "PENDING_REVIEW"
  | "PREAPPROVED"
  | "PENDING_BILLING_INFO"
  | "UNKNOWN";

export interface MetaAdIssueInfo {
  errorCode?: number | undefined;
  errorMessage: string;
  errorSummary?: string | undefined;
  level?: "CAMPAIGN" | "ADSET" | "AD" | "ACCOUNT" | undefined;
}

export interface MetaAdTargetingSpec {
  countries: string[];
  ageMin: number;
  ageMax: number;
  genders: number[];
  advantageAudience?: boolean | undefined;
  advantagePlusPlacements: boolean;
  publisherPlatforms?: ("facebook" | "instagram" | "audience_network" | "messenger")[] | undefined;
}

export interface MetaAdScheduleSpec {
  startTime?: string | undefined;
  endTime?: string | undefined;
}

export type MetaAdCreationStage =
  "complete" | "campaign_created" | "adset_created" | "creative_created" | "partial_failure";

export interface MetaCampaignEntity {
  id: string;
  userId: string;
  adAccountId: string;
  pageId: string;
  metaCampaignId?: string | undefined;
  name: string;
  objective:
    | "OUTCOME_AWARENESS"
    | "OUTCOME_SALES"
    | "OUTCOME_LEADS"
    | "OUTCOME_ENGAGEMENT"
    | "OUTCOME_TRAFFIC";
  buyingType?: "AUCTION" | undefined;
  budgetStrategy?: "adset" | "campaign" | undefined;
  specialAdCategories: string[];
  dailyBudgetMinor: number;
  currency: string;
  status: "PAUSED" | "ACTIVE" | "ARCHIVED";
  effectiveStatus?: MetaAdEffectiveStatus | undefined;
  configuredStatus?: string | undefined;
  issuesInfo?: MetaAdIssueInfo[] | undefined;
  creationStage?: MetaAdCreationStage | undefined;
  failedStage?: "adset" | "creative" | "ad" | undefined;
  failureMessage?: string | undefined;
  idempotencyKey?: string | undefined;
  lastSyncedAt?: string | undefined;
  spendMinor: number;
  impressions: number;
  clicks: number;
  createdAt: string;
  updatedAt: string;
}

export interface MetaAdSetEntity {
  id: string;
  userId: string;
  campaignId: string;
  adAccountId: string;
  metaAdSetId?: string | undefined;
  name: string;
  dailyBudgetMinor: number;
  optimizationGoal: string;
  billingEvent: "IMPRESSIONS" | "LINK_CLICKS";
  destinationType?: string | undefined;
  promotedObject?:
    | {
        pageId?: string | undefined;
        pixelId?: string | undefined;
        customEventType?: string | undefined;
        customConversionId?: string | undefined;
      }
    | undefined;
  bidStrategy?: "LOWEST_COST_WITHOUT_CAP" | "COST_CAP" | undefined;
  bidAmountMinor?: number | undefined;
  budgetType?: "daily" | "lifetime" | undefined;
  lifetimeBudgetMinor?: number | undefined;
  targetingSummary: string;
  targeting?: MetaAdTargetingSpec | undefined;
  schedule?: MetaAdScheduleSpec | undefined;
  status: "PAUSED" | "ACTIVE" | "ARCHIVED";
  effectiveStatus?: MetaAdEffectiveStatus | undefined;
  issuesInfo?: MetaAdIssueInfo[] | undefined;
  lastSyncedAt?: string | undefined;
  createdAt: string;
  updatedAt: string;
}

export type MetaAdCallToActionType =
  | "SHOP_NOW"
  | "LEARN_MORE"
  | "SIGN_UP"
  | "ORDER_NOW"
  | "CONTACT_US"
  | "MESSAGE_PAGE"
  | "SEND_WHATSAPP_MESSAGE"
  | "GET_QUOTE"
  | "BOOK_TRAVEL";

export type MetaAdFormat = "single_image" | "carousel" | "video";

export interface MetaAdMediaItem {
  id: string;
  kind: "image" | "video";
  url: string;
  label?: string | undefined;
  mimeType?: string | undefined;
  sizeBytes?: number | undefined;
  thumbnailUrl?: string | undefined;
  headline?: string | undefined;
  description?: string | undefined;
  destinationUrl?: string | undefined;
  metaImageHash?: string | undefined;
  metaVideoId?: string | undefined;
}

export interface MetaAdEntity {
  id: string;
  userId: string;
  adSetId: string;
  campaignId: string;
  adAccountId: string;
  pageId: string;
  instagramActorId?: string | undefined;
  metaAdId?: string | undefined;
  metaCreativeId?: string | undefined;
  metaImageHash?: string | undefined;
  metaVideoId?: string | undefined;
  adFormat?: MetaAdFormat | undefined;
  mediaItems?: MetaAdMediaItem[] | undefined;
  callToActionType?: MetaAdCallToActionType | undefined;
  name: string;
  headline: string;
  primaryText: string;
  description?: string | undefined;
  displayLink?: string | undefined;
  urlTags?: string | undefined;
  destinationUrl: string;
  mediaUrl?: string | undefined;
  partnershipContentId?: string | undefined;
  status: "PAUSED" | "ACTIVE" | "ARCHIVED";
  effectiveStatus?: MetaAdEffectiveStatus | undefined;
  issuesInfo?: MetaAdIssueInfo[] | undefined;
  lastSyncedAt?: string | undefined;
  createdAt: string;
  updatedAt: string;
}

export interface MetaAdAuditAction {
  id: string;
  userId: string;
  actorId: string;
  actorEmail: string;
  adAccountId: string;
  entityType: "campaign" | "adset" | "ad";
  entityId: string;
  action:
    | "create_paused"
    | "create_partial_failure"
    | "resume_hierarchy"
    | "rollback_partial"
    | "activate"
    | "pause"
    | "update_budget"
    | "sync_reconcile"
    | "partnership_create";
  beforeState: Record<string, unknown>;
  afterState: Record<string, unknown>;
  confirmedSpendModal: boolean;
  createdAt: string;
}

export interface BrandedContentGrantRecord {
  id: string;
  userId: string;
  brandPageId: string;
  brandPageName: string;
  creatorHandle: string;
  creatorId: string;
  contentId: string;
  permalinkUrl?: string | undefined;
  captionPreview: string;
  allowlistStatus: "eligible" | "not_allowlisted" | "pending";
  grantStatus: "active" | "pending" | "revoked" | "expired";
  requestedAt: string;
  updatedAt: string;
}

export interface IgConversionConfig {
  id: string;
  userId: string;
  pageId: string;
  instagramAccountId: string;
  datasetId: string;
  testEventCode?: string | undefined;
  testMode: boolean;
  enabled: boolean;
  lawfulConsentBasisConfirmed: boolean;
  mappings: {
    paystackPaidEvent: "Purchase";
    leadQualifiedEvent: "LeadSubmitted";
    cartStartEvent: "AddToCart";
  };
  updatedAt: string;
}

export interface IgConversionEventOutboxItem {
  id: string;
  userId: string;
  eventId: string;
  eventName: "Purchase" | "LeadSubmitted" | "AddToCart" | "ViewContent" | "AppointmentBooked";
  orderId?: string | undefined;
  orderNumber?: number | undefined;
  datasetId: string;
  pageId: string;
  psidOrIgSidMasked: string;
  valueNgn?: number | undefined;
  currency: string;
  testMode: boolean;
  status: "queued" | "accepted" | "failed" | "not_eligible";
  attempts: number;
  lastError?: string | undefined;
  fbtraceId?: string | undefined;
  createdAt: string;
  updatedAt: string;
}

export interface FacebookLinkedIdentity {
  id: string;
  userId: string;
  metaUserId: string;
  displayName: string;
  email?: string | undefined;
  emailDeclined: boolean;
  avatarUrl?: string | undefined;
  linkedAt: string;
  updatedAt: string;
}

export interface MetaDeletionRequestRecord {
  id: string;
  confirmationCode: string;
  metaUserId: string;
  userId?: string | undefined;
  source: "meta_signed_callback" | "self_serve";
  status: "pending" | "completed" | "failed";
  purgedDomains: string[];
  createdAt: string;
  completedAt?: string | undefined;
}

export interface Meta29ApprovalEntry {
  capabilityCode: string;
  index: number;
  codeReviewStatus: "verified" | "pending";
  externalMetaStatus: "approved_live" | "dev_only" | "pending_review" | "not_submitted";
  sanitizedTestAssetAlias: string;
  buildSha: string;
  uiVerified: boolean;
  serverGateVerified: boolean;
  positiveTestPassed: boolean;
  negativeTestPassed: boolean;
  evidenceReady: boolean;
  reviewerNotes: string;
  updatedAt: string;
}

export interface MetaRateLimitSnapshot {
  callCountPct: number;
  totalCpuTimePct: number;
  totalTimePct: number;
  adAccountUtilPct: number;
  throttledUntil?: string | undefined;
  updatedAt: string;
}

export const META_INSIGHTS_METRIC_CATALOG: readonly MetaMetricCatalogItem[] = [
  {
    key: "page_total_media_view_unique",
    platform: "facebook",
    label: "Page Unique Views",
    unit: "count",
    apiVersion: "v21.0",
    period: "days_28",
    status: "supported",
    description:
      "Unique people who viewed any content from your Page over the last 28 days (Meta's replacement for deprecated page_impressions_unique).",
  },
  {
    key: "page_post_engagements",
    platform: "facebook",
    label: "Post Engagements",
    unit: "count",
    apiVersion: "v21.0",
    period: "days_28",
    status: "supported",
    description: "Total reactions, comments, shares, and clicks on your Page posts.",
  },
  {
    key: "page_views_total",
    platform: "facebook",
    label: "Page Views",
    unit: "count",
    apiVersion: "v21.0",
    period: "days_28",
    status: "supported",
    description:
      "Number of times a Facebook Page profile was viewed by logged-in and logged-out people.",
  },
  {
    key: "page_impressions_unique",
    platform: "facebook",
    label: "Page Reach (Legacy)",
    unit: "count",
    apiVersion: "v21.0",
    period: "days_28",
    status: "deprecated",
    replacementKey: "page_total_media_view_unique",
    description:
      "Deprecated by Meta on November 15, 2025 across all Graph API versions; replaced with page_total_media_view_unique.",
  },
  {
    key: "page_impressions",
    platform: "facebook",
    label: "Page Impressions (Legacy)",
    unit: "count",
    apiVersion: "v21.0",
    period: "day",
    status: "deprecated",
    replacementKey: "page_views_total",
    description: "Deprecated in recent Graph versions; replaced with unique views and page views.",
  },
  {
    key: "reach",
    platform: "instagram",
    label: "Instagram Reach",
    unit: "count",
    apiVersion: "v21.0",
    period: "day",
    status: "supported",
    description: "Unique Instagram accounts that saw at least one post, story, or Reel.",
  },
  {
    key: "profile_views",
    platform: "instagram",
    label: "Profile Views",
    unit: "count",
    apiVersion: "v21.0",
    period: "day",
    status: "supported",
    description: "Number of times your Instagram Business profile was visited.",
  },
  {
    key: "accounts_engaged",
    platform: "instagram",
    label: "Accounts Engaged",
    unit: "count",
    apiVersion: "v21.0",
    period: "day",
    status: "supported",
    description: "Unique accounts that interacted with your Instagram posts, Reels, or stories.",
  },
  {
    key: "follower_demographics",
    platform: "instagram",
    label: "Audience Demographics",
    unit: "count",
    apiVersion: "v21.0",
    period: "lifetime",
    status: "restricted",
    description: "Requires 100+ followers under Meta privacy thresholds.",
  },
] as const;

export const MESSENGER_UTILITY_LIBRARY_SAMPLES: ReadonlyArray<{
  key: string;
  name: string;
  language: string;
  bodyText: string;
  exampleValues: string[];
  buttonLabel: string;
}> = [
  {
    key: "order_confirmation_update",
    name: "selliboo_order_confirmed_v1",
    language: "en_US",
    bodyText: "Hello {{1}}, your order #{{2}} for {{3}} has been confirmed. Total: {{4}}.",
    exampleValues: ["Adaeze", "1048", "Silk Gown", "₦28,500"],
    buttonLabel: "View Order Receipt",
  },
  {
    key: "payment_receipt_update",
    name: "selliboo_payment_verified_v1",
    language: "en_US",
    bodyText:
      "Hi {{1}}, we verified your Paystack payment of {{2}} for order #{{3}}. Your receipt is ready.",
    exampleValues: ["Chidi", "₦42,000", "1052"],
    buttonLabel: "Open Receipt",
  },
  {
    key: "dispatch_out_for_delivery",
    name: "selliboo_dispatch_update_v1",
    language: "en_US",
    bodyText: "Update on order #{{1}}: your package is now with the rider heading to {{2}}.",
    exampleValues: ["1052", "Lekki Phase 1"],
    buttonLabel: "Track Delivery",
  },
] as const;

export function buildStructuredMetaError(
  code: MetaErrorCode,
  message: string,
  remediation: string,
  extra?: Partial<MetaCapabilityStructuredError>,
): MetaCapabilityStructuredError {
  return {
    code,
    message,
    remediation,
    ...extra,
  };
}

export function evaluateAssetCapability(params: {
  asset: Pick<
    MetaAssetRecord,
    "assetId" | "selected" | "state" | "tasks" | "grantedScopes" | "declinedScopes"
  > | null;
  grant?: MetaGrantRecord | null | undefined;
  requiredScopes: string[];
  requiredTasks?: string[] | undefined;
  requiredFeature?: "humanAgent" | "pageMentions" | "businessAssetUserProfileAccess" | undefined;
  requireMarketingStandardTier?: boolean | undefined;
}): { allowed: true } | { allowed: false; error: MetaCapabilityStructuredError } {
  if (!params.asset) {
    return {
      allowed: false,
      error: buildStructuredMetaError(
        "ASSET_NOT_AUTHORIZED",
        "No selected Meta asset is bound to this workspace.",
        "Open Settings → Channels, connect Meta, and explicitly confirm your Page, IG account, or Ad Account in the Asset Picker.",
        { requiredScopes: params.requiredScopes, requiredTasks: params.requiredTasks },
      ),
    };
  }

  if (!params.asset.selected) {
    return {
      allowed: false,
      error: buildStructuredMetaError(
        "ASSET_NOT_AUTHORIZED",
        "This Meta asset was discovered but has not been confirmed for this workspace.",
        "Open the Asset Picker in Settings → Channels and confirm asset selection.",
      ),
    };
  }

  if (params.asset.state === "disconnected" || params.asset.state === "degraded_reconnect") {
    return {
      allowed: false,
      error: buildStructuredMetaError(
        "PROVIDER_UNAVAILABLE",
        "Meta access token is expired, revoked, or disconnected.",
        "Use Reconnect / Repair in Settings → Channels → Diagnostics.",
      ),
    };
  }

  const granted = new Set([...params.asset.grantedScopes, ...(params.grant?.grantedScopes ?? [])]);
  const missingScopes = params.requiredScopes.filter((s) => !granted.has(s));
  if (missingScopes.length > 0) {
    return {
      allowed: false,
      error: buildStructuredMetaError(
        "MISSING_SCOPE",
        `Missing required Meta permission${missingScopes.length > 1 ? "s" : ""}: ${missingScopes.join(", ")}.`,
        `Re-authorize Meta in Settings → Channels and grant ${missingScopes.join(", ")}.`,
        { requiredScopes: missingScopes },
      ),
    };
  }

  const tasks = new Set(params.asset.tasks);
  if (params.requiredTasks && params.requiredTasks.length > 0 && tasks.size > 0) {
    const hasAtLeastOneTask = params.requiredTasks.some((t) => tasks.has(t));
    if (!hasAtLeastOneTask) {
      return {
        allowed: false,
        error: buildStructuredMetaError(
          "ASSET_NOT_AUTHORIZED",
          `Your Meta account lacks required asset task (${params.requiredTasks.join(" or ")}) on this asset.`,
          "Grant full Business Portfolio / Page role permissions in Meta Business Settings and re-sync assets.",
          { requiredTasks: params.requiredTasks },
        ),
      };
    }
  }

  if (params.requiredFeature) {
    const approved = params.grant?.featureApprovals?.[params.requiredFeature] ?? false;
    if (!approved) {
      const featureLabel =
        params.requiredFeature === "humanAgent"
          ? "Human Agent"
          : params.requiredFeature === "pageMentions"
            ? "Page Mentions"
            : "Business Asset User Profile Access";
      return {
        allowed: false,
        error: buildStructuredMetaError(
          "FEATURE_NOT_APPROVED",
          `${featureLabel} feature access is not approved for this Meta app or connection.`,
          `Request or enable ${featureLabel} in Meta App Dashboard → App Review and refresh diagnostics.`,
          { requiredFeature: featureLabel },
        ),
      };
    }
  }

  if (params.requireMarketingStandardTier) {
    const tier = params.grant?.featureApprovals?.marketingApiTier ?? "development";
    if (tier !== "standard") {
      return {
        allowed: false,
        error: buildStructuredMetaError(
          "FEATURE_NOT_APPROVED",
          "Marketing API Access Tier is in Development mode; live campaign activation is blocked on non-sandbox accounts.",
          "Keep campaigns in PAUSED mode or upgrade to Standard Marketing API Access in Meta App Review.",
          { requiredFeature: "Marketing API Access Tier" },
        ),
      };
    }
  }

  return { allowed: true };
}

export function evaluateMessagingPolicyWindow(params: {
  channel: "Facebook" | "Instagram" | "WhatsApp";
  lastCustomerMessageAt?: string | undefined;
  humanAgentFeatureApproved: boolean;
  optedOut: boolean;
  approvedTemplateAvailable: boolean;
  nowMs?: number | undefined;
}): MessagingPolicyWindow {
  const now = params.nowMs ?? Date.now();
  const lastMs = params.lastCustomerMessageAt
    ? new Date(params.lastCustomerMessageAt).getTime()
    : NaN;
  const hasTimestamp = Number.isFinite(lastMs) && lastMs <= now + 60_000;
  const hoursElapsed = hasTimestamp ? Math.max(0, (now - lastMs) / 3_600_000) : Infinity;

  const standardWindowOpen = hoursElapsed <= 24;
  const standardExpiresAt = hasTimestamp
    ? new Date(lastMs + 24 * 3_600_000).toISOString()
    : undefined;

  const humanAgentEligibleChannel = params.channel === "Facebook" || params.channel === "Instagram";
  const humanAgentWindowOpen =
    humanAgentEligibleChannel && !standardWindowOpen && hoursElapsed <= 24 * 7;
  const humanAgentExpiresAt =
    humanAgentEligibleChannel && hasTimestamp
      ? new Date(lastMs + 7 * 24 * 3_600_000).toISOString()
      : undefined;

  if (params.optedOut) {
    return {
      channel: params.channel,
      ...(params.lastCustomerMessageAt
        ? { lastCustomerMessageAt: params.lastCustomerMessageAt }
        : {}),
      standardWindowOpen: false,
      ...(standardExpiresAt ? { standardExpiresAt } : {}),
      humanAgentWindowOpen: false,
      ...(humanAgentExpiresAt ? { humanAgentExpiresAt } : {}),
      humanAgentFeatureApproved: params.humanAgentFeatureApproved,
      optedOut: true,
      approvedTemplateAvailable: false,
      recommendedMode: "blocked",
      blockedReason: buildStructuredMetaError(
        "POLICY_BLOCKED",
        "Customer has opted out of proactive messaging.",
        "Respect customer opt-out preference; automated or manual outbound follow-ups are blocked.",
      ),
    };
  }

  if (standardWindowOpen) {
    return {
      channel: params.channel,
      ...(params.lastCustomerMessageAt
        ? { lastCustomerMessageAt: params.lastCustomerMessageAt }
        : {}),
      standardWindowOpen: true,
      ...(standardExpiresAt ? { standardExpiresAt } : {}),
      humanAgentWindowOpen: false,
      ...(humanAgentExpiresAt ? { humanAgentExpiresAt } : {}),
      humanAgentFeatureApproved: params.humanAgentFeatureApproved,
      optedOut: false,
      approvedTemplateAvailable: params.approvedTemplateAvailable,
      recommendedMode: "standard_reply",
    };
  }

  if (humanAgentWindowOpen && params.humanAgentFeatureApproved) {
    return {
      channel: params.channel,
      ...(params.lastCustomerMessageAt
        ? { lastCustomerMessageAt: params.lastCustomerMessageAt }
        : {}),
      standardWindowOpen: false,
      ...(standardExpiresAt ? { standardExpiresAt } : {}),
      humanAgentWindowOpen: true,
      ...(humanAgentExpiresAt ? { humanAgentExpiresAt } : {}),
      humanAgentFeatureApproved: true,
      optedOut: false,
      approvedTemplateAvailable: params.approvedTemplateAvailable,
      recommendedMode: "human_agent",
    };
  }

  if (params.approvedTemplateAvailable) {
    return {
      channel: params.channel,
      ...(params.lastCustomerMessageAt
        ? { lastCustomerMessageAt: params.lastCustomerMessageAt }
        : {}),
      standardWindowOpen: false,
      ...(standardExpiresAt ? { standardExpiresAt } : {}),
      humanAgentWindowOpen: false,
      ...(humanAgentExpiresAt ? { humanAgentExpiresAt } : {}),
      humanAgentFeatureApproved: params.humanAgentFeatureApproved,
      optedOut: false,
      approvedTemplateAvailable: true,
      recommendedMode: "utility_template",
    };
  }

  return {
    channel: params.channel,
    ...(params.lastCustomerMessageAt
      ? { lastCustomerMessageAt: params.lastCustomerMessageAt }
      : {}),
    standardWindowOpen: false,
    ...(standardExpiresAt ? { standardExpiresAt } : {}),
    humanAgentWindowOpen: false,
    ...(humanAgentExpiresAt ? { humanAgentExpiresAt } : {}),
    humanAgentFeatureApproved: params.humanAgentFeatureApproved,
    optedOut: false,
    approvedTemplateAvailable: false,
    recommendedMode: "blocked",
    blockedReason: buildStructuredMetaError(
      humanAgentWindowOpen && !params.humanAgentFeatureApproved
        ? "FEATURE_NOT_APPROVED"
        : "POLICY_BLOCKED",
      humanAgentWindowOpen && !params.humanAgentFeatureApproved
        ? "Standard 24-hour window closed and Human Agent extension is not approved on this Meta app."
        : "24-hour customer messaging window has expired and no approved Utility template is available.",
      params.channel === "WhatsApp"
        ? "Select or submit an approved WhatsApp Utility template in Settings → Templates."
        : "Use an approved Messenger Utility template or wait for the customer to message again.",
    ),
  };
}

export function formatPageMentionToken(pageId: string): string {
  const clean = pageId.replace(/[^\d]/g, "");
  return clean ? `@[${clean}]` : "";
}

export function extractPageMentionIds(caption: string): string[] {
  const out: string[] = [];
  const rx = /@\[(\d{4,24})\]/g;
  let m: RegExpExecArray | null;
  while ((m = rx.exec(caption)) !== null) {
    if (m[1] && !out.includes(m[1])) out.push(m[1]);
  }
  return out;
}

export function isNonPromotionalUtilityTemplate(bodyText: string): {
  valid: boolean;
  reason?: string | undefined;
} {
  return isStrictNonPromotionalUtilityContent(bodyText);
}

export function parseMetaRateLimitHeaders(headers: Headers): MetaRateLimitSnapshot {
  let callCountPct = 0;
  let totalCpuTimePct = 0;
  let totalTimePct = 0;
  let adAccountUtilPct = 0;

  const buc = headers.get("x-business-use-case-usage");
  if (buc) {
    try {
      const parsed = JSON.parse(buc) as Record<
        string,
        Array<{ call_count?: number; total_cputime?: number; total_time?: number }>
      >;
      for (const entries of Object.values(parsed)) {
        for (const item of entries ?? []) {
          callCountPct = Math.max(callCountPct, Number(item.call_count ?? 0));
          totalCpuTimePct = Math.max(totalCpuTimePct, Number(item.total_cputime ?? 0));
          totalTimePct = Math.max(totalTimePct, Number(item.total_time ?? 0));
        }
      }
    } catch {
      // Ignore unparseable header
    }
  }

  const appUsage = headers.get("x-app-usage");
  if (appUsage) {
    try {
      const parsed = JSON.parse(appUsage) as {
        call_count?: number;
        total_cputime?: number;
        total_time?: number;
      };
      callCountPct = Math.max(callCountPct, Number(parsed.call_count ?? 0));
      totalCpuTimePct = Math.max(totalCpuTimePct, Number(parsed.total_cputime ?? 0));
      totalTimePct = Math.max(totalTimePct, Number(parsed.total_time ?? 0));
    } catch {
      // Ignore
    }
  }

  const adUsage = headers.get("x-ad-account-usage");
  if (adUsage) {
    try {
      const parsed = JSON.parse(adUsage) as { acc_id_util_pct?: number };
      adAccountUtilPct = Math.max(adAccountUtilPct, Number(parsed.acc_id_util_pct ?? 0));
    } catch {
      // Ignore
    }
  }

  const throttled =
    callCountPct >= 95 || totalCpuTimePct >= 95 || totalTimePct >= 95 || adAccountUtilPct >= 95;

  return {
    callCountPct,
    totalCpuTimePct,
    totalTimePct,
    adAccountUtilPct,
    ...(throttled ? { throttledUntil: new Date(Date.now() + 120_000).toISOString() } : {}),
    updatedAt: new Date().toISOString(),
  };
}

export function computeBinaryEvidenceScore(entry: Meta29ApprovalEntry): {
  passed: number;
  total: 5;
  ready: boolean;
} {
  const checks = [
    entry.uiVerified,
    entry.serverGateVerified,
    entry.positiveTestPassed,
    entry.negativeTestPassed,
    entry.evidenceReady,
  ];
  const passed = checks.filter(Boolean).length;
  return { passed, total: 5, ready: passed === 5 };
}

export function redactSensitiveDiagnosticText(input: string): string {
  return input
    .replace(/EAA[A-Za-z0-9_-]{10,}/g, "[REDACTED_META_TOKEN]")
    .replace(/IGQ[A-Za-z0-9_-]{10,}/g, "[REDACTED_IG_TOKEN]")
    .replace(/Bearer\s+[A-Za-z0-9._-]{10,}/gi, "Bearer [REDACTED_TOKEN]")
    .replace(/access_token=[^&\s"']+/gi, "access_token=[REDACTED]")
    .replace(/client_secret=[^&\s"']+/gi, "client_secret=[REDACTED]")
    .replace(/appsecret_proof=[^&\s"']+/gi, "appsecret_proof=[REDACTED]")
    .replace(/code_verifier=[^&\s"']+/gi, "code_verifier=[REDACTED]")
    .replace(/fb_exchange_token=[^&\s"']+/gi, "fb_exchange_token=[REDACTED]");
}

export const ZERO_DECIMAL_CURRENCIES = new Set([
  "BIF",
  "CLP",
  "DJF",
  "GNF",
  "JPY",
  "KMF",
  "KRW",
  "MGA",
  "PYG",
  "RWF",
  "UGX",
  "VND",
  "VUV",
  "XAF",
  "XOF",
  "XPF",
]);

export function getMetaCurrencyMinorFactor(currency = "NGN"): number {
  const cleanCurrency = (currency || "NGN").trim().toUpperCase() || "NGN";
  return ZERO_DECIMAL_CURRENCIES.has(cleanCurrency) ? 1 : 100;
}

export function majorBudgetToMinor(majorAmount: number, currency = "NGN"): number {
  if (!Number.isFinite(majorAmount) || majorAmount < 0) return 0;
  const factor = getMetaCurrencyMinorFactor(currency);
  return Math.round(majorAmount * factor);
}

export function minorBudgetToMajor(minorAmount: number, currency = "NGN"): number {
  if (!Number.isFinite(minorAmount) || minorAmount < 0) return 0;
  const factor = getMetaCurrencyMinorFactor(currency);
  return minorAmount / factor;
}

export function getMetaAdAccountNumericId(adAccountId: string): string {
  return adAccountId.trim().replace(/^act_/i, "");
}

export function buildMetaBillingHubUrl(adAccountId: string): string {
  const numericId = getMetaAdAccountNumericId(adAccountId);
  if (!numericId) return "https://adsmanager.facebook.com/ads/manager/billing_hub/accounts/";
  return `https://adsmanager.facebook.com/ads/manager/billing_hub/accounts/?act=${encodeURIComponent(numericId)}`;
}

export function buildMetaPaymentSettingsUrl(adAccountId: string): string {
  const numericId = getMetaAdAccountNumericId(adAccountId);
  if (!numericId) return "https://business.facebook.com/billing_hub/payment_settings";
  return `https://business.facebook.com/billing_hub/payment_settings?asset_id=${encodeURIComponent(numericId)}`;
}

export function buildMetaAdsManagerUrl(adAccountId: string): string {
  const numericId = getMetaAdAccountNumericId(adAccountId);
  if (!numericId) return "https://adsmanager.facebook.com/adsmanager/manage/campaigns";
  return `https://adsmanager.facebook.com/adsmanager/manage/campaigns?act=${encodeURIComponent(numericId)}`;
}

export function formatAdCurrencyMinor(amountMinor: number | undefined, currency = "NGN"): string {
  if (amountMinor === undefined || !Number.isFinite(amountMinor)) return "—";
  const cleanCurrency = (currency || "NGN").trim().toUpperCase() || "NGN";
  const divisor = ZERO_DECIMAL_CURRENCIES.has(cleanCurrency) ? 1 : 100;
  const major = amountMinor / divisor;
  const hasFraction = Math.abs(major % 1) > 0.001;
  try {
    return new Intl.NumberFormat(cleanCurrency === "NGN" ? "en-NG" : "en-US", {
      style: "currency",
      currency: cleanCurrency,
      minimumFractionDigits: hasFraction ? 2 : 0,
      maximumFractionDigits: hasFraction ? 2 : 0,
    }).format(major);
  } catch {
    return `${cleanCurrency} ${major.toLocaleString("en-US", {
      minimumFractionDigits: hasFraction ? 2 : 0,
      maximumFractionDigits: 2,
    })}`;
  }
}

export function describeMetaDisableReason(disableReason?: number): string | undefined {
  switch (disableReason) {
    case 1:
      return "Policy violation flagged by Meta Ads integrity review";
    case 2:
      return "Ads IP / security review triggered by Meta";
    case 3:
      return "Payment risk or unsettled billing hold";
    case 4:
      return "Gray account shut down by Meta";
    case 5:
      return "Advertising integrity verification required";
    case 6:
      return "Business verification or domain review required";
    case 7:
      return "Unused ad account closed due to inactivity";
    case 8:
      return "Spend limit or payment dispute hold";
    default:
      return undefined;
  }
}

export function describeMetaAdAccountStatus(
  accountStatus: number,
  disableReason?: number,
): {
  label: string;
  shortLabel: string;
  tone: "active" | "warning" | "error";
  canRunAds: boolean;
  description: string;
} {
  const reasonNote = describeMetaDisableReason(disableReason);
  switch (accountStatus) {
    case 1:
      return {
        label: "Active",
        shortLabel: "Active",
        tone: "active",
        canRunAds: true,
        description: "Ad account is active and eligible to deliver ads.",
      };
    case 2:
      return {
        label: "Disabled",
        shortLabel: "Disabled",
        tone: "error",
        canRunAds: false,
        description:
          reasonNote ||
          "Ad delivery is disabled on Meta. Review billing or account quality in Meta Billing Hub.",
      };
    case 3:
      return {
        label: "Unsettled / Payment Due",
        shortLabel: "Payment Due",
        tone: "error",
        canRunAds: false,
        description:
          "Meta paused ad delivery because a balance is overdue or a charge failed. Pay the due amount in Meta Billing Hub.",
      };
    case 7:
      return {
        label: "Pending Risk Review",
        shortLabel: "Pending Review",
        tone: "warning",
        canRunAds: false,
        description:
          "Meta is reviewing billing or identity details on this ad account before allowing spend.",
      };
    case 8:
      return {
        label: "Pending Settlement",
        shortLabel: "Pending Settlement",
        tone: "warning",
        canRunAds: false,
        description: "A recent payment is still settling with Meta before ad delivery resumes.",
      };
    case 9:
      return {
        label: "In Grace Period",
        shortLabel: "Grace Period",
        tone: "warning",
        canRunAds: false,
        description:
          "Payment is overdue and this ad account is in Meta's billing grace period. Top up or update your payment method.",
      };
    case 100:
      return {
        label: "Pending Closure",
        shortLabel: "Pending Closure",
        tone: "error",
        canRunAds: false,
        description: "This ad account is scheduled for closure on Meta.",
      };
    case 101:
    case 202:
      return {
        label: "Closed",
        shortLabel: "Closed",
        tone: "error",
        canRunAds: false,
        description: "This ad account is closed and cannot run ads.",
      };
    case 201:
      return {
        label: "Active (Temporary)",
        shortLabel: "Active",
        tone: "active",
        canRunAds: true,
        description: "Ad account is temporarily active.",
      };
    default:
      return {
        label: `Status ${accountStatus}`,
        shortLabel: `Status ${accountStatus}`,
        tone: "warning",
        canRunAds: false,
        description:
          reasonNote || "Sync this ad account with Meta to confirm live delivery status.",
      };
  }
}

function extractBalanceMinorFromFundingDisplay(
  displayString: string | undefined,
  currency = "NGN",
): number | undefined {
  if (!displayString) return undefined;
  if (!/(?:balance|available|funds|prepaid|credit)/i.test(displayString)) return undefined;
  const match = displayString.match(
    /(?:₦|\$|€|£|NGN|USD|EUR|GBP)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/i,
  );
  if (!match?.[1]) return undefined;
  const numeric = Number(match[1].replace(/,/g, ""));
  if (!Number.isFinite(numeric) || numeric < 0) return undefined;
  const cleanCurrency = (currency || "NGN").trim().toUpperCase() || "NGN";
  const multiplier = ZERO_DECIMAL_CURRENCIES.has(cleanCurrency) ? 1 : 100;
  return Math.round(numeric * multiplier);
}

export function computeAdAccountBillingSummary(account: MetaAdAccountRecord): {
  billingModel: "prepaid" | "postpaid" | "unknown";
  balanceLabel: string;
  primaryBalanceMinor: number | undefined;
  spendCapReached: boolean;
} {
  const spent = account.amountSpentMinor;
  const cap = account.spendCapNairaOrMinor;
  const rawBalance = account.balanceMinor;
  const displayBalance = extractBalanceMinorFromFundingDisplay(
    account.fundingSourceDisplay,
    account.currency,
  );
  const spendCapReached =
    cap !== undefined && cap > 0 && spent !== undefined ? spent >= cap : false;

  if (account.isPrepayAccount === true) {
    // On Meta Marketing API prepaid accounts (e.g. Naira PayU), spend_cap often holds total funded
    // while amount_spent tracks cumulative spend; when spend_cap is 0, funding_source_details or
    // balance may carry the remaining available prepaid funds.
    const computedRemaining =
      cap !== undefined && cap > 0 && spent !== undefined
        ? Math.max(0, cap - spent)
        : rawBalance !== undefined && rawBalance > 0
          ? rawBalance
          : displayBalance !== undefined
            ? displayBalance
            : rawBalance !== undefined
              ? Math.max(0, rawBalance)
              : undefined;
    return {
      billingModel: "prepaid",
      balanceLabel: "Prepaid Funds Remaining",
      primaryBalanceMinor: computedRemaining,
      spendCapReached,
    };
  }

  if (account.isPrepayAccount === false) {
    return {
      billingModel: "postpaid",
      balanceLabel: "Current Balance Due",
      primaryBalanceMinor: rawBalance ?? displayBalance,
      spendCapReached,
    };
  }

  return {
    billingModel: "unknown",
    balanceLabel: "Current Balance",
    primaryBalanceMinor: rawBalance ?? displayBalance,
    spendCapReached,
  };
}

export function checkAdAccountBillingReadiness(
  account: MetaAdAccountRecord | undefined,
  requiredDailyBudgetMinor?: number,
): {
  ready: boolean;
  blockingReason?: string | undefined;
  remediation?: string | undefined;
  warning?: string | undefined;
  billingUrl?: string | undefined;
} {
  if (!account) {
    return {
      ready: true,
    };
  }

  const billingUrl = buildMetaBillingHubUrl(account.adAccountId);
  const statusInfo = describeMetaAdAccountStatus(account.accountStatus, account.disableReason);

  if (!statusInfo.canRunAds) {
    return {
      ready: false,
      blockingReason: `Ad Account "${account.name}" is ${statusInfo.label}. ${statusInfo.description}`,
      remediation:
        "Open Meta Billing Hub to settle any overdue balance, complete verification, or update your payment method, then click Sync Ad Accounts.",
      billingUrl,
    };
  }

  if (account.hasPaymentMethod === false) {
    return {
      ready: false,
      blockingReason: `Ad Account "${account.name}" does not have an active payment method attached on Meta.`,
      remediation:
        "Add a PayU Naira prepaid funding method or payment card in Meta Billing Hub before activating campaigns.",
      billingUrl,
    };
  }

  const billingSummary = computeAdAccountBillingSummary(account);

  if (
    billingSummary.billingModel === "prepaid" &&
    billingSummary.primaryBalanceMinor !== undefined &&
    billingSummary.primaryBalanceMinor <= 0
  ) {
    return {
      ready: false,
      blockingReason: `Ad Account "${account.name}" has ${formatAdCurrencyMinor(0, account.currency)} prepaid funds remaining.`,
      remediation:
        "Add prepaid funds (PayU Naira, Verve, Mastercard, or USD card) in Meta Billing Hub before activating this campaign.",
      billingUrl,
    };
  }

  if (billingSummary.spendCapReached) {
    return {
      ready: false,
      blockingReason: `Ad Account "${account.name}" has reached its Meta account spend cap (${formatAdCurrencyMinor(account.spendCapNairaOrMinor, account.currency)}).`,
      remediation:
        "Increase, reset, or remove your account spend limit in Meta Billing Hub before activating campaigns.",
      billingUrl,
    };
  }

  if (
    billingSummary.billingModel === "prepaid" &&
    billingSummary.primaryBalanceMinor !== undefined &&
    requiredDailyBudgetMinor !== undefined &&
    billingSummary.primaryBalanceMinor < requiredDailyBudgetMinor
  ) {
    return {
      ready: true,
      warning: `Prepaid balance (${formatAdCurrencyMinor(billingSummary.primaryBalanceMinor, account.currency)}) is below this campaign's daily budget (${formatAdCurrencyMinor(requiredDailyBudgetMinor, account.currency)}). Consider topping up in Meta Billing Hub so delivery does not pause early.`,
      billingUrl,
    };
  }

  if (
    billingSummary.billingModel === "postpaid" &&
    billingSummary.primaryBalanceMinor !== undefined &&
    billingSummary.primaryBalanceMinor > 0
  ) {
    return {
      ready: true,
      warning: `Current billing cycle balance due: ${formatAdCurrencyMinor(billingSummary.primaryBalanceMinor, account.currency)}.`,
      billingUrl,
    };
  }

  return {
    ready: true,
    billingUrl,
  };
}

function parseMetaMinorInteger(val: unknown): number | undefined {
  if (typeof val === "number" && Number.isFinite(val)) return Math.round(val);
  if (typeof val === "string" && val.trim() !== "") {
    const n = Number(val.trim());
    if (Number.isFinite(n)) return Math.round(n);
  }
  return undefined;
}

export function parseMetaAdAccountGraphNode(
  node: Record<string, unknown>,
  fallback?: Partial<MetaAdAccountRecord>,
): Omit<MetaAdAccountRecord, "id" | "userId" | "updatedAt" | "accessTier" | "selected"> {
  const rawId = typeof node["id"] === "string" ? node["id"].trim() : "";
  const adAccountId = rawId || fallback?.adAccountId || "";
  const name =
    (typeof node["name"] === "string" && node["name"].trim()) || fallback?.name || adAccountId;
  const currency =
    (typeof node["currency"] === "string" && node["currency"].trim()) ||
    fallback?.currency ||
    "NGN";
  const timezoneName =
    (typeof node["timezone_name"] === "string" && node["timezone_name"].trim()) ||
    fallback?.timezoneName ||
    "Africa/Lagos";

  const businessObj =
    node["business"] && typeof node["business"] === "object"
      ? (node["business"] as Record<string, unknown>)
      : null;
  const businessId =
    (businessObj && typeof businessObj["id"] === "string" && businessObj["id"].trim()) ||
    fallback?.businessId;
  const businessName =
    (businessObj && typeof businessObj["name"] === "string" && businessObj["name"].trim()) ||
    fallback?.businessName;

  const accountStatus =
    typeof node["account_status"] === "number" && Number.isFinite(node["account_status"])
      ? node["account_status"]
      : (fallback?.accountStatus ?? 1);
  const disableReason =
    typeof node["disable_reason"] === "number" && Number.isFinite(node["disable_reason"])
      ? node["disable_reason"]
      : fallback?.disableReason;

  const spendCap = parseMetaMinorInteger(node["spend_cap"]) ?? fallback?.spendCapNairaOrMinor;
  const amountSpent = parseMetaMinorInteger(node["amount_spent"]) ?? fallback?.amountSpentMinor;
  const balance = parseMetaMinorInteger(node["balance"]) ?? fallback?.balanceMinor;
  const minDailyBudget =
    parseMetaMinorInteger(node["min_daily_budget"]) ?? fallback?.minDailyBudgetMinor;
  const isPrepayAccount =
    typeof node["is_prepay_account"] === "boolean"
      ? node["is_prepay_account"]
      : fallback?.isPrepayAccount;

  const hasFundingKey = Object.prototype.hasOwnProperty.call(node, "funding_source_details");
  const fundingObj =
    node["funding_source_details"] && typeof node["funding_source_details"] === "object"
      ? (node["funding_source_details"] as Record<string, unknown>)
      : null;
  const fundingDisplay =
    (fundingObj &&
      typeof fundingObj["display_string"] === "string" &&
      fundingObj["display_string"].trim()) ||
    undefined;
  const fundingType =
    fundingObj && typeof fundingObj["type"] === "number" && Number.isFinite(fundingObj["type"])
      ? fundingObj["type"]
      : undefined;

  const resolvedFundingDisplay = fundingDisplay ?? fallback?.fundingSourceDisplay;
  const resolvedFundingType = fundingType ?? fallback?.fundingSourceType;

  // Distinguish "Meta explicitly returned billing payload with no funding_source_details"
  // vs "legacy/partial node where funding_source_details was never queried".
  const billingQueried =
    hasFundingKey ||
    Object.prototype.hasOwnProperty.call(node, "amount_spent") ||
    Object.prototype.hasOwnProperty.call(node, "balance") ||
    Object.prototype.hasOwnProperty.call(node, "account_status");
  const hasPaymentMethod =
    fundingDisplay !== undefined || (fundingType !== undefined && fundingType > 0)
      ? true
      : hasFundingKey && !fundingObj
        ? false
        : billingQueried && !resolvedFundingDisplay && resolvedFundingType === undefined
          ? false
          : fallback?.hasPaymentMethod;

  const lastSyncedAt = billingQueried ? new Date().toISOString() : fallback?.lastSyncedAt;

  return {
    adAccountId,
    name,
    currency,
    timezoneName,
    accountStatus,
    ...(businessId ? { businessId } : {}),
    ...(businessName ? { businessName } : {}),
    ...(disableReason !== undefined ? { disableReason } : {}),
    ...(spendCap !== undefined ? { spendCapNairaOrMinor: spendCap } : {}),
    ...(amountSpent !== undefined ? { amountSpentMinor: amountSpent } : {}),
    ...(balance !== undefined ? { balanceMinor: balance } : {}),
    ...(minDailyBudget !== undefined ? { minDailyBudgetMinor: minDailyBudget } : {}),
    ...(isPrepayAccount !== undefined ? { isPrepayAccount } : {}),
    ...(resolvedFundingDisplay ? { fundingSourceDisplay: resolvedFundingDisplay } : {}),
    ...(resolvedFundingType !== undefined ? { fundingSourceType: resolvedFundingType } : {}),
    ...(hasPaymentMethod !== undefined ? { hasPaymentMethod } : {}),
    ...(lastSyncedAt ? { lastSyncedAt } : {}),
  };
}
