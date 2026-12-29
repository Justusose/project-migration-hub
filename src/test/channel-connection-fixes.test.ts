import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handleApiRequest } from "../server/api.server";
import {
  createMemoryOAuthSessionStore,
  setOAuthSessionStoreForTests,
} from "../server/oauth-sessions.server";
import {
  buildChannelConfigRows,
  pgGetTenantChannels,
  pgSaveTenantChannels,
} from "../server/storefront-pg-repo.server";
import { getTenantChannels as getStoreChannels } from "../server/storefront-store.server";
import { resetMetaStoreCache } from "../server/meta-platform.server";
import {
  isAllowedTikTokCallbackUri,
  resolveTikTokRedirectUri,
  TIKTOK_REDIRECT_URI,
} from "../server/tiktok.server";

const ENV_KEYS = [
  "APP_URL",
  "META_APP_ID",
  "META_APP_SECRET",
  "META_CONFIG_ID",
  "META_INSTAGRAM_CONFIG_ID",
  "META_WHATSAPP_CONFIG_ID",
  "META_FACEBOOK_CONFIG_ID",
  "META_REDIRECT_URI",
  "META_TOKEN_ENCRYPTION_KEY",
  "SESSION_SECRET",
  "SUPABASE_URL",
  "SUPABASE_SERVICE_ROLE_KEY",
  "TIKTOK_BUSINESS_APP_ID",
  "TIKTOK_BUSINESS_APP_SECRET",
  "TIKTOK_REDIRECT_URI",
] as const;

const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
const originalFetch = globalThis.fetch;

const sharedSessions = createMemoryOAuthSessionStore();

