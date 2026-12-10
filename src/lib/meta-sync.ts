import { withImpersonationFetch } from "@/lib/admin";
import { getActiveAccessToken } from "@/lib/auth-session";
import type {
  BrandedContentGrantRecord,
  FacebookLinkedIdentity,
  HumanAgentReplyRecord,
  IgConversionConfig,
  IgConversionEventOutboxItem,
  IncomingPageMentionRecord,
  MessagingConsentRecord,
  MessagingPolicyWindow,
  Meta29ApprovalEntry,
  Meta29CapabilitySpec,
  MetaAdAccountRecord,
  MetaAdAuditAction,
  MetaAdEntity,
  MetaAdSetEntity,
  MetaAssetRecord,
  MetaCampaignEntity,
  MetaCapabilityStructuredError,
  MetaDeletionRequestRecord,
  MetaDiscoverySessionPublic,
  MetaGrantRecord,
  MetaLeadFormRecord,
  MetaMetricCatalogItem,
  MetaRateLimitSnapshot,
  MetaSocialInsightRow,
  MetaSubscriptionRecord,
  MetaWebhookOperationalAlert,
  MessengerUtilityTemplateRecord,
  PaidLeadRecord,
  ScheduledSocialPost,
  ScopedContactProfile,
  UtilityNotificationRule,
} from "@/lib/meta-capabilities";
import type {
  ConnectionWebhookReadinessReport,
  WebhookCallbackReadinessItem,
} from "@/lib/meta-webhook-subscriptions";
import { parseMfaChallengeDetail, type MfaChallengeDetail } from "@/lib/mfa-security";

async function authedJson<T>(
  url: string,
  init?: RequestInit,
): Promise<{
  ok: boolean;
  status: number;
  data?: T;
  error?: string;
  structuredError?: MetaCapabilityStructuredError;
  mfaDetail?: MfaChallengeDetail;
}> {
  const token = await getActiveAccessToken();
  if (!token) return { ok: false, status: 401, error: "Sign in to continue." };
  const res = await withImpersonationFetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(init?.body ? { "content-type": "application/json" } : {}),
      ...(init?.headers ?? {}),
    },
  });
  let parsed: Record<string, unknown> = {};
  try {
    parsed = (await res.json()) as Record<string, unknown>;
  } catch {
    parsed = {};
  }
  if (!res.ok) {
    const structuredError = parsed["structuredError"] as MetaCapabilityStructuredError | undefined;
    const mfaDetail = parseMfaChallengeDetail(res.status, parsed);
    return {
      ok: false,
      status: res.status,
      error: (parsed["error"] as string | undefined) || `Request failed (${res.status})`,
      ...(structuredError ? { structuredError } : {}),
      ...(mfaDetail ? { mfaDetail } : {}),
    };
  }
  return { ok: true, status: res.status, data: parsed as T };
}

export interface MetaConnectionsOverviewResponse {
  assets: MetaAssetRecord[];
  pendingDiscoverySession?: MetaDiscoverySessionPublic | null;
  loginConfigs?: Array<{
    useCase: string;
    label: string;
    configured: boolean;
    envVarUsed: string | null;
    maskedConfigId: string | null;
    tokenType: "system_user_token" | "user_token";
    usesEmbeddedSignup: boolean;
  }>;
  grants: MetaGrantRecord[];
  subscriptions: MetaSubscriptionRecord[];
  webhookAlerts?: MetaWebhookOperationalAlert[];
  webhookCallbacks?: WebhookCallbackReadinessItem[];
  rateLimit: MetaRateLimitSnapshot;
  featureFlags: {
    humanAgent: boolean;
    pageMentions: boolean;
    businessAssetUserProfileAccess: boolean;
    marketingApiTier: "development" | "standard";
  };
  linkedIdentity: FacebookLinkedIdentity | null;
  deletionHistory: MetaDeletionRequestRecord[];
  connectedSummary: {
    facebookConnected: boolean;
    facebookPageId: string | null;
    facebookPageName: string | null;
    facebookConfigId?: string | null;
    instagramConnected: boolean;
    instagramAccountId: string | null;
    instagramHandle: string | null;
    instagramAuthProvider: string | null;
    instagramConfigId?: string | null;
    whatsappConnected: boolean;
    whatsappPhoneNumberId: string | null;
    whatsappWabaId?: string | null;
    whatsappDisplayPhone: string | null;
    whatsappCoexistenceMode?: boolean;
    whatsappConfigId?: string | null;
  };
}

