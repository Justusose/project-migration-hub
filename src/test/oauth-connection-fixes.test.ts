import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MetaScopeValidationError, parseValidatedMetaScopes } from "../lib/meta-permissions";
import { handleApiRequest } from "../server/api.server";
import {
  createMemoryOAuthSessionStore,
  setOAuthSessionStoreForTests,
} from "../server/oauth-sessions.server";

import {
  clearMetaStoreForTests,
  getAdsWorkspaceForUser,
  resetMetaStoreCache,
} from "../server/meta-platform.server";
import { getTenantChannels, upsertTenantChannels } from "../server/storefront-store.server";
import {
  getTikTokRuntimeConfig,
  isTikTokOAuthConfigured,
  resolveTikTokAuthorizeUrl,
} from "../server/tiktok.server";
import {
  clearWebhookReliabilityStoreForTests,
  resetWebhookReliabilityStoreCache,
} from "../server/webhook-reliability.server";

const sharedOAuthSessions = createMemoryOAuthSessionStore();
setOAuthSessionStoreForTests(sharedOAuthSessions);
function clearOAuthStateNonceStoreForTests(): void {
  sharedOAuthSessions.clear();
}

const ENV_KEYS = [
  "META_APP_ID",
  "META_APP_SECRET",
  "META_REDIRECT_URI",
  "META_CONFIG_ID",
  "META_FACEBOOK_CONFIG_ID",
  "META_INSTAGRAM_CONFIG_ID",
  "META_ADS_CONFIG_ID",
  "META_FACEBOOK_SCOPES",
  "META_INSTAGRAM_SCOPES",
  "META_ALL_SCOPES",
  "META_SCOPES",
  "META_DISABLE_PKCE",
  "META_TOKEN_ENCRYPTION_KEY",
  "SUPABASE_URL",
  "SUPABASE_SERVICE_ROLE_KEY",
  "SESSION_SECRET",
  "DOCUMENT_SIGNING_SECRET",
  "INSTAGRAM_APP_ID",
  "INSTAGRAM_APP_SECRET",
  "TIKTOK_BUSINESS_APP_ID",
  "TIKTOK_BUSINESS_APP_SECRET",
  "TIKTOK_BUSINESS_CLIENT_KEY",
  "TIKTOK_BUSINESS_CLIENT_SECRET",
  "TIKTOK_BUSINESS_CLIENT_ID",
  "TIKTOK_BUSINESS_SECRET",
  "TIKTOK_BUSINESS_SCOPES",
  "TIKTOK_BUSINESS_AUTH_URL",
  "TIKTOK_CLIENT_KEY",
  "TIKTOK_CLIENT_SECRET",
  "TIKTOK_SCOPES",
  "VERCEL",
  "WEBHOOK_RELIABILITY_STORE_PATH",
] as const;

const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
for (const k of ENV_KEYS) savedEnv[k] = process.env[k];

const originalFetch = globalThis.fetch;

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

