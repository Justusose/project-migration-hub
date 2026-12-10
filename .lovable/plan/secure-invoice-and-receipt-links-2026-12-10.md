# Secure invoice and receipt links

## What changes for people
- Customers: a shared link opens only its invoice or receipt, for a limited time (default 30 days for invoices, 180 days for receipts). Expired, cancelled or tampered links show a clear "This link is no longer valid — ask the seller for a new one" page that reveals nothing about the order.
- Merchants: on each order and payment, a "Sharing" panel lists active links (type, created, expires, last opened), with Revoke, "Create new link" and "Resend to customer" (WhatsApp/copy). Merchants view their own documents inside the app without any share link.

## Confirmed current state
- `createDocumentToken` in `src/server/api.server.ts` signs `{u, k, n}` with HMAC — no issue time, expiry, type, or id; links never expire and cannot be revoked.
- The document type comes from the `?type=` query string, so one token opens both invoice and receipt.
- The signing key falls back through the service role key, Paystack secret and an ephemeral random value, so links can silently break or share a key with other systems.
- Public page `/doc/$token` and `/api/documents/:token` (+ `/logo`) serve them; tokens are created in ~6 places plus `orders-pipeline.ts`.

## Steps
1. Database: new `document_share_links` table (id, user_id, document_key, document_type invoice|receipt, order_number, key_id, issued_at, expires_at, revoked_at/by/reason, last_accessed_at, access_count, created_by). Owner RLS for read/revoke; service role only for create. Indexed, in migrations + regenerated baseline/manifest/docs, schema version bumped.
2. New token format v2: `v2.<keyId>.<payload>.<sig>` with payload `{lid, u, k, t, iat, exp}`. Server verifies signature with the key named by keyId, checks exp, then looks up the link row (must exist, not revoked, matching user/key/type). Fails closed if the database is unreachable.
3. Issuing: one `issueDocumentLink()` used by every current call site; before issuing it confirms the order/payment belongs to the merchant and a receipt is only issued for a confirmed payment. Invoice and receipt get separate links.
4. Key rotation: `DOCUMENT_SIGNING_KEYS` secret (JSON of keyId → secret) plus `DOCUMENT_SIGNING_ACTIVE_KEY`. New links use the active key; older keys stay accepted until removed. Remove fallbacks to other secrets; missing key → links can't be created (503), never a random key. Legacy v1 links: accepted for a 14-day transition window (configurable), then rejected; merchants can regenerate.
5. Merchant controls: endpoints to list, revoke, regenerate (revokes old, issues new) and resend; audited. Merchant in-app view uses their signed-in session, separate from public links. Blocked during read-only impersonation.
6. Privacy on public pages: `noindex, nofollow`, `Cache-Control: no-store, private`, `Referrer-Policy: no-referrer`, no analytics scripts on `/doc/*`, token stripped from any logs, phone/email partially masked.
7. Tests: valid link opens only its type; wrong type, expired, revoked, modified signature, modified payload, unknown key, retired key and post-window legacy links all rejected; rotation keeps old-key links working; ownership check blocks issuing for another merchant.
8. Docs: `docs/document-links.md` (rotation steps, transition window), AGENTS.md rule, roadmap.

## Needs from you
- Add the signing key secrets when prompted (I'll generate them).

## Technical details
- Files: `src/server/document-links.server.ts` (new), `src/lib/document-token.ts` (pure encode/verify, tested), `api.server.ts`, `orders-pipeline.ts`, `src/routes/doc/$token.tsx`, a sharing panel component on order/payment pages.
