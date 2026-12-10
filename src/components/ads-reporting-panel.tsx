import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  BarChart3,
  BookOpen,
  Calendar,
  ChevronDown,
  ChevronRight,
  Clock,
  Download,
  ExternalLink,
  History,
  Info,
  Layers,
  Minus,
  RefreshCw,
  Search,
  ShieldCheck,
  X,
} from "lucide-react";
import {
  Bar,
  CartesianGrid,
  ComposedChart,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  formatAdCurrencyMinor,
  minorBudgetToMajor,
  type MetaAdAccountRecord,
} from "@/lib/meta-capabilities";
import {
  META_AD_REPORTING_METRIC_DEFINITIONS,
  META_ATTRIBUTION_PRESETS,
  formatReportingMetricValue,
  getAttributionSettingKey,
  type MetaAdComparisonMode,
  type MetaAdMetricDelta,
  type MetaAdMetricKey,
  type MetaAdMetricValue,
  type MetaAdReportingDatePreset,
  type MetaAdReportingLevel,
  type MetaAdReportingRow,
  type MetaAdReportingWorkspaceResponse,
  type MetaAttributionClickWindow,
  type MetaAttributionViewWindow,
} from "@/lib/meta-ads-reporting";
import {
  downloadMetaAdReportingCsvClient,
  fetchMetaAdReportingClient,
  syncMetaAdReportingClient,
  type MetaAdReportingClientParams,
} from "@/lib/meta-sync";

export interface AdsReportingPanelProps {
  adAccounts?: MetaAdAccountRecord[] | undefined;
  initialAdAccountId?: string | undefined;
  onSyncComplete?: () => void;
}

const DATE_PRESET_OPTIONS: Array<{ value: MetaAdReportingDatePreset; label: string }> = [
  { value: "last_7d", label: "Last 7 days" },
  { value: "last_14d", label: "Last 14 days" },
  { value: "last_30d", label: "Last 30 days" },
  { value: "today", label: "Today" },
  { value: "yesterday", label: "Yesterday" },
  { value: "this_month", label: "This month" },
  { value: "last_month", label: "Last month" },
  { value: "custom", label: "Custom range" },
];

