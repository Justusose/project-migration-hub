/**
 * Durable Webhook Security Verifier, PostgreSQL Inbox & Processing Queue,
 * Database-Level Event Deduplication, Per-Conversation Ordering,
 * Worker Leases (FOR UPDATE SKIP LOCKED), Exponential Retry with Jitter,
 * Persistent Attempt History, Dead-Letter Vault, Encrypted Retention Vault,
 * Permissioned Audited Replay & SLO Telemetry (P05).
 *
 * Production / Vercel durability invariant:
 * - On Vercel (`VERCEL` set), in production (`NODE_ENV=production`), or when
 *   `REQUIRE_POSTGRES_PERSISTENCE=true`, webhook queues, receipts, idempotency
 *   keys, retry attempts, and dead-letter records MUST be committed to PostgreSQL.
 * - Ephemeral `/tmp` fallback is disabled in production/Vercel; if PostgreSQL is
 *   unavailable, durable enqueue throws `WebhookDurabilityError` (HTTP 503) so
 *   webhook senders retry instead of receiving a false 2xx acknowledgement.
 */

import crypto from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  APP_ID_PATTERN,
  DEFAULT_WEBHOOK_DLQ_RETENTION_DAYS,
  DEFAULT_WEBHOOK_IDEMPOTENCY_RETENTION_DAYS,
  DEFAULT_WEBHOOK_LEASE_MS,
  DEFAULT_WEBHOOK_MAX_ATTEMPTS,
  DEFAULT_WEBHOOK_RAW_RETENTION_DAYS,
  DEFAULT_WEBHOOK_RETRY_BASE_MS,
  DEFAULT_WEBHOOK_RETRY_MAX_MS,
  WEBHOOK_SLO_TARGETS,
  buildWebhookIdempotencyKey,
  canonicalizeForHash,
  computePercentile,
  computeWebhookRetryDelayMs,
  isAllowedWebhookJsonContentType,
  parseRetentionDays,
  parseWebhookMaxBodyBytes,
  parseXHubSignature256,
  redactPiiAndTokensFromText,
  type RedactedWebhookDeadLetterItem,
  type RedactedWebhookJobAttemptItem,
  type RedactedWebhookQueueItem,
  type WebhookEndpointKind,
  type WebhookJobStatus,
  type WebhookRejectReason,
  type WebhookReliabilityAlert,
  type WebhookReliabilityMetricsSnapshot,
  type WebhookStorageDiagnostics,
  type WebhookWorkerExecutionSummary,
} from "../lib/webhook-security";
import {
  callPgRpc,
  getPgAdminClient,
  getPgAdminConfig,
  isPgTableReady,
  isPgUniqueViolation,
  isStrictPostgresRequired,
  probePgTable,
  probeTableList,
} from "./postgres-db.server";
import { WEBHOOK_POSTGRES_TABLE_NAMES } from "./postgres-schema.server";

// ── Durability Error & Environment Enforcement ───────────────────────────────

export class WebhookDurabilityError extends Error {
  readonly statusCode = 503;
  readonly code = "webhook_storage_unavailable";
  readonly table: string;
  readonly reason: string;

  constructor(table: string, reason: string) {
    super(
      `Durable PostgreSQL webhook storage (${table}) is unavailable: ${reason}. Refusing to acknowledge webhook without persistent commit.`,
    );
    this.name = "WebhookDurabilityError";
    this.table = table;
    this.reason = reason;
  }
}

let instanceNonce: string | null = null;

function getInstanceNonce(): string {
  if (!instanceNonce) {
    instanceNonce = crypto.randomBytes(4).toString("hex");
  }
  return instanceNonce;
}

export function getWebhookWorkerId(): string {
  const region = (process.env["VERCEL_REGION"] || "").trim();
  const nonce = getInstanceNonce();
  if (process.env["VERCEL"]) {
    return `vercel:${region || "default"}:${process.pid}:${nonce}`;
  }
  return `node:${process.pid}:${nonce}`;
}

function isVitestEnvironment(): boolean {
  return process.env["VITEST"] === "true" || process.env["NODE_ENV"] === "test";
}

/**
 * Returns true when ephemeral local-file storage is forbidden for webhook state.
 * Always true on Vercel, in production (`NODE_ENV=production`), or when
 * `REQUIRE_POSTGRES_PERSISTENCE=true`.
 */
export function isDurableWebhookPostgresRequired(): boolean {
  if (isStrictPostgresRequired()) return true;
  if (isVitestEnvironment()) return false;
  if (process.env["VERCEL"]?.trim()) return true;
  if ((process.env["NODE_ENV"] || "").trim().toLowerCase() === "production") return true;
  return false;
}

function assertLocalWebhookFallbackAllowed(reason: string): void {
  if (isDurableWebhookPostgresRequired()) {
    throw new WebhookDurabilityError("webhook_queue_jobs", reason);
  }
}

async function resolvePgWebhookClient(requireReady: boolean): Promise<SupabaseClient | null> {
  const cfg = getPgAdminConfig();
  if (!cfg) {
    if (requireReady && isDurableWebhookPostgresRequired()) {
      throw new WebhookDurabilityError(
        "webhook_queue_jobs",
        "SUPABASE_SERVICE_ROLE_KEY is not configured",
      );
    }
    return null;
  }
  const [jobsProbe, idemProbe] = await Promise.all([
    probePgTable("webhook_queue_jobs"),
    probePgTable("webhook_idempotency_keys"),
  ]);
  if (jobsProbe.ok && idemProbe.ok) {
    return getPgAdminClient();
  }
  const failedTable = !jobsProbe.ok ? "webhook_queue_jobs" : "webhook_idempotency_keys";
  const failedProbe = !jobsProbe.ok ? jobsProbe : idemProbe;
  const detail = failedProbe.errorCode
    ? `${failedProbe.errorCode}: ${failedProbe.errorMessage}`
    : failedProbe.errorMessage || "table not provisioned";
  if (requireReady && isDurableWebhookPostgresRequired()) {
    throw new WebhookDurabilityError(failedTable, detail);
  }
  return null;
}

export async function getWebhookStorageDiagnostics(
  bypassCache = false,
): Promise<WebhookStorageDiagnostics> {
  const strictRequired = isDurableWebhookPostgresRequired();
  const cfg = getPgAdminConfig();
  if (!cfg) {
    if (strictRequired) {
      return {
        backend: "unavailable",
        durable: false,
        strictRequired: true,
        reason: "SUPABASE_SERVICE_ROLE_KEY is not configured.",
      };
    }
    return {
      backend: "local_test_file",
      durable: false,
      strictRequired: false,
      reason: "Running in local dev/test mode without SUPABASE_SERVICE_ROLE_KEY.",
    };
  }

  const probed = await probeTableList(WEBHOOK_POSTGRES_TABLE_NAMES, bypassCache);
  const coreReady =
    Boolean(probed.tables["webhook_queue_jobs"]) &&
    Boolean(probed.tables["webhook_idempotency_keys"]);
  if (coreReady) {
    const missingAux = WEBHOOK_POSTGRES_TABLE_NAMES.filter((t) => !probed.tables[t]);
    return {
      backend: "postgres",
      durable: true,
      strictRequired,
      ...(missingAux.length > 0
        ? { reason: `Optional webhook tables pending migration: ${missingAux.join(", ")}` }
        : {}),
      tablesReady: probed.tables,
    };
  }

  const missingCore = ["webhook_queue_jobs", "webhook_idempotency_keys"]
    .filter((t) => !probed.tables[t])
    .join(", ");
  if (strictRequired) {
    return {
      backend: "unavailable",
      durable: false,
      strictRequired: true,
      reason: `Required PostgreSQL webhook tables missing or unreachable: ${missingCore}`,
      tablesReady: probed.tables,
    };
  }
  return {
    backend: "local_test_file",
    durable: false,
    strictRequired: false,
    reason: `PostgreSQL webhook tables missing in dev/test (${missingCore}); using local file.`,
    tablesReady: probed.tables,
  };
}

// ── Raw Bytes Bounded Reader & Fail-Closed HMAC-SHA256 Verifier ──────────────

export interface BoundedRawBodyResult {
  ok: boolean;
  bytes?: Buffer | undefined;
  byteLength: number;
  maxBytes: number;
  reason?: "oversized_body" | "read_error" | undefined;
}

/**
 * Read exact raw request bytes up to `maxBytes` without buffering unbounded payloads.
 * Checks Content-Length first, then enforces byte limit incrementally across stream chunks.
 */
export async function readBoundedRawBodyBytes(
  request: Request,
  maxBytes = parseWebhookMaxBodyBytes(),
): Promise<BoundedRawBodyResult> {
  const clHeader = request.headers.get("content-length");
  if (clHeader !== null && clHeader.trim() !== "") {
    const declared = Number(clHeader.trim());
    if (Number.isFinite(declared) && declared > maxBytes) {
      return { ok: false, byteLength: declared, maxBytes, reason: "oversized_body" };
    }
  }

  try {
    if (request.body && typeof request.body.getReader === "function") {
      const reader = request.body.getReader();
      const chunks: Buffer[] = [];
      let total = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value) continue;
          total += value.byteLength;
          if (total > maxBytes) {
            await reader.cancel().catch(() => undefined);
            return { ok: false, byteLength: total, maxBytes, reason: "oversized_body" };
          }
          chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
        }
      } finally {
        reader.releaseLock();
      }
      return { ok: true, bytes: Buffer.concat(chunks, total), byteLength: total, maxBytes };
    }

    const ab = await request.arrayBuffer();
    if (ab.byteLength > maxBytes) {
      return { ok: false, byteLength: ab.byteLength, maxBytes, reason: "oversized_body" };
    }
    return { ok: true, bytes: Buffer.from(ab), byteLength: ab.byteLength, maxBytes };
  } catch {
    return { ok: false, byteLength: 0, maxBytes, reason: "read_error" };
  }
}

export interface SecretVaultCandidate {
  secret: string;
  appId: string;
  source: "app_env" | "app_scoped_env" | "tenant_channel";
  envVar: string;
}

/**
 * Resolve ONLY the exact expected webhook signing secret(s) for a given endpoint & app config.
 *
 * Strictly enforces provider/app separation:
 * - `meta`: META_APP_SECRET (never WHATSAPP_APP_SECRET, never INSTAGRAM_APP_SECRET)
 * - `instagram`: INSTAGRAM_APP_SECRET (never META_APP_SECRET, never WHATSAPP_APP_SECRET)
 * - `whatsapp`: WHATSAPP_APP_SECRET (never INSTAGRAM_APP_SECRET; never silent META_APP_SECRET
 *   fallback unless explicit `WHATSAPP_USE_META_APP_SECRET=1` is set)
 */
export function resolveExpectedWebhookSecrets(params: {
  endpoint: "meta" | "instagram" | "whatsapp";
  explicitAppId?: string | undefined;
  tenantSecrets?: Array<{ secret?: string | undefined; appId?: string | undefined; label: string }>;
  env?: Record<string, string | undefined>;
}): {
  ok: boolean;
  candidates: SecretVaultCandidate[];
  errorCode?: "invalid_app_id" | "missing_secret" | undefined;
  errorMessage?: string | undefined;
} {
  const env = params.env ?? process.env;
  const cleanAppId = (params.explicitAppId ?? "").trim();
  if (cleanAppId && !APP_ID_PATTERN.test(cleanAppId)) {
    return {
      ok: false,
      candidates: [],
      errorCode: "invalid_app_id",
      errorMessage: "Webhook app_id must be a valid numeric Meta App ID (5-32 digits).",
    };
  }

  const seen = new Set<string>();
  const candidates: SecretVaultCandidate[] = [];
  const push = (c: SecretVaultCandidate) => {
    const s = c.secret.trim();
    if (!s || seen.has(s)) return;
    seen.add(s);
    candidates.push({ ...c, secret: s });
  };

  if (cleanAppId) {
    const prefix =
      params.endpoint === "instagram"
        ? "INSTAGRAM_APP_SECRET"
        : params.endpoint === "whatsapp"
          ? "WHATSAPP_APP_SECRET"
          : "META_APP_SECRET";
    const scopedVar = `${prefix}_${cleanAppId}`;
    const scopedSecret = env[scopedVar]?.trim();
    if (scopedSecret) {
      push({
        secret: scopedSecret,
        appId: cleanAppId,
        source: "app_scoped_env",
        envVar: scopedVar,
      });
    } else {
      const primaryAppIdVar =
        params.endpoint === "instagram"
          ? "INSTAGRAM_APP_ID"
          : params.endpoint === "whatsapp"
            ? "WHATSAPP_APP_ID"
            : "META_APP_ID";
      const primaryAppId = env[primaryAppIdVar]?.trim();
      const primarySecret = env[prefix]?.trim();
      if (primaryAppId === cleanAppId && primarySecret) {
        push({ secret: primarySecret, appId: cleanAppId, source: "app_env", envVar: prefix });
      }
    }
    if (candidates.length === 0 && params.endpoint === "whatsapp") {
      // WhatsApp Cloud API connected via Meta OAuth subscribes the WABA under META_APP_ID.
      // When the caller explicitly targets /api/webhooks/whatsapp/app/:metaAppId, allow matching
      // META_APP_SECRET_<id> or META_APP_ID === cleanAppId (never on unscoped /api/webhooks/whatsapp).
      const metaScopedVar = `META_APP_SECRET_${cleanAppId}`;
      const metaScopedSecret = env[metaScopedVar]?.trim();
      if (metaScopedSecret) {
        push({
          secret: metaScopedSecret,
          appId: cleanAppId,
          source: "app_scoped_env",
          envVar: metaScopedVar,
        });
      } else {
        const metaAppId = env["META_APP_ID"]?.trim();
        const metaSecret = env["META_APP_SECRET"]?.trim();
        if (metaAppId === cleanAppId && metaSecret) {
          push({
            secret: metaSecret,
            appId: cleanAppId,
            source: "app_env",
            envVar: "META_APP_SECRET",
          });
        }
      }
    }
    if (candidates.length === 0) {
      return {
        ok: false,
        candidates: [],
        errorCode: "missing_secret",
        errorMessage: `Webhook signing secret is not configured for ${params.endpoint} app_id=${cleanAppId}.`,
      };
    }
    return { ok: true, candidates };
  }

  const configuredTenantSecrets = (params.tenantSecrets ?? []).filter((t) =>
    Boolean(t.secret?.trim()),
  );
  if (configuredTenantSecrets.length > 0) {
    for (const ts of configuredTenantSecrets) {
      push({
        secret: ts.secret!.trim(),
        appId: ts.appId?.trim() || "",
        source: "tenant_channel",
        envVar: ts.label,
      });
    }
  }

  if (params.endpoint === "meta") {
    const metaSecret = env["META_APP_SECRET"]?.trim();
    if (metaSecret) {
      push({
        secret: metaSecret,
        appId: env["META_APP_ID"]?.trim() || "meta_default",
        source: "app_env",
        envVar: "META_APP_SECRET",
      });
    }
  } else if (params.endpoint === "instagram") {
    const igSecret = env["INSTAGRAM_APP_SECRET"]?.trim();
    if (igSecret) {
      push({
        secret: igSecret,
        appId: env["INSTAGRAM_APP_ID"]?.trim() || "instagram_default",
        source: "app_env",
        envVar: "INSTAGRAM_APP_SECRET",
      });
    }
  } else {
    const waSecret = env["WHATSAPP_APP_SECRET"]?.trim();
    if (waSecret) {
      push({
        secret: waSecret,
        appId: env["WHATSAPP_APP_ID"]?.trim() || env["META_APP_ID"]?.trim() || "whatsapp_default",
        source: "app_env",
        envVar: "WHATSAPP_APP_SECRET",
      });
    } else if (
      ["1", "true", "yes"].includes(
        (env["WHATSAPP_USE_META_APP_SECRET"] ?? "").trim().toLowerCase(),
      )
    ) {
      const metaSecret = env["META_APP_SECRET"]?.trim();
      if (metaSecret) {
        push({
          secret: metaSecret,
          appId: env["META_APP_ID"]?.trim() || "meta_default",
          source: "app_env",
          envVar: "META_APP_SECRET",
        });
      }
    }
  }

  if (candidates.length === 0) {
    const expectedVar =
      params.endpoint === "instagram"
        ? "INSTAGRAM_APP_SECRET"
        : params.endpoint === "whatsapp"
          ? "WHATSAPP_APP_SECRET"
          : "META_APP_SECRET";
    return {
      ok: false,
      candidates: [],
      errorCode: "missing_secret",
      errorMessage: `Webhook signing secret (${expectedVar}) is not configured. Rejecting unsigned request.`,
    };
  }

  return { ok: true, candidates };
}

export interface RawSignatureVerificationResult {
  ok: boolean;
  matched?: SecretVaultCandidate | undefined;
  reason?: "missing_signature" | "malformed_signature" | "invalid_signature" | undefined;
}

/**
 * Constant-time HMAC-SHA256 verification directly over exact raw bytes (`Buffer`).
 */
export function verifyXHubSignature256RawBytes(
  rawBytes: Buffer,
  signatureHeader: string | null | undefined,
  candidates: readonly SecretVaultCandidate[],
): RawSignatureVerificationResult {
  const parsed = parseXHubSignature256(signatureHeader);
  if (!parsed.ok || !parsed.hexDigest) {
    return { ok: false, reason: parsed.reason ?? "malformed_signature" };
  }
  const providedBuf = Buffer.from(parsed.hexDigest, "hex");
  if (providedBuf.length !== 32) {
    return { ok: false, reason: "malformed_signature" };
  }

  for (const candidate of candidates) {
    const computedBuf = crypto.createHmac("sha256", candidate.secret).update(rawBytes).digest();
    if (
      computedBuf.length === providedBuf.length &&
      crypto.timingSafeEqual(computedBuf, providedBuf)
    ) {
      return { ok: true, matched: candidate };
    }
  }
  return { ok: false, reason: "invalid_signature" };
}

export function sha256Hex(input: string | Buffer): string {
  return crypto.createHash("sha256").update(input).digest("hex");
}

export function validateWebhookContentType(request: Request): boolean {
  return isAllowedWebhookJsonContentType(request.headers.get("content-type"));
}

// ── AES-256-GCM Encryption for Verified Raw Payload Retention Vault ──────────

let ephemeralVaultKey: Buffer | null = null;

function getWebhookVaultKey(): Buffer {
  const envKey =
    process.env["META_TOKEN_ENCRYPTION_KEY"]?.trim() || process.env["SESSION_SECRET"]?.trim() || "";
  if (envKey) {
    return crypto.createHash("sha256").update(`selliboo:webhook-vault:v1:${envKey}`).digest();
  }
  if (!ephemeralVaultKey) {
    ephemeralVaultKey = crypto.randomBytes(32);
  }
  return ephemeralVaultKey;
}

