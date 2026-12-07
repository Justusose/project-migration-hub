/**
 * Durable Webhook Security Verifier, Atomic Idempotent Queue, Per-Conversation Ordering,
 * Exponential Retry with Jitter, Crash Recovery, DLQ, Encrypted Retention Vault,
 * Permissioned Audited Replay & SLO Telemetry (P05).
 */

import crypto from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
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
  type RedactedWebhookQueueItem,
  type WebhookEndpointKind,
  type WebhookJobStatus,
  type WebhookRejectReason,
  type WebhookReliabilityAlert,
  type WebhookReliabilityMetricsSnapshot,
} from "../lib/webhook-security";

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

  // Explicit app-config ID selects ONLY that app's dedicated secret from vault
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
      // Allow matching the primary env var ONLY when its configured APP_ID equals cleanAppId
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

  // Tenant-scoped channel override secret (when tenant explicitly configured their own appSecret)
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

  // Provider primary secret (zero cross-provider fallback!)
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

// ── Durable Store Types & Atomic Persistence ─────────────────────────────────

export interface StoredWebhookQueueJob {
  id: string;
  receiptId: string;
  provider: "facebook_page" | "instagram_via_meta" | "instagram_direct" | "whatsapp_waba";
  endpoint: "meta" | "instagram" | "whatsapp";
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
  verifiedSecretSource: "app_env" | "app_scoped_env" | "tenant_channel";
  rawPayloadSha256: string;
  encryptedPayload?: string | undefined;
  status: WebhookJobStatus;
  attempts: number;
  maxAttempts: number;
  receivedAt: string;
  nextAttemptAt?: string | undefined;
  processingStartedAt?: string | undefined;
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
  createdAt: string;
  expiresAt: string;
  tenantUserId: string;
}

