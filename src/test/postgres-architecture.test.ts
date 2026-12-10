import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ALL_ENTERPRISE_POSTGRES_TABLE_NAMES,
  CORE_SHARED_POSTGRES_TABLE_NAMES,
  CUSTOMER_IDENTITY_UPGRADE_POSTGRES_SCHEMA_SQL,
  ENTERPRISE_POSTGRES_TABLE_NAMES,
  META_POSTGRES_TABLE_NAMES,
  MFA_ASSURANCE_UPGRADE_POSTGRES_SCHEMA_SQL,
  SELLIBOO_FULL_POSTGRES_SCHEMA_SQL,
  STOREFRONT_POSTGRES_TABLE_NAMES,
  WEBHOOK_DURABILITY_UPGRADE_POSTGRES_SCHEMA_SQL,
  WEBHOOK_POSTGRES_TABLE_NAMES,
} from "../server/postgres-schema.server";
import {
  OptimisticLockError,
  PostgresRequiredError,
  assertStorageFallbackAllowed,
  casUpdateRow,
  decryptDbSecret,
  encryptDbSecret,
  isStrictPostgresRequired,
  resetPgProbeCache,
  withOptimisticRetry,
} from "../server/postgres-db.server";
import {
  getPlatformGlobalSettings,
  updatePlatformGlobalSettings,
} from "../server/enterprise-store.server";
import {
  getStorefrontBySlug,
  getTenantChannels,
  getTenantSettingsWorkspace,
  updateTenantSettingsWorkspace,
  upsertStorefront,
  upsertTenantChannels,
} from "../server/storefront-store.server";
import {
  clearMetaStoreForTests,
  createPausedCampaignHierarchy,
  getAdsWorkspaceForUser,
  getMetaVaultToken,
  resetMetaStoreCache,
  storeMetaVaultToken,
} from "../server/meta-platform.server";
import {
  getFullEnterpriseDatabaseReadiness,
  migrateLegacyStorageToPostgres,
} from "../server/storage-to-postgres-migration.server";
import type { StorefrontSnapshot } from "../lib/storefront-types";

const TENANT_A = "11111111-1111-4111-8111-111111111111";
const TENANT_B = "22222222-2222-4222-8222-222222222222";

/**
 * Lightweight in-memory PostgREST mock supporting SELECT, INSERT/UPSERT, UPDATE
 * (with `version=eq.X` CAS checks & automatic version bumping), DELETE, and RPCs.
 * Records every Supabase Storage JSON write so tests can assert ZERO blob writes!
 */
