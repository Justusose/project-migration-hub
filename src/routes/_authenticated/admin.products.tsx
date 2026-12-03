import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AdminShell, LoadState } from "@/components/admin-shell";
import { naira } from "@/components/app-shell";
import { supabase } from "@/integrations/supabase/client";
import { logAdminAction, useAdminProfiles } from "@/lib/admin";

export const Route = createFileRoute("/_authenticated/admin/products")({
  head: () => ({
    meta: [
      { title: "Products · selliboo admin" },
      { name: "description", content: "Review and moderate products across all shops." },
      { property: "og:title", content: "Products · selliboo admin" },
      { property: "og:description", content: "Review and moderate products across all shops." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: Products,
});

function Products() {
  const qc = useQueryClient();
  const profiles = useAdminProfiles();
  const products = useQuery({
    queryKey: ["admin", "products"],
    queryFn: async () => {
      const { data, error } = await supabase.from("products").select("*").order("created_at", { ascending: false }).limit(1000);
      if (error) throw error;
      return data ?? [];
    },
  });
  const [q, setQ] = useState("");
  const [editing, setEditing] = useState<{ id: string; name: string; price: number } | null>(null);
  const names = new Map((profiles.data ?? []).map((p) => [p.id, p.business_name || p.full_name || "Unnamed"]));
  const done = (msg: string) => () => { toast.success(msg); void qc.invalidateQueries({ queryKey: ["admin", "products"] }); };
  const fail = (e: unknown) => toast.error(e instanceof Error ? e.message : "Something went wrong");

  const patch = useMutation({
    mutationFn: async ({ id, values, action }: { id: string; values: { name?: string; price?: number; visible?: boolean }; action: string }) => {
      const { error } = await supabase.from("products").update(values).eq("id", id);
      if (error) throw error;
      await logAdminAction(action, "product", id, JSON.stringify(values));
    },
    onSuccess: () => { setEditing(null); done("Product updated")(); },
    onError: fail,
  });
  const remove = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from("products").delete().eq("id", id);
      if (error) throw error;
      await logAdminAction("delete_product", "product", id);
    },
    onSuccess: done("Product deleted"),
    onError: fail,
  });

  const term = q.trim().toLowerCase();
  const list = (products.data ?? []).filter(
    (p) => !term || p.name.toLowerCase().includes(term) || (names.get(p.user_id) ?? "").toLowerCase().includes(term),
  );

  return (
    <AdminShell title="Products" intro="Every product listed on selliboo shops. Hide or remove items that break the rules.">
      <input className="field mb-4 max-w-sm" placeholder="Search product or shop" aria-label="Search products" value={q} onChange={(e) => setQ(e.target.value)} />
      <LoadState loading={products.isLoading} error={products.error} />
      <div className="card overflow-x-auto">
        <table>
          <thead><tr><th>Product</th><th>Shop</th><th>Price</th><th>Visible</th><th /></tr></thead>
          <tbody>
            {list.map((p) => (
              <tr key={p.id}>
                <td>
                  {editing?.id === p.id ? (
                    <input className="field" aria-label="Product name" value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} />
                  ) : <b>{p.name}</b>}
                </td>
                <td className="text-sm">{names.get(p.user_id) ?? "—"}</td>
                <td className="tabular-nums">
                  {editing?.id === p.id ? (
                    <input type="number" min={0} className="field" style={{ width: 120 }} aria-label="Price" value={editing.price} onChange={(e) => setEditing({ ...editing, price: Math.max(0, Number(e.target.value) || 0) })} />
                  ) : naira(p.price)}
                </td>
                <td>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => patch.mutate({ id: p.id, values: { visible: !p.visible }, action: p.visible ? "hide_product" : "show_product" })}>
                    {p.visible ? "Shown · Hide" : "Hidden · Show"}
                  </button>
                </td>
                <td className="whitespace-nowrap">
                  {editing?.id === p.id ? (
                    <>
                      <button type="button" className="btn btn-primary btn-sm mr-2" onClick={() => patch.mutate({ id: p.id, values: { name: editing.name, price: editing.price }, action: "edit_product" })}>Save</button>
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditing(null)}>Cancel</button>
                    </>
                  ) : (
                    <>
                      <button type="button" className="btn btn-ghost btn-sm mr-2" onClick={() => setEditing({ id: p.id, name: p.name, price: p.price })}>Edit</button>
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => { if (window.confirm(`Delete "${p.name}"?`)) remove.mutate(p.id); }}>Delete</button>
                    </>
                  )}
                </td>
              </tr>
            ))}
            {!products.isLoading && list.length === 0 && <tr><td colSpan={5} className="muted">No products found.</td></tr>}
          </tbody>
        </table>
      </div>
    </AdminShell>
  );
}
