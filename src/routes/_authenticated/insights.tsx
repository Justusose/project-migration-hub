import { useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { AppShell, Empty, naira } from "@/components/app-shell";
import { isPaidRevenueStatus } from "@/lib/storefront-types";

export const Route = createFileRoute("/_authenticated/insights")({
  head: () => ({
    meta: [
      { title: "Oja insights" },
      { name: "description", content: "See what sells, who buys, and how your sales are growing." },
      { property: "og:title", content: "Oja insights" },
      {
        property: "og:description",
        content: "See what sells, who buys, and how your sales are growing.",
      },
    ],
  }),
  component: Insights,
});

function Insights() {
  const [days, setDays] = useState(7);
  const {
    data: orders = [],
    isLoading,
    error,
  } = useQuery({
    queryKey: ["orders"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("orders")
        .select("*")
        .order("order_number", { ascending: false });
      if (error) throw error;
      return data;
    },
  });
  const from = Date.now() - days * 864e5;
  const inRange = orders.filter((o) => new Date(o.created_at).getTime() >= from);
  const paid = inRange.filter((o) => isPaidRevenueStatus(o.status));
  const revenue = paid.reduce((a, o) => a + o.total, 0);
  const buckets = Array.from({ length: days }, (_, i) => {
    const d = new Date(Date.now() - (days - 1 - i) * 864e5);
    const key = d.toDateString();
    return {
      label: d.toLocaleDateString("en-GB", { day: "numeric", month: "short" }),
      value: paid
        .filter((o) => new Date(o.created_at).toDateString() === key)
        .reduce((a, o) => a + o.total, 0),
    };
  });
  const max = Math.max(1, ...buckets.map((b) => b.value));
  const group = (key: (o: (typeof orders)[number]) => string) =>
    Object.entries(
      paid.reduce<Record<string, number>>((m, o) => {
        m[key(o)] = (m[key(o)] || 0) + o.total;
        return m;
      }, {}),
    )
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5);
  const topItems = group((o) => o.items);
  const topCustomers = group((o) => o.customer_name);
  const channels = group((o) => o.channel);

  return (
    <AppShell
      title="Insights"
      intro="Figures worked out from your real orders. Paid, in-delivery and delivered orders count as sales."
    >
      <label className="muted" htmlFor="range">
        Period{" "}
      </label>
      <select
        id="range"
        className="field"
        style={{ width: 200, marginBottom: 18 }}
        value={days}
        onChange={(e) => setDays(Number(e.target.value))}
      >
        <option value={7}>Last 7 days</option>
        <option value={30}>Last 30 days</option>
        <option value={90}>Last 90 days</option>
      </select>
      {error && <p role="alert">Could not load: {(error as Error).message}</p>}
      {isLoading ? (
        <p className="muted">Loading…</p>
      ) : (
        <>
          <div className="row">
            <div className="card stat">
              <span className="muted">Sales</span>
              <b>{naira(revenue)}</b>
            </div>
            <div className="card stat">
              <span className="muted">Paid orders</span>
              <b>{paid.length}</b>
            </div>
            <div className="card stat">
              <span className="muted">Average order</span>
              <b>{naira(paid.length ? Math.round(revenue / paid.length) : 0)}</b>
            </div>
            <div className="card stat">
              <span className="muted">Unpaid orders</span>
              <b>{inRange.length - paid.length}</b>
            </div>
          </div>
          <section className="card" style={{ marginTop: 18, padding: 20 }}>
            <h2 style={{ fontSize: 18 }}>Sales by day</h2>
            <div
              style={{
                display: "flex",
                alignItems: "flex-end",
                gap: 4,
                height: 180,
                marginTop: 16,
              }}
            >
              {buckets.map((b, i) => (
                <div
                  key={i}
                  title={`${b.label}: ${naira(b.value)}`}
                  style={{
                    flex: 1,
                    background: "#0B7A5A",
                    borderRadius: 4,
                    height: `${(b.value / max) * 100}%`,
                    minHeight: 2,
                  }}
                />
              ))}
            </div>
            <div
              className="muted"
              style={{
                display: "flex",
                justifyContent: "space-between",
                fontSize: 12,
                marginTop: 6,
              }}
            >
              <span>{buckets[0]?.label}</span>
              <span>{buckets[buckets.length - 1]?.label}</span>
            </div>
          </section>
          <div className="row" style={{ marginTop: 18, alignItems: "flex-start" }}>
            {(
              [
                ["Top items", topItems],
                ["Top customers", topCustomers],
                ["Sales by channel", channels],
              ] as const
            ).map(([t, list]) => (
              <section key={t} className="card" style={{ flex: "1 1 260px", padding: 20 }}>
                <h2 style={{ fontSize: 18, marginBottom: 10 }}>{t}</h2>
                {list.length === 0 ? (
                  <Empty>No sales in this period.</Empty>
                ) : (
                  list.map(([k, v]) => (
                    <div
                      key={k}
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        gap: 10,
                        padding: "6px 0",
                      }}
                    >
                      <span>{k}</span>
                      <b>{naira(v)}</b>
                    </div>
                  ))
                )}
              </section>
            ))}
          </div>
        </>
      )}
    </AppShell>
  );
}
