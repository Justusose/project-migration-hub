import crypto from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ALLOWLISTED_SCOPES_BY_CONFIG,
  DASHBOARD_FEATURE_NAMES,
  EXCLUDED_META_SCOPES,
  META_GRAPH_API_VERSION,
  MetaScopeValidationError,
  checkMetaCapabilityAccess,
  evaluateMetaChannelCapabilitySnapshot,
  parseValidatedMetaScopes,
  resolveScopesForCapabilities,
} from "../lib/meta-permissions";
import { handleApiRequest } from "../server/api.server";
import {
  resolveValidatedInstagramEnvScopes,
  resolveValidatedMetaEnvScopes,
} from "../server/meta-permissions.server";
import {
  addPendingInquiry,
  getTenantChannels,
  upsertTenantChannels,
} from "../server/storefront-store.server";

const originalFetch = globalThis.fetch;
const ENV_KEYS_TO_RESTORE = [
  "META_APP_ID",
  "META_APP_SECRET",
  "META_REDIRECT_URI",
  "META_CONFIG_ID",
  "META_INSTAGRAM_CONFIG_ID",
  "META_SCOPES",
  "META_ALL_SCOPES",
  "META_FACEBOOK_SCOPES",
  "META_PAGE_SCOPES",
  "META_INSTAGRAM_SCOPES",
  "META_WHATSAPP_SCOPES",
  "INSTAGRAM_APP_ID",
  "INSTAGRAM_APP_SECRET",
  "INSTAGRAM_SCOPES",
  "SESSION_SECRET",
] as const;

const savedEnv: Record<string, string | undefined> = Object.fromEntries(
  ENV_KEYS_TO_RESTORE.map((k) => [k, process.env[k]]),
);

afterEach(() => {
  globalThis.fetch = originalFetch;
  for (const k of ENV_KEYS_TO_RESTORE) {
    if (savedEnv[k] === undefined) {
      delete process.env[k];
    } else {
      process.env[k] = savedEnv[k];
    }
  }
  vi.restoreAllMocks();
});

