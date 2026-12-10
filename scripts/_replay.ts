import { PGlite } from "@electric-sql/pglite";
import { readdirSync, readFileSync } from "node:fs";
const db = new PGlite();
await db.exec(`CREATE ROLE authenticated; CREATE ROLE anon; CREATE ROLE service_role; CREATE ROLE authenticator; CREATE ROLE postgres_owner;
CREATE SCHEMA auth; CREATE SCHEMA extensions; CREATE SCHEMA cron; CREATE SCHEMA storage;
CREATE TABLE auth.users(id uuid PRIMARY KEY, email text, created_at timestamptz default now(), last_sign_in_at timestamptz, raw_user_meta_data jsonb, aal text);
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS 'SELECT NULL::uuid';
CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql AS 'SELECT ''{}''::jsonb';
CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql AS 'SELECT NULL::text';
CREATE FUNCTION cron.schedule(text,text,text) RETURNS bigint LANGUAGE sql AS 'SELECT 1::bigint';
CREATE FUNCTION cron.unschedule(text) RETURNS boolean LANGUAGE sql AS 'SELECT true';
CREATE TABLE cron.job(jobid bigint, jobname text);
CREATE FUNCTION public.rls_auto_enable() RETURNS event_trigger LANGUAGE plpgsql AS $$BEGIN END$$;
CREATE TABLE storage.objects(id uuid, bucket_id text, name text);`);
const files=readdirSync("supabase/migrations").sort();
for (const f of readdirSync("supabase/migrations").sort()) {
  if(f.startsWith("20261209044943")){try{await db.exec(readFileSync("supabase/bootstrap/00_enterprise_baseline.sql","utf8").replace(/CREATE EXTENSION IF NOT EXISTS pg_cron[^;]*;/g,""));console.log("BASELINE OK")}catch(e:any){console.log("BASELINE FAIL",e.message)}}
  try { await db.exec(readFileSync("supabase/migrations/"+f,"utf8").replace(/CREATE EXTENSION IF NOT EXISTS pg_cron[^;]*;/g,"")); console.log("OK", f); }
  catch (e:any) { console.log("FAIL", f, e.message); }
}
