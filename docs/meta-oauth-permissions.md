# Meta OAuth Permissions & Capability Registry (`v21.0`)

Selliboo uses a versioned, allowlisted capability-to-permission registry (`src/lib/meta-permissions.ts`, Graph API `v21.0`) rather than blanket scope overrides. Each merchant workflow only requests the permissions required for that channel and use case, inspects live `/me/permissions`, `/debug_token`, and Facebook Page `tasks` after exchange, and enforces capabilities server-side.

## 1. Capability Groups & Required Scopes

### Facebook Page (`facebook`)

| Capability ID       | Description                                                             | Required Scopes                            | Required Page Asset Tasks                                         |
| ------------------- | ----------------------------------------------------------------------- | ------------------------------------------ | ----------------------------------------------------------------- |
| `fb_connect`        | Discover managed Pages, read Page feed & profile metadata               | `pages_show_list`, `pages_read_engagement` | `MANAGE`, `CREATE_CONTENT`, `MODERATE`, `MESSAGING`, or `ANALYZE` |
| `fb_messaging`      | Send Messenger DM replies, private replies, and subscribe Page webhooks | `pages_messaging`, `pages_manage_metadata` | `MANAGE`, `MESSAGING`, or `MODERATE`                              |
| `fb_publishing`     | Create, edit, and delete posts/photos/videos on your connected Page     | `pages_manage_posts`                       | `MANAGE` or `CREATE_CONTENT`                                      |
| `fb_comments_read`  | Read buyer comments & commenter info into Social Leads (`#10` fix)      | `pages_read_user_content`                  | `MANAGE`, `MODERATE`, or `CREATE_CONTENT`                         |
| `fb_comments_reply` | Post public replies and moderate comments on Page posts                 | `pages_manage_engagement`                  | `MANAGE` or `MODERATE`                                            |

**Important — Owned Page Comments vs. `Page Public Content Access`:**

- Reading buyer comments on a merchant's own connected Facebook Page uses **`pages_read_user_content`** (plus `pages_read_engagement` and `pages_show_list`).
- **"Page Public Content Access"** is a Meta App Review _Dashboard Feature_ for researching non-owned public Pages. It is **not** a valid OAuth `scope=` parameter and is automatically rejected by `parseValidatedMetaScopes` if placed in env configuration.

### Instagram Business via Facebook Login / Unified Login (`instagram`)

| Capability ID      | Description                                                | Required Scopes                                                                                     | Notes                                                                   |
| ------------------ | ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `ig_fb_connect`    | Discover IG Professional account linked to Page or SUAT    | `instagram_basic`, `pages_show_list`, `pages_read_engagement` (+ recommended `business_management`) | Meta Graph (`graph.facebook.com/v21.0`)                                 |
| `ig_fb_messaging`  | Send/receive Instagram DMs and private comment DMs         | `instagram_manage_messages`                                                                         | Requires Connected Tools message access enabled in IG app               |
| `ig_fb_comments`   | Sync IG comments and post public replies in Social Leads   | `instagram_manage_comments`                                                                         | Used by `GET /api/social-leads` & `POST /api/social-leads/reply-public` |
| `ig_fb_publishing` | Publish IG photos, carousels, and Reels from Social Studio | `instagram_content_publish`                                                                         | Requires Instagram Business/Creator account                             |

### Direct Instagram Login (`instagram_login`)

Uses standalone Instagram Login (`api.instagram.com` / `graph.instagram.com/v21.0`). **Never mix `instagram_business_*` scopes with Facebook Login (`pages_*`) configurations.**

| Capability ID          | Required Scope                       |
| ---------------------- | ------------------------------------ |
| `ig_direct_connect`    | `instagram_business_basic`           |
| `ig_direct_messaging`  | `instagram_business_manage_messages` |
| `ig_direct_comments`   | `instagram_business_manage_comments` |
| `ig_direct_publishing` | `instagram_business_content_publish` |

### WhatsApp Business Cloud API (`whatsapp`)

| Capability ID  | Required Scopes                                       | Notes                                                          |
| -------------- | ----------------------------------------------------- | -------------------------------------------------------------- |
| `wa_connect`   | `whatsapp_business_management`, `business_management` | Discover WABA, phone numbers, and message templates            |
| `wa_messaging` | `whatsapp_business_messaging`                         | Send Cloud API order updates, payment links, and Inbox replies |

