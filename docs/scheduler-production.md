# Selliboo production scheduling

Selliboo uses a self-hosted scheduler runner triggered by a free external timer instead of Inngest or any third-party job queue.

## Architecture

- **Endpoint**: `GET|POST /api/internal/scheduler/run`
- **Auth**: `Authorization: Bearer <CRON_SECRET>`, compared with `crypto.timingSafeEqual` on SHA-256 digests.
  - Returns `503` if `CRON_SECRET` is unset.
  - Returns `401` if the header is missing or wrong.
  - Never logs secrets or returns raw error stacks to unauthenticated callers.
- **Per-tick execution order** (40s time budget, `maxDuration = 60`):
  1. Select due jobs (`status = 'scheduled' AND run_at <= now()`), oldest first, batch limit `25`.
  2. Execute each job through atomic `selliboo_claim_scheduler_job(id, revision)` + `runSchedulerJob(id, revision)`. Overlapping timer calls can never double-publish.
  3. Drain the webhook queue (reuses `recoverStuckWebhookJobs` + `drainWebhookQueue`).
  4. Run `recoverScheduler` to mark any stuck `processing` job past its lease timeout as `unknown` for manual review (never auto-requeued, because the external post or message may already have been sent before the lease expired).
  5. Run the ops health monitor (`runMonitor`) at most once every **5 minutes**, gated by the `scheduler_heartbeat` row `id = 'monitor'` in PostgreSQL (never in memory).
  6. Write the `scheduler_heartbeat` row `id = 'runner'` with summary counts and a rolling 30-entry sanitized log history.
  7. Ping `HEALTHCHECK_PING_URL` (Healthchecks.io, optional) as a dead-man's switch so you are alerted if the external timer stops.
- **Error handling & no auto-resend**: If a job throws an error after starting, the runner leaves it alone so lease expiry moves it to `unknown` rather than risking a duplicate post or message. Operators inspect the platform first and retry manually if nothing went out. Only explicit pre-start retryable failures (where the job is still `scheduled` and never claimed) back off exponentially (**1 min → 5 min → 15 min**) up to **3 attempts** before transitioning to `failed`.
- **Health threshold**: Runner status is **Healthy** when the last `runner` heartbeat is under **3 minutes** old, **Degraded** when older.

## Step-by-step timer setup (cron-job.org)

1. Generate a strong secret (for example `openssl rand -hex 32`) and save it as `CRON_SECRET` in Vercel environment variables for Production.
2. Deploy the application so `https://www.selliboo.com.ng/api/internal/scheduler/run` is live.
3. Sign in to [cron-job.org](https://cron-job.org) (free tier) and click **Create Cronjob**:
   - **Title**: `Selliboo scheduler runner`
   - **URL**: `https://www.selliboo.com.ng/api/internal/scheduler/run`
   - **Schedule**: Every **1 minute** (`* * * * *`)
   - **Request method**: `POST`
   - **Request headers**: Add header `Authorization` with value `Bearer <CRON_SECRET>`
   - **Timeout**: `55` seconds
4. (Optional backup timer) Configure a second free provider pointing to the exact same URL and header. Atomic database claims guarantee a job never runs twice even when both timers fire simultaneously.
5. Keep the daily Vercel cron in `vercel.json` (`/api/internal/webhooks/drain`) as a fallback.

## Step-by-step Healthchecks.io setup (dead-man's switch)

1. Create a free account at [Healthchecks.io](https://healthchecks.io) and add a new check:
   - **Name**: `Selliboo scheduler runner`
   - **Period**: `1 minute`
   - **Grace Time**: `3 minutes`
   - **Integrations**: Connect email, Slack, or Telegram alerts.
2. Copy the check's ping URL (`https://hc-ping.com/<uuid>`) and set it as `HEALTHCHECK_PING_URL` in Vercel (Production). Do not commit it to git or expose it in client code.
3. Redeploy if needed, open **Admin → Health logs & alerts** (`/admin/health-logs`), and click **Send test ping**.
4. Confirm the ping succeeds (`HTTP 200`) and wait 2 minutes to verify automatic ticks show **Healthy**.

## Rollout & rollback

1. Deploy this change with `/api/internal/scheduler/run` live and no timer configured yet.
2. Verify `GET /api/internal/scheduler/run` without auth returns `401` (or `503` if `CRON_SECRET` is not set yet).
3. Set `CRON_SECRET` and `HEALTHCHECK_PING_URL` in Vercel, then enable the `cron-job.org` 1-minute job.
4. Confirm heartbeats appear in `/admin/scheduler` and `/admin/health-logs`.
5. Schedule a test post 2 minutes ahead on a test account and verify it publishes once within ~90 seconds.
6. Only after verification, remove leftover `INNGEST_API_KEY`, `INNGEST_SIGNING_KEY`, and `LOVABLE_API_KEY` env vars from Vercel.
7. **Rollback**: Promote the previous deployment in Vercel for instant rollback.

## Runbook: Posts not going out

1. **Check Runner Health** in `/admin/health-logs`:
   - If status is **Degraded** or **Not yet run**, verify `cron-job.org` is enabled, returning `200`, and sending the exact `Authorization: Bearer <CRON_SECRET>` header.
   - Check that `CRON_SECRET` is listed as **Set** on `/admin/health-logs`.
   - Test manually with the **Run runner tick** button on `/admin/health-logs`.
2. **Check Jobs Needing Attention** on `/admin/health-logs` (or `/admin/scheduler`):
   - `overdue` (`status = 'scheduled'`, `run_at <= now()`): the runner is not firing or the backlog hit the 40s budget. Inspect `remaining` in recent runner log entries.
   - `blocked`: merchant permissions, token validity, customer consent, quiet hours, or 24h messaging window failed preflight checks. Fix the issue and click **Retry**.
   - `unknown`: the provider response was lost or timed out after sending. Inspect the live Facebook/Instagram/WhatsApp account first before creating a new post to avoid duplicates.
   - `failed`: hit the maximum retry count (3 attempts). Read `last_error` in the table, resolve the underlying cause, then retry or reschedule.
3. **Check Healthchecks.io**:
   - Confirm recent ping entries are `OK (HTTP 200)`. If `Rejected`, verify `HEALTHCHECK_PING_URL` uses `https://` and a public host.
4. **Check System Health** (`/admin/health`):
   - Verify Database, Webhook queue, Meta, and TikTok are healthy.