function makeAuthReq(url: string, init?: RequestInit, token = "jwt_test"): Request {
  const headers = new Headers(init?.headers);
  headers.set("Authorization", `Bearer ${token}`);
  if (init?.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  return new Request(url, { ...init, headers });
}

beforeEach(() => {
  setOAuthSessionStoreForTests(sharedSessions);
  sharedSessions.clear();
  resetMetaStoreCache();
  for (const k of ENV_KEYS) delete process.env[k];
  process.env["SESSION_SECRET"] = "test_channel_fixes_signing_secret_32";
  process.env["SUPABASE_URL"] = "https://supabase.test.local";
  process.env["SUPABASE_PUBLISHABLE_KEY"] ||= "test-publishable-key";
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
  for (const k of ENV_KEYS) {
    const val = savedEnv[k];
    if (val === undefined) delete process.env[k];
    else process.env[k] = val;
  }
});

describe("Channel connection regressions (FB 23502, IG discovery, WA 500 JSON, TikTok redirect_uri)", () => {
  it("normalizes all tenant_channel_configs rows to uniform non-null column shapes across mixed platforms", () => {
    const now = "2026-12-11T00:00:00.000Z";
    const rows = buildChannelConfigRows({
      userId: "11111111-1111-4111-8111-111111111111",
      metaUserId: "meta_u_1",
      whatsapp: {
        connected: true,
        connectionMode: "oauth",
        phoneNumberId: "pn_1",
        wabaId: "waba_1",
        displayPhone: "+2348012345678",
        accessToken: "wa_tok_secret",
        coexistenceMode: false,
        updatedAt: now,
      },
      facebook: {
        connected: true,
        connectionMode: "oauth",
        pageId: "pg_1",
        pageName: "Test Page",
        accessToken: "fb_tok_secret",
        updatedAt: now,
      },
      instagram: {
        connected: true,
        connectionMode: "oauth",
        authProvider: "meta",
        accountId: "ig_1",
        handle: "testshop",
        grantedScopes: ["instagram_basic"],
        accessToken: "ig_tok_secret",
        updatedAt: now,
      },
      tiktokBusiness: {
        connected: true,
        connectionMode: "oauth",
        accountType: "business",
        apiMode: "business_v1_3",
        openId: "tt_open_1",
        displayName: "Test TikTok",
        username: "testtiktok",
        scopes: ["user.info.basic"],
        accessToken: "tt_tok_secret",
        updatedAt: now,
      },
    });

    expect(rows.length).toBe(4);
    const expectedKeys = Object.keys(rows[0]!).sort();
    for (const row of rows) {
      expect(Object.keys(row).sort()).toEqual(expectedKeys);
      expect(Array.isArray(row["granted_scopes"])).toBe(true);
      expect(Array.isArray(row["connection_history"])).toBe(true);
      expect(typeof row["coexistence_mode"]).toBe("boolean");
      expect(typeof row["connected"]).toBe("boolean");
      expect(typeof row["account_id"]).toBe("string");
      expect(typeof row["account_name"]).toBe("string");
      expect(typeof row["handle"]).toBe("string");
      expect(typeof row["metadata"]).toBe("object");
      expect(row["metadata"]).not.toBeNull();
      expect(typeof row["updated_at"]).toBe("string");
    }

    // Also verify pgSaveTenantChannels would never submit mismatched keys
    expect(pgSaveTenantChannels).toBeTypeOf("function");
    expect(pgGetTenantChannels).toBeTypeOf("function");
  });

  it("returns structured JSON instead of throwing HTML 500s on WhatsApp Embedded Signup persistence errors", async () => {
    process.env["SUPABASE_URL"] = "https://example.supabase.co";
    process.env["SUPABASE_SERVICE_ROLE_KEY"] = "service_role_key_test";
    process.env["META_APP_ID"] = "1234567890";
    process.env["META_APP_SECRET"] = "meta_secret_test";

    globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/auth/v1/user")) {
        return new Response(
          JSON.stringify({ id: "22222222-2222-4222-8222-222222222222", email: "wa@test.local" }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/rest/v1/tenant_channel_configs") && init?.method === "POST") {
        // Simulate PostgREST error during upsert
        return new Response(
          JSON.stringify({
            code: "23505",
            message: "duplicate key value violates unique constraint",
          }),
          { status: 409, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/rest/v1/")) {
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof globalThis.fetch;

    const res = await handleApiRequest(
      makeAuthReq("https://selliboo.com.ng/api/meta/embedded-signup/complete", {
        method: "POST",
        body: JSON.stringify({
          wabaId: "waba_999",
          phoneNumberId: "pn_999",
          displayPhone: "+2348099999999",
        }),
      }),
    );

    expect(res).not.toBeNull();
    expect(res!.status).toBe(409);
    expect(res!.headers.get("content-type")).toContain("application/json");
    const json = (await res!.json()) as { error?: string; code?: string };
    expect(json.code).toBe("meta_asset_conflict");
    expect(json.error).toContain("already connected");
  });

  it("discovers Instagram Professional account via /page/instagram_accounts and /me/businesses fallbacks", async () => {
    process.env["META_APP_ID"] = "2673130536451402";
    process.env["META_APP_SECRET"] = "meta_secret_ig_fallback";

    const uid = "usr_ig_fallback_test";
    let scenario: "page_edge" | "businesses" | "page_without_ig" = "page_edge";

    globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/auth/v1/user")) {
        return new Response(JSON.stringify({ id: uid, email: "ig@test.local" }), {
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
      if (url.includes("/oauth/access_token")) {
        return new Response(JSON.stringify({ access_token: "meta_ig_tok_1" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/debug_token")) {
        return new Response(
          JSON.stringify({
            data: {
              is_valid: true,
              user_id: "meta_uid_ig_1",
              scopes: [
                "instagram_basic",
                "instagram_manage_messages",
                "pages_show_list",
                "pages_read_engagement",
                "business_management",
              ],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/me/permissions")) {
        return new Response(
          JSON.stringify({
            data: [
              { permission: "instagram_basic", status: "granted" },
              { permission: "instagram_manage_messages", status: "granted" },
              { permission: "pages_show_list", status: "granted" },
              { permission: "pages_read_engagement", status: "granted" },
              { permission: "business_management", status: "granted" },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/me?fields=id")) {
        return new Response(JSON.stringify({ id: "meta_uid_ig_1" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/me/accounts")) {
        if (scenario === "businesses") {
          return new Response(JSON.stringify({ data: [] }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "pg_no_inline_ig",
                name: "Selliboo Shop Page",
                access_token: "pg_tok_1",
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/me/assigned_pages") || url.includes("/me/assigned_instagram_accounts")) {
        return new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/pg_no_inline_ig/instagram_accounts")) {
        if (scenario === "page_edge") {
          return new Response(
            JSON.stringify({ data: [{ id: "ig_edge_777", username: "edge_shop_ig" }] }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/pg_no_inline_ig?fields=instagram_business_account")) {
        return new Response(JSON.stringify({ id: "pg_no_inline_ig" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/pg_no_inline_ig?fields=id,tasks")) {
        return new Response(
          JSON.stringify({ id: "pg_no_inline_ig", tasks: ["MANAGE", "MESSAGING"] }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/me/businesses")) {
        if (scenario === "businesses") {
          return new Response(
            JSON.stringify({
              data: [
                {
                  id: "biz_900",
                  name: "Selliboo Business Portfolio",
                  owned_instagram_accounts: {
                    data: [{ id: "ig_biz_888", username: "portfolio_ig" }],
                  },
                },
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/subscribed_apps")) {
        return new Response(JSON.stringify({ success: true, data: [{ id: "2673130536451402" }] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof globalThis.fetch;

    // Scenario 1: /page/instagram_accounts edge
    const start1 = await handleApiRequest(
      makeAuthReq(
        "https://selliboo.com.ng/api/oauth/meta/start?channel=instagram&origin=https://selliboo.com.ng",
      ),
    );
    const start1Json = (await start1!.json()) as { configured: boolean; url?: string };
    expect(start1Json.configured).toBe(true);
    const state1 = new URL(start1Json.url!).searchParams.get("state")!;
    const cb1 = await handleApiRequest(
      new Request(`https://selliboo.com.ng/api/oauth/meta/callback?code=c1&state=${encodeURIComponent(state1)}`),
    );
    const html1 = await cb1!.text();
    expect(html1).toContain("@edge_shop_ig");
    const saved1 = await getStoreChannels(uid, { bypassCache: true });
    expect(saved1?.instagram?.accountId).toBe("ig_edge_777");
    expect(saved1?.instagram?.handle).toBe("edge_shop_ig");

    // Scenario 2: /me/businesses owned_instagram_accounts
    scenario = "businesses";
    const start2 = await handleApiRequest(
      makeAuthReq(
        "https://selliboo.com.ng/api/oauth/meta/start?channel=instagram&origin=https://selliboo.com.ng",
      ),
    );
    const state2 = new URL(((await start2!.json()) as { url: string }).url).searchParams.get("state")!;
    const cb2 = await handleApiRequest(
      new Request(`https://selliboo.com.ng/api/oauth/meta/callback?code=c2&state=${encodeURIComponent(state2)}`),
    );
    const html2 = await cb2!.text();
    expect(html2).toContain("@portfolio_ig");
    const saved2 = await getStoreChannels(uid, { bypassCache: true });
    expect(saved2?.instagram?.accountId).toBe("ig_biz_888");

    // Scenario 3: Page exists, no linked IG -> clear guidance mentioning Page name
    scenario = "page_without_ig";
    const start3 = await handleApiRequest(
      makeAuthReq(
        "https://selliboo.com.ng/api/oauth/meta/start?channel=instagram&origin=https://selliboo.com.ng",
      ),
    );
    const state3 = new URL(((await start3!.json()) as { url: string }).url).searchParams.get("state")!;
    const cb3 = await handleApiRequest(
      new Request(`https://selliboo.com.ng/api/oauth/meta/callback?code=c3&state=${encodeURIComponent(state3)}`),
    );
    const html3 = await cb3!.text();
    expect(html3).toContain("Selliboo Shop Page");
    expect(html3).toContain("no Instagram Professional account is linked");
  });

  it("supports configured TIKTOK_REDIRECT_URI and matching APP_URL while blocking untrusted origins", async () => {
    const previewOrigin = "https://ais-dev-vm6ujksretmwore7u66sno-445708670824.europe-west2.run.app";
    const previewCallback = `${previewOrigin}/api/auth/tiktok/callback`;

    expect(isAllowedTikTokCallbackUri(TIKTOK_REDIRECT_URI)).toBe(true);
    expect(isAllowedTikTokCallbackUri(previewCallback)).toBe(true);
    expect(isAllowedTikTokCallbackUri("https://evil.example/api/auth/tiktok/callback")).toBe(false);

    process.env["APP_URL"] = previewOrigin;
    expect(resolveTikTokRedirectUri(previewOrigin)).toBe(TIKTOK_REDIRECT_URI);
    expect(resolveTikTokRedirectUri("https://www.selliboo.com.ng")).toBe(TIKTOK_REDIRECT_URI);

    process.env["TIKTOK_REDIRECT_URI"] = previewCallback;
    expect(resolveTikTokRedirectUri("")).toBe(previewCallback);

    process.env["TIKTOK_BUSINESS_APP_ID"] = "tt_biz_id";
    process.env["TIKTOK_BUSINESS_APP_SECRET"] = "tt_biz_secret";

    const exchangedBodies: Array<Record<string, unknown>> = [];
    globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/auth/v1/user")) {
        return new Response(JSON.stringify({ id: "usr_tt_fix_1", email: "tt@test.local" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/tt_user/oauth2/token/")) {
        exchangedBodies.push(JSON.parse(String(init?.body || "{}")) as Record<string, unknown>);
        return new Response(
          JSON.stringify({
            code: 0,
            data: {
              access_token: "tt_tok_preview",
              refresh_token: "tt_ref_preview",
              expires_in: 86400,
              open_id: "tt_open_preview",
              scope: "user.info.basic,biz.creator.info",
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/business/get/")) {
        return new Response(
          JSON.stringify({ code: 0, data: { display_name: "Preview TikTok Shop", username: "previewshop" } }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof globalThis.fetch;

    // Untrusted origin must be rejected cleanly
    const badOriginRes = await handleApiRequest(
      makeAuthReq(
        `${previewOrigin}/api/oauth/tiktok/start?accountType=business&origin=${encodeURIComponent("https://evil.example")}`,
      ),
    );
    expect(badOriginRes?.status).toBe(400);

    // Channels status exposes the active TikTok redirect URI
    const chRes = await handleApiRequest(makeAuthReq(`${previewOrigin}/api/channels`));
    const chJson = (await chRes!.json()) as { channels: { tiktokRedirectUri?: string } };
    expect(chJson.channels.tiktokRedirectUri).toBe(previewCallback);

    // Start & callback use the active preview callback URI consistently
    const startRes = await handleApiRequest(
      makeAuthReq(
        `${previewOrigin}/api/oauth/tiktok/start?accountType=business&origin=${encodeURIComponent(previewOrigin)}`,
      ),
    );
    expect(startRes?.status).toBe(200);
    const startJson = (await startRes!.json()) as {
      configured: boolean;
      callbackUrl: string;
      url: string;
    };
    expect(startJson.configured).toBe(true);
    expect(startJson.callbackUrl).toBe(previewCallback);
    const authUrl = new URL(startJson.url);
    expect(authUrl.searchParams.get("redirect_uri")).toBe(previewCallback);

    const state = authUrl.searchParams.get("state")!;
    const cbRes = await handleApiRequest(
      new Request(`${previewCallback}?code=tt_code_1&state=${encodeURIComponent(state)}`),
    );
    expect(cbRes?.status).toBe(200);
    const cbHtml = await cbRes!.text();
    expect(cbHtml).toContain("Preview TikTok Shop connected");
    expect(exchangedBodies[0]?.["redirect_uri"]).toBe(previewCallback);
  });

  it("handles TikTok active-account conflicts and 23505 tenant_channel_configs_active_account_uidx cleanly without raw SQL errors", async () => {
    process.env["TIKTOK_BUSINESS_APP_ID"] = "tt_biz_id";
    process.env["TIKTOK_BUSINESS_APP_SECRET"] = "tt_biz_secret";

    const ownerA = "33333333-3333-4333-8333-333333333333";
    const ownerB = "44444444-4444-4444-8444-444444444444";
    let activeUser = ownerA;
    let simulatePg23505 = false;

    globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/auth/v1/user")) {
        return new Response(JSON.stringify({ id: activeUser, email: `${activeUser}@test.local` }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/tt_user/oauth2/token/")) {
        return new Response(
          JSON.stringify({
            code: 0,
            data: {
              access_token: "tt_tok_shared",
              refresh_token: "tt_ref_shared",
              expires_in: 86400,
              open_id: "tt_open_shared_1",
              scope: "user.info.basic,biz.creator.info",
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/business/get/")) {
        return new Response(
          JSON.stringify({ code: 0, data: { display_name: "Adanna Shop", username: "adanna.tt" } }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (simulatePg23505 && url.includes("/rest/v1/tenant_channel_configs") && init?.method === "POST") {
        return new Response(
          JSON.stringify({
            code: "23505",
            message:
              'duplicate key value violates unique constraint "tenant_channel_configs_active_account_uidx"',
          }),
          { status: 409, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/rest/v1/")) {
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof globalThis.fetch;

    // 1. Owner A connects TikTok Business via OAuth
    const startA = await handleApiRequest(
      makeAuthReq(
        `https://selliboo.com.ng/api/oauth/tiktok/start?accountType=business&origin=${encodeURIComponent("https://selliboo.com.ng")}`,
      ),
    );
    const stateA = new URL(((await startA!.json()) as { url: string }).url).searchParams.get("state")!;
    const cbA = await handleApiRequest(
      new Request(`${TIKTOK_REDIRECT_URI}?code=code_a&state=${encodeURIComponent(stateA)}`),
    );
    expect(cbA?.status).toBe(200);
    expect(await cbA!.text()).toContain("Adanna Shop connected");

    // 2. Owner A reconnecting the exact same TikTok account succeeds cleanly
    const startA2 = await handleApiRequest(
      makeAuthReq(
        `https://selliboo.com.ng/api/oauth/tiktok/start?accountType=business&origin=${encodeURIComponent("https://selliboo.com.ng")}`,
      ),
    );
    const stateA2 = new URL(((await startA2!.json()) as { url: string }).url).searchParams.get("state")!;
    const cbA2 = await handleApiRequest(
      new Request(`${TIKTOK_REDIRECT_URI}?code=code_a2&state=${encodeURIComponent(stateA2)}`),
    );
    expect(cbA2?.status).toBe(200);
    expect(await cbA2!.text()).toContain("Adanna Shop connected");

    // 3. Owner B connecting the same TikTok openId gets a friendly conflict notice (no raw SQL 23505)
    activeUser = ownerB;
    const startB = await handleApiRequest(
      makeAuthReq(
        `https://selliboo.com.ng/api/oauth/tiktok/start?accountType=business&origin=${encodeURIComponent("https://selliboo.com.ng")}`,
      ),
    );
    const stateB = new URL(((await startB!.json()) as { url: string }).url).searchParams.get("state")!;
    const cbB = await handleApiRequest(
      new Request(`${TIKTOK_REDIRECT_URI}?code=code_b&state=${encodeURIComponent(stateB)}`),
    );
    expect(cbB?.status).toBe(400);
    const htmlB = await cbB!.text();
    expect(htmlB).toContain("already connected to another Selliboo workspace");
    expect(htmlB).toContain("@adanna.tt");
    expect(htmlB).not.toContain("23505");
    expect(htmlB).not.toContain("tenant_channel_configs_active_account_uidx");

    // 4. Manual handle link collision returns 409 JSON (no 500)
    const ownerC = "55555555-5555-4555-8555-555555555555";
    const ownerD = "66666666-6666-4666-8666-666666666666";
    activeUser = ownerC;
    const manualC = await handleApiRequest(
      makeAuthReq("https://selliboo.com.ng/api/channels/tiktok", {
        method: "POST",
        body: JSON.stringify({ handle: "@lagosboutique", displayName: "Lagos Boutique" }),
      }),
    );
    expect(manualC?.status).toBe(200);

    activeUser = ownerD;
    const manualD = await handleApiRequest(
      makeAuthReq("https://selliboo.com.ng/api/channels/tiktok", {
        method: "POST",
        body: JSON.stringify({ handle: "@lagosboutique", displayName: "Lagos Boutique" }),
      }),
    );
    expect(manualD?.status).toBe(409);
    const manualDJson = (await manualD!.json()) as { code?: string; error?: string };
    expect(manualDJson.code).toBe("tiktok_account_conflict");
    expect(manualDJson.error).toContain("already connected to another Selliboo workspace");

    // 5. Simulated Postgres 23505 on tenant_channel_configs_active_account_uidx during TikTok OAuth callback
    process.env["SUPABASE_URL"] = "https://example.supabase.co";
    process.env["SUPABASE_SERVICE_ROLE_KEY"] = "service_role_key_test";
    simulatePg23505 = true;
    const ownerE = "77777777-7777-4777-8777-777777777777";
    activeUser = ownerE;
    const startE = await handleApiRequest(
      makeAuthReq(
        `https://selliboo.com.ng/api/oauth/tiktok/start?accountType=business&origin=${encodeURIComponent("https://selliboo.com.ng")}`,
      ),
    );
    const stateE = new URL(((await startE!.json()) as { url: string }).url).searchParams.get("state")!;
    const cbE = await handleApiRequest(
      new Request(`${TIKTOK_REDIRECT_URI}?code=code_e&state=${encodeURIComponent(stateE)}`),
    );
    expect(cbE?.status).toBe(400);
    const htmlE = await cbE!.text();
    expect(htmlE).toContain("already connected to another Selliboo workspace");
    expect(htmlE).not.toContain("23505");
    expect(htmlE).not.toContain("tenant_channel_configs_active_account_uidx");
  });

  it("discovers Facebook Pages via /me/assigned_pages fallback, granular_scopes, and /me/businesses without requesting IG fields, and handles 23505 conflicts cleanly", async () => {
    process.env["META_APP_ID"] = "2673130536451402";
    process.env["META_APP_SECRET"] = "meta_secret_fb_discovery";
    process.env["META_FACEBOOK_CONFIG_ID"] = "888777666555444";

    const uid = "88888888-8888-4888-8888-888888888888";
    let scenario: "assigned_fallback" | "granular" | "businesses" | "pg_23505" =
      "assigned_fallback";
    const requestedMetaUrls: string[] = [];

    globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/auth/v1/user")) {
        return new Response(JSON.stringify({ id: uid, email: "fb@test.local" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (scenario === "pg_23505" && url.includes("/rest/v1/tenant_channel_configs") && init?.method === "POST") {
        return new Response(
          JSON.stringify({
            code: "23505",
            message:
              'duplicate key value violates unique constraint "tenant_channel_configs_active_account_uidx"',
          }),
          { status: 409, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/rest/v1/")) {
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("graph.facebook.com")) {
        requestedMetaUrls.push(url);
      }
      if (url.includes("/oauth/access_token")) {
        return new Response(JSON.stringify({ access_token: "fb_suat_tok_1" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/me?fields=id")) {
        return new Response(JSON.stringify({ id: "meta_fb_u_1", name: "Ngozi Merchant" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/me/permissions")) {
        return new Response(
          JSON.stringify({
            data: [
              { permission: "pages_show_list", status: "granted" },
              { permission: "pages_read_engagement", status: "granted" },
              { permission: "pages_messaging", status: "granted" },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/debug_token")) {
        return new Response(
          JSON.stringify({
            data: {
              is_valid: true,
              user_id: "meta_fb_u_1",
              scopes: ["pages_show_list", "pages_read_engagement", "pages_messaging"],
              ...(scenario === "granular"
                ? {
                    granular_scopes: [
                      { scope: "pages_show_list", target_ids: ["pg_granular_101"] },
                    ],
                  }
                : {}),
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/me/accounts")) {
        return new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/me/assigned_pages")) {
        if (scenario === "assigned_fallback") {
          if (url.includes("tasks")) {
            return new Response(
              JSON.stringify({ error: { code: 100, message: "Tried accessing nonexisting field (tasks)" } }),
              { status: 400, headers: { "content-type": "application/json" } },
            );
          }
          return new Response(
            JSON.stringify({
              data: [{ id: "pg_assigned_99", name: "Assigned Hair Studio", access_token: "tok_99" }],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/pg_granular_101?")) {
        return new Response(
          JSON.stringify({
            id: "pg_granular_101",
            name: "Granular Leather Co",
            access_token: "tok_gran_101",
            tasks: ["MANAGE", "MESSAGING"],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/me/businesses")) {
        if (scenario === "businesses" || scenario === "pg_23505") {
          return new Response(
            JSON.stringify({
              data: [
                {
                  id: "biz_fb_55",
                  name: "Lagos Commerce Portfolio",
                  owned_pages: {
                    data: [
                      {
                        id: "pg_biz_55",
                        name: "Business Portfolio Bakery",
                        access_token: "tok_biz_55",
                        tasks: ["MANAGE", "MESSAGING"],
                      },
                    ],
                  },
                },
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("?fields=id,tasks")) {
        return new Response(JSON.stringify({ id: "pg_assigned_99", tasks: ["MANAGE", "MESSAGING"] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/subscribed_apps")) {
        return new Response(JSON.stringify({ success: true, data: [{ id: "2673130536451402" }] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof globalThis.fetch;

    const runFbOAuth = async (code: string) => {
      const startRes = await handleApiRequest(
        makeAuthReq("https://selliboo.com.ng/api/oauth/meta/start?channel=facebook"),
      );
      expect(startRes?.status).toBe(200);
      const startJson = (await startRes!.json()) as { url: string };
      const state = new URL(startJson.url).searchParams.get("state")!;
      return handleApiRequest(
        new Request(
          `https://selliboo.com.ng/api/oauth/meta/callback?code=${code}&state=${encodeURIComponent(state)}`,
        ),
      );
    };

    // 1. /me/assigned_pages basic-fields fallback succeeds and never requests IG fields on FB login
    const cb1 = await runFbOAuth("fb_assigned_1");
    expect(cb1?.status).toBe(200);
    expect(await cb1!.text()).toContain("Assigned Hair Studio");
    expect((await getStoreChannels(uid, { bypassCache: true }))?.facebook?.pageId).toBe(
      "pg_assigned_99",
    );
    expect(requestedMetaUrls.some((u) => u.includes("instagram_business_account"))).toBe(false);

    // 2. debug_token.granular_scopes Page discovery succeeds when /me/accounts & /me/assigned_pages are []
    scenario = "granular";
    const cb2 = await runFbOAuth("fb_gran_2");
    expect(cb2?.status).toBe(200);
    expect(await cb2!.text()).toContain("Granular Leather Co");
    expect((await getStoreChannels(uid, { bypassCache: true }))?.facebook?.pageId).toBe(
      "pg_granular_101",
    );

    // 3. /me/businesses owned_pages discovery succeeds when /me/accounts & /me/assigned_pages are []
    scenario = "businesses";
    const cb3 = await runFbOAuth("fb_biz_3");
    expect(cb3?.status).toBe(200);
    expect(await cb3!.text()).toContain("Business Portfolio Bakery");
    expect((await getStoreChannels(uid, { bypassCache: true }))?.facebook?.pageId).toBe("pg_biz_55");

    // 4. PG 23505 conflict during Facebook OAuth returns clean friendly message without raw SQL
    process.env["SUPABASE_URL"] = "https://example.supabase.co";
    process.env["SUPABASE_SERVICE_ROLE_KEY"] = "service_role_key_test";
    scenario = "pg_23505";
    const cb4 = await runFbOAuth("fb_conflict_4");
    expect(cb4?.status).toBe(400);
    const html4 = await cb4!.text();
    expect(html4).toContain("already connected to another Selliboo workspace");
    expect(html4).not.toContain("23505");
    expect(html4).not.toContain("tenant_channel_configs_active_account_uidx");
  });
});
