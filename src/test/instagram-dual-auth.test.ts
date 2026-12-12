import crypto from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DIRECT_INSTAGRAM_LOGIN_SCOPES,
  FACEBOOK_LOGIN_INSTAGRAM_SCOPES,
  META_GRAPH_API_VERSION,
  evaluateMetaChannelCapabilitySnapshot,
  validateMetaTokenFamily,
} from "../lib/meta-permissions";
import { handleApiRequest } from "../server/api.server";
import {
  InstagramDirectAdapter,
  InstagramFacebookAdapter,
  createInstagramAdapter,
  sendFacebookPageMessengerMessage,
} from "../server/instagram-adapters.server";
import {
  getTenantChannels,
  getTenantExternalContact,
  getTenantInboxWorkspace,
  getTenantSocialContentWorkspace,
  getTenantSocialLeadsWorkspace,
  saveTenantExternalContact,
  updateTenantSocialContentWorkspace,
  updateTenantSocialLeadsWorkspace,
  updateTenantThreadMeta,
  upsertTenantChannels,
} from "../server/storefront-store.server";

const originalFetch = globalThis.fetch;
const ENV_KEYS = [
  "META_APP_ID",
  "META_APP_SECRET",
  "META_REDIRECT_URI",
  "META_INSTAGRAM_CONFIG_ID",
  "INSTAGRAM_APP_ID",
  "INSTAGRAM_APP_SECRET",
  "INSTAGRAM_REDIRECT_URI",
  "SESSION_SECRET",
] as const;

const savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));

afterEach(() => {
  globalThis.fetch = originalFetch;
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  vi.restoreAllMocks();
});

