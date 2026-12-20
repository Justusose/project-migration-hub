import { createHash, timingSafeEqual } from "node:crypto";
import type { SchedulerJob } from "../lib/scheduler";
import {
  HEALTHCHECK_TIMEOUT_MS,
  MAX_SCHEDULER_ATTEMPTS,
  RUNNER_BATCH_LIMIT,
  RUNNER_TIME_BUDGET_MS,
  appendHeartbeatHistory,
  computeRetryBackoffMs,
  getHealthcheckConfigSummary,
  sanitizeDiagnosticError,
  shouldRunMonitor,
  validateHealthcheckPingUrl,
  type HeartbeatHistoryEntry,
} from "./domains/scheduler/service";
import { runSchedulerJob } from "./scheduler-execution.server";
import { recoverScheduler, schedulerDb, type RecoverSchedulerOutcome } from "./scheduler-store.server";
import { runMonitor } from "./ops-alerts.server";
import { drainWebhookQueue, recoverStuckWebhookJobs } from "./webhook-reliability.server";

export type CronAuthResult =
  | { ok: true }
  | { ok: false; status: 401 | 503; error: string };

function sha256(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

/**
 * Constant-time Bearer token check against CRON_SECRET.
 * Hashing both sides guarantees equal buffer lengths for timingSafeEqual.
 * Never logs or echoes the secret value.
 */
export function verifyCronSecret(
  request: Request,
  secretOverride?: string | null,
): CronAuthResult {
  const configured = (secretOverride !== undefined ? secretOverride : process.env["CRON_SECRET"])?.trim();
  if (!configured) {
    return { ok: false, status: 503, error: "CRON_SECRET is not configured." };
  }
  const authHeader = (request.headers.get("authorization") ?? "").trim();
  const provided = authHeader.toLowerCase().startsWith("bearer ")
    ? authHeader.slice(7).trim()
    : "";
  if (!provided) {
    return { ok: false, status: 401, error: "Unauthorized scheduler runner request." };
  }
  const matches = timingSafeEqual(sha256(provided), sha256(configured));
  if (!matches) {
    return { ok: false, status: 401, error: "Unauthorized scheduler runner request." };
  }
  return { ok: true };
}

export interface HealthcheckPingResult {
  configured: boolean;
  ok: boolean;
  status: number | null;
  latencyMs: number | null;
  host: string | null;
  error: string | null;
}

/**
 * Pings Healthchecks.io (optional HEALTHCHECK_PING_URL) as a dead-man's switch.
 * Records sanitized ping history in scheduler_heartbeat['healthcheck_ping'].
 * Never logs or returns the full secret ping URL.
 */
export async function pingHealthcheckIo(options?: {
  trigger?: "runner" | "manual";
  failed?: boolean;
  summary?: string;
  pingUrlOverride?: string | null;
  fetchImpl?: typeof fetch;
  now?: () => number;
  persistHeartbeat?: boolean;
}): Promise<HealthcheckPingResult> {
  const rawUrl = options?.pingUrlOverride !== undefined ? options.pingUrlOverride : process.env["HEALTHCHECK_PING_URL"];
  const config = getHealthcheckConfigSummary(rawUrl);
  if (!config.configured) {
    return { configured: false, ok: false, status: null, latencyMs: null, host: null, error: null };
  }
  const validated = validateHealthcheckPingUrl(rawUrl);
  if (!validated.ok) {
    return {
      configured: true,
      ok: false,
      status: null,
      latencyMs: null,
      host: null,
      error: `Invalid Healthchecks.io URL (${validated.reason})`,
    };
  }

  const now = options?.now ?? Date.now;
  const fetchFn = options?.fetchImpl ?? globalThis.fetch;
  const targetUrl = options?.failed ? `${validated.url}/fail` : validated.url;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), HEALTHCHECK_TIMEOUT_MS);
  const startedAt = now();
  let result: HealthcheckPingResult;

  try {
    const res = await fetchFn(targetUrl, {
      method: options?.summary ? "POST" : "GET",
      headers: {
        "User-Agent": "selliboo-scheduler-runner/1.0",
        ...(options?.summary ? { "Content-Type": "text/plain; charset=utf-8" } : {}),
      },
      ...(options?.summary ? { body: sanitizeDiagnosticError(options.summary) } : {}),
      signal: controller.signal,
    });
    const latencyMs = Math.max(0, now() - startedAt);
    result = {
      configured: true,
      ok: res.ok,
      status: res.status,
      latencyMs,
      host: validated.host,
      error: res.ok ? null : `Ping responded with HTTP ${res.status}`,
    };
  } catch (err) {
    const latencyMs = Math.max(0, now() - startedAt);
    result = {
      configured: true,
      ok: false,
      status: null,
      latencyMs,
      host: validated.host,
      error: sanitizeDiagnosticError(err) || "Ping failed",
    };
  } finally {
    clearTimeout(timer);
  }

  if (options?.persistHeartbeat !== false) {
    try {
      const db = schedulerDb();
      const { data: existing } = await db
        .from("scheduler_heartbeat")
        .select("detail")
        .eq("id", "healthcheck_ping")
        .maybeSingle();
      const existingDetail =
        existing?.detail && typeof existing.detail === "object"
          ? (existing.detail as Record<string, unknown>)
          : {};
      const entry: HeartbeatHistoryEntry = {
        at: new Date(now()).toISOString(),
        ok: result.ok,
        trigger: options?.trigger ?? "runner",
        durationMs: result.latencyMs ?? 0,
        httpStatus: result.status,
        error: result.error,
      };
      await db.from("scheduler_heartbeat").upsert({
        id: "healthcheck_ping",
        last_seen_at: entry.at,
        detail: {
          ok: result.ok,
          host: result.host,
          status: result.status,
          latencyMs: result.latencyMs,
          error: result.error,
          trigger: entry.trigger,
          history: appendHeartbeatHistory(existingDetail["history"], entry),
        },
      });
    } catch {
      // Never fail a ping result or runner tick if heartbeat persistence throws
    }
  }

  return result;
}