function makeAuthRequest(url: string, init?: RequestInit, token = "test-jwt"): Request {
  const headers = new Headers(init?.headers);
  headers.set("Authorization", `Bearer ${token}`);
  if (init?.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  return new Request(url, { ...init, headers });
}

function sha256Base64Url(input: string): string {
  return crypto.createHash("sha256").update(input).digest("base64url");
}

function mockMetaTokenAndSinglePage(userId: string, onTokenExchange: (u: URL) => void) {
  const supa = mockSupabaseForUser(userId);
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const supaRes = supa(url);
    if (supaRes) return supaRes;

    if (url.includes("/oauth/access_token")) {
      const parsed = new URL(url);
      if (init?.body && typeof init.body === "string") {
        const bodyParams = new URLSearchParams(init.body);
        bodyParams.forEach((v, k) => {
          if (!parsed.searchParams.has(k)) parsed.searchParams.set(k, v);
        });
      }
      if (parsed.searchParams.has("code")) {
        onTokenExchange(parsed);
      }
      return new Response(
        JSON.stringify({ access_token: "tok_suat_cold_ram_123", token_type: "bearer" }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (url.includes("/debug_token")) {
      return new Response(
        JSON.stringify({
          data: {
            is_valid: true,
            app_id: process.env["META_APP_ID"],
            user_id: "meta_u_cold",
            scopes: ["pages_show_list", "pages_read_engagement", "pages_messaging"],
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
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
    if (url.includes("/me/accounts")) {
      return new Response(
        JSON.stringify({
          data: [
            {
              id: `pg_${userId}`,
              name: "Cold RAM Shop",
              access_token: "page_tok_cold_ram_secret",
              tasks: ["MANAGE", "MESSAGING", "MODERATE", "CREATE_CONTENT"],
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (
      url.includes("/me/assigned_instagram_accounts") ||
      url.includes("/me/businesses") ||
      url.includes("/me/adaccounts")
    ) {
      return new Response(JSON.stringify({ data: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url.includes("/subscribed_apps")) {
      return new Response(JSON.stringify({ success: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  });
}

beforeEach(async () => {
  clearOAuthStateNonceStoreForTests();
  await clearMetaStoreForTests();
  for (const k of ENV_KEYS) delete process.env[k];
  process.env["META_APP_ID"] = "123456789012345";
  process.env["META_APP_SECRET"] = "super-secret-meta-app-secret-value";
  process.env["SESSION_SECRET"] = "test-session-secret-oauth-fixes";
  process.env["META_TOKEN_ENCRYPTION_KEY"] = "test-encryption-key-oauth-32byte";
  process.env["SUPABASE_URL"] = "https://supabase.test.local";
  process.env["SUPABASE_PUBLISHABLE_KEY"] = "test-publishable-key";
});

afterEach(async () => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
  clearOAuthStateNonceStoreForTests();
  resetMetaStoreCache();
  await clearMetaStoreForTests();
  resetWebhookReliabilityStoreCache();
  for (const k of ENV_KEYS) {
    const val = savedEnv[k];
    if (val === undefined) delete process.env[k];
    else process.env[k] = val;
  }
});

describe("OAuth & channel connection regressions", () => {
  it("recovers encrypted PKCE code_verifier across cold serverless instances without exposing plaintext in state", async () => {
    process.env["META_CONFIG_ID"] = "888777666555444";
    let capturedVerifier: string | null = null;
    globalThis.fetch = mockMetaTokenAndSinglePage("u_cold_pkce", (u) => {
      capturedVerifier = u.searchParams.get("code_verifier");
    });

    const startRes = await handleApiRequest(
      makeAuthRequest("https://selliboo.com.ng/api/oauth/meta/start?channel=facebook"),
    );
    expect(startRes?.status).toBe(200);
    const { url } = (await startRes!.json()) as { url: string };
    const authUrl = new URL(url);
    const challenge = authUrl.searchParams.get("code_challenge");
    const state = authUrl.searchParams.get("state")!;
    expect(challenge).toBeTruthy();

    const decodedState = Buffer.from(state.split(".")[0] ?? "", "base64url").toString("utf8");
    expect(decodedState).not.toContain("code_verifier");
    expect(decodedState).not.toContain("codeVerifier");

    // A different serverless instance shares only the database-backed session store.

    const cbRes = await handleApiRequest(
      new Request(
        `https://selliboo.com.ng/api/oauth/meta/callback?code=auth_code_cold&state=${encodeURIComponent(state)}`,
      ),
    );
    expect(cbRes?.status).toBe(200);
    expect(capturedVerifier).toBeTruthy();
    expect(sha256Base64Url(capturedVerifier!)).toBe(challenge);
    expect(decodedState).not.toContain(capturedVerifier!);

    // Replaying the same state on this instance is still blocked
    const replayRes = await handleApiRequest(
      new Request(
        `https://selliboo.com.ng/api/oauth/meta/callback?code=auth_code_cold_2&state=${encodeURIComponent(state)}`,
      ),
    );
    expect(replayRes?.status).toBe(400);
  });

  it("omits PKCE parameters when META_DISABLE_PKCE=1", async () => {
    process.env["META_CONFIG_ID"] = "888777666555444";
    process.env["META_DISABLE_PKCE"] = "1";
    let sawVerifier = false;
    globalThis.fetch = mockMetaTokenAndSinglePage("u_no_pkce", (u) => {
      sawVerifier = u.searchParams.has("code_verifier");
    });

    const startRes = await handleApiRequest(
      makeAuthRequest("https://selliboo.com.ng/api/oauth/meta/start?channel=facebook"),
    );
    expect(startRes?.status).toBe(200);
    const { url } = (await startRes!.json()) as { url: string };
    const authUrl = new URL(url);
    expect(authUrl.searchParams.get("code_challenge")).toBeNull();
    expect(authUrl.searchParams.get("code_challenge_method")).toBeNull();

    const state = authUrl.searchParams.get("state")!;
    const cbRes = await handleApiRequest(
      new Request(
        `https://selliboo.com.ng/api/oauth/meta/callback?code=auth_code_nopkce&state=${encodeURIComponent(state)}`,
      ),
    );
    expect(cbRes?.status).toBe(200);
    expect(sawVerifier).toBe(false);
  });

  it("bypasses META_FACEBOOK_SCOPES validation when dedicated config_id handles Login for Business and keeps global META_CONFIG_ID isolated", async () => {
    process.env["META_FACEBOOK_SCOPES"] = "totally_invalid_scope_value";
    process.env["META_FACEBOOK_CONFIG_ID"] = "888777666555444";
    process.env["META_INSTAGRAM_CONFIG_ID"] = "999888777666555";
    globalThis.fetch = vi.fn(async (input) => {
      const r = mockSupabaseForUser("u_cfg_bypass")(String(input));
      if (r) return r;
      throw new Error(`Unexpected fetch: ${String(input)}`);
    });

    const withConfigRes = await handleApiRequest(
      makeAuthRequest("https://selliboo.com.ng/api/oauth/meta/start?channel=facebook"),
    );
    expect(withConfigRes?.status).toBe(200);
    const withConfigJson = (await withConfigRes!.json()) as { configured: boolean; url?: string };
    expect(withConfigJson.configured).toBe(true);
    expect(new URL(withConfigJson.url!).searchParams.get("config_id")).toBe("888777666555444");

    const withCapsRes = await handleApiRequest(
      makeAuthRequest(
        "https://selliboo.com.ng/api/oauth/meta/start?channel=instagram&capabilities=ig_fb_connect,ig_fb_messaging",
      ),
    );
    expect(withCapsRes?.status).toBe(200);
    const withCapsJson = (await withCapsRes!.json()) as { configured: boolean; url?: string };
    expect(withCapsJson.configured).toBe(true);
    expect(new URL(withCapsJson.url!).searchParams.get("config_id")).toBe("999888777666555");

    // Global META_CONFIG_ID does NOT hijack individual facebook login when META_FACEBOOK_CONFIG_ID is unset
    delete process.env["META_FACEBOOK_CONFIG_ID"];
    process.env["META_CONFIG_ID"] = "777666555444333";
    const withoutDedicatedRes = await handleApiRequest(
      makeAuthRequest("https://selliboo.com.ng/api/oauth/meta/start?channel=facebook"),
    );
    expect(withoutDedicatedRes?.status).toBe(400);

    // Explicit channel=all still uses META_CONFIG_ID
    const allRes = await handleApiRequest(
      makeAuthRequest("https://selliboo.com.ng/api/oauth/meta/start?channel=all"),
    );
    expect(allRes?.status).toBe(200);
    const allJson = (await allRes!.json()) as { url?: string };
    expect(new URL(allJson.url!).searchParams.get("config_id")).toBe("777666555444333");
  });

  it("accepts valid extended Meta env scopes while still rejecting unknown, feature, excluded, and cross-provider values", () => {
    expect(
      parseValidatedMetaScopes({
        configKey: "all",
        rawValue: "public_profile,pages_read_engagement,pages_show_list,leads_retrieval,ads_read",
      }),
    ).toEqual([
      "public_profile",
      "pages_read_engagement",
      "pages_show_list",
      "leads_retrieval",
      "ads_read",
    ]);

    expect(
      parseValidatedMetaScopes({
        configKey: "facebook",
        rawValue: "pages_show_list,business_management",
      }),
    ).toEqual(["pages_show_list", "business_management"]);

    expect(() =>
      parseValidatedMetaScopes({ configKey: "all", rawValue: "email" }),
    ).toThrow(MetaScopeValidationError);
    expect(() =>
      parseValidatedMetaScopes({ configKey: "all", rawValue: "facebook_branded_content_ads_brand" }),
    ).toThrow(MetaScopeValidationError);
    expect(() =>
      parseValidatedMetaScopes({ configKey: "all", rawValue: "totally_invalid_scope" }),
    ).toThrow(MetaScopeValidationError);
    expect(() =>
      parseValidatedMetaScopes({ configKey: "facebook", rawValue: "Page Public Content Access" }),
    ).toThrow(MetaScopeValidationError);
    expect(() =>
      parseValidatedMetaScopes({ configKey: "facebook", rawValue: "instagram_business_basic" }),
    ).toThrow(MetaScopeValidationError);
    expect(() =>
      parseValidatedMetaScopes({ configKey: "instagram_login", rawValue: "pages_show_list" }),
    ).toThrow(MetaScopeValidationError);
  });

  it("reports /api/webhooks/instagram/<slug> for direct instagram_login connections", async () => {
    const userId = "u_direct_ig_webhook";
    await upsertTenantChannels(userId, (cur) => ({
      ...cur,
      instagram: {
        connected: true,
        connectionMode: "oauth",
        authProvider: "instagram_login",
        accountId: "ig_direct_123",
        handle: "directigshop",
        accessToken: "ig_tok_secret",
        updatedAt: new Date().toISOString(),
      },
    }));
    globalThis.fetch = vi.fn(async (input) => {
      const r = mockSupabaseForUser(userId)(String(input));
      if (r) return r;
      throw new Error(`Unexpected fetch: ${String(input)}`);
    });

    const res = await handleApiRequest(makeAuthRequest("https://selliboo.com.ng/api/channels"));
    expect(res?.status).toBe(200);
    const json = (await res!.json()) as {
      channels?: { instagram?: { webhookPath?: string; authProvider?: string } };
    };
    expect(json.channels?.instagram?.authProvider).toBe("instagram_login");
    expect(json.channels?.instagram?.webhookPath).toMatch(/^\/api\/webhooks\/instagram\/.+/);
  });

  it("falls back to TIKTOK_CLIENT_KEY/SECRET/SCOPES and guards custom TikTok auth URLs", () => {
    expect(isTikTokOAuthConfigured()).toBe(false);

    process.env["TIKTOK_CLIENT_KEY"] = "tt_key_fallback_123";
    process.env["TIKTOK_CLIENT_SECRET"] = "tt_secret_fallback_456";
    process.env["TIKTOK_SCOPES"] = "user.info.basic,video.list";

    expect(isTikTokOAuthConfigured()).toBe(true);
    const cfg = getTikTokRuntimeConfig();
    expect(cfg.businessAppId).toBe("tt_key_fallback_123");
    expect(cfg.businessAppSecret).toBe("tt_secret_fallback_456");
    expect(cfg.businessScopes).toBe("user.info.basic,video.list");

    process.env["TIKTOK_BUSINESS_AUTH_URL"] = "https://www.tiktok.com/v2/auth/authorize";
    const valid = resolveTikTokAuthorizeUrl({ state: "st_1" });
    expect(valid.configured).toBe(true);
    expect(valid.url).toContain("https://www.tiktok.com/v2/auth/authorize");

    process.env["TIKTOK_BUSINESS_AUTH_URL"] = "https://business-api.tiktok.com/portal/auth";
    const blocked = resolveTikTokAuthorizeUrl({ state: "st_2" });
    expect(blocked.configured).toBe(true);
    expect(blocked.url).not.toContain("/portal/auth");
    expect(blocked.url).toContain("https://www.tiktok.com/v2/auth/authorize");
  });

  it("refuses ephemeral /tmp JSON webhook storage when VERCEL=1 and fails closed without PostgreSQL", async () => {
    const prevVitest = process.env["VITEST"];
    const prevNodeEnv = process.env["NODE_ENV"];
    const prevStorePath = process.env["WEBHOOK_STORE_PATH"];
    const prevMetaSecret = process.env["META_APP_SECRET"];
    const prevServiceKey = process.env["SUPABASE_SERVICE_ROLE_KEY"];
    const tmpStorePath = path.join(os.tmpdir(), "oja-data", "webhook-reliability-store.json");
    try {
      fs.rmSync(tmpStorePath, { force: true });
      delete process.env["VITEST"];
      process.env["NODE_ENV"] = "production";
      delete process.env["WEBHOOK_STORE_PATH"];
      delete process.env["SUPABASE_SERVICE_ROLE_KEY"];
      process.env["META_APP_SECRET"] = "test-vercel-meta-secret";
      process.env["VERCEL"] = "1";
      resetWebhookReliabilityStoreCache();

      const badRes = await handleApiRequest(
        new Request("https://selliboo.com.ng/api/webhooks/meta", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-hub-signature-256": "sha256=deadbeef",
          },
          body: JSON.stringify({ object: "page", entry: [] }),
        }),
      );
      expect(badRes?.status).toBe(401);
      expect(fs.existsSync(tmpStorePath)).toBe(false);

      // Valid signed webhook must NOT be acknowledged as 2xx when durable PostgreSQL is unavailable
      const rawBody = JSON.stringify({ object: "page", entry: [] });
      const sig = `sha256=${crypto.createHmac("sha256", "test-vercel-meta-secret").update(rawBody).digest("hex")}`;
      const validRes = await handleApiRequest(
        new Request("https://selliboo.com.ng/api/webhooks/meta", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-hub-signature-256": sig,
          },
          body: rawBody,
        }),
      );
      expect(validRes?.status).toBe(503);
      expect(validRes?.headers.get("retry-after")).toBe("30");
      const validJson = (await validRes?.json()) as { code?: string; durable?: boolean };
      expect(validJson.code).toBe("webhook_storage_unavailable");
      expect(validJson.durable).toBe(false);
      expect(fs.existsSync(tmpStorePath)).toBe(false);
    } finally {
      if (prevVitest === undefined) delete process.env["VITEST"];
      else process.env["VITEST"] = prevVitest;
      if (prevNodeEnv === undefined) delete process.env["NODE_ENV"];
      else process.env["NODE_ENV"] = prevNodeEnv;
      if (prevStorePath === undefined) delete process.env["WEBHOOK_STORE_PATH"];
      else process.env["WEBHOOK_STORE_PATH"] = prevStorePath;
      if (prevMetaSecret === undefined) delete process.env["META_APP_SECRET"];
      else process.env["META_APP_SECRET"] = prevMetaSecret;
      if (prevServiceKey === undefined) delete process.env["SUPABASE_SERVICE_ROLE_KEY"];
      else process.env["SUPABASE_SERVICE_ROLE_KEY"] = prevServiceKey;
      fs.rmSync(tmpStorePath, { force: true });
      resetWebhookReliabilityStoreCache();
    }
  });

  it("omits forced login prompt by default and only sets it when switch_account=1 is requested", async () => {
    process.env["META_FACEBOOK_CONFIG_ID"] = "888777666555444";
    globalThis.fetch = vi.fn(async (input) => {
      const r = mockSupabaseForUser("u_switch_prompt")(String(input));
      if (r) return r;
      throw new Error(`Unexpected fetch: ${String(input)}`);
    });

    const normalUnified = await handleApiRequest(
      makeAuthRequest("https://selliboo.com.ng/api/oauth/meta/start?channel=facebook"),
    );
    const normalUnifiedUrl = new URL(((await normalUnified!.json()) as { url: string }).url);
    expect(normalUnifiedUrl.searchParams.get("prompt")).toBeNull();

    const switchUnified = await handleApiRequest(
      makeAuthRequest(
        "https://selliboo.com.ng/api/oauth/meta/start?channel=facebook&switch_account=1",
      ),
    );
    const switchUnifiedUrl = new URL(((await switchUnified!.json()) as { url: string }).url);
    expect(switchUnifiedUrl.searchParams.get("prompt")).toBe("login");

    delete process.env["META_FACEBOOK_CONFIG_ID"];
    const normalScope = await handleApiRequest(
      makeAuthRequest("https://selliboo.com.ng/api/oauth/meta/start?channel=facebook"),
    );
    const normalScopeUrl = new URL(((await normalScope!.json()) as { url: string }).url);
    expect(normalScopeUrl.searchParams.get("auth_type")).toBeNull();

    const switchScope = await handleApiRequest(
      makeAuthRequest(
        "https://selliboo.com.ng/api/oauth/meta/start?channel=facebook&switch_account=1",
      ),
    );
    const switchScopeUrl = new URL(((await switchScope!.json()) as { url: string }).url);
    expect(switchScopeUrl.searchParams.get("auth_type")).toBe("reauthenticate");
  });

  it("connects Meta Ads incrementally without overwriting existing inbox channels and auto-syncs ad accounts", async () => {
    const userId = `u_ads_inc_${crypto.randomUUID().slice(0, 6)}`;
    await upsertTenantChannels(userId, (cur) => ({
      ...cur,
      facebook: {
        connected: true,
        connectionMode: "oauth",
        pageId: "pg_existing_shop",
        pageName: "Lagos Boutique Page",
        accessToken: "existing_fb_tok",
        updatedAt: new Date().toISOString(),
      },
      instagram: {
        connected: true,
        connectionMode: "oauth",
        authProvider: "instagram_login",
        accountId: "ig_existing_shop",
        handle: "lagos.boutique",
        accessToken: "existing_ig_tok",
        updatedAt: new Date().toISOString(),
      },
    }));

    globalThis.fetch = vi.fn(async (input) => {
      const url = String(input);
      const r = mockSupabaseForUser(userId)(url);
      if (r) return r;
      if (url.startsWith("https://graph.facebook.com/v21.0/oauth/access_token")) {
        return new Response(JSON.stringify({ access_token: "ads_user_tok_999" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.startsWith("https://graph.facebook.com/v21.0/me?fields=id")) {
        return new Response(JSON.stringify({ id: "meta_u_ads_1" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.startsWith("https://graph.facebook.com/v21.0/me/permissions")) {
        return new Response(
          JSON.stringify({
            data: [
              { permission: "ads_read", status: "granted" },
              { permission: "ads_management", status: "granted" },
              { permission: "pages_manage_ads", status: "granted" },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.startsWith("https://graph.facebook.com/v21.0/me/accounts")) {
        return new Response(
          JSON.stringify({
            data: [
              { id: "pg_other_1", name: "Other Page 1", access_token: "other_1" },
              { id: "pg_other_2", name: "Other Page 2", access_token: "other_2" },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.startsWith("https://graph.facebook.com/v21.0/me/adaccounts")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "act_5551234",
                name: "Lagos Boutique Ads",
                currency: "NGN",
                timezone_name: "Africa/Lagos",
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.startsWith("https://graph.facebook.com/v21.0/")) {
        return new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    // Global META_CONFIG_ID set, but channel=ads runs standard OAuth scopes when META_ADS_CONFIG_ID is unset
    process.env["META_CONFIG_ID"] = "233613659999999";
    const startRes = await handleApiRequest(
      makeAuthRequest("https://selliboo.com.ng/api/oauth/meta/start?channel=ads"),
    );
    expect(startRes?.status).toBe(200);
    const startJson = (await startRes!.json()) as { mode?: string; url: string };
    expect(startJson.mode).toBe("oauth_scopes");
    const authUrl = new URL(startJson.url);
    expect(authUrl.searchParams.get("config_id")).toBeNull();
    expect(authUrl.searchParams.get("scope")).toContain("ads_management");

    const state = authUrl.searchParams.get("state")!;
    const cbRes = await handleApiRequest(
      new Request(
        `https://selliboo.com.ng/api/oauth/meta/callback?code=ads_code_1&state=${encodeURIComponent(state)}`,
      ),
    );
    expect(cbRes?.status).toBe(200);
    const html = await cbRes!.text();
    expect(html).toContain("OJA_META_OAUTH_SUCCESS");
    expect(html).toContain("Connected Meta Ads (Lagos Boutique Ads) to Selliboo.");
    expect(html).not.toContain('"requiresAssetConfirmation":true');

    // Existing Facebook & Instagram inbox connections stayed completely intact
    const ch = await getTenantChannels(userId, { bypassCache: true });
    expect(ch?.facebook?.pageId).toBe("pg_existing_shop");
    expect(ch?.facebook?.accessToken).toBe("existing_fb_tok");
    expect(ch?.instagram?.handle).toBe("lagos.boutique");
    expect(ch?.instagram?.authProvider).toBe("instagram_login");

    // Ad Account is immediately synced & ready inside Ads Manager
    const adsWs = await getAdsWorkspaceForUser(userId);
    expect(adsWs.adAccounts).toHaveLength(1);
    expect(adsWs.adAccounts[0]?.adAccountId).toBe("act_5551234");
    expect(adsWs.adAccounts[0]?.name).toBe("Lagos Boutique Ads");
    expect(adsWs.adAccounts[0]?.selected).toBe(true);
  });

  it("hydrates connected channels from Postgres public.social_connections when JSON store is missing them", async () => {
    const userId = `u_pg_hydrate_${crypto.randomUUID().slice(0, 6)}`;
    process.env["SUPABASE_URL"] = "https://example.supabase.co";
    process.env["SUPABASE_SERVICE_ROLE_KEY"] = "test_service_role_key";

    globalThis.fetch = vi.fn(async (input) => {
      const url = String(input);
      if (url.includes("/storage/v1/object/oja-storefronts/storefronts.json")) {
        return new Response(JSON.stringify({ statusCode: "404", message: "Object not found" }), {
          status: 404,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/rest/v1/social_connections")) {
        return new Response(
          JSON.stringify([
            {
              platform: "instagram",
              account_id: "17841499990001",
              account_name: "justusose",
              access_token: "pg_restored_ig_tok",
              refresh_token: null,
              token_expires_at: "2027-01-01T00:00:00.000Z",
              status: "connected",
              updated_at: "2026-12-07T18:00:00.000Z",
            },
          ]),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const ch = await getTenantChannels(userId, { bypassCache: true });
    expect(ch?.instagram?.connected).toBe(true);
    expect(ch?.instagram?.accountId).toBe("17841499990001");
    expect(ch?.instagram?.handle).toBe("justusose");
    expect(ch?.instagram?.accessToken).toBe("pg_restored_ig_tok");
  });

  it("strips legacy Ads-only scopes from META_FACEBOOK_SCOPES while rejecting excluded tokens", async () => {
    process.env["META_FACEBOOK_SCOPES"] =
      "pages_show_list,pages_read_engagement,pages_messaging,ads_read,ads_management";
    globalThis.fetch = vi.fn(async (input) => {
      const r = mockSupabaseForUser("u_legacy_fb_scopes")(String(input));
      if (r) return r;
      throw new Error(`Unexpected fetch: ${String(input)}`);
    });

    const okRes = await handleApiRequest(
      makeAuthRequest("https://selliboo.com.ng/api/oauth/meta/start?channel=facebook"),
    );
    expect(okRes?.status).toBe(200);
    const okJson = (await okRes!.json()) as { url: string };
    const scopes = new URL(okJson.url).searchParams.get("scope") || "";
    expect(scopes).toContain("pages_show_list");
    expect(scopes).toContain("pages_messaging");
    expect(scopes).not.toContain("ads_read");
    expect(scopes).not.toContain("ads_management");
    expect(scopes).not.toContain("facebook_branded_content_ads_brand");

    process.env["META_FACEBOOK_SCOPES"] =
      "pages_show_list,pages_messaging,facebook_branded_content_ads_brand";
    const strippedExcludedRes = await handleApiRequest(
      makeAuthRequest("https://selliboo.com.ng/api/oauth/meta/start?channel=facebook"),
    );
    expect(strippedExcludedRes?.status).toBe(200);
    const strippedJson = (await strippedExcludedRes!.json()) as { url: string };
    const strippedScopes = new URL(strippedJson.url).searchParams.get("scope") || "";
    expect(strippedScopes).toContain("pages_show_list");
    expect(strippedScopes).toContain("pages_messaging");
    expect(strippedScopes).not.toContain("facebook_branded_content_ads_brand");

    process.env["META_FACEBOOK_SCOPES"] = "pages_show_list,totally_invalid_scope";
    const blockedRes = await handleApiRequest(
      makeAuthRequest("https://selliboo.com.ng/api/oauth/meta/start?channel=facebook"),
    );
    expect(blockedRes?.status).toBe(400);
  });

  it("marks instagramOAuthAvailable false when INSTAGRAM_APP_ID equals META_APP_ID so UI uses Meta Instagram OAuth", async () => {
    process.env["META_APP_ID"] = "2673130536451402";
    process.env["META_APP_SECRET"] = "meta_secret_dup_check";
    process.env["INSTAGRAM_APP_ID"] = "2673130536451402";
    process.env["INSTAGRAM_APP_SECRET"] = "ig_secret_dup_check";
    globalThis.fetch = vi.fn(async (input) => {
      const r = mockSupabaseForUser("u_ig_dup_id")(String(input));
      if (r) return r;
      throw new Error(`Unexpected fetch: ${String(input)}`);
    });

    const statusRes = await handleApiRequest(
      makeAuthRequest("https://selliboo.com.ng/api/channels"),
    );
    expect(statusRes?.status).toBe(200);
    const body = (await statusRes!.json()) as {
      channels: { instagramOAuthAvailable: boolean; metaOAuthAvailable: boolean };
    };
    expect(body.channels.metaOAuthAvailable).toBe(true);
    expect(body.channels.instagramOAuthAvailable).toBe(false);
  });

  it("allows linked-Page pages_manage_metadata scope in META_INSTAGRAM_SCOPES", async () => {
    process.env["META_APP_ID"] = "2673130536451402";
    process.env["META_APP_SECRET"] = "meta_secret_ig_scope";
    process.env["META_INSTAGRAM_SCOPES"] =
      "instagram_basic,instagram_manage_messages,pages_show_list,pages_read_engagement,pages_manage_metadata,business_management";
    globalThis.fetch = vi.fn(async (input) => {
      const r = mockSupabaseForUser("u_ig_meta_scope")(String(input));
      if (r) return r;
      throw new Error(`Unexpected fetch: ${String(input)}`);
    });

    const okRes = await handleApiRequest(
      makeAuthRequest("https://selliboo.com.ng/api/oauth/meta/start?channel=instagram"),
    );
    expect(okRes?.status).toBe(200);
    const okJson = (await okRes!.json()) as { url: string };
    const scopes = new URL(okJson.url).searchParams.get("scope") || "";
    expect(scopes).toContain("instagram_basic");
    expect(scopes).toContain("pages_manage_metadata");
  });

  it("returns OJA_META_OAUTH_ERROR with Edit access guidance when Facebook returns 0 Pages, and discovers Business Portfolio Pages via /me/assigned_pages", async () => {
    process.env["META_APP_ID"] = "2673130536451402";
    process.env["META_APP_SECRET"] = "meta_secret_fb_pages";
    const userId = `u_fb_zero_${crypto.randomUUID().slice(0, 6)}`;

    // Case 1: both /me/accounts and /me/assigned_pages empty -> honest error (NOT fake green success)
    globalThis.fetch = vi.fn(async (input) => {
      const url = String(input);
      const r = mockSupabaseForUser(userId)(url);
      if (r) return r;
      if (url.includes("/oauth/access_token")) {
        return new Response(JSON.stringify({ access_token: "fb_tok_zero", expires_in: 5184000 }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/me?")) {
        return new Response(JSON.stringify({ id: "meta_u_zero", name: "Merchant Zero" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (
        url.includes("/me/accounts") ||
        url.includes("/me/assigned_pages") ||
        url.includes("/me/businesses")
      ) {
        return new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ data: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });

    const startRes1 = await handleApiRequest(
      makeAuthRequest("https://selliboo.com.ng/api/oauth/meta/start?channel=facebook"),
    );
    expect(startRes1?.status).toBe(200);
    const startJson1 = (await startRes1!.json()) as { url: string };
    const state1 = new URL(startJson1.url).searchParams.get("state")!;
    const cb1 = await handleApiRequest(
      new Request(
        `https://selliboo.com.ng/api/oauth/meta/callback?code=code_zero&state=${encodeURIComponent(state1)}`,
      ),
    );
    const html1 = await cb1!.text();
    expect(html1).toContain("OJA_META_OAUTH_ERROR");
    expect(html1).not.toContain("OJA_META_OAUTH_SUCCESS");
    expect(html1).toContain("Edit access");

    // Case 2: /me/accounts empty, /me/assigned_pages returns Business Portfolio Page -> connects!
    globalThis.fetch = vi.fn(async (input) => {
      const url = String(input);
      const r = mockSupabaseForUser(userId)(url);
      if (r) return r;
      if (url.includes("/oauth/access_token")) {
        return new Response(
          JSON.stringify({ access_token: "fb_tok_assigned", expires_in: 5184000 }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/me?")) {
        return new Response(JSON.stringify({ id: "meta_u_assigned", name: "Merchant Assigned" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/me/accounts")) {
        return new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/me/assigned_pages")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "pg_assigned_77",
                name: "Portfolio Boutique",
                access_token: "pg_assigned_tok_77",
                tasks: ["MANAGE", "MESSAGING"],
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/subscribed_apps")) {
        return new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ data: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });

    const startRes2 = await handleApiRequest(
      makeAuthRequest("https://selliboo.com.ng/api/oauth/meta/start?channel=facebook"),
    );
    const startJson2 = (await startRes2!.json()) as { url: string };
    const state2 = new URL(startJson2.url).searchParams.get("state")!;
    const cb2 = await handleApiRequest(
      new Request(
        `https://selliboo.com.ng/api/oauth/meta/callback?code=code_assigned&state=${encodeURIComponent(state2)}`,
      ),
    );
    const html2 = await cb2!.text();
    expect(html2).toContain("OJA_META_OAUTH_SUCCESS");
    const saved = await getTenantChannels(userId, { bypassCache: true });
    expect(saved?.facebook?.connected).toBe(true);
    expect(saved?.facebook?.pageId).toBe("pg_assigned_77");
    expect(saved?.facebook?.pageName).toBe("Portfolio Boutique");
  });

  it("preserves existing Postgres social_connections rows when Storage JSON is stale and only deletes explicitly disconnected platforms", async () => {
    const userId = `u_pg_preserve_${crypto.randomUUID().slice(0, 6)}`;
    process.env["SUPABASE_URL"] = "https://example.supabase.co";
    process.env["SUPABASE_SERVICE_ROLE_KEY"] = "test_service_role_key";

    const deleteCalls: string[] = [];
    const upsertBodies: unknown[] = [];
    let pgInstagramConnected = true;

    globalThis.fetch = vi.fn(async (input, init) => {
      const url = String(input);
      const method = (init?.method || "GET").toUpperCase();
      if (url.includes("/storage/v1/bucket")) {
        return new Response(JSON.stringify({ id: "oja-storefronts", name: "oja-storefronts" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/storage/v1/object/oja-storefronts/storefronts.json")) {
        if (method === "GET") {
          // Simulate stale/empty JSON file that does NOT yet contain instagram
          return new Response(JSON.stringify({ storefronts: {}, channels: {} }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response(JSON.stringify({ Key: "oja-storefronts/storefronts.json" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/rest/v1/social_connections")) {
        if (method === "GET") {
          const rows = pgInstagramConnected
            ? [
                {
                  platform: "instagram",
                  account_id: "17841488880001",
                  account_name: "justusose",
                  access_token: "pg_ig_tok",
                  refresh_token: null,
                  token_expires_at: "2027-01-01T00:00:00.000Z",
                  status: "connected",
                  updated_at: "2026-12-07T18:00:00.000Z",
                },
              ]
            : [];
          return new Response(JSON.stringify(rows), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (method === "POST") {
          upsertBodies.push(JSON.parse(String(init?.body || "[]")));
          return new Response(JSON.stringify([]), {
            status: 201,
            headers: { "content-type": "application/json" },
          });
        }
        if (method === "DELETE") {
          deleteCalls.push(url);
          if (url.includes("instagram")) pgInstagramConnected = false;
          return new Response(null, { status: 204 });
        }
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });

    // Save Facebook while storefronts.json is stale/empty — Instagram in Postgres MUST stay intact
    const afterFb = await upsertTenantChannels(userId, (cur) => ({
      ...cur,
      facebook: {
        connected: true,
        pageId: "pg_fresh_1",
        pageName: "LiteBite Snacks",
        accessToken: "fb_fresh_tok",
        updatedAt: "2026-12-07T19:00:00.000Z",
      },
    }));
    expect(afterFb.instagram?.connected).toBe(true);
    expect(afterFb.facebook?.connected).toBe(true);
    expect(deleteCalls).toHaveLength(0);
    expect(upsertBodies.length).toBeGreaterThan(0);

    // Explicitly disconnect Instagram -> issues targeted platform=in.(instagram) DELETE
    await upsertTenantChannels(userId, (cur) => ({
      ...cur,
      instagram: {
        connected: false,
        accountId: "",
        handle: "",
        updatedAt: "2026-12-07T19:01:00.000Z",
      },
    }));
    expect(deleteCalls).toHaveLength(1);
    expect(deleteCalls[0]).toContain("platform=in.(instagram)");
    expect(deleteCalls[0]).not.toContain("not.in.");
  });

  it("auto-connects single Facebook Page and single Instagram immediately even when merchant has 2 WhatsApp numbers and 3 Ad Accounts, and scopes WhatsApp picker to WhatsApp only", async () => {
    process.env["META_APP_ID"] = "2673130536451402";
    process.env["META_APP_SECRET"] = "meta_secret_scoped_channels";
    const userId = `u_scoped_7_${crypto.randomUUID().slice(0, 6)}`;

    globalThis.fetch = vi.fn(async (input) => {
      const url = String(input);
      const r = mockSupabaseForUser(userId)(url);
      if (r) return r;
      if (url.includes("/oauth/access_token")) {
        return new Response(JSON.stringify({ access_token: "tok_scoped_7", expires_in: 5184000 }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/debug_token")) {
        return new Response(
          JSON.stringify({
            data: {
              is_valid: true,
              user_id: "meta_u_scoped_7",
              scopes: [
                "pages_show_list",
                "pages_read_engagement",
                "pages_messaging",
                "instagram_basic",
                "instagram_manage_messages",
                "whatsapp_business_messaging",
                "ads_read",
                "ads_management",
              ],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/me?")) {
        return new Response(JSON.stringify({ id: "meta_u_scoped_7", name: "Impulse Studio" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/me/accounts")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "657213564147378",
                name: "Selliboo",
                access_token: "pg_tok_selliboo",
                tasks: ["MANAGE", "CREATE_CONTENT", "MODERATE", "MESSAGING"],
                instagram_business_account: {
                  id: "17841475602380796",
                  username: "official_selliboo",
                },
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/me/businesses")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "biz_impulse",
                name: "Impulse Studio Limited",
                owned_whatsapp_business_accounts: {
                  data: [
                    {
                      id: "waba_1",
                      name: "Test Messaging Account",
                      phone_numbers: {
                        data: [
                          {
                            id: "wa_phone_1",
                            display_phone_number: "+1 555-159-7271",
                            verified_name: "Test Number",
                          },
                        ],
                      },
                    },
                    {
                      id: "waba_2",
                      name: "Impulse Studio Limited",
                      phone_numbers: {
                        data: [
                          {
                            id: "wa_phone_2",
                            display_phone_number: "+234 704 668 3389",
                            verified_name: "Impulse Studio Limited",
                          },
                        ],
                      },
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/me/adaccounts")) {
        return new Response(
          JSON.stringify({
            data: [
              { id: "act_1", name: "Ad Account 1" },
              { id: "act_2", name: "Ad Account 2" },
              { id: "act_3", name: "Ad Account 3" },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/subscribed_apps")) {
        return new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ data: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });

    // 1. Connect Facebook -> immediately connects ONLY Selliboo Page (NO picker!)
    const fbStart = await handleApiRequest(
      makeAuthRequest("https://selliboo.com.ng/api/oauth/meta/start?channel=facebook"),
    );
    const fbState = new URL(((await fbStart!.json()) as { url: string }).url).searchParams.get(
      "state",
    )!;
    const fbCb = await handleApiRequest(
      new Request(
        `https://selliboo.com.ng/api/oauth/meta/callback?code=c_fb&state=${encodeURIComponent(fbState)}`,
      ),
    );
    const fbHtml = await fbCb!.text();
    expect(fbHtml).toContain("OJA_META_OAUTH_SUCCESS");
    expect(fbHtml).not.toContain('"requiresAssetConfirmation":true');
    expect(fbHtml).toContain("Connected Facebook (Selliboo) to Selliboo.");
    const afterFb = await getTenantChannels(userId, { bypassCache: true });
    expect(afterFb?.facebook?.connected).toBe(true);
    expect(afterFb?.facebook?.pageId).toBe("657213564147378");
    expect(afterFb?.instagram?.connected).not.toBe(true);

    // 2. Connect Instagram -> immediately connects @official_selliboo (NO picker!) and keeps Facebook
    const igStart = await handleApiRequest(
      makeAuthRequest("https://selliboo.com.ng/api/oauth/meta/start?channel=instagram"),
    );
    const igState = new URL(((await igStart!.json()) as { url: string }).url).searchParams.get(
      "state",
    )!;
    const igCb = await handleApiRequest(
      new Request(
        `https://selliboo.com.ng/api/oauth/meta/callback?code=c_ig&state=${encodeURIComponent(igState)}`,
      ),
    );
    const igHtml = await igCb!.text();
    expect(igHtml).toContain("OJA_META_OAUTH_SUCCESS");
    expect(igHtml).not.toContain('"requiresAssetConfirmation":true');
    expect(igHtml).toContain("Connected Instagram (@official_selliboo) to Selliboo.");
    const afterIg = await getTenantChannels(userId, { bypassCache: true });
    expect(afterIg?.facebook?.connected).toBe(true);
    expect(afterIg?.instagram?.connected).toBe(true);
    expect(afterIg?.instagram?.handle).toBe("official_selliboo");

    // 3. Connect WhatsApp -> has 2 numbers, so picker opens with ONLY the 2 WhatsApp numbers
    const waStart = await handleApiRequest(
      makeAuthRequest("https://selliboo.com.ng/api/oauth/meta/start?channel=whatsapp"),
    );
    const waState = new URL(((await waStart!.json()) as { url: string }).url).searchParams.get(
      "state",
    )!;
    const waCb = await handleApiRequest(
      new Request(
        `https://selliboo.com.ng/api/oauth/meta/callback?code=c_wa&state=${encodeURIComponent(waState)}`,
      ),
    );
    const waHtml = await waCb!.text();
    expect(waHtml).toContain('"requiresAssetConfirmation":true');
    expect(waHtml).toContain("Found 2 WhatsApp Business numbers.");
    const sessionMatch = /"discoverySessionId":"([^"]+)"/.exec(waHtml);
    expect(sessionMatch?.[1]).toBeTruthy();
    const sessRes = await handleApiRequest(
      makeAuthRequest(`https://selliboo.com.ng/api/meta/discovery/session/${sessionMatch![1]}`),
    );
    const sessJson = (await sessRes!.json()) as {
      session: { assets: Array<{ assetType: string; assetId: string }> };
    };
    expect(sessJson.session.assets).toHaveLength(2);
    expect(sessJson.session.assets.every((a) => a.assetType === "whatsapp_waba")).toBe(true);
  });
});

describe("distributed OAuth replay protection", () => {
  it("lets exactly one of two concurrent callbacks consume a state", async () => {
    process.env["META_CONFIG_ID"] = "888777666555444";
    globalThis.fetch = mockMetaTokenAndSinglePage("u_race", () => {});
    const startRes = await handleApiRequest(
      makeAuthRequest("https://selliboo.com.ng/api/oauth/meta/start?channel=facebook"),
    );
    const { url } = (await startRes!.json()) as { url: string };
    const state = new URL(url).searchParams.get("state")!;
    const cb = () =>
      handleApiRequest(
        new Request(
          `https://selliboo.com.ng/api/oauth/meta/callback?code=c&state=${encodeURIComponent(state)}`,
        ),
      );
    const results = await Promise.all([cb(), cb()]);
    expect(results.map((r) => r!.status).sort()).toEqual([200, 400]);
  });

  it("rejects a validly signed state that has no stored session", async () => {
    process.env["META_CONFIG_ID"] = "888777666555444";
    globalThis.fetch = mockMetaTokenAndSinglePage("u_missing", () => {});
    const startRes = await handleApiRequest(
      makeAuthRequest("https://selliboo.com.ng/api/oauth/meta/start?channel=facebook"),
    );
    const { url } = (await startRes!.json()) as { url: string };
    const state = new URL(url).searchParams.get("state")!;
    sharedOAuthSessions.clear();
    const res = await handleApiRequest(
      new Request(
        `https://selliboo.com.ng/api/oauth/meta/callback?code=c&state=${encodeURIComponent(state)}`,
      ),
    );
    expect(res?.status).toBe(400);
  });

  it("fails closed when the shared session store is unavailable", async () => {
    process.env["META_CONFIG_ID"] = "888777666555444";
    globalThis.fetch = mockMetaTokenAndSinglePage("u_down", () => {});
    const failing = {
      create: async () => {
        const { OAuthSessionStoreUnavailableError } = await import(
          "../server/oauth-sessions.server"
        );
        throw new OAuthSessionStoreUnavailableError();
      },
      consume: async () => {
        throw new Error("down");
      },
    };
    setOAuthSessionStoreForTests(failing);
    try {
      const res = await handleApiRequest(
        makeAuthRequest("https://selliboo.com.ng/api/oauth/meta/start?channel=facebook"),
      );
      expect(res?.status).toBe(503);
    } finally {
      setOAuthSessionStoreForTests(sharedOAuthSessions);
    }
  });

  it("rejects a replayed TikTok callback state", async () => {
    process.env["TIKTOK_BUSINESS_APP_ID"] = "7000000000000000000";
    process.env["TIKTOK_BUSINESS_APP_SECRET"] = "tiktok-business-secret-value";
    globalThis.fetch = mockMetaTokenAndSinglePage("u_tiktok", () => {});
    const startRes = await handleApiRequest(
      makeAuthRequest("https://selliboo.com.ng/api/oauth/tiktok/start?accountType=business"),
    );
    expect(startRes?.status).toBe(200);
    const { url } = (await startRes!.json()) as { url: string };
    const state = new URL(url).searchParams.get("state")!;
    const cb = () =>
      handleApiRequest(
        new Request(
          `https://selliboo.com.ng/api/auth/tiktok/callback?error=access_denied&state=${encodeURIComponent(state)}`,
        ),
      );
    expect(await (await cb())!.text()).not.toContain("already been used");
    expect(await (await cb())!.text()).toContain("already been used");
  });
});

