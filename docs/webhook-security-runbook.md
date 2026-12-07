# Webhook Security & Event Reliability Incident Runbook (P05)

This runbook documents Selliboo's fail-closed inbound webhook verification, strict app/asset/tenant binding, durable idempotent queue, retry/DLQ lifecycle, data retention policy, SLO thresholds, and operator recovery actions.

> **Reviewer Screenshot & Logging Rule:** Never include raw app secrets, access tokens, customer phone numbers, email addresses, or customer message/comment bodies in support tickets, logs, or App Review screenshots. All `/api/admin/webhooks*` API responses automatically redact message text, contact PII, and secret patterns.

---

## 1. Endpoint-to-Secret Matrix (Zero Cross-Provider Fallback)

Every `POST` webhook endpoint **fails closed** (`HTTP 503`, `code: webhook_secret_missing`) and emits a critical `missing_webhook_secret` alert if its expected signing secret is unset. Challenge verification (`GET`) is strictly isolated from event ingestion (`POST`).

| Endpoint Path(s) | App-Scoped Path | Expected Secret Env Var(s) | Signature Header & Algorithm | Cross-Provider Fallback |
|---|---|---|---|---|
| `/api/webhooks/meta`<br>`/api/webhooks/meta/:slug` | `/api/webhooks/meta/app/:appId`<br>(`?app_id=<numeric>`) | `META_APP_SECRET`<br>(`META_APP_SECRET_<appId>`) | `x-hub-signature-256`<br>HMAC-SHA256 over exact raw bytes | **NONE** (rejects `WHATSAPP_APP_SECRET` and `INSTAGRAM_APP_SECRET`) |
| `/api/webhooks/instagram`<br>`/api/webhooks/instagram/:slug` | `/api/webhooks/instagram/app/:appId`<br>(`?app_id=<numeric>`) | `INSTAGRAM_APP_SECRET`<br>(`INSTAGRAM_APP_SECRET_<appId>`) | `x-hub-signature-256`<br>HMAC-SHA256 over exact raw bytes | **NONE** (rejects `META_APP_SECRET` and `WHATSAPP_APP_SECRET`) |
| `/api/webhooks/whatsapp`<br>`/api/webhooks/whatsapp/:slug` | `/api/webhooks/whatsapp/app/:appId`<br>(`?app_id=<numeric>`) | `WHATSAPP_APP_SECRET`<br>(`WHATSAPP_APP_SECRET_<appId>`) | `x-hub-signature-256`<br>HMAC-SHA256 over exact raw bytes | **NONE** by default (set `WHATSAPP_USE_META_APP_SECRET=1` only for explicit single-app deployments) |
| `/api/webhooks/tiktok` | — | `TIKTOK_BUSINESS_APP_SECRET` | `tiktok-signature` | **NONE** |
| `/api/webhooks/paystack` | — | `PAYSTACK_SECRET_KEY` | `x-paystack-signature` (HMAC-SHA512) | **NONE** |

### Pre-Parse Guards (Executed Before `JSON.parse`)
1. Global kill switch check (`503` if paused by platform operations).
2. `Content-Type` allowlist (`application/json` or `*+json`; returns `415` otherwise).
3. Bounded raw-byte reader (`WEBHOOK_MAX_BODY_BYTES`, default `262144` / 256 KiB, clamped 4 KiB–2 MiB; checks `Content-Length` and enforces incremental chunk totals, returning `413`).
4. Strict `x-hub-signature-256` format check (`/^sha256=[0-9a-fA-F]{64}$/`, no commas/whitespace; returns `401`).
5. Constant-time `crypto.timingSafeEqual` HMAC-SHA256 verification directly over raw `Buffer` bytes (`401` on mismatch).

---

## 2. Authoritative Tenant & Asset Binding

Only after cryptographic signature verification passes does Selliboo parse JSON and validate strict Zod schemas (`StrictMetaWebhookPayloadSchema`, `StrictInstagramDirectWebhookPayloadSchema`, `StrictWhatsAppWebhookPayloadSchema`).

- **Asset Resolution:** Resolves `entry.id` (Page / IG Account ID) or `metadata.phone_number_id` (+ optional `entry.id` WABA ID) through the authoritative tenant channel registry. Explicit `phone_number_id` lookups **never** fall back to fuzzy `display_phone_number` tail matching.
- **Provider Mode Binding:** `/api/webhooks/instagram` accepts **only** Direct Instagram Login accounts (`authProvider === "instagram_login"`). `/api/webhooks/meta` rejects Direct Instagram Login accounts for `object: "instagram"`.
- **Recipient Binding:** Non-echo messaging events whose `recipient.id` disagrees with `entry.id` (or `leadgen.page_id !== entry.id`) are rejected (`403` on tenant-scoped endpoints) or ignored on shared endpoints.
- **Tenant-Scoped Routes (`/:slug`):** Always compares the URL `slug` against the authoritative owner of `entry.id` / `phone_number_id`. Any mismatch returns **`403 webhook_tenant_mismatch`**, logs a redacted audit entry, raises a critical `tenant_mismatch_detected` alert, and persists **zero** business effects without disclosing which workspace owns the asset.
- **Unauthorized / Suspended Assets on Shared Routes:** Ignored cleanly (`200 { ok: true, ingested: 0, ignored: N }`) without mutating state or exposing tenant metadata.

---

## 3. Durable Queue, Idempotency, Retry & DLQ