---

## 2. Validated Environment Variables

All scope env variables are strictly optional—when unset, Selliboo emits the exact canonical allowlisted scopes for the requested channel/capabilities. When set, every token is trimmed, deduplicated, checked against the config's allowlist, checked against named Dashboard Features, and checked against cross-provider mixing (`MetaScopeValidationError`, HTTP `400` on `/api/oauth/*/start`).

- `META_FACEBOOK_SCOPES=` / `META_PAGE_SCOPES=` — Optional override restricted to Facebook Page allowlist (`pages_show_list`, `pages_read_engagement`, `pages_messaging`, `pages_manage_metadata`, `pages_manage_posts`, `pages_read_user_content`, `pages_manage_engagement`).
- `META_INSTAGRAM_SCOPES=` — Optional override for Facebook Login Instagram workflow (`instagram_basic`, `instagram_manage_messages`, `instagram_manage_comments`, `instagram_content_publish`, `pages_show_list`, `pages_read_engagement`, `business_management`).
- `META_WHATSAPP_SCOPES=` — Optional override for WhatsApp Cloud API (`whatsapp_business_management`, `whatsapp_business_messaging`, `business_management`).
- `META_ALL_SCOPES=` / `META_SCOPES=` — Optional override for unified `"all"` Meta connect (excludes Direct Instagram Login `instagram_business_*` scopes and Dashboard Feature names).
- `INSTAGRAM_SCOPES=` — Optional override strictly for standalone Direct Instagram Login (`instagram_business_basic`, `instagram_business_manage_messages`, `instagram_business_manage_comments`, `instagram_business_content_publish`).

---

## 3. Token Introspection, Capability Snapshots & Partial Grants

- After OAuth exchange (and on `POST /api/channels/health`), `src/server/meta-permissions.server.ts` inspects:
  1. `GET /debug_token` (token validity, expiration, and app-level `scopes`),
  2. `GET /me/permissions` (per-user `granted` vs `declined` scopes),
  3. `GET /{pageId}?fields=id,tasks` for Facebook Pages (checks `MANAGE`, `CREATE_CONTENT`, `MODERATE`, `MESSAGING`, `ANALYZE`),
  4. `GET /me?fields=user_id,username` for Direct Instagram Login.
- Results are stored per tenant channel in `capabilitiesSnapshot` (secrets such as `accessToken` and `appSecret` are never included in snapshots or API responses).
- Runtime Meta Graph API errors (`#10`, `#200`, `#190`) immediately update the persisted `capabilitiesSnapshot` so stale grants or revocations do not falsely report healthy status.
- **Selective Blocking:** Server routes (`POST /api/social-content`, `GET /api/social-leads`, `POST /api/social-leads/reply-dm`, `POST /api/social-leads/reply-public`, `POST /api/channels/reply`, `POST /api/whatsapp/send`, `POST /api/settings/templates/sync`) gate only the affected capability and return structured JSON (`code`, `missingPermissions`, `declinedPermissions`, `missingTasks`, `reconnectUrl`, `remedialAction`) so unaffected channels keep working.
- Merchants can inspect grants and trigger incremental consent (`auth_type=rerequest`) from **Settings → Channels → Permissions**.

---

## 4. Deployment Migration Guide

1. Remove any non-OAuth Dashboard Feature strings (such as `Page Public Content Access`) or invalid/test tokens from `META_SCOPES` in deployment secrets.
2. Prefer leaving `META_SCOPES` unset or splitting overrides per channel (`META_FACEBOOK_SCOPES`, `META_INSTAGRAM_SCOPES`, `META_WHATSAPP_SCOPES`).
3. Ensure your Meta App Dashboard has `pages_read_user_content`, `pages_manage_engagement`, `pages_manage_posts`, `pages_manage_metadata`, `pages_messaging`, `pages_read_engagement`, and `pages_show_list` approved/added to the active Facebook Login configuration.
4. Existing merchants will see unverified/missing capability prompts where newly added scopes (e.g. `pages_read_user_content`) haven't been consented yet and can reauthorize directly via **Settings → Channels → Permissions → Reconnect with consent**.

---

## Meta Login for Business (`config_id`) & WhatsApp Embedded Signup (P03)

