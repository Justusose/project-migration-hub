import { useMemo, useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowRight,
  ArrowUpRight,
  CheckCircle2,
  CreditCard,
  ExternalLink,
  MessageSquare,
  RefreshCw,
  ShoppingBag,
  TrendingUp,
  Users,
} from "lucide-react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { AppShell, naira, useProfile } from "@/components/app-shell";
import { supabase } from "@/integrations/supabase/client";
import type { InsightsRangeDays } from "@/lib/insights";
import { PIPELINE_STAGES, STAGE_META_MAP } from "@/lib/orders-pipeline";
import { getExpiringConnectedChannels } from "@/lib/token-expiry";
import {
  fetchCatalogWorkspace,
  fetchFollowUpsWorkspace,
  fetchInboxWorkspace,
  fetchInsightsWorkspace,
  fetchMyStorefrontState,
  fetchOrdersWorkspace,
  fetchSettingsWorkspace,
} from "@/lib/storefront-sync";
import type { OrderPipelineStage } from "@/lib/storefront-types";

export const Route = createFileRoute("/_authenticated/dashboard")({
  head: () => ({
    meta: [
      { title: "Dashboard · selliboo" },
      {
        name: "description",
        content:
          "Executive overview of sales revenue, unpaid orders, customer conversations, and pipeline stages.",
      },
      { property: "og:title", content: "Dashboard · selliboo" },
      {
        property: "og:description",
        content:
          "Executive overview of sales revenue, unpaid orders, customer conversations, and pipeline stages.",
      },
    ],
  }),
  component: DashboardPage,
});

function formatCompactNaira(value: number): string {
  if (value >= 1_000_000) return `₦${(value / 1_000_000).toFixed(1).replace(/\.0$/, "")}m`;
  if (value >= 1_000) return `₦${Math.round(value / 1_000)}k`;
  return `₦${value}`;
}

