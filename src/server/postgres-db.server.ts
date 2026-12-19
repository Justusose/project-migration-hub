import crypto from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const DEFAULT_SUPABASE_URL = "https://vjmftozvmglitnkeikiz.supabase.co";
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: string | null | undefined): boolean {
  return typeof value === "string" && UUID_RE.test(value.trim());
}

/**
 * Thrown when an optimistic concurrency check (`WHERE ... AND version = expectedVersion`)
 * detects that another serverless instance updated the row concurrently.
 */
export class OptimisticLockError extends Error {
  readonly statusCode = 409;
  readonly table: string;
  readonly recordKey: string;
  readonly expectedVersion: number;

  constructor(table: string, recordKey: string, expectedVersion: number) {
    super(
      `Concurrent update conflict on ${table} (${recordKey}): expected version ${expectedVersion}.`,
    );
    this.name = "OptimisticLockError";
    this.table = table;
    this.recordKey = recordKey;
    this.expectedVersion = expectedVersion;
  }
}

/**
 * Thrown when `REQUIRE_POSTGRES_PERSISTENCE=true` (strict production mode)
 * and a required normalized PostgreSQL table is not provisioned or reachable.
 */
export class PostgresRequiredError extends Error {
  readonly statusCode = 503;
  readonly table: string;
  readonly reason: string;

  constructor(table: string, reason: string) {
    super(
      `PostgreSQL persistence is required but table "${table}" is unavailable: ${reason}. Apply the Enterprise PostgreSQL schema DDL and reload the PostgREST schema cache.`,
    );
    this.name = "PostgresRequiredError";
    this.table = table;
    this.reason = reason;
  }
}

export function getResolvedSupabaseUrl(): string {
  return (
    process.env["SUPABASE_URL"]?.trim() ||
    process.env["VITE_SUPABASE_URL"]?.trim() ||
    DEFAULT_SUPABASE_URL
  );
}

export function getResolvedSupabaseHost(): string {
  try {
    return new URL(getResolvedSupabaseUrl()).hostname;
  } catch {
    return getResolvedSupabaseUrl();
  }
}

export function getPgAdminConfig(): { url: string; serviceKey: string } | null {
  const serviceKey = process.env["SUPABASE_SERVICE_ROLE_KEY"]?.trim();
  if (!serviceKey) return null;
  return { url: getResolvedSupabaseUrl(), serviceKey };
}

export function getPgAdminClient(): SupabaseClient | null {
  const cfg = getPgAdminConfig();
  if (!cfg) return null;
  return createClient(cfg.url, cfg.serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: (input, init) => fetch(input, { ...init, cache: "no-store" }),
    },
  });
}

/**
 * PostgreSQL is the only operational store. Outside the unit-test runner this is
 * always true: the legacy JSON blobs are never read or written, and a missing
 * table fails the request instead of falling back. `REQUIRE_POSTGRES_PERSISTENCE`
 * only matters inside Vitest, where tests without a database use local files.
 */
export function isStrictPostgresRequired(): boolean {
  if (process.env["VITEST"] !== "true") return true;
  const raw = (process.env["REQUIRE_POSTGRES_PERSISTENCE"] || "").trim().toLowerCase();
  return raw === "true" || raw === "1" || raw === "yes";
}

export function isStorageJsonFallbackAllowed(): boolean {
  return !isStrictPostgresRequired();
}

export function assertStorageFallbackAllowed(table: string, reason = "table unavailable"): void {
  if (isStrictPostgresRequired()) {
    throw new PostgresRequiredError(table, reason);
  }
}

// ── Table Readiness Probe Cache (GET only, never HEAD) ───────────────────────

export interface PgTableProbeResult {
  ok: boolean;
  errorCode?: string | undefined;
  errorMessage?: string | undefined;
  httpStatus?: number | undefined;
}

const probeCache = new Map<string, { result: PgTableProbeResult; expiresAt: number }>();
const READY_TTL_MS = 60_000;
const MISSING_TTL_MS = 15_000;

export function resetPgProbeCache(tableName?: string): void {
  if (tableName) {
    probeCache.delete(tableName);
  } else {
    probeCache.clear();
  }
}

