import crypto from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { handleApiRequest } from "../server/api.server";
import {
  addTikTokUrlProperty,
  DEFAULT_TIKTOK_BUSINESS_SCOPES,
  getTikTokMessagingWebhook,
  getTikTokRuntimeConfig,
  isTikTokMessagingEnabled,
  listTikTokUrlProperties,
  normalizeTikTokPropertyDomain,
  registerTikTokMessagingWebhook,
  sendTikTokBusinessDirectMessage,
  TIKTOK_MESSAGING_SCOPES,
  tiktokWebhookCallbackUrl,
  verifyTikTokUrlProperty,
} from "../server/tiktok.server";
import { getPendingItemsForUser, upsertTenantChannels } from "../server/storefront-store.server";

const ENV_KEYS = [
  "APP_URL",
  "TIKTOK_BUSINESS_APP_ID",
  "TIKTOK_BUSINESS_APP_SECRET",
  "TIKTOK_BUSINESS_SCOPES",
  "TIKTOK_MESSAGING_ENABLED",
  "TIKTOK_SCOPES",
] as const;

const originalEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
for (const key of ENV_KEYS) originalEnv[key] = process.env[key];
const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
  for (const key of ENV_KEYS) {
    const val = originalEnv[key];
    if (val === undefined) delete process.env[key];
    else process.env[key] = val;
  }
});