export interface SchedulerRunnerSummary {
  ok: boolean;
  ran: number;
  failed: number;
  skipped: number;
  remaining: number;
  durationMs: number;
  timeBudgetExceeded: boolean;
  drain: { ok: boolean; recovered: number; processed: number; completed: number; deadLettered: number; error: string | null };
  recovered: RecoverSchedulerOutcome;
  monitorRan: boolean;
  healthcheck: HealthcheckPingResult;
}

export interface SchedulerRunnerDeps {
  db: ReturnType<typeof schedulerDb>;
  executeJob: (id: string, revision: number) => Promise<{ status: string; retryable?: boolean; error?: string }>;
  drainWebhooks: () => Promise<{ recovered: number; processed: number; completed: number; deadLettered: number }>;
  recover: (nowMs: number) => Promise<RecoverSchedulerOutcome>;
  runOpsMonitor: () => Promise<unknown>;
  pingHealthcheck: (input: { trigger: "runner"; failed: boolean; summary: string }) => Promise<HealthcheckPingResult>;
  now: () => number;
}

function defaultDeps(): SchedulerRunnerDeps {
  return {
    db: schedulerDb(),
    executeJob: (id, revision) => runSchedulerJob(id, revision),
    drainWebhooks: async () => {
      const recovered = await recoverStuckWebhookJobs();
      const drained = await drainWebhookQueue({
        limit: 25,
        trigger: "cron",
        recoverStuck: false,
        recoveredCountOverride: recovered.recoveredIds.length,
        maxDurationMs: 10_000,
      });
      return {
        recovered: recovered.recoveredIds.length,
        processed: drained.processed,
        completed: drained.completed,
        deadLettered: drained.deadLettered,
      };
    },
    recover: (nowMs) => recoverScheduler(nowMs),
    runOpsMonitor: () => runMonitor(),
    pingHealthcheck: (input) => pingHealthcheckIo(input),
    now: () => Date.now(),
  };
}

/**
 * Handles an explicitly retryable failure ONLY if the job has not started processing
 * (status is still `scheduled`). Any job that already started (`processing`) or returned
 * a provider ID / thrown error is left untouched so it cannot be auto-resent.
 */
async function handlePreStartRetryableFailure(
  db: ReturnType<typeof schedulerDb>,
  job: Pick<SchedulerJob, "id" | "attempts" | "status" | "provider_id">,
  rawError: unknown,
  nowMs: number,
): Promise<"retried" | "failed"> {
  const safeError = sanitizeDiagnosticError(rawError) || "Job execution failed";
  const nextAttemptCount = Math.max(1, (job.attempts ?? 0) + 1);
  if (job.provider_id) {
    return "failed";
  }
  if (nextAttemptCount < MAX_SCHEDULER_ATTEMPTS) {
    const nextRunAt = new Date(nowMs + computeRetryBackoffMs(nextAttemptCount)).toISOString();
    await db
      .from("scheduler_jobs")
      .update({
        status: "scheduled",
        run_at: nextRunAt,
        attempts: nextAttemptCount,
        lease_until: null,
        lease_token: null,
        last_error: `${safeError} (retry ${nextAttemptCount}/${MAX_SCHEDULER_ATTEMPTS})`,
      })
      .eq("id", job.id)
      .eq("status", "scheduled");
    return "retried";
  }
  await db
    .from("scheduler_jobs")
    .update({
      status: "failed",
      attempts: nextAttemptCount,
      lease_until: null,
      lease_token: null,
      last_error: safeError,
    })
    .eq("id", job.id)
    .eq("status", "scheduled");
  return "failed";
}

