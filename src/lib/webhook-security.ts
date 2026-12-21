/**
 * Pure Webhook Security, Strict Schema Validation, Deterministic Idempotency Keys,
 * PII/Token Redaction, Retry Jitter & SLO Contracts (P05).
 *
 * Shared between backend webhook receivers, durable queue workers, admin diagnostics,
 * and security/reliability tests. Zero Node crypto dependencies so it stays safe to import
 * from client or server bundles (server hashes pass in a pure digest callback).
 */

import { z } from "zod";
import { redactSensitiveDiagnosticText } from "./meta-capabilities";

export type WebhookEndpointKind = "meta" | "instagram" | "whatsapp" | "tiktok" | "paystack";

export type WebhookRejectReason =
  | "missing_secret"
  | "missing_signature"
  | "malformed_signature"
  | "invalid_signature"
  | "oversized_body"
  | "unsupported_content_type"
  | "malformed_json"
  | "invalid_schema"
  | "tenant_not_found"
  | "tenant_mismatch"
  | "unauthorized_app"
  | "unauthorized_asset"
  | "workspace_suspended"
  | "paused_kill_switch";

export type WebhookJobStatus =
  "pending" | "processing" | "retry_scheduled" | "completed" | "dead_letter";

export const DEFAULT_WEBHOOK_MAX_BODY_BYTES = 256 * 1024; // 256 KiB
export const MIN_WEBHOOK_MAX_BODY_BYTES = 4 * 1024; // 4 KiB
export const MAX_WEBHOOK_MAX_BODY_BYTES = 2 * 1024 * 1024; // 2 MiB

export const DEFAULT_WEBHOOK_MAX_ATTEMPTS = 5;
export const DEFAULT_WEBHOOK_RETRY_BASE_MS = 1_000;
export const DEFAULT_WEBHOOK_RETRY_MAX_MS = 5 * 60 * 1000; // 5m
export const DEFAULT_WEBHOOK_LEASE_MS = 30_000; // 30s worker lease for crash recovery

export const DEFAULT_WEBHOOK_RAW_RETENTION_DAYS = 7;
export const DEFAULT_WEBHOOK_DLQ_RETENTION_DAYS = 14;
export const DEFAULT_WEBHOOK_IDEMPOTENCY_RETENTION_DAYS = 30;

export const WEBHOOK_SLO_TARGETS = {
  p95LatencyMs: 2_000,
  maxQueueAgeMs: 60_000,
  maxDlqDepth: 0,
  maxRejectSpikeCount: 10,
} as const;

export const APP_ID_PATTERN = /^\d{5,32}$/;
export const X_HUB_SIGNATURE_256_PATTERN = /^sha256=([0-9a-fA-F]{64})$/;

export function parseWebhookMaxBodyBytes(
  env: Record<string, string | undefined> = process.env,
): number {
  const raw = (env["WEBHOOK_MAX_BODY_BYTES"] ?? "").trim();
  if (!raw) return DEFAULT_WEBHOOK_MAX_BODY_BYTES;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_WEBHOOK_MAX_BODY_BYTES;
  return Math.max(MIN_WEBHOOK_MAX_BODY_BYTES, Math.min(MAX_WEBHOOK_MAX_BODY_BYTES, Math.floor(n)));
}

export function parseRetentionDays(
  raw: string | undefined,
  fallback: number,
  min = 1,
  max = 90,
): number {
  const clean = (raw ?? "").trim();
  if (!clean) return fallback;
  const n = Number(clean);
  if (!Number.isFinite(n) || n < min) return fallback;
  return Math.min(max, Math.floor(n));
}

/**
 * Validate `x-hub-signature-256` format strictly BEFORE computing HMAC / timingSafeEqual.
 * Accepts only `sha256=<64 hex chars>` (normalized to lowercase hex).
 */
export function parseXHubSignature256(headerValue: string | null | undefined): {
  ok: boolean;
  hexDigest?: string | undefined;
  reason?: "missing_signature" | "malformed_signature" | undefined;
} {
  const raw = (headerValue ?? "").trim();
  if (!raw) return { ok: false, reason: "missing_signature" };
  // Reject concatenated/duplicate headers (e.g. "sha256=..., sha256=...")
  if (raw.includes(",") || raw.includes(" ") || raw.includes("\n") || raw.includes("\r")) {
    return { ok: false, reason: "malformed_signature" };
  }
  const m = X_HUB_SIGNATURE_256_PATTERN.exec(raw);
  if (!m?.[1]) return { ok: false, reason: "malformed_signature" };
  return { ok: true, hexDigest: m[1].toLowerCase() };
}

