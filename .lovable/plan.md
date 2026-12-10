# Backend modularization (controlled refactor)

## Goal
Split `src/server/api.server.ts` (now 16,017 lines, about 106 route branches, 73 handlers, 57 separate sign-in checks) into domain modules. Every public URL, status code and response shape stays the same. No framework change: TanStack Start and the current `handleApiRequest` entry point stay.

## Safety net first (before moving any code)
1. **Baseline:** record the current full test run. About 39 tests fail today, before any refactor. Each extraction must keep the passing set identical and must not add failures.
2. **Route inventory test:** a generated list of every `method + path` the gateway answers. A test fails if a route disappears or changes owner without the list being updated.
3. **Contract tests:** a new `src/test/api-contract.test.ts` that calls the gateway with no session, a merchant session, and a bad payload for every route group. It asserts status code, error `code` and the top-level response keys. These run before and after each step.
4. **Auth-matrix test:** every non-public route returns 401 without a session, and every admin route returns 403 without staff. This catches a check lost during a move.

## Shared building blocks
- `src/server/http/router.ts`: a small route table of `{ method, path | pattern, auth, handler }` with path params. Matching order stays the same as today.
- `src/server/http/context.ts`: one `RequestContext` with the request, URL, request id, verified user (or impersonation), IP and a `json()` helper.
- `src/server/http/guards.ts`: `requireUser`, `requireOwner`, `allowImpersonation(scope)` and `publicRoute`. These are declared on each route instead of being written by hand inside handlers.
- `src/server/http/validate.ts`: `parseJson(schema)` with one standard 400 shape, `{ error, code: "INVALID_INPUT" }`.
- The gateway keeps doing these, in the same order: the health check, then rate limits, then impersonation checks, then the route table.

## Extraction order (one domain per step, each its own commit)
| Step | Module | Routes | Why this order |
|---|---|---|---|
| 1 | `domains/health` + `domains/documents` | `/api/health*`, `/api/documents/*`, public doc | small; proves the pattern |
| 2 | `domains/storefront` | `/api/storefront/*`, public shop, checkout | high traffic; logic already in its own services |
| 3 | `domains/payments` | `/api/payments/*`, Paystack verify/refund/payout | reuses the existing verification and ledger modules |
| 4 | `domains/orders` + `domains/customers` | `/api/orders*`, CRM | |
| 5 | `domains/inbox` | `/api/inbox/*`, WhatsApp send | |
| 6 | `domains/channels` | `/api/channels/*`, `/api/oauth/*` (Meta, Instagram, TikTok) | largest; OAuth sessions are already split out |
| 7 | `domains/webhooks` | `/api/webhooks/*` | signature checks stay first in each handler |
| 8 | `domains/settings`, `ai`, `platform`, `appeals` | remaining routes | |

In each step:
- Business rules move out of the route function into `domains/<x>/service.ts`. That code takes plain inputs, never `Request`. The route function only parses, authorizes, calls the service and maps the result to a response.
- Persistence calls stay where they are or move into `domains/<x>/repo.ts`. No schema changes.
- Each step adds a dedicated `src/test/domains/<x>.service.test.ts` for the moved rules, plus the contract tests for that group.
- After each step, `api.server.ts` holds only the remaining routes and shared helpers. Moved helpers are re-exported from their old names for one step, so other imports don't break mid-refactor.

## Done when
- `api.server.ts` is a thin gateway of a few hundred lines: entry point, ordering and route registration.
- Every route declares its guard. The auth-matrix test covers 100% of routes.
- The full suite has the same or fewer failures than the baseline. The contract and inventory tests pass after every step.

## Out of scope
- Changing URLs, response formats, framework or database.
- Fixing the roughly 39 already-failing tests. They will be listed separately so we can decide on them later.

## Technical details
- Folder layout: `src/server/http/`, `src/server/domains/<name>/{routes.ts,service.ts,repo.ts}`.
- Lazy `import()` per domain inside the gateway keeps cold starts small on Vercel and Cloudflare.
- An AGENTS.md rule: new endpoints go in a domain's `routes.ts` with a declared guard, never in `api.server.ts`.
- Steps run sequentially within one session. If a step breaks a contract test, it is reverted, not patched forward.
