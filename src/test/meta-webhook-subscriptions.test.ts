import crypto from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildWebhookCallbackRegistry,
  computeSubscriptionBackoffMs,
  computeSubscriptionDrift,
  evaluateConnectionWebhookReadiness,
  isTransientMetaWebhookError,
  parseSubscribedAppsReadback,
  resolveWebhookSubscriptionSpec,
} from "../lib/meta-webhook-subscriptions";
import { handleApiRequest } from "../server/api.server";
import {
  clearMetaStoreForTests,
  getMetaSubscriptionRecord,
  getTenantMetaConnectionsOverview,
  resetMetaStoreCache,
} from "../server/meta-platform.server";
import {
  buildTenantMetaWebhookHealthReport,
  ensureMetaAssetWebhookSubscription,
  safeUnsubscribeMetaAssetOnDisconnect,
} from "../server/meta-webhook-lifecycle.server";
import { getTenantChannels, upsertTenantChannels } from "../server/storefront-store.server";

const ENV_KEYS = [
  "META_APP_ID",
  "META_APP_SECRET",
  "META_VERIFY_TOKEN",
  "INSTAGRAM_APP_ID",
  "INSTAGRAM_APP_SECRET",
  "INSTAGRAM_VERIFY_TOKEN",
  "WHATSAPP_VERIFY_TOKEN",
  "WHATSAPP_APP_SECRET",
  "META_FEATURE_PAGE_MENTIONS_APPROVED",
  "META_TOKEN_ENCRYPTION_KEY",
  "SESSION_SECRET",
] as const;

const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
for (const k of ENV_KEYS) savedEnv[k] = process.env[k];

const originalFetch = globalThis.fetch;
const NOW_ISO = "2026-12-06T00:00:00.000Z";

function signMetaPayload(rawBody: string, secret: string): string {
  return `sha256=${crypto.createHmac("sha256", secret).update(rawBody).digest("hex")}`;
}