/**
 * Reject obviously invalid Content-Type headers on JSON webhook endpoints.
 * Empty header is allowed because minimal webhook callers may omit it.
 */
export function isAllowedWebhookJsonContentType(contentType: string | null | undefined): boolean {
  const raw = (contentType ?? "").trim().toLowerCase();
  if (!raw) return true;
  const mime = raw.split(";")[0]?.trim() ?? "";
  return mime === "application/json" || mime.endsWith("+json");
}

// ── Strict Post-Verification Webhook Payload Schemas ─────────────────────────

const MetaAttachmentSchema = z.object({
  type: z.string().max(64).optional(),
  payload: z
    .object({
      url: z.string().max(4096).optional(),
    })
    .passthrough()
    .optional(),
});

const MetaMessagingEventSchema = z.object({
  sender: z
    .object({
      id: z.string().min(1).max(128).optional(),
      username: z.string().max(128).optional(),
      name: z.string().max(256).optional(),
    })
    .passthrough()
    .optional(),
  recipient: z
    .object({
      id: z.string().min(1).max(128).optional(),
    })
    .passthrough()
    .optional(),
  timestamp: z.union([z.number(), z.string()]).optional(),
  optin: z
    .object({
      ref: z.string().max(512).optional(),
      notification_messages_token: z.string().max(1024).optional(),
      notification_messages_status: z.string().max(64).optional(),
      notification_messages_cta_text: z.string().max(256).optional(),
    })
    .passthrough()
    .optional(),
  postback: z
    .object({
      mid: z.string().max(256).optional(),
      title: z.string().max(512).optional(),
      payload: z.string().max(2048).optional(),
    })
    .passthrough()
    .optional(),
  reaction: z
    .object({
      mid: z.string().max(256).optional(),
      action: z.string().max(64).optional(),
      reaction: z.string().max(64).optional(),
      emoji: z.string().max(64).optional(),
    })
    .passthrough()
    .optional(),
  delivery: z
    .object({
      mids: z.array(z.string().max(256)).max(200).optional(),
      watermark: z.number().optional(),
      seq: z.number().optional(),
    })
    .passthrough()
    .optional(),
  read: z
    .object({
      watermark: z.number().optional(),
      seq: z.number().optional(),
    })
    .passthrough()
    .optional(),
  message: z
    .object({
      mid: z.string().max(256).optional(),
      text: z.string().max(8000).optional(),
      is_echo: z.boolean().optional(),
      attachments: z.array(MetaAttachmentSchema).max(25).optional(),
    })
    .passthrough()
    .optional(),
});

const MetaChangeValueSchema = z
  .object({
    id: z.union([z.string().max(256), z.number()]).optional(),
    comment_id: z.string().max(256).optional(),
    parent_id: z.string().max(256).optional(),
    post_id: z.string().max(256).optional(),
    item: z.string().max(64).optional(),
    verb: z.string().max(64).optional(),
    text: z.string().max(8000).optional(),
    message: z.string().max(8000).optional(),
    created_time: z.union([z.number(), z.string()]).optional(),
    photo_url: z.string().max(4096).optional(),
    from: z
      .object({
        id: z.string().max(128).optional(),
        username: z.string().max(128).optional(),
        name: z.string().max(256).optional(),
      })
      .passthrough()
      .optional(),
    media: z
      .object({
        id: z.string().max(256).optional(),
        media_product_type: z.string().max(64).optional(),
        caption: z.string().max(8000).optional(),
        media_url: z.string().max(4096).optional(),
      })
      .passthrough()
      .optional(),
    // Leadgen / template / mention fields
    leadgen_id: z.string().max(256).optional(),
    form_id: z.string().max(256).optional(),
    page_id: z.string().max(128).optional(),
    ad_id: z.string().max(128).optional(),
    adgroup_id: z.string().max(128).optional(),
    event: z.string().max(64).optional(),
    message_template_id: z.union([z.string().max(128), z.number()]).optional(),
    message_template_name: z.string().max(256).optional(),
    message_template_category: z.string().max(64).optional(),
    new_category: z.string().max(64).optional(),
    reason: z.string().max(1024).optional(),
    sender_id: z.string().max(128).optional(),
    sender_name: z.string().max(256).optional(),
    permalink_url: z.string().max(4096).optional(),
  })
  .passthrough();

