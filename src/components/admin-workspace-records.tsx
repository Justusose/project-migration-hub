import { useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { ConfirmActionModal } from "@/components/admin-shell";
import {
  adminCreateWorkspaceRecord,
  adminDeleteWorkspaceRecord,
  adminUpdateWorkspaceRecord,
  formatDateTime,
  useAdminWorkspaceRecords,
  type WorkspaceRecord,
} from "@/lib/admin";
import {
  WORKSPACE_RESOURCE_KEYS,
  WORKSPACE_RESOURCES,
  type RecordField,
  type WorkspaceResource,
} from "@/lib/admin-records";

function display(field: RecordField, v: unknown): string {
  if (v === null || v === undefined || v === "") return "—";
  if (field.type === "boolean") return v ? "Yes" : "No";
  if (field.type === "tags") return Array.isArray(v) ? v.join(", ") || "—" : String(v);
  if (field.type === "datetime") return formatDateTime(String(v));
  if (field.type === "number" && /price|total/.test(field.key)) return `₦${Number(v).toLocaleString()}`;
  return String(v);
}

function toFormValue(field: RecordField, v: unknown): string | boolean {
  if (field.type === "boolean") return v === undefined ? true : Boolean(v);
  if (field.type === "tags") return Array.isArray(v) ? v.join(", ") : "";
  if (field.type === "datetime") {
    if (!v) return "";
    const d = new Date(String(v));
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  if (field.type === "select" && v === undefined) return field.options?.[0] ?? "";
  return v === undefined || v === null ? "" : String(v);
}

function fromForm(fields: readonly RecordField[], values: Record<string, string | boolean>) {
  const out: Record<string, unknown> = {};
  for (const f of fields) {
    const v = values[f.key];
    if (f.type === "boolean") out[f.key] = Boolean(v);
    else if (f.type === "tags") out[f.key] = String(v ?? "").split(",").map((t) => t.trim()).filter(Boolean);
    else if (f.type === "number") out[f.key] = v === "" ? undefined : Number(v);
    else if (f.type === "datetime") out[f.key] = v ? new Date(String(v)).toISOString() : null;
    else out[f.key] = String(v ?? "");
  }
  return out;
}

export function AdminWorkspaceRecords({ userId, canEdit }: { userId: string; canEdit: boolean }) {
  const qc = useQueryClient();
  const [resource, setResource] = useState<WorkspaceResource>("customers");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<WorkspaceRecord | "new" | null>(null);
  const [values, setValues] = useState<Record<string, string | boolean>>({});
  const [toDelete, setToDelete] = useState<WorkspaceRecord | null>(null);
  const spec = WORKSPACE_RESOURCES[resource];
  const fields = spec.fields as readonly RecordField[];
  const list = useAdminWorkspaceRecords(userId, resource, q, page);

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["admin", "records", userId] });
    void qc.invalidateQueries({ queryKey: ["admin", "merchant", userId] });
  };

  const open = (rec: WorkspaceRecord | "new") => {
    setEditing(rec);
    setValues(Object.fromEntries(fields.map((f) => [f.key, toFormValue(f, rec === "new" ? undefined : rec[f.key])])));
  };

  const save = useMutation({
    mutationFn: async () => {
      const data = fromForm(fields, values);
      if (editing === "new") return adminCreateWorkspaceRecord(userId, resource, data);
      if (editing) return adminUpdateWorkspaceRecord(userId, resource, editing.id, data);
      return null;
    },
    onSuccess: () => {
      toast.success(editing === "new" ? `New ${spec.singular} added` : `${spec.label.slice(0, -1)} saved`);
      setEditing(null);
      refresh();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const remove = useMutation({
    mutationFn: async () => (toDelete ? adminDeleteWorkspaceRecord(userId, resource, toDelete.id) : null),
    onSuccess: () => {
      toast.success(`${spec.label.slice(0, -1)} deleted`);
      setToDelete(null);
      refresh();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const total = list.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / (list.data?.pageSize ?? 25)));
  const tableFields = fields.filter((f) => f.type !== "longtext" || f.key === "items").slice(0, 5);

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap gap-2" role="tablist" aria-label="Record type">
        {WORKSPACE_RESOURCE_KEYS.map((k) => (
          <button
            key={k}
            type="button"
            className="tabbtn"
            aria-pressed={resource === k}
            onClick={() => {
              setResource(k);
              setPage(1);
              setQ("");
              setEditing(null);
            }}
          >
            {WORKSPACE_RESOURCES[k].label}
          </button>
        ))}
      </div>

      <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-3 sm:flex sm:items-center">
        <input
          className="field max-w-sm"
          placeholder={`Search ${spec.label.toLowerCase()}`}
          aria-label={`Search ${spec.label.toLowerCase()}`}
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setPage(1);
          }}
        />
        <span className="hidden text-xs text-[#524E6E] sm:inline">{total} total</span>
        {canEdit && (
          <button type="button" className="btn btn-primary ml-auto shrink-0" onClick={() => open("new")}>
            <Plus className="h-4 w-4" /> Add {spec.singular}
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
          <h3 className="mb-3 font-semibold text-[#16132B]">
            {editing === "new" ? `New ${spec.singular}` : `Edit ${spec.singular}`}
          </h3>
          <div className="grid gap-3 sm:grid-cols-2">
            {fields.map((f) => (
              <label key={f.key} className={`block text-sm ${f.type === "longtext" ? "sm:col-span-2" : ""}`}>
                <span className="mb-1 block text-xs font-medium text-[#524E6E]">
                  {f.label}
                  {f.required ? " *" : ""}
                </span>
                {f.type === "longtext" ? (
                  <textarea
                    className="field min-h-20"
                    required={f.required}
                    value={String(values[f.key] ?? "")}
                    onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
                  />
                ) : f.type === "boolean" ? (
                  <input
                    type="checkbox"
                    checked={Boolean(values[f.key])}
                    onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.checked }))}
                  />
                ) : f.type === "select" ? (
                  <select
                    className="field"
                    value={String(values[f.key] ?? "")}
                    onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
                  >
                    {f.options?.map((o) => (
                      <option key={o} value={o}>
                        {o}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    className="field"
                    type={f.type === "number" ? "number" : f.type === "datetime" ? "datetime-local" : "text"}
                    min={f.type === "number" ? 0 : undefined}
                    required={f.required}
                    value={String(values[f.key] ?? "")}
                    onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
                  />
                )}
              </label>
            ))}
          </div>
          <div className="mt-4 flex gap-2">
            <button type="submit" className="btn btn-primary" disabled={save.isPending}>
              {save.isPending ? "Saving…" : "Save"}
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
        ) : (list.data?.records.length ?? 0) === 0 ? (
          <p className="p-4 text-sm text-[#524E6E]">No {spec.label.toLowerCase()} yet.</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-[#524E6E]">
                {tableFields.map((f) => (
                  <th key={f.key} className="px-3 py-2">
                    {f.label.replace(/ \(.*\)/, "")}
                  </th>
                ))}
                <th className="px-3 py-2">Created</th>
                {canEdit && <th className="px-3 py-2 text-right">Actions</th>}
              </tr>
            </thead>
            <tbody>
              {list.data?.records.map((r) => (
                <tr key={r.id} className="border-t border-[#F0EEF9]">
                  {tableFields.map((f) => (
                    <td key={f.key} className="max-w-56 truncate px-3 py-2">
                      {display(f, r[f.key])}
                    </td>
                  ))}
                  <td className="px-3 py-2 text-xs text-[#524E6E]">{formatDateTime(r.created_at)}</td>
                  {canEdit && (
                    <td className="px-3 py-2 text-right whitespace-nowrap">
                      <button type="button" className="btn btn-ghost" aria-label="Edit" onClick={() => open(r)}>
                        <Pencil className="h-4 w-4" />
                      </button>
                      <button type="button" className="btn btn-ghost text-red-600" aria-label="Delete" onClick={() => setToDelete(r)}>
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

      {pages > 1 && (
        <div className="flex items-center gap-2 text-sm">
          <button type="button" className="btn btn-ghost" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
            Previous
          </button>
          <span>
            Page {page} of {pages}
          </span>
          <button type="button" className="btn btn-ghost" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>
            Next
          </button>
        </div>
      )}

      <ConfirmActionModal
        open={toDelete !== null}
        title={`Delete this ${spec.singular}?`}
        description="This removes it from the merchant's workspace permanently. The action is recorded in the audit log."
        confirmLabel="Delete"
        destructive
        pending={remove.isPending}
        onConfirm={() => remove.mutate()}
        onCancel={() => setToDelete(null)}
      />
    </section>
  );
}
