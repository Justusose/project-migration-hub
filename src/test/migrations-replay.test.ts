import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { buildBaselineSql } from "../../scripts/generate-db-baseline";
import { BASELINE_FILE, readCatalog, replayOnEmptyDatabase } from "../../scripts/lib/db-replay";
import { compareSchema, renderSchemaDoc } from "../lib/schema-drift";
import { ALL_ENTERPRISE_POSTGRES_TABLE_NAMES } from "../server/postgres-schema.server";

const manifest = JSON.parse(readFileSync("supabase/schema-manifest.json", "utf8"));

describe("reproducible migrations", () => {
  it("committed baseline matches the generator", () => {
    expect(readFileSync(BASELINE_FILE, "utf8")).toBe(buildBaselineSql());
  });

  it("an empty database reaches the manifest with zero drift and every readiness table", async () => {
    const db = await replayOnEmptyDatabase();
    const catalog = await readCatalog(db);
    expect(compareSchema(manifest, catalog).inSync).toBe(true);
    const tables = new Set(catalog.tables.map((t) => t.split(":")[0]));
    for (const t of ALL_ENTERPRISE_POSTGRES_TABLE_NAMES) expect(tables.has(t), t).toBe(true);
    expect(catalog.tables.every((t) => t.endsWith(":rls"))).toBe(true);
    expect(readFileSync("docs/database-schema.md", "utf8")).toBe(renderSchemaDoc(catalog));
    // Re-applying the baseline on an existing schema changes nothing.
    await db.exec(readFileSync(BASELINE_FILE, "utf8").replace(/CREATE EXTENSION IF NOT EXISTS pg_cron[^;]*;/g, ""));
    expect(compareSchema(manifest, await readCatalog(db)).inSync).toBe(true);
  }, 120_000);

  it("drift detection reports missing and unexpected objects", () => {
    const live = { ...manifest, tables: [...manifest.tables.slice(1), "rogue:norls"] };
    const r = compareSchema(manifest, live);
    expect(r.inSync).toBe(false);
    expect(r.missing.tables).toEqual([manifest.tables[0]]);
    expect(r.unexpected.tables).toEqual(["rogue:norls"]);
  });
});