Selliboo resolves Facebook Login for Business configurations through a typed registry (`src/lib/meta-login-config.ts`, `resolveMetaLoginConfig()` and `resolveMetaLoginConfigId()`) keyed by use case and `META_APP_ID`. Every configured ID is validated as a strict numeric dashboard ID (5–32 digits); malformed values are rejected with HTTP `400`.

### Environment Configuration Variables (No Secret Values)

| Use Case (`channel=`) | Primary Env Var | Fallback Env Var | Token Type | Flow Intent |
|---|---|---|---|---|
| `all` / `full_29` | `META_CONFIG_ID` | — | `system_user_token` | Unified Business Login (Pages, Instagram, WhatsApp) |
| `facebook` | `META_FACEBOOK_CONFIG_ID` | `META_CONFIG_ID` | `system_user_token` | Facebook Page & linked Instagram onboarding |
| `instagram` | `META_INSTAGRAM_CONFIG_ID` | `META_CONFIG_ID` | `system_user_token` | Instagram discovery (Page-linked & SUAT `me/assigned_instagram_accounts`) |
| `whatsapp` / `whatsapp_embedded` | `META_WHATSAPP_CONFIG_ID` | `META_CONFIG_ID` | `system_user_token` | Official WhatsApp Embedded Signup & Coexistence |
| `ads` | `META_ADS_CONFIG_ID` | `META_CONFIG_ID` | `user_token` | Meta Ads Manager & ad account authorization |
| `leads` | `META_LEADS_CONFIG_ID` | `META_CONFIG_ID` | `system_user_token` | Lead Ads forms & comment triggers |
| `identity` | *(scope-only)* | — | `user_token` | Workspace identity linking (`public_profile,email`) |

Optional app-scoped overrides (`<VAR_NAME>_<META_APP_ID>`) are supported when managing staging and production Meta apps. Set `META_WHATSAPP_COEXISTENCE_DISABLED=1` to block coexistence mode where ineligible.

### Authorization & Discovery Controls

1. **PKCE (`S256`) & Single-Use State Nonce**: Every `/api/oauth/meta/start` request issues an HMAC-signed `state` with a 15-minute expiry and a one-time random `nonce`. `code_verifier` stays strictly server-side and is submitted during server-side code exchange. Replaying a used or cancelled `state` returns HTTP `400`.
2. **Allowlisted Origin & Redirect URIs**: Register these exact callback URLs in the Meta App Dashboard (**Facebook Login for Business → Settings → Valid OAuth Redirect URIs**):
   - Canonical production: `https://selliboo.com.ng/api/oauth/meta/callback`
   - Direct Instagram Login: `https://selliboo.com.ng/api/oauth/instagram/callback`
   - Local development: `http://localhost:3000/api/oauth/meta/callback`
3. **Paginated Asset Discovery & Explicit Picker**: On callback, Selliboo paginates `me/accounts`, `me/assigned_instagram_accounts`, `me/businesses` (owned & client WABAs + phone numbers), and `me/adaccounts` (only following `https://graph.facebook.com/...` cursors with Bearer headers). When multiple candidate assets exist (or `?select=1` is passed), Selliboo saves a 15-minute server-side discovery session (`GET /api/meta/discovery/session`) with encrypted unconfirmed tokens and leaves prior connections untouched until confirmed (`POST /api/meta/assets/confirm`) or cancelled (`POST /api/meta/discovery/cancel`).
4. **Tamper & Cross-Tenant Protection**: Confirming any asset ID outside the merchant's discovery session fails with HTTP `400` (`meta_asset_tampered`). Confirming a Page, Instagram account, or WhatsApp phone already bound to another workspace fails with HTTP `409` (`meta_asset_conflict`) without mutating state.
5. **Official WhatsApp Embedded Signup**: `GET /api/meta/embedded-signup/config` exposes safe readiness metadata. `POST /api/meta/embedded-signup/complete` exchanges the one-time authorization `code` server-side (failing honestly if rejected), verifies the phone number via `GET /{phoneNumberId}`, subscribes the WABA via `POST /{wabaId}/subscribed_apps`, optionally registers Cloud API numbers via `POST /{phoneNumberId}/register` when a 6-digit PIN is supplied outside coexistence mode, and records honest health proof.

---

