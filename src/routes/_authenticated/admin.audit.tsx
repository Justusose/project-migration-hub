import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { Eye } from "lucide-react";
import {
  AdminCsvButton,
  AdminEmptyState,
  AdminPaginationBar,
  AdminShell,
  AdminStatusBadge,
  LoadState,
} from "@/components/admin-shell";
import { formatDateTime, useAdminAudit, type AdminAuditEntry } from "@/lib/admin";

export const Route = createFileRoute("/_authenticated/admin/audit")({
  head: () => ({
    meta: [
      { title: "Activity log · selliboo admin" },
      {
        name: "description",
        content: "Searchable audit log of platform admin actions with before/after JSON diffs.",
      },
      { property: "og:title", content: "Activity log · selliboo admin" },
      {
        property: "og:description",
        content: "Searchable audit log of platform admin actions with before/after JSON diffs.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: Audit,
});

function Audit() {
  const [page, setPage] = useState(1);
  const [q, setQ] = useState("");
  const [severity, setSeverity] = useState("all");
  const [impersonatedOnly, setImpersonatedOnly] = useState(false);
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [selectedEntry, setSelectedEntry] = useState<AdminAuditEntry | null>(null);

  const logQuery = useAdminAudit({
    page,
    pageSize: 50,
    q,
    severity,
    impersonatedOnly,
    ...(dateFrom ? { dateFrom } : {}),
    ...(dateTo ? { dateTo } : {}),
  });

  const entries = logQuery.data?.entries ?? [];
  const pagination = logQuery.data?.pagination;

  return (
    <AdminShell
      title="Activity & audit log"
      intro="Paginated audit ledger of every Super Admin, Moderator, and impersonated support mutation with before/after state diffs."
      action={<AdminCsvButton resource="audit" />}
    >
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <input
          className="field max-w-xs"
          placeholder="Search action, target ID, admin or details"
          aria-label="Search audit log"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setPage(1);
          }}
        />
        <select
          className="field w-40"
          aria-label="Filter by severity"
          value={severity}
          onChange={(e) => {
            setSeverity(e.target.value);
            setPage(1);
          }}
        >
          <option value="all">All severities</option>
          <option value="standard">Standard</option>
          <option value="high">High</option>
          <option value="critical">Critical</option>
        </select>
        <input
          type="date"
          aria-label="From date"
          className="field w-40"
          value={dateFrom}
          onChange={(e) => {
            setDateFrom(e.target.value);
            setPage(1);
          }}
        />
        <input
          type="date"
          aria-label="To date"
          className="field w-40"
          value={dateTo}
          onChange={(e) => {
            setDateTo(e.target.value);
            setPage(1);
          }}
        />
        <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-lg border border-[#C6C0DE] bg-white px-3 text-xs font-semibold text-[#16132B]">
          <input
            type="checkbox"
            checked={impersonatedOnly}
            onChange={(e) => {
              setImpersonatedOnly(e.target.checked);
              setPage(1);
            }}
            className="h-4 w-4 accent-[#6039F5]"
          />
          <span>Support impersonation only</span>
        </label>
      </div>

      <LoadState loading={logQuery.isLoading} error={logQuery.error} />

      <div className="overflow-x-auto rounded-xl border border-[#E5E2F5] bg-white">
        <table>
          <thead>
            <tr>
              <th>When</th>
              <th>Staff</th>
              <th>Severity</th>
              <th>Action</th>
              <th>Target</th>
              <th>Details</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {entries.map((e) => (
              <tr key={e.id}>
                <td className="text-xs text-[#524E6E] tabular-nums whitespace-nowrap">
                  {formatDateTime(e.created_at)}
                </td>
                <td>
                  <p className="text-sm text-[#16132B]">{e.admin_email || e.admin_id || "—"}</p>
                  {e.impersonated_user_id && (
                    <p className="font-mono text-[11px] text-[#6039F5]">
                      as {e.impersonated_user_id}
                    </p>
                  )}
                </td>
                <td>
                  <AdminStatusBadge
                    status={
                      e.severity === "critical" ? "bad" : e.severity === "high" ? "warn" : "neutral"
                    }
                    label={e.severity || "standard"}
                  />
                </td>
                <td className="font-mono text-xs font-semibold text-[#16132B]">
                  {e.action.replace(/_/g, " ")}
                </td>
                <td className="text-xs text-[#524E6E]">
                  <span className="font-semibold text-[#16132B]">{e.target_type}</span>
                  {e.target_id && <span className="ml-1 font-mono">{e.target_id}</span>}
                </td>
                <td className="max-w-[280px] truncate text-xs text-[#524E6E]">
                  {e.details || "—"}
                </td>
                <td className="whitespace-nowrap text-right">
                  <button
                    type="button"
                    onClick={() => setSelectedEntry(e)}
                    className="btn btn-ghost btn-sm gap-1"
                  >
                    <Eye size={13} aria-hidden="true" />
                    <span>Diff</span>
                  </button>
                </td>
              </tr>
            ))}
            {!logQuery.isLoading && entries.length === 0 && (
              <tr>
                <td colSpan={7}>
                  <AdminEmptyState
                    message="No activity entries match your filters."
                    onReset={() => {
                      setQ("");
                      setSeverity("all");
                      setImpersonatedOnly(false);
                      setDateFrom("");
                      setDateTo("");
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

      {selectedEntry && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-black/40"
          onClick={() => setSelectedEntry(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Audit JSON diff inspector"
            onClick={(e) => e.stopPropagation()}
            className="h-full w-full max-w-lg overflow-y-auto bg-white p-6 space-y-4"
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h2 className="font-mono text-base font-bold text-[#16132B]">
                  {selectedEntry.action}
                </h2>
                <p className="text-xs text-[#524E6E]">
                  {selectedEntry.admin_email} · {formatDateTime(selectedEntry.created_at)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedEntry(null)}
                className="btn btn-ghost btn-sm"
              >
                Close
              </button>
            </div>

            <div className="space-y-1.5 rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] p-3 text-xs">
              <p>
                <strong>Target:</strong> {selectedEntry.target_type} ({selectedEntry.target_id})
              </p>
              <p>
                <strong>Severity:</strong> {selectedEntry.severity || "standard"}
              </p>
              {selectedEntry.impersonated_user_id && (
                <p>
                  <strong>Impersonated merchant:</strong>{" "}
                  <Link
                    to="/admin/merchants/$userId"
                    params={{ userId: selectedEntry.impersonated_user_id }}
                    className="font-mono text-[#6039F5] hover:underline"
                  >
                    {selectedEntry.impersonated_user_id}
                  </Link>
                </p>
              )}
              {selectedEntry.ip_address && (
                <p>
                  <strong>IP address:</strong>{" "}
                  <span className="font-mono">{selectedEntry.ip_address}</span>
                </p>
              )}
              <p>
                <strong>Summary:</strong> {selectedEntry.details || "—"}
              </p>
            </div>

            <div>
              <p className="mb-1.5 text-xs font-bold uppercase tracking-wider text-[#524E6E]">
                Before state
              </p>
              <pre className="overflow-auto rounded-xl bg-[#16132B] p-3 font-mono text-xs text-[#C9C5E0]">
                {selectedEntry.before_state
                  ? JSON.stringify(selectedEntry.before_state, null, 2)
                  : "null"}
              </pre>
            </div>

            <div>
              <p className="mb-1.5 text-xs font-bold uppercase tracking-wider text-[#524E6E]">
                After state
              </p>
              <pre className="overflow-auto rounded-xl bg-[#16132B] p-3 font-mono text-xs text-[#D8FA78]">
                {selectedEntry.after_state
                  ? JSON.stringify(selectedEntry.after_state, null, 2)
                  : "null"}
              </pre>
            </div>
          </div>
        </div>
      )}
    </AdminShell>
  );
}
