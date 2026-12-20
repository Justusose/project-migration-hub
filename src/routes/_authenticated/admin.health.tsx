import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { AdminShell } from "@/components/admin-shell";
import {
  adminRunHealthMonitor,
  adminSetOpsAlertStatus,
  formatDateTime,
  useAdminHealth,
  useAdminSession,
  useAdminWorkerHealth,
} from "@/lib/admin";

export const Route = createFileRoute("/_authenticated/admin/health")({
  head: () => ({
    meta: [
      { title: "System health · Selliboo admin" },
      { name: "description", content: "Live status of database, queues, workers and providers." },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: HealthPage,
});

const AREA_LABEL: Record<string, string> = {
  database: "Database",
  queue: "Webhook queue",
  scheduler: "Background worker",
  payments: "Paystack payments",
  meta: "Meta (Facebook, Instagram, WhatsApp)",
  tiktok: "TikTok",
};
const TONE: Record<string, string> = {
  ok: "border-[#BFE3CF] bg-[#F1FAF5] text-[#0F6B3E]",
  degraded: "border-[#F3D9A4] bg-[#FFF8EA] text-[#8A5A00]",
  down: "border-[#F2B8B5] bg-[#FDF0EF] text-[#991B1B]",
};
const WORD: Record<string, string> = { ok: "Healthy", degraded: "Degraded", down: "Down" };

function HealthPage() {
  const qc = useQueryClient();
  const health = useAdminHealth();
  const workers = useAdminWorkerHealth();
  const { data: session } = useAdminSession();
  const canManage = session?.role === "admin";
  const refresh = () => void qc.invalidateQueries({ queryKey: ["admin", "health"] });

  const run = useMutation({
    mutationFn: adminRunHealthMonitor,
    onSuccess: (o) => {
      toast.success(`Checks run · ${o.opened} new alert(s), ${o.resolved} resolved`);
      refresh();
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const setStatus = useMutation({
    mutationFn: (v: { id: string; status: "acknowledged" | "resolved" }) => adminSetOpsAlertStatus(v.id, v.status),
    onSuccess: refresh,
    onError: (e: Error) => toast.error(e.message),
  });

  const providerTotals = new Map<string, { calls: number; errors: number; latency: number }>();
  for (const r of workers.data?.providers ?? []) {
    const t = providerTotals.get(r.provider) ?? { calls: 0, errors: 0, latency: 0 };
    providerTotals.set(r.provider, { calls: t.calls + r.calls, errors: t.errors + r.errors, latency: t.latency + Number(r.total_latency_ms) });
  }

  return (
    <AdminShell
      title="System health"
      intro="Live status of everything Selliboo depends on. Checks run automatically every 5 minutes and alert Super Admins by email."
      action={
        <div className="flex flex-wrap items-center gap-2">
          <Link
            to="/admin/health-logs"
            className="inline-flex min-h-[38px] items-center rounded-lg border border-[#C6C0DE] bg-white px-3.5 text-xs font-semibold text-[#16132B] hover:bg-[#F7F6FC]"
          >
            Health logs &amp; Healthchecks.io
          </Link>
          {canManage && (
            <button type="button" className="btn btn-primary" disabled={run.isPending} onClick={() => run.mutate()}>
              {run.isPending ? "Checking…" : "Run checks now"}
            </button>
          )}
        </div>
      }
    >
      {health.isLoading ? (
        <p className="text-sm text-[#524E6E]">Checking services…</p>
      ) : health.error ? (
        <p className="text-sm text-red-600">{(health.error as Error).message}</p>
      ) : (
        <div className="space-y-8">
          <div className={`rounded-xl border px-4 py-3 text-sm font-semibold ${TONE[health.data?.overall ?? "ok"]}`}>
            Overall: {WORD[health.data?.overall ?? "ok"]} · checked {formatDateTime(health.data?.checkedAt ?? "")}
          </div>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {health.data?.checks.map((c) => (
              <div key={c.key} className={`rounded-xl border p-4 ${TONE[c.status]}`}>
                <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-2">
                  <h3 className="truncate font-semibold">{AREA_LABEL[c.area] ?? c.area}</h3>
                  <span className="shrink-0 text-xs font-bold uppercase">{WORD[c.status]}</span>
                </div>
                <p className="mt-1 text-sm text-[#16132B]">{c.summary}</p>
                {c.latencyMs !== undefined && <p className="mt-1 text-xs text-[#524E6E]">{c.latencyMs} ms</p>}
              </div>
            ))}
          </div>

          <section>
            <h2 className="mb-3 text-lg font-semibold text-[#16132B]">Alerts</h2>
            <div className="overflow-x-auto rounded-xl border border-[#E5E2F5] bg-white">
              {(health.data?.alerts.length ?? 0) === 0 ? (
                <p className="p-4 text-sm text-[#524E6E]">No alerts yet.</p>
              ) : (
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-xs text-[#524E6E]">
                      <th className="px-3 py-2">Area</th>
                      <th className="px-3 py-2">Problem</th>
                      <th className="px-3 py-2">Started</th>
                      <th className="px-3 py-2">Status</th>
                      <th className="px-3 py-2">Email</th>
                      {canManage && <th className="px-3 py-2 text-right">Actions</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {health.data?.alerts.map((a) => (
                      <tr key={a.id} className="border-t border-[#F0EEF9]">
                        <td className="px-3 py-2">{AREA_LABEL[a.area] ?? a.area}</td>
                        <td className="max-w-80 px-3 py-2">
                          <span className={a.severity === "critical" ? "font-semibold text-[#991B1B]" : ""}>{a.title}</span>
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 text-xs">{formatDateTime(a.first_seen_at)}</td>
                        <td className="px-3 py-2 capitalize">{a.status}</td>
                        <td className="px-3 py-2 text-xs text-[#524E6E]">{emailWord(a.notify_last_result)}</td>
                        {canManage && (
                          <td className="whitespace-nowrap px-3 py-2 text-right">
                            {a.status === "open" && (
                              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setStatus.mutate({ id: a.id, status: "acknowledged" })}>
                                Acknowledge
                              </button>
                            )}
                            {a.status !== "resolved" && (
                              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setStatus.mutate({ id: a.id, status: "resolved" })}>
                                Resolve
                              </button>
                            )}
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </section>

          <section className="grid gap-4 lg:grid-cols-2">
            <div className="rounded-xl border border-[#E5E2F5] bg-white p-4">
              <h2 className="mb-2 font-semibold text-[#16132B]">Workers & queues</h2>
              {workers.data?.workers ? (
                <ul className="space-y-1 text-sm">
                  {Object.entries(workers.data.workers.queue.byStatus).map(([s, n]) => (
                    <li key={s}>
                      Webhooks {s}: <strong>{n}</strong>
                    </li>
                  ))}
                  <li>
                    Retried webhooks: <strong>{workers.data.workers.queue.retried}</strong>
                  </li>
                  <li>
                    Unresolved dead letters: <strong>{workers.data.workers.queue.openDeadLetters}</strong>
                  </li>
                  {workers.data.workers.heartbeats.map((h) => (
                    <li key={h.id}>
                      Worker “{h.id}” last ran: <strong>{formatDateTime(h.last_seen_at)}</strong>
                    </li>
                  ))}
                  {Object.entries(workers.data.workers.openRefunds).map(([s, n]) => (
                    <li key={s}>
                      Refunds {s}: <strong>{n}</strong>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-[#524E6E]">{workers.isLoading ? "Loading…" : "Unavailable"}</p>
              )}
            </div>
            <div className="rounded-xl border border-[#E5E2F5] bg-white p-4">
              <h2 className="mb-2 font-semibold text-[#16132B]">Provider calls (last 24 h)</h2>
              {providerTotals.size === 0 ? (
                <p className="text-sm text-[#524E6E]">No provider calls recorded yet.</p>
              ) : (
                <ul className="space-y-1 text-sm">
                  {[...providerTotals].map(([p, t]) => (
                    <li key={p} className="capitalize">
                      {p}: <strong>{t.calls}</strong> calls, <strong>{t.errors}</strong> errors ({t.calls ? Math.round((t.errors / t.calls) * 100) : 0}%), avg{" "}
                      {t.calls ? Math.round(t.latency / t.calls) : 0} ms
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </section>
        </div>
      )}
    </AdminShell>
  );
}

function emailWord(r: string): string {
  if (!r) return "—";
  if (r.startsWith("sent")) return "Sent";
  if (r.includes("email_not_configured")) return "Email not set up";
  if (r === "no_recipients") return "No recipients";
  return "Not sent";
}
