import { describe, expect, it, vi } from "vitest";
import {
  MAX_SCHEDULER_ATTEMPTS,
  computeRetryBackoffMs,
  evaluateRunnerHealth,
  getHealthcheckConfigSummary,
  sanitizeDiagnosticError,
  shouldRunMonitor,
  validateHealthcheckPingUrl,
} from "../server/domains/scheduler/service";
import {
  pingHealthcheckIo,
  runSchedulerTick,
  verifyCronSecret,
} from "../server/scheduler-runner.server";
import { handleInternalSchedulerRun } from "../server/domains/scheduler/handlers";

type FakeJob = {
  id: string;
  revision: number;
  attempts: number;
  status: string;
  run_at: string;
  provider_id: string | null;
  lease_token: string | null;
  lease_until: string | null;
  last_error: string | null;
};

type FakeHeartbeat = { id: string; last_seen_at: string; detail: Record<string, unknown> };

function createFakeDb(initialJobs: FakeJob[] = [], initialHeartbeats: FakeHeartbeat[] = []) {
  const jobs = new Map<string, FakeJob>(initialJobs.map((j) => [j.id, { ...j }]));
  const heartbeats = new Map<string, FakeHeartbeat>(
    initialHeartbeats.map((h) => [h.id, { ...h, detail: { ...h.detail } }]),
  );

  const db = {
    from(table: string) {
      if (table === "scheduler_jobs") {
        const eqFilters: Array<[keyof FakeJob, unknown]> = [];
        const inFilters: Array<[keyof FakeJob, unknown[]]> = [];
        const lteFilters: Array<[keyof FakeJob, string]> = [];
        let ascKey: keyof FakeJob | null = null;
        let rowLimit = 1000;
        let pendingUpdate: Partial<FakeJob> | null = null;

        const applyFilters = () =>
          [...jobs.values()].filter((row) => {
            for (const [k, v] of eqFilters) if (row[k] !== v) return false;
            for (const [k, vals] of inFilters) if (!vals.includes(row[k])) return false;
            for (const [k, max] of lteFilters) {
              const val = String(row[k] ?? "");
              if (val > max) return false;
            }
            return true;
          });

        const builder = {
          select() {
            return builder;
          },
          update(patch: Partial<FakeJob>) {
            pendingUpdate = patch;
            return builder;
          },
          eq(k: keyof FakeJob, v: unknown) {
            eqFilters.push([k, v]);
            return builder;
          },
          in(k: keyof FakeJob, vals: unknown[]) {
            inFilters.push([k, vals]);
            return builder;
          },
          lte(k: keyof FakeJob, v: string) {
            lteFilters.push([k, v]);
            return builder;
          },
          order(k: keyof FakeJob) {
            ascKey = k;
            return builder;
          },
          limit(n: number) {
            rowLimit = n;
            return builder;
          },
          then(resolve: (value: { data: FakeJob[]; error: null }) => unknown) {
            const matched = applyFilters();
            if (pendingUpdate) {
              for (const row of matched) Object.assign(row, pendingUpdate);
              return Promise.resolve({ data: matched, error: null }).then(resolve);
            }
            if (ascKey) {
              const key = ascKey;
              matched.sort((a, b) => String(a[key] ?? "").localeCompare(String(b[key] ?? "")));
            }
            return Promise.resolve({ data: matched.slice(0, rowLimit), error: null }).then(resolve);
          },
        };
        return builder;
      }

      if (table === "scheduler_heartbeat") {
        let eqId: string | null = null;
        return {
          select() {
            return this;
          },
          eq(_k: string, v: string) {
            eqId = v;
            return this;
          },
          maybeSingle: async () => ({
            data: eqId ? (heartbeats.get(eqId) ?? null) : null,
            error: null,
          }),
          upsert: async (row: FakeHeartbeat) => {
            heartbeats.set(row.id, { ...row, detail: { ...(row.detail ?? {}) } });
            return { data: row, error: null };
          },
        };
      }

      throw new Error(`Unexpected table ${table}`);
    },
  };

  return {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    db: db as any,
    jobs,
    heartbeats,
  };
}

