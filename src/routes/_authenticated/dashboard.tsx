import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { AppShell, Empty, naira, useProfile } from "@/components/app-shell";
import { isPaidRevenueStatus } from "@/lib/storefront-types";

export const Route = createFileRoute("/_authenticated/dashboard")({
  head: () => ({
    meta: [
      { title: "Dashboard · selliboo" },
      { name: "description", content: "Your sales, orders, chats and customers at a glance." },
      { property: "og:title", content: "Dashboard · selliboo" },
      {
        property: "og:description",
        content: "Your sales, orders, chats and customers at a glance.",
      },
    ],
  }),
  component: Dashboard,
});

async function all() {
  const [o, c, v, p] = await Promise.all([
    supabase.from("orders").select("*").order("created_at", { ascending: false }),
    supabase.from("customers").select("id"),
    supabase.from("conversations").select("*").order("updated_at", { ascending: false }),
    supabase.from("products").select("id"),
  ]);
  for (const r of [o, c, v, p]) if (r.error) throw r.error;
  return { orders: o.data!, customers: c.data!.length, convs: v.data!, products: p.data!.length };
}

function Dashboard() {
  const { data: profile } = useProfile();
  const { data, isLoading, error } = useQuery({ queryKey: ["dashboard"], queryFn: all });
  const weekAgo = Date.now() - 7 * 864e5;
  const orders = data?.orders ?? [];
  const paid = orders.filter((o) => isPaidRevenueStatus(o.status));
  const week = paid
    .filter((o) => new Date(o.created_at).getTime() >= weekAgo)
    .reduce((a, o) => a + o.total, 0);
  const owed = orders.filter((o) => o.status === "awaiting");
  const needs = (data?.convs ?? []).filter((c) => c.mode === "you");
  const name = profile?.full_name?.split(" ")[0];

  return (
    <AppShell
      title={name ? `Welcome, ${name}` : "Dashboard"}
      intro="Your business today, from your real orders, chats and customers."
    >
      {error && (
        <p role="alert" style={{ color: "#B42318" }}>
          Could not load: {String((error as Error).message)}
        </p>
      )}
      {isLoading ? (
        <p className="muted">Loading…</p>
      ) : (
        <>
          <div className="row">
            <div className="card stat">
              <span className="muted">Sales in the last 7 days</span>
              <b>{naira(week)}</b>
            </div>
            <div className="card stat">
              <span className="muted">Awaiting payment</span>
              <b>{naira(owed.reduce((a, o) => a + o.total, 0))}</b>
              <span className="muted">{owed.length} orders</span>
            </div>
            <div className="card stat">
              <span className="muted">Customers</span>
              <b>{data?.customers ?? 0}</b>
            </div>
            <div className="card stat">
              <span className="muted">Chats needing you</span>
              <b>{needs.length}</b>
            </div>
          </div>
          {data && data.products === 0 && (
            <div
              className="card"
              style={{
                marginTop: 18,
                padding: 20,
                display: "flex",
                flexWrap: "wrap",
                gap: 12,
                justifyContent: "space-between",
                alignItems: "center",
              }}
            >
              <p>You have no products yet. Add your first one so customers can order it.</p>
              <Link className="btn btn-primary btn-sm" to="/website">
                Add a product
              </Link>
            </div>
          )}
          <div className="row" style={{ marginTop: 18, alignItems: "flex-start" }}>
            <section className="card" style={{ flex: "2 1 420px", overflow: "hidden" }}>
              <div
                style={{ padding: "16px 18px", display: "flex", justifyContent: "space-between" }}
              >
                <h2 style={{ fontSize: 18 }}>Recent orders</h2>
                <Link to="/orders">All orders</Link>
              </div>
              {orders.length === 0 ? (
                <Empty>No orders yet.</Empty>
              ) : (
                <table>
                  <thead>
                    <tr>
                      <th>Order</th>
                      <th>Customer</th>
                      <th>Total</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {orders.slice(0, 6).map((o) => (
                      <tr key={o.id}>
                        <td>#{o.order_number}</td>
                        <td>{o.customer_name}</td>
                        <td>{naira(o.total)}</td>
                        <td>
                          <span
                            className={
                              o.status === "awaiting" || o.status === "quoted"
                                ? "tag tag-warn"
                                : "tag"
                            }
                          >
                            {o.status === "awaiting"
                              ? "Awaiting payment"
                              : o.status === "quoted"
                                ? "Quoted"
                                : o.status === "paid"
                                  ? "Paid"
                                  : o.status === "delivery"
                                    ? "In delivery"
                                    : o.status === "cancelled"
                                      ? "Cancelled"
                                      : o.status === "refunded"
                                        ? "Refunded"
                                        : "Delivered"}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>
            <section className="card" style={{ flex: "1 1 280px", overflow: "hidden" }}>
              <div
                style={{ padding: "16px 18px", display: "flex", justifyContent: "space-between" }}
              >
                <h2 style={{ fontSize: 18 }}>Needs you</h2>
                <Link to="/inbox">Inbox</Link>
              </div>
              {needs.length === 0 ? (
                <Empty>Nothing needs you right now.</Empty>
              ) : (
                needs.slice(0, 6).map((c) => (
                  <Link key={c.id} to="/inbox" className="convo" style={{ color: "#16132B" }}>
                    <b>{c.customer_name}</b> <span className="tag">{c.channel}</span>
                  </Link>
                ))
              )}
            </section>
          </div>
        </>
      )}
    </AppShell>
  );
}
