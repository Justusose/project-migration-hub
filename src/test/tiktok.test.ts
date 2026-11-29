import crypto from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import {
  formatTikTokOAuthError,
  getTikTokRuntimeConfig,
  resolveTikTokAuthorizeUrl,
  verifyTikTokWebhookSignature,
} from "../server/tiktok.server";

const ENV_KEYS = [
  "TIKTOK_CLIENT_KEY",
  "TIKTOK_CLIENT_SECRET",
  "TIKTOK_SCOPES",
  "TIKTOK_BUSINESS_APP_ID",
  "TIKTOK_BUSINESS_APP_SECRET",
  "TIKTOK_BUSINESS_SCOPES",
  "TIKTOK_BUSINESS_AUTH_URL",
] as const;

const originalEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
for (const k of ENV_KEYS) {
  originalEnv[k] = process.env[k];
}

afterEach(() => {
  for (const k of ENV_KEYS) {
    const val = originalEnv[k];
    if (val === undefined) delete process.env[k];
    else process.env[k] = val;
  }
});

describe("TikTok dual-mode OAuth & webhook helpers", () => {
  it("strips Business-only scopes from standard Login Kit config so normal users never fail", () => {
    process.env["TIKTOK_CLIENT_KEY"] = "ck_live_123";
    process.env["TIKTOK_CLIENT_SECRET"] = "cs_live_123";
    process.env["TIKTOK_SCOPES"] =
      "user.info.basic,biz.creator.info,comment.list,message.list.send,user.info.profile";

    const cfg = getTikTokRuntimeConfig();
    expect(cfg.standardScopes).toBe("user.info.basic,user.info.profile");

    const auth = resolveTikTokAuthorizeUrl({
      accountType: "standard",
      redirectUri: "https://selliboo.com.ng/api/oauth/tiktok/callback",
      state: "signed_state_1",
    });
    expect(auth.configured).toBe(true);
    expect(auth.url).toContain("https://www.tiktok.com/v2/auth/authorize/");
    expect(auth.url).toContain("client_key=ck_live_123");
    expect(auth.url).toContain("scope=user.info.basic%2Cuser.info.profile");
    expect(auth.url).not.toContain("biz.creator.info");
  });

  it("uses TikTok Business Portal auth URL when Business API App ID/Secret are configured", () => {
    process.env["TIKTOK_BUSINESS_APP_ID"] = "biz_app_999";
    process.env["TIKTOK_BUSINESS_APP_SECRET"] = "biz_sec_999";
    delete process.env["TIKTOK_BUSINESS_SCOPES"];
    delete process.env["TIKTOK_BUSINESS_AUTH_URL"];

    const auth = resolveTikTokAuthorizeUrl({
      accountType: "business",
      redirectUri: "https://selliboo.com.ng/api/oauth/tiktok/callback",
      state: "signed_biz_state",
    });

    expect(auth.configured).toBe(true);
    expect(auth.apiMode).toBe("business_v1_3");
    expect(auth.url).toContain("https://business-api.tiktok.com/portal/auth");
    expect(auth.url).toContain("app_id=biz_app_999");
  });

  it("uses TikTok Business scopes on /v2/auth/authorize when TIKTOK_BUSINESS_SCOPES is set", () => {
    process.env["TIKTOK_BUSINESS_APP_ID"] = "biz_app_999";
    process.env["TIKTOK_BUSINESS_APP_SECRET"] = "biz_sec_999";
    process.env["TIKTOK_BUSINESS_SCOPES"] =
      "biz.creator.info,comment.list,comment.list.manage,message.list.send";

    const auth = resolveTikTokAuthorizeUrl({
      accountType: "business",
      redirectUri: "https://selliboo.com.ng/api/oauth/tiktok/callback",
      state: "signed_biz_state",
    });

    expect(auth.configured).toBe(true);
    expect(auth.url).toContain("https://www.tiktok.com/v2/auth/authorize/");
    expect(auth.url).toContain("comment.list.manage");
    expect(auth.url).toContain("message.list.send");
  });

  it("explains clearly if standard login is requested when only Business API keys exist", () => {
    delete process.env["TIKTOK_CLIENT_KEY"];
    delete process.env["TIKTOK_CLIENT_SECRET"];
    process.env["TIKTOK_BUSINESS_APP_ID"] = "biz_only_1";
    process.env["TIKTOK_BUSINESS_APP_SECRET"] = "biz_only_sec";

    const standard = resolveTikTokAuthorizeUrl({
      accountType: "standard",
      redirectUri: "https://selliboo.com.ng/api/oauth/tiktok/callback",
      state: "s1",
    });

    expect(standard.configured).toBe(false);
    expect(standard.error).toContain("TIKTOK_CLIENT_KEY");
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
});