describe("scheduler runner auth", () => {
  it("returns 503 when CRON_SECRET is unset", () => {
    const req = new Request("https://www.selliboo.com.ng/api/internal/scheduler/run");
    expect(verifyCronSecret(req, "")).toEqual({
      ok: false,
      status: 503,
      error: "CRON_SECRET is not configured.",
    });
  });

  it("returns 401 when Authorization header is missing or wrong", () => {
    const noHeader = new Request("https://www.selliboo.com.ng/api/internal/scheduler/run");
    expect(verifyCronSecret(noHeader, "super-secret").ok).toBe(false);
    expect(verifyCronSecret(noHeader, "super-secret")).toMatchObject({ status: 401 });

    const wrong = new Request("https://www.selliboo.com.ng/api/internal/scheduler/run", {
      headers: { Authorization: "Bearer wrong-secret" },
    });
    expect(verifyCronSecret(wrong, "super-secret")).toMatchObject({ status: 401 });
  });

  it("accepts the exact Bearer CRON_SECRET", () => {
    const ok = new Request("https://www.selliboo.com.ng/api/internal/scheduler/run", {
      headers: { Authorization: "Bearer exact-secret-123" },
    });
    expect(verifyCronSecret(ok, "exact-secret-123")).toEqual({ ok: true });
  });

  it("handler returns 503 without CRON_SECRET and 401 for bad header", async () => {
    const prev = process.env["CRON_SECRET"];
    try {
      delete process.env["CRON_SECRET"];
      const res503 = await handleInternalSchedulerRun(
        new Request("https://www.selliboo.com.ng/api/internal/scheduler/run", { method: "POST" }),
      );
      expect(res503.status).toBe(503);

      process.env["CRON_SECRET"] = "live-test-secret";
      const res401 = await handleInternalSchedulerRun(
        new Request("https://www.selliboo.com.ng/api/internal/scheduler/run", {
          method: "POST",
          headers: { Authorization: "Bearer bad" },
        }),
      );
      expect(res401.status).toBe(401);
    } finally {
      if (prev === undefined) delete process.env["CRON_SECRET"];
      else process.env["CRON_SECRET"] = prev;
    }
  });
});

describe("scheduler runner rules", () => {
  it("computes exponential backoff 1m, 5m, 15m", () => {
    expect(computeRetryBackoffMs(1)).toBe(60_000);
    expect(computeRetryBackoffMs(2)).toBe(300_000);
    expect(computeRetryBackoffMs(3)).toBe(900_000);
    expect(computeRetryBackoffMs(9)).toBe(900_000);
  });

  it("evaluates runner health (< 3m healthy, >= 3m degraded, missing)", () => {
    const now = Date.parse("2026-12-20T12:00:00Z");
    expect(evaluateRunnerHealth(null, now).status).toBe("missing");
    expect(evaluateRunnerHealth("2026-12-20T11:58:00Z", now).status).toBe("healthy");
    expect(evaluateRunnerHealth("2026-12-20T11:56:00Z", now).status).toBe("degraded");
  });

  it("gates ops health monitor to at most once every 5 minutes", () => {
    const now = Date.parse("2026-12-20T12:00:00Z");
    expect(shouldRunMonitor(null, now)).toBe(true);
    expect(shouldRunMonitor("2026-12-20T11:57:00Z", now)).toBe(false);
    expect(shouldRunMonitor("2026-12-20T11:54:59Z", now)).toBe(true);
  });

  it("validates Healthchecks.io ping URLs against SSRF", () => {
    expect(validateHealthcheckPingUrl("")).toEqual({ ok: false, reason: "not_configured" });
    expect(validateHealthcheckPingUrl("http://hc-ping.com/abc").ok).toBe(false);
    expect(validateHealthcheckPingUrl("https://localhost/abc").ok).toBe(false);
    expect(validateHealthcheckPingUrl("https://127.0.0.1/abc").ok).toBe(false);
    expect(validateHealthcheckPingUrl("https://169.254.169.254/latest/meta-data").ok).toBe(false);
    expect(validateHealthcheckPingUrl("https://user:pass@hc-ping.com/abc").ok).toBe(false);
    expect(validateHealthcheckPingUrl("https://hc-ping.com/12345/")).toEqual({
      ok: true,
      url: "https://hc-ping.com/12345",
      host: "hc-ping.com",
    });
    expect(getHealthcheckConfigSummary("https://hc-ping.com/secret-uuid")).toEqual({
      configured: true,
      valid: true,
      host: "hc-ping.com",
      reason: null,
    });
  });

  it("redacts tokens and query URLs from diagnostic errors", () => {
    const msg = sanitizeDiagnosticError(
      "Failed with Bearer abc.def.ghi on https://hc-ping.com/u?token=secret123",
    );
    expect(msg).not.toContain("abc.def.ghi");
    expect(msg).not.toContain("secret123");
    expect(msg).toContain("Bearer [redacted]");
  });
});