const METRIC_CARD_ORDER: MetaAdMetricKey[] = [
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

function getDefaultCustomDates(): { since: string; until: string } {
  const now = new Date();
  const until = now.toISOString().slice(0, 10);
  const start = new Date(now.getTime() - 6 * 86_400_000).toISOString().slice(0, 10);
  return { since: start, until };
}

function getAvailabilityBadgeLabel(metric: MetaAdMetricValue): string | null {
  switch (metric.availability) {
    case "available":
      return null;
    case "zero_denominator":
      return "Zero volume";
    case "privacy_suppressed":
      return "Suppressed";
    case "not_configured":
      return "Not configured";
    case "unavailable":
    default:
      return "Unavailable";
  }
}

function renderDeltaText(
  delta: MetaAdMetricDelta | undefined,
  comparisonActive: boolean,
): { text: string; toneClass: string; kind: "up" | "down" | "flat" | "none" } {
  if (!comparisonActive) {
    return { text: "Comparison off", toneClass: "text-[#7B7699]", kind: "none" };
  }
  if (!delta || delta.availability !== "available") {
    return { text: "No comparison baseline", toneClass: "text-[#7B7699]", kind: "none" };
  }
  if (delta.deltaPct === null) {
    return { text: "Baseline was 0", toneClass: "text-[#524E6E]", kind: "flat" };
  }
  const sign = delta.deltaPct > 0 ? "+" : "";
  const text = `${sign}${delta.deltaPct.toFixed(1)}% vs prev`;
  if (delta.direction === "up") {
    return { text, toneClass: "text-[#166534]", kind: "up" };
  }
  if (delta.direction === "down") {
    return { text, toneClass: "text-[#B42318]", kind: "down" };
  }
  return { text: "0.0% vs prev", toneClass: "text-[#524E6E]", kind: "flat" };
}

interface ChartTooltipProps {
  active?: boolean;
  label?: string;
  payload?: Array<{
    name?: string;
    value?: number;
    dataKey?: string;
    color?: string;
  }>;
  currency: string;
  paystackCurrency: string;
  chartMode: "spend_revenue" | "traffic";
}

function ReportingChartTooltip({
  active,
  label,
  payload,
  currency,
  paystackCurrency,
  chartMode,
}: ChartTooltipProps) {
  if (!active || !payload || payload.length === 0) return null;
  return (
    <div className="rounded-xl border border-[#E5E2F5] bg-white px-3 py-2 text-xs shadow-lg">
      <p className="font-bold text-[#16132B] tabular-nums">{label}</p>
      <div className="mt-1.5 space-y-1">
        {payload.map((entry) => {
          const val = Number(entry.value ?? 0);
          let formatted = val.toLocaleString("en-US");
          if (chartMode === "spend_revenue") {
            const unitCurrency = entry.dataKey === "paystackMajor" ? paystackCurrency : currency;
            formatted = val.toLocaleString("en-US", {
              style: "currency",
              currency: unitCurrency,
              maximumFractionDigits: unitCurrency === "JPY" || unitCurrency === "XOF" ? 0 : 2,
            });
          }
          return (
            <div
              key={entry.dataKey || entry.name}
              className="flex items-center justify-between gap-4"
            >
              <span className="text-[#524E6E]">{entry.name}</span>
              <span className="font-semibold text-[#16132B] tabular-nums">{formatted}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function AdsReportingPanel({
  adAccounts: externalAdAccounts,
  initialAdAccountId,
  onSyncComplete,
}: AdsReportingPanelProps) {
  const defaultDates = useMemo(() => getDefaultCustomDates(), []);

  const [selectedAdAccountId, setSelectedAdAccountId] = useState(initialAdAccountId || "");
  const [level, setLevel] = useState<MetaAdReportingLevel>("campaign");
  const [datePreset, setDatePreset] = useState<MetaAdReportingDatePreset>("last_7d");
  const [since, setSince] = useState(defaultDates.since);
  const [until, setUntil] = useState(defaultDates.until);
  const [comparisonMode, setComparisonMode] = useState<MetaAdComparisonMode>("previous_period");
  const [compareSince, setCompareSince] = useState(defaultDates.since);
  const [compareUntil, setCompareUntil] = useState(defaultDates.until);
  const [attributionPresetId, setAttributionPresetId] = useState("7d_click__1d_view");

  const [campaignFilterId, setCampaignFilterId] = useState<string>("");
  const [campaignFilterLabel, setCampaignFilterLabel] = useState<string>("");
  const [adSetFilterId, setAdSetFilterId] = useState<string>("");
  const [adSetFilterLabel, setAdSetFilterLabel] = useState<string>("");

  const [searchQuery, setSearchQuery] = useState("");
  const [chartMode, setChartMode] = useState<"spend_revenue" | "traffic">("spend_revenue");
  const [showDefinitions, setShowDefinitions] = useState(false);

  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [errorActionUrl, setErrorActionUrl] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);
  const [report, setReport] = useState<MetaAdReportingWorkspaceResponse | null>(null);

  const activeAttribution = useMemo(() => {
    const preset = META_ATTRIBUTION_PRESETS.find((p) => p.id === attributionPresetId);
    return preset?.setting ?? { clickWindow: "7d_click" as const, viewWindow: "1d_view" as const };
  }, [attributionPresetId]);

  const queryParams = useMemo<MetaAdReportingClientParams>(() => {
    const p: MetaAdReportingClientParams = {
      level,
      datePreset,
      comparisonMode,
      clickWindow: activeAttribution.clickWindow,
      viewWindow: activeAttribution.viewWindow,
    };
    if (selectedAdAccountId) p.adAccountId = selectedAdAccountId;
    if (datePreset === "custom" && since && until) {
      p.since = since;
      p.until = until;
    }
    if (comparisonMode === "custom" && compareSince && compareUntil) {
      p.compareSince = compareSince;
      p.compareUntil = compareUntil;
    }
    if (campaignFilterId) p.campaignId = campaignFilterId;
    if (adSetFilterId) p.adSetId = adSetFilterId;
    return p;
  }, [
    selectedAdAccountId,
    level,
    datePreset,
    since,
    until,
    comparisonMode,
    compareSince,
    compareUntil,
    activeAttribution,
    campaignFilterId,
    adSetFilterId,
  ]);

  const loadReport = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    setErrorActionUrl(null);
    try {
      const res = await fetchMetaAdReportingClient(queryParams);
      if (!res.ok || !res.data) {
        setErrorMsg(res.error || "Could not load Ads performance report.");
        return;
      }
      setReport(res.data);
      if (!selectedAdAccountId && res.data.adAccount?.adAccountId) {
        setSelectedAdAccountId(res.data.adAccount.adAccountId);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Could not load Ads performance report.");
    } finally {
      setLoading(false);
    }
  }, [queryParams, selectedAdAccountId]);

  useEffect(() => {
    void loadReport();
  }, [loadReport]);

  async function handleSyncLiveInsights() {
    setSyncing(true);
    setErrorMsg(null);
    setErrorActionUrl(null);
    setNoticeMsg(null);
    try {
      const res = await syncMetaAdReportingClient(queryParams);
      if (!res.ok || !res.data) {
        setErrorMsg(
          res.structuredError?.remediation ||
            res.structuredError?.message ||
            res.error ||
            "Could not synchronize live Meta Insights.",
        );
        setErrorActionUrl(res.structuredError?.billingUrl || null);
        return;
      }
      setReport(res.data);
      setNoticeMsg(
        `Synchronized ${res.data.rows.length} ${res.data.query.level} rows (${res.data.query.dateStart} to ${res.data.query.dateEnd}) in ${res.data.query.timezoneName}.`,
      );
      onSyncComplete?.();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Failed to synchronize live Meta Insights.");
    } finally {
      setSyncing(false);
    }
  }

  async function handleExportCsv() {
    setExporting(true);
    setErrorMsg(null);
    try {
      const res = await downloadMetaAdReportingCsvClient(queryParams);
      if (!res.ok) {
        setErrorMsg(res.error);
        return;
      }
      const blob = new Blob([res.csv], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = res.filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      setNoticeMsg(`Exported ${res.filename}.`);
    } finally {
      setExporting(false);
    }
  }

  function handleDrillToAdSets(row: MetaAdReportingRow) {
    const campId = row.campaignId || row.entityId;
    setCampaignFilterId(campId);
    setCampaignFilterLabel(row.campaignName || row.name);
    setAdSetFilterId("");
    setAdSetFilterLabel("");
    setLevel("adset");
  }

  function handleDrillToAds(row: MetaAdReportingRow) {
    const campId = row.campaignId || campaignFilterId;
    const setId = row.adSetId || row.entityId;
    if (campId) {
      setCampaignFilterId(campId);
      if (row.campaignName) setCampaignFilterLabel(row.campaignName);
    }
    setAdSetFilterId(setId);
    setAdSetFilterLabel(row.adSetName || row.name);
    setLevel("ad");
  }

  function clearHierarchyFilters(targetLevel?: MetaAdReportingLevel) {
    setCampaignFilterId("");
    setCampaignFilterLabel("");
    setAdSetFilterId("");
    setAdSetFilterLabel("");
    if (targetLevel) setLevel(targetLevel);
  }

  function handleLoadHistoricalSnapshot(snap: {
    adAccountId: string;
    level: MetaAdReportingLevel;
    dateStart: string;
    dateEnd: string;
    attributionKey: string;
  }) {
    setSelectedAdAccountId(snap.adAccountId);
    setLevel(snap.level);
    setDatePreset("custom");
    setSince(snap.dateStart);
    setUntil(snap.dateEnd);
    const matchedPreset = META_ATTRIBUTION_PRESETS.find(
      (p) => getAttributionSettingKey(p.setting) === snap.attributionKey,
    );
    if (matchedPreset) {
      setAttributionPresetId(matchedPreset.id);
    } else {
      const [clickW, viewW] = snap.attributionKey.split("__") as [
        MetaAttributionClickWindow,
        MetaAttributionViewWindow,
      ];
      if (clickW && viewW) {
        const fallback = META_ATTRIBUTION_PRESETS.find(
          (p) => p.setting.clickWindow === clickW && p.setting.viewWindow === viewW,
        );
        if (fallback) setAttributionPresetId(fallback.id);
      }
    }
    setCampaignFilterId("");
    setAdSetFilterId("");
  }

  const currency = report?.adAccount?.currency || "NGN";
  const paystackCurrency = report?.reconciliation.paystackCurrency || "NGN";
  const timezoneName = report?.query.timezoneName || report?.adAccount?.timezoneName || "UTC";

  const filteredRows = useMemo(() => {
    const rows = report?.rows ?? [];
    const q = searchQuery.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter(
      (r) =>
        r.name.toLowerCase().includes(q) ||
        r.entityId.toLowerCase().includes(q) ||
        (r.campaignName ?? "").toLowerCase().includes(q) ||
        (r.adSetName ?? "").toLowerCase().includes(q),
    );
  }, [report?.rows, searchQuery]);

  const chartData = useMemo(() => {
    const pts = report?.dailySeries ?? [];
    return pts.map((pt) => ({
      date: pt.date,
      spendMajor: minorBudgetToMajor(pt.spendMinor, currency),
      metaValueMajor:
        pt.metaAttributedRevenueMinor !== null
          ? minorBudgetToMajor(pt.metaAttributedRevenueMinor, currency)
          : 0,
      paystackMajor: minorBudgetToMajor(pt.verifiedPaystackRevenueMinor, paystackCurrency),
      impressions: pt.impressions,
      clicks: pt.clicks,
    }));
  }, [report?.dailySeries, currency, paystackCurrency]);

  const metricDefByKey = useMemo(() => {
    const map = new Map<MetaAdMetricKey, (typeof META_AD_REPORTING_METRIC_DEFINITIONS)[number]>();
    for (const def of META_AD_REPORTING_METRIC_DEFINITIONS) {
      map.set(def.key, def);
    }
    return map;
  }, []);

  const availableAccountOptions = useMemo(() => {
    if (externalAdAccounts && externalAdAccounts.length > 0) return externalAdAccounts;
    if (report?.adAccount) {
      return [
        {
          adAccountId: report.adAccount.adAccountId,
          name: report.adAccount.name,
          currency: report.adAccount.currency,
          timezoneName: report.adAccount.timezoneName,
          accountStatus: report.adAccount.accountStatus,
          selected: true,
        } as MetaAdAccountRecord,
      ];
    }
    return [];
  }, [externalAdAccounts, report?.adAccount]);

  const comparisonActive = comparisonMode !== "none";

  return (
    <div className="space-y-4">
      {/* Control Toolbar Card */}
      <section
        aria-label="Ads reporting filters and synchronization"
        className="rounded-2xl border border-[#E5E2F5] bg-white p-3.5 sm:p-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          {/* Hierarchy Level Segmented Tabs */}
          <div
            role="tablist"
            aria-label="Reporting breakdown level"
            className="inline-flex items-center gap-1 rounded-xl border border-[#E5E2F5] bg-[#FAF9FE] p-1"
          >
            {(
              [
                ["campaign", "Campaigns"],
                ["adset", "Ad Sets"],
                ["ad", "Ads"],
              ] as Array<[MetaAdReportingLevel, string]>
            ).map(([lvl, label]) => (
              <button
                key={lvl}
                type="button"
                role="tab"
                aria-selected={level === lvl}
                onClick={() => {
                  setLevel(lvl);
                  if (lvl === "campaign") {
                    clearHierarchyFilters("campaign");
                  } else if (lvl === "adset") {
                    setAdSetFilterId("");
                    setAdSetFilterLabel("");
                  }
                }}
                className={`min-h-[36px] rounded-lg px-3.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                  level === lvl
                    ? "bg-[#16132B] text-white"
                    : "text-[#524E6E] hover:bg-white hover:text-[#16132B]"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {/* Primary Actions */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowDefinitions((prev) => !prev)}
              aria-expanded={showDefinitions}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-[#E5E2F5] bg-white px-3 text-xs font-semibold text-[#16132B] transition-colors hover:border-[#C6C0DE] hover:bg-[#FAF9FE] whitespace-nowrap shrink-0"
            >
              <BookOpen size={14} className="text-[#6039F5]" aria-hidden="true" />
              <span>Metric Definitions</span>
              <ChevronDown
                size={13}
                className={`transition-transform ${showDefinitions ? "rotate-180" : ""}`}
                aria-hidden="true"
              />
            </button>

            <button
              type="button"
              disabled={loading || exporting || !report?.adAccount}
              onClick={() => void handleExportCsv()}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-[#E5E2F5] bg-white px-3 text-xs font-semibold text-[#16132B] transition-colors hover:border-[#C6C0DE] hover:bg-[#FAF9FE] disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Download size={14} className="text-[#6039F5]" aria-hidden="true" />
              <span>{exporting ? "Exporting…" : "Export CSV"}</span>
            </button>

            <button
              type="button"
              disabled={syncing || loading}
              onClick={() => void handleSyncLiveInsights()}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl bg-[#6039F5] px-3.5 text-xs font-semibold text-white transition-colors hover:bg-[#4C26DC] disabled:opacity-60 whitespace-nowrap shrink-0"
            >
              <RefreshCw size={14} className={syncing ? "animate-spin" : ""} aria-hidden="true" />
              <span>{syncing ? "Syncing Insights…" : "Sync Live Insights"}</span>
            </button>
          </div>
        </div>

        {/* Filter Controls Grid */}
        <div className="mt-3 grid grid-cols-1 gap-2.5 border-t border-[#F1EFF9] pt-3 sm:grid-cols-2 lg:grid-cols-4">
          {/* Ad Account Selector */}
          <div>
            <label
              htmlFor="reporting-ad-account"
              className="mb-1 block text-[11px] font-semibold text-[#524E6E]"
            >
              Ad Account & Currency
            </label>
            <select
              id="reporting-ad-account"
              value={selectedAdAccountId}
              onChange={(e) => {
                setSelectedAdAccountId(e.target.value);
                clearHierarchyFilters();
              }}
              className="min-h-[40px] w-full rounded-xl border border-[#C6C0DE] bg-white px-3 text-xs font-semibold text-[#16132B]"
            >
              {availableAccountOptions.length === 0 ? (
                <option value="">No Ad Account connected</option>
              ) : (
                availableAccountOptions.map((acc) => (
                  <option key={acc.adAccountId} value={acc.adAccountId}>
                    {acc.name} · {acc.currency} ({acc.timezoneName || "UTC"})
                  </option>
                ))
              )}
            </select>
          </div>

          {/* Date Preset Selector */}
          <div>
            <label
              htmlFor="reporting-date-preset"
              className="mb-1 block text-[11px] font-semibold text-[#524E6E]"
            >
              Reporting Window ({timezoneName})
            </label>
            <select
              id="reporting-date-preset"
              value={datePreset}
              onChange={(e) => setDatePreset(e.target.value as MetaAdReportingDatePreset)}
              className="min-h-[40px] w-full rounded-xl border border-[#C6C0DE] bg-white px-3 text-xs font-semibold text-[#16132B]"
            >
              {DATE_PRESET_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          {/* Period Comparison Mode */}
          <div>
            <label
              htmlFor="reporting-comparison-mode"
              className="mb-1 block text-[11px] font-semibold text-[#524E6E]"
            >
              Period Comparison
            </label>
            <select
              id="reporting-comparison-mode"
              value={comparisonMode}
              onChange={(e) => setComparisonMode(e.target.value as MetaAdComparisonMode)}
              className="min-h-[40px] w-full rounded-xl border border-[#C6C0DE] bg-white px-3 text-xs font-semibold text-[#16132B]"
            >
              <option value="previous_period">Previous matching period</option>
              <option value="custom">Custom comparison dates</option>
              <option value="none">No comparison</option>
            </select>
          </div>

          {/* Attribution Setting Selector */}
          <div>
            <label
              htmlFor="reporting-attribution"
              className="mb-1 block text-[11px] font-semibold text-[#524E6E]"
            >
              Attribution Window
            </label>
            <select
              id="reporting-attribution"
              value={attributionPresetId}
              onChange={(e) => setAttributionPresetId(e.target.value)}
              className="min-h-[40px] w-full rounded-xl border border-[#C6C0DE] bg-white px-3 text-xs font-semibold text-[#16132B]"
            >
              {META_ATTRIBUTION_PRESETS.map((preset) => (
                <option key={preset.id} value={preset.id}>
                  {preset.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Custom Primary / Comparison Date Pickers when active */}
        {(datePreset === "custom" || comparisonMode === "custom") && (
          <div className="mt-2.5 grid grid-cols-1 gap-2.5 border-t border-[#F1EFF9] pt-2.5 sm:grid-cols-2 lg:grid-cols-4">
            {datePreset === "custom" && (
              <>
                <div>
                  <label
                    htmlFor="reporting-since"
                    className="mb-1 block text-[11px] font-semibold text-[#524E6E]"
                  >
                    Primary Start Date
                  </label>
                  <input
                    id="reporting-since"
                    type="date"
                    value={since}
                    onChange={(e) => setSince(e.target.value)}
                    className="field !min-h-[38px] !text-xs tabular-nums"
                  />
                </div>
                <div>
                  <label
                    htmlFor="reporting-until"
                    className="mb-1 block text-[11px] font-semibold text-[#524E6E]"
                  >
                    Primary End Date
                  </label>
                  <input
                    id="reporting-until"
                    type="date"
                    value={until}
                    onChange={(e) => setUntil(e.target.value)}
                    className="field !min-h-[38px] !text-xs tabular-nums"
                  />
                </div>
              </>
            )}

            {comparisonMode === "custom" && (
              <>
                <div>
                  <label
                    htmlFor="reporting-compare-since"
                    className="mb-1 block text-[11px] font-semibold text-[#524E6E]"
                  >
                    Compare Start Date
                  </label>
                  <input
                    id="reporting-compare-since"
                    type="date"
                    value={compareSince}
                    onChange={(e) => setCompareSince(e.target.value)}
                    className="field !min-h-[38px] !text-xs tabular-nums"
                  />
                </div>
                <div>
                  <label
                    htmlFor="reporting-compare-until"
                    className="mb-1 block text-[11px] font-semibold text-[#524E6E]"
                  >
                    Compare End Date
                  </label>
                  <input
                    id="reporting-compare-until"
                    type="date"
                    value={compareUntil}
                    onChange={(e) => setCompareUntil(e.target.value)}
                    className="field !min-h-[38px] !text-xs tabular-nums"
                  />
                </div>
              </>
            )}
          </div>
        )}

        {/* Active Metadata Strip (unboxed text with typographic separators per Zero-Pill rules) */}
        {report && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[#F1EFF9] pt-2.5 text-xs text-[#524E6E]">
            <div className="flex flex-wrap items-center gap-2 tabular-nums">
              <span className="inline-flex items-center gap-1 font-semibold text-[#16132B]">
                <Calendar size={13} className="text-[#6039F5]" aria-hidden="true" />
                {report.query.dateStart} to {report.query.dateEnd}
              </span>
              <span aria-hidden="true">·</span>
              <span>Currency: {currency}</span>
              <span aria-hidden="true">·</span>
              <span>Timezone: {timezoneName}</span>
              <span aria-hidden="true">·</span>
              <span>Attribution: {report.query.attributionLabel}</span>
              {report.query.compareStart && report.query.compareEnd && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>
                    Comparing vs {report.query.compareStart} to {report.query.compareEnd}
                  </span>
                </>
              )}
            </div>

            <div className="flex items-center gap-1.5 text-[11px] tabular-nums">
              <Clock size={12} aria-hidden="true" />
              {report.snapshotStatus.hasSyncedSnapshot && report.snapshotStatus.syncedAt ? (
                <span>Synced {new Date(report.snapshotStatus.syncedAt).toLocaleString()}</span>
              ) : (
                <span className="font-semibold text-[#92400E]">
                  No synced snapshot saved for this window yet
                </span>
              )}
            </div>
          </div>
        )}
      </section>

      {/* Banners */}
      {noticeMsg && (
        <div
          role="status"
          aria-live="polite"
          className="flex items-center justify-between gap-3 rounded-xl border border-[#BBF7D0] bg-[#ECFDF3] px-4 py-2.5 text-xs font-medium text-[#166534]"
        >
          <div className="flex items-center gap-2">
            <ShieldCheck size={15} className="shrink-0" aria-hidden="true" />
            <span>{noticeMsg}</span>
          </div>
          <button
            type="button"
            onClick={() => setNoticeMsg(null)}
            aria-label="Dismiss notification"
            className="text-[#166534]/80 hover:text-[#166534]"
          >
            <X size={14} />
          </button>
        </div>
      )}

      {errorMsg && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#FECDCA] bg-[#FEF3F2] px-4 py-3 text-xs sm:text-sm text-[#B42318]">
          <div className="flex items-start gap-2">
            <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
            <span>{errorMsg}</span>
          </div>
          {errorActionUrl && (
            <a
              href={errorActionUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 rounded-lg bg-[#B42318] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#912018] whitespace-nowrap shrink-0"
            >
              <span>Review Billing</span>
              <ExternalLink size={12} aria-hidden="true" />
            </a>
          )}
        </div>
      )}

      {/* Unsynced Warning Banner */}
      {!loading && report && !report.snapshotStatus.hasSyncedSnapshot && report.adAccount && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#FDE68A] bg-[#FFFBEB] px-4 py-3 text-xs text-[#92400E]">
          <div className="flex items-start gap-2">
            <Info size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
            <div>
              <p className="font-bold text-[#78350F]">
                Meta Insights have not been synced for {report.query.dateStart} to{" "}
                {report.query.dateEnd} ({report.query.attributionLabel})
              </p>
              <p className="mt-0.5">
                Metrics below show explicit Unavailable states rather than fabricating zero
                delivery. Verified Paystack settlements are still computed live from Selliboo orders
                in {timezoneName}.
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={syncing}
            onClick={() => void handleSyncLiveInsights()}
            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl bg-[#78350F] px-3.5 text-xs font-semibold text-white hover:bg-[#451A03] disabled:opacity-60 whitespace-nowrap shrink-0"
          >
            <RefreshCw size={13} className={syncing ? "animate-spin" : ""} aria-hidden="true" />
            <span>Sync from Meta</span>
          </button>
        </div>
      )}

      {/* Metric Definitions Drawer / Panel */}
      {showDefinitions && (
        <section
          aria-label="Verified Meta Ads reporting metric definitions"
          className="rounded-2xl border border-[#E5E2F5] bg-white p-4"
        >
          <div className="flex items-center justify-between gap-2 pb-3">
            <div>
              <h2 className="text-sm font-bold text-[#16132B]">
                Verified Metric Definitions & Unavailable Semantics
              </h2>
              <p className="text-xs text-[#524E6E]">
                All 10 Meta Marketing API metrics distinguish true zero delivery from
                zero-denominator ratios, privacy suppression, or unconfigured pixel tracking.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowDefinitions(false)}
              aria-label="Close metric definitions"
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#E5E2F5] text-[#524E6E] hover:text-[#16132B]"
            >
              <X size={14} />
            </button>
          </div>
          <div className="overflow-x-auto border-t border-[#F1EFF9]">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-[#F1EFF9] text-[11px] font-semibold text-[#524E6E]">
                  <th className="py-2 pr-3">Metric</th>
                  <th className="py-2 pr-3">Purpose</th>
                  <th className="py-2 pr-3">Formula / Meta Source</th>
                  <th className="py-2 pr-3">Attribution</th>
                  <th className="py-2">Unavailable Rule</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F1EFF9]">
                {META_AD_REPORTING_METRIC_DEFINITIONS.map((def) => (
                  <tr key={def.key} className="align-top">
                    <td className="py-2.5 pr-3 font-bold text-[#16132B] whitespace-nowrap">
                      {def.label}
                    </td>
                    <td className="py-2.5 pr-3 text-[#16132B]">{def.purpose}</td>
                    <td className="py-2.5 pr-3 text-[#524E6E]">
                      <span className="font-mono text-[11px]">{def.metaField}</span>
                      <span className="block text-[11px]">{def.formula}</span>
                    </td>
                    <td className="py-2.5 pr-3 whitespace-nowrap text-[#524E6E]">
                      {def.attributionDependent ? "Window-sensitive" : "Delivery-based"}
                    </td>
                    <td className="py-2.5 text-[#524E6E]">{def.unavailableRule}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* 10 Verified Metric KPI Grid */}
      <section aria-label="10 Verified Ad Performance Metrics">
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-5">
          {METRIC_CARD_ORDER.map((key) => {
            const def = metricDefByKey.get(key);
            const metric = report?.summary[key];
            const delta = report?.deltas[key];
            const unavailLabel = metric ? getAvailabilityBadgeLabel(metric) : "Loading";
            const deltaView = renderDeltaText(delta, comparisonActive);
            const displayValue = metric
              ? metric.availability === "available"
                ? formatReportingMetricValue(key, metric, currency)
                : "—"
              : "—";

            return (
              <article
                key={key}
                title={metric?.reason || def?.purpose}
                className="flex min-w-0 flex-col justify-between rounded-2xl border border-[#E5E2F5] bg-white p-3.5"
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <p className="text-xs font-bold text-[#16132B]">{def?.label ?? key}</p>
                    {unavailLabel && !loading && (
                      <span className="shrink-0 text-[10px] font-semibold text-[#92400E]">
                        {unavailLabel}
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 text-[11px] text-[#524E6E] truncate">{def?.purpose}</p>

                  {loading ? (
                    <div className="mt-2 h-6 w-24 animate-pulse rounded bg-[#F1EFF9]" />
                  ) : (
                    <p className="mt-1.5 truncate text-lg font-bold text-[#16132B] tabular-nums sm:text-xl">
                      {displayValue}
                    </p>
                  )}
                </div>

                <div className="mt-2.5 flex items-center justify-between gap-1 border-t border-[#F1EFF9] pt-2 text-[11px] tabular-nums">
                  {metric?.availability !== "available" && metric?.reason ? (
                    <span className="truncate text-[#7B7699]" title={metric.reason}>
                      {metric.reason}
                    </span>
                  ) : (
                    <span
                      className={`inline-flex items-center gap-1 font-semibold ${deltaView.toneClass}`}
                    >
                      {deltaView.kind === "up" && <ArrowUpRight size={12} aria-hidden="true" />}
                      {deltaView.kind === "down" && <ArrowDownRight size={12} aria-hidden="true" />}
                      {deltaView.kind === "flat" && <Minus size={12} aria-hidden="true" />}
                      <span className="truncate">{deltaView.text}</span>
                    </span>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      </section>

      {/* Meta-Attributed Sales vs Selliboo Verified Paystack Reconciliation */}
      {report && (
        <section
          aria-label="Meta attributed sales versus verified Paystack revenue"
          className="rounded-2xl border border-[#E5E2F5] bg-white p-4"
        >
          <div className="flex flex-wrap items-start justify-between gap-2 pb-3">
            <div>
              <h2 className="text-sm font-bold text-[#16132B]">
                Meta-Attributed Sales vs. Selliboo Verified Paystack Payments
              </h2>
              <p className="mt-0.5 text-xs text-[#524E6E]">
                {report.reconciliation.attributionNotice}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 border-t border-[#F1EFF9] pt-3 lg:grid-cols-2">
            {/* Left Side: Meta Modeled Attribution */}
            <div className="space-y-2 lg:border-r lg:border-[#F1EFF9] lg:pr-4">
              <div className="flex items-center justify-between text-xs">
                <span className="font-bold text-[#4C26DC]">
                  Meta-Reported Attribution ({report.query.attributionLabel})
                </span>
                <span className="text-[11px] text-[#524E6E]">Modeled by Meta Pixel / CAPI</span>
              </div>
              <div className="grid grid-cols-3 gap-2 pt-1 tabular-nums">
                <div>
                  <p className="text-[11px] text-[#524E6E]">Attributed Purchases</p>
                  <p className="mt-0.5 text-base font-bold text-[#16132B]">
                    {report.reconciliation.metaAttributedPurchases.availability === "available"
                      ? formatReportingMetricValue(
                          "purchases",
                          report.reconciliation.metaAttributedPurchases,
                          currency,
                        )
                      : "—"}
                  </p>
                  {report.reconciliation.metaAttributedPurchases.availability !== "available" && (
                    <p className="text-[10px] text-[#92400E]">
                      {getAvailabilityBadgeLabel(report.reconciliation.metaAttributedPurchases)}
                    </p>
                  )}
                </div>
                <div>
                  <p className="text-[11px] text-[#524E6E]">Meta Conversion Value</p>
                  <p className="mt-0.5 text-base font-bold text-[#16132B]">
                    {report.reconciliation.metaAttributedRevenueMinor.availability ===
                      "available" && report.reconciliation.metaAttributedRevenueMinor.value !== null
                      ? formatAdCurrencyMinor(
                          report.reconciliation.metaAttributedRevenueMinor.value,
                          currency,
                        )
                      : "—"}
                  </p>
                  {report.reconciliation.metaAttributedRevenueMinor.availability !==
                    "available" && (
                    <p className="text-[10px] text-[#924E6E]">
                      {getAvailabilityBadgeLabel(report.reconciliation.metaAttributedRevenueMinor)}
                    </p>
                  )}
                </div>
                <div>
                  <p className="text-[11px] text-[#524E6E]">Meta Reported ROAS</p>
                  <p className="mt-0.5 text-base font-bold text-[#16132B]">
                    {report.reconciliation.metaReportedRoas.availability === "available"
                      ? formatReportingMetricValue(
                          "roas",
                          report.reconciliation.metaReportedRoas,
                          currency,
                        )
                      : "—"}
                  </p>
                  {report.reconciliation.metaReportedRoas.availability !== "available" && (
                    <p className="text-[10px] text-[#92400E]">
                      {getAvailabilityBadgeLabel(report.reconciliation.metaReportedRoas)}
                    </p>
                  )}
                </div>
              </div>
            </div>

            {/* Right Side: Selliboo Verified Paystack Ledger */}
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-bold text-[#166534]">
                  Selliboo Verified Paystack Settlements ({paystackCurrency})
                </span>
                <span className="text-[11px] text-[#524E6E]">
                  Confirmed minus refunds · {timezoneName}
                </span>
              </div>
              <div className="grid grid-cols-3 gap-2 pt-1 tabular-nums">
                <div>
                  <p className="text-[11px] text-[#524E6E]">Ad-Linked Paid Orders</p>
                  <p className="mt-0.5 text-base font-bold text-[#16132B]">
                    {report.reconciliation.adLinkedConfirmedOrders}
                  </p>
                  <p className="text-[10px] text-[#524E6E]">
                    Net{" "}
                    {formatAdCurrencyMinor(
                      report.reconciliation.adLinkedNetSettlementMinor,
                      paystackCurrency,
                    )}
                  </p>
                </div>
                <div>
                  <p className="text-[11px] text-[#524E6E]">Storefront Paid Orders</p>
                  <p className="mt-0.5 text-base font-bold text-[#16132B]">
                    {report.reconciliation.storefrontConfirmedOrders}
                  </p>
                  <p className="text-[10px] text-[#524E6E]">
                    Net{" "}
                    {formatAdCurrencyMinor(
                      report.reconciliation.storefrontNetSettlementMinor,
                      paystackCurrency,
                    )}
                  </p>
                </div>
                <div>
                  <p className="text-[11px] text-[#524E6E]">Verified Paystack ROAS</p>
                  <p className="mt-0.5 text-base font-bold text-[#16132B]">
                    {report.reconciliation.adLinkedPaystackRoas.availability === "available"
                      ? formatReportingMetricValue(
                          "roas",
                          report.reconciliation.adLinkedPaystackRoas,
                          currency,
                        )
                      : "—"}
                  </p>
                  <p
                    className="truncate text-[10px] text-[#524E6E]"
                    title={report.reconciliation.adLinkedPaystackRoas.reason}
                  >
                    {report.reconciliation.adLinkedPaystackRoas.availability === "available"
                      ? `Storefront ${formatReportingMetricValue(
                          "roas",
                          report.reconciliation.storefrontPaystackRoas,
                          currency,
                        )}`
                      : report.reconciliation.adLinkedPaystackRoas.reason || "Unavailable"}
                  </p>
                </div>
              </div>
            </div>
          </div>
        </section>
      )}

      {/* Daily Trend Chart */}
      <section
        aria-label="Daily ad performance chart"
        className="rounded-2xl border border-[#E5E2F5] bg-white p-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 pb-3">
          <div>
            <h2 className="text-sm font-bold text-[#16132B]">
              Daily Trend ({report?.query.dateStart ?? "—"} to {report?.query.dateEnd ?? "—"})
            </h2>
            <p className="text-xs text-[#524E6E]">
              Aligned to Ad Account timezone ({timezoneName}) using synchronized daily Meta
              Insights.
            </p>
          </div>
          <div className="inline-flex items-center gap-1 rounded-xl border border-[#E5E2F5] bg-[#FAF9FE] p-1">
            <button
              type="button"
              onClick={() => setChartMode("spend_revenue")}
              className={`min-h-[32px] rounded-lg px-3 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                chartMode === "spend_revenue"
                  ? "bg-[#16132B] text-white"
                  : "text-[#524E6E] hover:text-[#16132B]"
              }`}
            >
              Spend vs. Revenue
            </button>
            <button
              type="button"
              onClick={() => setChartMode("traffic")}
              className={`min-h-[32px] rounded-lg px-3 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                chartMode === "traffic"
                  ? "bg-[#16132B] text-white"
                  : "text-[#524E6E] hover:text-[#16132B]"
              }`}
            >
              Impressions & Clicks
            </button>
          </div>
        </div>

        {chartData.length === 0 ? (
          <div className="flex h-48 flex-col items-center justify-center rounded-xl border border-dashed border-[#E5E2F5] bg-[#FAF9FE] px-4 text-center">
            <BarChart3 size={24} className="text-[#6039F5]" aria-hidden="true" />
            <p className="mt-2 text-xs font-bold text-[#16132B]">
              No daily trend points saved for this period yet
            </p>
            <p className="mt-0.5 text-xs text-[#524E6E]">
              Click Sync Live Insights to fetch daily Meta breakdown points alongside Paystack
              payments.
            </p>
          </div>
        ) : (
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={chartData} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#F1EFF9" />
                <XAxis
                  dataKey="date"
                  tick={{ fontSize: 11, fill: "#524E6E" }}
                  tickLine={false}
                  axisLine={{ stroke: "#E5E2F5" }}
                />
                <YAxis tick={{ fontSize: 11, fill: "#524E6E" }} tickLine={false} axisLine={false} />
                <Tooltip
                  content={
                    <ReportingChartTooltip
                      currency={currency}
                      paystackCurrency={paystackCurrency}
                      chartMode={chartMode}
                    />
                  }
                />
                {chartMode === "spend_revenue" ? (
                  <>
                    <Bar
                      dataKey="spendMajor"
                      name={`Amount spent (${currency})`}
                      fill="#6039F5"
                      radius={[4, 4, 0, 0]}
                    />
                    <Bar
                      dataKey="metaValueMajor"
                      name={`Meta-attributed value (${currency})`}
                      fill="#A78BFA"
                      radius={[4, 4, 0, 0]}
                    />
                    <Line
                      type="monotone"
                      dataKey="paystackMajor"
                      name={`Verified Paystack (${paystackCurrency})`}
                      stroke="#166534"
                      strokeWidth={2}
                      dot={{ r: 3 }}
                    />
                  </>
                ) : (
                  <>
                    <Bar
                      dataKey="impressions"
                      name="Impressions"
                      fill="#6039F5"
                      radius={[4, 4, 0, 0]}
                    />
                    <Line
                      type="monotone"
                      dataKey="clicks"
                      name="Clicks"
                      stroke="#16132B"
                      strokeWidth={2}
                      dot={{ r: 3 }}
                    />
                  </>
                )}
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        )}
      </section>

      {/* Granular Level Breakdown Table */}
      <section
        aria-label="Campaign, ad set, and ad performance breakdown"
        className="rounded-2xl border border-[#E5E2F5] bg-white p-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 pb-3">
          <div>
            <div className="flex flex-wrap items-center gap-1.5 text-sm font-bold text-[#16132B]">
              <Layers size={15} className="text-[#6039F5]" aria-hidden="true" />
              <span>
                {level === "campaign"
                  ? "Campaign Breakdown"
                  : level === "adset"
                    ? "Ad Set Breakdown"
                    : "Advertisement Breakdown"}
              </span>
              {(campaignFilterId || adSetFilterId) && (
                <span className="text-xs font-medium text-[#524E6E]">
                  {campaignFilterLabel ? `· ${campaignFilterLabel}` : ""}
                  {adSetFilterLabel ? ` / ${adSetFilterLabel}` : ""}
                </span>
              )}
            </div>
            {(campaignFilterId || adSetFilterId) && (
              <div className="mt-1 flex items-center gap-2 text-xs text-[#6039F5]">
                <button
                  type="button"
                  onClick={() => clearHierarchyFilters()}
                  className="font-semibold hover:underline"
                >
                  Clear hierarchy filter
                </button>
              </div>
            )}
          </div>

          <div className="relative w-full sm:w-64">
            <Search
              size={14}
              aria-hidden="true"
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[#7B7699]"
            />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={`Search ${level}s...`}
              aria-label={`Search ${level} rows`}
              className="field !min-h-[38px] !pl-8 !text-xs"
            />
          </div>
        </div>

        {loading ? (
          <div className="space-y-2 py-4" aria-busy="true">
            {[1, 2, 3].map((idx) => (
              <div key={idx} className="h-11 animate-pulse rounded-xl bg-[#FAF9FE]" />
            ))}
          </div>
        ) : filteredRows.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[#E5E2F5] bg-[#FAF9FE] px-4 py-8 text-center text-xs text-[#524E6E]">
            No {level} records matched your active filters for this Ad Account.
          </div>
        ) : (
          <>
            {/* Desktop Table */}
            <div className="hidden overflow-x-auto lg:block">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-[#E5E2F5] text-[11px] font-semibold text-[#524E6E]">
                    <th className="py-2.5 pr-3">Name</th>
                    <th className="py-2.5 pr-3 text-right">Amount spent</th>
                    <th className="py-2.5 pr-3 text-right">Impressions</th>
                    <th className="py-2.5 pr-3 text-right">Reach</th>
                    <th className="py-2.5 pr-3 text-right">Clicks</th>
                    <th className="py-2.5 pr-3 text-right">CTR</th>
                    <th className="py-2.5 pr-3 text-right">CPC</th>
                    <th className="py-2.5 pr-3 text-right">CPM</th>
                    <th className="py-2.5 pr-3 text-right">Leads</th>
                    <th className="py-2.5 pr-3 text-right">Purchases</th>
                    <th className="py-2.5 pr-3 text-right">ROAS</th>
                    <th className="py-2.5 pr-3 text-right">Paystack Verified</th>
                    {level !== "ad" && <th className="py-2.5 text-right">Drill Down</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F1EFF9] tabular-nums">
                  {filteredRows.map((row) => {
                    const renderCell = (metricKey: MetaAdMetricKey) => {
                      const m = row.metrics[metricKey];
                      const val =
                        m.availability === "available"
                          ? formatReportingMetricValue(metricKey, m, currency)
                          : "—";
                      const note = getAvailabilityBadgeLabel(m);
                      return (
                        <td
                          key={metricKey}
                          title={m.reason}
                          className="py-2.5 pr-3 text-right whitespace-nowrap"
                        >
                          <span className="font-semibold text-[#16132B]">{val}</span>
                          {note && <span className="block text-[10px] text-[#92400E]">{note}</span>}
                        </td>
                      );
                    };

                    return (
                      <tr key={row.entityId} className="hover:bg-[#FAF9FE]">
                        <td className="py-2.5 pr-3">
                          <p className="max-w-[220px] truncate font-bold text-[#16132B]">
                            {row.name}
                          </p>
                          <p className="text-[11px] text-[#524E6E]">
                            {row.effectiveStatus || row.status}
                            {row.campaignName && level !== "campaign"
                              ? ` · ${row.campaignName}`
                              : ""}
                          </p>
                        </td>
                        {METRIC_CARD_ORDER.map((k) => renderCell(k))}
                        <td className="py-2.5 pr-3 text-right whitespace-nowrap">
                          <span className="font-semibold text-[#166534]">
                            {row.verifiedPaystackOrders} orders
                          </span>
                          <span className="block text-[10px] text-[#524E6E]">
                            {formatAdCurrencyMinor(
                              row.verifiedPaystackRevenueMinor,
                              paystackCurrency,
                            )}
                          </span>
                        </td>
                        {level !== "ad" && (
                          <td className="py-2.5 text-right whitespace-nowrap">
                            {level === "campaign" ? (
                              <button
                                type="button"
                                onClick={() => handleDrillToAdSets(row)}
                                className="inline-flex items-center gap-1 rounded-lg border border-[#E5E2F5] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#6039F5] hover:border-[#C6C0DE]"
                              >
                                <span>Ad Sets</span>
                                <ChevronRight size={12} aria-hidden="true" />
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => handleDrillToAds(row)}
                                className="inline-flex items-center gap-1 rounded-lg border border-[#E5E2F5] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#6039F5] hover:border-[#C6C0DE]"
                              >
                                <span>Ads</span>
                                <ChevronRight size={12} aria-hidden="true" />
                              </button>
                            )}
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile / Tablet Stacked Cards */}
            <div className="space-y-2.5 lg:hidden">
              {filteredRows.map((row) => (
                <article
                  key={row.entityId}
                  className="rounded-xl border border-[#E5E2F5] bg-[#FAF9FE] p-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate text-xs font-bold text-[#16132B]">{row.name}</p>
                      <p className="text-[11px] text-[#524E6E]">
                        {row.effectiveStatus || row.status}
                        {row.campaignName && level !== "campaign" ? ` · ${row.campaignName}` : ""}
                      </p>
                    </div>
                    {level !== "ad" && (
                      <button
                        type="button"
                        onClick={() =>
                          level === "campaign" ? handleDrillToAdSets(row) : handleDrillToAds(row)
                        }
                        className="inline-flex items-center gap-1 rounded-lg border border-[#E5E2F5] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#6039F5] shrink-0"
                      >
                        <span>{level === "campaign" ? "Ad Sets" : "Ads"}</span>
                        <ChevronRight size={12} aria-hidden="true" />
                      </button>
                    )}
                  </div>

                  <div className="mt-2.5 grid grid-cols-2 gap-2 border-t border-[#E5E2F5] pt-2 text-[11px] tabular-nums sm:grid-cols-5">
                    {METRIC_CARD_ORDER.map((k) => {
                      const def = metricDefByKey.get(k);
                      const m = row.metrics[k];
                      return (
                        <div key={k}>
                          <span className="block text-[#524E6E]">{def?.label}</span>
                          <span className="font-bold text-[#16132B]">
                            {m.availability === "available"
                              ? formatReportingMetricValue(k, m, currency)
                              : getAvailabilityBadgeLabel(m) || "—"}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </article>
              ))}
            </div>
          </>
        )}
      </section>

      {/* Historical Synchronization Archive */}
      {report && report.historicalSnapshots.length > 0 && (
        <section
          aria-label="Synchronized historical reporting snapshots"
          className="rounded-2xl border border-[#E5E2F5] bg-white p-4"
        >
          <div className="flex items-center justify-between gap-2 pb-3">
            <div className="flex items-center gap-2">
              <History size={15} className="text-[#6039F5]" aria-hidden="true" />
              <h2 className="text-sm font-bold text-[#16132B]">
                Synchronized Historical Snapshots ({report.historicalSnapshots.length})
              </h2>
            </div>
            <span className="text-[11px] text-[#524E6E]">
              Click a snapshot to load persisted historical data
            </span>
          </div>

          <div className="divide-y divide-[#F1EFF9] border-t border-[#F1EFF9]">
            {report.historicalSnapshots.slice(0, 12).map((snap) => (
              <div
                key={snap.snapshotId}
                className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs tabular-nums"
              >
                <div className="min-w-0">
                  <p className="font-semibold text-[#16132B]">
                    {snap.dateStart} to {snap.dateEnd} · {snap.level} · {snap.attributionLabel}
                  </p>
                  <p className="text-[11px] text-[#524E6E]">
                    {snap.rowCount} rows · Spend{" "}
                    {formatAdCurrencyMinor(snap.totalSpendMinor, snap.currency)} ·{" "}
                    {snap.timezoneName} · Synced {new Date(snap.syncedAt).toLocaleString()}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => handleLoadHistoricalSnapshot(snap)}
                  className="inline-flex min-h-[32px] items-center rounded-lg border border-[#E5E2F5] bg-[#FAF9FE] px-3 text-[11px] font-semibold text-[#16132B] hover:border-[#C6C0DE] hover:bg-white whitespace-nowrap shrink-0"
                >
                  Load Snapshot
                </button>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
