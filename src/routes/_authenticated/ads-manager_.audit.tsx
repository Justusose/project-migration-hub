import { useCallback, useEffect, useMemo, useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Download,
  Eye,
  RefreshCw,
  Search,
  ShieldCheck,
  X,
} from "lucide-react";
import { AppShell } from "@/components/app-shell";
import { fetchMetaAdsWorkspace } from "@/lib/meta-sync";
import type { MetaAdAuditAction } from "@/lib/meta-capabilities";

export const Route = createFileRoute("/_authenticated/ads-manager_/audit")({
  head: () => ({
    meta: [
      { title: "Ad Spend Audit Log · selliboo" },
      {
        name: "description",
        content:
          "Immutable audit log of Meta campaign creations, budget updates, pauses, and owner-confirmed ad spend activations.",
      },
    ],
  }),
  component: AdsAuditLogPage,
});

type AuditFilter = "all" | MetaAdAuditAction["action"];

function formatActionLabel(action: MetaAdAuditAction["action"]): string {
  switch (action) {
    case "activate":
      return "Activated";
    case "update_budget":
      return "Budget Updated";
    case "pause":
      return "Paused";
    case "partnership_create":
      return "Partnership";
    case "sync_reconcile":
      return "Synced with Meta";
    case "create_partial_failure":
      return "Partial Failure";
    case "resume_hierarchy":
      return "Resumed Setup";
    case "rollback_partial":
      return "Rolled Back";
    case "create_paused":
    default:
      return "Created PAUSED";
  }
}

function getActionTone(action: MetaAdAuditAction["action"]): string {
  switch (action) {
    case "activate":
      return "bg-[#ECFDF3] text-[#166534]";
    case "update_budget":
      return "bg-[#F2EEFE] text-[#4C26DC]";
    case "pause":
      return "bg-[#FEF3C7] text-[#92400E]";
    case "partnership_create":
    case "sync_reconcile":
      return "bg-[#EFF6FF] text-[#1D4ED8]";
    case "resume_hierarchy":
      return "bg-[#ECFDF3] text-[#166534]";
    case "create_partial_failure":
    case "rollback_partial":
      return "bg-[#FEE2E2] text-[#B91C1C]";
    case "create_paused":
    default:
      return "bg-[#F7F6FC] text-[#16132B]";
  }
}

function summarizeStateDiff(
  beforeState: Record<string, unknown>,
  afterState: Record<string, unknown>,
): string {
  const keys = Array.from(new Set([...Object.keys(beforeState), ...Object.keys(afterState)]));
  if (keys.length === 0) return "No state payload";
  const parts: string[] = [];
  for (const key of keys.slice(0, 3)) {
    const b = beforeState[key];
    const a = afterState[key];
    if (b === undefined && a !== undefined) {
      parts.push(`${key}: ${String(a)}`);
    } else if (b !== a) {
      parts.push(`${key}: ${String(b ?? "—")} → ${String(a ?? "—")}`);
    }
  }
  return parts.length > 0 ? parts.join(" · ") : "State recorded";
}

