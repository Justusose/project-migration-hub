# Operations monitoring

| Endpoint | Access | Purpose |
| --- | --- | --- |
| `/api/health/live` (also `/api/health`) | public | App process answers; no dependencies touched |
| `/api/health/ready` | public | `ready`/`degraded`/`down` + one status word per area; 503 when the database is down; no details |
| `/api/admin/health` | staff (`platform.read`, MFA) | Detailed checks + alerts |
| `/api/admin/health/workers` | staff | Queue by status, retries, dead letters, worker heartbeats, open refunds, provider stats (24 h) |
| `POST /api/admin/health/run` | `platform.manage` | Run the monitor now |
| `POST /api/admin/health/alerts/:id` | `platform.manage` | `{status: acknowledged|resolved}` |

Thresholds live in `src/lib/health.ts` (`THRESHOLDS`): DB slow > 500 ms; webhook waiting > 10 min; worker heartbeat > 2 h or scheduled job overdue > 15 min; provider error rate ≥ 20 % degraded / ≥ 60 % down (min 5 calls/h); refunds `unknown` > 24 h; channel tokens expiring within 7 days.

Monitor: the self-hosted runner `GET|POST /api/internal/scheduler/run` (`CRON_SECRET` Bearer auth, triggered externally by `cron-job.org` and pinged to Healthchecks.io via `HEALTHCHECK_PING_URL`) invokes `runMonitor()` at most every 5 minutes via `scheduler_heartbeat['monitor']`. It opens one alert per failing check (unique index), refreshes it, auto-resolves on recovery, and emails active `super_admin` staff (plus `finance` for payments) at most once per hour per alert. If the database is down, it emails the last known staff list directly.

Email: delivered through `setOpsEmailSender` in `src/server/ops-email.server.ts`; until the sender domain is verified every send records `email_not_configured` and alerts remain in-app (System health page + red banner).

Logs: every API response carries `x-request-id`; request, provider-failure and ops events are JSON lines with tokens/emails/phones redacted.

First response: database down → check Supabase status; queue stalled → System → webhooks drain; worker stalled → confirm `cron-job.org` is reaching `GET|POST /api/internal/scheduler/run` with a valid `CRON_SECRET` Bearer token and check `HEALTHCHECK_PING_URL` in Healthchecks.io; Paystack/Meta/TikTok → check provider status pages, then reconnect expiring accounts.