/**
 * One self-hosted scheduler tick:
 * 1. Selects due `scheduled` jobs (`run_at <= now()`), oldest first, up to `batchLimit`.
 * 2. Executes each through atomic claim + `runSchedulerJob`, respecting `timeBudgetMs`.
 *    - If a job throws after starting, leave it alone so `recoverScheduler` marks it
 *      `unknown` once its lease expires (never auto-requeue or double-send).
 * 3. Drains the webhook queue.
 * 4. Recovers stuck `processing` jobs by marking them `unknown` for manual review.
 * 5. Runs ops health monitor at most once every 5 minutes (DB timestamp in `scheduler_heartbeat`).
 * 6. Writes `scheduler_heartbeat['runner']` with summary & rolling log history.
 * 7. Pings Healthchecks.io (optional dead-man's switch).
 */
export async function runSchedulerTick(options?: {
  trigger?: "cron" | "manual";
  batchLimit?: number;
  timeBudgetMs?: number;
  deps?: Partial<SchedulerRunnerDeps>;
}): Promise<SchedulerRunnerSummary> {
  const overrides = options?.deps;
  const lazyDefaults = overrides?.db ? null : defaultDeps();
  const deps: SchedulerRunnerDeps = {
    db: overrides?.db ?? lazyDefaults!.db,
    executeJob: overrides?.executeJob ?? ((id, revision) => runSchedulerJob(id, revision)),
    drainWebhooks:
      overrides?.drainWebhooks ??
      (async () => {
        const recovered = await recoverStuckWebhookJobs();
        const drained = await drainWebhookQueue({
          limit: 25,
          trigger: "cron",
          recoverStuck: false,
          recoveredCountOverride: recovered.recoveredIds.length,
          maxDurationMs: 10_000,
        });
        return {
          recovered: recovered.recoveredIds.length,
          processed: drained.processed,
          completed: drained.completed,
          deadLettered: drained.deadLettered,
        };
      }),
    recover: overrides?.recover ?? ((nowMs) => recoverScheduler(nowMs)),
    runOpsMonitor: overrides?.runOpsMonitor ?? (() => runMonitor()),
    pingHealthcheck: overrides?.pingHealthcheck ?? ((input) => pingHealthcheckIo(input)),
    now: overrides?.now ?? (() => Date.now()),
  };
  const startedMs = deps.now();
  const nowIso = new Date(startedMs).toISOString();
  const batchLimit = Math.max(1, Math.min(100, options?.batchLimit ?? RUNNER_BATCH_LIMIT));
  const timeBudgetMs = Math.max(50, options?.timeBudgetMs ?? RUNNER_TIME_BUDGET_MS);
  const trigger = options?.trigger ?? "cron";

  let ran = 0;
  let failed = 0;
  let skipped = 0;
  let remaining = 0;
  let timeBudgetExceeded = false;
  let runnerFatalError: string | null = null;
  let lastJobError: string | null = null;

  // 1. Select due jobs oldest-first with batchLimit (+1 peek to detect remaining)
  try {
    const dueRes = await deps.db
      .from("scheduler_jobs")
      .select("id, revision, attempts, status, run_at, provider_id")
      .eq("status", "scheduled")
      .lte("run_at", nowIso)
      .order("run_at", { ascending: true })
      .limit(batchLimit + 1);

    if (dueRes.error) {
      throw new Error(dueRes.error.message);
    }

    const dueRows = (dueRes.data ?? []) as Array<
      Pick<SchedulerJob, "id" | "revision" | "attempts" | "status" | "run_at" | "provider_id">
    >;
    const batch = dueRows.slice(0, batchLimit);
    remaining = Math.max(0, dueRows.length - batch.length);

    // 2. Execute each job through atomic claim; never let one failure stop the rest
    for (let i = 0; i < batch.length; i++) {
      if (deps.now() - startedMs >= timeBudgetMs) {
        timeBudgetExceeded = true;
        remaining += batch.length - i;
        break;
      }
      const job = batch[i]!;
      try {
        const result = await deps.executeJob(job.id, job.revision);
        if (result.status === "not_claimed") {
          skipped++;
          continue;
        }
        ran++;
        if (result.status === "failed" && result.retryable === true) {
          failed++;
          lastJobError = sanitizeDiagnosticError(result.error ?? "Job failed");
          await handlePreStartRetryableFailure(deps.db, job, result.error ?? "Job failed", deps.now());
        }
      } catch (err) {
        // Leave any job that threw alone: it may already have claimed/started or posted.
        // Its lease will expire and recoverScheduler will mark it `unknown` for manual review.
        failed++;
        lastJobError = sanitizeDiagnosticError(err) || "Job execution error";
      }
    }
  } catch (err) {
    runnerFatalError = sanitizeDiagnosticError(err);
  }

  // 3. Drain webhook queue (reuses existing drain logic)
  let drain: SchedulerRunnerSummary["drain"] = {
    ok: true,
    recovered: 0,
    processed: 0,
    completed: 0,
    deadLettered: 0,
    error: null,
  };
  if (deps.now() - startedMs < timeBudgetMs) {
    try {
      const drained = await deps.drainWebhooks();
      drain = { ok: true, ...drained, error: null };
    } catch (err) {
      drain = {
        ok: false,
        recovered: 0,
        processed: 0,
        completed: 0,
        deadLettered: 0,
        error: sanitizeDiagnosticError(err),
      };
    }
  } else {
    timeBudgetExceeded = true;
  }

  // 4. Recover stuck `processing` jobs past their lease timeout
  let recovered: RecoverSchedulerOutcome = { requeued: 0, failed: 0, markedUnknown: 0, redispatched: 0 };
  if (deps.now() - startedMs < timeBudgetMs) {
    try {
      recovered = await deps.recover(deps.now());
    } catch {
      // Heartbeat still records runner tick
    }
  } else {
    timeBudgetExceeded = true;
  }

  // 5. Run ops health monitor at most once every 5 minutes (DB timestamp, never in-memory)
  let monitorRan = false;
  if (deps.now() - startedMs < timeBudgetMs) {
    try {
      const { data: monitorHb } = await deps.db
        .from("scheduler_heartbeat")
        .select("last_seen_at")
        .eq("id", "monitor")
        .maybeSingle();
      if (shouldRunMonitor(monitorHb?.last_seen_at, deps.now())) {
        await deps.runOpsMonitor();
        monitorRan = true;
        await deps.db.from("scheduler_heartbeat").upsert({
          id: "monitor",
          last_seen_at: new Date(deps.now()).toISOString(),
          detail: { trigger },
        });
      }
    } catch {
      // Non-fatal: runner still records its own heartbeat
    }
  }

  const finishedMs = deps.now();
  const durationMs = Math.max(0, finishedMs - startedMs);
  const overallOk = !runnerFatalError;

  // 6. Write runner heartbeat row with rolling sanitized history on every run
  try {
    const { data: existingRunner } = await deps.db
      .from("scheduler_heartbeat")
      .select("detail")
      .eq("id", "runner")
      .maybeSingle();
    const existingDetail =
      existingRunner?.detail && typeof existingRunner.detail === "object"
        ? (existingRunner.detail as Record<string, unknown>)
        : {};
    const entry: HeartbeatHistoryEntry = {
      at: new Date(finishedMs).toISOString(),
      ok: overallOk,
      trigger,
      ran,
      failed,
      skipped,
      remaining,
      durationMs,
      drainProcessed: drain.processed,
      recovered: recovered.requeued + recovered.failed + recovered.markedUnknown,
      monitorRan,
      error: runnerFatalError ?? drain.error ?? lastJobError,
    };
    await deps.db.from("scheduler_heartbeat").upsert({
      id: "runner",
      last_seen_at: entry.at,
      detail: {
        ok: overallOk,
        ran,
        failed,
        skipped,
        remaining,
        durationMs,
        timeBudgetExceeded,
        drain,
        recovered,
        monitorRan,
        trigger,
        lastError: runnerFatalError ?? drain.error ?? lastJobError,
        history: appendHeartbeatHistory(existingDetail["history"], entry),
      },
    });
  } catch {
    // Heartbeat write failure shouldn't mask the runner summary
  }

  // 7. Ping Healthchecks.io (optional dead-man's switch)
  const healthcheck = await deps.pingHealthcheck({
    trigger: "runner",
    failed: !overallOk,
    summary: `ran=${ran} failed=${failed} skipped=${skipped} remaining=${remaining} drain=${drain.processed} recovered=${recovered.requeued} ms=${durationMs}`,
  });

  return {
    ok: overallOk,
    ran,
    failed,
    skipped,
    remaining,
    durationMs,
    timeBudgetExceeded,
    drain,
    recovered,
    monitorRan,
    healthcheck,
  };
}
