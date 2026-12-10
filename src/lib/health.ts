/** Pure health rules: thresholds, status evaluation, public redaction and alert decisions. */
export type HealthStatus = "ok" | "degraded" | "down";
export type HealthArea = "database" | "queue" | "scheduler" | "payments" | "meta" | "tiktok";
export const HEALTH_AREAS: readonly HealthArea[] = ["database", "queue", "scheduler", "payments", "meta", "tiktok"];

export const THRESHOLDS = {
  dbSlowMs: 500,
  queueStalledSeconds: 10 * 60,
  queueBacklogWarn: 500,
  schedulerHeartbeatStaleSeconds: 2 * 3600,
  schedulerOverdueSeconds: 15 * 60,
  providerErrorRateWarn: 0.2,
  providerErrorRateDown: 0.6,
  providerMinCalls: 5,
  unknownRefundHours: 24,
  tokenExpiryWarnDays: 7,
  checkTimeoutMs: 3000,
  notifyEveryMinutes: 60,
} as const;

export interface CheckResult {
  area: HealthArea;
  key: string; // stable id used to de-duplicate alerts
  status: HealthStatus;
  summary: string; // admin-facing, never shown publicly
  latencyMs?: number;
  metrics?: Record<string, number | string | null>;
}

const worst = (a: HealthStatus, b: HealthStatus): HealthStatus =>
  a === "down" || b === "down" ? "down" : a === "degraded" || b === "degraded" ? "degraded" : "ok";

export function evaluateDatabase(i: { latencyMs: number; error: boolean }): CheckResult {
  const status: HealthStatus = i.error ? "down" : i.latencyMs > THRESHOLDS.dbSlowMs ? "degraded" : "ok";
  return {
    area: "database",
    key: "database",
    status,
    latencyMs: i.latencyMs,
    summary: i.error ? "Database is not responding" : status === "degraded" ? `Database is slow (${i.latencyMs} ms)` : "Database responding",
  };
}

export function evaluateQueue(i: {
  backlog: number;
  oldestPendingAgeSeconds: number | null;
  expiredLeases: number;
  deadLetters24h: number;
}): CheckResult {
  const stalled = (i.oldestPendingAgeSeconds ?? 0) > THRESHOLDS.queueStalledSeconds;
  let status: HealthStatus = "ok";
  const issues: string[] = [];
  if (stalled) {
    status = "degraded";
    issues.push(`oldest waiting webhook is ${Math.round((i.oldestPendingAgeSeconds ?? 0) / 60)} min old`);
  }
  if (i.backlog > THRESHOLDS.queueBacklogWarn) {
    status = "degraded";
    issues.push(`${i.backlog} webhooks waiting`);
  }
  if (i.expiredLeases > 0) {
    status = "degraded";
    issues.push(`${i.expiredLeases} stuck in processing`);
  }
  return {
    area: "queue",
    key: "queue",
    status,
    summary: issues.length ? `Webhook queue stalled: ${issues.join(", ")}` : "Webhook queue flowing",
    metrics: { ...i },
  };
}

export function evaluateScheduler(i: { heartbeatAgeSeconds: number | null; overdueJobs: number }): CheckResult {
  const stale = i.heartbeatAgeSeconds === null || i.heartbeatAgeSeconds > THRESHOLDS.schedulerHeartbeatStaleSeconds;
  const status: HealthStatus = stale || i.overdueJobs > 0 ? "degraded" : "ok";
  const parts: string[] = [];
  if (stale) parts.push(i.heartbeatAgeSeconds === null ? "worker has never reported" : `worker last ran ${Math.round(i.heartbeatAgeSeconds / 60)} min ago`);
  if (i.overdueJobs > 0) parts.push(`${i.overdueJobs} scheduled jobs overdue`);
  return {
    area: "scheduler",
    key: "scheduler",
    status,
    summary: parts.length ? `Background worker stalled: ${parts.join(", ")}` : "Background worker running",
    metrics: { ...i },
  };
}

export function evaluateProvider(
  area: "payments" | "meta" | "tiktok",
  i: { calls: number; errors: number; extraIssues?: string[]; lastErrorStatus?: number | null },
): CheckResult {
  const rate = i.calls ? i.errors / i.calls : 0;
  let status: HealthStatus = "ok";
  const parts = [...(i.extraIssues ?? [])];
  if (i.calls >= THRESHOLDS.providerMinCalls && rate >= THRESHOLDS.providerErrorRateDown) status = "down";
  else if (i.calls >= THRESHOLDS.providerMinCalls && rate >= THRESHOLDS.providerErrorRateWarn) status = "degraded";
  if (status !== "ok") parts.unshift(`${Math.round(rate * 100)}% of calls failing in the last hour${i.lastErrorStatus ? ` (last error ${i.lastErrorStatus})` : ""}`);
  if (status === "ok" && parts.length) status = "degraded";
  const name = area === "payments" ? "Paystack" : area === "meta" ? "Meta" : "TikTok";
  return {
    area,
    key: area,
    status,
    summary: parts.length ? `${name}: ${parts.join(", ")}` : `${name} responding normally`,
    metrics: { calls: i.calls, errors: i.errors, lastErrorStatus: i.lastErrorStatus ?? null },
  };
}

export function overallStatus(results: readonly CheckResult[]): HealthStatus {
  return results.reduce<HealthStatus>((s, r) => worst(s, r.status), "ok");
}

/** Public readiness body: status words only — no counts, hosts or error text. */
export function publicReadiness(results: readonly CheckResult[]) {
  const checks: Partial<Record<HealthArea, HealthStatus>> = {};
  for (const r of results) checks[r.area] = worst(checks[r.area] ?? "ok", r.status);
  const db = checks.database ?? "down";
  const overall = overallStatus(results);
  const status = db === "down" ? "down" : overall === "ok" ? "ready" : "degraded";
  return { status, checks, httpStatus: status === "down" ? 503 : 200 } as const;
}

export interface ActiveAlert {
  id: string;
  check_key: string;
  severity: "warning" | "critical";
  last_notified_at: string | null;
}

export interface AlertPlan {
  open: CheckResult[];
  touch: { id: string; result: CheckResult }[];
  resolve: ActiveAlert[];
}

export function planAlerts(results: readonly CheckResult[], active: readonly ActiveAlert[]): AlertPlan {
  const byKey = new Map(active.map((a) => [a.check_key, a]));
  const plan: AlertPlan = { open: [], touch: [], resolve: [] };
  const failing = new Set<string>();
  for (const r of results) {
    if (r.status === "ok") continue;
    failing.add(r.key);
    const existing = byKey.get(r.key);
    if (existing) plan.touch.push({ id: existing.id, result: r });
    else plan.open.push(r);
  }
  for (const a of active) if (!failing.has(a.check_key)) plan.resolve.push(a);
  return plan;
}

export const severityFor = (s: HealthStatus): "warning" | "critical" => (s === "down" ? "critical" : "warning");

export function shouldNotify(lastNotifiedAt: string | null, nowMs = Date.now()): boolean {
  if (!lastNotifiedAt) return true;
  return nowMs - new Date(lastNotifiedAt).getTime() >= THRESHOLDS.notifyEveryMinutes * 60_000;
}
