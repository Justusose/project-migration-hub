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

export const Route = createFileRoute("/_authenticated/insights")({
  head: () => ({
    meta: [
      { title: "Oja Insights" },
      {
        name: "description",
        content:
          "See where your money and customers are, track weekly performance, and get AI growth recommendations.",
      },
      { property: "og:title", content: "Oja Insights" },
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
  return { label: "Low priority", colorClass: "text-[#0B7A5A]" };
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
            className="inline-flex items-center rounded-lg border border-[#DCE6E0] bg-white p-0.5"
          >
            {([7, 30, 90] as const).map((opt) => (
              <button
                key={opt}
                type="button"
                onClick={() => setDays(opt)}
                className={`h-8 cursor-pointer rounded-md px-2.5 text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${
                  days === opt ? "bg-[#08392C] text-white" : "text-[#4B5B54] hover:text-[#0E1B16]"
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
            className="hidden h-9 cursor-pointer items-center gap-1.5 rounded-lg border border-[#DCE6E0] bg-white px-3 text-xs font-semibold text-[#0E1B16] whitespace-nowrap shrink-0 transition-colors hover:bg-[#F4F7F5] disabled:opacity-50 md:inline-flex"
          >
            <Download className="h-3.5 w-3.5 text-[#4B5B54]" />
            Export CSV
          </button>

          <button
            type="button"
            onClick={() => aiMutation.mutate()}
            disabled={!workspace || aiMutation.isPending}
            className="hidden h-9 cursor-pointer items-center gap-1.5 rounded-lg bg-[#08392C] px-3.5 text-xs font-semibold text-white whitespace-nowrap shrink-0 transition-colors hover:bg-[#0B7A5A] disabled:opacity-60 sm:inline-flex"
          >
            {aiMutation.isPending ? (
              <RefreshCw className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Sparkles className="h-3.5 w-3.5 text-[#F4B63F]" />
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
              className="inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg border border-[#DCE6E0] bg-white text-[#0E1B16] hover:bg-[#F4F7F5]"
            >
              <MoreHorizontal className="h-4 w-4" />
            </button>
            {mobileOptionsOpen && (
              <div className="absolute right-0 top-10 z-30 w-52 rounded-xl border border-[#DCE6E0] bg-white p-1.5 shadow-lg">
                <button
                  type="button"
                  onClick={() => {
                    setMobileOptionsOpen(false);
                    aiMutation.mutate();
                  }}
                  disabled={!workspace || aiMutation.isPending}
                  className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-semibold text-[#08392C] hover:bg-[#F4F7F5] sm:hidden"
                >
                  <Sparkles className="h-3.5 w-3.5 text-[#0B7A5A]" />
                  {aiBrief ? "Refresh AI brief" : "Get AI next steps"}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMobileOptionsOpen(false);
                    handleExportFullCsv();
                  }}
                  disabled={!workspace}
                  className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-medium text-[#0E1B16] hover:bg-[#F4F7F5]"
                >
                  <Download className="h-3.5 w-3.5 text-[#4B5B54]" />
                  Export full CSV
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMobileOptionsOpen(false);
                    handleExportTargetsCsv();
                  }}
                  disabled={!workspace}
                  className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-medium text-[#0E1B16] hover:bg-[#F4F7F5]"
                >
                  <Users className="h-3.5 w-3.5 text-[#4B5B54]" />
                  Export unpaid & lapsed CSV
                </button>
                <button
                  type="button"
                  onClick={handlePrintReport}
                  className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-medium text-[#0E1B16] hover:bg-[#F4F7F5]"
                >
                  <Printer className="h-3.5 w-3.5 text-[#4B5B54]" />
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
          className="mb-4 flex items-center justify-between rounded-lg border border-[#B7D6C8] bg-[#ECFDF5] px-4 py-2.5 text-xs font-medium text-[#08392C]"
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
                className="h-28 animate-pulse rounded-xl border border-[#DCE6E0] bg-white"
              />
            ))}
          </div>
          <div className="h-52 animate-pulse rounded-xl border border-[#DCE6E0] bg-white" />
          <div className="h-80 animate-pulse rounded-xl border border-[#DCE6E0] bg-white" />
        </div>
      ) : workspace && summary && weekly ? (
        <div className="space-y-6">
          {/* 1. SUMMARY CARDS */}
          <section aria-label="Key business figures">
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
              {/* Card 1: Revenue collected */}
              <div className="rounded-xl border border-[#DCE6E0] bg-white p-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-[#4B5B54]">Money collected</span>
                  <Wallet className="h-4 w-4 shrink-0 text-[#0B7A5A]" />
                </div>
                <div className="mt-2 font-['Space_Grotesk'] text-xl font-bold tracking-tight text-[#0E1B16] tabular-nums sm:text-2xl">
                  {naira(summary.revenue)}
                </div>
                <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#4B5B54] tabular-nums">
                  {summary.revenueDeltaPct !== null ? (
                    <span
                      className={`inline-flex items-center gap-0.5 font-semibold ${
                        summary.revenueDeltaPct >= 0 ? "text-[#0B7A5A]" : "text-[#B42318]"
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
              <div className="rounded-xl border border-[#DCE6E0] bg-white p-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-[#4B5B54]">Unpaid orders</span>
                  <Link
                    to="/payments"
                    className="text-xs font-semibold text-[#0B7A5A] hover:underline whitespace-nowrap shrink-0"
                  >
                    Collect
                  </Link>
                </div>
                <div className="mt-2 font-['Space_Grotesk'] text-xl font-bold tracking-tight text-[#0E1B16] tabular-nums sm:text-2xl">
                  {naira(summary.unpaidTotal)}
                </div>
                <div className="mt-1.5 text-xs text-[#4B5B54] tabular-nums">
                  {summary.unpaidOrdersCount} order{summary.unpaidOrdersCount === 1 ? "" : "s"}{" "}
                  waiting
                  {summary.unpaidTotal > 0 ? " for transfer or card" : " · all clear"}
                </div>
              </div>

              {/* Card 3: Repeat customer rate */}
              <div className="rounded-xl border border-[#DCE6E0] bg-white p-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-[#4B5B54]">Repeat-customer rate</span>
                  <Users className="h-4 w-4 shrink-0 text-[#0B7A5A]" />
                </div>
                <div className="mt-2 font-['Space_Grotesk'] text-xl font-bold tracking-tight text-[#0E1B16] tabular-nums sm:text-2xl">
                  {summary.repeatCustomerRatePct}%
                </div>
                <div className="mt-1.5 text-xs text-[#4B5B54] tabular-nums">
                  {summary.repeatCustomersCount} of {summary.buyingCustomersCount} buyers ·{" "}
                  {summary.lapsedCustomersCount} lapsed
                </div>
              </div>

              {/* Card 4: Time to payment */}
              <div className="rounded-xl border border-[#DCE6E0] bg-white p-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-[#4B5B54]">Time to payment</span>
                  <Clock className="h-4 w-4 shrink-0 text-[#0B7A5A]" />
                </div>
                <div className="mt-2 font-['Space_Grotesk'] text-xl font-bold tracking-tight text-[#0E1B16] tabular-nums sm:text-2xl">
                  {formatDurationHours(
                    summary.medianTimeToPaymentHours ?? summary.avgTimeToPaymentHours,
                  )}
                </div>
                <div className="mt-1.5 text-xs text-[#4B5B54] tabular-nums">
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
            className="rounded-xl border border-[#DCE6E0] bg-white overflow-hidden"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#E7EFEA] px-4 py-3.5 sm:px-5">
              <div>
                <h2 className="font-['Space_Grotesk'] text-base font-bold text-[#0E1B16]">
                  Weekly brief
                </h2>
                <p className="text-xs text-[#4B5B54]">
                  Last 7 days compared with the previous 7 days
                  {isFetching ? " · updating…" : ""}
                </p>
              </div>
              <span className="text-xs font-medium text-[#4B5B54] tabular-nums">
                {workspace.businessName} · {workspace.businessType}
              </span>
            </div>

            <div className="grid grid-cols-1 divide-y divide-[#E7EFEA] sm:grid-cols-2 sm:divide-y-0 lg:grid-cols-4 lg:divide-x">
              {/* Weekly Sales */}
              <div className="p-4 sm:p-5">
                <div className="text-xs font-medium text-[#4B5B54]">Sales (last 7 days)</div>
                <div className="mt-1.5 font-['Space_Grotesk'] text-lg font-bold text-[#0E1B16] tabular-nums">
                  {naira(weekly.weekRevenue)}
                </div>
                <div className="mt-1 text-xs text-[#4B5B54] tabular-nums">
                  {weekly.weekPaidOrdersCount} paid order
                  {weekly.weekPaidOrdersCount === 1 ? "" : "s"}
                  {weekly.weekRevenueDeltaPct !== null ? (
                    <>
                      {" · "}
                      <span
                        className={
                          weekly.weekRevenueDeltaPct >= 0
                            ? "font-semibold text-[#0B7A5A]"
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
              <div className="border-[#E7EFEA] p-4 sm:border-l sm:p-5 lg:border-l-0">
                <div className="text-xs font-medium text-[#4B5B54]">Best sellers</div>
                {weekly.bestSellers.length === 0 ? (
                  <p className="mt-2 text-xs text-[#4B5B54]">No paid item sales recorded yet.</p>
                ) : (
                  <ul className="mt-1.5 space-y-1">
                    {weekly.bestSellers.slice(0, 3).map((item, idx) => (
                      <li
                        key={item.name}
                        className="flex items-center justify-between gap-2 text-xs text-[#0E1B16]"
                      >
                        <span className="truncate">
                          <span className="mr-1.5 font-semibold text-[#4B5B54] tabular-nums">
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
              <div className="border-t border-[#E7EFEA] p-4 sm:p-5 lg:border-t-0">
                <div className="text-xs font-medium text-[#4B5B54]">Unpaid orders</div>
                <div className="mt-1.5 font-['Space_Grotesk'] text-lg font-bold text-[#0E1B16] tabular-nums">
                  {naira(weekly.unpaidOrdersTotal)}
                </div>
                <div className="mt-1 text-xs text-[#4B5B54]">
                  <span className="tabular-nums">{weekly.unpaidOrdersCount} pending</span>
                  {weekly.unpaidCustomerNames.length > 0
                    ? ` · ${weekly.unpaidCustomerNames.join(", ")}`
                    : " · no open balances"}
                </div>
              </div>

              {/* Lapsed Customers */}
              <div className="border-t border-[#E7EFEA] p-4 sm:border-l sm:p-5 lg:border-t-0 lg:border-l-0">
                <div className="text-xs font-medium text-[#4B5B54]">Lapsed customers (30+d)</div>
                <div className="mt-1.5 font-['Space_Grotesk'] text-lg font-bold text-[#0E1B16] tabular-nums">
                  {weekly.lapsedCustomersCount} buyer{weekly.lapsedCustomersCount === 1 ? "" : "s"}
                </div>
                <div className="mt-1 text-xs text-[#4B5B54]">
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
            <div className="flex flex-col gap-3 border-t border-[#E7EFEA] bg-[#F4F7F5] px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:px-5">
              <div className="min-w-0">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-[#0B7A5A]">
                  One suggested action this week
                </div>
                <div className="mt-0.5 text-sm font-semibold text-[#0E1B16]">
                  {weekly.oneSuggestedAction.title}
                </div>
                <p className="mt-0.5 text-xs text-[#4B5B54]">{weekly.oneSuggestedAction.detail}</p>
              </div>
              <Link
                to={weekly.oneSuggestedAction.actionRoute}
                className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg bg-[#08392C] px-3.5 text-xs font-semibold text-white whitespace-nowrap shrink-0 transition-colors hover:bg-[#0B7A5A]"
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
              className="rounded-xl border border-[#DCE6E0] bg-white p-4 sm:p-5 xl:col-span-7"
            >
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <h2 className="font-['Space_Grotesk'] text-base font-bold text-[#0E1B16]">
                    Performance trends
                  </h2>
                  <p className="text-xs text-[#4B5B54]">
                    Switch metrics or toggle between bar and line views
                  </p>
                </div>

                {/* Bar / Line switcher */}
                <div
                  role="group"
                  aria-label="Chart type"
                  className="inline-flex self-start rounded-lg border border-[#DCE6E0] bg-[#F4F7F5] p-0.5"
                >
                  <button
                    type="button"
                    onClick={() => setChartType("bar")}
                    className={`inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${
                      chartType === "bar"
                        ? "bg-white text-[#0E1B16] shadow-2xs"
                        : "text-[#4B5B54] hover:text-[#0E1B16]"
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
                        ? "bg-white text-[#0E1B16] shadow-2xs"
                        : "text-[#4B5B54] hover:text-[#0E1B16]"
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
                        ? "border-[#08392C] bg-[#08392C] text-white"
                        : "border-[#DCE6E0] bg-white text-[#4B5B54] hover:border-[#B7C9BF] hover:text-[#0E1B16]"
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
                        <CartesianGrid strokeDasharray="3 3" stroke="#E7EFEA" vertical={false} />
                        <XAxis
                          dataKey="name"
                          tick={{ fill: "#4B5B54", fontSize: 12 }}
                          axisLine={{ stroke: "#DCE6E0" }}
                          tickLine={false}
                        />
                        <YAxis
                          tickFormatter={formatCompactNaira}
                          tick={{ fill: "#4B5B54", fontSize: 11 }}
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
                            borderColor: "#DCE6E0",
                            fontSize: 12,
                          }}
                        />
                        <Legend wrapperStyle={{ fontSize: 12 }} />
                        <Bar
                          dataKey="revenue"
                          name="Revenue"
                          fill="#08392C"
                          radius={[6, 6, 0, 0]}
                          maxBarSize={48}
                        />
                      </BarChart>
                    ) : (
                      <LineChart
                        data={workspace.series}
                        margin={{ top: 10, right: 12, left: 0, bottom: 4 }}
                      >
                        <CartesianGrid strokeDasharray="3 3" stroke="#E7EFEA" vertical={false} />
                        <XAxis
                          dataKey="label"
                          tick={{ fill: "#4B5B54", fontSize: 11 }}
                          axisLine={{ stroke: "#DCE6E0" }}
                          tickLine={false}
                        />
                        <YAxis
                          tickFormatter={formatCompactNaira}
                          tick={{ fill: "#4B5B54", fontSize: 11 }}
                          axisLine={false}
                          tickLine={false}
                          width={56}
                        />
                        <Tooltip
                          formatter={(val: number, name: string) => [naira(Number(val)), name]}
                          contentStyle={{
                            borderRadius: 10,
                            borderColor: "#DCE6E0",
                            fontSize: 12,
                          }}
                        />
                        <Legend wrapperStyle={{ fontSize: 12 }} />
                        <Line
                          type="monotone"
                          dataKey="whatsappRevenue"
                          name="WhatsApp"
                          stroke="#0B7A5A"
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
                          stroke="#08392C"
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
                        <CartesianGrid strokeDasharray="3 3" stroke="#E7EFEA" vertical={false} />
                        <XAxis
                          dataKey="label"
                          tick={{ fill: "#4B5B54", fontSize: 11 }}
                          axisLine={{ stroke: "#DCE6E0" }}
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
                          tick={{ fill: "#4B5B54", fontSize: 11 }}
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
                            borderColor: "#DCE6E0",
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
                              ? "#0B7A5A"
                              : graphMetric === "repeat"
                                ? "#08392C"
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
                        <CartesianGrid strokeDasharray="3 3" stroke="#E7EFEA" vertical={false} />
                        <XAxis
                          dataKey="label"
                          tick={{ fill: "#4B5B54", fontSize: 11 }}
                          axisLine={{ stroke: "#DCE6E0" }}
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
                          tick={{ fill: "#4B5B54", fontSize: 11 }}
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
                            borderColor: "#DCE6E0",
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
                              ? "#0B7A5A"
                              : graphMetric === "repeat"
                                ? "#08392C"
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
              className="rounded-xl border border-[#DCE6E0] bg-white p-4 sm:p-5 xl:col-span-5"
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-[#0B7A5A]">
                    <Sparkles className="h-3.5 w-3.5" />
                    AI Growth Advisor
                  </div>
                  <h2 className="mt-0.5 font-['Space_Grotesk'] text-base font-bold text-[#0E1B16]">
                    Recommended next steps
                  </h2>
                  <p className="mt-0.5 text-xs text-[#4B5B54]">
                    Grounded in {workspace.businessType}, social trends, customer behavior & chat
                    history
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => aiMutation.mutate()}
                  disabled={aiMutation.isPending}
                  className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-[#DCE6E0] bg-white px-2.5 text-xs font-semibold text-[#08392C] whitespace-nowrap shrink-0 hover:bg-[#F4F7F5] disabled:opacity-50"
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
                <div className="mt-4 rounded-lg border border-[#E7EFEA] bg-[#F4F7F5] p-3.5 text-xs text-[#4B5B54]">
                  Add <span className="font-semibold text-[#0E1B16]">GEMINI_API_KEY</span> in{" "}
                  <span className="font-semibold text-[#0E1B16]">Settings &gt; Secrets</span> to
                  unlock live AI analysis across your chats, industry data, and social channels.
                </div>
              )}

              {aiBrief ? (
                <div className="mt-4 space-y-4">
                  <div className="rounded-lg bg-[#F4F7F5] p-3.5">
                    <p className="text-sm font-semibold text-[#0E1B16]">{aiBrief.headline}</p>
                    <p className="mt-1 text-xs text-[#4B5B54]">
                      Updated {formatDateTimeShort(aiBrief.generatedAt)} · {aiBrief.rangeDays}D
                      window
                    </p>
                  </div>

                  {/* 4 Signal Lenses */}
                  <dl className="divide-y divide-[#E7EFEA] text-xs">
                    <div className="py-2">
                      <dt className="font-semibold text-[#0E1B16]">Industry & pricing data</dt>
                      <dd className="mt-0.5 text-[#4B5B54]">{aiBrief.industryBenchmarkNote}</dd>
                    </div>
                    <div className="py-2">
                      <dt className="font-semibold text-[#0E1B16]">Social media trend</dt>
                      <dd className="mt-0.5 text-[#4B5B54]">{aiBrief.socialMediaTrendNote}</dd>
                    </div>
                    <div className="py-2">
                      <dt className="font-semibold text-[#0E1B16]">Customer behavior</dt>
                      <dd className="mt-0.5 text-[#4B5B54]">{aiBrief.customerBehaviorInsight}</dd>
                    </div>
                    <div className="py-2">
                      <dt className="font-semibold text-[#0E1B16]">Chat history signal</dt>
                      <dd className="mt-0.5 text-[#4B5B54]">{aiBrief.chatHistorySignal}</dd>
                    </div>
                  </dl>

                  {/* Prioritized Next Steps */}
                  <div className="space-y-2.5">
                    <div className="text-xs font-semibold text-[#0E1B16]">
                      Action plan ({aiBrief.recommendedNextSteps.length})
                    </div>
                    <ul className="divide-y divide-[#E7EFEA] rounded-lg border border-[#E7EFEA]">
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
                              <span className="font-medium text-[#4B5B54]">
                                {step.expectedImpact}
                              </span>
                            </div>
                            <div className="mt-1 text-xs font-semibold text-[#0E1B16]">
                              {step.title}
                            </div>
                            <p className="mt-0.5 text-xs text-[#4B5B54]">{step.whyItMatters}</p>
                            <div className="mt-2">
                              <Link
                                to={step.actionRoute}
                                className="inline-flex items-center gap-1 text-xs font-semibold text-[#08392C] hover:text-[#0B7A5A]"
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
                  <p className="text-xs leading-relaxed text-[#4B5B54]">
                    Run the AI advisor to combine your{" "}
                    <strong className="font-semibold text-[#0E1B16]">
                      {workspace.businessType}
                    </strong>{" "}
                    industry patterns, WhatsApp &amp; Instagram channel conversion, repeat-buyer
                    speed, and recent chat topics into a ranked growth plan.
                  </p>
                  <button
                    type="button"
                    onClick={() => aiMutation.mutate()}
                    disabled={aiMutation.isPending}
                    className="inline-flex h-9 w-full cursor-pointer items-center justify-center gap-2 rounded-lg bg-[#08392C] px-4 text-xs font-semibold text-white transition-colors hover:bg-[#0B7A5A] disabled:opacity-60"
                  >
                    {aiMutation.isPending ? (
                      <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="h-3.5 w-3.5 text-[#F4B63F]" />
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
            className="rounded-xl border border-[#DCE6E0] bg-white overflow-hidden"
          >
            <div className="flex flex-col gap-3 border-b border-[#E7EFEA] px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-5">
              <div>
                <h2 className="font-['Space_Grotesk'] text-base font-bold text-[#0E1B16]">
                  Deeper analysis &amp; exports
                </h2>
                <p className="text-xs text-[#4B5B54]">
                  Drill into products, high-value customers, unpaid balances, and chat inquiries
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleExportTargetsCsv}
                  className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-[#DCE6E0] bg-white px-2.5 text-xs font-semibold text-[#0E1B16] whitespace-nowrap shrink-0 hover:bg-[#F4F7F5]"
                >
                  <Download className="h-3.5 w-3.5 text-[#4B5B54]" />
                  Unpaid &amp; lapsed CSV
                </button>
                <button
                  type="button"
                  onClick={handleExportFullCsv}
                  className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-[#DCE6E0] bg-white px-2.5 text-xs font-semibold text-[#0E1B16] whitespace-nowrap shrink-0 hover:bg-[#F4F7F5]"
                >
                  <Download className="h-3.5 w-3.5 text-[#4B5B54]" />
                  Full CSV
                </button>
                <button
                  type="button"
                  onClick={handlePrintReport}
                  className="hidden h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-[#DCE6E0] bg-white px-2.5 text-xs font-semibold text-[#0E1B16] whitespace-nowrap shrink-0 hover:bg-[#F4F7F5] sm:inline-flex"
                >
                  <Printer className="h-3.5 w-3.5 text-[#4B5B54]" />
                  Print
                </button>
              </div>
            </div>

            {/* Sub-tabs */}
            <div className="flex gap-1 border-b border-[#E7EFEA] bg-[#F4F7F5] px-4 pt-2 sm:px-5 overflow-x-auto">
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
                      ? "border-[#08392C] text-[#08392C]"
                      : "border-transparent text-[#4B5B54] hover:text-[#0E1B16]"
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {analysisTab === "money" && (
              <div className="grid grid-cols-1 divide-y divide-[#E7EFEA] lg:grid-cols-12 lg:divide-x lg:divide-y-0">
                {/* Best sellers */}
                <div className="p-4 sm:p-5 lg:col-span-7">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-sm font-bold text-[#0E1B16]">Top-performing products</h3>
                    <Link
                      to="/catalog"
                      className="text-xs font-semibold text-[#0B7A5A] hover:underline whitespace-nowrap shrink-0"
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
                            <tr className="border-b border-[#E7EFEA] text-[11px] font-semibold uppercase tracking-wide text-[#4B5B54]">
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
                          <tbody className="divide-y divide-[#E7EFEA]">
                            {workspace.bestSellers.map((item) => (
                              <tr key={item.name}>
                                <td className="!py-2.5 !pl-0 !pr-3 !text-xs">
                                  <div className="font-semibold text-[#0E1B16]">{item.name}</div>
                                  <div className="text-[11px] text-[#4B5B54]">
                                    {item.channels.join(" · ")}
                                  </div>
                                </td>
                                <td className="!py-2.5 !px-3 !text-right !text-xs text-[#4B5B54] tabular-nums">
                                  {item.paidOrders} paid
                                  {item.unpaidOrders > 0 ? ` · ${item.unpaidOrders} unpaid` : ""}
                                </td>
                                <td className="!py-2.5 !px-3 !text-right !text-xs text-[#4B5B54] tabular-nums">
                                  {item.stockLeft === null
                                    ? "—"
                                    : item.stockLeft <= 0
                                      ? "Out of stock"
                                      : `${item.stockLeft} left`}
                                </td>
                                <td className="!py-2.5 !pl-3 !pr-0 !text-right !text-xs font-semibold text-[#0E1B16] tabular-nums">
                                  {naira(item.revenue)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>

                      {/* Mobile list */}
                      <ul className="mt-3 divide-y divide-[#E7EFEA] md:hidden">
                        {workspace.bestSellers.map((item) => (
                          <li
                            key={item.name}
                            className="flex items-start justify-between gap-3 py-2.5"
                          >
                            <div className="min-w-0">
                              <div className="truncate text-xs font-semibold text-[#0E1B16]">
                                {item.name}
                              </div>
                              <div className="mt-0.5 text-[11px] text-[#4B5B54] tabular-nums">
                                {item.paidOrders} paid
                                {item.unpaidOrders > 0 ? ` · ${item.unpaidOrders} unpaid` : ""}
                                {item.stockLeft !== null ? ` · ${item.stockLeft} in stock` : ""}
                              </div>
                            </div>
                            <span className="shrink-0 text-xs font-bold text-[#0E1B16] tabular-nums">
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
                    <h3 className="text-sm font-bold text-[#0E1B16]">Top customers by spend</h3>
                    <Link
                      to="/customers"
                      className="text-xs font-semibold text-[#0B7A5A] hover:underline whitespace-nowrap shrink-0"
                    >
                      All customers
                    </Link>
                  </div>

                  {workspace.topCustomers.length === 0 ? (
                    <div className="mt-4">
                      <Empty>Paid customer totals will appear here after completed orders.</Empty>
                    </div>
                  ) : (
                    <ul className="mt-3 divide-y divide-[#E7EFEA]">
                      {workspace.topCustomers.map((c) => (
                        <li key={c.id} className="flex items-center justify-between gap-3 py-2.5">
                          <div className="min-w-0">
                            <div className="truncate text-xs font-semibold text-[#0E1B16]">
                              {c.name}
                            </div>
                            <div className="mt-0.5 text-[11px] text-[#4B5B54] tabular-nums">
                              {c.paidOrderCount} paid order{c.paidOrderCount === 1 ? "" : "s"} ·{" "}
                              {c.channel} · {c.segmentLabel}
                            </div>
                          </div>
                          <span className="shrink-0 text-xs font-bold text-[#0E1B16] tabular-nums">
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
              <div className="grid grid-cols-1 divide-y divide-[#E7EFEA] lg:grid-cols-2 lg:divide-x lg:divide-y-0">
                {/* Unpaid customers */}
                <div className="p-4 sm:p-5">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-bold text-[#0E1B16]">
                        Unpaid balances to collect
                      </h3>
                      <p className="text-xs text-[#4B5B54]">
                        {naira(summary.unpaidTotal)} pending across {summary.unpaidOrdersCount}{" "}
                        order
                        {summary.unpaidOrdersCount === 1 ? "" : "s"}
                      </p>
                    </div>
                    <Link
                      to="/payments"
                      className="text-xs font-semibold text-[#0B7A5A] hover:underline whitespace-nowrap shrink-0"
                    >
                      Open Payments
                    </Link>
                  </div>

                  {workspace.unpaidCustomers.length === 0 ? (
                    <div className="mt-4">
                      <Empty>No outstanding unpaid customer balances right now.</Empty>
                    </div>
                  ) : (
                    <ul className="mt-3 divide-y divide-[#E7EFEA]">
                      {workspace.unpaidCustomers.map((c) => (
                        <li key={c.id} className="flex items-center justify-between gap-3 py-2.5">
                          <div className="min-w-0">
                            <div className="truncate text-xs font-semibold text-[#0E1B16]">
                              {c.name}
                            </div>
                            <div className="mt-0.5 text-[11px] text-[#4B5B54] tabular-nums">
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
                      <h3 className="text-sm font-bold text-[#0E1B16]">
                        Lapsed buyers (30+ days quiet)
                      </h3>
                      <p className="text-xs text-[#4B5B54]">
                        Past spend worth {naira(summary.lapsedAtRiskSpend)} ready for win-back
                      </p>
                    </div>
                    <Link
                      to="/follow-ups"
                      className="text-xs font-semibold text-[#0B7A5A] hover:underline whitespace-nowrap shrink-0"
                    >
                      Open Follow-ups
                    </Link>
                  </div>

                  {workspace.lapsedCustomers.length === 0 ? (
                    <div className="mt-4">
                      <Empty>No lapsed customers right now — retention is healthy.</Empty>
                    </div>
                  ) : (
                    <ul className="mt-3 divide-y divide-[#E7EFEA]">
                      {workspace.lapsedCustomers.map((c) => (
                        <li key={c.id} className="flex items-center justify-between gap-3 py-2.5">
                          <div className="min-w-0">
                            <div className="truncate text-xs font-semibold text-[#0E1B16]">
                              {c.name}
                            </div>
                            <div className="mt-0.5 text-[11px] text-[#4B5B54] tabular-nums">
                              {c.channel} · {c.paidOrderCount} paid ·{" "}
                              {c.daysSinceLastPurchase ?? "30+"}d since last order
                            </div>
                          </div>
                          <span className="shrink-0 text-xs font-semibold text-[#0E1B16] tabular-nums">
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
              <div className="grid grid-cols-1 divide-y divide-[#E7EFEA] lg:grid-cols-12 lg:divide-x lg:divide-y-0">
                {/* Channel metrics */}
                <div className="p-4 sm:p-5 lg:col-span-7">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-sm font-bold text-[#0E1B16]">Performance by channel</h3>
                    <span className="inline-flex items-center gap-1 text-xs text-[#4B5B54]">
                      <TrendingUp className="h-3.5 w-3.5 text-[#0B7A5A]" />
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
                            <tr className="border-b border-[#E7EFEA] text-[11px] font-semibold uppercase tracking-wide text-[#4B5B54]">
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
                          <tbody className="divide-y divide-[#E7EFEA]">
                            {workspace.channels.map((ch) => (
                              <tr key={ch.channel}>
                                <td className="!py-2.5 !pl-0 !pr-3 !text-xs">
                                  <div className="font-semibold text-[#0E1B16]">{ch.channel}</div>
                                  <div className="text-[11px] text-[#4B5B54] tabular-nums">
                                    {ch.inquiriesCount} chats · {ch.revenueSharePct}% of sales
                                  </div>
                                </td>
                                <td className="!py-2.5 !px-3 !text-right !text-xs text-[#4B5B54] tabular-nums">
                                  {ch.ordersCount} ({ch.paidCount} paid)
                                </td>
                                <td className="!py-2.5 !px-3 !text-right !text-xs text-[#0E1B16] tabular-nums">
                                  {ch.conversionRatePct}%
                                </td>
                                <td className="!py-2.5 !px-3 !text-right !text-xs text-[#4B5B54] tabular-nums">
                                  {formatDurationHours(ch.avgTimeToPaymentHours)}
                                </td>
                                <td className="!py-2.5 !pl-3 !pr-0 !text-right !text-xs font-semibold text-[#0E1B16] tabular-nums">
                                  {naira(ch.revenue)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>

                      <ul className="mt-3 divide-y divide-[#E7EFEA] md:hidden">
                        {workspace.channels.map((ch) => (
                          <li
                            key={ch.channel}
                            className="flex items-start justify-between gap-3 py-2.5"
                          >
                            <div className="min-w-0">
                              <div className="text-xs font-semibold text-[#0E1B16]">
                                {ch.channel}
                              </div>
                              <div className="mt-0.5 text-[11px] text-[#4B5B54] tabular-nums">
                                {ch.paidCount}/{ch.ordersCount} paid ({ch.conversionRatePct}%) ·{" "}
                                {ch.inquiriesCount} chats
                              </div>
                            </div>
                            <span className="shrink-0 text-xs font-bold text-[#0E1B16] tabular-nums">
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
                    <h3 className="flex items-center gap-1.5 text-sm font-bold text-[#0E1B16]">
                      <MessageSquare className="h-4 w-4 text-[#0B7A5A]" />
                      Chat history signals
                    </h3>
                    <Link
                      to="/inbox"
                      className="text-xs font-semibold text-[#0B7A5A] hover:underline whitespace-nowrap shrink-0"
                    >
                      Open Inbox
                    </Link>
                  </div>

                  <div className="mt-3 grid grid-cols-2 gap-2 rounded-lg bg-[#F4F7F5] p-3 text-xs tabular-nums">
                    <div>
                      <span className="text-[#4B5B54]">Waiting for reply</span>
                      <div className="mt-0.5 font-bold text-[#0E1B16]">
                        {workspace.chatSignals.unansweredCount} of{" "}
                        {workspace.chatSignals.totalConversations}
                      </div>
                    </div>
                    <div>
                      <span className="text-[#4B5B54]">Peak chat window</span>
                      <div className="mt-0.5 font-bold text-[#0E1B16]">
                        {workspace.chatSignals.peakHourLabel}
                      </div>
                    </div>
                  </div>

                  <div className="mt-3">
                    <div className="text-xs font-semibold text-[#0E1B16]">
                      Most asked customer topics
                    </div>
                    {workspace.chatSignals.topTopics.length === 0 ? (
                      <p className="mt-1 text-xs text-[#4B5B54]">
                        Customer chat topics will appear as buyers message you in Inbox.
                      </p>
                    ) : (
                      <ul className="mt-1.5 divide-y divide-[#E7EFEA] text-xs">
                        {workspace.chatSignals.topTopics.map((topic) => (
                          <li
                            key={topic.topic}
                            className="flex items-center justify-between py-1.5"
                          >
                            <span className="text-[#0E1B16]">{topic.topic}</span>
                            <span className="font-semibold text-[#4B5B54] tabular-nums">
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
    </AppShell>
  );
}
