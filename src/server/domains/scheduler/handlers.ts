import { jsonResponse } from "../../shared/http.server";
import { pingHealthcheckIo, runSchedulerTick, verifyCronSecret } from "../../scheduler-runner.server";
import { schedulerDb } from "../../scheduler-store.server";
import { listOpsAlerts } from "../../ops-alerts.server";
import {
  evaluateRunnerHealth,
  getHealthcheckConfigSummary,
  sanitizeDiagnosticError,
  type HeartbeatHistoryEntry,
} from "./service";

/**
 * GET|POST /api/internal/scheduler/run
 * Protected by Authorization: Bearer <CRON_SECRET> compared via timingSafeEqual.
 * Never logs secrets or returns raw error stacks to unauthenticated callers.
 */
export async function handleInternalSchedulerRun(request: Request): Promise<Response> {
  const auth = verifyCronSecret(request);
  if (!auth.ok) {
    return jsonResponse({ error: auth.error }, auth.status, {
      "Cache-Control": "no-store",
    });
  }
  try {
    const summary = await runSchedulerTick({ trigger: "cron" });
    return jsonResponse(summary, summary.ok ? 200 : 503, {
      "Cache-Control": "no-store",
    });
  } catch (err) {
    console.error("[scheduler-runner] tick failed", sanitizeDiagnosticError(err));
    return jsonResponse(
      { ok: false, error: "Scheduler runner temporarily unavailable." },
      503,
      { "Cache-Control": "no-store" },
    );
  }
}

export interface UnifiedHealthLogEntry {
  id: string;
  timestamp: string;
  source: "runner" | "healthcheck" | "monitor" | "recovery" | "alert" | "job";
  status: "ok" | "warn" | "error";
  title: string;
  detail: string;
  durationMs?: number | null;
}

/**
 * GET /api/admin/health/logs
 * Super-admin / staff health log check feed combining:
 * - runner heartbeat + rolling history
 * - Healthchecks.io config (booleans + host ONLY, never secret ping URL) + ping history
 * - ops alerts
 * - scheduler job counts and recent failed/blocked/unknown/overdue jobs
 */