- **Idempotency Key Format:** `<provider>:<appId>:<assetId>:<eventKind>:<id:remoteId | fp:sha256(canonicalPayload)>`. Stored in a mutex-serialized transactional index so duplicate retries and concurrent deliveries produce **exactly one** business effect.
- **Durability Before 2xx:** Verified events are written atomically (temp file + rename) with `AES-256-GCM` encrypted payloads (`META_TOKEN_ENCRYPTION_KEY`) **before** returning `200` (or `202` when `x-webhook-mode: async` / `WEBHOOK_ASYNC_INGEST=1`). If persistence fails, the endpoint returns **`500 webhook_persist_failed`** and rolls back in-memory state so the provider retries.
- **Per-Conversation Ordering:** Jobs sharing the same `conversationKey` (`<tenantUserId>:<channel>:<senderOrPost>`) execute strictly serially in monotonic `sequence` order.
- **Retry with Jitter:** Transient processor failures retry up to `maxAttempts` (default `5`) with exponential delay (`1s * 2^(attempt-1)`, capped at `5m`) and symmetric ±25% jitter.
- **Crash Recovery:** Active workers hold a `30s` lease (`leaseExpiresAt`). If a process crashes mid-job, `POST /api/admin/webhooks/queue/drain` calls `recoverStuckWebhookJobs()` to reclaim expired leases and reprocess safely without duplicating completed items.
- **Dead-Letter Queue (DLQ):** Exhausted jobs move to `status: "dead_letter"`, preserve their encrypted original verified payload for `WEBHOOK_DLQ_RETENTION_DAYS` (default `14` days), and raise a critical `dlq_non_empty` alert.

---

## 4. SLO Targets & Alert Codes

| Metric | Target | Alert Code | Severity |
|---|---|---|---|
| End-to-end processing latency (`p95`) | `≤ 2,000 ms` | `latency_slo_breach` | Warning |
| Oldest pending queue age | `≤ 60,000 ms` | `queue_age_slo_breach` | Warning |
| Dead-letter queue depth (`dlqDepth`) | `0` | `dlq_non_empty` | Critical |
| Missing webhook signing secret | `0` events | `missing_webhook_secret` | Critical |
| Cross-tenant slug/asset mismatch | `0` events | `tenant_mismatch_detected` | Critical |
| Signature verification rejects | `< 10` total | `signature_reject_spike` | Warning |

Inspect live SLO status via:
- `GET /api/admin/webhooks/metrics` (Super Admin / Moderator)
- `GET /api/admin/webhooks/queue?status=dead_letter` (Super Admin / Moderator; strictly redacted)

---

## 5. Incident Response Procedures

### A. `missing_webhook_secret` (Critical — HTTP 503)
1. Identify the affected endpoint (`meta`, `instagram`, `whatsapp`, `tiktok`, or `paystack`) from `GET /api/admin/webhooks/metrics`.
2. Add the corresponding App Secret in deployment secrets (e.g. `META_APP_SECRET`, `INSTAGRAM_APP_SECRET`, `WHATSAPP_APP_SECRET`, or `<PREFIX>_<APP_ID>` for app-scoped routes). Never copy a secret into `.env.example` or source control.
3. Restart the service and re-test using Meta App Dashboard **Webhooks → Test**.

### B. `signature_reject_spike` (Warning — HTTP 401)
1. Check `verificationRejectsByReason` (`missing_signature`, `malformed_signature`, `invalid_signature`).
2. Confirm no recent App Secret rotation happened in Meta App Dashboard without updating server secrets.
3. Confirm no reverse proxy is re-encoding, decompressing, or modifying raw request bytes before Selliboo receives them.
4. Confirm Direct Instagram webhooks point to `/api/webhooks/instagram` (not `/api/webhooks/meta`) and WhatsApp points to `/api/webhooks/whatsapp`.

### C. `tenant_mismatch_detected` (Critical — HTTP 403)
1. Review redacted `tenant_mismatch` records in `GET /api/admin/webhooks?status=failed`.
2. Confirm the merchant did not configure another business's slug URL (`/:slug`) in their custom Meta App Dashboard.
3. Verify zero unauthorized inquiries/leads were persisted (the guard fails before enqueueing).
4. If malicious probing is suspected, rotate the affected tenant's channel secret and prefer shared provider callbacks (`/api/webhooks/meta`, `/api/webhooks/instagram`, `/api/webhooks/whatsapp`).

### D. `dlq_non_empty` / Crash Recovery (Critical)
1. List dead-letter jobs via `GET /api/admin/webhooks/queue?status=dead_letter` and inspect the redacted `lastError`.
2. Fix the underlying dependency outage (e.g., Supabase connectivity or transient downstream error).
3. Run `POST /api/admin/webhooks/queue/drain` (Super Admin only) to reclaim any expired worker leases and drain due retries.
4. Replay verified DLQ jobs one by one via `POST /api/admin/webhooks/queue/:jobId/replay` (Super Admin only; audited in `admin_audit_logs`).
   - **Unauthenticated records** (`signatureVerified: false`) are permanently blocked from replay (`HTTP 403`).
   - **Already-completed jobs** return `HTTP 409` unless `{ "force": true }` is explicitly supplied.
   - **Purged jobs** past retention return `HTTP 410`.

---

## 6. Raw Payload Retention & Deletion Policy

- **Verified Encrypted Payloads:** Retained encrypted at rest (`AES-256-GCM`) for `WEBHOOK_RAW_RETENTION_DAYS` (default **7 days**; DLQ items default **14 days** via `WEBHOOK_DLQ_RETENTION_DAYS`).
- **Idempotency Keys:** Retained for `WEBHOOK_IDEMPOTENCY_RETENTION_DAYS` (default **30 days**).
- **Scheduled Purge:** Invoke `POST /api/admin/webhooks/retention/purge` (Super Admin only) to scrub expired `encryptedPayload` blobs while keeping redacted audit metadata (`rawPurgedAt` recorded).
- **Merchant Account Deletion:** Calling `deleteTenantWebhookQueueData(userId)` removes all queued jobs, encrypted payloads, and idempotency keys belonging to that tenant.
