# Operational readiness and monitoring

## Goal
Admins see a failing service (database, webhook queue, scheduler, Paystack, Meta, TikTok) before merchants complain, can tell which one is failing, and are notified automatically.

## 1. Health endpoints
- `/api/health/live`: answers "the app is running". It returns only `{ status: "ok" }` and makes no database call.
- `/api/health/ready`: a public readiness check. It returns `ready` / `degraded` / `down` plus one plain word per area (database, queue, scheduler, payments, social). It never shows hosts, keys, error text or counts. If the database is unreachable it returns 503.
- The existing `/api/health` keeps working and points to `live`.
- Protected admin diagnostics are at `/api/admin/health`. They need Super Admin with MFA and show detailed status, latency and last error per dependency.
- Protected worker diagnostics are at `/api/admin/health/workers`. They show webhook queue backlog, oldest waiting job, retries, dead letters, last scheduler heartbeat, last cleanup and last refund reconciliation.

## 2. What is checked
- **Database:** a timed round-trip query. Slow over 500 ms means degraded; failure means down.
- **Webhook queue:** backlog, age of the oldest job (stalled after 10 min), expired leases and failure rate.
- **Scheduler:** last heartbeat older than 2 hours means stalled; also jobs overdue by more than 15 minutes.
- **Payments:** Paystack error rate over the last hour, refunds stuck as `unknown` for more than 24 h, and failed reconciliation.
- **Meta / TikTok:** recent provider error rate, rate-limit budget use, and connected-account tokens expiring within 7 days or already expired.
- Each check has a time limit, so one slow service can't hang the report.

## 3. Logs, correlation and error tracking
- Every API request gets an `x-request-id`. An incoming one is reused; otherwise a new one is created. It is returned in the response header and included in every log line.
- Logs are structured JSON lines with time, level, request id, route, status, duration, merchant id and provider. Tokens, emails and phone numbers are redacted.
- Provider calls (Meta, TikTok, Paystack) are timed and recorded through the existing patched fetch into a `provider_call_stats` hourly rollup: calls, errors, last error code and latency. No request bodies are stored.

## 4. Alerts and notification
- A new `ops_alerts` table stores alerts with area, severity, title, detail, first and last seen, status (open/acknowledged/resolved), who acknowledged it, and notification state.
- A monitor runs every 5 minutes on the existing scheduler cron (Inngest). It runs the checks, opens an alert when an area turns degraded or down, and resolves the alert automatically when the area recovers. The same issue never opens two alerts.
- Notification is by email. It goes to the active `super_admin` staff (and `finance` staff for payment alerts) and is sent from your own domain through Lovable's built-in app emails, for example `alerts@notify.selliboo.com.ng`. This needs the email domain set up first (one-time DNS step).
- There are two email templates: "Service degraded/down", with the area, what failed, when it started and a link to System health, and "Service recovered".
- Each alert sends at most one email per hour to each admin. Every send is recorded on the alert. If email can't be sent, the alert still shows in the app.
- Admins also get a red banner in the admin area while any critical alert is open.

## 5. Super Admin "System health" page
- Status cards for each area, latency, queue and worker panels, provider error charts for the last 24 h, expiring credentials, and an alert list with Acknowledge / Resolve. Every alert action is logged in the audit log.

## 6. Acceptance tests
- Simulated database failure: `ready` returns 503 `down`, and an alert is opened and the admin notified.
- Simulated stalled worker (old heartbeat, old queued job): `ready` reports `degraded`, a scheduler alert opens, and it resolves itself once the heartbeat is fresh.
- Public responses contain no secrets, hostnames or error messages; checked with snapshot-free assertions on allowed keys only.
- The alert dedupe and one-per-hour notification limit hold.

## Technical details
- Email: set up the sender domain, scaffold the app email templates (`ops-alert`, `ops-recovered`), and send from `ops-alerts.server.ts` with idempotency key `ops-<alertId>-<hour>`.
- New files: `src/lib/health.ts` (status rules, thresholds, public redaction), `src/server/health.server.ts` (checks with timeouts), `src/server/ops-alerts.server.ts`, `src/server/request-log.server.ts`, the admin page `admin.health.tsx`.
- Migration: add `ops_alerts` and `provider_call_stats` (service_role only, RLS on), bump schema version 5, then regenerate the database artifacts.
- `/api/admin/health*` maps to `platform.read`; acknowledge and resolve map to `platform.manage`.
- Docs: `docs/operations-monitoring.md` covering thresholds, what each alert means and first response steps.
