import crypto from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { handleApiRequest } from "../server/api.server";
import {
  assertRegisteredTikTokRedirectUri,
  checkTikTokChannelHealth,
  exchangeTikTokOAuthCode,
  fetchTikTokBusinessRecentComments,
  fetchTikTokUserProfile,
  formatTikTokOAuthError,
  getTikTokRuntimeConfig,
  refreshTikTokChannelToken,
  resolveTikTokAuthorizeUrl,
  TIKTOK_ACCOUNT_HOLDER_AUTH_URL,
  TIKTOK_REDIRECT_URI,
  verifyTikTokWebhookSignature,
} from "../server/tiktok.server";
import { upsertTenantChannels } from "../server/storefront-store.server";

const ENV_KEYS = [
  "TIKTOK_CLIENT_KEY",
  "TIKTOK_APP_ID",
  "TIKTOK_CLIENT_ID",
  "TIKTOK_CLIENT_SECRET",
  "TIKTOK_APP_SECRET",
  "TIKTOK_SCOPES",
  "TIKTOK_BUSINESS_APP_ID",
  "TIKTOK_BUSINESS_CLIENT_KEY",
  "TIKTOK_BUSINESS_CLIENT_ID",
  "TIKTOK_BUSINESS_APP_SECRET",
  "TIKTOK_BUSINESS_CLIENT_SECRET",
  "TIKTOK_BUSINESS_SECRET",
  "TIKTOK_BUSINESS_SCOPES",
  "TIKTOK_BUSINESS_AUTH_URL",
  "SESSION_SECRET",
] as const;

const originalEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
for (const k of ENV_KEYS) {
  originalEnv[k] = process.env[k];
}
const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
  for (const k of ENV_KEYS) {
    const val = originalEnv[k];
    if (val === undefined) delete process.env[k];
    else process.env[k] = val;
  }
});

