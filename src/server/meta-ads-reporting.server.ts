import crypto from "node:crypto";
import {
  buildStructuredMetaError,
  getMetaAdAccountNumericId,
  majorBudgetToMinor,
  redactSensitiveDiagnosticText,
  type MetaAdAccountRecord,
  type MetaAdEntity,
  type MetaAdSetEntity,
  type MetaCampaignEntity,
  type PaidLeadRecord,
} from "../lib/meta-capabilities";
import {
  META_AD_REPORTING_METRIC_DEFINITIONS,
  aggregateMetricsBundles,
  availableMetric,
  computeBundleDeltas,
  createEmptyMetricsBundle,
  extractMetricsFromMetaInsightNode,
  formatAttributionSettingLabel,
  formatDateInTimeZone,
  getAttributionSettingKey,
  resolveReportingDateWindows,
  toMetaAttributionWindowsParam,
  unavailableMetric,
  type MetaAdComparisonMode,
  type MetaAdDailyTrendPoint,
  type MetaAdHistoricalSnapshotSummary,
  type MetaAdMetricsBundle,
  type MetaAdReportingDatePreset,
  type MetaAdReportingLevel,
  type MetaAdReportingRow,
  type MetaAdReportingSnapshotRecord,
  type MetaAdReportingWorkspaceResponse,
  type MetaAttributionClickWindow,
  type MetaAttributionSetting,
  type MetaAttributionViewWindow,
  type VerifiedPaystackReconciliationSummary,
} from "../lib/meta-ads-reporting";
import { parseMetaGraphErrorPayload, resolveAdAccountVaultToken } from "./meta-ads-live.server";
import {
  getAdsWorkspaceForUser,
  getTenantMetaConnectionsOverview,
  listAdReportingSnapshots,
  listPaidLeadsForUser,
  recordMetaResponseRateHeaders,
  saveAdReportingSnapshot,
} from "./meta-platform.server";
import { getTenantPaymentsWorkspace } from "./storefront-store.server";

const META_GRAPH_BASE = "https://graph.facebook.com/v21.0";

export interface MetaAdReportingRequestOptions {
  adAccountId?: string | undefined;
  level: MetaAdReportingLevel;
  datePreset: MetaAdReportingDatePreset;
  since?: string | undefined;
  until?: string | undefined;
  comparisonMode: MetaAdComparisonMode;
  compareSince?: string | undefined;
  compareUntil?: string | undefined;
  clickWindow: MetaAttributionClickWindow;
  viewWindow: MetaAttributionViewWindow;
  campaignId?: string | undefined;
  adSetId?: string | undefined;
  nowMs?: number | undefined;
}

function toGraphActId(adAccountId: string): string {
  const numeric = getMetaAdAccountNumericId(adAccountId);
  return numeric ? `act_${numeric}` : adAccountId.trim();
}

function buildSnapshotId(params: {
  userId: string;
  adAccountId: string;
  level: MetaAdReportingLevel;
  dateStart: string;
  dateEnd: string;
  attributionKey: string;
}): string {
  const digest = crypto
    .createHash("sha256")
    .update(
      `${params.userId}:${params.adAccountId}:${params.level}:${params.dateStart}:${params.dateEnd}:${params.attributionKey}`,
    )
    .digest("hex")
    .slice(0, 20);
  return `adrep_${digest}`;
}

function selectTargetAdAccount(
  adAccounts: MetaAdAccountRecord[],
  requestedAdAccountId?: string,
): MetaAdAccountRecord | null {
  if (adAccounts.length === 0) return null;
  if (requestedAdAccountId) {
    const reqNum = getMetaAdAccountNumericId(requestedAdAccountId);
    const exact = adAccounts.find(
      (a) =>
        a.adAccountId === requestedAdAccountId ||
        (reqNum && getMetaAdAccountNumericId(a.adAccountId) === reqNum),
    );
    if (exact) return exact;
    return null;
  }
  return adAccounts.find((a) => a.selected) ?? adAccounts[0] ?? null;
}

function fieldsForInsightsLevel(level: MetaAdReportingLevel | "account"): string {
  const base =
    "spend,impressions,reach,clicks,ctr,cpc,cpm,actions,action_values,purchase_roas,date_start,date_stop";
  if (level === "campaign") {
    return `campaign_id,campaign_name,${base}`;
  }
  if (level === "adset") {
    return `campaign_id,campaign_name,adset_id,adset_name,${base}`;
  }
  if (level === "ad") {
    return `campaign_id,campaign_name,adset_id,adset_name,ad_id,ad_name,${base}`;
  }
  return base;
}

async function fetchMetaInsightsSlice(params: {
  actId: string;
  token: string;
  level: MetaAdReportingLevel | "account";
  since: string;
  until: string;
  attribution: MetaAttributionSetting;
  timeIncrement?: "1" | undefined;
}): Promise<
  | { ok: true; nodes: Array<Record<string, unknown>> }
  | { ok: false; statusCode: number; error: string }
