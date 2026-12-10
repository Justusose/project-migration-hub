import { afterEach, describe, expect, it } from "vitest";
import { planAlerts, publicReadiness, shouldNotify } from "@/lib/health";
import { runHealthChecks, setHealthSourcesForTests, type HealthSources } from "@/server/health.server";

const healthy: HealthSources = {
  pingDatabase: async () => undefined,
  queue: async () => ({ backlog: 0, oldestPendingAgeSeconds: null, expiredLeases: 0, deadLetters24h: 0 }),
  scheduler: async () => ({ heartbeatAgeSeconds: 60, overdueJobs: 0 }),
  providerStats: async () => ({}),
  unknownRefunds: async () => 0,
  expiringTokens: async () => ({ meta: { soon: 0, expired: 0 }, tiktok: { soon: 0, expired: 0 } }),
};
afterEach(() => setHealthSourcesForTests(null));

describe("readiness", () => {
  it("is ready when everything is healthy", async () => {
    setHealthSourcesForTests(healthy);
    expect(publicReadiness(await runHealthChecks()).status).toBe("ready");
  });

  it("reports down with 503 when the database is unavailable", async () => {
    setHealthSourcesForTests({ ...healthy, pingDatabase: async () => { throw new Error("ECONNREFUSED db.internal:5432 password=x"); } });
    const r = publicReadiness(await runHealthChecks());
    expect(r.status).toBe("down");
    expect(r.httpStatus).toBe(503);
    const body = JSON.stringify({ status: r.status, checks: r.checks });
    expect(body).not.toMatch(/ECONNREFUSED|5432|password|internal/);
  });

  it("reports degraded when the worker has stalled", async () => {
    setHealthSourcesForTests({
      ...healthy,
      scheduler: async () => ({ heartbeatAgeSeconds: 3 * 3600, overdueJobs: 4 }),
      queue: async () => ({ backlog: 12, oldestPendingAgeSeconds: 30 * 60, expiredLeases: 1, deadLetters24h: 0 }),
    });
    const results = await runHealthChecks();
    const r = publicReadiness(results);
    expect(r.status).toBe("degraded");
    expect(r.checks.scheduler).toBe("degraded");
    expect(r.checks.queue).toBe("degraded");
    expect(Object.keys(r.checks).sort()).toEqual(["database", "meta", "payments", "queue", "scheduler", "tiktok"]);
  });

  it("flags a failing provider separately from the app", async () => {
    setHealthSourcesForTests({ ...healthy, providerStats: async () => ({ paystack: { calls: 10, errors: 8, lastErrorStatus: 502 } }) });
    const r = publicReadiness(await runHealthChecks());
    expect(r.checks.payments).toBe("down");
    expect(r.checks.database).toBe("ok");
  });
});

describe("alerts", () => {
  it("opens one alert per failing check, refreshes existing ones and resolves recovered ones", () => {
    const plan = planAlerts(
      [
        { area: "scheduler", key: "scheduler", status: "degraded", summary: "x" },
        { area: "queue", key: "queue", status: "degraded", summary: "y" },
        { area: "database", key: "database", status: "ok", summary: "z" },
      ],
      [
        { id: "a1", check_key: "queue", severity: "warning", last_notified_at: null },
        { id: "a2", check_key: "database", severity: "critical", last_notified_at: null },
      ],
    );
    expect(plan.open.map((r) => r.key)).toEqual(["scheduler"]);
    expect(plan.touch.map((t) => t.id)).toEqual(["a1"]);
    expect(plan.resolve.map((a) => a.id)).toEqual(["a2"]);
  });

  it("emails at most once per hour per alert", () => {
    const now = Date.parse("2026-12-10T12:00:00Z");
    expect(shouldNotify(null, now)).toBe(true);
    expect(shouldNotify("2026-12-10T11:30:00Z", now)).toBe(false);
    expect(shouldNotify("2026-12-10T10:59:00Z", now)).toBe(true);
  });
});