function formatRelativeTime(iso?: string | null): string {
  if (!iso) return "—";
  const diffMin = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (!Number.isFinite(diffMin)) return "—";
  if (diffMin < 1) return "Just now";
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDays = Math.round(diffHr / 24);
  if (diffDays < 7) return `${diffDays}d ago`;
  return new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

function DashboardSkeleton() {
  return (
    <div className="space-y-6" aria-busy="true" aria-label="Loading dashboard">
      <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
        {[0, 1, 2, 3].map((idx) => (
          <div
            key={idx}
            className="h-[116px] animate-pulse rounded-xl border border-[#E5E2F5] bg-white p-3.5 sm:h-[132px] sm:p-5"
          />
        ))}
      </div>
      <div className="h-[220px] animate-pulse rounded-xl border border-[#E5E2F5] bg-white p-6" />
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="h-[340px] animate-pulse rounded-xl border border-[#E5E2F5] bg-white p-6 lg:col-span-7" />
        <div className="h-[340px] animate-pulse rounded-xl border border-[#E5E2F5] bg-white p-6 lg:col-span-5" />
      </div>
    </div>
  );
}

function DashboardPage() {
  const { data: profile } = useProfile();
  const [rangeDays, setRangeDays] = useState<InsightsRangeDays>(30);

  const { data, isLoading, isFetching, error, refetch } = useQuery({
    queryKey: ["executiveDashboard", rangeDays],
    refetchInterval: 30_000,
    queryFn: async () => {
      const [
        insightsRes,
        ordersRes,
        inboxRes,
        followUpsRes,
        catalogRes,
        settingsRes,
        storefrontRes,
        convsRes,
      ] = await Promise.allSettled([
        fetchInsightsWorkspace(rangeDays),
        fetchOrdersWorkspace(),
        fetchInboxWorkspace(),
        fetchFollowUpsWorkspace(),
        fetchCatalogWorkspace(),
        fetchSettingsWorkspace(),
        fetchMyStorefrontState(),
        supabase
          .from("conversations")
          .select("id, customer_name, channel, mode, updated_at")
          .order("updated_at", { ascending: false }),
      ]);

      const insights = insightsRes.status === "fulfilled" ? insightsRes.value : null;
      const orders = ordersRes.status === "fulfilled" ? ordersRes.value : null;
      const inbox = inboxRes.status === "fulfilled" ? inboxRes.value : null;
      const followUps = followUpsRes.status === "fulfilled" ? followUpsRes.value : null;
      const catalog = catalogRes.status === "fulfilled" ? catalogRes.value : null;
      const settings = settingsRes.status === "fulfilled" ? settingsRes.value : null;
      const storefront = storefrontRes.status === "fulfilled" ? storefrontRes.value : null;
      const conversations =
        convsRes.status === "fulfilled" && !convsRes.value.error ? (convsRes.value.data ?? []) : [];

      if (!insights && !orders) {
        throw new Error("Could not load your business overview right now.");
      }

      return {
        insights,
        orders,
        inbox,
        followUps,
        catalog,
        settings,
        storefront,
        conversations,
      };
    },
  });

  const firstName = profile?.full_name?.trim().split(/\s+/)[0];
  const businessName =
    profile?.business_name?.trim() || data?.insights?.businessName || "Your business";

  const summary = data?.insights?.summary;
  const orderCards = useMemo(() => data?.orders?.cards ?? [], [data?.orders?.cards]);
  const channels = useMemo(() => data?.insights?.channels ?? [], [data?.insights?.channels]);
  const series = useMemo(() => data?.insights?.series ?? [], [data?.insights?.series]);
  const bestSellers = useMemo(
    () => data?.insights?.bestSellers ?? [],
    [data?.insights?.bestSellers],
  );

  const activeConversationsNeedingReply = useMemo(
    () => (data?.conversations ?? []).filter((c) => c.mode === "you"),
    [data?.conversations],
  );

  const pendingFollowUpDraftsCount = useMemo(
    () => (data?.followUps?.drafts ?? []).filter((d) => d.status === "draft").length,
    [data?.followUps?.drafts],
  );

  const expiringChannels = useMemo(
    () => getExpiringConnectedChannels(data?.settings?.channels),
    [data?.settings?.channels],
  );

  const pipelineCounts = useMemo(() => {
    const counts: Record<OrderPipelineStage, { count: number; total: number }> = {
      enquiry: { count: 0, total: 0 },
      quoted: { count: 0, total: 0 },
      awaiting_payment: { count: 0, total: 0 },
      paid: { count: 0, total: 0 },
      delivered: { count: 0, total: 0 },
      follow_up_due: { count: 0, total: 0 },
      repeat: { count: 0, total: 0 },
    };

    for (const card of orderCards) {
      if (card.cancelled || card.refundFlag === "refunded") continue;
      const bucket = counts[card.effectiveStage];
      if (bucket) {
        bucket.count += 1;
        bucket.total += card.total;
      }
    }
    return counts;
  }, [orderCards]);

  const activeNonCancelledOrders = useMemo(
    () => orderCards.filter((c) => !c.cancelled && c.refundFlag !== "refunded"),
    [orderCards],
  );

  const revenueDelta = summary?.revenueDeltaPct ?? null;
  const totalOrdersPeriod = summary?.totalOrdersCount ?? orderCards.length;
  const paidOrdersPeriod = summary?.paidOrdersCount ?? 0;
  const chartHasData = series.some((b) => b.revenue > 0 || b.ordersCount > 0);
  const storefrontSlug = data?.storefront?.storefront?.slug;
  const storefrontPublished = Boolean(data?.storefront?.storefront?.published);

  return (
    <AppShell
      title={firstName ? `Welcome back, ${firstName}` : `${businessName} Overview`}
      intro="Live revenue, cash collection, customer demand, and pipeline momentum across your store."
      headerAction={
        <div className="flex flex-wrap items-center gap-2">
          <div
            role="group"
            aria-label="Date range"
            className="inline-flex rounded-lg border border-[#E5E2F5] bg-white p-0.5"
          >
            {([7, 30, 90] as const).map((d) => {
              const active = rangeDays === d;
              return (
                <button
                  key={d}
                  type="button"
                  onClick={() => setRangeDays(d)}
                  className={`min-h-[34px] rounded-md px-3 text-xs font-semibold transition-colors whitespace-nowrap ${
                    active
                      ? "bg-[#16132B] text-white"
                      : "text-[#524E6E] hover:bg-[#F7F6FC] hover:text-[#16132B]"
                  }`}
                >
                  {d}d
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() => void refetch()}
            disabled={isFetching}
            aria-label="Refresh dashboard"
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#E5E2F5] bg-white px-3 text-xs font-semibold text-[#16132B] transition-colors hover:bg-[#F7F6FC] disabled:opacity-60 whitespace-nowrap"
          >
            <RefreshCw size={14} className={isFetching ? "animate-spin" : ""} />
            <span>Refresh</span>
          </button>

          <Link
            to="/orders"
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-[#6039F5] px-4 text-xs font-semibold !text-[#ffffff] transition-colors hover:bg-[#4C26DC] whitespace-nowrap"
          >
            <ShoppingBag size={14} />
            <span>View orders</span>
          </Link>
        </div>
      }
    >
      {error && (
        <div
          role="alert"
          className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-4 py-3 text-sm text-[#991B1B]"
        >
          <span>{error instanceof Error ? error.message : "Could not load dashboard."}</span>
          <button
            type="button"
            onClick={() => void refetch()}
            className="rounded-lg border border-[#FCA5A5] bg-white px-3 py-1.5 text-xs font-semibold text-[#991B1B] hover:bg-[#FEF2F2]"
          >
            Try again
          </button>
        </div>
      )}

      {isLoading ? (
        <DashboardSkeleton />
      ) : (
        <div className="space-y-6">
          {expiringChannels.length > 0 && (
            <div
              role="status"
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#FCD34D] bg-[#FFFBEB] px-4 py-3 text-sm text-[#92400E]"
            >
              <div className="flex items-start gap-2.5">
                <AlertTriangle size={17} aria-hidden="true" className="mt-0.5 shrink-0" />
                <p className="text-xs leading-relaxed sm:text-sm">
                  {expiringChannels
                    .map((w) =>
                      w.expired
                        ? `${w.channel} connection expired`
                        : `${w.channel} token expires in ${w.daysRemaining} day${w.daysRemaining === 1 ? "" : "s"}`,
                    )
                    .join(" · ")}
                  . Reconnect now to avoid missed replies and scheduled posts.
                </p>
              </div>
              <Link
                to="/settings"
                search={{ tab: "channels" }}
                className="shrink-0 rounded-lg border border-[#F59E0B] bg-white px-3 py-1.5 text-xs font-semibold text-[#92400E] hover:bg-[#FEF3C7]"
              >
                Reconnect channel
              </Link>
            </div>
          )}

          {/* 1. Executive KPI Strip (2x2 on mobile, 4-up on desktop) */}
          <section aria-label="Key business metrics">
            <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
              {/* Collected Revenue */}
              <div className="min-w-0 rounded-xl border border-[#E5E2F5] bg-white p-3.5 sm:p-5">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-[11px] font-semibold text-[#524E6E] sm:text-xs">
                    Collected ({rangeDays}d)
                  </span>
                  <TrendingUp size={15} aria-hidden="true" className="shrink-0 text-[#6039F5]" />
                </div>
                <p className="mt-2 truncate text-lg font-bold tracking-tight text-[#16132B] tabular-nums sm:mt-2.5 sm:text-2xl xl:text-[28px]">
                  {naira(summary?.revenue ?? 0)}
                </p>
                <div className="mt-1.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] tabular-nums sm:mt-2 sm:gap-x-2 sm:text-xs">
                  {revenueDelta !== null ? (
                    <span
                      className={`inline-flex items-center gap-0.5 font-semibold ${
                        revenueDelta >= 0 ? "text-[#16A34A]" : "text-[#DC2626]"
                      }`}
                    >
                      {revenueDelta >= 0 ? (
                        <ArrowUpRight size={12} />
                      ) : (
                        <ArrowDownRight size={12} />
                      )}
                      {revenueDelta >= 0 ? `+${revenueDelta}%` : `${revenueDelta}%`} vs prior{" "}
                      {rangeDays}d
                    </span>
                  ) : (
                    <span className="text-[#524E6E]">
                      {paidOrdersPeriod} paid of {totalOrdersPeriod}
                    </span>
                  )}
                  {summary && summary.averageOrderValue > 0 && (
                    <>
                      <span aria-hidden="true" className="hidden text-[#C6C0DE] sm:inline">
                        ·
                      </span>
                      <span className="hidden text-[#524E6E] sm:inline">
                        Avg {naira(summary.averageOrderValue)}
                      </span>
                    </>
                  )}
                </div>
              </div>

              {/* Awaiting Payment */}
              <div className="min-w-0 rounded-xl border border-[#E5E2F5] bg-white p-3.5 sm:p-5">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-[11px] font-semibold text-[#524E6E] sm:text-xs">
                    Awaiting payment
                  </span>
                  <CreditCard
                    size={15}
                    aria-hidden="true"
                    className={`shrink-0 ${
                      (summary?.unpaidTotal ?? 0) > 0 ? "text-[#D97706]" : "text-[#16A34A]"
                    }`}
                  />
                </div>
                <p className="mt-2 truncate text-lg font-bold tracking-tight text-[#16132B] tabular-nums sm:mt-2.5 sm:text-2xl xl:text-[28px]">
                  {naira(summary?.unpaidTotal ?? pipelineCounts.awaiting_payment.total)}
                </p>
                <div className="mt-1.5 flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[11px] tabular-nums sm:mt-2 sm:text-xs">
                  <span className="text-[#524E6E]">
                    {summary?.unpaidOrdersCount ?? pipelineCounts.awaiting_payment.count} unpaid
                  </span>
                  <Link
                    to="/payments"
                    search={{ tab: "unpaid" }}
                    className="font-semibold text-[#6039F5] hover:underline whitespace-nowrap"
                  >
                    Review →
                  </Link>
                </div>
              </div>

              {/* Chats & Approvals */}
              <div className="min-w-0 rounded-xl border border-[#E5E2F5] bg-white p-3.5 sm:p-5">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-[11px] font-semibold text-[#524E6E] sm:text-xs">
                    Chats to reply
                  </span>
                  <MessageSquare
                    size={15}
                    aria-hidden="true"
                    className={`shrink-0 ${
                      activeConversationsNeedingReply.length > 0
                        ? "text-[#6039F5]"
                        : "text-[#524E6E]"
                    }`}
                  />
                </div>
                <p className="mt-2 truncate text-lg font-bold tracking-tight text-[#16132B] tabular-nums sm:mt-2.5 sm:text-2xl xl:text-[28px]">
                  {activeConversationsNeedingReply.length}
                </p>
                <div className="mt-1.5 flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[11px] tabular-nums sm:mt-2 sm:text-xs">
                  <span className="text-[#524E6E]">
                    {pendingFollowUpDraftsCount} draft
                    {pendingFollowUpDraftsCount === 1 ? "" : "s"}
                  </span>
                  <Link
                    to="/inbox"
                    className="font-semibold text-[#6039F5] hover:underline whitespace-nowrap"
                  >
                    Inbox →
                  </Link>
                </div>
              </div>

              {/* Repeat Buyers & Customer Base */}
              <div className="min-w-0 rounded-xl border border-[#E5E2F5] bg-white p-3.5 sm:p-5">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-[11px] font-semibold text-[#524E6E] sm:text-xs">
                    Repeat buyer rate
                  </span>
                  <Users size={15} aria-hidden="true" className="shrink-0 text-[#16132B]" />
                </div>
                <p className="mt-2 truncate text-lg font-bold tracking-tight text-[#16132B] tabular-nums sm:mt-2.5 sm:text-2xl xl:text-[28px]">
                  {summary?.repeatCustomerRatePct ?? 0}%
                </p>
                <div className="mt-1.5 flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[11px] tabular-nums sm:mt-2 sm:text-xs">
                  <span className="text-[#524E6E]">
                    {summary?.repeatCustomersCount ?? 0} of {summary?.totalCustomers ?? 0}
                  </span>
                  <Link
                    to="/customers"
                    className="font-semibold text-[#6039F5] hover:underline whitespace-nowrap"
                  >
                    Directory →
                  </Link>
                </div>
              </div>
            </div>
          </section>

          {/* 2. Performance Split: Revenue Trend (left) + Pipeline & Channels (right) */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            {/* Revenue Trend Chart */}
            <section className="flex flex-col rounded-xl border border-[#E5E2F5] bg-white p-5 sm:p-6 lg:col-span-7">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="text-base font-bold text-[#16132B] sm:text-lg">
                    Revenue performance
                  </h2>
                  <p className="mt-0.5 text-xs text-[#524E6E]">
                    Verified sales trend across the last {rangeDays} days
                  </p>
                </div>
                <div className="text-right tabular-nums">
                  <p className="text-xs text-[#524E6E]">Last 7 days</p>
                  <p className="text-sm font-bold text-[#16132B]">
                    {naira(data?.insights?.weeklyBrief.weekRevenue ?? 0)}
                  </p>
                </div>
              </div>

              <div className="mt-5 h-[240px] w-full">
                {!chartHasData ? (
                  <div className="flex h-full flex-col items-center justify-center rounded-lg border border-dashed border-[#DFD6FD] bg-[#FAF9FE] px-6 text-center">
                    <p className="text-sm font-semibold text-[#16132B]">
                      No verified revenue recorded in this window yet
                    </p>
                    <p className="mt-1 max-w-sm text-xs text-[#524E6E]">
                      Once customers pay via Paystack links or your storefront, daily revenue bars
                      will track automatically here.
                    </p>
                    <Link
                      to="/orders"
                      className="mt-3 inline-flex min-h-[36px] items-center rounded-lg bg-[#6039F5] px-4 text-xs font-semibold text-white hover:bg-[#4C26DC]"
                    >
                      Create an order
                    </Link>
                  </div>
                ) : (
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={series} margin={{ top: 8, right: 8, left: -8, bottom: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#F1EFF9" />
                      <XAxis
                        dataKey="label"
                        tick={{ fontSize: 11, fill: "#524E6E" }}
                        axisLine={false}
                        tickLine={false}
                        minTickGap={18}
                      />
                      <YAxis
                        tickFormatter={formatCompactNaira}
                        tick={{ fontSize: 11, fill: "#524E6E" }}
                        axisLine={false}
                        tickLine={false}
                        width={54}
                      />
                      <Tooltip
                        cursor={{ fill: "#F7F6FC" }}
                        contentStyle={{
                          borderRadius: 10,
                          border: "1px solid #E5E2F5",
                          backgroundColor: "#16132B",
                          color: "#FFFFFF",
                          fontSize: 12,
                        }}
                        labelStyle={{ color: "#D8FA78", fontWeight: 700, marginBottom: 4 }}
                        formatter={(value: number | string) => [
                          naira(Number(value) || 0),
                          "Revenue",
                        ]}
                      />
                      <Bar dataKey="revenue" fill="#6039F5" radius={[5, 5, 0, 0]} maxBarSize={32} />
                    </BarChart>
                  </ResponsiveContainer>
                )}
              </div>

              {/* Quiet operational highlights footer */}
              <div className="mt-5 grid grid-cols-1 gap-3 border-t border-[#F1EFF9] pt-4 text-xs sm:grid-cols-3">
                <div>
                  <span className="text-[#524E6E]">Top product</span>
                  <p className="mt-0.5 truncate font-semibold text-[#16132B]">
                    {bestSellers[0]?.name || "No sales yet"}
                  </p>
                </div>
                <div>
                  <span className="text-[#524E6E]">Peak chat window</span>
                  <p className="mt-0.5 font-semibold text-[#16132B] tabular-nums">
                    {data?.insights?.chatSignals.peakHourLabel || "No chat peak yet"}
                  </p>
                </div>
                <div>
                  <span className="text-[#524E6E]">Avg time to pay</span>
                  <p className="mt-0.5 font-semibold text-[#16132B] tabular-nums">
                    {summary?.avgTimeToPaymentHours != null
                      ? summary.avgTimeToPaymentHours < 1
                        ? `${Math.max(1, Math.round(summary.avgTimeToPaymentHours * 60))}m`
                        : `${summary.avgTimeToPaymentHours.toFixed(1).replace(/\.0$/, "")}h`
                      : "—"}
                  </p>
                </div>
              </div>
            </section>

            {/* Pipeline & Channel Mix */}
            <section className="flex flex-col rounded-xl border border-[#E5E2F5] bg-white p-5 sm:p-6 lg:col-span-5">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-bold text-[#16132B] sm:text-lg">
                    Order pipeline & channels
                  </h2>
                  <p className="mt-0.5 text-xs text-[#524E6E]">
                    Live orders by stage and sales channel share
                  </p>
                </div>
                <Link
                  to="/orders"
                  className="text-xs font-semibold text-[#6039F5] hover:underline whitespace-nowrap"
                >
                  Pipeline →
                </Link>
              </div>

              {/* Pipeline Stage Summary */}
              <div className="mt-4 divide-y divide-[#F1EFF9]">
                {(
                  [
                    "enquiry",
                    "quoted",
                    "awaiting_payment",
                    "paid",
                    "delivered",
                  ] as OrderPipelineStage[]
                ).map((stageId) => {
                  const meta = STAGE_META_MAP[stageId];
                  const stats = pipelineCounts[stageId];
                  return (
                    <Link
                      key={stageId}
                      to="/orders"
                      search={{ stage: stageId }}
                      className="flex items-center justify-between gap-3 py-2.5 text-sm transition-colors hover:text-[#6039F5]"
                    >
                      <span className="flex min-w-0 items-center gap-2.5">
                        <span
                          aria-hidden="true"
                          className={`h-2 w-2 shrink-0 rounded-full ${meta.accentDot}`}
                        />
                        <span className="truncate font-medium text-[#16132B]">{meta.label}</span>
                      </span>
                      <span className="flex items-center gap-3 text-xs tabular-nums shrink-0">
                        <span className="font-medium text-[#524E6E]">
                          {stats.count} order{stats.count === 1 ? "" : "s"}
                        </span>
                        <span className="w-20 text-right font-semibold text-[#16132B]">
                          {naira(stats.total)}
                        </span>
                      </span>
                    </Link>
                  );
                })}
              </div>

              {/* Channel Performance Breakdown */}
              <div className="mt-5 border-t border-[#E5E2F5] pt-4">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-bold uppercase tracking-[0.06em] text-[#524E6E]">
                    Revenue by channel
                  </h3>
                  <Link
                    to="/settings"
                    search={{ tab: "channels" }}
                    className="text-xs font-semibold text-[#6039F5] hover:underline"
                  >
                    Channels
                  </Link>
                </div>

                {channels.length === 0 ? (
                  <p className="mt-3 text-xs text-[#524E6E]">
                    Channel share will populate once orders arrive from WhatsApp, Instagram, or your
                    storefront.
                  </p>
                ) : (
                  <div className="mt-3 space-y-3">
                    {channels.slice(0, 4).map((ch) => (
                      <div key={ch.channel} className="space-y-1">
                        <div className="flex items-center justify-between text-xs tabular-nums">
                          <span className="font-semibold text-[#16132B]">
                            {ch.channel}{" "}
                            <span className="font-normal text-[#524E6E]">
                              · {ch.conversionRatePct}% paid
                            </span>
                          </span>
                          <span className="font-semibold text-[#16132B]">
                            {naira(ch.revenue)} ({ch.revenueSharePct}%)
                          </span>
                        </div>
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#F1EFF9]">
                          <div
                            className="h-full rounded-full bg-[#6039F5]"
                            style={{ width: `${Math.max(4, ch.revenueSharePct)}%` }}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </section>
          </div>

          {/* 4. Operational Queues: Recent Orders Table + Needs Action / Store Health */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            {/* Recent Orders Data Table */}
            <section className="overflow-hidden rounded-xl border border-[#E5E2F5] bg-white lg:col-span-7">
              <div className="flex items-center justify-between gap-2 border-b border-[#F1EFF9] px-5 py-4 sm:px-6">
                <div>
                  <h2 className="text-base font-bold text-[#16132B] sm:text-lg">Recent orders</h2>
                  <p className="mt-0.5 text-xs text-[#524E6E]">
                    Latest activity across chats and storefront checkout
                  </p>
                </div>
                <Link
                  to="/orders"
                  className="text-xs font-semibold text-[#6039F5] hover:underline whitespace-nowrap"
                >
                  All orders →
                </Link>
              </div>

              {activeNonCancelledOrders.length === 0 ? (
                <div className="px-6 py-10 text-center">
                  <p className="text-sm font-semibold text-[#16132B]">No orders recorded yet</p>
                  <p className="mt-1 text-xs text-[#524E6E]">
                    Orders created from Inbox conversations or your online storefront appear here.
                  </p>
                  <Link
                    to="/orders"
                    className="mt-4 inline-flex min-h-[38px] items-center rounded-lg bg-[#6039F5] px-4 text-xs font-semibold text-white hover:bg-[#4C26DC]"
                  >
                    Open Orders pipeline
                  </Link>
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead>
                      <tr className="border-b border-[#E5E2F5] bg-[#F7F6FC] text-xs font-semibold text-[#524E6E]">
                        <th className="py-2.5 pl-5 pr-3 sm:pl-6">Order</th>
                        <th className="py-2.5 px-3">Customer</th>
                        <th className="py-2.5 px-3">Stage</th>
                        <th className="py-2.5 px-3 text-right">Total</th>
                        <th className="py-2.5 pl-3 pr-5 text-right sm:pr-6">Updated</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#F1EFF9] tabular-nums">
                      {activeNonCancelledOrders.slice(0, 6).map((order) => {
                        const stageMeta =
                          STAGE_META_MAP[order.effectiveStage] ?? PIPELINE_STAGES[0];
                        return (
                          <tr key={order.key} className="transition-colors hover:bg-[#FAF9FE]">
                            <td className="py-3 pl-5 pr-3 font-mono text-xs font-semibold text-[#16132B] whitespace-nowrap sm:pl-6">
                              {order.orderNumber ? `#${order.orderNumber}` : "Enquiry"}
                            </td>
                            <td className="py-3 px-3">
                              <Link
                                to="/orders"
                                search={{
                                  q: order.orderNumber
                                    ? String(order.orderNumber)
                                    : order.customerName,
                                }}
                                className="block max-w-[180px] truncate font-semibold text-[#16132B] hover:text-[#6039F5]"
                              >
                                {order.customerName}
                              </Link>
                              <span className="text-xs text-[#524E6E]">
                                {order.channel}
                                {order.deliveryArea ? ` · ${order.deliveryArea}` : ""}
                              </span>
                            </td>
                            <td className="py-3 px-3 whitespace-nowrap">
                              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#16132B]">
                                <span
                                  aria-hidden="true"
                                  className={`h-2 w-2 rounded-full ${stageMeta.accentDot}`}
                                />
                                <span>{stageMeta.shortLabel}</span>
                              </span>
                            </td>
                            <td className="py-3 px-3 text-right font-mono text-xs font-bold text-[#16132B] whitespace-nowrap">
                              {naira(order.total)}
                            </td>
                            <td className="py-3 pl-3 pr-5 text-right text-xs text-[#524E6E] whitespace-nowrap sm:pr-6">
                              {formatRelativeTime(order.updatedAt || order.createdAt)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            {/* Needs Your Attention + Store Readiness */}
            <section className="flex flex-col justify-between rounded-xl border border-[#E5E2F5] bg-white lg:col-span-5">
              <div>
                <div className="flex items-center justify-between gap-2 border-b border-[#F1EFF9] px-5 py-4 sm:px-6">
                  <div>
                    <h2 className="text-base font-bold text-[#16132B] sm:text-lg">
                      Waiting on you
                    </h2>
                    <p className="mt-0.5 text-xs text-[#524E6E]">
                      Unanswered buyer conversations and live shop status
                    </p>
                  </div>
                  <Link
                    to="/inbox"
                    className="text-xs font-semibold text-[#6039F5] hover:underline whitespace-nowrap"
                  >
                    Inbox →
                  </Link>
                </div>

                {activeConversationsNeedingReply.length === 0 ? (
                  <div className="px-5 py-7 text-center sm:px-6">
                    <CheckCircle2 size={22} aria-hidden="true" className="mx-auto text-[#16A34A]" />
                    <p className="mt-2 text-sm font-semibold text-[#16132B]">
                      All customer chats caught up
                    </p>
                    <p className="mt-1 text-xs text-[#524E6E]">
                      New WhatsApp, Instagram, and storefront inquiries requiring your reply will
                      surface here.
                    </p>
                  </div>
                ) : (
                  <div className="divide-y divide-[#F1EFF9]">
                    {activeConversationsNeedingReply.slice(0, 4).map((conv) => (
                      <Link
                        key={conv.id}
                        to="/inbox"
                        className="flex items-center justify-between gap-3 px-5 py-3.5 transition-colors hover:bg-[#FAF9FE] sm:px-6"
                      >
                        <div className="min-w-0">
                          <p className="truncate text-sm font-semibold text-[#16132B]">
                            {conv.customer_name}
                          </p>
                          <p className="mt-0.5 text-xs text-[#524E6E]">
                            {conv.channel} · Waiting since {formatRelativeTime(conv.updated_at)}
                          </p>
                        </div>
                        <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#6039F5] whitespace-nowrap">
                          <span>Reply</span>
                          <ArrowRight size={13} />
                        </span>
                      </Link>
                    ))}
                  </div>
                )}
              </div>

              {/* Compact Operations Health Footer */}
              <div className="border-t border-[#E5E2F5] bg-[#FAF9FE] px-5 py-4 sm:px-6">
                <p className="text-[11px] font-bold uppercase tracking-[0.06em] text-[#524E6E]">
                  Operations readiness
                </p>
                <div className="mt-2.5 grid grid-cols-2 gap-x-4 gap-y-2 text-xs">
                  <Link
                    to="/settings"
                    search={{ tab: "channels" }}
                    className="flex items-center justify-between gap-2 text-[#16132B] hover:text-[#6039F5]"
                  >
                    <span className="text-[#524E6E]">WhatsApp</span>
                    <span className="font-semibold">
                      {data?.inbox?.channels.whatsapp.connected ? "Connected" : "Connect →"}
                    </span>
                  </Link>
                  <Link
                    to="/settings"
                    search={{ tab: "payments" }}
                    className="flex items-center justify-between gap-2 text-[#16132B] hover:text-[#6039F5]"
                  >
                    <span className="text-[#524E6E]">Paystack</span>
                    <span className="font-semibold">
                      {data?.settings?.settings.payments.subaccountCode ||
                      data?.settings?.settings.payments.accountNumber
                        ? "Active"
                        : "Setup →"}
                    </span>
                  </Link>
                  <Link
                    to="/catalog"
                    className="flex items-center justify-between gap-2 text-[#16132B] hover:text-[#6039F5] tabular-nums"
                  >
                    <span className="text-[#524E6E]">Catalog</span>
                    <span className="font-semibold">
                      {data?.catalog?.products.length ?? 0} items
                    </span>
                  </Link>
                  {storefrontSlug && storefrontPublished ? (
                    <a
                      href={`/shop/${storefrontSlug}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex items-center justify-between gap-1 text-[#16132B] hover:text-[#6039F5]"
                    >
                      <span className="text-[#524E6E]">Storefront</span>
                      <span className="inline-flex items-center gap-1 font-semibold text-[#16A34A]">
                        Live <ExternalLink size={11} />
                      </span>
                    </a>
                  ) : (
                    <Link
                      to="/website"
                      className="flex items-center justify-between gap-2 text-[#16132B] hover:text-[#6039F5]"
                    >
                      <span className="text-[#524E6E]">Storefront</span>
                      <span className="font-semibold">Draft →</span>
                    </Link>
                  )}
                </div>
              </div>
            </section>
          </div>
        </div>
      )}
    </AppShell>
  );
}