export function isPgTableMissingError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const e = error as { code?: string; message?: string; details?: string; status?: number };
  const code = String(e.code || "").trim();
  if (code === "42P01" || code === "PGRST205" || code === "PGRST202") return true;
  const msg = `${e.message || ""} ${e.details || ""}`.toLowerCase();
  return (
    msg.includes("does not exist") ||
    msg.includes("could not find the table") ||
    msg.includes("could not find the function") ||
    msg.includes("schema cache")
  );
}

export function isPgUniqueViolation(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const e = error as { code?: string; message?: string };
  if (String(e.code || "").trim() === "23505") return true;
  return String(e.message || "")
    .toLowerCase()
    .includes("duplicate key value violates unique constraint");
}

/**
 * Probes a PostgreSQL table via PostgREST HTTP GET (`.limit(1)`).
 * Never uses HTTP HEAD because PostgREST strips JSON error payloads on HEAD.
 */
export async function probePgTable(
  tableName: string,
  bypassCache = false,
): Promise<PgTableProbeResult> {
  const admin = getPgAdminClient();
  if (!admin) {
    return {
      ok: false,
      errorCode: "NO_SERVICE_KEY",
      errorMessage: "SUPABASE_SERVICE_ROLE_KEY is missing.",
    };
  }

  const now = Date.now();
  if (!bypassCache) {
    const cached = probeCache.get(tableName);
    if (cached && now < cached.expiresAt) {
      return cached.result;
    }
  }

  try {
    const { error, status } = await admin.from(tableName).select("*").limit(1);
    if (error) {
      const detailParts = [error.message, error.details, error.hint]
        .map((s) => (typeof s === "string" ? s.trim() : ""))
        .filter(Boolean);
      const errorMessage = detailParts.join(" — ") || `PostgREST HTTP ${status || "error"}`;
      const result: PgTableProbeResult = {
        ok: false,
        ...(error.code ? { errorCode: error.code } : {}),
        ...(status ? { httpStatus: status } : {}),
        errorMessage,
      };
      probeCache.set(tableName, { result, expiresAt: now + MISSING_TTL_MS });
      return result;
    }
    const okRes: PgTableProbeResult = { ok: true };
    probeCache.set(tableName, { result: okRes, expiresAt: now + READY_TTL_MS });
    return okRes;
  } catch (err) {
    const result: PgTableProbeResult = {
      ok: false,
      errorCode: "FETCH_ERROR",
      errorMessage: err instanceof Error ? err.message : "Network error probing PostgreSQL table",
    };
    probeCache.set(tableName, { result, expiresAt: now + MISSING_TTL_MS });
    return result;
  }
}

export async function isPgTableReady(tableName: string, bypassCache = false): Promise<boolean> {
  const res = await probePgTable(tableName, bypassCache);
  return res.ok;
}

export async function arePgTablesReady(
  tableNames: readonly string[],
  bypassCache = false,
): Promise<boolean> {
  if (!getPgAdminConfig()) return false;
  const results = await Promise.all(tableNames.map((t) => isPgTableReady(t, bypassCache)));
  return results.every(Boolean);
}

/**
 * Checks whether a table is ready for use; if `REQUIRE_POSTGRES_PERSISTENCE=true`
 * and the table is missing/unreachable, throws `PostgresRequiredError`.
 */
export async function requireOrCheckPgTable(
  tableName: string,
  bypassCache = false,
): Promise<SupabaseClient | null> {
  const admin = getPgAdminClient();
  if (!admin) {
    if (isStrictPostgresRequired()) {
      throw new PostgresRequiredError(tableName, "SUPABASE_SERVICE_ROLE_KEY is not configured");
    }
    return null;
  }
  const probe = await probePgTable(tableName, bypassCache);
  if (probe.ok) return admin;
  if (isStrictPostgresRequired()) {
    throw new PostgresRequiredError(
      tableName,
      probe.errorCode
        ? `${probe.errorCode}: ${probe.errorMessage}`
        : probe.errorMessage || "unavailable",
    );
  }
  return null;
}

// ── Optimistic Concurrency Control (Compare-And-Swap + Bounded Retry) ────────

