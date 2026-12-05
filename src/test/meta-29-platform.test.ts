import crypto from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  computeBinaryEvidenceScore,
  evaluateAssetCapability,
  evaluateMessagingPolicyWindow,
  extractPageMentionIds,
  formatPageMentionToken,
  isNonPromotionalUtilityTemplate,
  META_29_CAPABILITIES,
  META_INSIGHTS_METRIC_CATALOG,
  parseMetaRateLimitHeaders,
  redactSensitiveDiagnosticText,
  type Meta29ApprovalEntry,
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
  encryptSensitiveMetaField,
  enqueueAndDispatchIgConversionEvent,
  getMeta29ApprovalRegistry,
  getMetaDeletionRequestByCode,
  getMetaVaultToken,
  ingestPaidLeadRecord,
  linkFacebookIdentityToUser,
  META_PLATFORM_POSTGRES_SCHEMA_SQL,
  META_POSTGRES_TABLE_NAMES,
  mutateAdCampaignEntity,
  resetMetaStoreCache,
  revealDecryptedPaidLeadContact,
  setMessagingConsentRecord,
  storeMetaVaultToken,
  updateMeta29ApprovalEntry,
  updatePartnershipGrantStatus,
  upsertDiscoveredMetaAssets,
  upsertIgConversionConfig,
  upsertMessengerUtilityTemplate,
  upsertPartnershipGrantRecord,
} from "../server/meta-platform.server";

const ENV_KEYS = [
  "META_APP_ID",
  "META_APP_SECRET",
  "META_TOKEN_ENCRYPTION_KEY",
  "META_FEATURE_HUMAN_AGENT_APPROVED",
  "META_FEATURE_PAGE_MENTIONS_APPROVED",
  "META_FEATURE_BUSINESS_PROFILE_APPROVED",
  "META_MARKETING_API_TIER",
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

describe("Selliboo Meta 29 Capabilities, Security Gates & Workflows", () => {
  it("tracks all 29 Meta capabilities across Waves 1-4 and defines all 25 Postgres tables", () => {
    expect(META_29_CAPABILITIES).toHaveLength(29);
    expect(META_29_CAPABILITIES.filter((c) => c.kind === "permission")).toHaveLength(25);
    expect(META_29_CAPABILITIES.filter((c) => c.kind === "feature")).toHaveLength(3);
    expect(META_29_CAPABILITIES.filter((c) => c.kind === "access_tier")).toHaveLength(1);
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
    expect(registry).toHaveLength(29);

    const bundle = await buildSanitizedMeta29EvidenceBundle();
    const rawJson = JSON.stringify(bundle);
    expect(rawJson).not.toContain("EAAG1234567890abcdef");
    expect(redactSensitiveDiagnosticText("Bearer abcdefghijklmnop access_token=secret123")).toBe(
      "Bearer [REDACTED_TOKEN] access_token=[REDACTED]",
    );

    const rl = parseMetaRateLimitHeaders(
      new Headers({
        "x-app-usage": JSON.stringify({ call_count: 96, total_cputime: 40, total_time: 22 }),
      }),
    );
    expect(rl.callCountPct).toBe(96);
    expect(rl.throttledUntil).toBeTruthy();

    // Verify optional Meta OAuth scope bundle helpers
    expect(resolveMetaOAuthScopes("identity")).toContain("public_profile");
    expect(resolveMetaOAuthScopes("ads")).toContain("ads_management");
    expect(resolveMetaOAuthScopes("leads")).toContain("leads_retrieval");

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
});
