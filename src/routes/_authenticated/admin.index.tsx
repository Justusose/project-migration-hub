import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { AdminShell, LoadState, StatCard } from "@/components/admin-shell";
import { naira } from "@/components/app-shell";
import { supabase } from "@/integrations/supabase/client";
import { formatDate, useAdminControls, useAdminProfiles } from "@/lib/admin";
import { countByPlan, monthlyRecurringRevenue } from "@/lib/admin-metrics";
import { PLANS } from "@/lib/plans";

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

function Overview() {
  const profiles = useAdminProfiles();
  const controls = useAdminControls();
  const orders = useQuery({
    queryKey: ["admin", "orders"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("orders")
        .select("*")
        .order("created_at", { ascending: false })
        .limit(1000);
      if (error) throw error;
      return data ?? [];
    },
  });
  const channels = useQuery({
    queryKey: ["admin", "channels"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("social_connections")
        .select("id, user_id, platform, account_id, account_name, status, token_expires_at, created_at, updated_at");
      if (error) throw error;
      return data ?? [];
    },
  });

  const o = orders.data ?? [];
  const c = controls.data ?? [];
  const paid = o.filter((x) => x.status !== "awaiting");
  const gmv = paid.reduce((s, x) => s + x.total, 0);
  const suspended = c.filter((x) => x.status === "suspended").length;
  const byPlan = countByPlan(c);
  const names = new Map((profiles.data ?? []).map((p) => [p.id, p.business_name || p.full_name || "Unnamed"]));

  return (
    <AdminShell title="Platform overview" intro="Everything happening across every seller workspace.">
      <LoadState loading={profiles.isLoading || orders.isLoading} error={profiles.error ?? orders.error} />
      <div className="row mb-6">
        <StatCard label="Merchants" value={(profiles.data ?? []).length} hint={`${suspended} suspended`} />
        <StatCard label="Sales volume (paid orders)" value={naira(gmv)} hint={`${paid.length} paid of ${o.length} orders`} />
        <StatCard label="Monthly plan revenue" value={naira(monthlyRecurringRevenue(c))} hint="Active paid workspaces" />
        <StatCard label="Connected social accounts" value={(channels.data ?? []).filter((x) => x.status === "connected").length} />
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <section className="card p-5">
          <h2 className="mb-3 text-lg font-bold">Workspaces by plan</h2>
          <table>
            <tbody>
              {PLANS.map((p) => (
                <tr key={p.id}>
                  <td>{p.name}</td>
                  <td className="tabular-nums">{byPlan[p.id]}</td>
                  <td className="muted">{p.price ? naira(p.price) + "/mo" : "Free"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <Link to="/admin/plans" className="mt-3 inline-block text-sm font-semibold">Manage plans →</Link>
        </section>
        <section className="card p-5">
          <h2 className="mb-3 text-lg font-bold">Latest orders</h2>
          {o.length === 0 ? (
            <p className="muted text-sm">No orders on the platform yet.</p>
          ) : (
            <table>
              <tbody>
                {o.slice(0, 6).map((x) => (
                  <tr key={x.id}>
                    <td>#{x.order_number} · {x.customer_name}<div className="muted text-xs">{names.get(x.user_id) ?? "—"}</div></td>
                    <td className="tabular-nums">{naira(x.total)}</td>
                    <td><span className="tag">{x.status}</span></td>
                    <td className="muted text-xs">{formatDate(x.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <Link to="/admin/orders" className="mt-3 inline-block text-sm font-semibold">All orders →</Link>
        </section>
      </div>
    </AdminShell>
  );
}
