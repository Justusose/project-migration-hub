# Shared invoice & receipt links

- Format `v2.<keyId>.<payload>.<sig>`; payload binds link id, merchant, document key, **one** document type, issue and expiry time (invoice 30 days, receipt 180 days).
- Public access (`GET /api/documents/:token?type=`) checks signature, key, expiry, type and `public.document_link_revocations`; fails closed (503) if revocations can't be read. Responses are `no-store`, `noindex`, `no-referrer`; customer phone/email are masked.
- The signed-in owner sees both types of their own documents without needing a valid public link.
- Merchants cancel or regenerate links with `POST /api/documents/links` (`revoke` | `regenerate`); ownership is checked first.

## Key rotation
1. Add secret `DOCUMENT_SIGNING_KEY_K2` (64+ random chars).
2. Set `DOCUMENT_SIGNING_ACTIVE_KEY_ID=k2`. New links use k2; k1 links keep working.
3. After the longest link lifetime (180 days), delete `DOCUMENT_SIGNING_KEY_K1`; its links are then rejected.

## Legacy links
Pre-expiry links (no `v2.` prefix) work until `DOCUMENT_LEGACY_LINKS_UNTIL` (default 2026-12-24) and are rejected afterwards. A merchant's "Cancel shared links" also cancels them.
