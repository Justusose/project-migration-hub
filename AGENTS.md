<!-- LOVABLE:BEGIN -->
> [!IMPORTANT]
> This project is connected to [Lovable](https://lovable.dev). Avoid rewriting
> published git history — force pushing, or rebasing/amending/squashing commits
> that are already pushed — as it rewrites history on Lovable's side and the
> user will likely lose their project history.
>
> Commits you push to the connected branch sync back to Lovable and show up in
> the editor, so keep the branch in a working state.

## What Lovable manages

Rules outside this block are the project's own. Change the pieces below in
Lovable, not by hand. With the [Lovable MCP](https://mcp.lovable.dev)
connected, `send_message` asks Lovable to do it; otherwise ask the user to
use the editor.

- **Database.** Do not add or edit `supabase/migrations/` or `drizzle/`.
  Ask Lovable to change the schema.
- **Generated files.** Do not edit a file whose header says it is automatically
  generated.
- **AI gateway.** Keep model calls on Lovable's gateway, and keep
  `LOVABLE_API_KEY` out of browser code.
- **Connectors.** Lovable provides native connectors. `list_connectors` shows
  which are enabled; `add_connector` only returns the dashboard link. When a
  connector is enabled, calls go through the connector gateway and need
  `LOVABLE_API_KEY`. When Lovable does not provide one, users can bring their
  own key and store it in Secrets.
- **Secrets.** Lovable manages them. Do not put secret values in the repo.
<!-- LOVABLE:END -->

- Signed-in business pages live under `src/routes/_authenticated/` (client-only gate redirecting to `/signin`); public marketing/auth pages stay top-level. Why: session lives in browser storage.
- Business data (profiles, customers, orders) is read/written from the browser Supabase client with per-owner RLS (`user_id = auth.uid()`); profiles auto-created by an auth trigger. Why: simple CRUD needs no server functions.
- TikTok channel lives beside Meta in `src/server/api.server.ts` (`/api/oauth/tiktok/*`, `/api/webhooks/tiktok`) and reads `TIKTOK_CLIENT_KEY`/`TIKTOK_CLIENT_SECRET` (optional `TIKTOK_SCOPES`). Why: one tenant channel store and inbox ingest path for every social platform.
- Stock-backed checkout uses PostgreSQL reservations and lifecycle triggers, never file-backed stock deductions; expiry excludes stale holds immediately and hourly cleanup records history. Why: concurrent workers must not sell the same inventory.
- OAuth start/callback state (Meta, Instagram, TikTok) is single-use via `public.oauth_sessions` and the atomic `selliboo_consume_oauth_session` RPC, failing closed if the store is down; never process-local maps. Why: serverless instances must share replay state.
- PostgreSQL is the only operational store: `isStrictPostgresRequired()` is always true outside Vitest, the `storefronts.json`/`meta-platform-control.json`/`enterprise-control.json` blobs are never read or written at runtime (only the admin migration/verify tool reads them), and whole-store snapshot code goes through `storefront-pg-snapshot.server.ts`. Why: serverless instances must share one consistent store; file fallbacks silently diverged.
- Every Paystack payment entry point (authenticated verify, public `/api/payments/verify`, `charge.success`/`charge.failed` webhooks) goes through `verifyPaystackReferenceAgainstIntent`/`loadPaystackIntentForReference` in `api.server.ts`: stored intent required, live Paystack re-read, full intent validation, never order recovery from provider metadata. Why: identical financial integrity on every path.
- Paystack refunds go through the `payment_refunds` ledger (`src/server/refund-ledger.server.ts`, SQL in `refund-ledger-schema.server.ts`): reserve via `selliboo_reserve_refund` before calling Paystack, record the reply with `selliboo_record_refund_submission`, and apply every webhook/reconciliation read via `selliboo_apply_refund_provider_event`; a lost reply stays `unknown` (balance held) until `reconcileOpenRefunds` matches Paystack's refund list. Why: concurrent, retried, lost and early-webhook refunds must settle exactly once.
- Scheduled work uses PostgreSQL jobs with revision-fenced atomic claims executed by the self-hosted `GET|POST /api/internal/scheduler/run` runner (`CRON_SECRET` Bearer auth via `timingSafeEqual`, 40s time budget, Healthchecks.io dead-man's switch via `HEALTHCHECK_PING_URL`); unknown provider outcomes never auto-resubmit. Why: browser closure, duplicate timer fires, edits and lost provider replies must not cause repeated publishing or messaging.
- Scheduled customer execution reads tenant-scoped data, rechecks explicit consent, opt-out, quiet hours, frequency caps, channel identity and messaging windows; parameter-free WhatsApp templates are revalidated live. Why: approval at scheduling time does not establish eligibility at delivery time.
- Admin privilege comes only from active `public.platform_staff` rows read fresh per request (no emails in code/env), requires an aal2 (MFA) session, maps routes to permissions in `src/lib/admin-permissions.ts`, and fails closed (503) when the directory can't be read; emergency access is the owner-only, time-limited `private.grant_emergency_super_admin` SQL. Why: revocation must be immediate and every privileged action attributable.
- Database structure lives only in `supabase/migrations/` plus the generated one-time `supabase/bootstrap/00_enterprise_baseline.sql`; after any schema change run `bun scripts/generate-db-artifacts.ts` (manifest + docs) and bump `private.schema_versions`. Why: a clean environment must reproduce production exactly and drift must be detectable.
- Shared invoice/receipt links are issued only via `src/server/document-links.server.ts` (v2 tokens: per-type, expiring, key-id rotated via `DOCUMENT_SIGNING_KEY_<ID>`, revocable via `document_link_revocations`); never sign document tokens elsewhere or fall back to other secrets. Why: forwarded links must expire, be cancellable and survive key rotation.
- Request limits go through `src/server/rate-limit.server.ts` (atomic `selliboo_rate_limit_hit` counters in PostgreSQL) with policies in `src/lib/rate-limit-policy.ts`; the central gate runs first in `handleApiRequestInner`, signed webhooks/scheduler are exempt, and Meta/TikTok calls count against shared provider budgets via the patched fetch. Never add process-local rate-limit maps. Why: limits must hold across every serverless instance.

- Super Admin manages merchant accounts and their customers/products/orders/follow-ups through `/api/admin/merchants` (POST) and `/api/admin/merchants/:id/records/:resource[/:id]` in `src/server/admin-records.server.ts`, fields defined in `src/lib/admin-records.ts`. Why: one allow-listed, validated, audited path for admin edits to tenant data.
- Per-merchant daily/weekly/monthly caps live in `public.merchant_rate_limits`, managed at `/api/admin/merchants/:id/rate-limits`, enforced in `enforceRateLimits` via `merchantLimitsForUser` (30 s cache) on the shared counters. Why: Super Admin can tune one workspace without code, consistently across instances.
- Health: `/api/health/live` and `/api/health/ready` are public status-words only; details live behind `/api/admin/health*` (including `/api/admin/health/logs` and `/api/admin/health/ping-healthcheck`). Checks/thresholds in `src/lib/health.ts`, monitor `runMonitor` (triggered at most every 5 min from `/api/internal/scheduler/run` via `scheduler_heartbeat['monitor']`) writes `ops_alerts` and emails staff via `ops-email.server.ts`. Why: detect dependency failures without leaking infrastructure details.
- New API endpoints go in a domain folder `src/server/domains/<name>/` (`handlers.ts` + a guarded entry in `routes.ts`, zod schemas in `schemas.ts`), never inline in `api.server.ts`; keep `src/test/fixtures/api-contract.json` unchanged unless the contract change is intended. Why: domains change independently and the contract test catches regressions.
- Pure business rules for a domain go in `src/server/domains/<name>/service.ts` (no I/O) with unit tests in `src/test/domains/`; handlers.ts only loads, saves and responds. Why: rules stay testable without the network.
- `src/test/setup.ts` removes `SUPABASE_SERVICE_ROLE_KEY` so tests never reach the live database; a test that models PostgreSQL sets its own. Why: the sandbox shell carries the real key and tests hung on live reads.
- Cross-domain helpers (responses, sign-in verification, Paystack intent checks) live in `src/server/shared/`; domains import them from there, never from `api.server.ts`. Why: avoids import cycles through the gateway.
