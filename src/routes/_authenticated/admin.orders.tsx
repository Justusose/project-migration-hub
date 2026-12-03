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
  adminDeleteOrder,
  adminUpdateOrderStatus,
  formatDate,
  useAdminOrdersPage,
  type AdminOrderRow,
} from "@/lib/admin";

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
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState("all");
  const [q, setQ] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<AdminOrderRow | null>(null);

  const ordersQuery = useAdminOrdersPage({ page, pageSize: 25, q, status });
  const list = ordersQuery.data?.orders ?? [];
  const pagination = ordersQuery.data?.pagination;

  const update = useMutation({
    mutationFn: ({ id, next, userId }: { id: string; next: string; userId: string }) =>
      adminUpdateOrderStatus(id, next, userId),
    onSuccess: () => {
      toast.success("Order updated");
      void qc.invalidateQueries({ queryKey: ["admin"] });
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not update order"),
  });

  const remove = useMutation({
    mutationFn: ({ id, userId }: { id: string; userId: string }) => adminDeleteOrder(id, userId),
    onSuccess: () => {
      toast.success("Order deleted");
      setDeleteTarget(null);
      void qc.invalidateQueries({ queryKey: ["admin"] });
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not delete order"),
  });

  return (
    <AdminShell
      title="Orders"
      intro="Unified paginated view of Postgres orders and Storefront pipeline orders across all merchants."
      action={<AdminCsvButton resource="orders" />}
    >
      <div className="mb-4 flex flex-wrap gap-3">
        <input
          className="field max-w-sm"
          placeholder="Search customer, merchant, item or #"
          aria-label="Search orders"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setPage(1);
          }}
        />
        <select
          className="field w-44"
          aria-label="Filter by status"
          value={status}
          onChange={(e) => {
            setStatus(e.target.value);
            setPage(1);
          }}
        >
          <option value="all">All statuses</option>
          {STATUSES.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
      </div>

      <LoadState loading={ordersQuery.isLoading} error={ordersQuery.error} />

      <div className="overflow-x-auto rounded-xl border border-[#E5E2F5] bg-white">
        <table>
          <thead>
            <tr>
              <th>Order</th>
              <th>Merchant</th>
              <th>Items</th>
              <th>Total</th>
              <th>Channel</th>
              <th>Source</th>
              <th>Status</th>
              <th>Date</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {list.map((o) => (
              <tr key={`${o.source}_${o.id}`}>
                <td>
                  <p className="font-mono font-bold text-[#16132B]">#{o.orderNumber}</p>
                  <p className="text-xs text-[#524E6E]">{o.customerName}</p>
                </td>
                <td>
                  <Link
                    to="/admin/merchants/$userId"
                    params={{ userId: o.userId }}
                    className="text-sm font-medium text-[#16132B] hover:text-[#6039F5]"
                  >
                    {o.merchantName}
                  </Link>
                </td>
                <td className="max-w-[220px] truncate text-sm text-[#524E6E]">{o.items}</td>
                <td className="font-mono font-semibold tabular-nums">{naira(o.total)}</td>
                <td className="text-sm text-[#524E6E]">{o.channel}</td>
                <td>
                  <AdminStatusBadge
                    status={o.source === "supabase" ? "neutral" : "ok"}
                    label={o.source === "supabase" ? "Database" : "Pipeline"}
                  />
                </td>
                <td>
                  <select
                    className="field"
                    style={{ minHeight: 36, width: 130 }}
                    aria-label={`Status of order ${o.orderNumber}`}
                    value={
                      STATUSES.includes(o.status as (typeof STATUSES)[number])
                        ? o.status
                        : "awaiting"
                    }
                    onChange={(e) =>
                      update.mutate({ id: o.id, next: e.target.value, userId: o.userId })
                    }
                  >
                    {STATUSES.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                </td>
                <td className="text-xs text-[#524E6E] tabular-nums whitespace-nowrap">
                  {formatDate(o.createdAt)}
                </td>
                <td className="text-right">
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm text-[#991B1B]"
                    onClick={() => setDeleteTarget(o)}
                  >
                    Delete
                  </button>
                </td>
              </tr>
            ))}
            {!ordersQuery.isLoading && list.length === 0 && (
              <tr>
                <td colSpan={9}>
                  <AdminEmptyState
                    message="No orders match these filters."
                    onReset={() => {
                      setQ("");
                      setStatus("all");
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
        title={deleteTarget ? `Delete order #${deleteTarget.orderNumber}?` : "Delete order"}
        description="This permanently removes the order record from the merchant's database and order pipeline, and logs the action to the audit trail."
        confirmLabel="Delete order"
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => {
          if (deleteTarget) remove.mutate({ id: deleteTarget.id, userId: deleteTarget.userId });
        }}
      />
    </AdminShell>
  );
}
