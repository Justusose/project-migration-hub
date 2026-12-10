# PostgreSQL-only persistence

## Staff authorization

- [x] Remove hardcoded/env admin identities; database staff records are the only source of access.
- [x] Super Admin, Support, Moderator and Finance permissions; MFA required; fail closed.
- [x] Invite, suspend, reactivate, change role and revoke staff; limit impersonation by time, scope and purpose.
- [x] Owner-only, time-limited, audited emergency access.
- [ ] Signed-in check of the staff screens and MFA setup: needs a real staff sign-in (sandbox sign-in unavailable).

## Shared automatic scheduler

- [x] Add durable jobs, atomic claiming, fenced transitions, and execution history.
- [x] Connect automatic execution to Inngest and revalidate merchant/provider eligibility.
- [x] Add merchant scheduling controls and Super Admin diagnostics.
- [x] Test editing, cancellation, duplicate invocations, and uncertain provider results (31 tests passed).
- [ ] Verify production scheduling and real provider results: blocked until publication, Inngest production sync, and an authorized merchant test asset; signed-in preview tests unavailable for this user-managed authentication project.

- [x] Confirm all 86 required tables exist in production.
- [x] Migrate historical merchant records from the legacy JSON files and verify every record (94/94).
- [x] Remove runtime JSON reads/writes; PostgreSQL is mandatory outside tests.
- [ ] Optional: delete the three archived JSON files from storage once the owner approves.

## Completed distributed OAuth replay protection

- [x] Persist OAuth sessions and encrypted PKCE verifiers in PostgreSQL.
- [x] Consume Meta, Instagram and TikTok callback states atomically, once, across instances.
- [x] Add regression tests for concurrency, missing sessions, store outage and TikTok replay.

## Completed inventory and checkout transactions

- [x] Add atomic, aggregate stock reservations with expiry and inventory history.
- [x] Reconcile reservations on payment confirmation and cancellation; prevent inventory overwrite conflicts.
- [x] Reject unsupported delivery areas and remove nontransactional checkout stock deductions.
- [x] Run regression and database lifecycle checks; save all changes.

## Completed payout account security

- [x] Add verified merchant payout accounts, unique subaccount ownership, change history, and security notifications.
- [x] Require password step-up and successful Paystack evidence before every payout activation or replacement.
- [x] Close direct settings bypasses and block every merchant online-checkout path without a verified payout account.
- [x] Update payout forms and merchant-facing verification/notification states.
- [x] Add regression tests, verify the payment flows, and review the final build.

## Reproducible database migrations

- [x] Clean-database replay of all migrations plus the generated one-time baseline; zero drift vs production (100 tables, 47 functions, 134 policies).
- [x] Schema version tracking, read-only drift check and downloadable schema documentation in Super Admin.
- [x] Recovery/provisioning runbook and pre-change schema snapshot.
- [ ] Provision a real hosted staging project and run the drift check there (needs a separate Supabase project from the owner).

## Backend modularization (continuing)
- [x] Move shared helpers into `src/server/shared/` (http responses, sign-in checks/Supabase clients, Paystack intent checks); domains import them from there
- [x] Move platform status/plans, broadcasts, appeals and impersonation routes into `domains/platform`
- [x] Move per-channel connect/disconnect and the internal queue drain into the channels and webhooks domains
- [x] Started `service.ts` split: payments refund-outcome rule and platform appeal rule, with unit tests
- [x] Payment refund rules (outcome, idempotency key, duplicate reply) and webhook drain limit moved to `service.ts` with tests; further rules move as each handler is next changed
- [x] Fix the 39 previously failing tests (all 410 pass)
