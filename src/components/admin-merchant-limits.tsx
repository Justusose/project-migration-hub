import { useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { ConfirmActionModal } from "@/components/admin-shell";
import {
  adminDeleteMerchantLimit,
  adminSaveMerchantLimit,
  useAdminMerchantLimits,
  type AdminMerchantLimit,
} from "@/lib/admin";
import {
  MERCHANT_LIMIT_POLICIES,
  MERCHANT_LIMIT_POLICY_LABELS,
  type MerchantLimitPeriod,
  type MerchantLimitPolicy,
} from "@/lib/rate-limit-policy";

const PERIOD_LABEL: Record<MerchantLimitPeriod, string> = { daily: "Per day", weekly: "Per 7 days", monthly: "Per 30 days" };
const EMPTY = { policy: "all" as MerchantLimitPolicy, period: "daily" as MerchantLimitPeriod, max_requests: "1000", active: true, note: "" };

export function AdminMerchantLimits({ userId, canEdit }: { userId: string; canEdit: boolean }) {
  const qc = useQueryClient();
  const list = useAdminMerchantLimits(userId);
  const [editing, setEditing] = useState<AdminMerchantLimit | "new" | null>(null);
  const [f, setF] = useState(EMPTY);
  const [toDelete, setToDelete] = useState<AdminMerchantLimit | null>(null);
  const refresh = () => void qc.invalidateQueries({ queryKey: ["admin", "merchant-limits", userId] });

  const open = (l: AdminMerchantLimit | "new") => {
    setEditing(l);
    setF(l === "new" ? EMPTY : { policy: l.policy, period: l.period, max_requests: String(l.max_requests), active: l.active, note: l.note });
  };

  const save = useMutation({
    mutationFn: () =>
      adminSaveMerchantLimit(userId, editing && editing !== "new" ? editing.id : null, {
        ...f,
        max_requests: Number(f.max_requests),
      }),
    onSuccess: () => {
      toast.success("Limit saved");
      setEditing(null);
      refresh();
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const toggle = useMutation({
    mutationFn: (l: AdminMerchantLimit) => adminSaveMerchantLimit(userId, l.id, { active: !l.active }),
    onSuccess: refresh,
    onError: (e: Error) => toast.error(e.message),
  });
  const remove = useMutation({
    mutationFn: () => (toDelete ? adminDeleteMerchantLimit(userId, toDelete.id) : Promise.resolve(null)),
    onSuccess: () => {
      toast.success("Limit deleted");
      setToDelete(null);
      refresh();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <section className="space-y-4">
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3">
        <p className="min-w-0 text-sm text-[#524E6E]">
          Extra request caps just for this merchant, shared across every server. They apply on top of the platform-wide
          limits. Changes take effect within about 30 seconds.
        </p>
        {canEdit && (
          <button type="button" className="btn btn-primary shrink-0" onClick={() => open("new")}>
            <Plus className="h-4 w-4" /> Add limit
          </button>
        )}
      </div>

      {editing && (
        <form
          className="rounded-xl border border-[#E5E2F5] bg-white p-4"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="block text-sm">
              <span className="mb-1 block text-xs font-medium text-[#524E6E]">What it covers</span>
              <select className="field" value={f.policy} onChange={(e) => setF((s) => ({ ...s, policy: e.target.value as MerchantLimitPolicy }))}>
                {MERCHANT_LIMIT_POLICIES.map((p) => (
                  <option key={p} value={p}>
                    {MERCHANT_LIMIT_POLICY_LABELS[p]}
                  </option>
                ))}
              </select>
            </label>
            <label className="block text-sm">
              <span className="mb-1 block text-xs font-medium text-[#524E6E]">Period</span>
              <select className="field" value={f.period} onChange={(e) => setF((s) => ({ ...s, period: e.target.value as MerchantLimitPeriod }))}>
                <option value="daily">Daily</option>
                <option value="weekly">Weekly</option>
                <option value="monthly">Monthly</option>
              </select>
            </label>
            <label className="block text-sm">
              <span className="mb-1 block text-xs font-medium text-[#524E6E]">Maximum requests</span>
              <input className="field" type="number" min={1} required value={f.max_requests} onChange={(e) => setF((s) => ({ ...s, max_requests: e.target.value }))} />
            </label>
            <label className="block text-sm sm:col-span-2">
              <span className="mb-1 block text-xs font-medium text-[#524E6E]">Note</span>
              <input className="field" value={f.note} onChange={(e) => setF((s) => ({ ...s, note: e.target.value }))} />
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={f.active} onChange={(e) => setF((s) => ({ ...s, active: e.target.checked }))} /> Active
            </label>
          </div>
          <div className="mt-4 flex gap-2">
            <button type="submit" className="btn btn-primary" disabled={save.isPending}>
              {save.isPending ? "Saving…" : "Save limit"}
            </button>
            <button type="button" className="btn btn-ghost" onClick={() => setEditing(null)}>
              Cancel
            </button>
          </div>
        </form>
      )}

      <div className="overflow-x-auto rounded-xl border border-[#E5E2F5] bg-white">
        {list.isLoading ? (
          <p className="p-4 text-sm text-[#524E6E]">Loading…</p>
        ) : list.error ? (
          <p className="p-4 text-sm text-red-600">{(list.error as Error).message}</p>
        ) : (list.data?.limits.length ?? 0) === 0 ? (
          <p className="p-4 text-sm text-[#524E6E]">No custom limits. This merchant uses the platform defaults.</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-[#524E6E]">
                <th className="px-3 py-2">Covers</th>
                <th className="px-3 py-2">Period</th>
                <th className="px-3 py-2">Used / limit</th>
                <th className="px-3 py-2">Status</th>
                <th className="px-3 py-2">Note</th>
                {canEdit && <th className="px-3 py-2 text-right">Actions</th>}
              </tr>
            </thead>
            <tbody>
              {list.data?.limits.map((l) => (
                <tr key={l.id} className="border-t border-[#F0EEF9]">
                  <td className="px-3 py-2">{MERCHANT_LIMIT_POLICY_LABELS[l.policy]}</td>
                  <td className="px-3 py-2">{PERIOD_LABEL[l.period]}</td>
                  <td className="px-3 py-2">
                    {l.used.toLocaleString()} / {l.max_requests.toLocaleString()}
                  </td>
                  <td className="px-3 py-2">{l.active ? "Active" : "Paused"}</td>
                  <td className="max-w-48 truncate px-3 py-2">{l.note || "—"}</td>
                  {canEdit && (
                    <td className="whitespace-nowrap px-3 py-2 text-right">
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => toggle.mutate(l)}>
                        {l.active ? "Pause" : "Resume"}
                      </button>
                      <button type="button" className="btn btn-ghost btn-sm" aria-label="Edit limit" onClick={() => open(l)}>
                        <Pencil className="h-4 w-4" />
                      </button>
                      <button type="button" className="btn btn-ghost btn-sm text-red-600" aria-label="Delete limit" onClick={() => setToDelete(l)}>
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <ConfirmActionModal
        open={toDelete !== null}
        title="Delete this limit?"
        description="The merchant goes back to the platform defaults for this category. The change is logged."
        confirmLabel="Delete"
        destructive
        pending={remove.isPending}
        onConfirm={() => remove.mutate()}
        onCancel={() => setToDelete(null)}
      />
    </section>
  );
}