const MetaChangeSchema = z.object({
  field: z.string().min(1).max(128),
  value: MetaChangeValueSchema.optional(),
});

const MetaEntrySchema = z.object({
  id: z.string().min(1).max(128),
  time: z.number().optional(),
  messaging: z.array(MetaMessagingEventSchema).max(200).optional(),
  changes: z.array(MetaChangeSchema).max(200).optional(),
});

export const StrictMetaWebhookPayloadSchema = z.object({
  object: z.enum(["page", "instagram"]),
  entry: z.array(MetaEntrySchema).max(100),
});

export const StrictInstagramDirectWebhookPayloadSchema = z.object({
  object: z.literal("instagram"),
  entry: z.array(MetaEntrySchema).max(100),
});

const CoerceOptionalString = z.string().max(4000).nullish().transform((v) => v ?? undefined);
const CoerceOptionalNumber = z
  .union([
    z.number(),
    z
      .string()
      .max(64)
      .transform((s) => {
        const n = Number(s);
        return Number.isFinite(n) ? n : undefined;
      }),
  ])
  .nullish()
  .transform((v) => (typeof v === "number" && Number.isFinite(v) ? v : undefined));

const WhatsAppMessageSchema = z
  .object({
    id: z.string().max(256).nullish().transform((v) => v ?? undefined),
    from: z.string().max(64).nullish().transform((v) => v ?? undefined),
    timestamp: z
      .union([z.string().max(64), z.number().transform((n) => String(n))])
      .nullish()
      .transform((v) => v ?? undefined),
    type: z.string().max(64).nullish().transform((v) => v ?? undefined),
    text: z
      .object({ body: z.string().max(8000).nullish().transform((v) => v ?? undefined) })
      .passthrough()
      .nullish()
      .transform((v) => v ?? undefined),
    button: z
      .object({ text: z.string().max(2000).nullish().transform((v) => v ?? undefined) })
      .passthrough()
      .nullish()
      .transform((v) => v ?? undefined),
    interactive: z
      .object({
        button_reply: z
          .object({ title: z.string().max(1000).nullish().transform((v) => v ?? undefined) })
          .passthrough()
          .nullish()
          .transform((v) => v ?? undefined),
        list_reply: z
          .object({ title: z.string().max(1000).nullish().transform((v) => v ?? undefined) })
          .passthrough()
          .nullish()
          .transform((v) => v ?? undefined),
      })
      .passthrough()
      .nullish()
      .transform((v) => v ?? undefined),
    image: z
      .object({
        id: z.string().max(256).nullish().transform((v) => v ?? undefined),
        mime_type: z.string().max(128).nullish().transform((v) => v ?? undefined),
        caption: CoerceOptionalString,
      })
      .passthrough()
      .nullish()
      .transform((v) => v ?? undefined),
    audio: z
      .object({
        id: z.string().max(256).nullish().transform((v) => v ?? undefined),
        mime_type: z.string().max(128).nullish().transform((v) => v ?? undefined),
        voice: z.boolean().nullish().transform((v) => v ?? undefined),
      })
      .passthrough()
      .nullish()
      .transform((v) => v ?? undefined),
    video: z
      .object({
        id: z.string().max(256).nullish().transform((v) => v ?? undefined),
        mime_type: z.string().max(128).nullish().transform((v) => v ?? undefined),
        caption: CoerceOptionalString,
      })
      .passthrough()
      .nullish()
      .transform((v) => v ?? undefined),
    document: z
      .object({
        id: z.string().max(256).nullish().transform((v) => v ?? undefined),
        mime_type: z.string().max(128).nullish().transform((v) => v ?? undefined),
        caption: CoerceOptionalString,
        filename: z.string().max(512).nullish().transform((v) => v ?? undefined),
      })
      .passthrough()
      .nullish()
      .transform((v) => v ?? undefined),
    order: z
      .object({
        text: CoerceOptionalString,
        product_items: z
          .array(
            z
              .object({
                product_retailer_id: z
                  .string()
                  .max(256)
                  .nullish()
                  .transform((v) => v ?? undefined),
                quantity: CoerceOptionalNumber,
                item_price: CoerceOptionalNumber,
              })
              .passthrough(),
          )
          .max(100)
          .nullish()
          .transform((v) => v ?? undefined),
      })
      .passthrough()
      .nullish()
      .transform((v) => v ?? undefined),
  })
  .passthrough();

