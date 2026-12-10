import manifestRaw from "../../supabase/schema-manifest.json?raw";
import docRaw from "../../docs/database-schema.md?raw";
import { compareSchema, type DriftReport, type SchemaCatalog } from "@/lib/schema-drift";
import { getPgAdminClient } from "./postgres-db.server";

export const SCHEMA_MANIFEST = JSON.parse(manifestRaw) as SchemaCatalog;
export const SCHEMA_DOC_MARKDOWN: string = docRaw;

/** Read-only: compares the live database with the manifest generated from supabase/migrations. Fails closed. */
export async function checkLiveSchemaDrift(): Promise<({ ok: true } & DriftReport) | { ok: false; error: string }> {
  const client = getPgAdminClient();
  if (!client) return { ok: false, error: "Database admin connection is not configured." };
  const { data, error } = await client.rpc("selliboo_schema_catalog" as never);
  if (error || !data) return { ok: false, error: "Could not read the live database catalog." };
  const live = data as unknown as SchemaCatalog;
  return { ok: true, ...compareSchema(SCHEMA_MANIFEST, { ...live, functions: [...live.functions].sort() }) };
}
