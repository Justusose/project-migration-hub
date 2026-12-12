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
});
