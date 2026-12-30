import crypto from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildMetaAdsManagerUrl,
  buildMetaBillingHubUrl,
  buildMetaPaymentSettingsUrl,
  checkAdAccountBillingReadiness,
  computeAdAccountBillingSummary,
  computeBinaryEvidenceScore,
  describeMetaAdAccountStatus,
  evaluateAssetCapability,
  evaluateMessagingPolicyWindow,
  extractPageMentionIds,
  formatAdCurrencyMinor,
  formatPageMentionToken,
  isNonPromotionalUtilityTemplate,
  META_29_CAPABILITIES,
  META_INSIGHTS_METRIC_CATALOG,
  parseMetaAdAccountGraphNode,
  parseMetaRateLimitHeaders,
  redactSensitiveDiagnosticText,
  type Meta29ApprovalEntry,
  type MetaAdAccountRecord,
  type MetaAssetRecord,
  type MetaGrantRecord,
} from "../lib/meta-capabilities";
import { handleApiRequest, resolveMetaOAuthScopes } from "../server/api.server";
import {
  buildSanitizedMeta29EvidenceBundle,
  buildSocialInsightsCsv,
  checkPartnershipBoostEligibility,
  clearMetaStoreForTests,
  confirmSelectedMetaAssets,
  createPausedCampaignHierarchy,
  decryptSensitiveMetaField,
  disconnectTenantAdAccount,
  encryptSensitiveMetaField,
  enqueueAndDispatchIgConversionEvent,
  getAdsWorkspaceForUser,
  getMeta29ApprovalRegistry,
  getMetaDeletionRequestByCode,
  getMetaVaultToken,
  getTenantMetaConnectionsOverview,
  ingestPaidLeadRecord,
  isAppFeatureApproved,
  linkFacebookIdentityToUser,
  META_PLATFORM_POSTGRES_SCHEMA_SQL,
  META_POSTGRES_TABLE_NAMES,
  mutateAdCampaignEntity,
  resetMetaStoreCache,
  revealDecryptedPaidLeadContact,
  setDefaultTenantAdAccount,
  setMessagingConsentRecord,
  storeMetaVaultToken,
  syncTenantAdAccounts,
  updateMeta29ApprovalEntry,
  updatePartnershipGrantStatus,
  upsertDiscoveredMetaAssets,
  upsertIgConversionConfig,
  upsertMessengerUtilityTemplate,
  upsertPartnershipGrantRecord,
} from "../server/meta-platform.server";
import { getTenantChannels, upsertTenantChannels } from "../server/storefront-store.server";

const ENV_KEYS = [
  "META_APP_ID",
  "META_APP_SECRET",
  "META_TOKEN_ENCRYPTION_KEY",
  "META_FEATURE_HUMAN_AGENT_APPROVED",
  "META_FEATURE_PAGE_MENTIONS_APPROVED",
  "META_FEATURE_BUSINESS_PROFILE_APPROVED",
  "META_MARKETING_API_TIER",
  "SUPABASE_URL",
  "SUPABASE_SERVICE_ROLE_KEY",
] as const;

const originalEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
for (const k of ENV_KEYS) originalEnv[k] = process.env[k];
const originalFetch = globalThis.fetch;

beforeEach(async () => {
  await clearMetaStoreForTests();
});

afterEach(async () => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
  resetMetaStoreCache();
  await clearMetaStoreForTests();
  for (const k of ENV_KEYS) {
    const val = originalEnv[k];
    if (val === undefined) delete process.env[k];
    else process.env[k] = val;
  }
});

