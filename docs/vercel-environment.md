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

## TikTok direct messages

TikTok Business Messaging (`DIRECT_MESSAGE` webhooks and inbox replies) is opt-in so apps without Business Messaging API approval do not break standard TikTok OAuth login.

| Variable | Required | Description |
| --- | --- | --- |
| `TIKTOK_MESSAGING_ENABLED` | Optional | Set to `true` (or `1`, `yes`, `on`) to union `message.list.read,message.list.send,message.list.manage` into TikTok OAuth scopes and automatically register the `DIRECT_MESSAGE` webhook after connecting a Business Account. |
| `TIKTOK_BUSINESS_APP_ID` | Yes | TikTok for Business app ID. |
| `TIKTOK_BUSINESS_APP_SECRET` | Yes | TikTok for Business app secret (also used to verify `Tiktok-Signature` HMAC-SHA256 webhooks). |
| `APP_URL` | Optional | Base origin used for the webhook callback URL (defaults to `https://www.selliboo.com.ng`, registering `/api/webhooks/tiktok`). |

### Rollout checklist

1. **TikTok app approval:** Confirm your app has **Business Messaging API** access and the `message.list.read`, `message.list.send`, and `message.list.manage` scopes approved in the TikTok for Business developer portal.
2. **Enable in Vercel:** Set `TIKTOK_MESSAGING_ENABLED=true` (keep `TIKTOK_BUSINESS_APP_ID` and `TIKTOK_BUSINESS_APP_SECRET` configured) and redeploy.
3. **Register webhook:** Either reconnect a TikTok Business Account in **Settings → Channels** (registers automatically) or run the one-time script with credentials exported in your shell:
   - `node scripts/tiktok-webhook.mjs status`
   - `node scripts/tiktok-webhook.mjs register https://www.selliboo.com.ng/api/webhooks/tiktok`
4. **Reconnect in Account Holder mode:** Reconnect existing TikTok Business Accounts so their OAuth token includes the `message.list.*` scopes. Advertiser-mode connections cannot send or receive Business DMs.
5. **Regional restrictions:** TikTok does not provide Business Messaging API DMs for US accounts and redacts sender/conversation/body fields on `im_receive_msg_eu` events for EEA, Swiss, and UK users (those redacted events are skipped cleanly as `im_receive_msg_eu_eu_redacted`).