export interface WhatsAppEmbeddedSignupConfigResponse {
  configured: boolean;
  hasEmbeddedConfigId: boolean;
  appId: string | null;
  configId: string | null;
  envVarUsed: string | null;
  tokenType: "system_user_token" | "user_token";
  flowIntent: string;
  coexistenceEligible: boolean;
  apiVersion: string;
  requiredScopes: string[];
}

export async function fetchMetaOverview(): Promise<MetaConnectionsOverviewResponse | null> {
  const res = await authedJson<MetaConnectionsOverviewResponse>("/api/meta/overview");
  return res.ok ? (res.data ?? null) : null;
}

export async function fetchPendingMetaDiscoverySession(sessionId?: string) {
  const target = sessionId
    ? `/api/meta/discovery/session/${encodeURIComponent(sessionId)}`
    : "/api/meta/discovery/session";
  return authedJson<{ session: MetaDiscoverySessionPublic | null }>(target);
}

export async function cancelMetaDiscoverySessionClient(sessionId?: string) {
  return authedJson<{
    ok: boolean;
    cancelled: boolean;
    sessionId: string | null;
    priorConnectionsIntact: boolean;
    overview: MetaConnectionsOverviewResponse;
  }>("/api/meta/discovery/cancel", {
    method: "POST",
    body: JSON.stringify(sessionId ? { sessionId } : {}),
  });
}

export async function confirmSelectedMetaAssetsClient(
  selectedAssetIds: string[],
  subscribeWebhooks = true,
  sessionId?: string,
) {
  return authedJson<{
    ok: boolean;
    sessionId?: string;
    overview: MetaConnectionsOverviewResponse;
    subscriptionResults?: Record<
      string,
      { ok: boolean; subscribedFields: string[]; error?: string }
    >;
    healthProof?: Array<{
      assetId: string;
      assetType: string;
      name: string;
      subscribed: boolean;
      subscriptionError?: string;
      declinedScopes: string[];
      missingTasks: string[];
      checkedAt: string;
    }>;
  }>("/api/meta/assets/confirm", {
    method: "POST",
    body: JSON.stringify({
      selectedAssetIds,
      subscribeWebhooks,
      ...(sessionId ? { sessionId } : {}),
    }),
  });
}

export interface MetaWebhookHealthResponse {
  ok: boolean;
  callbacks: WebhookCallbackReadinessItem[];
  subscriptions: Array<
    MetaSubscriptionRecord & {
      readiness: ConnectionWebhookReadinessReport;
      assetName?: string;
    }
  >;
  alerts: MetaWebhookOperationalAlert[];
  checkedAt: string;
}

export async function fetchMetaWebhookHealth(): Promise<MetaWebhookHealthResponse | null> {
  const res = await authedJson<MetaWebhookHealthResponse>("/api/meta/webhooks/health");
  return res.ok ? (res.data ?? null) : null;
}

export async function reconcileMetaWebhooks(options?: {
  assetIds?: string[];
  force?: boolean;
  readbackOnly?: boolean;
}) {
  return authedJson<{
    ok: boolean;
    overview: MetaConnectionsOverviewResponse;
    webhookHealth?: MetaWebhookHealthResponse;
    results: Record<string, { ok: boolean; status?: string; drifted?: boolean; error?: string }>;
  }>("/api/meta/webhooks/reconcile", {
    method: "POST",
    body: JSON.stringify(options ?? {}),
  });
}

export async function repairMetaSubscriptions(assetIds?: string[]) {
  return authedJson<{
    ok: boolean;
    overview: MetaConnectionsOverviewResponse;
    webhookHealth?: MetaWebhookHealthResponse;
    results: Record<string, { ok: boolean; status?: string; drifted?: boolean; error?: string }>;
  }>("/api/meta/assets/repair", {
    method: "POST",
    body: JSON.stringify({
      force: true,
      ...(assetIds && assetIds.length > 0 ? { assetIds } : {}),
    }),
  });
}