function buildAuditCsv(rows: MetaAdAuditAction[]): string {
  const header = [
    "Timestamp",
    "Actor",
    "Entity Type",
    "Entity ID",
    "Action",
    "Spend Modal",
    "Before",
    "After",
  ];
  const escape = (val: unknown) => {
    const str = typeof val === "string" ? val : JSON.stringify(val ?? "");
    return /[",\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
  };
  const lines = [header.join(",")];
  for (const r of rows) {
    lines.push(
      [
        r.createdAt,
        r.actorEmail,
        r.entityType,
        r.entityId,
        r.action,
        r.confirmedSpendModal ? "Confirmed" : "N/A",
        r.beforeState,
        r.afterState,
      ]
        .map(escape)
        .join(","),
    );
  }
  return `\uFEFF${lines.join("\n")}`;
}

function AdsAuditLogPage() {
  const [audits, setAudits] = useState<MetaAdAuditAction[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [actionFilter, setActionFilter] = useState<AuditFilter>("all");
  const [inspectEntry, setInspectEntry] = useState<MetaAdAuditAction | null>(null);

  const loadAudits = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    else setRefreshing(true);
    setErrorMsg(null);
    try {
      const res = await fetchMetaAdsWorkspace();
      if (res.ok && res.data) {
        setAudits(res.data.audits);
      } else {
        setErrorMsg(res.error || "Could not load Ad Spend Audit Log.");
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Could not load Ad Spend Audit Log.");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadAudits(false);
  }, [loadAudits]);

  useEffect(() => {
    if (!inspectEntry) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setInspectEntry(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [inspectEntry]);

  const filteredAudits = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return audits.filter((a) => {
      if (actionFilter !== "all" && a.action !== actionFilter) return false;
      if (!q) return true;
      const hay = [
        a.actorEmail,
        a.entityType,
        a.entityId,
        a.action,
        JSON.stringify(a.beforeState),
        JSON.stringify(a.afterState),
      ]
        .join(" ")
        .toLowerCase();
      return hay.includes(q);
    });
  }, [audits, actionFilter, searchQuery]);

  const stats = useMemo(() => {
    let activations = 0;
    let budgetChanges = 0;
    let confirmed = 0;
    for (const a of audits) {
      if (a.action === "activate") activations++;
      if (a.action === "update_budget") budgetChanges++;
      if (a.confirmedSpendModal) confirmed++;
    }
    return {
      total: audits.length,
      activations,
      budgetChanges,
      confirmed,
    };
  }, [audits]);

  function handleExportCsv() {
    const csv = buildAuditCsv(filteredAudits);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `selliboo-ads-audit-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  return (
    <AppShell
      title="Ad Spend Audit Log"
      intro="Immutable ledger of every Meta campaign creation, budget change, pause, and owner-confirmed live spend activation."
      inlineHeaderAction
      headerAction={
        <div className="flex items-center gap-2">
          <Link
            to="/ads-manager"
            aria-label="Back to Ads Manager"
            title="Back to Ads Manager"
            className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-[#E5E2F5] bg-white text-[#16132B] shadow-2xs transition-colors hover:border-[#C6C0DE] hover:bg-[#FAF9FE]"
          >
            <ArrowLeft size={17} aria-hidden="true" />
          </Link>
          <button
            type="button"
            disabled={loading || refreshing}
            onClick={() => void loadAudits(true)}
            aria-label="Refresh audit log"
            title="Refresh"
            className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-[#E5E2F5] bg-white text-[#16132B] shadow-2xs transition-colors hover:border-[#C6C0DE] hover:bg-[#FAF9FE] disabled:opacity-60"
          >
            <RefreshCw
              size={17}
              className={refreshing ? "animate-spin text-[#6039F5]" : ""}
              aria-hidden="true"
            />
          </button>
          <button
            type="button"
            disabled={filteredAudits.length === 0}
            onClick={handleExportCsv}
            aria-label="Export filtered audit log to CSV"
            title="Export CSV"
            className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-[#6039F5] text-white shadow-2xs transition-colors hover:bg-[#4C26DC] disabled:opacity-50"
          >
            <Download size={17} aria-hidden="true" />
          </button>
        </div>
      }
    >
      {errorMsg && (
        <div className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-[#FECDCA] bg-[#FEF3F2] px-4 py-3 text-sm text-[#B42318]">
          <div className="flex items-center gap-2">
            <AlertTriangle size={16} className="shrink-0" aria-hidden="true" />
            <span>{errorMsg}</span>
          </div>
          <button
            type="button"
            onClick={() => void loadAudits(false)}
            className="btn btn-ghost btn-sm text-xs"
          >
            Retry
          </button>
        </div>
      )}

      {/* Compact 4-Metric KPI Strip */}
      <section aria-label="Audit summary" className="mb-4 grid grid-cols-2 gap-2.5 lg:grid-cols-4">
        <div className="rounded-xl border border-[#E5E2F5] bg-white px-3.5 py-2.5">
          <p className="text-[11px] font-semibold text-[#524E6E]">Logged Mutations</p>
          <p className="mt-0.5 text-lg font-bold text-[#16132B] tabular-nums">
            {loading ? "—" : stats.total}
          </p>
        </div>
        <div className="rounded-xl border border-[#E5E2F5] bg-white px-3.5 py-2.5">
          <p className="text-[11px] font-semibold text-[#524E6E]">Live Activations</p>
          <p className="mt-0.5 text-lg font-bold text-[#166534] tabular-nums">
            {loading ? "—" : stats.activations}
          </p>
        </div>
        <div className="rounded-xl border border-[#E5E2F5] bg-white px-3.5 py-2.5">
          <p className="text-[11px] font-semibold text-[#524E6E]">Budget Updates</p>
          <p className="mt-0.5 text-lg font-bold text-[#4C26DC] tabular-nums">
            {loading ? "—" : stats.budgetChanges}
          </p>
        </div>
        <div className="rounded-xl border border-[#E5E2F5] bg-white px-3.5 py-2.5">
          <p className="text-[11px] font-semibold text-[#524E6E]">Owner Confirmed</p>
          <p className="mt-0.5 text-lg font-bold text-[#16132B] tabular-nums">
            {loading ? "—" : stats.confirmed}
          </p>
        </div>
      </section>

      {/* Search & Action Filter Bar */}
      <div className="mb-4 flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative flex-1 min-w-0">
          <Search
            size={15}
            aria-hidden="true"
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[#7B7699]"
          />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search actor email, entity ID, or action..."
            aria-label="Search ad audit log"
            className="field !pl-9 !min-h-[42px] !text-sm"
          />
        </div>

        <div
          className="flex items-center gap-1 overflow-x-auto rounded-xl border border-[#E5E2F5] bg-white p-1"
          role="group"
          aria-label="Filter by audit action"
        >
          {(
            [
              ["all", "All"],
              ["activate", "Activated"],
              ["update_budget", "Budget"],
              ["create_paused", "Created"],
              ["pause", "Paused"],
              ["partnership_create", "Partnership"],
            ] as Array<[AuditFilter, string]>
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={actionFilter === key}
              onClick={() => setActionFilter(key)}
              className={`min-h-[34px] rounded-lg px-3 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                actionFilter === key
                  ? "bg-[#16132B] text-white"
                  : "text-[#524E6E] hover:bg-[#F7F6FC] hover:text-[#16132B]"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Loading Skeleton */}
      {loading && (
        <div className="space-y-2.5" aria-busy="true" aria-label="Loading audit log">
          {[1, 2, 3, 4].map((idx) => (
            <div
              key={idx}
              className="animate-pulse rounded-xl border border-[#E5E2F5] bg-white p-4"
            >
              <div className="flex items-center justify-between gap-4">
                <div className="h-4 w-40 rounded bg-[#F1EFF9]" />
                <div className="h-5 w-24 rounded bg-[#F2EEFE]" />
              </div>
              <div className="mt-2 h-3.5 w-3/4 rounded bg-[#F7F6FC]" />
            </div>
          ))}
        </div>
      )}

      {/* Empty State */}
      {!loading && filteredAudits.length === 0 && (
        <div className="rounded-2xl border border-[#E5E2F5] bg-white p-8 text-center">
          <ShieldCheck size={28} className="mx-auto text-[#6039F5]" aria-hidden="true" />
          <p className="mt-3 text-sm font-bold text-[#16132B]">
            {audits.length === 0
              ? "No campaign mutations logged yet"
              : "No audit records match your filters"}
          </p>
          <p className="mx-auto mt-1 max-w-md text-xs text-[#524E6E]">
            Every PAUSED campaign creation, budget adjustment, pause, and spend activation is
            permanently recorded here for compliance.
          </p>
          <div className="mt-4 flex justify-center gap-2">
            {audits.length > 0 ? (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery("");
                  setActionFilter("all");
                }}
                className="btn btn-ghost btn-sm text-xs"
              >
                Reset filters
              </button>
            ) : (
              <Link to="/ads-manager" className="btn btn-primary btn-sm text-xs">
                Back to Ads Manager
              </Link>
            )}
          </div>
        </div>
      )}

      {/* Mobile Cards (< md) */}
      {!loading && filteredAudits.length > 0 && (
        <>
          <div className="space-y-2.5 md:hidden">
            {filteredAudits.map((a) => (
              <article
                key={a.id}
                onClick={() => setInspectEntry(a)}
                className="cursor-pointer rounded-2xl border border-[#E5E2F5] bg-white p-3.5 transition-colors hover:border-[#C6C0DE]"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={`rounded-md px-2 py-0.5 text-[11px] font-bold ${getActionTone(a.action)}`}
                      >
                        {formatActionLabel(a.action)}
                      </span>
                      <span className="font-mono text-[11px] font-semibold text-[#524E6E]">
                        {a.entityType}
                      </span>
                    </div>
                    <p className="mt-1 truncate text-xs font-semibold text-[#16132B]">
                      {a.actorEmail}
                    </p>
                  </div>
                  <button
                    type="button"
                    aria-label="Inspect state diff"
                    onClick={(e) => {
                      e.stopPropagation();
                      setInspectEntry(a);
                    }}
                    className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[#E5E2F5] bg-[#FAF9FE] text-[#524E6E]"
                  >
                    <Eye size={15} aria-hidden="true" />
                  </button>
                </div>

                <p className="mt-2 truncate font-mono text-[11px] text-[#524E6E]">
                  {summarizeStateDiff(a.beforeState, a.afterState)}
                </p>

                <div className="mt-2 flex items-center justify-between border-t border-[#F1EFF9] pt-2 text-[11px] text-[#524E6E] tabular-nums">
                  <span>{new Date(a.createdAt).toLocaleString()}</span>
                  <span className="inline-flex items-center gap-1 font-semibold text-[#16132B]">
                    {a.confirmedSpendModal ? (
                      <>
                        <CheckCircle2 size={12} className="text-[#166534]" aria-hidden="true" />
                        Confirmed
                      </>
                    ) : (
                      "Logged"
                    )}
                  </span>
                </div>
              </article>
            ))}
          </div>

          {/* Desktop & Tablet Table (md+) */}
          <div className="hidden overflow-x-auto rounded-2xl border border-[#E5E2F5] bg-white md:block">
            <table>
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Actor</th>
                  <th>Action</th>
                  <th>State Summary</th>
                  <th>Spend Guard</th>
                  <th className="text-right">Details</th>
                </tr>
              </thead>
              <tbody>
                {filteredAudits.map((a) => (
                  <tr key={a.id} className="hover:bg-[#FAF9FE]">
                    <td className="whitespace-nowrap text-xs text-[#524E6E] tabular-nums">
                      {new Date(a.createdAt).toLocaleString()}
                    </td>
                    <td className="text-xs font-semibold text-[#16132B]">{a.actorEmail}</td>
                    <td className="whitespace-nowrap">
                      <span
                        className={`inline-block rounded-md px-2 py-0.5 text-[11px] font-bold ${getActionTone(a.action)}`}
                      >
                        {formatActionLabel(a.action)}
                      </span>
                      <span className="ml-1.5 font-mono text-[11px] text-[#524E6E]">
                        {a.entityType}
                      </span>
                    </td>
                    <td className="max-w-md truncate font-mono text-[11px] text-[#524E6E]">
                      {summarizeStateDiff(a.beforeState, a.afterState)}
                    </td>
                    <td className="whitespace-nowrap text-xs font-semibold">
                      {a.confirmedSpendModal ? (
                        <span className="inline-flex items-center gap-1 text-[#166534]">
                          <CheckCircle2 size={13} aria-hidden="true" />
                          Confirmed
                        </span>
                      ) : (
                        <span className="text-[#7B7699]">N/A</span>
                      )}
                    </td>
                    <td className="text-right">
                      <button
                        type="button"
                        onClick={() => setInspectEntry(a)}
                        aria-label="Inspect full state diff"
                        title="Inspect JSON Diff"
                        className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#E5E2F5] bg-white text-[#524E6E] hover:border-[#C6C0DE] hover:text-[#16132B]"
                      >
                        <Eye size={14} aria-hidden="true" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {/* Inspect Diff Right Drawer */}
      {inspectEntry && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-[#16132B]/45 backdrop-blur-[2px]"
          onClick={() => setInspectEntry(null)}
        >
          <aside
            role="dialog"
            aria-modal="true"
            aria-labelledby="audit-diff-title"
            onClick={(e) => e.stopPropagation()}
            className="flex h-full max-h-dvh w-full flex-col bg-white shadow-2xl sm:max-w-md"
          >
            <div className="flex items-center justify-between border-b border-[#E5E2F5] px-5 py-4">
              <div className="min-w-0">
                <h2 id="audit-diff-title" className="truncate text-base font-bold text-[#16132B]">
                  {inspectEntry.entityType}:{inspectEntry.action}
                </h2>
                <p className="text-xs text-[#524E6E] tabular-nums">
                  {new Date(inspectEntry.createdAt).toLocaleString()}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setInspectEntry(null)}
                aria-label="Close audit detail"
                className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-[#E5E2F5] bg-[#FAF9FE] text-[#524E6E] hover:text-[#16132B]"
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>

            <div className="flex-1 space-y-4 overflow-y-auto p-5 text-xs">
              <div className="grid grid-cols-2 gap-3 rounded-xl border border-[#E5E2F5] bg-[#FAF9FE] p-3">
                <div>
                  <span className="text-[11px] font-semibold text-[#524E6E]">Actor</span>
                  <p className="mt-0.5 truncate font-semibold text-[#16132B]">
                    {inspectEntry.actorEmail}
                  </p>
                </div>
                <div>
                  <span className="text-[11px] font-semibold text-[#524E6E]">Spend Modal</span>
                  <p className="mt-0.5 font-semibold text-[#16132B]">
                    {inspectEntry.confirmedSpendModal ? "Owner Confirmed" : "Not Required"}
                  </p>
                </div>
                <div className="col-span-2">
                  <span className="text-[11px] font-semibold text-[#524E6E]">Entity ID</span>
                  <p className="mt-0.5 font-mono text-[#16132B]">{inspectEntry.entityId}</p>
                </div>
              </div>

              <div>
                <p className="mb-1.5 text-[11px] font-bold uppercase tracking-wider text-[#524E6E]">
                  Before State
                </p>
                <pre className="overflow-x-auto rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] p-3 font-mono text-[11px] text-[#16132B]">
                  {JSON.stringify(inspectEntry.beforeState, null, 2)}
                </pre>
              </div>

              <div>
                <p className="mb-1.5 text-[11px] font-bold uppercase tracking-wider text-[#524E6E]">
                  After State
                </p>
                <pre className="overflow-x-auto rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] p-3 font-mono text-[11px] text-[#16132B]">
                  {JSON.stringify(inspectEntry.afterState, null, 2)}
                </pre>
              </div>
            </div>
          </aside>
        </div>
      )}
    </AppShell>
  );
}