> {
  const search = new URLSearchParams({
    level: params.level,
    fields: fieldsForInsightsLevel(params.level),
    time_range: JSON.stringify({ since: params.since, until: params.until }),
    action_attribution_windows: JSON.stringify(toMetaAttributionWindowsParam(params.attribution)),
    limit: "200",
  });
  if (params.timeIncrement) {
    search.set("time_increment", params.timeIncrement);
  }

  const collected: Array<Record<string, unknown>> = [];
  let nextUrl: string | null =
    `${META_GRAPH_BASE}/${encodeURIComponent(params.actId)}/insights?${search.toString()}`;
  let pageCount = 0;

  while (nextUrl && pageCount < 5) {
    pageCount++;
    let res: Response;
    try {
      res = await fetch(nextUrl, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${params.token}`,
        },
      });
    } catch (err) {
      return {
        ok: false,
        statusCode: 502,
        error: redactSensitiveDiagnosticText(
          err instanceof Error ? err.message : "Network error reaching Meta Insights API.",
        ),
      };
    }

    try {
      await recordMetaResponseRateHeaders(res.headers);
    } catch {
      // Non-fatal
    }

    let body: unknown = {};
    try {
      body = await res.json();
    } catch {
      body = {};
    }

    if (!res.ok) {
      const parsedErr = parseMetaGraphErrorPayload(
        res.status,
        body,
        `Meta Insights API returned HTTP ${res.status}.`,
      );
      return {
        ok: false,
        statusCode: res.status === 429 ? 429 : res.status >= 400 && res.status < 500 ? 422 : 502,
        error: parsedErr.message,
      };
    }

    const obj = body as { data?: Array<Record<string, unknown>>; paging?: { next?: string } };
    if (Array.isArray(obj.data)) {
      collected.push(...obj.data);
    }
    const nextCandidate = typeof obj.paging?.next === "string" ? obj.paging.next.trim() : "";
    nextUrl = nextCandidate.startsWith(META_GRAPH_BASE) ? nextCandidate : null;
  }

  return { ok: true, nodes: collected };
}

function parseSnapshotRowsFromMetaNodes(params: {
  nodes: Array<Record<string, unknown>>;
  level: MetaAdReportingLevel;
  currency: string;
  attribution: MetaAttributionSetting;
}): MetaAdReportingSnapshotRecord["rows"] {
  const rows: MetaAdReportingSnapshotRecord["rows"] = [];
  for (const node of params.nodes) {
    const campaignId = typeof node["campaign_id"] === "string" ? node["campaign_id"] : undefined;
    const campaignName =
      typeof node["campaign_name"] === "string" ? node["campaign_name"] : undefined;
    const adSetId = typeof node["adset_id"] === "string" ? node["adset_id"] : undefined;
    const adSetName = typeof node["adset_name"] === "string" ? node["adset_name"] : undefined;
    const adId = typeof node["ad_id"] === "string" ? node["ad_id"] : undefined;
    const adName = typeof node["ad_name"] === "string" ? node["ad_name"] : undefined;

    const entityId =
      params.level === "campaign"
        ? (campaignId ?? "")
        : params.level === "adset"
          ? (adSetId ?? "")
          : (adId ?? "");
    const name =
      params.level === "campaign"
        ? (campaignName ?? campaignId ?? "Unnamed Campaign")
        : params.level === "adset"
          ? (adSetName ?? adSetId ?? "Unnamed Ad Set")
          : (adName ?? adId ?? "Unnamed Ad");

    if (!entityId) continue;

    rows.push({
      entityId,
      name,
      ...(campaignId ? { campaignId } : {}),
      ...(campaignName ? { campaignName } : {}),
      ...(adSetId ? { adSetId } : {}),
      ...(adSetName ? { adSetName } : {}),
      metrics: extractMetricsFromMetaInsightNode({
        node,
        currency: params.currency,
        attribution: params.attribution,
      }),
    });
  }
  return rows;
}

function buildDailyPointsFromMetaNodes(params: {
  nodes: Array<Record<string, unknown>>;
  currency: string;
  attribution: MetaAttributionSetting;
}): MetaAdReportingSnapshotRecord["dailyPoints"] {
  const byDate = new Map<
    string,
    {
      date: string;
      spendMinor: number;
      impressions: number;
      clicks: number;
      leads: number | null;
      purchases: number | null;
      metaAttributedRevenueMinor: number | null;
    }
  >();

  for (const node of params.nodes) {
    const date = typeof node["date_start"] === "string" ? node["date_start"].slice(0, 10) : "";
    if (!date) continue;
    const m = extractMetricsFromMetaInsightNode({
      node,
      currency: params.currency,
      attribution: params.attribution,
    });
    const prev = byDate.get(date) ?? {
      date,
      spendMinor: 0,
      impressions: 0,
      clicks: 0,
      leads: null,
      purchases: null,
      metaAttributedRevenueMinor: null,
    };

    if (m.spend.availability === "available" && m.spend.value !== null) {
      prev.spendMinor += m.spend.value;
    }
    if (m.impressions.availability === "available" && m.impressions.value !== null) {
      prev.impressions += m.impressions.value;
    }
    if (m.clicks.availability === "available" && m.clicks.value !== null) {
      prev.clicks += m.clicks.value;
    }
    if (m.leads.availability === "available" && m.leads.value !== null) {
      prev.leads = (prev.leads ?? 0) + m.leads.value;
    }
    if (m.purchases.availability === "available" && m.purchases.value !== null) {
      prev.purchases = (prev.purchases ?? 0) + m.purchases.value;
    }
    if (
      m.metaAttributedRevenue.availability === "available" &&
      m.metaAttributedRevenue.value !== null
    ) {
      prev.metaAttributedRevenueMinor =
        (prev.metaAttributedRevenueMinor ?? 0) + m.metaAttributedRevenue.value;
    }
    byDate.set(date, prev);
  }

  return Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date));
}

function buildSnapshotForPeriod(params: {
  userId: string;
  adAccount: MetaAdAccountRecord;
  level: MetaAdReportingLevel;
  dateStart: string;
  dateEnd: string;
  attribution: MetaAttributionSetting;
  levelNodes: Array<Record<string, unknown>>;
  accountNodes: Array<Record<string, unknown>>;
  dailyNodes: Array<Record<string, unknown>>;
  syncedAt: string;
}): MetaAdReportingSnapshotRecord {
  const attributionKey = getAttributionSettingKey(params.attribution);
  const accountNode = params.accountNodes[0];
  const accountLevelMetrics = accountNode
    ? extractMetricsFromMetaInsightNode({
        node: accountNode,
        currency: params.adAccount.currency,
        attribution: params.attribution,
      })
    : null;

  return {
    id: buildSnapshotId({
      userId: params.userId,
      adAccountId: params.adAccount.adAccountId,
      level: params.level,
      dateStart: params.dateStart,
      dateEnd: params.dateEnd,
      attributionKey,
    }),
    userId: params.userId,
    adAccountId: params.adAccount.adAccountId,
    level: params.level,
    dateStart: params.dateStart,
    dateEnd: params.dateEnd,
    attributionKey,
    attribution: params.attribution,
    currency: params.adAccount.currency,
    timezoneName: params.adAccount.timezoneName || "UTC",
    accountLevelMetrics,
    rows: parseSnapshotRowsFromMetaNodes({
      nodes: params.levelNodes,
      level: params.level,
      currency: params.adAccount.currency,
      attribution: params.attribution,
    }),
    dailyPoints: buildDailyPointsFromMetaNodes({
      nodes: params.dailyNodes,
      currency: params.adAccount.currency,
      attribution: params.attribution,
    }),
    syncedAt: params.syncedAt,
  };
}

function computeVerifiedPaystackReconciliation(params: {
  currency: string;
  timezoneName: string;
  dateStart: string;
  dateEnd: string;
  payments: Array<{
    orderNumber?: number | undefined;
    status: string;
    amountPaid: number;
    netSettlement: number;
    refundAmount: number;
    paidAt?: string | undefined;
    createdAt: string;
  }>;
  paidLeads: PaidLeadRecord[];
  campaigns: MetaCampaignEntity[];
  ads: MetaAdEntity[];
  summaryMetrics: MetaAdMetricsBundle;
  hasSyncedSnapshot: boolean;
  attributionLabel: string;
}): {
  summary: VerifiedPaystackReconciliationSummary;
  byCampaignId: Map<string, { orders: number; revenueMinor: number }>;
  byAdId: Map<string, { orders: number; revenueMinor: number }>;
  dailyRevenueMinorByDate: Map<string, number>;
} {
  const { currency, timezoneName, dateStart, dateEnd } = params;

  // Paid Lead attribution map: orderNumber -> { campaignId, adId }
  const orderAttribution = new Map<number, { campaignId?: string; adId?: string }>();
  for (const lead of params.paidLeads) {
    if (lead.orderNumber) {
      orderAttribution.set(lead.orderNumber, {
        ...(lead.campaignId ? { campaignId: lead.campaignId } : {}),
        ...(lead.adId ? { adId: lead.adId } : {}),
      });
    }
  }

  let storefrontConfirmedOrders = 0;
  let storefrontGrossMajor = 0;
  let storefrontNetMajor = 0;
  let storefrontRefundedMajor = 0;

  let adLinkedConfirmedOrders = 0;
  let adLinkedGrossMajor = 0;
  let adLinkedNetMajor = 0;
  let adLinkedRefundedMajor = 0;

  const byCampaignId = new Map<string, { orders: number; revenueMinor: number }>();
  const byAdId = new Map<string, { orders: number; revenueMinor: number }>();
  const dailyRevenueMinorByDate = new Map<string, number>();

  const paystackCurrency = "NGN";
  const sameCurrency = currency.toUpperCase() === paystackCurrency;

  for (const p of params.payments) {
    if (p.status !== "confirmed" && p.status !== "overpaid") continue;
    const ts = new Date(p.paidAt || p.createdAt);
    if (Number.isNaN(ts.getTime())) continue;
    const payDate = formatDateInTimeZone(ts, timezoneName);
    if (payDate < dateStart || payDate > dateEnd) continue;

    // Paystack PaymentRecord amounts are stored in Naira major units on storefront payments
    const grossMajor = Math.max(0, Number(p.amountPaid ?? 0));
    const refundedMajor = Math.max(0, Number(p.refundAmount ?? 0));
    const netMajor = Math.max(
      0,
      Number(p.netSettlement > 0 ? p.netSettlement - refundedMajor : grossMajor - refundedMajor),
    );
    const grossMinusRefundMajor = Math.max(0, grossMajor - refundedMajor);
    const grossMinor = majorBudgetToMinor(grossMinusRefundMajor, paystackCurrency);

    storefrontConfirmedOrders++;
    storefrontGrossMajor += grossMinusRefundMajor;
    storefrontNetMajor += netMajor;
    storefrontRefundedMajor += refundedMajor;
    dailyRevenueMinorByDate.set(payDate, (dailyRevenueMinorByDate.get(payDate) ?? 0) + grossMinor);

    const linked = p.orderNumber ? orderAttribution.get(p.orderNumber) : undefined;
    if (linked) {
      adLinkedConfirmedOrders++;
      adLinkedGrossMajor += grossMinusRefundMajor;
      adLinkedNetMajor += netMajor;
      adLinkedRefundedMajor += refundedMajor;

      if (linked.campaignId) {
        const cur = byCampaignId.get(linked.campaignId) ?? { orders: 0, revenueMinor: 0 };
        cur.orders += 1;
        cur.revenueMinor += grossMinor;
        byCampaignId.set(linked.campaignId, cur);
      }
      if (linked.adId) {
        const cur = byAdId.get(linked.adId) ?? { orders: 0, revenueMinor: 0 };
        cur.orders += 1;
        cur.revenueMinor += grossMinor;
        byAdId.set(linked.adId, cur);
      }
    }
  }

  const adLinkedGrossMinor = majorBudgetToMinor(adLinkedGrossMajor, paystackCurrency);
  const adLinkedNetSettlementMinor = majorBudgetToMinor(adLinkedNetMajor, paystackCurrency);
  const adLinkedRefundedMinor = majorBudgetToMinor(adLinkedRefundedMajor, paystackCurrency);

  const storefrontGrossMinor = majorBudgetToMinor(storefrontGrossMajor, paystackCurrency);
  const storefrontNetSettlementMinor = majorBudgetToMinor(storefrontNetMajor, paystackCurrency);
  const storefrontRefundedMinor = majorBudgetToMinor(storefrontRefundedMajor, paystackCurrency);

  const spendVal = params.summaryMetrics.spend;
  const computeVerifiedRoas = (verifiedMinor: number) => {
    if (!sameCurrency) {
      return unavailableMetric(
        "unavailable",
        `Paystack revenue is collected in ${paystackCurrency} while this Ad Account bills in ${currency}; FX-adjusted ROAS is omitted.`,
      );
    }
    if (
      !params.hasSyncedSnapshot ||
      spendVal.availability !== "available" ||
      spendVal.value === null
    ) {
      return unavailableMetric("unavailable", "Requires synchronized Meta spend for this period.");
    }
    if (spendVal.value === 0) {
      return unavailableMetric("zero_denominator", "Ad spend is 0 in this period.");
    }
    return availableMetric(Number((verifiedMinor / spendVal.value).toFixed(4)));
  };

  return {
    summary: {
      currency,
      paystackCurrency,
      timezoneName,
      dateStart,
      dateEnd,
      adLinkedConfirmedOrders,
      adLinkedGrossMinor,
      adLinkedNetSettlementMinor,
      adLinkedRefundedMinor,
      storefrontConfirmedOrders,
      storefrontGrossMinor,
      storefrontNetSettlementMinor,
      storefrontRefundedMinor,
      adLinkedPaystackRoas: computeVerifiedRoas(adLinkedNetSettlementMinor),
      storefrontPaystackRoas: computeVerifiedRoas(storefrontNetSettlementMinor),
      metaAttributedPurchases: params.summaryMetrics.purchases,
      metaAttributedRevenueMinor: params.summaryMetrics.metaAttributedRevenue,
      metaReportedRoas: params.summaryMetrics.roas,
      attributionNotice: sameCurrency
        ? `Meta-attributed purchases & ROAS use Meta's ${params.attributionLabel} attribution model (which can include cross-device and view-through conversions). Verified Paystack totals come strictly from Paystack-confirmed transactions minus confirmed refunds inside ${timezoneName} (${dateStart} to ${dateEnd}).`
        : `Meta-attributed metrics use ${currency} under Meta's ${params.attributionLabel} attribution model. Verified Paystack totals are recorded in ${paystackCurrency} strictly from Paystack-confirmed transactions minus refunds inside ${timezoneName}; cross-currency Paystack ROAS is omitted to prevent currency distortion.`,
    },
    byCampaignId,
    byAdId,
    dailyRevenueMinorByDate,
  };
}

function buildRowsFromSnapshotOrWorkspace(params: {
  snapshot: MetaAdReportingSnapshotRecord | null;
  comparisonSnapshot: MetaAdReportingSnapshotRecord | null;
  level: MetaAdReportingLevel;
  currency: string;
  campaigns: MetaCampaignEntity[];
  adSets: MetaAdSetEntity[];
  ads: MetaAdEntity[];
  campaignFilterId?: string | undefined;
  adSetFilterId?: string | undefined;
  paystackByCampaign: Map<string, { orders: number; revenueMinor: number }>;
  paystackByAd: Map<string, { orders: number; revenueMinor: number }>;
}): MetaAdReportingRow[] {
  const { snapshot, comparisonSnapshot, level, currency } = params;

  const localCampByMetaId = new Map<string, MetaCampaignEntity>();
  const localCampById = new Map<string, MetaCampaignEntity>();
  for (const c of params.campaigns) {
    localCampById.set(c.id, c);
    if (c.metaCampaignId) localCampByMetaId.set(c.metaCampaignId, c);
  }

  const localSetByMetaId = new Map<string, MetaAdSetEntity>();
  const localSetById = new Map<string, MetaAdSetEntity>();
  for (const s of params.adSets) {
    localSetById.set(s.id, s);
    if (s.metaAdSetId) localSetByMetaId.set(s.metaAdSetId, s);
  }

  const localAdByMetaId = new Map<string, MetaAdEntity>();
  for (const a of params.ads) {
    if (a.metaAdId) localAdByMetaId.set(a.metaAdId, a);
  }

  const prevByEntityId = new Map<string, MetaAdMetricsBundle>();
  if (comparisonSnapshot) {
    for (const pr of comparisonSnapshot.rows) {
      prevByEntityId.set(pr.entityId, pr.metrics);
    }
  }

  const rows: MetaAdReportingRow[] = [];
  const seenEntityIds = new Set<string>();

  if (snapshot) {
    for (const sr of snapshot.rows) {
      seenEntityIds.add(sr.entityId);
      const localCamp =
        level === "campaign"
          ? localCampByMetaId.get(sr.entityId)
          : sr.campaignId
            ? localCampByMetaId.get(sr.campaignId)
            : undefined;
      const localSet =
        level === "adset"
          ? localSetByMetaId.get(sr.entityId)
          : sr.adSetId
            ? localSetByMetaId.get(sr.adSetId)
            : undefined;
      const localAd = level === "ad" ? localAdByMetaId.get(sr.entityId) : undefined;

      const effectiveCampaignId = sr.campaignId ?? localCamp?.metaCampaignId ?? localCamp?.id;
      const effectiveAdSetId = sr.adSetId ?? localSet?.metaAdSetId ?? localSet?.id;

      if (
        params.campaignFilterId &&
        effectiveCampaignId !== params.campaignFilterId &&
        localCamp?.id !== params.campaignFilterId
      ) {
        continue;
      }
      if (
        params.adSetFilterId &&
        effectiveAdSetId !== params.adSetFilterId &&
        localSet?.id !== params.adSetFilterId
      ) {
        continue;
      }

      const prevMetrics = prevByEntityId.get(sr.entityId) ?? null;
      const paystackStats =
        level === "ad"
          ? (params.paystackByAd.get(sr.entityId) ?? { orders: 0, revenueMinor: 0 })
          : level === "campaign"
            ? (params.paystackByCampaign.get(sr.entityId) ?? { orders: 0, revenueMinor: 0 })
            : { orders: 0, revenueMinor: 0 };

      rows.push({
        entityId: sr.entityId,
        localEntityId: localCamp?.id ?? localSet?.id ?? localAd?.id,
        level,
        name: sr.name,
        status: localAd?.status ?? localSet?.status ?? localCamp?.status ?? "ACTIVE",
        effectiveStatus:
          localAd?.effectiveStatus ?? localSet?.effectiveStatus ?? localCamp?.effectiveStatus,
        campaignId: effectiveCampaignId,
        campaignName: sr.campaignName ?? localCamp?.name,
        adSetId: effectiveAdSetId,
        adSetName: sr.adSetName ?? localSet?.name,
        currency,
        metrics: sr.metrics,
        previousMetrics: prevMetrics,
        deltas: computeBundleDeltas(sr.metrics, prevMetrics),
        verifiedPaystackOrders: paystackStats.orders,
        verifiedPaystackRevenueMinor: paystackStats.revenueMinor,
      });
    }
  }

  // Include local Meta-linked entities that had 0 delivery or weren't in an unsynced period
  const unlinkedFallback = createEmptyMetricsBundle(
    "unavailable",
    "Sync Live Insights to fetch Meta performance metrics for this period.",
  );
  const zeroDeliveryMetrics: MetaAdMetricsBundle = snapshot
    ? {
        spend: availableMetric(0),
        impressions: availableMetric(0),
        reach: availableMetric(0),
        clicks: availableMetric(0),
        ctr: unavailableMetric("zero_denominator", "0 impressions recorded."),
        cpc: unavailableMetric("zero_denominator", "0 clicks recorded."),
        cpm: unavailableMetric("zero_denominator", "0 impressions recorded."),
        leads: availableMetric(0),
        purchases: availableMetric(0),
        roas: unavailableMetric("zero_denominator", "Amount spent is 0."),
        metaAttributedRevenue: availableMetric(0),
      }
    : unlinkedFallback;

  if (level === "campaign") {
    for (const c of params.campaigns) {
      const key = c.metaCampaignId || c.id;
      if (seenEntityIds.has(key)) continue;
      if (
        params.campaignFilterId &&
        c.id !== params.campaignFilterId &&
        key !== params.campaignFilterId
      ) {
        continue;
      }
      const prevMetrics = prevByEntityId.get(key) ?? null;
      const metrics = c.metaCampaignId
        ? zeroDeliveryMetrics
        : createEmptyMetricsBundle("unavailable", "Campaign does not have a Meta remote ID yet.");
      const paystackStats = c.metaCampaignId
        ? (params.paystackByCampaign.get(c.metaCampaignId) ?? { orders: 0, revenueMinor: 0 })
        : { orders: 0, revenueMinor: 0 };
      rows.push({
        entityId: key,
        localEntityId: c.id,
        level: "campaign",
        name: c.name,
        status: c.status,
        effectiveStatus: c.effectiveStatus,
        campaignId: key,
        campaignName: c.name,
        currency,
        metrics,
        previousMetrics: prevMetrics,
        deltas: computeBundleDeltas(metrics, prevMetrics),
        verifiedPaystackOrders: paystackStats.orders,
        verifiedPaystackRevenueMinor: paystackStats.revenueMinor,
      });
    }
  } else if (level === "adset") {
    for (const s of params.adSets) {
      const key = s.metaAdSetId || s.id;
      if (seenEntityIds.has(key)) continue;
      const parentCamp = localCampById.get(s.campaignId);
      const parentMetaId = parentCamp?.metaCampaignId ?? s.campaignId;
      if (
        params.campaignFilterId &&
        s.campaignId !== params.campaignFilterId &&
        parentMetaId !== params.campaignFilterId
      ) {
        continue;
      }
      if (params.adSetFilterId && s.id !== params.adSetFilterId && key !== params.adSetFilterId) {
        continue;
      }
      const prevMetrics = prevByEntityId.get(key) ?? null;
      const metrics = s.metaAdSetId
        ? zeroDeliveryMetrics
        : createEmptyMetricsBundle("unavailable", "Ad Set does not have a Meta remote ID yet.");
      rows.push({
        entityId: key,
        localEntityId: s.id,
        level: "adset",
        name: s.name,
        status: s.status,
        effectiveStatus: s.effectiveStatus,
        campaignId: parentMetaId,
        campaignName: parentCamp?.name,
        adSetId: key,
        adSetName: s.name,
        currency,
        metrics,
        previousMetrics: prevMetrics,
        deltas: computeBundleDeltas(metrics, prevMetrics),
        verifiedPaystackOrders: 0,
        verifiedPaystackRevenueMinor: 0,
      });
    }
  } else {
    for (const a of params.ads) {
      const key = a.metaAdId || a.id;
      if (seenEntityIds.has(key)) continue;
      const parentCamp = localCampById.get(a.campaignId);
      const parentSet = localSetById.get(a.adSetId);
      const parentCampMetaId = parentCamp?.metaCampaignId ?? a.campaignId;
      const parentSetMetaId = parentSet?.metaAdSetId ?? a.adSetId;
      if (
        params.campaignFilterId &&
        a.campaignId !== params.campaignFilterId &&
        parentCampMetaId !== params.campaignFilterId
      ) {
        continue;
      }
      if (
        params.adSetFilterId &&
        a.adSetId !== params.adSetFilterId &&
        parentSetMetaId !== params.adSetFilterId
      ) {
        continue;
      }
      const prevMetrics = prevByEntityId.get(key) ?? null;
      const metrics = a.metaAdId
        ? zeroDeliveryMetrics
        : createEmptyMetricsBundle("unavailable", "Ad does not have a Meta remote ID yet.");
      const paystackStats = a.metaAdId
        ? (params.paystackByAd.get(a.metaAdId) ?? { orders: 0, revenueMinor: 0 })
        : { orders: 0, revenueMinor: 0 };
      rows.push({
        entityId: key,
        localEntityId: a.id,
        level: "ad",
        name: a.name,
        status: a.status,
        effectiveStatus: a.effectiveStatus,
        campaignId: parentCampMetaId,
        campaignName: parentCamp?.name,
        adSetId: parentSetMetaId,
        adSetName: parentSet?.name,
        currency,
        metrics,
        previousMetrics: prevMetrics,
        deltas: computeBundleDeltas(metrics, prevMetrics),
        verifiedPaystackOrders: paystackStats.orders,
        verifiedPaystackRevenueMinor: paystackStats.revenueMinor,
      });
    }
  }

  return rows.sort((a, b) => {
    const sa = a.metrics.spend.availability === "available" ? (a.metrics.spend.value ?? 0) : -1;
    const sb = b.metrics.spend.availability === "available" ? (b.metrics.spend.value ?? 0) : -1;
    if (sb !== sa) return sb - sa;
    return a.name.localeCompare(b.name);
  });
}

function assembleReportingWorkspaceResponse(params: {
  adAccount: MetaAdAccountRecord | null;
  options: MetaAdReportingRequestOptions;
  resolvedWindows: ReturnType<typeof resolveReportingDateWindows>;
  attribution: MetaAttributionSetting;
  primarySnapshot: MetaAdReportingSnapshotRecord | null;
  comparisonSnapshot: MetaAdReportingSnapshotRecord | null;
  source: "meta_historical_snapshot" | "live_meta_sync" | "unsynced";
  allSnapshots: MetaAdHistoricalSnapshotSummary[];
  campaigns: MetaCampaignEntity[];
  adSets: MetaAdSetEntity[];
  ads: MetaAdEntity[];
  paidLeads: PaidLeadRecord[];
  payments: Array<{
    orderNumber?: number | undefined;
    status: string;
    amountPaid: number;
    netSettlement: number;
    refundAmount: number;
    paidAt?: string | undefined;
    createdAt: string;
  }>;
}): MetaAdReportingWorkspaceResponse {
  const currency = params.adAccount?.currency || "NGN";
  const attributionLabel = formatAttributionSettingLabel(params.attribution);
  const attributionWindows = toMetaAttributionWindowsParam(params.attribution);

  // If filtered to a subset (campaignFilterId/adSetFilterId), compute summary from filtered rows without reusing full account Reach
  const isFiltered = Boolean(params.options.campaignId || params.options.adSetId);

  const prePaystack = computeVerifiedPaystackReconciliation({
    currency,
    timezoneName: params.resolvedWindows.timezoneName,
    dateStart: params.resolvedWindows.dateStart,
    dateEnd: params.resolvedWindows.dateEnd,
    payments: params.payments,
    paidLeads: params.paidLeads,
    campaigns: params.campaigns,
    ads: params.ads,
    summaryMetrics: createEmptyMetricsBundle("unavailable"),
    hasSyncedSnapshot: Boolean(params.primarySnapshot),
    attributionLabel,
  });

  const rows = params.adAccount
    ? buildRowsFromSnapshotOrWorkspace({
        snapshot: params.primarySnapshot,
        comparisonSnapshot: params.comparisonSnapshot,
        level: params.options.level,
        currency,
        campaigns: params.campaigns,
        adSets: params.adSets,
        ads: params.ads,
        campaignFilterId: params.options.campaignId,
        adSetFilterId: params.options.adSetId,
        paystackByCampaign: prePaystack.byCampaignId,
        paystackByAd: prePaystack.byAdId,
      })
    : [];

  let summary: MetaAdMetricsBundle;
  if (!params.primarySnapshot) {
    summary = createEmptyMetricsBundle(
      "unavailable",
      "Sync Live Insights to load verified Meta performance metrics for this period.",
    );
  } else if (!isFiltered && params.primarySnapshot.accountLevelMetrics) {
    summary = params.primarySnapshot.accountLevelMetrics;
  } else {
    summary = aggregateMetricsBundles(rows.map((r) => r.metrics));
  }

  let previousSummary: MetaAdMetricsBundle | null = null;
  if (
    params.resolvedWindows.compareStart &&
    params.resolvedWindows.compareEnd &&
    params.comparisonSnapshot
  ) {
    if (!isFiltered && params.comparisonSnapshot.accountLevelMetrics) {
      previousSummary = params.comparisonSnapshot.accountLevelMetrics;
    } else {
      const compRows = params.comparisonSnapshot.rows.filter((r) => {
        if (
          params.options.campaignId &&
          r.campaignId !== params.options.campaignId &&
          r.entityId !== params.options.campaignId
        ) {
          return false;
        }
        if (
          params.options.adSetId &&
          r.adSetId !== params.options.adSetId &&
          r.entityId !== params.options.adSetId
        ) {
          return false;
        }
        return true;
      });
      previousSummary = aggregateMetricsBundles(compRows.map((r) => r.metrics));
    }
  }

  const reconciliation = computeVerifiedPaystackReconciliation({
    currency,
    timezoneName: params.resolvedWindows.timezoneName,
    dateStart: params.resolvedWindows.dateStart,
    dateEnd: params.resolvedWindows.dateEnd,
    payments: params.payments,
    paidLeads: params.paidLeads,
    campaigns: params.campaigns,
    ads: params.ads,
    summaryMetrics: summary,
    hasSyncedSnapshot: Boolean(params.primarySnapshot),
    attributionLabel,
  });

  const dailySeries: MetaAdDailyTrendPoint[] = (params.primarySnapshot?.dailyPoints ?? []).map(
    (pt) => ({
      ...pt,
      verifiedPaystackRevenueMinor: reconciliation.dailyRevenueMinorByDate.get(pt.date) ?? 0,
    }),
  );

  return {
    ok: true,
    adAccount: params.adAccount
      ? {
          adAccountId: params.adAccount.adAccountId,
          name: params.adAccount.name,
          currency: params.adAccount.currency,
          timezoneName: params.adAccount.timezoneName || "UTC",
          accountStatus: params.adAccount.accountStatus,
        }
      : null,
    query: {
      adAccountId: params.adAccount?.adAccountId || params.options.adAccountId || "",
      level: params.options.level,
      datePreset: params.options.datePreset,
      dateStart: params.resolvedWindows.dateStart,
      dateEnd: params.resolvedWindows.dateEnd,
      timezoneName: params.resolvedWindows.timezoneName,
      comparisonMode: params.options.comparisonMode,
      compareStart: params.resolvedWindows.compareStart,
      compareEnd: params.resolvedWindows.compareEnd,
      attribution: params.attribution,
      attributionLabel,
      attributionWindows,
    },
    snapshotStatus: {
      hasSyncedSnapshot: Boolean(params.primarySnapshot),
      syncedAt: params.primarySnapshot?.syncedAt ?? null,
      source: params.source,
      comparisonSynced: Boolean(params.comparisonSnapshot),
    },
    summary,
    previousSummary,
    deltas: computeBundleDeltas(summary, previousSummary),
    rows,
    dailySeries,
    reconciliation: reconciliation.summary,
    metricDefinitions: META_AD_REPORTING_METRIC_DEFINITIONS,
    historicalSnapshots: params.allSnapshots,
  };
}

export async function getMetaAdReportingWorkspace(params: {
  userId: string;
  options: MetaAdReportingRequestOptions;
}): Promise<
  | { ok: true; report: MetaAdReportingWorkspaceResponse }
  | { ok: false; statusCode: number; error: string }
> {
  const [workspace, paidLeads, paymentsWs] = await Promise.all([
    getAdsWorkspaceForUser(params.userId),
    listPaidLeadsForUser(params.userId),
    getTenantPaymentsWorkspace(params.userId),
  ]);

  const targetAccount = selectTargetAdAccount(workspace.adAccounts, params.options.adAccountId);
  if (params.options.adAccountId && !targetAccount) {
    return {
      ok: false,
      statusCode: 403,
      error: "Selected Meta Ad Account is not connected to this merchant workspace.",
    };
  }

  const attribution: MetaAttributionSetting = {
    clickWindow: params.options.clickWindow,
    viewWindow: params.options.viewWindow,
  };
  const attributionKey = getAttributionSettingKey(attribution);
  const resolvedWindows = resolveReportingDateWindows({
    datePreset: params.options.datePreset,
    since: params.options.since,
    until: params.options.until,
    comparisonMode: params.options.comparisonMode,
    compareSince: params.options.compareSince,
    compareUntil: params.options.compareUntil,
    timezoneName: targetAccount?.timezoneName,
    nowMs: params.options.nowMs,
  });

  const snapshots = targetAccount
    ? await listAdReportingSnapshots(params.userId, targetAccount.adAccountId)
    : [];

  const primarySnapshot =
    snapshots.find(
      (s) =>
        s.level === params.options.level &&
        s.dateStart === resolvedWindows.dateStart &&
        s.dateEnd === resolvedWindows.dateEnd &&
        s.attributionKey === attributionKey,
    ) ?? null;

  const comparisonSnapshot =
    resolvedWindows.compareStart && resolvedWindows.compareEnd
      ? (snapshots.find(
          (s) =>
            s.level === params.options.level &&
            s.dateStart === resolvedWindows.compareStart &&
            s.dateEnd === resolvedWindows.compareEnd &&
            s.attributionKey === attributionKey,
        ) ?? null)
      : null;

  const acctCampaigns = targetAccount
    ? workspace.campaigns.filter((c) => c.adAccountId === targetAccount.adAccountId)
    : [];
  const acctSets = targetAccount
    ? workspace.adSets.filter((s) => s.adAccountId === targetAccount.adAccountId)
    : [];
  const acctAds = targetAccount
    ? workspace.ads.filter((a) => a.adAccountId === targetAccount.adAccountId)
    : [];

  const historicalSnapshots: MetaAdHistoricalSnapshotSummary[] = snapshots.map((s) => ({
    snapshotId: s.id,
    adAccountId: s.adAccountId,
    level: s.level,
    dateStart: s.dateStart,
    dateEnd: s.dateEnd,
    attributionKey: s.attributionKey,
    attributionLabel: formatAttributionSettingLabel(s.attribution),
    currency: s.currency,
    timezoneName: s.timezoneName,
    rowCount: s.rows.length,
    totalSpendMinor:
      s.accountLevelMetrics?.spend.availability === "available"
        ? (s.accountLevelMetrics.spend.value ?? 0)
        : s.rows.reduce(
            (acc, r) =>
              acc +
              (r.metrics.spend.availability === "available" ? (r.metrics.spend.value ?? 0) : 0),
            0,
          ),
    syncedAt: s.syncedAt,
  }));

  const report = assembleReportingWorkspaceResponse({
    adAccount: targetAccount,
    options: params.options,
    resolvedWindows,
    attribution,
    primarySnapshot,
    comparisonSnapshot,
    source: primarySnapshot ? "meta_historical_snapshot" : "unsynced",
    allSnapshots: historicalSnapshots,
    campaigns: acctCampaigns,
    adSets: acctSets,
    ads: acctAds,
    paidLeads,
    payments: Object.values(paymentsWs.transactions),
  });

  return { ok: true, report };
}

export async function syncMetaAdReportingSnapshots(params: {
  userId: string;
  options: MetaAdReportingRequestOptions;
}): Promise<
  | {
      ok: true;
      report: MetaAdReportingWorkspaceResponse;
    }
  | {
      ok: false;
      statusCode: number;
      error: string;
      structuredError?: ReturnType<typeof buildStructuredMetaError> | undefined;
    }
> {
  const [workspace, overview, paidLeads, paymentsWs] = await Promise.all([
    getAdsWorkspaceForUser(params.userId),
    getTenantMetaConnectionsOverview(params.userId),
    listPaidLeadsForUser(params.userId),
    getTenantPaymentsWorkspace(params.userId),
  ]);

  const targetAccount = selectTargetAdAccount(workspace.adAccounts, params.options.adAccountId);
  if (!targetAccount) {
    return {
      ok: false,
      statusCode: 403,
      error: "No authorized Meta Ad Account is connected to this merchant workspace.",
      structuredError: buildStructuredMetaError(
        "ASSET_NOT_AUTHORIZED",
        "Ad Account not connected.",
        "Connect an Ad Account under Settings or Ads Manager → Ad Accounts.",
      ),
    };
  }

  const token = await resolveAdAccountVaultToken(
    params.userId,
    targetAccount.adAccountId,
    overview.assets,
  );
  if (!token) {
    return {
      ok: false,
      statusCode: 401,
      error: `No active Meta OAuth token stored for ${targetAccount.name}. Reconnect Meta to synchronize advertising reports.`,
      structuredError: buildStructuredMetaError(
        "ASSET_NOT_AUTHORIZED",
        "Missing Meta Marketing API token.",
        "Reconnect your Meta account before syncing live Insights.",
      ),
    };
  }

  // Enforce ads_read scope if grants exist
  if (overview.grants.length > 0) {
    const hasAdsRead = overview.grants.some(
      (g) => g.grantedScopes.includes("ads_read") || g.grantedScopes.includes("ads_management"),
    );
    if (!hasAdsRead) {
      return {
        ok: false,
        statusCode: 403,
        error: "Missing required Meta ads_read permission to retrieve Marketing API reporting.",
        structuredError: buildStructuredMetaError(
          "MISSING_SCOPE",
          "Missing ads_read scope.",
          "Reconnect Meta with ads_read permission.",
          { requiredScopes: ["ads_read"] },
        ),
      };
    }
  }

  const attribution: MetaAttributionSetting = {
    clickWindow: params.options.clickWindow,
    viewWindow: params.options.viewWindow,
  };
  const resolvedWindows = resolveReportingDateWindows({
    datePreset: params.options.datePreset,
    since: params.options.since,
    until: params.options.until,
    comparisonMode: params.options.comparisonMode,
    compareSince: params.options.compareSince,
    compareUntil: params.options.compareUntil,
    timezoneName: targetAccount.timezoneName,
    nowMs: params.options.nowMs,
  });

  const actId = toGraphActId(targetAccount.adAccountId);
  const [primaryLevelRes, primaryAccountRes, primaryDailyRes] = await Promise.all([
    fetchMetaInsightsSlice({
      actId,
      token,
      level: params.options.level,
      since: resolvedWindows.dateStart,
      until: resolvedWindows.dateEnd,
      attribution,
    }),
    fetchMetaInsightsSlice({
      actId,
      token,
      level: "account",
      since: resolvedWindows.dateStart,
      until: resolvedWindows.dateEnd,
      attribution,
    }),
    fetchMetaInsightsSlice({
      actId,
      token,
      level: "account",
      since: resolvedWindows.dateStart,
      until: resolvedWindows.dateEnd,
      attribution,
      timeIncrement: "1",
    }),
  ]);

  if (!primaryLevelRes.ok) {
    return {
      ok: false,
      statusCode: primaryLevelRes.statusCode,
      error: `Meta Insights sync failed: ${primaryLevelRes.error}`,
      structuredError: buildStructuredMetaError(
        primaryLevelRes.statusCode === 429 ? "RATE_LIMIT" : "PROVIDER_UNAVAILABLE",
        primaryLevelRes.error,
        "Verify Ad Account permissions and retry synchronizing Insights.",
      ),
    };
  }

  const syncedAt = new Date().toISOString();
  const primarySnapshot = buildSnapshotForPeriod({
    userId: params.userId,
    adAccount: targetAccount,
    level: params.options.level,
    dateStart: resolvedWindows.dateStart,
    dateEnd: resolvedWindows.dateEnd,
    attribution,
    levelNodes: primaryLevelRes.nodes,
    accountNodes: primaryAccountRes.ok ? primaryAccountRes.nodes : [],
    dailyNodes: primaryDailyRes.ok ? primaryDailyRes.nodes : [],
    syncedAt,
  });
  await saveAdReportingSnapshot(params.userId, primarySnapshot);

  let comparisonSnapshot: MetaAdReportingSnapshotRecord | null = null;
  if (resolvedWindows.compareStart && resolvedWindows.compareEnd) {
    const [compLevelRes, compAccountRes] = await Promise.all([
      fetchMetaInsightsSlice({
        actId,
        token,
        level: params.options.level,
        since: resolvedWindows.compareStart,
        until: resolvedWindows.compareEnd,
        attribution,
      }),
      fetchMetaInsightsSlice({
        actId,
        token,
        level: "account",
        since: resolvedWindows.compareStart,
        until: resolvedWindows.compareEnd,
        attribution,
      }),
    ]);

    if (compLevelRes.ok) {
      comparisonSnapshot = buildSnapshotForPeriod({
        userId: params.userId,
        adAccount: targetAccount,
        level: params.options.level,
        dateStart: resolvedWindows.compareStart,
        dateEnd: resolvedWindows.compareEnd,
        attribution,
        levelNodes: compLevelRes.nodes,
        accountNodes: compAccountRes.ok ? compAccountRes.nodes : [],
        dailyNodes: [],
        syncedAt,
      });
      await saveAdReportingSnapshot(params.userId, comparisonSnapshot);
    }
  }

  const allStored = await listAdReportingSnapshots(params.userId, targetAccount.adAccountId);
  const acctCampaigns = workspace.campaigns.filter(
    (c) => c.adAccountId === targetAccount.adAccountId,
  );
  const acctSets = workspace.adSets.filter((s) => s.adAccountId === targetAccount.adAccountId);
  const acctAds = workspace.ads.filter((a) => a.adAccountId === targetAccount.adAccountId);

  const historicalSnapshots: MetaAdHistoricalSnapshotSummary[] = allStored.map((s) => ({
    snapshotId: s.id,
    adAccountId: s.adAccountId,
    level: s.level,
    dateStart: s.dateStart,
    dateEnd: s.dateEnd,
    attributionKey: s.attributionKey,
    attributionLabel: formatAttributionSettingLabel(s.attribution),
    currency: s.currency,
    timezoneName: s.timezoneName,
    rowCount: s.rows.length,
    totalSpendMinor:
      s.accountLevelMetrics?.spend.availability === "available"
        ? (s.accountLevelMetrics.spend.value ?? 0)
        : s.rows.reduce(
            (acc, r) =>
              acc +
              (r.metrics.spend.availability === "available" ? (r.metrics.spend.value ?? 0) : 0),
            0,
          ),
    syncedAt: s.syncedAt,
  }));

  const report = assembleReportingWorkspaceResponse({
    adAccount: targetAccount,
    options: params.options,
    resolvedWindows,
    attribution,
    primarySnapshot,
    comparisonSnapshot,
    source: "live_meta_sync",
    allSnapshots: historicalSnapshots,
    campaigns: acctCampaigns,
    adSets: acctSets,
    ads: acctAds,
    paidLeads,
    payments: Object.values(paymentsWs.transactions),
  });

  return { ok: true, report };
}
