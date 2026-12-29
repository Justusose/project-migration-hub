import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getMetaCurrencyMinorFactor,
  majorBudgetToMinor,
  minorBudgetToMajor,
  type MetaAdAccountRecord,
  type MetaAdAuditAction,
  type MetaAdEntity,
  type MetaAdSetEntity,
  type MetaCampaignEntity,
} from "../lib/meta-capabilities";
import {
  buildMetaAdCreativeCreatePayload,
  buildMetaAdSetCreatePayload,
  buildMetaCampaignCreatePayload,
  validateMetaAdCreationPolicy,
  validatePublicHttpsUrl,
  type CreateLiveCampaignInput,
} from "../lib/meta-ads";
import { handleApiRequest } from "../server/api.server";
import {
  clearMetaStoreForTests,
  confirmSelectedMetaAssets,
  getAdsWorkspaceForUser,
  resetMetaStoreCache,
  syncTenantAdAccounts,
  upsertDiscoveredMetaAssets,
} from "../server/meta-platform.server";

const ENV_KEYS = [
  "META_APP_ID",
  "META_APP_SECRET",
  "META_TOKEN_ENCRYPTION_KEY",
  "META_MARKETING_API_TIER",
  "SUPABASE_URL",
  "SUPABASE_SERVICE_ROLE_KEY",
] as const;

const originalEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
for (const k of ENV_KEYS) originalEnv[k] = process.env[k];
const originalFetch = globalThis.fetch;

const TEST_USER_ID = "u_live_ads_merchant";
const TEST_AUTH_HEADERS = {
  Authorization: "Bearer test-live-ads-jwt",
  "Content-Type": "application/json",
};

interface MockGraphCall {
  method: string;
  url: string;
  body: Record<string, unknown> | null;
}

