import { z } from "zod";
import { formatAdCurrencyMinor, majorBudgetToMinor, minorBudgetToMajor } from "./meta-capabilities";

export type MetaAdReportingLevel = "campaign" | "adset" | "ad";

export type MetaAdReportingDatePreset =
  | "today"
  | "yesterday"
  | "last_7d"
  | "last_14d"
  | "last_30d"
  | "this_month"
  | "last_month"
  | "custom";

export type MetaAdComparisonMode = "previous_period" | "custom" | "none";

export type MetaAttributionClickWindow = "1d_click" | "7d_click" | "28d_click";
export type MetaAttributionViewWindow = "none" | "1d_view" | "7d_view";

export interface MetaAttributionSetting {
  clickWindow: MetaAttributionClickWindow;
  viewWindow: MetaAttributionViewWindow;
}

export type MetaAdMetricKey =
  | "spend"
  | "impressions"
  | "reach"
  | "clicks"
  | "ctr"
  | "cpc"
  | "cpm"
  | "leads"
  | "purchases"
  | "roas";

export type MetaAdMetricAvailability =
  "available" | "zero_denominator" | "unavailable" | "privacy_suppressed" | "not_configured";

export interface MetaAdMetricValue {
  value: number | null;
  availability: MetaAdMetricAvailability;
  reason?: string | undefined;
}

export interface MetaAdReportingMetricDefinition {
  key: MetaAdMetricKey;
  label: string;
  purpose: string;
  unit: "currency_minor" | "count" | "percentage" | "ratio";
  metaField: string;
  formula: string;
  attributionDependent: boolean;
  unavailableRule: string;
}

export const META_AD_REPORTING_METRIC_DEFINITIONS: readonly MetaAdReportingMetricDefinition[] = [
  {
    key: "spend",
    label: "Amount spent",
    purpose: "Actual advertising expenditure",
    unit: "currency_minor",
    metaField: "spend (converted to Ad Account minor units)",
    formula: "Direct Meta Graph API spend in Ad Account currency & timezone",
    attributionDependent: false,
    unavailableRule:
      "Unavailable until Meta Insights have been synchronized for the selected period.",
  },
  {
    key: "impressions",
    label: "Impressions",
    purpose: "Advertisement display count",
    unit: "count",
    metaField: "impressions",
    formula: "Total times ads appeared on screen in the period",
    attributionDependent: false,
    unavailableRule: "Unavailable when Meta Insights omit impression records.",
  },
  {
    key: "reach",
    label: "Reach",
    purpose: "Audience reached",
    unit: "count",
    metaField: "reach (account/object deduplicated)",
    formula: "Estimated unique people who saw your ads at least once",
    attributionDependent: false,
    unavailableRule:
      "Unavailable when below Meta privacy threshold or when summing non-deduplicated rows/days without a period total from Meta.",
  },
  {
    key: "clicks",
    label: "Clicks",
    purpose: "Advertisement interactions",
    unit: "count",
    metaField: "clicks (all clicks)",
    formula: "Total clicks including link clicks, post reactions, comments, shares, and saves",
    attributionDependent: false,
    unavailableRule: "Unavailable when Meta Insights have not been synced.",
  },
  {
    key: "ctr",
    label: "CTR",
    purpose: "Click-through rate",
    unit: "percentage",
    metaField: "ctr / (clicks ÷ impressions × 100)",
    formula: "(Clicks ÷ Impressions) × 100",
    attributionDependent: false,
    unavailableRule:
      "Marked unavailable (Needs volume) when Impressions = 0 rather than coercing to 0%.",
  },
  {
    key: "cpc",
    label: "CPC",
    purpose: "Cost per click",
    unit: "currency_minor",
    metaField: "cpc / (spend ÷ clicks)",
    formula: "Amount spent ÷ Clicks in Ad Account currency",
    attributionDependent: false,
    unavailableRule: "Marked unavailable (Needs volume) when Clicks = 0.",
  },
  {
    key: "cpm",
    label: "CPM",
    purpose: "Cost per thousand impressions",
    unit: "currency_minor",
    metaField: "cpm / (spend ÷ impressions × 1,000)",
    formula: "(Amount spent ÷ Impressions) × 1,000 in Ad Account currency",
    attributionDependent: false,
    unavailableRule: "Marked unavailable (Needs volume) when Impressions = 0.",
  },
  {
    key: "leads",
    label: "Leads",
    purpose: "Attributed lead generation",
    unit: "count",
    metaField: "actions[lead / fb_pixel_lead / lead_grouped]",
    formula: "Attributed lead actions summed over active click & view attribution windows",
    attributionDependent: true,
    unavailableRule:
      "Marked Not configured / Unavailable when Meta returns no actions payload or attribution data for the asset.",
  },
  {
    key: "purchases",
    label: "Purchases",
    purpose: "Eligible attributed purchases",
    unit: "count",
    metaField: "actions[omni_purchase / fb_pixel_purchase / purchase]",
    formula:
      "Meta-attributed purchase events under active attribution settings (distinct from Paystack settlements)",
    attributionDependent: true,
    unavailableRule:
      "Marked Not configured / Unavailable when Meta pixel/CAPI purchase tracking is omitted or unreturned.",
  },
  {
    key: "roas",
    label: "ROAS",
    purpose: "Return on advertising spend",
    unit: "ratio",
    metaField: "purchase_roas / (action_values[purchase] ÷ spend)",
    formula: "Meta-attributed purchase conversion value ÷ Amount spent",
    attributionDependent: true,
    unavailableRule:
      "Marked unavailable when Amount spent = 0 or Meta conversion value is unconfigured.",
  },
] as const;

