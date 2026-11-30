import crypto from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { handleApiRequest } from "../server/api.server";
import {
  assertRegisteredTikTokRedirectUri,
  checkTikTokChannelHealth,
  exchangeTikTokOAuthCode,
  fetchTikTokUserProfile,
  formatTikTokOAuthError,
  getTikTokRuntimeConfig,
  refreshTikTokChannelToken,
  resolveTikTokAuthorizeUrl,
  TIKTOK_ACCOUNT_HOLDER_AUTH_URL,
  TIKTOK_REDIRECT_URI,
  verifyTikTokWebhookSignature,
} from "../server/tiktok.server";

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
});
