# Database provisioning, backup and recovery

The **only** source of truth for the Selliboo database structure is:

1. `supabase/migrations/*.sql`, applied in filename order, and
2. `supabase/bootstrap/00_enterprise_baseline.sql`, applied **once**, on a brand-new database only,
   immediately before migration `20261209044943_…` (it creates the enterprise tables that the later
   migrations alter). It is generated — never edit it by hand.

App code never creates tables at runtime.

## Provision a new environment (staging / disaster recovery)

1. Create an empty Supabase project.
2. Apply migrations up to and including `20261202233931_…`.
3. Run `supabase/bootstrap/00_enterprise_baseline.sql` in the SQL editor.
4. Apply the remaining migrations in order.
5. Point the app at the new project, open **Admin → System → Database** and press **Check for drift**.
   It must report **In sync** and schema version equal to the expected version.

The same sequence runs automatically in `src/test/migrations-replay.test.ts` on an empty database and
must end with zero drift.

## Changing the schema

1. Add a migration (never edit an old one). Make it safe to re-run where possible.
2. Before adding a unique / not-null / foreign-key rule, query live data for violations and fix them first.
3. Bump `private.schema_versions` in that migration (`INSERT … (version, name)`).
4. Run `bun scripts/generate-db-artifacts.ts` to regenerate `supabase/schema-manifest.json` and
   `docs/database-schema.md`, then run the tests. The test fails when they are stale.

## Backups

- Before any migration, take a structure + data backup (Supabase dashboard → Database → Backups, or
  `pg_dump` with the database password). Keep the file outside the repository.
- A structure snapshot taken before this change is in Files: `selliboo-schema-snapshot-2026-12-10.json`.

## Restore

1. Restore the backup into a new project (or point-in-time restore).
2. Run **Check for drift**. Anything listed as *Missing* means migrations are missing — apply them.
   Anything listed as *Not in migrations* was created by hand — either write a migration for it or remove it.

## Drift

Drift = the live catalog (tables + RLS flag, columns + types, functions, policies, schema version)
differs from `supabase/schema-manifest.json`. The check is read-only and uses the service-role-only
`public.selliboo_schema_catalog()` function.