export async function handleAdminHealthLogs(): Promise<Response> {
  try {
    const db = schedulerDb();
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    const [hbRes, jobsRes, alerts] = await Promise.all([
      db.from("scheduler_heartbeat").select("id, last_seen_at, detail"),
      db
        .from("scheduler_jobs")
        .select("id, kind, platform, source_id, status, attempts, run_at, last_error, updated_at, provider_id")
        .order("updated_at", { ascending: false })
        .limit(250),
      listOpsAlerts(50).catch(() => []),
    ]);

    const heartbeats = (hbRes.data ?? []) as Array<{
      id: string;
      last_seen_at: string;
      detail: Record<string, unknown> | null;
    }>;

    const runnerRow = heartbeats.find((h) => h.id === "runner");
    const monitorRow = heartbeats.find((h) => h.id === "monitor");
    const recoveryRow = heartbeats.find((h) => h.id === "recovery");
    const hcRow = heartbeats.find((h) => h.id === "healthcheck_ping");

    const runnerHealth = evaluateRunnerHealth(runnerRow?.last_seen_at, nowMs);
    const cronSecretConfigured = Boolean(process.env["CRON_SECRET"]?.trim());
    const hcConfig = getHealthcheckConfigSummary(process.env["HEALTHCHECK_PING_URL"]);

    const hcDetail = hcRow?.detail && typeof hcRow.detail === "object" ? hcRow.detail : {};
    const hcHistory = (Array.isArray(hcDetail["history"]) ? hcDetail["history"] : []) as HeartbeatHistoryEntry[];

    const runnerDetail =
      runnerRow?.detail && typeof runnerRow.detail === "object" ? runnerRow.detail : {};
    const runnerHistory = (
      Array.isArray(runnerDetail["history"]) ? runnerDetail["history"] : []
    ) as HeartbeatHistoryEntry[];

    const jobs = (jobsRes.data ?? []) as Array<{
      id: string;
      kind: string;
      platform: string;
      source_id: string;
      status: string;
      attempts: number;
      run_at: string;
      last_error: string | null;
      updated_at: string;
      provider_id: string | null;
    }>;

    const jobCounts: Record<string, number> = {
      scheduled: 0,
      processing: 0,
      succeeded: 0,
      blocked: 0,
      failed: 0,
      unknown: 0,
      paused: 0,
      cancelled: 0,
      overdue: 0,
    };
    for (const j of jobs) {
      jobCounts[j.status] = (jobCounts[j.status] ?? 0) + 1;
      if (j.status === "scheduled" && j.run_at <= nowIso) {
        jobCounts["overdue"] = (jobCounts["overdue"] ?? 0) + 1;
      }
    }

    const attentionJobs = jobs
      .filter(
        (j) =>
          j.status === "failed" ||
          j.status === "blocked" ||
          j.status === "unknown" ||
          (j.status === "scheduled" && j.run_at <= nowIso),
      )
      .slice(0, 30)
      .map((j) => ({
        ...j,
        last_error: j.last_error ? sanitizeDiagnosticError(j.last_error) : null,
      }));

    // Build unified chronological health log feed
    const logs: UnifiedHealthLogEntry[] = [];

    for (const [idx, entry] of runnerHistory.entries()) {
      logs.push({
        id: `runner-${idx}-${entry.at}`,
        timestamp: entry.at,
        source: "runner",
        status: !entry.ok ? "error" : (entry.failed ?? 0) > 0 ? "warn" : "ok",
        title: `Runner tick (${entry.trigger})`,
        detail: `ran ${entry.ran ?? 0} · failed ${entry.failed ?? 0} · skipped ${entry.skipped ?? 0} · remaining ${entry.remaining ?? 0} · drain ${entry.drainProcessed ?? 0}${entry.monitorRan ? " · monitor ran" : ""}${entry.error ? ` — ${sanitizeDiagnosticError(entry.error)}` : ""}`,
        durationMs: entry.durationMs ?? null,
      });
    }

    for (const [idx, entry] of hcHistory.entries()) {
      logs.push({
        id: `hc-${idx}-${entry.at}`,
        timestamp: entry.at,
        source: "healthcheck",
        status: entry.ok ? "ok" : "error",
        title: `Healthchecks.io ping (${entry.trigger})`,
        detail: entry.ok
          ? `HTTP ${entry.httpStatus ?? 200} accepted`
          : sanitizeDiagnosticError(entry.error || `HTTP ${entry.httpStatus ?? "error"}`),
        durationMs: entry.durationMs ?? null,
      });
    }

    if (monitorRow?.last_seen_at) {
      logs.push({
        id: `monitor-${monitorRow.last_seen_at}`,
        timestamp: monitorRow.last_seen_at,
        source: "monitor",
        status: "ok",
        title: "Ops health monitor check",
        detail: "Automated 5-minute check completed",
      });
    }

    if (recoveryRow?.last_seen_at) {
      const rd = recoveryRow.detail && typeof recoveryRow.detail === "object" ? recoveryRow.detail : {};
      logs.push({
        id: `recovery-${recoveryRow.last_seen_at}`,
        timestamp: recoveryRow.last_seen_at,
        source: "recovery",
        status: Number(rd["failed"] ?? 0) > 0 || Number(rd["markedUnknown"] ?? 0) > 0 ? "warn" : "ok",
        title: "Stuck-job recovery scan",
        detail: `requeued ${Number(rd["requeued"] ?? rd["redispatched"] ?? 0)} · failed ${Number(rd["failed"] ?? 0)} · unknown ${Number(rd["markedUnknown"] ?? 0)}`,
      });
    }

    for (const a of alerts as Array<{
      id: string;
      area: string;
      severity: string;
      status: string;
      title: string;
      last_seen_at: string;
      notify_last_result?: string;
    }>) {
      logs.push({
        id: `alert-${a.id}`,
        timestamp: a.last_seen_at,
        source: "alert",
        status: a.status === "resolved" ? "ok" : a.severity === "critical" ? "error" : "warn",
        title: `${a.area} alert (${a.status})`,
        detail: sanitizeDiagnosticError(a.title),
      });
    }

    for (const j of attentionJobs.slice(0, 15)) {
      logs.push({
        id: `job-${j.id}`,
        timestamp: j.updated_at,
        source: "job",
        status: j.status === "failed" ? "error" : "warn",
        title: `${j.kind.replaceAll("_", " ")} · ${j.platform} (${j.status})`,
        detail: j.last_error ?? (j.status === "scheduled" ? `Overdue since ${j.run_at}` : `Attempt ${j.attempts}`),
      });
    }

    logs.sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));

    const safeHeartbeats = heartbeats.map((h) => {
      const d = h.detail && typeof h.detail === "object" ? { ...h.detail } : {};
      delete d["history"];
      return { id: h.id, last_seen_at: h.last_seen_at, detail: d };
    });

    return jsonResponse(
      {
        checkedAt: nowIso,
        runner: {
          ...runnerHealth,
          cronSecretConfigured,
          lastSummary: {
            ok: runnerDetail["ok"] ?? null,
            ran: runnerDetail["ran"] ?? 0,
            failed: runnerDetail["failed"] ?? 0,
            skipped: runnerDetail["skipped"] ?? 0,
            remaining: runnerDetail["remaining"] ?? 0,
            durationMs: runnerDetail["durationMs"] ?? null,
            lastError: runnerDetail["lastError"]
              ? sanitizeDiagnosticError(runnerDetail["lastError"])
              : null,
          },
        },
        healthcheck: {
          ...hcConfig,
          lastPingAt: hcRow?.last_seen_at ?? null,
          lastPingOk: typeof hcDetail["ok"] === "boolean" ? hcDetail["ok"] : null,
          lastPingStatus: typeof hcDetail["status"] === "number" ? hcDetail["status"] : null,
          lastPingLatencyMs: typeof hcDetail["latencyMs"] === "number" ? hcDetail["latencyMs"] : null,
          lastPingError: hcDetail["error"] ? sanitizeDiagnosticError(hcDetail["error"]) : null,
          history: hcHistory.slice(0, 20),
        },
        heartbeats: safeHeartbeats,
        jobCounts,
        attentionJobs,
        logs: logs.slice(0, 80),
      },
      200,
      { "Cache-Control": "no-store" },
    );
  } catch (err) {
    console.error("[admin-health-logs] failed", sanitizeDiagnosticError(err));
    return jsonResponse({ error: "Health logs temporarily unavailable." }, 503);
  }
}

/** POST /api/admin/health/ping-healthcheck — sends a manual test ping to Healthchecks.io. */
export async function handleAdminHealthcheckPing(): Promise<Response> {
  const result = await pingHealthcheckIo({
    trigger: "manual",
    summary: "manual test ping from selliboo super-admin health workspace",
  });
  return jsonResponse(result, result.configured ? (result.ok ? 200 : 502) : 400, {
    "Cache-Control": "no-store",
  });
}

/** POST /api/admin/health/run-runner — triggers one safe manual runner tick from Super Admin UI. */
export async function handleAdminRunRunner(): Promise<Response> {
  const summary = await runSchedulerTick({ trigger: "manual" });
  return jsonResponse(summary, summary.ok ? 200 : 503, {
    "Cache-Control": "no-store",
  });
}