## Automatic Asset Webhook Subscriptions & Drift Lifecycle (P04)

Selliboo manages app-level callback verification, asset-level `/{asset-id}/subscribed_apps` subscriptions, readback drift detection, exponential backoff with failure budgets, operational alerting, and multi-tenant-safe disconnects via `src/lib/meta-webhook-subscriptions.ts` and `src/server/meta-webhook-lifecycle.server.ts`.

### Per-Environment Webhook Callback URLs

Register the matching HTTPS callback URLs in Meta App Dashboard (**Webhooks** / **Instagram API with Instagram Login** / **WhatsApp → Configuration**):

| Provider / Product | Shared Callback Path | Tenant-Scoped Path Template |
|---|---|---|
| Facebook Pages & Instagram (via Facebook Login) | `/api/webhooks/meta` | `/api/webhooks/meta/:slug` |
| Instagram (Direct Instagram Login) | `/api/webhooks/instagram` | `/api/webhooks/instagram/:slug` |
| WhatsApp Cloud API (WABA) | `/api/webhooks/whatsapp` | `/api/webhooks/whatsapp/:slug` |

- **Development (`ais-dev`)**:
  - `https://ais-dev-rsif3czpo346be5sfqeof5-141298826316.europe-west2.run.app/api/webhooks/meta`
  - `https://ais-dev-rsif3czpo346be5sfqeof5-141298826316.europe-west2.run.app/api/webhooks/instagram`
  - `https://ais-dev-rsif3czpo346be5sfqeof5-141298826316.europe-west2.run.app/api/webhooks/whatsapp`
- **Shared Preview (`ais-pre`)**:
  - `https://ais-pre-rsif3czpo346be5sfqeof5-141298826316.europe-west2.run.app/api/webhooks/meta`
  - `https://ais-pre-rsif3czpo346be5sfqeof5-141298826316.europe-west2.run.app/api/webhooks/instagram`
  - `https://ais-pre-rsif3czpo346be5sfqeof5-141298826316.europe-west2.run.app/api/webhooks/whatsapp`
- **Canonical Production**:
  - `https://selliboo.com.ng/api/webhooks/meta`
  - `https://selliboo.com.ng/api/webhooks/instagram`
  - `https://selliboo.com.ng/api/webhooks/whatsapp`

### Webhook Verification & Signing Environment Variables (Names Only — Zero Secret Values)

| Env Var | Purpose | Used By |
|---|---|---|
| `META_VERIFY_TOKEN` | Challenge verification (`hub.verify_token`) | `/api/webhooks/meta` (fallback for `/api/webhooks/instagram`) |
| `META_APP_SECRET` | HMAC-SHA256 `x-hub-signature-256` validation | `/api/webhooks/meta` (fallback for `/api/webhooks/whatsapp` & `/api/webhooks/instagram`) |
| `INSTAGRAM_VERIFY_TOKEN` | Challenge verification for Direct Instagram app | `/api/webhooks/instagram` |
| `INSTAGRAM_APP_SECRET` | HMAC-SHA256 validation for Direct Instagram app | `/api/webhooks/instagram` & `/api/webhooks/meta` |
| `WHATSAPP_VERIFY_TOKEN` | Challenge verification for WhatsApp Cloud API | `/api/webhooks/whatsapp` (fallback for `/api/webhooks/meta`) |
| `WHATSAPP_APP_SECRET` | HMAC-SHA256 validation for WhatsApp Cloud API | `/api/webhooks/whatsapp` |
| `META_FEATURE_PAGE_MENTIONS_APPROVED` | Set to `true`/`1` only after Page Mentions feature approval | Unlocks optional `mention` field on Facebook Pages |

Webhook GET challenge requests return `503` when no verify token is configured, `403` on wrong `hub.mode` or mismatched token (constant-time comparison), `400` on empty or oversized (`> 512` chars) challenges, and `200 text/plain` with `X-Content-Type-Options: nosniff` and `Cache-Control: no-store` on success.

### Provider Endpoints & Allowlisted Fields (`v21.0`)

