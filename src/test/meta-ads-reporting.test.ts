import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PaymentRecordSchema, type PaymentRecord } from "../lib/storefront-types";
import {
  META_AD_REPORTING_METRIC_DEFINITIONS,
  aggregateMetricsBundles,
  computeMetricDelta,
  extractMetricsFromMetaInsightNode,
  formatReportingMetricValue,
  resolveReportingDateWindows,
  type MetaAdReportingWorkspaceResponse,
} from "../lib/meta-ads-reporting";
import { handleApiRequest } from "../server/api.server";
import {
  clearMetaStoreForTests,
  confirmSelectedMetaAssets,
  ingestPaidLeadRecord,
  markPaidLeadConverted,
  resetMetaStoreCache,
  syncTenantAdAccounts,
  upsertDiscoveredMetaAssets,
} from "../server/meta-platform.server";
import {
  deleteAllTenantData,
  updateTenantPaymentsWorkspace,
} from "../server/storefront-store.server";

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

const TEST_USER_ID = "u_ads_reporting_merchant";
const OTHER_USER_ID = "u_ads_reporting_other";
const TEST_AUTH_HEADERS = {
  Authorization: "Bearer test-ads-reporting-jwt",
  "Content-Type": "application/json",
};

interface MockGraphCall {
  method: string;
  url: string;
}

function setupSupabaseAndGraphMock(
  handler: (call: MockGraphCall) => Promise<Response> | Response,
  authUserId = TEST_USER_ID,
): MockGraphCall[] {
  const calls: MockGraphCall[] = [];
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;

    if (url.includes("/auth/v1/user")) {
      return new Response(
        JSON.stringify({ id: authUserId, email: "reporting-owner@selliboo.ng" }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      );
    }
    if (url.includes("supabase.test.local") || url.includes("/rest/v1/")) {
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    const call: MockGraphCall = {
      method: (init?.method ?? "GET").toUpperCase(),
      url,
    };
    calls.push(call);
    return handler(call);
  }) as unknown as typeof fetch;
  return calls;
}

async function mustApi(req: Request): Promise<Response> {
  const res = await handleApiRequest(req);
  if (!res) throw new Error(`Expected Response from handleApiRequest for ${req.url}`);
  return res;
}

async function seedReportingWorkspace(options?: {
  currency?: string;
  timezoneName?: string;
  grantedScopes?: string[];
  adAccountId?: string;
}) {
  const currency = options?.currency ?? "NGN";
  const timezoneName = options?.timezoneName ?? "Africa/Lagos";
  const adAccountId = options?.adAccountId ?? "act_7711223344";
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
        id: "asset_fb_rep",
        assetId: "page_rep_1",
        assetType: "facebook_page",
        provider: "facebook_business",
        name: "Selliboo Store Page",
        tasks: ["MANAGE", "CREATE_CONTENT", "ADVERTISE"],
        selected: true,
        state: "subscribed_healthy",
        apiVersion: "v21.0",
        rawToken: "EAAG_rep_page_token",
      },
      {
        id: "asset_ad_rep",
        assetId: adAccountId,
        assetType: "ad_account",
        provider: "facebook_business",
        name: "Selliboo Reporting Account",
        tasks: ["MANAGE", "ADVERTISE"],
        selected: true,
        state: "subscribed_healthy",
        apiVersion: "v21.0",
        rawToken: "EAAG_rep_ads_token",
      },
    ],
  });

  await confirmSelectedMetaAssets({
    userId: TEST_USER_ID,
    selectedAssetIds: ["asset_fb_rep", "asset_ad_rep"],
  });

  await syncTenantAdAccounts(TEST_USER_ID, [
    {
      adAccountId,
      name: "Selliboo Reporting Account",
      currency,
      timezoneName,
      accountStatus: 1,
      hasPaymentMethod: true,
      isPrepayAccount: false,
      amountSpentMinor: 250_000_00,
      minDailyBudgetMinor: 500_00,
      accessTier: "standard",
      selected: true,
    },
  ]);
}