export const META_ATTRIBUTION_PRESETS: ReadonlyArray<{
  id: string;
  label: string;
  shortLabel: string;
  setting: MetaAttributionSetting;
}> = [
  {
    id: "7d_click__1d_view",
    label: "7-day click or 1-day view (Meta default)",
    shortLabel: "7d click · 1d view",
    setting: { clickWindow: "7d_click", viewWindow: "1d_view" },
  },
  {
    id: "1d_click__1d_view",
    label: "1-day click or 1-day view",
    shortLabel: "1d click · 1d view",
    setting: { clickWindow: "1d_click", viewWindow: "1d_view" },
  },
  {
    id: "7d_click__none",
    label: "7-day click only",
    shortLabel: "7d click",
    setting: { clickWindow: "7d_click", viewWindow: "none" },
  },
  {
    id: "1d_click__none",
    label: "1-day click only",
    shortLabel: "1d click",
    setting: { clickWindow: "1d_click", viewWindow: "none" },
  },
  {
    id: "28d_click__1d_view",
    label: "28-day click or 1-day view",
    shortLabel: "28d click · 1d view",
    setting: { clickWindow: "28d_click", viewWindow: "1d_view" },
  },
];

export const DEFAULT_META_ATTRIBUTION: MetaAttributionSetting = {
  clickWindow: "7d_click",
  viewWindow: "1d_view",
};

export interface MetaAdMetricsBundle {
  spend: MetaAdMetricValue;
  impressions: MetaAdMetricValue;
  reach: MetaAdMetricValue;
  clicks: MetaAdMetricValue;
  ctr: MetaAdMetricValue;
  cpc: MetaAdMetricValue;
  cpm: MetaAdMetricValue;
  leads: MetaAdMetricValue;
  purchases: MetaAdMetricValue;
  roas: MetaAdMetricValue;
  metaAttributedRevenue: MetaAdMetricValue;
}

export interface MetaAdMetricDelta {
  key: MetaAdMetricKey;
  current: MetaAdMetricValue;
  previous: MetaAdMetricValue | null;
  deltaAbsolute: number | null;
  deltaPct: number | null;
  availability: "available" | "unavailable";
  direction: "up" | "down" | "flat" | "unavailable";
}

export interface MetaAdReportingRow {
  entityId: string;
  localEntityId?: string | undefined;
  level: MetaAdReportingLevel;
  name: string;
  status: string;
  effectiveStatus?: string | undefined;
  campaignId?: string | undefined;
  campaignName?: string | undefined;
  adSetId?: string | undefined;
  adSetName?: string | undefined;
  currency: string;
  metrics: MetaAdMetricsBundle;
  previousMetrics?: MetaAdMetricsBundle | null | undefined;
  deltas?: Partial<Record<MetaAdMetricKey, MetaAdMetricDelta>> | undefined;
  verifiedPaystackOrders: number;
  verifiedPaystackRevenueMinor: number;
}

export interface MetaAdDailyTrendPoint {
  date: string;
  spendMinor: number;
  impressions: number;
  clicks: number;
  leads: number | null;
  purchases: number | null;
  metaAttributedRevenueMinor: number | null;
  verifiedPaystackRevenueMinor: number;
}

export interface VerifiedPaystackReconciliationSummary {
  currency: string;
  paystackCurrency: string;
  timezoneName: string;
  dateStart: string;
  dateEnd: string;
  adLinkedConfirmedOrders: number;
  adLinkedGrossMinor: number;
  adLinkedNetSettlementMinor: number;
  adLinkedRefundedMinor: number;
  storefrontConfirmedOrders: number;
  storefrontGrossMinor: number;
  storefrontNetSettlementMinor: number;
  storefrontRefundedMinor: number;
  adLinkedPaystackRoas: MetaAdMetricValue;
  storefrontPaystackRoas: MetaAdMetricValue;
  metaAttributedPurchases: MetaAdMetricValue;
  metaAttributedRevenueMinor: MetaAdMetricValue;
  metaReportedRoas: MetaAdMetricValue;
  attributionNotice: string;
}

export interface MetaAdHistoricalSnapshotSummary {
  snapshotId: string;
  adAccountId: string;
  level: MetaAdReportingLevel;
  dateStart: string;
  dateEnd: string;
  attributionKey: string;
  attributionLabel: string;
  currency: string;
  timezoneName: string;
  rowCount: number;
  totalSpendMinor: number;
  syncedAt: string;
}

export interface MetaAdReportingSnapshotRecord {
  id: string;
  userId: string;
  adAccountId: string;
  level: MetaAdReportingLevel;
  dateStart: string;
  dateEnd: string;
  attributionKey: string;
  attribution: MetaAttributionSetting;
  currency: string;
  timezoneName: string;
  accountLevelMetrics: MetaAdMetricsBundle | null;
  rows: Array<{
    entityId: string;
    name: string;
    campaignId?: string | undefined;
    campaignName?: string | undefined;
    adSetId?: string | undefined;
    adSetName?: string | undefined;
    metrics: MetaAdMetricsBundle;
  }>;
  dailyPoints: Array<{
    date: string;
    spendMinor: number;
    impressions: number;
    clicks: number;
    leads: number | null;
    purchases: number | null;
    metaAttributedRevenueMinor: number | null;
  }>;
  syncedAt: string;
}