| Provider Key | Host & Target | Transport | Default Core Fields | Optional Feature-Gated Fields |
|---|---|---|---|---|
| `facebook_page` | `https://graph.facebook.com/v21.0/{pageId}/subscribed_apps` | JSON body (`subscribed_fields`) | `messages`, `messaging_postbacks`, `feed` | `leadgen` (requires `leads_retrieval`), `mention` (requires `META_FEATURE_PAGE_MENTIONS_APPROVED` + `pages_manage_engagement`) |
| `instagram_via_meta` | `https://graph.facebook.com/v21.0/{igAccountId}/subscribed_apps` | Query param (`?subscribed_fields=`) | `messages`, `comments` | `messaging_postbacks`, `mentions`, `story_insights`, `live_comments`, `message_reactions` |
| `instagram_direct` | `https://graph.instagram.com/v21.0/{igAccountId}/subscribed_apps` | Query param (`?subscribed_fields=`) | `messages`, `comments` | `messaging_postbacks`, `mentions`, `message_reactions`, `live_comments` |
| `whatsapp_waba` | `https://graph.facebook.com/v21.0/{wabaId}/subscribed_apps` | WABA app attachment (dashboard fields) | `messages`, `message_template_status_update`, `phone_number_quality_update` | `smb_message_echoes`, `smb_app_state_sync`, `history` (Coexistence mode only) |

Any unsupported or unapproved event field is rejected before hitting Meta and recorded in `rejectedFields`.

### Lifecycle States, Drift Reconciliation & Readiness

- **Subscription States**: `pending`, `subscribed`, `degraded`, `failed`, `unsubscribed`.
- **Idempotency & Concurrency**: Concurrent subscribe attempts for the same tenant/asset/mode collapse into a single in-flight request. Non-forced repeat connects run a `GET /{targetId}/subscribed_apps` readback first and skip `POST` (`idempotentSkip: true`) when Selliboo's `appId` already has all desired fields.
- **Separate Readback vs. Live Event Timestamps**: Subscribing records `lastVerifiedAt` only — it never fabricates `lastEventAt`. Real signed inbound events call `recordInboundWebhookAssetEvent` to update `lastEventAt`, `lastEventType`, `lastEventField`, and `eventCount` while preserving `desiredFields` / `actualFields`.
- **Readiness Evaluation (`GET /api/meta/webhooks/health`)**: Evaluates 5 checks (`callbackConfigured`, `assetSubscribed`, `requiredFieldsMatched`, `tokenPermissionValid`, `eventFlowObserved`) into `ready`, `awaiting_events`, `degraded`, `failed`, or `pending`.
- **Backoff, Failure Budget & Alerts**: Transient errors (`408`, `429`, `5xx`, Graph codes `1, 2, 4, 17, 32, 341, 613`) back off exponentially from `30s` up to `30m` with a default budget of `5` consecutive failures (`DEFAULT_TRANSIENT_FAILURE_BUDGET`). Permanent permission/token errors (`401`/`403`, codes `10, 190, 200, 294`), drift, and retry-budget exhaustion emit operational alerts visible in **Settings → Channels → Webhook Health** and auto-resolve once repaired. All diagnostic text is redacted before persistence.
- **API Routes**:
  - `GET /api/meta/webhooks/health` — Returns callback readiness metadata (no secrets), enriched subscription records with 5-point readiness, and active alerts.
  - `POST /api/meta/webhooks/reconcile` — Supports `{ assetIds?, force?, readbackOnly? }` for periodic drift checks or re-subscription.
  - `POST /api/meta/assets/subscribe` / `POST /api/meta/assets/repair` — Subscribes or force-repairs connected assets.
  - `POST /api/meta/assets/disconnect` — Safely disconnects a single asset (also invoked by `DELETE /api/channels/:channelId`).

### Multi-Tenant & Third-Party App Safe Disconnect

Before issuing `DELETE /{targetId}/subscribed_apps`, `safeUnsubscribeMetaAssetOnDisconnect` checks cross-tenant dependencies across both `storefront-store` and `meta-platform` (including shared WABAs via `findOtherTenantUsingWhatsAppWaba`). If another authorized workspace still depends on the Page, Instagram account, or WABA, Selliboo disconnects only the requesting tenant locally (`preservedForOtherTenant: true`) and leaves the remote app subscription intact. When no other workspace depends on the asset, `DELETE /{targetId}/subscribed_apps` uses Selliboo's Bearer token, removing only Selliboo's app subscription while preserving unrelated third-party apps.
