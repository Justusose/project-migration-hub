import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MetaScopeValidationError, parseValidatedMetaScopes } from "../lib/meta-permissions";
import { clearOAuthStateNonceStoreForTests, handleApiRequest } from "../server/api.server";
import { clearMetaStoreForTests, resetMetaStoreCache } from "../server/meta-platform.server";
import { upsertTenantChannels } from "../server/storefront-store.server";
import {
  getTikTokRuntimeConfig,
  isTikTokOAuthConfigured,
  resolveTikTokAuthorizeUrl,
} from "../server/tiktok.server";
import {
  clearWebhookReliabilityStoreForTests,
  resetWebhookReliabilityStoreCache,
} from "../server/webhook-reliability.server";

const ENV_KEYS = [
  "META_APP_ID",
  "META_APP_SECRET",
  "META_REDIRECT_URI",
  "META_CONFIG_ID",
  "META_FACEBOOK_CONFIG_ID",
  "META_FACEBOOK_SCOPES",
  "META_ALL_SCOPES",
  "META_SCOPES",
  "META_DISABLE_PKCE",
  "META_TOKEN_ENCRYPTION_KEY",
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

    // Simulate a different serverless instance handling /callback with an empty RAM nonce store
    clearOAuthStateNonceStoreForTests();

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

  it("bypasses META_FACEBOOK_SCOPES validation when config_id handles Login for Business", async () => {
    process.env["META_FACEBOOK_SCOPES"] = "totally_invalid_scope_value";
    process.env["META_CONFIG_ID"] = "888777666555444";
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
    expect(new URL(withCapsJson.url!).searchParams.get("config_id")).toBe("888777666555444");

    delete process.env["META_CONFIG_ID"];
    const withoutConfigRes = await handleApiRequest(
      makeAuthRequest("https://selliboo.com.ng/api/oauth/meta/start?channel=facebook"),
    );
    expect(withoutConfigRes?.status).toBe(400);
  });

  it("accepts valid extended Meta env scopes while still rejecting unknown, feature, and cross-provider values", () => {
    expect(
      parseValidatedMetaScopes({
        configKey: "all",
        rawValue: "public_profile,email,pages_show_list,leads_retrieval,ads_read",
      }),
    ).toEqual(["public_profile", "email", "pages_show_list", "leads_retrieval", "ads_read"]);

    expect(
      parseValidatedMetaScopes({
        configKey: "facebook",
        rawValue: "pages_show_list,business_management",
      }),
    ).toEqual(["pages_show_list", "business_management"]);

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

    process.env["TIKTOK_BUSINESS_AUTH_URL"] = "https://www.tiktok.com/v2/auth/authorize/";
    const valid = resolveTikTokAuthorizeUrl({ state: "st_1" });
    expect(valid.configured).toBe(true);
    expect(valid.url).toContain("https://www.tiktok.com/v2/auth/authorize/");

    process.env["TIKTOK_BUSINESS_AUTH_URL"] = "https://business-api.tiktok.com/portal/auth";
    const blocked = resolveTikTokAuthorizeUrl({ state: "st_2" });
    expect(blocked.configured).toBe(true);
    expect(blocked.url).not.toContain("/portal/auth");
    expect(blocked.url).toContain("https://www.tiktok.com/v2/auth/authorize/");
  });

  it("writes webhook reliability store under os.tmpdir() when VERCEL=1", async () => {
    const prevVitest = process.env["VITEST"];
    const prevNodeEnv = process.env["NODE_ENV"];
    const prevStorePath = process.env["WEBHOOK_STORE_PATH"];
    const tmpStorePath = path.join(os.tmpdir(), "oja-data", "webhook-reliability-store.json");
    try {
      delete process.env["VITEST"];
      process.env["NODE_ENV"] = "production";
      delete process.env["WEBHOOK_STORE_PATH"];
      process.env["VERCEL"] = "1";
      resetWebhookReliabilityStoreCache();
      await clearWebhookReliabilityStoreForTests();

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
      expect(fs.existsSync(tmpStorePath)).toBe(true);
      await clearWebhookReliabilityStoreForTests();
    } finally {
      if (prevVitest === undefined) delete process.env["VITEST"];
      else process.env["VITEST"] = prevVitest;
      if (prevNodeEnv === undefined) delete process.env["NODE_ENV"];
      else process.env["NODE_ENV"] = prevNodeEnv;
      if (prevStorePath === undefined) delete process.env["WEBHOOK_STORE_PATH"];
      else process.env["WEBHOOK_STORE_PATH"] = prevStorePath;
      resetWebhookReliabilityStoreCache();
    }
  });
});
