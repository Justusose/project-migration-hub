import { afterEach, describe, expect, it } from "vitest";
import { attachSubdomainStorefrontHeader } from "@/server";
import { handleApiRequest } from "@/server/api.server";
import { getPlatformGlobalSettings } from "@/server/enterprise-store.server";
import { PostgresRequiredError, getPgAdminConfig, getResolvedSupabaseUrl, resetPgProbeCache } from "@/server/postgres-db.server";
import { getSupabasePublicConfig, getUserScopedSupabaseClient, verifyRawSupabaseUser } from "@/server/shared/auth.server";
import { fetchAllRowsPaged } from "@/server/shared/query.server";
import { getSupabaseAdminConfig } from "@/server/storefront-store.server";

const ENV_KEYS = [
  "SUPABASE_URL",
  "VITE_SUPABASE_URL",
  "SUPABASE_PUBLISHABLE_KEY",
  "VITE_SUPABASE_PUBLISHABLE_KEY",
  "SUPABASE_SERVICE_ROLE_KEY",
  "REQUIRE_POSTGRES_PERSISTENCE",
] as const;

const savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = savedEnv[key];
    }
  }
});

describe("security hardening checks", () => {
  it("strips spoofed x-selliboo-store-slug and x-oja-store-slug headers on *.vercel.app and preview hosts", async () => {
    for (const host of ["oja-mvp-app.vercel.app", "localhost:3000", "demo.run.app"]) {
      const incoming = new Request(`https://${host}/products`, {
        headers: {
          host,
          "x-selliboo-store-slug": "victim-shop",
          "x-oja-store-slug": "legacy-victim-shop",
          "x-keep-me": "ok",
        },
      });
      const out = await attachSubdomainStorefrontHeader(incoming);
      expect(out.headers.get("x-selliboo-store-slug")).toBeNull();
      expect(out.headers.get("x-oja-store-slug")).toBeNull();
      expect(out.headers.get("x-keep-me")).toBe("ok");
    }
  });

  it("strips spoofed storefront slug headers on /api/ paths too", async () => {
    const incoming = new Request("https://www.selliboo.com.ng/api/orders/workspace", {
      headers: {
        host: "www.selliboo.com.ng",
        "x-selliboo-store-slug": "spoofed",
        "x-oja-store-slug": "spoofed-legacy",
      },
    });
    const out = await attachSubdomainStorefrontHeader(incoming);
    expect(out.headers.get("x-selliboo-store-slug")).toBeNull();
    expect(out.headers.get("x-oja-store-slug")).toBeNull();
  });

  it("fails closed when Supabase env vars are missing instead of falling back to hardcoded production values", async () => {
    delete process.env["SUPABASE_URL"];
    delete process.env["VITE_SUPABASE_URL"];
    delete process.env["SUPABASE_PUBLISHABLE_KEY"];
    delete process.env["VITE_SUPABASE_PUBLISHABLE_KEY"];
    process.env["SUPABASE_SERVICE_ROLE_KEY"] = "test-service-key-without-url";

    expect(getResolvedSupabaseUrl()).toBe("");
    expect(getPgAdminConfig()).toBeNull();
    expect(getSupabaseAdminConfig()).toBeNull();
    expect(getSupabasePublicConfig()).toEqual({ url: "", key: "" });

    const req = new Request("https://example.test/api/orders/workspace", {
      headers: { authorization: "Bearer some.jwt.token" },
    });
    expect(getUserScopedSupabaseClient(req)).toBeNull();
    expect(await verifyRawSupabaseUser(req)).toBeNull();
  });

  it("pages past the 1,000-row PostgREST cap and reports truncation accurately", async () => {
    const totalRows = 2350;
    const all = Array.from({ length: totalRows }, (_, i) => ({ id: i + 1 }));
    const res = await fetchAllRowsPaged(() => ({
      range: async (from: number, to: number) => ({
        data: all.slice(from, to + 1),
        error: null,
      }),
    }));
    expect(res.error).toBeNull();
    expect(res.truncated).toBe(false);
    expect(res.data).toHaveLength(totalRows);

    const capped = await fetchAllRowsPaged(
      () => ({
        range: async (from: number, to: number) => ({
          data: Array.from({ length: to - from + 1 }, (_, i) => ({ id: from + i + 1 })),
          error: null,
        }),
      }),
      { pageSize: 500, maxRows: 1200 },
    );
    expect(capped.truncated).toBe(true);
    expect(capped.data).toHaveLength(1200);
  });

  it("serves default plans on GET /api/platform/plans when Postgres is unavailable while keeping other routes fail-closed", async () => {
    delete process.env["SUPABASE_URL"];
    delete process.env["VITE_SUPABASE_URL"];
    delete process.env["SUPABASE_SERVICE_ROLE_KEY"];
    process.env["REQUIRE_POSTGRES_PERSISTENCE"] = "true";
    resetPgProbeCache();

    const plansRes = await handleApiRequest(new Request("https://example.test/api/platform/plans"));
    expect(plansRes?.status).toBe(200);
    const body = (await plansRes?.json()) as {
      plans: unknown[];
      topupPacks: unknown[];
      activePromoCount: number;
      updatedAt: string;
    };
    expect(Array.isArray(body.plans)).toBe(true);
    expect(body.plans.length).toBeGreaterThanOrEqual(4);
    expect(Array.isArray(body.topupPacks)).toBe(true);
    expect(body.activePromoCount).toBe(0);
    expect(typeof body.updatedAt).toBe("string");

    await expect(getPlatformGlobalSettings()).rejects.toBeInstanceOf(PostgresRequiredError);

    const statusRes = await handleApiRequest(new Request("https://example.test/api/platform/status"));
    expect(statusRes?.status).toBe(503);
    const errBody = (await statusRes?.json()) as { code?: string };
    expect(errBody.code).toBe("DATABASE_UNAVAILABLE");
  });
});