export interface MetaAdReportingWorkspaceResponse {
  ok: boolean;
  adAccount: {
    adAccountId: string;
    name: string;
    currency: string;
    timezoneName: string;
    accountStatus: number;
  } | null;
  query: {
    adAccountId: string;
    level: MetaAdReportingLevel;
    datePreset: MetaAdReportingDatePreset;
    dateStart: string;
    dateEnd: string;
    timezoneName: string;
    comparisonMode: MetaAdComparisonMode;
    compareStart: string | null;
    compareEnd: string | null;
    attribution: MetaAttributionSetting;
    attributionLabel: string;
    attributionWindows: string[];
  };
  snapshotStatus: {
    hasSyncedSnapshot: boolean;
    syncedAt: string | null;
    source: "meta_historical_snapshot" | "live_meta_sync" | "unsynced";
    comparisonSynced: boolean;
  };
  summary: MetaAdMetricsBundle;
  previousSummary: MetaAdMetricsBundle | null;
  deltas: Record<MetaAdMetricKey, MetaAdMetricDelta>;
  rows: MetaAdReportingRow[];
  dailySeries: MetaAdDailyTrendPoint[];
  reconciliation: VerifiedPaystackReconciliationSummary;
  metricDefinitions: readonly MetaAdReportingMetricDefinition[];
  historicalSnapshots: MetaAdHistoricalSnapshotSummary[];
}

export const MetaAdReportingQuerySchema = z.object({
  adAccountId: z.string().trim().max(80).optional(),
  level: z.enum(["campaign", "adset", "ad"]).default("campaign"),
  datePreset: z
    .enum([
      "today",
      "yesterday",
      "last_7d",
      "last_14d",
      "last_30d",
      "this_month",
      "last_month",
      "custom",
    ])
    .default("last_7d"),
  since: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  until: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  comparisonMode: z.enum(["previous_period", "custom", "none"]).default("previous_period"),
  compareSince: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  compareUntil: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  clickWindow: z.enum(["1d_click", "7d_click", "28d_click"]).default("7d_click"),
  viewWindow: z.enum(["none", "1d_view", "7d_view"]).default("1d_view"),
  campaignId: z.string().trim().max(120).optional(),
  adSetId: z.string().trim().max(120).optional(),
});

export function toMetaAttributionWindowsParam(setting: MetaAttributionSetting): string[] {
  const out: string[] = [setting.clickWindow];
  if (setting.viewWindow !== "none") {
    out.push(setting.viewWindow);
  }
  return out;
}

export function getAttributionSettingKey(setting: MetaAttributionSetting): string {
  return `${setting.clickWindow}__${setting.viewWindow}`;
}

export function formatAttributionSettingLabel(setting: MetaAttributionSetting): string {
  const clickLabel =
    setting.clickWindow === "1d_click"
      ? "1-day click"
      : setting.clickWindow === "28d_click"
        ? "28-day click"
        : "7-day click";
  if (setting.viewWindow === "none") return `${clickLabel} only`;
  const viewLabel = setting.viewWindow === "7d_view" ? "7-day view" : "1-day view";
  return `${clickLabel}, ${viewLabel}`;
}

export function normalizeTimeZone(timezoneName?: string | null): string {
  const candidate = (timezoneName ?? "").trim() || "UTC";
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone: candidate }).format(new Date());
    return candidate;
  } catch {
    return "UTC";
  }
}

export function formatDateInTimeZone(date: Date, timezoneName: string): string {
  const tz = normalizeTimeZone(timezoneName);
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const y = parts.find((p) => p.type === "year")?.value ?? "1970";
  const m = parts.find((p) => p.type === "month")?.value ?? "01";
  const d = parts.find((p) => p.type === "day")?.value ?? "01";
  return `${y}-${m}-${d}`;
}