function setupSupabaseAndGraphMock(
  handler: (call: MockGraphCall) => Promise<Response> | Response,
): MockGraphCall[] {
  const calls: MockGraphCall[] = [];
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;

    if (url.includes("/auth/v1/user")) {
      return new Response(JSON.stringify({ id: TEST_USER_ID, email: "ads-owner@selliboo.ng" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url.includes("supabase.test.local") || url.includes("/rest/v1/")) {
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    const method = (init?.method ?? "GET").toUpperCase();
    let parsedBody: Record<string, unknown> | null = null;
    if (typeof init?.body === "string" && init.body.trim()) {
      try {
        parsedBody = JSON.parse(init.body) as Record<string, unknown>;
      } catch {
        parsedBody = null;
      }
    }
    const call: MockGraphCall = { method, url, body: parsedBody };
    calls.push(call);
    return handler(call);
  }) as unknown as typeof fetch;

  return calls;
}

async function seedMerchantMetaAdsWorkspace(options?: {
  currency?: string;
  accountStatus?: number;
  hasPaymentMethod?: boolean;
  isPrepayAccount?: boolean;
  spendCapMinor?: number;
  amountSpentMinor?: number;
  minDailyBudgetMinor?: number;
  pageTasks?: string[];
  omitVaultToken?: boolean;
  grantedScopes?: string[];
}) {
  const currency = options?.currency ?? "NGN";
  const pageTasks = options?.pageTasks ?? ["MANAGE", "CREATE_CONTENT", "ADVERTISE"];
  const grantedScopes = options?.grantedScopes ?? [
    "pages_show_list",
    "pages_read_engagement",
    "ads_read",
    "ads_management",
  ];

  await upsertDiscoveredMetaAssets({
    userId: TEST_USER_ID,
    provider: "facebook_business",
    grantedScopes,
    declinedScopes: [],
    assets: [
      {
        id: "asset_fb_live",
        assetId: "page_live_101",
        assetType: "facebook_page",
        provider: "facebook_business",
        name: "Selliboo Luxury Page",
        tasks: pageTasks,
        selected: true,
        state: "subscribed_healthy",
        apiVersion: "v21.0",
        rawToken: "EAAG_page_live_token",
      },
      {
        id: "asset_ig_live",
        assetId: "ig_live_202",
        assetType: "instagram_account",
        provider: "facebook_business",
        name: "Selliboo Luxury IG",
        handle: "sellibooluxury",
        linkedPageId: "page_live_101",
        tasks: ["MANAGE", "CREATE_CONTENT"],
        selected: true,
        state: "subscribed_healthy",
        apiVersion: "v21.0",
        rawToken: "EAAG_ig_live_token",
      },
      {
        id: "asset_ad_live",
        assetId: "act_555001",
        assetType: "ad_account",
        provider: "facebook_business",
        name: "Selliboo Primary Ad Account",
        currency,
        timezoneName: currency === "JPY" ? "Asia/Tokyo" : "Africa/Lagos",
        tasks: ["ADVERTISE", "ANALYZE"],
        selected: true,
        state: "subscribed_healthy",
        apiVersion: "v21.0",
        rawToken: options?.omitVaultToken ? undefined : "EAAG_live_ads_vault_token",
      },
    ],
  });

  await confirmSelectedMetaAssets({
    userId: TEST_USER_ID,
    selectedAssetIds: ["page_live_101", "ig_live_202", "act_555001"],
  });

  await syncTenantAdAccounts(TEST_USER_ID, [
    {
      adAccountId: "act_555001",
      name: "Selliboo Primary Ad Account",
      currency,
      timezoneName: currency === "JPY" ? "Asia/Tokyo" : "Africa/Lagos",
      accountStatus: options?.accountStatus ?? 1,
      isPrepayAccount: options?.isPrepayAccount ?? true,
      hasPaymentMethod: options?.hasPaymentMethod ?? true,
      fundingSourceDisplay: options?.hasPaymentMethod === false ? undefined : "PayU Naira ••8899",
      spendCapNairaOrMinor: options?.spendCapMinor ?? (currency === "JPY" ? 500_000 : 10_000_000),
      amountSpentMinor: options?.amountSpentMinor ?? (currency === "JPY" ? 10_000 : 1_000_000),
      minDailyBudgetMinor:
        options?.minDailyBudgetMinor ??
        (currency === "JPY" ? 200 : currency === "USD" ? 500 : 160_000),
      accessTier: "standard",
      selected: true,
    },
  ]);
}

function buildValidCampaignPayload(
  overrides?: Partial<CreateLiveCampaignInput>,
): CreateLiveCampaignInput {
  return {
    idempotencyKey: "idem_live_hierarchy_001",
    adAccountId: "act_555001",
    pageId: "page_live_101",
    instagramActorId: "ig_live_202",
    campaignName: "Harmattan Capsule Launch",
    buyingType: "AUCTION",
    budgetStrategy: "adset",
    budgetType: "daily",
    bidStrategy: "LOWEST_COST_WITHOUT_CAP",
    objective: "OUTCOME_SALES",
    specialAdCategories: [],
    dailyBudgetMajor: 5000,
    adSetName: "Lagos & Abuja Shoppers 21-45",
    optimizationGoal: "LINK_CLICKS",
    billingEvent: "IMPRESSIONS",
    targeting: {
      countries: ["NG", "GH"],
      ageMin: 21,
      ageMax: 45,
      genders: [2],
      advantagePlusPlacements: false,
      publisherPlatforms: ["facebook", "instagram"],
    },
    adName: "Silk Boubou Showcase",
    headline: "New Silk Boubou Drop",
    primaryText: "Order now with same-day dispatch in Lagos via Paystack.",
    destinationUrl: "https://selliboo.com.ng/shop/silk-boubou",
    mediaUrl: "https://cdn.selliboo.com.ng/images/boubou-hero.jpg",
    callToActionType: "SHOP_NOW",
    ...overrides,
  };
}

beforeEach(async () => {
  process.env["SUPABASE_URL"] = "https://supabase.test.local";
  delete process.env["SUPABASE_SERVICE_ROLE_KEY"];
  process.env["META_TOKEN_ENCRYPTION_KEY"] = "live-ads-test-encryption-key-2026";
  process.env["META_MARKETING_API_TIER"] = "standard";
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

describe("Live Meta Marketing API Ads Manager", () => {
  it("creates complete 4-layer PAUSED hierarchy on Meta (Campaign -> Ad Set -> Image & Creative -> Ad) and enforces idempotency", async () => {
    await seedMerchantMetaAdsWorkspace({ currency: "NGN" });

    const calls = setupSupabaseAndGraphMock(({ method, url }) => {
      if (method === "POST" && url.endsWith("/act_555001/campaigns")) {
        return new Response(JSON.stringify({ id: "meta_cmp_9001" }), { status: 200 });
      }
      if (method === "POST" && url.endsWith("/act_555001/adsets")) {
        return new Response(JSON.stringify({ id: "meta_set_9002" }), { status: 200 });
      }
      if (method === "POST" && url.endsWith("/act_555001/adimages")) {
        return new Response(
          JSON.stringify({ images: { "boubou-hero.jpg": { hash: "img_hash_777" } } }),
          { status: 200 },
        );
      }
      if (method === "POST" && url.endsWith("/act_555001/adcreatives")) {
        return new Response(JSON.stringify({ id: "meta_cre_9003" }), { status: 200 });
      }
      if (method === "POST" && url.endsWith("/act_555001/ads")) {
        return new Response(JSON.stringify({ id: "meta_ad_9004" }), { status: 200 });
      }
      if (method === "GET" && url.includes("/meta_cmp_9001?")) {
        return new Response(
          JSON.stringify({ id: "meta_cmp_9001", status: "PAUSED", effective_status: "PAUSED" }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ error: { message: `Unexpected ${method} ${url}` } }), {
        status: 404,
      });
    });

    const createRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/meta/ads/campaigns", {
        method: "POST",
        headers: TEST_AUTH_HEADERS,
        body: JSON.stringify(buildValidCampaignPayload()),
      }),
    );

    expect(createRes?.status).toBe(201);
    const created = (await createRes!.json()) as {
      ok: boolean;
      campaign: MetaCampaignEntity;
      adSet: MetaAdSetEntity;
      ad: MetaAdEntity;
    };

    expect(created.ok).toBe(true);
    expect(created.campaign.status).toBe("PAUSED");
    expect(created.campaign.effectiveStatus).toBe("PAUSED");
    expect(created.campaign.creationStage).toBe("complete");
    expect(created.campaign.metaCampaignId).toBe("meta_cmp_9001");
    expect(created.campaign.dailyBudgetMinor).toBe(500_000);
    expect(created.adSet.metaAdSetId).toBe("meta_set_9002");
    expect(created.adSet.status).toBe("PAUSED");
    expect(created.ad.metaCreativeId).toBe("meta_cre_9003");
    expect(created.ad.metaImageHash).toBe("img_hash_777");
    expect(created.ad.metaAdId).toBe("meta_ad_9004");
    expect(created.ad.status).toBe("PAUSED");

    // Verify exact Meta Graph payloads sent across all 4 layers
    const cmpCall = calls.find((c) => c.url.endsWith("/act_555001/campaigns"));
    expect(cmpCall?.body?.["status"]).toBe("PAUSED");
    expect(cmpCall?.body?.["objective"]).toBe("OUTCOME_SALES");
    expect(cmpCall?.body?.["is_adset_budget_sharing_enabled"]).toBe(false);

    const setCall = calls.find((c) => c.url.endsWith("/act_555001/adsets"));
    expect(setCall?.body?.["campaign_id"]).toBe("meta_cmp_9001");
    expect(setCall?.body?.["status"]).toBe("PAUSED");
    expect(setCall?.body?.["daily_budget"]).toBe("500000");
    const setTargeting = setCall?.body?.["targeting"] as Record<string, unknown>;
    expect(setTargeting?.["age_min"]).toBe(21);
    expect(setTargeting?.["age_max"]).toBe(45);
    expect(setTargeting?.["age_range"]).toBeUndefined();
    expect(setTargeting?.["targeting_automation"]).toEqual({ advantage_audience: 0 });
    expect(setTargeting?.["publisher_platforms"]).toEqual(["facebook", "instagram"]);

    const advantagePayload = buildMetaAdSetCreatePayload({
      name: "Advantage+ Test",
      metaCampaignId: "meta_cmp_9001",
      dailyBudgetMinor: 500000,
      optimizationGoal: "LINK_CLICKS",
      billingEvent: "IMPRESSIONS",
      targeting: {
        countries: ["NG"],
        ageMin: 21,
        ageMax: 45,
        genders: [],
        advantagePlusPlacements: true,
      },
    });
    const advantageTargeting = advantagePayload["targeting"] as Record<string, unknown>;
    expect(advantageTargeting?.["age_min"]).toBe(21);
    expect(advantageTargeting?.["age_max"]).toBe(65);
    expect(advantageTargeting?.["age_range"]).toEqual([21, 45]);
    expect(advantageTargeting?.["targeting_automation"]).toEqual({ advantage_audience: 1 });

    const creCall = calls.find((c) => c.url.endsWith("/act_555001/adcreatives"));
    const storySpec = creCall?.body?.["object_story_spec"] as Record<string, unknown>;
    expect(storySpec?.["page_id"]).toBe("page_live_101");
    expect(storySpec?.["instagram_user_id"]).toBe("ig_live_202");

    const adCall = calls.find((c) => c.url.endsWith("/act_555001/ads"));
    expect(adCall?.body?.["adset_id"]).toBe("meta_set_9002");
    expect(adCall?.body?.["status"]).toBe("PAUSED");
    expect((adCall?.body?.["creative"] as { creative_id?: string })?.creative_id).toBe(
      "meta_cre_9003",
    );

    // Retry with same idempotencyKey must deduplicate without calling Meta Graph POST again
    const countBeforeRetry = calls.length;
    const retryRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/meta/ads/campaigns", {
        method: "POST",
        headers: TEST_AUTH_HEADERS,
        body: JSON.stringify(buildValidCampaignPayload()),
      }),
    );
    expect(retryRes?.status).toBe(200);
    const retryJson = (await retryRes!.json()) as {
      ok: boolean;
      deduplicated?: boolean;
      campaign: MetaCampaignEntity;
    };
    expect(retryJson.deduplicated).toBe(true);
    expect(retryJson.campaign.id).toBe(created.campaign.id);
    expect(calls.length).toBe(countBeforeRetry);
  });

  it("fails closed with zero local records when Meta rejects Campaign creation or permissions/tokens are invalid", async () => {
    // Case 1: Meta rejects Campaign creation -> 0 local campaigns saved
    await seedMerchantMetaAdsWorkspace({ currency: "NGN" });
    setupSupabaseAndGraphMock(({ method, url }) => {
      if (method === "POST" && url.endsWith("/act_555001/campaigns")) {
        return new Response(
          JSON.stringify({
            error: {
              message: "Invalid OAuth 2.0 Access Token",
              error_user_msg: "Ad account permissions revoked on Meta.",
              code: 190,
              fbtrace_id: "FbTrace123",
            },
          }),
          { status: 400 },
        );
      }
      return new Response(JSON.stringify({}), { status: 404 });
    });

    const rejectedRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/meta/ads/campaigns", {
        method: "POST",
        headers: TEST_AUTH_HEADERS,
        body: JSON.stringify(buildValidCampaignPayload({ idempotencyKey: "idem_fail_cmp_1" })),
      }),
    );
    expect(rejectedRes?.status).toBe(422);
    const wsAfterReject = await getAdsWorkspaceForUser(TEST_USER_ID);
    expect(wsAfterReject.campaigns).toHaveLength(0);
    expect(wsAfterReject.adSets).toHaveLength(0);
    expect(wsAfterReject.ads).toHaveLength(0);

    // Case 2: Page lacks ADVERTISE/MANAGE task -> blocked at server spend authorization (403)
    await clearMetaStoreForTests();
    await seedMerchantMetaAdsWorkspace({ pageTasks: ["MODERATE"] });
    const graphCallsNoAdvertise = setupSupabaseAndGraphMock(
      () => new Response("{}", { status: 500 }),
    );
    const noAdvertiseRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/meta/ads/campaigns", {
        method: "POST",
        headers: TEST_AUTH_HEADERS,
        body: JSON.stringify(buildValidCampaignPayload({ idempotencyKey: "idem_no_adv_1" })),
      }),
    );
    expect(noAdvertiseRes?.status).toBe(403);
    expect(graphCallsNoAdvertise).toHaveLength(0);

    // Case 3: Missing vault OAuth token -> blocked (401)
    await clearMetaStoreForTests();
    await seedMerchantMetaAdsWorkspace({ omitVaultToken: true });
    const noTokenRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/meta/ads/campaigns", {
        method: "POST",
        headers: TEST_AUTH_HEADERS,
        body: JSON.stringify(buildValidCampaignPayload({ idempotencyKey: "idem_no_tok_1" })),
      }),
    );
    expect(noTokenRes?.status).toBe(401);
  });

  it("handles partial failure safely with Resume Setup (skipping already-created Campaign) and Rollback on Meta", async () => {
    await seedMerchantMetaAdsWorkspace({ currency: "NGN" });

    let failAdSetOnce = true;
    const calls = setupSupabaseAndGraphMock(({ method, url, body }) => {
      if (method === "POST" && url.endsWith("/act_555001/campaigns")) {
        return new Response(JSON.stringify({ id: "meta_cmp_partial_1" }), { status: 200 });
      }
      if (method === "POST" && url.endsWith("/act_555001/adsets")) {
        if (failAdSetOnce) {
          failAdSetOnce = false;
          return new Response(
            JSON.stringify({ error: { message: "Temporary timeout creating ad set" } }),
            { status: 502 },
          );
        }
        return new Response(JSON.stringify({ id: "meta_set_resumed_2" }), { status: 200 });
      }
      if (method === "POST" && url.endsWith("/act_555001/adimages")) {
        return new Response(
          JSON.stringify({ images: { "boubou-hero.jpg": { hash: "img_hash_resumed" } } }),
          { status: 200 },
        );
      }
      if (method === "POST" && url.endsWith("/act_555001/adcreatives")) {
        return new Response(JSON.stringify({ id: "meta_cre_resumed_3" }), { status: 200 });
      }
      if (method === "POST" && url.endsWith("/act_555001/ads")) {
        return new Response(JSON.stringify({ id: "meta_ad_resumed_4" }), { status: 200 });
      }
      if (
        method === "POST" &&
        url.endsWith("/meta_cmp_partial_1") &&
        body?.["status"] === "ARCHIVED"
      ) {
        return new Response(JSON.stringify({ success: true }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 404 });
    });

    // Step A: Creation succeeds on Campaign then fails on Ad Set
    const partialRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/meta/ads/campaigns", {
        method: "POST",
        headers: TEST_AUTH_HEADERS,
        body: JSON.stringify(buildValidCampaignPayload({ idempotencyKey: "idem_partial_resume" })),
      }),
    );
    expect(partialRes?.status).toBe(502);
    const partialJson = (await partialRes!.json()) as {
      partialFailure: boolean;
      failedStage: string;
      campaign: MetaCampaignEntity;
    };
    expect(partialJson.partialFailure).toBe(true);
    expect(partialJson.failedStage).toBe("adset");
    expect(partialJson.campaign.metaCampaignId).toBe("meta_cmp_partial_1");

    // Step B: Activating a partial_failure campaign must be blocked (409)
    const blockedActivate = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/meta/ads/mutate", {
        method: "POST",
        headers: TEST_AUTH_HEADERS,
        body: JSON.stringify({
          entityType: "campaign",
          entityId: partialJson.campaign.id,
          action: "activate",
          confirmedSpendModal: true,
        }),
      }),
    );
    expect(blockedActivate?.status).toBe(409);

    // Step C: Resume Setup completes Ad Set + Creative + Ad WITHOUT creating a duplicate Campaign
    const campaignPostsBeforeResume = calls.filter((c) =>
      c.url.endsWith("/act_555001/campaigns"),
    ).length;
    const resumeRes = await handleApiRequest(
      new Request(
        `https://selliboo.com.ng/api/meta/ads/campaigns/${encodeURIComponent(partialJson.campaign.id)}/resume`,
        {
          method: "POST",
          headers: TEST_AUTH_HEADERS,
        },
      ),
    );
    expect(resumeRes?.status).toBe(200);
    const resumed = (await resumeRes!.json()) as {
      ok: boolean;
      campaign: MetaCampaignEntity;
      adSet: MetaAdSetEntity;
      ad: MetaAdEntity;
    };
    expect(resumed.ok).toBe(true);
    expect(resumed.campaign.creationStage).toBe("complete");
    expect(resumed.adSet.metaAdSetId).toBe("meta_set_resumed_2");
    expect(resumed.ad.metaCreativeId).toBe("meta_cre_resumed_3");
    expect(resumed.ad.metaAdId).toBe("meta_ad_resumed_4");
    expect(calls.filter((c) => c.url.endsWith("/act_555001/campaigns")).length).toBe(
      campaignPostsBeforeResume,
    );

    // Step D: Rollback scenario - create another draft failing at /ads, then verify rollback refuses delete if archive fails, and deletes cleanly once archive succeeds
    let allowArchive = false;
    setupSupabaseAndGraphMock(({ method, url, body }) => {
      if (method === "POST" && url.endsWith("/act_555001/campaigns")) {
        return new Response(JSON.stringify({ id: "meta_cmp_rb_1" }), { status: 200 });
      }
      if (method === "POST" && url.endsWith("/act_555001/adsets")) {
        return new Response(JSON.stringify({ id: "meta_set_rb_2" }), { status: 200 });
      }
      if (method === "POST" && url.endsWith("/act_555001/adimages")) {
        return new Response(
          JSON.stringify({ images: { "boubou-hero.jpg": { hash: "img_hash_rb" } } }),
          { status: 200 },
        );
      }
      if (method === "POST" && url.endsWith("/act_555001/adcreatives")) {
        return new Response(JSON.stringify({ id: "meta_cre_rb_3" }), { status: 200 });
      }
      if (method === "POST" && url.endsWith("/act_555001/ads")) {
        return new Response(JSON.stringify({ error: { message: "Ad policy creative mismatch" } }), {
          status: 400,
        });
      }
      if (
        method === "POST" &&
        (url.endsWith("/meta_set_rb_2") || url.endsWith("/meta_cmp_rb_1")) &&
        body?.["status"] === "ARCHIVED"
      ) {
        if (!allowArchive) {
          return new Response(JSON.stringify({ error: { message: "Meta unreachable" } }), {
            status: 503,
          });
        }
        return new Response(JSON.stringify({ success: true }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 404 });
    });

    const rbPartialRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/meta/ads/campaigns", {
        method: "POST",
        headers: TEST_AUTH_HEADERS,
        body: JSON.stringify(buildValidCampaignPayload({ idempotencyKey: "idem_rb_test_1" })),
      }),
    );
    expect(rbPartialRes?.status).toBe(502);
    const rbDraft = (await rbPartialRes!.json()) as {
      failedStage: string;
      campaign: MetaCampaignEntity;
    };
    expect(rbDraft.failedStage).toBe("ad");

    // Archive fails -> must NOT delete local record
    const failedRollback = await handleApiRequest(
      new Request(
        `https://selliboo.com.ng/api/meta/ads/campaigns/${encodeURIComponent(rbDraft.campaign.id)}/rollback`,
        { method: "POST", headers: TEST_AUTH_HEADERS },
      ),
    );
    expect(failedRollback?.status).toBe(502);
    const wsStillHasDraft = await getAdsWorkspaceForUser(TEST_USER_ID);
    expect(wsStillHasDraft.campaigns.some((c) => c.id === rbDraft.campaign.id)).toBe(true);

    // Archive succeeds -> archives meta_set_rb_2 & meta_cmp_rb_1 and deletes local draft
    allowArchive = true;
    const okRollback = await handleApiRequest(
      new Request(
        `https://selliboo.com.ng/api/meta/ads/campaigns/${encodeURIComponent(rbDraft.campaign.id)}/rollback`,
        { method: "POST", headers: TEST_AUTH_HEADERS },
      ),
    );
    expect(okRollback?.status).toBe(200);
    const rbDone = (await okRollback!.json()) as { ok: boolean; archivedRemoteIds: string[] };
    expect(rbDone.archivedRemoteIds).toEqual(["meta_set_rb_2", "meta_cmp_rb_1"]);
    const wsAfterRollback = await getAdsWorkspaceForUser(TEST_USER_ID);
    expect(wsAfterRollback.campaigns.some((c) => c.id === rbDraft.campaign.id)).toBe(false);
  });

  it("enforces remote POST + mandatory GET readback verification on activate, pause, and budget mutations", async () => {
    await seedMerchantMetaAdsWorkspace({ currency: "NGN" });

    let remoteCampaignStatus = "PAUSED";
    let remoteCampaignBudget = "500000";
    let remoteAdSetStatus = "PAUSED";
    let remoteAdStatus = "PAUSED";
    let simulatePauseMismatch = false;
    let simulateRemoteReject = false;

    setupSupabaseAndGraphMock(({ method, url, body }) => {
      if (method === "POST" && url.endsWith("/act_555001/campaigns")) {
        return new Response(JSON.stringify({ id: "meta_cmp_mut_1" }), { status: 200 });
      }
      if (method === "POST" && url.endsWith("/act_555001/adsets")) {
        return new Response(JSON.stringify({ id: "meta_set_mut_2" }), { status: 200 });
      }
      if (method === "POST" && url.endsWith("/act_555001/adimages")) {
        return new Response(
          JSON.stringify({ images: { "boubou-hero.jpg": { hash: "img_hash_mut" } } }),
          { status: 200 },
        );
      }
      if (method === "POST" && url.endsWith("/act_555001/adcreatives")) {
        return new Response(JSON.stringify({ id: "meta_cre_mut_3" }), { status: 200 });
      }
      if (method === "POST" && url.endsWith("/act_555001/ads")) {
        return new Response(JSON.stringify({ id: "meta_ad_mut_4" }), { status: 200 });
      }
      if (method === "GET" && url.includes("/meta_cmp_mut_1?")) {
        return new Response(
          JSON.stringify({
            id: "meta_cmp_mut_1",
            status: remoteCampaignStatus,
            effective_status: remoteCampaignStatus,
            daily_budget: remoteCampaignBudget,
          }),
          { status: 200 },
        );
      }
      if (method === "POST" && url.endsWith("/meta_cmp_mut_1")) {
        if (simulateRemoteReject) {
          return new Response(
            JSON.stringify({ error: { message: "Ad account disabled by Meta" } }),
            { status: 400 },
          );
        }
        if (typeof body?.["status"] === "string") {
          if (!(simulatePauseMismatch && body["status"] === "PAUSED")) {
            remoteCampaignStatus = body["status"];
          }
        }
        if (typeof body?.["daily_budget"] === "string") {
          remoteCampaignBudget = body["daily_budget"];
        }
        return new Response(JSON.stringify({ success: true }), { status: 200 });
      }
      if (method === "POST" && url.endsWith("/meta_set_mut_2")) {
        if (typeof body?.["status"] === "string") remoteAdSetStatus = body["status"];
        return new Response(JSON.stringify({ success: true }), { status: 200 });
      }
      if (method === "GET" && url.includes("/meta_set_mut_2?")) {
        return new Response(
          JSON.stringify({
            id: "meta_set_mut_2",
            status: remoteAdSetStatus,
            effective_status: remoteAdSetStatus,
            daily_budget: "500000",
          }),
          { status: 200 },
        );
      }
      if (method === "POST" && url.endsWith("/meta_ad_mut_4")) {
        if (typeof body?.["status"] === "string") remoteAdStatus = body["status"];
        return new Response(JSON.stringify({ success: true }), { status: 200 });
      }
      if (method === "GET" && url.includes("/meta_ad_mut_4?")) {
        return new Response(
          JSON.stringify({
            id: "meta_ad_mut_4",
            status: remoteAdStatus,
            effective_status: remoteAdStatus === "ACTIVE" ? "PENDING_REVIEW" : "PAUSED",
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({}), { status: 404 });
    });

    const createRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/meta/ads/campaigns", {
        method: "POST",
        headers: TEST_AUTH_HEADERS,
        body: JSON.stringify(buildValidCampaignPayload({ idempotencyKey: "idem_mut_1" })),
      }),
    );
    const { campaign, adSet, ad } = (await createRes!.json()) as {
      campaign: MetaCampaignEntity;
      adSet: MetaAdSetEntity;
      ad: MetaAdEntity;
    };

    // Unconfirmed activation blocked by spend authorization (400)
    const unconfirmedAct = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/meta/ads/mutate", {
        method: "POST",
        headers: TEST_AUTH_HEADERS,
        body: JSON.stringify({
          entityType: "campaign",
          entityId: campaign.id,
          action: "activate",
          confirmedSpendModal: false,
        }),
      }),
    );
    expect(unconfirmedAct?.status).toBe(400);

    // Development tier blocks activation (403)
    process.env["META_MARKETING_API_TIER"] = "development";
    const devBlocked = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/meta/ads/mutate", {
        method: "POST",
        headers: TEST_AUTH_HEADERS,
        body: JSON.stringify({
          entityType: "campaign",
          entityId: campaign.id,
          action: "activate",
          confirmedSpendModal: true,
        }),
      }),
    );
    expect(devBlocked?.status).toBe(403);
    process.env["META_MARKETING_API_TIER"] = "standard";

    // Confirmed campaign activation succeeds after remote POST + GET verification
    const actRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/meta/ads/mutate", {
        method: "POST",
        headers: TEST_AUTH_HEADERS,
        body: JSON.stringify({
          entityType: "campaign",
          entityId: campaign.id,
          action: "activate",
          confirmedSpendModal: true,
        }),
      }),
    );
    expect(actRes?.status).toBe(200);
    expect(((await actRes!.json()) as { entity: MetaCampaignEntity }).entity.status).toBe("ACTIVE");

    // If Meta pause readback still reports ACTIVE, refuse to mark local campaign PAUSED (safety halt)
    simulatePauseMismatch = true;
    const mismatchPause = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/meta/ads/mutate", {
        method: "POST",
        headers: TEST_AUTH_HEADERS,
        body: JSON.stringify({
          entityType: "campaign",
          entityId: campaign.id,
          action: "pause",
          confirmedSpendModal: false,
        }),
      }),
    );
    expect(mismatchPause?.status).toBe(502);
    expect(
      (await getAdsWorkspaceForUser(TEST_USER_ID)).campaigns.find((c) => c.id === campaign.id)
        ?.status,
    ).toBe("ACTIVE");

    // Verified pause succeeds and updates local state
    simulatePauseMismatch = false;
    const pauseRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/meta/ads/mutate", {
        method: "POST",
        headers: TEST_AUTH_HEADERS,
        body: JSON.stringify({
          entityType: "campaign",
          entityId: campaign.id,
          action: "pause",
          confirmedSpendModal: false,
        }),
      }),
    );
    expect(pauseRes?.status).toBe(200);
    expect(((await pauseRes!.json()) as { entity: MetaCampaignEntity }).entity.status).toBe(
      "PAUSED",
    );

    // Remote rejection leaves local budget unchanged
    simulateRemoteReject = true;
    const rejectedBudget = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/meta/ads/mutate", {
        method: "POST",
        headers: TEST_AUTH_HEADERS,
        body: JSON.stringify({
          entityType: "campaign",
          entityId: campaign.id,
          action: "update_budget",
          dailyBudgetMajor: 9000,
          expectedCurrency: "NGN",
          confirmedSpendModal: true,
        }),
      }),
    );
    expect(rejectedBudget?.status).toBe(422);
    expect(
      (await getAdsWorkspaceForUser(TEST_USER_ID)).campaigns.find((c) => c.id === campaign.id)
        ?.dailyBudgetMinor,
    ).toBe(500_000);

    // Valid budget update + Ad Set & Ad activation verify readback effectiveStatus and audit logs
    simulateRemoteReject = false;
    const okBudget = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/meta/ads/mutate", {
        method: "POST",
        headers: TEST_AUTH_HEADERS,
        body: JSON.stringify({
          entityType: "campaign",
          entityId: campaign.id,
          action: "update_budget",
          dailyBudgetMajor: 8500,
          expectedCurrency: "NGN",
          confirmedSpendModal: true,
        }),
      }),
    );
    expect(okBudget?.status).toBe(200);
    expect(
      ((await okBudget!.json()) as { entity: MetaCampaignEntity }).entity.dailyBudgetMinor,
    ).toBe(850_000);

    const adSetAct = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/meta/ads/mutate", {
        method: "POST",
        headers: TEST_AUTH_HEADERS,
        body: JSON.stringify({
          entityType: "adset",
          entityId: adSet.id,
          action: "activate",
          confirmedSpendModal: true,
        }),
      }),
    );
    expect(adSetAct?.status).toBe(200);

    const adAct = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/meta/ads/mutate", {
        method: "POST",
        headers: TEST_AUTH_HEADERS,
        body: JSON.stringify({
          entityType: "ad",
          entityId: ad.id,
          action: "activate",
          confirmedSpendModal: true,
        }),
      }),
    );
    expect(adAct?.status).toBe(200);
    expect(((await adAct!.json()) as { entity: MetaAdEntity }).entity.effectiveStatus).toBe(
      "PENDING_REVIEW",
    );

    const wsAudits = (await getAdsWorkspaceForUser(TEST_USER_ID)).audits;
    expect(wsAudits.some((a) => a.entityType === "adset" && a.action === "activate")).toBe(true);
    expect(wsAudits.some((a) => a.entityType === "ad" && a.action === "activate")).toBe(true);
  });

  it("validates Ad Account zero-decimal currency (JPY), blocks billing-incomplete accounts, and rejects SSRF / policy violations", async () => {
    expect(getMetaCurrencyMinorFactor("JPY")).toBe(1);
    expect(getMetaCurrencyMinorFactor("XOF")).toBe(1);
    expect(getMetaCurrencyMinorFactor("NGN")).toBe(100);
    expect(majorBudgetToMinor(1500, "JPY")).toBe(1500);
    expect(minorBudgetToMajor(1500, "JPY")).toBe(1500);
    expect(majorBudgetToMinor(50, "USD")).toBe(5000);

    // SSRF & protocol URL checks
    expect(validatePublicHttpsUrl("http://localhost:3000/shop").valid).toBe(false);
    expect(validatePublicHttpsUrl("https://169.254.169.254/latest/meta-data").valid).toBe(false);
    expect(validatePublicHttpsUrl("https://127.0.0.1/payload").valid).toBe(false);
    expect(validatePublicHttpsUrl("https://selliboo.com.ng/shop").valid).toBe(true);

    // Policy check for Special Ad Category gender restriction & underage targeting
    const jpyAccount: MetaAdAccountRecord = {
      id: "adacc_jpy",
      userId: TEST_USER_ID,
      adAccountId: "act_555001",
      name: "Tokyo Boutique JPY",
      currency: "JPY",
      timezoneName: "Asia/Tokyo",
      accountStatus: 1,
      hasPaymentMethod: true,
      minDailyBudgetMinor: 200,
      accessTier: "standard",
      selected: true,
      updatedAt: new Date().toISOString(),
    };

    const housingViolation = validateMetaAdCreationPolicy({
      adAccount: jpyAccount,
      input: {
        ...buildValidCampaignPayload({
          specialAdCategories: ["HOUSING"],
          dailyBudgetMajor: 1500,
          targeting: {
            countries: ["JP"],
            ageMin: 21,
            ageMax: 45,
            genders: [2],
            advantagePlusPlacements: true,
          },
        }),
      },
    });
    expect(housingViolation.valid).toBe(false);

    // Live JPY creation sends minor factor 1 ("1500") to Meta Graph API
    await seedMerchantMetaAdsWorkspace({ currency: "JPY", minDailyBudgetMinor: 200 });
    const calls = setupSupabaseAndGraphMock(({ method, url }) => {
      if (method === "POST" && url.endsWith("/act_555001/campaigns")) {
        return new Response(JSON.stringify({ id: "meta_cmp_jpy_1" }), { status: 200 });
      }
      if (method === "POST" && url.endsWith("/act_555001/adsets")) {
        return new Response(JSON.stringify({ id: "meta_set_jpy_2" }), { status: 200 });
      }
      if (method === "POST" && url.endsWith("/act_555001/adcreatives")) {
        return new Response(JSON.stringify({ id: "meta_cre_jpy_3" }), { status: 200 });
      }
      if (method === "POST" && url.endsWith("/act_555001/ads")) {
        return new Response(JSON.stringify({ id: "meta_ad_jpy_4" }), { status: 200 });
      }
      if (method === "GET" && url.includes("/meta_cmp_jpy_1?")) {
        return new Response(
          JSON.stringify({ id: "meta_cmp_jpy_1", status: "PAUSED", effective_status: "PAUSED" }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({}), { status: 404 });
    });

    // Reject SSRF destination URL at HTTP boundary
    const ssrfBlocked = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/meta/ads/campaigns", {
        method: "POST",
        headers: TEST_AUTH_HEADERS,
        body: JSON.stringify(
          buildValidCampaignPayload({
            idempotencyKey: "idem_ssrf_block",
            destinationUrl: "https://169.254.169.254/metadata",
            mediaUrl: undefined,
            dailyBudgetMajor: 1500,
          }),
        ),
      }),
    );
    expect(ssrfBlocked?.status).toBe(400);

    // Accept valid JPY campaign and verify daily_budget === "1500"
    const jpyCreate = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/meta/ads/campaigns", {
        method: "POST",
        headers: TEST_AUTH_HEADERS,
        body: JSON.stringify(
          buildValidCampaignPayload({
            idempotencyKey: "idem_jpy_valid",
            mediaUrl: undefined,
            dailyBudgetMajor: 1500,
            targeting: {
              countries: ["JP"],
              ageMin: 20,
              ageMax: 50,
              genders: [],
              advantagePlusPlacements: true,
            },
          }),
        ),
      }),
    );
    expect(jpyCreate?.status).toBe(201);
    const jpySetCall = calls.find((c) => c.url.endsWith("/act_555001/adsets"));
    expect(jpySetCall?.body?.["daily_budget"]).toBe("1500");

    // Reject below minDailyBudgetMinor on update_budget
    const jpyJson = (await jpyCreate!.json()) as { campaign: MetaCampaignEntity };
    const lowBudgetRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/meta/ads/mutate", {
        method: "POST",
        headers: TEST_AUTH_HEADERS,
        body: JSON.stringify({
          entityType: "campaign",
          entityId: jpyJson.campaign.id,
          action: "update_budget",
          dailyBudgetMajor: 50,
          expectedCurrency: "JPY",
          confirmedSpendModal: true,
        }),
      }),
    );
    expect(lowBudgetRes?.status).toBe(400);

    // Reject billing-incomplete Ad Account activation (402)
    await syncTenantAdAccounts(TEST_USER_ID, [
      {
        adAccountId: "act_555001",
        name: "Tokyo Boutique JPY",
        currency: "JPY",
        timezoneName: "Asia/Tokyo",
        accountStatus: 1,
        isPrepayAccount: false,
        hasPaymentMethod: false,
        minDailyBudgetMinor: 200,
        accessTier: "standard",
        selected: true,
      },
    ]);
    const billingBlocked = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/meta/ads/mutate", {
        method: "POST",
        headers: TEST_AUTH_HEADERS,
        body: JSON.stringify({
          entityType: "campaign",
          entityId: jpyJson.campaign.id,
          action: "activate",
          confirmedSpendModal: true,
        }),
      }),
    );
    expect(billingBlocked?.status).toBe(402);
  });

  it("synchronizes remote Meta effective_status, budgets, insights spend, and issuesInfo via POST /api/meta/ads/sync", async () => {
    await seedMerchantMetaAdsWorkspace({ currency: "USD" });

    setupSupabaseAndGraphMock(({ method, url }) => {
      if (method === "POST" && url.endsWith("/act_555001/campaigns")) {
        return new Response(JSON.stringify({ id: "meta_cmp_sync_1" }), { status: 200 });
      }
      if (method === "POST" && url.endsWith("/act_555001/adsets")) {
        return new Response(JSON.stringify({ id: "meta_set_sync_2" }), { status: 200 });
      }
      if (method === "POST" && url.endsWith("/act_555001/adcreatives")) {
        return new Response(JSON.stringify({ id: "meta_cre_sync_3" }), { status: 200 });
      }
      if (method === "POST" && url.endsWith("/act_555001/ads")) {
        return new Response(JSON.stringify({ id: "meta_ad_sync_4" }), { status: 200 });
      }
      if (method === "GET" && url.includes("/meta_cmp_sync_1?")) {
        return new Response(
          JSON.stringify({ id: "meta_cmp_sync_1", status: "PAUSED", effective_status: "PAUSED" }),
          { status: 200 },
        );
      }
      if (method === "GET" && url.includes("/act_555001?")) {
        return new Response(
          JSON.stringify({
            id: "act_555001",
            name: "Selliboo USD Ad Account",
            currency: "USD",
            timezone_name: "UTC",
            account_status: 1,
            is_prepay_account: false,
            min_daily_budget: "500",
            amount_spent: "4250",
            balance: "1200",
            funding_source_details: { id: "fs_usd", display_string: "Visa ••4242", type: 1 },
          }),
          { status: 200 },
        );
      }
      if (method === "GET" && url.includes("/act_555001/campaigns?")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "meta_cmp_sync_1",
                status: "ACTIVE",
                effective_status: "WITH_ISSUES",
                configured_status: "ACTIVE",
                daily_budget: "3500",
                issues_info: [
                  {
                    error_code: 1815857,
                    error_message: "Destination link temporarily slow.",
                    error_summary: "Destination latency",
                  },
                ],
                insights: {
                  data: [{ spend: "42.50", impressions: "18400", clicks: "612" }],
                },
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (method === "GET" && url.includes("/act_555001/adsets?")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "meta_set_sync_2",
                status: "ACTIVE",
                effective_status: "ACTIVE",
                daily_budget: "3500",
                issues_info: [],
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (method === "GET" && url.includes("/act_555001/ads?")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "meta_ad_sync_4",
                status: "PAUSED",
                effective_status: "DISAPPROVED",
                creative: { id: "meta_cre_sync_3" },
                issues_info: [
                  {
                    error_code: 2001,
                    error_message: "Creative rejected by Meta policy review.",
                  },
                ],
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({}), { status: 404 });
    });

    const createSyncCampRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/meta/ads/campaigns", {
        method: "POST",
        headers: TEST_AUTH_HEADERS,
        body: JSON.stringify(
          buildValidCampaignPayload({
            idempotencyKey: "idem_sync_usd_1",
            mediaUrl: undefined,
            dailyBudgetMajor: 25,
          }),
        ),
      }),
    );
    expect(createSyncCampRes?.status).toBe(201);

    const syncRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/meta/ads/sync", {
        method: "POST",
        headers: TEST_AUTH_HEADERS,
        body: JSON.stringify({ adAccountId: "act_555001" }),
      }),
    );

    expect(syncRes?.status).toBe(200);
    const synced = (await syncRes!.json()) as {
      ok: boolean;
      syncedCampaigns: number;
      syncedAdSets: number;
      syncedAds: number;
      driftDetected: number;
      campaigns: MetaCampaignEntity[];
      adSets: MetaAdSetEntity[];
      ads: MetaAdEntity[];
    };

    expect(synced.ok).toBe(true);
    expect(synced.syncedCampaigns).toBe(1);
    expect(synced.syncedAdSets).toBe(1);
    expect(synced.syncedAds).toBe(1);
    expect(synced.driftDetected).toBeGreaterThanOrEqual(2);

    const syncedCamp = synced.campaigns[0]!;
    expect(syncedCamp.status).toBe("ACTIVE");
    expect(syncedCamp.effectiveStatus).toBe("WITH_ISSUES");
    expect(syncedCamp.dailyBudgetMinor).toBe(3500);
    expect(syncedCamp.spendMinor).toBe(4250);
    expect(syncedCamp.impressions).toBe(18400);
    expect(syncedCamp.clicks).toBe(612);
    expect(syncedCamp.issuesInfo?.[0]?.errorMessage).toContain("Destination link temporarily slow");

    const syncedAd = synced.ads[0]!;
    expect(syncedAd.effectiveStatus).toBe("DISAPPROVED");
    expect(syncedAd.issuesInfo?.[0]?.errorMessage).toContain("Creative rejected");

    const wsAfterSync = await getAdsWorkspaceForUser(TEST_USER_ID);
    const reconcileAudits: MetaAdAuditAction[] = wsAfterSync.audits.filter(
      (a) => a.action === "sync_reconcile",
    );
    expect(reconcileAudits.length).toBeGreaterThanOrEqual(2);
  });

  it("allows editing an incomplete campaign creative draft before Resume Setup and blocks edits once published on Meta", async () => {
    await seedMerchantMetaAdsWorkspace({ currency: "NGN" });
    let failCreative = true;
    const calls = setupSupabaseAndGraphMock(({ method, url }) => {
      if (method === "POST" && url.endsWith("/act_555001/campaigns")) {
        return new Response(JSON.stringify({ id: "meta_cmp_edit_1" }), { status: 200 });
      }
      if (method === "POST" && url.endsWith("/act_555001/adsets")) {
        return new Response(JSON.stringify({ id: "meta_set_edit_2" }), { status: 200 });
      }
      if (method === "POST" && url.endsWith("/act_555001/adimages")) {
        return new Response(
          JSON.stringify({ images: { "boubou-hero.jpg": { hash: "img_hash_edit_1" } } }),
          { status: 200 },
        );
      }
      if (method === "POST" && url.endsWith("/act_555001/adcreatives")) {
        if (failCreative) {
          return new Response(JSON.stringify({ error: { message: "App in dev mode" } }), {
            status: 400,
          });
        }
        return new Response(JSON.stringify({ id: "meta_cre_edit_3" }), { status: 200 });
      }
      if (method === "POST" && url.endsWith("/act_555001/ads")) {
        return new Response(JSON.stringify({ id: "meta_ad_edit_4" }), { status: 200 });
      }
      return new Response(JSON.stringify({ error: { message: `Unhandled mock: ${method} ${url}` } }), {
        status: 404,
      });
    });

    const createRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/meta/ads/campaigns", {
        method: "POST",
        headers: TEST_AUTH_HEADERS,
        body: JSON.stringify(buildValidCampaignPayload({ idempotencyKey: "edit_draft_idem_01" })),
      }),
    );
    expect(createRes?.status).toBe(502);
    const partial = (await createRes!.json()) as { campaign: MetaCampaignEntity };

    // Reject non-HTTPS / SSRF URL on edit
    const badEditRes = await handleApiRequest(
      new Request(
        `https://selliboo.com.ng/api/meta/ads/campaigns/${encodeURIComponent(partial.campaign.id)}`,
        {
          method: "PATCH",
          headers: TEST_AUTH_HEADERS,
          body: JSON.stringify({
            adName: "Updated Ad",
            headline: "Updated Headline",
            primaryText: "Updated primary text copy",
            destinationUrl: "http://127.0.0.1/private",
          }),
        },
      ),
    );
    expect(badEditRes?.status).toBe(400);

    // Save valid edits
    const editRes = await handleApiRequest(
      new Request(
        `https://selliboo.com.ng/api/meta/ads/campaigns/${encodeURIComponent(partial.campaign.id)}`,
        {
          method: "PATCH",
          headers: TEST_AUTH_HEADERS,
          body: JSON.stringify({
            campaignName: "Updated New Year Sales",
            adName: "Updated Creative Ad",
            headline: "Fresh Launch — 20% Off",
            primaryText: "Updated copy ready for Meta resume.",
            destinationUrl: "https://selliboo.com.ng/shop/fresh-launch",
            mediaUrl: "",
            callToActionType: "ORDER_NOW",
          }),
        },
      ),
    );
    expect(editRes?.status).toBe(200);
    const edited = (await editRes!.json()) as {
      ok: boolean;
      campaign: MetaCampaignEntity;
      ad: MetaAdEntity;
    };
    expect(edited.ok).toBe(true);
    expect(edited.campaign.name).toBe("Updated New Year Sales");
    expect(edited.ad.headline).toBe("Fresh Launch — 20% Off");
    expect(edited.ad.callToActionType).toBe("ORDER_NOW");

    // Resume uses the updated creative copy
    failCreative = false;
    const resumeRes = await handleApiRequest(
      new Request(
        `https://selliboo.com.ng/api/meta/ads/campaigns/${encodeURIComponent(partial.campaign.id)}/resume`,
        {
          method: "POST",
          headers: TEST_AUTH_HEADERS,
        },
      ),
    );
    expect(resumeRes?.status).toBe(200);
    const creativeCalls = calls.filter((c) => c.url.endsWith("/act_555001/adcreatives"));
    const lastStorySpec = creativeCalls.at(-1)?.body?.["object_story_spec"] as Record<string, unknown>;
    const linkData = lastStorySpec?.["link_data"] as Record<string, unknown>;
    expect(linkData?.["name"]).toBe("Fresh Launch — 20% Off");
    expect(linkData?.["message"]).toBe("Updated copy ready for Meta resume.");
    expect(linkData?.["link"]).toBe("https://selliboo.com.ng/shop/fresh-launch");

    // Once creative exists on Meta, PATCH returns 409
    const lockedRes = await handleApiRequest(
      new Request(
        `https://selliboo.com.ng/api/meta/ads/campaigns/${encodeURIComponent(partial.campaign.id)}`,
        {
          method: "PATCH",
          headers: TEST_AUTH_HEADERS,
          body: JSON.stringify({
            adName: "Blocked Edit",
            headline: "Blocked Headline",
            primaryText: "Should not overwrite live Meta creative.",
            destinationUrl: "https://selliboo.com.ng/shop/fresh-launch",
          }),
        },
      ),
    );
    expect(lockedRes?.status).toBe(409);
  });

  it("includes destination_type and promoted_object on ad sets, supports CBO/ABO budgets, maps extended creative fields, and enforces conversion/lifetime policy rules", () => {
    const engagementAdSet = buildMetaAdSetCreatePayload({
      name: "Engagement Post Boost",
      metaCampaignId: "meta_cmp_eng_1",
      objective: "OUTCOME_ENGAGEMENT",
      destinationType: "ON_POST",
      optimizationGoal: "POST_ENGAGEMENT",
      billingEvent: "IMPRESSIONS",
      dailyBudgetMinor: 500_000,
      pageId: "page_live_101",
      targeting: {
        countries: ["NG"],
        ageMin: 21,
        ageMax: 45,
        genders: [],
        advantageAudience: true,
        advantagePlusPlacements: true,
      },
    });
    expect(engagementAdSet["destination_type"]).toBe("ON_POST");
    expect(engagementAdSet["promoted_object"]).toEqual({ page_id: "page_live_101" });

    const salesPixelAdSet = buildMetaAdSetCreatePayload({
      name: "Website Purchase Conversions",
      metaCampaignId: "meta_cmp_sales_1",
      objective: "OUTCOME_SALES",
      destinationType: "WEBSITE",
      optimizationGoal: "OFFSITE_CONVERSIONS",
      billingEvent: "IMPRESSIONS",
      dailyBudgetMinor: 750_000,
      pageId: "page_live_101",
      promotedObject: {
        pixelId: "998877665544",
        customEventType: "PURCHASE",
      },
      targeting: {
        countries: ["NG"],
        ageMin: 21,
        ageMax: 45,
        genders: [],
        advantageAudience: false,
        advantagePlusPlacements: true,
      },
    });
    expect(salesPixelAdSet["destination_type"]).toBe("WEBSITE");
    expect(salesPixelAdSet["promoted_object"]).toEqual({
      pixel_id: "998877665544",
      custom_event_type: "PURCHASE",
    });

    const cboCampaign = buildMetaCampaignCreatePayload({
      name: "CBO Holiday Sale",
      objective: "OUTCOME_SALES",
      specialAdCategories: [],
      budgetStrategy: "campaign",
      dailyBudgetMinor: 1_000_000,
    });
    expect(cboCampaign["daily_budget"]).toBe("1000000");
    expect(cboCampaign["is_adset_budget_sharing_enabled"]).toBeUndefined();

    const aboCampaign = buildMetaCampaignCreatePayload({
      name: "ABO Holiday Sale",
      objective: "OUTCOME_SALES",
      specialAdCategories: [],
      budgetStrategy: "adset",
    });
    expect(aboCampaign["daily_budget"]).toBeUndefined();
    expect(aboCampaign["is_adset_budget_sharing_enabled"]).toBe(false);

    const creativePayload = buildMetaAdCreativeCreatePayload({
      name: "Extended Creative",
      pageId: "page_live_101",
      instagramActorId: "ig_live_202",
      headline: "Shop New Arrivals",
      primaryText: "Same-day dispatch across Lagos.",
      description: "Free delivery on orders over ₦50,000",
      displayLink: "selliboo.com.ng",
      urlTags: "utm_source=meta&utm_medium=paid_social",
      destinationUrl: "https://selliboo.com.ng/shop/new",
      callToActionType: "SHOP_NOW",
    });
    expect(creativePayload["url_tags"]).toBe("utm_source=meta&utm_medium=paid_social");
    const linkData = (
      (creativePayload["object_story_spec"] as Record<string, unknown>)?.["link_data"] as Record<
        string,
        unknown
      >
    );
    expect(linkData?.["description"]).toBe("Free delivery on orders over ₦50,000");
    expect(linkData?.["caption"]).toBe("selliboo.com.ng");

    const ngnAccount = {
      currency: "NGN",
      minDailyBudgetMinor: 160_000,
      accountStatus: 1,
      name: "Selliboo NGN",
    };

    const missingPixelResult = validateMetaAdCreationPolicy({
      adAccount: ngnAccount,
      input: buildValidCampaignPayload({
        objective: "OUTCOME_SALES",
        destinationType: "WEBSITE",
        optimizationGoal: "OFFSITE_CONVERSIONS",
        promotedObject: { pageId: "page_live_101" },
      }),
    });
    expect(missingPixelResult.valid).toBe(false);
    expect(missingPixelResult.issues.some((i) => /Pixel ID/i.test(i))).toBe(true);

    const missingEndTimeResult = validateMetaAdCreationPolicy({
      adAccount: ngnAccount,
      input: buildValidCampaignPayload({
        budgetType: "lifetime",
        lifetimeBudgetMajor: 50_000,
        schedule: undefined,
      }),
    });
    expect(missingEndTimeResult.valid).toBe(false);
    expect(missingEndTimeResult.issues.some((i) => /Schedule End/i.test(i))).toBe(true);
  });

  it("supports uploaded internal media refs, multi-photo carousel child_attachments, and video_data creative payloads", () => {
    const ngnAccount = {
      currency: "NGN",
      minDailyBudgetMinor: 160_000,
      accountStatus: 1,
      name: "Selliboo NGN",
    };

    const carouselItems = [
      {
        id: "img_1",
        kind: "image" as const,
        url: "/api/catalog/media/scm_1234567890abcdef",
        headline: "Classic Tote",
        metaImageHash: "hash_1",
      },
      {
        id: "img_2",
        kind: "image" as const,
        url: "/api/catalog/media/scm_abcdef1234567890",
        headline: "Leather Wallet",
        destinationUrl: "https://selliboo.com.ng/shop/wallet",
        metaImageHash: "hash_2",
      },
    ];

    const carouselPolicy = validateMetaAdCreationPolicy({
      adAccount: ngnAccount,
      input: buildValidCampaignPayload({
        adFormat: "carousel",
        mediaItems: carouselItems,
      }),
    });
    expect(carouselPolicy.valid).toBe(true);
    expect(carouselPolicy.normalizedAdFormat).toBe("carousel");
    expect(carouselPolicy.normalizedMediaItems).toHaveLength(2);

    const carouselPayload = buildMetaAdCreativeCreatePayload({
      name: "Holiday Carousel",
      pageId: "page_live_101",
      headline: "Shop Collection",
      primaryText: "Swipe through our bestsellers.",
      destinationUrl: "https://selliboo.com.ng/shop",
      adFormat: "carousel",
      mediaItems: carouselItems,
      callToActionType: "SHOP_NOW",
    });
    const carouselLinkData = (
      carouselPayload["object_story_spec"] as Record<string, unknown>
    )?.["link_data"] as Record<string, unknown>;
    expect(carouselLinkData?.["multi_share_optimized"]).toBe(true);
    const attachments = carouselLinkData?.["child_attachments"] as Array<Record<string, unknown>>;
    expect(attachments).toHaveLength(2);
    expect(attachments[0]?.["image_hash"]).toBe("hash_1");
    expect(attachments[0]?.["name"]).toBe("Classic Tote");
    expect(attachments[1]?.["link"]).toBe("https://selliboo.com.ng/shop/wallet");

    const invalidCarousel = validateMetaAdCreationPolicy({
      adAccount: ngnAccount,
      input: buildValidCampaignPayload({
        adFormat: "carousel",
        mediaItems: [carouselItems[0]!],
      }),
    });
    expect(invalidCarousel.valid).toBe(false);
    expect(invalidCarousel.issues.some((i) => /at least 2 photos/i.test(i))).toBe(true);

    const traversalMedia = validateMetaAdCreationPolicy({
      adAccount: ngnAccount,
      input: buildValidCampaignPayload({
        mediaUrl: "/api/catalog/media/../secret",
      }),
    });
    expect(traversalMedia.valid).toBe(false);

    const videoPayload = buildMetaAdCreativeCreatePayload({
      name: "Promo Video",
      pageId: "page_live_101",
      headline: "Watch Demo",
      primaryText: "Fast delivery nationwide.",
      destinationUrl: "https://selliboo.com.ng/shop",
      adFormat: "video",
      videoId: "vid_998877",
      videoThumbnailHash: "thumb_hash_1",
      callToActionType: "ORDER_NOW",
    });
    const videoData = (
      videoPayload["object_story_spec"] as Record<string, unknown>
    )?.["video_data"] as Record<string, unknown>;
    expect(videoData?.["video_id"]).toBe("vid_998877");
    expect(videoData?.["image_hash"]).toBe("thumb_hash_1");
    expect(videoData?.["title"]).toBe("Watch Demo");
  });
});
