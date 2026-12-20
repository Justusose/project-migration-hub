import { afterEach, describe, expect, it } from "vitest";
import {
  createMemoryRateLimitStore,
  enforceRateLimits,
  setRateLimitStoreForTests,
} from "@/server/rate-limit.server";
import { aiDailyQuotaFor, providerForUrl, rateLimitPolicyFor } from "@/lib/rate-limit-policy";

const req = (path: string, method = "GET", ip = "1.2.3.4", headers: Record<string, string> = {}) =>
  new Request(`https://selliboo.test${path}`, { method, headers: { "x-forwarded-for": ip, ...headers } });

function token(sub: string) {
  const b = (o: object) => btoa(JSON.stringify(o)).replace(/=+$/, "");
  return `Bearer ${b({ alg: "none" })}.${b({ sub })}.sig`;
}

afterEach(() => setRateLimitStoreForTests(null));

describe("distributed rate limiting", () => {
  it("two app instances share one counter", async () => {
    // One shared store stands in for PostgreSQL; alternate calls simulate different instances.
    setRateLimitStoreForTests(createMemoryRateLimitStore());
    const results = await Promise.all(
      Array.from({ length: 20 }, () => enforceRateLimits(req("/api/storefront/myshop/checkout", "POST"))),
    );
    const blocked = results.filter((r) => r?.status === 429);
    expect(results.length - blocked.length).toBe(15);
    expect(blocked.length).toBe(5);
  });

  it("returns a standard 429 with retry guidance", async () => {
    setRateLimitStoreForTests(createMemoryRateLimitStore());
    let res: Response | null = null;
    for (let i = 0; i < 31; i++) res = await enforceRateLimits(req("/api/oauth/meta/start"));
    expect(res?.status).toBe(429);
    expect(Number(res?.headers.get("retry-after"))).toBeGreaterThan(0);
    const body = (await res!.json()) as { code: string; retryAfterSeconds: number };
    expect(body.code).toBe("RATE_LIMITED");
    expect(body.retryAfterSeconds).toBeGreaterThan(0);
  });

  it("limits verified users independently of IP", async () => {
    setRateLimitStoreForTests(createMemoryRateLimitStore());
    const user = "11111111-1111-4111-8111-111111111111";
    const out: number[] = [];
    for (let i = 0; i < 16; i++) {
      const r = await enforceRateLimits(
        req("/api/ai/generate-section", "POST", `10.0.0.${i}`, { authorization: token(user) }),
        { verifyUserId: async () => user },
      );
      out.push(r?.status ?? 200);
    }
    expect(out.filter((s) => s === 429).length).toBe(1);
  });

  it("ignores unverified forged bearer sub claims so attackers cannot lock out a victim merchant", async () => {
    setRateLimitStoreForTests(createMemoryRateLimitStore());
    const victim = "33333333-3333-4333-8333-333333333333";
    let planLookups = 0;
    let customLimitLookups = 0;
    for (let i = 0; i < 25; i++) {
      await enforceRateLimits(
        req("/api/ai/generate-section", "POST", `198.51.100.${i}`, { authorization: token(victim) }),
        {
          verifyUserId: async () => null, // forged/invalid token
          planForUser: async () => {
            planLookups += 1;
            return "free";
          },
          merchantLimitsForUser: async () => {
            customLimitLookups += 1;
            return [{ id: "m1", policy: "all", period: "daily", max_requests: 1, active: true }];
          },
        },
      );
    }
    expect(planLookups).toBe(0);
    expect(customLimitLookups).toBe(0);

    // Victim with a genuinely verified session still succeeds immediately
    const victimRes = await enforceRateLimits(
      req("/api/ai/generate-section", "POST", "203.0.113.5", { authorization: token(victim) }),
      {
        verifyUserId: async () => victim,
        planForUser: async () => "free",
        merchantLimitsForUser: async () => [
          { id: "m1", policy: "all", period: "daily", max_requests: 1, active: true },
        ],
      },
    );
    expect(victimRes).toBeNull();
  });

  it("enforces the plan's daily AI quota", async () => {
    let now = 0;
    setRateLimitStoreForTests(createMemoryRateLimitStore(() => now));
    const user = "22222222-2222-4222-8222-222222222222";
    let last: Response | null = null;
    for (let i = 0; i < 21; i++) {
      now += 61_000; // new minute each call so only the daily quota applies
      last = await enforceRateLimits(req("/api/ai/generate-section", "POST", "9.9.9.9", { authorization: token(user) }), {
        verifyUserId: async () => user,
        planForUser: async () => "free",
      });
    }
    expect(last?.status).toBe(429);
    expect(((await last!.json()) as { policy: string }).policy).toBe("ai_quota");
    expect(aiDailyQuotaFor("pro").limit).toBeGreaterThan(aiDailyQuotaFor("free").limit);
  });

  it("fails closed for sensitive areas when the counter is down", async () => {
    setRateLimitStoreForTests({ hit: async () => { throw new Error("down"); } });
    expect((await enforceRateLimits(req("/api/payments/verify")))?.status).toBe(503);
    expect(await enforceRateLimits(req("/api/storefront/myshop"))).toBeNull();
  });

  it("never limits signed webhooks and recognises provider hosts", () => {
    expect(rateLimitPolicyFor("POST", "/api/webhooks/meta")).toBeNull();
    expect(providerForUrl("https://graph.facebook.com/v19.0/me")).toBe("meta");
    expect(providerForUrl("https://open.tiktokapis.com/v2/user/info/")).toBe("tiktok");
    expect(providerForUrl("https://api.paystack.co/x")).toBeNull();
  });
});

describe("per-merchant custom limits", () => {
  it("applies 'all' and matching-category limits, skips paused ones", async () => {
    const { merchantLimitsFor } = await import("@/lib/rate-limit-policy");
    const limits = [
      { id: "1", policy: "all", period: "daily", max_requests: 5, active: true },
      { id: "2", policy: "ai", period: "weekly", max_requests: 5, active: true },
      { id: "3", policy: "payments", period: "monthly", max_requests: 5, active: true },
      { id: "4", policy: "ai", period: "monthly", max_requests: 5, active: false },
    ] as const;
    expect(merchantLimitsFor([...limits], "ai").map((l) => l.id)).toEqual(["1", "2"]);
  });
});

describe("per-merchant daily limit enforcement", () => {
  it("blocks the merchant after their daily cap, from any IP", async () => {
    setRateLimitStoreForTests(createMemoryRateLimitStore());
    const user = "11111111-1111-4111-8111-111111111111";
    const deps = {
      verifyUserId: async () => user,
      merchantLimitsForUser: async () => [
        { id: "x", policy: "all" as const, period: "daily" as const, max_requests: 3, active: true },
      ],
    };
    const statuses: (number | null)[] = [];
    for (let i = 0; i < 4; i++) {
      const r = await enforceRateLimits(
        req("/api/orders", "GET", `10.0.0.${i}`, { authorization: token("11111111-1111-4111-8111-111111111111") }),
        deps,
      );
      statuses.push(r ? r.status : null);
    }
    expect(statuses).toEqual([null, null, null, 429]);
  });
});