function mockAuthAndSupabase(userId: string) {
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

describe("Meta OAuth Enterprise Capability & Permission Registry (P01)", () => {
  describe("P01.1 — Unit & Validation Gates", () => {
    it("emits exact allowlisted scope sets per channel and selective capabilities with dependency closure", () => {
      expect(resolveScopesForCapabilities("facebook")).toEqual([
        "pages_show_list",
        "pages_read_engagement",
        "pages_messaging",
        "pages_manage_metadata",
        "pages_manage_posts",
        "pages_read_user_content",
        "pages_manage_engagement",
      ]);

      // Minimal connection pair only
      expect(resolveScopesForCapabilities("facebook", ["fb_connect"])).toEqual([
        "pages_show_list",
        "pages_read_engagement",
      ]);

      // Comments reply automatically brings fb_connect + fb_comments_read
      expect(resolveScopesForCapabilities("facebook", ["fb_comments_reply"])).toEqual([
        "pages_show_list",
        "pages_read_engagement",
        "pages_read_user_content",
        "pages_manage_engagement",
      ]);

      expect(resolveScopesForCapabilities("instagram")).toEqual([
        "instagram_basic",
        "instagram_manage_messages",
        "instagram_manage_comments",
        "instagram_content_publish",
        "pages_show_list",
        "pages_read_engagement",
        "business_management",
      ]);
      expect(
        resolveScopesForCapabilities("instagram", [
          "ig_fb_connect",
          "ig_fb_messaging",
          "ig_fb_comments",
          "ig_fb_publishing",
          "ig_fb_insights",
        ]),
      ).toEqual(ALLOWLISTED_SCOPES_BY_CONFIG.instagram);
      expect(resolveScopesForCapabilities("whatsapp")).toEqual(
        ALLOWLISTED_SCOPES_BY_CONFIG.whatsapp,
      );
      expect(resolveScopesForCapabilities("instagram_login")).toEqual([
        "instagram_business_basic",
        "instagram_business_manage_messages",
        "instagram_business_manage_comments",
        "instagram_business_content_publish",
      ]);
      expect(
        resolveScopesForCapabilities("instagram_login", [
          "ig_direct_connect",
          "ig_direct_messaging",
          "ig_direct_comments",
          "ig_direct_publishing",
          "ig_direct_insights",
        ]),
      ).toEqual(ALLOWLISTED_SCOPES_BY_CONFIG.instagram_login);
      expect(resolveScopesForCapabilities("all")).not.toContain("instagram_manage_insights");
      expect(resolveScopesForCapabilities("all")).not.toContain("instagram_business_basic");
    });

    it("trims, deduplicates, and strictly rejects unknown scopes, dashboard features, and cross-provider mixes", () => {
      const cleaned = parseValidatedMetaScopes({
        configKey: "facebook",
        rawValue:
          "  pages_show_list , pages_read_engagement, pages_show_list ; pages_read_user_content\npages_manage_posts ",
      });
      expect(cleaned).toEqual([
        "pages_show_list",
        "pages_read_engagement",
        "pages_read_user_content",
        "pages_manage_posts",
      ]);

      // Reject unknown scope token
      try {
        parseValidatedMetaScopes({
          configKey: "facebook",
          rawValue: "pages_show_list, totally_made_up_scope",
        });
        throw new Error("Expected unknown scope error");
      } catch (err) {
        expect(err).toBeInstanceOf(MetaScopeValidationError);
        expect((err as MetaScopeValidationError).code).toBe("unknown_scope");
        expect((err as MetaScopeValidationError).invalidTokens).toContain("totally_made_up_scope");
      }

      // Reject Dashboard Feature names (must never appear in OAuth scope=)
      for (const feat of DASHBOARD_FEATURE_NAMES) {
        expect(() =>
          parseValidatedMetaScopes({
            configKey: "facebook",
            rawValue: `pages_show_list, ${feat}`,
          }),
        ).toThrow(/Excluded Meta Dashboard feature/i);
      }

      // Reject explicitly excluded scopes (branded content, creator marketplace, personal user_*, email)
      for (const excluded of EXCLUDED_META_SCOPES) {
        expect(resolveScopesForCapabilities("all")).not.toContain(excluded);
        expect(() =>
          parseValidatedMetaScopes({
            configKey: "all",
            rawValue: `pages_show_list, ${excluded}`,
          }),
        ).toThrow(/Excluded Meta scope/i);
      }

      // Reject mixing instagram_business_* into Facebook Login / Meta config
      try {
        parseValidatedMetaScopes({
          configKey: "all",
          rawValue: "pages_show_list, instagram_business_basic",
        });
        throw new Error("Expected cross_provider_scope error");
      } catch (err) {
        expect(err).toBeInstanceOf(MetaScopeValidationError);
        expect((err as MetaScopeValidationError).code).toBe("cross_provider_scope");
      }

      // Reject mixing Facebook pages_* scopes into Direct Instagram Login
      try {
        parseValidatedMetaScopes({
          configKey: "instagram_login",
          rawValue: "instagram_business_basic, pages_manage_posts",
        });
        throw new Error("Expected cross_provider_scope error for instagram_login");
      } catch (err) {
        expect(err).toBeInstanceOf(MetaScopeValidationError);
        expect((err as MetaScopeValidationError).code).toBe("cross_provider_scope");
      }
    });

    it("fails closed with HTTP 400 on /api/oauth/*/start if environment scope config is invalid", async () => {
      process.env["META_APP_ID"] = "2673130536451402";
      process.env["META_APP_SECRET"] = "meta_secret_p01";
      process.env["INSTAGRAM_APP_ID"] = "ig_app_12345";
      process.env["INSTAGRAM_APP_SECRET"] = "ig_secret_12345";
      process.env["SESSION_SECRET"] = "session_sec_p01";

      const baseMock = mockAuthAndSupabase("usr_p01_env_check");
      globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        return baseMock(url) ?? new Response("{}", { status: 404 });
      }) as typeof globalThis.fetch;

      process.env["META_FACEBOOK_SCOPES"] = "pages_show_list, Page Public Content Access";
      const badFbStart = await handleApiRequest(
        new Request("https://selliboo.com.ng/api/oauth/meta/start?channel=facebook", {
          headers: { Authorization: "Bearer tok_p01" },
        }),
      );
      expect(badFbStart?.status).toBe(400);
      const badFbJson = (await badFbStart!.json()) as { configured: boolean; code: string };
      expect(badFbJson.configured).toBe(false);
      expect(badFbJson.code).toBe("feature_not_oauth_scope");

      process.env["INSTAGRAM_SCOPES"] = "instagram_business_basic, pages_read_engagement";
      const badIgStart = await handleApiRequest(
        new Request("https://selliboo.com.ng/api/oauth/instagram/start", {
          headers: { Authorization: "Bearer tok_p01" },
        }),
      );
      expect(badIgStart?.status).toBe(400);
      const badIgJson = (await badIgStart!.json()) as { configured: boolean; code: string };
      expect(badIgJson.configured).toBe(false);
      expect(badIgJson.code).toBe("cross_provider_scope");

      delete process.env["META_FACEBOOK_SCOPES"];
      delete process.env["INSTAGRAM_SCOPES"];
      expect(resolveValidatedMetaEnvScopes("facebook", ["fb_comments_read"])).toEqual([
        "pages_show_list",
        "pages_read_engagement",
        "pages_read_user_content",
      ]);
      expect(resolveValidatedInstagramEnvScopes()).toEqual([
        "instagram_business_basic",
        "instagram_business_manage_messages",
        "instagram_business_manage_comments",
        "instagram_business_content_publish",
      ]);
    });
  });

  describe("P01.2 — Partial Grants, Revocation, Missing Page Tasks & Selective Route Blocking", () => {
    it("persists introspected grants/declines without leaking secrets, blocks only missing capabilities, and links to Settings", async () => {
      const uid = `usr_p01_partial_${crypto.randomUUID().slice(0, 6)}`;
      const fbPageId = `pg_partial_${crypto.randomUUID().slice(0, 6)}`;
      const igAccId = `178414${crypto.randomUUID().slice(0, 6)}`;

      process.env["META_APP_ID"] = "2673130536451402";
      process.env["META_APP_SECRET"] = "super_secret_meta_key_never_leak";
      process.env["SESSION_SECRET"] = "state_sig_p01";

      const fbSnapshot = evaluateMetaChannelCapabilitySnapshot({
        channel: "facebook",
        provider: "meta",
        assetId: fbPageId,
        assetName: "Lagos Couture",
        tokenStatus: "valid",
        grantedScopes: ["pages_show_list", "pages_read_engagement", "pages_read_user_content"],
        declinedScopes: ["pages_manage_posts", "pages_manage_engagement", "pages_messaging"],
        assetTasks: ["MANAGE", "CREATE_CONTENT", "MODERATE", "MESSAGING"],
      });

      const igSnapshot = evaluateMetaChannelCapabilitySnapshot({
        channel: "instagram",
        provider: "meta",
        assetId: igAccId,
        assetName: "lagos.couture",
        tokenStatus: "valid",
        grantedScopes: [
          "instagram_basic",
          "instagram_content_publish",
          "instagram_manage_comments",
          "instagram_manage_messages",
          "pages_show_list",
          "pages_read_engagement",
        ],
      });

      await upsertTenantChannels(uid, (cur) => ({
        ...cur,
        facebook: {
          connected: true,
          connectionMode: "oauth",
          pageId: fbPageId,
          pageName: "Lagos Couture",
          accessToken: "fb_secret_tok_do_not_expose",
          capabilitiesSnapshot: fbSnapshot,
          updatedAt: new Date().toISOString(),
        },
        instagram: {
          connected: true,
          connectionMode: "oauth",
          authProvider: "meta",
          accountId: igAccId,
          handle: "lagos.couture",
          accessToken: "ig_secret_tok_do_not_expose",
          capabilitiesSnapshot: igSnapshot,
          updatedAt: new Date().toISOString(),
        },
      }));

      // 1. Inspect GET /api/channels/permissions and guarantee zero secret leakage
      const baseMock = mockAuthAndSupabase(uid);
      globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        const reqMethod = (
          init?.method || (input instanceof Request ? input.method : "GET")
        ).toUpperCase();
        const base = baseMock(url);
        if (base) return base;

        // Seed a Social Lead on Facebook & Instagram for comment reply test (GET only so POST /media hits container creation below)
        if (
          reqMethod === "GET" &&
          url.startsWith(`https://graph.facebook.com/${META_GRAPH_API_VERSION}/${igAccId}/media`)
        ) {
          return new Response(JSON.stringify({ data: [] }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (
          url.startsWith(`https://graph.facebook.com/${META_GRAPH_API_VERSION}/${fbPageId}/posts`)
        ) {
          return new Response(
            JSON.stringify({
              data: [
                {
                  id: `${fbPageId}_post_1`,
                  message: "Silk Gown Promo",
                  created_time: "2026-12-03T10:00:00Z",
                },
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (
          url.startsWith(
            `https://graph.facebook.com/${META_GRAPH_API_VERSION}/${fbPageId}_post_1/comments`,
          )
        ) {
          return new Response(
            JSON.stringify({
              data: [
                {
                  id: "fb_c_p01_1",
                  message: "How much please?",
                  from: { id: "fb_buyer_99", name: "Chiamaka" },
                },
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        // IG media container + publish succeeds even while FB publishing is blocked!
        if (url === `https://graph.facebook.com/${META_GRAPH_API_VERSION}/${igAccId}/media`) {
          return new Response(JSON.stringify({ id: "ig_creation_1" }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (
          url === `https://graph.facebook.com/${META_GRAPH_API_VERSION}/${igAccId}/media_publish`
        ) {
          return new Response(JSON.stringify({ id: "ig_published_999" }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        throw new Error(`Unexpected fetch in partial grant test: ${url}`);
      }) as typeof globalThis.fetch;

      const permRes = await handleApiRequest(
        new Request("https://selliboo.com.ng/api/channels/permissions", {
          headers: { Authorization: "Bearer tok_p01_partial" },
        }),
      );
      expect(permRes?.status).toBe(200);
      const permText = await permRes!.text();
      expect(permText).not.toContain("fb_secret_tok_do_not_expose");
      expect(permText).not.toContain("ig_secret_tok_do_not_expose");
      expect(permText).not.toContain("super_secret_meta_key_never_leak");

      const permJson = JSON.parse(permText) as {
        channels: {
          facebook: {
            capabilitiesSnapshot: {
              declinedScopes: string[];
              capabilities: Record<string, { status: string }>;
            };
          };
        };
      };
      expect(permJson.channels.facebook.capabilitiesSnapshot.declinedScopes).toContain(
        "pages_manage_posts",
      );
      expect(
        permJson.channels.facebook.capabilitiesSnapshot.capabilities["fb_comments_read"]?.status,
      ).toBe("granted");
      expect(
        permJson.channels.facebook.capabilitiesSnapshot.capabilities["fb_publishing"]?.status,
      ).toBe("declined");

      // 2. Multi-target publish blocks ONLY Facebook (`pages_manage_posts` declined) while IG succeeds
      const pubRes = await handleApiRequest(
        new Request("https://selliboo.com.ng/api/social-content", {
          method: "POST",
          headers: {
            Authorization: "Bearer tok_p01_partial",
            "content-type": "application/json",
          },
          body: JSON.stringify({
            action: "publish",
            caption: "New lace boubou in stock",
            mediaType: "image",
            mediaUrl: "https://cdn.selliboo.example/dress.jpg",
            targets: ["facebook", "instagram"],
          }),
        }),
      );
      expect(pubRes?.status).toBe(201);
      const pubJson = (await pubRes!.json()) as {
        item: {
          status: string;
          channelResults: Record<
            string,
            {
              status: string;
              code?: string;
              missingPermissions?: string[];
              reconnectUrl?: string;
              remotePostId?: string;
            }
          >;
        };
      };
      expect(pubJson.item.status).toBe("partial");
      expect(pubJson.item.channelResults["instagram"]?.status).toBe("published");
      expect(pubJson.item.channelResults["instagram"]?.remotePostId).toBe("ig_published_999");
      expect(pubJson.item.channelResults["facebook"]?.status).toBe("failed");
      expect(pubJson.item.channelResults["facebook"]?.code).toBe("meta_permission_declined");
      expect(pubJson.item.channelResults["facebook"]?.reconnectUrl).toContain(
        "/settings?tab=channels&permissions=facebook",
      );

      // 3. Social Leads sync WORKS on Facebook because `pages_read_user_content` WAS granted
      const syncRes = await handleApiRequest(
        new Request("https://selliboo.com.ng/api/social-leads?sync=1", {
          headers: { Authorization: "Bearer tok_p01_partial" },
        }),
      );
      expect(syncRes?.status).toBe(200);
      const syncJson = (await syncRes!.json()) as {
        leads: Array<{ id: string; commentId: string }>;
      };
      const fbLead = syncJson.leads.find((l) => l.commentId === "fb_c_p01_1");
      expect(fbLead).toBeDefined();

      // 4. Replying publicly on that Facebook lead is BLOCKED with 403 (`pages_manage_engagement` declined)
      const pubReplyRes = await handleApiRequest(
        new Request("https://selliboo.com.ng/api/social-leads/reply-public", {
          method: "POST",
          headers: {
            Authorization: "Bearer tok_p01_partial",
            "content-type": "application/json",
          },
          body: JSON.stringify({
            leadId: fbLead!.id,
            message: "Sent you a DM!",
          }),
        }),
      );
      expect(pubReplyRes?.status).toBe(403);
      const pubReplyJson = (await pubReplyRes!.json()) as {
        code: string;
        declinedPermissions: string[];
        reconnectUrl: string;
      };
      expect(pubReplyJson.code).toBe("meta_permission_declined");
      expect(pubReplyJson.declinedPermissions).toContain("pages_manage_engagement");
      expect(pubReplyJson.reconnectUrl).toContain("capabilities=fb_comments_reply");

      // 5. Inbox reply on Facebook is BLOCKED with 403 (`pages_messaging` declined)
      const inboxReplyRes = await handleApiRequest(
        new Request("https://selliboo.com.ng/api/channels/reply", {
          method: "POST",
          headers: {
            Authorization: "Bearer tok_p01_partial",
            "content-type": "application/json",
          },
          body: JSON.stringify({
            channel: "Facebook",
            customerName: "Chiamaka",
            message: "Hi!",
          }),
        }),
      );
      expect(inboxReplyRes?.status).toBe(403);
      const inboxReplyJson = (await inboxReplyRes!.json()) as {
        code: string;
        reconnectUrl: string;
      };
      expect(inboxReplyJson.code).toBe("meta_permission_declined");
      expect(inboxReplyJson.reconnectUrl).toContain("capabilities=fb_messaging");
    });

    it("detects missing Facebook Page CREATE_CONTENT task and revoked/expired token health honestly without inventing healthy", async () => {
      const uid = `usr_p01_revoked_${crypto.randomUUID().slice(0, 6)}`;
      const fbPageId = `pg_revoked_${crypto.randomUUID().slice(0, 6)}`;

      // Verify Page task check blocks publishing when CREATE_CONTENT/MANAGE absent
      const taskMissingSnap = evaluateMetaChannelCapabilitySnapshot({
        channel: "facebook",
        provider: "meta",
        assetId: fbPageId,
        assetName: "Task Restricted Page",
        tokenStatus: "valid",
        grantedScopes: ["pages_show_list", "pages_read_engagement", "pages_manage_posts"],
        assetTasks: ["ANALYZE", "MODERATE"],
      });
      const taskGate = checkMetaCapabilityAccess({
        snapshot: taskMissingSnap,
        channel: "facebook",
        capability: "fb_publishing",
      });
      expect(taskGate.allowed).toBe(false);
      if (!taskGate.allowed) {
        expect(taskGate.details.code).toBe("meta_task_missing");
        expect(taskGate.details.missingTasks).toEqual(["MANAGE", "CREATE_CONTENT"]);
      }

      process.env["META_APP_ID"] = "2673130536451402";
      process.env["META_APP_SECRET"] = "meta_sec_revoked";
      await upsertTenantChannels(uid, (cur) => ({
        ...cur,
        facebook: {
          connected: true,
          connectionMode: "oauth",
          pageId: fbPageId,
          pageName: "Revoked Shop Page",
          accessToken: "revoked_tok_190",
          updatedAt: new Date().toISOString(),
        },
      }));

      const baseMock = mockAuthAndSupabase(uid);
      globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        const base = baseMock(url);
        if (base) return base;

        if (url.includes("/me/permissions")) {
          return new Response(
            JSON.stringify({
              error: {
                code: 190,
                error_subcode: 458,
                message: "Error validating access token: The user has not authorized application.",
              },
            }),
            { status: 400, headers: { "content-type": "application/json" } },
          );
        }
        if (url.includes("/debug_token")) {
          return new Response(
            JSON.stringify({
              data: {
                is_valid: false,
                error: {
                  code: 190,
                  subcode: 458,
                  message: "The user has not authorized application.",
                },
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (url.includes(`${fbPageId}?fields=id,tasks`)) {
          return new Response(JSON.stringify({ error: { code: 190, message: "Invalid token" } }), {
            status: 400,
            headers: { "content-type": "application/json" },
          });
        }
        if (url.includes(`${fbPageId}?fields=name`)) {
          return new Response(
            JSON.stringify({ error: { code: 190, error_subcode: 458, message: "Token revoked" } }),
            { status: 400, headers: { "content-type": "application/json" } },
          );
        }
        throw new Error(`Unexpected fetch in revocation test: ${url}`);
      }) as typeof globalThis.fetch;

      const healthRes = await handleApiRequest(
        new Request("https://selliboo.com.ng/api/channels/health", {
          method: "POST",
          headers: { Authorization: "Bearer tok_revoked" },
        }),
      );
      expect(healthRes?.status).toBe(200);
      const healthJson = (await healthRes!.json()) as {
        channels: {
          facebook: {
            health: { status: string; detail: string };
            capabilitiesSnapshot: { tokenStatus: string };
          };
        };
      };
      expect(healthJson.channels.facebook.health.status).toBe("error");
      expect(healthJson.channels.facebook.capabilitiesSnapshot.tokenStatus).toBe("revoked");

      // Further publishing attempts are immediately rejected cleanly without calling Graph API
      const blockedPubRes = await handleApiRequest(
        new Request("https://selliboo.com.ng/api/social-content", {
          method: "POST",
          headers: {
            Authorization: "Bearer tok_revoked",
            "content-type": "application/json",
          },
          body: JSON.stringify({
            action: "publish",
            caption: "Should block cleanly",
            mediaType: "text",
            targets: ["facebook"],
          }),
        }),
      );
      expect(blockedPubRes?.status).toBe(403);
      const blockedJson = (await blockedPubRes!.json()) as { code: string; reconnectUrl: string };
      expect(blockedJson.code).toBe("meta_token_revoked");
      expect(blockedJson.reconnectUrl).toContain("permissions=facebook");
    });
  });

  describe("P01.3 — Live Authorized Merchant Contract E2E (FB + IG + WA + Rerequest)", () => {
    it("connects with exact allowlisted scopes, persists snapshot + remote IDs, reads/publishes/replies on FB & WA", async () => {
      const uid = `usr_p01_e2e_${crypto.randomUUID().slice(0, 6)}`;
      const fbPageId = "105566778899";
      const igAccId = "17841455667788";
      const wabaId = "334455667788";
      const waPhoneId = "445566778899";

      process.env["META_APP_ID"] = "2673130536451402";
      process.env["META_APP_SECRET"] = "meta_e2e_secret_value";
      process.env["SESSION_SECRET"] = "meta_e2e_session_secret";

      const baseMock = mockAuthAndSupabase(uid);
      globalThis.fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        const method = (init?.method ?? "GET").toUpperCase();
        const base = baseMock(url);
        if (base) return base;

        if (
          url.startsWith(`https://graph.facebook.com/${META_GRAPH_API_VERSION}/oauth/access_token`)
        ) {
          return new Response(JSON.stringify({ access_token: "e2e_long_user_tok" }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (url.startsWith(`https://graph.facebook.com/${META_GRAPH_API_VERSION}/me?fields=id`)) {
          return new Response(JSON.stringify({ id: "e2e_meta_user_1" }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (url.startsWith(`https://graph.facebook.com/${META_GRAPH_API_VERSION}/me/permissions`)) {
          return new Response(
            JSON.stringify({
              data: ALLOWLISTED_SCOPES_BY_CONFIG.all.map((permission) => ({
                permission,
                status: "granted",
              })),
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (url.startsWith(`https://graph.facebook.com/${META_GRAPH_API_VERSION}/debug_token`)) {
          return new Response(
            JSON.stringify({
              data: {
                is_valid: true,
                expires_at: Math.floor(Date.now() / 1000) + 60 * 86400,
                scopes: ALLOWLISTED_SCOPES_BY_CONFIG.all,
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (url.startsWith(`https://graph.facebook.com/${META_GRAPH_API_VERSION}/me/accounts`)) {
          return new Response(
            JSON.stringify({
              data: [
                {
                  id: fbPageId,
                  name: "Selliboo Authorized Store",
                  access_token: "e2e_page_token",
                  instagram_business_account: { id: igAccId, username: "selliboo.authorized" },
                },
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (
          url === `https://graph.facebook.com/${META_GRAPH_API_VERSION}/${fbPageId}?fields=id,tasks`
        ) {
          return new Response(
            JSON.stringify({
              id: fbPageId,
              tasks: ["MANAGE", "CREATE_CONTENT", "MODERATE", "MESSAGING", "ANALYZE"],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (url.startsWith(`https://graph.facebook.com/${META_GRAPH_API_VERSION}/me/businesses`)) {
          return new Response(
            JSON.stringify({
              data: [
                {
                  id: "biz_e2e_1",
                  owned_whatsapp_business_accounts: {
                    data: [
                      {
                        id: wabaId,
                        name: "Selliboo WABA",
                        phone_numbers: {
                          data: [{ id: waPhoneId, display_phone_number: "+234 803 555 0101" }],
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
        if (url.includes("/subscribed_apps")) {
          return new Response(JSON.stringify({ success: true }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (
          url.startsWith(
            `https://graph.facebook.com/${META_GRAPH_API_VERSION}/${fbPageId}/posts`,
          ) &&
          method === "GET"
        ) {
          return new Response(
            JSON.stringify({
              data: [
                {
                  id: `${fbPageId}_post_live_1`,
                  message: "Aso Oke Limited Edition — comment price!",
                  created_time: "2026-12-03T12:00:00Z",
                },
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (
          url === `https://graph.facebook.com/${META_GRAPH_API_VERSION}/${fbPageId}/feed` &&
          method === "POST"
        ) {
          return new Response(JSON.stringify({ id: `${fbPageId}_published_777` }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (
          url.startsWith(
            `https://graph.facebook.com/${META_GRAPH_API_VERSION}/${fbPageId}_post_live_1/comments`,
          )
        ) {
          return new Response(
            JSON.stringify({
              data: [
                {
                  id: "fb_c_e2e_88",
                  message: "Price please? Need 2 yards",
                  from: { id: "fb_cust_e2e_1", name: "Kemi Adeyemi" },
                },
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (
          url === `https://graph.facebook.com/${META_GRAPH_API_VERSION}/fb_c_e2e_88/comments` &&
          method === "POST"
        ) {
          return new Response(JSON.stringify({ id: "fb_reply_e2e_99" }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (url === `https://graph.facebook.com/${META_GRAPH_API_VERSION}/${waPhoneId}/messages`) {
          return new Response(JSON.stringify({ messages: [{ id: "wamid.e2e.12345" }] }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (
          url.startsWith(`https://graph.facebook.com/${META_GRAPH_API_VERSION}/${igAccId}/media`)
        ) {
          return new Response(JSON.stringify({ data: [] }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        throw new Error(`Unexpected fetch in P01.3 E2E test: ${method} ${url}`);
      }) as typeof globalThis.fetch;

      // 1. Verify ?rerequest=1 + capability filter emits auth_type=rerequest
      const startRes = await handleApiRequest(
        new Request("https://selliboo.com.ng/api/oauth/meta/start?channel=all&rerequest=1", {
          headers: { Authorization: "Bearer tok_e2e" },
        }),
      );
      expect(startRes?.status).toBe(200);
      const startJson = (await startRes!.json()) as { url: string; scopes: string[] };
      const authUrl = new URL(startJson.url);
      expect(authUrl.searchParams.get("auth_type")).toBe("rerequest");
      expect(startJson.scopes).toEqual(resolveScopesForCapabilities("all"));
      expect(startJson.scopes).not.toContain("instagram_manage_insights");

      // 2. Execute callback and verify snapshots & captured remote IDs
      const state = authUrl.searchParams.get("state") || "";
      const cbRes = await handleApiRequest(
        new Request(
          `https://selliboo.com.ng/api/oauth/meta/callback?code=e2e_code_1&state=${encodeURIComponent(state)}`,
        ),
      );
      expect(cbRes?.status).toBe(200);

      const stored = await getTenantChannels(uid);
      expect(stored?.facebook?.pageId).toBe(fbPageId);
      expect(stored?.facebook?.capabilitiesSnapshot?.tokenStatus).toBe("valid");
      expect(stored?.facebook?.capabilitiesSnapshot?.assetTasks).toContain("CREATE_CONTENT");
      expect(stored?.instagram?.accountId).toBe(igAccId);
      expect(stored?.whatsapp?.phoneNumberId).toBe(waPhoneId);
      expect(stored?.whatsapp?.capabilitiesSnapshot?.assetId).toBe(waPhoneId);

      // 3. Read Page posts & publish to Facebook Page
      const syncPostsRes = await handleApiRequest(
        new Request("https://selliboo.com.ng/api/social-content?sync=1", {
          headers: { Authorization: "Bearer tok_e2e" },
        }),
      );
      expect(syncPostsRes?.status).toBe(200);

      const pubRes = await handleApiRequest(
        new Request("https://selliboo.com.ng/api/social-content", {
          method: "POST",
          headers: { Authorization: "Bearer tok_e2e", "content-type": "application/json" },
          body: JSON.stringify({
            action: "publish",
            caption: "Aso Oke Flash Sale",
            mediaType: "text",
            targets: ["facebook"],
          }),
        }),
      );
      expect(pubRes?.status).toBe(201);
      const pubJson = (await pubRes!.json()) as {
        item: { channelResults: { facebook: { remotePostId: string; status: string } } };
      };
      expect(pubJson.item.channelResults.facebook.status).toBe("published");
      expect(pubJson.item.channelResults.facebook.remotePostId).toBe(`${fbPageId}_published_777`);

      // 4. Read comments into Social Leads & reply publicly
      const leadsRes = await handleApiRequest(
        new Request("https://selliboo.com.ng/api/social-leads?sync=1", {
          headers: { Authorization: "Bearer tok_e2e" },
        }),
      );
      expect(leadsRes?.status).toBe(200);
      const leadsJson = (await leadsRes!.json()) as {
        leads: Array<{ id: string; commentId: string }>;
      };
      const lead = leadsJson.leads.find((l) => l.commentId === "fb_c_e2e_88");
      expect(lead).toBeDefined();

      const replyRes = await handleApiRequest(
        new Request("https://selliboo.com.ng/api/social-leads/reply-public", {
          method: "POST",
          headers: { Authorization: "Bearer tok_e2e", "content-type": "application/json" },
          body: JSON.stringify({
            leadId: lead!.id,
            message: "Sent you a DM with the 2-yard price!",
          }),
        }),
      );
      expect(replyRes?.status).toBe(200);
      const replyJson = (await replyRes!.json()) as { delivered: boolean };
      expect(replyJson.delivered).toBe(true);

      // 5. Send WhatsApp Cloud API message with verified wa_messaging capability inside 24h window
      await addPendingInquiry({
        id: `wa_e2e_${crypto.randomUUID()}`,
        slug: `shop-${uid}`,
        userId: uid,
        customerName: "Kemi Adeyemi",
        customerPhone: "2348035550199",
        channel: "WhatsApp",
        sectionTitle: "WhatsApp message",
        body: "Hello, please confirm my Aso Oke order",
        createdAt: new Date().toISOString(),
        syncedToSupabase: false,
      });

      const waRes = await handleApiRequest(
        new Request("https://selliboo.com.ng/api/whatsapp/send", {
          method: "POST",
          headers: { Authorization: "Bearer tok_e2e", "content-type": "application/json" },
          body: JSON.stringify({
            customerName: "Kemi Adeyemi",
            customerPhone: "08035550199",
            message: "Your Aso Oke order is confirmed!",
          }),
        }),
      );
      expect(waRes?.status).toBe(200);
      const waJson = (await waRes!.json()) as { sentViaCloudApi: boolean };
      expect(waJson.sentViaCloudApi).toBe(true);
    });
  });
});
