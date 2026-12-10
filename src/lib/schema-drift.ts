// Drift detection: compares a live database catalog with the manifest generated from migrations.
export type SchemaCatalog = { version: number | null; tables: string[]; columns: string[]; functions: string[]; policies: string[] };
export type DriftReport = {
  inSync: boolean;
  expectedVersion: number | null;
  liveVersion: number | null;
  missing: Record<"tables" | "columns" | "functions" | "policies", string[]>;
  unexpected: Record<"tables" | "columns" | "functions" | "policies", string[]>;
};
const KINDS = ["tables", "columns", "functions", "policies"] as const;

export function compareSchema(expected: SchemaCatalog, live: SchemaCatalog): DriftReport {
  const missing = {} as DriftReport["missing"];
  const unexpected = {} as DriftReport["unexpected"];
  for (const k of KINDS) {
    const e = new Set(expected[k]); const l = new Set(live[k]);
    missing[k] = [...e].filter((x) => !l.has(x)).sort();
    unexpected[k] = [...l].filter((x) => !e.has(x)).sort();
  }
  const inSync = KINDS.every((k) => missing[k].length === 0 && unexpected[k].length === 0) && expected.version === live.version;
  return { inSync, expectedVersion: expected.version, liveVersion: live.version, missing, unexpected };
}

export function renderSchemaDoc(c: SchemaCatalog): string {
  const lines = ["# Selliboo database schema", "", "Generated from `supabase/migrations/` by `bun scripts/generate-db-artifacts.ts`. Do not edit by hand.", "", `Schema version: ${c.version ?? "none"}`, "", "## Tables", ""];
  for (const t of c.tables) {
    const [name, rls] = t.split(":");
    lines.push(`### ${name}${rls === "rls" ? "" : " (row-level security OFF)"}`, "");
    for (const col of c.columns.filter((x) => x.startsWith(`${name}.`))) {
      const [path, type] = col.split(":"); lines.push(`- \`${path!.slice(name!.length + 1)}\` ${type}`);
    }
    const pols = c.policies.filter((p) => p.startsWith(`${name}.`)).map((p) => p.slice(name!.length + 1));
    if (pols.length) lines.push("", `Policies: ${pols.map((p) => `\`${p}\``).join(", ")}`);
    lines.push("");
  }
  lines.push("## Functions", "", ...c.functions.map((f) => `- \`${f}\``), "");
  return lines.join("\n");
}
