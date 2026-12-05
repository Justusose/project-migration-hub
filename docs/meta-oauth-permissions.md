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