export function addDaysToYmd(ymd: string, deltaDays: number): string {
  const [yStr, mStr, dStr] = ymd.split("-");
  const utcMs = Date.UTC(Number(yStr), Number(mStr) - 1, Number(dStr) + deltaDays);
  const dt = new Date(utcMs);
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const d = String(dt.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function diffDaysInclusiveYmd(since: string, until: string): number {
  const [sy, sm, sd] = since.split("-").map(Number);
  const [uy, um, ud] = until.split("-").map(Number);
  const sMs = Date.UTC(sy!, sm! - 1, sd!);
  const uMs = Date.UTC(uy!, um! - 1, ud!);
  return Math.max(1, Math.round((uMs - sMs) / 86_400_000) + 1);
}

export function resolveReportingDateWindows(params: {
  datePreset: MetaAdReportingDatePreset;
  since?: string | undefined;
  until?: string | undefined;
  comparisonMode: MetaAdComparisonMode;
  compareSince?: string | undefined;
  compareUntil?: string | undefined;
  timezoneName?: string | null | undefined;
  nowMs?: number | undefined;
}): {
  timezoneName: string;
  dateStart: string;
  dateEnd: string;
  compareStart: string | null;
  compareEnd: string | null;
  dayCount: number;
} {
  const timezoneName = normalizeTimeZone(params.timezoneName);
  const today = formatDateInTimeZone(new Date(params.nowMs ?? Date.now()), timezoneName);

  let dateStart = addDaysToYmd(today, -6);
  let dateEnd = today;

  switch (params.datePreset) {
    case "today":
      dateStart = today;
      dateEnd = today;
      break;
    case "yesterday": {
      const y = addDaysToYmd(today, -1);
      dateStart = y;
      dateEnd = y;
      break;
    }
    case "last_7d":
      dateStart = addDaysToYmd(today, -6);
      dateEnd = today;
      break;
    case "last_14d":
      dateStart = addDaysToYmd(today, -13);
      dateEnd = today;
      break;
    case "last_30d":
      dateStart = addDaysToYmd(today, -29);
      dateEnd = today;
      break;
    case "this_month": {
      const [y, m] = today.split("-");
      dateStart = `${y}-${m}-01`;
      dateEnd = today;
      break;
    }
    case "last_month": {
      const [yStr, mStr] = today.split("-");
      const y = Number(yStr);
      const m = Number(mStr);
      const firstOfThisMonth = Date.UTC(y, m - 1, 1);
      const lastOfPrev = new Date(firstOfThisMonth - 86_400_000);
      const py = lastOfPrev.getUTCFullYear();
      const pm = String(lastOfPrev.getUTCMonth() + 1).padStart(2, "0");
      const pd = String(lastOfPrev.getUTCDate()).padStart(2, "0");
      dateStart = `${py}-${pm}-01`;
      dateEnd = `${py}-${pm}-${pd}`;
      break;
    }
    case "custom":
      if (params.since && params.until) {
        if (params.since <= params.until) {
          dateStart = params.since;
          dateEnd = params.until;
        } else {
          dateStart = params.until;
          dateEnd = params.since;
        }
      }
      break;
  }

  const dayCount = diffDaysInclusiveYmd(dateStart, dateEnd);
  let compareStart: string | null = null;
  let compareEnd: string | null = null;

  if (params.comparisonMode === "previous_period") {
    compareEnd = addDaysToYmd(dateStart, -1);
    compareStart = addDaysToYmd(compareEnd, -(dayCount - 1));
  } else if (params.comparisonMode === "custom" && params.compareSince && params.compareUntil) {
    if (params.compareSince <= params.compareUntil) {
      compareStart = params.compareSince;
      compareEnd = params.compareUntil;
    } else {
      compareStart = params.compareUntil;
      compareEnd = params.compareSince;
    }
  }

  return {
    timezoneName,
    dateStart,
    dateEnd,
    compareStart,
    compareEnd,
    dayCount,
  };
}

export function unavailableMetric(
  availability: Exclude<MetaAdMetricAvailability, "available"> = "unavailable",
  reason?: string,
): MetaAdMetricValue {
  return {
    value: null,
    availability,
    ...(reason ? { reason } : {}),
  };
}

export function availableMetric(value: number): MetaAdMetricValue {
  return {
    value: Number.isFinite(value) ? value : 0,
    availability: "available",
  };
}

export function createEmptyMetricsBundle(
  availability: Exclude<MetaAdMetricAvailability, "available"> = "unavailable",
  reason = "Sync Meta Ads Insights to load verified reporting metrics.",
): MetaAdMetricsBundle {
  return {
    spend: unavailableMetric(availability, reason),
    impressions: unavailableMetric(availability, reason),
    reach: unavailableMetric(availability, reason),
    clicks: unavailableMetric(availability, reason),
    ctr: unavailableMetric(availability, reason),
    cpc: unavailableMetric(availability, reason),
    cpm: unavailableMetric(availability, reason),
    leads: unavailableMetric(availability, reason),
    purchases: unavailableMetric(availability, reason),
    roas: unavailableMetric(availability, reason),
    metaAttributedRevenue: unavailableMetric(availability, reason),
  };
}

function readAttributedActionEntryValue(
  entry: Record<string, unknown>,
  attribution: MetaAttributionSetting,
): number | null {
  const hasExplicitWindowKeys =
    entry[attribution.clickWindow] !== undefined ||
    (attribution.viewWindow !== "none" && entry[attribution.viewWindow] !== undefined);

  if (hasExplicitWindowKeys) {
    let total = 0;
    let found = false;
    const clickRaw = entry[attribution.clickWindow];
    if (clickRaw !== undefined && Number.isFinite(Number(clickRaw))) {
      total += Number(clickRaw);
      found = true;
    }
    if (attribution.viewWindow !== "none") {
      const viewRaw = entry[attribution.viewWindow];
      if (viewRaw !== undefined && Number.isFinite(Number(viewRaw))) {
        total += Number(viewRaw);
        found = true;
      }
    }
    return found ? total : null;
  }

  if (entry["value"] !== undefined && Number.isFinite(Number(entry["value"]))) {
    return Number(entry["value"]);
  }
  return null;
}

const LEAD_ACTION_PRIORITY = [
  "lead",
  "offsite_conversion.fb_pixel_lead",
  "onsite_conversion.lead_grouped",
  "leadgen_grouped",
] as const;

const PURCHASE_ACTION_PRIORITY = [
  "omni_purchase",
  "offsite_conversion.fb_pixel_purchase",
  "purchase",
  "onsite_conversion.purchase",
] as const;

function pickPriorityActionMetric(
  rawActions: unknown,
  priorityTypes: readonly string[],
  attribution: MetaAttributionSetting,
): { found: boolean; total: number; arrayPresent: boolean } {
  if (!Array.isArray(rawActions)) {
    return { found: false, total: 0, arrayPresent: false };
  }
  const byType = new Map<string, number>();
  for (const item of rawActions) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const actionType = typeof obj["action_type"] === "string" ? obj["action_type"].trim() : "";
    if (!actionType) continue;
    const val = readAttributedActionEntryValue(obj, attribution);
    if (val === null) continue;
    byType.set(actionType, (byType.get(actionType) ?? 0) + val);
  }
  for (const candidate of priorityTypes) {
    if (byType.has(candidate)) {
      return { found: true, total: byType.get(candidate)!, arrayPresent: true };
    }
  }
  return { found: false, total: 0, arrayPresent: true };
}

export function extractMetricsFromMetaInsightNode(params: {
  node: Record<string, unknown>;
  currency: string;
  attribution: MetaAttributionSetting;
}): MetaAdMetricsBundle {
  const { node, currency, attribution } = params;

  const spendRaw = node["spend"];
  const spendMinor =
    spendRaw !== undefined &&
    spendRaw !== null &&
    spendRaw !== "" &&
    Number.isFinite(Number(spendRaw))
      ? majorBudgetToMinor(Number(spendRaw), currency)
      : null;

  const impressionsRaw = node["impressions"];
  const impressions =
    impressionsRaw !== undefined &&
    impressionsRaw !== null &&
    impressionsRaw !== "" &&
    Number.isFinite(Number(impressionsRaw))
      ? Math.max(0, Math.round(Number(impressionsRaw)))
      : null;

  const reachRaw = node["reach"];
  const reach =
    reachRaw !== undefined &&
    reachRaw !== null &&
    reachRaw !== "" &&
    Number.isFinite(Number(reachRaw))
      ? Math.max(0, Math.round(Number(reachRaw)))
      : null;

  const clicksRaw = node["clicks"];
  const clicks =
    clicksRaw !== undefined &&
    clicksRaw !== null &&
    clicksRaw !== "" &&
    Number.isFinite(Number(clicksRaw))
      ? Math.max(0, Math.round(Number(clicksRaw)))
      : null;

  const spendMetric: MetaAdMetricValue =
    spendMinor !== null
      ? availableMetric(spendMinor)
      : unavailableMetric("unavailable", "Spend omitted by Meta Insights API.");

  const impressionsMetric: MetaAdMetricValue =
    impressions !== null
      ? availableMetric(impressions)
      : unavailableMetric("unavailable", "Impressions omitted by Meta Insights API.");

  const reachMetric: MetaAdMetricValue =
    reach !== null
      ? availableMetric(reach)
      : impressions !== null && impressions > 0
        ? unavailableMetric(
            "privacy_suppressed",
            "Reach was omitted by Meta (below privacy threshold or unavailable at this breakdown).",
          )
        : unavailableMetric("unavailable", "Reach omitted by Meta Insights API.");

  const clicksMetric: MetaAdMetricValue =
    clicks !== null
      ? availableMetric(clicks)
      : unavailableMetric("unavailable", "Clicks omitted by Meta Insights API.");

  // CTR (%)
  let ctrMetric: MetaAdMetricValue;
  if (impressions === 0) {
    ctrMetric = unavailableMetric("zero_denominator", "No impressions recorded (0 impressions).");
  } else if (
    node["ctr"] !== undefined &&
    node["ctr"] !== null &&
    Number.isFinite(Number(node["ctr"]))
  ) {
    ctrMetric = availableMetric(Number(Number(node["ctr"]).toFixed(4)));
  } else if (clicks !== null && impressions !== null && impressions > 0) {
    ctrMetric = availableMetric(Number(((clicks / impressions) * 100).toFixed(4)));
  } else {
    ctrMetric = unavailableMetric("unavailable", "CTR requires available Clicks and Impressions.");
  }

  // CPC (account minor units)
  let cpcMetric: MetaAdMetricValue;
  if (clicks === 0) {
    cpcMetric = unavailableMetric("zero_denominator", "No clicks recorded (0 clicks).");
  } else if (
    node["cpc"] !== undefined &&
    node["cpc"] !== null &&
    Number.isFinite(Number(node["cpc"]))
  ) {
    cpcMetric = availableMetric(majorBudgetToMinor(Number(node["cpc"]), currency));
  } else if (spendMinor !== null && clicks !== null && clicks > 0) {
    cpcMetric = availableMetric(Math.round(spendMinor / clicks));
  } else {
    cpcMetric = unavailableMetric("unavailable", "CPC requires available Spend and Clicks.");
  }

  // CPM (account minor units per 1,000 impressions)
  let cpmMetric: MetaAdMetricValue;
  if (impressions === 0) {
    cpmMetric = unavailableMetric("zero_denominator", "No impressions recorded (0 impressions).");
  } else if (
    node["cpm"] !== undefined &&
    node["cpm"] !== null &&
    Number.isFinite(Number(node["cpm"]))
  ) {
    cpmMetric = availableMetric(majorBudgetToMinor(Number(node["cpm"]), currency));
  } else if (spendMinor !== null && impressions !== null && impressions > 0) {
    cpmMetric = availableMetric(Math.round((spendMinor * 1000) / impressions));
  } else {
    cpmMetric = unavailableMetric("unavailable", "CPM requires available Spend and Impressions.");
  }

  // Attributed Leads
  const leadAction = pickPriorityActionMetric(node["actions"], LEAD_ACTION_PRIORITY, attribution);
  let leadsMetric: MetaAdMetricValue;
  if (leadAction.found) {
    leadsMetric = availableMetric(Math.round(leadAction.total));
  } else if (leadAction.arrayPresent && (impressions ?? 0) > 0) {
    leadsMetric = availableMetric(0);
  } else if (!leadAction.arrayPresent) {
    leadsMetric = unavailableMetric(
      impressions === 0 ? "unavailable" : "not_configured",
      impressions === 0
        ? "No delivery in period; conversion actions omitted."
        : "Lead conversion tracking was not returned in Meta actions for this item.",
    );
  } else {
    leadsMetric = unavailableMetric("unavailable", "No delivery in selected period.");
  }

  // Attributed Purchases
  const purchaseAction = pickPriorityActionMetric(
    node["actions"],
    PURCHASE_ACTION_PRIORITY,
    attribution,
  );
  let purchasesMetric: MetaAdMetricValue;
  if (purchaseAction.found) {
    purchasesMetric = availableMetric(Math.round(purchaseAction.total));
  } else if (purchaseAction.arrayPresent && (impressions ?? 0) > 0) {
    purchasesMetric = availableMetric(0);
  } else if (!purchaseAction.arrayPresent) {
    purchasesMetric = unavailableMetric(
      impressions === 0 ? "unavailable" : "not_configured",
      impressions === 0
        ? "No delivery in period; conversion actions omitted."
        : "Purchase conversion tracking was not returned in Meta actions for this item.",
    );
  } else {
    purchasesMetric = unavailableMetric("unavailable", "No delivery in selected period.");
  }

  // Meta-Attributed Purchase Revenue (minor units)
  const purchaseValue = pickPriorityActionMetric(
    node["action_values"],
    PURCHASE_ACTION_PRIORITY,
    attribution,
  );
  let metaRevenueMetric: MetaAdMetricValue;
  if (purchaseValue.found) {
    metaRevenueMetric = availableMetric(majorBudgetToMinor(purchaseValue.total, currency));
  } else if (purchaseValue.arrayPresent && (impressions ?? 0) > 0) {
    metaRevenueMetric = availableMetric(0);
  } else {
    metaRevenueMetric = unavailableMetric(
      impressions === 0 ? "unavailable" : "not_configured",
      "Meta purchase conversion value is not configured or omitted.",
    );
  }

  // ROAS (ratio multiplier)
  const purchaseRoasNode = pickPriorityActionMetric(
    node["purchase_roas"],
    PURCHASE_ACTION_PRIORITY,
    attribution,
  );
  let roasMetric: MetaAdMetricValue;
  if (spendMinor === 0) {
    roasMetric = unavailableMetric("zero_denominator", "Amount spent is 0; ROAS is undefined.");
  } else if (purchaseRoasNode.found && spendMinor !== null && spendMinor > 0) {
    roasMetric = availableMetric(Number(purchaseRoasNode.total.toFixed(4)));
  } else if (
    metaRevenueMetric.availability === "available" &&
    metaRevenueMetric.value !== null &&
    spendMinor !== null &&
    spendMinor > 0
  ) {
    roasMetric = availableMetric(Number((metaRevenueMetric.value / spendMinor).toFixed(4)));
  } else {
    roasMetric = unavailableMetric(
      "not_configured",
      "Meta ROAS requires non-zero spend and attributed purchase conversion value.",
    );
  }

  return {
    spend: spendMetric,
    impressions: impressionsMetric,
    reach: reachMetric,
    clicks: clicksMetric,
    ctr: ctrMetric,
    cpc: cpcMetric,
    cpm: cpmMetric,
    leads: leadsMetric,
    purchases: purchasesMetric,
    roas: roasMetric,
    metaAttributedRevenue: metaRevenueMetric,
  };
}

export function aggregateMetricsBundles(
  bundles: MetaAdMetricsBundle[],
  options?: { accountLevelReach?: MetaAdMetricValue | undefined },
): MetaAdMetricsBundle {
  if (bundles.length === 0) {
    return createEmptyMetricsBundle(
      "unavailable",
      "No synchronized rows exist for the selected reporting period.",
    );
  }

  const sumAvailable = (
    pick: (b: MetaAdMetricsBundle) => MetaAdMetricValue,
    missingReason: string,
  ): MetaAdMetricValue => {
    const valid = bundles
      .map(pick)
      .filter((m) => m.availability === "available" && m.value !== null);
    if (valid.length === 0) {
      const firstReason = bundles.map(pick).find((m) => m.reason)?.reason ?? missingReason;
      const firstAvail = bundles
        .map(pick)
        .find((m) => m.availability !== "available")?.availability;
      return unavailableMetric(
        firstAvail && firstAvail !== "available" ? firstAvail : "unavailable",
        firstReason,
      );
    }
    const sum = valid.reduce((acc, item) => acc + (item.value ?? 0), 0);
    return availableMetric(sum);
  };

  const spend = sumAvailable((b) => b.spend, "Spend unavailable.");
  const impressions = sumAvailable((b) => b.impressions, "Impressions unavailable.");
  const clicks = sumAvailable((b) => b.clicks, "Clicks unavailable.");
  const leads = sumAvailable((b) => b.leads, "Leads attribution not configured.");
  const purchases = sumAvailable((b) => b.purchases, "Purchases attribution not configured.");
  const metaAttributedRevenue = sumAvailable(
    (b) => b.metaAttributedRevenue,
    "Attributed purchase value not configured.",
  );

  // Unique Reach cannot simply be summed across multiple campaigns/ad sets/days because people overlap.
  const reach: MetaAdMetricValue = options?.accountLevelReach
    ? options.accountLevelReach
    : bundles.length === 1
      ? bundles[0]!.reach
      : unavailableMetric(
          "unavailable",
          "Unique Reach cannot be summed across separate rows; sync account-level Insights for deduplicated Reach.",
        );

  const ctr: MetaAdMetricValue =
    impressions.availability !== "available" || clicks.availability !== "available"
      ? unavailableMetric("unavailable", "CTR unavailable.")
      : (impressions.value ?? 0) === 0
        ? unavailableMetric("zero_denominator", "0 impressions recorded.")
        : availableMetric(Number((((clicks.value ?? 0) / impressions.value!) * 100).toFixed(4)));

  const cpc: MetaAdMetricValue =
    spend.availability !== "available" || clicks.availability !== "available"
      ? unavailableMetric("unavailable", "CPC unavailable.")
      : (clicks.value ?? 0) === 0
        ? unavailableMetric("zero_denominator", "0 clicks recorded.")
        : availableMetric(Math.round((spend.value ?? 0) / clicks.value!));

  const cpm: MetaAdMetricValue =
    spend.availability !== "available" || impressions.availability !== "available"
      ? unavailableMetric("unavailable", "CPM unavailable.")
      : (impressions.value ?? 0) === 0
        ? unavailableMetric("zero_denominator", "0 impressions recorded.")
        : availableMetric(Math.round(((spend.value ?? 0) * 1000) / impressions.value!));

  const roas: MetaAdMetricValue =
    spend.availability !== "available"
      ? unavailableMetric("unavailable", "Spend unavailable.")
      : (spend.value ?? 0) === 0
        ? unavailableMetric("zero_denominator", "Amount spent is 0; ROAS is undefined.")
        : metaAttributedRevenue.availability === "available" && metaAttributedRevenue.value !== null
          ? availableMetric(Number((metaAttributedRevenue.value / spend.value!).toFixed(4)))
          : unavailableMetric(
              metaAttributedRevenue.availability === "available"
                ? "not_configured"
                : metaAttributedRevenue.availability,
              metaAttributedRevenue.reason ?? "Attributed purchase value unavailable.",
            );

  return {
    spend,
    impressions,
    reach,
    clicks,
    ctr,
    cpc,
    cpm,
    leads,
    purchases,
    roas,
    metaAttributedRevenue,
  };
}

export function computeMetricDelta(
  key: MetaAdMetricKey,
  current: MetaAdMetricValue,
  previous: MetaAdMetricValue | null | undefined,
): MetaAdMetricDelta {
  if (
    !previous ||
    current.availability !== "available" ||
    previous.availability !== "available" ||
    current.value === null ||
    previous.value === null
  ) {
    return {
      key,
      current,
      previous: previous ?? null,
      deltaAbsolute: null,
      deltaPct: null,
      availability: "unavailable",
      direction: "unavailable",
    };
  }

  const deltaAbsolute = Number((current.value - previous.value).toFixed(4));
  const deltaPct =
    previous.value === 0
      ? null
      : Number((((current.value - previous.value) / Math.abs(previous.value)) * 100).toFixed(2));
  const direction = deltaAbsolute > 0 ? "up" : deltaAbsolute < 0 ? "down" : "flat";

  return {
    key,
    current,
    previous,
    deltaAbsolute,
    deltaPct,
    availability: "available",
    direction,
  };
}

export function computeBundleDeltas(
  current: MetaAdMetricsBundle,
  previous: MetaAdMetricsBundle | null,
): Record<MetaAdMetricKey, MetaAdMetricDelta> {
  const keys: MetaAdMetricKey[] = [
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
  ];
  const out = {} as Record<MetaAdMetricKey, MetaAdMetricDelta>;
  for (const k of keys) {
    out[k] = computeMetricDelta(k, current[k], previous ? previous[k] : null);
  }
  return out;
}

export function formatReportingMetricValue(
  key: MetaAdMetricKey,
  metric: MetaAdMetricValue,
  currency: string,
): string {
  if (metric.availability !== "available" || metric.value === null) {
    if (metric.availability === "zero_denominator") return "— (0 vol)";
    if (metric.availability === "privacy_suppressed") return "Suppressed";
    if (metric.availability === "not_configured") return "Not configured";
    return "Unavailable";
  }
  const v = metric.value;
  switch (key) {
    case "spend":
    case "cpc":
    case "cpm":
      return formatAdCurrencyMinor(v, currency);
    case "ctr":
      return `${v.toFixed(2)}%`;
    case "roas":
      return `${v.toFixed(2)}x`;
    case "impressions":
    case "reach":
    case "clicks":
    case "leads":
    case "purchases":
      return Math.round(v).toLocaleString("en-US");
  }
}

export function escapeSafeCsvCell(raw: unknown): string {
  const str = raw === null || raw === undefined ? "" : String(raw);
  const neutralized = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  return /[",\n\r]/.test(neutralized) ? `"${neutralized.replace(/"/g, '""')}"` : neutralized;
}

export function buildMetaAdReportingCsv(report: MetaAdReportingWorkspaceResponse): string {
  const currency = report.adAccount?.currency || "NGN";
  const rows: string[] = [];
  const pushRow = (cells: unknown[]) => {
    rows.push(cells.map(escapeSafeCsvCell).join(","));
  };

  pushRow(["Report", "Selliboo Meta Ads Performance Report"]);
  pushRow([
    "Ad Account",
    report.adAccount ? `${report.adAccount.name} (${report.adAccount.adAccountId})` : "None",
  ]);
  pushRow(["Account Currency", currency]);
  pushRow(["Account Timezone", report.query.timezoneName]);
  pushRow(["Hierarchy Level", report.query.level]);
  pushRow(["Primary Period", `${report.query.dateStart} to ${report.query.dateEnd}`]);
  pushRow([
    "Comparison Period",
    report.query.compareStart && report.query.compareEnd
      ? `${report.query.compareStart} to ${report.query.compareEnd}`
      : "None",
  ]);
  pushRow(["Attribution Setting", report.query.attributionLabel]);
  pushRow(["Snapshot Last Synced", report.snapshotStatus.syncedAt ?? "Not yet synced"]);
  pushRow([
    "Meta-Attributed Sales vs Verified Paystack",
    `Meta-Attributed Value (${currency}): ${
      report.reconciliation.metaAttributedRevenueMinor.availability === "available" &&
      report.reconciliation.metaAttributedRevenueMinor.value !== null
        ? formatAdCurrencyMinor(report.reconciliation.metaAttributedRevenueMinor.value, currency)
        : report.reconciliation.metaAttributedRevenueMinor.availability
    } | Ad-Linked Verified Paystack Net (${report.reconciliation.paystackCurrency}): ${formatAdCurrencyMinor(
      report.reconciliation.adLinkedNetSettlementMinor,
      report.reconciliation.paystackCurrency,
    )} (${report.reconciliation.adLinkedConfirmedOrders} orders) | Storefront Verified Paystack Net (${report.reconciliation.paystackCurrency}): ${formatAdCurrencyMinor(
      report.reconciliation.storefrontNetSettlementMinor,
      report.reconciliation.paystackCurrency,
    )} (${report.reconciliation.storefrontConfirmedOrders} orders)`,
  ]);
  pushRow([]);

  pushRow([
    "Entity ID",
    "Level",
    "Name",
    "Status",
    "Effective Status",
    "Currency",
    `Amount Spent (${currency})`,
    "Spend Availability",
    "Spend Prev Period Delta %",
    "Impressions",
    "Impressions Availability",
    "Reach",
    "Reach Availability",
    "Clicks",
    "Clicks Availability",
    "CTR (%)",
    "CTR Availability",
    `CPC (${currency})`,
    "CPC Availability",
    `CPM (${currency})`,
    "CPM Availability",
    "Leads (Meta Attributed)",
    "Leads Availability",
    "Purchases (Meta Attributed)",
    "Purchases Availability",
    `Meta Attributed Revenue (${currency})`,
    "ROAS (Meta Reported)",
    "ROAS Availability",
    "Verified Paystack Orders (Ad-Linked)",
    `Verified Paystack Revenue (${report.reconciliation.paystackCurrency})`,
  ]);

  const numOrBlank = (m: MetaAdMetricValue, isCurrencyMinor = false): string | number => {
    if (m.availability !== "available" || m.value === null) return "";
    return isCurrencyMinor ? minorBudgetToMajor(m.value, currency) : m.value;
  };

  for (const r of report.rows) {
    const spendDelta = r.deltas?.spend?.deltaPct;
    pushRow([
      r.entityId,
      r.level,
      r.name,
      r.status,
      r.effectiveStatus ?? "",
      r.currency,
      numOrBlank(r.metrics.spend, true),
      r.metrics.spend.availability,
      spendDelta !== null && spendDelta !== undefined ? `${spendDelta}%` : "unavailable",
      numOrBlank(r.metrics.impressions),
      r.metrics.impressions.availability,
      numOrBlank(r.metrics.reach),
      r.metrics.reach.availability,
      numOrBlank(r.metrics.clicks),
      r.metrics.clicks.availability,
      numOrBlank(r.metrics.ctr),
      r.metrics.ctr.availability,
      numOrBlank(r.metrics.cpc, true),
      r.metrics.cpc.availability,
      numOrBlank(r.metrics.cpm, true),
      r.metrics.cpm.availability,
      numOrBlank(r.metrics.leads),
      r.metrics.leads.availability,
      numOrBlank(r.metrics.purchases),
      r.metrics.purchases.availability,
      numOrBlank(r.metrics.metaAttributedRevenue, true),
      numOrBlank(r.metrics.roas),
      r.metrics.roas.availability,
      r.verifiedPaystackOrders,
      minorBudgetToMajor(r.verifiedPaystackRevenueMinor, report.reconciliation.paystackCurrency),
    ]);
  }

  return `\uFEFF${rows.join("\n")}`;
}
