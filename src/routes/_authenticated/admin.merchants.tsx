import { AdminCreateMerchantButton } from "@/components/admin-create-merchant";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight } from "lucide-react";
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
  adminBulkMerchants,
  adminUpdateMerchant,
  formatDate,
  useAdminMerchantsPage,
  useAdminSession,
  usePlatformPlans,
  type AdminMerchantRow,
} from "@/lib/admin";
import { planById } from "@/lib/admin-metrics";
import { UNIFIED_PLAN_SPECS, type UnifiedPlanId } from "@/lib/plans";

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
  email: string;
  full_name: string;
  business_name: string;
  business_type: string;
  phone: string;
  plan: UnifiedPlanId;
  status: "active" | "suspended";
  bonus_ad_days: number;
  admin_notes: string;
  storefrontSlug: string | null;
  storefrontPublished: boolean;
  messageCredits: number;
  monthlyIncludedCredits: number;
  invoicesCount: number;
}

type ConfirmState =
  | { kind: "suspend_one"; merchant: AdminMerchantRow }
  | {
      kind: "bulk";
      action: "suspend" | "reactivate" | "set_plan";
      plan?: UnifiedPlanId;
      count: number;
    };

function Merchants() {
  const qc = useQueryClient();
  const { data: session } = useAdminSession();
  const isSuperAdmin = session?.role === "admin";
  const { data: plansData } = usePlatformPlans();
  const plansList = plansData?.plans?.length ? plansData.plans : UNIFIED_PLAN_SPECS;

  const [page, setPage] = useState(1);
  const [q, setQ] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [planFilter, setPlanFilter] = useState("all");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [bulkPlan, setBulkPlan] = useState<UnifiedPlanId>("starter");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [confirmState, setConfirmState] = useState<ConfirmState | null>(null);

  const merchantsQuery = useAdminMerchantsPage({
    page,
    pageSize: 25,
    q,
    plan: planFilter,
    status: statusFilter,
  });

  const rows = useMemo(() => merchantsQuery.data?.merchants ?? [], [merchantsQuery.data]);
  const pagination = merchantsQuery.data?.pagination;

  const pageIds = useMemo(() => rows.map((m) => m.userId), [rows]);
  const allPageSelected = pageIds.length > 0 && pageIds.every((id) => selectedIds.includes(id));

  function toggleOne(id: string) {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  function toggleAllPage() {
    if (allPageSelected) {
      setSelectedIds((prev) => prev.filter((id) => !pageIds.includes(id)));
    } else {
      setSelectedIds((prev) => Array.from(new Set([...prev, ...pageIds])));
    }
  }

  const save = useMutation({
    mutationFn: async (d: Draft) => {
      await adminUpdateMerchant(d.id, {
        full_name: d.full_name,
        business_name: d.business_name,
        business_type: d.business_type,
        phone: d.phone,
        plan: d.plan,
        status: d.status,
        bonus_ad_days: d.bonus_ad_days,
        admin_notes: d.admin_notes,
      });
    },
    onSuccess: () => {
      toast.success("Merchant saved");
      setDraft(null);
      void qc.invalidateQueries({ queryKey: ["admin"] });
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not save merchant"),
  });

  const toggleSuspend = useMutation({
    mutationFn: async ({ id, next }: { id: string; next: "active" | "suspended" }) => {
      await adminUpdateMerchant(id, { status: next });
    },
    onSuccess: (_, vars) => {
      toast.success(vars.next === "suspended" ? "Workspace suspended" : "Workspace reactivated");
      setConfirmState(null);
      void qc.invalidateQueries({ queryKey: ["admin"] });
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not update workspace"),
  });

  const runBulk = useMutation({
    mutationFn: async (payload: {
      userIds: string[];
      action: "suspend" | "reactivate" | "set_plan";
      plan?: UnifiedPlanId;
    }) => adminBulkMerchants(payload),
    onSuccess: (res) => {
      toast.success(
        `Updated ${res.updatedCount} merchant${res.updatedCount === 1 ? "" : "s"}${
          res.skippedSelf ? " (skipped your own Super Admin account)" : ""
        }`,
      );
      setSelectedIds([]);
      setConfirmState(null);
      void qc.invalidateQueries({ queryKey: ["admin"] });
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Bulk update failed"),
  });

  function openDrawer(m: AdminMerchantRow) {
    setDraft({
      id: m.userId,
      email: m.email,
      full_name: m.fullName,
      business_name: m.businessName,
      business_type: m.businessType,
      phone: m.phone,
      plan: m.plan,
      status: m.status,
      bonus_ad_days: m.bonusAdDays,
      admin_notes: m.adminNotes,
      storefrontSlug: m.storefrontSlug,
      storefrontPublished: m.storefrontPublished,
      messageCredits: m.messageCredits,
      monthlyIncludedCredits: m.monthlyIncludedCredits,
      invoicesCount: m.invoicesCount,
    });
  }

  return (
    <AdminShell
      title="Merchants"
      intro="Every seller workspace on selliboo. Open any Merchant Command Center for deep editing, credit grants, impersonation, or workspace governance."
      action={
        <div className="flex gap-2">
          {isSuperAdmin && <AdminCreateMerchantButton />}
          <AdminCsvButton resource="merchants" />
        </div>
      }
    >
      {!isSuperAdmin && (
        <div className="mb-4 rounded-xl border border-[#E5E2F5] bg-white px-4 py-3 text-xs text-[#524E6E]">
          Signed in as <strong className="text-[#16132B]">Moderator</strong> · Merchant view is
          read-only. Plan updates, credit grants, impersonation, and account suspensions require a
          Super Admin.
        </div>
      )}

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <input
          className="field max-w-sm"
          placeholder="Search business, owner, email, phone or slug"
          aria-label="Search merchants"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setPage(1);
          }}
        />
        <select
          className="field w-40"
          aria-label="Filter by status"
          value={statusFilter}
          onChange={(e) => {
            setStatusFilter(e.target.value);
            setPage(1);
          }}
        >
          <option value="all">All statuses</option>
          <option value="active">Active</option>
          <option value="suspended">Suspended</option>
        </select>
        <select
          className="field w-40"
          aria-label="Filter by plan"
          value={planFilter}
          onChange={(e) => {
            setPlanFilter(e.target.value);
            setPage(1);
          }}
        >
          <option value="all">All plans</option>
          {plansList.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </div>

      {isSuperAdmin && selectedIds.length > 0 && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#C6C0DE] bg-white px-4 py-3">
          <p className="text-sm font-semibold text-[#16132B] tabular-nums">
            {selectedIds.length} workspace{selectedIds.length === 1 ? "" : "s"} selected
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Bulk plan select"
              className="field"
              style={{ minHeight: 36, width: 140 }}
              value={bulkPlan}
              onChange={(e) => setBulkPlan(e.target.value as UnifiedPlanId)}
            >
              {plansList.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() =>
                setConfirmState({
                  kind: "bulk",
                  action: "set_plan",
                  plan: bulkPlan,
                  count: selectedIds.length,
                })
              }
            >
              Apply plan
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() =>
                setConfirmState({ kind: "bulk", action: "reactivate", count: selectedIds.length })
              }
            >
              Reactivate
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm text-[#991B1B]"
              onClick={() =>
                setConfirmState({ kind: "bulk", action: "suspend", count: selectedIds.length })
              }
            >
              Suspend selected
            </button>
            <button
              type="button"
              className="px-2 text-xs font-semibold text-[#524E6E] hover:underline"
              onClick={() => setSelectedIds([])}
            >
              Clear
            </button>
          </div>
        </div>
      )}

      <LoadState loading={merchantsQuery.isLoading} error={merchantsQuery.error} />

      <div className="overflow-x-auto rounded-xl border border-[#E5E2F5] bg-white">
        <table>
          <thead>
            <tr>
              {isSuperAdmin && (
                <th className="w-10">
                  <input
                    type="checkbox"
                    aria-label="Select all merchants on this page"
                    checked={allPageSelected}
                    onChange={toggleAllPage}
                    className="h-4 w-4 accent-[#6039F5]"
                  />
                </th>
              )}
              <th>Business</th>
              <th>Email</th>
              <th>Plan & allowance</th>
              <th>Orders & sales</th>
              <th>Status</th>
              <th>Joined</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map((m) => (
              <tr key={m.userId}>
                {isSuperAdmin && (
                  <td>
                    <input
                      type="checkbox"
                      aria-label={`Select ${m.businessName || m.email || m.userId}`}
                      checked={selectedIds.includes(m.userId)}
                      onChange={() => toggleOne(m.userId)}
                      className="h-4 w-4 accent-[#6039F5]"
                    />
                  </td>
                )}
                <td>
                  <Link
                    to="/admin/merchants/$userId"
                    params={{ userId: m.userId }}
                    className="font-semibold text-[#16132B] hover:text-[#6039F5]"
                  >
                    {m.businessName || "Unnamed"}
                  </Link>
                  <p className="text-xs text-[#524E6E]">
                    {[m.fullName, m.phone].filter(Boolean).join(" · ") || "—"}
                  </p>
                  {m.storefrontSlug && (
                    <p className="mt-0.5 text-xs text-[#4C26DC]">
                      /shop/{m.storefrontSlug} · {m.storefrontPublished ? "Live" : "Draft"}
                    </p>
                  )}
                </td>
                <td className="text-sm text-[#16132B]">{m.email || "—"}</td>
                <td>
                  <p className="font-medium text-[#16132B]">
                    {plansList.find((p) => p.id === m.plan)?.name ?? planById(m.plan).name}
                  </p>
                  <p className="text-xs text-[#524E6E] tabular-nums">
                    {m.adDaysTotal} ad days · {m.messageCredits.toLocaleString("en-US")} credits
                  </p>
                </td>
                <td className="tabular-nums">
                  <p className="font-mono font-semibold text-[#16132B]">{naira(m.paidSales)}</p>
                  <p className="text-xs text-[#524E6E]">{m.orderCount} orders</p>
                </td>
                <td>
                  <AdminStatusBadge
                    status={m.status === "active" ? "ok" : "bad"}
                    label={m.status}
                  />
                </td>
                <td className="text-xs text-[#524E6E] tabular-nums whitespace-nowrap">
                  {formatDate(m.createdAt)}
                </td>
                <td className="whitespace-nowrap text-right">
                  <Link
                    to="/admin/merchants/$userId"
                    params={{ userId: m.userId }}
                    className="btn btn-primary btn-sm mr-2 gap-1"
                  >
                    <span>Command center</span>
                    <ArrowUpRight size={13} aria-hidden="true" />
                  </Link>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm mr-2"
                    onClick={() => openDrawer(m)}
                  >
                    {isSuperAdmin ? "Quick edit" : "Details"}
                  </button>
                  {isSuperAdmin && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => {
                        if (m.status === "active") {
                          setConfirmState({ kind: "suspend_one", merchant: m });
                        } else {
                          toggleSuspend.mutate({ id: m.userId, next: "active" });
                        }
                      }}
                    >
                      {m.status === "active" ? "Suspend" : "Reactivate"}
                    </button>
                  )}
                </td>
              </tr>
            ))}
            {!merchantsQuery.isLoading && rows.length === 0 && (
              <tr>
                <td colSpan={isSuperAdmin ? 8 : 7}>
                  <AdminEmptyState
                    message="No merchants match your filters."
                    onReset={() => {
                      setQ("");
                      setStatusFilter("all");
                      setPlanFilter("all");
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

      {draft && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-black/40"
          onClick={() => setDraft(null)}
        >
          <form
            role="dialog"
            aria-label="Merchant details"
            className="h-full w-full max-w-md overflow-y-auto bg-white p-6"
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => {
              e.preventDefault();
              if (isSuperAdmin) save.mutate(draft);
            }}
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 className="text-xl font-bold text-[#16132B]">
                  {isSuperAdmin ? "Quick edit merchant" : "Merchant details"}
                </h2>
                <p className="mt-1 text-xs text-[#524E6E]">{draft.email || draft.id}</p>
              </div>
              <Link
                to="/admin/merchants/$userId"
                params={{ userId: draft.id }}
                className="inline-flex items-center gap-1 rounded-lg border border-[#C6C0DE] px-2.5 py-1.5 text-xs font-semibold text-[#6039F5] hover:bg-[#F7F6FC]"
              >
                <span>Full view</span>
                <ArrowUpRight size={12} />
              </Link>
            </div>

            <div className="my-4 grid grid-cols-2 gap-2 rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] p-3 text-xs tabular-nums">
              <div>
                <p className="text-[#524E6E]">Message credits</p>
                <p className="mt-0.5 font-mono font-bold text-[#16132B]">
                  {draft.messageCredits.toLocaleString("en-US")} /{" "}
                  {draft.monthlyIncludedCredits.toLocaleString("en-US")}
                </p>
              </div>
              <div>
                <p className="text-[#524E6E]">Storefront & invoices</p>
                <p className="mt-0.5 font-semibold text-[#16132B]">
                  {draft.storefrontSlug ? `/shop/${draft.storefrontSlug}` : "Not created"} ·{" "}
                  {draft.invoicesCount} inv
                </p>
              </div>
            </div>

            {(
              [
                ["business_name", "Business name"],
                ["full_name", "Owner name"],
                ["business_type", "Business type"],
                ["phone", "Phone"],
              ] as const
            ).map(([k, label]) => (
              <label key={k} className="mb-3 block text-sm font-semibold">
                {label}
                <input
                  disabled={!isSuperAdmin}
                  className="field mt-1 disabled:bg-[#F7F6FC]"
                  value={draft[k]}
                  onChange={(e) => setDraft({ ...draft, [k]: e.target.value })}
                />
              </label>
            ))}

            <label className="mb-3 block text-sm font-semibold">
              Plan
              <select
                disabled={!isSuperAdmin}
                className="field mt-1 disabled:bg-[#F7F6FC]"
                value={draft.plan}
                onChange={(e) => setDraft({ ...draft, plan: e.target.value as UnifiedPlanId })}
              >
                {plansList.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.price ? naira(p.price) : "Free"} · {p.adDays} ad days)
                  </option>
                ))}
              </select>
            </label>

            <label className="mb-3 block text-sm font-semibold">
              Account status
              <select
                disabled={!isSuperAdmin}
                className="field mt-1 disabled:bg-[#F7F6FC]"
                value={draft.status}
                onChange={(e) =>
                  setDraft({ ...draft, status: e.target.value as "active" | "suspended" })
                }
              >
                <option value="active">Active</option>
                <option value="suspended">Suspended (blocks dashboard, API & storefront)</option>
              </select>
            </label>

            <label className="mb-3 block text-sm font-semibold">
              Bonus ad days
              <input
                type="number"
                min={0}
                disabled={!isSuperAdmin}
                className="field mt-1 disabled:bg-[#F7F6FC]"
                value={draft.bonus_ad_days}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    bonus_ad_days: Math.max(0, Number(e.target.value) || 0),
                  })
                }
              />
            </label>

            <label className="mb-4 block text-sm font-semibold">
              Admin notes (private)
              <textarea
                disabled={!isSuperAdmin}
                className="field mt-1 disabled:bg-[#F7F6FC]"
                value={draft.admin_notes}
                onChange={(e) => setDraft({ ...draft, admin_notes: e.target.value })}
              />
            </label>

            <div className="flex gap-2">
              {isSuperAdmin && (
                <button type="submit" className="btn btn-primary" disabled={save.isPending}>
                  {save.isPending ? "Saving…" : "Save changes"}
                </button>
              )}
              <button type="button" className="btn btn-ghost" onClick={() => setDraft(null)}>
                {isSuperAdmin ? "Cancel" : "Close"}
              </button>
            </div>
          </form>
        </div>
      )}

      <ConfirmActionModal
        open={confirmState !== null}
        destructive={
          confirmState?.kind === "suspend_one" ||
          (confirmState?.kind === "bulk" && confirmState.action === "suspend")
        }
        pending={toggleSuspend.isPending || runBulk.isPending}
        title={
          confirmState?.kind === "suspend_one"
            ? `Suspend ${confirmState.merchant.businessName || "merchant"}?`
            : confirmState?.kind === "bulk" && confirmState.action === "suspend"
              ? `Suspend ${confirmState.count} selected merchants?`
              : confirmState?.kind === "bulk" && confirmState.action === "reactivate"
                ? `Reactivate ${confirmState.count} selected merchants?`
                : confirmState?.kind === "bulk" && confirmState.action === "set_plan"
                  ? `Switch ${confirmState.count} merchants to ${planById(confirmState.plan ?? "free").name}?`
                  : "Confirm action"
        }
        description={
          confirmState?.kind === "suspend_one" ||
          (confirmState?.kind === "bulk" && confirmState.action === "suspend")
            ? "Suspending blocks dashboard access, seller API writes, webhook replies, and hides the public storefront immediately."
            : "This update will take effect immediately across workspace controls and billing settings."
        }
        confirmLabel={
          confirmState?.kind === "suspend_one" ||
          (confirmState?.kind === "bulk" && confirmState.action === "suspend")
            ? "Suspend"
            : "Apply changes"
        }
        onCancel={() => setConfirmState(null)}
        onConfirm={() => {
          if (!confirmState) return;
          if (confirmState.kind === "suspend_one") {
            toggleSuspend.mutate({ id: confirmState.merchant.userId, next: "suspended" });
          } else {
            runBulk.mutate({
              userIds: selectedIds,
              action: confirmState.action,
              ...(confirmState.plan ? { plan: confirmState.plan } : {}),
            });
          }
        }}
      />
    </AdminShell>
  );
}