export interface OptimisticRetryOptions {
  maxAttempts?: number | undefined;
  baseDelayMs?: number | undefined;
  maxDelayMs?: number | undefined;
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Runs a read-modify-write callback with bounded exponential backoff retry
 * whenever two concurrent requests collide on an optimistic lock (`OptimisticLockError`)
 * or insert race (`23505` unique constraint violation).
 */
export async function withOptimisticRetry<T>(
  operation: (attempt: number) => Promise<T>,
  options?: OptimisticRetryOptions,
): Promise<T> {
  const maxAttempts = Math.max(1, Math.min(12, options?.maxAttempts ?? 5));
  const baseDelayMs = Math.max(0, options?.baseDelayMs ?? 15);
  const maxDelayMs = Math.max(baseDelayMs, options?.maxDelayMs ?? 250);

  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await operation(attempt);
    } catch (err) {
      lastError = err;
      const isConflict =
        err instanceof OptimisticLockError ||
        (err instanceof Error && err.message.includes("OPTIMISTIC_LOCK_CONFLICT")) ||
        isPgUniqueViolation(err);
      if (!isConflict || attempt >= maxAttempts) {
        throw err;
      }
      const jitter = Math.floor(Math.random() * Math.max(4, baseDelayMs));
      const delay = Math.min(maxDelayMs, baseDelayMs * 2 ** (attempt - 1) + jitter);
      await sleep(delay);
    }
  }
  throw lastError;
}

/**
 * Executes an atomic Compare-And-Swap update on a row using its `version` column:
 * `UPDATE <table> SET ..., version = expectedVersion + 1 WHERE <match> AND version = expectedVersion RETURNING *`
 * Throws `OptimisticLockError` when 0 rows match (stale version modified by another instance).
 */
export async function casUpdateRow<TRow extends Record<string, unknown>>(params: {
  client: SupabaseClient;
  table: string;
  match: Record<string, string | number | boolean>;
  expectedVersion: number;
  patch: Record<string, unknown>;
  recordKey?: string | undefined;
}): Promise<TRow> {
  const nextVersion = params.expectedVersion + 1;
  let query = params.client
    .from(params.table)
    .update({
      ...params.patch,
      version: nextVersion,
      updated_at: new Date().toISOString(),
    })
    .eq("version", params.expectedVersion);

  for (const [col, val] of Object.entries(params.match)) {
    query = query.eq(col, val);
  }

  const { data, error } = await query.select("*");
  if (error) {
    throw new Error(`PostgreSQL CAS update failed on ${params.table}: ${error.message}`);
  }
  const rows = Array.isArray(data) ? data : data ? [data] : [];
  if (rows.length === 0) {
    const keyLabel =
      params.recordKey ||
      Object.entries(params.match)
        .map(([k, v]) => `${k}=${String(v)}`)
        .join(",");
    throw new OptimisticLockError(params.table, keyLabel, params.expectedVersion);
  }
  return rows[0] as TRow;
}

/**
 * Executes an insert when `expectedVersion === null` (new row, version=1)
 * or an atomic CAS update when `expectedVersion` is a number.
 * Concurrent insert races surface Postgres `23505` (caught by `withOptimisticRetry`).
 */
export async function casSaveRow<TRow extends Record<string, unknown>>(params: {
  client: SupabaseClient;
  table: string;
  match: Record<string, string | number | boolean>;
  expectedVersion: number | null;
  row: Record<string, unknown>;
  recordKey?: string | undefined;
}): Promise<TRow> {
  if (params.expectedVersion === null) {
    const { data, error } = await params.client
      .from(params.table)
      .insert({
        ...params.row,
        version: 1,
      })
      .select("*");
    if (error) {
      if (isPgUniqueViolation(error)) {
        const keyLabel =
          params.recordKey ||
          Object.entries(params.match)
            .map(([k, v]) => `${k}=${String(v)}`)
            .join(",");
        throw new OptimisticLockError(params.table, keyLabel, 0);
      }
      throw new Error(`PostgreSQL insert failed on ${params.table}: ${error.message}`);
    }
    const rows = Array.isArray(data) ? data : data ? [data] : [];
    return (rows[0] ?? { ...params.row, version: 1 }) as TRow;
  }

  return casUpdateRow<TRow>({
    client: params.client,
    table: params.table,
    match: params.match,
    expectedVersion: params.expectedVersion,
    patch: params.row,
    recordKey: params.recordKey,
  });
}

