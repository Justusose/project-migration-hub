/**
 * Pure business rules for the self-hosted scheduler runner and Healthchecks.io integration.
 * No I/O or environment access here so every rule stays trivially unit-testable.
 */

export const RUNNER_BATCH_LIMIT = 25;
export const RUNNER_TIME_BUDGET_MS = 40_000;
export const MONITOR_INTERVAL_MS = 5 * 60_000;
export const RUNNER_HEALTHY_MAX_AGE_MS = 3 * 60_000;
export const MAX_SCHEDULER_ATTEMPTS = 3;
export const RETRY_BACKOFF_MS: readonly number[] = [60_000, 300_000, 900_000]; // 1m, 5m, 15m
export const HEARTBEAT_HISTORY_LIMIT = 30;
export const HEALTHCHECK_TIMEOUT_MS = 5_000;

export type RunnerHealthStatus = "healthy" | "degraded" | "missing";

export interface RunnerHealthSummary {
  status: RunnerHealthStatus;
  lastRunAt: string | null;
  ageSeconds: number | null;
  healthyThresholdSeconds: number;
}

export interface HeartbeatHistoryEntry {
  at: string;
  ok: boolean;
  trigger: string;
  ran?: number;
  failed?: number;
  skipped?: number;
  remaining?: number;
  durationMs?: number;
  drainProcessed?: number;
  recovered?: number;
  monitorRan?: boolean;
  httpStatus?: number | null;
  error?: string | null;
}

/**
 * Exponential backoff delay for the next retry after a failed attempt.
 * attempt=1 -> 1m, attempt=2 -> 5m, attempt>=3 -> 15m.
 */
export function computeRetryBackoffMs(attempts: number): number {
  const index = Math.max(0, Math.min(RETRY_BACKOFF_MS.length - 1, Math.floor(attempts) - 1));
  return RETRY_BACKOFF_MS[index] ?? 60_000;
}

/** Returns true if the ops health monitor should run based on the DB heartbeat timestamp. */
export function shouldRunMonitor(lastSeenAt: string | null | undefined, nowMs = Date.now()): boolean {
  if (!lastSeenAt) return true;
  const parsed = Date.parse(lastSeenAt);
  if (!Number.isFinite(parsed)) return true;
  return nowMs - parsed >= MONITOR_INTERVAL_MS;
}

/** Evaluates runner health from the latest 'runner' heartbeat timestamp. */
export function evaluateRunnerHealth(
  lastSeenAt: string | null | undefined,
  nowMs = Date.now(),
): RunnerHealthSummary {
  const healthyThresholdSeconds = Math.round(RUNNER_HEALTHY_MAX_AGE_MS / 1000);
  if (!lastSeenAt) {
    return { status: "missing", lastRunAt: null, ageSeconds: null, healthyThresholdSeconds };
  }
  const parsed = Date.parse(lastSeenAt);
  if (!Number.isFinite(parsed)) {
    return { status: "missing", lastRunAt: null, ageSeconds: null, healthyThresholdSeconds };
  }
  const ageSeconds = Math.max(0, Math.round((nowMs - parsed) / 1000));
  const status: RunnerHealthStatus =
    nowMs - parsed <= RUNNER_HEALTHY_MAX_AGE_MS ? "healthy" : "degraded";
  return { status, lastRunAt: new Date(parsed).toISOString(), ageSeconds, healthyThresholdSeconds };
}

/** Removes tokens, bearer secrets, query strings, and excessive length from logged errors. */
export function sanitizeDiagnosticError(raw: unknown): string {
  const text =
    raw instanceof Error
      ? raw.message
      : typeof raw === "string"
        ? raw
        : raw === null || raw === undefined
          ? ""
          : "Unexpected error";
  return text
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [redacted]")
    .replace(/https?:\/\/[^\s"'<>?#]+\?[^\s"'<>]*/gi, "[url-redacted]")
    .replace(/(token|secret|key|password|authorization)=([^\s&]+)/gi, "$1=[redacted]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 220);
}

function isBlockedHostnameOrIp(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!h) return true;
  if (
    h === "localhost" ||
    h.endsWith(".localhost") ||
    h.endsWith(".local") ||
    h.endsWith(".internal") ||
    h === "metadata.google.internal" ||
    h === "0.0.0.0" ||
    h === "::1" ||
    h === "::"
  ) {
    return true;
  }
  // IPv4 literals — block loopback, private RFC1918, link-local, metadata, multicast
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (ipv4) {
    const a = Number(ipv4[1]);
    const b = Number(ipv4[2]);
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
  }
  // IPv6 private/link-local/mapped ranges
  if (h.includes(":")) {
    if (
      h.startsWith("fc") ||
      h.startsWith("fd") ||
      h.startsWith("fe80:") ||
      h.startsWith("::ffff:127.") ||
      h.startsWith("::ffff:10.") ||
      h.startsWith("::ffff:169.254.") ||
      h.startsWith("::ffff:192.168.")
    ) {
      return true;
    }
  }
  return false;
}

/** Validates HEALTHCHECK_PING_URL against SSRF before making any outbound request. */
export function validateHealthcheckPingUrl(
  raw: string | undefined | null,
): { ok: true; url: string; host: string } | { ok: false; reason: string } {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return { ok: false, reason: "not_configured" };
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, reason: "invalid_url" };
  }
  if (parsed.protocol !== "https:") {
    return { ok: false, reason: "https_required" };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: "credentials_disallowed" };
  }
  if (isBlockedHostnameOrIp(parsed.hostname)) {
    return { ok: false, reason: "blocked_host" };
  }
  // Strip any trailing slash so /fail appends cleanly.
  const clean = parsed.toString().replace(/\/+$/, "");
  return { ok: true, url: clean, host: parsed.hostname };
}

/** Appends a history item and keeps the newest `limit` entries. */
export function appendHeartbeatHistory(
  existing: unknown,
  entry: HeartbeatHistoryEntry,
  limit = HEARTBEAT_HISTORY_LIMIT,
): HeartbeatHistoryEntry[] {
  const list = Array.isArray(existing) ? (existing as HeartbeatHistoryEntry[]) : [];
  return [entry, ...list].slice(0, Math.max(1, limit));
}

/** Extracts a safe summary of Healthchecks.io ping configuration without exposing the secret URL. */
export function getHealthcheckConfigSummary(raw: string | undefined | null): {
  configured: boolean;
  valid: boolean;
  host: string | null;
  reason: string | null;
} {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) {
    return { configured: false, valid: false, host: null, reason: null };
  }
  const checked = validateHealthcheckPingUrl(trimmed);
  if (!checked.ok) {
    return { configured: true, valid: false, host: null, reason: checked.reason };
  }
  return { configured: true, valid: true, host: checked.host, reason: null };
}
