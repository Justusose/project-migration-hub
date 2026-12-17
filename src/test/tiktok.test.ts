import crypto from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  handleApiRequest,
  INSTAGRAM_REDIRECT_URI,
  META_REDIRECT_URI,
  resolveInstagramOAuthScopes,
  resolveInstagramRedirectUri,
  resolveMetaLoginConfigId,
  resolveMetaOAuthScopes,
  resolveMetaRedirectUri,
} from "../server/api.server";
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
import {
  getInstagramGraphApiBase,
  getTenantChannels,
  upsertTenantChannels,
} from "../server/storefront-store.server";

const ENV_KEYS = [
  "TIKTOK_BUSINESS_APP_ID",
  "TIKTOK_BUSINESS_CLIENT_KEY",
  "TIKTOK_BUSINESS_CLIENT_ID",
  "TIKTOK_BUSINESS_APP_SECRET",
  "TIKTOK_BUSINESS_CLIENT_SECRET",
  "TIKTOK_BUSINESS_SECRET",
  "TIKTOK_BUSINESS_SCOPES",
  "TIKTOK_BUSINESS_AUTH_URL",
  "META_APP_ID",
  "META_APP_SECRET",
  "META_CONFIG_ID",
  "META_INSTAGRAM_CONFIG_ID",
  "META_REDIRECT_URI",
  "META_SCOPES",
  "INSTAGRAM_APP_ID",
  "INSTAGRAM_APP_SECRET",
  "INSTAGRAM_REDIRECT_URI",
  "INSTAGRAM_SCOPES",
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

describe("TikTok Business-only OAuth, webhooks & comment sync", () => {
  it("enforces the fixed production redirect URI and verifies outgoing Business OAuth requests", () => {
    expect(TIKTOK_REDIRECT_URI).toBe("https://selliboo.com.ng/api/auth/tiktok/callback");
    expect(TIKTOK_ACCOUNT_HOLDER_AUTH_URL).toBe("https://www.tiktok.com/v2/auth/authorize");

    const valid = assertRegisteredTikTokRedirectUri(
      `https://www.tiktok.com/v2/auth/authorize?client_key=abc&redirect_uri=${encodeURIComponent(TIKTOK_REDIRECT_URI)}`,
    );
    expect(valid.ok).toBe(true);

    const previewMismatch = assertRegisteredTikTokRedirectUri(
      `https://www.tiktok.com/v2/auth/authorize?client_key=abc&redirect_uri=${encodeURIComponent("https://preview.run.app/api/auth/tiktok/callback")}`,
    );
    expect(previewMismatch.ok).toBe(false);

    process.env["TIKTOK_BUSINESS_APP_ID"] = "biz_live_123";
    process.env["TIKTOK_BUSINESS_APP_SECRET"] = "biz_sec_123";
    const rejectedResolve = resolveTikTokAuthorizeUrl({
      accountType: "business",
      redirectUri: "https://preview.run.app/api/auth/tiktok/callback",
      state: "s1",
    });
    expect(rejectedResolve.configured).toBe(false);
    expect(rejectedResolve.error).toContain(TIKTOK_REDIRECT_URI);

    const defaultAuth = resolveTikTokAuthorizeUrl({
      accountType: "business",
      redirectUri: TIKTOK_REDIRECT_URI,
      state: "s_default",
    });
    expect(defaultAuth.configured).toBe(true);
    const defaultParsed = new URL(defaultAuth.url!);
    expect(defaultParsed.searchParams.get("scope")).toBe(
      "user.info.basic,biz.creator.info,biz.creator.insights,video.list,tto.campaign.link,user.info.username,user.info.stats,user.info.profile,user.account.type,user.insights,video.insights,comment.list,comment.list.manage,video.publish,video.upload,biz.spark.auth,discovery.search.words,biz.brand.insights",
    );
  });

  it("uses official TikTok Account Holder Authorization URL for Business Connect (never /portal/auth) and Advertiser portal URL for authMode=advertiser", () => {
    process.env["TIKTOK_BUSINESS_APP_ID"] = "biz_app_999";
    process.env["TIKTOK_BUSINESS_APP_SECRET"] = "biz_sec_999";
    process.env["TIKTOK_BUSINESS_AUTH_URL"] = "https://business-api.tiktok.com/portal/auth";
    process.env["TIKTOK_BUSINESS_SCOPES"] =
      "user.info.basic,biz.creator.info,video.list,video.publish,comment.list,comment.list.manage,message.list.send";

    const auth = resolveTikTokAuthorizeUrl({
      accountType: "business",
      redirectUri: TIKTOK_REDIRECT_URI,
      state: "signed_biz_state",
    });

    expect(auth.configured).toBe(true);
    expect(auth.apiMode).toBe("business_v1_3");
    expect(auth.authMode).toBe("account_holder");
    expect(auth.url).toContain(TIKTOK_ACCOUNT_HOLDER_AUTH_URL);
    expect(auth.url).not.toContain("portal/auth");
    const parsed = new URL(auth.url!);
    expect(parsed.searchParams.get("client_key")).toBe("biz_app_999");
    expect(parsed.searchParams.get("redirect_uri")).toBe(TIKTOK_REDIRECT_URI);
    expect(parsed.searchParams.get("response_type")).toBe("code");
    expect(parsed.searchParams.get("disable_auto_auth")).toBe("1");
    expect(parsed.searchParams.get("scope")).toContain("video.publish");
    expect(parsed.searchParams.get("scope")).toContain("message.list.send");

    const autoAuth = resolveTikTokAuthorizeUrl({
      accountType: "business",
      redirectUri: TIKTOK_REDIRECT_URI,
      state: "signed_auto_state",
      forcePrompt: false,
    });
    expect(new URL(autoAuth.url!).searchParams.get("disable_auto_auth")).toBeNull();

    const advAuth = resolveTikTokAuthorizeUrl({
      accountType: "business",
      authMode: "advertiser",
      redirectUri: TIKTOK_REDIRECT_URI,
      state: "signed_adv_state",
    });
    expect(advAuth.configured).toBe(true);
    expect(advAuth.authMode).toBe("advertiser");
    const advParsed = new URL(advAuth.url!);
    expect(advParsed.origin + advParsed.pathname).toBe("https://business-api.tiktok.com/portal/auth");
    expect(advParsed.searchParams.get("app_id")).toBe("biz_app_999");
    expect(advParsed.searchParams.get("state")).toBe("signed_adv_state");
    expect(advParsed.searchParams.get("redirect_uri")).toBe(TIKTOK_REDIRECT_URI);
  });

  it("rejects Personal / Creator OAuth attempts and returns 404 on legacy /api/tiktok/personal/* routes", async () => {
    process.env["SESSION_SECRET"] = "test_oauth_signing_secret_biz_only";
    process.env["TIKTOK_BUSINESS_APP_ID"] = "biz_app_1";
    process.env["TIKTOK_BUSINESS_APP_SECRET"] = "biz_sec_1";

    globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/auth/v1/user")) {
        return new Response(JSON.stringify({ id: "user_biz_check", email: "b@selliboo.test" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof globalThis.fetch;

    const startStdRes = await handleApiRequest(
      new Request(
        "https://selliboo.com.ng/api/oauth/tiktok/start?accountType=standard&origin=https://selliboo.com.ng",
        { headers: { Authorization: "Bearer test_jwt_biz" } },
      ),
    );
    expect(startStdRes?.status).toBe(400);
    const stdErr = (await startStdRes!.json()) as { configured: boolean; error: string };
    expect(stdErr.configured).toBe(false);
    expect(stdErr.error).toContain("TikTok Business Account");

    const legacyOverviewRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/tiktok/personal/overview", {
        headers: { Authorization: "Bearer test_jwt_biz" },
      }),
    );
    expect(legacyOverviewRes?.status).toBe(404);
  });

  it("does not fall back on Business API token exchange, profile, or refresh failures", async () => {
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

  it("tests TikTok Business OAuth end-to-end and returns to Selliboo Settings", async () => {
    process.env["SESSION_SECRET"] = "test_oauth_signing_secret_12345";
    process.env["TIKTOK_BUSINESS_APP_ID"] = "biz_app_id_live";
    process.env["TIKTOK_BUSINESS_APP_SECRET"] = "biz_app_secret_live";
    process.env["TIKTOK_BUSINESS_SCOPES"] =
      "user.info.basic,biz.creator.info,video.list,video.publish,comment.list,comment.list.manage,message.list.send";

    const capturedExchanges: Array<{ url: string; body: string }> = [];

    globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/auth/v1/user")) {
        return new Response(
          JSON.stringify({ id: "tt_business_user_e2e", email: "biz@selliboo.test" }),
          {
            status: 200,
            headers: { "content-type": "application/json" },
          },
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
                "user.info.basic,biz.creator.info,video.list,video.publish,comment.list,comment.list.manage,message.list.send",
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
    }) as typeof globalThis.fetch;

    const startBizRes = await handleApiRequest(
      new Request(
        "https://www.selliboo.com.ng/api/oauth/tiktok/start?accountType=business&origin=https://www.selliboo.com.ng",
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
    expect(capturedExchanges[0]?.url).toBe(
      "https://business-api.tiktok.com/open_api/v1.3/tt_user/oauth2/token/",
    );
    expect(JSON.parse(capturedExchanges[0]!.body).redirect_uri).toBe(TIKTOK_REDIRECT_URI);
    expect(JSON.parse(capturedExchanges[0]!.body).client_id).toBe("biz_app_id_live");

    const chBizRes = await handleApiRequest(
      new Request("https://www.selliboo.com.ng/api/channels", {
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
    expect(chBizJson.channels.tiktok.scopes).toContain("video.publish");
  });

  it("verifies TikTok Business webhook signatures and supports Business env aliases", async () => {
    process.env["TIKTOK_BUSINESS_CLIENT_KEY"] = "alias_biz_ck";
    process.env["TIKTOK_BUSINESS_CLIENT_SECRET"] = "alias_biz_secret";

    const cfg = getTikTokRuntimeConfig();
    expect(cfg.businessAppId).toBe("alias_biz_ck");
    expect(cfg.businessAppSecret).toBe("alias_biz_secret");

    const ts = Math.floor(Date.now() / 1000).toString();
    const rawBody = JSON.stringify({ event: "comment.create", business_id: "biz_123" });
    const sigBiz = crypto
      .createHmac("sha256", "alias_biz_secret")
      .update(`${ts}.${rawBody}`)
      .digest("hex");

    expect(verifyTikTokWebhookSignature(`t=${ts},s=${sigBiz}`, rawBody)).toBe(true);
    expect(verifyTikTokWebhookSignature(`t=${ts},s=deadbeef`, rawBody)).toBe(false);

    const healthCheck = await checkTikTokChannelHealth({
      connected: true,
      connectionMode: "easy",
      accountType: "business",
      apiMode: "business_v1_3",
      openId: "handle:adanna.lagos",
      displayName: "@adanna.lagos",
      username: "adanna.lagos",
      updatedAt: "2026-11-29T00:00:00Z",
    });
    expect(healthCheck.health.status).toBe("warning");
    expect(healthCheck.health.detail).toContain("@adanna.lagos");
  });

  it("completes TikTok Business Advertiser OAuth end-to-end with auth_code", async () => {
    process.env["SESSION_SECRET"] = "test_oauth_signing_secret_adv";
    process.env["TIKTOK_BUSINESS_APP_ID"] = "7713497085747691521";
    process.env["TIKTOK_BUSINESS_APP_SECRET"] = "adv_secret_live";

    const exchangedBodies: Array<Record<string, unknown>> = [];
    globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/auth/v1/user")) {
        return new Response(
          JSON.stringify({ id: "tt_adv_user_e2e", email: "adv@selliboo.test" }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url === "https://business-api.tiktok.com/open_api/v1.3/oauth2/access_token/") {
        exchangedBodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
        return new Response(
          JSON.stringify({
            code: 0,
            message: "OK",
            data: {
              access_token: "adv_tok_789",
              advertiser_ids: ["7123456789012345678"],
              scope: ["ad.management", "reporting"],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.startsWith("https://business-api.tiktok.com/open_api/v1.3/advertiser/info/")) {
        return new Response(
          JSON.stringify({
            code: 0,
            data: {
              list: [{ advertiser_id: "7123456789012345678", name: "Selliboo Ads NG" }],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      throw new Error(`Unexpected fetch in advertiser e2e test: ${url}`);
    }) as typeof globalThis.fetch;

    const startAdvRes = await handleApiRequest(
      new Request(
        "https://selliboo.com.ng/api/oauth/tiktok/start?accountType=business&authMode=advertiser&origin=https://selliboo.com.ng",
        { headers: { Authorization: "Bearer test_jwt_adv" } },
      ),
    );
    expect(startAdvRes?.status).toBe(200);
    const startAdvJson = (await startAdvRes!.json()) as {
      configured: boolean;
      authMode: string;
      callbackUrl: string;
      url: string;
    };
    expect(startAdvJson.configured).toBe(true);
    expect(startAdvJson.authMode).toBe("advertiser");
    expect(startAdvJson.callbackUrl).toBe("https://selliboo.com.ng/api/auth/tiktok/callback");

    const advAuthUrl = new URL(startAdvJson.url);
    expect(advAuthUrl.origin + advAuthUrl.pathname).toBe("https://business-api.tiktok.com/portal/auth");
    expect(advAuthUrl.searchParams.get("app_id")).toBe("7713497085747691521");
    expect(advAuthUrl.searchParams.get("redirect_uri")).toBe(
      "https://selliboo.com.ng/api/auth/tiktok/callback",
    );

    const advState = advAuthUrl.searchParams.get("state")!;
    const cbAdvRes = await handleApiRequest(
      new Request(
        `https://selliboo.com.ng/api/auth/tiktok/callback?auth_code=adv_auth_code_99&state=${encodeURIComponent(advState)}`,
      ),
    );
    expect(cbAdvRes?.status).toBe(200);
    const cbAdvHtml = await cbAdvRes!.text();
    expect(cbAdvHtml).toContain("Selliboo Ads NG connected");
    expect(exchangedBodies[0]).toEqual({
      app_id: "7713497085747691521",
      secret: "adv_secret_live",
      auth_code: "adv_auth_code_99",
    });

    const chAdvRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/channels", {
        headers: { Authorization: "Bearer test_jwt_adv" },
      }),
    );
    const chAdvJson = (await chAdvRes!.json()) as {
      channels: {
        tiktok: {
          connected: boolean;
          authMode?: string;
          openId: string;
          advertiserIds?: string[];
          displayName: string;
        };
      };
    };
    expect(chAdvJson.channels.tiktok.connected).toBe(true);
    expect(chAdvJson.channels.tiktok.authMode).toBe("advertiser");
    expect(chAdvJson.channels.tiktok.openId).toBe("7123456789012345678");
    expect(chAdvJson.channels.tiktok.advertiserIds).toEqual(["7123456789012345678"]);
    expect(chAdvJson.channels.tiktok.displayName).toBe("Selliboo Ads NG");
  });

  it("formats actionable Business OAuth error messages", () => {
    expect(formatTikTokOAuthError("scope_not_authorized", "")).toContain("TikTok Business Account");
    expect(formatTikTokOAuthError("invalid_request", "redirect_uri mismatch")).toContain(
      "/api/auth/tiktok/callback",
    );
    expect(formatTikTokOAuthError("access_denied", "")).toContain("cancelled");
  });

  it("fetches top-level comments for TikTok Business accounts", async () => {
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
    const commentVideoListUrl = fetchMock.mock.calls.find((c) =>
      String(c[0]).includes("/business/video/list/"),
    )?.[0] as string;
    expect(commentVideoListUrl).not.toContain("cover_image_url");
    expect(commentVideoListUrl).toContain("thumbnail_url");
  });

  it("syncs TikTok Business comments on /api/social-leads?sync=1 without double-counting noise and hydrates thin comment.update webhooks", async () => {
    process.env["TIKTOK_BUSINESS_APP_SECRET"] = "biz_webhook_secret";
    const runTag = crypto.randomUUID().slice(0, 8);
    const testUserId = `tt_leads_sync_user_${runTag}`;
    const bizOpenId = `biz_sync_open_${runTag}`;

    await upsertTenantChannels(testUserId, (cur) => ({
      ...cur,
      tiktokBusiness: {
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
      leads: Array<{ commentId: string }>;
      suppressedNoiseCount: number;
      tiktokSyncStatus?: { synced: boolean; importedCount: number };
    };
    expect(firstJson.tiktokSyncStatus?.synced).toBe(true);
    expect(firstJson.tiktokSyncStatus?.importedCount).toBe(2);
    expect(firstJson.leads.map((l) => l.commentId)).toContain("c_lead_1");
    expect(firstJson.suppressedNoiseCount).toBe(1);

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

    const webhookPayload = JSON.stringify({
      event: "comment.update",
      content: JSON.stringify({
        business_id: bizOpenId,
        video_id: "vid_999",
        comment_id: "c_thin_wh_2",
      }),
    });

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
});

describe("Manage Accounts / Socials CRUD API (/api/social-content)", () => {
  it("creates drafts, publishes live across Facebook Page, Instagram Business, and TikTok Business, edits, syncs, deletes, and blocks private/SSRF URLs", async () => {
    const runTag = crypto.randomUUID().slice(0, 8);
    const userId = `social_crud_user_${runTag}`;

    await upsertTenantChannels(userId, (cur) => ({
      ...cur,
      facebook: {
        connected: true,
        connectionMode: "oauth",
        pageId: "fb_page_101",
        pageName: "Adanna Fashion",
        accessToken: "fb_page_tok",
        updatedAt: new Date().toISOString(),
      },
      instagram: {
        connected: true,
        connectionMode: "oauth",
        accountId: "ig_acc_202",
        handle: "adanna.lagos",
        accessToken: "ig_page_tok",
        updatedAt: new Date().toISOString(),
      },
      tiktokBusiness: {
        connected: true,
        connectionMode: "oauth",
        accountType: "business",
        apiMode: "business_v1_3",
        openId: `tt_biz_${runTag}`,
        displayName: "Adanna TikTok",
        username: "adanna.tiktok",
        accessToken: "tt_biz_tok",
        tokenExpiresAt: new Date(Date.now() + 3600_000).toISOString(),
        scopes: ["biz.creator.info", "video.list", "video.publish"],
        updatedAt: new Date().toISOString(),
      },
      tiktok: {
        connected: true,
        connectionMode: "oauth",
        accountType: "business",
        apiMode: "business_v1_3",
        openId: `tt_biz_${runTag}`,
        displayName: "Adanna TikTok",
        username: "adanna.tiktok",
        accessToken: "tt_biz_tok",
        tokenExpiresAt: new Date(Date.now() + 3600_000).toISOString(),
        scopes: ["biz.creator.info", "video.list", "video.publish"],
        updatedAt: new Date().toISOString(),
      },
    }));

    const calls: Array<{ method: string; url: string; body?: string }> = [];

    globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      calls.push({ method, url, ...(init?.body ? { body: String(init.body) } : {}) });

      if (url.includes("/auth/v1/user")) {
        return new Response(JSON.stringify({ id: userId, email: "crud@selliboo.test" }), {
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
      if (url === "https://graph.facebook.com/v21.0/fb_page_101/videos" && method === "POST") {
        return new Response(JSON.stringify({ id: "fb_vid_post_1" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url === "https://graph.facebook.com/v21.0/fb_vid_post_1" && method === "POST") {
        return new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url === "https://graph.facebook.com/v21.0/fb_vid_post_1" && method === "DELETE") {
        return new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url === "https://graph.facebook.com/v21.0/ig_acc_202/media" && method === "POST") {
        return new Response(JSON.stringify({ id: "ig_container_1" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (
        url === "https://graph.facebook.com/v21.0/ig_acc_202/media_publish" &&
        method === "POST"
      ) {
        return new Response(JSON.stringify({ id: "ig_media_900" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (
        url === "https://business-api.tiktok.com/open_api/v1.3/business/video/publish/" &&
        method === "POST"
      ) {
        return new Response(
          JSON.stringify({
            code: 0,
            message: "OK",
            data: { share_id: "tt_share_777" },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.startsWith("https://graph.facebook.com/v21.0/fb_page_101/posts")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "fb_synced_1",
                message: "Synced Facebook Launch Post",
                created_time: "2026-11-30T10:00:00Z",
                permalink_url: "https://facebook.com/fb_page_101/posts/fb_synced_1",
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.startsWith("https://graph.facebook.com/v21.0/ig_acc_202/media?")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "ig_synced_1",
                caption: "Synced IG Reel",
                media_type: "IMAGE",
                media_url: "https://cdn.example.com/ig.jpg",
                permalink: "https://instagram.com/p/ig_synced_1/",
                like_count: 42,
                comments_count: 6,
                timestamp: "2026-11-30T09:00:00Z",
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.startsWith("https://business-api.tiktok.com/open_api/v1.3/business/video/list/")) {
        return new Response(
          JSON.stringify({
            code: 0,
            data: {
              videos: [
                {
                  item_id: "tt_synced_vid_1",
                  caption: "Synced TikTok Business Video",
                  share_url: "https://www.tiktok.com/@adanna.tiktok/video/tt_synced_vid_1",
                  video_views: 500,
                  likes: 35,
                  comments: 4,
                  shares: 2,
                },
              ],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      throw new Error(`Unexpected fetch in social-content CRUD test: ${method} ${url}`);
    }) as typeof globalThis.fetch;

    // 1. SSRF rejection on internal/loopback URLs
    const ssrfRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/social-content", {
        method: "POST",
        headers: { Authorization: "Bearer tok_crud", "content-type": "application/json" },
        body: JSON.stringify({
          action: "save_draft",
          caption: "Bad media host",
          mediaType: "image",
          mediaUrl: "http://169.254.169.254/latest/meta-data/",
          targets: ["facebook"],
        }),
      }),
    );
    expect(ssrfRes?.status).toBe(400);

    // 1b. Upload image directly via POST /api/social-content/media & save draft with local path
    const uploadRes = await handleApiRequest(
      new Request("http://localhost:3000/api/social-content/media", {
        method: "POST",
        headers: { Authorization: "Bearer tok_crud", "content-type": "application/json" },
        body: JSON.stringify({
          kind: "image",
          mimeType: "image/png",
          base64Data:
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
          label: "test-photo.png",
        }),
      }),
    );
    expect(uploadRes?.status).toBe(200);
    const uploadJson = (await uploadRes!.json()) as { ok: boolean; url: string };
    expect(uploadJson.ok).toBe(true);
    expect(uploadJson.url).toMatch(/^\/api\/catalog\/media\/scm_/);

    const localUploadDraftRes = await handleApiRequest(
      new Request("http://localhost:3000/api/social-content", {
        method: "POST",
        headers: { Authorization: "Bearer tok_crud", "content-type": "application/json" },
        body: JSON.stringify({
          action: "save_draft",
          caption: "Uploaded photo draft",
          mediaType: "image",
          mediaUrl: uploadJson.url,
          targets: ["facebook", "instagram"],
        }),
      }),
    );
    expect(localUploadDraftRes?.status).toBe(201);

    // 2. Save Draft -> Edit & Publish across all 3 accounts
    const draftRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/social-content", {
        method: "POST",
        headers: { Authorization: "Bearer tok_crud", "content-type": "application/json" },
        body: JSON.stringify({
          action: "save_draft",
          caption: "Initial draft silk dress",
          mediaType: "video",
          mediaUrl: "https://cdn.example.com/silk-reel.mp4",
          targets: ["facebook", "instagram", "tiktok"],
          tiktokOptions: { disableComment: false, disableDuet: true, disableStitch: false },
        }),
      }),
    );
    expect(draftRes?.status).toBe(201);
    const draftJson = (await draftRes!.json()) as {
      item: { id: string; status: string };
    };
    expect(draftJson.item.status).toBe("draft");

    // 3. Edit draft & publish live to FB, IG, and TikTok Business
    const publishRes = await handleApiRequest(
      new Request(`https://selliboo.com.ng/api/social-content/${draftJson.item.id}`, {
        method: "PUT",
        headers: { Authorization: "Bearer tok_crud", "content-type": "application/json" },
        body: JSON.stringify({
          caption: "Published silk dress drop — order on Selliboo!",
          publishNow: true,
        }),
      }),
    );
    expect(publishRes?.status).toBe(200);
    const publishJson = (await publishRes!.json()) as {
      item: {
        status: string;
        channelResults: Record<string, { status: string; remotePostId?: string }>;
      };
    };
    expect(publishJson.item.status).toBe("published");
    expect(publishJson.item.channelResults["facebook"]?.remotePostId).toBe("fb_vid_post_1");
    expect(publishJson.item.channelResults["instagram"]?.remotePostId).toBe("ig_media_900");
    expect(publishJson.item.channelResults["tiktok"]?.remotePostId).toBe("tt_share_777");
    const ttVideoPublishCall = calls.find((c) => c.url.endsWith("/business/video/publish/"));
    const ttVideoPayload = JSON.parse(ttVideoPublishCall?.body || "{}") as {
      post_info?: Record<string, unknown>;
    };
    expect(ttVideoPayload.post_info?.["is_brand_organic"]).toBe(false);
    expect(ttVideoPayload.post_info?.["is_branded_content"]).toBe(false);

    // 4. Update live Facebook caption & return honest notice for IG/TikTok
    const editLiveRes = await handleApiRequest(
      new Request(`https://selliboo.com.ng/api/social-content/${draftJson.item.id}`, {
        method: "PUT",
        headers: { Authorization: "Bearer tok_crud", "content-type": "application/json" },
        body: JSON.stringify({
          caption: "Updated price drop — now 20% off!",
        }),
      }),
    );
    expect(editLiveRes?.status).toBe(200);
    const editLiveJson = (await editLiveRes!.json()) as {
      item: { caption: string };
      notices?: string[];
    };
    expect(editLiveJson.item.caption).toBe("Updated price drop — now 20% off!");
    expect(
      editLiveJson.notices?.some((n) => n.includes("Updated live Facebook Page post caption")),
    ).toBe(true);
    expect(calls.some((c) => c.method === "POST" && c.url.endsWith("/fb_vid_post_1"))).toBe(true);

    // 5. Sync live posts from all 3 platforms
    const syncRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/social-content?sync=1", {
        headers: { Authorization: "Bearer tok_crud" },
      }),
    );
    expect(syncRes?.status).toBe(200);
    const syncJson = (await syncRes!.json()) as {
      items: Array<{ id: string; source: string; caption: string }>;
    };
    expect(syncJson.items.some((i) => i.caption.includes("Synced Facebook Launch Post"))).toBe(
      true,
    );
    expect(syncJson.items.some((i) => i.caption.includes("Synced IG Reel"))).toBe(true);
    expect(syncJson.items.some((i) => i.caption.includes("Synced TikTok Business Video"))).toBe(
      true,
    );
    const ttVideoListCall = calls.find((c) => c.url.includes("/business/video/list/"));
    expect(ttVideoListCall?.url).not.toContain("cover_image_url");
    expect(ttVideoListCall?.url).toContain("thumbnail_url");

    // 6. Delete post + live Facebook post
    const delRes = await handleApiRequest(
      new Request(
        `https://selliboo.com.ng/api/social-content/${draftJson.item.id}?deleteRemote=1`,
        {
          method: "DELETE",
          headers: { Authorization: "Bearer tok_crud" },
        },
      ),
    );
    expect(delRes?.status).toBe(200);
    const delJson = (await delRes!.json()) as {
      deleted: boolean;
      notices?: string[];
    };
    expect(delJson.deleted).toBe(true);
    expect(delJson.notices?.some((n) => n.includes("Deleted live post from Facebook Page"))).toBe(
      true,
    );
    expect(calls.some((c) => c.method === "DELETE" && c.url.endsWith("/fb_vid_post_1"))).toBe(true);
  });

  it("returns actionable per-channel error messages on failed live publish (POST & PUT /api/social-content)", async () => {
    const runTag = crypto.randomUUID().slice(0, 8);
    const userId = `social_fail_msg_${runTag}`;

    globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/auth/v1/user")) {
        return new Response(JSON.stringify({ id: userId, email: "fail@selliboo.test" }), {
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
      throw new Error(`Unexpected fetch in failed publish test: ${url}`);
    }) as typeof globalThis.fetch;

    const failPostRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/social-content", {
        method: "POST",
        headers: { Authorization: "Bearer tok_fail_1", "content-type": "application/json" },
        body: JSON.stringify({
          action: "publish",
          caption: "Weekend drop",
          mediaType: "image",
          mediaUrl: "https://cdn.example.com/bag.jpg",
          targets: ["facebook", "instagram"],
        }),
      }),
    );
    expect(failPostRes?.status).toBe(400);
    const failPostJson = (await failPostRes!.json()) as {
      ok: boolean;
      error?: string;
      item?: { id: string; status: string };
    };
    expect(failPostJson.ok).toBe(false);
    expect(failPostJson.item?.status).toBe("failed");
    expect(failPostJson.error).toContain("Facebook:");
    expect(failPostJson.error).toContain("Instagram:");

    const failPutRes = await handleApiRequest(
      new Request(`https://selliboo.com.ng/api/social-content/${failPostJson.item!.id}`, {
        method: "PUT",
        headers: { Authorization: "Bearer tok_fail_1", "content-type": "application/json" },
        body: JSON.stringify({ publishNow: true }),
      }),
    );
    expect(failPutRes?.status).toBe(200);
    const failPutJson = (await failPutRes!.json()) as {
      item: { status: string };
      notices?: string[];
    };
    expect(failPutJson.item.status).toBe("failed");
    expect(failPutJson.notices?.some((n) => n.includes("Facebook:"))).toBe(true);
    expect(failPutJson.notices?.some((n) => n.includes("Instagram:"))).toBe(true);
  });

  it("saves multi-image drafts, blocks unsafe entries in mediaUrls, and publishes multi-photo carousels to Facebook, Instagram, and TikTok Business", async () => {
    const runTag = crypto.randomUUID().slice(0, 8);
    const userId = `social_multi_img_${runTag}`;

    await upsertTenantChannels(userId, (cur) => ({
      ...cur,
      facebook: {
        connected: true,
        connectionMode: "oauth",
        pageId: "fb_multi_101",
        pageName: "Adanna Fashion",
        accessToken: "fb_multi_tok",
        updatedAt: new Date().toISOString(),
      },
      instagram: {
        connected: true,
        connectionMode: "oauth",
        accountId: "ig_multi_202",
        handle: "adanna.lagos",
        accessToken: "ig_multi_tok",
        updatedAt: new Date().toISOString(),
      },
      tiktokBusiness: {
        connected: true,
        connectionMode: "oauth",
        accountType: "business",
        apiMode: "business_v1_3",
        openId: `tt_multi_${runTag}`,
        displayName: "Adanna TikTok",
        username: "adanna.tiktok",
        accessToken: "tt_multi_tok",
        tokenExpiresAt: new Date(Date.now() + 3600_000).toISOString(),
        scopes: ["biz.creator.info", "video.list", "video.publish"],
        updatedAt: new Date().toISOString(),
      },
      tiktok: {
        connected: true,
        connectionMode: "oauth",
        accountType: "business",
        apiMode: "business_v1_3",
        openId: `tt_multi_${runTag}`,
        displayName: "Adanna TikTok",
        username: "adanna.tiktok",
        accessToken: "tt_multi_tok",
        tokenExpiresAt: new Date(Date.now() + 3600_000).toISOString(),
        scopes: ["biz.creator.info", "video.list", "video.publish"],
        updatedAt: new Date().toISOString(),
      },
    }));

    const calls: Array<{ method: string; url: string; body?: Record<string, unknown> }> = [];
    let fbPhotoIdx = 0;
    let igChildIdx = 0;

    globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      let parsedBody: Record<string, unknown> | undefined;
      if (init?.body) {
        try {
          parsedBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        } catch {
          parsedBody = undefined;
        }
      }
      calls.push({ method, url, ...(parsedBody ? { body: parsedBody } : {}) });

      if (url.includes("/auth/v1/user")) {
        return new Response(JSON.stringify({ id: userId, email: "multi@selliboo.test" }), {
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
      if (url === "https://graph.facebook.com/v21.0/fb_multi_101/photos" && method === "POST") {
        fbPhotoIdx += 1;
        return new Response(JSON.stringify({ id: `fb_ph_${fbPhotoIdx}` }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url === "https://graph.facebook.com/v21.0/fb_multi_101/feed" && method === "POST") {
        return new Response(JSON.stringify({ id: "fb_multi_feed_1" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url === "https://graph.facebook.com/v21.0/ig_multi_202/media" && method === "POST") {
        if (parsedBody?.["media_type"] === "CAROUSEL") {
          return new Response(JSON.stringify({ id: "ig_carousel_parent_1" }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        igChildIdx += 1;
        return new Response(JSON.stringify({ id: `ig_child_${igChildIdx}` }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (
        url === "https://graph.facebook.com/v21.0/ig_multi_202/media_publish" &&
        method === "POST"
      ) {
        return new Response(JSON.stringify({ id: "ig_carousel_live_9" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (
        url === "https://business-api.tiktok.com/open_api/v1.3/business/photo/publish/" &&
        method === "POST"
      ) {
        return new Response(
          JSON.stringify({
            code: 0,
            message: "OK",
            data: { item_id: "tt_photo_carousel_55" },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }

      throw new Error(`Unexpected fetch in multi-image test: ${method} ${url}`);
    }) as typeof globalThis.fetch;

    // 1. Rejects SSRF inside mediaUrls array
    const badMultiRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/social-content", {
        method: "POST",
        headers: { Authorization: "Bearer tok_multi", "content-type": "application/json" },
        body: JSON.stringify({
          action: "save_draft",
          caption: "Mixed URLs",
          mediaType: "image",
          mediaUrls: ["https://cdn.example.com/1.jpg", "http://127.0.0.1:8080/secret.jpg"],
          targets: ["facebook"],
        }),
      }),
    );
    expect(badMultiRes?.status).toBe(400);

    // 2. Save multi-image draft using local uploaded media paths
    const localDraftRes = await handleApiRequest(
      new Request("http://localhost:3000/api/social-content", {
        method: "POST",
        headers: { Authorization: "Bearer tok_multi", "content-type": "application/json" },
        body: JSON.stringify({
          action: "save_draft",
          caption: "Weekend Adire collection (3 photos)",
          mediaType: "image",
          mediaUrl: "/api/catalog/media/scm_photo1",
          mediaUrls: [
            "/api/catalog/media/scm_photo1",
            "/api/catalog/media/scm_photo2",
            "/api/catalog/media/scm_photo3",
          ],
          targets: ["facebook", "instagram", "tiktok"],
        }),
      }),
    );
    expect(localDraftRes?.status).toBe(201);
    const localDraftJson = (await localDraftRes!.json()) as {
      item: { id: string; mediaUrl?: string; mediaUrls?: string[] };
    };
    expect(localDraftJson.item.mediaUrl).toBe("/api/catalog/media/scm_photo1");
    expect(localDraftJson.item.mediaUrls).toEqual([
      "/api/catalog/media/scm_photo1",
      "/api/catalog/media/scm_photo2",
      "/api/catalog/media/scm_photo3",
    ]);

    // 3. Publish multi-image post live across Facebook, Instagram, and TikTok Business
    const photos = [
      "https://cdn.example.com/adire-1.jpg",
      "https://cdn.example.com/adire-2.jpg",
      "https://cdn.example.com/adire-3.jpg",
    ];
    const multiPubRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/social-content", {
        method: "POST",
        headers: { Authorization: "Bearer tok_multi", "content-type": "application/json" },
        body: JSON.stringify({
          action: "publish",
          caption: "New 3-piece Adire set in stock!",
          mediaType: "image",
          mediaUrl: photos[0],
          mediaUrls: photos,
          targets: ["facebook", "instagram", "tiktok"],
        }),
      }),
    );
    expect(multiPubRes?.status).toBe(201);
    const multiPubJson = (await multiPubRes!.json()) as {
      item: {
        status: string;
        mediaUrls?: string[];
        channelResults: Record<string, { remotePostId?: string }>;
      };
    };
    expect(multiPubJson.item.status).toBe("published");
    expect(multiPubJson.item.mediaUrls).toEqual(photos);
    expect(multiPubJson.item.channelResults["facebook"]?.remotePostId).toBe("fb_multi_feed_1");
    expect(multiPubJson.item.channelResults["instagram"]?.remotePostId).toBe("ig_carousel_live_9");
    expect(multiPubJson.item.channelResults["tiktok"]?.remotePostId).toBe("tt_photo_carousel_55");

    // Verify Facebook uploaded 3 unpublished photos + attached_media on /feed
    const fbPhotosCalls = calls.filter((c) => c.url.endsWith("/fb_multi_101/photos"));
    expect(fbPhotosCalls).toHaveLength(3);
    expect(fbPhotosCalls.every((c) => c.body?.["published"] === false)).toBe(true);
    const fbFeedCall = calls.find((c) => c.url.endsWith("/fb_multi_101/feed"));
    expect(fbFeedCall?.body?.["attached_media"]).toEqual([
      { media_fbid: "fb_ph_1" },
      { media_fbid: "fb_ph_2" },
      { media_fbid: "fb_ph_3" },
    ]);

    // Verify Instagram created 3 carousel children + 1 CAROUSEL container + media_publish
    const igCarouselCall = calls.find(
      (c) => c.url.endsWith("/ig_multi_202/media") && c.body?.["media_type"] === "CAROUSEL",
    );
    expect(igCarouselCall?.body?.["children"]).toEqual(["ig_child_1", "ig_child_2", "ig_child_3"]);

    // Verify TikTok Business received all 3 photo_images + required brand flags
    const ttPhotoCall = calls.find((c) => c.url.endsWith("/business/photo/publish/"));
    expect(ttPhotoCall?.body?.["photo_images"]).toEqual(photos);
    expect(ttPhotoCall?.body?.["photo_cover_index"]).toBe(0);
    const ttPhotoPostInfo = ttPhotoCall?.body?.["post_info"] as Record<string, unknown> | undefined;
    expect(ttPhotoPostInfo?.["is_brand_organic"]).toBe(false);
    expect(ttPhotoPostInfo?.["is_branded_content"]).toBe(false);
  });
});

describe("Meta OAuth deauthorize & data deletion callbacks", () => {
  it("verifies signed_request and disconnects matching Meta OAuth channels on deauthorize and data deletion", async () => {
    const prevSecret = process.env["META_APP_SECRET"];
    process.env["META_APP_SECRET"] = "meta_secret_test_123";
    const tenantUid = "usr_meta_deauth_1";
    const metaUid = "fb_user_987654";

    try {
      await upsertTenantChannels(tenantUid, (cur) => ({
        ...cur,
        metaUserId: metaUid,
        facebook: {
          connected: true,
          connectionMode: "oauth",
          pageId: "pg_101",
          pageName: "Zuri Page",
          accessToken: "meta_page_tok_1",
          updatedAt: new Date().toISOString(),
        },
        instagram: {
          connected: true,
          connectionMode: "oauth",
          accountId: "ig_202",
          handle: "zuri.shop",
          accessToken: "meta_page_tok_1",
          updatedAt: new Date().toISOString(),
        },
      }));

      // GET check returns 200 for Meta dashboard verification
      const getCheck = await handleApiRequest(
        new Request("https://selliboo.com.ng/api/oauth/meta/deauthorize"),
      );
      expect(getCheck?.status).toBe(200);

      // Invalid signed_request is rejected with 400
      const badPost = await handleApiRequest(
        new Request("https://selliboo.com.ng/api/oauth/meta/deauthorize", {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ signed_request: "bad.signature" }).toString(),
        }),
      );
      expect(badPost?.status).toBe(400);

      // Valid HMAC-SHA256 signed_request disconnects OAuth Meta channels
      const payload = Buffer.from(
        JSON.stringify({
          algorithm: "HMAC-SHA256",
          issued_at: Math.floor(Date.now() / 1000),
          user_id: metaUid,
        }),
        "utf8",
      ).toString("base64url");
      const sig = crypto
        .createHmac("sha256", "meta_secret_test_123")
        .update(payload)
        .digest("base64url");
      const validSignedRequest = `${sig}.${payload}`;

      const deauthRes = await handleApiRequest(
        new Request("https://selliboo.com.ng/api/oauth/meta/deauthorize", {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ signed_request: validSignedRequest }).toString(),
        }),
      );
      expect(deauthRes?.status).toBe(200);
      expect(await deauthRes?.json()).toEqual({ ok: true });

      const { getTenantChannels } = await import("../server/storefront-store.server");
      const updated = await getTenantChannels(tenantUid);
      expect(updated?.facebook?.connected).toBe(false);
      expect(updated?.facebook?.accessToken).toBe("");
      expect(updated?.instagram?.connected).toBe(false);
      expect(updated?.instagram?.accessToken).toBe("");

      // Data deletion returns confirmation_code and privacy policy status URL
      const delRes = await handleApiRequest(
        new Request("https://selliboo.com.ng/api/oauth/meta/data-deletion", {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ signed_request: validSignedRequest }).toString(),
        }),
      );
      expect(delRes?.status).toBe(200);
      const delJson = (await delRes?.json()) as { url: string; confirmation_code: string };
      expect(delJson.confirmation_code).toMatch(/^sb_del_/);
      expect(delJson.url).toBe(
        `https://selliboo.com.ng/data-deletion?code=${encodeURIComponent(delJson.confirmation_code)}`,
      );
    } finally {
      if (prevSecret === undefined) delete process.env["META_APP_SECRET"];
      else process.env["META_APP_SECRET"] = prevSecret;
    }
  });

  it("pins Meta OAuth redirect_uri to canonical production callback across preview and www origins", async () => {
    process.env["META_APP_ID"] = "2673130536451402";
    process.env["META_APP_SECRET"] = "meta_secret_redirect_test";
    process.env["SESSION_SECRET"] = "meta_state_key_test";
    delete process.env["META_REDIRECT_URI"];

    expect(META_REDIRECT_URI).toBe("https://selliboo.com.ng/api/oauth/meta/callback");
    expect(resolveMetaRedirectUri("https://www.selliboo.com.ng")).toBe(META_REDIRECT_URI);
    expect(resolveMetaRedirectUri("https://selliboo-preview.vercel.app")).toBe(META_REDIRECT_URI);
    expect(resolveMetaRedirectUri("https://ais-dev-123.europe-west2.run.app")).toBe(
      META_REDIRECT_URI,
    );
    expect(resolveMetaRedirectUri("http://localhost:3000")).toBe(
      "http://localhost:3000/api/oauth/meta/callback",
    );

    const tokenCalls: string[] = [];
    globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/auth/v1/user")) {
        return new Response(
          JSON.stringify({ id: "usr_meta_redirect_1", email: "m@selliboo.test" }),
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
      if (url.startsWith("https://graph.facebook.com/v21.0/oauth/access_token")) {
        tokenCalls.push(url);
        return new Response(JSON.stringify({ access_token: "meta_user_tok_999" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.startsWith("https://graph.facebook.com/v21.0/me?fields=id")) {
        return new Response(JSON.stringify({ id: "meta_uid_999" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.startsWith("https://graph.facebook.com/v21.0/me/accounts")) {
        return new Response(
          JSON.stringify({
            data: [{ id: "pg_meta_999", name: "Zuri Store", access_token: "page_tok_999" }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.startsWith("https://graph.facebook.com/v21.0/me/businesses")) {
        return new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.startsWith("https://graph.facebook.com/v21.0/me/permissions")) {
        return new Response(
          JSON.stringify({
            data: [
              { permission: "pages_show_list", status: "granted" },
              { permission: "pages_read_engagement", status: "granted" },
              { permission: "pages_messaging", status: "granted" },
              { permission: "pages_manage_metadata", status: "granted" },
              { permission: "pages_manage_posts", status: "granted" },
              { permission: "pages_read_user_content", status: "granted" },
              { permission: "pages_manage_engagement", status: "granted" },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.startsWith("https://graph.facebook.com/v21.0/debug_token")) {
        return new Response(JSON.stringify({ data: { is_valid: true, scopes: [] } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.startsWith("https://graph.facebook.com/v21.0/pg_meta_999?fields=id,tasks")) {
        return new Response(
          JSON.stringify({
            id: "pg_meta_999",
            tasks: ["MANAGE", "CREATE_CONTENT", "MODERATE", "MESSAGING"],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      throw new Error(`Unexpected fetch in Meta redirect test: ${url}`);
    }) as typeof globalThis.fetch;

    const previewOrigin = "https://ais-dev-abc123.europe-west2.run.app";
    const startRes = await handleApiRequest(
      new Request(
        `https://selliboo.com.ng/api/oauth/meta/start?channel=all&origin=${encodeURIComponent(previewOrigin)}`,
        { headers: { Authorization: "Bearer tok_meta_1" } },
      ),
    );
    expect(startRes?.status).toBe(200);
    const startJson = (await startRes!.json()) as {
      configured: boolean;
      callbackUrl: string;
      url: string;
    };
    expect(startJson.configured).toBe(true);
    expect(startJson.callbackUrl).toBe(META_REDIRECT_URI);

    const dialogUrl = new URL(startJson.url);
    expect(dialogUrl.searchParams.get("client_id")).toBe("2673130536451402");
    expect(dialogUrl.searchParams.get("redirect_uri")).toBe(META_REDIRECT_URI);
    const requestedScopes = (dialogUrl.searchParams.get("scope") || "").split(",");
    expect(requestedScopes).toEqual([
      "pages_show_list",
      "pages_read_engagement",
      "pages_messaging",
      "pages_manage_metadata",
      "pages_manage_posts",
      "pages_read_user_content",
      "pages_manage_engagement",
      "instagram_basic",
      "instagram_manage_messages",
      "instagram_manage_comments",
      "instagram_content_publish",
      "whatsapp_business_management",
      "whatsapp_business_messaging",
      "business_management",
    ]);
    expect(requestedScopes).not.toContain("instagram_business_basic");
    expect(requestedScopes).not.toContain("Page Public Content Access");
    expect(resolveMetaOAuthScopes("facebook")).toBe(
      "pages_show_list,pages_read_engagement,pages_messaging,pages_manage_metadata,pages_manage_posts,pages_read_user_content,pages_manage_engagement",
    );
    expect(resolveMetaOAuthScopes("whatsapp")).toBe(
      "whatsapp_business_management,whatsapp_business_messaging,business_management",
    );
    expect(resolveMetaOAuthScopes("instagram")).toBe(
      "instagram_basic,instagram_manage_messages,instagram_manage_comments,instagram_content_publish,pages_show_list,pages_read_engagement,business_management",
    );

    process.env["META_SCOPES"] =
      "pages_show_list, pages_manage_posts, invalid scope!, instagram_content_publish";
    expect(() => resolveMetaOAuthScopes("all")).toThrow(/Unknown or unauthorized scope/i);
    process.env["META_SCOPES"] =
      "  pages_show_list , pages_manage_posts , pages_show_list , pages_read_user_content  ";
    expect(resolveMetaOAuthScopes("all")).toBe(
      "pages_show_list,pages_manage_posts,pages_read_user_content",
    );
    delete process.env["META_SCOPES"];

    const state = dialogUrl.searchParams.get("state") || "";
    expect(state.length).toBeGreaterThan(10);

    // Callback runs on canonical production callback and returns user cleanly to previewOrigin
    const cbRes = await handleApiRequest(
      new Request(`${META_REDIRECT_URI}?code=meta_code_123&state=${encodeURIComponent(state)}`),
    );
    expect(cbRes?.status).toBe(200);
    const html = await cbRes!.text();
    expect(html).toContain("OJA_META_OAUTH_SUCCESS");
    expect(html).toContain(previewOrigin);

    const exchangeUrl = new URL(tokenCalls[0]!);
    expect(exchangeUrl.searchParams.get("redirect_uri")).toBe(META_REDIRECT_URI);
  });

  it("discovers linked Instagram Business accounts on secondary Facebook Pages and supports Direct Instagram Login OAuth", async () => {
    process.env["META_APP_ID"] = "2673130536451402";
    process.env["META_APP_SECRET"] = "meta_secret_ig_test";
    process.env["INSTAGRAM_APP_ID"] = "ig_app_998877";
    process.env["INSTAGRAM_APP_SECRET"] = "ig_secret_998877";
    process.env["SESSION_SECRET"] = "meta_state_ig_test";

    expect(INSTAGRAM_REDIRECT_URI).toBe("https://selliboo.com.ng/api/oauth/instagram/callback");
    expect(resolveInstagramRedirectUri("https://www.selliboo.com.ng")).toBe(INSTAGRAM_REDIRECT_URI);
    expect(resolveInstagramRedirectUri("http://localhost:3000")).toBe(
      "http://localhost:3000/api/oauth/instagram/callback",
    );
    expect(resolveInstagramOAuthScopes()).toContain("instagram_business_basic");

    const metaUid = `usr_meta_multipage_${crypto.randomUUID().slice(0, 6)}`;
    const igLoginUid = `usr_ig_direct_${crypto.randomUUID().slice(0, 6)}`;

    globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const method = (init?.method ?? "GET").toUpperCase();

      if (url.includes("/auth/v1/user")) {
        const auth =
          init?.headers instanceof Headers
            ? init.headers.get("Authorization")
            : (init?.headers as Record<string, string> | undefined)?.["Authorization"];
        const uid = auth?.includes("tok_ig_direct") ? igLoginUid : metaUid;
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
      if (url.startsWith("https://graph.facebook.com/v21.0/oauth/access_token")) {
        return new Response(JSON.stringify({ access_token: "fb_tok_multi" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.startsWith("https://graph.facebook.com/v21.0/me?fields=id")) {
        return new Response(JSON.stringify({ id: "fb_uid_multi" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.startsWith("https://graph.facebook.com/v21.0/me/accounts")) {
        // First page has NO IG account; second page gets enriched via per-page lookup fallback
        return new Response(
          JSON.stringify({
            data: [
              { id: "pg_no_ig", name: "Empty Archive Page", access_token: "pg_tok_1" },
              { id: "pg_with_ig", name: "Adanna Fashion Flagship", access_token: "pg_tok_2" },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.startsWith("https://graph.facebook.com/v21.0/pg_no_ig?")) {
        return new Response(JSON.stringify({ id: "pg_no_ig" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.startsWith("https://graph.facebook.com/v21.0/pg_with_ig?")) {
        return new Response(
          JSON.stringify({
            id: "pg_with_ig",
            connected_instagram_account: { id: "17841400999888", username: "adanna.boutique" },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.startsWith("https://graph.facebook.com/v21.0/me/businesses")) {
        return new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url === "https://api.instagram.com/oauth/access_token" && method === "POST") {
        return new Response(
          JSON.stringify({ access_token: "ig_short_tok_1", user_id: "1784999111222" }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.startsWith("https://graph.instagram.com/access_token?grant_type=ig_exchange_token")) {
        return new Response(JSON.stringify({ access_token: "ig_long_tok_60d" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.startsWith("https://graph.instagram.com/v21.0/me?")) {
        return new Response(
          JSON.stringify({ user_id: "1784999111222", username: "direct.ig.shop" }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      throw new Error(`Unexpected fetch in IG test: ${method} ${url}`);
    }) as typeof globalThis.fetch;

    // 1. Meta OAuth picks secondary Page with connected_instagram_account fallback
    const metaStart = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/oauth/meta/start?channel=all", {
        headers: { Authorization: "Bearer tok_fb_multi" },
      }),
    );
    const metaStartJson = (await metaStart!.json()) as { url: string };
    const metaState = new URL(metaStartJson.url).searchParams.get("state") || "";
    const metaCb = await handleApiRequest(
      new Request(`${META_REDIRECT_URI}?code=fb_code_2&state=${encodeURIComponent(metaState)}`),
    );
    expect(metaCb?.status).toBe(200);
    const metaHtml = await metaCb!.text();
    expect(metaHtml).toContain("@adanna.boutique");

    const multiChannels = await getTenantChannels(metaUid);
    expect(multiChannels?.facebook?.pageId).toBe("pg_with_ig");
    expect(multiChannels?.instagram?.connected).toBe(true);
    expect(multiChannels?.instagram?.handle).toBe("adanna.boutique");
    expect(getInstagramGraphApiBase(multiChannels?.instagram)).toBe(
      "https://graph.facebook.com/v21.0",
    );

    // 2. Direct Instagram Login OAuth connects standalone IG Business/Creator account & routes to graph.instagram.com
    const igStart = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/oauth/instagram/start", {
        headers: { Authorization: "Bearer tok_ig_direct" },
      }),
    );
    expect(igStart?.status).toBe(200);
    const igStartJson = (await igStart!.json()) as {
      configured: boolean;
      callbackUrl: string;
      url: string;
    };
    expect(igStartJson.configured).toBe(true);
    expect(igStartJson.callbackUrl).toBe(INSTAGRAM_REDIRECT_URI);
    const igAuthUrl = new URL(igStartJson.url);
    expect(igAuthUrl.origin).toBe("https://www.instagram.com");
    const igState = igAuthUrl.searchParams.get("state") || "";

    const igCb = await handleApiRequest(
      new Request(
        `${INSTAGRAM_REDIRECT_URI}?code=${encodeURIComponent("ig_code_456#_")}&state=${encodeURIComponent(igState)}`,
      ),
    );
    expect(igCb?.status).toBe(200);
    const igHtml = await igCb!.text();
    expect(igHtml).toContain("OJA_META_OAUTH_SUCCESS");
    expect(igHtml).toContain("@direct.ig.shop");

    const igChannels = await getTenantChannels(igLoginUid);
    expect(igChannels?.instagram?.connected).toBe(true);
    expect(igChannels?.instagram?.authProvider).toBe("instagram_login");
    expect(igChannels?.instagram?.handle).toBe("direct.ig.shop");
    expect(igChannels?.instagram?.accessToken).toBe("ig_long_tok_60d");
    expect(getInstagramGraphApiBase(igChannels?.instagram)).toBe(
      "https://graph.instagram.com/v21.0",
    );

    // Health check uses graph.instagram.com/v21.0/me cleanly
    const healthRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/channels/health", {
        method: "POST",
        headers: { Authorization: "Bearer tok_ig_direct" },
      }),
    );
    expect(healthRes?.status).toBe(200);
    const healthJson = (await healthRes!.json()) as {
      channels: { instagram: { health: { status: string; detail: string } } };
    };
    expect(healthJson.channels.instagram.health.status).toBe("healthy");
    expect(healthJson.channels.instagram.health.status).toBe("healthy");
    expect(healthJson.channels.instagram.health.detail).toContain("@direct.ig.shop");
  });

  it("supports Meta Unified Login (config_id) and discovers SUAT assigned_instagram_accounts without a Facebook Page", async () => {
    process.env["META_APP_ID"] = "2673130536451402";
    process.env["META_APP_SECRET"] = "meta_secret_unified_test";
    process.env["META_INSTAGRAM_CONFIG_ID"] = "977269761933823";
    process.env["SESSION_SECRET"] = "meta_unified_state_secret";

    expect(resolveMetaLoginConfigId("instagram")).toBe("977269761933823");
    expect(resolveMetaLoginConfigId("all")).toBe("");

    const unifiedUid = `usr_ig_unified_${crypto.randomUUID().slice(0, 6)}`;

    globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/auth/v1/user")) {
        return new Response(
          JSON.stringify({ id: unifiedUid, email: `${unifiedUid}@selliboo.test` }),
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
      if (url.startsWith("https://graph.facebook.com/v21.0/oauth/access_token")) {
        if (url.includes("grant_type=fb_exchange_token")) {
          // SUAT does not need exchange
          return new Response(JSON.stringify({ error: { message: "Already long-lived" } }), {
            status: 400,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response(JSON.stringify({ access_token: "suat_tok_unified_123" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.startsWith("https://graph.facebook.com/v21.0/me?fields=id")) {
        return new Response(JSON.stringify({ id: "suat_sys_user_1" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.startsWith("https://graph.facebook.com/v21.0/me/accounts")) {
        // Unified Login SUAT without a Facebook Page attached
        return new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.startsWith("https://graph.facebook.com/v21.0/me/assigned_instagram_accounts")) {
        return new Response(
          JSON.stringify({
            data: [{ id: "17841455566677", username: "unified.boutique" }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.startsWith("https://graph.facebook.com/v21.0/me/businesses")) {
        return new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.startsWith("https://graph.facebook.com/v21.0/17841455566677?fields=id,username")) {
        return new Response(
          JSON.stringify({ id: "17841455566677", username: "unified.boutique" }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      throw new Error(`Unexpected fetch in Unified Login test: ${url}`);
    }) as typeof globalThis.fetch;

    const statusRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/channels", {
        headers: { Authorization: "Bearer tok_unified_1" },
      }),
    );
    expect(statusRes?.status).toBe(200);
    const statusJson = (await statusRes!.json()) as {
      channels: { metaUnifiedInstagramAvailable: boolean };
    };
    expect(statusJson.channels.metaUnifiedInstagramAvailable).toBe(true);

    const startRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/oauth/meta/start?channel=instagram", {
        headers: { Authorization: "Bearer tok_unified_1" },
      }),
    );
    expect(startRes?.status).toBe(200);
    const startJson = (await startRes!.json()) as {
      configured: boolean;
      mode?: string;
      url: string;
    };
    expect(startJson.configured).toBe(true);
    expect(startJson.mode).toBe("unified_login");

    const authUrl = new URL(startJson.url);
    expect(authUrl.origin).toBe("https://www.facebook.com");
    expect(authUrl.pathname).toBe("/dialog/oauth");
    expect(authUrl.searchParams.get("client_id")).toBe("2673130536451402");
    expect(authUrl.searchParams.get("config_id")).toBe("977269761933823");
    expect(authUrl.searchParams.get("override_default_response_type")).toBe("true");
    expect(authUrl.searchParams.get("redirect_uri")).toBe(META_REDIRECT_URI);
    expect(authUrl.searchParams.get("prompt")).toBeNull();
    expect(authUrl.searchParams.get("scope")).toBeNull();
    const state = authUrl.searchParams.get("state") || "";
    expect(state.length).toBeGreaterThan(10);

    const cbRes = await handleApiRequest(
      new Request(`${META_REDIRECT_URI}?code=unified_code_789&state=${encodeURIComponent(state)}`),
    );
    expect(cbRes?.status).toBe(200);
    const cbHtml = await cbRes!.text();
    expect(cbHtml).toContain("OJA_META_OAUTH_SUCCESS");
    expect(cbHtml).toContain("@unified.boutique");

    const ch = await getTenantChannels(unifiedUid);
    expect(ch?.instagram?.connected).toBe(true);
    expect(ch?.instagram?.authProvider).toBe("meta");
    expect(ch?.instagram?.accountId).toBe("17841455566677");
    expect(ch?.instagram?.handle).toBe("unified.boutique");
    expect(ch?.instagram?.accessToken).toBe("suat_tok_unified_123");
    expect(getInstagramGraphApiBase(ch?.instagram)).toBe("https://graph.facebook.com/v21.0");

    const healthRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/channels/health", {
        method: "POST",
        headers: { Authorization: "Bearer tok_unified_1" },
      }),
    );
    expect(healthRes?.status).toBe(200);
    const healthJson = (await healthRes!.json()) as {
      channels: { instagram: { health: { status: string; detail: string } } };
    };
    expect(healthJson.channels.instagram.health.status).toBe("healthy");
    expect(healthJson.channels.instagram.health.detail).toContain("@unified.boutique");

    // Guard against copying META_APP_ID into INSTAGRAM_APP_ID ("Invalid platform app"):
    // 1) With Unified Login configured, /api/oauth/instagram/start falls back to Unified Login
    process.env["INSTAGRAM_APP_ID"] = "2673130536451402";
    process.env["INSTAGRAM_APP_SECRET"] = "meta_secret_unified_test";
    const igFallbackRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/oauth/instagram/start", {
        headers: { Authorization: "Bearer tok_unified_1" },
      }),
    );
    expect(igFallbackRes?.status).toBe(200);
    const igFallbackJson = (await igFallbackRes!.json()) as {
      configured: boolean;
      mode?: string;
      url?: string;
    };
    expect(igFallbackJson.configured).toBe(true);
    expect(igFallbackJson.mode).toBe("unified_login");
    expect(igFallbackJson.url).toContain("https://www.facebook.com/dialog/oauth");

    // 2) Without Unified Login, it blocks sending META_APP_ID to instagram.com/oauth/authorize
    delete process.env["META_INSTAGRAM_CONFIG_ID"];
    const igMismatchRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/oauth/instagram/start", {
        headers: { Authorization: "Bearer tok_unified_1" },
      }),
    );
    expect(igMismatchRes?.status).toBe(200);
    const igMismatchJson = (await igMismatchRes!.json()) as {
      configured: boolean;
      error?: string;
    };
    expect(igMismatchJson.configured).toBe(false);
    expect(igMismatchJson.error).toContain("Invalid platform app");
  });

  it("verifies Meta webhooks with META_VERIFY_TOKEN & META_APP_SECRET, ingests IG/FB DMs & comments, and replies via /{igId}/messages", async () => {
    process.env["META_APP_ID"] = "2673130536451402";
    process.env["META_APP_SECRET"] = "meta_webhook_hmac_secret";
    process.env["META_VERIFY_TOKEN"] = "selliboo_meta_verify_123";
    delete process.env["WHATSAPP_APP_SECRET"];

    const uid = `usr_meta_wh_${crypto.randomUUID().slice(0, 6)}`;
    const igId = `178414${Date.now().toString().slice(-8)}`;
    const fbPageId = `102030${Date.now().toString().slice(-6)}`;

    await upsertTenantChannels(uid, (cur) => ({
      ...cur,
      instagram: {
        connected: true,
        connectionMode: "oauth",
        authProvider: "meta",
        accountId: igId,
        handle: "selliboo.style",
        accessToken: "suat_wh_token",
        updatedAt: new Date().toISOString(),
      },
      facebook: {
        connected: true,
        connectionMode: "oauth",
        pageId: fbPageId,
        pageName: "Selliboo Style Page",
        accessToken: "fb_page_tok_123",
        updatedAt: new Date().toISOString(),
      },
    }));

    // 1) GET webhook challenge verification
    const verifyRes = await handleApiRequest(
      new Request(
        "https://selliboo.com.ng/api/webhooks/meta?hub.mode=subscribe&hub.verify_token=selliboo_meta_verify_123&hub.challenge=chal_ok_99",
      ),
    );
    expect(verifyRes?.status).toBe(200);
    expect(await verifyRes!.text()).toBe("chal_ok_99");

    const badVerifyRes = await handleApiRequest(
      new Request(
        "https://selliboo.com.ng/api/webhooks/meta?hub.mode=subscribe&hub.verify_token=wrong_tok&hub.challenge=chal_ok_99",
      ),
    );
    expect(badVerifyRes?.status).toBe(403);

    const postedUrls: string[] = [];
    globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      postedUrls.push(url);
      if (url.includes("/auth/v1/user")) {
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
      if (url.includes("/subscribed_apps")) {
        return new Response(JSON.stringify({ success: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes(`/${igId}?fields=id,username`)) {
        return new Response(JSON.stringify({ id: igId, username: "selliboo.style" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes(`/${fbPageId}?fields=name`)) {
        return new Response(JSON.stringify({ id: fbPageId, name: "Selliboo Style Page" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.endsWith("/messages")) {
        return new Response(JSON.stringify({ message_id: "mid.out.1" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof globalThis.fetch;

    const igPayload = JSON.stringify({
      object: "instagram",
      entry: [
        {
          id: igId,
          time: Math.floor(Date.now() / 1000),
          messaging: [
            {
              sender: { id: "igsid_buyer_1", username: "ada_shopper" },
              recipient: { id: igId },
              message: { text: "Hello, how much is the silk dress?" },
            },
          ],
          changes: [
            {
              field: "comments",
              value: {
                id: "ig_comment_501",
                text: "Price please? How much for size 10?",
                from: { id: "ig_user_77", username: "chidi_style" },
                media: { id: "ig_media_9", caption: "Silk Midi Dress" },
              },
            },
          ],
        },
      ],
    });

    // 2) Rejects invalid HMAC signature
    const badSigRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/webhooks/meta", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-hub-signature-256": "sha256=deadbeef",
        },
        body: igPayload,
      }),
    );
    expect(badSigRes?.status).toBe(401);

    // 3) Accepts valid META_APP_SECRET HMAC signature and ingests both IG DM + buying-intent comment
    const validSig = `sha256=${crypto.createHmac("sha256", "meta_webhook_hmac_secret").update(igPayload).digest("hex")}`;
    const igWhRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/webhooks/meta", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-hub-signature-256": validSig,
        },
        body: igPayload,
      }),
    );
    expect(igWhRes?.status).toBe(200);
    const igWhJson = (await igWhRes!.json()) as { ok: boolean; ingested: number };
    expect(igWhJson.ok).toBe(true);
    expect(igWhJson.ingested).toBe(2);

    // 4) Outbound Inbox DM reply to IG Unified Login sends to /{igId}/messages
    const sendRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/channels/reply", {
        method: "POST",
        headers: {
          Authorization: "Bearer tok_meta_wh",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          channel: "Instagram",
          customerName: "@ada_shopper",
          message: "Hi Ada! It is 25,000 NGN and ready for delivery today.",
        }),
      }),
    );
    expect(sendRes?.status).toBe(200);
    const sendJson = (await sendRes!.json()) as { delivered: boolean };
    expect(sendJson.delivered).toBe(true);
    expect(postedUrls.some((u) => u === `https://graph.facebook.com/v21.0/${igId}/messages`)).toBe(
      true,
    );

    // 5) Channel health check auto-subscribes webhooks and confirms live webhook readiness
    const healthRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/channels/health", {
        method: "POST",
        headers: { Authorization: "Bearer tok_meta_wh" },
      }),
    );
    expect(healthRes?.status).toBe(200);
    const healthJson = (await healthRes!.json()) as {
      channels: {
        instagram: { health: { status: string; detail: string } };
        facebook: { health: { status: string; detail: string } };
      };
    };
    expect(healthJson.channels.instagram.health.detail).toContain("Live webhooks active");
    expect(healthJson.channels.facebook.health.detail).toContain("Page webhooks active");
    expect(postedUrls.some((u) => u.includes(`/${fbPageId}/subscribed_apps`))).toBe(true);
    expect(postedUrls.some((u) => u.includes(`/${igId}/subscribed_apps`))).toBe(true);
  });

  it("falls back to minimal fields and /published_posts when syncing recent Facebook Page posts", async () => {
    const runTag = crypto.randomUUID().slice(0, 8);
    const userId = `fb_sync_fallback_${runTag}`;
    const fbPageId = `fb_pg_${runTag}`;

    await upsertTenantChannels(userId, (cur) => ({
      ...cur,
      facebook: {
        connected: true,
        connectionMode: "oauth",
        pageId: fbPageId,
        pageName: "Adaeze Luxury",
        accessToken: "fb_tok_fallback",
        updatedAt: new Date().toISOString(),
      },
    }));

    globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/auth/v1/user")) {
        return new Response(JSON.stringify({ id: userId, email: "fb@selliboo.test" }), {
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
      if (url.includes(`/${fbPageId}/posts`) && url.includes("full_picture")) {
        return new Response(
          JSON.stringify({ error: { message: "(#100) Tried accessing nonexisting field" } }),
          { status: 400, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes(`/${fbPageId}/posts`)) {
        return new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes(`/${fbPageId}/published_posts`)) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: `${fbPageId}_recent_77`,
                message: "Just restocked Ankara Tote Bags — comment Price!",
                created_time: "2026-12-03T08:30:00Z",
                permalink_url: `https://facebook.com/${fbPageId}/posts/77`,
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      throw new Error(`Unexpected fetch in FB fallback test: ${url}`);
    }) as typeof globalThis.fetch;

    const res = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/social-content?sync=1", {
        headers: { Authorization: "Bearer tok_fb_fallback" },
      }),
    );
    expect(res?.status).toBe(200);
    const json = (await res!.json()) as {
      items: Array<{ id: string; caption: string; targets: string[] }>;
    };
    expect(
      json.items.some(
        (i) =>
          i.targets.includes("facebook") && i.caption.includes("Just restocked Ankara Tote Bags"),
      ),
    ).toBe(true);
  });

  it("syncs Facebook Page and Instagram media trigger comments on /api/social-leads?sync=1", async () => {
    const runTag = crypto.randomUUID().slice(0, 8);
    const userId = `meta_leads_sync_${runTag}`;
    const fbPageId = `fb_lead_pg_${runTag}`;
    const igAccId = `ig_lead_acc_${runTag}`;

    await upsertTenantChannels(userId, (cur) => ({
      ...cur,
      facebook: {
        connected: true,
        connectionMode: "oauth",
        pageId: fbPageId,
        pageName: "Selliboo Shop",
        accessToken: "fb_leads_tok",
        updatedAt: new Date().toISOString(),
      },
      instagram: {
        connected: true,
        connectionMode: "oauth",
        accountId: igAccId,
        handle: "selliboo_ig",
        accessToken: "ig_leads_tok",
        updatedAt: new Date().toISOString(),
      },
    }));

    globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/auth/v1/user")) {
        return new Response(JSON.stringify({ id: userId, email: "leads@selliboo.test" }), {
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
      if (url.includes(`/${fbPageId}/posts`)) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: `${fbPageId}_p1`,
                message: "Weekend Handbag Drop",
                created_time: "2026-12-03T09:00:00Z",
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes(`/${fbPageId}_p1/comments`)) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "fb_c_lead_1",
                message: "How much is this bag?",
                from: { id: "fb_buyer_1", name: "Ngozi" },
              },
              {
                id: "fb_c_own_test_2",
                message: "Price please",
                from: { id: fbPageId, name: "Selliboo Shop" },
              },
              {
                id: "fb_c_own_reply_3",
                message: "Sent you a DM!",
                from: { id: fbPageId, name: "Selliboo Shop" },
                parent: { id: "fb_c_lead_1" },
              },
              {
                id: "fb_c_noise_4",
                message: "Nice one!",
                from: { id: "fb_fan_4", name: "Tunde" },
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes(`/${igAccId}/media`)) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "ig_m_1",
                caption: "Silk Gown Promo",
                timestamp: "2026-12-03T09:10:00Z",
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/ig_m_1/comments")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "ig_c_lead_1",
                text: "I want it, send details",
                username: "amaka_chic",
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      throw new Error(`Unexpected fetch in Meta social-leads sync test: ${url}`);
    }) as typeof globalThis.fetch;

    const syncRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/social-leads?sync=1", {
        headers: { Authorization: "Bearer tok_meta_leads" },
      }),
    );
    expect(syncRes?.status).toBe(200);
    const syncJson = (await syncRes!.json()) as {
      leads: Array<{ commentId: string; platform: string }>;
      suppressedNoiseCount: number;
      metaSyncStatus?: { synced: boolean; importedCount: number; postsScanned: number };
    };
    expect(syncJson.metaSyncStatus?.synced).toBe(true);
    expect(syncJson.metaSyncStatus?.postsScanned).toBe(2);
    expect(syncJson.metaSyncStatus?.importedCount).toBe(3);
    expect(syncJson.leads.map((l) => l.commentId)).toEqual(
      expect.arrayContaining(["fb_c_lead_1", "fb_c_own_test_2", "ig_c_lead_1"]),
    );
    expect(syncJson.leads.map((l) => l.commentId)).not.toContain("fb_c_own_reply_3");
    expect(syncJson.suppressedNoiseCount).toBe(1);
  });
});