const WhatsAppChangeSchema = z
  .object({
    field: z.string().min(1).max(128).nullish().transform((v) => v ?? undefined),
    value: z
      .object({
        messaging_product: z.string().max(64).nullish().transform((v) => v ?? undefined),
        metadata: z
          .object({
            phone_number_id: z.string().max(128).nullish().transform((v) => v ?? undefined),
            display_phone_number: z.string().max(64).nullish().transform((v) => v ?? undefined),
          })
          .passthrough()
          .nullish()
          .transform((v) => v ?? undefined),
        contacts: z
          .array(
            z
              .object({
                wa_id: z.string().max(64).nullish().transform((v) => v ?? undefined),
                profile: z
                  .object({ name: z.string().max(256).nullish().transform((v) => v ?? undefined) })
                  .passthrough()
                  .nullish()
                  .transform((v) => v ?? undefined),
              })
              .passthrough(),
          )
          .max(200)
          .nullish()
          .transform((v) => v ?? undefined),
        messages: z.array(WhatsAppMessageSchema).max(200).nullish().transform((v) => v ?? undefined),
        statuses: z
          .array(z.record(z.string(), z.unknown()))
          .max(200)
          .nullish()
          .transform((v) => v ?? undefined),
      })
      .passthrough()
      .nullish()
      .transform((v) => v ?? undefined),
  })
  .passthrough();

export const StrictWhatsAppWebhookPayloadSchema = z
  .object({
    object: z.literal("whatsapp_business_account").optional(),
    entry: z
      .array(
        z
          .object({
            id: z.string().max(128).nullish().transform((v) => v ?? undefined),
            changes: z.array(WhatsAppChangeSchema).max(200),
          })
          .passthrough(),
      )
      .max(100),
  })
  .passthrough();

export type StrictMetaWebhookPayload = z.infer<typeof StrictMetaWebhookPayloadSchema>;
export type StrictWhatsAppWebhookPayload = z.infer<typeof StrictWhatsAppWebhookPayloadSchema>;

// ── Deterministic Idempotency Keys ───────────────────────────────────────────

/**
 * Produce canonical stable string representation for fallback hashing when a remote
 * platform event does not carry an explicit message/comment/event ID.
 */