function mockSupabaseAuth(userId: string) {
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

function makeSignedRequest(secret: string, payloadObj: Record<string, unknown>): string {
  const payload = Buffer.from(JSON.stringify(payloadObj)).toString("base64url");
  const sig = crypto.createHmac("sha256", secret).update(payload).digest("base64url");
  return `${sig}.${payload}`;
}

function makeWebhookSignature(secret: string, rawBody: string): string {
  return `sha256=${crypto.createHmac("sha256", secret).update(rawBody).digest("hex")}`;
}

function makeAuthRequest(url: string, init?: RequestInit): Request {
  return new Request(url, {
    ...init,
    headers: {
      Authorization: "Bearer test-supabase-jwt",
      ...(init?.headers ?? {}),
    },
  });
}

async function callApi(request: Request): Promise<Response> {
  const res = await handleApiRequest(request);
  if (!res) throw new Error(`API route returned null for ${request.method} ${request.url}`);
  return res;
}

describe("Dual Instagram Authorization & Provider Isolation (P02)", () => {
  describe("P02.1 — Provider Host, Token Type, Scope Family, Endpoint Routing & Cross-Provider Rejection", () => {
    it("enforces distinct host, tokenType, scopeFamily, and DM endpoint per adapter", () => {
      const now = new Date().toISOString();
      const fbAdapter = createInstagramAdapter({
        connected: true,
        connectionMode: "oauth",
        authProvider: "meta",
        accountId: "17841400999",
        handle: "adanna.fb",
        linkedPageId: "page_8811",
        linkedPageName: "Adanna Fashion",
        accessToken: "EAAFB_TOKEN_VALID",
        grantedScopes: [...FACEBOOK_LOGIN_INSTAGRAM_SCOPES],
        updatedAt: now,
      });

      expect(fbAdapter).toBeInstanceOf(InstagramFacebookAdapter);
      expect(fbAdapter.provider).toBe("meta");
      expect(fbAdapter.host).toBe("https://graph.facebook.com");
      expect(fbAdapter.apiBase).toBe(`https://graph.facebook.com/${META_GRAPH_API_VERSION}`);
      expect(fbAdapter.tokenType).toBe("facebook_page_token");
      expect(fbAdapter.dmEndpointPath).toBe("/17841400999/messages");
      expect(fbAdapter.dmEndpointUrl).toBe(
        `https://graph.facebook.com/${META_GRAPH_API_VERSION}/17841400999/messages`,
      );
      expect(fbAdapter.scopeFamily).toContain("instagram_basic");
      expect(fbAdapter.scopeFamily).not.toContain("instagram_business_basic");
      expect(fbAdapter.validateBinding()).toEqual({ ok: true });

      const directAdapter = createInstagramAdapter({
        connected: true,
        connectionMode: "oauth",
        authProvider: "instagram_login",
        accountId: "250099887766",
        handle: "adanna.direct",
        accessToken: "IGAA_DIRECT_TOKEN_VALID",
        grantedScopes: [...DIRECT_INSTAGRAM_LOGIN_SCOPES],
        updatedAt: now,
      });

      expect(directAdapter).toBeInstanceOf(InstagramDirectAdapter);
      expect(directAdapter.provider).toBe("instagram_login");
      expect(directAdapter.host).toBe("https://graph.instagram.com");
      expect(directAdapter.apiBase).toBe(`https://graph.instagram.com/${META_GRAPH_API_VERSION}`);
      expect(directAdapter.tokenType).toBe("instagram_user_token");
      expect(directAdapter.linkedPageId).toBeUndefined();
      expect(directAdapter.dmEndpointPath).toBe("/me/messages");
      expect(directAdapter.dmEndpointUrl).toBe(
        `https://graph.instagram.com/${META_GRAPH_API_VERSION}/me/messages`,
      );
      expect(directAdapter.scopeFamily).toContain("instagram_business_basic");
      expect(directAdapter.scopeFamily).not.toContain("instagram_basic");
      expect(directAdapter.scopeFamily).not.toContain("pages_show_list");
      expect(directAdapter.validateBinding()).toEqual({ ok: true });
    });

    it("rejects cross-provider tokens, cross-provider scopes, and identical Page/IG IDs cleanly", () => {
      const igTokenUnderMeta = validateMetaTokenFamily({
        provider: "meta",
        accessToken: "IGAAB12345_DIRECT_TOKEN",
      });
      expect(igTokenUnderMeta.ok).toBe(false);
      if (!igTokenUnderMeta.ok) expect(igTokenUnderMeta.code).toBe("cross_provider_token");

      const fbTokenUnderDirect = validateMetaTokenFamily({
        provider: "instagram_login",
        accessToken: "EAAG12345_FACEBOOK_TOKEN",
      });
      expect(fbTokenUnderDirect.ok).toBe(false);
      if (!fbTokenUnderDirect.ok) expect(fbTokenUnderDirect.code).toBe("cross_provider_token");

      const directScopeUnderMeta = validateMetaTokenFamily({
        provider: "meta",
        accessToken: "EAA_TOKEN",
        grantedScopes: ["instagram_business_basic", "instagram_business_manage_messages"],
      });
      expect(directScopeUnderMeta.ok).toBe(false);
      if (!directScopeUnderMeta.ok) expect(directScopeUnderMeta.code).toBe("cross_provider_scope");

      const pageScopeUnderDirect = validateMetaTokenFamily({
        provider: "instagram_login",
        accessToken: "IGAA_TOKEN",
        grantedScopes: ["pages_show_list", "instagram_basic"],
      });
      expect(pageScopeUnderDirect.ok).toBe(false);
      if (!pageScopeUnderDirect.ok) expect(pageScopeUnderDirect.code).toBe("cross_provider_scope");

      const badLinkedIdAdapter = createInstagramAdapter({
        connected: true,
        authProvider: "meta",
        accountId: "same_id_101",
        linkedPageId: "same_id_101",
        handle: "bad.binding",
        accessToken: "EAA_PAGE_TOKEN",
        updatedAt: new Date().toISOString(),
      });
      const bindingRes = badLinkedIdAdapter.validateBinding();
      expect(bindingRes.ok).toBe(false);
      if (!bindingRes.ok) expect(bindingRes.code).toBe("ig_invalid_binding");
    });

    it("blocks cross-provider manual connect and API calls before touching Graph API", async () => {
      const userId = `p02-cross-user-${crypto.randomUUID().slice(0, 6)}`;
      const authFetch = mockSupabaseAuth(userId);
      const graphCalls: string[] = [];

      globalThis.fetch = vi.fn(async (input) => {
        const url = typeof input === "string" ? input : input.toString();
        const mocked = authFetch(url);
        if (mocked) return mocked;
        graphCalls.push(url);
        return new Response(JSON.stringify({ id: "unexpected" }), { status: 200 });
      }) as typeof fetch;

      // Reject IGAA token under meta provider in Settings manual save
      const badManualRes = await callApi(
        makeAuthRequest("https://selliboo.com.ng/api/channels/instagram", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            handle: "cross_shop",
            accountId: "ig_cross_1",
            authProvider: "meta",
            accessToken: "IGAAB_WRONG_TOKEN",
          }),
        }),
      );
      expect(badManualRes.status).toBe(400);
      const badManualJson = (await badManualRes.json()) as { code: string };
      expect(badManualJson.code).toBe("cross_provider_token");

      // Inject mismatched binding in store and ensure /api/channels/reply rejects with zero Graph calls
      await upsertTenantChannels(userId, (cur) => ({
        ...cur,
        instagram: {
          connected: true,
          connectionMode: "oauth",
          authProvider: "instagram_login",
          accountId: `ig_direct_mismatch_${userId}`,
          handle: "cross_shop",
          accessToken: "EAAB_FACEBOOK_TOKEN_STUCK_HERE",
          grantedScopes: [...DIRECT_INSTAGRAM_LOGIN_SCOPES],
          updatedAt: new Date().toISOString(),
        },
      }));
      await saveTenantExternalContact(userId, "Instagram", "Ada Buyer", "igsid_ada");

      const replyRes = await callApi(
        makeAuthRequest("https://selliboo.com.ng/api/channels/reply", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            channel: "Instagram",
            customerName: "Ada Buyer",
            message: "Price is 12,000 NGN",
          }),
        }),
      );
      expect(replyRes.status).toBe(400);
      const replyJson = (await replyRes.json()) as { code: string };
      expect(replyJson.code).toBe("cross_provider_token");
      expect(graphCalls).toHaveLength(0);
    });

    it("routes Facebook Messenger DMs exclusively through /{pageId}/messages instead of /me/messages", async () => {
      const userId = `p02-fb-messenger-${crypto.randomUUID().slice(0, 6)}`;
      const authFetch = mockSupabaseAuth(userId);
      const sentUrls: string[] = [];

      globalThis.fetch = vi.fn(async (input) => {
        const url = typeof input === "string" ? input : input.toString();
        const mocked = authFetch(url);
        if (mocked) return mocked;
        sentUrls.push(url);
        return new Response(JSON.stringify({ recipient_id: "psid_55", message_id: "mid_99" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }) as typeof fetch;

      const directHelper = await sendFacebookPageMessengerMessage({
        pageId: "fb_page_771",
        pageAccessToken: "EAA_PAGE_TOKEN",
        recipientId: "psid_55",
        text: "Hello from Facebook Page",
      });
      expect(directHelper.ok).toBe(true);
      expect(directHelper.endpointUsed).toBe(
        `https://graph.facebook.com/${META_GRAPH_API_VERSION}/fb_page_771/messages`,
      );
      expect(sentUrls[0]).toBe(
        `https://graph.facebook.com/${META_GRAPH_API_VERSION}/fb_page_771/messages`,
      );
      expect(sentUrls[0]).not.toContain("/me/messages");

      // Also verify /api/channels/reply for Facebook hits /{pageId}/messages
      await upsertTenantChannels(userId, (cur) => ({
        ...cur,
        facebook: {
          connected: true,
          connectionMode: "oauth",
          pageId: "fb_page_771",
          pageName: "Adanna Page",
          accessToken: "EAA_PAGE_TOKEN",
          updatedAt: new Date().toISOString(),
        },
      }));
      await saveTenantExternalContact(userId, "Facebook", "Kemi Buyer", "psid_88");

      const fbReply = await callApi(
        makeAuthRequest("https://selliboo.com.ng/api/channels/reply", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            channel: "Facebook",
            customerName: "Kemi Buyer",
            message: "We deliver same day!",
          }),
        }),
      );
      expect(fbReply.status).toBe(200);
      expect(sentUrls[1]).toBe(
        `https://graph.facebook.com/${META_GRAPH_API_VERSION}/fb_page_771/messages`,
      );
      expect(sentUrls[1]).not.toContain("/me/messages");
    });

    it("gates Instagram Insights behind opt-in entitlement and uses provider-specific endpoints when granted", async () => {
      const now = new Date().toISOString();
      const unentitled = createInstagramAdapter({
        connected: true,
        authProvider: "instagram_login",
        accountId: "ig_no_ins_1",
        handle: "no_insights_shop",
        accessToken: "IGAA_TOKEN",
        grantedScopes: [...DIRECT_INSTAGRAM_LOGIN_SCOPES],
        updatedAt: now,
      });
      const deniedRes = await unentitled.getInsights();
      expect(deniedRes.ok).toBe(false);
      expect(deniedRes.code).toBe("meta_permission_missing");

      const calls: string[] = [];
      globalThis.fetch = vi.fn(async (input) => {
        const url = typeof input === "string" ? input : input.toString();
        calls.push(url);
        return new Response(
          JSON.stringify({
            data: [{ name: "reach", period: "day", title: "Reach", values: [{ value: 1420 }] }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }) as typeof fetch;

      const entitledDirect = createInstagramAdapter({
        connected: true,
        authProvider: "instagram_login",
        accountId: "ig_ins_direct",
        handle: "direct_insights_shop",
        accessToken: "IGAA_TOKEN",
        grantedScopes: [...DIRECT_INSTAGRAM_LOGIN_SCOPES, "instagram_business_manage_insights"],
        updatedAt: now,
      });
      const directInsights = await entitledDirect.getInsights({ metric: "reach", period: "day" });
      expect(directInsights.ok).toBe(true);
      expect(directInsights.host).toBe("https://graph.instagram.com");
      expect(calls[0]).toContain("https://graph.instagram.com/v21.0/ig_ins_direct/insights");

      const entitledFb = createInstagramAdapter({
        connected: true,
        authProvider: "meta",
        accountId: "ig_ins_fb",
        handle: "fb_insights_shop",
        linkedPageId: "page_99",
        accessToken: "EAA_TOKEN",
        grantedScopes: [...FACEBOOK_LOGIN_INSTAGRAM_SCOPES, "instagram_manage_insights"],
        updatedAt: now,
      });
      const fbInsights = await entitledFb.getInsights({ metric: "reach", period: "day" });
      expect(fbInsights.ok).toBe(true);
      expect(fbInsights.host).toBe("https://graph.facebook.com");
      expect(calls[1]).toContain("https://graph.facebook.com/v21.0/ig_ins_fb/insights");
    });
  });

  describe("P02.2 — Lifecycle: Switch Confirmation, History Preservation, Duplicate Guard, Separate Deauth & Token Refresh", () => {
    it("requires explicit switch confirmation and preserves Inbox, Social Leads, Social Studio, and connectionHistory", async () => {
      const userId = `p02-switch-${crypto.randomUUID().slice(0, 6)}`;
      const authFetch = mockSupabaseAuth(userId);
      process.env["META_APP_ID"] = "meta_app_100";
      process.env["META_APP_SECRET"] = "meta_secret_100";
      process.env["INSTAGRAM_APP_ID"] = "ig_app_200";
      process.env["INSTAGRAM_APP_SECRET"] = "ig_secret_200";

      globalThis.fetch = vi.fn(async (input) => {
        const url = typeof input === "string" ? input : input.toString();
        const mocked = authFetch(url);
        if (mocked) return mocked;
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }) as typeof fetch;

      // Seed active Facebook Login IG binding + Facebook Page + tenant history
      await upsertTenantChannels(userId, () => ({
        userId,
        instagram: {
          connected: true,
          connectionMode: "oauth",
          authProvider: "meta",
          accountId: "ig_fb_acct_77",
          handle: "adanna.style",
          linkedPageId: "fb_page_77",
          linkedPageName: "Adanna Page",
          tokenType: "facebook_page_token",
          accessToken: "EAA_PAGE_TOKEN",
          grantedScopes: [...FACEBOOK_LOGIN_INSTAGRAM_SCOPES],
          updatedAt: "2026-10-01T10:00:00.000Z",
        },
        facebook: {
          connected: true,
          connectionMode: "oauth",
          pageId: "fb_page_77",
          pageName: "Adanna Page",
          accessToken: "EAA_PAGE_TOKEN",
          updatedAt: "2026-10-01T10:00:00.000Z",
        },
      }));

      await saveTenantExternalContact(userId, "Instagram", "Tolu Buyer", "igsid_1");
      await updateTenantThreadMeta(userId, "conv_tolu_1", {
        internalNote: "VIP repeat buyer",
      });
      await updateTenantSocialLeadsWorkspace(userId, (cur) => ({
        ...cur,
        leads: [
          {
            id: "lead_keep_1",
            userId,
            platform: "instagram",
            postId: "post_keep_1",
            postCaption: "Silk Gown",
            commentId: "cmt_keep_1",
            commenterHandle: "tolu",
            commenterName: "Tolu",
            commentText: "How much?",
            intentCategory: "price",
            secondaryCategories: [],
            matchedKeywords: ["how much"],
            confidence: "high",
            status: "pending",
            createdAt: "2026-11-01T10:00:00.000Z",
            updatedAt: "2026-11-01T10:00:00.000Z",
          },
        ],
      }));
      await updateTenantSocialContentWorkspace(userId, (cur) => ({
        ...cur,
        posts: [
          {
            id: "sc_keep_1",
            userId,
            source: "selliboo",
            caption: "Silk Gown Drop",
            mediaType: "image",
            mediaUrl: "https://cdn.example.com/gown.jpg",
            targets: ["instagram"],
            status: "published",
            channelResults: {
              instagram: { platform: "instagram", status: "published", remotePostId: "ig_m_1" },
            },
            createdAt: "2026-11-01T10:00:00.000Z",
            updatedAt: "2026-11-01T10:00:00.000Z",
          },
        ],
      }));

      // 1) Attempting Direct Instagram OAuth start without confirmSwitch returns 409
      const blockedStart = await callApi(
        makeAuthRequest("https://selliboo.com.ng/api/oauth/instagram/start"),
      );
      expect(blockedStart.status).toBe(409);
      const blockedJson = (await blockedStart.json()) as {
        code: string;
        currentProvider: string;
        targetProvider: string;
        historyPreserved: boolean;
      };
      expect(blockedJson.code).toBe("ig_switch_confirmation_required");
      expect(blockedJson.currentProvider).toBe("meta");
      expect(blockedJson.targetProvider).toBe("instagram_login");
      expect(blockedJson.historyPreserved).toBe(true);

      // 2) Confirm switch with confirmSwitch=1 starts Direct OAuth & callback updates binding cleanly
      const confirmedStart = await callApi(
        makeAuthRequest("https://selliboo.com.ng/api/oauth/instagram/start?confirmSwitch=1"),
      );
      expect(confirmedStart.status).toBe(200);
      const startJson = (await confirmedStart.json()) as { url: string; configured: boolean };
      expect(startJson.configured).toBe(true);
      const state = new URL(startJson.url).searchParams.get("state")!;

      globalThis.fetch = vi.fn(async (input) => {
        const url = typeof input === "string" ? input : input.toString();
        const mocked = authFetch(url);
        if (mocked) return mocked;
        if (url.includes("api.instagram.com/oauth/access_token")) {
          return new Response(
            JSON.stringify({ access_token: "IG_SHORT_TOKEN", user_id: "2500999888" }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (url.includes("graph.instagram.com/access_token")) {
          return new Response(
            JSON.stringify({
              access_token: "IGAA_LONG_LIVED_TOKEN_99",
              token_type: "bearer",
              expires_in: 5184000,
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (url.includes("graph.instagram.com/v21.0/me")) {
          return new Response(
            JSON.stringify({ id: "9001", user_id: "2500999888", username: "adanna.style" }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (url.includes("/subscribed_apps")) {
          return new Response(JSON.stringify({ success: true }), { status: 200 });
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }) as typeof fetch;

      const cbRes = await callApi(
        new Request(
          `https://selliboo.com.ng/api/oauth/instagram/callback?code=ig_code_1&state=${encodeURIComponent(state)}`,
        ),
      );
      expect(cbRes.status).toBe(200);

      const [ch, inbox, leads, content] = await Promise.all([
        getTenantChannels(userId),
        getTenantInboxWorkspace(userId),
        getTenantSocialLeadsWorkspace(userId),
        getTenantSocialContentWorkspace(userId),
      ]);

      // Active provider switched to standalone instagram_login, Page stays connected
      expect(ch?.instagram?.authProvider).toBe("instagram_login");
      expect(ch?.instagram?.accountId).toBe("2500999888");
      expect(ch?.instagram?.tokenType).toBe("instagram_user_token");
      expect(ch?.instagram?.linkedPageId).toBeUndefined();
      expect(ch?.instagram?.connectionHistory?.length).toBe(1);
      expect(ch?.instagram?.connectionHistory?.[0]).toMatchObject({
        authProvider: "meta",
        accountId: "ig_fb_acct_77",
        linkedPageId: "fb_page_77",
        reason: "Switched to Direct Instagram Login (history preserved)",
      });
      expect(ch?.facebook?.connected).toBe(true);

      // Workspace history 100% intact
      expect(await getTenantExternalContact(userId, "Instagram", "Tolu Buyer")).toBe("igsid_1");
      expect(inbox.threadMeta["conv_tolu_1"]?.internalNote).toBe("VIP repeat buyer");
      expect(leads.leads).toHaveLength(1);
      expect(content.posts).toHaveLength(1);
    });

    it("prevents duplicate Instagram account bindings across tenants", async () => {
      const tenantA = `p02-tenant-a-${crypto.randomUUID().slice(0, 6)}`;
      const tenantB = `p02-tenant-b-${crypto.randomUUID().slice(0, 6)}`;
      const authFetchB = mockSupabaseAuth(tenantB);

      globalThis.fetch = vi.fn(async (input) => {
        const url = typeof input === "string" ? input : input.toString();
        const mocked = authFetchB(url);
        if (mocked) return mocked;
        return new Response(JSON.stringify({}), { status: 200 });
      }) as typeof fetch;

      await upsertTenantChannels(tenantA, () => ({
        userId: tenantA,
        instagram: {
          connected: true,
          connectionMode: "oauth",
          authProvider: "instagram_login",
          accountId: "ig_shared_555",
          handle: "unique.shop",
          accessToken: "IGAA_TENANT_A",
          updatedAt: new Date().toISOString(),
        },
      }));

      const dupRes = await callApi(
        makeAuthRequest("https://selliboo.com.ng/api/channels/instagram", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            handle: "unique.shop",
            accountId: "ig_shared_555",
            authProvider: "instagram_login",
            accessToken: "IGAA_TENANT_B",
          }),
        }),
      );
      expect(dupRes.status).toBe(409);
      const dupJson = (await dupRes.json()) as { code: string };
      expect(dupJson.code).toBe("ig_duplicate_account");

      const checkA = await getTenantChannels(tenantA);
      expect(checkA?.instagram?.accessToken).toBe("IGAA_TENANT_A");
    });

    it("isolates Meta vs Direct Instagram deauthorize callbacks and supports Direct token refresh + ownership check", async () => {
      const userId = `p02-lifecycle-${crypto.randomUUID().slice(0, 6)}`;
      const authFetch = mockSupabaseAuth(userId);
      process.env["META_APP_SECRET"] = "meta_secret_deauth";
      process.env["INSTAGRAM_APP_SECRET"] = "ig_secret_deauth";

      await upsertTenantChannels(userId, () => ({
        userId,
        metaUserId: "meta_uid_333",
        instagram: {
          connected: true,
          connectionMode: "oauth",
          authProvider: "instagram_login",
          accountId: "ig_direct_333",
          handle: "life.shop",
          accessToken: "IGAA_OLD_TOKEN",
          tokenType: "instagram_user_token",
          grantedScopes: [...DIRECT_INSTAGRAM_LOGIN_SCOPES],
          tokenExpiresAt: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString(),
          updatedAt: new Date().toISOString(),
        },
        facebook: {
          connected: true,
          connectionMode: "oauth",
          pageId: "fb_page_333",
          pageName: "Life FB Page",
          accessToken: "EAA_FB_PAGE",
          updatedAt: new Date().toISOString(),
        },
      }));

      // 1) Meta Deauthorize removes Facebook Page, MUST NOT touch Direct Instagram Login
      const metaSigned = makeSignedRequest("meta_secret_deauth", {
        user_id: "meta_uid_333",
        algorithm: "HMAC-SHA256",
      });
      const metaDeauthRes = await callApi(
        new Request("https://selliboo.com.ng/api/oauth/meta/deauthorize", {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ signed_request: metaSigned }),
        }),
      );
      expect(metaDeauthRes.status).toBe(200);

      let ch = await getTenantChannels(userId);
      expect(ch?.facebook?.connected).toBe(false);
      expect(ch?.instagram?.connected).toBe(true);
      expect(ch?.instagram?.authProvider).toBe("instagram_login");

      // 2) Direct token refresh rotates IGAA_OLD_TOKEN -> IGAA_FRESH_TOKEN
      globalThis.fetch = vi.fn(async (input) => {
        const url = typeof input === "string" ? input : input.toString();
        const mocked = authFetch(url);
        if (mocked) return mocked;
        if (url.includes("graph.instagram.com/refresh_access_token")) {
          expect(url).toContain("grant_type=ig_refresh_token");
          return new Response(
            JSON.stringify({
              access_token: "IGAA_FRESH_TOKEN",
              token_type: "bearer",
              expires_in: 5184000,
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(JSON.stringify({}), { status: 200 });
      }) as typeof fetch;

      const refreshRes = await callApi(
        makeAuthRequest("https://selliboo.com.ng/api/channels/instagram/refresh", {
          method: "POST",
        }),
      );
      expect(refreshRes.status).toBe(200);
      const refreshJson = (await refreshRes.json()) as {
        ok: boolean;
        tokenRef: string;
        tokenExpiresAt: string;
      };
      expect(refreshJson.ok).toBe(true);
      expect(refreshJson.tokenRef).toMatch(/^ig_dir_[0-9a-f]{8}$/);

      ch = await getTenantChannels(userId);
      expect(ch?.instagram?.accessToken).toBe("IGAA_FRESH_TOKEN");

      // 3) Ownership mismatch detected by /api/channels/health
      globalThis.fetch = vi.fn(async (input) => {
        const url = typeof input === "string" ? input : input.toString();
        const mocked = authFetch(url);
        if (mocked) return mocked;
        if (url.includes("graph.instagram.com/v21.0/me")) {
          return new Response(
            JSON.stringify({ id: "9999", user_id: "different_ig_user", username: "hijacker" }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }) as typeof fetch;

      const healthRes = await callApi(
        makeAuthRequest("https://selliboo.com.ng/api/channels/health", { method: "POST" }),
      );
      expect(healthRes.status).toBe(200);
      const healthJson = (await healthRes.json()) as {
        channels: { instagram: { health: { status: string; detail: string } } };
      };
      expect(healthJson.channels.instagram.health.status).toBe("error");
      expect(healthJson.channels.instagram.health.detail).toContain("belongs to");

      // 4) Direct Instagram Deauthorize disconnects IG cleanly
      const igSigned = makeSignedRequest("ig_secret_deauth", {
        user_id: "ig_direct_333",
        algorithm: "HMAC-SHA256",
      });
      const igDeauthRes = await callApi(
        new Request("https://selliboo.com.ng/api/oauth/instagram/deauthorize", {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ signed_request: igSigned }),
        }),
      );
      expect(igDeauthRes.status).toBe(200);
      ch = await getTenantChannels(userId);
      expect(ch?.instagram?.connected).toBe(false);
    });

    it("enforces partial permissions, reverse switch confirmation, and revoked/expired token handling without losing tenant history", async () => {
      const userId = `p02-partial-${crypto.randomUUID().slice(0, 6)}`;
      const authFetch = mockSupabaseAuth(userId);
      const now = new Date().toISOString();
      process.env["META_APP_ID"] = "meta_app_partial";
      process.env["META_APP_SECRET"] = "meta_secret_partial";
      process.env["INSTAGRAM_APP_ID"] = "ig_app_partial";
      process.env["INSTAGRAM_APP_SECRET"] = "ig_secret_partial";

      const partialScopes = ["instagram_business_basic", "instagram_business_manage_messages"];
      const partialSnapshot = evaluateMetaChannelCapabilitySnapshot({
        channel: "instagram",
        provider: "instagram_login",
        assetId: `ig_partial_${userId}`,
        assetName: "partial.shop",
        tokenStatus: "valid",
        grantedScopes: partialScopes,
        declinedScopes: ["instagram_business_content_publish"],
        checkedAt: now,
      });

      await upsertTenantChannels(userId, () => ({
        userId,
        instagram: {
          connected: true,
          connectionMode: "oauth",
          authProvider: "instagram_login",
          accountId: `ig_partial_${userId}`,
          handle: "partial.shop",
          tokenType: "instagram_user_token",
          accessToken: "IGAA_PARTIAL_TOKEN",
          grantedScopes: partialScopes,
          capabilitiesSnapshot: partialSnapshot,
          updatedAt: now,
        },
      }));
      await saveTenantExternalContact(userId, "Instagram", "Zainab Buyer", "igsid_zainab");
      await updateTenantSocialLeadsWorkspace(userId, (cur) => ({
        ...cur,
        leads: [
          {
            id: "lead_partial_1",
            userId,
            platform: "instagram",
            postId: "post_p1",
            postCaption: "Bag",
            commentId: "cmt_p1",
            commenterHandle: "zainab",
            commenterName: "Zainab",
            commentText: "How much?",
            intentCategory: "price",
            secondaryCategories: [],
            matchedKeywords: ["how much"],
            confidence: "high",
            status: "pending",
            createdAt: now,
            updatedAt: now,
          },
        ],
      }));

      const graphCalls: string[] = [];
      globalThis.fetch = vi.fn(async (input) => {
        const url = typeof input === "string" ? input : input.toString();
        const mocked = authFetch(url);
        if (mocked) return mocked;
        graphCalls.push(url);
        if (url === "https://graph.instagram.com/v21.0/me/messages") {
          return new Response(JSON.stringify({ recipient_id: "igsid_zainab", message_id: "m1" }), {
            status: 200,
          });
        }
        if (url.includes("graph.instagram.com/refresh_access_token")) {
          return new Response(
            JSON.stringify({
              error: {
                code: 190,
                error_subcode: 458,
                message: "Error validating access token: The user has not authorized application.",
              },
            }),
            { status: 400 },
          );
        }
        return new Response(JSON.stringify({}), { status: 200 });
      }) as typeof fetch;

      // 1) Granted capability (DM) succeeds
      const dmOk = await callApi(
        makeAuthRequest("https://selliboo.com.ng/api/channels/reply", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            channel: "Instagram",
            customerName: "Zainab Buyer",
            message: "It is 25,000 NGN.",
          }),
        }),
      );
      expect(dmOk.status).toBe(200);
      expect(graphCalls).toContain("https://graph.instagram.com/v21.0/me/messages");

      // 2) Missing/declined capabilities (publish + public comment reply) are blocked server-side with zero extra Graph calls
      const callsBeforeBlock = graphCalls.length;
      const pubBlocked = await callApi(
        makeAuthRequest("https://selliboo.com.ng/api/social-content", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            action: "publish",
            targets: ["instagram"],
            mediaType: "image",
            mediaUrl: "https://cdn.example.com/bag.jpg",
            caption: "Blocked publish",
          }),
        }),
      );
      expect(pubBlocked.status).toBe(403);
      const pubBlockedJson = (await pubBlocked.json()) as {
        code: string;
        missingPermissions: string[];
        reconnectUrl: string;
      };
      expect(pubBlockedJson.code).toBe("meta_permission_declined");
      expect(pubBlockedJson.missingPermissions).toContain("instagram_business_content_publish");
      expect(pubBlockedJson.reconnectUrl).toContain("/settings?tab=channels");

      const commentBlocked = await callApi(
        makeAuthRequest("https://selliboo.com.ng/api/social-leads/reply-public", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ leadId: "lead_partial_1", message: "Check DM!" }),
        }),
      );
      expect(commentBlocked.status).toBe(403);
      expect(graphCalls).toHaveLength(callsBeforeBlock);

      // 3) Reverse switch (Direct -> Facebook Login) requires explicit confirmation
      const revBlocked = await callApi(
        makeAuthRequest("https://selliboo.com.ng/api/oauth/meta/start?channel=instagram"),
      );
      expect(revBlocked.status).toBe(409);
      const revJson = (await revBlocked.json()) as {
        code: string;
        currentProvider: string;
        targetProvider: string;
      };
      expect(revJson.code).toBe("ig_switch_confirmation_required");
      expect(revJson.currentProvider).toBe("instagram_login");
      expect(revJson.targetProvider).toBe("meta");

      const revConfirmed = await callApi(
        makeAuthRequest(
          "https://selliboo.com.ng/api/oauth/meta/start?channel=instagram&confirmSwitch=1",
        ),
      );
      expect(revConfirmed.status).toBe(200);

      // 4) Revoked Direct token on refresh persists tokenStatus=revoked & preserves history
      const revokedRefresh = await callApi(
        makeAuthRequest("https://selliboo.com.ng/api/channels/instagram/refresh", {
          method: "POST",
        }),
      );
      expect(revokedRefresh.status).toBe(403);
      const revokedJson = (await revokedRefresh.json()) as { code: string };
      expect(revokedJson.code).toBe("meta_token_revoked");

      const afterRevoke = await getTenantChannels(userId);
      expect(afterRevoke?.instagram?.capabilitiesSnapshot?.tokenStatus).toBe("revoked");
      expect((await getTenantSocialLeadsWorkspace(userId)).leads).toHaveLength(1);
      expect(await getTenantExternalContact(userId, "Instagram", "Zainab Buyer")).toBe(
        "igsid_zainab",
      );

      // 5) Facebook Login rejects Direct ig_refresh_token calls explicitly
      await upsertTenantChannels(userId, (cur) => ({
        ...cur,
        instagram: {
          connected: true,
          connectionMode: "oauth",
          authProvider: "meta",
          accountId: `ig_fb_${userId}`,
          handle: "partial.fb",
          linkedPageId: `pg_fb_${userId}`,
          accessToken: "EAA_FB_PAGE_TOK",
          updatedAt: now,
        },
      }));
      const fbRefresh = await callApi(
        makeAuthRequest("https://selliboo.com.ng/api/channels/instagram/refresh", {
          method: "POST",
        }),
      );
      expect(fbRefresh.status).toBe(400);
      const fbRefreshJson = (await fbRefresh.json()) as { code: string };
      expect(fbRefreshJson.code).toBe("unsupported_for_facebook_login");
    });
  });

  describe("P02.3 — Live E2E Parity for Both Providers (OAuth -> Webhook DM -> Reply -> Comment Reply -> Publish -> Subscriptions)", () => {
    it("executes complete independent E2E flow via Facebook Login (graph.facebook.com)", async () => {
      const userId = `p02-e2e-fb-${crypto.randomUUID().slice(0, 6)}`;
      const authFetch = mockSupabaseAuth(userId);
      process.env["META_APP_ID"] = "meta_app_e2e";
      process.env["META_APP_SECRET"] = "meta_secret_e2e";

      const recordedRequests: Array<{ url: string; method: string; body?: string }> = [];

      globalThis.fetch = vi.fn(async (input, init) => {
        const url = typeof input === "string" ? input : input.toString();
        const mocked = authFetch(url);
        if (mocked) return mocked;

        const method = (init?.method ?? "GET").toUpperCase();
        const body = typeof init?.body === "string" ? init.body : undefined;
        recordedRequests.push({ url, method, ...(body ? { body } : {}) });

        if (url.includes("/oauth/access_token")) {
          return new Response(JSON.stringify({ access_token: "EAA_USER_SHORT" }), { status: 200 });
        }
        if (url.includes("/me/permissions")) {
          return new Response(
            JSON.stringify({
              data: [
                { permission: "instagram_basic", status: "granted" },
                { permission: "instagram_manage_messages", status: "granted" },
                { permission: "instagram_manage_comments", status: "granted" },
                { permission: "instagram_content_publish", status: "granted" },
                { permission: "pages_show_list", status: "granted" },
                { permission: "pages_read_engagement", status: "granted" },
                { permission: "business_management", status: "granted" },
              ],
            }),
            { status: 200 },
          );
        }
        if (url.includes("/me/accounts")) {
          return new Response(
            JSON.stringify({
              data: [
                {
                  id: "page_e2e_1",
                  name: "E2E Store Page",
                  access_token: "EAA_PAGE_TOKEN_E2E",
                  tasks: ["MESSAGING", "CREATE_CONTENT", "MODERATE"],
                  instagram_business_account: {
                    id: "17841400001",
                    username: "e2e_fb_ig",
                  },
                },
              ],
            }),
            { status: 200 },
          );
        }
        if (url.includes("/subscribed_apps")) {
          return new Response(JSON.stringify({ success: true }), { status: 200 });
        }
        if (url.includes("/media_publish")) {
          return new Response(JSON.stringify({ id: "ig_pub_fb_1" }), { status: 200 });
        }
        if (url.includes("/17841400001/media") && method === "POST") {
          return new Response(JSON.stringify({ id: "ig_container_fb_1" }), { status: 200 });
        }
        if (url.includes("/17841400001/messages") && method === "POST") {
          return new Response(
            JSON.stringify({ recipient_id: "ig_buyer_fb", message_id: "mid_1" }),
            {
              status: 200,
            },
          );
        }
        if (url.includes("/cmt_fb_1/replies") && method === "POST") {
          return new Response(JSON.stringify({ id: "reply_fb_1" }), { status: 200 });
        }
        if (url.includes("graph.facebook.com/v21.0/17841400001")) {
          return new Response(JSON.stringify({ id: "17841400001", username: "e2e_fb_ig" }), {
            status: 200,
          });
        }
        if (url.includes("graph.facebook.com/v21.0/page_e2e_1")) {
          return new Response(JSON.stringify({ id: "page_e2e_1", name: "E2E Store Page" }), {
            status: 200,
          });
        }
        return new Response(JSON.stringify({ id: "ok" }), { status: 200 });
      }) as typeof fetch;

      // 1) OAuth start + callback
      const startRes = await callApi(
        makeAuthRequest("https://selliboo.com.ng/api/oauth/meta/start?channel=instagram"),
      );
      expect(startRes.status).toBe(200);
      const startJson = (await startRes.json()) as { url: string; scopes: string[] };
      expect(startJson.url).toContain("facebook.com");
      expect(startJson.scopes).toContain("instagram_basic");
      expect(startJson.scopes).not.toContain("instagram_business_basic");
      const state = new URL(startJson.url).searchParams.get("state")!;

      const cbRes = await callApi(
        new Request(
          `https://selliboo.com.ng/api/oauth/meta/callback?code=fb_code&state=${encodeURIComponent(state)}`,
        ),
      );
      expect(cbRes.status).toBe(200);

      // 2) Inbound DM + Comment webhook
      const webhookPayload = JSON.stringify({
        object: "instagram",
        entry: [
          {
            id: "17841400001",
            messaging: [
              {
                sender: { id: "ig_buyer_fb", username: "ada_fb" },
                recipient: { id: "17841400001" },
                message: { text: "Do you have medium size?" },
              },
            ],
            changes: [
              {
                field: "comments",
                value: {
                  id: "cmt_fb_1",
                  text: "Price please!",
                  from: { id: "ig_buyer_fb", username: "ada_fb" },
                  media: { id: "ig_media_fb_1", caption: "Linen Dress" },
                },
              },
            ],
          },
        ],
      });
      const whRes = await callApi(
        new Request("https://selliboo.com.ng/api/webhooks/meta", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-hub-signature-256": makeWebhookSignature("meta_secret_e2e", webhookPayload),
          },
          body: webhookPayload,
        }),
      );
      expect(whRes.status).toBe(200);

      // 3) Outbound DM reply via /api/channels/reply -> /{igId}/messages
      expect(await getTenantExternalContact(userId, "Instagram", "@ada_fb")).toBe("ig_buyer_fb");
      const dmReply = await callApi(
        makeAuthRequest("https://selliboo.com.ng/api/channels/reply", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            channel: "Instagram",
            customerName: "@ada_fb",
            message: "Yes! Medium is in stock.",
          }),
        }),
      );
      expect(dmReply.status).toBe(200);
      expect(
        recordedRequests.some(
          (r) => r.url === "https://graph.facebook.com/v21.0/17841400001/messages",
        ),
      ).toBe(true);

      // 4) Comment public reply + private DM
      const leads = await getTenantSocialLeadsWorkspace(userId);
      const leadId = leads.leads[0]!.id;
      const pubReply = await callApi(
        makeAuthRequest("https://selliboo.com.ng/api/social-leads/reply-public", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ leadId, message: "Sent you a DM!" }),
        }),
      );
      expect(pubReply.status).toBe(200);
      expect(
        recordedRequests.some((r) => r.url === "https://graph.facebook.com/v21.0/cmt_fb_1/replies"),
      ).toBe(true);

      const leadDm = await callApi(
        makeAuthRequest("https://selliboo.com.ng/api/social-leads/reply-dm", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ leadId, message: "Hi! It is 18,000 NGN." }),
        }),
      );
      expect(leadDm.status).toBe(200);

      // 5) Social Studio publish -> graph.facebook.com
      const pubPost = await callApi(
        makeAuthRequest("https://selliboo.com.ng/api/social-content", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            action: "publish",
            targets: ["instagram"],
            mediaType: "image",
            mediaUrl: "https://cdn.example.com/dress.jpg",
            caption: "Fresh Linen Drop",
          }),
        }),
      );
      expect(pubPost.status).toBe(201);
      expect(
        recordedRequests.some(
          (r) => r.url === "https://graph.facebook.com/v21.0/17841400001/media",
        ),
      ).toBe(true);
      expect(
        recordedRequests.some(
          (r) => r.url === "https://graph.facebook.com/v21.0/17841400001/media_publish",
        ),
      ).toBe(true);

      // 6) Health & subscription verification
      const healthRes = await callApi(
        makeAuthRequest("https://selliboo.com.ng/api/channels/health", { method: "POST" }),
      );
      expect(healthRes.status).toBe(200);
      const healthJson = (await healthRes.json()) as {
        channels: { instagram: { authProvider: string; health: { status: string } } };
      };
      expect(healthJson.channels.instagram.authProvider).toBe("meta");
      expect(healthJson.channels.instagram.health.status).toBe("healthy");
      expect(
        recordedRequests.some((r) =>
          r.url.startsWith("https://graph.facebook.com/v21.0/17841400001/subscribed_apps"),
        ),
      ).toBe(true);
      expect(recordedRequests.some((r) => r.url.includes("graph.instagram.com"))).toBe(false);
    });

    it("executes complete independent E2E flow via Direct Instagram Login (graph.instagram.com, no Page required)", async () => {
      const userId = `p02-e2e-direct-${crypto.randomUUID().slice(0, 6)}`;
      const authFetch = mockSupabaseAuth(userId);
      process.env["META_APP_ID"] = "meta_app_other";
      process.env["META_APP_SECRET"] = "meta_secret_other";
      process.env["INSTAGRAM_APP_ID"] = "ig_app_e2e";
      process.env["INSTAGRAM_APP_SECRET"] = "ig_secret_e2e";

      const recordedRequests: Array<{ url: string; method: string; body?: string }> = [];

      globalThis.fetch = vi.fn(async (input, init) => {
        const url = typeof input === "string" ? input : input.toString();
        const mocked = authFetch(url);
        if (mocked) return mocked;

        const method = (init?.method ?? "GET").toUpperCase();
        const body = typeof init?.body === "string" ? init.body : undefined;
        recordedRequests.push({ url, method, ...(body ? { body } : {}) });

        if (url.includes("api.instagram.com/oauth/access_token")) {
          return new Response(
            JSON.stringify({ access_token: "IG_SHORT_CODE", user_id: "2500888777" }),
            { status: 200 },
          );
        }
        if (url.includes("graph.instagram.com/access_token")) {
          return new Response(
            JSON.stringify({
              access_token: "IGAA_LONG_E2E_TOKEN",
              token_type: "bearer",
              expires_in: 5184000,
            }),
            { status: 200 },
          );
        }
        if (url.includes("graph.instagram.com/v21.0/me/messages") && method === "POST") {
          return new Response(
            JSON.stringify({ recipient_id: "ig_buyer_dir", message_id: "mid_d1" }),
            {
              status: 200,
            },
          );
        }
        if (url.includes("graph.instagram.com/v21.0/me")) {
          return new Response(
            JSON.stringify({ id: "9002", user_id: "2500888777", username: "e2e_direct_ig" }),
            { status: 200 },
          );
        }
        if (url.includes("graph.instagram.com/v21.0/2500888777/subscribed_apps")) {
          return new Response(JSON.stringify({ success: true }), { status: 200 });
        }
        if (url.includes("graph.instagram.com/v21.0/2500888777/media_publish")) {
          return new Response(JSON.stringify({ id: "ig_pub_dir_1" }), { status: 200 });
        }
        if (url.includes("graph.instagram.com/v21.0/2500888777/media") && method === "POST") {
          return new Response(JSON.stringify({ id: "ig_container_dir_1" }), { status: 200 });
        }
        if (url.includes("graph.instagram.com/v21.0/cmt_dir_1/replies") && method === "POST") {
          return new Response(JSON.stringify({ id: "reply_dir_1" }), { status: 200 });
        }
        return new Response(JSON.stringify({ id: "ok" }), { status: 200 });
      }) as typeof fetch;

      // 1) Direct OAuth start + callback (no Facebook Page connected at all)
      const startRes = await callApi(
        makeAuthRequest("https://selliboo.com.ng/api/oauth/instagram/start"),
      );
      expect(startRes.status).toBe(200);
      const startJson = (await startRes.json()) as {
        provider: string;
        url: string;
        scopes: string[];
      };
      expect(startJson.provider).toBe("instagram_login");
      expect(startJson.url).toContain("instagram.com/oauth/authorize");
      expect(startJson.scopes).toEqual([...DIRECT_INSTAGRAM_LOGIN_SCOPES]);
      const state = new URL(startJson.url).searchParams.get("state")!;

      const cbRes = await callApi(
        new Request(
          `https://selliboo.com.ng/api/oauth/instagram/callback?code=ig_code&state=${encodeURIComponent(state)}`,
        ),
      );
      expect(cbRes.status).toBe(200);

      // 2) Inbound DM + Comment webhook signed by INSTAGRAM_APP_SECRET
      const webhookPayload = JSON.stringify({
        object: "instagram",
        entry: [
          {
            id: "2500888777",
            messaging: [
              {
                sender: { id: "ig_buyer_dir", username: "chidi_dir" },
                recipient: { id: "2500888777" },
                message: { text: "Available in Lagos?" },
              },
            ],
            changes: [
              {
                field: "comments",
                value: {
                  id: "cmt_dir_1",
                  text: "Interested! Send details",
                  from: { id: "ig_buyer_dir", username: "chidi_dir" },
                  media: { id: "ig_media_dir_1", caption: "Sneakers" },
                },
              },
            ],
          },
        ],
      });
      const whRes = await callApi(
        new Request("https://selliboo.com.ng/api/webhooks/instagram", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-hub-signature-256": makeWebhookSignature("ig_secret_e2e", webhookPayload),
          },
          body: webhookPayload,
        }),
      );
      expect(whRes.status).toBe(200);

      // 3) Outbound DM reply -> https://graph.instagram.com/v21.0/me/messages
      expect(await getTenantExternalContact(userId, "Instagram", "@chidi_dir")).toBe(
        "ig_buyer_dir",
      );
      const dmReply = await callApi(
        makeAuthRequest("https://selliboo.com.ng/api/channels/reply", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            channel: "Instagram",
            customerName: "@chidi_dir",
            message: "Yes, Lagos dispatch is 2 hours!",
          }),
        }),
      );
      expect(dmReply.status).toBe(200);
      expect(
        recordedRequests.some((r) => r.url === "https://graph.instagram.com/v21.0/me/messages"),
      ).toBe(true);

      // 4) Comment public reply + private DM
      const leads = await getTenantSocialLeadsWorkspace(userId);
      const leadId = leads.leads[0]!.id;
      const pubReply = await callApi(
        makeAuthRequest("https://selliboo.com.ng/api/social-leads/reply-public", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ leadId, message: "Check your Instagram DMs!" }),
        }),
      );
      expect(pubReply.status).toBe(200);
      expect(
        recordedRequests.some(
          (r) => r.url === "https://graph.instagram.com/v21.0/cmt_dir_1/replies",
        ),
      ).toBe(true);

      const leadDm = await callApi(
        makeAuthRequest("https://selliboo.com.ng/api/social-leads/reply-dm", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ leadId, message: "Sent our order link!" }),
        }),
      );
      expect(leadDm.status).toBe(200);

      // 5) Social Studio publish -> graph.instagram.com
      const pubPost = await callApi(
        makeAuthRequest("https://selliboo.com.ng/api/social-content", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            action: "publish",
            targets: ["instagram"],
            mediaType: "image",
            mediaUrl: "https://cdn.example.com/sneakers.jpg",
            caption: "New Sneakers Arrival",
          }),
        }),
      );
      expect(pubPost.status).toBe(201);
      expect(
        recordedRequests.some(
          (r) => r.url === "https://graph.instagram.com/v21.0/2500888777/media",
        ),
      ).toBe(true);
      expect(
        recordedRequests.some(
          (r) => r.url === "https://graph.instagram.com/v21.0/2500888777/media_publish",
        ),
      ).toBe(true);

      // 6) Health & subscription check passes cleanly with zero Facebook Graph calls
      const healthRes = await callApi(
        makeAuthRequest("https://selliboo.com.ng/api/channels/health", { method: "POST" }),
      );
      expect(healthRes.status).toBe(200);
      const healthJson = (await healthRes.json()) as {
        channels: {
          instagram: { authProvider: string; linkedPageId?: string; health: { status: string } };
        };
      };
      expect(healthJson.channels.instagram.authProvider).toBe("instagram_login");
      expect(healthJson.channels.instagram.linkedPageId).toBeUndefined();
      expect(healthJson.channels.instagram.health.status).toBe("healthy");
      expect(
        recordedRequests.some((r) =>
          r.url.startsWith("https://graph.instagram.com/v21.0/2500888777/subscribed_apps"),
        ),
      ).toBe(true);
      expect(recordedRequests.some((r) => r.url.includes("graph.facebook.com"))).toBe(false);
    });

    it("polls container status and retries image publish on Media ID is not available (code 9007), and stops cleanly on ERROR status", async () => {
      vi.useFakeTimers();
      try {
        let publishAttempts = 0;
        let statusChecks = 0;
        globalThis.fetch = vi.fn(async (input) => {
          const url = String(input);
          if (url === "https://graph.facebook.com/v21.0/17841475602380796/media") {
            return new Response(JSON.stringify({ id: "ctr_img_9007" }), {
              status: 200,
              headers: { "content-type": "application/json" },
            });
          }
          if (url === "https://graph.facebook.com/v21.0/ctr_img_9007?fields=status_code,status") {
            statusChecks++;
            return new Response(
              JSON.stringify(
                statusChecks === 1 ? { status_code: "IN_PROGRESS" } : { status_code: "FINISHED" },
              ),
              { status: 200, headers: { "content-type": "application/json" } },
            );
          }
          if (url === "https://graph.facebook.com/v21.0/17841475602380796/media_publish") {
            publishAttempts++;
            if (publishAttempts === 1) {
              return new Response(
                JSON.stringify({
                  error: {
                    message: "Media ID is not available",
                    code: 9007,
                    error_subcode: 2207027,
                  },
                }),
                { status: 400, headers: { "content-type": "application/json" } },
              );
            }
            return new Response(JSON.stringify({ id: "ig_post_published_9007" }), {
              status: 200,
              headers: { "content-type": "application/json" },
            });
          }
          throw new Error(`Unexpected fetch: ${url}`);
        });

        const adapter = createInstagramAdapter({
          connected: true,
          authProvider: "meta",
          accountId: "17841475602380796",
          handle: "official_selliboo",
          accessToken: "page_tok_9007",
          updatedAt: new Date().toISOString(),
        });

        const pubPromise = adapter.publishMedia({
          caption: "Your way to easy sales",
          mediaType: "image",
          mediaUrls: ["https://cdn.example.com/promo.jpg"],
        });
        await vi.runAllTimersAsync();
        const res = await pubPromise;

        expect(res.ok).toBe(true);
        expect(res.remotePostId).toBe("ig_post_published_9007");
        expect(statusChecks).toBe(2);
        expect(publishAttempts).toBe(2);

        // Now verify ERROR container status stops immediately with a helpful message
        let errorPublishCalls = 0;
        globalThis.fetch = vi.fn(async (input) => {
          const url = String(input);
          if (url.endsWith("/media")) {
            return new Response(JSON.stringify({ id: "ctr_img_bad" }), {
              status: 200,
              headers: { "content-type": "application/json" },
            });
          }
          if (url.includes("/ctr_img_bad?fields=status_code,status")) {
            return new Response(
              JSON.stringify({
                status_code: "ERROR",
                status: "Error: Image format not supported (2207023)",
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            );
          }
          if (url.endsWith("/media_publish")) {
            errorPublishCalls++;
            return new Response(
              JSON.stringify({
                error: { message: "Media ID is not available", code: 9007 },
              }),
              { status: 400, headers: { "content-type": "application/json" } },
            );
          }
          throw new Error(`Unexpected fetch: ${url}`);
        });

        const errPromise = adapter.publishMedia({
          caption: "Bad webp",
          mediaType: "image",
          mediaUrls: ["https://cdn.example.com/promo.webp"],
        });
        await vi.runAllTimersAsync();
        const errRes = await errPromise;

        expect(errRes.ok).toBe(false);
        expect(errorPublishCalls).toBe(1);
        expect(errRes.error).toContain("Image format not supported");
        expect(errRes.error).toContain("JPEG or PNG");

        // Verify pure IN_PROGRESS timeout explains waiting & retrying rather than blaming file format
        globalThis.fetch = vi.fn(async (input) => {
          const url = String(input);
          if (url.endsWith("/media")) {
            return new Response(JSON.stringify({ id: "ctr_img_slow" }), {
              status: 200,
              headers: { "content-type": "application/json" },
            });
          }
          if (url.includes("/ctr_img_slow?fields=status_code,status")) {
            return new Response(JSON.stringify({ status_code: "IN_PROGRESS" }), {
              status: 200,
              headers: { "content-type": "application/json" },
            });
          }
          if (url.endsWith("/media_publish")) {
            return new Response(
              JSON.stringify({
                error: {
                  message: "Media ID is not available",
                  error_user_msg: "The media is not ready for publishing, please wait for a moment",
                  code: 9007,
                  error_subcode: 2207027,
                },
              }),
              { status: 400, headers: { "content-type": "application/json" } },
            );
          }
          throw new Error(`Unexpected fetch: ${url}`);
        });

        const slowPromise = adapter.publishMedia({
          caption: "Slow processing",
          mediaType: "image",
          mediaUrls: ["https://cdn.example.com/slow.jpg"],
        });
        await vi.runAllTimersAsync();
        const slowRes = await slowPromise;
        expect(slowRes.ok).toBe(false);
        expect(slowRes.error).toContain("still processing this media");
        expect(slowRes.error).not.toContain("aspect ratio");
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe("P02.4 — Social Leads Public Reply Encoding, Private Reply Fallbacks & Honest Error Handling", () => {
    it("sends form-urlencoded bodies on Instagram replyToComment and retries linkedPageId / accountId / recipientId for Private Replies", async () => {
      const now = new Date().toISOString();
      const recorded: Array<{ url: string; contentType: string; body: string }> = [];

      globalThis.fetch = vi.fn(async (input, init) => {
        const url = typeof input === "string" ? input : input.toString();
        const headers = new Headers(init?.headers);
        const contentType = headers.get("content-type") || "";
        const body = typeof init?.body === "string" ? init.body : "";
        recorded.push({ url, contentType, body });

        if (url.endsWith("/cmt_enc_1/replies") || url.endsWith("/cmt_enc_2/replies")) {
          return new Response(JSON.stringify({ id: "ig_reply_form_1" }), { status: 200 });
        }

        // Meta FB Login adapter: /{igAccountId}/messages fails, linkedPageId /{pageId}/messages succeeds
        if (url === `https://graph.facebook.com/${META_GRAPH_API_VERSION}/ig_fb_1/messages`) {
          return new Response(
            JSON.stringify({
              error: { code: 100, message: "Unsupported post request on IG ID for Private Reply" },
            }),
            { status: 400 },
          );
        }
        if (url === `https://graph.facebook.com/${META_GRAPH_API_VERSION}/pg_fb_1/messages`) {
          return new Response(
            JSON.stringify({ recipient_id: "igsid_fb_1", message_id: "mid_page_fallback" }),
            { status: 200 },
          );
        }

        // Direct IG Login adapter: comment_id expired (2534025), falls back to { id: recipientId }
        if (url.includes("graph.instagram.com") && body.includes("comment_id")) {
          return new Response(
            JSON.stringify({
              error: {
                code: 100,
                error_subcode: 2534025,
                message: "Cannot reply to comment outside 7-day window",
              },
            }),
            { status: 400 },
          );
        }
        if (
          url === `https://graph.instagram.com/${META_GRAPH_API_VERSION}/me/messages` &&
          body.includes("igsid_dir_fallback")
        ) {
          return new Response(
            JSON.stringify({ recipient_id: "igsid_dir_fallback", message_id: "mid_igsid_1" }),
            { status: 200 },
          );
        }

        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }) as typeof fetch;

      const fbAdapter = createInstagramAdapter({
        connected: true,
        connectionMode: "oauth",
        authProvider: "meta",
        accountId: "ig_fb_1",
        linkedPageId: "pg_fb_1",
        handle: "fb.shop",
        accessToken: "EAA_FB_PAGE_TOK",
        grantedScopes: [...FACEBOOK_LOGIN_INSTAGRAM_SCOPES],
        updatedAt: now,
      });

      const pubFb = await fbAdapter.replyToComment({
        commentId: "cmt_enc_1",
        message: "Check DM!",
      });
      expect(pubFb.ok).toBe(true);
      expect(recorded[0]!.contentType).toContain("application/x-www-form-urlencoded");
      expect(new URLSearchParams(recorded[0]!.body).get("message")).toBe("Check DM!");

      const dmFb = await fbAdapter.sendDirectMessage({
        commentId: "cmt_enc_1",
        text: "Hello via Page fallback",
      });
      expect(dmFb.ok).toBe(true);
      expect(dmFb.endpointUsed).toBe(
        `https://graph.facebook.com/${META_GRAPH_API_VERSION}/pg_fb_1/messages`,
      );

      const directAdapter = createInstagramAdapter({
        connected: true,
        connectionMode: "oauth",
        authProvider: "instagram_login",
        accountId: "ig_dir_1",
        handle: "dir.shop",
        accessToken: "IGAA_DIR_TOK",
        grantedScopes: [...DIRECT_INSTAGRAM_LOGIN_SCOPES],
        updatedAt: now,
      });

      const pubDir = await directAdapter.replyToComment({
        commentId: "cmt_enc_2",
        message: "DM sent!",
      });
      expect(pubDir.ok).toBe(true);
      expect(recorded.find((r) => r.url.endsWith("/cmt_enc_2/replies"))?.contentType).toContain(
        "application/x-www-form-urlencoded",
      );

      const dmDir = await directAdapter.sendDirectMessage({
        commentId: "cmt_enc_2",
        recipientId: "igsid_dir_fallback",
        text: "Hi! Following up in DM",
      });
      expect(dmDir.ok).toBe(true);
      expect(dmDir.messageId).toBe("mid_igsid_1");
    });

    it("never marks Social Leads as sent when Meta delivery fails and persists manual fallback only when manualConfirm is true", async () => {
      const userId = `p02-honest-err-${crypto.randomUUID().slice(0, 6)}`;
      const authFetch = mockSupabaseAuth(userId);
      const now = new Date().toISOString();

      await upsertTenantChannels(userId, () => ({
        userId,
        instagram: {
          connected: true,
          connectionMode: "oauth",
          authProvider: "instagram_login",
          accountId: "ig_honest_1",
          handle: "honest.shop",
          accessToken: "IGAA_HONEST_TOK",
          grantedScopes: [...DIRECT_INSTAGRAM_LOGIN_SCOPES],
          updatedAt: now,
        },
      }));

      await updateTenantSocialLeadsWorkspace(userId, (cur) => ({
        ...cur,
        leads: [
          {
            id: "lead_honest_1",
            userId,
            platform: "instagram",
            postId: "post_honest_1",
            postCaption: "Ankara Tote",
            commentId: "cmt_honest_1",
            commenterHandle: "@buyer_honest",
            commenterName: "Buyer Honest",
            commenterId: "igsid_buyer_honest",
            commentText: "How much?",
            intentCategory: "price",
            secondaryCategories: [],
            matchedKeywords: ["how much"],
            confidence: "high",
            status: "pending",
            createdAt: now,
            updatedAt: now,
          },
        ],
      }));

      globalThis.fetch = vi.fn(async (input) => {
        const url = typeof input === "string" ? input : input.toString();
        const mocked = authFetch(url);
        if (mocked) return mocked;
        if (url.includes("/cmt_honest_1/replies")) {
          return new Response(
            JSON.stringify({ error: { code: 100, message: "Comment has been deleted" } }),
            { status: 400 },
          );
        }
        return new Response(
          JSON.stringify({
            error: {
              code: 10,
              error_subcode: 2534041,
              message: "User cannot receive message because connected tools setting is disabled",
            },
          }),
          { status: 400 },
        );
      }) as typeof fetch;

      const failedPub = await callApi(
        makeAuthRequest("https://selliboo.com.ng/api/social-leads/reply-public", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ leadId: "lead_honest_1", message: "Check DM!" }),
        }),
      );
      expect(failedPub.status).toBe(400);
      const failedPubJson = (await failedPub.json()) as {
        delivered: boolean;
        canSaveManualFallback: boolean;
        error: string;
      };
      expect(failedPubJson.delivered).toBe(false);
      expect(failedPubJson.canSaveManualFallback).toBe(true);

      const failedDm = await callApi(
        makeAuthRequest("https://selliboo.com.ng/api/social-leads/reply-dm", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ leadId: "lead_honest_1", message: "Price is 15,000 NGN" }),
        }),
      );
      expect(failedDm.status).toBe(400);
      const failedDmJson = (await failedDm.json()) as {
        delivered: boolean;
        canSaveManualFallback: boolean;
        remedialAction?: string;
      };
      expect(failedDmJson.delivered).toBe(false);
      expect(failedDmJson.canSaveManualFallback).toBe(true);
      expect(failedDmJson.remedialAction).toContain("Connected Tools");

      // Lead status must STILL be "pending" (never falsely marked "replied_dm")
      const afterFail = await getTenantSocialLeadsWorkspace(userId);
      expect(afterFail.leads[0]?.status).toBe("pending");
      expect(afterFail.leads[0]?.dmReplyText).toBeUndefined();
      expect(afterFail.leads[0]?.publicReplyText).toBeUndefined();

      // Explicit manualConfirm logs it honestly under instagram_manual
      const manualDm = await callApi(
        makeAuthRequest("https://selliboo.com.ng/api/social-leads/reply-dm", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            leadId: "lead_honest_1",
            message: "Price is 15,000 NGN",
            manualConfirm: true,
          }),
        }),
      );
      expect(manualDm.status).toBe(200);
      const manualDmJson = (await manualDm.json()) as {
        delivered: boolean;
        provider: string;
        lead: { status: string; dmDeliveryProvider?: string };
      };
      expect(manualDmJson.delivered).toBe(false);
      expect(manualDmJson.provider).toBe("instagram_manual");
      expect(manualDmJson.lead.status).toBe("replied_dm");
      expect(manualDmJson.lead.dmDeliveryProvider).toBe("instagram_manual");
    });

    it("loads live comment thread & trend via /api/social-leads/thread, records replyHistory, and routes follow-up DMs via recipientId", async () => {
      const userId = `p02-thread-${crypto.randomUUID().slice(0, 6)}`;
      const authFetch = mockSupabaseAuth(userId);
      const now = new Date().toISOString();

      await upsertTenantChannels(userId, () => ({
        userId,
        instagram: {
          connected: true,
          connectionMode: "oauth",
          authProvider: "instagram_login",
          accountId: "ig_thread_1",
          handle: "thread.shop",
          accessToken: "IGAA_THREAD_TOK",
          grantedScopes: [...DIRECT_INSTAGRAM_LOGIN_SCOPES],
          updatedAt: now,
        },
      }));

      await saveTenantExternalContact(userId, "Instagram", "@repeat_buyer", "igsid_repeat_77");

      await updateTenantSocialLeadsWorkspace(userId, (cur) => ({
        ...cur,
        leads: [
          {
            id: "lead_th_1",
            userId,
            platform: "instagram",
            postId: "post_th_99",
            postCaption: "Silk Boubou Set",
            commentId: "cmt_th_1",
            commenterHandle: "@repeat_buyer",
            commenterName: "Repeat Buyer",
            commentText: "How much for medium?",
            intentCategory: "price",
            secondaryCategories: ["stock_size"],
            matchedKeywords: ["how much", "medium"],
            confidence: "high",
            status: "pending",
            createdAt: now,
            updatedAt: now,
          },
          {
            id: "lead_th_2",
            userId,
            platform: "instagram",
            postId: "post_th_99",
            postCaption: "Silk Boubou Set",
            commentId: "cmt_th_2",
            commenterHandle: "@other_buyer",
            commenterName: "Other Buyer",
            commentText: "Do you deliver to Abuja?",
            intentCategory: "delivery",
            secondaryCategories: [],
            matchedKeywords: ["deliver"],
            confidence: "high",
            status: "pending",
            createdAt: now,
            updatedAt: now,
          },
        ],
      }));

      const dmBodies: Array<{ recipient?: { comment_id?: string; id?: string } }> = [];
      globalThis.fetch = vi.fn(async (input, init) => {
        const url = typeof input === "string" ? input : input.toString();
        const mocked = authFetch(url);
        if (mocked) return mocked;

        const method = (init?.method ?? "GET").toUpperCase();
        if (url.includes("/cmt_th_1/replies") && method === "GET") {
          return new Response(
            JSON.stringify({
              data: [
                {
                  id: "live_rep_1",
                  text: "Yes medium is in stock, check your DM!",
                  timestamp: now,
                  from: { id: "ig_thread_1", username: "thread.shop" },
                },
              ],
            }),
            { status: 200 },
          );
        }
        if (url.includes("/cmt_th_1/replies") && method === "POST") {
          return new Response(JSON.stringify({ id: "pub_rep_901" }), { status: 200 });
        }
        if (url.includes("/me/messages") && method === "POST") {
          const parsed = JSON.parse(String(init?.body ?? "{}")) as {
            recipient?: { comment_id?: string; id?: string };
          };
          dmBodies.push(parsed);
          return new Response(
            JSON.stringify({
              recipient_id: "igsid_repeat_77",
              message_id: `dm_msg_${dmBodies.length}`,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }) as typeof fetch;

      // 1) Public reply persists publicReplyId + replyHistory
      const pubRes = await callApi(
        makeAuthRequest("https://selliboo.com.ng/api/social-leads/reply-public", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ leadId: "lead_th_1", message: "Sent you a DM!" }),
        }),
      );
      expect(pubRes.status).toBe(200);
      const pubJson = (await pubRes.json()) as {
        messageId?: string;
        lead: {
          publicReplyId?: string;
          replyHistory?: Array<{ kind: string; remoteMessageId?: string }>;
        };
      };
      expect(pubJson.messageId).toBe("pub_rep_901");
      expect(pubJson.lead.publicReplyId).toBe("pub_rep_901");
      expect(pubJson.lead.replyHistory).toHaveLength(1);

      // 2) First DM uses comment_id Private Reply, saves dmMessageId & commenterId
      const firstDm = await callApi(
        makeAuthRequest("https://selliboo.com.ng/api/social-leads/reply-dm", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ leadId: "lead_th_1", message: "It is 22,000 NGN." }),
        }),
      );
      expect(firstDm.status).toBe(200);
      expect(dmBodies[0]?.recipient).toEqual({ comment_id: "cmt_th_1" });

      // 3) Follow-up DM prefers recipient.id directly instead of retrying comment_id Private Reply
      const followUpDm = await callApi(
        makeAuthRequest("https://selliboo.com.ng/api/social-leads/reply-dm", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ leadId: "lead_th_1", message: "Still available in medium!" }),
        }),
      );
      expect(followUpDm.status).toBe(200);
      expect(dmBodies[1]?.recipient).toEqual({ id: "igsid_repeat_77" });

      // 4) Thread endpoint returns live replies, 3-entry chronological replyHistory, postTrend & readiness
      const threadRes = await callApi(
        makeAuthRequest("https://selliboo.com.ng/api/social-leads/thread?leadId=lead_th_1"),
      );
      expect(threadRes.status).toBe(200);
      const threadJson = (await threadRes.json()) as {
        liveReplies: Array<{ id: string; isOwnAccount: boolean }>;
        replyHistory: Array<{ kind: string; remoteMessageId?: string }>;
        relatedPostLeads: Array<{ id: string }>;
        postTrend: {
          totalLeads: number;
          pendingCount: number;
          repliedCount: number;
          categoryBreakdown: { price: number; delivery: number };
        };
        deliveryReadiness: {
          channelConnected: boolean;
          canAutoPublicReply: boolean;
          canAutoPrivateDm: boolean;
          hasRecipientId: boolean;
        };
      };
      expect(threadJson.liveReplies).toHaveLength(1);
      expect(threadJson.liveReplies[0]?.isOwnAccount).toBe(true);
      expect(threadJson.replyHistory).toHaveLength(3);
      expect(threadJson.replyHistory[2]?.remoteMessageId).toBe("dm_msg_2");
      expect(threadJson.relatedPostLeads.map((l) => l.id)).toEqual(["lead_th_2"]);
      expect(threadJson.postTrend.totalLeads).toBe(2);
      expect(threadJson.postTrend.pendingCount).toBe(1);
      expect(threadJson.postTrend.repliedCount).toBe(1);
      expect(threadJson.postTrend.categoryBreakdown.price).toBe(1);
      expect(threadJson.postTrend.categoryBreakdown.delivery).toBe(1);
      expect(threadJson.deliveryReadiness).toMatchObject({
        channelConnected: true,
        canAutoPublicReply: true,
        canAutoPrivateDm: true,
        hasRecipientId: true,
      });

      // 5) Add an older post whose lead just received an action and verify GET /api/social-leads puts it first
      await updateTenantSocialLeadsWorkspace(userId, (cur) => ({
        ...cur,
        leads: [
          ...cur.leads,
          {
            id: "lead_older_acted",
            userId,
            platform: "instagram",
            postId: "post_older_acted",
            postCaption: "Older Post Recently Acted",
            commentId: "cmt_older_1",
            commenterHandle: "@vip_buyer",
            commenterName: "VIP Buyer",
            commentText: "How much?",
            intentCategory: "price",
            secondaryCategories: [],
            matchedKeywords: ["how much"],
            confidence: "high",
            status: "replied_dm",
            createdAt: "2025-01-01T10:00:00.000Z",
            repliedAt: new Date(Date.now() + 60_000).toISOString(),
            updatedAt: new Date(Date.now() + 60_000).toISOString(),
          },
        ],
      }));

      const workspaceRes = await callApi(
        makeAuthRequest("https://selliboo.com.ng/api/social-leads"),
      );
      expect(workspaceRes.status).toBe(200);
      const workspaceJson = (await workspaceRes.json()) as {
        posts: Array<{ postId: string }>;
        leads: Array<{ id: string }>;
      };
      expect(workspaceJson.posts.map((p) => p.postId)).toEqual(["post_older_acted", "post_th_99"]);
      expect(workspaceJson.leads[0]?.id).toBe("lead_older_acted");
    });
  });
});