/**
 * Calls a parameterized transactional PostgreSQL RPC function.
 * Distinguishes missing RPC (`42883`/`PGRST202`) from real conflict/constraint failures.
 */
export async function callPgRpc<TResult = unknown>(
  client: SupabaseClient,
  fnName: string,
  args: Record<string, unknown>,
): Promise<
  { ok: true; data: TResult } | { ok: false; missing: boolean; error: string; code?: string }
> {
  try {
    const { data, error } = await client.rpc(fnName, args);
    if (error) {
      const code = String(error.code || "").trim();
      const msg = error.message || "RPC execution failed";
      if (msg.includes("OPTIMISTIC_LOCK_CONFLICT") || code === "40001") {
        throw new OptimisticLockError(fnName, String(args["p_user_id"] ?? "global"), -1);
      }
      const missing =
        code === "PGRST202" ||
        code === "42883" ||
        msg.toLowerCase().includes("could not find the function") ||
        (msg.toLowerCase().includes("function") && msg.toLowerCase().includes("does not exist"));
      return { ok: false, missing, error: msg, ...(code ? { code } : {}) };
    }
    return { ok: true, data: data as TResult };
  } catch (err) {
    if (err instanceof OptimisticLockError) throw err;
    return {
      ok: false,
      missing: false,
      error: err instanceof Error ? err.message : "RPC network error",
    };
  }
}

/**
 * Batched idempotent upsert helper (chunks of 100 rows) used for normalized
 * workspace synchronization and Storage-to-PostgreSQL backfill.
 */
export async function batchUpsertRows(params: {
  client: SupabaseClient;
  table: string;
  rows: Record<string, unknown>[];
  onConflict: string;
  chunkSize?: number | undefined;
}): Promise<{ synced: number; errors: string[] }> {
  if (params.rows.length === 0) return { synced: 0, errors: [] };
  const chunkSize = Math.max(1, Math.min(250, params.chunkSize ?? 100));
  let synced = 0;
  const errors: string[] = [];

  for (let i = 0; i < params.rows.length; i += chunkSize) {
    const batch = params.rows.slice(i, i + chunkSize);
    const { error } = await params.client.from(params.table).upsert(batch, {
      onConflict: params.onConflict,
    });
    if (error) {
      errors.push(
        `${params.table}[${i}..${i + batch.length - 1}]: ${error.code ? `${error.code} ` : ""}${error.message}`,
      );
    } else {
      synced += batch.length;
    }
  }
  return { synced, errors };
}

// ── AES-256-GCM Secret Encryption for DB Columns ─────────────────────────────

let ephemeralFieldKey: string | null = null;
let lastDecryptWarnAt = 0;

function resolveSecretEncryptionSource(): {
  source: "dedicated" | "fallback" | "ephemeral";
  seed: string;
  envName: string;
} {
  const dedicated = process.env["META_TOKEN_ENCRYPTION_KEY"]?.trim();
  if (dedicated) {
    return { source: "dedicated", seed: dedicated, envName: "META_TOKEN_ENCRYPTION_KEY" };
  }
  const fallbacks: Array<[string, string | undefined]> = [
    ["DOCUMENT_SIGNING_SECRET", process.env["DOCUMENT_SIGNING_SECRET"]?.trim()],
    ["SESSION_SECRET", process.env["SESSION_SECRET"]?.trim()],
    ["META_APP_SECRET", process.env["META_APP_SECRET"]?.trim()],
    ["SUPABASE_SERVICE_ROLE_KEY", process.env["SUPABASE_SERVICE_ROLE_KEY"]?.trim()],
  ];
  for (const [envName, value] of fallbacks) {
    if (value) {
      return { source: "fallback", seed: value, envName };
    }
  }
  if (!ephemeralFieldKey) {
    ephemeralFieldKey = crypto.randomBytes(32).toString("hex");
  }
  return { source: "ephemeral", seed: ephemeralFieldKey, envName: "ephemeral_memory" };
}

