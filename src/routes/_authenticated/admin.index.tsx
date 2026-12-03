import { useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  AdminEmptyState,
  AdminShell,
  AdminStatusBadge,
  LoadState,
  StatCard,
} from "@/components/admin-shell";
import { naira } from "@/components/app-shell";
import { formatDate, useAdminOverview } from "@/lib/admin";
import { UNIFIED_PLAN_SPECS } from "@/lib/plans";

export const Route = createFileRoute("/_authenticated/admin/")({
  head: () => ({
    meta: [
      { title: "Platform overview · selliboo admin" },
      { name: "description", content: "Platform-wide sales, merchants and plan health." },
      { property: "og:title", content: "Platform overview · selliboo admin" },
      { property: "og:description", content: "Platform-wide sales, merchants and plan health." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: Overview,
});

const RANGES: ReadonlyArray<{ id: "7d" | "30d" | "90d" | "12m"; label: string }> = [
  { id: "7d", label: "7D" },
  { id: "30d", label: "30D" },
  { id: "90d", label: "90D" },
  { id: "12m", label: "12M" },
];

function Overview() {
  const [range, setRange] = useState<"7d" | "30d" | "90d" | "12m">("30d");
  const overview = useAdminOverview(range);
  const s = overview.data?.summary;
  const pulse = overview.data?.operationalPulse;
  const dailySeries = overview.data?.dailySeries ?? [];
  const plansCatalog = overview.data?.plansCatalog?.length
    ? overview.data.plansCatalog
    : UNIFIED_PLAN_SPECS;
  const recentOrders = overview.data?.recentOrders ?? [];
  const recentLedger = overview.data?.recentLedger ?? [];

  const pulseItems: ReadonlyArray<{
    label: string;
    count: number;
    to:
      | "/admin/broadcasts"
      | "/admin/plans"
      | "/admin/channels"
      | "/admin/system"
      | "/admin/storefronts"
      | "/admin/merchants";
    tone: "warn" | "bad" | "neutral";
  }> = [
    {
      label: "Open suspension appeals",
      count: pulse?.openAppealsCount ?? 0,
      to: "/admin/broadcasts",
      tone: pulse?.openAppealsCount ? "warn" : "neutral",
    },
    {
      label: "Pending Paystack payments",
      count: pulse?.pendingTransactionsCount ?? 0,
      to: "/admin/plans",
      tone: pulse?.pendingTransactionsCount ? "warn" : "neutral",
    },
    {
      label: "Failing social channels",
      count: pulse?.failedChannelsCount ?? 0,
      to: "/admin/channels",
      tone: pulse?.failedChannelsCount ? "bad" : "neutral",
    },
    {
      label: "Failed webhook events",
      count: pulse?.failedWebhooksCount ?? 0,
      to: "/admin/system",
      tone: pulse?.failedWebhooksCount ? "bad" : "neutral",
    },
    {
      label: "Frozen storefronts",
      count: pulse?.frozenStorefrontsCount ?? 0,
      to: "/admin/storefronts",
      tone: pulse?.frozenStorefrontsCount ? "warn" : "neutral",
    },
    {
      label: "Suspended workspaces",
      count: pulse?.suspendedMerchantsCount ?? 0,
      to: "/admin/merchants",
      tone: pulse?.suspendedMerchantsCount ? "warn" : "neutral",
    },
  ];

  return (
    <AdminShell
      title="Platform overview"
      intro="Real-time commercial telemetry, operational pulse, and platform revenue across every selliboo merchant."
      action={
        <div
          role="group"
          aria-label="Chart timeframe"
          className="inline-flex rounded-lg border border-[#C6C0DE] bg-white p-0.5"
        >
          {RANGES.map((r) => (
            <button
              key={r.id}
              type="button"
              onClick={() => setRange(r.id)}
              className={`min-h-[32px] rounded-md px-3 text-xs font-bold transition-colors ${
                range === r.id ? "bg-[#6039F5] text-white" : "text-[#524E6E] hover:text-[#16132B]"
              }`}
            >
              {r.label}
            </button>
          ))}
        </div>
      }
    >
      <LoadState loading={overview.isLoading} error={overview.error} />

      <div className="mb-6 flex flex-wrap gap-3">
        <StatCard
          label="Merchants"
          value={s?.totalMerchants ?? 0}
          hint={`${s?.activeMerchants ?? 0} active · ${s?.suspendedMerchants ?? 0} suspended`}
        />
        <StatCard
          label="Sales volume (paid orders)"
          value={naira(s?.gmv ?? 0)}
          hint={`${s?.paidOrdersCount ?? 0} paid of ${s?.totalOrders ?? 0} orders`}
        />
        <StatCard
          label="Monthly plan revenue (MRR)"
          value={naira(s?.mrr ?? 0)}
          hint={`${naira(s?.subscriptionRevenuePaid ?? 0)} collected via Paystack`}
        />
        <StatCard
          label="Storefronts & social channels"
          value={`${s?.publishedStorefrontsCount ?? 0} / ${s?.storefrontsCount ?? 0}`}
          hint={`${s?.connectedChannelsCount ?? 0} connected social accounts`}
        />
      </div>

      {/* Time-series GMV & Revenue Chart + Operational Pulse */}
      <div className="mb-6 grid gap-6 lg:grid-cols-12">
        <section className="rounded-xl border border-[#E5E2F5] bg-white p-5 lg:col-span-8">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-bold text-[#16132B]">
                Platform GMV & subscription revenue ({range.toUpperCase()})
              </h2>
              <p className="text-xs text-[#524E6E]">
                Paid storefront & order GMV paired with subscription revenue collected.
              </p>
            </div>
            <div className="flex items-center gap-4 text-xs text-[#524E6E]">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-sm bg-[#6039F5]" /> Paid GMV
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-sm bg-[#10B981]" /> Subscriptions
              </span>
            </div>
          </div>

          {dailySeries.length === 0 ? (
            <AdminEmptyState message="No transaction data in this timeframe yet." />
          ) : (
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={dailySeries} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                  <defs>
                    <linearGradient id="gmvFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#6039F5" stopOpacity={0.22} />
                      <stop offset="95%" stopColor="#6039F5" stopOpacity={0.01} />
                    </linearGradient>
                    <linearGradient id="subFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#10B981" stopOpacity={0.2} />
                      <stop offset="95%" stopColor="#10B981" stopOpacity={0.01} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="#ECE9F8" vertical={false} />
                  <XAxis
                    dataKey="label"
                    tick={{ fontSize: 11, fill: "#524E6E" }}
                    axisLine={false}
                    tickLine={false}
                    minTickGap={22}
                  />
                  <YAxis
                    tick={{ fontSize: 11, fill: "#524E6E" }}
                    axisLine={false}
                    tickLine={false}
                    width={64}
                    tickFormatter={(v: number) =>
                      v >= 1_000_000
                        ? `₦${(v / 1_000_000).toFixed(1)}M`
                        : v >= 1000
                          ? `₦${Math.round(v / 1000)}k`
                          : `₦${v}`
                    }
                  />
                  <Tooltip
                    contentStyle={{
                      borderRadius: "10px",
                      border: "1px solid #E5E2F5",
                      fontSize: "12px",
                    }}
                    formatter={(value: number, name: string) => [
                      naira(Number(value) || 0),
                      name === "gmv" ? "Paid GMV" : "Subscription Revenue",
                    ]}
                  />
                  <Area
                    type="monotone"
                    dataKey="gmv"
                    stroke="#6039F5"
                    strokeWidth={2}
                    fillOpacity={1}
                    fill="url(#gmvFill)"
                  />
                  <Area
                    type="monotone"
                    dataKey="subscriptionRevenue"
                    stroke="#10B981"
                    strokeWidth={2}
                    fillOpacity={1}
                    fill="url(#subFill)"
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          )}
        </section>

        <section className="rounded-xl border border-[#E5E2F5] bg-white p-5 lg:col-span-4">
          <div className="mb-3 flex items-center justify-between gap-2">
            <h2 className="text-base font-bold text-[#16132B]">Operational pulse</h2>
            {pulse?.maintenanceMode ? (
              <AdminStatusBadge status="bad" label="Maintenance ON" />
            ) : (
              <AdminStatusBadge status="ok" label="Systems live" />
            )}
          </div>
          <div className="divide-y divide-[#F1EFF9]">
            {pulseItems.map((item) => (
              <Link
                key={item.label}
                to={item.to}
                className="flex items-center justify-between gap-3 py-2.5 text-sm text-[#16132B] hover:text-[#6039F5]"
              >
                <span className="truncate font-medium">{item.label}</span>
                <AdminStatusBadge status={item.tone} label={String(item.count)} />
              </Link>
            ))}
          </div>
        </section>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <section className="rounded-xl border border-[#E5E2F5] bg-white p-5">
          <div className="mb-3 flex items-center justify-between gap-2">
            <h2 className="text-base font-bold text-[#16132B]">Workspaces by plan</h2>
            <Link
              to="/admin/plans"
              className="text-xs font-semibold text-[#6039F5] hover:underline"
            >
              Edit plans & fees →
            </Link>
          </div>
          <div className="overflow-x-auto">
            <table>
              <thead>
                <tr>
                  <th>Plan</th>
                  <th>Workspaces</th>
                  <th>Credits / mo</th>
                  <th>Ad days</th>
                  <th>Price</th>
                </tr>
              </thead>
              <tbody>
                {plansCatalog.map((p) => (
                  <tr key={p.id}>
                    <td className="font-semibold text-[#16132B]">{p.name}</td>
                    <td className="font-mono tabular-nums">{s?.planCounts[p.id] ?? 0}</td>
                    <td className="font-mono text-xs text-[#524E6E] tabular-nums">
                      {p.monthlyCredits.toLocaleString("en-US")}
                    </td>
                    <td className="text-xs text-[#524E6E] tabular-nums">{p.adDays} days/mo</td>
                    <td className="font-mono text-xs text-[#524E6E] tabular-nums">
                      {p.price ? `${naira(p.price)}/mo` : "Free"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="rounded-xl border border-[#E5E2F5] bg-white p-5">
          <div className="mb-3 flex items-center justify-between gap-2">
            <h2 className="text-base font-bold text-[#16132B]">Latest orders</h2>
            <Link
              to="/admin/orders"
              className="text-xs font-semibold text-[#6039F5] hover:underline"
            >
              All orders →
            </Link>
          </div>
          {recentOrders.length === 0 ? (
            <AdminEmptyState message="No orders on the platform yet." />
          ) : (
            <div className="overflow-x-auto">
              <table>
                <tbody>
                  {recentOrders.slice(0, 6).map((x) => (
                    <tr key={`${x.source}_${x.id}`}>
                      <td>
                        <p className="font-semibold text-[#16132B]">
                          #{x.orderNumber} · {x.customerName}
                        </p>
                        <p className="text-xs text-[#524E6E]">{x.merchantName}</p>
                      </td>
                      <td className="font-mono font-semibold tabular-nums">{naira(x.total)}</td>
                      <td>
                        <AdminStatusBadge
                          status={x.status === "awaiting" ? "warn" : "ok"}
                          label={x.status}
                        />
                      </td>
                      <td className="text-xs text-[#524E6E] tabular-nums">
                        {formatDate(x.createdAt)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>

      <section className="mt-6 rounded-xl border border-[#E5E2F5] bg-white p-5">
        <div className="mb-3 flex items-center justify-between gap-2">
          <h2 className="text-base font-bold text-[#16132B]">Recent Paystack activity</h2>
          <Link to="/admin/plans" className="text-xs font-semibold text-[#6039F5] hover:underline">
            Open full ledger →
          </Link>
        </div>
        {recentLedger.length === 0 ? (
          <AdminEmptyState message="No Paystack transactions or billing invoices recorded yet." />
        ) : (
          <div className="overflow-x-auto">
            <table>
              <thead>
                <tr>
                  <th>Merchant</th>
                  <th>Description</th>
                  <th>Reference</th>
                  <th>Amount</th>
                  <th>Status</th>
                  <th>Date</th>
                </tr>
              </thead>
              <tbody>
                {recentLedger.slice(0, 6).map((tx) => (
                  <tr key={tx.id}>
                    <td className="font-medium text-[#16132B]">{tx.merchantName}</td>
                    <td className="text-sm text-[#524E6E]">{tx.description}</td>
                    <td className="font-mono text-xs text-[#524E6E]">{tx.reference}</td>
                    <td className="font-mono font-semibold tabular-nums">{naira(tx.amount)}</td>
                    <td>
                      <AdminStatusBadge
                        status={
                          tx.status === "paid"
                            ? "ok"
                            : tx.status === "failed" || tx.status === "refunded"
                              ? "bad"
                              : "warn"
                        }
                        label={tx.status}
                      />
                    </td>
                    <td className="text-xs text-[#524E6E] tabular-nums">{formatDate(tx.date)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </AdminShell>
  );
}