interface WebhookReliabilityStoreState {
  version: number;
  nextSequence: number;
  jobs: Record<string, StoredWebhookQueueJob>;
  idempotencyIndex: Record<string, IdempotencyIndexEntry>;
  counters: {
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
  };
  latencySamplesMs: number[];
  alerts: WebhookReliabilityAlert[];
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

function createEmptyStore(): WebhookReliabilityStoreState {
  return {
    version: 1,
    nextSequence: 1,
    jobs: {},
    idempotencyIndex: {},
    counters: {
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
    },
    latencySamplesMs: [],
    alerts: [],
  };
}

function resolveStoreFilePath(): string {
  const custom = process.env["WEBHOOK_STORE_PATH"]?.trim();
  if (custom) return path.resolve(custom);
  if (process.env["VITEST"] === "true" || process.env["NODE_ENV"] === "test") {
    const workerId = process.env["VITEST_WORKER_ID"] || "0";
    return path.join(os.tmpdir(), `selliboo-webhook-reliability-${process.pid}-${workerId}.json`);
  }
  if (process.env["VERCEL"]) {
    return path.join(os.tmpdir(), "oja-data", "webhook-reliability-store.json");
  }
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

function withStoreMutex<T>(fn: () => Promise<T>): Promise<T> {
  const run = writeMutex.then(fn, fn);
  writeMutex = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

async function readStoreUnlocked(): Promise<WebhookReliabilityStoreState> {
  const target = resolveStoreFilePath();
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

async function writeStoreUnlocked(state: WebhookReliabilityStoreState): Promise<void> {
  if (persistFailureHook) {
    const injected = persistFailureHook();
    if (injected) throw injected;
  }
  const target = resolveStoreFilePath();
  await mkdir(path.dirname(target), { recursive: true });
  // Atomic write via temp + rename avoids torn JSON on crash
  const tmp = `${target}.${crypto.randomBytes(6).toString("hex")}.tmp`;
  await writeFile(tmp, JSON.stringify(state), "utf8");
  const { rename } = await import("node:fs/promises");
  await rename(tmp, target);
  cachedState = state;
  cachedPath = target;
}

async function mutateStore<T>(
  mutator: (state: WebhookReliabilityStoreState) => T | Promise<T>,
): Promise<T> {
  return withStoreMutex(async () => {
    const state = await readStoreUnlocked();
    const backup = structuredClone(state);
    try {
      const result = await mutator(state);
      await writeStoreUnlocked(state);
      return result;
    } catch (err) {
      // Roll back in-memory state on persistence failure so callers observe transactional atomicity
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
    const target = resolveStoreFilePath();
    cachedState = createEmptyStore();
    cachedPath = target;
    await rm(target, { force: true }).catch(() => undefined);
  });
}

export function resetWebhookReliabilityStoreCache(): void {
  cachedState = null;
  cachedPath = null;
}

// ── Alert Upsert Helper ──────────────────────────────────────────────────────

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

// ── Public Projection (Redacted — Never Exposes Raw Payload or Secrets) ──────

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

// ── Security Rejection & Receipt Telemetry ───────────────────────────────────

export async function recordWebhookSecurityReject(params: {
  endpoint: WebhookEndpointKind;
  reason: WebhookRejectReason;
  detail: string;
}): Promise<void> {
  const nowIso = new Date().toISOString();
  await mutateStore((state) => {
    state.counters.receivedTotal += 1;
    state.counters.verificationRejectsByReason[params.reason] =
      (state.counters.verificationRejectsByReason[params.reason] ?? 0) + 1;

    if (params.reason === "missing_secret") {
      upsertAlertUnlocked(state, {
        severity: "critical",
        code: "missing_webhook_secret",
        endpoint: params.endpoint,
        message: `${params.endpoint} webhook rejected: ${params.detail}`,
        nowIso,
      });
    } else if (params.reason === "tenant_mismatch") {
      upsertAlertUnlocked(state, {
        severity: "critical",
        code: "tenant_mismatch_detected",
        endpoint: params.endpoint,
        message: `${params.endpoint} webhook tenant/asset mismatch blocked (${params.detail})`,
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
  }).catch(() => undefined);
}

export async function recordWebhookUnauthorizedIgnored(count = 1): Promise<void> {
  if (count <= 0) return;
  await mutateStore((state) => {
    state.counters.unauthorizedIgnoredTotal += count;
  }).catch(() => undefined);
}

// ── Durable Transactional Enqueue with Unique Idempotency Key ────────────────

export interface EnqueueVerifiedWebhookItemInput {
  provider: "facebook_page" | "instagram_via_meta" | "instagram_direct" | "whatsapp_waba";
  endpoint: "meta" | "instagram" | "whatsapp";
  appId: string;
  assetId: string;
  tenantUserId: string;
  tenantSlug: string;
  eventKind: string;
  field: string;
  remoteEventId?: string | undefined;
  fallbackFingerprintSource: unknown;
  conversationKey: string;
  verifiedSecretSource: "app_env" | "app_scoped_env" | "tenant_channel";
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
}

/**
 * Atomically persist a verified webhook batch BEFORE returning HTTP 2xx.
 * Uses a single mutex-guarded transactional write so repeated AND concurrent identical
 * deliveries produce strictly ONE queued job per idempotency key.
 */
export async function enqueueVerifiedWebhookBatch(params: {
  signatureVerified: true;
  rawBytesSha256: string;
  items: readonly EnqueueVerifiedWebhookItemInput[];
  ignoredCount?: number | undefined;
}): Promise<EnqueueVerifiedBatchResult> {
  if (params.signatureVerified !== true) {
    throw new Error("Refusing to enqueue unverified webhook payload.");
  }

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

  return mutateStore((state) => {
    state.counters.receivedTotal += 1;
    state.counters.verifiedTotal += 1;
    if (params.ignoredCount && params.ignoredCount > 0) {
      state.counters.unauthorizedIgnoredTotal += params.ignoredCount;
    }

    const enqueuedJobs: RedactedWebhookQueueItem[] = [];
    const duplicateKeys: string[] = [];

    for (const item of params.items) {
      const fallbackDigest = sha256Hex(canonicalizeForHash(item.fallbackFingerprintSource));
      const idempotencyKey = buildWebhookIdempotencyKey({
        provider: item.provider,
        appId: item.appId,
        assetId: item.assetId,
        eventKind: item.eventKind,
        remoteEventId: item.remoteEventId,
        fallbackDigest,
      });

      const existingIdx = state.idempotencyIndex[idempotencyKey];
      if (existingIdx && Date.parse(existingIdx.expiresAt) > now) {
        state.counters.duplicateTotal += 1;
        duplicateKeys.push(idempotencyKey);
        continue;
      }

      const jobId = `whj_${crypto.randomUUID().slice(0, 12)}`;
      const seq = state.nextSequence++;
      const serialized = JSON.stringify(item.itemPayload);
      const encryptedPayload = encryptVerifiedPayload(serialized);

      const stored: StoredWebhookQueueJob = {
        id: jobId,
        receiptId,
        provider: item.provider,
        endpoint: item.endpoint,
        appId: item.appId,
        assetId: item.assetId,
        tenantUserId: item.tenantUserId,
        tenantSlug: item.tenantSlug,
        eventKind: item.eventKind,
        field: item.field,
        idempotencyKey,
        conversationKey: item.conversationKey,
        sequence: seq,
        signatureVerified: true,
        verifiedSecretSource: item.verifiedSecretSource,
        rawPayloadSha256: params.rawBytesSha256,
        encryptedPayload,
        status: "pending",
        attempts: 0,
        maxAttempts: Math.max(1, Math.min(20, item.maxAttempts ?? DEFAULT_WEBHOOK_MAX_ATTEMPTS)),
        receivedAt: nowIso,
        nextAttemptAt: nowIso,
        replayCount: 0,
        rawExpiresAt,
        payloadSummary: redactPiiAndTokensFromText(item.payloadSummary).slice(0, 240),
      };

      state.jobs[jobId] = stored;
      state.idempotencyIndex[idempotencyKey] = {
        jobId,
        createdAt: nowIso,
        expiresAt: idemExpiresAt,
        tenantUserId: item.tenantUserId,
      };
      state.counters.enqueuedTotal += 1;
      enqueuedJobs.push(toRedactedQueueItem(stored));
    }

    // Keep store bounded (prune oldest completed jobs beyond 2500 while preserving idempotency keys & DLQ)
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
    };
  });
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

/**
 * Claim & execute a single durable job under its per-conversation ordering lock.
 * Transitions: pending/retry_scheduled -> processing (with lease) -> completed | retry_scheduled | dead_letter.
 */
export async function processWebhookQueueJob(
  jobId: string,
  options?: {
    executor?: WebhookJobExecutor | undefined;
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

  const peek = await withStoreMutex(async () => {
    const s = await readStoreUnlocked();
    return s.jobs[jobId]?.conversationKey ?? null;
  });
  if (!peek) {
    return { jobId, status: "skipped", ingested: 0 };
  }

  return runWithConversationOrder(peek, async () => {
    const nowMs = options?.nowMs ?? Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const leaseMs = Math.max(100, options?.leaseMs ?? DEFAULT_WEBHOOK_LEASE_MS);

    const claimed = await mutateStore((state) => {
      const job = state.jobs[jobId];
      if (!job) return null;
      if (job.status === "completed" || job.status === "dead_letter") return null;
      if (job.status === "processing") {
        // Respect active lease so concurrent workers cannot double-process
        if (job.leaseExpiresAt && Date.parse(job.leaseExpiresAt) > nowMs) {
          return null;
        }
        state.counters.crashRecoveredTotal += 1;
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

      job.status = "processing";
      job.attempts += 1;
      job.processingStartedAt = nowIso;
      job.leaseExpiresAt = new Date(nowMs + leaseMs).toISOString();
      return {
        redacted: toRedactedQueueItem(job),
        encryptedPayload: job.encryptedPayload,
        attempt: job.attempts,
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
          // Leave job stuck in "processing" with its lease so crash recovery test can reclaim it!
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

      await mutateStore((state) => {
        const job = state.jobs[jobId];
        if (!job) return;
        job.status = "completed";
        job.completedAt = finishIso;
        delete job.leaseExpiresAt;
        delete job.nextAttemptAt;
        delete job.lastError;
        job.latencyMs = latencyMs;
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

      const finalStatus = await mutateStore((state) => {
        const job = state.jobs[jobId];
        if (!job) return "dead_letter" as WebhookJobStatus;
        delete job.leaseExpiresAt;
        job.lastError = errMsg;

        if (job.attempts >= job.maxAttempts) {
          job.status = "dead_letter";
          job.deadLetteredAt = failIso;
          delete job.nextAttemptAt;
          // Extend raw payload retention for DLQ investigation/replay
          const dlqExp = new Date(failMs + dlqRetentionDays * 86_400_000).toISOString();
          if (Date.parse(dlqExp) > Date.parse(job.rawExpiresAt)) {
            job.rawExpiresAt = dlqExp;
          }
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
        job.status = "retry_scheduled";
        job.nextAttemptAt = new Date(failMs + delayMs).toISOString();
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
  return mutateStore((state) => {
    const recoveredIds: string[] = [];
    for (const job of Object.values(state.jobs)) {
      if (job.status !== "processing") continue;
      const leaseExp = job.leaseExpiresAt ? Date.parse(job.leaseExpiresAt) : 0;
      if (leaseExp <= nowMs) {
        job.status = "retry_scheduled";
        job.nextAttemptAt = nowIso;
        delete job.leaseExpiresAt;
        job.lastError = "Worker lease expired — recovered for retry after interruption.";
        state.counters.crashRecoveredTotal += 1;
        recoveredIds.push(job.id);
      }
    }
    return { recoveredIds };
  });
}

/**
 * Drain ready jobs (`pending` and due `retry_scheduled`) in strict sequence order,
 * preserving per-conversation ordering.
 */
export async function drainWebhookQueue(options?: {
  jobIds?: readonly string[] | undefined;
  limit?: number | undefined;
  nowMs?: number | undefined;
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
  results: ProcessSingleJobResult[];
}> {
  const nowMs = options?.nowMs ?? Date.now();
  const limit = Math.max(1, Math.min(500, options?.limit ?? 100));
  const filterSet = options?.jobIds && options.jobIds.length > 0 ? new Set(options.jobIds) : null;

  const readyIds = await withStoreMutex(async () => {
    const state = await readStoreUnlocked();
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

  // Group by conversation so independent conversations can run concurrently while
  // same-conversation events remain strictly serialized via sequence order + lock
  const results: ProcessSingleJobResult[] = [];
  for (const id of readyIds) {
    const r = await processWebhookQueueJob(id, options);
    results.push(r);
  }

  return {
    processed: results.filter((r) => r.status !== "skipped").length,
    completed: results.filter((r) => r.status === "completed").length,
    retried: results.filter((r) => r.status === "retry_scheduled").length,
    deadLettered: results.filter((r) => r.status === "dead_letter").length,
    crashed: results.filter((r) => r.crashed).length,
    ingested: results.reduce((sum, r) => sum + r.ingested, 0),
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
  const prep = await mutateStore((state) => {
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
    delete job.leaseExpiresAt;
    delete job.lastError;
    job.replayCount += 1;
    job.lastReplayedAt = nowIso;
    job.lastReplayedBy = params.actorEmail;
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
 * Purge expired encrypted raw payloads and expired idempotency keys while preserving
 * redacted audit metadata.
 */
export async function purgeExpiredWebhookPayloads(nowMs = Date.now()): Promise<{
  purgedRawPayloads: number;
  prunedIdempotencyKeys: number;
  ranAt: string;
}> {
  const ranAt = new Date(nowMs).toISOString();
  return mutateStore((state) => {
    let purgedRawPayloads = 0;
    for (const job of Object.values(state.jobs)) {
      if (job.encryptedPayload && Date.parse(job.rawExpiresAt) <= nowMs) {
        delete job.encryptedPayload;
        job.rawPurgedAt = ranAt;
        purgedRawPayloads++;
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
 * Erase all webhook payloads & metadata belonging to a deleted merchant tenant.
 */
export async function deleteTenantWebhookQueueData(tenantUserId: string): Promise<{
  deletedJobs: number;
  deletedKeys: number;
}> {
  return mutateStore((state) => {
    let deletedJobs = 0;
    for (const [id, job] of Object.entries(state.jobs)) {
      if (job.tenantUserId === tenantUserId) {
        delete state.jobs[id];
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
  return withStoreMutex(async () => {
    const state = await readStoreUnlocked();
    const job = state.jobs[jobId];
    return job ? toRedactedQueueItem(job) : null;
  });
}

export async function listRedactedWebhookQueueJobs(params?: {
  status?: WebhookJobStatus | "all" | undefined;
  endpoint?: "meta" | "instagram" | "whatsapp" | "all" | undefined;
  tenantUserId?: string | undefined;
  limit?: number | undefined;
}): Promise<RedactedWebhookQueueItem[]> {
  return withStoreMutex(async () => {
    const state = await readStoreUnlocked();
    const limit = Math.max(1, Math.min(500, params?.limit ?? 100));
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

export async function getWebhookReliabilityMetrics(
  nowMs = Date.now(),
): Promise<WebhookReliabilityMetricsSnapshot> {
  return withStoreMutex(async () => {
    const state = await readStoreUnlocked();
    const jobs = Object.values(state.jobs);
    let pendingCount = 0;
    let processingCount = 0;
    let retryScheduledCount = 0;
    let dlqDepth = 0;
    let oldestPendingAgeMs = 0;

    for (const j of jobs) {
      if (j.status === "pending") {
        pendingCount++;
        const age = Math.max(0, nowMs - Date.parse(j.receivedAt));
        if (age > oldestPendingAgeMs) oldestPendingAgeMs = age;
      } else if (j.status === "processing") {
        processingCount++;
        const age = Math.max(0, nowMs - Date.parse(j.receivedAt));
        if (age > oldestPendingAgeMs) oldestPendingAgeMs = age;
      } else if (j.status === "retry_scheduled") {
        retryScheduledCount++;
        const age = Math.max(0, nowMs - Date.parse(j.receivedAt));
        if (age > oldestPendingAgeMs) oldestPendingAgeMs = age;
      } else if (j.status === "dead_letter") {
        dlqDepth++;
      }
    }

    const queueDepth = pendingCount + processingCount + retryScheduledCount;
    const totalAttemptedItems = state.counters.enqueuedTotal + state.counters.duplicateTotal;
    const duplicateRate =
      totalAttemptedItems > 0
        ? Number((state.counters.duplicateTotal / totalAttemptedItems).toFixed(4))
        : 0;
    const verificationRejectsTotal = Object.values(
      state.counters.verificationRejectsByReason,
    ).reduce((sum, n) => sum + n, 0);

    const sortedLat = [...state.latencySamplesMs].sort((a, b) => a - b);
    const avgLatencyMs =
      sortedLat.length > 0
        ? Math.round(sortedLat.reduce((sum, n) => sum + n, 0) / sortedLat.length)
        : 0;
    const latencyP50Ms = computePercentile(sortedLat, 50);
    const latencyP95Ms = computePercentile(sortedLat, 95);
    const latencyP99Ms = computePercentile(sortedLat, 99);

    const latencyHealthy =
      sortedLat.length === 0 || latencyP95Ms <= WEBHOOK_SLO_TARGETS.p95LatencyMs;
    const queueAgeHealthy = oldestPendingAgeMs <= WEBHOOK_SLO_TARGETS.maxQueueAgeMs;
    const dlqHealthy = dlqDepth <= WEBHOOK_SLO_TARGETS.maxDlqDepth;

    return {
      receivedTotal: state.counters.receivedTotal,
      verifiedTotal: state.counters.verifiedTotal,
      enqueuedTotal: state.counters.enqueuedTotal,
      completedTotal: state.counters.completedTotal,
      duplicateTotal: state.counters.duplicateTotal,
      duplicateRate,
      retryTotal: state.counters.retryTotal,
      dlqMovedTotal: state.counters.dlqMovedTotal,
      replayedTotal: state.counters.replayedTotal,
      crashRecoveredTotal: state.counters.crashRecoveredTotal,
      unauthorizedIgnoredTotal: state.counters.unauthorizedIgnoredTotal,
      verificationRejectsTotal,
      verificationRejectsByReason: { ...state.counters.verificationRejectsByReason },
      queueDepth,
      pendingCount,
      processingCount,
      retryScheduledCount,
      dlqDepth,
      oldestPendingAgeMs,
      avgLatencyMs,
      latencyP50Ms,
      latencyP95Ms,
      latencyP99Ms,
      latencySampleCount: sortedLat.length,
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
        purgedPayloadsTotal: state.counters.purgedPayloadsTotal,
        ...(state.counters.lastPurgeAt ? { lastPurgeAt: state.counters.lastPurgeAt } : {}),
      },
      slo: {
        targets: WEBHOOK_SLO_TARGETS,
        latencyHealthy,
        queueAgeHealthy,
        dlqHealthy,
        overallHealthy: latencyHealthy && queueAgeHealthy && dlqHealthy,
      },
      activeAlerts: state.alerts.filter((a) => !a.resolvedAt),
      generatedAt: new Date(nowMs).toISOString(),
    };
  });
}

/**
 * Test-only helper: insert a synthetic unverified record to verify replay blocks unverified items.
 */
export async function insertUnverifiedWebhookJobForTest(jobId: string): Promise<void> {
  const nowIso = new Date().toISOString();
  await mutateStore((state) => {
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
      encryptedPayload: encryptVerifiedPayload(JSON.stringify({ kind: "fake" })),
      status: "dead_letter",
      attempts: 1,
      maxAttempts: 1,
      receivedAt: nowIso,
      deadLetteredAt: nowIso,
      replayCount: 0,
      rawExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      payloadSummary: "Unverified test record",
    };
  });
}
