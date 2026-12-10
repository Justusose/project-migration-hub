# Reproducible database migrations

## Goal
A developer can create a clean Selliboo database by running only the files in `supabase/migrations/`, in order, and every readiness check passes. No hand-run SQL, no schema hidden in app code.

## What I found
- 27 migration files exist, but only 10 of them create tables.
- About 79 table definitions (storefront, Meta, enterprise control, webhook reliability, customer identity) live only as SQL text inside `src/server/postgres-schema.server.ts` (~4,100 lines), plus copies in `docs/*.sql`. The admin "readiness" tool applies that text at runtime.
- Refund and inventory SQL also has separate copies in `src/server/*-schema.server.ts`.

## Steps
1. **Back up first.** Export the live schema (structure only) and a row count per table to a dated file in your Files, and record which tables already hold data.
2. **Baseline migration.** Add one migration that creates every table, index, constraint, function, trigger, grant and RLS policy currently defined only in app code — written so it is safe on the existing database (`IF NOT EXISTS`, `CREATE OR REPLACE`, policies dropped and recreated by name) and complete on an empty one.
3. **Standardise security.** In the same pass: every public table has RLS on, explicit grants (owner tables to `authenticated`, internal tables to `service_role` only), indexes on every foreign key, and consistent policy names.
4. **Check data before new rules.** Before any new unique/not-null/foreign-key rule is added, query live data for violations; if any exist, fix or report them and add the rule only after they are clean.
5. **Version tracking + drift detection.** Add a `private.schema_versions` record written by each migration, and a readiness check that compares the live database (tables, columns, functions, policies, grants) against a fingerprint generated from the migrations. The admin Database page shows "In sync" or lists the differences.
6. **Remove the duplicate source.** The runtime "apply schema" action is replaced by "check readiness / drift" (read-only). `postgres-schema.server.ts` keeps only table-name lists; the SQL copies in `docs/` and `*-schema.server.ts` are deleted or generated.
7. **Test both paths.** Automated test runs the full migration sequence on an empty database (PGlite with Supabase auth/role stubs), then runs it again (must be a no-op), then runs the readiness checks — all must pass. A second test applies migrations to a snapshot of the current schema and confirms no drift.
8. **Schema documentation.** A script generates `docs/database-schema.md` (tables, columns, policies, functions) from the migrated test database; a test fails if it is out of date. Admin page gets a "Download schema documentation" button.
9. **Runbooks.** `docs/database-recovery.md`: provisioning a new staging environment, backup before migrating, restoring, and handling drift.

## Acceptance
Clean database → run all migrations → readiness check reports every table, function and policy present and zero drift. Run on the existing production schema → no changes, no data lost.

## Technical details
- Migrations go through the migration tool only; the baseline is idempotent so it applies cleanly to production.
- Fingerprint: hash of normalised `information_schema` + `pg_policies` + `pg_proc` + grants, stored in a generated `src/lib/schema-fingerprint.json`.
- `isStrictPostgresRequired()` behaviour is unchanged.
- AGENTS.md rule: schema lives only in `supabase/migrations/`; app code never creates tables.

## What I can't do from here
- A real hosted staging project: I can verify on a clean local database in tests. Creating a separate Supabase staging project is something you'd do; the runbook covers the steps.
