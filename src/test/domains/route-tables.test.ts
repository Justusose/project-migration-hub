import { describe, expect, it } from "vitest";
import { dispatch, matchRoute, route, type RouteDef } from "@/server/http/router";

const DOMAINS = ["ai", "channels", "documents", "inbox", "orders", "payments", "settings", "storefront", "webhooks"] as const;

async function tableFor(domain: (typeof DOMAINS)[number]): Promise<RouteDef[]> {
  const mod = (await import(`../../server/domains/${domain}/routes.ts`)) as Record<string, unknown>;
  const value = Object.values(mod)[0] as readonly RouteDef[] | readonly (readonly RouteDef[])[];
  return (value as unknown[]).flat() as RouteDef[];
}

const sample = (p: string | RegExp) => (typeof p === "string" ? p : p.source.replace(/^\^/, "").replace(/\$$/, "").replace(/\\\//g, "/").replace(/\(\[\^\/\]\+\)/g, "x").replace(/\(([\w-]+)(?:\|[\w-]+)*\)/g, "$1"));
const first = (m: RouteDef["method"]) => (Array.isArray(m) ? m[0] : m) as string;

describe("router", () => {
  it("matches string and pattern routes and decodes params", () => {
    const routes = [
      route({ method: "GET", path: "/api/a", guard: "public", handler: () => new Response("a") }),
      route({ method: ["GET", "HEAD"], path: /^\/api\/b\/([^/]+)$/, guard: "public", handler: () => new Response("b") }),
    ];
    expect(matchRoute(routes, "GET", "/api/a")?.params).toEqual([]);
    expect(matchRoute(routes, "HEAD", "/api/b/hello%20x")?.params).toEqual(["hello x"]);
    expect(matchRoute(routes, "POST", "/api/a")).toBeNull();
  });

  it("rejects a user route without a bearer token before the handler runs", async () => {
    let ran = false;
    const routes = [route({ method: "GET", path: "/api/x", guard: "user", handler: () => { ran = true; return new Response("ok"); } })];
    const res = await dispatch(routes, new Request("https://t/api/x"));
    expect(res?.status).toBe(401);
    expect(ran).toBe(false);
  });
});

describe.each(DOMAINS)("%s domain route table", (domain) => {
  it("declares a guard on every route, and private routes refuse anonymous callers", async () => {
    const routes = await tableFor(domain);
    expect(routes.length).toBeGreaterThan(0);
    for (const r of routes) {
      expect(["public", "user", "signed"]).toContain(r.guard);
      if (r.guard !== "user") continue;
      const res = await dispatch([r], new Request(`https://selliboo.test${sample(r.path)}`, { method: first(r.method) }));
      expect({ path: String(r.path), status: res?.status }).toEqual({ path: String(r.path), status: 401 });
    }
  });

  it("only exposes webhooks as signed and keeps merchant areas private", async () => {
    for (const r of await tableFor(domain)) {
      const p = sample(r.path);
      if (p.startsWith("/api/webhooks/")) expect(r.guard).toBe("signed");
      if (/^\/api\/(settings|orders|inbox|whatsapp|payments\/(?!verify$))/.test(p)) expect(r.guard).toBe("user");
    }
  });
});
