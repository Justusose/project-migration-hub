import crypto from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MetaConfigValidationError,
  fetchAllMetaGraphPages,
  handleApiRequest,
  resolveMetaLoginConfig,
  resolveMetaLoginConfigId,
  summarizeMetaLoginConfigs,
} from "../server/api.server";
import {
  clearMetaStoreForTests,
  createMetaDiscoverySession,
  getMetaDiscoverySessionWithTokens,
  resetMetaStoreCache,
} from "../server/meta-platform.server";
import { getTenantChannels, upsertTenantChannels } from "../server/storefront-store.server";
import { normalizeNigerianWhatsApp } from "../lib/storefront-types";

const ENV_KEYS = [
  "META_APP_ID",
  "META_APP_SECRET",
  "META_REDIRECT_URI",
  "META_CONFIG_ID",
  "META_FACEBOOK_CONFIG_ID",
  "META_INSTAGRAM_CONFIG_ID",
  "META_WHATSAPP_CONFIG_ID",
  "META_ADS_CONFIG_ID",
  "META_LEADS_CONFIG_ID",
  "META_WHATSAPP_COEXISTENCE_DISABLED",
  "META_TOKEN_ENCRYPTION_KEY",
  "META_INSTAGRAM_CONFIG_ID_999111222",
  "SESSION_SECRET",
  "INSTAGRAM_APP_ID",
  "INSTAGRAM_APP_SECRET",
  "INSTAGRAM_REDIRECT_URI",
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

function extractPostMessagePayload(html: string): {
  type?: string;
  requiresAssetConfirmation?: boolean;
  discoverySessionId?: string;
  message?: string;
} {
  const match = html.match(/window\.opener\.postMessage\((\{[\s\S]*?\}),\s*"[^"]*"\);/);
  if (!match?.[1]) {
    throw new Error(`Could not extract postMessage payload from HTML: ${html.slice(0, 300)}`);
  }
  return JSON.parse(match[1]) as {
    type?: string;
    requiresAssetConfirmation?: boolean;
    discoverySessionId?: string;
    message?: string;
  };
}

beforeEach(async () => {
  await clearMetaStoreForTests();
  for (const k of ENV_KEYS) delete process.env[k];
  process.env["META_APP_ID"] = "123456789012345";
  process.env["META_APP_SECRET"] = "super-secret-meta-app-secret-value";
  process.env["SESSION_SECRET"] = "test-session-secret-p03-key";
  process.env["META_TOKEN_ENCRYPTION_KEY"] = "test-encryption-key-p03-32bytes!!";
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

describe("P03.1 — Meta Login for Business config resolver, PKCE, single-use state & allowlists", () => {
  it("routes login use cases to specific config IDs, falls back cleanly, and honors app-scoped overrides", () => {
    process.env["META_CONFIG_ID"] = "100000000001";
    process.env["META_INSTAGRAM_CONFIG_ID"] = "200000000002";
    process.env["META_WHATSAPP_CONFIG_ID"] = "300000000003";
    process.env["META_ADS_CONFIG_ID"] = "400000000004";
    process.env["META_LEADS_CONFIG_ID"] = "500000000005";
    process.env["META_INSTAGRAM_CONFIG_ID_999111222"] = "999999999999";

    const allCfg = resolveMetaLoginConfig("all");
    expect(allCfg.configured).toBe(true);
    expect(allCfg.configId).toBe("100000000001");
    expect(allCfg.envVarUsed).toBe("META_CONFIG_ID");
    expect(allCfg.tokenType).toBe("system_user_token");

    // facebook stays isolated from global META_CONFIG_ID so basic Page login never inherits Ads/Dataset configs
    const fbCfg = resolveMetaLoginConfig("facebook");
    expect(fbCfg.configId).toBe("");
    expect(fbCfg.envVarUsed).toBeNull();
    expect(fbCfg.tokenType).toBe("user_token");

    // dedicated overrides win
    expect(resolveMetaLoginConfig("instagram").configId).toBe("200000000002");
    expect(resolveMetaLoginConfig("whatsapp").configId).toBe("300000000003");
    expect(resolveMetaLoginConfig("whatsapp_embedded").configId).toBe("300000000003");
    expect(resolveMetaLoginConfig("ads").configId).toBe("400000000004");
    expect(resolveMetaLoginConfig("leads").configId).toBe("500000000005");

    // identity uses standard user_token
    const identityCfg = resolveMetaLoginConfig("identity");
    expect(identityCfg.tokenType).toBe("user_token");

    // app-scoped override takes precedence for matching appId
    const appScopedIg = resolveMetaLoginConfig("instagram", { appId: "999111222" });
    expect(appScopedIg.configId).toBe("999999999999");
    expect(appScopedIg.envVarUsed).toBe("META_INSTAGRAM_CONFIG_ID_999111222");

    // backward-compatible string helper
    expect(resolveMetaLoginConfigId("instagram")).toBe("200000000002");
    expect(resolveMetaLoginConfigId("all")).toBe("100000000001");

    // readiness summary covers all registered use cases without exposing secrets
    const summary = summarizeMetaLoginConfigs();
    expect(summary.length).toBe(6);
    expect(JSON.stringify(summary)).not.toContain("super-secret-meta-app-secret-value");
  });

  it("rejects malformed non-numeric config_id values in strict mode and on /api/oauth/meta/start", async () => {
    process.env["META_INSTAGRAM_CONFIG_ID"] = "abc!@#invalid";

    expect(() => resolveMetaLoginConfig("instagram", { strict: true })).toThrow(
      MetaConfigValidationError,
    );
    expect(resolveMetaLoginConfigId("instagram")).toBe("");

    const supa = mockSupabaseForUser("u_bad_cfg");
    globalThis.fetch = vi.fn(async (input) => {
      const url = String(input);
      const r = supa(url);
      if (r) return r;
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const res = await handleApiRequest(
      makeAuthRequest("https://selliboo.com.ng/api/oauth/meta/start?channel=instagram"),
    );
    expect(res?.status).toBe(400);
    const body = (await res?.json()) as { code?: string };
    expect(body.code).toBe("invalid_config_id");
  });

  it("rejects untrusted origin and untrusted redirect_uri on /api/oauth/meta/start", async () => {
    const supa = mockSupabaseForUser("u_allowlist");
    globalThis.fetch = vi.fn(async (input) => {
      const url = String(input);
      const r = supa(url);
      if (r) return r;
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const badOrigin = await handleApiRequest(
      makeAuthRequest(
        "https://selliboo.com.ng/api/oauth/meta/start?channel=facebook&origin=https%3A%2F%2Fevil.example.com",
      ),
    );
    expect(badOrigin?.status).toBe(400);
    expect(((await badOrigin?.json()) as { code?: string }).code).toBe("invalid_origin");

    const badRedirect = await handleApiRequest(
      makeAuthRequest(
        "https://selliboo.com.ng/api/oauth/meta/start?channel=facebook&redirect_uri=https%3A%2F%2Fevil.example.com%2Fsteal",
      ),
    );
    expect(badRedirect?.status).toBe(400);
    expect(((await badRedirect?.json()) as { code?: string }).code).toBe("invalid_redirect_uri");
  });

  it("emits PKCE S256 without embedding code_verifier in state, omits scope when config_id is set, and rejects replayed/tampered state", async () => {
    process.env["META_FACEBOOK_CONFIG_ID"] = "888777666555444";
    const userId = "u_pkce_state";
    const supa = mockSupabaseForUser(userId);
    let capturedVerifier: string | null = null;

    globalThis.fetch = vi.fn(async (input) => {
      const url = String(input);
      const r = supa(url);
      if (r) return r;

      if (url.includes("/oauth/access_token")) {
        const parsed = new URL(url);
        if (parsed.searchParams.has("code")) {
          capturedVerifier = parsed.searchParams.get("code_verifier");
        }
        return new Response(
          JSON.stringify({ access_token: "tok_suat_pkce_123", token_type: "bearer" }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/debug_token")) {
        return new Response(
          JSON.stringify({
            data: {
              is_valid: true,
              app_id: process.env["META_APP_ID"],
              user_id: "meta_u_1",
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
                id: "pg_single_pkce",
                name: "PKCE Shop",
                access_token: "page_tok_secret_pkce",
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

    const startRes = await handleApiRequest(
      makeAuthRequest("https://selliboo.com.ng/api/oauth/meta/start?channel=facebook"),
    );
    expect(startRes?.status).toBe(200);
    const startJson = (await startRes?.json()) as {
      url: string;
      mode: string;
      configId?: string;
    };
    expect(startJson.mode).toBe("unified_login");
    expect(startJson.configId).toBe("888777666555444");

    const authUrl = new URL(startJson.url);
    expect(authUrl.origin + authUrl.pathname).toBe("https://www.facebook.com/dialog/oauth");
    expect(authUrl.searchParams.get("config_id")).toBe("888777666555444");
    expect(authUrl.searchParams.get("override_default_response_type")).toBe("true");
    expect(authUrl.searchParams.get("scope")).toBeNull();
    const challenge = authUrl.searchParams.get("code_challenge");
    expect(challenge).toBeTruthy();
    expect(authUrl.searchParams.get("code_challenge_method")).toBe("S256");

    const state = authUrl.searchParams.get("state")!;
    expect(state).toBeTruthy();

    // Verify client-visible state payload does NOT contain code_verifier
    const statePart = state.split(".")[0] ?? "";
    const statePayloadRaw = Buffer.from(statePart, "base64url").toString("utf8");
    expect(statePayloadRaw).not.toContain("code_verifier");
    expect(statePayloadRaw).not.toContain("codeVerifier");

    // Tampered state rejected
    const tamperedRes = await handleApiRequest(
      new Request(
        `https://selliboo.com.ng/api/oauth/meta/callback?code=abc&state=${encodeURIComponent(state + "x")}`,
      ),
    );
    expect(tamperedRes?.status).toBe(400);

    // First callback succeeds and sends matching PKCE code_verifier
    const cb1 = await handleApiRequest(
      new Request(
        `https://selliboo.com.ng/api/oauth/meta/callback?code=auth_code_1&state=${encodeURIComponent(state)}`,
      ),
    );
    expect(cb1?.status).toBe(200);
    expect(capturedVerifier).toBeTruthy();
    expect(sha256Base64Url(capturedVerifier!)).toBe(challenge);
    expect(statePayloadRaw).not.toContain(capturedVerifier!);

    // Response HTML must never leak tokens or app secret
    const cb1Html = await cb1!.text();
    expect(cb1Html).not.toContain("tok_suat_pkce_123");
    expect(cb1Html).not.toContain("page_tok_secret_pkce");
    expect(cb1Html).not.toContain("super-secret-meta-app-secret-value");

    // Replaying the same state is rejected (single-use nonce)
    const cbReplay = await handleApiRequest(
      new Request(
        `https://selliboo.com.ng/api/oauth/meta/callback?code=auth_code_2&state=${encodeURIComponent(state)}`,
      ),
    );
    expect(cbReplay?.status).toBe(400);
    const replayHtml = await cbReplay!.text();
    expect(replayHtml).toContain("already been used");
  });

  it("consumes single-use state even when Meta returns error=access_denied", async () => {
    process.env["META_CONFIG_ID"] = "888777666555444";
    const supa = mockSupabaseForUser("u_denied_replay");
    globalThis.fetch = vi.fn(async (input) => {
      const r = supa(String(input));
      if (r) return r;
      throw new Error(`Unexpected fetch: ${String(input)}`);
    });

    const startRes = await handleApiRequest(
      makeAuthRequest("https://selliboo.com.ng/api/oauth/meta/start?channel=facebook"),
    );
    const { url } = (await startRes!.json()) as { url: string };
    const state = new URL(url).searchParams.get("state")!;

    const deniedCb = await handleApiRequest(
      new Request(
        `https://selliboo.com.ng/api/oauth/meta/callback?error=access_denied&error_description=User+cancelled&state=${encodeURIComponent(state)}`,
      ),
    );
    expect(deniedCb?.status).toBe(400);

    // Replaying the cancelled state with a code MUST be rejected
    const replayAfterCancel = await handleApiRequest(
      new Request(
        `https://selliboo.com.ng/api/oauth/meta/callback?code=stolen&state=${encodeURIComponent(state)}`,
      ),
    );
    expect(replayAfterCancel?.status).toBe(400);
    expect(await replayAfterCancel!.text()).toContain("already been used");
  });
});

describe("P03.2 — Paginated discovery, asset picker session, tamper/conflict rejection & cancel", () => {
  it("paginates Meta Graph results, strips access_token from paging.next, and blocks non-Meta hosts", async () => {
    const requestedUrls: string[] = [];
    globalThis.fetch = vi.fn(async (input, init) => {
      const url = String(input);
      requestedUrls.push(url);
      const authHeader = new Headers(init?.headers).get("Authorization");
      expect(authHeader).toBe("Bearer secret_graph_tok");
      expect(url).not.toContain("leaked_tok_in_query");

      if (!url.includes("after=")) {
        return new Response(
          JSON.stringify({
            data: [{ id: "1" }, { id: "2" }],
            paging: {
              next: "https://graph.facebook.com/v21.0/me/accounts?after=cursor2&access_token=leaked_tok_in_query",
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("after=cursor2")) {
        return new Response(
          JSON.stringify({
            data: [{ id: "3" }],
            paging: {
              next: "https://169.254.169.254/latest/meta-data/",
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      throw new Error(`Blocked URL should never be fetched: ${url}`);
    });

    const result = await fetchAllMetaGraphPages<{ id: string }>(
      "https://graph.facebook.com/v21.0/me/accounts?limit=2",
      "secret_graph_tok",
    );
    expect(result.ok).toBe(true);
    expect(result.items).toEqual([{ id: "1" }, { id: "2" }, { id: "3" }]);
    expect(result.pagesFetched).toBe(2);
    expect(result.blockedNextUrl).toBe(true);
    expect(requestedUrls).toHaveLength(2);
  });

  it("defers multi-page Login for Business discovery to server session, preserves prior connection, confirms 2nd page, and blocks re-confirm", async () => {
    process.env["META_FACEBOOK_CONFIG_ID"] = "777666555444333";
    const userId = "u_multi_pages";
    const supa = mockSupabaseForUser(userId);

    // Seed pre-existing active FB connection
    await upsertTenantChannels(userId, (curr) => ({
      ...curr,
      facebook: {
        pageId: "pg_existing_0",
        pageName: "Original Store Page",
        accessToken: "orig_page_token",
        verifyToken: "vt_orig",
        connected: true,
        updatedAt: new Date().toISOString(),
      },
    }));

    globalThis.fetch = vi.fn(async (input) => {
      const url = String(input);
      const r = supa(url);
      if (r) return r;

      if (url.includes("/oauth/access_token")) {
        return new Response(JSON.stringify({ access_token: "tok_suat_multi" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/debug_token")) {
        return new Response(
          JSON.stringify({
            data: {
              is_valid: true,
              app_id: process.env["META_APP_ID"],
              user_id: "meta_u_multi",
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
              { permission: "pages_manage_posts", status: "declined" },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/me/accounts") && !url.includes("after=p2")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "pg_1",
                name: "Lagos Boutique",
                access_token: "raw_tok_pg_1",
                tasks: ["MANAGE", "CREATE_CONTENT", "MODERATE", "MESSAGING"],
                business: { id: "biz_1", name: "Ada Holdings" },
              },
            ],
            paging: { next: "https://graph.facebook.com/v21.0/me/accounts?after=p2" },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/me/accounts") && url.includes("after=p2")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "pg_2",
                name: "Abuja Flagship",
                access_token: "raw_tok_pg_2",
                tasks: ["ANALYZE"], // missing MESSAGING even though pages_messaging was granted
                business: { id: "biz_2", name: "Ada Abuja Ltd" },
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

    const startRes = await handleApiRequest(
      makeAuthRequest("https://selliboo.com.ng/api/oauth/meta/start?channel=facebook"),
    );
    const { url: oauthUrl } = (await startRes!.json()) as { url: string };
    const state = new URL(oauthUrl).searchParams.get("state")!;

    const cbRes = await handleApiRequest(
      new Request(
        `https://selliboo.com.ng/api/oauth/meta/callback?code=code_multi&state=${encodeURIComponent(state)}`,
      ),
    );
    expect(cbRes?.status).toBe(200);
    const payload = extractPostMessagePayload(await cbRes!.text());
    expect(payload.requiresAssetConfirmation).toBe(true);
    const sessionId = String(payload.discoverySessionId || "");
    expect(sessionId).toMatch(/^mds_/);

    // Prior connection MUST still be intact before merchant confirms!
    const beforeConfirm = await getTenantChannels(userId);
    expect(beforeConfirm?.facebook?.pageId).toBe("pg_existing_0");
    expect(beforeConfirm?.facebook?.pageName).toBe("Original Store Page");

    // Fetch discovery session: exposes both paginated pages, business names, declined scope & missing tasks, NEVER raw tokens
    const sessionRes = await handleApiRequest(
      makeAuthRequest(`https://selliboo.com.ng/api/meta/discovery/session/${sessionId}`),
    );
    expect(sessionRes?.status).toBe(200);
    const sessionRaw = await sessionRes!.text();
    expect(sessionRaw).not.toContain("raw_tok_pg_1");
    expect(sessionRaw).not.toContain("raw_tok_pg_2");
    expect(sessionRaw).not.toContain("tok_suat_multi");
    const sessionBody = JSON.parse(sessionRaw) as {
      session: {
        status: string;
        declinedScopes: string[];
        assets: Array<{
          assetId: string;
          businessName?: string;
          missingTasks?: string[];
          hasToken: boolean;
        }>;
      };
    };
    expect(sessionBody.session.status).toBe("pending");
    expect(sessionBody.session.declinedScopes).toContain("pages_manage_posts");
    expect(sessionBody.session.assets.map((a) => a.assetId)).toEqual(["pg_1", "pg_2"]);
    expect(sessionBody.session.assets[1]?.businessName).toBe("Ada Abuja Ltd");
    expect(sessionBody.session.assets[1]?.missingTasks?.length).toBeGreaterThan(0);

    // Tampered asset ID is rejected without mutating connections
    const tamperRes = await handleApiRequest(
      makeAuthRequest("https://selliboo.com.ng/api/meta/assets/confirm", {
        method: "POST",
        body: JSON.stringify({ sessionId, selectedAssetIds: ["pg_attacker_999"] }),
      }),
    );
    expect(tamperRes?.status).toBe(400);
    expect(((await tamperRes!.json()) as { code?: string }).code).toBe("meta_asset_tampered");
    expect((await getTenantChannels(userId))?.facebook?.pageId).toBe("pg_existing_0");

    // Confirm the 2nd Page explicitly
    const confirmRes = await handleApiRequest(
      makeAuthRequest("https://selliboo.com.ng/api/meta/assets/confirm", {
        method: "POST",
        body: JSON.stringify({ sessionId, selectedAssetIds: ["pg_2"] }),
      }),
    );
    expect(confirmRes?.status).toBe(200);
    const confirmJson = (await confirmRes!.json()) as {
      ok: boolean;
      healthProof?: Array<{
        assetId: string;
        subscribed: boolean;
        declinedScopes: string[];
        missingTasks: string[];
      }>;
    };
    expect(confirmJson.ok).toBe(true);
    // Partial grants (declined pages_manage_posts) + missing Page tasks -> honest "warning" health, never fake "healthy"
    expect(confirmJson.healthProof?.[0]?.assetId).toBe("pg_2");
    expect(confirmJson.healthProof?.[0]?.declinedScopes).toContain("pages_manage_posts");
    expect(confirmJson.healthProof?.[0]?.missingTasks).toContain("MESSAGING");

    const afterConfirm = await getTenantChannels(userId);
    expect(afterConfirm?.facebook?.lastHealthCheck?.status).toBe("warning");
    expect(afterConfirm?.facebook?.pageId).toBe("pg_2");
    expect(afterConfirm?.facebook?.pageName).toBe("Abuja Flagship");
    expect(afterConfirm?.facebook?.configId).toBe("777666555444333");
    expect(afterConfirm?.facebook?.appId).toBe("123456789012345");
    expect(afterConfirm?.facebook?.capabilitiesSnapshot?.declinedScopes).toContain(
      "pages_manage_posts",
    );

    // Confirmed session no longer yields raw tokens
    const storedAfter = await getMetaDiscoverySessionWithTokens({ userId, sessionId });
    expect(storedAfter.outcome).toBe("confirmed");

    // Re-confirming same session returns 409
    const reconfirmRes = await handleApiRequest(
      makeAuthRequest("https://selliboo.com.ng/api/meta/assets/confirm", {
        method: "POST",
        body: JSON.stringify({ sessionId, selectedAssetIds: ["pg_1"] }),
      }),
    );
    expect(reconfirmRes?.status).toBe(409);
    expect(((await reconfirmRes!.json()) as { code?: string }).code).toBe(
      "discovery_session_already_confirmed",
    );
  });

  it("discovers paginated assigned-only Instagram accounts without a linked Page and activates merchant choice", async () => {
    process.env["META_INSTAGRAM_CONFIG_ID"] = "977269761933823";
    const userId = "u_assigned_ig";
    const supa = mockSupabaseForUser(userId);

    globalThis.fetch = vi.fn(async (input) => {
      const url = String(input);
      const r = supa(url);
      if (r) return r;

      if (url.includes("/oauth/access_token")) {
        return new Response(JSON.stringify({ access_token: "suat_ig_tok" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/debug_token")) {
        return new Response(
          JSON.stringify({
            data: {
              is_valid: true,
              app_id: process.env["META_APP_ID"],
              user_id: "meta_ig_user",
              scopes: ["instagram_basic", "instagram_manage_messages"],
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
            ],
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
      if (url.includes("/me/assigned_instagram_accounts") && !url.includes("after=ig2")) {
        return new Response(
          JSON.stringify({
            data: [{ id: "ig_assigned_1", username: "brand_one" }],
            paging: {
              next: "https://graph.facebook.com/v21.0/me/assigned_instagram_accounts?after=ig2",
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/me/assigned_instagram_accounts") && url.includes("after=ig2")) {
        return new Response(
          JSON.stringify({
            data: [{ id: "ig_assigned_2", username: "brand_two" }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/me/businesses") || url.includes("/me/adaccounts")) {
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

    const startRes = await handleApiRequest(
      makeAuthRequest("https://selliboo.com.ng/api/oauth/meta/start?channel=instagram"),
    );
    const state = new URL(((await startRes!.json()) as { url: string }).url).searchParams.get(
      "state",
    )!;

    const cbRes = await handleApiRequest(
      new Request(
        `https://selliboo.com.ng/api/oauth/meta/callback?code=ig_code&state=${encodeURIComponent(state)}`,
      ),
    );
    const payload = extractPostMessagePayload(await cbRes!.text());
    expect(payload.requiresAssetConfirmation).toBe(true);
    const sessionId = String(payload.discoverySessionId);

    const sessionRes = await handleApiRequest(
      makeAuthRequest(`https://selliboo.com.ng/api/meta/discovery/session/${sessionId}`),
    );
    const sessionData = (await sessionRes!.json()) as {
      session: { assets: Array<{ assetId: string; isAssignedOnly?: boolean }> };
    };
    expect(sessionData.session.assets).toHaveLength(2);
    expect(sessionData.session.assets.every((a) => a.isAssignedOnly === true)).toBe(true);

    const confirmRes = await handleApiRequest(
      makeAuthRequest("https://selliboo.com.ng/api/meta/assets/confirm", {
        method: "POST",
        body: JSON.stringify({ sessionId, selectedAssetIds: ["ig_assigned_2"] }),
      }),
    );
    expect(confirmRes?.status).toBe(200);

    const channels = await getTenantChannels(userId);
    expect(channels?.instagram?.accountId).toBe("ig_assigned_2");
    expect(channels?.instagram?.handle).toBe("brand_two");
    expect(channels?.instagram?.tokenType).toBe("system_user_token");
    expect(channels?.instagram?.configId).toBe("977269761933823");
  });

  it("blocks cross-tenant asset conflicts (409), handles expiry (410), and cancels without touching prior connection", async () => {
    // Tenant A owns pg_shared_1, ig_shared_1, wa_shared_1
    await upsertTenantChannels("tenant_a", (curr) => ({
      ...curr,
      facebook: {
        pageId: "pg_shared_1",
        pageName: "Tenant A Page",
        accessToken: "tok_a_fb",
        verifyToken: "vt_a",
        connected: true,
        updatedAt: new Date().toISOString(),
      },
      instagram: {
        accountId: "ig_shared_1",
        handle: "tenant_a_ig",
        accessToken: "tok_a_ig",
        verifyToken: "vt_a",
        connected: true,
        updatedAt: new Date().toISOString(),
      },
      whatsapp: {
        phoneNumberId: "wa_shared_1",
        displayPhone: "+2348000000001",
        accessToken: "tok_a_wa",
        verifyToken: "vt_a",
        connected: true,
        updatedAt: new Date().toISOString(),
      },
    }));

    // Tenant B has its own active Facebook Page
    await upsertTenantChannels("tenant_b", (curr) => ({
      ...curr,
      facebook: {
        pageId: "pg_b_own",
        pageName: "Tenant B Original",
        accessToken: "tok_b_orig",
        verifyToken: "vt_b",
        connected: true,
        updatedAt: new Date().toISOString(),
      },
    }));

    const supaB = mockSupabaseForUser("tenant_b");
    globalThis.fetch = vi.fn(async (input) => {
      const r = supaB(String(input));
      if (r) return r;
      throw new Error(`Unexpected fetch: ${String(input)}`);
    });

    const conflictSession = await createMetaDiscoverySession({
      userId: "tenant_b",
      useCase: "all",
      appId: "123456789012345",
      configId: "111222333444",
      tokenType: "system_user_token",
      grantedScopes: ["pages_show_list", "instagram_basic", "whatsapp_business_messaging"],
      declinedScopes: [],
      businesses: [],
      requiresSelection: true,
      assets: [
        {
          id: "facebook_page:pg_shared_1",
          assetId: "pg_shared_1",
          assetType: "facebook_page",
          provider: "facebook_business",
          name: "Tenant A Page",
          tasks: ["MANAGE"],
          grantedScopes: ["pages_show_list"],
          declinedScopes: [],
          missingTasks: [],
          rawToken: "tok_b_attempt_fb",
        },
        {
          id: "instagram_account:ig_shared_1",
          assetId: "ig_shared_1",
          assetType: "instagram_account",
          provider: "facebook_business",
          name: "@tenant_a_ig",
          handle: "tenant_a_ig",
          tasks: [],
          grantedScopes: ["instagram_basic"],
          declinedScopes: [],
          missingTasks: [],
          rawToken: "tok_b_attempt_ig",
        },
        {
          id: "whatsapp_waba:wa_shared_1",
          assetId: "wa_shared_1",
          assetType: "whatsapp_waba",
          provider: "whatsapp_embedded",
          name: "+2348000000001",
          wabaId: "waba_shared_1",
          tasks: [],
          grantedScopes: ["whatsapp_business_messaging"],
          declinedScopes: [],
          missingTasks: [],
          rawToken: "tok_b_attempt_wa",
        },
      ],
    });

    for (const conflictId of ["pg_shared_1", "ig_shared_1", "wa_shared_1"]) {
      const conflictRes = await handleApiRequest(
        makeAuthRequest("https://selliboo.com.ng/api/meta/assets/confirm", {
          method: "POST",
          body: JSON.stringify({ sessionId: conflictSession.id, selectedAssetIds: [conflictId] }),
        }),
      );
      expect(conflictRes?.status).toBe(409);
      expect(((await conflictRes!.json()) as { code?: string }).code).toBe("meta_asset_conflict");
    }

    // Cancel wipes pending tokens and preserves Tenant B's original Page
    const cancelRes = await handleApiRequest(
      makeAuthRequest("https://selliboo.com.ng/api/meta/discovery/cancel", {
        method: "POST",
        body: JSON.stringify({ sessionId: conflictSession.id }),
      }),
    );
    expect(cancelRes?.status).toBe(200);
    const wiped = await getMetaDiscoverySessionWithTokens({
      userId: "tenant_b",
      sessionId: conflictSession.id,
    });
    expect(wiped.outcome).toBe("cancelled");
    expect((await getTenantChannels("tenant_b"))?.facebook?.pageId).toBe("pg_b_own");
    expect((await getTenantChannels("tenant_a"))?.facebook?.pageId).toBe("pg_shared_1");

    // Confirming cancelled session fails with 409
    const postCancelConfirm = await handleApiRequest(
      makeAuthRequest("https://selliboo.com.ng/api/meta/assets/confirm", {
        method: "POST",
        body: JSON.stringify({ sessionId: conflictSession.id, selectedAssetIds: ["pg_shared_1"] }),
      }),
    );
    expect(postCancelConfirm?.status).toBe(409);
    expect(((await postCancelConfirm!.json()) as { code?: string }).code).toBe(
      "discovery_session_cancelled",
    );

    // Expired discovery session returns 410 on both GET and POST confirm
    vi.useFakeTimers();
    const baseTime = new Date("2026-12-06T12:00:00Z");
    vi.setSystemTime(baseTime);
    const shortSession = await createMetaDiscoverySession({
      userId: "tenant_b",
      useCase: "facebook",
      appId: "123456789012345",
      tokenType: "user_token",
      grantedScopes: ["pages_show_list"],
      declinedScopes: [],
      businesses: [],
      requiresSelection: true,
      ttlMs: 1_000,
      assets: [
        {
          id: "facebook_page:pg_expiring",
          assetId: "pg_expiring",
          assetType: "facebook_page",
          provider: "facebook_business",
          name: "Expiring Page",
          tasks: ["MANAGE"],
          grantedScopes: ["pages_show_list"],
          declinedScopes: [],
          missingTasks: [],
          rawToken: "tok_exp",
        },
      ],
    });
    vi.setSystemTime(new Date(baseTime.getTime() + 5_000));

    const getExpired = await handleApiRequest(
      makeAuthRequest(`https://selliboo.com.ng/api/meta/discovery/session/${shortSession.id}`),
    );
    expect(getExpired?.status).toBe(410);
    expect(((await getExpired!.json()) as { code?: string }).code).toBe(
      "discovery_session_expired",
    );

    const confirmExpired = await handleApiRequest(
      makeAuthRequest("https://selliboo.com.ng/api/meta/assets/confirm", {
        method: "POST",
        body: JSON.stringify({ sessionId: shortSession.id, selectedAssetIds: ["pg_expiring"] }),
      }),
    );
    expect(confirmExpired?.status).toBe(410);
    expect(((await confirmExpired!.json()) as { code?: string }).code).toBe(
      "discovery_session_expired",
    );
  });

  it("handles token exchange failure and empty discovered assets gracefully without leaking secrets or touching existing connections", async () => {
    process.env["META_CONFIG_ID"] = "777666555444333";
    const userId = "u_empty_err";
    const supa = mockSupabaseForUser(userId);
    await upsertTenantChannels(userId, (curr) => ({
      ...curr,
      facebook: {
        pageId: "pg_keep_safe",
        pageName: "Keep Safe Page",
        accessToken: "safe_tok",
        verifyToken: "vt_safe",
        connected: true,
        updatedAt: new Date().toISOString(),
      },
    }));

    // Case 1: token exchange returns Graph error echoing secret
    globalThis.fetch = vi.fn(async (input) => {
      const url = String(input);
      const r = supa(url);
      if (r) return r;
      if (url.includes("/oauth/access_token")) {
        return new Response(
          JSON.stringify({
            error: {
              message: "Invalid code with access_token=EAAGsecretTokenLeak1234567890",
            },
          }),
          { status: 400, headers: { "content-type": "application/json" } },
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const start1 = await handleApiRequest(
      makeAuthRequest("https://selliboo.com.ng/api/oauth/meta/start?channel=facebook"),
    );
    const state1 = new URL(((await start1!.json()) as { url: string }).url).searchParams.get(
      "state",
    )!;
    const cbErr = await handleApiRequest(
      new Request(
        `https://selliboo.com.ng/api/oauth/meta/callback?code=bad_code&state=${encodeURIComponent(state1)}`,
      ),
    );
    const errHtml = await cbErr!.text();
    expect(errHtml).toContain("OJA_META_OAUTH_ERROR");
    expect(errHtml).not.toContain("EAAGsecretTokenLeak1234567890");
    expect(errHtml).not.toContain("super-secret-meta-app-secret-value");
    expect((await getTenantChannels(userId))?.facebook?.pageId).toBe("pg_keep_safe");

    // Case 2: 0 discovered assets
    globalThis.fetch = vi.fn(async (input) => {
      const url = String(input);
      const r = supa(url);
      if (r) return r;
      if (url.includes("/oauth/access_token")) {
        return new Response(JSON.stringify({ access_token: "tok_empty_assets" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/debug_token")) {
        return new Response(
          JSON.stringify({ data: { is_valid: true, scopes: ["pages_show_list"] } }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/me/permissions")) {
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

    const start2 = await handleApiRequest(
      makeAuthRequest("https://selliboo.com.ng/api/oauth/meta/start?channel=facebook"),
    );
    const state2 = new URL(((await start2!.json()) as { url: string }).url).searchParams.get(
      "state",
    )!;
    const cbEmpty = await handleApiRequest(
      new Request(
        `https://selliboo.com.ng/api/oauth/meta/callback?code=empty_code&state=${encodeURIComponent(state2)}`,
      ),
    );
    const emptyHtml = await cbEmpty!.text();
    expect(emptyHtml).not.toContain("tok_empty_assets");
    expect((await getTenantChannels(userId))?.facebook?.pageId).toBe("pg_keep_safe");
  });
});

describe("P03.3 — Official WhatsApp Embedded Signup & Coexistence", () => {
  it("exposes safe Embedded Signup config metadata without secrets", async () => {
    process.env["META_WHATSAPP_CONFIG_ID"] = "555444333222111";
    const supa = mockSupabaseForUser("u_wa_cfg");
    globalThis.fetch = vi.fn(async (input) => {
      const r = supa(String(input));
      if (r) return r;
      throw new Error(`Unexpected fetch: ${String(input)}`);
    });

    const res = await handleApiRequest(
      makeAuthRequest("https://selliboo.com.ng/api/meta/embedded-signup/config"),
    );
    expect(res?.status).toBe(200);
    const raw = await res!.text();
    expect(raw).not.toContain("super-secret-meta-app-secret-value");
    const json = JSON.parse(raw) as {
      configured: boolean;
      hasEmbeddedConfigId: boolean;
      configId: string | null;
      coexistenceEligible: boolean;
      appId: string | null;
    };
    expect(json.configured).toBe(true);
    expect(json.hasEmbeddedConfigId).toBe(true);
    expect(json.configId).toBe("555444333222111");
    expect(json.appId).toBe("123456789012345");
    expect(json.coexistenceEligible).toBe(true);
  });

  it("completes Embedded Signup with server-side code exchange, WABA subscription (not phone ID), and optional 6-digit PIN registration", async () => {
    process.env["META_WHATSAPP_CONFIG_ID"] = "555444333222111";
    const userId = "u_wa_complete";
    const supa = mockSupabaseForUser(userId);
    const calls: Array<{ url: string; method: string; body?: string | undefined }> = [];

    globalThis.fetch = vi.fn(async (input, init) => {
      const url = String(input);
      const r = supa(url);
      if (r) return r;
      calls.push({
        url,
        method: init?.method || "GET",
        body: typeof init?.body === "string" ? init.body : undefined,
      });

      if (url.includes("/oauth/access_token")) {
        return new Response(JSON.stringify({ access_token: "wa_suat_secret_99" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/v21.0/phone_9001?") || url.endsWith("/v21.0/phone_9001")) {
        return new Response(
          JSON.stringify({
            id: "phone_9001",
            display_phone_number: "+234 809 555 0101",
            verified_name: "Kemi Foods",
            quality_rating: "GREEN",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/v21.0/waba_8001/subscribed_apps")) {
        return new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/v21.0/phone_9001/register")) {
        return new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const res = await handleApiRequest(
      makeAuthRequest("https://selliboo.com.ng/api/meta/embedded-signup/complete", {
        method: "POST",
        body: JSON.stringify({
          code: "es_auth_code_1",
          wabaId: "waba_8001",
          phoneNumberId: "phone_9001",
          businessId: "biz_7001",
          displayPhone: "+234 809 555 0101",
          coexistenceMode: false,
          registerPin: "123456",
        }),
      }),
    );
    expect(res?.status).toBe(200);
    const raw = await res!.text();
    expect(raw).not.toContain("wa_suat_secret_99");
    expect(raw).not.toContain("super-secret-meta-app-secret-value");

    const json = JSON.parse(raw) as {
      ok: boolean;
      subscriptionResult?: { ok: boolean };
      registrationResult?: { attempted: boolean; ok?: boolean };
      healthProof?: { status: string };
    };
    expect(json.ok).toBe(true);
    expect(json.subscriptionResult?.ok).toBe(true);
    expect(json.registrationResult?.attempted).toBe(true);
    expect(json.registrationResult?.ok).toBe(true);
    expect(json.healthProof?.status).toBe("healthy");

    // Verify webhook subscription targeted WABA ID, NOT phone number ID
    expect(calls.some((c) => c.url.includes("/waba_8001/subscribed_apps"))).toBe(true);
    expect(calls.some((c) => c.url.includes("/phone_9001/subscribed_apps"))).toBe(false);

    const registerCall = calls.find((c) => c.url.includes("/phone_9001/register"));
    expect(registerCall?.method).toBe("POST");
    expect(registerCall?.body).toContain("123456");

    const stored = await getTenantChannels(userId);
    expect(stored?.whatsapp?.phoneNumberId).toBe("phone_9001");
    expect(stored?.whatsapp?.wabaId).toBe("waba_8001");
    expect(stored?.whatsapp?.businessId).toBe("biz_7001");
    expect(stored?.whatsapp?.appId).toBe("123456789012345");
    expect(stored?.whatsapp?.configId).toBe("555444333222111");
    expect(stored?.whatsapp?.coexistenceMode).toBe(false);
    expect(stored?.whatsapp?.capabilitiesSnapshot).toBeTruthy();
  });

  it("skips PIN registration in coexistence mode, rejects coexistence when disabled, fails honestly on code exchange error, and blocks cross-tenant conflict", async () => {
    process.env["META_WHATSAPP_CONFIG_ID"] = "555444333222111";
    const supa = mockSupabaseForUser("u_wa_coex");
    const calls: string[] = [];

    globalThis.fetch = vi.fn(async (input) => {
      const url = String(input);
      const r = supa(url);
      if (r) return r;
      calls.push(url);
      if (url.includes("/oauth/access_token")) {
        return new Response(JSON.stringify({ access_token: "wa_coex_tok" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/phone_coex_1")) {
        return new Response(
          JSON.stringify({ id: "phone_coex_1", display_phone_number: "+2348011112222" }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/waba_coex_1/subscribed_apps")) {
        // Subscription fails -> honest "warning" health
        return new Response(JSON.stringify({ error: { message: "Subscription denied" } }), {
          status: 403,
          headers: { "content-type": "application/json" },
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    // Coexistence skips /register and reports warning on failed subscription
    const coexRes = await handleApiRequest(
      makeAuthRequest("https://selliboo.com.ng/api/meta/embedded-signup/complete", {
        method: "POST",
        body: JSON.stringify({
          code: "coex_code",
          wabaId: "waba_coex_1",
          phoneNumberId: "phone_coex_1",
          coexistenceMode: true,
          registerPin: "654321",
        }),
      }),
    );
    expect(coexRes?.status).toBe(200);
    const coexJson = (await coexRes!.json()) as {
      registrationResult?: { attempted: boolean; skippedReason?: string };
      healthProof?: { status: string };
    };
    expect(coexJson.registrationResult?.attempted).toBe(false);
    expect(calls.some((u) => u.includes("/register"))).toBe(false);
    expect(coexJson.healthProof?.status).toBe("warning");

    // Disable coexistence -> rejected with 400 wa_coexistence_ineligible
    process.env["META_WHATSAPP_COEXISTENCE_DISABLED"] = "1";
    const ineligRes = await handleApiRequest(
      makeAuthRequest("https://selliboo.com.ng/api/meta/embedded-signup/complete", {
        method: "POST",
        body: JSON.stringify({
          wabaId: "waba_other",
          phoneNumberId: "phone_other",
          coexistenceMode: true,
        }),
      }),
    );
    expect(ineligRes?.status).toBe(400);
    expect(((await ineligRes!.json()) as { code?: string }).code).toBe("wa_coexistence_ineligible");
    delete process.env["META_WHATSAPP_COEXISTENCE_DISABLED"];

    // Honest failure when code exchange fails
    globalThis.fetch = vi.fn(async (input) => {
      const url = String(input);
      const r = supa(url);
      if (r) return r;
      if (url.includes("/oauth/access_token")) {
        return new Response(
          JSON.stringify({
            error: { message: "Expired code client_secret=super-secret-meta-app-secret-value" },
          }),
          { status: 400, headers: { "content-type": "application/json" } },
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const failExRes = await handleApiRequest(
      makeAuthRequest("https://selliboo.com.ng/api/meta/embedded-signup/complete", {
        method: "POST",
        body: JSON.stringify({
          code: "expired_code",
          wabaId: "waba_fail",
          phoneNumberId: "phone_fail",
          coexistenceMode: false,
        }),
      }),
    );
    expect(failExRes?.status).toBe(400);
    const failRaw = await failExRes!.text();
    expect(failRaw).not.toContain("super-secret-meta-app-secret-value");
    expect((JSON.parse(failRaw) as { code?: string }).code).toBe("meta_code_exchange_failed");

    // Cross-tenant conflict when Tenant 2 tries to bind phone_coex_1
    const supa2 = mockSupabaseForUser("u_wa_intruder");
    globalThis.fetch = vi.fn(async (input) => {
      const r = supa2(String(input));
      if (r) return r;
      throw new Error(`Unexpected fetch: ${String(input)}`);
    });
    const conflictRes = await handleApiRequest(
      makeAuthRequest("https://selliboo.com.ng/api/meta/embedded-signup/complete", {
        method: "POST",
        body: JSON.stringify({
          wabaId: "waba_coex_1",
          phoneNumberId: "phone_coex_1",
          coexistenceMode: false,
        }),
      }),
    );
    expect(conflictRes?.status).toBe(409);
    expect(((await conflictRes!.json()) as { code?: string }).code).toBe("meta_asset_conflict");
  });
});

describe("Real WhatsApp Business Number Connection & Verification", () => {
  it("normalizes Nigerian +2340 stray trunk zeros while preserving international numbers", () => {
    expect(normalizeNigerianWhatsApp("+234 0803 123 4567")).toBe("2348031234567");
    expect(normalizeNigerianWhatsApp("+234 803 123 4567")).toBe("2348031234567");
    expect(normalizeNigerianWhatsApp("0803 123 4567")).toBe("2348031234567");
    expect(normalizeNigerianWhatsApp("8031234567")).toBe("2348031234567");
    expect(normalizeNigerianWhatsApp("+44 7700 900123")).toBe("447700900123");
  });

  it("verifies real Phone Number ID via Meta Graph API on POST /api/channels/whatsapp, auto-resolves WABA + display phone, subscribes webhooks, rejects invalid credentials, and blocks duplicates", async () => {
    const userId = "u_wa_manual_real";
    const supa = mockSupabaseForUser(userId);
    const graphCalls: Array<{ url: string; method: string; body?: string | undefined }> = [];

    globalThis.fetch = vi.fn(async (input, init) => {
      const url = String(input);
      const r = supa(url);
      if (r) return r;
      graphCalls.push({
        url,
        method: init?.method || "GET",
        body: typeof init?.body === "string" ? init.body : undefined,
      });

      if (url.includes("/v21.0/phone_bad_99")) {
        return new Response(
          JSON.stringify({
            error: {
              message: "Unsupported get request. Object with ID 'phone_bad_99' does not exist.",
            },
          }),
          { status: 400, headers: { "content-type": "application/json" } },
        );
      }

      if (url.includes("/v21.0/phone_real_ng_1?") || url.endsWith("/v21.0/phone_real_ng_1")) {
        return new Response(
          JSON.stringify({
            id: "phone_real_ng_1",
            display_phone_number: "+234 803 555 0199",
            verified_name: "Adanna Skincare Lagos",
            quality_rating: "GREEN",
            whatsapp_business_account: { id: "waba_auto_77", name: "Adanna WABA" },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      if (url.includes("/v21.0/phone_real_ng_1/register")) {
        return new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }

      if (url.includes("/v21.0/waba_auto_77/subscribed_apps")) {
        return new Response(
          JSON.stringify(
            init?.method === "POST"
              ? { success: true }
              : { data: [{ whatsapp_business_api_data: { id: "123456789012345" } }] },
          ),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      throw new Error(`Unexpected fetch: ${url}`);
    });

    // Rejects invalid Phone Number ID honestly without saving
    const badRes = await handleApiRequest(
      makeAuthRequest("https://selliboo.com.ng/api/channels/whatsapp", {
        method: "POST",
        body: JSON.stringify({
          phoneNumberId: "phone_bad_99",
          accessToken: "EAAG_real_wa_tok",
          connectionMode: "manual",
        }),
      }),
    );
    expect(badRes?.status).toBe(400);
    expect(await getTenantChannels(userId)).toBeNull();

    // Succeeds with real number verification, auto-resolved display_phone_number + wabaId, registration PIN, and WABA webhook
    const okRes = await handleApiRequest(
      makeAuthRequest("https://selliboo.com.ng/api/channels/whatsapp", {
        method: "POST",
        body: JSON.stringify({
          phoneNumberId: "phone_real_ng_1",
          accessToken: "EAAG_real_wa_tok",
          registerPin: "246810",
          connectionMode: "manual",
        }),
      }),
    );
    expect(okRes?.status).toBe(200);
    const okJson = (await okRes!.json()) as {
      channels?: {
        whatsapp: {
          connected: boolean;
          phoneNumberId: string;
          wabaId?: string;
          displayPhone: string;
          health?: { status: string; detail: string };
        };
      };
    };
    expect(okJson.channels?.whatsapp.connected).toBe(true);
    expect(okJson.channels?.whatsapp.phoneNumberId).toBe("phone_real_ng_1");
    expect(okJson.channels?.whatsapp.wabaId).toBe("waba_auto_77");
    expect(okJson.channels?.whatsapp.displayPhone).toBe("+234 803 555 0199");
    expect(okJson.channels?.whatsapp.health?.status).toBe("healthy");
    expect(okJson.channels?.whatsapp.health?.detail).toContain("Adanna Skincare Lagos");
    expect(graphCalls.some((c) => c.url.includes("/phone_real_ng_1/register"))).toBe(true);
    expect(graphCalls.some((c) => c.url.includes("/waba_auto_77/subscribed_apps"))).toBe(true);

    // Blocks duplicate binding of same Phone Number ID on another tenant
    const intruderSupa = mockSupabaseForUser("u_wa_manual_intruder");
    globalThis.fetch = vi.fn(async (input) => {
      const r = intruderSupa(String(input));
      if (r) return r;
      throw new Error(`Unexpected fetch: ${String(input)}`);
    });
    const dupRes = await handleApiRequest(
      makeAuthRequest("https://selliboo.com.ng/api/channels/whatsapp", {
        method: "POST",
        body: JSON.stringify({
          phoneNumberId: "phone_real_ng_1",
          accessToken: "EAAG_other_tok",
          connectionMode: "manual",
        }),
      }),
    );
    expect(dupRes?.status).toBe(409);
  });

  it("discovers real WABA and phone numbers via debug_token granular_scopes when /me/businesses returns empty", async () => {
    process.env["META_WHATSAPP_CONFIG_ID"] = "555444333222111";
    const userId = "u_wa_granular";
    const supa = mockSupabaseForUser(userId);

    globalThis.fetch = vi.fn(async (input) => {
      const url = String(input);
      const r = supa(url);
      if (r) return r;
      if (url.includes("/oauth/access_token")) {
        return new Response(JSON.stringify({ access_token: "EAAG_granular_wa_tok" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/debug_token")) {
        return new Response(
          JSON.stringify({
            data: {
              is_valid: true,
              type: "SYSTEM_USER",
              user_id: "meta_su_wa_1",
              scopes: ["whatsapp_business_management", "whatsapp_business_messaging"],
              granular_scopes: [
                {
                  scope: "whatsapp_business_management",
                  target_ids: ["waba_gran_501"],
                },
              ],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/me/businesses")) {
        return new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/v21.0/waba_gran_501?") || url.includes("/waba_gran_501?fields=")) {
        return new Response(
          JSON.stringify({
            id: "waba_gran_501",
            name: "Lagos Couture WABA",
            owner_business_info: { id: "biz_gran_99", name: "Lagos Couture Ltd" },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/waba_gran_501/phone_numbers")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "phone_gran_900",
                display_phone_number: "+234 802 999 8811",
                verified_name: "Lagos Couture",
                quality_rating: "GREEN",
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/waba_gran_501/subscribed_apps")) {
        return new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/me?")) {
        return new Response(JSON.stringify({ id: "meta_su_wa_1", name: "System User" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const startRes = await handleApiRequest(
      makeAuthRequest(
        "https://selliboo.com.ng/api/oauth/meta/start?channel=whatsapp&origin=https://selliboo.com.ng",
      ),
    );
    expect(startRes?.status).toBe(200);
    const startJson = (await startRes!.json()) as { url: string };
    const state = new URL(startJson.url).searchParams.get("state")!;

    const cbRes = await handleApiRequest(
      new Request(
        `https://selliboo.com.ng/api/oauth/meta/callback?code=wa_code_1&state=${encodeURIComponent(state)}`,
      ),
    );
    expect(cbRes?.status).toBe(200);
    const msg = extractPostMessagePayload(await cbRes!.text());
    expect(msg.type).toBe("OJA_META_OAUTH_SUCCESS");

    const stored = await getTenantChannels(userId);
    expect(stored?.whatsapp?.connected).toBe(true);
    expect(stored?.whatsapp?.phoneNumberId).toBe("phone_gran_900");
    expect(stored?.whatsapp?.wabaId).toBe("waba_gran_501");
    expect(stored?.whatsapp?.businessId).toBe("biz_gran_99");
    expect(stored?.whatsapp?.displayPhone).toBe("+234 802 999 8811");
  });

  it("auto-resolves missing WABA ID and Phone Number ID from auth code during Embedded Signup", async () => {
    process.env["META_WHATSAPP_CONFIG_ID"] = "555444333222111";
    const userId = "u_wa_finish_only";
    const supa = mockSupabaseForUser(userId);

    globalThis.fetch = vi.fn(async (input) => {
      const url = String(input);
      const r = supa(url);
      if (r) return r;
      if (url.includes("/oauth/access_token")) {
        return new Response(JSON.stringify({ access_token: "EAAG_es_resolve_tok" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/debug_token")) {
        return new Response(
          JSON.stringify({
            data: {
              is_valid: true,
              scopes: ["whatsapp_business_management", "whatsapp_business_messaging"],
              granular_scopes: [
                { scope: "whatsapp_business_management", target_ids: ["waba_es_only_1"] },
              ],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/waba_es_only_1/phone_numbers")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "phone_es_auto_1",
                display_phone_number: "+234 805 444 3322",
                verified_name: "Abuja Crafts",
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/v21.0/phone_es_auto_1")) {
        return new Response(
          JSON.stringify({
            id: "phone_es_auto_1",
            display_phone_number: "+234 805 444 3322",
            verified_name: "Abuja Crafts",
            quality_rating: "GREEN",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/waba_es_only_1/subscribed_apps")) {
        return new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const res = await handleApiRequest(
      makeAuthRequest("https://selliboo.com.ng/api/meta/embedded-signup/complete", {
        method: "POST",
        body: JSON.stringify({
          code: "es_code_only_99",
          coexistenceMode: true,
        }),
      }),
    );
    expect(res?.status).toBe(200);
    const json = (await res!.json()) as {
      ok: boolean;
      wabaId: string;
      phoneNumberId: string;
      healthProof?: { status: string; displayPhone: string | null };
    };
    expect(json.ok).toBe(true);
    expect(json.wabaId).toBe("waba_es_only_1");
    expect(json.phoneNumberId).toBe("phone_es_auto_1");
    expect(json.healthProof?.status).toBe("healthy");
    expect(json.healthProof?.displayPhone).toBe("+234 805 444 3322");
  });

  it("emits WhatsApp Business App Coexistence extras on Embedded Signup start, and bypasses Embedded Signup config for import_existing=1", async () => {
    process.env["META_WHATSAPP_CONFIG_ID"] = "555444333222111";
    const userId = "u_wa_import_existing";
    const supa = mockSupabaseForUser(userId);

    globalThis.fetch = vi.fn(async (input) => {
      const url = String(input);
      const r = supa(url);
      if (r) return r;
      if (url.includes("/oauth/access_token")) {
        return new Response(JSON.stringify({ access_token: "EAAG_import_wa_tok" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/debug_token")) {
        return new Response(
          JSON.stringify({
            data: {
              is_valid: true,
              app_id: process.env["META_APP_ID"],
              user_id: "meta_wa_import_u1",
              scopes: [
                "whatsapp_business_management",
                "whatsapp_business_messaging",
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
              { permission: "whatsapp_business_management", status: "granted" },
              { permission: "whatsapp_business_messaging", status: "granted" },
              { permission: "business_management", status: "granted" },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/me?")) {
        return new Response(JSON.stringify({ id: "meta_wa_import_u1", name: "Existing Biz" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/me/businesses")) {
        return new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/me/assigned_whatsapp_business_accounts")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "waba_assigned_77",
                name: "Existing Store WABA",
                owner_business_info: { id: "biz_existing_77", name: "Existing Biz Portfolio" },
                phone_numbers: {
                  data: [
                    {
                      id: "phone_assigned_77",
                      display_phone_number: "+234 809 111 2233",
                      verified_name: "Existing Storefront",
                      quality_rating: "GREEN",
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/waba_assigned_77/subscribed_apps")) {
        return new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    // 1. Default Embedded Signup redirect includes Coexistence extras
    const embeddedStart = await handleApiRequest(
      makeAuthRequest(
        "https://selliboo.com.ng/api/oauth/meta/start?channel=whatsapp&origin=https://selliboo.com.ng",
      ),
    );
    expect(embeddedStart?.status).toBe(200);
    const embeddedJson = (await embeddedStart!.json()) as { url: string; usesEmbeddedSignup?: boolean };
    expect(embeddedJson.usesEmbeddedSignup).toBe(true);
    const embeddedUrl = new URL(embeddedJson.url);
    expect(embeddedUrl.searchParams.get("config_id")).toBe("555444333222111");
    const extrasParsed = JSON.parse(embeddedUrl.searchParams.get("extras") || "{}") as {
      featureType?: string;
      sessionInfoVersion?: string;
    };
    expect(extrasParsed.featureType).toBe("whatsapp_business_app_onboarding");
    expect(extrasParsed.sessionInfoVersion).toBe("3");

    // 2. import_existing=1 skips Embedded Signup config_id so existing WABA can be imported directly
    const importStart = await handleApiRequest(
      makeAuthRequest(
        "https://selliboo.com.ng/api/oauth/meta/start?channel=whatsapp&import_existing=1&origin=https://selliboo.com.ng",
      ),
    );
    expect(importStart?.status).toBe(200);
    const importJson = (await importStart!.json()) as {
      url: string;
      mode?: string;
      usesEmbeddedSignup?: boolean;
    };
    expect(importJson.usesEmbeddedSignup).toBeFalsy();
    const importUrl = new URL(importJson.url);
    expect(importUrl.searchParams.get("config_id")).toBeNull();
    expect(importUrl.searchParams.get("scope")).toContain("whatsapp_business_management");
    const importState = importUrl.searchParams.get("state")!;

    const cbRes = await handleApiRequest(
      new Request(
        `https://selliboo.com.ng/api/oauth/meta/callback?code=wa_import_code&state=${encodeURIComponent(importState)}`,
      ),
    );
    expect(cbRes?.status).toBe(200);
    const cbPayload = extractPostMessagePayload(await cbRes!.text());
    expect(cbPayload.type).toBe("OJA_META_OAUTH_SUCCESS");

    const stored = await getTenantChannels(userId);
    expect(stored?.whatsapp?.connected).toBe(true);
    expect(stored?.whatsapp?.wabaId).toBe("waba_assigned_77");
    expect(stored?.whatsapp?.phoneNumberId).toBe("phone_assigned_77");
    expect(stored?.whatsapp?.displayPhone).toBe("+234 809 111 2233");
  });
});