export async function disconnectMetaAssetClient(params: {
  assetType: "facebook_page" | "instagram_account" | "whatsapp_waba";
  assetId: string;
}) {
  return authedJson<{
    ok: boolean;
    unsubscribe: {
      ok: boolean;
      assetId: string;
      targetId: string;
      unsubscribedRemotely: boolean;
      preservedForOtherTenant: boolean;
      dependentTenantsCount: number;
      error?: string;
    };
    overview: MetaConnectionsOverviewResponse;
  }>("/api/meta/assets/disconnect", {
    method: "POST",
    body: JSON.stringify(params),
  });
}

export async function fetchWhatsAppEmbeddedSignupConfig(): Promise<WhatsAppEmbeddedSignupConfigResponse | null> {
  const res = await authedJson<WhatsAppEmbeddedSignupConfigResponse>(
    "/api/meta/embedded-signup/config",
  );
  return res.ok ? (res.data ?? null) : null;
}

export async function completeWhatsAppEmbeddedSignupClient(payload: {
  wabaId?: string;
  wabaName?: string;
  phoneNumberId?: string;
  displayPhone?: string;
  verifiedName?: string;
  businessId?: string;
  configId?: string;
  coexistenceMode: boolean;
  registerPin?: string;
  code?: string;
}) {
  return authedJson<{
    ok: boolean;
    coexistenceMode: boolean;
    appId?: string | null;
    configId?: string | null;
    wabaId: string;
    phoneNumberId: string;
    subscriptionResult?: { ok: boolean; subscribedFields: string[]; error?: string };
    registrationResult?: {
      attempted: boolean;
      ok?: boolean;
      skippedReason?: string;
      error?: string;
    };
    healthProof?: {
      status: "healthy" | "warning";
      tokenPresent: boolean;
      phoneVerified: boolean;
      phoneError?: string;
      webhookSubscribed: boolean;
      subscriptionError?: string;
      displayPhone: string | null;
      verifiedName: string | null;
      qualityRating: string | null;
      checkedAt: string;
    };
    overview: MetaConnectionsOverviewResponse;
  }>("/api/meta/embedded-signup/complete", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function fetchScopedContactProfile(params: {
  provider: "facebook" | "instagram" | "whatsapp";
  customerName: string;
  scopedUserId?: string;
  refresh?: boolean;
}) {
  const qs = new URLSearchParams({
    provider: params.provider,
    customerName: params.customerName,
    ...(params.scopedUserId ? { scopedUserId: params.scopedUserId } : {}),
    ...(params.refresh ? { refresh: "1" } : {}),
  });
  return authedJson<{ profile: ScopedContactProfile }>(`/api/meta/inbox/profile?${qs.toString()}`);
}

export async function fetchConversationPolicy(params: {
  channel: "Facebook" | "Instagram" | "WhatsApp";
  customerName: string;
  lastCustomerMessageAt?: string;
}) {
  const qs = new URLSearchParams({
    channel: params.channel,
    customerName: params.customerName,
    ...(params.lastCustomerMessageAt
      ? { lastCustomerMessageAt: params.lastCustomerMessageAt }
      : {}),
  });
  return authedJson<{
    policy: MessagingPolicyWindow;
    recentHumanAgentReplies: HumanAgentReplyRecord[];
  }>(`/api/meta/inbox/policy?${qs.toString()}`);
}

export async function sendHumanAgentReplyClient(payload: {
  channel: "Facebook" | "Instagram";
  customerName: string;
  conversationId?: string | undefined;
  customerIdentityId?: string | undefined;
  message: string;
  supportReason: string;
  lastCustomerMessageAt?: string;
}) {
  return authedJson<{
    ok: boolean;
    delivered: boolean;
    reason?: string;
    auditEntry: HumanAgentReplyRecord;
  }>("/api/meta/inbox/human-agent-reply", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function fetchScheduledPostsAndMentions() {
  return authedJson<{
    scheduledPosts: ScheduledSocialPost[];
    incomingMentions: IncomingPageMentionRecord[];
    pageMentionsApproved: boolean;
  }>("/api/meta/scheduled-posts");
}

export async function createScheduledPostClient(payload: {
  caption: string;
  mediaType: "text" | "image" | "video";
  mediaUrl?: string;
  mediaUrls?: string[];
  targets: Array<"facebook" | "instagram" | "tiktok">;
  scheduledFor: string;
  timezone: string;
}) {
  return authedJson<{ scheduledPost: ScheduledSocialPost }>("/api/meta/scheduled-posts", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function cancelScheduledPostClient(id: string) {
  return authedJson<{ ok: boolean }>(`/api/meta/scheduled-posts/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export async function runDueScheduledPostsClient() {
  return authedJson<{ ok: boolean; processedCount: number }>("/api/meta/scheduled-posts/run-due", {
    method: "POST",
  });
}

export async function fetchPageMentionsSearch(query: string) {
  return authedJson<{
    mentions: IncomingPageMentionRecord[];
    pageSuggestions: Array<{ id: string; name: string; category?: string }>;
    pageMentionsApproved: boolean;
  }>(`/api/meta/mentions?q=${encodeURIComponent(query)}`);
}

export async function replyIncomingMentionClient(mentionId: string, message: string) {
  return authedJson<{ ok: boolean; delivered: boolean; mention: IncomingPageMentionRecord }>(
    "/api/meta/mentions/reply",
    {
      method: "POST",
      body: JSON.stringify({ mentionId, message }),
    },
  );
}

export async function moderateSocialCommentClient(leadId: string, action: "hide" | "unhide") {
  return authedJson<{
    ok: boolean;
    delivered: boolean;
    action: "hide" | "unhide";
    reason?: string;
  }>("/api/social-leads/moderate-comment", {
    method: "POST",
    body: JSON.stringify({ leadId, action }),
  });
}

export async function fetchMetaLeadFormsAndLeads() {
  return authedJson<{ forms: MetaLeadFormRecord[]; paidLeads: PaidLeadRecord[] }>(
    "/api/meta/lead-forms",
  );
}

export async function syncMetaLeadFormsClient() {
  return authedJson<{ ok: boolean; forms: MetaLeadFormRecord[] }>("/api/meta/lead-forms/sync", {
    method: "POST",
  });
}

export async function saveLeadFormMappingClient(payload: {
  formId: string;
  fieldMappings: MetaLeadFormRecord["fieldMappings"];
  retentionNoticeConfirmed: boolean;
  subscribed?: boolean;
}) {
  return authedJson<{ ok: boolean; form: MetaLeadFormRecord }>("/api/meta/lead-forms/mapping", {
    method: "PUT",
    body: JSON.stringify(payload),
  });
}

export async function backfillPaidLeadsClient(formId: string) {
  return authedJson<{ ok: boolean; insertedCount: number; paidLeads: PaidLeadRecord[] }>(
    "/api/meta/lead-forms/backfill",
    {
      method: "POST",
      body: JSON.stringify({ formId }),
    },
  );
}

export async function ingestManualPaidLeadClient(payload: {
  formId: string;
  formName?: string;
  fullName: string;
  phone?: string;
  email?: string;
  city?: string;
  campaignName?: string;
}) {
  return authedJson<{ lead: PaidLeadRecord; inserted: boolean }>(
    "/api/meta/paid-leads/ingest-manual",
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

export async function revealPaidLeadContactClient(leadId: string) {
  return authedJson<{ ok: boolean; contact: { phone: string; email: string; city: string } }>(
    `/api/meta/paid-leads/${encodeURIComponent(leadId)}/reveal`,
    { method: "POST" },
  );
}

export async function convertPaidLeadClient(leadId: string, createOrder = false) {
  return authedJson<{
    ok: boolean;
    lead: PaidLeadRecord;
    customerId: string;
    orderNumber?: number;
  }>(`/api/meta/paid-leads/${encodeURIComponent(leadId)}/convert`, {
    method: "POST",
    body: JSON.stringify({ createOrder }),
  });
}

export async function fetchUtilityTemplatesWorkspace() {
  return authedJson<{
    librarySamples: Array<{
      name: string;
      label: string;
      bodyText: string;
      exampleValues: string[];
      buttonLabel: string;
      buttonUrlPattern: string;
    }>;
    templates: MessengerUtilityTemplateRecord[];
    rules: UtilityNotificationRule[];
    consents: MessagingConsentRecord[];
  }>("/api/meta/utility-templates");
}

export async function createUtilityTemplateClient(payload: {
  name: string;
  language?: string;
  bodyText: string;
  exampleValues: string[];
  buttonLabel?: string;
  buttonUrlPattern?: string;
  source?: "library" | "custom";
}) {
  return authedJson<{ ok: boolean; template: MessengerUtilityTemplateRecord }>(
    "/api/meta/utility-templates",
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

export async function sendUtilityTemplateClient(payload: {
  templateId: string;
  customerName: string;
  conversationId?: string | undefined;
  customerIdentityId?: string | undefined;
  variables: string[];
  orderNumber?: number;
}) {
  return authedJson<{ ok: boolean; delivered: boolean; reason?: string }>(
    "/api/meta/utility-templates/send",
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

export async function saveUtilityRuleClient(payload: {
  trigger: UtilityNotificationRule["trigger"];
  provider: UtilityNotificationRule["provider"];
  templateName: string;
  enabled: boolean;
}) {
  return authedJson<{ ok: boolean; rule: UtilityNotificationRule }>(
    "/api/meta/utility-templates/rules",
    {
      method: "PUT",
      body: JSON.stringify(payload),
    },
  );
}

export async function setConsentRecordClient(payload: {
  channel: "messenger" | "whatsapp" | "instagram";
  contactKey: string;
  purpose: "transactional_utility" | "conversions_api" | "marketing";
  granted: boolean;
}) {
  return authedJson<{ ok: boolean; record: MessagingConsentRecord }>("/api/meta/consents", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function fetchMetaSocialInsights() {
  return authedJson<{ catalog: MetaMetricCatalogItem[]; rows: MetaSocialInsightRow[] }>(
    "/api/meta/insights",
  );
}

export async function syncMetaSocialInsights() {
  return authedJson<{
    ok: boolean;
    catalog: MetaMetricCatalogItem[];
    rows: MetaSocialInsightRow[];
  }>("/api/meta/insights/sync", { method: "POST" });
}

export async function fetchMetaAdsWorkspace() {
  return authedJson<{
    adAccounts: MetaAdAccountRecord[];
    campaigns: MetaCampaignEntity[];
    adSets: MetaAdSetEntity[];
    ads: MetaAdEntity[];
    audits: MetaAdAuditAction[];
    rateLimit: MetaRateLimitSnapshot;
    marketingTier: "development" | "standard";
    assets: MetaAssetRecord[];
  }>("/api/meta/ads/workspace");
}

export async function syncMetaAdAccountsClient(adAccountId?: string) {
  return authedJson<{ ok: boolean; adAccounts: MetaAdAccountRecord[] }>(
    "/api/meta/ads/accounts/sync",
    {
      method: "POST",
      ...(adAccountId ? { body: JSON.stringify({ adAccountId }) } : {}),
    },
  );
}

export async function setDefaultMetaAdAccountClient(adAccountId: string) {
  return authedJson<{ ok: boolean; adAccounts: MetaAdAccountRecord[] }>(
    "/api/meta/ads/accounts/default",
    {
      method: "POST",
      body: JSON.stringify({ adAccountId }),
    },
  );
}

export async function disconnectMetaAdAccountClient(adAccountId: string) {
  return authedJson<{ ok: boolean; removed: boolean; adAccounts: MetaAdAccountRecord[] }>(
    "/api/meta/ads/accounts/disconnect",
    {
      method: "POST",
      body: JSON.stringify({ adAccountId }),
    },
  );
}

export async function createPausedAdCampaignClient(payload: {
  adAccountId: string;
  pageId: string;
  instagramActorId?: string;
  campaignName: string;
  objective: MetaCampaignEntity["objective"];
  specialAdCategories: string[];
  dailyBudgetNaira: number;
  adSetName: string;
  targetingSummary: string;
  adName: string;
  headline: string;
  primaryText: string;
  destinationUrl: string;
  mediaUrl?: string;
  partnershipGrantId?: string;
}) {
  return authedJson<{
    ok: boolean;
    campaign: MetaCampaignEntity;
    adSet: MetaAdSetEntity;
    ad: MetaAdEntity;
  }>("/api/meta/ads/campaigns", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function mutateAdEntityClient(payload: {
  entityType: "campaign" | "adset" | "ad";
  entityId: string;
  action: "activate" | "pause" | "update_budget";
  dailyBudgetNaira?: number;
  confirmedSpendModal: boolean;
}) {
  return authedJson<{ ok: boolean; entity: unknown }>("/api/meta/ads/mutate", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function fetchPartnershipsClient() {
  return authedJson<{ grants: BrandedContentGrantRecord[] }>("/api/meta/partnerships");
}

export async function requestPartnershipGrantClient(payload: {
  contentId: string;
  platform: "instagram" | "facebook";
  creatorHandle: string;
  captionPreview: string;
  permalink?: string;
}) {
  return authedJson<{ ok: boolean; grant: BrandedContentGrantRecord }>(
    "/api/meta/partnerships/request",
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

export async function updatePartnershipGrantStatusClient(
  grantId: string,
  action: "revoke" | "approve_sandbox",
) {
  return authedJson<{ ok: boolean; grant: BrandedContentGrantRecord }>(
    "/api/meta/partnerships/status",
    {
      method: "POST",
      body: JSON.stringify({ grantId, action }),
    },
  );
}

export async function fetchIgConversionsWorkspace() {
  return authedJson<{
    config: IgConversionConfig | null;
    outbox: IgConversionEventOutboxItem[];
  }>("/api/meta/conversions/config");
}

export async function saveIgConversionsConfigClient(payload: {
  datasetId: string;
  pageId: string;
  instagramAccountId: string;
  enabled: boolean;
  lawfulConsentBasisConfirmed: boolean;
  testMode: boolean;
  testEventCode?: string;
}) {
  return authedJson<{ ok: boolean; config: IgConversionConfig }>("/api/meta/conversions/config", {
    method: "PUT",
    body: JSON.stringify(payload),
  });
}

export async function dispatchIgConversionClient(payload: {
  eventName: "Purchase" | "InitiateCheckout" | "Lead";
  orderId?: string;
  orderNumber?: number;
  psidOrIgSid?: string;
  customerName?: string;
  valueNgn?: number;
  forceTestMode?: boolean;
}) {
  return authedJson<{ ok: boolean; item: IgConversionEventOutboxItem }>(
    "/api/meta/conversions/dispatch",
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

export async function unlinkFacebookIdentityClient() {
  return authedJson<{ ok: boolean; unlinked: boolean }>("/api/meta/identity", {
    method: "DELETE",
  });
}

export async function triggerSelfServeMetaDeletionClient() {
  return authedJson<{
    ok: boolean;
    confirmationCode: string;
    statusUrl: string;
    record: MetaDeletionRequestRecord;
  }>("/api/meta/deletion-request", { method: "POST" });
}

export async function lookupMetaDeletionStatusPublic(code: string) {
  const res = await fetch(`/api/meta/deletion-status/${encodeURIComponent(code.trim())}`);
  const data = (await res.json()) as {
    found?: boolean;
    record?: MetaDeletionRequestRecord;
    error?: string;
  };
  return { ok: res.ok, ...data };
}

export async function fetchAdminMeta29Registry() {
  return authedJson<{
    capabilities: Array<{
      spec: Meta29CapabilitySpec;
      entry: Meta29ApprovalEntry;
      score: { total: number; max: number; ready: boolean; missing: string[] };
    }>;
    totalCount: number;
    dbStatus: {
      postgresConfigured: boolean;
      tables: Record<string, boolean>;
      tableErrors: Record<string, string>;
    };
    rateLimit: MetaRateLimitSnapshot;
    postgresTables: string[];
  }>("/api/admin/meta-29/registry");
}

export async function updateAdminMeta29Entry(
  capabilityCode: string,
  patch: Partial<Meta29ApprovalEntry>,
) {
  return authedJson<{ entry: Meta29ApprovalEntry }>(
    `/api/admin/meta-29/registry/${encodeURIComponent(capabilityCode)}`,
    {
      method: "PUT",
      body: JSON.stringify(patch),
    },
  );
}

export async function fetchAdminMeta29EvidenceBundle() {
  return authedJson<Record<string, unknown>>("/api/admin/meta-29/evidence-bundle");
}

export async function fetchAdminMeta29PostgresSql() {
  return authedJson<{
    sql: string;
    tables: string[];
    dbStatus: {
      postgresConfigured: boolean;
      tables: Record<string, boolean>;
      tableErrors: Record<string, string>;
    };
  }>("/api/admin/meta-29/postgres-sql");
}