function encryptVerifiedPayload(plaintextJson: string): string {
  const key = getWebhookVaultKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const enc = Buffer.concat([cipher.update(plaintextJson, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1.${iv.toString("base64url")}.${tag.toString("base64url")}.${enc.toString("base64url")}`;
}

function decryptVerifiedPayload(ciphertext: string): string {
  const parts = ciphertext.split(".");
  if (parts.length !== 4 || parts[0] !== "v1") {
    throw new Error("Unsupported encrypted webhook payload format.");
  }
  const key = getWebhookVaultKey();
  const iv = Buffer.from(parts[1]!, "base64url");
  const tag = Buffer.from(parts[2]!, "base64url");
  const enc = Buffer.from(parts[3]!, "base64url");
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(enc), decipher.final()]).toString("utf8");
}

// ── Durable Store Types ──────────────────────────────────────────────────────

export interface StoredWebhookQueueJob {
  id: string;
  receiptId: string;
  provider:
    | "facebook_page"
    | "instagram_via_meta"
    | "instagram_direct"
    | "whatsapp_waba"
    | "tiktok"
    | "paystack";
  endpoint: WebhookEndpointKind;
  appId: string;
  assetId: string;
  tenantUserId: string;
  tenantSlug: string;
  eventKind: string;
  field: string;
  idempotencyKey: string;
  conversationKey: string;
  sequence: number;
  signatureVerified: boolean;
  verifiedSecretSource:
    "app_env" | "app_scoped_env" | "tenant_channel" | "paystack_secret" | "tiktok_app_secret";
  rawPayloadSha256: string;
  encryptedPayload?: string | undefined;
  status: WebhookJobStatus;
  attempts: number;
  maxAttempts: number;
  receivedAt: string;
  nextAttemptAt?: string | undefined;
  processingStartedAt?: string | undefined;
  lockedBy?: string | undefined;
  leaseToken?: string | undefined;
  leaseExpiresAt?: string | undefined;
  completedAt?: string | undefined;
  deadLetteredAt?: string | undefined;
  latencyMs?: number | undefined;
  lastError?: string | undefined;
  replayCount: number;
  lastReplayedAt?: string | undefined;
  lastReplayedBy?: string | undefined;
  rawExpiresAt: string;
  rawPurgedAt?: string | undefined;
  payloadSummary: string;
}

interface IdempotencyIndexEntry {
  jobId: string;
  endpoint: WebhookEndpointKind;
  createdAt: string;
  expiresAt: string;
  tenantUserId: string;
}

interface StoredDeadLetterEntry {
  id: string;
  jobId: string;
  receiptId?: string | undefined;
  endpoint: WebhookEndpointKind;
  provider: string;
  tenantUserId: string;
  tenantSlug: string;
  assetId: string;
  eventKind: string;
  idempotencyKey: string;
  conversationKey: string;
  attempts: number;
  maxAttempts: number;
  lastError: string;
  payloadSummary: string;
  encryptedPayload?: string | undefined;
  rawExpiresAt: string;
  rawPurgedAt?: string | undefined;
  deadLetteredAt: string;
  replayedAt?: string | undefined;
  replayedBy?: string | undefined;
  replayCount: number;
  resolvedAt?: string | undefined;
  resolutionNote?: string | undefined;
}

interface WebhookReliabilityCountersState {
  receivedTotal: number;
  verifiedTotal: number;
  enqueuedTotal: number;
  completedTotal: number;
  duplicateTotal: number;
  retryTotal: number;
  dlqMovedTotal: number;
  replayedTotal: number;
  crashRecoveredTotal: number;
  unauthorizedIgnoredTotal: number;
  verificationRejectsByReason: Record<WebhookRejectReason, number>;
  purgedPayloadsTotal: number;
  lastPurgeAt?: string | undefined;
}

interface WebhookReliabilityStoreState {
  version: number;
  nextSequence: number;
  jobs: Record<string, StoredWebhookQueueJob>;
  idempotencyIndex: Record<string, IdempotencyIndexEntry>;
  attemptsByJob: Record<string, RedactedWebhookJobAttemptItem[]>;
  deadLetters: Record<string, StoredDeadLetterEntry>;
  counters: WebhookReliabilityCountersState;
  latencySamplesMs: number[];
  alerts: WebhookReliabilityAlert[];
  lastWorkerExecution?: WebhookWorkerExecutionSummary | undefined;
}

function emptyRejectsRecord(): Record<WebhookRejectReason, number> {
  return {
    missing_secret: 0,
    missing_signature: 0,
    malformed_signature: 0,
    invalid_signature: 0,
    oversized_body: 0,
    unsupported_content_type: 0,
    malformed_json: 0,
    invalid_schema: 0,
    tenant_not_found: 0,
    tenant_mismatch: 0,
    unauthorized_app: 0,
    unauthorized_asset: 0,
    workspace_suspended: 0,
    paused_kill_switch: 0,
  };
}

function createEmptyCounters(): WebhookReliabilityCountersState {
  return {
    receivedTotal: 0,
    verifiedTotal: 0,
    enqueuedTotal: 0,
    completedTotal: 0,
    duplicateTotal: 0,
    retryTotal: 0,
    dlqMovedTotal: 0,
    replayedTotal: 0,
    crashRecoveredTotal: 0,
    unauthorizedIgnoredTotal: 0,
    verificationRejectsByReason: emptyRejectsRecord(),
    purgedPayloadsTotal: 0,
  };
}

function createEmptyStore(): WebhookReliabilityStoreState {
  return {
    version: 1,
    nextSequence: 1,
    jobs: {},
    idempotencyIndex: {},
    attemptsByJob: {},
    deadLetters: {},
    counters: createEmptyCounters(),
    latencySamplesMs: [],
    alerts: [],
  };
}

// ── Test-Only / Local-Dev Ephemeral File Store (NEVER used on Vercel/Prod) ──

function resolveLocalTestStoreFilePath(): string {
  if (isVitestEnvironment()) {
    const custom = process.env["WEBHOOK_STORE_PATH"]?.trim();
    if (custom) return path.resolve(custom);
    const workerId = process.env["VITEST_WORKER_ID"] || "0";
    return path.join(os.tmpdir(), `selliboo-webhook-reliability-${process.pid}-${workerId}.json`);
  }
  assertLocalWebhookFallbackAllowed(
    "Local filesystem webhook queue is disabled on Vercel and in production. Provision the PostgreSQL webhook tables.",
  );
  const custom = process.env["WEBHOOK_STORE_PATH"]?.trim();
  if (custom) return path.resolve(custom);
  return path.resolve(process.cwd(), ".data", "webhook-reliability-store.json");
}

let cachedState: WebhookReliabilityStoreState | null = null;
let cachedPath: string | null = null;
let writeMutex: Promise<void> = Promise.resolve();

// Optional fault-injection hooks for crash / persistence failure tests (strictly non-prod/test controlled)
let persistFailureHook: (() => Error | null) | null = null;
let jobProcessorFaultHook:
  ((job: RedactedWebhookQueueItem, attempt: number) => Error | "simulate_crash" | null) | null =
  null;

export function setWebhookTestFaultHooks(hooks: {
  onPersist?: (() => Error | null) | null | undefined;
  onProcess?:
    | ((job: RedactedWebhookQueueItem, attempt: number) => Error | "simulate_crash" | null)
    | null
    | undefined;
}): void {
  if ("onPersist" in hooks) persistFailureHook = hooks.onPersist ?? null;
  if ("onProcess" in hooks) jobProcessorFaultHook = hooks.onProcess ?? null;
}

function checkInjectedPersistFailure(): void {
  if (persistFailureHook) {
    const injected = persistFailureHook();
    if (injected) throw injected;
  }
}

function withStoreMutex<T>(fn: () => Promise<T>): Promise<T> {
  const run = writeMutex.then(fn, fn);
  writeMutex = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

async function readLocalStoreUnlocked(): Promise<WebhookReliabilityStoreState> {
  const target = resolveLocalTestStoreFilePath();
  if (cachedState && cachedPath === target) return cachedState;
  try {
    const raw = await readFile(target, "utf8");
    const parsed = JSON.parse(raw) as Partial<WebhookReliabilityStoreState>;
    const fresh = createEmptyStore();
    cachedState = {
      version: 1,
      nextSequence: typeof parsed.nextSequence === "number" ? parsed.nextSequence : 1,
      jobs: parsed.jobs && typeof parsed.jobs === "object" ? parsed.jobs : {},
      idempotencyIndex:
        parsed.idempotencyIndex && typeof parsed.idempotencyIndex === "object"
          ? parsed.idempotencyIndex
          : {},
      attemptsByJob:
        parsed.attemptsByJob && typeof parsed.attemptsByJob === "object"
          ? parsed.attemptsByJob
          : {},
      deadLetters:
        parsed.deadLetters && typeof parsed.deadLetters === "object" ? parsed.deadLetters : {},
      counters: {
        ...fresh.counters,
        ...(parsed.counters ?? {}),
        verificationRejectsByReason: {
          ...emptyRejectsRecord(),
          ...(parsed.counters?.verificationRejectsByReason ?? {}),
        },
      },
      latencySamplesMs: Array.isArray(parsed.latencySamplesMs)
        ? parsed.latencySamplesMs.slice(-500)
        : [],
      alerts: Array.isArray(parsed.alerts) ? parsed.alerts : [],
    };
    cachedPath = target;
    return cachedState;
  } catch {
    cachedState = createEmptyStore();
    cachedPath = target;
    return cachedState;
  }
}

async function writeLocalStoreUnlocked(state: WebhookReliabilityStoreState): Promise<void> {
  checkInjectedPersistFailure();
  const target = resolveLocalTestStoreFilePath();
  await mkdir(path.dirname(target), { recursive: true });
  const tmp = `${target}.${crypto.randomBytes(6).toString("hex")}.tmp`;
  await writeFile(tmp, JSON.stringify(state), "utf8");
  await rename(tmp, target);
  cachedState = state;
  cachedPath = target;
}

async function mutateLocalStore<T>(
  mutator: (state: WebhookReliabilityStoreState) => T | Promise<T>,
): Promise<T> {
  return withStoreMutex(async () => {
    const state = await readLocalStoreUnlocked();
    const backup = structuredClone(state);
    try {
      const result = await mutator(state);
      await writeLocalStoreUnlocked(state);
      return result;
    } catch (err) {
      cachedState = backup;
      throw err;
    }
  });
}

export async function clearWebhookReliabilityStoreForTests(): Promise<void> {
  persistFailureHook = null;
  jobProcessorFaultHook = null;
  conversationLocks.clear();
  await withStoreMutex(async () => {
    cachedState = createEmptyStore();
    cachedPath = null;
    if (!isDurableWebhookPostgresRequired()) {
      const target = resolveLocalTestStoreFilePath();
      cachedPath = target;
      await rm(target, { force: true }).catch(() => undefined);
    }
  });
}

export function resetWebhookReliabilityStoreCache(): void {
  cachedState = null;
  cachedPath = null;
}

// ── Row Mappers (PostgreSQL <-> Typed Domain Contracts) ──────────────────────

function normalizeProvider(
  value: unknown,
):
  | "facebook_page"
  | "instagram_via_meta"
  | "instagram_direct"
  | "whatsapp_waba"
  | "tiktok"
  | "paystack" {
  if (
    value === "facebook_page" ||
    value === "instagram_via_meta" ||
    value === "instagram_direct" ||
    value === "whatsapp_waba" ||
    value === "tiktok" ||
    value === "paystack"
  ) {
    return value;
  }
  return "facebook_page";
}

function normalizeQueueEndpoint(value: unknown): WebhookEndpointKind {
  if (
    value === "meta" ||
    value === "instagram" ||
    value === "whatsapp" ||
    value === "tiktok" ||
    value === "paystack"
  ) {
    return value;
  }
  return "meta";
}

function normalizeSecretSource(
  value: unknown,
): "app_env" | "app_scoped_env" | "tenant_channel" | "paystack_secret" | "tiktok_app_secret" {
  if (
    value === "app_env" ||
    value === "app_scoped_env" ||
    value === "tenant_channel" ||
    value === "paystack_secret" ||
    value === "tiktok_app_secret"
  ) {
    return value;
  }
  return "app_env";
}

function normalizeJobStatus(value: unknown): WebhookJobStatus {
  if (
    value === "pending" ||
    value === "processing" ||
    value === "retry_scheduled" ||
    value === "completed" ||
    value === "dead_letter"
  ) {
    return value;
  }
  return "pending";
}

function pgRowToStoredJob(row: Record<string, unknown>): StoredWebhookQueueJob {
  // Backward-compatible hydration if an older pre-migration row placed fields inside `payload`
  const legacy =
    row["payload"] && typeof row["payload"] === "object"
      ? (row["payload"] as Partial<StoredWebhookQueueJob>)
      : {};

  const encryptedPayload =
    typeof row["encrypted_payload"] === "string" && row["encrypted_payload"]
      ? row["encrypted_payload"]
      : row["encrypted_payload"] === null
        ? undefined
        : legacy.encryptedPayload;

  const receivedAt = String(row["created_at"] ?? legacy.receivedAt ?? new Date().toISOString());
  const rawExpiresAt = String(
    row["raw_expires_at"] ??
      legacy.rawExpiresAt ??
      new Date(Date.now() + DEFAULT_WEBHOOK_RAW_RETENTION_DAYS * 86_400_000).toISOString(),
  );

  const latencyVal = row["latency_ms"] ?? legacy.latencyMs;
  const parsedLatency =
    latencyVal !== null && latencyVal !== undefined && Number.isFinite(Number(latencyVal))
      ? Number(latencyVal)
      : undefined;

  const sigVerified =
    typeof row["signature_verified"] === "boolean"
      ? row["signature_verified"]
      : typeof legacy.signatureVerified === "boolean"
        ? legacy.signatureVerified
        : true;

  return {
    id: String(row["id"] ?? legacy.id ?? ""),
    receiptId: String(row["receipt_id"] ?? legacy.receiptId ?? ""),
    provider: normalizeProvider(row["provider"] ?? legacy.provider),
    endpoint: normalizeQueueEndpoint(row["endpoint"] ?? legacy.endpoint),
    appId: String(row["app_id"] ?? legacy.appId ?? ""),
    assetId: String(row["asset_id"] ?? legacy.assetId ?? ""),
    tenantUserId: String(row["tenant_user_id"] ?? legacy.tenantUserId ?? ""),
    tenantSlug: String(row["tenant_slug"] ?? legacy.tenantSlug ?? ""),
    eventKind: String(row["event_kind"] ?? legacy.eventKind ?? "event"),
    field: String(row["field"] ?? legacy.field ?? ""),
    idempotencyKey: String(row["idempotency_key"] ?? legacy.idempotencyKey ?? ""),
    conversationKey: String(row["conversation_key"] ?? legacy.conversationKey ?? ""),
    sequence: Number(row["sequence_no"] ?? legacy.sequence ?? 0),
    signatureVerified: sigVerified,
    verifiedSecretSource: normalizeSecretSource(
      row["verified_secret_source"] ?? legacy.verifiedSecretSource,
    ),
    rawPayloadSha256: String(row["raw_payload_sha256"] ?? legacy.rawPayloadSha256 ?? ""),
    ...(encryptedPayload ? { encryptedPayload } : {}),
    status: normalizeJobStatus(row["status"] ?? legacy.status),
    attempts: Number(row["attempts"] ?? legacy.attempts ?? 0),
    maxAttempts: Number(row["max_attempts"] ?? legacy.maxAttempts ?? DEFAULT_WEBHOOK_MAX_ATTEMPTS),
    receivedAt,
    ...(row["next_attempt_at"]
      ? { nextAttemptAt: String(row["next_attempt_at"]) }
      : legacy.nextAttemptAt
        ? { nextAttemptAt: legacy.nextAttemptAt }
        : {}),
    ...(row["processing_started_at"]
      ? { processingStartedAt: String(row["processing_started_at"]) }
      : legacy.processingStartedAt
        ? { processingStartedAt: legacy.processingStartedAt }
        : {}),
    ...(row["locked_by"] ? { lockedBy: String(row["locked_by"]) } : {}),
    ...(row["lease_token"] ? { leaseToken: String(row["lease_token"]) } : {}),
    ...(row["locked_until"]
      ? { leaseExpiresAt: String(row["locked_until"]) }
      : legacy.leaseExpiresAt
        ? { leaseExpiresAt: legacy.leaseExpiresAt }
        : {}),
    ...(row["completed_at"]
      ? { completedAt: String(row["completed_at"]) }
      : legacy.completedAt
        ? { completedAt: legacy.completedAt }
        : {}),
    ...(row["dead_lettered_at"]
      ? { deadLetteredAt: String(row["dead_lettered_at"]) }
      : legacy.deadLetteredAt
        ? { deadLetteredAt: legacy.deadLetteredAt }
        : {}),
    ...(parsedLatency !== undefined ? { latencyMs: parsedLatency } : {}),
    ...(row["last_error"]
      ? { lastError: String(row["last_error"]) }
      : legacy.lastError
        ? { lastError: legacy.lastError }
        : {}),
    replayCount: Number(row["replay_count"] ?? legacy.replayCount ?? 0),
    ...(row["last_replayed_at"]
      ? { lastReplayedAt: String(row["last_replayed_at"]) }
      : legacy.lastReplayedAt
        ? { lastReplayedAt: legacy.lastReplayedAt }
        : {}),
    ...(row["last_replayed_by"]
      ? { lastReplayedBy: String(row["last_replayed_by"]) }
      : legacy.lastReplayedBy
        ? { lastReplayedBy: legacy.lastReplayedBy }
        : {}),
    rawExpiresAt,
    ...(row["raw_purged_at"]
      ? { rawPurgedAt: String(row["raw_purged_at"]) }
      : legacy.rawPurgedAt
        ? { rawPurgedAt: legacy.rawPurgedAt }
        : {}),
    payloadSummary: String(row["payload_summary"] ?? legacy.payloadSummary ?? ""),
  };
}

function redactConversationKey(key: string): string {
  const parts = key.split(":");
  if (parts.length < 2) return redactPiiAndTokensFromText(key);
  const last = parts[parts.length - 1] ?? "";
  parts[parts.length - 1] = redactPiiAndTokensFromText(last);
  return parts.join(":");
}

function toRedactedQueueItem(job: StoredWebhookQueueJob): RedactedWebhookQueueItem {
  return {
    id: job.id,
    receiptId: job.receiptId,
    provider: job.provider,
    endpoint: job.endpoint,
    appId: job.appId,
    assetId: job.assetId,
    tenantUserId: job.tenantUserId,
    tenantSlug: job.tenantSlug,
    eventKind: job.eventKind,
    field: job.field,
    idempotencyKey: job.idempotencyKey,
    conversationKey: redactConversationKey(job.conversationKey),
    sequence: job.sequence,
    signatureVerified: job.signatureVerified,
    verifiedSecretSource: job.verifiedSecretSource,
    status: job.status,
    attempts: job.attempts,
    maxAttempts: job.maxAttempts,
    receivedAt: job.receivedAt,
    ...(job.nextAttemptAt ? { nextAttemptAt: job.nextAttemptAt } : {}),
    ...(job.processingStartedAt ? { processingStartedAt: job.processingStartedAt } : {}),
    ...(job.lockedBy ? { lockedBy: job.lockedBy } : {}),
    ...(job.leaseExpiresAt ? { leaseExpiresAt: job.leaseExpiresAt } : {}),
    ...(job.completedAt ? { completedAt: job.completedAt } : {}),
    ...(job.deadLetteredAt ? { deadLetteredAt: job.deadLetteredAt } : {}),
    ...(job.latencyMs !== undefined ? { latencyMs: job.latencyMs } : {}),
    ...(job.lastError ? { lastError: redactPiiAndTokensFromText(job.lastError) } : {}),
    replayCount: job.replayCount,
    ...(job.lastReplayedAt ? { lastReplayedAt: job.lastReplayedAt } : {}),
    ...(job.lastReplayedBy ? { lastReplayedBy: job.lastReplayedBy } : {}),
    rawPayloadAvailable: Boolean(job.encryptedPayload),
    rawExpiresAt: job.rawExpiresAt,
    ...(job.rawPurgedAt ? { rawPurgedAt: job.rawPurgedAt } : {}),
    payloadSummary: redactPiiAndTokensFromText(job.payloadSummary),
  };
}

function toRedactedDeadLetter(row: Record<string, unknown>): RedactedWebhookDeadLetterItem {
  return {
    id: String(row["id"] ?? ""),
    jobId: String(row["job_id"] ?? ""),
    ...(row["receipt_id"] ? { receiptId: String(row["receipt_id"]) } : {}),
    endpoint: (row["endpoint"] as WebhookEndpointKind) || "meta",
    provider: String(row["provider"] ?? ""),
    tenantUserId: String(row["tenant_user_id"] ?? ""),
    tenantSlug: String(row["tenant_slug"] ?? ""),
    assetId: String(row["asset_id"] ?? ""),
    eventKind: String(row["event_kind"] ?? ""),
    idempotencyKey: String(row["idempotency_key"] ?? ""),
    conversationKey: redactConversationKey(String(row["conversation_key"] ?? "")),
    attempts: Number(row["attempts"] ?? 0),
    maxAttempts: Number(row["max_attempts"] ?? DEFAULT_WEBHOOK_MAX_ATTEMPTS),
    lastError: redactPiiAndTokensFromText(String(row["last_error"] ?? "")),
    payloadSummary: redactPiiAndTokensFromText(String(row["payload_summary"] ?? "")),
    rawPayloadAvailable: Boolean(row["encrypted_payload"]),
    rawExpiresAt: String(row["raw_expires_at"] ?? ""),
    ...(row["raw_purged_at"] ? { rawPurgedAt: String(row["raw_purged_at"]) } : {}),
    deadLetteredAt: String(row["dead_lettered_at"] ?? ""),
    ...(row["replayed_at"] ? { replayedAt: String(row["replayed_at"]) } : {}),
    ...(row["replayed_by"] ? { replayedBy: String(row["replayed_by"]) } : {}),
    replayCount: Number(row["replay_count"] ?? 0),
    ...(row["resolved_at"] ? { resolvedAt: String(row["resolved_at"]) } : {}),
    ...(row["resolution_note"] ? { resolutionNote: String(row["resolution_note"]) } : {}),
  };
}

function toRedactedAttempt(row: Record<string, unknown>): RedactedWebhookJobAttemptItem {
  const statusRaw = String(row["status"] ?? "claimed");
  const status: RedactedWebhookJobAttemptItem["status"] =
    statusRaw === "completed" ||
    statusRaw === "retry_scheduled" ||
    statusRaw === "dead_letter" ||
    statusRaw === "lease_expired"
      ? statusRaw
      : "claimed";
  const lat = row["latency_ms"];
  return {
    id: String(row["id"] ?? ""),
    jobId: String(row["job_id"] ?? ""),
    attemptNumber: Number(row["attempt_number"] ?? 1),
    workerId: String(row["worker_id"] ?? ""),
    status,
    startedAt: String(row["started_at"] ?? ""),
    ...(row["finished_at"] ? { finishedAt: String(row["finished_at"]) } : {}),
    ...(lat !== null && lat !== undefined && Number.isFinite(Number(lat))
      ? { latencyMs: Number(lat) }
      : {}),
    ...(row["next_attempt_at"] ? { nextAttemptAt: String(row["next_attempt_at"]) } : {}),
    ...(row["error_message"]
      ? { errorMessage: redactPiiAndTokensFromText(String(row["error_message"])) }
      : {}),
  };
}

// ── PostgreSQL Direct Counter & Alert Helpers (when RPC missing) ─────────────

async function bumpPgCountersDirect(
  client: SupabaseClient,
  deltas: {
    received?: number;
    verified?: number;
    enqueued?: number;
    completed?: number;
    duplicate?: number;
    retry?: number;
    dlqMoved?: number;
    replayed?: number;
    crashRecovered?: number;
    unauthorizedIgnored?: number;
    purgedPayloads?: number;
    lastPurgeAt?: string;
    rejectReason?: WebhookRejectReason;
    latencySampleMs?: number;
  },
): Promise<Record<WebhookRejectReason, number> | null> {
  if (!(await isPgTableReady("webhook_reliability_counters"))) return null;
  for (let attempt = 0; attempt < 5; attempt++) {
    const { data, error } = await client
      .from("webhook_reliability_counters")
      .select("*")
      .eq("scope", "global")
      .maybeSingle();
    if (error) return null;
    const cur = (data ?? null) as Record<string, unknown> | null;
    const rejects: Record<WebhookRejectReason, number> = {
      ...emptyRejectsRecord(),
      ...((cur?.["rejects_by_reason"] as Partial<Record<WebhookRejectReason, number>>) ?? {}),
    };
    if (deltas.rejectReason) {
      rejects[deltas.rejectReason] = (rejects[deltas.rejectReason] ?? 0) + 1;
    }
    const samples = Array.isArray(cur?.["latency_samples_ms"])
      ? (cur["latency_samples_ms"] as unknown[]).map(Number).filter((n) => Number.isFinite(n))
      : [];
    if (deltas.latencySampleMs !== undefined && Number.isFinite(deltas.latencySampleMs)) {
      samples.push(Math.max(0, Math.round(deltas.latencySampleMs)));
      if (samples.length > 500) samples.splice(0, samples.length - 500);
    }
    const nextRow: Record<string, unknown> = {
      scope: "global",
      received_total: Number(cur?.["received_total"] ?? 0) + (deltas.received ?? 0),
      verified_total: Number(cur?.["verified_total"] ?? 0) + (deltas.verified ?? 0),
      enqueued_total: Number(cur?.["enqueued_total"] ?? 0) + (deltas.enqueued ?? 0),
      completed_total: Number(cur?.["completed_total"] ?? 0) + (deltas.completed ?? 0),
      duplicate_total: Number(cur?.["duplicate_total"] ?? 0) + (deltas.duplicate ?? 0),
      retry_total: Number(cur?.["retry_total"] ?? 0) + (deltas.retry ?? 0),
      dlq_moved_total: Number(cur?.["dlq_moved_total"] ?? 0) + (deltas.dlqMoved ?? 0),
      replayed_total: Number(cur?.["replayed_total"] ?? 0) + (deltas.replayed ?? 0),
      crash_recovered_total:
        Number(cur?.["crash_recovered_total"] ?? 0) + (deltas.crashRecovered ?? 0),
      unauthorized_ignored_total:
        Number(cur?.["unauthorized_ignored_total"] ?? 0) + (deltas.unauthorizedIgnored ?? 0),
      purged_payloads_total:
        Number(cur?.["purged_payloads_total"] ?? 0) + (deltas.purgedPayloads ?? 0),
      last_purge_at: deltas.lastPurgeAt ?? (cur?.["last_purge_at"] as string | null) ?? null,
      rejects_by_reason: rejects,
      latency_samples_ms: samples,
      updated_at: new Date().toISOString(),
    };
    if (!cur) {
      const ins = await client.from("webhook_reliability_counters").insert({
        ...nextRow,
        version: 1,
      });
      if (!ins.error) return rejects;
      if (isPgUniqueViolation(ins.error)) continue;
      return rejects;
    }
    const expectedVersion = Number(cur["version"] ?? 1);
    const upd = await client
      .from("webhook_reliability_counters")
      .update({ ...nextRow, version: expectedVersion + 1 })
      .eq("scope", "global")
      .eq("version", expectedVersion)
      .select("scope");
    if (!upd.error && Array.isArray(upd.data) && upd.data.length > 0) {
      return rejects;
    }
  }
  return null;
}

function parseWorkerExecutionSummary(
  row: Record<string, unknown> | null | undefined,
): WebhookWorkerExecutionSummary | undefined {
  if (!row) return undefined;
  const raw =
    row["rejects_by_reason"] && typeof row["rejects_by_reason"] === "object"
      ? (row["rejects_by_reason"] as Record<string, unknown>)
      : null;
  if (!raw || typeof raw["finishedAt"] !== "string" || typeof raw["workerId"] !== "string") {
    return undefined;
  }
  const triggerRaw = String(raw["trigger"] ?? "drain");
  const trigger: WebhookWorkerExecutionSummary["trigger"] =
    triggerRaw === "cron" ||
    triggerRaw === "manual" ||
    triggerRaw === "inline" ||
    triggerRaw === "drain"
      ? triggerRaw
      : "drain";
  return {
    workerId: String(raw["workerId"]),
    trigger,
    startedAt: String(raw["startedAt"] ?? raw["finishedAt"]),
    finishedAt: String(raw["finishedAt"]),
    durationMs: Math.max(0, Math.round(Number(raw["durationMs"] ?? 0))),
    recoveredCount: Math.max(0, Math.round(Number(raw["recoveredCount"] ?? 0))),
    processed: Math.max(0, Math.round(Number(raw["processed"] ?? 0))),
    completed: Math.max(0, Math.round(Number(raw["completed"] ?? 0))),
    retried: Math.max(0, Math.round(Number(raw["retried"] ?? 0))),
    deadLettered: Math.max(0, Math.round(Number(raw["deadLettered"] ?? 0))),
    ingested: Math.max(0, Math.round(Number(raw["ingested"] ?? 0))),
  };
}

export async function recordSuccessfulWorkerExecution(
  summary: WebhookWorkerExecutionSummary,
): Promise<void> {
  const client = await resolvePgWebhookClient(false);
  if (client) {
    if (!(await isPgTableReady("webhook_reliability_counters"))) return;
    await client.from("webhook_reliability_counters").upsert(
      {
        scope: "worker_last_success",
        received_total: 0,
        verified_total: 0,
        enqueued_total: Math.max(0, Math.round(summary.processed)),
        completed_total: Math.max(0, Math.round(summary.completed)),
        duplicate_total: 0,
        retry_total: Math.max(0, Math.round(summary.retried)),
        dlq_moved_total: Math.max(0, Math.round(summary.deadLettered)),
        replayed_total: 0,
        crash_recovered_total: Math.max(0, Math.round(summary.recoveredCount)),
        unauthorized_ignored_total: 0,
        purged_payloads_total: 0,
        rejects_by_reason: summary,
        latency_samples_ms: [Math.max(0, Math.round(summary.durationMs))],
        updated_at: summary.finishedAt,
      },
      { onConflict: "scope" },
    );
    return;
  }
  if (isDurableWebhookPostgresRequired()) return;
  await mutateLocalStore((state) => {
    state.lastWorkerExecution = summary;
  });
}

async function upsertPgAlertDirect(
  client: SupabaseClient,
  params: {
    severity: "warning" | "critical";
    code: WebhookReliabilityAlert["code"];
    endpoint?: WebhookEndpointKind | undefined;
    message: string;
    nowIso: string;
  },
): Promise<void> {
  if (!(await isPgTableReady("webhook_reliability_alerts"))) return;
  const msg = redactPiiAndTokensFromText(params.message).slice(0, 320);
  let q = client
    .from("webhook_reliability_alerts")
    .select("id,occurrence_count")
    .eq("code", params.code)
    .is("resolved_at", null)
    .limit(1);
  if (params.endpoint) {
    q = q.eq("endpoint", params.endpoint);
  } else {
    q = q.is("endpoint", null);
  }
  const { data } = await q;
  const existing = (data?.[0] ?? null) as Record<string, unknown> | null;
  if (existing?.["id"]) {
    await client
      .from("webhook_reliability_alerts")
      .update({
        occurrence_count: Number(existing["occurrence_count"] ?? 1) + 1,
        last_seen_at: params.nowIso,
        severity: params.severity,
        message: msg,
        updated_at: params.nowIso,
      })
      .eq("id", String(existing["id"]));
    return;
  }
  await client.from("webhook_reliability_alerts").insert({
    id: `wal_${crypto.randomUUID().slice(0, 12)}`,
    code: params.code,
    endpoint: params.endpoint ?? null,
    severity: params.severity,
    message: msg,
    occurrence_count: 1,
    first_seen_at: params.nowIso,
    last_seen_at: params.nowIso,
    updated_at: params.nowIso,
  });
}

async function resolvePgAlertDirect(
  client: SupabaseClient,
  code: WebhookReliabilityAlert["code"],
  nowIso: string,
): Promise<void> {
  if (!(await isPgTableReady("webhook_reliability_alerts"))) return;
  await client
    .from("webhook_reliability_alerts")
    .update({ resolved_at: nowIso, updated_at: nowIso })
    .eq("code", code)
    .is("resolved_at", null);
}

// ── Local Store Alert Helpers (Dev / Test Only) ──────────────────────────────

function upsertAlertUnlocked(
  state: WebhookReliabilityStoreState,
  params: {
    severity: "warning" | "critical";
    code: WebhookReliabilityAlert["code"];
    endpoint?: WebhookEndpointKind | undefined;
    message: string;
    nowIso: string;
  },
): void {
  const existing = state.alerts.find(
    (a) => a.code === params.code && a.endpoint === params.endpoint && !a.resolvedAt,
  );
  if (existing) {
    existing.count += 1;
    existing.lastSeenAt = params.nowIso;
    existing.severity = params.severity;
    existing.message = redactPiiAndTokensFromText(params.message).slice(0, 320);
    return;
  }
  state.alerts.unshift({
    id: `wal_${crypto.randomUUID().slice(0, 12)}`,
    severity: params.severity,
    code: params.code,
    ...(params.endpoint ? { endpoint: params.endpoint } : {}),
    message: redactPiiAndTokensFromText(params.message).slice(0, 320),
    count: 1,
    firstSeenAt: params.nowIso,
    lastSeenAt: params.nowIso,
  });
  if (state.alerts.length > 200) {
    state.alerts.length = 200;
  }
}

function resolveAlertUnlocked(
  state: WebhookReliabilityStoreState,
  code: WebhookReliabilityAlert["code"],
  nowIso: string,
): void {
  for (const a of state.alerts) {
    if (a.code === code && !a.resolvedAt) {
      a.resolvedAt = nowIso;
    }
  }
}

// ── Security Rejection & Receipt Telemetry ───────────────────────────────────

export async function recordWebhookSecurityReject(params: {
  endpoint: WebhookEndpointKind;
  reason: WebhookRejectReason;
  detail: string;
}): Promise<void> {
  const nowIso = new Date().toISOString();
  const safeDetail = redactPiiAndTokensFromText(params.detail).slice(0, 260);
  try {
    const client = await resolvePgWebhookClient(false);
    if (client) {
      const rpc = await callPgRpc<void>(client, "selliboo_tx_record_webhook_reject", {
        p_endpoint: params.endpoint,
        p_reason: params.reason,
        p_detail: safeDetail,
        p_spike_threshold: WEBHOOK_SLO_TARGETS.maxRejectSpikeCount,
        p_now: nowIso,
      });
      if (rpc.ok) return;
      if (rpc.missing) {
        const rejects = await bumpPgCountersDirect(client, {
          received: 1,
          rejectReason: params.reason,
        });
        if (params.reason === "missing_secret") {
          await upsertPgAlertDirect(client, {
            severity: "critical",
            code: "missing_webhook_secret",
            endpoint: params.endpoint,
            message: `${params.endpoint} webhook rejected: ${safeDetail}`,
            nowIso,
          });
        } else if (params.reason === "tenant_mismatch") {
          await upsertPgAlertDirect(client, {
            severity: "critical",
            code: "tenant_mismatch_detected",
            endpoint: params.endpoint,
            message: `${params.endpoint} webhook tenant/asset mismatch blocked (${safeDetail})`,
            nowIso,
          });
        } else if (
          rejects &&
          (params.reason === "invalid_signature" ||
            params.reason === "malformed_signature" ||
            params.reason === "missing_signature")
        ) {
          const sigRejects =
            rejects.invalid_signature + rejects.malformed_signature + rejects.missing_signature;
          if (sigRejects >= WEBHOOK_SLO_TARGETS.maxRejectSpikeCount) {
            await upsertPgAlertDirect(client, {
              severity: "warning",
              code: "signature_reject_spike",
              endpoint: params.endpoint,
              message: `Elevated webhook signature rejects (${sigRejects} total).`,
              nowIso,
            });
          }
        }
        return;
      }
      return;
    }

    // Never write ephemeral local JSON on Vercel/production for telemetry on rejected requests
    if (isDurableWebhookPostgresRequired()) return;

    await mutateLocalStore((state) => {
      state.counters.receivedTotal += 1;
      state.counters.verificationRejectsByReason[params.reason] =
        (state.counters.verificationRejectsByReason[params.reason] ?? 0) + 1;

      if (params.reason === "missing_secret") {
        upsertAlertUnlocked(state, {
          severity: "critical",
          code: "missing_webhook_secret",
          endpoint: params.endpoint,
          message: `${params.endpoint} webhook rejected: ${safeDetail}`,
          nowIso,
        });
      } else if (params.reason === "tenant_mismatch") {
        upsertAlertUnlocked(state, {
          severity: "critical",
          code: "tenant_mismatch_detected",
          endpoint: params.endpoint,
          message: `${params.endpoint} webhook tenant/asset mismatch blocked (${safeDetail})`,
          nowIso,
        });
      } else if (
        params.reason === "invalid_signature" ||
        params.reason === "malformed_signature" ||
        params.reason === "missing_signature"
      ) {
        const sigRejects =
          state.counters.verificationRejectsByReason.invalid_signature +
          state.counters.verificationRejectsByReason.malformed_signature +
          state.counters.verificationRejectsByReason.missing_signature;
        if (sigRejects >= WEBHOOK_SLO_TARGETS.maxRejectSpikeCount) {
          upsertAlertUnlocked(state, {
            severity: "warning",
            code: "signature_reject_spike",
            endpoint: params.endpoint,
            message: `Elevated webhook signature rejects (${sigRejects} total).`,
            nowIso,
          });
        }
      }
    });
  } catch {
    // Reject telemetry must never mask the security 401/403/413/503 HTTP response
  }
}

export async function recordWebhookUnauthorizedIgnored(count = 1): Promise<void> {
  if (count <= 0) return;
  try {
    const client = await resolvePgWebhookClient(false);
    if (client) {
      await bumpPgCountersDirect(client, { unauthorizedIgnored: count });
      return;
    }
    if (isDurableWebhookPostgresRequired()) return;
    await mutateLocalStore((state) => {
      state.counters.unauthorizedIgnoredTotal += count;
    });
  } catch {
    // Non-blocking counter update
  }
}

// ── Durable Transactional Event Deduplication (Paystack / TikTok / Direct) ───

export async function claimDurableWebhookEventIdempotency(params: {
  endpoint: WebhookEndpointKind;
  provider: string;
  idempotencyKey: string;
  rawBytesSha256: string;
  tenantUserId?: string | undefined;
  tenantSlug?: string | undefined;
  appId?: string | undefined;
}): Promise<{
  receiptId: string;
  duplicate: boolean;
  storageBackend: "postgres" | "local_test_file";
  durablyCommitted: boolean;
}> {
  checkInjectedPersistFailure();
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const idemRetentionDays = parseRetentionDays(
    process.env["WEBHOOK_IDEMPOTENCY_RETENTION_DAYS"],
    DEFAULT_WEBHOOK_IDEMPOTENCY_RETENTION_DAYS,
    1,
    365,
  );
  const idemExpiresAt = new Date(now + idemRetentionDays * 86_400_000).toISOString();
  const receiptId = `rcpt_${crypto.randomUUID().slice(0, 12)}`;
  const tenantUserId = (params.tenantUserId ?? "").trim();

  const client = await resolvePgWebhookClient(true);
  if (client) {
    let duplicate = false;
    const { error: insErr } = await client.from("webhook_idempotency_keys").insert({
      endpoint: params.endpoint,
      idempotency_key: params.idempotencyKey,
      tenant_user_id: tenantUserId,
      job_id: null,
      expires_at: idemExpiresAt,
      created_at: nowIso,
      updated_at: nowIso,
    });
    if (insErr) {
      if (isPgUniqueViolation(insErr)) {
        const { data: renewed, error: renewErr } = await client
          .from("webhook_idempotency_keys")
          .update({
            tenant_user_id: tenantUserId,
            job_id: null,
            expires_at: idemExpiresAt,
            created_at: nowIso,
            updated_at: nowIso,
          })
          .eq("endpoint", params.endpoint)
          .eq("idempotency_key", params.idempotencyKey)
          .lte("expires_at", nowIso)
          .select("idempotency_key");
        if (renewErr) {
          throw new WebhookDurabilityError("webhook_idempotency_keys", renewErr.message);
        }
        duplicate = !renewed || renewed.length === 0;
      } else {
        throw new WebhookDurabilityError("webhook_idempotency_keys", insErr.message);
      }
    }

    if (await isPgTableReady("webhook_inbox_receipts")) {
      const { error: rcptErr } = await client.from("webhook_inbox_receipts").insert({
        id: receiptId,
        endpoint: params.endpoint,
        provider: params.provider,
        app_id: params.appId ?? "",
        tenant_user_id: tenantUserId,
        tenant_slug: params.tenantSlug ?? "",
        raw_payload_sha256: params.rawBytesSha256,
        signature_verified: true,
        verified_secret_source: "app_env",
        items_received: 1,
        items_enqueued: duplicate ? 0 : 1,
        items_duplicated: duplicate ? 1 : 0,
        items_ignored: 0,
        worker_id: getWebhookWorkerId(),
        received_at: nowIso,
        updated_at: nowIso,
      });
      if (rcptErr) {
        if (!duplicate) {
          await client
            .from("webhook_idempotency_keys")
            .delete()
            .eq("endpoint", params.endpoint)
            .eq("idempotency_key", params.idempotencyKey);
        }
        throw new WebhookDurabilityError("webhook_inbox_receipts", rcptErr.message);
      }
    }

    await bumpPgCountersDirect(client, {
      received: 1,
      verified: 1,
      ...(duplicate ? { duplicate: 1 } : { enqueued: 1 }),
    });

    return {
      receiptId,
      duplicate,
      storageBackend: "postgres",
      durablyCommitted: true,
    };
  }

  return mutateLocalStore((state) => {
    state.counters.receivedTotal += 1;
    state.counters.verifiedTotal += 1;
    const compositeKey = `${params.endpoint}:${params.idempotencyKey}`;
    const existing = state.idempotencyIndex[compositeKey];
    if (existing && Date.parse(existing.expiresAt) > now) {
      state.counters.duplicateTotal += 1;
      return {
        receiptId,
        duplicate: true,
        storageBackend: "local_test_file" as const,
        durablyCommitted: true,
      };
    }
    state.idempotencyIndex[compositeKey] = {
      jobId: receiptId,
      endpoint: params.endpoint,
      createdAt: nowIso,
      expiresAt: idemExpiresAt,
      tenantUserId,
    };
    state.counters.enqueuedTotal += 1;
    return {
      receiptId,
      duplicate: false,
      storageBackend: "local_test_file" as const,
      durablyCommitted: true,
    };
  });
}

// ── Durable Transactional Enqueue with Unique Idempotency Key ────────────────

export interface EnqueueVerifiedWebhookItemInput {
  provider:
    | "facebook_page"
    | "instagram_via_meta"
    | "instagram_direct"
    | "whatsapp_waba"
    | "tiktok"
    | "paystack";
  endpoint: WebhookEndpointKind;
  appId: string;
  assetId: string;
  tenantUserId: string;
  tenantSlug: string;
  eventKind: string;
  field: string;
  remoteEventId?: string | undefined;
  fallbackFingerprintSource: unknown;
  conversationKey: string;
  verifiedSecretSource:
    "app_env" | "app_scoped_env" | "tenant_channel" | "paystack_secret" | "tiktok_app_secret";
  /** Decrypted structured item payload executed by the durable worker (encrypted at rest). */
  itemPayload: Record<string, unknown>;
  /** Strictly redacted non-PII summary for audit drawers. */
  payloadSummary: string;
  maxAttempts?: number | undefined;
}

export interface EnqueueVerifiedBatchResult {
  receiptId: string;
  enqueuedJobs: RedactedWebhookQueueItem[];
  duplicateKeys: string[];
  duplicateCount: number;
  storageBackend: "postgres" | "local_test_file";
  durablyCommitted: boolean;
}

/**
 * Atomically persist a verified webhook batch BEFORE returning HTTP 2xx.
 *
 * - PostgreSQL mode (mandatory on Vercel & production): invokes
 *   `selliboo_tx_enqueue_webhook_batch` inside a single DB transaction (receipt +
 *   `webhook_idempotency_keys` primary-key deduplication + `webhook_queue_jobs`
 *   insert + persistent counter increment). If the RPC is not yet deployed, falls
 *   back to per-row PostgREST writes guarded by PostgreSQL unique constraints
 *   (`23505`) with compensating rollback on write errors.
 * - Local test/dev mode (never on Vercel/production): atomic temp+rename JSON write.
 */
export async function enqueueVerifiedWebhookBatch(params: {
  signatureVerified: true;
  rawBytesSha256: string;
  items: readonly EnqueueVerifiedWebhookItemInput[];
  ignoredCount?: number | undefined;
  endpoint?: WebhookEndpointKind | undefined;
}): Promise<EnqueueVerifiedBatchResult> {
  if (params.signatureVerified !== true) {
    throw new Error("Refusing to enqueue unverified webhook payload.");
  }

  checkInjectedPersistFailure();

  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const rawRetentionDays = parseRetentionDays(
    process.env["WEBHOOK_RAW_RETENTION_DAYS"],
    DEFAULT_WEBHOOK_RAW_RETENTION_DAYS,
  );
  const idemRetentionDays = parseRetentionDays(
    process.env["WEBHOOK_IDEMPOTENCY_RETENTION_DAYS"],
    DEFAULT_WEBHOOK_IDEMPOTENCY_RETENTION_DAYS,
    1,
    365,
  );
  const rawExpiresAt = new Date(now + rawRetentionDays * 86_400_000).toISOString();
  const idemExpiresAt = new Date(now + idemRetentionDays * 86_400_000).toISOString();
  const receiptId = `rcpt_${crypto.randomUUID().slice(0, 12)}`;
  const ignoredCount = Math.max(0, Math.floor(params.ignoredCount ?? 0));

  const prepared = params.items.map((item) => {
    const fallbackDigest = sha256Hex(canonicalizeForHash(item.fallbackFingerprintSource));
    const idempotencyKey = buildWebhookIdempotencyKey({
      provider: item.provider,
      appId: item.appId,
      assetId: item.assetId,
      eventKind: item.eventKind,
      remoteEventId: item.remoteEventId,
      fallbackDigest,
    });
    const jobId = `whj_${crypto.randomUUID().slice(0, 12)}`;
    const encryptedPayload = encryptVerifiedPayload(JSON.stringify(item.itemPayload));
    const maxAttempts = Math.max(1, Math.min(20, item.maxAttempts ?? DEFAULT_WEBHOOK_MAX_ATTEMPTS));
    const payloadSummary = redactPiiAndTokensFromText(item.payloadSummary).slice(0, 240);
    return {
      item,
      jobId,
      idempotencyKey,
      encryptedPayload,
      maxAttempts,
      payloadSummary,
    };
  });

  const client = await resolvePgWebhookClient(true);
  if (client) {
    const first = prepared[0]?.item;
    const receiptPayload = {
      id: receiptId,
      endpoint: params.endpoint ?? first?.endpoint ?? "meta",
      provider: first?.provider ?? "facebook_page",
      app_id: first?.appId ?? "",
      tenant_user_id: first?.tenantUserId ?? "",
      tenant_slug: first?.tenantSlug ?? "",
      raw_payload_sha256: params.rawBytesSha256,
      signature_verified: true,
      verified_secret_source: first?.verifiedSecretSource ?? "app_env",
      worker_id: getWebhookWorkerId(),
      received_at: nowIso,
    };

    const rpcItems = prepared.map((p) => ({
      id: p.jobId,
      provider: p.item.provider,
      endpoint: p.item.endpoint,
      app_id: p.item.appId,
      asset_id: p.item.assetId,
      tenant_user_id: p.item.tenantUserId,
      tenant_slug: p.item.tenantSlug,
      event_kind: p.item.eventKind,
      field: p.item.field,
      conversation_key: p.item.conversationKey,
      idempotency_key: p.idempotencyKey,
      verified_secret_source: p.item.verifiedSecretSource,
      raw_payload_sha256: params.rawBytesSha256,
      encrypted_payload: p.encryptedPayload,
      payload_summary: p.payloadSummary,
      max_attempts: p.maxAttempts,
      next_attempt_at: nowIso,
      raw_expires_at: rawExpiresAt,
      received_at: nowIso,
    }));

    const rpcRes = await callPgRpc<{
      receipt_id?: string;
      enqueued_jobs?: Array<{ id: string; sequence_no: number; idempotency_key: string }>;
      duplicate_keys?: string[];
    }>(client, "selliboo_tx_enqueue_webhook_batch", {
      p_receipt: receiptPayload,
      p_items: rpcItems,
      p_idem_expires_at: idemExpiresAt,
      p_ignored_count: ignoredCount,
    });

    if (rpcRes.ok && rpcRes.data) {
      const seqById = new Map<string, number>();
      for (const row of rpcRes.data.enqueued_jobs ?? []) {
        seqById.set(String(row.id), Number(row.sequence_no ?? 0));
      }
      const enqueuedJobs: RedactedWebhookQueueItem[] = [];
      for (const p of prepared) {
        const seq = seqById.get(p.jobId);
        if (seq === undefined) continue;
        enqueuedJobs.push(
          toRedactedQueueItem({
            id: p.jobId,
            receiptId,
            provider: p.item.provider,
            endpoint: p.item.endpoint,
            appId: p.item.appId,
            assetId: p.item.assetId,
            tenantUserId: p.item.tenantUserId,
            tenantSlug: p.item.tenantSlug,
            eventKind: p.item.eventKind,
            field: p.item.field,
            idempotencyKey: p.idempotencyKey,
            conversationKey: p.item.conversationKey,
            sequence: seq,
            signatureVerified: true,
            verifiedSecretSource: p.item.verifiedSecretSource,
            rawPayloadSha256: params.rawBytesSha256,
            encryptedPayload: p.encryptedPayload,
            status: "pending",
            attempts: 0,
            maxAttempts: p.maxAttempts,
            receivedAt: nowIso,
            nextAttemptAt: nowIso,
            replayCount: 0,
            rawExpiresAt,
            payloadSummary: p.payloadSummary,
          }),
        );
      }
      const duplicateKeys = Array.isArray(rpcRes.data.duplicate_keys)
        ? rpcRes.data.duplicate_keys.map(String)
        : [];
      return {
        receiptId: String(rpcRes.data.receipt_id || receiptId),
        enqueuedJobs,
        duplicateKeys,
        duplicateCount: duplicateKeys.length,
        storageBackend: "postgres",
        durablyCommitted: true,
      };
    }

    if (rpcRes.ok) {
      throw new WebhookDurabilityError(
        "webhook_queue_jobs",
        "Transactional enqueue RPC returned an empty payload",
      );
    }
    if (!rpcRes.missing) {
      throw new WebhookDurabilityError(
        "webhook_queue_jobs",
        rpcRes.error || "Transactional enqueue RPC failed",
      );
    }

    // Direct PostgreSQL table-level transactional fallback when RPC is missing
    // Uses primary-key / unique-constraint deduplication (23505) + compensating rollback on error.
    const receiptsReady = await isPgTableReady("webhook_inbox_receipts");
    if (receiptsReady) {
      const { error: rcptErr } = await client.from("webhook_inbox_receipts").insert({
        ...receiptPayload,
        items_received: prepared.length,
        items_enqueued: 0,
        items_duplicated: 0,
        items_ignored: ignoredCount,
        updated_at: nowIso,
      });
      if (rcptErr) {
        throw new WebhookDurabilityError("webhook_inbox_receipts", rcptErr.message);
      }
    }

    const insertedKeys: Array<{ endpoint: string; idempotency_key: string }> = [];
    const insertedJobIds: string[] = [];
    const enqueuedJobs: RedactedWebhookQueueItem[] = [];
    const duplicateKeys: string[] = [];

    try {
      for (const p of prepared) {
        // 1) Atomic DB-level deduplication claim on PRIMARY KEY (endpoint, idempotency_key)
        const { error: keyErr } = await client.from("webhook_idempotency_keys").insert({
          endpoint: p.item.endpoint,
          idempotency_key: p.idempotencyKey,
          tenant_user_id: p.item.tenantUserId,
          job_id: null,
          expires_at: idemExpiresAt,
          created_at: nowIso,
          updated_at: nowIso,
        });
        if (keyErr) {
          if (!isPgUniqueViolation(keyErr)) {
            throw new WebhookDurabilityError("webhook_idempotency_keys", keyErr.message);
          }
          // Existing key: reclaim ONLY if expired (`expires_at <= nowIso`)
          const { data: renewed, error: renewErr } = await client
            .from("webhook_idempotency_keys")
            .update({
              tenant_user_id: p.item.tenantUserId,
              job_id: null,
              expires_at: idemExpiresAt,
              created_at: nowIso,
              updated_at: nowIso,
            })
            .eq("endpoint", p.item.endpoint)
            .eq("idempotency_key", p.idempotencyKey)
            .lte("expires_at", nowIso)
            .select("idempotency_key");
          if (renewErr) {
            throw new WebhookDurabilityError("webhook_idempotency_keys", renewErr.message);
          }
          if (!renewed || renewed.length === 0) {
            duplicateKeys.push(p.idempotencyKey);
            continue;
          }
          // Remove expired job row before re-inserting
          await client
            .from("webhook_queue_jobs")
            .delete()
            .eq("endpoint", p.item.endpoint)
            .eq("idempotency_key", p.idempotencyKey);
        } else {
          insertedKeys.push({ endpoint: p.item.endpoint, idempotency_key: p.idempotencyKey });
        }

        // 2) Insert normalized durable queue job row
        const rowToInsert: Record<string, unknown> = {
          id: p.jobId,
          receipt_id: receiptsReady ? receiptId : null,
          provider: p.item.provider,
          endpoint: p.item.endpoint,
          app_id: p.item.appId,
          asset_id: p.item.assetId,
          tenant_user_id: p.item.tenantUserId,
          tenant_slug: p.item.tenantSlug,
          event_kind: p.item.eventKind,
          field: p.item.field,
          conversation_key: p.item.conversationKey,
          idempotency_key: p.idempotencyKey,
          signature_verified: true,
          verified_secret_source: p.item.verifiedSecretSource,
          raw_payload_sha256: params.rawBytesSha256,
          encrypted_payload: p.encryptedPayload,
          payload_summary: p.payloadSummary,
          status: "pending",
          attempts: 0,
          max_attempts: p.maxAttempts,
          next_attempt_at: nowIso,
          locked_by: null,
          lease_token: null,
          locked_until: null,
          last_error: null,
          replay_count: 0,
          raw_expires_at: rawExpiresAt,
          payload: {},
          created_at: nowIso,
          updated_at: nowIso,
        };

        const { data: jobRow, error: jobErr } = await client
          .from("webhook_queue_jobs")
          .insert(rowToInsert)
          .select("*")
          .single();

        if (jobErr) {
          if (isPgUniqueViolation(jobErr)) {
            duplicateKeys.push(p.idempotencyKey);
            continue;
          }
          throw new WebhookDurabilityError("webhook_queue_jobs", jobErr.message);
        }

        insertedJobIds.push(p.jobId);
        await client
          .from("webhook_idempotency_keys")
          .update({ job_id: p.jobId, updated_at: nowIso })
          .eq("endpoint", p.item.endpoint)
          .eq("idempotency_key", p.idempotencyKey);

        enqueuedJobs.push(toRedactedQueueItem(pgRowToStoredJob(jobRow as Record<string, unknown>)));
      }

      if (receiptsReady) {
        await client
          .from("webhook_inbox_receipts")
          .update({
            items_enqueued: enqueuedJobs.length,
            items_duplicated: duplicateKeys.length,
            updated_at: nowIso,
          })
          .eq("id", receiptId);
      }

      await bumpPgCountersDirect(client, {
        received: 1,
        verified: 1,
        enqueued: enqueuedJobs.length,
        duplicate: duplicateKeys.length,
        unauthorizedIgnored: ignoredCount,
      });

      return {
        receiptId,
        enqueuedJobs,
        duplicateKeys,
        duplicateCount: duplicateKeys.length,
        storageBackend: "postgres",
        durablyCommitted: true,
      };
    } catch (err) {
      // Compensating rollback so failed batch never leaves orphan idempotency keys or partial jobs
      if (insertedJobIds.length > 0) {
        await client.from("webhook_queue_jobs").delete().in("id", insertedJobIds);
      }
      for (const k of insertedKeys) {
        await client
          .from("webhook_idempotency_keys")
          .delete()
          .eq("endpoint", k.endpoint)
          .eq("idempotency_key", k.idempotency_key);
      }
      if (receiptsReady) {
        await client.from("webhook_inbox_receipts").delete().eq("id", receiptId);
      }
      throw err;
    }
  }

  // Non-production / Vitest local file store (blocked on Vercel & production by resolvePgWebhookClient)
  return mutateLocalStore((state) => {
    state.counters.receivedTotal += 1;
    state.counters.verifiedTotal += 1;
    if (ignoredCount > 0) {
      state.counters.unauthorizedIgnoredTotal += ignoredCount;
    }

    const enqueuedJobs: RedactedWebhookQueueItem[] = [];
    const duplicateKeys: string[] = [];

    for (const p of prepared) {
      const existingIdx = state.idempotencyIndex[p.idempotencyKey];
      if (existingIdx && Date.parse(existingIdx.expiresAt) > now) {
        state.counters.duplicateTotal += 1;
        duplicateKeys.push(p.idempotencyKey);
        continue;
      }

      const seq = state.nextSequence++;
      const stored: StoredWebhookQueueJob = {
        id: p.jobId,
        receiptId,
        provider: p.item.provider,
        endpoint: p.item.endpoint,
        appId: p.item.appId,
        assetId: p.item.assetId,
        tenantUserId: p.item.tenantUserId,
        tenantSlug: p.item.tenantSlug,
        eventKind: p.item.eventKind,
        field: p.item.field,
        idempotencyKey: p.idempotencyKey,
        conversationKey: p.item.conversationKey,
        sequence: seq,
        signatureVerified: true,
        verifiedSecretSource: p.item.verifiedSecretSource,
        rawPayloadSha256: params.rawBytesSha256,
        encryptedPayload: p.encryptedPayload,
        status: "pending",
        attempts: 0,
        maxAttempts: p.maxAttempts,
        receivedAt: nowIso,
        nextAttemptAt: nowIso,
        replayCount: 0,
        rawExpiresAt,
        payloadSummary: p.payloadSummary,
      };

      state.jobs[p.jobId] = stored;
      state.idempotencyIndex[p.idempotencyKey] = {
        jobId: p.jobId,
        endpoint: p.item.endpoint,
        createdAt: nowIso,
        expiresAt: idemExpiresAt,
        tenantUserId: p.item.tenantUserId,
      };
      state.counters.enqueuedTotal += 1;
      enqueuedJobs.push(toRedactedQueueItem(stored));
    }

    const allJobs = Object.values(state.jobs);
    if (allJobs.length > 2500) {
      const completedOldest = allJobs
        .filter((j) => j.status === "completed")
        .sort((a, b) => a.sequence - b.sequence);
      const toRemove = allJobs.length - 2500;
      for (let i = 0; i < Math.min(toRemove, completedOldest.length); i++) {
        delete state.jobs[completedOldest[i]!.id];
      }
    }

    return {
      receiptId,
      enqueuedJobs,
      duplicateKeys,
      duplicateCount: duplicateKeys.length,
      storageBackend: "local_test_file" as const,
      durablyCommitted: true,
    };
  });
}

// ── Atomic Lease Claim, Renewal, Completion & Failure (PostgreSQL) ───────────

/**
 * Claims the next due webhook job atomically across Vercel serverless workers
 * using PostgreSQL `FOR UPDATE SKIP LOCKED` (`selliboo_tx_claim_webhook_job`),
 * respecting per-conversation active-lease ordering and reclaiming expired leases.
 */
export async function pgClaimNextWebhookJob(params: {
  workerId: string;
  leaseSeconds?: number;
  jobId?: string | undefined;
  ignoreNextAttemptAt?: boolean | undefined;
  nowIso?: string | undefined;
}): Promise<{ handled: boolean; job: Record<string, unknown> | null }> {
  const client = await resolvePgWebhookClient(false);
  if (!client) return { handled: false, job: null };
  const rpcRes = await callPgRpc<Record<string, unknown> | Record<string, unknown>[] | null>(
    client,
    "selliboo_tx_claim_webhook_job",
    {
      p_worker_id: params.workerId,
      p_lease_seconds: Math.max(1, Math.min(600, Math.floor(params.leaseSeconds ?? 60))),
      p_job_id: params.jobId ?? null,
      p_ignore_next_attempt: Boolean(params.ignoreNextAttemptAt),
      p_now: params.nowIso ?? new Date().toISOString(),
    },
  );
  if (!rpcRes.ok) {
    if (rpcRes.missing) return { handled: false, job: null };
    throw new Error(`Webhook claim RPC failed: ${rpcRes.error}`);
  }
  const row = Array.isArray(rpcRes.data) ? (rpcRes.data[0] ?? null) : (rpcRes.data ?? null);
  return { handled: true, job: row && typeof row === "object" && row["id"] ? row : null };
}

/**
 * Renews an active worker lease while a long-running webhook job is executing.
 * Fenced by `leaseToken` so a stalled worker can never extend a reclaimed job's lease.
 */
export async function renewWebhookJobLease(params: {
  jobId: string;
  leaseToken: string;
  leaseMs?: number | undefined;
}): Promise<boolean> {
  const client = await resolvePgWebhookClient(false);
  if (!client) return false;
  const leaseMs = Math.max(1_000, Math.min(600_000, params.leaseMs ?? DEFAULT_WEBHOOK_LEASE_MS));
  const nowIso = new Date().toISOString();
  const nextUntil = new Date(Date.now() + leaseMs).toISOString();
  const { data, error } = await client
    .from("webhook_queue_jobs")
    .update({ locked_until: nextUntil, updated_at: nowIso })
    .eq("id", params.jobId)
    .eq("status", "processing")
    .eq("lease_token", params.leaseToken)
    .select("id");
  return !error && Array.isArray(data) && data.length > 0;
}

async function claimPgJobWithFallback(
  client: SupabaseClient,
  params: {
    workerId: string;
    leaseMs: number;
    nowMs: number;
    jobId?: string | undefined;
    ignoreNextAttemptAt?: boolean | undefined;
  },
): Promise<{
  job: StoredWebhookQueueJob;
  leaseToken: string;
  reclaimed: boolean;
} | null> {
  const nowIso = new Date(params.nowMs).toISOString();
  const leaseSeconds = Math.max(1, Math.min(600, Math.ceil(params.leaseMs / 1000)));
  const rpc = await pgClaimNextWebhookJob({
    workerId: params.workerId,
    leaseSeconds,
    jobId: params.jobId,
    ignoreNextAttemptAt: params.ignoreNextAttemptAt,
    nowIso,
  });
  if (rpc.handled) {
    if (!rpc.job) {
      // If a specific jobId was requested and is unverified or purged, dead-letter it cleanly
      if (params.jobId) {
        const { data: badRow } = await client
          .from("webhook_queue_jobs")
          .select("id,status,signature_verified,encrypted_payload")
          .eq("id", params.jobId)
          .maybeSingle();
        if (
          badRow &&
          badRow["status"] !== "completed" &&
          badRow["status"] !== "dead_letter" &&
          (badRow["signature_verified"] === false || !badRow["encrypted_payload"])
        ) {
          const reason =
            badRow["signature_verified"] === false
              ? "Blocked: unverified webhook payload cannot be processed."
              : "Raw verified payload was purged by retention policy.";
          await client
            .from("webhook_queue_jobs")
            .update({
              status: "dead_letter",
              dead_lettered_at: nowIso,
              last_error: reason,
              locked_by: null,
              lease_token: null,
              locked_until: null,
              updated_at: nowIso,
            })
            .eq("id", params.jobId);
        }
      }
      return null;
    }
    const stored = pgRowToStoredJob(rpc.job);
    return {
      job: stored,
      leaseToken: stored.leaseToken || String(rpc.job["lease_token"] ?? ""),
      reclaimed: false,
    };
  }

  // Direct CAS fallback when RPC is not deployed
  const query = params.jobId
    ? client.from("webhook_queue_jobs").select("*").eq("id", params.jobId).limit(1)
    : client
        .from("webhook_queue_jobs")
        .select("*")
        .in("status", ["pending", "retry_scheduled", "processing"])
        .order("sequence_no", { ascending: true })
        .limit(25);

  const { data: candidates, error } = await query;
  if (error || !candidates || candidates.length === 0) return null;

  for (const raw of candidates as Record<string, unknown>[]) {
    const stored = pgRowToStoredJob(raw);
    if (stored.status === "completed" || stored.status === "dead_letter") continue;

    let reclaimed = false;
    if (stored.status === "processing") {
      const leaseExp = stored.leaseExpiresAt ? Date.parse(stored.leaseExpiresAt) : 0;
      if (leaseExp > params.nowMs) continue;
      reclaimed = true;
    } else if (
      !params.ignoreNextAttemptAt &&
      stored.nextAttemptAt &&
      Date.parse(stored.nextAttemptAt) > params.nowMs
    ) {
      continue;
    }

    if (!stored.signatureVerified || !stored.encryptedPayload) {
      const reason = !stored.signatureVerified
        ? "Blocked: unverified webhook payload cannot be processed."
        : "Raw verified payload was purged by retention policy.";
      await client
        .from("webhook_queue_jobs")
        .update({
          status: "dead_letter",
          dead_lettered_at: nowIso,
          last_error: reason,
          locked_by: null,
          lease_token: null,
          locked_until: null,
          updated_at: nowIso,
        })
        .eq("id", stored.id);
      continue;
    }

    // Cross-instance per-conversation active-lease barrier
    if (stored.conversationKey) {
      const { data: activeConv } = await client
        .from("webhook_queue_jobs")
        .select("id,locked_until")
        .eq("conversation_key", stored.conversationKey)
        .eq("status", "processing");
      const blocked = ((activeConv ?? []) as Record<string, unknown>[]).some((r) => {
        if (String(r["id"]) === stored.id) return false;
        const exp = r["locked_until"] ? Date.parse(String(r["locked_until"])) : 0;
        return exp > params.nowMs;
      });
      if (blocked) continue;
    }

    const expectedVersion = Number(raw["version"] ?? 1);
    const leaseToken = `lease_${crypto.randomUUID().replace(/-/g, "")}`;
    const lockedUntil = new Date(params.nowMs + params.leaseMs).toISOString();
    const nextAttempts = stored.attempts + 1;

    const { data: claimedRows, error: casErr } = await client
      .from("webhook_queue_jobs")
      .update({
        status: "processing",
        attempts: nextAttempts,
        locked_by: params.workerId,
        lease_token: leaseToken,
        processing_started_at: nowIso,
        locked_until: lockedUntil,
        version: expectedVersion + 1,
        updated_at: nowIso,
      })
      .eq("id", stored.id)
      .eq("status", stored.status)
      .eq("version", expectedVersion)
      .select("*");

    if (casErr || !claimedRows || claimedRows.length === 0) {
      // Lost CAS race to another concurrent serverless worker — try next candidate
      continue;
    }

    const attemptsReady = await isPgTableReady("webhook_job_attempts");
    if (reclaimed) {
      if (attemptsReady) {
        await client
          .from("webhook_job_attempts")
          .update({
            status: "lease_expired",
            finished_at: nowIso,
            error_message: "Worker lease expired before completion.",
            updated_at: nowIso,
          })
          .eq("job_id", stored.id)
          .eq("status", "claimed");
      }
      await bumpPgCountersDirect(client, { crashRecovered: 1 });
    }

    if (attemptsReady) {
      await client.from("webhook_job_attempts").upsert(
        {
          id: `wha_${crypto.randomUUID().replace(/-/g, "")}`,
          job_id: stored.id,
          attempt_number: nextAttempts,
          worker_id: params.workerId,
          lease_token: leaseToken,
          status: "claimed",
          started_at: nowIso,
          finished_at: null,
          error_message: null,
          updated_at: nowIso,
        },
        { onConflict: "job_id,attempt_number" },
      );
    }

    const claimedJob = pgRowToStoredJob(claimedRows[0] as Record<string, unknown>);
    return { job: claimedJob, leaseToken, reclaimed };
  }

  return null;
}

async function completePgJobWithFallback(
  client: SupabaseClient,
  params: {
    job: StoredWebhookQueueJob;
    leaseToken: string;
    latencyMs: number;
    finishIso: string;
  },
): Promise<boolean> {
  const rpc = await callPgRpc<boolean>(client, "selliboo_tx_complete_webhook_job", {
    p_job_id: params.job.id,
    p_lease_token: params.leaseToken || null,
    p_latency_ms: Math.max(0, Math.round(params.latencyMs)),
    p_now: params.finishIso,
  });
  if (rpc.ok) return Boolean(rpc.data);
  if (!rpc.missing) {
    throw new Error(`Webhook complete RPC failed: ${rpc.error}`);
  }

  let upd = client
    .from("webhook_queue_jobs")
    .update({
      status: "completed",
      completed_at: params.finishIso,
      locked_by: null,
      lease_token: null,
      locked_until: null,
      last_error: null,
      latency_ms: Math.max(0, Math.round(params.latencyMs)),
      updated_at: params.finishIso,
    })
    .eq("id", params.job.id)
    .eq("status", "processing");
  if (params.leaseToken) {
    upd = upd.eq("lease_token", params.leaseToken);
  }
  const { data, error } = await upd.select("id");
  if (error) throw new Error(`Failed to complete webhook job: ${error.message}`);
  if (!data || data.length === 0) return false;

  if (await isPgTableReady("webhook_job_attempts")) {
    await client
      .from("webhook_job_attempts")
      .update({
        status: "completed",
        finished_at: params.finishIso,
        latency_ms: Math.max(0, Math.round(params.latencyMs)),
        error_message: null,
        updated_at: params.finishIso,
      })
      .eq("job_id", params.job.id)
      .eq("attempt_number", params.job.attempts);
  }

  if (await isPgTableReady("webhook_dead_letters")) {
    await client
      .from("webhook_dead_letters")
      .update({
        resolved_at: params.finishIso,
        resolution_note: "Resolved via replay completion",
        updated_at: params.finishIso,
      })
      .eq("job_id", params.job.id)
      .is("resolved_at", null);
  }

  await bumpPgCountersDirect(client, {
    completed: 1,
    latencySampleMs: params.latencyMs,
  });

  const { data: remainingDlq } = await client
    .from("webhook_queue_jobs")
    .select("id")
    .eq("status", "dead_letter")
    .limit(1);
  if (!remainingDlq || remainingDlq.length === 0) {
    await resolvePgAlertDirect(client, "dlq_non_empty", params.finishIso);
  }

  return true;
}

async function failPgJobWithFallback(
  client: SupabaseClient,
  params: {
    job: StoredWebhookQueueJob;
    leaseToken: string;
    errMsg: string;
    retryDelayMs: number;
    dlqExpiresAt: string;
    failMs: number;
    failIso: string;
  },
): Promise<WebhookJobStatus | "skipped"> {
  const rpc = await callPgRpc<string>(client, "selliboo_tx_fail_webhook_job", {
    p_job_id: params.job.id,
    p_lease_token: params.leaseToken || null,
    p_error: params.errMsg,
    p_retry_delay_ms: Math.max(1, Math.round(params.retryDelayMs)),
    p_dlq_expires_at: params.dlqExpiresAt,
    p_now: params.failIso,
  });
  if (rpc.ok) {
    if (rpc.data === "dead_letter" || rpc.data === "retry_scheduled") return rpc.data;
    return "skipped";
  }
  if (!rpc.missing) {
    throw new Error(`Webhook fail RPC failed: ${rpc.error}`);
  }

  const isDlq = params.job.attempts >= params.job.maxAttempts;
  const extendedRawExp =
    Date.parse(params.dlqExpiresAt) > Date.parse(params.job.rawExpiresAt)
      ? params.dlqExpiresAt
      : params.job.rawExpiresAt;
  const nextAttemptAt = new Date(params.failMs + Math.max(1, params.retryDelayMs)).toISOString();

  let upd = client
    .from("webhook_queue_jobs")
    .update(
      isDlq
        ? {
            status: "dead_letter",
            dead_lettered_at: params.failIso,
            locked_by: null,
            lease_token: null,
            locked_until: null,
            last_error: params.errMsg,
            raw_expires_at: extendedRawExp,
            updated_at: params.failIso,
          }
        : {
            status: "retry_scheduled",
            next_attempt_at: nextAttemptAt,
            locked_by: null,
            lease_token: null,
            locked_until: null,
            last_error: params.errMsg,
            updated_at: params.failIso,
          },
    )
    .eq("id", params.job.id)
    .eq("status", "processing");
  if (params.leaseToken) {
    upd = upd.eq("lease_token", params.leaseToken);
  }
  const { data, error } = await upd.select("id");
  if (error) throw new Error(`Failed to record webhook failure: ${error.message}`);
  if (!data || data.length === 0) return "skipped";

  if (await isPgTableReady("webhook_job_attempts")) {
    await client
      .from("webhook_job_attempts")
      .update({
        status: isDlq ? "dead_letter" : "retry_scheduled",
        finished_at: params.failIso,
        next_attempt_at: isDlq ? null : nextAttemptAt,
        error_message: params.errMsg,
        updated_at: params.failIso,
      })
      .eq("job_id", params.job.id)
      .eq("attempt_number", params.job.attempts);
  }

  if (isDlq) {
    if (await isPgTableReady("webhook_dead_letters")) {
      await client.from("webhook_dead_letters").upsert(
        {
          id: `dlq_${crypto.randomUUID().replace(/-/g, "")}`,
          job_id: params.job.id,
          receipt_id: params.job.receiptId || null,
          endpoint: params.job.endpoint,
          provider: params.job.provider,
          tenant_user_id: params.job.tenantUserId,
          tenant_slug: params.job.tenantSlug,
          asset_id: params.job.assetId,
          event_kind: params.job.eventKind,
          idempotency_key: params.job.idempotencyKey,
          conversation_key: params.job.conversationKey,
          attempts: params.job.attempts,
          max_attempts: params.job.maxAttempts,
          last_error: params.errMsg,
          payload_summary: params.job.payloadSummary,
          encrypted_payload: params.job.encryptedPayload ?? null,
          raw_expires_at: extendedRawExp,
          dead_lettered_at: params.failIso,
          replay_count: params.job.replayCount,
          resolved_at: null,
          resolution_note: null,
          updated_at: params.failIso,
        },
        { onConflict: "job_id" },
      );
    }
    await bumpPgCountersDirect(client, { dlqMoved: 1 });
    await upsertPgAlertDirect(client, {
      severity: "critical",
      code: "dlq_non_empty",
      endpoint: params.job.endpoint,
      message: `Job ${params.job.id} (${params.job.provider}:${params.job.eventKind}) moved to DLQ after ${params.job.attempts} attempts: ${params.errMsg}`,
      nowIso: params.failIso,
    });
    return "dead_letter";
  }

  await bumpPgCountersDirect(client, { retry: 1 });
  return "retry_scheduled";
}

// ── Per-Conversation Serialized Async Processor, Retry, Crash Recovery & DLQ ─

export type WebhookJobExecutor = (params: {
  job: RedactedWebhookQueueItem;
  payload: Record<string, unknown>;
}) => Promise<{ ingested: number }>;

let registeredExecutor: WebhookJobExecutor | null = null;

export function registerWebhookJobExecutor(executor: WebhookJobExecutor): void {
  registeredExecutor = executor;
}

const conversationLocks = new Map<string, Promise<void>>();

function runWithConversationOrder<T>(conversationKey: string, fn: () => Promise<T>): Promise<T> {
  const prev = conversationLocks.get(conversationKey) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  const tail = next.then(
    () => undefined,
    () => undefined,
  );
  conversationLocks.set(conversationKey, tail);
  void tail.finally(() => {
    if (conversationLocks.get(conversationKey) === tail) {
      conversationLocks.delete(conversationKey);
    }
  });
  return next;
}

export interface ProcessSingleJobResult {
  jobId: string;
  status: WebhookJobStatus | "skipped";
  ingested: number;
  error?: string | undefined;
  crashed?: boolean | undefined;
}

async function executeClaimedPgJob(
  client: SupabaseClient,
  claimed: { job: StoredWebhookQueueJob; leaseToken: string },
  executor: WebhookJobExecutor,
  options?: {
    nowMs?: number | undefined;
    retryBaseMs?: number | undefined;
    retryMaxMs?: number | undefined;
    jitterRatio?: number | undefined;
    randomFn?: (() => number) | undefined;
  },
): Promise<ProcessSingleJobResult> {
  const { job, leaseToken } = claimed;
  const nowMs = options?.nowMs ?? Date.now();
  const redacted = toRedactedQueueItem(job);
  const receivedAtMs = Date.parse(job.receivedAt);

  try {
    if (jobProcessorFaultHook) {
      const fault = jobProcessorFaultHook(redacted, job.attempts);
      if (fault === "simulate_crash") {
        // Intentionally leave job in "processing" with its active lease for crash recovery tests
        return { jobId: job.id, status: "processing", ingested: 0, crashed: true };
      }
      if (fault instanceof Error) {
        throw fault;
      }
    }

    if (!job.encryptedPayload) {
      throw new Error("Raw verified payload was purged by retention policy.");
    }

    const decrypted = decryptVerifiedPayload(job.encryptedPayload);
    const parsedPayload = JSON.parse(decrypted) as Record<string, unknown>;
    const outcome = await executor({ job: redacted, payload: parsedPayload });

    const finishMs = Math.max(nowMs, Date.now());
    const finishIso = new Date(finishMs).toISOString();
    const latencyMs = Math.max(
      0,
      finishMs - (Number.isFinite(receivedAtMs) ? receivedAtMs : nowMs),
    );

    const committed = await completePgJobWithFallback(client, {
      job,
      leaseToken,
      latencyMs,
      finishIso,
    });
    if (!committed) {
      return {
        jobId: job.id,
        status: "skipped",
        ingested: 0,
        error: "Worker lease was lost before completion commit.",
      };
    }

    return { jobId: job.id, status: "completed", ingested: outcome.ingested };
  } catch (err) {
    const errMsg = redactPiiAndTokensFromText(
      err instanceof Error ? err.message : "Webhook processor error",
    ).slice(0, 400);
    const failMs = options?.nowMs ?? Date.now();
    const failIso = new Date(failMs).toISOString();
    const dlqRetentionDays = parseRetentionDays(
      process.env["WEBHOOK_DLQ_RETENTION_DAYS"],
      DEFAULT_WEBHOOK_DLQ_RETENTION_DAYS,
    );
    const dlqExpiresAt = new Date(failMs + dlqRetentionDays * 86_400_000).toISOString();
    const delayMs = computeWebhookRetryDelayMs({
      attempt: job.attempts,
      baseMs: options?.retryBaseMs ?? DEFAULT_WEBHOOK_RETRY_BASE_MS,
      maxMs: options?.retryMaxMs ?? DEFAULT_WEBHOOK_RETRY_MAX_MS,
      jitterRatio: options?.jitterRatio ?? 0.25,
      randomFn: options?.randomFn,
    });

    const finalStatus = await failPgJobWithFallback(client, {
      job,
      leaseToken,
      errMsg,
      retryDelayMs: delayMs,
      dlqExpiresAt,
      failMs,
      failIso,
    });
    return { jobId: job.id, status: finalStatus, ingested: 0, error: errMsg };
  }
}

/**
 * Claim & execute a single durable job under its per-conversation ordering lock.
 * Transitions: pending/retry_scheduled -> processing (with lease) -> completed | retry_scheduled | dead_letter.
 */
export async function processWebhookQueueJob(
  jobId: string,
  options?: {
    executor?: WebhookJobExecutor | undefined;
    workerId?: string | undefined;
    nowMs?: number | undefined;
    ignoreNextAttemptAt?: boolean | undefined;
    retryBaseMs?: number | undefined;
    retryMaxMs?: number | undefined;
    jitterRatio?: number | undefined;
    leaseMs?: number | undefined;
    randomFn?: (() => number) | undefined;
  },
): Promise<ProcessSingleJobResult> {
  const executor = options?.executor ?? registeredExecutor;
  if (!executor) {
    throw new Error("Webhook job executor has not been registered.");
  }

  const nowMs = options?.nowMs ?? Date.now();
  const leaseMs = Math.max(100, options?.leaseMs ?? DEFAULT_WEBHOOK_LEASE_MS);
  const workerId = options?.workerId || getWebhookWorkerId();

  const client = await resolvePgWebhookClient(true);
  if (client) {
    const claimed = await claimPgJobWithFallback(client, {
      workerId,
      leaseMs,
      nowMs,
      jobId,
      ignoreNextAttemptAt: options?.ignoreNextAttemptAt,
    });
    if (!claimed) {
      return { jobId, status: "skipped", ingested: 0 };
    }
    return runWithConversationOrder(claimed.job.conversationKey || jobId, () =>
      executeClaimedPgJob(client, claimed, executor, options),
    );
  }

  // Non-production / Vitest local store
  const peek = await withStoreMutex(async () => {
    const s = await readLocalStoreUnlocked();
    return s.jobs[jobId]?.conversationKey ?? null;
  });
  if (!peek) {
    return { jobId, status: "skipped", ingested: 0 };
  }

  return runWithConversationOrder(peek, async () => {
    const nowIso = new Date(nowMs).toISOString();

    const claimed = await mutateLocalStore((state) => {
      const job = state.jobs[jobId];
      if (!job) return null;
      if (job.status === "completed" || job.status === "dead_letter") return null;
      if (job.status === "processing") {
        if (job.leaseExpiresAt && Date.parse(job.leaseExpiresAt) > nowMs) {
          return null;
        }
        state.counters.crashRecoveredTotal += 1;
        const attempts = state.attemptsByJob[jobId] ?? [];
        for (const a of attempts) {
          if (a.status === "claimed") {
            a.status = "lease_expired";
            a.finishedAt = nowIso;
            a.errorMessage = "Worker lease expired before completion.";
          }
        }
      }
      if (
        !options?.ignoreNextAttemptAt &&
        job.nextAttemptAt &&
        Date.parse(job.nextAttemptAt) > nowMs
      ) {
        return null;
      }
      if (!job.signatureVerified) {
        job.status = "dead_letter";
        job.deadLetteredAt = nowIso;
        job.lastError = "Blocked: unverified webhook payload cannot be processed.";
        return null;
      }
      if (!job.encryptedPayload) {
        job.status = "dead_letter";
        job.deadLetteredAt = nowIso;
        job.lastError = "Raw verified payload was purged by retention policy.";
        return null;
      }

      const leaseToken = `lease_${crypto.randomUUID().replace(/-/g, "")}`;
      job.status = "processing";
      job.attempts += 1;
      job.processingStartedAt = nowIso;
      job.lockedBy = workerId;
      job.leaseToken = leaseToken;
      job.leaseExpiresAt = new Date(nowMs + leaseMs).toISOString();

      const arr = state.attemptsByJob[jobId] ?? [];
      arr.push({
        id: `wha_${crypto.randomUUID().slice(0, 12)}`,
        jobId,
        attemptNumber: job.attempts,
        workerId,
        status: "claimed",
        startedAt: nowIso,
      });
      state.attemptsByJob[jobId] = arr;

      return {
        redacted: toRedactedQueueItem(job),
        encryptedPayload: job.encryptedPayload,
        attempt: job.attempts,
        leaseToken,
        receivedAtMs: Date.parse(job.receivedAt),
      };
    });

    if (!claimed) {
      return { jobId, status: "skipped", ingested: 0 };
    }

    try {
      if (jobProcessorFaultHook) {
        const fault = jobProcessorFaultHook(claimed.redacted, claimed.attempt);
        if (fault === "simulate_crash") {
          return { jobId, status: "processing", ingested: 0, crashed: true };
        }
        if (fault instanceof Error) {
          throw fault;
        }
      }

      const decrypted = decryptVerifiedPayload(claimed.encryptedPayload);
      const parsedPayload = JSON.parse(decrypted) as Record<string, unknown>;
      const outcome = await executor({ job: claimed.redacted, payload: parsedPayload });

      const finishMs = Math.max(nowMs, Date.now());
      const finishIso = new Date(finishMs).toISOString();
      const latencyMs = Math.max(
        0,
        finishMs - (Number.isFinite(claimed.receivedAtMs) ? claimed.receivedAtMs : nowMs),
      );

      await mutateLocalStore((state) => {
        const job = state.jobs[jobId];
        if (!job || job.status !== "processing" || job.leaseToken !== claimed.leaseToken) return;
        job.status = "completed";
        job.completedAt = finishIso;
        delete job.lockedBy;
        delete job.leaseToken;
        delete job.leaseExpiresAt;
        delete job.nextAttemptAt;
        delete job.lastError;
        job.latencyMs = latencyMs;

        const att = (state.attemptsByJob[jobId] ?? []).find(
          (a) => a.attemptNumber === claimed.attempt,
        );
        if (att) {
          att.status = "completed";
          att.finishedAt = finishIso;
          att.latencyMs = latencyMs;
        }
        const dlq = state.deadLetters[jobId];
        if (dlq && !dlq.resolvedAt) {
          dlq.resolvedAt = finishIso;
          dlq.resolutionNote = "Resolved via replay completion";
        }

        state.counters.completedTotal += 1;
        state.latencySamplesMs.push(latencyMs);
        if (state.latencySamplesMs.length > 500) {
          state.latencySamplesMs.shift();
        }
        const dlqCount = Object.values(state.jobs).filter((j) => j.status === "dead_letter").length;
        if (dlqCount === 0) {
          resolveAlertUnlocked(state, "dlq_non_empty", finishIso);
        }
      });

      return { jobId, status: "completed", ingested: outcome.ingested };
    } catch (err) {
      const errMsg = redactPiiAndTokensFromText(
        err instanceof Error ? err.message : "Webhook processor error",
      ).slice(0, 400);
      const failMs = options?.nowMs ?? Date.now();
      const failIso = new Date(failMs).toISOString();
      const dlqRetentionDays = parseRetentionDays(
        process.env["WEBHOOK_DLQ_RETENTION_DAYS"],
        DEFAULT_WEBHOOK_DLQ_RETENTION_DAYS,
      );

      const finalStatus = await mutateLocalStore((state) => {
        const job = state.jobs[jobId];
        if (!job || job.status !== "processing" || job.leaseToken !== claimed.leaseToken) {
          return "skipped" as const;
        }
        delete job.lockedBy;
        delete job.leaseToken;
        delete job.leaseExpiresAt;
        job.lastError = errMsg;

        const att = (state.attemptsByJob[jobId] ?? []).find(
          (a) => a.attemptNumber === claimed.attempt,
        );

        if (job.attempts >= job.maxAttempts) {
          job.status = "dead_letter";
          job.deadLetteredAt = failIso;
          delete job.nextAttemptAt;
          const dlqExp = new Date(failMs + dlqRetentionDays * 86_400_000).toISOString();
          if (Date.parse(dlqExp) > Date.parse(job.rawExpiresAt)) {
            job.rawExpiresAt = dlqExp;
          }
          if (att) {
            att.status = "dead_letter";
            att.finishedAt = failIso;
            att.errorMessage = errMsg;
          }
          state.deadLetters[job.id] = {
            id: state.deadLetters[job.id]?.id ?? `dlq_${crypto.randomUUID().slice(0, 12)}`,
            jobId: job.id,
            receiptId: job.receiptId,
            endpoint: job.endpoint,
            provider: job.provider,
            tenantUserId: job.tenantUserId,
            tenantSlug: job.tenantSlug,
            assetId: job.assetId,
            eventKind: job.eventKind,
            idempotencyKey: job.idempotencyKey,
            conversationKey: job.conversationKey,
            attempts: job.attempts,
            maxAttempts: job.maxAttempts,
            lastError: errMsg,
            payloadSummary: job.payloadSummary,
            ...(job.encryptedPayload ? { encryptedPayload: job.encryptedPayload } : {}),
            rawExpiresAt: job.rawExpiresAt,
            deadLetteredAt: failIso,
            replayCount: job.replayCount,
          };
          state.counters.dlqMovedTotal += 1;
          upsertAlertUnlocked(state, {
            severity: "critical",
            code: "dlq_non_empty",
            endpoint: job.endpoint,
            message: `Job ${job.id} (${job.provider}:${job.eventKind}) moved to DLQ after ${job.attempts} attempts: ${errMsg}`,
            nowIso: failIso,
          });
          return "dead_letter" as WebhookJobStatus;
        }

        const delayMs = computeWebhookRetryDelayMs({
          attempt: job.attempts,
          baseMs: options?.retryBaseMs ?? DEFAULT_WEBHOOK_RETRY_BASE_MS,
          maxMs: options?.retryMaxMs ?? DEFAULT_WEBHOOK_RETRY_MAX_MS,
          jitterRatio: options?.jitterRatio ?? 0.25,
          randomFn: options?.randomFn,
        });
        const nextIso = new Date(failMs + delayMs).toISOString();
        job.status = "retry_scheduled";
        job.nextAttemptAt = nextIso;
        if (att) {
          att.status = "retry_scheduled";
          att.finishedAt = failIso;
          att.nextAttemptAt = nextIso;
          att.errorMessage = errMsg;
        }
        state.counters.retryTotal += 1;
        return "retry_scheduled" as WebhookJobStatus;
      });

      return { jobId, status: finalStatus, ingested: 0, error: errMsg };
    }
  });
}

/**
 * Reclaim any jobs stranded in `"processing"` with expired worker leases after a crash.
 */
export async function recoverStuckWebhookJobs(nowMs = Date.now()): Promise<{
  recoveredIds: string[];
}> {
  const nowIso = new Date(nowMs).toISOString();
  const client = await resolvePgWebhookClient(true);
  if (client) {
    const rpc = await callPgRpc<string[]>(client, "selliboo_tx_recover_expired_webhook_leases", {
      p_now: nowIso,
    });
    if (rpc.ok) {
      return { recoveredIds: Array.isArray(rpc.data) ? rpc.data.map(String) : [] };
    }
    if (!rpc.missing) {
      throw new Error(`Failed to recover expired webhook leases: ${rpc.error}`);
    }

    const { data: stuck, error } = await client
      .from("webhook_queue_jobs")
      .select("id,locked_until,version")
      .eq("status", "processing");
    if (error || !stuck) return { recoveredIds: [] };

    const recoveredIds: string[] = [];
    for (const row of stuck as Record<string, unknown>[]) {
      const exp = row["locked_until"] ? Date.parse(String(row["locked_until"])) : 0;
      if (exp > nowMs) continue;
      const id = String(row["id"]);
      const expectedVersion = Number(row["version"] ?? 1);
      const { data: updated } = await client
        .from("webhook_queue_jobs")
        .update({
          status: "retry_scheduled",
          next_attempt_at: nowIso,
          locked_by: null,
          lease_token: null,
          locked_until: null,
          last_error: "Worker lease expired — recovered for retry after interruption.",
          version: expectedVersion + 1,
          updated_at: nowIso,
        })
        .eq("id", id)
        .eq("status", "processing")
        .eq("version", expectedVersion)
        .select("id");
      if (updated && updated.length > 0) {
        recoveredIds.push(id);
      }
    }

    if (recoveredIds.length > 0) {
      if (await isPgTableReady("webhook_job_attempts")) {
        await client
          .from("webhook_job_attempts")
          .update({
            status: "lease_expired",
            finished_at: nowIso,
            error_message: "Worker lease expired — recovered for retry after interruption.",
            updated_at: nowIso,
          })
          .in("job_id", recoveredIds)
          .eq("status", "claimed");
      }
      await bumpPgCountersDirect(client, { crashRecovered: recoveredIds.length });
    }
    return { recoveredIds };
  }

  return mutateLocalStore((state) => {
    const recoveredIds: string[] = [];
    for (const job of Object.values(state.jobs)) {
      if (job.status !== "processing") continue;
      const leaseExp = job.leaseExpiresAt ? Date.parse(job.leaseExpiresAt) : 0;
      if (leaseExp <= nowMs) {
        job.status = "retry_scheduled";
        job.nextAttemptAt = nowIso;
        delete job.lockedBy;
        delete job.leaseToken;
        delete job.leaseExpiresAt;
        job.lastError = "Worker lease expired — recovered for retry after interruption.";
        for (const a of state.attemptsByJob[job.id] ?? []) {
          if (a.status === "claimed") {
            a.status = "lease_expired";
            a.finishedAt = nowIso;
            a.errorMessage = "Worker lease expired — recovered for retry after interruption.";
          }
        }
        state.counters.crashRecoveredTotal += 1;
        recoveredIds.push(job.id);
      }
    }
    return { recoveredIds };
  });
}

/**
 * Drain ready jobs (`pending` and due `retry_scheduled`) in strict sequence order,
 * preserving per-conversation ordering and using `FOR UPDATE SKIP LOCKED` leases
 * across concurrent Vercel serverless instances.
 */
export async function drainWebhookQueue(options?: {
  jobIds?: readonly string[] | undefined;
  limit?: number | undefined;
  workerId?: string | undefined;
  nowMs?: number | undefined;
  maxDurationMs?: number | undefined;
  recoverStuck?: boolean | undefined;
  trigger?: WebhookWorkerExecutionSummary["trigger"] | undefined;
  recoveredCountOverride?: number | undefined;
  ignoreNextAttemptAt?: boolean | undefined;
  retryBaseMs?: number | undefined;
  retryMaxMs?: number | undefined;
  jitterRatio?: number | undefined;
  leaseMs?: number | undefined;
  randomFn?: (() => number) | undefined;
  executor?: WebhookJobExecutor | undefined;
}): Promise<{
  processed: number;
  completed: number;
  retried: number;
  deadLettered: number;
  crashed: number;
  ingested: number;
  recoveredCount: number;
  durationMs: number;
  results: ProcessSingleJobResult[];
}> {
  const executor = options?.executor ?? registeredExecutor;
  if (!executor) {
    throw new Error("Webhook job executor has not been registered.");
  }

  const execStartMs = Date.now();
  const startedAtIso = new Date(execStartMs).toISOString();
  const nowMs = options?.nowMs ?? execStartMs;
  const limit = Math.max(1, Math.min(500, options?.limit ?? 100));
  const leaseMs = Math.max(100, options?.leaseMs ?? DEFAULT_WEBHOOK_LEASE_MS);
  const workerId = options?.workerId || getWebhookWorkerId();
  const hasExplicitIds = Boolean(options?.jobIds && options.jobIds.length > 0);
  const maxDurationMs =
    options?.maxDurationMs !== undefined
      ? Math.max(50, Math.floor(options.maxDurationMs))
      : hasExplicitIds
        ? 55_000
        : 45_000;

  let recoveredCount = options?.recoveredCountOverride ?? 0;
  if (options?.recoverStuck === true || (!hasExplicitIds && options?.recoverStuck !== false)) {
    const recovered = await recoverStuckWebhookJobs(nowMs);
    recoveredCount += recovered.recoveredIds.length;
  }

  const client = await resolvePgWebhookClient(true);
  if (client) {
    const results: ProcessSingleJobResult[] = [];
    if (hasExplicitIds) {
      const targetIds = options!.jobIds!.slice(0, limit);
      for (const id of targetIds) {
        if (results.length > 0 && Date.now() - execStartMs >= maxDurationMs) break;
        const r = await processWebhookQueueJob(id, { ...options, workerId, executor });
        results.push(r);
      }
    } else {
      const attempted = new Set<string>();
      for (let i = 0; i < limit; i++) {
        if (i > 0 && Date.now() - execStartMs >= maxDurationMs) break;
        const claimed = await claimPgJobWithFallback(client, {
          workerId,
          leaseMs,
          nowMs,
          ignoreNextAttemptAt: options?.ignoreNextAttemptAt,
        });
        if (!claimed) break;
        if (attempted.has(claimed.job.id)) {
          // Guard against tight-looping on same job when ignoreNextAttemptAt=true with deterministic clock
          const r = await executeClaimedPgJob(client, claimed, executor, options);
          results.push(r);
          break;
        }
        attempted.add(claimed.job.id);
        const r = await runWithConversationOrder(
          claimed.job.conversationKey || claimed.job.id,
          () => executeClaimedPgJob(client, claimed, executor, options),
        );
        results.push(r);
      }
    }

    const durationMs = Math.max(0, Date.now() - execStartMs);
    const summaryCounts = {
      processed: results.filter((r) => r.status !== "skipped").length,
      completed: results.filter((r) => r.status === "completed").length,
      retried: results.filter((r) => r.status === "retry_scheduled").length,
      deadLettered: results.filter((r) => r.status === "dead_letter").length,
      crashed: results.filter((r) => r.crashed).length,
      ingested: results.reduce((sum, r) => sum + r.ingested, 0),
    };
    if (summaryCounts.crashed === 0) {
      await recordSuccessfulWorkerExecution({
        workerId,
        trigger: options?.trigger ?? (hasExplicitIds ? "inline" : "drain"),
        startedAt: startedAtIso,
        finishedAt: new Date().toISOString(),
        durationMs,
        recoveredCount,
        processed: summaryCounts.processed,
        completed: summaryCounts.completed,
        retried: summaryCounts.retried,
        deadLettered: summaryCounts.deadLettered,
        ingested: summaryCounts.ingested,
      }).catch(() => undefined);
    }

    return {
      ...summaryCounts,
      recoveredCount,
      durationMs,
      results,
    };
  }

  // Non-production / Vitest local store
  const filterSet = hasExplicitIds ? new Set(options!.jobIds!) : null;
  const readyIds = await withStoreMutex(async () => {
    const state = await readLocalStoreUnlocked();
    return Object.values(state.jobs)
      .filter((j) => {
        if (filterSet && !filterSet.has(j.id)) return false;
        if (j.status !== "pending" && j.status !== "retry_scheduled") return false;
        if (
          !options?.ignoreNextAttemptAt &&
          j.nextAttemptAt &&
          Date.parse(j.nextAttemptAt) > nowMs
        ) {
          return false;
        }
        return true;
      })
      .sort((a, b) => a.sequence - b.sequence)
      .slice(0, limit)
      .map((j) => j.id);
  });

  const results: ProcessSingleJobResult[] = [];
  for (const id of readyIds) {
    if (results.length > 0 && Date.now() - execStartMs >= maxDurationMs) break;
    const r = await processWebhookQueueJob(id, { ...options, workerId, executor });
    results.push(r);
  }

  const durationMs = Math.max(0, Date.now() - execStartMs);
  const summaryCounts = {
    processed: results.filter((r) => r.status !== "skipped").length,
    completed: results.filter((r) => r.status === "completed").length,
    retried: results.filter((r) => r.status === "retry_scheduled").length,
    deadLettered: results.filter((r) => r.status === "dead_letter").length,
    crashed: results.filter((r) => r.crashed).length,
    ingested: results.reduce((sum, r) => sum + r.ingested, 0),
  };
  if (summaryCounts.crashed === 0) {
    await recordSuccessfulWorkerExecution({
      workerId,
      trigger: options?.trigger ?? (hasExplicitIds ? "inline" : "drain"),
      startedAt: startedAtIso,
      finishedAt: new Date().toISOString(),
      durationMs,
      recoveredCount,
      processed: summaryCounts.processed,
      completed: summaryCounts.completed,
      retried: summaryCounts.retried,
      deadLettered: summaryCounts.deadLettered,
      ingested: summaryCounts.ingested,
    }).catch(() => undefined);
  }

  return {
    ...summaryCounts,
    recoveredCount,
    durationMs,
    results,
  };
}

/**
 * Permissioned audited replay of an original cryptographically verified queued/DLQ event.
 * Refuses unauthenticated payloads (`signatureVerified !== true`) and purged payloads.
 */
export async function replayVerifiedWebhookJob(params: {
  jobId: string;
  actorEmail: string;
  allowCompletedReprocess?: boolean | undefined;
  executor?: WebhookJobExecutor | undefined;
}): Promise<{
  ok: boolean;
  httpStatus: number;
  detail: string;
  job?: RedactedWebhookQueueItem | undefined;
  ingested?: number | undefined;
}> {
  const nowIso = new Date().toISOString();
  const client = await resolvePgWebhookClient(true);
  if (client) {
    const { data: raw, error } = await client
      .from("webhook_queue_jobs")
      .select("*")
      .eq("id", params.jobId)
      .maybeSingle();
    if (error) {
      return { ok: false, httpStatus: 503, detail: `Database error: ${error.message}` };
    }
    if (!raw) {
      return { ok: false, httpStatus: 404, detail: "Queued webhook job not found." };
    }
    const job = pgRowToStoredJob(raw as Record<string, unknown>);
    if (!job.signatureVerified) {
      return {
        ok: false,
        httpStatus: 403,
        detail: "Refused: unauthenticated webhook payloads cannot be replayed.",
      };
    }
    if (!job.encryptedPayload) {
      return {
        ok: false,
        httpStatus: 410,
        detail: "Original verified payload has expired and been purged per retention policy.",
      };
    }
    if (job.status === "completed" && !params.allowCompletedReprocess) {
      return {
        ok: false,
        httpStatus: 409,
        detail: "Job already completed successfully (idempotent). Pass force=true to reprocess.",
      };
    }

    const nextReplayCount = job.replayCount + 1;
    const expectedVersion = Number((raw as Record<string, unknown>)["version"] ?? 1);
    const { data: updatedRows, error: updErr } = await client
      .from("webhook_queue_jobs")
      .update({
        status: "pending",
        attempts: 0,
        next_attempt_at: nowIso,
        dead_lettered_at: null,
        locked_by: null,
        lease_token: null,
        locked_until: null,
        last_error: null,
        replay_count: nextReplayCount,
        last_replayed_at: nowIso,
        last_replayed_by: params.actorEmail,
        version: expectedVersion + 1,
        updated_at: nowIso,
      })
      .eq("id", job.id)
      .eq("version", expectedVersion)
      .select("id");

    if (updErr || !updatedRows || updatedRows.length === 0) {
      return {
        ok: false,
        httpStatus: 409,
        detail: "Webhook job was modified concurrently. Please retry the replay request.",
      };
    }

    if (await isPgTableReady("webhook_dead_letters")) {
      await client
        .from("webhook_dead_letters")
        .update({
          replay_count: nextReplayCount,
          replayed_at: nowIso,
          replayed_by: params.actorEmail,
          updated_at: nowIso,
        })
        .eq("job_id", job.id);
    }

    await bumpPgCountersDirect(client, { replayed: 1 });

    const outcome = await processWebhookQueueJob(job.id, {
      ignoreNextAttemptAt: true,
      executor: params.executor,
    });
    const updated = await getRedactedWebhookQueueJob(job.id);
    if (outcome.status === "completed") {
      return {
        ok: true,
        httpStatus: 200,
        detail: `Replayed verified webhook job ${job.id} (ingested=${outcome.ingested}).`,
        ...(updated ? { job: updated } : {}),
        ingested: outcome.ingested,
      };
    }
    return {
      ok: false,
      httpStatus: 500,
      detail: outcome.error || `Replay ended with status ${outcome.status}.`,
      ...(updated ? { job: updated } : {}),
      ingested: outcome.ingested,
    };
  }

  // Non-production / Vitest local store
  const prep = await mutateLocalStore((state) => {
    const job = state.jobs[params.jobId];
    if (!job) {
      return { ok: false as const, httpStatus: 404, detail: "Queued webhook job not found." };
    }
    if (!job.signatureVerified) {
      return {
        ok: false as const,
        httpStatus: 403,
        detail: "Refused: unauthenticated webhook payloads cannot be replayed.",
      };
    }
    if (!job.encryptedPayload) {
      return {
        ok: false as const,
        httpStatus: 410,
        detail: "Original verified payload has expired and been purged per retention policy.",
      };
    }
    if (job.status === "completed" && !params.allowCompletedReprocess) {
      return {
        ok: false as const,
        httpStatus: 409,
        detail: "Job already completed successfully (idempotent). Pass force=true to reprocess.",
      };
    }

    job.status = "pending";
    job.attempts = 0;
    job.nextAttemptAt = nowIso;
    delete job.deadLetteredAt;
    delete job.lockedBy;
    delete job.leaseToken;
    delete job.leaseExpiresAt;
    delete job.lastError;
    job.replayCount += 1;
    job.lastReplayedAt = nowIso;
    job.lastReplayedBy = params.actorEmail;
    const dlq = state.deadLetters[job.id];
    if (dlq) {
      dlq.replayCount = job.replayCount;
      dlq.replayedAt = nowIso;
      dlq.replayedBy = params.actorEmail;
    }
    state.counters.replayedTotal += 1;
    return { ok: true as const, jobId: job.id };
  });

  if (!prep.ok) {
    return prep;
  }

  const outcome = await processWebhookQueueJob(prep.jobId, {
    ignoreNextAttemptAt: true,
    executor: params.executor,
  });
  const updated = await getRedactedWebhookQueueJob(prep.jobId);

  if (outcome.status === "completed") {
    return {
      ok: true,
      httpStatus: 200,
      detail: `Replayed verified webhook job ${prep.jobId} (ingested=${outcome.ingested}).`,
      ...(updated ? { job: updated } : {}),
      ingested: outcome.ingested,
    };
  }
  return {
    ok: false,
    httpStatus: 500,
    detail: outcome.error || `Replay ended with status ${outcome.status}.`,
    ...(updated ? { job: updated } : {}),
    ingested: outcome.ingested,
  };
}

// ── Retention Purge & Account Deletion Erasure ───────────────────────────────

/**
 * Purge expired encrypted raw payloads (from both queue & dead-letter tables) and
 * expired idempotency keys while preserving redacted audit metadata.
 */
export async function purgeExpiredWebhookPayloads(nowMs = Date.now()): Promise<{
  purgedRawPayloads: number;
  prunedIdempotencyKeys: number;
  ranAt: string;
}> {
  const ranAt = new Date(nowMs).toISOString();
  const client = await resolvePgWebhookClient(true);
  if (client) {
    const { data: purgedJobs } = await client
      .from("webhook_queue_jobs")
      .update({
        encrypted_payload: null,
        raw_purged_at: ranAt,
        updated_at: ranAt,
      })
      .not("encrypted_payload", "is", null)
      .lte("raw_expires_at", ranAt)
      .select("id");

    if (await isPgTableReady("webhook_dead_letters")) {
      await client
        .from("webhook_dead_letters")
        .update({
          encrypted_payload: null,
          raw_purged_at: ranAt,
          updated_at: ranAt,
        })
        .not("encrypted_payload", "is", null)
        .lte("raw_expires_at", ranAt);
    }

    const { data: prunedKeys } = await client
      .from("webhook_idempotency_keys")
      .delete()
      .lte("expires_at", ranAt)
      .select("idempotency_key");

    const purgedRawPayloads = purgedJobs?.length ?? 0;
    const prunedIdempotencyKeys = prunedKeys?.length ?? 0;

    await bumpPgCountersDirect(client, {
      purgedPayloads: purgedRawPayloads,
      lastPurgeAt: ranAt,
    });

    return { purgedRawPayloads, prunedIdempotencyKeys, ranAt };
  }

  return mutateLocalStore((state) => {
    let purgedRawPayloads = 0;
    for (const job of Object.values(state.jobs)) {
      if (job.encryptedPayload && Date.parse(job.rawExpiresAt) <= nowMs) {
        delete job.encryptedPayload;
        job.rawPurgedAt = ranAt;
        purgedRawPayloads++;
      }
    }
    for (const dlq of Object.values(state.deadLetters)) {
      if (dlq.encryptedPayload && Date.parse(dlq.rawExpiresAt) <= nowMs) {
        delete dlq.encryptedPayload;
        dlq.rawPurgedAt = ranAt;
      }
    }
    let prunedIdempotencyKeys = 0;
    for (const [key, entry] of Object.entries(state.idempotencyIndex)) {
      if (Date.parse(entry.expiresAt) <= nowMs) {
        delete state.idempotencyIndex[key];
        prunedIdempotencyKeys++;
      }
    }
    state.counters.purgedPayloadsTotal += purgedRawPayloads;
    state.counters.lastPurgeAt = ranAt;
    return { purgedRawPayloads, prunedIdempotencyKeys, ranAt };
  });
}

/**
 * Erase all webhook payloads, attempts, dead-letters, receipts & idempotency keys
 * belonging to a deleted merchant tenant.
 */
export async function deleteTenantWebhookQueueData(tenantUserId: string): Promise<{
  deletedJobs: number;
  deletedKeys: number;
}> {
  const client = await resolvePgWebhookClient(false);
  if (client) {
    if (await isPgTableReady("webhook_dead_letters")) {
      await client.from("webhook_dead_letters").delete().eq("tenant_user_id", tenantUserId);
    }
    const { data: delJobs } = await client
      .from("webhook_queue_jobs")
      .delete()
      .eq("tenant_user_id", tenantUserId)
      .select("id");
    const { data: delKeys } = await client
      .from("webhook_idempotency_keys")
      .delete()
      .eq("tenant_user_id", tenantUserId)
      .select("idempotency_key");
    if (await isPgTableReady("webhook_inbox_receipts")) {
      await client.from("webhook_inbox_receipts").delete().eq("tenant_user_id", tenantUserId);
    }
    return {
      deletedJobs: delJobs?.length ?? 0,
      deletedKeys: delKeys?.length ?? 0,
    };
  }

  if (isDurableWebhookPostgresRequired()) {
    return { deletedJobs: 0, deletedKeys: 0 };
  }

  return mutateLocalStore((state) => {
    let deletedJobs = 0;
    for (const [id, job] of Object.entries(state.jobs)) {
      if (job.tenantUserId === tenantUserId) {
        delete state.jobs[id];
        delete state.attemptsByJob[id];
        delete state.deadLetters[id];
        deletedJobs++;
      }
    }
    let deletedKeys = 0;
    for (const [key, entry] of Object.entries(state.idempotencyIndex)) {
      if (entry.tenantUserId === tenantUserId) {
        delete state.idempotencyIndex[key];
        deletedKeys++;
      }
    }
    return { deletedJobs, deletedKeys };
  });
}

// ── Query & SLO Telemetry Snapshots (Strictly Redacted) ──────────────────────

export async function getRedactedWebhookQueueJob(
  jobId: string,
): Promise<RedactedWebhookQueueItem | null> {
  const client = await resolvePgWebhookClient(false);
  if (client) {
    const { data, error } = await client
      .from("webhook_queue_jobs")
      .select("*")
      .eq("id", jobId)
      .maybeSingle();
    if (error || !data) return null;
    return toRedactedQueueItem(pgRowToStoredJob(data as Record<string, unknown>));
  }
  if (isDurableWebhookPostgresRequired()) return null;

  return withStoreMutex(async () => {
    const state = await readLocalStoreUnlocked();
    const job = state.jobs[jobId];
    return job ? toRedactedQueueItem(job) : null;
  });
}

export async function listRedactedWebhookQueueJobs(params?: {
  status?: WebhookJobStatus | "all" | undefined;
  endpoint?: WebhookEndpointKind | "all" | undefined;
  tenantUserId?: string | undefined;
  limit?: number | undefined;
}): Promise<RedactedWebhookQueueItem[]> {
  const limit = Math.max(1, Math.min(500, params?.limit ?? 100));
  const client = await resolvePgWebhookClient(false);
  if (client) {
    let q = client
      .from("webhook_queue_jobs")
      .select("*")
      .order("sequence_no", { ascending: false })
      .limit(limit);
    if (params?.status && params.status !== "all") {
      q = q.eq("status", params.status);
    }
    if (params?.endpoint && params.endpoint !== "all") {
      q = q.eq("endpoint", params.endpoint);
    }
    if (params?.tenantUserId) {
      q = q.eq("tenant_user_id", params.tenantUserId);
    }
    const { data, error } = await q;
    if (error || !data) return [];
    return (data as Record<string, unknown>[]).map((r) => toRedactedQueueItem(pgRowToStoredJob(r)));
  }
  if (isDurableWebhookPostgresRequired()) return [];

  return withStoreMutex(async () => {
    const state = await readLocalStoreUnlocked();
    return Object.values(state.jobs)
      .filter((j) => {
        if (params?.status && params.status !== "all" && j.status !== params.status) return false;
        if (params?.endpoint && params.endpoint !== "all" && j.endpoint !== params.endpoint)
          return false;
        if (params?.tenantUserId && j.tenantUserId !== params.tenantUserId) return false;
        return true;
      })
      .sort((a, b) => b.sequence - a.sequence)
      .slice(0, limit)
      .map(toRedactedQueueItem);
  });
}

export async function listRedactedWebhookJobAttempts(
  jobId: string,
): Promise<RedactedWebhookJobAttemptItem[]> {
  const client = await resolvePgWebhookClient(false);
  if (client) {
    if (!(await isPgTableReady("webhook_job_attempts"))) return [];
    const { data, error } = await client
      .from("webhook_job_attempts")
      .select("*")
      .eq("job_id", jobId)
      .order("attempt_number", { ascending: false })
      .limit(50);
    if (error || !data) return [];
    return (data as Record<string, unknown>[]).map(toRedactedAttempt);
  }
  if (isDurableWebhookPostgresRequired()) return [];

  return withStoreMutex(async () => {
    const state = await readLocalStoreUnlocked();
    return [...(state.attemptsByJob[jobId] ?? [])]
      .sort((a, b) => b.attemptNumber - a.attemptNumber)
      .map((a) => ({
        ...a,
        ...(a.errorMessage ? { errorMessage: redactPiiAndTokensFromText(a.errorMessage) } : {}),
      }));
  });
}

export async function listRedactedWebhookDeadLetters(params?: {
  endpoint?: WebhookEndpointKind | "all" | undefined;
  tenantUserId?: string | undefined;
  includeResolved?: boolean | undefined;
  limit?: number | undefined;
}): Promise<RedactedWebhookDeadLetterItem[]> {
  const limit = Math.max(1, Math.min(500, params?.limit ?? 100));
  const client = await resolvePgWebhookClient(false);
  if (client) {
    if (await isPgTableReady("webhook_dead_letters")) {
      let q = client
        .from("webhook_dead_letters")
        .select("*")
        .order("dead_lettered_at", { ascending: false })
        .limit(limit);
      if (!params?.includeResolved) {
        q = q.is("resolved_at", null);
      }
      if (params?.endpoint && params.endpoint !== "all") {
        q = q.eq("endpoint", params.endpoint);
      }
      if (params?.tenantUserId) {
        q = q.eq("tenant_user_id", params.tenantUserId);
      }
      const { data, error } = await q;
      if (!error && data) {
        return (data as Record<string, unknown>[]).map(toRedactedDeadLetter);
      }
    }
    // Fallback projection from webhook_queue_jobs where status = 'dead_letter'
    let jq = client
      .from("webhook_queue_jobs")
      .select("*")
      .eq("status", "dead_letter")
      .order("updated_at", { ascending: false })
      .limit(limit);
    if (params?.endpoint && params.endpoint !== "all") {
      jq = jq.eq("endpoint", params.endpoint);
    }
    if (params?.tenantUserId) {
      jq = jq.eq("tenant_user_id", params.tenantUserId);
    }
    const { data: jData } = await jq;
    return ((jData ?? []) as Record<string, unknown>[]).map((r) => {
      const j = pgRowToStoredJob(r);
      return {
        id: `dlq_${j.id}`,
        jobId: j.id,
        receiptId: j.receiptId,
        endpoint: j.endpoint,
        provider: j.provider,
        tenantUserId: j.tenantUserId,
        tenantSlug: j.tenantSlug,
        assetId: j.assetId,
        eventKind: j.eventKind,
        idempotencyKey: j.idempotencyKey,
        conversationKey: redactConversationKey(j.conversationKey),
        attempts: j.attempts,
        maxAttempts: j.maxAttempts,
        lastError: redactPiiAndTokensFromText(j.lastError ?? ""),
        payloadSummary: redactPiiAndTokensFromText(j.payloadSummary),
        rawPayloadAvailable: Boolean(j.encryptedPayload),
        rawExpiresAt: j.rawExpiresAt,
        ...(j.rawPurgedAt ? { rawPurgedAt: j.rawPurgedAt } : {}),
        deadLetteredAt: j.deadLetteredAt ?? j.receivedAt,
        ...(j.lastReplayedAt ? { replayedAt: j.lastReplayedAt } : {}),
        ...(j.lastReplayedBy ? { replayedBy: j.lastReplayedBy } : {}),
        replayCount: j.replayCount,
      };
    });
  }
  if (isDurableWebhookPostgresRequired()) return [];

  return withStoreMutex(async () => {
    const state = await readLocalStoreUnlocked();
    return Object.values(state.deadLetters)
      .filter((d) => {
        if (!params?.includeResolved && d.resolvedAt) return false;
        if (params?.endpoint && params.endpoint !== "all" && d.endpoint !== params.endpoint)
          return false;
        if (params?.tenantUserId && d.tenantUserId !== params.tenantUserId) return false;
        return true;
      })
      .sort((a, b) => Date.parse(b.deadLetteredAt) - Date.parse(a.deadLetteredAt))
      .slice(0, limit)
      .map((d) => ({
        id: d.id,
        jobId: d.jobId,
        ...(d.receiptId ? { receiptId: d.receiptId } : {}),
        endpoint: d.endpoint,
        provider: d.provider,
        tenantUserId: d.tenantUserId,
        tenantSlug: d.tenantSlug,
        assetId: d.assetId,
        eventKind: d.eventKind,
        idempotencyKey: d.idempotencyKey,
        conversationKey: redactConversationKey(d.conversationKey),
        attempts: d.attempts,
        maxAttempts: d.maxAttempts,
        lastError: redactPiiAndTokensFromText(d.lastError),
        payloadSummary: redactPiiAndTokensFromText(d.payloadSummary),
        rawPayloadAvailable: Boolean(d.encryptedPayload),
        rawExpiresAt: d.rawExpiresAt,
        ...(d.rawPurgedAt ? { rawPurgedAt: d.rawPurgedAt } : {}),
        deadLetteredAt: d.deadLetteredAt,
        ...(d.replayedAt ? { replayedAt: d.replayedAt } : {}),
        ...(d.replayedBy ? { replayedBy: d.replayedBy } : {}),
        replayCount: d.replayCount,
        ...(d.resolvedAt ? { resolvedAt: d.resolvedAt } : {}),
        ...(d.resolutionNote ? { resolutionNote: d.resolutionNote } : {}),
      }));
  });
}

function buildMetricsSnapshot(params: {
  counters: WebhookReliabilityCountersState;
  latencySamplesMs: readonly number[];
  pendingCount: number;
  processingCount: number;
  retryScheduledCount: number;
  dlqDepth: number;
  oldestPendingAgeMs: number;
  oldestPendingAt?: string | undefined;
  lastWorkerExecution?: WebhookWorkerExecutionSummary | undefined;
  activeAlerts: WebhookReliabilityAlert[];
  storage: WebhookStorageDiagnostics;
  nowMs: number;
}): WebhookReliabilityMetricsSnapshot {
  const { counters } = params;
  const queueDepth = params.pendingCount + params.processingCount + params.retryScheduledCount;
  const failedJobsCount = params.retryScheduledCount + params.dlqDepth;
  const totalAttemptedItems = counters.enqueuedTotal + counters.duplicateTotal;
  const duplicateRate =
    totalAttemptedItems > 0
      ? Number((counters.duplicateTotal / totalAttemptedItems).toFixed(4))
      : 0;
  const verificationRejectsTotal = Object.values(counters.verificationRejectsByReason).reduce(
    (sum, n) => sum + n,
    0,
  );

  const sortedLat = [...params.latencySamplesMs].sort((a, b) => a - b);
  const avgLatencyMs =
    sortedLat.length > 0
      ? Math.round(sortedLat.reduce((sum, n) => sum + n, 0) / sortedLat.length)
      : 0;
  const latencyP50Ms = computePercentile(sortedLat, 50);
  const latencyP95Ms = computePercentile(sortedLat, 95);
  const latencyP99Ms = computePercentile(sortedLat, 99);

  const latencyHealthy = sortedLat.length === 0 || latencyP95Ms <= WEBHOOK_SLO_TARGETS.p95LatencyMs;
  const queueAgeHealthy = params.oldestPendingAgeMs <= WEBHOOK_SLO_TARGETS.maxQueueAgeMs;
  const dlqHealthy = params.dlqDepth <= WEBHOOK_SLO_TARGETS.maxDlqDepth;

  return {
    receivedTotal: counters.receivedTotal,
    verifiedTotal: counters.verifiedTotal,
    enqueuedTotal: counters.enqueuedTotal,
    completedTotal: counters.completedTotal,
    duplicateTotal: counters.duplicateTotal,
    duplicateRate,
    retryTotal: counters.retryTotal,
    dlqMovedTotal: counters.dlqMovedTotal,
    replayedTotal: counters.replayedTotal,
    crashRecoveredTotal: counters.crashRecoveredTotal,
    unauthorizedIgnoredTotal: counters.unauthorizedIgnoredTotal,
    verificationRejectsTotal,
    verificationRejectsByReason: { ...counters.verificationRejectsByReason },
    queueDepth,
    pendingCount: params.pendingCount,
    processingCount: params.processingCount,
    retryScheduledCount: params.retryScheduledCount,
    dlqDepth: params.dlqDepth,
    failedJobsCount,
    oldestPendingAgeMs: params.oldestPendingAgeMs,
    ...(params.oldestPendingAt ? { oldestPendingAt: params.oldestPendingAt } : {}),
    avgLatencyMs,
    latencyP50Ms,
    latencyP95Ms,
    latencyP99Ms,
    latencySampleCount: sortedLat.length,
    ...(params.lastWorkerExecution ? { lastWorkerExecution: params.lastWorkerExecution } : {}),
    retention: {
      rawRetentionDays: parseRetentionDays(
        process.env["WEBHOOK_RAW_RETENTION_DAYS"],
        DEFAULT_WEBHOOK_RAW_RETENTION_DAYS,
      ),
      dlqRetentionDays: parseRetentionDays(
        process.env["WEBHOOK_DLQ_RETENTION_DAYS"],
        DEFAULT_WEBHOOK_DLQ_RETENTION_DAYS,
      ),
      idempotencyRetentionDays: parseRetentionDays(
        process.env["WEBHOOK_IDEMPOTENCY_RETENTION_DAYS"],
        DEFAULT_WEBHOOK_IDEMPOTENCY_RETENTION_DAYS,
        1,
        365,
      ),
      purgedPayloadsTotal: counters.purgedPayloadsTotal,
      ...(counters.lastPurgeAt ? { lastPurgeAt: counters.lastPurgeAt } : {}),
    },
    slo: {
      targets: WEBHOOK_SLO_TARGETS,
      latencyHealthy,
      queueAgeHealthy,
      dlqHealthy,
      overallHealthy: latencyHealthy && queueAgeHealthy && dlqHealthy && params.storage.durable,
    },
    storage: params.storage,
    activeAlerts: params.activeAlerts,
    generatedAt: new Date(params.nowMs).toISOString(),
  };
}

export async function getWebhookReliabilityMetrics(
  nowMs = Date.now(),
): Promise<WebhookReliabilityMetricsSnapshot> {
  const client = await resolvePgWebhookClient(false);
  if (client) {
    const [activeJobsRes, countersRes, alertsRes] = await Promise.all([
      client
        .from("webhook_queue_jobs")
        .select("status,created_at")
        .in("status", ["pending", "processing", "retry_scheduled", "dead_letter"])
        .limit(5000),
      (await isPgTableReady("webhook_reliability_counters"))
        ? client
            .from("webhook_reliability_counters")
            .select("*")
            .in("scope", ["global", "worker_last_success"])
        : Promise.resolve({ data: [], error: null }),
      (await isPgTableReady("webhook_reliability_alerts"))
        ? client
            .from("webhook_reliability_alerts")
            .select(
              "id,code,endpoint,severity,message,occurrence_count,first_seen_at,last_seen_at,resolved_at",
            )
            .is("resolved_at", null)
            .order("last_seen_at", { ascending: false })
            .limit(200)
        : Promise.resolve({ data: [], error: null }),
    ]);

    let pendingCount = 0;
    let processingCount = 0;
    let retryScheduledCount = 0;
    let dlqDepth = 0;
    let oldestPendingAgeMs = 0;
    let oldestPendingAtMs = Infinity;

    for (const row of (activeJobsRes.data ?? []) as Record<string, unknown>[]) {
      const st = String(row["status"] ?? "");
      const createdMs = Date.parse(String(row["created_at"] ?? ""));
      const age = Number.isFinite(createdMs) ? Math.max(0, nowMs - createdMs) : 0;
      if (st === "pending") {
        pendingCount++;
        if (age > oldestPendingAgeMs) oldestPendingAgeMs = age;
        if (Number.isFinite(createdMs) && createdMs < oldestPendingAtMs)
          oldestPendingAtMs = createdMs;
      } else if (st === "processing") {
        processingCount++;
        if (age > oldestPendingAgeMs) oldestPendingAgeMs = age;
        if (Number.isFinite(createdMs) && createdMs < oldestPendingAtMs)
          oldestPendingAtMs = createdMs;
      } else if (st === "retry_scheduled") {
        retryScheduledCount++;
        if (age > oldestPendingAgeMs) oldestPendingAgeMs = age;
        if (Number.isFinite(createdMs) && createdMs < oldestPendingAtMs)
          oldestPendingAtMs = createdMs;
      } else if (st === "dead_letter") {
        dlqDepth++;
      }
    }

    const counterRows = Array.isArray(countersRes.data)
      ? (countersRes.data as Record<string, unknown>[])
      : countersRes.data
        ? [countersRes.data as Record<string, unknown>]
        : [];
    const cRow = counterRows.find((r) => String(r["scope"] ?? "global") === "global") ?? null;
    const workerRow =
      counterRows.find((r) => String(r["scope"] ?? "") === "worker_last_success") ?? null;
    const lastWorkerExecution = parseWorkerExecutionSummary(workerRow);

    const counters: WebhookReliabilityCountersState = {
      receivedTotal: Number(cRow?.["received_total"] ?? 0),
      verifiedTotal: Number(cRow?.["verified_total"] ?? 0),
      enqueuedTotal: Number(cRow?.["enqueued_total"] ?? 0),
      completedTotal: Number(cRow?.["completed_total"] ?? 0),
      duplicateTotal: Number(cRow?.["duplicate_total"] ?? 0),
      retryTotal: Number(cRow?.["retry_total"] ?? 0),
      dlqMovedTotal: Number(cRow?.["dlq_moved_total"] ?? 0),
      replayedTotal: Number(cRow?.["replayed_total"] ?? 0),
      crashRecoveredTotal: Number(cRow?.["crash_recovered_total"] ?? 0),
      unauthorizedIgnoredTotal: Number(cRow?.["unauthorized_ignored_total"] ?? 0),
      purgedPayloadsTotal: Number(cRow?.["purged_payloads_total"] ?? 0),
      ...(cRow?.["last_purge_at"] ? { lastPurgeAt: String(cRow["last_purge_at"]) } : {}),
      verificationRejectsByReason: {
        ...emptyRejectsRecord(),
        ...((cRow?.["rejects_by_reason"] as Partial<Record<WebhookRejectReason, number>>) ?? {}),
      },
    };
    const latencySamplesMs = Array.isArray(cRow?.["latency_samples_ms"])
      ? (cRow["latency_samples_ms"] as unknown[]).map(Number).filter((n) => Number.isFinite(n))
      : [];

    const activeAlerts: WebhookReliabilityAlert[] = (
      (alertsRes.data ?? []) as Record<string, unknown>[]
    ).map((row) => ({
      id: String(row["id"]),
      severity: row["severity"] === "critical" ? "critical" : "warning",
      code: row["code"] as WebhookReliabilityAlert["code"],
      ...(row["endpoint"] ? { endpoint: row["endpoint"] as WebhookEndpointKind } : {}),
      message: String(row["message"] ?? ""),
      count: Number(row["occurrence_count"] ?? 1),
      firstSeenAt: String(row["first_seen_at"] ?? new Date(nowMs).toISOString()),
      lastSeenAt: String(row["last_seen_at"] ?? new Date(nowMs).toISOString()),
    }));

    return buildMetricsSnapshot({
      counters,
      latencySamplesMs,
      pendingCount,
      processingCount,
      retryScheduledCount,
      dlqDepth,
      oldestPendingAgeMs,
      ...(Number.isFinite(oldestPendingAtMs)
        ? { oldestPendingAt: new Date(oldestPendingAtMs).toISOString() }
        : {}),
      ...(lastWorkerExecution ? { lastWorkerExecution } : {}),
      activeAlerts,
      storage: {
        backend: "postgres",
        durable: true,
        strictRequired: isDurableWebhookPostgresRequired(),
      },
      nowMs,
    });
  }

  if (isDurableWebhookPostgresRequired()) {
    return buildMetricsSnapshot({
      counters: createEmptyCounters(),
      latencySamplesMs: [],
      pendingCount: 0,
      processingCount: 0,
      retryScheduledCount: 0,
      dlqDepth: 0,
      oldestPendingAgeMs: 0,
      activeAlerts: [],
      storage: await getWebhookStorageDiagnostics(false),
      nowMs,
    });
  }

  return withStoreMutex(async () => {
    const state = await readLocalStoreUnlocked();
    const jobs = Object.values(state.jobs);
    let pendingCount = 0;
    let processingCount = 0;
    let retryScheduledCount = 0;
    let dlqDepth = 0;
    let oldestPendingAgeMs = 0;
    let oldestPendingAtMs = Infinity;

    for (const j of jobs) {
      if (j.status === "pending" || j.status === "processing" || j.status === "retry_scheduled") {
        if (j.status === "pending") pendingCount++;
        else if (j.status === "processing") processingCount++;
        else retryScheduledCount++;
        const createdMs = Date.parse(j.receivedAt);
        const age = Number.isFinite(createdMs) ? Math.max(0, nowMs - createdMs) : 0;
        if (age > oldestPendingAgeMs) oldestPendingAgeMs = age;
        if (Number.isFinite(createdMs) && createdMs < oldestPendingAtMs)
          oldestPendingAtMs = createdMs;
      } else if (j.status === "dead_letter") {
        dlqDepth++;
      }
    }

    const snap = buildMetricsSnapshot({
      counters: state.counters,
      latencySamplesMs: state.latencySamplesMs,
      pendingCount,
      processingCount,
      retryScheduledCount,
      dlqDepth,
      oldestPendingAgeMs,
      ...(Number.isFinite(oldestPendingAtMs)
        ? { oldestPendingAt: new Date(oldestPendingAtMs).toISOString() }
        : {}),
      ...(state.lastWorkerExecution ? { lastWorkerExecution: state.lastWorkerExecution } : {}),
      activeAlerts: state.alerts.filter((a) => !a.resolvedAt),
      storage: {
        backend: "local_test_file",
        durable: false,
        strictRequired: false,
      },
      nowMs,
    });
    // Preserve SLO health evaluation semantics in Vitest where local test store is expected
    snap.slo.overallHealthy =
      snap.slo.latencyHealthy && snap.slo.queueAgeHealthy && snap.slo.dlqHealthy;
    return snap;
  });
}

/**
 * Test-only helper: insert a synthetic unverified record to verify replay blocks unverified items.
 */
export async function insertUnverifiedWebhookJobForTest(jobId: string): Promise<void> {
  const nowIso = new Date().toISOString();
  const rawExpiresAt = new Date(Date.now() + 86_400_000).toISOString();
  const encrypted = encryptVerifiedPayload(JSON.stringify({ kind: "fake" }));

  const client = await resolvePgWebhookClient(false);
  if (client) {
    await client.from("webhook_queue_jobs").insert({
      id: jobId,
      receipt_id: null,
      provider: "facebook_page",
      endpoint: "meta",
      app_id: "unknown",
      asset_id: "pg_unverified",
      tenant_user_id: "tenant_none",
      tenant_slug: "none",
      event_kind: "dm",
      field: "messages",
      idempotency_key: `unverified:${jobId}`,
      conversation_key: `unverified:${jobId}`,
      signature_verified: false,
      verified_secret_source: "app_env",
      raw_payload_sha256: sha256Hex("unverified"),
      encrypted_payload: encrypted,
      status: "dead_letter",
      attempts: 1,
      max_attempts: 1,
      next_attempt_at: nowIso,
      dead_lettered_at: nowIso,
      replay_count: 0,
      raw_expires_at: rawExpiresAt,
      payload_summary: "Unverified test record",
      payload: {},
      created_at: nowIso,
      updated_at: nowIso,
    });
    return;
  }

  await mutateLocalStore((state) => {
    state.jobs[jobId] = {
      id: jobId,
      receiptId: "rcpt_unverified",
      provider: "facebook_page",
      endpoint: "meta",
      appId: "unknown",
      assetId: "pg_unverified",
      tenantUserId: "tenant_none",
      tenantSlug: "none",
      eventKind: "dm",
      field: "messages",
      idempotencyKey: `unverified:${jobId}`,
      conversationKey: `unverified:${jobId}`,
      sequence: state.nextSequence++,
      signatureVerified: false,
      verifiedSecretSource: "app_env",
      rawPayloadSha256: sha256Hex("unverified"),
      encryptedPayload: encrypted,
      status: "dead_letter",
      attempts: 1,
      maxAttempts: 1,
      receivedAt: nowIso,
      deadLetteredAt: nowIso,
      replayCount: 0,
      rawExpiresAt,
      payloadSummary: "Unverified test record",
    };
  });
}
