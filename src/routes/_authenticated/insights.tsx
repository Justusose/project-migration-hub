import { useEffect, useMemo, useRef, useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowDownRight,
  ArrowRight,
  ArrowUpRight,
  BarChart3,
  Clock,
  Download,
  LineChart as LineChartIcon,
  MessageSquare,
  MoreHorizontal,
  Printer,
  RefreshCw,
  Sparkles,
  TrendingUp,
  Users,
  Wallet,
} from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { AppShell, Empty, naira } from "@/components/app-shell";
import {
  buildInsightsCsvExport,
  formatDurationHours,
  type AiNextStep,
  type InsightsCustomerMoneyRow,
  type InsightsRangeDays,
} from "@/lib/insights";
import { fetchInsightsWorkspace, generateInsightsAiAdvisor } from "@/lib/storefront-sync";
import { withImpersonationFetch } from "@/lib/admin";
import { getActiveAccessToken } from "@/lib/auth-session";
import { fetchMetaSocialInsights, syncMetaSocialInsights } from "@/lib/meta-sync";
import type { MetaMetricCatalogItem, MetaSocialInsightRow } from "@/lib/meta-capabilities";

export const Route = createFileRoute("/_authenticated/insights")({
  head: () => ({
    meta: [
      { title: "Insights · selliboo" },
      {
        name: "description",
        content:
          "See where your money and customers are, track weekly performance, and get AI growth recommendations.",
      },
      { property: "og:title", content: "Insights · selliboo" },
      {
        property: "og:description",
        content:
          "Weekly brief, revenue & channel analytics, repeat-customer trends, and AI next steps.",
      },
    ],
  }),
  component: InsightsPage,
});

type GraphMetric = "revenue" | "repeat" | "ttp" | "channel";
type ChartType = "bar" | "line";
type AnalysisTab = "money" | "retention" | "channels";