function makePaymentRecord(
  overrides: Partial<PaymentRecord> & Pick<PaymentRecord, "key" | "orderNumber" | "reference">,
): PaymentRecord {
  const now = new Date().toISOString();
  return PaymentRecordSchema.parse({
    customerName: "Adaeze Okafor",
    customerPhone: "+2348011122334",
    customerEmail: "ada@example.com",
    channel: "Website · Paystack",
    itemsSummary: "1x Silk Gown",
    orderAmount: 50000,
    platformFee: 750,
    providerFee: 750,
    customerFeeShare: 0,
    sellerFeeShare: 1500,
    checkoutAmount: 50000,
    netSettlement: 48500,
    subaccountCode: "ACCT_rep_01",
    paymentUrl: "https://checkout.paystack.com/rep",
    amountPaid: 50000,
    status: "confirmed",
    paystackStatus: "success",
    refundAmount: 0,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  });
}

describe("Ads Manager Reporting", () => {
  beforeEach(async () => {
    process.env["META_APP_ID"] = "meta-rep-app-id";
    process.env["META_APP_SECRET"] = "meta-rep-app-secret";
    process.env["META_TOKEN_ENCRYPTION_KEY"] = "test-reporting-encryption-key-32b";
    process.env["META_MARKETING_API_TIER"] = "standard";
    process.env["SUPABASE_URL"] = "https://supabase.test.local";
    delete process.env["SUPABASE_SERVICE_ROLE_KEY"];
    await clearMetaStoreForTests();
    await resetMetaStoreCache();
  });

  afterEach(async () => {
    globalThis.fetch = originalFetch;
    for (const k of ENV_KEYS) {
      if (originalEnv[k] === undefined) delete process.env[k];
      else process.env[k] = originalEnv[k];
    }
    await deleteAllTenantData(TEST_USER_ID);
    await clearMetaStoreForTests();
    await resetMetaStoreCache();
  });

  it("supports all 10 verified metric definitions and timezone-aligned date windows", () => {
    const keys = META_AD_REPORTING_METRIC_DEFINITIONS.map((d) => d.key);
    expect(keys).toEqual([
      "spend",
      "impressions",
      "reach",
      "clicks",
      "ctr",
      "cpc",
      "cpm",
      "leads",
      "purchases",
      "roas",
    ]);

    // 2026-06-10T20:00:00Z is already 2026-06-11 in Asia/Tokyo (+09:00), still 2026-06-10 in Africa/Lagos (+01:00)
    const nowMs = Date.parse("2026-06-10T20:00:00.000Z");
    const lagos = resolveReportingDateWindows({
      datePreset: "last_7d",
      comparisonMode: "previous_period",
      timezoneName: "Africa/Lagos",
      nowMs,
    });
    const tokyo = resolveReportingDateWindows({
      datePreset: "last_7d",
      comparisonMode: "previous_period",
      timezoneName: "Asia/Tokyo",
      nowMs,
    });

    expect(lagos).toMatchObject({
      dateStart: "2026-06-04",
      dateEnd: "2026-06-10",
      compareStart: "2026-05-28",
      compareEnd: "2026-06-03",
      timezoneName: "Africa/Lagos",
    });
    expect(tokyo).toMatchObject({
      dateStart: "2026-06-05",
      dateEnd: "2026-06-11",
      compareStart: "2026-05-29",
      compareEnd: "2026-06-04",
      timezoneName: "Asia/Tokyo",
    });
  });

  it("distinguishes verified zero values from zero-denominator, suppressed, and unconfigured metrics", () => {
    const zeroDelivery = extractMetricsFromMetaInsightNode({
      node: {
        spend: "0.00",
        impressions: "0",
        clicks: "0",
        actions: [],
      },
      currency: "NGN",
      attribution: { clickWindow: "7d_click", viewWindow: "1d_view" },
    });

    expect(zeroDelivery.spend).toMatchObject({ availability: "available", value: 0 });
    expect(zeroDelivery.impressions).toMatchObject({ availability: "available", value: 0 });
    expect(zeroDelivery.clicks).toMatchObject({ availability: "available", value: 0 });
    expect(zeroDelivery.leads.availability).toBe("unavailable");
    expect(zeroDelivery.purchases.availability).toBe("unavailable");
    expect(zeroDelivery.reach.availability).toBe("unavailable");
    expect(zeroDelivery.reach.value).toBeNull();
    expect(zeroDelivery.ctr.availability).toBe("zero_denominator");
    expect(zeroDelivery.cpc.availability).toBe("zero_denominator");
    expect(zeroDelivery.cpm.availability).toBe("zero_denominator");
    expect(zeroDelivery.roas.availability).toBe("zero_denominator");
    expect(formatReportingMetricValue("ctr", zeroDelivery.ctr, "NGN")).toBe("— (0 vol)");
    expect(formatReportingMetricValue("spend", zeroDelivery.spend, "NGN")).toBe("₦0");

    // Delivery > 0 with explicit actions: [] and omitted reach -> verified 0 conversions + privacy_suppressed reach
    const zeroConversionsWithDelivery = extractMetricsFromMetaInsightNode({
      node: {
        spend: "500.00",
        impressions: "1000",
        clicks: "10",
        actions: [],
      },
      currency: "NGN",
      attribution: { clickWindow: "7d_click", viewWindow: "1d_view" },
    });
    expect(zeroConversionsWithDelivery.reach.availability).toBe("privacy_suppressed");
    expect(zeroConversionsWithDelivery.reach.value).toBeNull();
    expect(zeroConversionsWithDelivery.leads).toMatchObject({
      availability: "available",
      value: 0,
    });
    expect(zeroConversionsWithDelivery.purchases).toMatchObject({
      availability: "available",
      value: 0,
    });

    // Spend present, but Meta actions omitted -> Leads & Purchases are not_configured, NOT 0
    const unconfiguredActions = extractMetricsFromMetaInsightNode({
      node: {
        spend: "2500.00",
        impressions: "10000",
        reach: "8200",
        clicks: "200",
      },
      currency: "NGN",
      attribution: { clickWindow: "7d_click", viewWindow: "1d_view" },
    });
    expect(unconfiguredActions.leads.availability).toBe("not_configured");
    expect(unconfiguredActions.leads.value).toBeNull();
    expect(unconfiguredActions.purchases.availability).toBe("not_configured");
    expect(unconfiguredActions.roas.availability).toBe("not_configured");
    expect(unconfiguredActions.ctr).toMatchObject({ availability: "available", value: 2 });
    expect(unconfiguredActions.cpc).toMatchObject({ availability: "available", value: 1250 });

    // Multi-row aggregation without account-level reach must not fabricate summed reach
    const agg = aggregateMetricsBundles([unconfiguredActions, unconfiguredActions]);
    expect(agg.spend.value).toBe(500_000);
    expect(agg.reach.availability).toBe("unavailable");
    expect(agg.reach.value).toBeNull();

    // Delta against unavailable/0 avoids NaN or Infinity
    const delta = computeMetricDelta("ctr", unconfiguredActions.ctr, zeroDelivery.ctr);
    expect(delta.availability).toBe("unavailable");
  });

  it("syncs Insights at campaign, adset, and ad levels with attribution settings, persists historical snapshots, compares periods, and avoids duplicate Meta calls on read", async () => {
    await seedReportingWorkspace({ currency: "NGN", timezoneName: "Africa/Lagos" });

    const graphCalls = setupSupabaseAndGraphMock((call) => {
      const u = new URL(call.url);
      const level = u.searchParams.get("level");
      const timeRangeRaw = u.searchParams.get("time_range") ?? "{}";
      const timeIncrement = u.searchParams.get("time_increment");
      const attrRaw = u.searchParams.get("action_attribution_windows") ?? "[]";
      expect(JSON.parse(attrRaw)).toEqual(["7d_click", "1d_view"]);

      const range = JSON.parse(timeRangeRaw) as { since?: string; until?: string };
      const isPrimary = range.since === "2026-06-04";

      if (level === "account" && timeIncrement === "1") {
        return new Response(
          JSON.stringify({
            data: [
              {
                date_start: "2026-06-04",
                spend: "5000.00",
                impressions: "20000",
                clicks: "400",
                actions: [
                  { action_type: "lead", value: "8" },
                  { action_type: "omni_purchase", value: "4" },
                ],
                action_values: [{ action_type: "omni_purchase", value: "60000.00" }],
              },
              {
                date_start: "2026-06-05",
                spend: "7000.00",
                impressions: "30000",
                clicks: "600",
                actions: [
                  { action_type: "lead", value: "12" },
                  { action_type: "omni_purchase", value: "6" },
                ],
                action_values: [{ action_type: "omni_purchase", value: "90000.00" }],
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      if (level === "account") {
        return new Response(
          JSON.stringify({
            data: [
              isPrimary
                ? {
                    spend: "12000.00",
                    impressions: "50000",
                    reach: "32000",
                    clicks: "1000",
                    ctr: "2.00",
                    cpc: "12.00",
                    cpm: "240.00",
                    actions: [
                      { action_type: "lead", value: "20" },
                      { action_type: "omni_purchase", value: "10" },
                    ],
                    action_values: [{ action_type: "omni_purchase", value: "150000.00" }],
                    purchase_roas: [{ action_type: "omni_purchase", value: "12.5" }],
                  }
                : {
                    spend: "10000.00",
                    impressions: "40000",
                    reach: "25000",
                    clicks: "800",
                    ctr: "2.00",
                    cpc: "12.50",
                    cpm: "250.00",
                    actions: [
                      { action_type: "lead", value: "16" },
                      { action_type: "omni_purchase", value: "8" },
                    ],
                    action_values: [{ action_type: "omni_purchase", value: "100000.00" }],
                    purchase_roas: [{ action_type: "omni_purchase", value: "10.0" }],
                  },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      if (level === "campaign") {
        return new Response(
          JSON.stringify({
            data: [
              {
                campaign_id: "cmp_remote_1",
                campaign_name: isPrimary ? "Eid Luxury Launch" : "Eid Luxury Launch",
                spend: isPrimary ? "12000.00" : "10000.00",
                impressions: isPrimary ? "50000" : "40000",
                reach: isPrimary ? "32000" : "25000",
                clicks: isPrimary ? "1000" : "800",
                actions: [
                  { action_type: "lead", value: isPrimary ? "20" : "16" },
                  { action_type: "omni_purchase", value: isPrimary ? "10" : "8" },
                ],
                action_values: [
                  { action_type: "omni_purchase", value: isPrimary ? "150000.00" : "100000.00" },
                ],
                purchase_roas: [
                  { action_type: "omni_purchase", value: isPrimary ? "12.5" : "10.0" },
                ],
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      if (level === "adset") {
        return new Response(
          JSON.stringify({
            data: [
              {
                campaign_id: "cmp_remote_1",
                campaign_name: "Eid Luxury Launch",
                adset_id: "set_remote_1",
                adset_name: "Lagos Women 24-40",
                spend: "12000.00",
                impressions: "50000",
                reach: "32000",
                clicks: "1000",
                actions: [{ action_type: "omni_purchase", value: "10" }],
                action_values: [{ action_type: "omni_purchase", value: "150000.00" }],
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      return new Response(
        JSON.stringify({
          data: [
            {
              campaign_id: "cmp_remote_1",
              campaign_name: "Eid Luxury Launch",
              adset_id: "set_remote_1",
              adset_name: "Lagos Women 24-40",
              ad_id: "ad_remote_1",
              ad_name: "=SUM(B2:B9) Flash Ad",
              spend: "12000.00",
              impressions: "50000",
              reach: "32000",
              clicks: "1000",
              actions: [{ action_type: "omni_purchase", value: "10" }],
              action_values: [{ action_type: "omni_purchase", value: "150000.00" }],
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    // Sync custom primary + matching comparison window at campaign level
    const syncRes = await mustApi(
      new Request("https://selliboo.test/api/meta/ads/reporting/sync", {
        method: "POST",
        headers: TEST_AUTH_HEADERS,
        body: JSON.stringify({
          adAccountId: "act_7711223344",
          level: "campaign",
          datePreset: "custom",
          since: "2026-06-04",
          until: "2026-06-10",
          comparisonMode: "previous_period",
          clickWindow: "7d_click",
          viewWindow: "1d_view",
        }),
      }),
    );
    expect(syncRes.status).toBe(200);
    const syncedReport = (await syncRes.json()) as MetaAdReportingWorkspaceResponse;
    expect(syncedReport.query.compareStart).toBe("2026-05-28");
    expect(syncedReport.query.compareEnd).toBe("2026-06-03");
    expect(syncedReport.snapshotStatus.source).toBe("live_meta_sync");
    expect(syncedReport.summary.spend.value).toBe(1_200_000);
    expect(syncedReport.summary.impressions.value).toBe(50_000);
    expect(syncedReport.summary.reach.value).toBe(32_000);
    expect(syncedReport.summary.clicks.value).toBe(1_000);
    expect(syncedReport.summary.ctr.value).toBe(2);
    expect(syncedReport.summary.cpc.value).toBe(1_200);
    expect(syncedReport.summary.cpm.value).toBe(24_000);
    expect(syncedReport.summary.leads.value).toBe(20);
    expect(syncedReport.summary.purchases.value).toBe(10);
    expect(syncedReport.summary.roas.value).toBe(12.5);
    expect(syncedReport.deltas.spend.deltaPct).toBe(20);
    expect(syncedReport.deltas.roas.deltaPct).toBe(25);
    expect(syncedReport.dailySeries).toHaveLength(2);
    expect(syncedReport.historicalSnapshots.length).toBe(2); // primary + comparison

    // Verify GET reads directly from saved historical snapshot with ZERO extra Meta calls
    const callsBeforeGet = graphCalls.length;
    const getRes = await mustApi(
      new Request(
        "https://selliboo.test/api/meta/ads/reporting?adAccountId=act_7711223344&level=campaign&datePreset=custom&since=2026-06-04&until=2026-06-10&comparisonMode=previous_period&clickWindow=7d_click&viewWindow=1d_view",
        { method: "GET", headers: TEST_AUTH_HEADERS },
      ),
    );
    expect(getRes.status).toBe(200);
    const cachedReport = (await getRes.json()) as MetaAdReportingWorkspaceResponse;
    expect(graphCalls.length).toBe(callsBeforeGet);
    expect(cachedReport.snapshotStatus.source).toBe("meta_historical_snapshot");
    expect(cachedReport.summary.spend.value).toBe(1_200_000);

    // Sync Ad Set and Ad levels and verify CSV export neutralizes formula injection
    const adSetSync = await mustApi(
      new Request("https://selliboo.test/api/meta/ads/reporting/sync", {
        method: "POST",
        headers: TEST_AUTH_HEADERS,
        body: JSON.stringify({
          adAccountId: "act_7711223344",
          level: "adset",
          datePreset: "custom",
          since: "2026-06-04",
          until: "2026-06-10",
        }),
      }),
    );
    expect(adSetSync.status).toBe(200);
    const adSetJson = (await adSetSync.json()) as MetaAdReportingWorkspaceResponse;
    expect(adSetJson.rows[0]?.name).toBe("Lagos Women 24-40");

    const adSync = await mustApi(
      new Request("https://selliboo.test/api/meta/ads/reporting/sync", {
        method: "POST",
        headers: TEST_AUTH_HEADERS,
        body: JSON.stringify({
          adAccountId: "act_7711223344",
          level: "ad",
          datePreset: "custom",
          since: "2026-06-04",
          until: "2026-06-10",
        }),
      }),
    );
    expect(adSync.status).toBe(200);

    const exportRes = await mustApi(
      new Request(
        "https://selliboo.test/api/meta/ads/reporting/export?adAccountId=act_7711223344&level=ad&datePreset=custom&since=2026-06-04&until=2026-06-10",
        { method: "GET", headers: TEST_AUTH_HEADERS },
      ),
    );
    expect(exportRes.status).toBe(200);
    expect(exportRes.headers.get("content-type")).toContain("text/csv");
    const csvText = await exportRes.text();
    expect(csvText).toContain("Account Currency,NGN");
    expect(csvText).toContain("Account Timezone,Africa/Lagos");
    expect(csvText).toContain('Attribution Setting,"7-day click, 1-day view"');
    // Formula prefix escaped cleanly
    expect(csvText).toContain("'=SUM(B2:B9) Flash Ad");
  });

  it("reconciles verified Paystack payments strictly against Meta-attributed revenue in the account timezone and prevents cross-currency Paystack ROAS distortion", async () => {
    await seedReportingWorkspace({ currency: "NGN", timezoneName: "Africa/Lagos" });

    // Seed an ad-linked converted lead for order 701 -> campaign cmp_rev_1 / ad_rev_1
    const { lead } = await ingestPaidLeadRecord({
      userId: TEST_USER_ID,
      pageId: "page_rep_1",
      formId: "form_1",
      formName: "VIP List",
      leadgenId: "leadgen_701",
      adId: "ad_rev_1",
      campaignId: "cmp_rev_1",
      fullName: "Chinedu Eze",
      answers: [],
      marketingConsentGranted: true,
    });
    await markPaidLeadConverted({
      userId: TEST_USER_ID,
      paidLeadId: lead.id,
      orderNumber: 701,
    });

    // Seed 3 payments:
    // 1) Order 701 (Ad-linked): confirmed NGN 50,000 paid, netSettlement 48,500, confirmed refund 5,000 -> net 43,500
    // 2) Order 702 (Organic storefront): confirmed NGN 30,000 paid, netSettlement 29,000 -> net 29,000
    // 3) Order 703 (Unpaid awaiting): must NOT be counted
    // 4) Order 704 (Outside date window): must NOT be counted
    await updateTenantPaymentsWorkspace(TEST_USER_ID, (ws) => ({
      ...ws,
      transactions: {
        "ord:701": makePaymentRecord({
          key: "ord:701",
          orderNumber: 701,
          reference: "SB-701",
          amountPaid: 50000,
          netSettlement: 48500,
          refundAmount: 5000,
          status: "confirmed",
          paidAt: "2026-06-06T12:00:00.000Z",
        }),
        "ord:702": makePaymentRecord({
          key: "ord:702",
          orderNumber: 702,
          reference: "SB-702",
          amountPaid: 30000,
          netSettlement: 29000,
          refundAmount: 0,
          status: "confirmed",
          paidAt: "2026-06-07T15:00:00.000Z",
        }),
        "ord:703": makePaymentRecord({
          key: "ord:703",
          orderNumber: 703,
          reference: "SB-703",
          amountPaid: 0,
          netSettlement: 0,
          status: "awaiting",
          paidAt: "2026-06-07T15:00:00.000Z",
        }),
        "ord:704": makePaymentRecord({
          key: "ord:704",
          orderNumber: 704,
          reference: "SB-704",
          amountPaid: 90000,
          netSettlement: 88000,
          status: "confirmed",
          paidAt: "2026-05-15T10:00:00.000Z",
        }),
      },
    }));

    setupSupabaseAndGraphMock((call) => {
      const u = new URL(call.url);
      const level = u.searchParams.get("level");
      if (level === "campaign" || level === "account") {
        return new Response(
          JSON.stringify({
            data: [
              {
                campaign_id: "cmp_rev_1",
                campaign_name: "Revenue Test Campaign",
                spend: "10000.00",
                impressions: "25000",
                reach: "19000",
                clicks: "500",
                actions: [{ action_type: "omni_purchase", value: "12" }],
                action_values: [{ action_type: "omni_purchase", value: "120000.00" }],
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    });

    const syncRes = await mustApi(
      new Request("https://selliboo.test/api/meta/ads/reporting/sync", {
        method: "POST",
        headers: TEST_AUTH_HEADERS,
        body: JSON.stringify({
          adAccountId: "act_7711223344",
          level: "campaign",
          datePreset: "custom",
          since: "2026-06-04",
          until: "2026-06-10",
          comparisonMode: "none",
        }),
      }),
    );
    expect(syncRes.status).toBe(200);
    const report = (await syncRes.json()) as MetaAdReportingWorkspaceResponse;

    // Meta reported 12 purchases / 120,000 NGN (12,000,000 kobo) -> 12x Meta ROAS
    expect(report.reconciliation.metaAttributedPurchases.value).toBe(12);
    expect(report.reconciliation.metaAttributedRevenueMinor.value).toBe(12_000_000);
    expect(report.reconciliation.metaReportedRoas.value).toBe(12);

    // Selliboo verified Paystack: 1 ad-linked confirmed order (43,500 NGN net), 2 storefront orders (72,500 NGN net)
    expect(report.reconciliation.adLinkedConfirmedOrders).toBe(1);
    expect(report.reconciliation.adLinkedNetSettlementMinor).toBe(4_350_000);
    expect(report.reconciliation.adLinkedPaystackRoas.value).toBe(4.35);
    expect(report.reconciliation.storefrontConfirmedOrders).toBe(2);
    expect(report.reconciliation.storefrontNetSettlementMinor).toBe(7_250_000);
    expect(report.reconciliation.storefrontPaystackRoas.value).toBe(7.25);

    // Campaign row carries verified Paystack metrics independently
    expect(report.rows[0]?.verifiedPaystackOrders).toBe(1);
    expect(report.rows[0]?.verifiedPaystackRevenueMinor).toBe(4_500_000); // 50,000 - 5,000 refund in kobo

    // Switch Ad Account to JPY (zero-decimal currency) -> Paystack ROAS must be disabled cleanly
    await syncTenantAdAccounts(TEST_USER_ID, [
      {
        adAccountId: "act_7711223344",
        name: "Tokyo JPY Account",
        currency: "JPY",
        timezoneName: "Asia/Tokyo",
        accountStatus: 1,
        hasPaymentMethod: true,
        isPrepayAccount: false,
        amountSpentMinor: 50_000,
        minDailyBudgetMinor: 100,
        accessTier: "standard",
        selected: true,
      },
    ]);

    const jpySync = await mustApi(
      new Request("https://selliboo.test/api/meta/ads/reporting/sync", {
        method: "POST",
        headers: TEST_AUTH_HEADERS,
        body: JSON.stringify({
          adAccountId: "act_7711223344",
          level: "campaign",
          datePreset: "custom",
          since: "2026-06-04",
          until: "2026-06-10",
          comparisonMode: "none",
        }),
      }),
    );
    expect(jpySync.status).toBe(200);
    const jpyReport = (await jpySync.json()) as MetaAdReportingWorkspaceResponse;
    expect(jpyReport.adAccount?.currency).toBe("JPY");
    // JPY is zero-decimal, so "10000.00" from Meta = 10000 JPY minor units
    expect(jpyReport.summary.spend.value).toBe(10000);
    expect(jpyReport.reconciliation.paystackCurrency).toBe("NGN");
    expect(jpyReport.reconciliation.adLinkedPaystackRoas.availability).toBe("unavailable");
    expect(jpyReport.reconciliation.adLinkedPaystackRoas.value).toBeNull();
  });

  it("enforces ads_read permission and tenant ad account ownership isolation", async () => {
    await seedReportingWorkspace({
      grantedScopes: ["pages_show_list", "pages_read_engagement"],
    });
    setupSupabaseAndGraphMock(() => new Response(JSON.stringify({ data: [] }), { status: 200 }));

    // Merchant without ads_read scope is blocked on live sync
    const scopeRes = await mustApi(
      new Request("https://selliboo.test/api/meta/ads/reporting/sync", {
        method: "POST",
        headers: TEST_AUTH_HEADERS,
        body: JSON.stringify({ adAccountId: "act_7711223344" }),
      }),
    );
    expect(scopeRes.status).toBe(403);

    // Another merchant querying TEST_USER_ID's adAccountId receives 403
    setupSupabaseAndGraphMock(
      () => new Response(JSON.stringify({ data: [] }), { status: 200 }),
      OTHER_USER_ID,
    );
    const crossTenantRes = await mustApi(
      new Request("https://selliboo.test/api/meta/ads/reporting?adAccountId=act_7711223344", {
        method: "GET",
        headers: TEST_AUTH_HEADERS,
      }),
    );
    expect(crossTenantRes.status).toBe(403);
  });
});