function makeAuthRequest(url: string, init?: RequestInit, token = "test-jwt"): Request {
  const headers = new Headers(init?.headers);
  headers.set("Authorization", `Bearer ${token}`);
  if (init?.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  return new Request(url, { ...init, headers });
}

async function callApi(request: Request): Promise<Response> {
  const res = await handleApiRequest(request);
  if (!res) {
    throw new Error(`Expected Response from handleApiRequest for ${request.method} ${request.url}`);
  }
  return res;
}

function mockSupabaseForUser(userId: string) {
  return (url: string): Response | null => {
    if (url.includes("/auth/v1/user")) {
      return new Response(JSON.stringify({ id: userId, email: `${userId}@selliboo.test` }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url.includes("/rest/v1/")) {
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return null;
  };
}

function uniqueUser(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

beforeEach(async () => {
  await clearMetaStoreForTests();
  for (const k of ENV_KEYS) delete process.env[k];
  process.env["META_APP_ID"] = "111222333444555";
  process.env["META_APP_SECRET"] = "test-meta-app-secret-p04-never-leak";
  process.env["META_VERIFY_TOKEN"] = "test-meta-verify-token-p04";
  process.env["INSTAGRAM_APP_ID"] = "666777888999000";
  process.env["INSTAGRAM_APP_SECRET"] = "test-ig-app-secret-p04-never-leak";
  process.env["INSTAGRAM_VERIFY_TOKEN"] = "test-ig-verify-token-p04";
  process.env["WHATSAPP_VERIFY_TOKEN"] = "test-wa-verify-token-p04";
  process.env["WHATSAPP_APP_SECRET"] = "test-wa-app-secret-p04-never-leak";
  process.env["SESSION_SECRET"] = "test-session-secret-p04-key";
  process.env["META_TOKEN_ENCRYPTION_KEY"] = "test-encryption-key-p04-32bytes!";
});

afterEach(async () => {
  vi.useRealTimers();
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
  resetMetaStoreCache();
  await clearMetaStoreForTests();
  for (const k of ENV_KEYS) {
    const val = savedEnv[k];
    if (val === undefined) delete process.env[k];
    else process.env[k] = val;
  }
});

describe("P04.1 — Unit: host, target, allowlisted field mapping, idempotency & challenge validation", () => {
  it("resolves facebook_page spec on graph.facebook.com and gates leadgen & mention strictly", () => {
    const basic = resolveWebhookSubscriptionSpec({
      assetType: "facebook_page",
      assetId: "pg_1001",
      grantedScopes: [
        "pages_show_list",
        "pages_read_engagement",
        "pages_messaging",
        "pages_manage_metadata",
      ],
      requestedFields: [
        "messages",
        "messaging_postbacks",
        "feed",
        "leadgen",
        "mention",
        "invalid_evt",
      ],
    });
    expect(basic.host).toBe("https://graph.facebook.com");
    expect(basic.targetId).toBe("pg_1001");
    expect(basic.transport).toBe("json_body");
    expect(basic.endpointUrl).toBe("https://graph.facebook.com/v21.0/pg_1001/subscribed_apps");
    expect(basic.postUrl).toBe("https://graph.facebook.com/v21.0/pg_1001/subscribed_apps");
    expect(basic.desiredFields).toEqual(["messages", "messaging_postbacks", "feed"]);
    expect(basic.rejectedFields.map((r) => r.field)).toEqual(["leadgen", "mention", "invalid_evt"]);
    expect(basic.missingScopes).toEqual([]);

    const withFeatures = resolveWebhookSubscriptionSpec({
      assetType: "facebook_page",
      assetId: "pg_1001",
      grantedScopes: [
        "pages_manage_metadata",
        "pages_messaging",
        "pages_read_engagement",
        "pages_manage_engagement",
        "leads_retrieval",
      ],
      enableLeadgen: true,
      enablePageMentions: true,
    });
    expect(withFeatures.desiredFields).toEqual([
      "messages",
      "messaging_postbacks",
      "feed",
      "leadgen",
      "mention",
    ]);
    expect(withFeatures.rejectedFields).toEqual([]);
  });

  it("resolves instagram_via_meta (graph.facebook.com) and instagram_direct (graph.instagram.com) without unsupported fields", () => {
    const igMeta = resolveWebhookSubscriptionSpec({
      assetType: "instagram_account",
      provider: "instagram_via_meta",
      assetId: "17841400999",
      grantedScopes: ["instagram_basic", "instagram_manage_messages", "instagram_manage_comments"],
      requestedFields: ["messages", "comments", "feed", "leadgen", "foo_unsupported"],
    });
    expect(igMeta.providerKey).toBe("instagram_via_meta");
    expect(igMeta.host).toBe("https://graph.facebook.com");
    expect(igMeta.targetId).toBe("17841400999");
    expect(igMeta.transport).toBe("query_param");
    expect(igMeta.postUrl).toBe(
      "https://graph.facebook.com/v21.0/17841400999/subscribed_apps?subscribed_fields=messages%2Ccomments",
    );
    expect(igMeta.desiredFields).toEqual(["messages", "comments"]);
    expect(igMeta.rejectedFields.map((r) => r.field)).toEqual([
      "feed",
      "leadgen",
      "foo_unsupported",
    ]);

    const igDirect = resolveWebhookSubscriptionSpec({
      assetType: "instagram_account",
      provider: "instagram_login",
      assetId: "2500888111",
      grantedScopes: [
        "instagram_business_basic",
        "instagram_business_manage_messages",
        "instagram_business_manage_comments",
      ],
      requestedFields: ["messages", "comments", "feed", "story_insights", "bogus_field"],
    });
    expect(igDirect.providerKey).toBe("instagram_direct");
    expect(igDirect.host).toBe("https://graph.instagram.com");
    expect(igDirect.targetId).toBe("2500888111");
    expect(igDirect.transport).toBe("query_param");
    expect(igDirect.postUrl).toBe(
      "https://graph.instagram.com/v21.0/2500888111/subscribed_apps?subscribed_fields=messages%2Ccomments",
    );
    expect(igDirect.desiredFields).toEqual(["messages", "comments"]);
    expect(igDirect.rejectedFields.map((r) => r.field)).toEqual([
      "feed",
      "story_insights",
      "bogus_field",
    ]);
  });

  it("targets wabaId (not phoneNumberId) for whatsapp_waba and adds coexistence fields only when enabled", () => {
    const standard = resolveWebhookSubscriptionSpec({
      assetType: "whatsapp_waba",
      assetId: "phone_9001",
      wabaId: "waba_7001",
      coexistenceMode: false,
    });
    expect(standard.host).toBe("https://graph.facebook.com");
    expect(standard.targetId).toBe("waba_7001");
    expect(standard.endpointUrl).toBe("https://graph.facebook.com/v21.0/waba_7001/subscribed_apps");
    expect(standard.transport).toBe("waba_app_only");
    expect(standard.desiredFields).not.toContain("smb_message_echoes");
    expect(standard.desiredFields).not.toContain("history");

    const coex = resolveWebhookSubscriptionSpec({
      assetType: "whatsapp_waba",
      assetId: "phone_9001",
      wabaId: "waba_7001",
      coexistenceMode: true,
    });
    expect(coex.desiredFields).toContain("smb_message_echoes");
    expect(coex.desiredFields).toContain("smb_app_state_sync");
    expect(coex.desiredFields).toContain("history");
  });

  it("parses both Page/IG and WABA subscribed_apps readback and isolates unrelated third-party apps", () => {
    const pageReadback = parseSubscribedAppsReadback(
      {
        data: [
          { id: "999888777", name: "Other CRM App", subscribed_fields: ["feed", "leadgen"] },
          {
            id: "111222333444555",
            name: "Selliboo",
            subscribed_fields: ["messages", "messaging_postbacks"],
          },
        ],
      },
      "111222333444555",
    );
    expect(pageReadback.readbackSupported).toBe(true);
    expect(pageReadback.appSubscribed).toBe(true);
    expect(pageReadback.actualFields).toEqual(["messages", "messaging_postbacks"]);
    expect(pageReadback.otherApps).toEqual([{ id: "999888777", name: "Other CRM App" }]);

    const drift = computeSubscriptionDrift({
      desiredFields: ["messages", "messaging_postbacks", "feed"],
      actualFields: pageReadback.actualFields,
      appSubscribed: pageReadback.appSubscribed,
      readbackSupported: true,
      supportsFieldMutation: true,
    });
    expect(drift.drifted).toBe(true);
    expect(drift.missingFields).toEqual(["feed"]);
    expect(drift.needsSubscribe).toBe(true);

    const wabaReadback = parseSubscribedAppsReadback(
      {
        data: [
          {
            whatsapp_business_api_data: {
              id: "555444333",
              name: "Unrelated Support Desk",
              link: "https://other.example",
            },
          },
          {
            whatsapp_business_api_data: {
              id: "111222333444555",
              name: "Selliboo",
              link: "https://selliboo.com.ng",
            },
          },
        ],
      },
      "111222333444555",
    );
    expect(wabaReadback.readbackSupported).toBe(true);
    expect(wabaReadback.appSubscribed).toBe(true);
    expect(wabaReadback.otherApps).toEqual([{ id: "555444333", name: "Unrelated Support Desk" }]);

    // Non-array legacy stub response degrades gracefully
    const stubReadback = parseSubscribedAppsReadback({ success: true }, "111222333444555");
    expect(stubReadback.readbackSupported).toBe(false);
  });

  it("computes exponential backoff capped at 30m and classifies transient vs permanent errors", () => {
    expect(computeSubscriptionBackoffMs(1)).toBe(30_000);
    expect(computeSubscriptionBackoffMs(2)).toBe(60_000);
    expect(computeSubscriptionBackoffMs(3)).toBe(120_000);
    expect(computeSubscriptionBackoffMs(10)).toBe(30 * 60 * 1000);

    expect(isTransientMetaWebhookError({ httpStatus: 503 })).toBe(true);
    expect(isTransientMetaWebhookError({ httpStatus: 429 })).toBe(true);
    expect(isTransientMetaWebhookError({ graphErrorCode: 2 })).toBe(true);
    expect(isTransientMetaWebhookError({ networkError: true })).toBe(true);
    expect(isTransientMetaWebhookError({ httpStatus: 403, graphErrorCode: 200 })).toBe(false);
    expect(isTransientMetaWebhookError({ httpStatus: 401, graphErrorCode: 190 })).toBe(false);
    expect(isTransientMetaWebhookError({ httpStatus: 400, graphErrorCode: 10 })).toBe(false);
  });

  it("builds callback registry without leaking any secret values", () => {
    const items = buildWebhookCallbackRegistry("https://selliboo.com.ng/");
    const serialized = JSON.stringify(items);
    expect(items).toHaveLength(4);
    expect(items.every((i) => i.ready)).toBe(true);
    expect(serialized).not.toContain("test-meta-verify-token-p04");
    expect(serialized).not.toContain("test-meta-app-secret-p04");
    expect(serialized).not.toContain("test-ig-app-secret-p04");
    expect(serialized).not.toContain("test-wa-app-secret-p04");
  });

  it("skips POST on repeat connect when readback confirms all desired fields are already subscribed (idempotent)", async () => {
    const userId = uniqueUser("p04-idem");
    const calls: Array<{ method: string; url: string }> = [];

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const method = (init?.method || "GET").toUpperCase();
      calls.push({ method, url });
      if (url.includes("/pg_idem_1/subscribed_apps") && method === "GET") {
        return new Response(
          JSON.stringify({
            data: [
              { id: "999888777", name: "Other App", subscribed_fields: ["feed"] },
              {
                id: "111222333444555",
                name: "Selliboo",
                subscribed_fields: ["messages", "messaging_postbacks", "feed"],
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      throw new Error(`Unexpected call: ${method} ${url}`);
    }) as typeof fetch;

    const result = await ensureMetaAssetWebhookSubscription({
      userId,
      asset: {
        assetId: "pg_idem_1",
        assetType: "facebook_page",
        provider: "facebook_business",
        grantedScopes: ["pages_manage_metadata", "pages_messaging", "pages_read_engagement"],
        apiVersion: "v21.0",
      },
      token: "EAAG_secret_page_token",
    });

    expect(result.ok).toBe(true);
    expect(result.status).toBe("subscribed");
    expect(result.idempotentSkip).toBe(true);
    expect(result.otherAppsCount).toBe(1);
    expect(result.attempts).toBe(0);
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(0);
    expect(calls.filter((c) => c.method === "GET")).toHaveLength(1);
    // Crucial: subscribing/verifying never fabricates lastEventAt
    expect(result.record?.lastVerifiedAt).toBeTruthy();
    expect(result.record?.lastEventAt).toBeUndefined();
  });

  it("collapses concurrent in-flight subscribe calls for the same asset into a single POST", async () => {
    const userId = uniqueUser("p04-dedupe");
    let postCount = 0;

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const method = (init?.method || "GET").toUpperCase();
      if (url.includes("/pg_dedupe_1/subscribed_apps") && method === "GET") {
        if (postCount === 0) {
          return new Response(JSON.stringify({ data: [] }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "111222333444555",
                subscribed_fields: ["messages", "messaging_postbacks", "feed"],
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/pg_dedupe_1/subscribed_apps") && method === "POST") {
        postCount++;
        await new Promise((r) => setTimeout(r, 25));
        return new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      throw new Error(`Unexpected call: ${method} ${url}`);
    }) as typeof fetch;

    const payload = {
      userId,
      asset: {
        assetId: "pg_dedupe_1",
        assetType: "facebook_page" as const,
        provider: "facebook_business" as const,
        grantedScopes: ["pages_manage_metadata", "pages_messaging", "pages_read_engagement"],
        apiVersion: "v21.0",
      },
      token: "EAAG_secret_page_token",
    };

    const [a, b, c] = await Promise.all([
      ensureMetaAssetWebhookSubscription(payload),
      ensureMetaAssetWebhookSubscription(payload),
      ensureMetaAssetWebhookSubscription(payload),
    ]);

    expect(postCount).toBe(1);
    expect(a.ok && b.ok && c.ok).toBe(true);
    expect(a.status).toBe("subscribed");
  });

  it("validates GET webhook challenges strictly across /meta, /instagram, and /whatsapp", async () => {
    const routes = [
      { path: "/api/webhooks/meta", token: "test-meta-verify-token-p04" },
      { path: "/api/webhooks/instagram", token: "test-ig-verify-token-p04" },
      { path: "/api/webhooks/whatsapp", token: "test-wa-verify-token-p04" },
    ];

    for (const r of routes) {
      // Valid challenge
      const okRes = await callApi(
        new Request(
          `https://selliboo.com.ng${r.path}?hub.mode=subscribe&hub.verify_token=${r.token}&hub.challenge=challenge_12345`,
        ),
      );
      expect(okRes.status).toBe(200);
      expect(await okRes.text()).toBe("challenge_12345");
      expect(okRes.headers.get("content-type")).toContain("text/plain");
      expect(okRes.headers.get("x-content-type-options")).toBe("nosniff");
      expect(okRes.headers.get("cache-control")).toBe("no-store");

      // Wrong token -> 403
      const badTok = await callApi(
        new Request(
          `https://selliboo.com.ng${r.path}?hub.mode=subscribe&hub.verify_token=wrong-token&hub.challenge=abc`,
        ),
      );
      expect(badTok.status).toBe(403);

      // Wrong mode -> 403
      const badMode = await callApi(
        new Request(
          `https://selliboo.com.ng${r.path}?hub.mode=unsubscribe&hub.verify_token=${r.token}&hub.challenge=abc`,
        ),
      );
      expect(badMode.status).toBe(403);

      // Empty challenge -> 400
      const emptyChal = await callApi(
        new Request(
          `https://selliboo.com.ng${r.path}?hub.mode=subscribe&hub.verify_token=${r.token}&hub.challenge=`,
        ),
      );
      expect(emptyChal.status).toBe(400);

      // Oversized (> 512 chars) challenge -> 400
      const hugeChal = await callApi(
        new Request(
          `https://selliboo.com.ng${r.path}?hub.mode=subscribe&hub.verify_token=${r.token}&hub.challenge=${"x".repeat(520)}`,
        ),
      );
      expect(hugeChal.status).toBe(400);
    }

    // Missing verify token env -> 503
    delete process.env["META_VERIFY_TOKEN"];
    delete process.env["INSTAGRAM_VERIFY_TOKEN"];
    delete process.env["WHATSAPP_VERIFY_TOKEN"];
    for (const r of routes) {
      const unconf = await callApi(
        new Request(
          `https://selliboo.com.ng${r.path}?hub.mode=subscribe&hub.verify_token=anything&hub.challenge=abc`,
        ),
      );
      expect(unconf.status).toBe(503);
    }
  });
});

describe("P04.2 — Integration: subscribe failure, backoff/budget alerts, drift repair & safe disconnect", () => {
  it("records failed status, redacts leaked secrets, raises permission_denied alert, and never marks ready on 403", async () => {
    const userId = uniqueUser("p04-fail403");
    const leakedToken = "EAAGsuperSecretTokenValue9876543210";

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const method = (init?.method || "GET").toUpperCase();
      if (url.includes("/pg_fail_1/subscribed_apps") && method === "GET") {
        return new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/pg_fail_1/subscribed_apps") && method === "POST") {
        return new Response(
          JSON.stringify({
            error: {
              code: 200,
              message: `(#200) Requires pages_manage_metadata for access_token=${leakedToken}`,
            },
          }),
          { status: 403, headers: { "content-type": "application/json" } },
        );
      }
      throw new Error(`Unexpected call: ${method} ${url}`);
    }) as typeof fetch;

    const result = await ensureMetaAssetWebhookSubscription({
      userId,
      asset: {
        assetId: "pg_fail_1",
        assetType: "facebook_page",
        provider: "facebook_business",
        grantedScopes: ["pages_show_list", "pages_read_engagement"],
        apiVersion: "v21.0",
      },
      token: leakedToken,
      maxTransientRetries: 2,
      retryDelayMs: 1,
    });

    expect(result.ok).toBe(false);
    expect(result.status).toBe("failed");
    expect(result.attempts).toBe(1); // Permanent 403 is not retried
    expect(result.error).not.toContain(leakedToken);
    expect(result.record?.healthy).toBe(false);
    expect(result.record?.lastEventAt).toBeUndefined();
    expect(result.record?.lastError).not.toContain(leakedToken);
    expect(result.reconnectGuidance).toContain("pages_manage_metadata");

    const readiness = evaluateConnectionWebhookReadiness({
      callbackConfigured: true,
      status: result.status,
      drifted: result.drifted,
      missingFields: result.missingFields,
      missingScopes: result.record?.missingScopes,
      tokenValid: true,
      lastEventAt: result.record?.lastEventAt,
    });
    expect(readiness.overall).toBe("failed");

    const overview = await getTenantMetaConnectionsOverview(userId);
    const alert = overview.webhookAlerts.find((a) => a.assetId === "pg_fail_1");
    expect(alert).toBeTruthy();
    expect(alert?.code).toBe("permission_denied");
    expect(alert?.message).not.toContain(leakedToken);
  });

  it("retries transient 503s with bounded attempts, honors backoff, allows forced repair, and alerts on budget exhaustion", async () => {
    const userId = uniqueUser("p04-backoff");
    let postHits = 0;

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const method = (init?.method || "GET").toUpperCase();
      if (url.includes("/pg_503_1/subscribed_apps") && method === "GET") {
        return new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/pg_503_1/subscribed_apps") && method === "POST") {
        postHits++;
        return new Response(
          JSON.stringify({ error: { code: 2, message: "Service temporarily unavailable" } }),
          { status: 503, headers: { "content-type": "application/json" } },
        );
      }
      throw new Error(`Unexpected call: ${method} ${url}`);
    }) as typeof fetch;

    const first = await ensureMetaAssetWebhookSubscription({
      userId,
      asset: {
        assetId: "pg_503_1",
        assetType: "facebook_page",
        provider: "facebook_business",
        grantedScopes: [],
        apiVersion: "v21.0",
      },
      token: "EAAG_page_tok",
      maxTransientRetries: 1,
      retryDelayMs: 1,
      failureBudget: 2,
    });
    expect(first.ok).toBe(false);
    expect(first.attempts).toBe(2); // initial + 1 transient retry
    expect(first.consecutiveFailures).toBe(1);
    expect(first.retryBudgetExhausted).toBe(false);
    expect(first.nextRetryAt).toBeTruthy();
    expect(postHits).toBe(2);

    // Non-forced call during active backoff is skipped without hitting Meta
    const skipped = await ensureMetaAssetWebhookSubscription({
      userId,
      asset: {
        assetId: "pg_503_1",
        assetType: "facebook_page",
        provider: "facebook_business",
        grantedScopes: [],
        apiVersion: "v21.0",
      },
      token: "EAAG_page_tok",
      failureBudget: 2,
    });
    expect(skipped.ok).toBe(false);
    expect(skipped.backoffSkipped).toBe(true);
    expect(skipped.attempts).toBe(0);
    expect(postHits).toBe(2);

    // Forced call bypasses backoff and exhausts failureBudget=2 -> raises retry_budget_exhausted alert
    const exhausted = await ensureMetaAssetWebhookSubscription({
      userId,
      asset: {
        assetId: "pg_503_1",
        assetType: "facebook_page",
        provider: "facebook_business",
        grantedScopes: [],
        apiVersion: "v21.0",
      },
      token: "EAAG_page_tok",
      force: true,
      maxTransientRetries: 0,
      failureBudget: 2,
    });
    expect(exhausted.ok).toBe(false);
    expect(exhausted.consecutiveFailures).toBe(2);
    expect(exhausted.retryBudgetExhausted).toBe(true);
    expect(postHits).toBe(3);

    const overview = await getTenantMetaConnectionsOverview(userId);
    const budgetAlert = overview.webhookAlerts.find(
      (a) => a.assetId === "pg_503_1" && a.code === "retry_budget_exhausted",
    );
    expect(budgetAlert).toBeTruthy();
    expect(budgetAlert?.severity).toBe("critical");
  });

  it("detects webhook field drift via readbackOnly reconcile and repairs via /api/meta/assets/repair while preserving unrelated apps", async () => {
    const userId = uniqueUser("p04-drift");
    const sbMock = mockSupabaseForUser(userId);

    await upsertTenantChannels(userId, (curr) => ({
      ...curr,
      facebook: {
        connected: true,
        pageId: "pg_drift_1",
        pageName: "Drift Boutique",
        accessToken: "EAAG_drift_page_token",
        appId: "111222333444555",
        updatedAt: NOW_ISO,
      },
    }));

    let repaired = false;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const sb = sbMock(url);
      if (sb) return sb;
      const method = (init?.method || "GET").toUpperCase();
      if (url.includes("/pg_drift_1/subscribed_apps") && method === "GET") {
        return new Response(
          JSON.stringify({
            data: [
              { id: "999888777", name: "External Helpdesk", subscribed_fields: ["messages"] },
              {
                id: "111222333444555",
                name: "Selliboo",
                subscribed_fields: repaired
                  ? ["messages", "messaging_postbacks", "feed"]
                  : ["messages", "messaging_postbacks"],
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/pg_drift_1/subscribed_apps") && method === "POST") {
        const body = JSON.parse(String(init?.body || "{}")) as { subscribed_fields?: string[] };
        expect(body.subscribed_fields).toEqual(["messages", "messaging_postbacks", "feed"]);
        repaired = true;
        return new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      throw new Error(`Unexpected call: ${method} ${url}`);
    }) as typeof fetch;

    // 1) Readback-only drift check
    const driftRes = await callApi(
      makeAuthRequest("https://selliboo.com.ng/api/meta/webhooks/reconcile", {
        method: "POST",
        body: JSON.stringify({ readbackOnly: true }),
      }),
    );
    expect(driftRes.status).toBe(200);
    const driftJson = (await driftRes.json()) as {
      ok: boolean;
      results: Record<
        string,
        { status: string; drifted: boolean; missingFields: string[]; otherAppsCount: number }
      >;
      webhookHealth: { alerts: Array<{ code: string; resolvedAt?: string }> };
    };
    expect(driftJson.results["pg_drift_1"]?.status).toBe("degraded");
    expect(driftJson.results["pg_drift_1"]?.drifted).toBe(true);
    expect(driftJson.results["pg_drift_1"]?.missingFields).toEqual(["feed"]);
    expect(driftJson.results["pg_drift_1"]?.otherAppsCount).toBe(1);
    expect(
      driftJson.webhookHealth.alerts.some((a) => a.code === "drift_detected" && !a.resolvedAt),
    ).toBe(true);

    // 2) Repair via POST /api/meta/assets/repair
    const repairRes = await callApi(
      makeAuthRequest("https://selliboo.com.ng/api/meta/assets/repair", {
        method: "POST",
        body: JSON.stringify({ assetIds: ["pg_drift_1"] }),
      }),
    );
    expect(repairRes.status).toBe(200);
    const repairJson = (await repairRes.json()) as {
      ok: boolean;
      results: Record<
        string,
        { status: string; drifted: boolean; missingFields: string[]; otherAppsCount: number }
      >;
      webhookHealth: { alerts: Array<{ code: string; resolvedAt?: string }> };
    };
    expect(repairJson.results["pg_drift_1"]?.status).toBe("subscribed");
    expect(repairJson.results["pg_drift_1"]?.drifted).toBe(false);
    expect(repairJson.results["pg_drift_1"]?.missingFields).toEqual([]);
    expect(repairJson.results["pg_drift_1"]?.otherAppsCount).toBe(1);
    // Open drift alert auto-resolved on healthy subscription
    expect(
      repairJson.webhookHealth.alerts.filter((a) => a.code === "drift_detected" && !a.resolvedAt),
    ).toHaveLength(0);
  });

  it("preserves remote WABA subscription on disconnect when another authorized tenant shares the WABA", async () => {
    const tenantA = uniqueUser("p04-waba-a");
    const tenantB = uniqueUser("p04-waba-b");
    const sharedWaba = "waba_shared_777";

    await upsertTenantChannels(tenantA, (curr) => ({
      ...curr,
      whatsapp: {
        connected: true,
        phoneNumberId: "phone_a_1",
        wabaId: sharedWaba,
        displayPhone: "+2348011111111",
        accessToken: "EAAG_wa_token_a",
        updatedAt: NOW_ISO,
      },
    }));
    await upsertTenantChannels(tenantB, (curr) => ({
      ...curr,
      whatsapp: {
        connected: true,
        phoneNumberId: "phone_b_2",
        wabaId: sharedWaba,
        displayPhone: "+2348022222222",
        accessToken: "EAAG_wa_token_b",
        updatedAt: NOW_ISO,
      },
    }));

    const deleteCalls: string[] = [];
    const sbMock = mockSupabaseForUser(tenantA);
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const sb = sbMock(url);
      if (sb) return sb;
      if ((init?.method || "GET").toUpperCase() === "DELETE") {
        deleteCalls.push(url);
      }
      return new Response(JSON.stringify({ success: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;

    const res = await callApi(
      makeAuthRequest("https://selliboo.com.ng/api/meta/assets/disconnect", {
        method: "POST",
        body: JSON.stringify({ assetType: "whatsapp_waba", assetId: "phone_a_1" }),
      }),
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      ok: boolean;
      unsubscribe: {
        preservedForOtherTenant: boolean;
        unsubscribedRemotely: boolean;
        dependentTenantsCount: number;
      };
    };
    expect(json.ok).toBe(true);
    expect(json.unsubscribe.preservedForOtherTenant).toBe(true);
    expect(json.unsubscribe.unsubscribedRemotely).toBe(false);
    expect(json.unsubscribe.dependentTenantsCount).toBeGreaterThanOrEqual(1);
    expect(deleteCalls).toHaveLength(0);

    // Tenant A disconnected, Tenant B completely untouched
    const subA = await getMetaSubscriptionRecord({ userId: tenantA, assetId: "phone_a_1" });
    expect(subA?.status).toBe("unsubscribed");
    const chA = await getTenantChannels(tenantA);
    expect(chA?.whatsapp).toBeUndefined();
    const chB = await getTenantChannels(tenantB);
    expect(chB?.whatsapp?.connected).toBe(true);
    expect(chB?.whatsapp?.wabaId).toBe(sharedWaba);
  });

  it("unsubscribes ONLY Selliboo's app on dedicated Facebook Page disconnect via DELETE /api/channels/facebook and preserves IG & WA", async () => {
    const tenantA = uniqueUser("p04-disc-fb");
    const sbMock = mockSupabaseForUser(tenantA);

    await upsertTenantChannels(tenantA, (curr) => ({
      ...curr,
      facebook: {
        connected: true,
        pageId: "pg_only_a_99",
        pageName: "Solo Store Page",
        accessToken: "EAAG_solo_page_token",
        updatedAt: NOW_ISO,
      },
      instagram: {
        connected: true,
        accountId: "ig_keep_1",
        handle: "@solostore_ig",
        accessToken: "EAAG_keep_ig_token",
        authProvider: "meta",
        updatedAt: NOW_ISO,
      },
      whatsapp: {
        connected: true,
        phoneNumberId: "phone_keep_1",
        wabaId: "waba_keep_1",
        displayPhone: "+2348055556666",
        accessToken: "EAAG_keep_wa_token",
        updatedAt: NOW_ISO,
      },
    }));

    const deleteCalls: Array<{ url: string; auth: string | null }> = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const sb = sbMock(url);
      if (sb) return sb;
      if ((init?.method || "GET").toUpperCase() === "DELETE") {
        const headers = new Headers(init?.headers);
        deleteCalls.push({ url, auth: headers.get("Authorization") });
        return new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      throw new Error(`Unexpected call: ${init?.method} ${url}`);
    }) as typeof fetch;

    const delRes = await callApi(
      makeAuthRequest("https://selliboo.com.ng/api/channels/facebook", { method: "DELETE" }),
    );
    expect(delRes.status).toBe(200);
    expect(deleteCalls).toHaveLength(1);
    expect(deleteCalls[0]?.url).toBe(
      "https://graph.facebook.com/v21.0/pg_only_a_99/subscribed_apps",
    );
    expect(deleteCalls[0]?.auth).toBe("Bearer EAAG_solo_page_token");

    const chAfter = await getTenantChannels(tenantA);
    expect(chAfter?.facebook?.connected).toBeFalsy();
    expect(chAfter?.instagram?.connected).toBe(true);
    expect(chAfter?.whatsapp?.connected).toBe(true);

    // Direct call to safeUnsubscribe when no token still marks unsubscribed cleanly
    const directRes = await safeUnsubscribeMetaAssetOnDisconnect({
      userId: tenantA,
      assetType: "facebook_page",
      assetId: "pg_only_a_99",
    });
    expect(directRes.ok).toBe(true);
    expect(directRes.unsubscribedRemotely).toBe(false);
  });
});

describe("P04.3 — Live contract E2E: all 4 channels verify readback then observe real signed inbound events -> ready", () => {
  it("transitions FB Page, IG via Meta, Direct IG, and WhatsApp Cloud API from awaiting_events to ready on signed webhooks", async () => {
    const userMeta = uniqueUser("p04-e2e-meta");
    const userDirectIg = uniqueUser("p04-e2e-igdirect");

    const fbPageId = "pg_e2e_101";
    const igMetaId = "17841400202";
    const waPhoneId = "phone_e2e_303";
    const waWabaId = "waba_e2e_303";
    const igDirectId = "2500999404";

    await upsertTenantChannels(userMeta, (curr) => ({
      ...curr,
      facebook: {
        connected: true,
        pageId: fbPageId,
        pageName: "E2E Page",
        accessToken: "EAAG_e2e_fb_secret_token",
        appId: "111222333444555",
        updatedAt: NOW_ISO,
      },
      instagram: {
        connected: true,
        accountId: igMetaId,
        handle: "@e2e_meta_ig",
        accessToken: "EAAG_e2e_igmeta_secret_token",
        authProvider: "meta",
        appId: "111222333444555",
        updatedAt: NOW_ISO,
      },
      whatsapp: {
        connected: true,
        phoneNumberId: waPhoneId,
        wabaId: waWabaId,
        displayPhone: "+2348099990001",
        accessToken: "EAAG_e2e_wa_secret_token",
        appId: "111222333444555",
        updatedAt: NOW_ISO,
      },
    }));

    await upsertTenantChannels(userDirectIg, (curr) => ({
      ...curr,
      instagram: {
        connected: true,
        accountId: igDirectId,
        handle: "@e2e_direct_ig",
        accessToken: "IGAA_e2e_direct_secret_token",
        authProvider: "instagram_login",
        appId: "666777888999000",
        updatedAt: NOW_ISO,
      },
    }));

    const subscribedSet = new Set<string>();
    const postUrls: string[] = [];

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const auth = new Headers(init?.headers).get("Authorization");
      if (url.includes("/auth/v1/user")) {
        const uid = auth === "Bearer jwt-direct" ? userDirectIg : userMeta;
        return new Response(JSON.stringify({ id: uid, email: `${uid}@selliboo.test` }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/rest/v1/")) {
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      const method = (init?.method || "GET").toUpperCase();
      if (url.includes("/subscribed_apps")) {
        if (method === "POST") {
          postUrls.push(url);
          if (url.includes(`/${fbPageId}/`)) subscribedSet.add(fbPageId);
          if (url.includes(`/${igMetaId}/`)) subscribedSet.add(igMetaId);
          if (url.includes(`/${waWabaId}/`)) subscribedSet.add(waWabaId);
          if (url.includes(`/${igDirectId}/`)) subscribedSet.add(igDirectId);
          return new Response(JSON.stringify({ success: true }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (url.includes(`/${fbPageId}/`)) {
          return new Response(
            JSON.stringify({
              data: subscribedSet.has(fbPageId)
                ? [
                    {
                      id: "111222333444555",
                      subscribed_fields: ["messages", "messaging_postbacks", "feed"],
                    },
                  ]
                : [],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (url.includes(`/${igMetaId}/`)) {
          return new Response(
            JSON.stringify({
              data: subscribedSet.has(igMetaId)
                ? [{ id: "111222333444555", subscribed_fields: ["messages", "comments"] }]
                : [],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (url.includes(`/${waWabaId}/`)) {
          return new Response(
            JSON.stringify({
              data: subscribedSet.has(waWabaId)
                ? [{ whatsapp_business_api_data: { id: "111222333444555", name: "Selliboo" } }]
                : [],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (url.includes(`/${igDirectId}/`)) {
          return new Response(
            JSON.stringify({
              data: subscribedSet.has(igDirectId)
                ? [{ id: "666777888999000", subscribed_fields: ["messages", "comments"] }]
                : [],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    }) as typeof fetch;

    // Step 1: Subscribe all 3 Meta Login assets + 1 Direct IG Login asset
    const subMetaRes = await callApi(
      makeAuthRequest(
        "https://selliboo.com.ng/api/meta/assets/subscribe",
        { method: "POST", body: JSON.stringify({}) },
        "jwt-meta",
      ),
    );
    expect(subMetaRes.status).toBe(200);

    const subDirectRes = await callApi(
      makeAuthRequest(
        "https://selliboo.com.ng/api/meta/assets/subscribe",
        { method: "POST", body: JSON.stringify({}) },
        "jwt-direct",
      ),
    );
    expect(subDirectRes.status).toBe(200);

    // Confirm exact provider hosts & endpoints were called
    expect(postUrls).toContain(`https://graph.facebook.com/v21.0/${fbPageId}/subscribed_apps`);
    expect(postUrls).toContain(
      `https://graph.facebook.com/v21.0/${igMetaId}/subscribed_apps?subscribed_fields=messages%2Ccomments`,
    );
    expect(postUrls).toContain(`https://graph.facebook.com/v21.0/${waWabaId}/subscribed_apps`);
    expect(postUrls).toContain(
      `https://graph.instagram.com/v21.0/${igDirectId}/subscribed_apps?subscribed_fields=messages%2Ccomments`,
    );

    // Step 2: Before inbound events, all 4 report lastVerifiedAt set, lastEventAt undefined, readiness = awaiting_events
    const preMeta = await buildTenantMetaWebhookHealthReport({
      userId: userMeta,
      baseOrigin: "https://selliboo.com.ng",
    });
    for (const id of [fbPageId, igMetaId, waPhoneId]) {
      const sub = preMeta.subscriptions.find((s) => s.assetId === id);
      expect(sub?.status).toBe("subscribed");
      expect(sub?.lastVerifiedAt).toBeTruthy();
      expect(sub?.lastEventAt).toBeUndefined();
      expect(sub?.readiness.overall).toBe("awaiting_events");
    }

    const preDirect = await buildTenantMetaWebhookHealthReport({
      userId: userDirectIg,
      baseOrigin: "https://selliboo.com.ng",
    });
    const preDirectSub = preDirect.subscriptions.find((s) => s.assetId === igDirectId);
    expect(preDirectSub?.status).toBe("subscribed");
    expect(preDirectSub?.lastVerifiedAt).toBeTruthy();
    expect(preDirectSub?.lastEventAt).toBeUndefined();
    expect(preDirectSub?.readiness.overall).toBe("awaiting_events");

    // Step 3: Deliver real HMAC-signed inbound webhook events to all 4 channels
    // 3a) Facebook Page feed comment -> POST /api/webhooks/meta
    const fbPayload = JSON.stringify({
      object: "page",
      entry: [
        {
          id: fbPageId,
          time: Math.floor(Date.now() / 1000),
          changes: [
            {
              field: "feed",
              value: {
                item: "comment",
                verb: "add",
                comment_id: "fb_cmt_e2e_1",
                post_id: `${fbPageId}_post_1`,
                message: "How much is the Ankara dress?",
                from: { id: "buyer_fb_1", name: "Ada Buyer" },
              },
            },
          ],
        },
      ],
    });
    const fbWhRes = await callApi(
      new Request("https://selliboo.com.ng/api/webhooks/meta", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-hub-signature-256": signMetaPayload(fbPayload, "test-meta-app-secret-p04-never-leak"),
        },
        body: fbPayload,
      }),
    );
    expect(fbWhRes.status).toBe(200);

    // 3b) Instagram via Meta comment -> POST /api/webhooks/meta
    const igMetaPayload = JSON.stringify({
      object: "instagram",
      entry: [
        {
          id: igMetaId,
          time: Math.floor(Date.now() / 1000),
          changes: [
            {
              field: "comments",
              value: {
                id: "ig_meta_cmt_1",
                text: "Price please?",
                from: { id: "buyer_ig_1", username: "chidi_shopper" },
                media: { id: "media_meta_1" },
              },
            },
          ],
        },
      ],
    });
    const igMetaWhRes = await callApi(
      new Request("https://selliboo.com.ng/api/webhooks/meta", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-hub-signature-256": signMetaPayload(
            igMetaPayload,
            "test-meta-app-secret-p04-never-leak",
          ),
        },
        body: igMetaPayload,
      }),
    );
    expect(igMetaWhRes.status).toBe(200);

    // 3c) Direct Instagram Login comment -> POST /api/webhooks/instagram (signed with INSTAGRAM_APP_SECRET)
    const igDirectPayload = JSON.stringify({
      object: "instagram",
      entry: [
        {
          id: igDirectId,
          time: Math.floor(Date.now() / 1000),
          changes: [
            {
              field: "comments",
              value: {
                id: "ig_direct_cmt_1",
                text: "Do you deliver to Abuja?",
                from: { id: "buyer_ig_2", username: "tunde_abuja" },
                media: { id: "media_direct_1" },
              },
            },
          ],
        },
      ],
    });
    const igDirectWhRes = await callApi(
      new Request("https://selliboo.com.ng/api/webhooks/instagram", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-hub-signature-256": signMetaPayload(
            igDirectPayload,
            "test-ig-app-secret-p04-never-leak",
          ),
        },
        body: igDirectPayload,
      }),
    );
    expect(igDirectWhRes.status).toBe(200);

    // 3d) WhatsApp Cloud API inbound message -> POST /api/webhooks/whatsapp (signed with WHATSAPP_APP_SECRET)
    const waPayload = JSON.stringify({
      object: "whatsapp_business_account",
      entry: [
        {
          id: waWabaId,
          changes: [
            {
              field: "messages",
              value: {
                messaging_product: "whatsapp",
                metadata: {
                  display_phone_number: "+2348099990001",
                  phone_number_id: waPhoneId,
                },
                contacts: [{ profile: { name: "Kemi WA" }, wa_id: "2348033334444" }],
                messages: [
                  {
                    from: "2348033334444",
                    id: "wamid.e2e.1",
                    timestamp: String(Math.floor(Date.now() / 1000)),
                    type: "text",
                    text: { body: "Hello, I want to order 2 bags" },
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    const waWhRes = await callApi(
      new Request("https://selliboo.com.ng/api/webhooks/whatsapp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-hub-signature-256": signMetaPayload(waPayload, "test-wa-app-secret-p04-never-leak"),
        },
        body: waPayload,
      }),
    );
    expect(waWhRes.status).toBe(200);

    // Step 4: Verify GET /api/meta/webhooks/health shows all 4 channels "ready", distinct timestamps, preserved fields, zero secrets
    const healthMetaRes = await callApi(
      makeAuthRequest("https://selliboo.com.ng/api/meta/webhooks/health", {}, "jwt-meta"),
    );
    expect(healthMetaRes.status).toBe(200);
    const healthMetaRaw = await healthMetaRes.text();
    expect(healthMetaRaw).not.toContain("EAAG_e2e_");
    expect(healthMetaRaw).not.toContain("never-leak");
    expect(healthMetaRaw).not.toContain("test-meta-verify-token-p04");
    const healthMeta = JSON.parse(healthMetaRaw) as {
      ok: boolean;
      subscriptions: Array<{
        assetId: string;
        desiredFields?: string[];
        actualFields?: string[];
        lastVerifiedAt?: string;
        lastEventAt?: string;
        lastEventField?: string;
        eventCount?: number;
        readiness: { overall: string; checks: { eventFlowObserved: boolean } };
      }>;
    };

    const fbFinal = healthMeta.subscriptions.find((s) => s.assetId === fbPageId);
    expect(fbFinal?.readiness.overall).toBe("ready");
    expect(fbFinal?.readiness.checks.eventFlowObserved).toBe(true);
    expect(fbFinal?.lastVerifiedAt).toBeTruthy();
    expect(fbFinal?.lastEventAt).toBeTruthy();
    expect(fbFinal?.lastEventField).toBe("feed");
    expect(fbFinal?.eventCount).toBe(1);
    expect(fbFinal?.desiredFields).toEqual(["messages", "messaging_postbacks", "feed"]);
    expect(fbFinal?.actualFields).toEqual(["messages", "messaging_postbacks", "feed"]);

    const igMetaFinal = healthMeta.subscriptions.find((s) => s.assetId === igMetaId);
    expect(igMetaFinal?.readiness.overall).toBe("ready");
    expect(igMetaFinal?.lastEventField).toBe("comments");
    expect(igMetaFinal?.eventCount).toBe(1);
    expect(igMetaFinal?.actualFields).toEqual(["messages", "comments"]);

    const waFinal = healthMeta.subscriptions.find((s) => s.assetId === waPhoneId);
    expect(waFinal?.readiness.overall).toBe("ready");
    expect(waFinal?.lastEventField).toBe("messages");
    expect(waFinal?.eventCount).toBe(1);

    const healthDirectRes = await callApi(
      makeAuthRequest("https://selliboo.com.ng/api/meta/webhooks/health", {}, "jwt-direct"),
    );
    expect(healthDirectRes.status).toBe(200);
    const healthDirectRaw = await healthDirectRes.text();
    expect(healthDirectRaw).not.toContain("IGAA_e2e_");
    expect(healthDirectRaw).not.toContain("never-leak");
    const healthDirect = JSON.parse(healthDirectRaw) as typeof healthMeta;
    const igDirectFinal = healthDirect.subscriptions.find((s) => s.assetId === igDirectId);
    expect(igDirectFinal?.readiness.overall).toBe("ready");
    expect(igDirectFinal?.lastEventField).toBe("comments");
    expect(igDirectFinal?.eventCount).toBe(1);
    expect(igDirectFinal?.actualFields).toEqual(["messages", "comments"]);
  });
});
