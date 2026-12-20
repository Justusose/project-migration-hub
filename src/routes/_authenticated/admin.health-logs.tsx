import { useMemo, useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Play,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { AdminShell, StatCard } from "@/components/admin-shell";
import {
  adminPingHealthcheck,
  adminRunSchedulerRunner,
  formatDateTime,
  useAdminHealthLogs,
  useAdminSession,
  type AdminHealthLogEntry,
} from "@/lib/admin";

export const Route = createFileRoute("/_authenticated/admin/health-logs")({
  head: () => ({
    meta: [
      { title: "Health logs & Healthchecks.io · Selliboo admin" },
      {
        name: "description",
        content:
          "Monitor scheduler runner ticks, Healthchecks.io dead-man's-switch pings, ops alerts, and failed jobs.",
      },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: AdminHealthLogsPage,
});

type SourceFilter = "all" | AdminHealthLogEntry["source"];

const SOURCE_FILTERS: ReadonlyArray<{ id: SourceFilter; label: string }> = [
  { id: "all", label: "All logs" },
  { id: "runner", label: "Runner" },
  { id: "healthcheck", label: "Healthchecks.io" },
  { id: "monitor", label: "Ops monitor" },
  { id: "recovery", label: "Recovery" },
  { id: "alert", label: "Alerts" },
  { id: "job", label: "Jobs" },
];

const SOURCE_LABEL: Record<AdminHealthLogEntry["source"], string> = {
  runner: "Runner",
  healthcheck: "Healthchecks.io",
  monitor: "Monitor",
  recovery: "Recovery",
  alert: "Alert",
  job: "Job",
};

function StatusCell({ status }: { status: "ok" | "warn" | "error" }) {
  if (status === "ok") {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#065F46]">
        <CheckCircle2 size={14} aria-hidden="true" />
        OK
      </span>
    );
  }
  if (status === "warn") {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#92400E]">
        <AlertTriangle size={14} aria-hidden="true" />
        Warning
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#991B1B]">
      <XCircle size={14} aria-hidden="true" />
      Error
    </span>
  );
}

function AdminHealthLogsPage() {
  const qc = useQueryClient();
  const logsQuery = useAdminHealthLogs();
  const { data: session } = useAdminSession();
  const canManage = session?.role === "admin";
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>("all");
  const [search, setSearch] = useState("");

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["admin", "health"] });
    void logsQuery.refetch();
  };

  const pingMutation = useMutation({
    mutationFn: adminPingHealthcheck,
    onSuccess: (res) => {
      if (res.ok) {
        toast.success(`Healthchecks.io ping accepted (HTTP ${res.status ?? 200}, ${res.latencyMs ?? 0} ms)`);
      } else {
        toast.error(res.error || "Healthchecks.io ping failed");
      }
      refresh();
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const runRunnerMutation = useMutation({
    mutationFn: adminRunSchedulerRunner,
    onSuccess: (res) => {
      toast.success(
        `Runner tick finished · ran ${res.ran}, failed ${res.failed}, skipped ${res.skipped} (${res.durationMs} ms)`,
      );
      refresh();
    },
    onError: (err: Error) => toast.error(err.message),
  });

  const data = logsQuery.data;
  const filteredLogs = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (data?.logs ?? []).filter((entry) => {
      if (sourceFilter !== "all" && entry.source !== sourceFilter) return false;
      if (!q) return true;
      return (
        entry.title.toLowerCase().includes(q) ||
        entry.detail.toLowerCase().includes(q) ||
        entry.source.toLowerCase().includes(q)
      );
    });
  }, [data?.logs, search, sourceFilter]);

  const runnerWord =
    data?.runner.status === "healthy"
      ? "Healthy"
      : data?.runner.status === "degraded"
        ? "Degraded"
        : "Not yet run";

  const hcWord = !data?.healthcheck.configured
    ? "Not set"
    : !data.healthcheck.valid
      ? "Invalid URL"
      : data.healthcheck.lastPingOk === true
        ? "Healthy"
        : data.healthcheck.lastPingOk === false
          ? "Ping failed"
          : "Ready";

  const attentionCount =
    (data?.jobCounts["overdue"] ?? 0) +
    (data?.jobCounts["failed"] ?? 0) +
    (data?.jobCounts["unknown"] ?? 0);

  return (
    <AdminShell
      title="Health logs & Healthchecks.io"
      intro="Self-hosted scheduler runner monitor, Healthchecks.io dead-man's-switch workspace, and unified super-admin health log check."
      action={
        <div className="flex flex-wrap items-center gap-2">
          <Link
            to="/admin/health"
            className="inline-flex min-h-[38px] items-center rounded-lg border border-[#C6C0DE] bg-white px-3.5 text-xs font-semibold text-[#16132B] hover:bg-[#F7F6FC]"
          >
            System health
          </Link>
          <button
            type="button"
            onClick={refresh}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#C6C0DE] bg-white px-3.5 text-xs font-semibold text-[#16132B] hover:bg-[#F7F6FC]"
          >
            <RefreshCw size={14} aria-hidden="true" />
            Refresh
          </button>
          {canManage && (
            <button
              type="button"
              disabled={runRunnerMutation.isPending}
              onClick={() => runRunnerMutation.mutate()}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-[#6039F5] px-3.5 text-xs font-semibold text-white hover:bg-[#4C26DC] disabled:opacity-50"
            >
              <Play size={14} aria-hidden="true" />
              {runRunnerMutation.isPending ? "Running tick…" : "Run runner tick"}
            </button>
          )}
        </div>
      }
    >
      {logsQuery.error ? (
        <div className="rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-4 py-3 text-sm text-[#991B1B]">
          {(logsQuery.error as Error).message}
        </div>
      ) : (
        <div className="space-y-8">
          {/* Top KPI strip */}
          <div className="flex flex-wrap gap-3">
            <StatCard
              label="Scheduler runner"
              value={logsQuery.isLoading ? "…" : runnerWord}
              hint={
                data?.runner.lastRunAt
                  ? `Last tick ${formatDateTime(data.runner.lastRunAt)} (${data.runner.ageSeconds ?? 0}s ago)`
                  : "Awaiting first external timer call"
              }
            />
            <StatCard
              label="CRON_SECRET"
              value={logsQuery.isLoading ? "…" : data?.runner.cronSecretConfigured ? "Set" : "Missing"}
              hint="Bearer auth for /api/internal/scheduler/run"
            />
            <StatCard
              label="Healthchecks.io"
              value={logsQuery.isLoading ? "…" : hcWord}
              hint={
                data?.healthcheck.host
                  ? `Host: ${data.healthcheck.host}`
                  : "Set HEALTHCHECK_PING_URL on Vercel"
              }
            />
            <StatCard
              label="Jobs needing attention"
              value={logsQuery.isLoading ? "…" : attentionCount}
              hint={`${data?.jobCounts["overdue"] ?? 0} overdue · ${data?.jobCounts["failed"] ?? 0} failed · ${data?.jobCounts["unknown"] ?? 0} unknown`}
            />
          </div>

          {/* Healthchecks.io Alert Workspace */}
          <section className="rounded-xl border border-[#E5E2F5] bg-white p-5">
            <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[#ECE9F8] pb-4">
              <div>
                <h2 className="flex items-center gap-2 text-base font-bold text-[#16132B]">
                  <Activity size={17} aria-hidden="true" />
                  Healthchecks.io alert workspace
                </h2>
                <p className="mt-1 text-xs text-[#524E6E]">
                  Dead-man&apos;s switch that alerts you if your external 1-minute timer stops calling the runner endpoint. Secret ping URLs are never shown in the browser.
                </p>
              </div>
              {canManage && (
                <button
                  type="button"
                  disabled={!data?.healthcheck.valid || pingMutation.isPending}
                  onClick={() => pingMutation.mutate()}
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#C6C0DE] bg-white px-3.5 text-xs font-semibold text-[#16132B] hover:bg-[#F7F6FC] disabled:opacity-50"
                >
                  <Send size={14} aria-hidden="true" />
                  {pingMutation.isPending ? "Pinging…" : "Send test ping"}
                </button>
              )}
            </div>

            <div className="mt-4 grid gap-6 lg:grid-cols-2">
              <div className="space-y-3 text-sm">
                <div className="flex items-center justify-between border-b border-[#F2EEFE] pb-2">
                  <span className="text-[#524E6E]">Env configured</span>
                  <span className="font-semibold text-[#16132B]">
                    {data?.healthcheck.configured ? "Yes (HEALTHCHECK_PING_URL)" : "No"}
                  </span>
                </div>
                <div className="flex items-center justify-between border-b border-[#F2EEFE] pb-2">
                  <span className="text-[#524E6E]">URL safety check</span>
                  <span className="font-semibold text-[#16132B]">
                    {!data?.healthcheck.configured
                      ? "Pending configuration"
                      : data.healthcheck.valid
                        ? `Valid HTTPS (${data.healthcheck.host})`
                        : `Rejected (${data.healthcheck.reason ?? "invalid"})`}
                  </span>
                </div>
                <div className="flex items-center justify-between border-b border-[#F2EEFE] pb-2">
                  <span className="text-[#524E6E]">Last ping</span>
                  <span className="font-mono text-xs text-[#16132B] tabular-nums">
                    {data?.healthcheck.lastPingAt
                      ? formatDateTime(data.healthcheck.lastPingAt)
                      : "Never"}
                  </span>
                </div>
                <div className="flex items-center justify-between border-b border-[#F2EEFE] pb-2">
                  <span className="text-[#524E6E]">Last ping result</span>
                  <span className="font-mono text-xs text-[#16132B] tabular-nums">
                    {data?.healthcheck.lastPingAt
                      ? data.healthcheck.lastPingOk
                        ? `HTTP ${data.healthcheck.lastPingStatus ?? 200} · ${data.healthcheck.lastPingLatencyMs ?? 0} ms`
                        : data.healthcheck.lastPingError || "Failed"
                      : "—"}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-[#524E6E]">Recommended alert rule</span>
                  <span className="text-xs font-medium text-[#16132B] tabular-nums">
                    Period 1 min · Grace 3 min
                  </span>
                </div>
              </div>

              <div className="space-y-2 border-l-0 border-[#ECE9F8] lg:border-l lg:pl-6">
                <p className="text-xs font-semibold uppercase tracking-wide text-[#524E6E]">
                  External timer &amp; dead-man&apos;s switch checklist
                </p>
                <ol className="list-decimal space-y-1.5 pl-4 text-xs leading-relaxed text-[#524E6E]">
                  <li>
                    Set <code className="font-mono text-[#16132B]">CRON_SECRET</code> in Vercel environment variables.
                  </li>
                  <li>
                    Create a check on Healthchecks.io (Period <strong className="text-[#16132B]">1 min</strong>, Grace <strong className="text-[#16132B]">3 min</strong>) and save its ping URL as <code className="font-mono text-[#16132B]">HEALTHCHECK_PING_URL</code>.
                  </li>
                  <li>
                    In cron-job.org, schedule a <strong className="text-[#16132B]">1-minute</strong> HTTP POST to <code className="font-mono text-[#16132B]">https://www.selliboo.com.ng/api/internal/scheduler/run</code> with header <code className="font-mono text-[#16132B]">Authorization: Bearer &lt;CRON_SECRET&gt;</code>.
                  </li>
                  <li>
                    Use <strong className="text-[#16132B]">Send test ping</strong> above, then confirm heartbeats turn <strong className="text-[#065F46]">Healthy</strong> within 2 minutes.
                  </li>
                </ol>
              </div>
            </div>
          </section>

          {/* Jobs needing attention */}
          {(data?.attentionJobs.length ?? 0) > 0 && (
            <section className="rounded-xl border border-[#F3D9A4] bg-white p-5">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <h2 className="flex items-center gap-2 text-base font-bold text-[#16132B]">
                  <ShieldAlert size={17} className="text-[#92400E]" aria-hidden="true" />
                  Jobs needing attention ({data?.attentionJobs.length ?? 0})
                </h2>
                <Link
                  to="/admin/scheduler"
                  className="text-xs font-semibold text-[#4C26DC] underline-offset-2 hover:underline"
                >
                  Open Scheduler
                </Link>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-[#ECE9F8] text-[#524E6E]">
                      <th className="py-2 pr-3 font-semibold">Job</th>
                      <th className="py-2 pr-3 font-semibold">Status</th>
                      <th className="py-2 pr-3 font-semibold">Attempts</th>
                      <th className="py-2 pr-3 font-semibold">Scheduled for</th>
                      <th className="py-2 font-semibold">Last error</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data?.attentionJobs.map((j) => (
                      <tr key={j.id} className="border-b border-[#F2EEFE]">
                        <td className="py-2.5 pr-3 font-medium text-[#16132B]">
                          {j.kind.replaceAll("_", " ")} · {j.platform}
                        </td>
                        <td className="py-2.5 pr-3 capitalize">{j.status}</td>
                        <td className="py-2.5 pr-3 font-mono tabular-nums">{j.attempts}</td>
                        <td className="py-2.5 pr-3 font-mono tabular-nums whitespace-nowrap">
                          {formatDateTime(j.run_at)}
                        </td>
                        <td className="py-2.5 text-[#524E6E]">{j.last_error || "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {/* Unified Super-Admin Health Log Check Table */}
          <section className="rounded-xl border border-[#E5E2F5] bg-white p-5">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#ECE9F8] pb-4">
              <div>
                <h2 className="flex items-center gap-2 text-base font-bold text-[#16132B]">
                  <Clock size={17} aria-hidden="true" />
                  Health log check
                </h2>
                <p className="mt-0.5 text-xs text-[#524E6E] tabular-nums">
                  Showing {filteredLogs.length} of {data?.logs.length ?? 0} recent events · auto-refreshes every 30s
                </p>
              </div>
              <div className="relative w-full max-w-xs">
                <Search
                  size={14}
                  aria-hidden="true"
                  className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-[#524E6E]"
                />
                <input
                  type="search"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Filter logs…"
                  aria-label="Filter health logs"
                  className="h-9 w-full rounded-lg border border-[#C6C0DE] bg-white pr-3 pl-9 text-xs text-[#16132B] placeholder:text-[#787494]"
                />
              </div>
            </div>

            <div className="mt-3 flex flex-wrap gap-1.5" role="tablist" aria-label="Log source filter">
              {SOURCE_FILTERS.map((f) => {
                const active = sourceFilter === f.id;
                return (
                  <button
                    key={f.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setSourceFilter(f.id)}
                    className={`h-8 rounded-md border px-3 text-xs font-semibold ${
                      active
                        ? "border-[#16132B] bg-[#16132B] text-white"
                        : "border-[#E5E2F5] bg-white text-[#524E6E] hover:bg-[#F7F6FC]"
                    }`}
                  >
                    {f.label}
                  </button>
                );
              })}
            </div>

            <div className="mt-4 overflow-x-auto">
              {logsQuery.isLoading ? (
                <p className="py-8 text-center text-sm text-[#524E6E]">Loading health logs…</p>
              ) : filteredLogs.length === 0 ? (
                <p className="py-8 text-center text-sm text-[#524E6E]">
                  No health log entries match this filter yet.
                </p>
              ) : (
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-[#ECE9F8] text-[#524E6E]">
                      <th className="py-2 pr-3 font-semibold">Timestamp</th>
                      <th className="py-2 pr-3 font-semibold">Source</th>
                      <th className="py-2 pr-3 font-semibold">Status</th>
                      <th className="py-2 pr-3 font-semibold">Event</th>
                      <th className="py-2 pr-3 font-semibold">Detail</th>
                      <th className="py-2 text-right font-semibold">Duration</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredLogs.map((entry) => (
                      <tr key={entry.id} className="border-b border-[#F2EEFE] align-top">
                        <td className="py-2.5 pr-3 font-mono whitespace-nowrap text-[#524E6E] tabular-nums">
                          {formatDateTime(entry.timestamp)}
                        </td>
                        <td className="py-2.5 pr-3 font-semibold whitespace-nowrap text-[#16132B]">
                          {SOURCE_LABEL[entry.source]}
                        </td>
                        <td className="py-2.5 pr-3 whitespace-nowrap">
                          <StatusCell status={entry.status} />
                        </td>
                        <td className="py-2.5 pr-3 font-medium text-[#16132B]">{entry.title}</td>
                        <td className="max-w-md py-2.5 pr-3 text-[#524E6E]">{entry.detail}</td>
                        <td className="py-2.5 text-right font-mono whitespace-nowrap text-[#524E6E] tabular-nums">
                          {typeof entry.durationMs === "number" ? `${entry.durationMs} ms` : "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </section>
        </div>
      )}
    </AdminShell>
  );
}