describe("runSchedulerTick orchestration", () => {
  const baseNow = Date.parse("2026-12-20T12:00:00Z");

  const makeJob = (id: string, runAt: string, status = "scheduled", attempts = 0): FakeJob => ({
    id,
    revision: 1,
    attempts,
    status,
    run_at: runAt,
    provider_id: null,
    lease_token: null,
    lease_until: null,
    last_error: null,
  });

  it("selects only due scheduled jobs oldest-first and respects batchLimit", async () => {
    const { db } = createFakeDb([
      makeJob("due-2", "2026-12-20T11:55:00Z"),
      makeJob("due-1", "2026-12-20T11:50:00Z"),
      makeJob("due-3", "2026-12-20T11:58:00Z"),
      makeJob("future", "2026-12-20T12:10:00Z"),
      makeJob("paused", "2026-12-20T11:00:00Z", "paused"),
    ]);
    const executed: string[] = [];
    const drainWebhooks = vi.fn(async () => ({ recovered: 0, processed: 2, completed: 2, deadLettered: 0 }));
    const recover = vi.fn(async () => ({ requeued: 0, failed: 0, markedUnknown: 0, redispatched: 0 }));
    const runOpsMonitor = vi.fn(async () => ({}));
    const pingHealthcheck = vi.fn(async () => ({
      configured: false,
      ok: false,
      status: null,
      latencyMs: null,
      host: null,
      error: null,
    }));

    const summary = await runSchedulerTick({
      batchLimit: 2,
      deps: {
        db,
        now: () => baseNow,
        executeJob: async (id) => {
          executed.push(id);
          return { status: "succeeded" };
        },
        drainWebhooks,
        recover,
        runOpsMonitor,
        pingHealthcheck,
      },
    });

    expect(executed).toEqual(["due-1", "due-2"]);
    expect(summary.ran).toBe(2);
    expect(summary.remaining).toBe(1);
    expect(drainWebhooks).toHaveBeenCalledTimes(1);
    expect(recover).toHaveBeenCalledTimes(1);
    expect(runOpsMonitor).toHaveBeenCalledTimes(1);
    expect(pingHealthcheck).toHaveBeenCalledTimes(1);
  });

  it("prevents double execution under concurrent overlapping invocations via atomic claim", async () => {
    const { db, jobs } = createFakeDb([makeJob("job-1", "2026-12-20T11:55:00Z")]);
    const sideEffect = vi.fn();

    const atomicExec = async (id: string) => {
      const row = jobs.get(id);
      if (!row || row.status !== "scheduled") return { status: "not_claimed" };
      row.status = "processing";
      sideEffect(id);
      await Promise.resolve();
      row.status = "succeeded";
      return { status: "succeeded" };
    };

    const commonDeps = {
      db,
      now: () => baseNow,
      executeJob: atomicExec,
      drainWebhooks: async () => ({ recovered: 0, processed: 0, completed: 0, deadLettered: 0 }),
      recover: async () => ({ requeued: 0, failed: 0, markedUnknown: 0, redispatched: 0 }),
      runOpsMonitor: async () => ({}),
      pingHealthcheck: async () => ({
        configured: false,
        ok: false,
        status: null,
        latencyMs: null,
        host: null,
        error: null,
      }),
    };

    const [a, b] = await Promise.all([
      runSchedulerTick({ deps: commonDeps }),
      runSchedulerTick({ deps: commonDeps }),
    ]);

    expect(sideEffect).toHaveBeenCalledTimes(1);
    expect(a.ran + b.ran).toBe(1);
    expect(a.skipped + b.skipped).toBeLessThanOrEqual(1);
  });

  it("stops starting new jobs when the time budget is exceeded", async () => {
    const { db } = createFakeDb([
      makeJob("j1", "2026-12-20T11:50:00Z"),
      makeJob("j2", "2026-12-20T11:51:00Z"),
      makeJob("j3", "2026-12-20T11:52:00Z"),
    ]);
    let clock = baseNow;
    const executed: string[] = [];

    const summary = await runSchedulerTick({
      timeBudgetMs: 100,
      deps: {
        db,
        now: () => clock,
        executeJob: async (id) => {
          executed.push(id);
          clock += 120;
          return { status: "succeeded" };
        },
        drainWebhooks: async () => ({ recovered: 0, processed: 0, completed: 0, deadLettered: 0 }),
        recover: async () => ({ requeued: 0, failed: 0, markedUnknown: 0, redispatched: 0 }),
        runOpsMonitor: async () => ({}),
        pingHealthcheck: async () => ({
          configured: false,
          ok: false,
          status: null,
          latencyMs: null,
          host: null,
          error: null,
        }),
      },
    });

    expect(executed).toEqual(["j1"]);
    expect(summary.timeBudgetExceeded).toBe(true);
    expect(summary.remaining).toBe(2);
  });

  it("leaves jobs that threw alone so lease expiry marks them unknown, while isolating failures and handling pre-start retryable failures", async () => {
    const { db, jobs } = createFakeDb([
      makeJob("threw-after-start", "2026-12-20T11:50:00Z", "scheduled", 0),
      makeJob("prestart-retry", "2026-12-20T11:50:30Z", "scheduled", 0),
      makeJob("exhausted", "2026-12-20T11:51:00Z", "scheduled", MAX_SCHEDULER_ATTEMPTS - 1),
      makeJob("good-job", "2026-12-20T11:52:00Z", "scheduled", 0),
    ]);

    const summary = await runSchedulerTick({
      deps: {
        db,
        now: () => baseNow,
        executeJob: async (id) => {
          const row = jobs.get(id);
          if (id === "threw-after-start") {
            // Simulate claim succeeding and post going out, then DB save throwing.
            if (row) row.status = "processing";
            throw new Error("database write failed after send");
          }
          if (id === "prestart-retry") {
            // Explicit pre-start retryable failure before status ever became processing.
            return { status: "failed", retryable: true, error: "temporary preflight error" };
          }
          if (id === "exhausted") {
            return { status: "failed", retryable: true, error: "permanent failure" };
          }
          if (row) row.status = "succeeded";
          return { status: "succeeded" };
        },
        drainWebhooks: async () => ({ recovered: 0, processed: 0, completed: 0, deadLettered: 0 }),
        recover: async () => ({ requeued: 0, failed: 0, markedUnknown: 0, redispatched: 0 }),
        runOpsMonitor: async () => ({}),
        pingHealthcheck: async () => ({
          configured: false,
          ok: false,
          status: null,
          latencyMs: null,
          host: null,
          error: null,
        }),
      },
    });

    expect(summary.failed).toBe(3);
    expect(summary.ran).toBe(3); // prestart-retry + exhausted + good-job returned cleanly; threw-after-start threw
    // Job that threw after starting MUST remain processing (not re-queued!) until lease expiry marks it unknown.
    expect(jobs.get("threw-after-start")?.status).toBe("processing");
    expect(jobs.get("threw-after-start")?.run_at).toBe("2026-12-20T11:50:00Z");
    expect(jobs.get("threw-after-start")?.attempts).toBe(0);
    // Explicit pre-start retryable failure (status still scheduled) backs off normally.
    expect(jobs.get("prestart-retry")?.status).toBe("scheduled");
    expect(jobs.get("prestart-retry")?.attempts).toBe(1);
    expect(jobs.get("prestart-retry")?.run_at).toBe(new Date(baseNow + 60_000).toISOString());
    expect(jobs.get("exhausted")?.status).toBe("failed");
    expect(jobs.get("exhausted")?.last_error).toContain("permanent failure");
    expect(jobs.get("good-job")?.status).toBe("succeeded");
  });

  it("never re-queues a job that returned failed if its DB status is already processing", async () => {
    const { db, jobs } = createFakeDb([
      makeJob("started-then-failed", "2026-12-20T11:50:00Z", "scheduled", 0),
    ]);

    await runSchedulerTick({
      deps: {
        db,
        now: () => baseNow,
        executeJob: async (id) => {
          const row = jobs.get(id);
          if (row) row.status = "processing";
          return { status: "failed", retryable: true, error: "post-claim error" };
        },
        drainWebhooks: async () => ({ recovered: 0, processed: 0, completed: 0, deadLettered: 0 }),
        recover: async () => ({ requeued: 0, failed: 0, markedUnknown: 0, redispatched: 0 }),
        runOpsMonitor: async () => ({}),
        pingHealthcheck: async () => ({
          configured: false,
          ok: false,
          status: null,
          latencyMs: null,
          host: null,
          error: null,
        }),
      },
    });

    expect(jobs.get("started-then-failed")?.status).toBe("processing");
    expect(jobs.get("started-then-failed")?.run_at).toBe("2026-12-20T11:50:00Z");
  });

  it("runs ops health monitor at most once every 5 minutes using DB heartbeat", async () => {
    const { db, heartbeats } = createFakeDb([], [
      { id: "monitor", last_seen_at: "2026-12-20T11:58:00Z", detail: {} },
    ]);
    const runOpsMonitor = vi.fn(async () => ({}));

    const summary = await runSchedulerTick({
      deps: {
        db,
        now: () => baseNow,
        executeJob: async () => ({ status: "succeeded" }),
        drainWebhooks: async () => ({ recovered: 0, processed: 0, completed: 0, deadLettered: 0 }),
        recover: async () => ({ requeued: 0, failed: 0, markedUnknown: 0, redispatched: 0 }),
        runOpsMonitor,
        pingHealthcheck: async () => ({
          configured: false,
          ok: false,
          status: null,
          latencyMs: null,
          host: null,
          error: null,
        }),
      },
    });

    expect(runOpsMonitor).not.toHaveBeenCalled();
    expect(summary.monitorRan).toBe(false);
    expect(heartbeats.get("runner")?.last_seen_at).toBe(new Date(baseNow).toISOString());
  });
});