describe("TikTok Business Messaging integration", () => {
  it("keeps messaging scopes opt-in and unions them when TIKTOK_MESSAGING_ENABLED is truthy", () => {
    delete process.env["TIKTOK_MESSAGING_ENABLED"];
    delete process.env["TIKTOK_BUSINESS_SCOPES"];
    delete process.env["TIKTOK_SCOPES"];

    expect(isTikTokMessagingEnabled()).toBe(false);
    const defaultCfg = getTikTokRuntimeConfig();
    expect(defaultCfg.businessScopes).toBe(DEFAULT_TIKTOK_BUSINESS_SCOPES);
    expect(defaultCfg.businessScopes).not.toContain("message.list.read");
    expect(defaultCfg.businessScopes).not.toContain("message.list.send");
    expect(defaultCfg.businessScopes).not.toContain("message.list.manage");

    for (const flag of ["1", "true", "YES", " on "]) {
      process.env["TIKTOK_MESSAGING_ENABLED"] = flag;
      expect(isTikTokMessagingEnabled()).toBe(true);
      const enabledCfg = getTikTokRuntimeConfig();
      const scopes = enabledCfg.businessScopes.split(",");
      for (const reqScope of TIKTOK_MESSAGING_SCOPES.split(",")) {
        expect(scopes).toContain(reqScope);
      }
      expect(scopes).toContain("user.info.basic");
      expect(scopes).toContain("comment.list.manage");
    }

    process.env["TIKTOK_MESSAGING_ENABLED"] = "true";
    process.env["TIKTOK_BUSINESS_SCOPES"] = "user.info.basic, video.list, ";
    const explicitWithoutDm = getTikTokRuntimeConfig();
    expect(explicitWithoutDm.businessScopes).toBe("user.info.basic,video.list");
    expect(explicitWithoutDm.businessScopes).not.toContain("message.list");

    process.env["TIKTOK_BUSINESS_SCOPES"] = "user.info.basic,message.list.read,message.list.send";
    const explicitCfg = getTikTokRuntimeConfig();
    expect(explicitCfg.businessScopes).toBe("user.info.basic,message.list.read,message.list.send");
    expect(explicitCfg.businessScopes).not.toContain("message.list.manage");
  });

  it("sends replies using recipient_type CONVERSATION and the conversation id", async () => {
    let capturedBody: Record<string, unknown> | null = null;
    globalThis.fetch = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      return new Response(
        JSON.stringify({ code: 0, message: "OK", data: { message_id: "tt_reply_1" } }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as typeof globalThis.fetch;

    const res = await sendTikTokBusinessDirectMessage({
      channel: {
        connected: true,
        connectionMode: "oauth",
        accountType: "business",
        authMode: "account_holder",
        apiMode: "business_v1_3",
        openId: "biz_open_77",
        displayName: "Shop NG",
        accessToken: "tok_77",
        updatedAt: new Date().toISOString(),
      },
      recipientId: "conv_buyer_88",
      text: "Hello! Yes it is in stock.",
    });

    expect(res.delivered).toBe(true);
    expect(capturedBody).toEqual({
      business_id: "biz_open_77",
      recipient_type: "CONVERSATION",
      recipient: "conv_buyer_88",
      message_type: "TEXT",
      text: { body: "Hello! Yes it is in stock." },
    });
  });

  it("registers the DIRECT_MESSAGE webhook with the exact request body", async () => {
    process.env["APP_URL"] = "https://www.selliboo.com.ng/";
    process.env["TIKTOK_BUSINESS_APP_ID"] = "tt_app_id_123";
    process.env["TIKTOK_BUSINESS_APP_SECRET"] = "tt_app_secret_xyz";

    expect(tiktokWebhookCallbackUrl()).toBe("https://www.selliboo.com.ng/api/webhooks/tiktok");

    let capturedUrl = "";
    let capturedBody: Record<string, unknown> | null = null;
    let capturedMethod = "";
    globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      capturedUrl = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      capturedMethod = (init?.method ?? "GET").toUpperCase();
      capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      return new Response(JSON.stringify({ code: 0, message: "OK", data: {} }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof globalThis.fetch;

    const result = await registerTikTokMessagingWebhook();
    expect(result.ok).toBe(true);
    expect(result.callbackUrl).toBe("https://www.selliboo.com.ng/api/webhooks/tiktok");
    expect(capturedUrl).toBe("https://business-api.tiktok.com/open_api/v1.3/business/webhook/update/");
    expect(capturedMethod).toBe("POST");
    expect(capturedBody).toEqual({
      app_id: "tt_app_id_123",
      secret: "tt_app_secret_xyz",
      event_type: "DIRECT_MESSAGE",
      callback_url: "https://www.selliboo.com.ng/api/webhooks/tiktok",
    });
    expect(JSON.stringify(result)).not.toContain("tt_app_secret_xyz");
  });

  it("reads back webhook registration status and returns errors without throwing or leaking secrets", async () => {
    process.env["TIKTOK_BUSINESS_APP_ID"] = "tt_app_id_123";
    process.env["TIKTOK_BUSINESS_APP_SECRET"] = "super_secret_value";

    globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const parsed = new URL(url);
      expect(parsed.origin + parsed.pathname).toBe(
        "https://business-api.tiktok.com/open_api/v1.3/business/webhook/list/",
      );
      expect(parsed.searchParams.get("app_id")).toBe("tt_app_id_123");
      expect(parsed.searchParams.get("secret")).toBe("super_secret_value");
      expect(parsed.searchParams.get("event_type")).toBe("DIRECT_MESSAGE");
      return new Response(
        JSON.stringify({
          code: 0,
          data: { callback_url: "https://www.selliboo.com.ng/api/webhooks/tiktok" },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as typeof globalThis.fetch;

    const status = await getTikTokMessagingWebhook();
    expect(status.ok).toBe(true);
    expect(status.registered).toBe(true);
    expect(status.callbackUrl).toBe("https://www.selliboo.com.ng/api/webhooks/tiktok");
    expect(JSON.stringify(status)).not.toContain("super_secret_value");

    globalThis.fetch = vi.fn(async () =>
      new Response(
        JSON.stringify({ code: 40001, message: "Bad request with super_secret_value" }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    ) as typeof globalThis.fetch;

    const errRes = await registerTikTokMessagingWebhook();
    expect(errRes.ok).toBe(false);
    expect(errRes.message).not.toContain("super_secret_value");
    expect(errRes.message).toContain("[REDACTED]");

    globalThis.fetch = vi.fn(async () => {
      throw new Error("Network down for super_secret_value");
    }) as typeof globalThis.fetch;

    const netRes = await getTikTokMessagingWebhook();
    expect(netRes.ok).toBe(false);
    expect(netRes.registered).toBe(false);
    expect(netRes.message).not.toContain("super_secret_value");
  });

  it("ingests signed im_receive_msg DMs with text.body and skips im_send_msg echoes", async () => {
    process.env["TIKTOK_BUSINESS_APP_SECRET"] = "dm_wh_secret_123";
    const runTag = crypto.randomUUID().slice(0, 8);
    const userId = `tt_dm_user_${runTag}`;
    const bizOpenId = `biz_dm_open_${runTag}`;

    await upsertTenantChannels(userId, (cur) => ({
      ...cur,
      tiktokBusiness: {
        connected: true,
        connectionMode: "oauth",
        accountType: "business",
        authMode: "account_holder",
        apiMode: "business_v1_3",
        openId: bizOpenId,
        displayName: "Adanna Shop",
        accessToken: "biz_dm_tok",
        tokenExpiresAt: new Date(Date.now() + 3600_000).toISOString(),
        updatedAt: new Date().toISOString(),
      },
      tiktok: {
        connected: true,
        connectionMode: "oauth",
        accountType: "business",
        authMode: "account_holder",
        apiMode: "business_v1_3",
        openId: bizOpenId,
        displayName: "Adanna Shop",
        accessToken: "biz_dm_tok",
        tokenExpiresAt: new Date(Date.now() + 3600_000).toISOString(),
        updatedAt: new Date().toISOString(),
      },
    }));

    globalThis.fetch = vi.fn(async () =>
      new Response(JSON.stringify([]), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    ) as typeof globalThis.fetch;

    const sign = (rawBody: string) => {
      const ts = Math.floor(Date.now() / 1000).toString();
      const sig = crypto
        .createHmac("sha256", "dm_wh_secret_123")
        .update(`${ts}.${rawBody}`)
        .digest("hex");
      return `t=${ts},s=${sig}`;
    };

    const inboundPayload = JSON.stringify({
      event: "im_receive_msg",
      user_openid: bizOpenId,
      content: JSON.stringify({
        conversation_id: `conv_${runTag}`,
        message_id: `msg_in_${runTag}`,
        message_type: "TEXT",
        text: { body: "Good afternoon, how much is delivery to Ikeja?" },
        from_user: {
          role: "USER",
          id: `buyer_${runTag}`,
          display_name: "Ngozi Eze",
          profile_image: "https://cdn.tiktok.com/ngozi.jpg",
        },
      }),
    });

    const inboundRes = await handleApiRequest(
      new Request("https://www.selliboo.com.ng/api/webhooks/tiktok", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "tiktok-signature": sign(inboundPayload),
        },
        body: inboundPayload,
      }),
    );
    expect(inboundRes?.status).toBe(200);
    const inboundJson = (await inboundRes!.json()) as { ok: boolean; ingested: number };
    expect(inboundJson.ok).toBe(true);
    expect(inboundJson.ingested).toBe(1);

    const echoPayload = JSON.stringify({
      event: "im_send_msg",
      user_openid: bizOpenId,
      content: JSON.stringify({
        conversation_id: `conv_${runTag}`,
        message_id: `msg_out_${runTag}`,
        message_type: "TEXT",
        text: { body: "Delivery to Ikeja is 3,500 NGN." },
        from_user: {
          role: "BUSINESS_ACCOUNT",
          id: bizOpenId,
          display_name: "Adanna Shop",
        },
      }),
    });

    const echoRes = await handleApiRequest(
      new Request("https://www.selliboo.com.ng/api/webhooks/tiktok", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "tiktok-signature": sign(echoPayload),
        },
        body: echoPayload,
      }),
    );
    expect(echoRes?.status).toBe(200);
    const echoJson = (await echoRes!.json()) as { ok: boolean; ingested: number };
    expect(echoJson.ok).toBe(true);
    expect(echoJson.ingested).toBe(0);

    const { inquiries } = await getPendingItemsForUser(userId);
    const dmInquiries = inquiries.filter((i) => i.channel === "TikTok");
    expect(dmInquiries).toHaveLength(1);
    expect(dmInquiries[0]?.body).toBe("Good afternoon, how much is delivery to Ikeja?");
    expect(dmInquiries[0]?.customerName).toBe("Ngozi Eze");
    expect(dmInquiries[0]?.externalCustomerId).toBe(`conv_${runTag}`);
  });

  it("normalizes, adds, lists, and verifies TikTok Business URL properties without leaking secrets", async () => {
    process.env["TIKTOK_BUSINESS_APP_ID"] = "tt_prop_app";
    process.env["TIKTOK_BUSINESS_APP_SECRET"] = "prop_secret_999";

    expect(normalizeTikTokPropertyDomain("https://www.selliboo.com.ng/api/catalog/media")).toBe(
      "selliboo.com.ng",
    );
    expect(normalizeTikTokPropertyDomain("www.Example.com/test")).toBe("example.com");

    globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("/business/property/add/")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        expect(body).toEqual({
          app_id: "tt_prop_app",
          secret: "prop_secret_999",
          url_property_meta: { property_type: 1, url: "selliboo.com.ng" },
        });
        return new Response(
          JSON.stringify({
            code: 0,
            data: {
              property_status: 0,
              signature: "tiktok-developers-site-verification=abc123",
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.startsWith("https://business-api.tiktok.com/open_api/v1.3/business/property/list/")) {
        return new Response(
          JSON.stringify({
            code: 0,
            data: {
              url_property_info_list: [
                {
                  property_type: 1,
                  url: "selliboo.com.ng",
                  property_status: 0,
                  signature: "tiktok-developers-site-verification=abc123",
                },
              ],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.endsWith("/business/property/verify/")) {
        return new Response(
          JSON.stringify({
            code: 0,
            data: { property_status: 1 },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof globalThis.fetch;

    const added = await addTikTokUrlProperty("https://www.selliboo.com.ng");
    expect(added.ok).toBe(true);
    expect(added.domain).toBe("selliboo.com.ng");
    expect(added.statusLabel).toBe("Pending");
    expect(added.signature).toBe("tiktok-developers-site-verification=abc123");
    expect(JSON.stringify(added)).not.toContain("prop_secret_999");

    const listed = await listTikTokUrlProperties();
    expect(listed.ok).toBe(true);
    expect(listed.properties).toHaveLength(1);
    expect(listed.properties[0]?.url).toBe("selliboo.com.ng");
    expect(JSON.stringify(listed)).not.toContain("prop_secret_999");

    const verified = await verifyTikTokUrlProperty("selliboo.com.ng");
    expect(verified.ok).toBe(true);
    expect(verified.status).toBe(1);
    expect(verified.statusLabel).toBe("Verified");

    globalThis.fetch = vi.fn(async () =>
      new Response(
        JSON.stringify({ code: 40002, message: "Invalid call with prop_secret_999" }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    ) as typeof globalThis.fetch;

    const errRes = await verifyTikTokUrlProperty("selliboo.com.ng");
    expect(errRes.ok).toBe(false);
    expect(errRes.message).not.toContain("prop_secret_999");
    expect(errRes.message).toContain("[REDACTED]");
  });

  it("supports COMMENT webhook registration and alternate webhook list shapes", async () => {
    process.env["APP_URL"] = "https://www.selliboo.com.ng";
    process.env["TIKTOK_BUSINESS_APP_ID"] = "tt_app_comment";
    process.env["TIKTOK_BUSINESS_APP_SECRET"] = "comment_secret_abc";

    let capturedBody: Record<string, unknown> | null = null;
    globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("/business/webhook/update/")) {
        capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        return new Response(JSON.stringify({ code: 0, message: "OK", data: {} }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.startsWith("https://business-api.tiktok.com/open_api/v1.3/business/webhook/list/")) {
        return new Response(
          JSON.stringify({
            code: 0,
            data: {
              webhook_list: [
                {
                  event_type: "COMMENT",
                  callback_url: "https://www.selliboo.com.ng/api/webhooks/tiktok",
                },
              ],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof globalThis.fetch;

    const reg = await registerTikTokMessagingWebhook(undefined, "COMMENT");
    expect(reg.ok).toBe(true);
    expect(reg.eventType).toBe("COMMENT");
    expect(capturedBody).toEqual({
      app_id: "tt_app_comment",
      secret: "comment_secret_abc",
      event_type: "COMMENT",
      callback_url: "https://www.selliboo.com.ng/api/webhooks/tiktok",
    });

    const status = await getTikTokMessagingWebhook("COMMENT");
    expect(status.ok).toBe(true);
    expect(status.registered).toBe(true);
    expect(status.callbackUrl).toBe("https://www.selliboo.com.ng/api/webhooks/tiktok");
    expect(JSON.stringify(status)).not.toContain("comment_secret_abc");
  });
});