function downloadTextFile(filename: string, content: string, mime = "text/csv;charset=utf-8") {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function buildFollowUpTargetsCsv(
  unpaid: InsightsCustomerMoneyRow[],
  lapsed: InsightsCustomerMoneyRow[],
): string {
  const esc = (v: string | number | null) => {
    const s = String(v ?? "");
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const header = [
    "Name",
    "Phone",
    "Channel",
    "Segment",
    "Owes (NGN)",
    "Past Spend (NGN)",
    "Days Quiet",
  ];
  const combined = [...unpaid, ...lapsed];
  const rows = combined.map((c) =>
    [
      c.name,
      c.phone || "No phone",
      c.channel,
      c.segmentLabel,
      c.owesAmount,
      c.totalSpent,
      c.daysSinceLastPurchase ?? "—",
    ]
      .map(esc)
      .join(","),
  );
  return "\uFEFF" + [header.map(esc).join(","), ...rows].join("\n");
}

function formatCompactNaira(value: number): string {
  if (value >= 1_000_000) return `₦${(value / 1_000_000).toFixed(1).replace(/\.0$/, "")}m`;
  if (value >= 1_000) return `₦${Math.round(value / 1_000)}k`;
  return `₦${value}`;
}

function formatDateTimeShort(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function priorityStyle(priority: AiNextStep["priority"]): { label: string; colorClass: string } {
  if (priority === "high") return { label: "High priority", colorClass: "text-[#B42318]" };
  if (priority === "medium") return { label: "Medium priority", colorClass: "text-[#9A5B00]" };
  return { label: "Low priority", colorClass: "text-[#6039F5]" };
}

function InsightsPage() {
  const qc = useQueryClient();
  const [days, setDays] = useState<InsightsRangeDays>(30);
  const [graphMetric, setGraphMetric] = useState<GraphMetric>("revenue");
  const [chartType, setChartType] = useState<ChartType>("bar");
  const [analysisTab, setAnalysisTab] = useState<AnalysisTab>("money");
  const [mobileOptionsOpen, setMobileOptionsOpen] = useState(false);
  const [toast, setToast] = useState("");
  const [aiError, setAiError] = useState("");
  const [socialPlatformTab, setSocialPlatformTab] = useState<"facebook" | "instagram">("facebook");
  const [showMetricCatalog, setShowMetricCatalog] = useState(false);
  const [socialSyncBusy, setSocialSyncBusy] = useState(false);
  const mobileOptionsRef = useRef<HTMLDivElement | null>(null);

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast((cur) => (cur === msg ? "" : cur));
    }, 3500);
  };

  useEffect(() => {
    if (!mobileOptionsOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (mobileOptionsRef.current && !mobileOptionsRef.current.contains(e.target as Node)) {
        setMobileOptionsOpen(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [mobileOptionsOpen]);

  const {
    data: workspace,
    isLoading,
    isFetching,
    error,
  } = useQuery({
    queryKey: ["insightsWorkspace", days],
    queryFn: () => fetchInsightsWorkspace(days),
  });

  const aiMutation = useMutation({
    mutationFn: () => generateInsightsAiAdvisor(days),
    onMutate: () => {
      setAiError("");
    },
    onSuccess: (res) => {
      if (res.error || !res.aiBrief) {
        setAiError(res.error || "Could not generate AI next steps.");
        return;
      }
      qc.setQueryData(["insightsWorkspace", days], (prev: typeof workspace) =>
        prev ? { ...prev, lastAiBrief: res.aiBrief } : prev,
      );
      showToast("AI growth brief updated from your live shop signals.");
    },
    onError: (err) => {
      setAiError(err instanceof Error ? err.message : "Could not reach AI advisor.");
    },
  });

  const handleExportFullCsv = () => {
    if (!workspace) return;
    const csv = buildInsightsCsvExport(workspace);
    downloadTextFile(`oja-insights-${days}d-${new Date().toISOString().slice(0, 10)}.csv`, csv);
    showToast("Insights CSV exported.");
  };

  const handleExportTargetsCsv = () => {
    if (!workspace) return;
    const csv = buildFollowUpTargetsCsv(workspace.unpaidCustomers, workspace.lapsedCustomers);
    downloadTextFile(`oja-recovery-targets-${new Date().toISOString().slice(0, 10)}.csv`, csv);
    showToast("Unpaid & lapsed buyer list exported.");
  };

  const socialInsightsQuery = useQuery({
    queryKey: ["metaSocialInsights"],
    queryFn: async () => {
      const res = await fetchMetaSocialInsights();
      return res.ok && res.data
        ? res.data
        : { catalog: [] as MetaMetricCatalogItem[], rows: [] as MetaSocialInsightRow[] };
    },
  });

  const handleSyncSocialInsights = async () => {
    setSocialSyncBusy(true);
    try {
      const res = await syncMetaSocialInsights();
      if (!res.ok) {
        showToast(res.error || "Could not sync Meta social insights.");
        return;
      }
      await qc.invalidateQueries({ queryKey: ["metaSocialInsights"] });
      showToast("Meta Social Insights refreshed.");
    } finally {
      setSocialSyncBusy(false);
    }
  };

  const handleExportSocialInsightsCsv = async () => {
    const token = await getActiveAccessToken();
    if (!token) return;
    const res = await withImpersonationFetch("/api/meta/insights/export", {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      showToast("Could not export social insights CSV.");
      return;
    }
    const csv = await res.text();
    downloadTextFile(`selliboo-meta-insights-${new Date().toISOString().slice(0, 10)}.csv`, csv);
    showToast("Non-PII Meta Social Insights CSV exported.");
  };

  const handlePrintReport = () => {
    setMobileOptionsOpen(false);
    window.print();
  };

  const channelChartData = useMemo(() => {
    if (!workspace) return [];
    return workspace.channels.map((ch) => ({
      name: ch.channel,
      revenue: ch.revenue,
      orders: ch.ordersCount,
      paid: ch.paidCount,
      conversion: ch.conversionRatePct,
    }));
  }, [workspace]);

  const summary = workspace?.summary;
  const weekly = workspace?.weeklyBrief;
  const aiBrief = workspace?.lastAiBrief ?? null;

  return (
    <AppShell
      title="Insights"
      intro="See where your money and customers are, track weekly momentum, and act on AI next steps."
      headerAction={
        <div className="flex items-center gap-2">
          {/* Period switcher */}
          <div
            role="group"
            aria-label="Analysis window"
            className="inline-flex items-center rounded-lg border border-[#E5E2F5] bg-white p-0.5"
          >
            {([7, 30, 90] as const).map((opt) => (
              <button
                key={opt}
                type="button"
                onClick={() => setDays(opt)}
                className={`h-8 cursor-pointer rounded-md px-2.5 text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${
                  days === opt ? "bg-[#16132B] text-white" : "text-[#524E6E] hover:text-[#16132B]"
                }`}
              >
                {opt}D
              </button>
            ))}
          </div>

          {/* Desktop export & AI trigger */}
          <button
            type="button"
            onClick={handleExportFullCsv}
            disabled={!workspace}
            className="hidden h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-[#E5E2F5] bg-white px-3 text-xs font-semibold text-[#16132B] whitespace-nowrap shrink-0 transition-colors hover:bg-[#F7F6FC] disabled:opacity-50 md:inline-flex"
          >
            <Download className="h-3.5 w-3.5 text-[#524E6E]" />
            Export CSV
          </button>

          <button
            type="button"
            onClick={() => aiMutation.mutate()}
            disabled={!workspace || aiMutation.isPending}
            className="hidden h-9 cursor-pointer items-center gap-1.5 rounded-lg bg-[#16132B] px-3.5 text-xs font-semibold text-white whitespace-nowrap shrink-0 transition-colors hover:bg-[#6039F5] disabled:opacity-60 sm:inline-flex"
          >
            {aiMutation.isPending ? (
              <RefreshCw className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Sparkles className="h-3.5 w-3.5 text-[#D8FA78]" />
            )}
            {aiMutation.isPending
              ? "Analyzing..."
              : aiBrief
                ? "Refresh AI brief"
                : "Get AI next steps"}
          </button>

          {/* Mobile compact options menu */}
          <div className="relative md:hidden" ref={mobileOptionsRef}>
            <button
              type="button"
              onClick={() => setMobileOptionsOpen((v) => !v)}
              aria-label="More insights actions"
              className="inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg border border-[#E5E2F5] bg-white text-[#16132B] hover:bg-[#F7F6FC]"
            >
              <MoreHorizontal className="h-4 w-4" />
            </button>
            {mobileOptionsOpen && (
              <div className="absolute right-0 top-10 z-30 w-52 rounded-xl border border-[#E5E2F5] bg-white p-1.5 shadow-lg">
                <button
                  type="button"
                  onClick={() => {
                    setMobileOptionsOpen(false);
                    aiMutation.mutate();
                  }}
                  disabled={!workspace || aiMutation.isPending}
                  className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-semibold text-[#16132B] hover:bg-[#F7F6FC] sm:hidden"
                >
                  <Sparkles className="h-3.5 w-3.5 text-[#6039F5]" />
                  {aiBrief ? "Refresh AI brief" : "Get AI next steps"}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMobileOptionsOpen(false);
                    handleExportFullCsv();
                  }}
                  disabled={!workspace}
                  className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-medium text-[#16132B] hover:bg-[#F7F6FC]"
                >
                  <Download className="h-3.5 w-3.5 text-[#524E6E]" />
                  Export full CSV
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMobileOptionsOpen(false);
                    handleExportTargetsCsv();
                  }}
                  disabled={!workspace}
                  className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-medium text-[#16132B] hover:bg-[#F7F6FC]"
                >
                  <Users className="h-3.5 w-3.5 text-[#524E6E]" />
                  Export unpaid & lapsed CSV
                </button>
                <button
                  type="button"
                  onClick={handlePrintReport}
                  className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-medium text-[#16132B] hover:bg-[#F7F6FC]"
                >
                  <Printer className="h-3.5 w-3.5 text-[#524E6E]" />
                  Print report
                </button>
              </div>
            )}
          </div>
        </div>
      }
    >
      {toast && (
        <div
          role="status"
          className="mb-4 flex items-center justify-between rounded-lg border border-[#C6C0DE] bg-[#ECFDF5] px-4 py-2.5 text-xs font-medium text-[#16132B]"
        >
          <span>{toast}</span>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="mb-4 rounded-xl border border-[#F3C5C0] bg-[#FEF2F2] px-4 py-3 text-sm text-[#991B1B]"
        >
          Could not load business insights: {(error as Error).message}
        </div>
      )}

      {isLoading ? (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {[0, 1, 2, 3].map((k) => (
              <div
                key={k}
                className="h-28 animate-pulse rounded-xl border border-[#E5E2F5] bg-white"
              />
            ))}
          </div>
          <div className="h-52 animate-pulse rounded-xl border border-[#E5E2F5] bg-white" />
          <div className="h-80 animate-pulse rounded-xl border border-[#E5E2F5] bg-white" />
        </div>
      ) : workspace && summary && weekly ? (
        <div className="space-y-6">
          {/* 1. SUMMARY CARDS */}
          <section aria-label="Key business figures">
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
              {/* Card 1: Revenue collected */}
              <div className="rounded-xl border border-[#E5E2F5] bg-white p-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-[#524E6E]">Money collected</span>
                  <Wallet className="h-4 w-4 shrink-0 text-[#6039F5]" />
                </div>
                <div className="mt-2 text-xl font-bold tracking-tight text-[#16132B] tabular-nums sm:text-2xl">
                  {naira(summary.revenue)}
                </div>
                <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#524E6E] tabular-nums">
                  {summary.revenueDeltaPct !== null ? (
                    <span
                      className={`inline-flex items-center gap-0.5 font-semibold ${
                        summary.revenueDeltaPct >= 0 ? "text-[#6039F5]" : "text-[#B42318]"
                      }`}
                    >
                      {summary.revenueDeltaPct >= 0 ? (
                        <ArrowUpRight className="h-3.5 w-3.5" />
                      ) : (
                        <ArrowDownRight className="h-3.5 w-3.5" />
                      )}
                      {summary.revenueDeltaPct >= 0 ? "+" : ""}
                      {summary.revenueDeltaPct}%
                    </span>
                  ) : null}
                  <span>
                    {summary.paidOrdersCount} paid · avg {naira(summary.averageOrderValue)}
                  </span>
                </div>
              </div>

              {/* Card 2: Unpaid orders */}
              <div className="rounded-xl border border-[#E5E2F5] bg-white p-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-[#524E6E]">Unpaid orders</span>
                  <Link
                    to="/payments"
                    className="text-xs font-semibold text-[#6039F5] hover:underline whitespace-nowrap shrink-0"
                  >
                    Collect
                  </Link>
                </div>
                <div className="mt-2 text-xl font-bold tracking-tight text-[#16132B] tabular-nums sm:text-2xl">
                  {naira(summary.unpaidTotal)}
                </div>
                <div className="mt-1.5 text-xs text-[#524E6E] tabular-nums">
                  {summary.unpaidOrdersCount} order{summary.unpaidOrdersCount === 1 ? "" : "s"}{" "}
                  waiting
                  {summary.unpaidTotal > 0 ? " for transfer or card" : " · all clear"}
                </div>
              </div>

              {/* Card 3: Repeat customer rate */}
              <div className="rounded-xl border border-[#E5E2F5] bg-white p-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-[#524E6E]">Repeat-customer rate</span>
                  <Users className="h-4 w-4 shrink-0 text-[#6039F5]" />
                </div>
                <div className="mt-2 text-xl font-bold tracking-tight text-[#16132B] tabular-nums sm:text-2xl">
                  {summary.repeatCustomerRatePct}%
                </div>
                <div className="mt-1.5 text-xs text-[#524E6E] tabular-nums">
                  {summary.repeatCustomersCount} of {summary.buyingCustomersCount} buyers ·{" "}
                  {summary.lapsedCustomersCount} lapsed
                </div>
              </div>

              {/* Card 4: Time to payment */}
              <div className="rounded-xl border border-[#E5E2F5] bg-white p-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-[#524E6E]">Time to payment</span>
                  <Clock className="h-4 w-4 shrink-0 text-[#6039F5]" />
                </div>
                <div className="mt-2 text-xl font-bold tracking-tight text-[#16132B] tabular-nums sm:text-2xl">
                  {formatDurationHours(
                    summary.medianTimeToPaymentHours ?? summary.avgTimeToPaymentHours,
                  )}
                </div>
                <div className="mt-1.5 text-xs text-[#524E6E] tabular-nums">
                  {summary.fastPaySharePct !== null
                    ? `${summary.fastPaySharePct}% paid within 24h · avg ${formatDurationHours(summary.avgTimeToPaymentHours)}`
                    : "Measures order-to-payment speed"}
                </div>
              </div>
            </div>
          </section>

          {/* 2. WEEKLY BRIEF */}
          <section
            aria-label="Weekly brief"
            className="rounded-xl border border-[#E5E2F5] bg-white overflow-hidden"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E5E2F5] px-4 py-3.5 sm:px-5">
              <div>
                <h2 className="text-base font-bold text-[#16132B]">Weekly brief</h2>
                <p className="text-xs text-[#524E6E]">
                  Last 7 days compared with the previous 7 days
                  {isFetching ? " · updating…" : ""}
                </p>
              </div>
              <span className="text-xs font-medium text-[#524E6E] tabular-nums">
                {workspace.businessName} · {workspace.businessType}
              </span>
            </div>

            <div className="grid grid-cols-1 divide-y divide-[#E5E2F5] sm:grid-cols-2 sm:divide-y-0 lg:grid-cols-4 lg:divide-x">
              {/* Weekly Sales */}
              <div className="p-4 sm:p-5">
                <div className="text-xs font-medium text-[#524E6E]">Sales (last 7 days)</div>
                <div className="mt-1.5 text-lg font-bold text-[#16132B] tabular-nums">
                  {naira(weekly.weekRevenue)}
                </div>
                <div className="mt-1 text-xs text-[#524E6E] tabular-nums">
                  {weekly.weekPaidOrdersCount} paid order
                  {weekly.weekPaidOrdersCount === 1 ? "" : "s"}
                  {weekly.weekRevenueDeltaPct !== null ? (
                    <>
                      {" · "}
                      <span
                        className={
                          weekly.weekRevenueDeltaPct >= 0
                            ? "font-semibold text-[#6039F5]"
                            : "font-semibold text-[#B42318]"
                        }
                      >
                        {weekly.weekRevenueDeltaPct >= 0 ? "+" : ""}
                        {weekly.weekRevenueDeltaPct}% vs prior week
                      </span>
                    </>
                  ) : null}
                </div>
              </div>

              {/* Best Sellers */}
              <div className="border-[#E5E2F5] p-4 sm:border-l sm:p-5 lg:border-l-0">
                <div className="text-xs font-medium text-[#524E6E]">Best sellers</div>
                {weekly.bestSellers.length === 0 ? (
                  <p className="mt-2 text-xs text-[#524E6E]">No paid item sales recorded yet.</p>
                ) : (
                  <ul className="mt-1.5 space-y-1">
                    {weekly.bestSellers.slice(0, 3).map((item, idx) => (
                      <li
                        key={item.name}
                        className="flex items-center justify-between gap-2 text-xs text-[#16132B]"
                      >
                        <span className="truncate">
                          <span className="mr-1.5 font-semibold text-[#524E6E] tabular-nums">
                            {idx + 1}.
                          </span>
                          {item.name}
                        </span>
                        <span className="shrink-0 font-semibold tabular-nums">
                          {naira(item.revenue)}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {/* Unpaid Orders */}
              <div className="border-t border-[#E5E2F5] p-4 sm:p-5 lg:border-t-0">
                <div className="text-xs font-medium text-[#524E6E]">Unpaid orders</div>
                <div className="mt-1.5 text-lg font-bold text-[#16132B] tabular-nums">
                  {naira(weekly.unpaidOrdersTotal)}
                </div>
                <div className="mt-1 text-xs text-[#524E6E]">
                  <span className="tabular-nums">{weekly.unpaidOrdersCount} pending</span>
                  {weekly.unpaidCustomerNames.length > 0
                    ? ` · ${weekly.unpaidCustomerNames.join(", ")}`
                    : " · no open balances"}
                </div>
              </div>

              {/* Lapsed Customers */}
              <div className="border-t border-[#E5E2F5] p-4 sm:border-l sm:p-5 lg:border-t-0 lg:border-l-0">
                <div className="text-xs font-medium text-[#524E6E]">Lapsed customers (30+d)</div>
                <div className="mt-1.5 text-lg font-bold text-[#16132B] tabular-nums">
                  {weekly.lapsedCustomersCount} buyer{weekly.lapsedCustomersCount === 1 ? "" : "s"}
                </div>
                <div className="mt-1 text-xs text-[#524E6E]">
                  {weekly.lapsedCustomersCount > 0 ? (
                    <>
                      <span className="tabular-nums">
                        {naira(weekly.lapsedPastSpend)} past spend
                      </span>
                      {weekly.lapsedCustomerNames.length > 0
                        ? ` · ${weekly.lapsedCustomerNames.join(", ")}`
                        : ""}
                    </>
                  ) : (
                    "All past buyers purchased within 30 days"
                  )}
                </div>
              </div>
            </div>

            {/* One Suggested Action footer */}
            <div className="flex flex-col gap-3 border-t border-[#E5E2F5] bg-[#F7F6FC] px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:px-5">
              <div className="min-w-0">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-[#6039F5]">
                  One suggested action this week
                </div>
                <div className="mt-0.5 text-sm font-semibold text-[#16132B]">
                  {weekly.oneSuggestedAction.title}
                </div>
                <p className="mt-0.5 text-xs text-[#524E6E]">{weekly.oneSuggestedAction.detail}</p>
              </div>
              <Link
                to={weekly.oneSuggestedAction.actionRoute}
                className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg bg-[#16132B] px-3.5 text-xs font-semibold text-white whitespace-nowrap shrink-0 transition-colors hover:bg-[#6039F5]"
              >
                {weekly.oneSuggestedAction.actionLabel}
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>
          </section>

          {/* 3. DASHBOARD GRAPH + AI GROWTH ADVISOR */}
          <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
            {/* Dashboard Graph (7 cols on xl) */}
            <section
              aria-label="Performance charts"
              className="rounded-xl border border-[#E5E2F5] bg-white p-4 sm:p-5 xl:col-span-7"
            >
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <h2 className="text-base font-bold text-[#16132B]">Performance trends</h2>
                  <p className="text-xs text-[#524E6E]">
                    Switch metrics or toggle between bar and line views
                  </p>
                </div>

                {/* Bar / Line switcher */}
                <div
                  role="group"
                  aria-label="Chart type"
                  className="inline-flex self-start rounded-lg border border-[#E5E2F5] bg-[#F7F6FC] p-0.5"
                >
                  <button
                    type="button"
                    onClick={() => setChartType("bar")}
                    className={`inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${
                      chartType === "bar"
                        ? "bg-white text-[#16132B] shadow-2xs"
                        : "text-[#524E6E] hover:text-[#16132B]"
                    }`}
                  >
                    <BarChart3 className="h-3.5 w-3.5" />
                    Bar
                  </button>
                  <button
                    type="button"
                    onClick={() => setChartType("line")}
                    className={`inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${
                      chartType === "line"
                        ? "bg-white text-[#16132B] shadow-2xs"
                        : "text-[#524E6E] hover:text-[#16132B]"
                    }`}
                  >
                    <LineChartIcon className="h-3.5 w-3.5" />
                    Line
                  </button>
                </div>
              </div>

              {/* Metric selector tabs */}
              <div className="mt-4 flex gap-1.5 overflow-x-auto pb-1">
                {(
                  [
                    { id: "revenue", label: "Revenue trend" },
                    { id: "repeat", label: "Repeat-customer rate" },
                    { id: "ttp", label: "Time to payment" },
                    { id: "channel", label: "Performance by channel" },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setGraphMetric(tab.id)}
                    className={`h-8 cursor-pointer rounded-lg border px-3 text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${
                      graphMetric === tab.id
                        ? "border-[#16132B] bg-[#16132B] text-white"
                        : "border-[#E5E2F5] bg-white text-[#524E6E] hover:border-[#C6C0DE] hover:text-[#16132B]"
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              {/* Chart Canvas */}
              <div className="mt-4 h-72 w-full">
                {workspace.series.every((b) => b.ordersCount === 0) &&
                channelChartData.length === 0 ? (
                  <Empty>
                    No order activity in the last {days} days yet. Record an order or connect your
                    storefront to plot live trends.
                  </Empty>
                ) : graphMetric === "channel" ? (
                  <ResponsiveContainer width="100%" height="100%">
                    {chartType === "bar" ? (
                      <BarChart
                        data={channelChartData}
                        margin={{ top: 10, right: 12, left: 0, bottom: 4 }}
                      >
                        <CartesianGrid strokeDasharray="3 3" stroke="#E5E2F5" vertical={false} />
                        <XAxis
                          dataKey="name"
                          tick={{ fill: "#524E6E", fontSize: 12 }}
                          axisLine={{ stroke: "#E5E2F5" }}
                          tickLine={false}
                        />
                        <YAxis
                          tickFormatter={formatCompactNaira}
                          tick={{ fill: "#524E6E", fontSize: 11 }}
                          axisLine={false}
                          tickLine={false}
                          width={56}
                        />
                        <Tooltip
                          formatter={(val: number, name: string) =>
                            name === "Revenue" ? [naira(Number(val)), "Revenue"] : [val, name]
                          }
                          contentStyle={{
                            borderRadius: 10,
                            borderColor: "#E5E2F5",
                            fontSize: 12,
                          }}
                        />
                        <Legend wrapperStyle={{ fontSize: 12 }} />
                        <Bar
                          dataKey="revenue"
                          name="Revenue"
                          fill="#16132B"
                          radius={[6, 6, 0, 0]}
                          maxBarSize={48}
                        />
                      </BarChart>
                    ) : (
                      <LineChart
                        data={workspace.series}
                        margin={{ top: 10, right: 12, left: 0, bottom: 4 }}
                      >
                        <CartesianGrid strokeDasharray="3 3" stroke="#E5E2F5" vertical={false} />
                        <XAxis
                          dataKey="label"
                          tick={{ fill: "#524E6E", fontSize: 11 }}
                          axisLine={{ stroke: "#E5E2F5" }}
                          tickLine={false}
                        />
                        <YAxis
                          tickFormatter={formatCompactNaira}
                          tick={{ fill: "#524E6E", fontSize: 11 }}
                          axisLine={false}
                          tickLine={false}
                          width={56}
                        />
                        <Tooltip
                          formatter={(val: number, name: string) => [naira(Number(val)), name]}
                          contentStyle={{
                            borderRadius: 10,
                            borderColor: "#E5E2F5",
                            fontSize: 12,
                          }}
                        />
                        <Legend wrapperStyle={{ fontSize: 12 }} />
                        <Line
                          type="monotone"
                          dataKey="whatsappRevenue"
                          name="WhatsApp"
                          stroke="#6039F5"
                          strokeWidth={2.5}
                          dot={{ r: 3 }}
                        />
                        <Line
                          type="monotone"
                          dataKey="instagramRevenue"
                          name="Instagram"
                          stroke="#C2410C"
                          strokeWidth={2.2}
                          dot={{ r: 3 }}
                        />
                        <Line
                          type="monotone"
                          dataKey="websiteRevenue"
                          name="Website"
                          stroke="#16132B"
                          strokeWidth={2.2}
                          dot={{ r: 3 }}
                        />
                      </LineChart>
                    )}
                  </ResponsiveContainer>
                ) : (
                  <ResponsiveContainer width="100%" height="100%">
                    {chartType === "bar" ? (
                      <BarChart
                        data={workspace.series}
                        margin={{ top: 10, right: 12, left: 0, bottom: 4 }}
                      >
                        <CartesianGrid strokeDasharray="3 3" stroke="#E5E2F5" vertical={false} />
                        <XAxis
                          dataKey="label"
                          tick={{ fill: "#524E6E", fontSize: 11 }}
                          axisLine={{ stroke: "#E5E2F5" }}
                          tickLine={false}
                        />
                        <YAxis
                          tickFormatter={(v: number) =>
                            graphMetric === "revenue"
                              ? formatCompactNaira(v)
                              : graphMetric === "repeat"
                                ? `${v}%`
                                : `${v}h`
                          }
                          tick={{ fill: "#524E6E", fontSize: 11 }}
                          axisLine={false}
                          tickLine={false}
                          width={56}
                        />
                        <Tooltip
                          formatter={(val: number) => {
                            if (graphMetric === "revenue") return [naira(Number(val)), "Revenue"];
                            if (graphMetric === "repeat") return [`${val}%`, "Repeat order share"];
                            return [`${val} hrs`, "Avg time to payment"];
                          }}
                          contentStyle={{
                            borderRadius: 10,
                            borderColor: "#E5E2F5",
                            fontSize: 12,
                          }}
                        />
                        <Bar
                          dataKey={
                            graphMetric === "revenue"
                              ? "revenue"
                              : graphMetric === "repeat"
                                ? "repeatRatePct"
                                : "avgTimeToPaymentHours"
                          }
                          fill={
                            graphMetric === "revenue"
                              ? "#6039F5"
                              : graphMetric === "repeat"
                                ? "#16132B"
                                : "#D97706"
                          }
                          radius={[5, 5, 0, 0]}
                          maxBarSize={36}
                        />
                      </BarChart>
                    ) : (
                      <LineChart
                        data={workspace.series}
                        margin={{ top: 10, right: 12, left: 0, bottom: 4 }}
                      >
                        <CartesianGrid strokeDasharray="3 3" stroke="#E5E2F5" vertical={false} />
                        <XAxis
                          dataKey="label"
                          tick={{ fill: "#524E6E", fontSize: 11 }}
                          axisLine={{ stroke: "#E5E2F5" }}
                          tickLine={false}
                        />
                        <YAxis
                          tickFormatter={(v: number) =>
                            graphMetric === "revenue"
                              ? formatCompactNaira(v)
                              : graphMetric === "repeat"
                                ? `${v}%`
                                : `${v}h`
                          }
                          tick={{ fill: "#524E6E", fontSize: 11 }}
                          axisLine={false}
                          tickLine={false}
                          width={56}
                        />
                        <Tooltip
                          formatter={(val: number) => {
                            if (graphMetric === "revenue") return [naira(Number(val)), "Revenue"];
                            if (graphMetric === "repeat") return [`${val}%`, "Repeat order share"];
                            return [`${val} hrs`, "Avg time to payment"];
                          }}
                          contentStyle={{
                            borderRadius: 10,
                            borderColor: "#E5E2F5",
                            fontSize: 12,
                          }}
                        />
                        <Line
                          type="monotone"
                          dataKey={
                            graphMetric === "revenue"
                              ? "revenue"
                              : graphMetric === "repeat"
                                ? "repeatRatePct"
                                : "avgTimeToPaymentHours"
                          }
                          stroke={
                            graphMetric === "revenue"
                              ? "#6039F5"
                              : graphMetric === "repeat"
                                ? "#16132B"
                                : "#D97706"
                          }
                          strokeWidth={2.5}
                          dot={{ r: 3.5 }}
                          activeDot={{ r: 5 }}
                        />
                      </LineChart>
                    )}
                  </ResponsiveContainer>
                )}
              </div>
            </section>

            {/* AI Growth Advisor (5 cols on xl) */}
            <section
              aria-label="AI recommended next steps"
              className="rounded-xl border border-[#E5E2F5] bg-white p-4 sm:p-5 xl:col-span-5"
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-[#6039F5]">
                    <Sparkles className="h-3.5 w-3.5" />
                    AI Growth Advisor
                  </div>
                  <h2 className="mt-0.5 text-base font-bold text-[#16132B]">
                    Recommended next steps
                  </h2>
                  <p className="mt-0.5 text-xs text-[#524E6E]">
                    Grounded in {workspace.businessType}, social trends, customer behavior & chat
                    history
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => aiMutation.mutate()}
                  disabled={aiMutation.isPending}
                  className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-[#E5E2F5] bg-white px-2.5 text-xs font-semibold text-[#16132B] whitespace-nowrap shrink-0 hover:bg-[#F7F6FC] disabled:opacity-50"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${aiMutation.isPending ? "animate-spin" : ""}`}
                  />
                  {aiBrief ? "Refresh" : "Analyze"}
                </button>
              </div>

              {aiError && (
                <div
                  role="alert"
                  className="mt-3 rounded-lg border border-[#F3C5C0] bg-[#FEF2F2] px-3 py-2.5 text-xs text-[#991B1B]"
                >
                  {aiError}
                </div>
              )}

              {!workspace.geminiConfigured && !aiBrief && (
                <div className="mt-4 rounded-lg border border-[#E5E2F5] bg-[#F7F6FC] p-3.5 text-xs text-[#524E6E]">
                  Add <span className="font-semibold text-[#16132B]">GEMINI_API_KEY</span> in{" "}
                  <span className="font-semibold text-[#16132B]">Settings &gt; Secrets</span> to
                  unlock live AI analysis across your chats, industry data, and social channels.
                </div>
              )}

              {aiBrief ? (
                <div className="mt-4 space-y-4">
                  <div className="rounded-lg bg-[#F7F6FC] p-3.5">
                    <p className="text-sm font-semibold text-[#16132B]">{aiBrief.headline}</p>
                    <p className="mt-1 text-xs text-[#524E6E]">
                      Updated {formatDateTimeShort(aiBrief.generatedAt)} · {aiBrief.rangeDays}D
                      window
                    </p>
                  </div>

                  {/* 4 Signal Lenses */}
                  <dl className="divide-y divide-[#E5E2F5] text-xs">
                    <div className="py-2">
                      <dt className="font-semibold text-[#16132B]">Industry & pricing data</dt>
                      <dd className="mt-0.5 text-[#524E6E]">{aiBrief.industryBenchmarkNote}</dd>
                    </div>
                    <div className="py-2">
                      <dt className="font-semibold text-[#16132B]">Social media trend</dt>
                      <dd className="mt-0.5 text-[#524E6E]">{aiBrief.socialMediaTrendNote}</dd>
                    </div>
                    <div className="py-2">
                      <dt className="font-semibold text-[#16132B]">Customer behavior</dt>
                      <dd className="mt-0.5 text-[#524E6E]">{aiBrief.customerBehaviorInsight}</dd>
                    </div>
                    <div className="py-2">
                      <dt className="font-semibold text-[#16132B]">Chat history signal</dt>
                      <dd className="mt-0.5 text-[#524E6E]">{aiBrief.chatHistorySignal}</dd>
                    </div>
                  </dl>

                  {/* Prioritized Next Steps */}
                  <div className="space-y-2.5">
                    <div className="text-xs font-semibold text-[#16132B]">
                      Action plan ({aiBrief.recommendedNextSteps.length})
                    </div>
                    <ul className="divide-y divide-[#E5E2F5] rounded-lg border border-[#E5E2F5]">
                      {aiBrief.recommendedNextSteps.map((step) => {
                        const prio = priorityStyle(step.priority);
                        return (
                          <li key={step.id} className="p-3">
                            <div className="flex items-center justify-between gap-2 text-[11px]">
                              <span
                                className={`font-semibold uppercase tracking-wide ${prio.colorClass}`}
                              >
                                {prio.label} · {step.category}
                              </span>
                              <span className="font-medium text-[#524E6E]">
                                {step.expectedImpact}
                              </span>
                            </div>
                            <div className="mt-1 text-xs font-semibold text-[#16132B]">
                              {step.title}
                            </div>
                            <p className="mt-0.5 text-xs text-[#524E6E]">{step.whyItMatters}</p>
                            <div className="mt-2">
                              <Link
                                to={step.actionRoute}
                                className="inline-flex items-center gap-1 text-xs font-semibold text-[#16132B] hover:text-[#6039F5]"
                              >
                                {step.actionLabel}
                                <ArrowRight className="h-3 w-3" />
                              </Link>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                </div>
              ) : (
                <div className="mt-4 space-y-3">
                  <p className="text-xs leading-relaxed text-[#524E6E]">
                    Run the AI advisor to combine your{" "}
                    <strong className="font-semibold text-[#16132B]">
                      {workspace.businessType}
                    </strong>{" "}
                    industry patterns, WhatsApp &amp; Instagram channel conversion, repeat-buyer
                    speed, and recent chat topics into a ranked growth plan.
                  </p>
                  <button
                    type="button"
                    onClick={() => aiMutation.mutate()}
                    disabled={aiMutation.isPending}
                    className="inline-flex h-9 w-full cursor-pointer items-center justify-center gap-2 rounded-lg bg-[#16132B] px-4 text-xs font-semibold text-white transition-colors hover:bg-[#6039F5] disabled:opacity-60"
                  >
                    {aiMutation.isPending ? (
                      <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="h-3.5 w-3.5 text-[#D8FA78]" />
                    )}
                    {aiMutation.isPending
                      ? "Analyzing shop, chats & trends..."
                      : "Generate AI growth plan"}
                  </button>
                </div>
              )}
            </section>
          </div>

          {/* 4. EXPORTS & DEEPER ANALYSIS */}
          <section
            aria-label="Exports and deeper analysis"
            className="rounded-xl border border-[#E5E2F5] bg-white overflow-hidden"
          >
            <div className="flex flex-col gap-3 border-b border-[#E5E2F5] px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-5">
              <div>
                <h2 className="text-base font-bold text-[#16132B]">
                  Deeper analysis &amp; exports
                </h2>
                <p className="text-xs text-[#524E6E]">
                  Drill into products, high-value customers, unpaid balances, and chat inquiries
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleExportTargetsCsv}
                  className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-[#E5E2F5] bg-white px-2.5 text-xs font-semibold text-[#16132B] whitespace-nowrap shrink-0 hover:bg-[#F7F6FC]"
                >
                  <Download className="h-3.5 w-3.5 text-[#524E6E]" />
                  Unpaid &amp; lapsed CSV
                </button>
                <button
                  type="button"
                  onClick={handleExportFullCsv}
                  className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-[#E5E2F5] bg-white px-2.5 text-xs font-semibold text-[#16132B] whitespace-nowrap shrink-0 hover:bg-[#F7F6FC]"
                >
                  <Download className="h-3.5 w-3.5 text-[#524E6E]" />
                  Full CSV
                </button>
                <button
                  type="button"
                  onClick={handlePrintReport}
                  className="hidden h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-[#E5E2F5] bg-white px-2.5 text-xs font-semibold text-[#16132B] whitespace-nowrap shrink-0 hover:bg-[#F7F6FC] sm:inline-flex"
                >
                  <Printer className="h-3.5 w-3.5 text-[#524E6E]" />
                  Print
                </button>
              </div>
            </div>

            {/* Sub-tabs */}
            <div className="flex gap-1 border-b border-[#E5E2F5] bg-[#F7F6FC] px-4 pt-2 sm:px-5 overflow-x-auto">
              {(
                [
                  { id: "money", label: "Where your money is" },
                  { id: "retention", label: "Customer retention & risk" },
                  { id: "channels", label: "Channel & chat breakdown" },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setAnalysisTab(tab.id)}
                  className={`cursor-pointer border-b-2 px-3 py-2.5 text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${
                    analysisTab === tab.id
                      ? "border-[#16132B] text-[#16132B]"
                      : "border-transparent text-[#524E6E] hover:text-[#16132B]"
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {analysisTab === "money" && (
              <div className="grid grid-cols-1 divide-y divide-[#E5E2F5] lg:grid-cols-12 lg:divide-x lg:divide-y-0">
                {/* Best sellers */}
                <div className="p-4 sm:p-5 lg:col-span-7">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-sm font-bold text-[#16132B]">Top-performing products</h3>
                    <Link
                      to="/catalog"
                      className="text-xs font-semibold text-[#6039F5] hover:underline whitespace-nowrap shrink-0"
                    >
                      Manage Catalog
                    </Link>
                  </div>

                  {workspace.bestSellers.length === 0 ? (
                    <div className="mt-4">
                      <Empty>No sales items recorded in this {days}-day window.</Empty>
                    </div>
                  ) : (
                    <>
                      {/* Desktop table */}
                      <div className="mt-3 hidden md:block overflow-x-auto">
                        <table className="w-full text-left text-xs">
                          <thead>
                            <tr className="border-b border-[#E5E2F5] text-[11px] font-semibold uppercase tracking-wide text-[#524E6E]">
                              <th className="!bg-transparent !py-2 !pl-0 !pr-3 !text-left !text-[11px]">
                                Item
                              </th>
                              <th className="!bg-transparent !py-2 !px-3 !text-right !text-[11px]">
                                Paid / Unpaid
                              </th>
                              <th className="!bg-transparent !py-2 !px-3 !text-right !text-[11px]">
                                Stock
                              </th>
                              <th className="!bg-transparent !py-2 !pl-3 !pr-0 !text-right !text-[11px]">
                                Collected
                              </th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[#E5E2F5]">
                            {workspace.bestSellers.map((item) => (
                              <tr key={item.name}>
                                <td className="!py-2.5 !pl-0 !pr-3 !text-xs">
                                  <div className="font-semibold text-[#16132B]">{item.name}</div>
                                  <div className="text-[11px] text-[#524E6E]">
                                    {item.channels.join(" · ")}
                                  </div>
                                </td>
                                <td className="!py-2.5 !px-3 !text-right !text-xs text-[#524E6E] tabular-nums">
                                  {item.paidOrders} paid
                                  {item.unpaidOrders > 0 ? ` · ${item.unpaidOrders} unpaid` : ""}
                                </td>
                                <td className="!py-2.5 !px-3 !text-right !text-xs text-[#524E6E] tabular-nums">
                                  {item.stockLeft === null
                                    ? "—"
                                    : item.stockLeft <= 0
                                      ? "Out of stock"
                                      : `${item.stockLeft} left`}
                                </td>
                                <td className="!py-2.5 !pl-3 !pr-0 !text-right !text-xs font-semibold text-[#16132B] tabular-nums">
                                  {naira(item.revenue)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>

                      {/* Mobile list */}
                      <ul className="mt-3 divide-y divide-[#E5E2F5] md:hidden">
                        {workspace.bestSellers.map((item) => (
                          <li
                            key={item.name}
                            className="flex items-start justify-between gap-3 py-2.5"
                          >
                            <div className="min-w-0">
                              <div className="truncate text-xs font-semibold text-[#16132B]">
                                {item.name}
                              </div>
                              <div className="mt-0.5 text-[11px] text-[#524E6E] tabular-nums">
                                {item.paidOrders} paid
                                {item.unpaidOrders > 0 ? ` · ${item.unpaidOrders} unpaid` : ""}
                                {item.stockLeft !== null ? ` · ${item.stockLeft} in stock` : ""}
                              </div>
                            </div>
                            <span className="shrink-0 text-xs font-bold text-[#16132B] tabular-nums">
                              {naira(item.revenue)}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </>
                  )}
                </div>

                {/* Top paying buyers */}
                <div className="p-4 sm:p-5 lg:col-span-5">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-sm font-bold text-[#16132B]">Top customers by spend</h3>
                    <Link
                      to="/customers"
                      className="text-xs font-semibold text-[#6039F5] hover:underline whitespace-nowrap shrink-0"
                    >
                      All customers
                    </Link>
                  </div>

                  {workspace.topCustomers.length === 0 ? (
                    <div className="mt-4">
                      <Empty>Paid customer totals will appear here after completed orders.</Empty>
                    </div>
                  ) : (
                    <ul className="mt-3 divide-y divide-[#E5E2F5]">
                      {workspace.topCustomers.map((c) => (
                        <li key={c.id} className="flex items-center justify-between gap-3 py-2.5">
                          <div className="min-w-0">
                            <div className="truncate text-xs font-semibold text-[#16132B]">
                              {c.name}
                            </div>
                            <div className="mt-0.5 text-[11px] text-[#524E6E] tabular-nums">
                              {c.paidOrderCount} paid order{c.paidOrderCount === 1 ? "" : "s"} ·{" "}
                              {c.channel} · {c.segmentLabel}
                            </div>
                          </div>
                          <span className="shrink-0 text-xs font-bold text-[#16132B] tabular-nums">
                            {naira(c.totalSpent)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            )}

            {analysisTab === "retention" && (
              <div className="grid grid-cols-1 divide-y divide-[#E5E2F5] lg:grid-cols-2 lg:divide-x lg:divide-y-0">
                {/* Unpaid customers */}
                <div className="p-4 sm:p-5">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-bold text-[#16132B]">
                        Unpaid balances to collect
                      </h3>
                      <p className="text-xs text-[#524E6E]">
                        {naira(summary.unpaidTotal)} pending across {summary.unpaidOrdersCount}{" "}
                        order
                        {summary.unpaidOrdersCount === 1 ? "" : "s"}
                      </p>
                    </div>
                    <Link
                      to="/payments"
                      className="text-xs font-semibold text-[#6039F5] hover:underline whitespace-nowrap shrink-0"
                    >
                      Open Payments
                    </Link>
                  </div>

                  {workspace.unpaidCustomers.length === 0 ? (
                    <div className="mt-4">
                      <Empty>No outstanding unpaid customer balances right now.</Empty>
                    </div>
                  ) : (
                    <ul className="mt-3 divide-y divide-[#E5E2F5]">
                      {workspace.unpaidCustomers.map((c) => (
                        <li key={c.id} className="flex items-center justify-between gap-3 py-2.5">
                          <div className="min-w-0">
                            <div className="truncate text-xs font-semibold text-[#16132B]">
                              {c.name}
                            </div>
                            <div className="mt-0.5 text-[11px] text-[#524E6E] tabular-nums">
                              {c.channel}
                              {c.phone ? ` · ${c.phone}` : ""}
                              {c.daysSinceLastPurchase !== null
                                ? ` · ${c.daysSinceLastPurchase}d ago`
                                : ""}
                            </div>
                          </div>
                          <span className="shrink-0 text-xs font-bold text-[#B42318] tabular-nums">
                            {naira(c.owesAmount)} due
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                {/* Lapsed customers */}
                <div className="p-4 sm:p-5">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-bold text-[#16132B]">
                        Lapsed buyers (30+ days quiet)
                      </h3>
                      <p className="text-xs text-[#524E6E]">
                        Past spend worth {naira(summary.lapsedAtRiskSpend)} ready for win-back
                      </p>
                    </div>
                    <Link
                      to="/follow-ups"
                      className="text-xs font-semibold text-[#6039F5] hover:underline whitespace-nowrap shrink-0"
                    >
                      Open Follow-ups
                    </Link>
                  </div>

                  {workspace.lapsedCustomers.length === 0 ? (
                    <div className="mt-4">
                      <Empty>No lapsed customers right now — retention is healthy.</Empty>
                    </div>
                  ) : (
                    <ul className="mt-3 divide-y divide-[#E5E2F5]">
                      {workspace.lapsedCustomers.map((c) => (
                        <li key={c.id} className="flex items-center justify-between gap-3 py-2.5">
                          <div className="min-w-0">
                            <div className="truncate text-xs font-semibold text-[#16132B]">
                              {c.name}
                            </div>
                            <div className="mt-0.5 text-[11px] text-[#524E6E] tabular-nums">
                              {c.channel} · {c.paidOrderCount} paid ·{" "}
                              {c.daysSinceLastPurchase ?? "30+"}d since last order
                            </div>
                          </div>
                          <span className="shrink-0 text-xs font-semibold text-[#16132B] tabular-nums">
                            {naira(c.totalSpent)} spent
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            )}

            {analysisTab === "channels" && (
              <div className="grid grid-cols-1 divide-y divide-[#E5E2F5] lg:grid-cols-12 lg:divide-x lg:divide-y-0">
                {/* Channel metrics */}
                <div className="p-4 sm:p-5 lg:col-span-7">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-sm font-bold text-[#16132B]">Performance by channel</h3>
                    <span className="inline-flex items-center gap-1 text-xs text-[#524E6E]">
                      <TrendingUp className="h-3.5 w-3.5 text-[#6039F5]" />
                      Last {days} days
                    </span>
                  </div>

                  {workspace.channels.length === 0 ? (
                    <div className="mt-4">
                      <Empty>No channel orders or chats recorded in this period.</Empty>
                    </div>
                  ) : (
                    <>
                      <div className="mt-3 hidden md:block overflow-x-auto">
                        <table className="w-full text-left text-xs">
                          <thead>
                            <tr className="border-b border-[#E5E2F5] text-[11px] font-semibold uppercase tracking-wide text-[#524E6E]">
                              <th className="!bg-transparent !py-2 !pl-0 !pr-3 !text-left !text-[11px]">
                                Channel
                              </th>
                              <th className="!bg-transparent !py-2 !px-3 !text-right !text-[11px]">
                                Orders
                              </th>
                              <th className="!bg-transparent !py-2 !px-3 !text-right !text-[11px]">
                                Paid %
                              </th>
                              <th className="!bg-transparent !py-2 !px-3 !text-right !text-[11px]">
                                Avg Pay
                              </th>
                              <th className="!bg-transparent !py-2 !pl-3 !pr-0 !text-right !text-[11px]">
                                Revenue
                              </th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[#E5E2F5]">
                            {workspace.channels.map((ch) => (
                              <tr key={ch.channel}>
                                <td className="!py-2.5 !pl-0 !pr-3 !text-xs">
                                  <div className="font-semibold text-[#16132B]">{ch.channel}</div>
                                  <div className="text-[11px] text-[#524E6E] tabular-nums">
                                    {ch.inquiriesCount} chats · {ch.revenueSharePct}% of sales
                                  </div>
                                </td>
                                <td className="!py-2.5 !px-3 !text-right !text-xs text-[#524E6E] tabular-nums">
                                  {ch.ordersCount} ({ch.paidCount} paid)
                                </td>
                                <td className="!py-2.5 !px-3 !text-right !text-xs text-[#16132B] tabular-nums">
                                  {ch.conversionRatePct}%
                                </td>
                                <td className="!py-2.5 !px-3 !text-right !text-xs text-[#524E6E] tabular-nums">
                                  {formatDurationHours(ch.avgTimeToPaymentHours)}
                                </td>
                                <td className="!py-2.5 !pl-3 !pr-0 !text-right !text-xs font-semibold text-[#16132B] tabular-nums">
                                  {naira(ch.revenue)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>

                      <ul className="mt-3 divide-y divide-[#E5E2F5] md:hidden">
                        {workspace.channels.map((ch) => (
                          <li
                            key={ch.channel}
                            className="flex items-start justify-between gap-3 py-2.5"
                          >
                            <div className="min-w-0">
                              <div className="text-xs font-semibold text-[#16132B]">
                                {ch.channel}
                              </div>
                              <div className="mt-0.5 text-[11px] text-[#524E6E] tabular-nums">
                                {ch.paidCount}/{ch.ordersCount} paid ({ch.conversionRatePct}%) ·{" "}
                                {ch.inquiriesCount} chats
                              </div>
                            </div>
                            <span className="shrink-0 text-xs font-bold text-[#16132B] tabular-nums">
                              {naira(ch.revenue)}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </>
                  )}
                </div>

                {/* Chat history signals */}
                <div className="p-4 sm:p-5 lg:col-span-5">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="flex items-center gap-1.5 text-sm font-bold text-[#16132B]">
                      <MessageSquare className="h-4 w-4 text-[#6039F5]" />
                      Chat history signals
                    </h3>
                    <Link
                      to="/inbox"
                      className="text-xs font-semibold text-[#6039F5] hover:underline whitespace-nowrap shrink-0"
                    >
                      Open Inbox
                    </Link>
                  </div>

                  <div className="mt-3 grid grid-cols-2 gap-2 rounded-lg bg-[#F7F6FC] p-3 text-xs tabular-nums">
                    <div>
                      <span className="text-[#524E6E]">Waiting for reply</span>
                      <div className="mt-0.5 font-bold text-[#16132B]">
                        {workspace.chatSignals.unansweredCount} of{" "}
                        {workspace.chatSignals.totalConversations}
                      </div>
                    </div>
                    <div>
                      <span className="text-[#524E6E]">Peak chat window</span>
                      <div className="mt-0.5 font-bold text-[#16132B]">
                        {workspace.chatSignals.peakHourLabel}
                      </div>
                    </div>
                  </div>

                  <div className="mt-3">
                    <div className="text-xs font-semibold text-[#16132B]">
                      Most asked customer topics
                    </div>
                    {workspace.chatSignals.topTopics.length === 0 ? (
                      <p className="mt-1 text-xs text-[#524E6E]">
                        Customer chat topics will appear as buyers message you in Inbox.
                      </p>
                    ) : (
                      <ul className="mt-1.5 divide-y divide-[#E5E2F5] text-xs">
                        {workspace.chatSignals.topTopics.map((topic) => (
                          <li
                            key={topic.topic}
                            className="flex items-center justify-between py-1.5"
                          >
                            <span className="text-[#16132B]">{topic.topic}</span>
                            <span className="font-semibold text-[#524E6E] tabular-nums">
                              {topic.mentions} mention{topic.mentions === 1 ? "" : "s"}
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>
              </div>
            )}
          </section>
        </div>
      ) : null}

      {/* M06: Meta Social Insights (Strictly Separated from Paystack Sales Totals) */}
      <section className="mt-6 rounded-2xl border border-[#E5E2F5] bg-white p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <BarChart3 className="h-4 w-4 text-[#6039F5]" />
              <h2 className="text-base font-bold text-[#16132B]">
                Meta Social Insights (Page &amp; Instagram Organic Metrics)
              </h2>
            </div>
            <p className="mt-1 text-xs text-[#524E6E]">
              Organic Facebook Page and Instagram reach/engagement metrics are kept separate from
              Paystack settlement revenue totals.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowMetricCatalog((v) => !v)}
              className="btn btn-ghost btn-sm"
            >
              {showMetricCatalog ? "Hide Metric Catalog" : "Metric Catalog"}
            </button>
            <button
              type="button"
              onClick={() => void handleExportSocialInsightsCsv()}
              className="btn btn-ghost btn-sm gap-1.5"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Export Non-PII CSV</span>
            </button>
            <button
              type="button"
              disabled={socialSyncBusy}
              onClick={() => void handleSyncSocialInsights()}
              className="btn btn-primary btn-sm gap-1.5"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${socialSyncBusy ? "animate-spin" : ""}`} />
              <span>{socialSyncBusy ? "Syncing…" : "Sync Social Insights"}</span>
            </button>
          </div>
        </div>

        <div className="mt-4 flex items-center gap-2">
          {(["facebook", "instagram"] as const).map((plat) => (
            <button
              key={plat}
              type="button"
              onClick={() => setSocialPlatformTab(plat)}
              className={`min-h-[34px] rounded-lg px-3.5 text-xs font-bold capitalize transition-colors ${
                socialPlatformTab === plat
                  ? "bg-[#16132B] text-white"
                  : "border border-[#E5E2F5] bg-[#F7F6FC] text-[#524E6E] hover:text-[#16132B]"
              }`}
            >
              {plat === "facebook" ? "Facebook Page" : "Instagram Business"}
            </button>
          ))}
        </div>

        {(() => {
          const allRows = socialInsightsQuery.data?.rows ?? [];
          const platRows = allRows.filter((r) => r.platform === socialPlatformTab);
          if (platRows.length === 0) {
            return (
              <div className="mt-4">
                <Empty>
                  No {socialPlatformTab === "facebook" ? "Facebook Page" : "Instagram"} insights
                  synced yet. Click <strong>Sync Social Insights</strong> after connecting your
                  channel.
                </Empty>
              </div>
            );
          }
          return (
            <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
              {platRows.map((row) => (
                <div
                  key={`${row.platform}:${row.metricKey}`}
                  className="rounded-xl border border-[#E5E2F5] bg-[#FAFAFE] p-4"
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="text-xs font-semibold text-[#524E6E]">{row.label}</span>
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] font-bold uppercase ${
                        row.availability === "available"
                          ? "bg-[#ECFDF3] text-[#166534]"
                          : row.availability === "zero"
                            ? "bg-[#F2EEFE] text-[#4C26DC]"
                            : "bg-[#FEF3C7] text-[#92400E]"
                      }`}
                    >
                      {row.availability.replace("_", " ")}
                    </span>
                  </div>
                  <div className="mt-2 text-2xl font-bold text-[#16132B] tabular-nums">
                    {row.value === null ? "Unavailable" : row.value.toLocaleString()}
                  </div>
                  <div className="mt-1 font-mono text-[10px] text-[#7A7499]">{row.metricKey}</div>
                  {row.reason && <p className="mt-1.5 text-[11px] text-[#92400E]">{row.reason}</p>}
                </div>
              ))}
            </div>
          );
        })()}

        {showMetricCatalog && (
          <div className="mt-4 overflow-x-auto rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] p-3">
            <div className="mb-2 text-xs font-bold text-[#16132B]">
              Versioned Graph API Metric Catalog (v21.0)
            </div>
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-[#E5E2F5] text-[11px] text-[#524E6E]">
                  <th className="!bg-transparent !py-1.5">Platform</th>
                  <th className="!bg-transparent !py-1.5">Metric Key</th>
                  <th className="!bg-transparent !py-1.5">Period</th>
                  <th className="!bg-transparent !py-1.5">Status</th>
                  <th className="!bg-transparent !py-1.5">Definition</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E5E2F5]">
                {(socialInsightsQuery.data?.catalog ?? []).map((m) => (
                  <tr key={`${m.platform}:${m.key}`}>
                    <td className="!py-2 font-semibold capitalize">{m.platform}</td>
                    <td className="!py-2 font-mono text-[11px]">{m.key}</td>
                    <td className="!py-2 font-mono text-[11px]">{m.period}</td>
                    <td className="!py-2">
                      <span className="rounded bg-white px-1.5 py-0.5 text-[10px] font-bold uppercase">
                        {m.status}
                      </span>
                    </td>
                    <td className="!py-2 text-[#524E6E]">{m.description}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </AppShell>
  );
}
