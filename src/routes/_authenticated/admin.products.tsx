import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  AdminCsvButton,
  AdminEmptyState,
  AdminPaginationBar,
  AdminShell,
  AdminStatusBadge,
  ConfirmActionModal,
  LoadState,
} from "@/components/admin-shell";
import { naira } from "@/components/app-shell";
import {
  adminDeleteProduct,
  adminUpdateProduct,
  useAdminProductsPage,
  type AdminProductRow,
} from "@/lib/admin";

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
  const [page, setPage] = useState(1);
  const [q, setQ] = useState("");
  const [visFilter, setVisFilter] = useState("all");
  const [editing, setEditing] = useState<{
    id: string;
    userId: string;
    name: string;
    price: number;
  } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<AdminProductRow | null>(null);

  const productsQuery = useAdminProductsPage({ page, pageSize: 25, q, visible: visFilter });
  const list = productsQuery.data?.products ?? [];
  const pagination = productsQuery.data?.pagination;

  const patch = useMutation({
    mutationFn: ({
      id,
      values,
    }: {
      id: string;
      values: { name?: string; price?: number; visible?: boolean; userId?: string };
    }) => adminUpdateProduct(id, values),
    onSuccess: () => {
      setEditing(null);
      toast.success("Product updated");
      void qc.invalidateQueries({ queryKey: ["admin", "products"] });
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not update product"),
  });

  const remove = useMutation({
    mutationFn: ({ id, userId }: { id: string; userId: string }) => adminDeleteProduct(id, userId),
    onSuccess: () => {
      setDeleteTarget(null);
      toast.success("Product deleted");
      void qc.invalidateQueries({ queryKey: ["admin", "products"] });
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not delete product"),
  });

  return (
    <AdminShell
      title="Products"
      intro="Paginated catalog view across Postgres and Storefront workspaces. Moderate visibility, pricing, or remove policy violations."
      action={<AdminCsvButton resource="products" />}
    >
      <div className="mb-4 flex flex-wrap gap-3">
        <input
          className="field max-w-sm"
          placeholder="Search product, shop or category"
          aria-label="Search products"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setPage(1);
          }}
        />
        <select
          className="field w-44"
          aria-label="Filter by visibility"
          value={visFilter}
          onChange={(e) => {
            setVisFilter(e.target.value);
            setPage(1);
          }}
        >
          <option value="all">All products</option>
          <option value="visible">Shown on shop</option>
          <option value="hidden">Hidden</option>
        </select>
      </div>

      <LoadState loading={productsQuery.isLoading} error={productsQuery.error} />

      <div className="overflow-x-auto rounded-xl border border-[#E5E2F5] bg-white">
        <table>
          <thead>
            <tr>
              <th>Product</th>
              <th>Shop</th>
              <th>Price</th>
              <th>Stock</th>
              <th>Source</th>
              <th>Visibility</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {list.map((p) => (
              <tr key={`${p.source}_${p.userId}_${p.id}`}>
                <td>
                  {editing?.id === p.id ? (
                    <input
                      className="field"
                      aria-label="Product name"
                      value={editing.name}
                      onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                    />
                  ) : (
                    <>
                      <p className="font-semibold text-[#16132B]">{p.name}</p>
                      {p.category && <p className="text-xs text-[#524E6E]">{p.category}</p>}
                    </>
                  )}
                </td>
                <td>
                  <Link
                    to="/admin/merchants/$userId"
                    params={{ userId: p.userId }}
                    className="text-sm text-[#524E6E] hover:text-[#6039F5]"
                  >
                    {p.merchantName}
                  </Link>
                </td>
                <td className="font-mono font-semibold tabular-nums">
                  {editing?.id === p.id ? (
                    <input
                      type="number"
                      min={0}
                      className="field"
                      style={{ width: 120 }}
                      aria-label="Price"
                      value={editing.price}
                      onChange={(e) =>
                        setEditing({
                          ...editing,
                          price: Math.max(0, Number(e.target.value) || 0),
                        })
                      }
                    />
                  ) : (
                    naira(p.price)
                  )}
                </td>
                <td className="font-mono text-xs text-[#524E6E] tabular-nums">
                  {p.stockCount !== null ? p.stockCount : "—"}
                </td>
                <td>
                  <AdminStatusBadge
                    status={p.source === "supabase" ? "neutral" : "ok"}
                    label={p.source === "supabase" ? "Database" : "Catalog"}
                  />
                </td>
                <td>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() =>
                      patch.mutate({
                        id: p.id,
                        values: { visible: !p.visible, userId: p.userId },
                      })
                    }
                  >
                    {p.visible ? "Shown · Hide" : "Hidden · Show"}
                  </button>
                </td>
                <td className="whitespace-nowrap text-right">
                  {editing?.id === p.id ? (
                    <>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm mr-2"
                        disabled={patch.isPending}
                        onClick={() =>
                          patch.mutate({
                            id: p.id,
                            values: {
                              name: editing.name,
                              price: editing.price,
                              userId: editing.userId,
                            },
                          })
                        }
                      >
                        Save
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => setEditing(null)}
                      >
                        Cancel
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm mr-2"
                        onClick={() =>
                          setEditing({ id: p.id, userId: p.userId, name: p.name, price: p.price })
                        }
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm text-[#991B1B]"
                        onClick={() => setDeleteTarget(p)}
                      >
                        Delete
                      </button>
                    </>
                  )}
                </td>
              </tr>
            ))}
            {!productsQuery.isLoading && list.length === 0 && (
              <tr>
                <td colSpan={7}>
                  <AdminEmptyState
                    message="No products match these filters."
                    onReset={() => {
                      setQ("");
                      setVisFilter("all");
                      setPage(1);
                    }}
                  />
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <AdminPaginationBar pagination={pagination} onPageChange={setPage} />

      <ConfirmActionModal
        open={deleteTarget !== null}
        destructive
        pending={remove.isPending}
        title={deleteTarget ? `Delete "${deleteTarget.name}"?` : "Delete product"}
        description="This deletes the product from the merchant's catalog and storefront immediately."
        confirmLabel="Delete product"
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => {
          if (deleteTarget) remove.mutate({ id: deleteTarget.id, userId: deleteTarget.userId });
        }}
      />
    </AdminShell>
  );
}
