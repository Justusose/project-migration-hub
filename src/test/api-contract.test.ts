/**
 * API contract snapshot: every gateway route, called without a session and with a malformed body,
 * must keep its status code, error code and response shape across backend refactors.
 * Regenerate deliberately with UPDATE_API_CONTRACT=1 when a contract change is intended.
 */
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { handleApiRequest } from "../server/api.server";

type RouteSpec = { method: string; path: string };
type Shape = { status: number | null; code: string | null; keys: string[]; type: string };

const ROUTES: RouteSpec[] = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures/api-routes.json"), "utf8"));
const SNAPSHOT = path.join(__dirname, "fixtures/api-contract.json");
const originalFetch = globalThis.fetch;

beforeAll(() => {
  // No real network: every outbound call looks like an unauthorized upstream.
  globalThis.fetch = vi.fn(async () =>
    new Response(JSON.stringify({ error: "offline" }), { status: 401, headers: { "content-type": "application/json" } }),
  ) as typeof fetch;
});
afterAll(() => {
  globalThis.fetch = originalFetch;
});

async function shapeOf(r: RouteSpec): Promise<Shape> {
  const init: RequestInit = { method: r.method, headers: { "x-forwarded-for": "203.0.113.9" } };
  if (r.method !== "GET" && r.method !== "HEAD") {
    init.body = "{not-json";
    (init.headers as Record<string, string>)["content-type"] = "application/json";
  }
  let res: Response | null;
  try {
    res = await handleApiRequest(new Request(`https://selliboo.test${r.path}`, init));
  } catch {
    return { status: -1, code: null, keys: [], type: "throws" };
  }
  if (!res) return { status: null, code: null, keys: [], type: "unhandled" };
  const type = (res.headers.get("content-type") ?? "").split(";")[0] ?? "";
  let code: string | null = null;
  let keys: string[] = [];
  if (type === "application/json") {
    try {
      const j = (await res.json()) as Record<string, unknown>;
      code = typeof j["code"] === "string" ? (j["code"] as string) : null;
      keys = Object.keys(j).sort();
    } catch {
      /* non-JSON body */
    }
  }
  return { status: res.status, code, keys, type };
}

describe("API contract (unauthenticated + malformed input)", () => {
  it("matches the recorded contract for every route", async () => {
    const actual: Record<string, Shape> = {};
    for (const r of ROUTES) actual[`${r.method} ${r.path}`] = await shapeOf(r);
    if (process.env["UPDATE_API_CONTRACT"] === "1" || !fs.existsSync(SNAPSHOT)) {
      fs.writeFileSync(SNAPSHOT, JSON.stringify(actual, null, 1) + "\n");
    }
    const expected = JSON.parse(fs.readFileSync(SNAPSHOT, "utf8")) as Record<string, Shape>;
    expect(Object.keys(actual).sort()).toEqual(Object.keys(expected).sort());
    for (const k of Object.keys(expected)) expect({ route: k, ...actual[k] }).toEqual({ route: k, ...expected[k] });
  }, 120_000);

  it("never serves a private route to an anonymous caller", async () => {
    const PUBLIC = /^\/api\/(health|public|webhooks|oauth|auth\/tiktok\/callback|storefront\/sample-x|documents\/sample-x|payments\/verify$|platform\/(plans|status)|internal)/;
    for (const r of ROUTES) {
      if (PUBLIC.test(r.path)) continue;
      const s = await shapeOf(r);
      expect({ route: `${r.method} ${r.path}`, ok: s.status !== null && s.status >= 400 }).toEqual({ route: `${r.method} ${r.path}`, ok: true });
    }
  }, 120_000);
});