describe("TikTok dual-mode OAuth & webhook helpers", () => {
  it("enforces the fixed production redirect URI and verifies outgoing OAuth requests", () => {
    expect(TIKTOK_REDIRECT_URI).toBe("https://selliboo.com.ng/api/oauth/tiktok/callback");
    expect(TIKTOK_ACCOUNT_HOLDER_AUTH_URL).toBe("https://www.tiktok.com/v2/auth/authorize/");

    const valid = assertRegisteredTikTokRedirectUri(
      `https://www.tiktok.com/v2/auth/authorize/?client_key=abc&redirect_uri=${encodeURIComponent(TIKTOK_REDIRECT_URI)}`,
    );
    expect(valid.ok).toBe(true);

    const previewMismatch = assertRegisteredTikTokRedirectUri(
      `https://www.tiktok.com/v2/auth/authorize/?client_key=abc&redirect_uri=${encodeURIComponent("https://preview.run.app/api/oauth/tiktok/callback")}`,
    );
    expect(previewMismatch.ok).toBe(false);

    process.env["TIKTOK_CLIENT_KEY"] = "ck_live_123";
    process.env["TIKTOK_CLIENT_SECRET"] = "cs_live_123";
    const rejectedResolve = resolveTikTokAuthorizeUrl({
      accountType: "standard",
      redirectUri: "https://preview.run.app/api/oauth/tiktok/callback",
      state: "s1",
    });
    expect(rejectedResolve.configured).toBe(false);
    expect(rejectedResolve.error).toContain(TIKTOK_REDIRECT_URI);
  });

  it("strips Business-only scopes from standard Login Kit config so normal users never fail", () => {
    process.env["TIKTOK_CLIENT_KEY"] = "ck_live_123";
    process.env["TIKTOK_CLIENT_SECRET"] = "cs_live_123";
    process.env["TIKTOK_SCOPES"] =
      "user.info.basic,biz.creator.info,comment.list,message.list.send,user.info.profile";

    const cfg = getTikTokRuntimeConfig();
    expect(cfg.standardScopes).toBe("user.info.basic,user.info.profile");

    const auth = resolveTikTokAuthorizeUrl({
      accountType: "standard",
      redirectUri: TIKTOK_REDIRECT_URI,
      state: "signed_state_1",
    });
    expect(auth.configured).toBe(true);
    expect(auth.apiMode).toBe("open_v2");
    expect(auth.url).toContain(TIKTOK_ACCOUNT_HOLDER_AUTH_URL);
    const parsed = new URL(auth.url!);
    expect(parsed.searchParams.get("client_key")).toBe("ck_live_123");
    expect(parsed.searchParams.get("redirect_uri")).toBe(TIKTOK_REDIRECT_URI);
    expect(parsed.searchParams.get("scope")).toBe("user.info.basic,user.info.profile");
    expect(auth.url).not.toContain("biz.creator.info");
  });

  it("uses official TikTok Account Holder Authorization URL for Business Connect (never /portal/auth)", () => {
    process.env["TIKTOK_BUSINESS_APP_ID"] = "biz_app_999";
    process.env["TIKTOK_BUSINESS_APP_SECRET"] = "biz_sec_999";
    // Even if a legacy deployment still had /portal/auth set, Business Connect must stay on Account Holder URL
    process.env["TIKTOK_BUSINESS_AUTH_URL"] = "https://business-api.tiktok.com/portal/auth";
    process.env["TIKTOK_BUSINESS_SCOPES"] =
      "biz.creator.info,comment.list,comment.list.manage,message.list.send";

    const auth = resolveTikTokAuthorizeUrl({
      accountType: "business",
      redirectUri: TIKTOK_REDIRECT_URI,
      state: "signed_biz_state",
    });

    expect(auth.configured).toBe(true);
    expect(auth.apiMode).toBe("business_v1_3");
    expect(auth.url).toContain(TIKTOK_ACCOUNT_HOLDER_AUTH_URL);
    expect(auth.url).not.toContain("portal/auth");
    const parsed = new URL(auth.url!);
    expect(parsed.searchParams.get("client_key")).toBe("biz_app_999");
    expect(parsed.searchParams.get("redirect_uri")).toBe(TIKTOK_REDIRECT_URI);
    expect(parsed.searchParams.get("response_type")).toBe("code");
    expect(parsed.searchParams.get("scope")).toBe(
      "biz.creator.info,comment.list,comment.list.manage,message.list.send",
    );
  });

  it("keeps standard and business credentials strictly separated without cross-API fallbacks", async () => {
    delete process.env["TIKTOK_CLIENT_KEY"];
    delete process.env["TIKTOK_CLIENT_SECRET"];
    process.env["TIKTOK_BUSINESS_APP_ID"] = "biz_only_1";
    process.env["TIKTOK_BUSINESS_APP_SECRET"] = "biz_only_sec";

    const standardAuth = resolveTikTokAuthorizeUrl({
      accountType: "standard",
      redirectUri: TIKTOK_REDIRECT_URI,
      state: "s1",
    });
    expect(standardAuth.configured).toBe(false);
    expect(standardAuth.error).toContain("TIKTOK_CLIENT_KEY");

    const standardExchange = await exchangeTikTokOAuthCode({
      accountType: "standard",
      code: "code_1",
      redirectUri: TIKTOK_REDIRECT_URI,
    });
    expect(standardExchange.ok).toBe(false);

    delete process.env["TIKTOK_BUSINESS_APP_ID"];
    delete process.env["TIKTOK_BUSINESS_APP_SECRET"];
    process.env["TIKTOK_CLIENT_KEY"] = "std_only_1";
    process.env["TIKTOK_CLIENT_SECRET"] = "std_only_sec";

    const bizAuth = resolveTikTokAuthorizeUrl({
      accountType: "business",
      redirectUri: TIKTOK_REDIRECT_URI,
      state: "b1",
    });
    expect(bizAuth.configured).toBe(false);
    expect(bizAuth.error).toContain("TIKTOK_BUSINESS_APP_ID");

    const bizExchange = await exchangeTikTokOAuthCode({
      accountType: "business",
      code: "code_2",
      redirectUri: TIKTOK_REDIRECT_URI,
    });
    expect(bizExchange.ok).toBe(false);
  });

  it("does not fall back across Open API and Business API on token exchange, profile, or refresh failures", async () => {
    process.env["TIKTOK_CLIENT_KEY"] = "std_ck";
    process.env["TIKTOK_CLIENT_SECRET"] = "std_cs";
    process.env["TIKTOK_BUSINESS_APP_ID"] = "biz_id";
    process.env["TIKTOK_BUSINESS_APP_SECRET"] = "biz_sec";

    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("tt_user/oauth2/token")) {
        return new Response(JSON.stringify({ code: 40002, message: "Invalid auth code" }), {
          status: 400,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("business/get")) {
        return new Response(JSON.stringify({ code: 40105, message: "Invalid access token" }), {
          status: 401,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("tt_user/oauth2/refresh_token")) {
        return new Response(JSON.stringify({ code: 40105, message: "Expired refresh token" }), {
          status: 401,
          headers: { "content-type": "application/json" },
        });
      }
      throw new Error(`Unexpected fallback fetch to ${url}`);
    });
    globalThis.fetch = fetchMock as typeof globalThis.fetch;

    const ex = await exchangeTikTokOAuthCode({
      accountType: "business",
      code: "bad_code",
      redirectUri: TIKTOK_REDIRECT_URI,
    });
    expect(ex.ok).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const prof = await fetchTikTokUserProfile({
      accessToken: "bad_tok",
      openId: "biz_open_1",
      apiMode: "business_v1_3",
      scopes: ["biz.creator.info"],
    });
    expect(prof.ok).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const ref = await refreshTikTokChannelToken({
      connected: true,
      connectionMode: "oauth",
      accountType: "business",
      apiMode: "business_v1_3",
      openId: "biz_open_1",
      displayName: "Biz",
      refreshToken: "rt_bad",
      updatedAt: new Date().toISOString(),
    });
    expect(ref.refreshed).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("tests personal and business TikTok OAuth end-to-end independently and returns to Selliboo Settings", async () => {
    process.env["SESSION_SECRET"] = "test_oauth_signing_secret_12345";
    process.env["TIKTOK_CLIENT_KEY"] = "std_client_key_live";
    process.env["TIKTOK_CLIENT_SECRET"] = "std_client_secret_live";
    process.env["TIKTOK_SCOPES"] = "user.info.basic,user.info.profile";
    process.env["TIKTOK_BUSINESS_APP_ID"] = "biz_app_id_live";
    process.env["TIKTOK_BUSINESS_APP_SECRET"] = "biz_app_secret_live";
    process.env["TIKTOK_BUSINESS_SCOPES"] =
      "user.info.basic,biz.creator.info,comment.list,comment.list.manage,message.list.send";

    let activeUserId = "tt_personal_user_1";
    const capturedExchanges: Array<{ url: string; body: string }> = [];

    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/auth/v1/user")) {
        return new Response(
          JSON.stringify({ id: activeUserId, email: `${activeUserId}@selliboo.test` }),
          {
            status: 200,
            headers: { "content-type": "application/json" },
          },
        );
      }
      if (url === "https://open.tiktokapis.com/v2/oauth/token/") {
        capturedExchanges.push({ url, body: String(init?.body ?? "") });
        return new Response(
          JSON.stringify({
            access_token: "std_tok_123",
            refresh_token: "std_rt_123",
            expires_in: 86400,
            open_id: "open_personal_1",
            scope: "user.info.basic,user.info.profile",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.startsWith("https://open.tiktokapis.com/v2/user/info/")) {
        return new Response(
          JSON.stringify({
            data: { user: { display_name: "Ada Creator", username: "ada.creator" } },
            error: { code: "ok" },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url === "https://business-api.tiktok.com/open_api/v1.3/tt_user/oauth2/token/") {
        capturedExchanges.push({ url, body: String(init?.body ?? "") });
        return new Response(
          JSON.stringify({
            code: 0,
            message: "OK",
            data: {
              access_token: "biz_tok_456",
              refresh_token: "biz_rt_456",
              expires_in: 86400,
              open_id: "biz_open_456",
              scope:
                "user.info.basic,biz.creator.info,comment.list,comment.list.manage,message.list.send",
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.startsWith("https://business-api.tiktok.com/open_api/v1.3/business/get/")) {
        return new Response(
          JSON.stringify({
            code: 0,
            data: { display_name: "Adanna Lagos Store", username: "adanna.lagos" },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      throw new Error(`Unexpected fetch in e2e test: ${url}`);
    });
    globalThis.fetch = fetchMock as typeof globalThis.fetch;

    // 1. Personal / Standard account flow (even when initiated from www.selliboo.com.ng)
    const startStdRes = await handleApiRequest(
      new Request(
        "https://www.selliboo.com.ng/api/oauth/tiktok/start?accountType=standard&origin=https://www.selliboo.com.ng",
        { headers: { Authorization: "Bearer test_jwt_std" } },
      ),
    );
    expect(startStdRes?.status).toBe(200);
    const startStdJson = (await startStdRes!.json()) as {
      configured: boolean;
      callbackUrl: string;
      url: string;
    };
    expect(startStdJson.configured).toBe(true);
    expect(startStdJson.callbackUrl).toBe(TIKTOK_REDIRECT_URI);
    const stdAuthUrl = new URL(startStdJson.url);
    expect(stdAuthUrl.origin + stdAuthUrl.pathname).toBe(TIKTOK_ACCOUNT_HOLDER_AUTH_URL);
    expect(stdAuthUrl.searchParams.get("client_key")).toBe("std_client_key_live");
    expect(stdAuthUrl.searchParams.get("redirect_uri")).toBe(TIKTOK_REDIRECT_URI);

    const stdState = stdAuthUrl.searchParams.get("state")!;
    const cbStdRes = await handleApiRequest(
      new Request(
        `${TIKTOK_REDIRECT_URI}?code=std_auth_code_1&state=${encodeURIComponent(stdState)}`,
      ),
    );
    expect(cbStdRes?.status).toBe(200);
    const cbStdHtml = await cbStdRes!.text();
    expect(cbStdHtml).toContain("Ada Creator connected");
    expect(cbStdHtml).toContain("/settings?tab=channels&amp;tiktok=connected");
    expect(capturedExchanges[0]?.url).toBe("https://open.tiktokapis.com/v2/oauth/token/");
    expect(new URLSearchParams(capturedExchanges[0]!.body).get("redirect_uri")).toBe(
      TIKTOK_REDIRECT_URI,
    );

    const chStdRes = await handleApiRequest(
      new Request("https://www.selliboo.com.ng/api/channels", {
        headers: { Authorization: "Bearer test_jwt_std" },
      }),
    );
    const chStdJson = (await chStdRes!.json()) as {
      channels: {
        tiktok: {
          connected: boolean;
          accountType: string;
          displayName: string;
          username?: string;
          scopes?: string[];
        };
      };
    };
    expect(chStdJson.channels.tiktok.connected).toBe(true);
    expect(chStdJson.channels.tiktok.accountType).toBe("standard");
    expect(chStdJson.channels.tiktok.displayName).toBe("Ada Creator");
    expect(chStdJson.channels.tiktok.username).toBe("ada.creator");
    expect(chStdJson.channels.tiktok.scopes).toEqual(["user.info.basic", "user.info.profile"]);

    // 2. Business account flow independently
    activeUserId = "tt_business_user_2";
    const startBizRes = await handleApiRequest(
      new Request(
        "https://selliboo.com.ng/api/oauth/tiktok/start?accountType=business&origin=https://selliboo.com.ng",
        { headers: { Authorization: "Bearer test_jwt_biz" } },
      ),
    );
    expect(startBizRes?.status).toBe(200);
    const startBizJson = (await startBizRes!.json()) as {
      configured: boolean;
      callbackUrl: string;
      url: string;
    };
    expect(startBizJson.configured).toBe(true);
    expect(startBizJson.callbackUrl).toBe(TIKTOK_REDIRECT_URI);
    const bizAuthUrl = new URL(startBizJson.url);
    expect(bizAuthUrl.origin + bizAuthUrl.pathname).toBe(TIKTOK_ACCOUNT_HOLDER_AUTH_URL);
    expect(bizAuthUrl.searchParams.get("client_key")).toBe("biz_app_id_live");
    expect(bizAuthUrl.searchParams.get("redirect_uri")).toBe(TIKTOK_REDIRECT_URI);

    const bizState = bizAuthUrl.searchParams.get("state")!;
    const cbBizRes = await handleApiRequest(
      new Request(
        `${TIKTOK_REDIRECT_URI}?code=biz_auth_code_2&state=${encodeURIComponent(bizState)}`,
      ),
    );
    expect(cbBizRes?.status).toBe(200);
    const cbBizHtml = await cbBizRes!.text();
    expect(cbBizHtml).toContain("Adanna Lagos Store connected");
    expect(cbBizHtml).toContain("/settings?tab=channels&amp;tiktok=connected");
    expect(capturedExchanges[1]?.url).toBe(
      "https://business-api.tiktok.com/open_api/v1.3/tt_user/oauth2/token/",
    );
    expect(JSON.parse(capturedExchanges[1]!.body).redirect_uri).toBe(TIKTOK_REDIRECT_URI);
    expect(JSON.parse(capturedExchanges[1]!.body).client_id).toBe("biz_app_id_live");

    const chBizRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/channels", {
        headers: { Authorization: "Bearer test_jwt_biz" },
      }),
    );
    const chBizJson = (await chBizRes!.json()) as {
      channels: {
        tiktok: {
          connected: boolean;
          accountType: string;
          displayName: string;
          username?: string;
          scopes?: string[];
        };
      };
    };
    expect(chBizJson.channels.tiktok.connected).toBe(true);
    expect(chBizJson.channels.tiktok.accountType).toBe("business");
    expect(chBizJson.channels.tiktok.displayName).toBe("Adanna Lagos Store");
    expect(chBizJson.channels.tiktok.username).toBe("adanna.lagos");
    expect(chBizJson.channels.tiktok.scopes).toEqual([
      "user.info.basic",
      "biz.creator.info",
      "comment.list",
      "comment.list.manage",
      "message.list.send",
    ]);
  });

  it("verifies TikTok webhook signatures against either standard or Business API secret", () => {
    process.env["TIKTOK_CLIENT_SECRET"] = "std_secret";
    process.env["TIKTOK_BUSINESS_APP_SECRET"] = "biz_secret";

    const ts = Math.floor(Date.now() / 1000).toString();
    const rawBody = JSON.stringify({ event: "comment.create", business_id: "biz_123" });
    const sigBiz = crypto
      .createHmac("sha256", "biz_secret")
      .update(`${ts}.${rawBody}`)
      .digest("hex");
    const sigStd = crypto
      .createHmac("sha256", "std_secret")
      .update(`${ts}.${rawBody}`)
      .digest("hex");

    expect(verifyTikTokWebhookSignature(`t=${ts},s=${sigBiz}`, rawBody)).toBe(true);
    expect(verifyTikTokWebhookSignature(`t=${ts},s=${sigStd}`, rawBody)).toBe(true);
    expect(verifyTikTokWebhookSignature(`t=${ts},s=deadbeef`, rawBody)).toBe(false);
  });

  it("formats actionable OAuth error messages", () => {
    expect(formatTikTokOAuthError("scope_not_authorized", "")).toContain("Normal TikTok Connect");
    expect(formatTikTokOAuthError("invalid_request", "redirect_uri mismatch")).toContain(
      "/api/oauth/tiktok/callback",
    );
    expect(formatTikTokOAuthError("access_denied", "")).toContain("cancelled");
  });

  it("supports common env alias names and treats handle-linked accounts cleanly in health check", async () => {
    delete process.env["TIKTOK_CLIENT_KEY"];
    delete process.env["TIKTOK_CLIENT_SECRET"];
    process.env["TIKTOK_APP_ID"] = "alias_ck_1";
    process.env["TIKTOK_APP_SECRET"] = "alias_cs_1";

    const cfg = getTikTokRuntimeConfig();
    expect(cfg.clientKey).toBe("alias_ck_1");
    expect(cfg.clientSecret).toBe("alias_cs_1");

    const healthCheck = await checkTikTokChannelHealth({
      connected: true,
      connectionMode: "easy",
      accountType: "standard",
      openId: "handle:adanna.lagos",
      displayName: "@adanna.lagos",
      username: "adanna.lagos",
      updatedAt: "2026-11-29T00:00:00Z",
    });
    expect(healthCheck.health.status).toBe("warning");
    expect(healthCheck.health.detail).toContain("@adanna.lagos");
  });

  it("fetches top-level comments for TikTok Business accounts and rejects standard Login Kit sync", async () => {
    const stdSync = await fetchTikTokBusinessRecentComments({
      connected: true,
      connectionMode: "oauth",
      accountType: "standard",
      apiMode: "open_v2",
      openId: "std_open_1",
      displayName: "Creator",
      accessToken: "std_tok",
      updatedAt: new Date().toISOString(),
    });
    expect(stdSync.ok).toBe(false);
    expect(stdSync.canAutoSync).toBe(false);

    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.startsWith("https://business-api.tiktok.com/open_api/v1.3/business/video/list/")) {
        return new Response(
          JSON.stringify({
            code: 0,
            data: {
              videos: [
                {
                  item_id: "vid_101",
                  caption: "Silk Boubou restock #lagos",
                  create_time: 1732800000,
                  video_views: 1200,
                },
              ],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.startsWith("https://business-api.tiktok.com/open_api/v1.3/business/comment/list/")) {
        return new Response(
          JSON.stringify({
            code: 0,
            data: {
              comments: [
                {
                  comment_id: "c_top_1",
                  text: "I'm interested, what's the price?",
                  username: "tolu_buyer",
                  display_name: "Tolu",
                  user_id: "u_tolu",
                },
                {
                  comment_id: "c_reply_1",
                  parent_comment_id: "c_top_1",
                  text: "Sent you a DM!",
                  username: "seller_reply",
                  user_id: "biz_open_sync",
                },
              ],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      throw new Error(`Unexpected fetch in comment sync test: ${url}`);
    });
    globalThis.fetch = fetchMock as typeof globalThis.fetch;

    const bizSync = await fetchTikTokBusinessRecentComments({
      connected: true,
      connectionMode: "oauth",
      accountType: "business",
      apiMode: "business_v1_3",
      openId: "biz_open_sync",
      displayName: "Adanna Store",
      accessToken: "biz_tok_sync",
      tokenExpiresAt: new Date(Date.now() + 3600_000).toISOString(),
      updatedAt: new Date().toISOString(),
    });
    expect(bizSync.ok).toBe(true);
    expect(bizSync.canAutoSync).toBe(true);
    expect(bizSync.videoCount).toBe(1);
    expect(bizSync.comments).toHaveLength(1);
    expect(bizSync.comments[0]?.commentId).toBe("c_top_1");
    expect(bizSync.comments[0]?.commentText).toBe("I'm interested, what's the price?");
  });

  it("syncs TikTok Business comments on /api/social-leads?sync=1 without double-counting noise and hydrates thin comment.update webhooks", async () => {
    process.env["TIKTOK_BUSINESS_APP_SECRET"] = "biz_webhook_secret";
    const runTag = crypto.randomUUID().slice(0, 8);
    const testUserId = `tt_leads_sync_user_${runTag}`;
    const bizOpenId = `biz_sync_open_${runTag}`;

    await upsertTenantChannels(testUserId, (cur) => ({
      ...cur,
      tiktok: {
        connected: true,
        connectionMode: "oauth",
        accountType: "business",
        apiMode: "business_v1_3",
        openId: bizOpenId,
        displayName: "Adanna Lagos",
        accessToken: "biz_access_tok",
        tokenExpiresAt: new Date(Date.now() + 3600_000).toISOString(),
        updatedAt: new Date().toISOString(),
      },
    }));

    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/auth/v1/user")) {
        return new Response(JSON.stringify({ id: testUserId, email: "seller@selliboo.test" }), {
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
      if (url.startsWith("https://business-api.tiktok.com/open_api/v1.3/business/video/list/")) {
        return new Response(
          JSON.stringify({
            code: 0,
            data: { videos: [{ item_id: "vid_999", caption: "New Gown" }] },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.startsWith("https://business-api.tiktok.com/open_api/v1.3/business/comment/list/")) {
        return new Response(
          JSON.stringify({
            code: 0,
            data: {
              comments: [
                {
                  comment_id: "c_lead_1",
                  text: "I'm interested, how much?",
                  user_info: {
                    user_id: "u_buyer_1",
                    username: "chioma_styles",
                    display_name: "Chioma",
                  },
                },
                {
                  comment_id: "c_noise_1",
                  text: "Nice video!",
                  user_info: {
                    user_id: "u_fan_1",
                    username: "fan_1",
                    display_name: "Fan",
                  },
                },
                {
                  comment_id: "c_thin_wh_1",
                  text: "Can I get this in Lekki?",
                  user_info: {
                    user_id: "u_buyer_2",
                    username: "kemi_lagos",
                    display_name: "Kemi",
                  },
                },
              ],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      throw new Error(`Unexpected fetch in social-leads sync test: ${url}`);
    });
    globalThis.fetch = fetchMock as typeof globalThis.fetch;

    const firstSyncRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/social-leads?sync=1", {
        headers: { Authorization: "Bearer test_jwt_sync" },
      }),
    );
    expect(firstSyncRes?.status).toBe(200);
    const firstJson = (await firstSyncRes!.json()) as {
      leads: Array<{ commentId: string; intentCategory: string }>;
      suppressedNoiseCount: number;
      tiktokSyncStatus?: { synced: boolean; importedCount: number };
    };
    expect(firstJson.tiktokSyncStatus?.synced).toBe(true);
    expect(firstJson.tiktokSyncStatus?.importedCount).toBe(2);
    expect(firstJson.leads.map((l) => l.commentId)).toContain("c_lead_1");
    expect(firstJson.suppressedNoiseCount).toBe(1);

    // Repeating ?sync=1 must not increment suppressedNoiseCount again for the same comment_id
    const secondSyncRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/social-leads?sync=1", {
        headers: { Authorization: "Bearer test_jwt_sync" },
      }),
    );
    const secondJson = (await secondSyncRes!.json()) as {
      suppressedNoiseCount: number;
      tiktokSyncStatus?: { importedCount: number };
    };
    expect(secondJson.tiktokSyncStatus?.importedCount).toBe(0);
    expect(secondJson.suppressedNoiseCount).toBe(1);

    // Thin TikTok comment.update webhook (nested business_id inside content + no text) hydrates from comment/list
    const webhookPayload = JSON.stringify({
      event: "comment.update",
      content: JSON.stringify({
        business_id: bizOpenId,
        video_id: "vid_999",
        comment_id: "c_thin_wh_2",
      }),
    });

    // Update mock for c_thin_wh_2 so webhook hydration finds a new buying-intent comment
    globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.startsWith("https://business-api.tiktok.com/open_api/v1.3/business/comment/list/")) {
        return new Response(
          JSON.stringify({
            code: 0,
            data: {
              comments: [
                {
                  comment_id: "c_thin_wh_2",
                  text: "I want 2 please, send account details",
                  user_info: {
                    user_id: "u_buyer_3",
                    username: "bisi_shopper",
                    display_name: "Bisi",
                  },
                },
              ],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return fetchMock(input);
    }) as typeof globalThis.fetch;

    const ts = Math.floor(Date.now() / 1000).toString();
    const sig = crypto
      .createHmac("sha256", "biz_webhook_secret")
      .update(`${ts}.${webhookPayload}`)
      .digest("hex");

    const whRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/webhooks/tiktok", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "tiktok-signature": `t=${ts},s=${sig}`,
        },
        body: webhookPayload,
      }),
    );
    expect(whRes?.status).toBe(200);
    const whJson = (await whRes!.json()) as { ok: boolean; ingested: number };
    expect(whJson.ok).toBe(true);
    expect(whJson.ingested).toBe(1);
  });

  it("isolates Personal/Creator (open_v2) from Business API on the same workspace and manages Personal videos, stats, session, and posting independently", async () => {
    process.env["SESSION_SECRET"] = "test_oauth_signing_secret_isolated_12345";
    process.env["TIKTOK_CLIENT_KEY"] = "std_ck_iso";
    process.env["TIKTOK_CLIENT_SECRET"] = "std_cs_iso";
    process.env["TIKTOK_SCOPES"] =
      "user.info.basic,user.info.profile,user.info.stats,video.list,video.upload,video.publish";
    process.env["TIKTOK_BUSINESS_APP_ID"] = "biz_ck_iso";
    process.env["TIKTOK_BUSINESS_APP_SECRET"] = "biz_cs_iso";
    process.env["TIKTOK_BUSINESS_SCOPES"] =
      "biz.creator.info,comment.list,comment.list.manage,message.list.send";

    const isoUserId = `tt_dual_isolated_user_${crypto.randomUUID().slice(0, 8)}`;
    const revokeBodies: string[] = [];
    const publishCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const businessFetchUrls: string[] = [];

    globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;

      if (url.includes("/auth/v1/user")) {
        return new Response(JSON.stringify({ id: isoUserId, email: "dual@selliboo.test" }), {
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
      if (url === "https://open.tiktokapis.com/v2/oauth/token/") {
        const params = new URLSearchParams(String(init?.body ?? ""));
        if (params.get("grant_type") === "refresh_token") {
          return new Response(
            JSON.stringify({
              access_token: "personal_tok_refreshed",
              refresh_token: "personal_rt_refreshed",
              expires_in: 86400,
              open_id: "personal_open_iso",
              scope:
                "user.info.basic,user.info.profile,user.info.stats,video.list,video.upload,video.publish",
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(
          JSON.stringify({
            access_token: "personal_tok_1",
            refresh_token: "personal_rt_1",
            expires_in: 86400,
            open_id: "personal_open_iso",
            scope:
              "user.info.basic,user.info.profile,user.info.stats,video.list,video.upload,video.publish",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.startsWith("https://open.tiktokapis.com/v2/user/info/")) {
        return new Response(
          JSON.stringify({
            data: {
              user: {
                open_id: "personal_open_iso",
                union_id: "union_iso_1",
                display_name: "Ada Creator Studio",
                username: "ada.studio",
                avatar_url: "https://cdn.tiktok.com/avatar_ada.jpg",
                bio_description: "Lagos luxury lifestyle & studio reels",
                profile_deep_link: "https://www.tiktok.com/@ada.studio",
                is_verified: true,
                follower_count: 18400,
                following_count: 210,
                likes_count: 340500,
                video_count: 42,
              },
            },
            error: { code: "ok" },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.startsWith("https://open.tiktokapis.com/v2/video/list/")) {
        return new Response(
          JSON.stringify({
            data: {
              videos: [
                {
                  id: "p_vid_1",
                  title: "Weekend Silk Drop",
                  video_description: "Unboxing our latest collection",
                  cover_image_url: "https://cdn.tiktok.com/cover_1.jpg",
                  share_url: "https://www.tiktok.com/@ada.studio/video/p_vid_1",
                  duration: 34,
                  create_time: 1732800000,
                  view_count: 9200,
                  like_count: 840,
                  comment_count: 45,
                  share_count: 19,
                },
              ],
              has_more: false,
              cursor: 1732800000,
            },
            error: { code: "ok" },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url === "https://open.tiktokapis.com/v2/post/publish/creator_info/query/") {
        return new Response(
          JSON.stringify({
            data: {
              creator_avatar_url: "https://cdn.tiktok.com/avatar_ada.jpg",
              creator_username: "ada.studio",
              creator_nickname: "Ada Creator Studio",
              privacy_level_options: ["PUBLIC_TO_EVERYONE", "MUTUAL_FOLLOW_FRIENDS", "SELF_ONLY"],
              stitch_disabled: false,
              comment_disabled: false,
              duet_disabled: false,
              max_video_post_duration_sec: 180,
            },
            error: { code: "ok" },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (
        url === "https://open.tiktokapis.com/v2/post/publish/inbox/video/init/" ||
        url === "https://open.tiktokapis.com/v2/post/publish/video/init/"
      ) {
        publishCalls.push({ url, body: JSON.parse(String(init?.body ?? "{}")) });
        return new Response(
          JSON.stringify({
            data: { publish_id: "pub_v2_9001" },
            error: { code: "ok" },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url === "https://open.tiktokapis.com/v2/post/publish/status/fetch/") {
        return new Response(
          JSON.stringify({
            data: {
              status: "PUBLISH_COMPLETE",
              publicaly_available_post_id: ["7441009988"],
            },
            error: { code: "ok" },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url === "https://open.tiktokapis.com/v2/oauth/revoke/") {
        revokeBodies.push(String(init?.body ?? ""));
        return new Response(JSON.stringify({ error: { code: "ok" } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url === "https://business-api.tiktok.com/open_api/v1.3/tt_user/oauth2/token/") {
        businessFetchUrls.push(url);
        return new Response(
          JSON.stringify({
            code: 0,
            data: {
              access_token: "biz_tok_iso",
              refresh_token: "biz_rt_iso",
              expires_in: 86400,
              open_id: "biz_open_iso",
              scope: "biz.creator.info,comment.list,comment.list.manage,message.list.send",
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.startsWith("https://business-api.tiktok.com/")) {
        businessFetchUrls.push(url);
        return new Response(
          JSON.stringify({
            code: 0,
            data: { display_name: "Selliboo Storefront Biz", username: "selliboo.biz" },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      throw new Error(`Unexpected fetch in isolation test: ${url}`);
    }) as typeof globalThis.fetch;

    // 1. Start Personal OAuth with forcePrompt=1 (switch account) and connect Personal account
    const startPersonalRes = await handleApiRequest(
      new Request(
        "https://selliboo.com.ng/api/oauth/tiktok/start?accountType=standard&forcePrompt=1&origin=https://selliboo.com.ng",
        { headers: { Authorization: "Bearer tok_dual" } },
      ),
    );
    const startPersonalJson = (await startPersonalRes!.json()) as { url: string };
    const pAuthUrl = new URL(startPersonalJson.url);
    expect(pAuthUrl.searchParams.get("disable_auto_auth")).toBe("1");

    const pCb = await handleApiRequest(
      new Request(
        `${TIKTOK_REDIRECT_URI}?code=p_code_1&state=${encodeURIComponent(pAuthUrl.searchParams.get("state")!)}`,
      ),
    );
    expect(pCb?.status).toBe(200);

    // 2. While ONLY Personal is connected, /api/social-leads?sync=1 & /api/channels/reply MUST NOT touch Personal or invoke Business API
    const leadsPersonalOnlyRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/social-leads?sync=1", {
        headers: { Authorization: "Bearer tok_dual" },
      }),
    );
    const leadsPersonalOnlyJson = (await leadsPersonalOnlyRes!.json()) as {
      connectedChannels: { tiktok: boolean };
      tiktokSyncStatus?: { connected: boolean; note?: string };
    };
    expect(leadsPersonalOnlyJson.connectedChannels.tiktok).toBe(false);
    expect(leadsPersonalOnlyJson.tiktokSyncStatus?.connected).toBe(false);
    expect(leadsPersonalOnlyJson.tiktokSyncStatus?.note).toBeUndefined();
    expect(businessFetchUrls).toHaveLength(0);

    const replyPersonalOnlyRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/channels/reply", {
        method: "POST",
        headers: {
          Authorization: "Bearer tok_dual",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          channel: "TikTok",
          customerName: "Ada",
          message: "Hello",
        }),
      }),
    );
    const replyPersonalOnlyJson = (await replyPersonalOnlyRes!.json()) as {
      delivered: boolean;
      reason?: string;
    };
    expect(replyPersonalOnlyJson.delivered).toBe(false);
    expect(replyPersonalOnlyJson.reason).toContain("TikTok Business");

    // 3. Test Personal/Creator Management APIs (Overview, Refresh Token, Draft & Direct Publish, Publish Status)
    const overviewRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/tiktok/personal/overview", {
        headers: { Authorization: "Bearer tok_dual" },
      }),
    );
    expect(overviewRes?.status).toBe(200);
    const overviewJson = (await overviewRes!.json()) as {
      connected: boolean;
      isVerified?: boolean;
      bioDescription?: string;
      stats?: { followerCount?: number; videoCount?: number };
      videos: Array<{ id: string; title: string }>;
      creatorInfo?: { privacyLevelOptions: string[] };
    };
    expect(overviewJson.connected).toBe(true);
    expect(overviewJson.isVerified).toBe(true);
    expect(overviewJson.bioDescription).toBe("Lagos luxury lifestyle & studio reels");
    expect(overviewJson.stats?.followerCount).toBe(18400);
    expect(overviewJson.videos[0]?.id).toBe("p_vid_1");
    expect(overviewJson.creatorInfo?.privacyLevelOptions).toContain("PUBLIC_TO_EVERYONE");

    const refreshRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/tiktok/personal/refresh-token", {
        method: "POST",
        headers: { Authorization: "Bearer tok_dual" },
      }),
    );
    expect(refreshRes?.status).toBe(200);
    const refreshJson = (await refreshRes!.json()) as { ok: boolean; tokenExpiresAt?: string };
    expect(refreshJson.ok).toBe(true);
    expect(refreshJson.tokenExpiresAt).toBeTruthy();

    const draftPublishRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/tiktok/personal/publish", {
        method: "POST",
        headers: {
          Authorization: "Bearer tok_dual",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          mode: "inbox_draft",
          videoUrl: "https://selliboo.com.ng/media/silk.mp4",
        }),
      }),
    );
    expect(draftPublishRes?.status).toBe(200);
    const draftJson = (await draftPublishRes!.json()) as { ok: boolean; publishId: string };
    expect(draftJson.ok).toBe(true);
    expect(draftJson.publishId).toBe("pub_v2_9001");
    expect(publishCalls[0]?.url).toContain("/post/publish/inbox/video/init/");

    const directPublishRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/tiktok/personal/publish", {
        method: "POST",
        headers: {
          Authorization: "Bearer tok_dual",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          mode: "direct",
          videoUrl: "https://selliboo.com.ng/media/silk.mp4",
          title: "New Silk Drop",
          privacyLevel: "PUBLIC_TO_EVERYONE",
        }),
      }),
    );
    expect(directPublishRes?.status).toBe(200);
    expect(publishCalls[1]?.url).toContain("/post/publish/video/init/");

    const statusRes = await handleApiRequest(
      new Request(
        "https://selliboo.com.ng/api/tiktok/personal/publish-status?publishId=pub_v2_9001",
        {
          headers: { Authorization: "Bearer tok_dual" },
        },
      ),
    );
    const statusJson = (await statusRes!.json()) as {
      ok: boolean;
      status: string;
      publicPostIds?: string[];
    };
    expect(statusJson.ok).toBe(true);
    expect(statusJson.status).toBe("PUBLISH_COMPLETE");
    expect(statusJson.publicPostIds).toEqual(["7441009988"]);

    // 4. Now ALSO connect Business API on the SAME workspace — Personal slot must remain untouched!
    const startBizRes = await handleApiRequest(
      new Request(
        "https://selliboo.com.ng/api/oauth/tiktok/start?accountType=business&origin=https://selliboo.com.ng",
        { headers: { Authorization: "Bearer tok_dual" } },
      ),
    );
    const startBizJson = (await startBizRes!.json()) as { url: string };
    const bizState = new URL(startBizJson.url).searchParams.get("state")!;
    await handleApiRequest(
      new Request(`${TIKTOK_REDIRECT_URI}?code=b_code_1&state=${encodeURIComponent(bizState)}`),
    );

    const bothChRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/channels", {
        headers: { Authorization: "Bearer tok_dual" },
      }),
    );
    const bothChJson = (await bothChRes!.json()) as {
      channels: {
        tiktokPersonal?: { connected: boolean; username?: string };
        tiktokBusiness?: { connected: boolean; username?: string };
      };
    };
    expect(bothChJson.channels.tiktokPersonal?.connected).toBe(true);
    expect(bothChJson.channels.tiktokPersonal?.username).toBe("ada.studio");
    expect(bothChJson.channels.tiktokBusiness?.connected).toBe(true);
    expect(bothChJson.channels.tiktokBusiness?.username).toBe("selliboo.biz");

    // 5. Reject webhook signed with Personal secret (Business webhook endpoint accepts Business signature only)
    const ts = Math.floor(Date.now() / 1000).toString();
    const whBody = JSON.stringify({ event: "comment.create", business_id: "personal_open_iso" });
    const badStdSig = crypto
      .createHmac("sha256", "std_cs_iso")
      .update(`${ts}.${whBody}`)
      .digest("hex");
    const whRejectRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/webhooks/tiktok", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "tiktok-signature": `t=${ts},s=${badStdSig}`,
        },
        body: whBody,
      }),
    );
    expect(whRejectRes?.status).toBe(401);

    // 6. Disconnecting Business preserves Personal intact; disconnecting Personal revokes token & preserves Business intact
    const discBizRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/channels/tiktok?accountType=business", {
        method: "DELETE",
        headers: { Authorization: "Bearer tok_dual" },
      }),
    );
    const discBizJson = (await discBizRes!.json()) as {
      channels: {
        tiktokPersonal?: { connected: boolean };
        tiktokBusiness?: { connected: boolean };
      };
    };
    expect(discBizJson.channels.tiktokBusiness?.connected).toBe(false);
    expect(discBizJson.channels.tiktokPersonal?.connected).toBe(true);

    // Reconnect Business, then disconnect Personal -> calls v2/oauth/revoke/ & leaves Business connected
    await handleApiRequest(
      new Request(`${TIKTOK_REDIRECT_URI}?code=b_code_2&state=${encodeURIComponent(bizState)}`),
    );
    const discPersonalRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/channels/tiktok?accountType=personal", {
        method: "DELETE",
        headers: { Authorization: "Bearer tok_dual" },
      }),
    );
    const discPersonalJson = (await discPersonalRes!.json()) as {
      channels: {
        tiktokPersonal?: { connected: boolean };
        tiktokBusiness?: { connected: boolean };
      };
    };
    expect(discPersonalJson.channels.tiktokPersonal?.connected).toBe(false);
    expect(discPersonalJson.channels.tiktokBusiness?.connected).toBe(true);
    expect(revokeBodies.length).toBeGreaterThanOrEqual(1);
    expect(revokeBodies[0]).toContain("token=personal_tok_refreshed");
  });

  it("logs and filters per-video buyer comments for a Personal/Creator TikTok postId into Social Leads cleanly", async () => {
    const runTag = crypto.randomUUID().slice(0, 8);
    const personalUserId = `tt_personal_video_leads_${runTag}`;

    await upsertTenantChannels(personalUserId, (cur) => ({
      ...cur,
      tiktokPersonal: {
        connected: true,
        connectionMode: "oauth",
        accountType: "standard",
        apiMode: "open_v2",
        openId: `personal_open_${runTag}`,
        displayName: "Ada Creator",
        username: "ada.creator",
        accessToken: "personal_access_tok",
        scopes: ["user.info.basic", "video.list"],
        updatedAt: new Date().toISOString(),
      },
    }));

    globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/auth/v1/user")) {
        return new Response(
          JSON.stringify({ id: personalUserId, email: "creator@selliboo.test" }),
          {
            status: 200,
            headers: { "content-type": "application/json" },
          },
        );
      }
      if (url.includes("/rest/v1/")) {
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      throw new Error(`Unexpected external fetch in personal video lead test: ${url}`);
    }) as typeof globalThis.fetch;

    // 1. Buying-intent comment captured for Personal video postId
    const buyerRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/social-leads/ingest-comment", {
        method: "POST",
        headers: {
          Authorization: "Bearer tok_personal_leads",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          platform: "tiktok",
          commenterHandle: "@chidinma.lagos",
          commenterName: "Chidinma",
          commentText: "How much is this and do you deliver to Lekki?",
          postId: "p_vid_7788",
          postCaption: "Weekend Silk Drop",
          postMediaUrl: "https://cdn.tiktok.com/cover_7788.jpg",
        }),
      }),
    );
    expect(buyerRes?.status).toBe(201);
    const buyerJson = (await buyerRes!.json()) as {
      stored: boolean;
      lead?: {
        platform: string;
        postId: string;
        postCaption: string;
        postMediaUrl?: string;
        commenterHandle: string;
        intentCategory: string;
      };
    };
    expect(buyerJson.stored).toBe(true);
    expect(buyerJson.lead?.platform).toBe("tiktok");
    expect(buyerJson.lead?.postId).toBe("p_vid_7788");
    expect(buyerJson.lead?.postMediaUrl).toBe("https://cdn.tiktok.com/cover_7788.jpg");
    expect(buyerJson.lead?.commenterHandle).toBe("@chidinma.lagos");

    // 2. Non-buying noise comment on the same video is suppressed cleanly
    const noiseRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/social-leads/ingest-comment", {
        method: "POST",
        headers: {
          Authorization: "Bearer tok_personal_leads",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          platform: "tiktok",
          commenterHandle: "@fan.viewer",
          commentText: "Nice video! 🔥🔥",
          postId: "p_vid_7788",
          postCaption: "Weekend Silk Drop",
        }),
      }),
    );
    expect(noiseRes?.status).toBe(200);
    const noiseJson = (await noiseRes!.json()) as {
      stored: boolean;
      suppressedReason?: string;
    };
    expect(noiseJson.stored).toBe(false);
    expect(noiseJson.suppressedReason).toBeTruthy();

    // 3. Social Leads workspace returns the saved lead grouped under that Personal video postId
    const workspaceRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/social-leads", {
        headers: { Authorization: "Bearer tok_personal_leads" },
      }),
    );
    expect(workspaceRes?.status).toBe(200);
    const workspaceJson = (await workspaceRes!.json()) as {
      leads: Array<{ postId: string; commenterHandle: string }>;
      suppressedNoiseCount: number;
    };
    expect(workspaceJson.leads).toHaveLength(1);
    expect(workspaceJson.leads[0]?.postId).toBe("p_vid_7788");
    expect(workspaceJson.leads[0]?.commenterHandle).toBe("@chidinma.lagos");
    expect(workspaceJson.suppressedNoiseCount).toBe(1);
  });
});