export function getSecretEncryptionKeyStatus(): {
  configured: boolean;
  source: "dedicated" | "fallback" | "ephemeral";
  warning?: string | undefined;
} {
  const resolved = resolveSecretEncryptionSource();
  if (resolved.source === "dedicated") {
    return { configured: true, source: "dedicated" };
  }
  if (resolved.source === "fallback") {
    return {
      configured: true,
      source: "fallback",
      warning: `META_TOKEN_ENCRYPTION_KEY is not set; using ${resolved.envName} as fallback. Rotating ${resolved.envName} will make existing channel tokens unreadable.`,
    };
  }
  return {
    configured: false,
    source: "ephemeral",
    warning:
      "META_TOKEN_ENCRYPTION_KEY is missing. Encrypted channel tokens cannot survive server restarts.",
  };
}

function getSecretEncryptionKey(): Buffer {
  const resolved = resolveSecretEncryptionSource();
  return crypto.createHash("sha256").update(resolved.seed).digest();
}

function warnDecryptFailure(context: string): void {
  const now = Date.now();
  if (now - lastDecryptWarnAt < 30_000) return;
  lastDecryptWarnAt = now;
  const status = getSecretEncryptionKeyStatus();
  console.warn(
    `[crypto] Failed to decrypt stored secret (${context}). Active key source: ${status.source}. Restore META_TOKEN_ENCRYPTION_KEY or reconnect affected channels.`,
  );
}

export function encryptDbSecret(plainText?: string | null): string | null {
  const clean = (plainText || "").trim();
  if (!clean) return null;
  if (clean.startsWith("enc:v1:")) return clean;
  const key = getSecretEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(clean, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `enc:v1:${iv.toString("base64url")}.${tag.toString("base64url")}.${encrypted.toString("base64url")}`;
}

export type DbSecretInspectionStatus = "empty" | "plaintext" | "ok" | "decrypt_failed";

export function inspectDbSecret(stored?: string | null): {
  status: DbSecretInspectionStatus;
  value: string;
} {
  const raw = (stored || "").trim();
  if (!raw) return { status: "empty", value: "" };
  if (!raw.startsWith("enc:v1:")) return { status: "plaintext", value: raw };
  const body = raw.slice("enc:v1:".length);
  const parts = body.split(".");
  if (parts.length !== 3) {
    warnDecryptFailure("malformed_envelope");
    return { status: "decrypt_failed", value: "" };
  }
  const [ivB64, tagB64, dataB64] = parts;
  if (!ivB64 || !tagB64 || !dataB64) {
    warnDecryptFailure("missing_envelope_part");
    return { status: "decrypt_failed", value: "" };
  }
  try {
    const key = getSecretEncryptionKey();
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(ivB64, "base64url"));
    decipher.setAuthTag(Buffer.from(tagB64, "base64url"));
    const value = Buffer.concat([
      decipher.update(Buffer.from(dataB64, "base64url")),
      decipher.final(),
    ]).toString("utf8");
    return { status: "ok", value };
  } catch {
    warnDecryptFailure("auth_tag_mismatch");
    return { status: "decrypt_failed", value: "" };
  }
}

export function decryptDbSecret(stored?: string | null): string {
  return inspectDbSecret(stored).value;
}

export async function probeTableList(
  tableNames: readonly string[],
  bypassCache = true,
): Promise<{
  postgresConfigured: boolean;
  supabaseHost: string;
  tables: Record<string, boolean>;
  tableErrors: Record<string, string>;
}> {
  const admin = getPgAdminClient();
  const supabaseHost = getResolvedSupabaseHost();
  const tables: Record<string, boolean> = {};
  const tableErrors: Record<string, string> = {};
  if (!admin) {
    for (const t of tableNames) tables[t] = false;
    return { postgresConfigured: false, supabaseHost, tables, tableErrors };
  }
  await Promise.all(
    tableNames.map(async (t) => {
      const probe = await probePgTable(t, bypassCache);
      tables[t] = probe.ok;
      if (!probe.ok) {
        const msg = probe.errorMessage || `HTTP ${probe.httpStatus || "error"}`;
        tableErrors[t] = probe.errorCode ? `${probe.errorCode}: ${msg}` : msg;
      }
    }),
  );
  return { postgresConfigured: true, supabaseHost, tables, tableErrors };
}