describe("pingHealthcheckIo", () => {
  it("returns configured: false when HEALTHCHECK_PING_URL is unset", async () => {
    const res = await pingHealthcheckIo({ pingUrlOverride: "", persistHeartbeat: false });
    expect(res).toMatchObject({ configured: false, ok: false });
  });

  it("pings /fail suffix when runner tick reports fatal failure", async () => {
    const calls: string[] = [];
    const res = await pingHealthcheckIo({
      pingUrlOverride: "https://hc-ping.com/test-check",
      failed: true,
      summary: "fatal error",
      persistHeartbeat: false,
      fetchImpl: async (url) => {
        calls.push(String(url));
        return new Response("OK", { status: 200 });
      },
    });
    expect(calls).toEqual(["https://hc-ping.com/test-check/fail"]);
    expect(res).toMatchObject({ configured: true, ok: true, status: 200, host: "hc-ping.com" });
  });

  it("handles unreachable Healthchecks.io ping non-fatally", async () => {
    const res = await pingHealthcheckIo({
      pingUrlOverride: "https://hc-ping.com/test-check",
      persistHeartbeat: false,
      fetchImpl: async () => {
        throw new Error("network down");
      },
    });
    expect(res.configured).toBe(true);
    expect(res.ok).toBe(false);
    expect(res.error).toContain("network down");
  });
});
