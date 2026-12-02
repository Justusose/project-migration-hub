import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AdminShell, LoadState } from "@/components/admin-shell";
import { naira } from "@/components/app-shell";
import { supabase } from "@/integrations/supabase/client";
import { formatDate, logAdminAction, useAdminControls, useAdminProfiles, useAdminUsers } from "@/lib/admin";
import { adDaysAllowance, planById } from "@/lib/admin-metrics";
import { PLANS } from "@/lib/plans";

export const Route = createFileRoute("/_authenticated/admin/merchants")({
  head: () => ({
    meta: [
      { title: "Merchants · selliboo admin" },
      { name: "description", content: "View, edit and suspend seller workspaces." },
      { property: "og:title", content: "Merchants · selliboo admin" },
      { property: "og:description", content: "View, edit and suspend seller workspaces." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: Merchants,
});

interface Draft {
  id: string;
  full_name: string;
  business_name: string;
  business_type: string;
  phone: string;
  plan: string;
  status: string;
  bonus_ad_days: number;
  admin_notes: string;
}

function Merchants() {
  const qc = useQueryClient();
  const profiles = useAdminProfiles();
  const controls = useAdminControls();
  const users = useAdminUsers();
  const orders = useQuery({
    queryKey: ["admin", "orderTotals"],
    queryFn: async () => {
      const { data, error } = await supabase.from("orders").select("user_id,total,status").limit(5000);
      if (error) throw error;
      return data ?? [];
    },
  });
  const [q, setQ] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [draft, setDraft] = useState<Draft | null>(null);

  const rows = useMemo(() => {
    const cMap = new Map((controls.data ?? []).map((c) => [c.user_id, c]));
    const eMap = new Map((users.data ?? []).map((u) => [u.id, u]));
    const stats = new Map<string, { count: number; sales: number }>();
    for (const o of orders.data ?? []) {
      const s = stats.get(o.user_id) ?? { count: 0, sales: 0 };
      s.count += 1;
      if (o.status !== "awaiting") s.sales += o.total;
      stats.set(o.user_id, s);
    }
    return (profiles.data ?? []).map((p) => {
      const c = cMap.get(p.id) ?? { plan: "free", status: "active", bonus_ad_days: 0, admin_notes: "" };
      return { p, c, user: eMap.get(p.id), stats: stats.get(p.id) ?? { count: 0, sales: 0 } };
    });
  }, [profiles.data, controls.data, users.data, orders.data]);

  const term = q.trim().toLowerCase();
  const filtered = rows.filter(
    (r) =>
      (statusFilter === "all" || r.c.status === statusFilter) &&
      (!term ||
        [r.p.business_name, r.p.full_name, r.p.phone, r.user?.email ?? ""].some((v) => v.toLowerCase().includes(term))),
  );

  const save = useMutation({
    mutationFn: async (d: Draft) => {
      const { error: e1 } = await supabase
        .from("profiles")
        .update({ full_name: d.full_name, business_name: d.business_name, business_type: d.business_type, phone: d.phone })
        .eq("id", d.id);
      if (e1) throw e1;
      const { error: e2 } = await supabase.from("workspace_controls").upsert({
        user_id: d.id,
        plan: d.plan,
        status: d.status,
        bonus_ad_days: d.bonus_ad_days,
        admin_notes: d.admin_notes,
      });
      if (e2) throw e2;
      await logAdminAction("update_merchant", "workspace", d.id, `plan=${d.plan}, status=${d.status}, bonus=${d.bonus_ad_days}`);
    },
    onSuccess: () => {
      toast.success("Merchant saved");
      setDraft(null);
      void qc.invalidateQueries({ queryKey: ["admin"] });
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not save"),
  });

  const toggleSuspend = useMutation({
    mutationFn: async ({ id, next }: { id: string; next: string }) => {
      const { error } = await supabase.from("workspace_controls").upsert({ user_id: id, status: next });
      if (error) throw error;
      await logAdminAction(next === "suspended" ? "suspend_merchant" : "reactivate_merchant", "workspace", id);
    },
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["admin"] }),
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not update"),
  });

  return (
    <AdminShell title="Merchants" intro="Every seller workspace on selliboo. Edit details, change plans or suspend accounts.">
      <div className="mb-4 flex flex-wrap gap-3">
        <input className="field max-w-sm" placeholder="Search name, email or phone" aria-label="Search merchants" value={q} onChange={(e) => setQ(e.target.value)} />
        <select className="field w-44" aria-label="Filter by status" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
          <option value="all">All statuses</option>
          <option value="active">Active</option>
          <option value="suspended">Suspended</option>
        </select>
      </div>
      <LoadState loading={profiles.isLoading} error={profiles.error ?? users.error} />
      <div className="card overflow-x-auto">
        <table>
          <thead>
            <tr><th>Business</th><th>Email</th><th>Plan</th><th>Orders</th><th>Sales</th><th>Status</th><th>Joined</th><th /></tr>
          </thead>
          <tbody>
            {filtered.map(({ p, c, user, stats }) => (
              <tr key={p.id}>
                <td><b>{p.business_name || "Unnamed"}</b><div className="muted text-xs">{p.full_name} {p.phone && "· " + p.phone}</div></td>
                <td className="text-sm">{user?.email ?? "—"}</td>
                <td>{planById(c.plan).name}<div className="muted text-xs">{adDaysAllowance(c)} ad days</div></td>
                <td className="tabular-nums">{stats.count}</td>
                <td className="tabular-nums">{naira(stats.sales)}</td>
                <td><span className={c.status === "active" ? "tag tag-ok" : "tag tag-bad"}>{c.status}</span></td>
                <td className="muted text-xs">{formatDate(p.created_at)}</td>
                <td className="whitespace-nowrap">
                  <button type="button" className="btn btn-ghost btn-sm mr-2" onClick={() => setDraft({ id: p.id, full_name: p.full_name, business_name: p.business_name, business_type: p.business_type, phone: p.phone, plan: c.plan, status: c.status, bonus_ad_days: c.bonus_ad_days, admin_notes: c.admin_notes })}>Edit</button>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => {
                    const next = c.status === "active" ? "suspended" : "active";
                    if (next === "suspended" && !window.confirm(`Suspend ${p.business_name || "this merchant"}?`)) return;
                    toggleSuspend.mutate({ id: p.id, next });
                  }}>{c.status === "active" ? "Suspend" : "Reactivate"}</button>
                </td>
              </tr>
            ))}
            {!profiles.isLoading && filtered.length === 0 && (
              <tr><td colSpan={8} className="muted">No merchants match.</td></tr>
            )}
          </tbody>
        </table>
      </div>

      {draft && (
        <div className="fixed inset-0 z-50 flex justify-end bg-black/40" onClick={() => setDraft(null)}>
          <form
            role="dialog"
            aria-label="Edit merchant"
            className="h-full w-full max-w-md overflow-y-auto bg-white p-6"
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => { e.preventDefault(); save.mutate(draft); }}
          >
            <h2 className="mb-4 text-xl font-bold">Edit merchant</h2>
            {([
              ["business_name", "Business name"],
              ["full_name", "Owner name"],
              ["business_type", "Business type"],
              ["phone", "Phone"],
            ] as const).map(([k, label]) => (
              <label key={k} className="mb-3 block text-sm font-semibold">
                {label}
                <input className="field mt-1" value={draft[k]} onChange={(e) => setDraft({ ...draft, [k]: e.target.value })} />
              </label>
            ))}
            <label className="mb-3 block text-sm font-semibold">
              Plan
              <select className="field mt-1" value={draft.plan} onChange={(e) => setDraft({ ...draft, plan: e.target.value })}>
                {PLANS.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.price ? naira(p.price) : "Free"})</option>)}
              </select>
            </label>
            <label className="mb-3 block text-sm font-semibold">
              Account status
              <select className="field mt-1" value={draft.status} onChange={(e) => setDraft({ ...draft, status: e.target.value })}>
                <option value="active">Active</option>
                <option value="suspended">Suspended</option>
              </select>
            </label>
            <label className="mb-3 block text-sm font-semibold">
              Bonus ad days
              <input type="number" min={0} className="field mt-1" value={draft.bonus_ad_days} onChange={(e) => setDraft({ ...draft, bonus_ad_days: Math.max(0, Number(e.target.value) || 0) })} />
            </label>
            <label className="mb-4 block text-sm font-semibold">
              Admin notes (private)
              <textarea className="field mt-1" value={draft.admin_notes} onChange={(e) => setDraft({ ...draft, admin_notes: e.target.value })} />
            </label>
            <div className="flex gap-2">
              <button type="submit" className="btn btn-primary" disabled={save.isPending}>{save.isPending ? "Saving…" : "Save changes"}</button>
              <button type="button" className="btn btn-ghost" onClick={() => setDraft(null)}>Cancel</button>
            </div>
          </form>
        </div>
      )}
    </AdminShell>
  );
}
