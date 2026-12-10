// Replays the authoritative migration sequence on an empty PGlite database with
// minimal stand-ins for what Supabase provides (auth schema, roles, pg_cron).
import { PGlite } from "@electric-sql/pglite";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const BASELINE_FILE = "supabase/bootstrap/00_enterprise_baseline.sql";
/** The baseline is applied immediately before this migration on a brand-new database. */
export const BASELINE_BEFORE = "20261209044943";

const SUPABASE_STANDINS = `
CREATE ROLE authenticated; CREATE ROLE anon; CREATE ROLE service_role; CREATE ROLE authenticator;
CREATE SCHEMA auth; CREATE SCHEMA extensions; CREATE SCHEMA cron; CREATE SCHEMA storage;
CREATE TABLE auth.users(id uuid PRIMARY KEY, email text, created_at timestamptz DEFAULT now(), last_sign_in_at timestamptz, raw_user_meta_data jsonb);
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS 'SELECT NULL::uuid';
CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql AS 'SELECT ''{}''::jsonb';
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql AS 'SELECT NULL::text';
CREATE FUNCTION cron.schedule(text,text,text) RETURNS bigint LANGUAGE sql AS 'SELECT 1::bigint';
CREATE FUNCTION cron.unschedule(text) RETURNS boolean LANGUAGE sql AS 'SELECT true';
CREATE TABLE cron.job(jobid bigint, jobname text);
CREATE FUNCTION public.rls_auto_enable() RETURNS event_trigger LANGUAGE plpgsql AS $$BEGIN END$$;
CREATE TABLE storage.objects(id uuid, bucket_id text, name text);`;

// pg_cron is preinstalled on Supabase but not in PGlite; the cron.* stand-ins cover its calls.
const forPglite = (sql: string) => sql.replace(/CREATE EXTENSION IF NOT EXISTS pg_cron[^;]*;/g, "");

export function orderedSteps(root = "."): { name: string; sql: string }[] {
  const files = readdirSync(join(root, "supabase/migrations")).filter((f) => f.endsWith(".sql")).sort();
  const steps: { name: string; sql: string }[] = [];
  for (const f of files) {
    if (f.startsWith(BASELINE_BEFORE)) steps.push({ name: BASELINE_FILE, sql: readFileSync(join(root, BASELINE_FILE), "utf8") });
    steps.push({ name: f, sql: readFileSync(join(root, "supabase/migrations", f), "utf8") });
  }
  return steps;
}

export async function replayOnEmptyDatabase(root = ".") {
  const db = new PGlite();
  await db.exec(SUPABASE_STANDINS);
  for (const step of orderedSteps(root)) {
    try { await db.exec(forPglite(step.sql)); }
    catch (e) { throw new Error(`${step.name}: ${(e as Error).message}`); }
  }
  return db;
}

export type SchemaCatalog = { version: number | null; tables: string[]; columns: string[]; functions: string[]; policies: string[] };

export async function readCatalog(db: PGlite): Promise<SchemaCatalog> {
  const r = await db.query<{ c: SchemaCatalog }>("SELECT public.selliboo_schema_catalog() AS c");
  const c = r.rows[0]!.c;
  return { ...c, functions: [...c.functions].sort() };
}