describe("Selliboo Meta Capabilities, Security Gates & Workflows", () => {
  it("tracks all 28 required Meta capabilities across Waves 1-4 (excluding branded content & email) and defines all 25 Postgres tables", () => {
    expect(META_29_CAPABILITIES).toHaveLength(28);
    expect(META_29_CAPABILITIES.filter((c) => c.kind === "permission")).toHaveLength(24);
    expect(META_29_CAPABILITIES.filter((c) => c.kind === "feature")).toHaveLength(3);
    expect(META_29_CAPABILITIES.filter((c) => c.kind === "access_tier")).toHaveLength(1);
    expect(META_29_CAPABILITIES.some((c) => c.code === "instagram_manage_engagement")).toBe(true);
    expect(META_29_CAPABILITIES.some((c) => c.code === "facebook_branded_content_ads_brand")).toBe(
      false,
    );
    expect(META_29_CAPABILITIES.some((c) => c.code === "email")).toBe(false);
    expect(META_POSTGRES_TABLE_NAMES.length).toBeGreaterThanOrEqual(25);
    for (const tbl of META_POSTGRES_TABLE_NAMES) {
      expect(META_PLATFORM_POSTGRES_SCHEMA_SQL).toContain(tbl);
    }
  });

  it("enforces structured capability gates for missing scopes, unconfirmed assets, tasks, and pending features", () => {
    const baseAsset: MetaAssetRecord = {
      id: "asset_fb_111",
      userId: "u_test",
      assetId: "111222333",
      assetType: "facebook_page",
      provider: "facebook_business",
      name: "Test Shop Page",
      tasks: ["MANAGE", "CREATE_CONTENT", "MODERATE"],
      selected: false,
      state: "discovered",
      grantedScopes: ["pages_show_list", "pages_read_engagement"],
      declinedScopes: [],
      apiVersion: "v21.0",
      lastCheckedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    // Unconfirmed asset blocked
    const unconfirmed = evaluateAssetCapability({
      asset: baseAsset,
      requiredScopes: ["pages_manage_posts"],
    });
    expect(unconfirmed.allowed).toBe(false);
    if (!unconfirmed.allowed) expect(unconfirmed.error.code).toBe("ASSET_NOT_AUTHORIZED");

    // Selected asset missing scope blocked with structured MISSING_SCOPE
    const missingScope = evaluateAssetCapability({
      asset: { ...baseAsset, selected: true, state: "subscribed_healthy" },
      requiredScopes: ["pages_manage_posts"],
    });
    expect(missingScope.allowed).toBe(false);
    if (!missingScope.allowed) {
      expect(missingScope.error.code).toBe("MISSING_SCOPE");
      expect(missingScope.error.requiredScopes).toContain("pages_manage_posts");
    }

    // Wrong Page task blocked
    const missingTask = evaluateAssetCapability({
      asset: {
        ...baseAsset,
        selected: true,
        state: "subscribed_healthy",
        grantedScopes: ["pages_manage_ads"],
        tasks: ["MODERATE"],
      },
      requiredScopes: ["pages_manage_ads"],
      requiredTasks: ["ADVERTISE"],
    });
    expect(missingTask.allowed).toBe(false);
    if (!missingTask.allowed) expect(missingTask.error.code).toBe("ASSET_NOT_AUTHORIZED");

    // Unapproved Human Agent feature blocked
    const grant: MetaGrantRecord = {
      id: "gr_1",
      userId: "u_test",
      provider: "facebook_business",
      assetId: "111222333",
      grantedScopes: ["pages_messaging"],
      declinedScopes: [],
      missingTasks: [],
      featureApprovals: {
        humanAgent: false,
        pageMentions: false,
        businessAssetUserProfileAccess: false,
        marketingApiTier: "development",
      },
      updatedAt: new Date().toISOString(),
    };
    const featureGate = evaluateAssetCapability({
      asset: {
        ...baseAsset,
        selected: true,
        state: "subscribed_healthy",
        grantedScopes: ["pages_messaging"],
      },
      grant,
      requiredScopes: ["pages_messaging"],
      requiredFeature: "humanAgent",
    });
    expect(featureGate.allowed).toBe(false);
    if (!featureGate.allowed) expect(featureGate.error.code).toBe("FEATURE_NOT_APPROVED");
  });

  it("evaluates 24-hour, 7-day Human Agent, Utility Template, and Opt-Out messaging policy windows", () => {
    const now = Date.parse("2026-12-01T12:00:00Z");

    // Within 24 hours -> standard_reply
    const w24 = evaluateMessagingPolicyWindow({
      channel: "Facebook",
      lastCustomerMessageAt: "2026-12-01T06:00:00Z",
      humanAgentFeatureApproved: false,
      optedOut: false,
      approvedTemplateAvailable: false,
      nowMs: now,
    });
    expect(w24.recommendedMode).toBe("standard_reply");
    expect(w24.standardWindowOpen).toBe(true);

    // 48h elapsed -> human_agent if approved, blocked otherwise
    const w48Approved = evaluateMessagingPolicyWindow({
      channel: "Instagram",
      lastCustomerMessageAt: "2026-11-29T10:00:00Z",
      humanAgentFeatureApproved: true,
      optedOut: false,
      approvedTemplateAvailable: false,
      nowMs: now,
    });
    expect(w48Approved.recommendedMode).toBe("human_agent");
    expect(w48Approved.humanAgentWindowOpen).toBe(true);

    const w48Blocked = evaluateMessagingPolicyWindow({
      channel: "Instagram",
      lastCustomerMessageAt: "2026-11-29T10:00:00Z",
      humanAgentFeatureApproved: false,
      optedOut: false,
      approvedTemplateAvailable: false,
      nowMs: now,
    });
    expect(w48Blocked.recommendedMode).toBe("blocked");
    expect(w48Blocked.blockedReason?.code).toBe("FEATURE_NOT_APPROVED");

    // 10 days elapsed -> utility_template if available
    const w10dUtility = evaluateMessagingPolicyWindow({
      channel: "Facebook",
      lastCustomerMessageAt: "2026-11-20T10:00:00Z",
      humanAgentFeatureApproved: true,
      optedOut: false,
      approvedTemplateAvailable: true,
      nowMs: now,
    });
    expect(w10dUtility.recommendedMode).toBe("utility_template");

    // Customer opted out -> strictly blocked even within 24h
    const wOptedOut = evaluateMessagingPolicyWindow({
      channel: "Facebook",
      lastCustomerMessageAt: "2026-12-01T11:30:00Z",
      humanAgentFeatureApproved: true,
      optedOut: true,
      approvedTemplateAvailable: true,
      nowMs: now,
    });
    expect(wOptedOut.recommendedMode).toBe("blocked");
    expect(wOptedOut.blockedReason?.code).toBe("POLICY_BLOCKED");
  });

  it("validates Page Mentions @[PAGE_ID] formatting and non-promotional Messenger Utility templates", () => {
    const token = formatPageMentionToken("1029384756");
    expect(token).toBe("@[1029384756]");
    expect(extractPageMentionIds(`Partnering with ${token} for Lagos pop-up @[99887766]`)).toEqual([
      "1029384756",
      "99887766",
    ]);

    const promoCheck = isNonPromotionalUtilityTemplate(
      "Use promo code SAVE20 for 20% off our flash sale today!",
    );
    expect(promoCheck.valid).toBe(false);

    const txnCheck = isNonPromotionalUtilityTemplate(
      "Hello {{1}}, your order #{{2}} payment of {{3}} is confirmed.",
    );
    expect(txnCheck.valid).toBe(true);
  });

  it("encrypts Paid Lead PII and vault tokens with AES-256-GCM and enforces explicit masking/reveal", async () => {
    process.env["META_TOKEN_ENCRYPTION_KEY"] = "test-secret-encryption-key-2026";
    const cipher = encryptSensitiveMetaField("+2348091112233");
    expect(cipher.split(".").length).toBe(3);
    expect(cipher).not.toContain("8091112233");
    expect(decryptSensitiveMetaField(cipher)).toBe("+2348091112233");

    await storeMetaVaultToken({
      userId: "u_vault",
      assetId: "page_99",
      provider: "facebook_business",
      rawToken: "EAAG_secret_page_token_xyz123456",
    });
    const retrieved = await getMetaVaultToken({ userId: "u_vault", assetId: "page_99" });
    expect(retrieved).toBe("EAAG_secret_page_token_xyz123456");

    const { lead } = await ingestPaidLeadRecord({
      userId: "u_vault",
      pageId: "page_99",
      formId: "form_1",
      formName: "Bridal Inquiry Form",
      leadgenId: "lg_101",
      fullName: "Amaka Okafor",
      phone: "+2348034445566",
      email: "amaka@example.com",
      city: "Lagos",
      answers: [{ question: "Preferred color", answer: "Ivory" }],
      marketingConsentGranted: true,
    });
    expect(lead.contactPreview.phoneMasked).not.toContain("4445566");
    expect(lead.encryptedContactPayload.split(".").length).toBe(3);
    const revealed = revealDecryptedPaidLeadContact(lead);
    expect(revealed.phone).toBe("+2348034445566");
    expect(revealed.email).toBe("amaka@example.com");
  });

  it("creates Ads in strict PAUSED mode, blocks unconfirmed activation, and logs spend audit diffs", async () => {
    process.env["META_MARKETING_API_TIER"] = "standard";
    const { campaign } = await createPausedCampaignHierarchy({
      userId: "u_ads",
      actorId: "u_ads",
      actorEmail: "owner@selliboo.ng",
      adAccountId: "act_1001",
      pageId: "page_1001",
      campaignName: "Aso-Oke Launch",
      objective: "OUTCOME_SALES",
      specialAdCategories: [],
      dailyBudgetMinor: 1_500_000,
      currency: "NGN",
      adSetName: "Lagos Women",
      targetingSummary: "Lagos 22-45",
      adName: "Hero Video Ad",
      headline: "Handwoven Elegance",
      primaryText: "Shop limited stock today",
      destinationUrl: "https://selliboo.com.ng/shop/demo",
    });
    expect(campaign.status).toBe("PAUSED");

    // Must fail without confirmedSpendModal: true
    const blocked = await mutateAdCampaignEntity({
      userId: "u_ads",
      actorId: "u_ads",
      actorEmail: "owner@selliboo.ng",
      entityType: "campaign",
      entityId: campaign.id,
      action: "activate",
      confirmedSpendModal: false,
    });
    expect(blocked.ok).toBe(false);
    expect(blocked.error?.code).toBe("VALIDATION_FAILED");

    // Succeeds when confirmed
    const activated = await mutateAdCampaignEntity({
      userId: "u_ads",
      actorId: "u_ads",
      actorEmail: "owner@selliboo.ng",
      entityType: "campaign",
      entityId: campaign.id,
      action: "activate",
      confirmedSpendModal: true,
    });
    expect(activated.ok).toBe(true);
  });

  it("blocks Partnership Boost until grant is active & eligible, and keeps Social Insights CSV free of PII", async () => {
    const grant = await upsertPartnershipGrantRecord({
      userId: "u_part",
      brandPageId: "page_brand_1",
      brandPageName: "Brand Page",
      creatorHandle: "@creator_ada",
      creatorId: "creator_ada",
      contentId: "post_8899",
      captionPreview: "Unboxing video",
      allowlistStatus: "eligible",
      grantStatus: "pending",
    });

    const pendingCheck = await checkPartnershipBoostEligibility({
      userId: "u_part",
      grantId: grant.id,
    });
    expect(pendingCheck.eligible).toBe(false);

    await updatePartnershipGrantStatus({
      userId: "u_part",
      grantId: grant.id,
      grantStatus: "active",
    });
    const activeCheck = await checkPartnershipBoostEligibility({
      userId: "u_part",
      grantId: grant.id,
    });
    expect(activeCheck.eligible).toBe(true);

    expect(META_INSIGHTS_METRIC_CATALOG.some((m) => m.status === "deprecated")).toBe(true);
    expect(
      META_INSIGHTS_METRIC_CATALOG.find(
        (m) => m.platform === "facebook" && m.key === "page_impressions_unique",
      ),
    ).toMatchObject({
      status: "deprecated",
      replacementKey: "page_total_media_view_unique",
    });
    expect(
      META_INSIGHTS_METRIC_CATALOG.find(
        (m) => m.platform === "facebook" && m.key === "page_total_media_view_unique",
      ),
    ).toMatchObject({
      status: "supported",
      period: "days_28",
    });
    const csv = buildSocialInsightsCsv([
      {
        metricKey: "reach",
        label: "Instagram Reach",
        platform: "instagram",
        assetId: "ig_1",
        value: 4200,
        availability: "available",
        points: [{ date: "2026-12-01", value: 4200 }],
        fetchedAt: "2026-12-01T10:00:00Z",
      },
    ]);
    expect(csv).toContain("Instagram Reach");
    expect(csv).not.toContain("EAA");
  });

  it("deduplicates IG Conversions API events by eventId and enforces lawful consent confirmation", async () => {
    await upsertIgConversionConfig({
      userId: "u_capi",
      pageId: "page_capi",
      instagramAccountId: "ig_capi",
      datasetId: "ds_998877",
      enabled: true,
      lawfulConsentBasisConfirmed: true,
      testMode: true,
      testEventCode: "TEST1234",
      mappings: {
        paystackPaidEvent: "Purchase",
        leadQualifiedEvent: "LeadSubmitted",
        cartStartEvent: "AddToCart",
      },
    });
    await setMessagingConsentRecord({
      userId: "u_capi",
      channel: "instagram",
      contactKey: "ig_sid_5511",
      purpose: "conversions_api",
      source: "manual_merchant_ui",
      granted: true,
    });

    const first = await enqueueAndDispatchIgConversionEvent({
      userId: "u_capi",
      eventName: "Purchase",
      eventId: "sb_purchase_ord_777",
      orderNumber: 777,
      psidOrIgSid: "ig_sid_5511",
      valueNgn: 45000,
      currency: "NGN",
    });
    const duplicate = await enqueueAndDispatchIgConversionEvent({
      userId: "u_capi",
      eventName: "Purchase",
      eventId: "sb_purchase_ord_777",
      orderNumber: 777,
      psidOrIgSid: "ig_sid_5511",
      valueNgn: 45000,
      currency: "NGN",
    });
    expect(first?.id).toBeTruthy();
    expect(duplicate?.id).toBe(first?.id);
  });

  it("handles Meta Data Deletion signed_request callbacks and returns public confirmation lookup without leaking tokens", async () => {
    process.env["META_APP_SECRET"] = "meta_test_secret_2026";
    const userId = "u_del_test";
    await linkFacebookIdentityToUser({
      userId,
      metaUserId: "fb_user_990011",
      displayName: "Zainab Test",
      emailDeclined: true,
    });
    await upsertDiscoveredMetaAssets({
      userId,
      provider: "facebook_business",
      grantedScopes: ["pages_show_list", "public_profile"],
      declinedScopes: ["email"],
      assets: [
        {
          id: "asset_fb_55",
          assetId: "555666",
          assetType: "facebook_page",
          provider: "facebook_business",
          name: "Zainab Store Page",
          tasks: ["MANAGE"],
          selected: true,
          state: "subscribed_healthy",
          apiVersion: "v21.0",
          lastCheckedAt: new Date().toISOString(),
          rawToken: "EAAG_sensitive_token_should_never_leak",
        },
      ],
    });
    await confirmSelectedMetaAssets({ userId, selectedAssetIds: ["555666"] });

    // Create valid signed_request payload
    const payloadJson = JSON.stringify({
      user_id: "fb_user_990011",
      algorithm: "HMAC-SHA256",
      issued_at: Math.floor(Date.now() / 1000),
    });
    const b64Url = (buf: Buffer | string) =>
      Buffer.from(buf)
        .toString("base64")
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/g, "");
    const encodedPayload = b64Url(payloadJson);
    const sig = b64Url(
      crypto.createHmac("sha256", process.env["META_APP_SECRET"]).update(encodedPayload).digest(),
    );
    const signedRequest = `${sig}.${encodedPayload}`;

    const cbRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/oauth/meta/data-deletion", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ signed_request: signedRequest }).toString(),
      }),
    );
    expect(cbRes).not.toBeNull();
    expect(cbRes!.status).toBe(200);
    const cbData = (await cbRes!.json()) as { url: string; confirmation_code: string };
    expect(cbData.confirmation_code).toBeTruthy();
    expect(cbData.url).toContain(
      `/data-deletion?code=${encodeURIComponent(cbData.confirmation_code)}`,
    );

    // Public deletion status lookup must succeed and hide secret tokens
    const statusRes = await handleApiRequest(
      new Request(
        `https://selliboo.com.ng/api/meta/deletion-status/${encodeURIComponent(cbData.confirmation_code)}`,
      ),
    );
    expect(statusRes).not.toBeNull();
    expect(statusRes!.status).toBe(200);
    const statusJson = (await statusRes!.json()) as {
      found: boolean;
      record?: { status: string; confirmationCode: string };
    };
    expect(statusJson.found).toBe(true);
    expect(statusJson.record?.status).toBe("completed");
    expect(await getMetaDeletionRequestByCode(cbData.confirmation_code)).toBeTruthy();
    expect(await getMetaVaultToken({ userId, assetId: "555666" })).toBeNull();
  });

  it("computes Admin Meta 29 evidence readiness scores, parses rate headers, and redacts secrets in bundles", async () => {
    const entry: Meta29ApprovalEntry = {
      capabilityCode: "pages_messaging",
      index: 1,
      codeReviewStatus: "verified",
      externalMetaStatus: "dev_only",
      sanitizedTestAssetAlias: "Page Alias #1",
      buildSha: "main",
      uiVerified: true,
      serverGateVerified: true,
      positiveTestPassed: true,
      negativeTestPassed: true,
      evidenceReady: true,
      reviewerNotes: "Screencast recorded",
      updatedAt: new Date().toISOString(),
    };
    expect(computeBinaryEvidenceScore(entry)).toEqual({ passed: 5, total: 5, ready: true });

    await updateMeta29ApprovalEntry("pages_messaging", {
      uiVerified: true,
      serverGateVerified: true,
      reviewerNotes: "Token leak check: EAAG1234567890abcdef and Bearer secret_jwt_token_99999",
    });
    const registry = await getMeta29ApprovalRegistry();
    expect(registry).toHaveLength(28);

    const bundle = await buildSanitizedMeta29EvidenceBundle();
    const rawJson = JSON.stringify(bundle);
    expect(rawJson).not.toContain("EAAG1234567890abcdef");
    expect(redactSensitiveDiagnosticText("Bearer abcdefghijklmnop access_token=secret123")).toBe(
      "Bearer [REDACTED_TOKEN] access_token=[REDACTED]",
    );

    const rl = parseMetaRateLimitHeaders(
      new Headers({
        "x-app-usage": JSON.stringify({ call_count: 96, total_cputime: 20, total_time: 15 }),
      }),
    );
    expect(rl.callCountPct).toBe(96);
    expect(rl.throttledUntil).toBeTruthy();

    // Verify optional Meta OAuth scope bundle helpers and ensure excluded scopes/features never leak
    expect(resolveMetaOAuthScopes("identity")).toBe("public_profile");
    expect(resolveMetaOAuthScopes("ads")).toContain("ads_management");
    expect(resolveMetaOAuthScopes("leads")).toContain("leads_retrieval");
    const full29Scopes = resolveMetaOAuthScopes("full_29").split(",");
    expect(full29Scopes).toContain("pages_manage_metadata");
    expect(full29Scopes).toContain("instagram_manage_engagement");
    expect(isAppFeatureApproved("humanAgent")).toBe(false);
    expect(isAppFeatureApproved("pageMentions")).toBe(false);
    expect(isAppFeatureApproved("businessAssetUserProfileAccess")).toBe(false);
    process.env["META_FEATURE_HUMAN_AGENT_APPROVED"] = "true";
    process.env["META_FEATURE_PAGE_MENTIONS_APPROVED"] = "1";
    process.env["META_FEATURE_BUSINESS_PROFILE_APPROVED"] = "yes";
    expect(isAppFeatureApproved("humanAgent")).toBe(true);
    expect(isAppFeatureApproved("pageMentions")).toBe(true);
    expect(isAppFeatureApproved("businessAssetUserProfileAccess")).toBe(true);
    const allResolved = [
      resolveMetaOAuthScopes("identity"),
      resolveMetaOAuthScopes("ads"),
      resolveMetaOAuthScopes("leads"),
      resolveMetaOAuthScopes("full_29"),
      resolveMetaOAuthScopes("facebook"),
      resolveMetaOAuthScopes("instagram"),
      resolveMetaOAuthScopes("whatsapp"),
      resolveMetaOAuthScopes("all"),
    ].join(",");
    for (const excluded of [
      "Creator Partnership Authorization",
      "instagram_branded_content_ads_brand",
      "instagram_branded_content_brand",
      "instagram_branded_content_creator",
      "facebook_branded_content_ads_brand",
      "instagram_creator_marketplace_discovery",
      "facebook_creator_marketplace_discovery",
      "instagram_creator_marketplace_messaging",
      "Page Public Content Access",
      "Page Public Metadata Access",
      "user_friends",
      "user_birthday",
      "user_location",
      "user_photos",
      "user_videos",
      "user_posts",
      "email",
    ]) {
      expect(allResolved.split(",").map((s) => s.trim())).not.toContain(excluded);
    }

    // Messenger Utility template persistence rejects promotional language and stores transactional templates
    const promoRes = await upsertMessengerUtilityTemplate({
      userId: "u_tpl",
      pageId: "page_tpl_1",
      name: "promo_tpl",
      language: "en_US",
      bodyText: "Flash sale! 50% off discount code NOW!",
      exampleValues: [],
    });
    expect(promoRes.error).toBeTruthy();
    expect(promoRes.template).toBeUndefined();

    const okRes = await upsertMessengerUtilityTemplate({
      userId: "u_tpl",
      pageId: "page_tpl_1",
      name: "selliboo_order_paid_v1",
      language: "en_US",
      bodyText: "Hi {{1}}, payment for order #{{2}} ({{3}}) has been verified.",
      exampleValues: ["Ada", "1050", "₦18,000"],
    });
    expect(okRes.error).toBeUndefined();
    expect(okRes.template?.status).toBe("PENDING");
  });

  it("parses Meta Ad Account billing/funding details and computes prepaid vs postpaid summaries", () => {
    expect(buildMetaBillingHubUrl("act_24681357")).toBe(
      "https://adsmanager.facebook.com/ads/manager/billing_hub/accounts/?act=24681357",
    );
    expect(buildMetaPaymentSettingsUrl("act_24681357")).toBe(
      "https://business.facebook.com/billing_hub/payment_settings?asset_id=24681357",
    );
    expect(buildMetaAdsManagerUrl("act_24681357")).toBe(
      "https://adsmanager.facebook.com/adsmanager/manage/campaigns?act=24681357",
    );
    expect(formatAdCurrencyMinor(2_500_000, "NGN")).toContain("25,000");

    // Prepaid PayU Naira account with balance shown in funding_source_details when spend_cap is 0
    const parsedDisplayPrepaid = parseMetaAdAccountGraphNode({
      id: "act_112233",
      name: "Naira Display Balance",
      currency: "NGN",
      timezone_name: "Africa/Lagos",
      account_status: 1,
      is_prepay_account: true,
      spend_cap: "0",
      amount_spent: "1500000",
      balance: "0",
      funding_source_details: {
        id: "fs_payu_display",
        display_string: "Available Funds (₦45,000.00)",
        type: 20,
      },
    });
    const displayPrepaidSummary = computeAdAccountBillingSummary({
      ...parsedDisplayPrepaid,
      id: "adacc_act_112233",
      userId: "u_bill",
      accessTier: "standard",
      selected: false,
      updatedAt: new Date().toISOString(),
    });
    expect(displayPrepaidSummary.primaryBalanceMinor).toBe(4_500_000);

    // Prepaid PayU Naira account: spend_cap=100,000 NGN, amount_spent=35,000 NGN -> 65,000 NGN remaining
    const parsedPrepaid = parseMetaAdAccountGraphNode({
      id: "act_998877",
      name: "Lagos Couture Prepaid",
      business: { id: "biz_1", name: "Lagos Couture Ltd" },
      currency: "NGN",
      timezone_name: "Africa/Lagos",
      account_status: 1,
      is_prepay_account: true,
      spend_cap: "10000000",
      amount_spent: "3500000",
      balance: "0",
      min_daily_budget: "160000",
      funding_source_details: {
        id: "fs_payu_1",
        display_string: "PayU Nigeria Prepaid",
        type: 20,
      },
    });
    expect(parsedPrepaid.businessName).toBe("Lagos Couture Ltd");
    expect(parsedPrepaid.hasPaymentMethod).toBe(true);
    expect(parsedPrepaid.fundingSourceDisplay).toBe("PayU Nigeria Prepaid");
    expect(parsedPrepaid.lastSyncedAt).toBeTruthy();

    const fullPrepaid: MetaAdAccountRecord = {
      ...parsedPrepaid,
      id: "adacc_act_998877",
      userId: "u_bill",
      accessTier: "standard",
      selected: true,
      updatedAt: new Date().toISOString(),
    };
    const prepaidSummary = computeAdAccountBillingSummary(fullPrepaid);
    expect(prepaidSummary.billingModel).toBe("prepaid");
    expect(prepaidSummary.balanceLabel).toBe("Prepaid Funds Remaining");
    expect(prepaidSummary.primaryBalanceMinor).toBe(6_500_000);
    expect(prepaidSummary.spendCapReached).toBe(false);

    const readyCheck = checkAdAccountBillingReadiness(fullPrepaid, 1_500_000);
    expect(readyCheck.ready).toBe(true);
    expect(readyCheck.warning).toBeUndefined();

    const lowFundCheck = checkAdAccountBillingReadiness(fullPrepaid, 9_000_000);
    expect(lowFundCheck.ready).toBe(true);
    expect(lowFundCheck.warning).toContain("below this campaign's daily budget");

    // Unsettled postpaid account missing funding_source_details
    const parsedUnsettled = parseMetaAdAccountGraphNode({
      id: "act_554433",
      name: "Backup USD Account",
      currency: "USD",
      timezone_name: "UTC",
      account_status: 3,
      disable_reason: 3,
      is_prepay_account: false,
      amount_spent: "12500",
      balance: "4500",
    });
    expect(parsedUnsettled.hasPaymentMethod).toBe(false);
    expect(describeMetaAdAccountStatus(3, 3).shortLabel).toBe("Payment Due");
  });

  it("blocks campaign activation with Direct Meta Billing URL when ad account is unsettled, missing funding, or out of prepaid funds", async () => {
    process.env["META_MARKETING_API_TIER"] = "standard";
    const userId = "u_bill_guard";

    await syncTenantAdAccounts(userId, [
      {
        adAccountId: "act_unsettled",
        name: "Overdue Ad Account",
        currency: "NGN",
        timezoneName: "Africa/Lagos",
        accountStatus: 3,
        balanceMinor: 500_000,
        isPrepayAccount: false,
        hasPaymentMethod: true,
        accessTier: "standard",
        selected: true,
      },
      {
        adAccountId: "act_no_card",
        name: "No Card Account",
        currency: "NGN",
        timezoneName: "Africa/Lagos",
        accountStatus: 1,
        hasPaymentMethod: false,
        accessTier: "standard",
        selected: false,
      },
      {
        adAccountId: "act_empty_prepay",
        name: "Empty Prepaid Account",
        currency: "NGN",
        timezoneName: "Africa/Lagos",
        accountStatus: 1,
        isPrepayAccount: true,
        spendCapNairaOrMinor: 1_000_000,
        amountSpentMinor: 1_000_000,
        hasPaymentMethod: true,
        fundingSourceDisplay: "PayU Nigeria",
        accessTier: "standard",
        selected: false,
      },
    ]);

    const cUnsettled = await createPausedCampaignHierarchy({
      userId,
      actorId: userId,
      actorEmail: "owner@selliboo.ng",
      adAccountId: "act_unsettled",
      pageId: "page_1",
      campaignName: "Unsettled Campaign",
      objective: "OUTCOME_SALES",
      specialAdCategories: [],
      dailyBudgetMinor: 500_000,
      currency: "NGN",
      adSetName: "Ad Set 1",
      targetingSummary: "Lagos",
      adName: "Ad 1",
      headline: "Buy Now",
      primaryText: "Shop",
      destinationUrl: "https://selliboo.com.ng",
    });

    const resUnsettled = await mutateAdCampaignEntity({
      userId,
      actorId: userId,
      actorEmail: "owner@selliboo.ng",
      entityType: "campaign",
      entityId: cUnsettled.campaign.id,
      action: "activate",
      confirmedSpendModal: true,
    });
    expect(resUnsettled.ok).toBe(false);
    expect(resUnsettled.error?.code).toBe("POLICY_BLOCKED");
    expect(resUnsettled.error?.billingUrl).toBe(
      "https://adsmanager.facebook.com/ads/manager/billing_hub/accounts/?act=unsettled",
    );

    const cNoCard = await createPausedCampaignHierarchy({
      userId,
      actorId: userId,
      actorEmail: "owner@selliboo.ng",
      adAccountId: "act_no_card",
      pageId: "page_1",
      campaignName: "No Card Campaign",
      objective: "OUTCOME_SALES",
      specialAdCategories: [],
      dailyBudgetMinor: 500_000,
      currency: "NGN",
      adSetName: "Ad Set 2",
      targetingSummary: "Lagos",
      adName: "Ad 2",
      headline: "Buy Now",
      primaryText: "Shop",
      destinationUrl: "https://selliboo.com.ng",
    });
    const resNoCard = await mutateAdCampaignEntity({
      userId,
      actorId: userId,
      actorEmail: "owner@selliboo.ng",
      entityType: "adset",
      entityId: cNoCard.adSet.id,
      action: "activate",
      confirmedSpendModal: true,
    });
    expect(resNoCard.ok).toBe(false);
    expect(resNoCard.error?.code).toBe("POLICY_BLOCKED");
    expect(resNoCard.error?.message).toContain("active payment method");

    const cEmptyPrepay = await createPausedCampaignHierarchy({
      userId,
      actorId: userId,
      actorEmail: "owner@selliboo.ng",
      adAccountId: "act_empty_prepay",
      pageId: "page_1",
      campaignName: "Empty Prepay Campaign",
      objective: "OUTCOME_SALES",
      specialAdCategories: [],
      dailyBudgetMinor: 500_000,
      currency: "NGN",
      adSetName: "Ad Set 3",
      targetingSummary: "Lagos",
      adName: "Ad 3",
      headline: "Buy Now",
      primaryText: "Shop",
      destinationUrl: "https://selliboo.com.ng",
    });
    const resEmptyPrepay = await mutateAdCampaignEntity({
      userId,
      actorId: userId,
      actorEmail: "owner@selliboo.ng",
      entityType: "ad",
      entityId: cEmptyPrepay.ad.id,
      action: "activate",
      confirmedSpendModal: true,
    });
    expect(resEmptyPrepay.ok).toBe(false);
    expect(resEmptyPrepay.error?.code).toBe("POLICY_BLOCKED");
    expect(resEmptyPrepay.error?.billingUrl).toBe(
      "https://adsmanager.facebook.com/ads/manager/billing_hub/accounts/?act=empty_prepay",
    );
  });

  it("supports live Ad Account sync, Set as Default, and isolated Ad Account disconnect via API routes without touching FB/IG/WA inbox connections", async () => {
    process.env["SUPABASE_URL"] = "https://supabase.test.local";
    delete process.env["SUPABASE_SERVICE_ROLE_KEY"];
    process.env["META_MARKETING_API_TIER"] = "standard";

    const userId = "u_ad_routes";

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/auth/v1/user")) {
        return new Response(JSON.stringify({ id: userId, email: "owner@selliboo.ng" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/rest/v1/")) {
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("graph.facebook.com/v21.0/act_111")) {
        return new Response(
          JSON.stringify({
            id: "act_111",
            name: "Primary Naira Ads (Synced)",
            business: { id: "biz_99", name: "Couture Portfolio" },
            currency: "NGN",
            timezone_name: "Africa/Lagos",
            account_status: 1,
            disable_reason: 0,
            is_prepay_account: true,
            spend_cap: "5000000",
            amount_spent: "1200000",
            balance: "0",
            funding_source_details: {
              id: "fs_1",
              display_string: "PayU Naira ••4242",
              type: 20,
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({}), { status: 404 });
    }) as typeof fetch;

    // Connect Facebook Page + Instagram + WhatsApp channels & assets alongside 2 Ad Accounts
    const nowIso = new Date().toISOString();
    await upsertTenantChannels(userId, (cur) => ({
      ...cur,
      facebook: {
        connected: true,
        pageId: "page_keep_1",
        pageName: "Selliboo Couture Page",
        accessToken: "EAAG_page_token_keep",
        updatedAt: nowIso,
      },
      instagram: {
        connected: true,
        accountId: "ig_keep_1",
        handle: "selliboocouture",
        accessToken: "EAAG_ig_token_keep",
        updatedAt: nowIso,
      },
      whatsapp: {
        connected: true,
        phoneNumberId: "wa_keep_1",
        wabaId: "waba_keep_1",
        displayPhone: "+234 800 000 0001",
        accessToken: "EAAG_wa_token_keep",
        updatedAt: nowIso,
      },
    }));

    await upsertDiscoveredMetaAssets({
      userId,
      provider: "facebook_business",
      grantedScopes: ["pages_show_list", "pages_messaging", "ads_read", "ads_management"],
      declinedScopes: [],
      assets: [
        {
          id: "asset_fb_keep",
          assetId: "page_keep_1",
          assetType: "facebook_page",
          provider: "facebook_business",
          name: "Selliboo Couture Page",
          tasks: ["MANAGE", "MESSAGING", "ADVERTISE"],
          selected: true,
          state: "subscribed_healthy",
          apiVersion: "v21.0",
          rawToken: "EAAG_page_token_keep",
        },
        {
          id: "asset_ad_1",
          assetId: "act_111",
          assetType: "ad_account",
          provider: "facebook_business",
          name: "Primary Naira Ads",
          currency: "NGN",
          timezoneName: "Africa/Lagos",
          tasks: ["ADVERTISE", "ANALYZE"],
          selected: true,
          state: "subscribed_healthy",
          apiVersion: "v21.0",
          rawToken: "EAAG_ad_token_111",
        },
        {
          id: "asset_ad_2",
          assetId: "act_222",
          assetType: "ad_account",
          provider: "facebook_business",
          name: "Secondary USD Ads",
          currency: "USD",
          timezoneName: "UTC",
          tasks: ["ADVERTISE", "ANALYZE"],
          selected: false,
          state: "subscribed_healthy",
          apiVersion: "v21.0",
          rawToken: "EAAG_ad_token_222",
        },
      ],
    });
    await confirmSelectedMetaAssets({
      userId,
      selectedAssetIds: ["page_keep_1", "act_111", "act_222"],
    });
    await syncTenantAdAccounts(userId, [
      {
        adAccountId: "act_111",
        name: "Primary Naira Ads",
        currency: "NGN",
        timezoneName: "Africa/Lagos",
        accountStatus: 1,
        accessTier: "standard",
        selected: true,
      },
      {
        adAccountId: "act_222",
        name: "Secondary USD Ads",
        currency: "USD",
        timezoneName: "UTC",
        accountStatus: 1,
        accessTier: "standard",
        selected: false,
      },
    ]);

    const authHeaders = {
      Authorization: "Bearer test-jwt",
      "Content-Type": "application/json",
    };

    // 1. Sync a single ad account and verify live billing fields populated while keeping default
    const syncRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/meta/ads/accounts/sync", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ adAccountId: "act_111" }),
      }),
    );
    expect(syncRes?.status).toBe(200);
    const syncJson = (await syncRes!.json()) as {
      ok: boolean;
      adAccounts: MetaAdAccountRecord[];
    };
    const synced111 = syncJson.adAccounts.find((a) => a.adAccountId === "act_111");
    expect(synced111?.name).toBe("Primary Naira Ads (Synced)");
    expect(synced111?.fundingSourceDisplay).toBe("PayU Naira ••4242");
    expect(synced111?.spendCapNairaOrMinor).toBe(5_000_000);
    expect(synced111?.amountSpentMinor).toBe(1_200_000);
    expect(synced111?.selected).toBe(true);

    // 2. Switch default account to act_222
    const defaultRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/meta/ads/accounts/default", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ adAccountId: "act_222" }),
      }),
    );
    expect(defaultRes?.status).toBe(200);
    const defaultJson = (await defaultRes!.json()) as {
      ok: boolean;
      adAccounts: MetaAdAccountRecord[];
    };
    expect(defaultJson.adAccounts.find((a) => a.adAccountId === "act_222")?.selected).toBe(true);
    expect(defaultJson.adAccounts.find((a) => a.adAccountId === "act_111")?.selected).toBe(false);

    // 3. Disconnect act_111 and verify act_222 stays, act_111 vault token removed, and FB/IG/WA inbox channels untouched
    const discRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/meta/ads/accounts/disconnect", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ adAccountId: "act_111" }),
      }),
    );
    expect(discRes?.status).toBe(200);
    const discJson = (await discRes!.json()) as {
      ok: boolean;
      removed: boolean;
      adAccounts: MetaAdAccountRecord[];
    };
    expect(discJson.removed).toBe(true);
    expect(discJson.adAccounts.map((a) => a.adAccountId)).toEqual(["act_222"]);

    // Verify isolated vault & asset removal
    expect(await getMetaVaultToken({ userId, assetId: "act_111" })).toBeNull();
    expect(await getMetaVaultToken({ userId, assetId: "page_keep_1" })).toBe(
      "EAAG_page_token_keep",
    );
    const overviewAfter = await getTenantMetaConnectionsOverview(userId);
    expect(overviewAfter.assets.some((a) => a.assetId === "act_111")).toBe(false);
    expect(overviewAfter.assets.some((a) => a.assetId === "page_keep_1")).toBe(true);

    // Verify Inbox channels (FB, IG, WA) remain completely connected
    const channelsAfter = await getTenantChannels(userId);
    expect(channelsAfter?.facebook?.connected).toBe(true);
    expect(channelsAfter?.facebook?.pageId).toBe("page_keep_1");
    expect(channelsAfter?.instagram?.connected).toBe(true);
    expect(channelsAfter?.whatsapp?.connected).toBe(true);

    // Direct helper verification for non-existent disconnect / setDefault
    expect(await setDefaultTenantAdAccount(userId, "act_missing")).toBeNull();
    expect(await disconnectTenantAdAccount(userId, "act_missing")).toEqual({
      removed: false,
      adAccounts: (await getAdsWorkspaceForUser(userId)).adAccounts,
    });
  });
});