function createInMemoryPostgrestFetch(options?: {
  availableTables?: Set<string>;
  rpcHandlers?: Record<
    string,
    (args: Record<string, unknown>, db: Map<string, Record<string, unknown>[]>) => unknown
  >;
}) {
  const db = new Map<string, Record<string, unknown>[]>();
  const storageJsonWrites: string[] = [];
  const restCalls: Array<{ method: string; table: string; url: string }> = [];

  const getTable = (name: string): Record<string, unknown>[] => {
    let list = db.get(name);
    if (!list) {
      list = [];
      db.set(name, list);
    }
    return list;
  };

  const matchRow = (row: Record<string, unknown>, url: URL): boolean => {
    for (const [key, val] of url.searchParams.entries()) {
      if (
        key === "select" ||
        key === "order" ||
        key === "limit" ||
        key === "offset" ||
        key === "on_conflict" ||
        key === "columns"
      ) {
        continue;
      }
      if (val.startsWith("eq.")) {
        const expected = val.slice(3);
        const actual = row[key];
        if (actual === true || actual === false) {
          if (String(actual) !== expected) return false;
        } else if (typeof actual === "number") {
          if (String(actual) !== expected) return false;
        } else if (String(actual ?? "") !== expected) {
          return false;
        }
      } else if (val.startsWith("neq.")) {
        const expected = val.slice(4);
        if (String(row[key] ?? "") === expected) return false;
      } else if (val.startsWith("ilike.")) {
        const expected = val.slice(6).toLowerCase();
        if (String(row[key] ?? "").toLowerCase() !== expected) return false;
      } else if (val.startsWith("in.(") && val.endsWith(")")) {
        const vals = val
          .slice(4, -1)
          .split(",")
          .map((s) => s.replace(/^"|"$/g, ""));
        if (!vals.includes(String(row[key] ?? ""))) return false;
      } else if (val === "is.null") {
        if (row[key] !== null && row[key] !== undefined) return false;
      }
    }
    return true;
  };

  const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const rawUrl =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const url = new URL(rawUrl);
    const method = (
      init?.method || (input instanceof Request ? input.method : "GET")
    ).toUpperCase();
    const headers = new Headers(
      init?.headers || (input instanceof Request ? input.headers : undefined),
    );
    const accept = headers.get("accept") || "";
    const prefer = headers.get("prefer") || "";
    const wantsSingle = accept.includes("application/vnd.pgrst.object+json");

    if (url.pathname.includes("/storage/v1/object/")) {
      if (method === "POST" || method === "PUT") {
        storageJsonWrites.push(url.pathname);
      }
      return new Response(JSON.stringify({ error: "not_found", message: "Object not found" }), {
        status: 404,
        headers: { "content-type": "application/json" },
      });
    }

    if (url.pathname.includes("/rest/v1/rpc/")) {
      const rpcName = url.pathname.split("/rest/v1/rpc/")[1] || "";
      const bodyText = typeof init?.body === "string" ? init.body : "{}";
      const args = (bodyText ? JSON.parse(bodyText) : {}) as Record<string, unknown>;
      const handler = options?.rpcHandlers?.[rpcName];
      if (!handler) {
        return new Response(
          JSON.stringify({ code: "PGRST202", message: `Function ${rpcName} not found` }),
          { status: 404, headers: { "content-type": "application/json" } },
        );
      }
      const resData = handler(args, db);
      return new Response(JSON.stringify(resData ?? null), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    if (url.pathname.includes("/rest/v1/")) {
      const table = url.pathname.split("/rest/v1/")[1]?.split("?")[0] || "";
      restCalls.push({ method, table, url: rawUrl });

      if (options?.availableTables && !options.availableTables.has(table)) {
        return new Response(
          JSON.stringify({
            code: "PGRST205",
            message: `Could not find the table 'public.${table}' in the schema cache`,
          }),
          { status: 404, headers: { "content-type": "application/json" } },
        );
      }

      const rows = getTable(table);

      if (method === "GET") {
        let matched = rows.filter((r) => matchRow(r, url));
        const limitParam = url.searchParams.get("limit");
        if (limitParam) {
          const lim = Number(limitParam);
          if (Number.isFinite(lim) && lim >= 0) matched = matched.slice(0, lim);
        }
        if (wantsSingle) {
          if (matched.length === 0) {
            return new Response(
              JSON.stringify({ code: "PGRST116", message: "The result contains 0 rows" }),
              { status: 406, headers: { "content-type": "application/json" } },
            );
          }
          return new Response(JSON.stringify(matched[0]), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response(JSON.stringify(matched), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }

      if (method === "POST") {
        const bodyText = typeof init?.body === "string" ? init.body : "[]";
        const parsed = JSON.parse(bodyText) as Record<string, unknown> | Record<string, unknown>[];
        const incoming = Array.isArray(parsed) ? parsed : [parsed];
        const isUpsert = prefer.includes("resolution=merge-duplicates");
        const isIgnore = prefer.includes("resolution=ignore-duplicates");
        const conflictCols = (url.searchParams.get("on_conflict") || "")
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        const keyCols =
          conflictCols.length > 0
            ? conflictCols
            : incoming[0] && "id" in incoming[0]
              ? ["id"]
              : incoming[0] && "user_id" in incoming[0]
                ? ["user_id"]
                : [];

        const saved: Record<string, unknown>[] = [];
        for (const item of incoming) {
          const existingIdx =
            keyCols.length > 0
              ? rows.findIndex((r) =>
                  keyCols.every((c) => String(r[c] ?? "") === String(item[c] ?? "")),
                )
              : -1;
          if (existingIdx >= 0) {
            if (isIgnore) {
              continue;
            }
            if (!isUpsert) {
              return new Response(
                JSON.stringify({
                  code: "23505",
                  message: "duplicate key value violates unique constraint",
                }),
                { status: 409, headers: { "content-type": "application/json" } },
              );
            }
            const prev = rows[existingIdx]!;
            const nextVersion = Number(prev["version"] ?? 1) + 1;
            const merged = { ...prev, ...item, version: nextVersion };
            rows[existingIdx] = merged;
            saved.push(merged);
          } else {
            const inserted = { ...item, version: Number(item["version"] ?? 1) };
            rows.push(inserted);
            saved.push(inserted);
          }
        }
        if (wantsSingle) {
          return new Response(JSON.stringify(saved[0] ?? null), {
            status: 201,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response(JSON.stringify(saved), {
          status: 201,
          headers: { "content-type": "application/json" },
        });
      }

      if (method === "PATCH") {
        const bodyText = typeof init?.body === "string" ? init.body : "{}";
        const patch = JSON.parse(bodyText) as Record<string, unknown>;
        const updated: Record<string, unknown>[] = [];
        for (let i = 0; i < rows.length; i += 1) {
          const row = rows[i]!;
          if (!matchRow(row, url)) continue;
          const next = { ...row, ...patch, version: Number(row["version"] ?? 1) + 1 };
          rows[i] = next;
          updated.push(next);
        }
        if (wantsSingle) {
          if (updated.length === 0) {
            return new Response(
              JSON.stringify({ code: "PGRST116", message: "The result contains 0 rows" }),
              { status: 406, headers: { "content-type": "application/json" } },
            );
          }
          return new Response(JSON.stringify(updated[0]), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response(JSON.stringify(updated), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }

      if (method === "DELETE") {
        const remaining: Record<string, unknown>[] = [];
        const deleted: Record<string, unknown>[] = [];
        for (const r of rows) {
          if (matchRow(r, url)) deleted.push(r);
          else remaining.push(r);
        }
        db.set(table, remaining);
        return new Response(JSON.stringify(deleted), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
    }

    throw new Error(`Unexpected fetch in test: ${method} ${rawUrl}`);
  });

  return { db, mockFetch, storageJsonWrites, restCalls };
}

describe("Enterprise PostgreSQL schema & DDL invariants", () => {
  const newNormalizedTables = [
    ...STOREFRONT_POSTGRES_TABLE_NAMES,
    ...META_POSTGRES_TABLE_NAMES,
    ...ENTERPRISE_POSTGRES_TABLE_NAMES,
    ...WEBHOOK_POSTGRES_TABLE_NAMES,
  ];

  it("declares all 88 tables cleanly without duplicate definitions", () => {
    expect(CORE_SHARED_POSTGRES_TABLE_NAMES.length).toBe(5);
    expect(newNormalizedTables.length).toBe(83);
    expect(ALL_ENTERPRISE_POSTGRES_TABLE_NAMES.length).toBe(88);
    expect(new Set(ALL_ENTERPRISE_POSTGRES_TABLE_NAMES).size).toBe(88);

    for (const tbl of newNormalizedTables) {
      const rx = new RegExp(`CREATE TABLE IF NOT EXISTS public\\.${tbl}\\b`, "g");
      const matches = SELLIBOO_FULL_POSTGRES_SCHEMA_SQL.match(rx) ?? [];
      expect(matches.length, `expected 1 CREATE TABLE for ${tbl}`).toBe(1);
    }
  });

  it("enforces ENABLE + FORCE ROW LEVEL SECURITY and explicit policies on every normalized table", () => {
    for (const tbl of newNormalizedTables) {
      expect(
        SELLIBOO_FULL_POSTGRES_SCHEMA_SQL,
        `${tbl} missing ENABLE ROW LEVEL SECURITY`,
      ).toContain(`ALTER TABLE public.${tbl} ENABLE ROW LEVEL SECURITY;`);
      expect(
        SELLIBOO_FULL_POSTGRES_SCHEMA_SQL,
        `${tbl} missing FORCE ROW LEVEL SECURITY`,
      ).toContain(`ALTER TABLE public.${tbl} FORCE ROW LEVEL SECURITY;`);
      expect(
        new RegExp(`CREATE POLICY [a-z0-9_]+ ON public\\.${tbl}\\b`).test(
          SELLIBOO_FULL_POSTGRES_SCHEMA_SQL,
        ),
        `${tbl} missing RLS CREATE POLICY`,
      ).toBe(true);
    }
  });

  it("revokes client privileges on all server-only secret & queue tables", () => {
    const secretTables = [
      "meta_token_vault",
      "meta_discovery_sessions",
      "tenant_channel_configs",
      "impersonation_sessions",
      "webhook_inbox_receipts",
      "webhook_queue_jobs",
      "webhook_idempotency_keys",
      "webhook_job_attempts",
      "webhook_dead_letters",
      "webhook_reliability_counters",
    ];
    for (const tbl of secretTables) {
      expect(SELLIBOO_FULL_POSTGRES_SCHEMA_SQL).toMatch(
        new RegExp(`REVOKE ALL ON (TABLE )?public\\.${tbl} FROM (PUBLIC, )?anon, authenticated;`),
      );
    }
  });

  it("defines optimistic concurrency version column on every normalized table", () => {
    for (const tbl of newNormalizedTables) {
      if (tbl === "inventory_reservations" || tbl === "inventory_movements") continue;
      const start = SELLIBOO_FULL_POSTGRES_SCHEMA_SQL.indexOf(
        `CREATE TABLE IF NOT EXISTS public.${tbl}`,
      );
      expect(start).toBeGreaterThanOrEqual(0);
      const end = SELLIBOO_FULL_POSTGRES_SCHEMA_SQL.indexOf(");", start);
      const block = SELLIBOO_FULL_POSTGRES_SCHEMA_SQL.slice(start, end);
      expect(block, `${tbl} missing version bigint NOT NULL DEFAULT 1`).toMatch(
        /\bversion\s+bigint\s+NOT NULL\s+DEFAULT\s+1\b/,
      );
    }
  });

  it("defines foreign keys, composite unique constraints, and all 11 locked-down transactional RPCs", () => {
    expect(SELLIBOO_FULL_POSTGRES_SCHEMA_SQL).toContain(
      "REFERENCES public.profiles(id) ON DELETE CASCADE",
    );
    expect(SELLIBOO_FULL_POSTGRES_SCHEMA_SQL).toContain(
      "REFERENCES public.meta_ad_campaigns(id) ON DELETE CASCADE",
    );
    expect(SELLIBOO_FULL_POSTGRES_SCHEMA_SQL).toContain(
      "REFERENCES public.meta_ad_sets(id) ON DELETE CASCADE",
    );
    expect(SELLIBOO_FULL_POSTGRES_SCHEMA_SQL).toContain(
      "REFERENCES public.tenant_storefronts(slug) ON DELETE CASCADE",
    );
    expect(SELLIBOO_FULL_POSTGRES_SCHEMA_SQL).toContain(
      "REFERENCES public.platform_broadcasts(id) ON DELETE CASCADE",
    );
    expect(SELLIBOO_FULL_POSTGRES_SCHEMA_SQL).toContain(
      "REFERENCES public.webhook_queue_jobs(id) ON DELETE CASCADE",
    );
    expect(SELLIBOO_FULL_POSTGRES_SCHEMA_SQL).toContain("FOR UPDATE SKIP LOCKED");

    const rpcs = [
      "selliboo_tx_record_checkout_bundle",
      "selliboo_tx_increment_analytics",
      "selliboo_tx_adjust_credit_ledger",
      "selliboo_tx_create_ad_hierarchy",
      "selliboo_tx_delete_tenant_data",
      "selliboo_tx_enqueue_webhook_batch",
      "selliboo_tx_claim_webhook_job",
      "selliboo_tx_complete_webhook_job",
      "selliboo_tx_fail_webhook_job",
      "selliboo_tx_recover_expired_webhook_leases",
      "selliboo_tx_record_webhook_reject",
    ];
    for (const rpc of rpcs) {
      expect(SELLIBOO_FULL_POSTGRES_SCHEMA_SQL).toContain(
        `CREATE OR REPLACE FUNCTION public.${rpc}(`,
      );
      expect(SELLIBOO_FULL_POSTGRES_SCHEMA_SQL).toMatch(
        new RegExp(
          `REVOKE (?:ALL|EXECUTE) ON FUNCTION public\\.${rpc}\\([^)]*\\) FROM PUBLIC, anon, authenticated;`,
        ),
      );
      expect(SELLIBOO_FULL_POSTGRES_SCHEMA_SQL).toMatch(
        new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${rpc}\\([^)]*\\) TO service_role;`),
      );
    }
    expect(SELLIBOO_FULL_POSTGRES_SCHEMA_SQL).toContain("SECURITY DEFINER");
    expect(SELLIBOO_FULL_POSTGRES_SCHEMA_SQL).toContain("SET search_path = public");
  });

  it("is 100% idempotent when re-run against an existing v1 database and matches docs/*.sql", () => {
    const scripts = [
      {
        label: "full schema",
        sql: SELLIBOO_FULL_POSTGRES_SCHEMA_SQL,
        filePath: "docs/selliboo_enterprise_postgres_schema.sql",
      },
      {
        label: "webhook v1->v2 upgrade",
        sql: WEBHOOK_DURABILITY_UPGRADE_POSTGRES_SCHEMA_SQL,
        filePath: "docs/selliboo_webhook_durability_upgrade.sql",
      },
      {
        label: "customer identity v2->v3 upgrade",
        sql: CUSTOMER_IDENTITY_UPGRADE_POSTGRES_SCHEMA_SQL,
        filePath: "docs/selliboo_customer_identity_upgrade.sql",
      },
      {
        label: "mfa assurance upgrade",
        sql: MFA_ASSURANCE_UPGRADE_POSTGRES_SCHEMA_SQL,
        filePath: "docs/selliboo_mfa_assurance_upgrade.sql",
      },
    ];

    for (const { label, sql, filePath } of scripts) {
      expect(sql.match(/\bCREATE\s+TABLE\s+(?!IF\s+NOT\s+EXISTS\b)/gi) ?? [], label).toEqual([]);
      expect(
        sql.match(/\bCREATE\s+(?:UNIQUE\s+)?INDEX\s+(?!IF\s+NOT\s+EXISTS\b)/gi) ?? [],
        label,
      ).toEqual([]);
      expect(sql.match(/\bCREATE\s+FUNCTION\b/gi) ?? [], label).toEqual([]);
      expect(sql.match(/\bADD\s+COLUMN\s+(?!IF\s+NOT\s+EXISTS\b)/gi) ?? [], label).toEqual([]);
      expect((sql.match(/\$\$/g) ?? []).length % 2, `${label} balanced $$`).toBe(0);

      for (const m of sql.matchAll(
        /CREATE\s+POLICY\s+([a-zA-Z0-9_]+)\s+ON\s+(public\.[a-zA-Z0-9_]+)/gi,
      )) {
        const before = sql.slice(Math.max(0, (m.index ?? 0) - 300), m.index ?? 0);
        expect(
          before,
          `${label}: CREATE POLICY ${m[1]} ON ${m[2]} missing preceding DROP POLICY IF EXISTS`,
        ).toContain(`DROP POLICY IF EXISTS ${m[1]} ON ${m[2]};`);
      }

      for (const m of sql.matchAll(
        /CREATE\s+TRIGGER\s+([a-zA-Z0-9_]+)[\s\S]*?\bON\s+(public\.[a-zA-Z0-9_]+)/gi,
      )) {
        const before = sql.slice(Math.max(0, (m.index ?? 0) - 300), m.index ?? 0);
        expect(
          before,
          `${label}: CREATE TRIGGER ${m[1]} ON ${m[2]} missing preceding DROP TRIGGER IF EXISTS`,
        ).toContain(`DROP TRIGGER IF EXISTS ${m[1]} ON ${m[2]};`);
      }

      for (const m of sql.matchAll(
        /ALTER\s+TABLE\s+(public\.[a-zA-Z0-9_]+)\s+ADD\s+CONSTRAINT\s+([a-zA-Z0-9_]+)/gi,
      )) {
        const before = sql.slice(Math.max(0, (m.index ?? 0) - 300), m.index ?? 0);
        expect(
          before,
          `${label}: ADD CONSTRAINT ${m[2]} ON ${m[1]} missing preceding DROP CONSTRAINT IF EXISTS`,
        ).toMatch(new RegExp(`DROP\\s+CONSTRAINT\\s+IF\\s+EXISTS\\s+${m[2]}\\s*;`, "i"));
      }

      const onDisk = fs.readFileSync(path.resolve(process.cwd(), filePath), "utf8");
      expect(onDisk, `${filePath} out of sync with postgres-schema.server.ts`).toBe(sql);
    }

    expect(WEBHOOK_DURABILITY_UPGRADE_POSTGRES_SCHEMA_SQL).not.toContain(
      "CREATE TABLE IF NOT EXISTS public.tenant_storefronts",
    );
    expect(WEBHOOK_DURABILITY_UPGRADE_POSTGRES_SCHEMA_SQL).toContain(
      "CREATE TABLE IF NOT EXISTS public.webhook_inbox_receipts",
    );
    expect(WEBHOOK_DURABILITY_UPGRADE_POSTGRES_SCHEMA_SQL).toContain(
      "CREATE TABLE IF NOT EXISTS public.webhook_dead_letters",
    );
  });
});

describe("Optimistic concurrency control, encryption & strict mode", () => {
  const savedStrict = process.env["REQUIRE_POSTGRES_PERSISTENCE"];
  const savedEnc = process.env["META_TOKEN_ENCRYPTION_KEY"];

  afterEach(() => {
    if (savedStrict === undefined) delete process.env["REQUIRE_POSTGRES_PERSISTENCE"];
    else process.env["REQUIRE_POSTGRES_PERSISTENCE"] = savedStrict;
    if (savedEnc === undefined) delete process.env["META_TOKEN_ENCRYPTION_KEY"];
    else process.env["META_TOKEN_ENCRYPTION_KEY"] = savedEnc;
    resetPgProbeCache();
  });

  it("throws OptimisticLockError (409) when CAS version is stale", async () => {
    const fakeClient = {
      from: () => ({
        update: () => ({
          eq: function () {
            return this;
          },
          select: () => ({
            maybeSingle: async () => ({ data: null, error: null }),
          }),
        }),
      }),
    };

    await expect(
      casUpdateRow({
        client: fakeClient as never,
        table: "tenant_settings",
        match: { user_id: TENANT_A },
        expectedVersion: 2,
        patch: { business_name: "Stale Write" },
      }),
    ).rejects.toMatchObject({
      name: "OptimisticLockError",
      statusCode: 409,
    } satisfies Partial<OptimisticLockError>);
  });

  it("retries concurrent racing updates with zero lost updates", async () => {
    let sharedCounter = 0;
    let sharedVersion = 1;
    let firstRaceSimulated = false;

    const workerUpdate = (delta: number, delayFirstCommit: boolean) =>
      withOptimisticRetry(
        async () => {
          const observedValue = sharedCounter;
          const observedVersion = sharedVersion;
          if (delayFirstCommit && !firstRaceSimulated) {
            firstRaceSimulated = true;
            await new Promise((r) => setTimeout(r, 15));
          }
          if (observedVersion !== sharedVersion) {
            throw new OptimisticLockError("tenant_settings", TENANT_A, observedVersion);
          }
          sharedCounter = observedValue + delta;
          sharedVersion += 1;
          return { sharedCounter, sharedVersion };
        },
        { maxAttempts: 5, baseDelayMs: 2 },
      );

    await Promise.all([workerUpdate(10, true), workerUpdate(25, false)]);
    expect(sharedCounter).toBe(35);
    expect(sharedVersion).toBe(3);
  });

  it("encrypts and decrypts DB secrets with AES-256-GCM idempotently", () => {
    process.env["META_TOKEN_ENCRYPTION_KEY"] =
      "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    const plain = "EAAG_super_secret_meta_access_token_999";
    const enc = encryptDbSecret(plain);
    expect(enc).toMatch(/^enc:v1:/);
    expect(enc).not.toContain(plain);
    expect(encryptDbSecret(enc)).toBe(enc);
    expect(decryptDbSecret(enc)).toBe(plain);
  });

  it("blocks Storage JSON fallback with HTTP 503 when REQUIRE_POSTGRES_PERSISTENCE=true", () => {
    delete process.env["REQUIRE_POSTGRES_PERSISTENCE"];
    expect(isStrictPostgresRequired()).toBe(false);
    expect(() => assertStorageFallbackAllowed("tenant_storefronts")).not.toThrow();

    process.env["REQUIRE_POSTGRES_PERSISTENCE"] = "true";
    expect(isStrictPostgresRequired()).toBe(true);
    expect(() => assertStorageFallbackAllowed("tenant_storefronts")).toThrow(PostgresRequiredError);
    try {
      assertStorageFallbackAllowed("tenant_storefronts");
    } catch (err) {
      expect((err as PostgresRequiredError).statusCode).toBe(503);
    }
  });
});

describe("PostgreSQL-first routing & zero JSON blob writes", () => {
  const originalFetch = globalThis.fetch;
  const savedUrl = process.env["SUPABASE_URL"];
  const savedKey = process.env["SUPABASE_SERVICE_ROLE_KEY"];
  const savedEnc = process.env["META_TOKEN_ENCRYPTION_KEY"];
  const savedStrict = process.env["REQUIRE_POSTGRES_PERSISTENCE"];

  beforeEach(async () => {
    process.env["SUPABASE_URL"] = "https://pgtest.supabase.co";
    process.env["SUPABASE_SERVICE_ROLE_KEY"] = "test_service_role_secret_key_for_pg";
    process.env["META_TOKEN_ENCRYPTION_KEY"] =
      "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789";
    process.env["REQUIRE_POSTGRES_PERSISTENCE"] = "true";
    resetPgProbeCache();
    resetMetaStoreCache();
    await clearMetaStoreForTests();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (savedUrl === undefined) delete process.env["SUPABASE_URL"];
    else process.env["SUPABASE_URL"] = savedUrl;
    if (savedKey === undefined) delete process.env["SUPABASE_SERVICE_ROLE_KEY"];
    else process.env["SUPABASE_SERVICE_ROLE_KEY"] = savedKey;
    if (savedEnc === undefined) delete process.env["META_TOKEN_ENCRYPTION_KEY"];
    else process.env["META_TOKEN_ENCRYPTION_KEY"] = savedEnc;
    if (savedStrict === undefined) delete process.env["REQUIRE_POSTGRES_PERSISTENCE"];
    else process.env["REQUIRE_POSTGRES_PERSISTENCE"] = savedStrict;
    resetPgProbeCache();
    resetMetaStoreCache();
  });

  it("isolates Tenant A and Tenant B storefront, settings, and encrypted channel writes in Postgres with ZERO Storage JSON writes", async () => {
    const mock = createInMemoryPostgrestFetch();
    globalThis.fetch = mock.mockFetch as unknown as typeof fetch;

    const sfA: StorefrontSnapshot = {
      slug: "alpha-shop",
      userId: TENANT_A,
      businessName: "Alpha Boutique",
      businessType: "retail",
      headline: "Alpha headline",
      about: "Alpha about",
      whatsappPhone: "+2348011111111",
      deliveryNote: "Same day",
      published: true,
      products: [],
      sections: [],
      updatedAt: new Date().toISOString(),
    };
    const sfB: StorefrontSnapshot = {
      slug: "beta-shop",
      userId: TENANT_B,
      businessName: "Beta Gadgets",
      businessType: "retail",
      headline: "Beta headline",
      about: "Beta about",
      whatsappPhone: "+2348022222222",
      deliveryNote: "Next day",
      published: true,
      products: [],
      sections: [],
      updatedAt: new Date().toISOString(),
    };

    const [resA, resB] = await Promise.all([upsertStorefront(sfA), upsertStorefront(sfB)]);
    expect(resA.ok).toBe(true);
    expect(resB.ok).toBe(true);

    // Slug uniqueness conflict across tenants
    const conflict = await upsertStorefront({ ...sfB, slug: "alpha-shop" });
    expect(conflict.ok).toBe(false);

    // Tenant settings isolated & versioned
    await updateTenantSettingsWorkspace(TENANT_A, (cur) => ({
      ...cur,
      businessProfile: { ...cur.businessProfile, tagline: "Alpha Updated" },
    }));
    await updateTenantSettingsWorkspace(TENANT_B, (cur) => ({
      ...cur,
      businessProfile: { ...cur.businessProfile, tagline: "Beta Updated" },
    }));
    expect((await getTenantSettingsWorkspace(TENANT_A)).businessProfile.tagline).toBe(
      "Alpha Updated",
    );
    expect((await getTenantSettingsWorkspace(TENANT_B)).businessProfile.tagline).toBe(
      "Beta Updated",
    );
    expect((await getStorefrontBySlug("alpha-shop"))?.businessName).toBe("Alpha Boutique");

    // Channel secrets encrypted at rest in tenant_channel_configs
    const rawWaToken = "EAA_live_whatsapp_token_secret_123";
    await upsertTenantChannels(TENANT_A, (cur) => ({
      ...cur,
      whatsapp: {
        connected: true,
        connectionMode: "oauth",
        phoneNumberId: "pn_1001",
        wabaId: "waba_1001",
        displayPhone: "+2348011111111",
        accessToken: rawWaToken,
        updatedAt: new Date().toISOString(),
      },
    }));
    const rawDbRows = mock.db.get("tenant_channel_configs") ?? [];
    expect(rawDbRows.length).toBeGreaterThan(0);
    expect(JSON.stringify(rawDbRows)).not.toContain(rawWaToken);
    expect(String(rawDbRows[0]?.["encrypted_access_token"] ?? "")).toMatch(/^enc:v1:/);

    const hydratedCh = await getTenantChannels(TENANT_A);
    expect(hydratedCh?.whatsapp?.accessToken).toBe(rawWaToken);
    expect(mock.storageJsonWrites).toEqual([]);
  });

  it("writes enterprise settings and Meta vault/ad hierarchy to Postgres with ZERO Storage JSON writes", async () => {
    let adRpcInvoked = false;
    const mock = createInMemoryPostgrestFetch({
      rpcHandlers: {
        selliboo_tx_create_ad_hierarchy: (args, db) => {
          adRpcInvoked = true;
          const pushRow = (t: string, row: unknown) => {
            const list = db.get(t) ?? [];
            list.push({ ...(row as Record<string, unknown>), version: 1 });
            db.set(t, list);
          };
          pushRow("meta_ad_campaigns", args["p_campaign"]);
          pushRow("meta_ad_sets", args["p_ad_set"]);
          pushRow("meta_ads", args["p_ad"]);
          pushRow("meta_ad_actions", args["p_audit"]);
          return { ok: true };
        },
      },
    });
    globalThis.fetch = mock.mockFetch as unknown as typeof fetch;

    await updatePlatformGlobalSettings({ maintenanceMode: true }, "admin@selliboo.test");
    const settings = await getPlatformGlobalSettings();
    expect(settings.maintenanceMode).toBe(true);

    const secretMetaToken = "EAAB_meta_page_token_xyz";
    await storeMetaVaultToken({
      userId: TENANT_A,
      provider: "facebook_business",
      assetId: "pg_555",
      rawToken: secretMetaToken,
    });
    const vaultRows = mock.db.get("meta_token_vault") ?? [];
    expect(vaultRows.length).toBe(1);
    expect(JSON.stringify(vaultRows)).not.toContain(secretMetaToken);
    expect(
      await getMetaVaultToken({
        userId: TENANT_A,
        provider: "facebook_business",
        assetId: "pg_555",
      }),
    ).toBe(secretMetaToken);

    const created = await createPausedCampaignHierarchy({
      userId: TENANT_A,
      actorId: TENANT_A,
      actorEmail: "merchant@alpha.test",
      adAccountId: "act_9001",
      pageId: "pg_555",
      campaignName: "Launch Campaign",
      objective: "OUTCOME_SALES",
      specialAdCategories: [],
      dailyBudgetMinor: 500000,
      currency: "NGN",
      adSetName: "Lagos Broad",
      targetingSummary: "Lagos · 18-45",
      adName: "Hero Ad",
      headline: "Shop Now",
      primaryText: "Fresh drop available today",
      destinationUrl: "https://selliboo.com.ng/s/alpha-shop",
    });
    expect(adRpcInvoked).toBe(true);
    expect(created.campaign.status).toBe("PAUSED");

    const ws = await getAdsWorkspaceForUser(TENANT_A);
    expect(ws.campaigns.length).toBe(1);
    expect(ws.adSets.length).toBe(1);
    expect(ws.ads.length).toBe(1);
    expect(ws.audits.length).toBe(1);
    expect(mock.storageJsonWrites).toEqual([]);
  });

  it("supports idempotent Storage-to-Postgres dry-run & live backfill while skipping non-UUID synthetic records", async () => {
    const mock = createInMemoryPostgrestFetch();
    globalThis.fetch = mock.mockFetch as unknown as typeof fetch;

    const readiness = await getFullEnterpriseDatabaseReadiness();
    expect(readiness.postgresConfigured).toBe(true);
    expect(readiness.totalCount).toBe(88);
    expect(readiness.readyCount).toBe(88);
    expect(readiness.allReady).toBe(true);
    expect(readiness.strictMode).toBe(true);

    const sampleOverrides = {
      storefronts: {
        storefronts: {
          "alpha-shop": {
            slug: "alpha-shop",
            userId: TENANT_A,
            businessName: "Alpha Boutique",
            tagline: "",
            whatsappPhone: "+2348011111111",
            currency: "NGN",
            published: true,
            products: [],
            updatedAt: new Date().toISOString(),
          },
          "synthetic-shop": {
            slug: "synthetic-shop",
            userId: "u_non_uuid_test",
            businessName: "Skip Me",
            tagline: "",
            whatsappPhone: "",
            currency: "NGN",
            published: false,
            products: [],
            updatedAt: new Date().toISOString(),
          },
        },
        orders: [],
        inquiries: [],
        channels: {},
        inboxWorkspaces: {},
        settingsWorkspaces: {},
        ordersWorkspaces: {},
        paymentWorkspaces: {},
        customerWorkspaces: {},
        followUpsWorkspaces: {},
        catalogWorkspaces: {},
        insightsWorkspaces: {},
        socialLeadsWorkspaces: {},
        socialContentWorkspaces: {},
        analyticsWorkspaces: {},
        abandonedBags: {},
        mediaIndex: {},
        catalogMediaIndex: {},
      },
      enterprise: {
        globalSettings: {
          maintenanceMode: false,
          maintenanceMessage: "",
          disableNewSignups: false,
          pauseAiAutoReplies: false,
          pauseSocialPublishing: false,
          pausePaystackCheckouts: false,
          whatsappWebhooksEnabled: true,
          metaWebhooksEnabled: true,
          tiktokWebhooksEnabled: true,
          updatedAt: new Date().toISOString(),
        },
      },
    };

    const dry = await migrateLegacyStorageToPostgres({ dryRun: true, overrides: sampleOverrides });
    expect(dry.available).toBe(true);
    expect(dry.dryRun).toBe(true);
    expect(dry.skippedNonUuidRows).toBeGreaterThanOrEqual(1);
    expect((mock.db.get("tenant_storefronts") ?? []).length).toBe(0);

    const run1 = await migrateLegacyStorageToPostgres({
      dryRun: false,
      overrides: sampleOverrides,
    });
    expect(run1.available).toBe(true);
    expect(run1.errors).toEqual([]);
    expect((mock.db.get("tenant_storefronts") ?? []).length).toBe(1);

    // Re-running backfill is idempotent (no duplicate rows)
    const run2 = await migrateLegacyStorageToPostgres({
      dryRun: false,
      overrides: sampleOverrides,
    });
    expect(run2.available).toBe(true);
    expect(run2.errors).toEqual([]);
    expect((mock.db.get("tenant_storefronts") ?? []).length).toBe(1);
    expect(mock.storageJsonWrites).toEqual([]);
  });

  it("queries and acknowledges storefront_pending_orders and storefront_pending_inquiries via acked column", async () => {
    const mock = createInMemoryPostgrestFetch();
    globalThis.fetch = mock.mockFetch as unknown as typeof fetch;

    const {
      pgAckPendingItemsForUser,
      pgAddPendingInquiry,
      pgAddPendingOrder,
      pgGetPendingItemsForUser,
      pgMarkPendingOrderPaid,
    } = await import("../server/storefront-pg-repo.server");

    await expect(
      pgAddPendingOrder({
        id: "ord-pending-1",
        slug: "alpha-shop",
        userId: TENANT_A,
        orderNumber: 1001,
        customerName: "Ada",
        customerPhone: "+2348012345678",
        deliveryAddress: "Lagos",
        itemsSummary: "1x Dress",
        total: 15000,
        status: "awaiting",
        channel: "Website · Paystack",
        paymentReference: "PAY-REF-1",
        createdAt: new Date().toISOString(),
        syncedToSupabase: false,
      }),
    ).resolves.toBe(true);

    await expect(
      pgAddPendingInquiry({
        id: "inq-pending-1",
        slug: "alpha-shop",
        userId: TENANT_A,
        customerName: "Ada",
        customerPhone: "+2348012345678",
        channel: "Storefront",
        sectionTitle: "Contact",
        body: "Is this available?",
        createdAt: new Date().toISOString(),
        syncedToSupabase: false,
      }),
    ).resolves.toBe(true);

    const unsynced = await pgGetPendingItemsForUser(TENANT_A, false);
    expect(unsynced.handled).toBe(true);
    expect(unsynced.orders.map((o) => o.id)).toEqual(["ord-pending-1"]);
    expect(unsynced.inquiries.map((i) => i.id)).toEqual(["inq-pending-1"]);
    expect(unsynced.orders[0]?.syncedToSupabase).toBe(false);
    expect(unsynced.inquiries[0]?.syncedToSupabase).toBe(false);

    await expect(
      pgAckPendingItemsForUser(TENANT_A, ["ord-pending-1"], ["inq-pending-1"]),
    ).resolves.toBe(true);

    const afterAckUnsynced = await pgGetPendingItemsForUser(TENANT_A, false);
    expect(afterAckUnsynced.orders).toEqual([]);
    expect(afterAckUnsynced.inquiries).toEqual([]);

    const afterAckAll = await pgGetPendingItemsForUser(TENANT_A, true);
    expect(afterAckAll.orders[0]?.syncedToSupabase).toBe(true);
    expect(afterAckAll.inquiries[0]?.syncedToSupabase).toBe(true);

    await expect(
      pgMarkPendingOrderPaid({
        ...afterAckAll.orders[0]!,
        status: "paid",
        syncedToSupabase: false,
      }),
    ).resolves.toBe(true);

    const afterPaidUnsynced = await pgGetPendingItemsForUser(TENANT_A, false);
    expect(afterPaidUnsynced.orders[0]?.status).toBe("paid");
    expect(afterPaidUnsynced.orders[0]?.syncedToSupabase).toBe(false);

    expect(mock.restCalls.some((c) => c.url.includes("synced_to_supabase"))).toBe(false);
    const pendingOrderRows = mock.db.get("storefront_pending_orders") ?? [];
    expect("synced_to_supabase" in (pendingOrderRows[0] ?? {})).toBe(false);
    expect(pendingOrderRows[0]?.["acked"]).toBe(false);
  });
});
