import { createFileRoute } from "@tanstack/react-router";
import { AdminShell, LoadState, StatCard } from "@/components/admin-shell";
import { naira } from "@/components/app-shell";
import { useAdminControls, useAdminProfiles } from "@/lib/admin";
import { adDaysAllowance, countByPlan, monthlyRecurringRevenue, planById } from "@/lib/admin-metrics";
import { PLANS } from "@/lib/plans";

export const Route = createFileRoute("/_authenticated/admin/plans")({
  head: () => ({
    meta: [
      { title: "Plans and ad days · selliboo admin" },
      { name: "description", content: "Subscription mix, plan revenue and social ad-day allowances." },
      { property: "og:title", content: "Plans and ad days · selliboo admin" },
      { property: "og:description", content: "Subscription mix, plan revenue and social ad-day allowances." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: Plans,
});

function Plans() {
  const controls = useAdminControls();
  const profiles = useAdminProfiles();
  const c = controls.data ?? [];
  const byPlan = countByPlan(c);
  const names = new Map((profiles.data ?? []).map((p) => [p.id, p.business_name || p.full_name || "Unnamed"]));
  const paid = c.filter((x) => x.plan !== "free");

  return (
    <AdminShell title="Plans & ad days" intro="Change a merchant's plan or grant bonus ad days from the Merchants page.">
      <LoadState loading={controls.isLoading} error={controls.error} />
      <div className="row mb-6">
        <StatCard label="Monthly plan revenue" value={naira(monthlyRecurringRevenue(c))} hint="Active workspaces only" />
        <StatCard label="Paid workspaces" value={paid.length} />
        <StatCard label="Ad days owed this month" value={c.filter((x) => x.status === "active").reduce((s, x) => s + adDaysAllowance(x), 0)} />
      </div>
      <div className="mb-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {PLANS.map((p) => (
          <div key={p.id} className="card p-5">
            <p className="muted text-sm font-semibold">{p.name}</p>
            <p className="mt-1 text-2xl font-bold">{p.price ? naira(p.price) : "Free"}<span className="muted text-sm font-medium">{p.price ? "/mo" : ""}</span></p>
            <p className="muted mt-1 text-sm">{p.adDays} social ad days</p>
            <p className="mt-3 text-sm"><b className="tabular-nums">{byPlan[p.id]}</b> workspaces</p>
          </div>
        ))}
      </div>
      <div className="card overflow-x-auto">
        <table>
          <thead><tr><th>Merchant</th><th>Plan</th><th>Plan ad days</th><th>Bonus</th><th>Total ad days</th><th>Status</th></tr></thead>
          <tbody>
            {paid.map((x) => (
              <tr key={x.user_id}>
                <td>{names.get(x.user_id) ?? "—"}</td>
                <td>{planById(x.plan).name}</td>
                <td className="tabular-nums">{planById(x.plan).adDays}</td>
                <td className="tabular-nums">{x.bonus_ad_days}</td>
                <td className="tabular-nums"><b>{adDaysAllowance(x)}</b></td>
                <td><span className={x.status === "active" ? "tag tag-ok" : "tag tag-bad"}>{x.status}</span></td>
              </tr>
            ))}
            {!controls.isLoading && paid.length === 0 && <tr><td colSpan={6} className="muted">No paid workspaces yet.</td></tr>}
          </tbody>
        </table>
      </div>
    </AdminShell>
  );
}
