# Distributed OAuth replay protection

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
