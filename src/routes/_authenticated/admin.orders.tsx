import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AdminShell, LoadState } from "@/components/admin-shell";
import { naira } from "@/components/app-shell";
import { supabase } from "@/integrations/supabase/client";
import { formatDate, logAdminAction, useAdminProfiles } from "@/lib/admin";

const STATUSES = ["awaiting", "paid", "delivery", "delivered"] as const;

export const Route = createFileRoute("/_authenticated/admin/orders")({
  head: () => ({
    meta: [
      { title: "Orders · selliboo admin" },
      { name: "description", content: "Every order across all seller workspaces." },
      { property: "og:title", content: "Orders · selliboo admin" },
      { property: "og:description", content: "Every order across all seller workspaces." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: Orders,
});

function Orders() {
  const qc = useQueryClient();
  const profiles = useAdminProfiles();
  const orders = useQuery({
    queryKey: ["admin", "orders"],
    queryFn: async () => {
      const { data, error } = await supabase.from("orders").select("*").order("created_at", { ascending: false }).limit(1000);
      if (error) throw error;
      return data ?? [];
    },
  });
  const [status, setStatus] = useState("all");
  const [merchant, setMerchant] = useState("all");
  const [q, setQ] = useState("");
  const names = new Map((profiles.data ?? []).map((p) => [p.id, p.business_name || p.full_name || "Unnamed"]));

  const update = useMutation({
    mutationFn: async ({ id, next }: { id: string; next: string }) => {
      const { error } = await supabase.from("orders").update({ status: next }).eq("id", id);
      if (error) throw error;
      await logAdminAction("change_order_status", "order", id, `status=${next}`);
    },
    onSuccess: () => { toast.success("Order updated"); void qc.invalidateQueries({ queryKey: ["admin"] }); },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not update"),
  });
  const remove = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from("orders").delete().eq("id", id);
      if (error) throw error;
      await logAdminAction("delete_order", "order", id);
    },
    onSuccess: () => { toast.success("Order deleted"); void qc.invalidateQueries({ queryKey: ["admin"] }); },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not delete"),
  });

  const term = q.trim().toLowerCase();
  const list = (orders.data ?? []).filter(
    (o) =>
      (status === "all" || o.status === status) &&
      (merchant === "all" || o.user_id === merchant) &&
      (!term || o.customer_name.toLowerCase().includes(term) || o.items.toLowerCase().includes(term) || String(o.order_number).includes(term)),
  );

  return (
    <AdminShell title="Orders" intro="All orders on the platform. Fix statuses or remove bad records.">
      <div className="mb-4 flex flex-wrap gap-3">
        <input className="field max-w-xs" placeholder="Search customer, item or #" aria-label="Search orders" value={q} onChange={(e) => setQ(e.target.value)} />
        <select className="field w-44" aria-label="Filter by status" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="all">All statuses</option>
          {STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
        <select className="field w-56" aria-label="Filter by merchant" value={merchant} onChange={(e) => setMerchant(e.target.value)}>
          <option value="all">All merchants</option>
          {(profiles.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.business_name || p.full_name || "Unnamed"}</option>)}
        </select>
      </div>
      <LoadState loading={orders.isLoading} error={orders.error} />
      <div className="card overflow-x-auto">
        <table>
          <thead><tr><th>Order</th><th>Merchant</th><th>Items</th><th>Total</th><th>Channel</th><th>Status</th><th>Date</th><th /></tr></thead>
          <tbody>
            {list.map((o) => (
              <tr key={o.id}>
                <td><b>#{o.order_number}</b><div className="muted text-xs">{o.customer_name}</div></td>
                <td className="text-sm">{names.get(o.user_id) ?? "—"}</td>
                <td className="max-w-[220px] truncate text-sm">{o.items}</td>
                <td className="tabular-nums">{naira(o.total)}</td>
                <td className="text-sm">{o.channel}</td>
                <td>
                  <select className="field" style={{ minHeight: 36, width: 130 }} aria-label={`Status of order ${o.order_number}`} value={o.status} onChange={(e) => update.mutate({ id: o.id, next: e.target.value })}>
                    {STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
                  </select>
                </td>
                <td className="muted text-xs">{formatDate(o.created_at)}</td>
                <td><button type="button" className="btn btn-ghost btn-sm" onClick={() => { if (window.confirm(`Delete order #${o.order_number}?`)) remove.mutate(o.id); }}>Delete</button></td>
              </tr>
            ))}
            {!orders.isLoading && list.length === 0 && <tr><td colSpan={8} className="muted">No orders match.</td></tr>}
          </tbody>
        </table>
      </div>
    </AdminShell>
  );
}
