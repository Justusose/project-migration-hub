# Vercel Environment Variables

Required and optional environment variables for deploying `oja-mvp-app` (`https://www.selliboo.com.ng`) on Vercel. Never commit real secret values to git.

## Scheduler & Monitoring

| Variable | Required | Description |
| --- | --- | --- |
| `CRON_SECRET` | Yes | Shared Bearer secret for `GET\|POST /api/internal/scheduler/run` and `/api/internal/webhooks/drain`. Compared with `crypto.timingSafeEqual`. Endpoint returns `503` when unset. |
| `HEALTHCHECK_PING_URL` | Recommended | HTTPS ping URL from Healthchecks.io (e.g., `https://hc-ping.com/<uuid>`). Pinged at the end of every runner tick (with `/fail` suffix on fatal error). Never exposed to the browser. |

## Retired Variables (Remove After Rollout Verification)

Once the external timer in `cron-job.org` is active and a test scheduled post has published successfully, delete these unused variables from Vercel:

- `INNGEST_API_KEY`
- `INNGEST_SIGNING_KEY`
- `LOVABLE_API_KEY`

## Other Core Variables

See `.env.example` for the full list covering Supabase (`SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `VITE_SUPABASE_*`), Meta/Instagram/WhatsApp OAuth and webhooks, TikTok OAuth and webhooks, Paystack (`PAYSTACK_SECRET_KEY`), and document signing (`DOCUMENT_SIGNING_SECRET`, `SESSION_SECRET`).

## Function Timeout

`/api/internal/scheduler/run` exports `maxDuration = 60` and enforces an internal 40-second time budget so the runner exits cleanly and hands remaining due jobs to the next minute's tick.