export function canonicalizeForHash(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => canonicalizeForHash(v)).join(",")}]`;
  }
  if (typeof value === "object") {
    const keys = Object.keys(value as Record<string, unknown>).sort();
    const pairs = keys
      .filter((k) => (value as Record<string, unknown>)[k] !== undefined)
      .map(
        (k) => `${JSON.stringify(k)}:${canonicalizeForHash((value as Record<string, unknown>)[k])}`,
      );
    return `{${pairs.join(",")}}`;
  }
  return JSON.stringify(String(value));
}

export function buildWebhookIdempotencyKey(params: {
  provider:
    | "facebook_page"
    | "instagram_via_meta"
    | "instagram_direct"
    | "whatsapp_waba"
    | "tiktok"
    | "paystack";
  appId: string;
  assetId: string;
  eventKind: string;
  remoteEventId?: string | undefined;
  fallbackDigest: string;
}): string {
  const cleanApp = (params.appId || "default")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "_");
  const cleanAsset = params.assetId.trim().replace(/[^a-zA-Z0-9_.:-]/g, "_");
  const cleanKind = params.eventKind
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_.-]/g, "_");
  const cleanRemote = (params.remoteEventId ?? "").trim();
  const token = cleanRemote
    ? `id:${cleanRemote.slice(0, 180)}`
    : `fp:${params.fallbackDigest.slice(0, 40)}`;
  return `${params.provider}:${cleanApp}:${cleanAsset}:${cleanKind}:${token}`;
}

// ── Exponential Retry with Bounded Jitter ────────────────────────────────────

export function computeWebhookRetryDelayMs(params: {
  attempt: number;
  baseMs?: number | undefined;
  maxMs?: number | undefined;
  jitterRatio?: number | undefined;
  randomFn?: (() => number) | undefined;
}): number {
  const attempt = Math.max(1, Math.floor(params.attempt));
  const baseMs = Math.max(1, params.baseMs ?? DEFAULT_WEBHOOK_RETRY_BASE_MS);
  const maxMs = Math.max(baseMs, params.maxMs ?? DEFAULT_WEBHOOK_RETRY_MAX_MS);
  const jitterRatio = Math.max(0, Math.min(0.5, params.jitterRatio ?? 0.25));
  const raw = Math.min(maxMs, baseMs * Math.pow(2, attempt - 1));
  if (jitterRatio === 0) return Math.round(raw);
  const rand = (params.randomFn ?? Math.random)();
  const clampedRand = Math.max(0, Math.min(1, rand));
  // Symmetric jitter around raw delay in [raw * (1 - jitterRatio), raw * (1 + jitterRatio)]
  const factor = 1 + (clampedRand * 2 - 1) * jitterRatio;
  return Math.max(1, Math.min(maxMs, Math.round(raw * factor)));
}

// ── PII & Token Redaction for Logs / Admin Views / Screenshots ───────────────

const REDACTED_BODY_KEYS = new Set([
  "text",
  "body",
  "message",
  "caption",
  "commentText",
  "customerName",
  "name",
  "username",
  "commenterHandle",
  "commenterName",
  "access_token",
  "accessToken",
  "app_secret",
  "appSecret",
  "client_secret",
  "verify_token",
  "verifyToken",
  "notification_messages_token",
  "password",
  "secret",
  "email",
  "customerEmail",
  "phone",
  "customerPhone",
  "wa_id",
  "from_phone",
]);

function maskPhoneValue(val: string): string {
  const digits = val.replace(/\D/g, "");
  if (digits.length < 7) return "[REDACTED]";
  return `***${digits.slice(-4)}`;
}

function redactObjectDeep(input: unknown, depth = 0): unknown {
  if (depth > 8) return "[TRUNCATED]";
  if (input === null || input === undefined) return input;
  if (typeof input === "string") {
    return redactPiiAndTokensFromText(input);
  }
  if (typeof input !== "object") return input;
  if (Array.isArray(input)) {
    return input.slice(0, 50).map((item) => redactObjectDeep(item, depth + 1));
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    const lk = k.toLowerCase();
    if (
      lk.includes("secret") ||
      lk.includes("token") ||
      lk.includes("password") ||
      lk.includes("signature")
    ) {
      out[k] = "[REDACTED_SECRET]";
      continue;
    }
    if (k === "wa_id" || k === "customerPhone" || k === "phone" || lk === "display_phone_number") {
      out[k] = typeof v === "string" ? maskPhoneValue(v) : "[REDACTED_PHONE]";
      continue;
    }
    if (k === "from" && typeof v === "string") {
      out[k] = maskPhoneValue(v);
      continue;
    }
    if (REDACTED_BODY_KEYS.has(k) && typeof v === "string") {
      out[k] = `[REDACTED len=${v.length}]`;
      continue;
    }
    if (k === "email" || k === "customerEmail") {
      out[k] = "[REDACTED_EMAIL]";
      continue;
    }
    out[k] = redactObjectDeep(v, depth + 1);
  }
  return out;
}

/**
 * Redact tokens, secrets, email addresses, and phone numbers from plain diagnostic text.
 */
export function redactPiiAndTokensFromText(input: string): string {
  let out = redactSensitiveDiagnosticText(input);
  // Email addresses
  out = out.replace(/\b([A-Za-z0-9._%+-]{1,64})@([A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/g, "***@$2");
  // International/local phone numbers (10-15 digits, optional leading + or separators)
  out = out.replace(/(?<!\w)\+?\d[\d\s-]{8,16}\d(?!\w)/g, (match) => {
    const digits = match.replace(/\D/g, "");
    // Avoid masking 5-9 digit short codes or long 16+ numeric Meta asset IDs
    if (digits.length < 10 || digits.length > 15) return match;
    return `***${digits.slice(-4)}`;
  });
  return out;
}

/**
 * Redact a raw JSON webhook payload so audit logs, admin console drawers, and reviewer
 * screenshots NEVER expose customer message bodies, phone numbers, emails, or app secrets.
 */
export function redactWebhookAuditPayload(rawPayload: string, maxLen = 4000): string {
  const trimmed = rawPayload.trim();
  if (!trimmed) return "";
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    const redacted = JSON.stringify(redactObjectDeep(parsed));
    return redacted.slice(0, maxLen);
  } catch {
    return `[UNPARSED_PAYLOAD bytes=${trimmed.length}]`;
  }
}

// ── Public Queue & Metrics Types (Never Include Secrets or Raw Bodies) ───────

export interface RedactedWebhookQueueItem {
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
  status: WebhookJobStatus;
  attempts: number;
  maxAttempts: number;
  receivedAt: string;
  nextAttemptAt?: string | undefined;
  processingStartedAt?: string | undefined;
  lockedBy?: string | undefined;
  leaseExpiresAt?: string | undefined;
  completedAt?: string | undefined;
  deadLetteredAt?: string | undefined;
  latencyMs?: number | undefined;
  lastError?: string | undefined;
  replayCount: number;
  lastReplayedAt?: string | undefined;
  lastReplayedBy?: string | undefined;
  rawPayloadAvailable: boolean;
  rawExpiresAt: string;
  rawPurgedAt?: string | undefined;
  payloadSummary: string;
}

export interface RedactedWebhookJobAttemptItem {
  id: string;
  jobId: string;
  attemptNumber: number;
  workerId: string;
  status: "claimed" | "completed" | "retry_scheduled" | "dead_letter" | "lease_expired";
  startedAt: string;
  finishedAt?: string | undefined;
  latencyMs?: number | undefined;
  nextAttemptAt?: string | undefined;
  errorMessage?: string | undefined;
}

export interface RedactedWebhookDeadLetterItem {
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
  rawPayloadAvailable: boolean;
  rawExpiresAt: string;
  rawPurgedAt?: string | undefined;
  deadLetteredAt: string;
  replayedAt?: string | undefined;
  replayedBy?: string | undefined;
  replayCount: number;
  resolvedAt?: string | undefined;
  resolutionNote?: string | undefined;
}

export interface WebhookStorageDiagnostics {
  backend: "postgres" | "local_test_file" | "unavailable";
  durable: boolean;
  strictRequired: boolean;
  reason?: string | undefined;
  tablesReady?: Record<string, boolean> | undefined;
}

export interface WebhookReliabilityAlert {
  id: string;
  severity: "warning" | "critical";
  code:
    | "missing_webhook_secret"
    | "signature_reject_spike"
    | "tenant_mismatch_detected"
    | "dlq_non_empty"
    | "queue_age_slo_breach"
    | "latency_slo_breach";
  endpoint?: WebhookEndpointKind | undefined;
  message: string;
  count: number;
  firstSeenAt: string;
  lastSeenAt: string;
  resolvedAt?: string | undefined;
}

export interface WebhookWorkerExecutionSummary {
  workerId: string;
  trigger: "cron" | "manual" | "inline" | "drain";
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  recoveredCount: number;
  processed: number;
  completed: number;
  retried: number;
  deadLettered: number;
  ingested: number;
}

export interface WebhookReliabilityMetricsSnapshot {
  receivedTotal: number;
  verifiedTotal: number;
  enqueuedTotal: number;
  completedTotal: number;
  duplicateTotal: number;
  duplicateRate: number;
  retryTotal: number;
  dlqMovedTotal: number;
  replayedTotal: number;
  crashRecoveredTotal: number;
  unauthorizedIgnoredTotal: number;
  verificationRejectsTotal: number;
  verificationRejectsByReason: Record<WebhookRejectReason, number>;
  queueDepth: number;
  pendingCount: number;
  processingCount: number;
  retryScheduledCount: number;
  dlqDepth: number;
  failedJobsCount: number;
  oldestPendingAgeMs: number;
  oldestPendingAt?: string | undefined;
  avgLatencyMs: number;
  latencyP50Ms: number;
  latencyP95Ms: number;
  latencyP99Ms: number;
  latencySampleCount: number;
  lastWorkerExecution?: WebhookWorkerExecutionSummary | undefined;
  retention: {
    rawRetentionDays: number;
    dlqRetentionDays: number;
    idempotencyRetentionDays: number;
    purgedPayloadsTotal: number;
    lastPurgeAt?: string | undefined;
  };
  slo: {
    targets: typeof WEBHOOK_SLO_TARGETS;
    latencyHealthy: boolean;
    queueAgeHealthy: boolean;
    dlqHealthy: boolean;
    overallHealthy: boolean;
  };
  storage?: WebhookStorageDiagnostics | undefined;
  activeAlerts: WebhookReliabilityAlert[];
  generatedAt: string;
}

export function computePercentile(sortedValues: readonly number[], p: number): number {
  if (sortedValues.length === 0) return 0;
  const idx = Math.min(
    sortedValues.length - 1,
    Math.max(0, Math.ceil((p / 100) * sortedValues.length) - 1),
  );
  return Math.round(sortedValues[idx] ?? 0);
}
