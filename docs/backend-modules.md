# Backend modules

`src/server/api.server.ts` is the API gateway: request id + logging, health, rate limits, impersonation and suspension gates, then dispatch to domain route tables in the original order.

| Domain | Folder | Routes |
| --- | --- | --- |
| documents | `src/server/domains/documents` | `/api/documents/*` |
| payments | `src/server/domains/payments` | `/api/payments/*`, Paystack webhook processing |
| storefront | `src/server/domains/storefront` | `/api/storefront/*` (merchant + public shop/checkout) |
| orders | `src/server/domains/orders` | `/api/orders/*` |
| inbox | `src/server/domains/inbox` | `/api/inbox/*`, `/api/whatsapp/send` |
| channels | `src/server/domains/channels` | `/api/channels/*`, `/api/oauth/*` |
| webhooks | `src/server/domains/webhooks` | Meta/Instagram/WhatsApp/TikTok webhooks + queue executor |
| settings | `src/server/domains/settings` | `/api/settings/*` |
| ai | `src/server/domains/ai` | `/api/ai/*` |

Each domain has `handlers.ts` (request handlers), `routes.ts` (declarative table with `guard: public | user | signed`) and, where present, `schemas.ts` (zod input schemas). Domains are loaded lazily by the gateway.

Safety net: `src/test/api-contract.test.ts` snapshots status/error code/response keys for every route (unauthenticated + malformed body) in `src/test/fixtures/api-contract.json`; regenerate only for an intended contract change with `UPDATE_API_CONTRACT=1`. `src/test/domains/route-tables.test.ts` checks every route declares a guard and private routes refuse anonymous callers.

Still in the gateway: shared helpers (auth verification, Supabase clients, Paystack intent verification, OAuth signing, mirrors), platform/appeals/impersonation routes, per-channel connect routes and the internal drain endpoint.
