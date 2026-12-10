// Regenerates everything derived from the migrations: the baseline, the schema manifest
// used for drift detection, and docs/database-schema.md. Run: bun scripts/generate-db-artifacts.ts
import { writeFileSync } from "node:fs";
import { buildBaselineSql } from "./generate-db-baseline";
import { BASELINE_FILE, readCatalog, replayOnEmptyDatabase } from "./lib/db-replay";
import { renderSchemaDoc } from "../src/lib/schema-drift";

writeFileSync(BASELINE_FILE, buildBaselineSql());
const db = await replayOnEmptyDatabase();
const catalog = await readCatalog(db);
writeFileSync("supabase/schema-manifest.json", JSON.stringify(catalog, null, 1) + "\n");
writeFileSync("docs/database-schema.md", renderSchemaDoc(catalog));
console.log(`tables=${catalog.tables.length} functions=${catalog.functions.length} policies=${catalog.policies.length}`);
