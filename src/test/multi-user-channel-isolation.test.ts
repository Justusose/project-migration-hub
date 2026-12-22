import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handleApiRequest } from "../server/api.server";
import {
  clearMetaStoreForTests,
  createMetaDiscoverySession,
  getOrUpdateScopedContactProfile,
  linkFacebookIdentityToUser,
  resetMetaStoreCache,
  setAssetSubscriptionHealth,
  storeMetaVaultToken,
  syncTenantAdAccounts,
  upsertDiscoveredMetaAssets,
  upsertIgConversionConfig,
  getMetaVaultToken,
} from "../server/meta-platform.server";
import { pgHydrateMetaFullState } from "../server/meta-pg-repo.server";
import { ensureMetaAssetWebhookSubscription } from "../server/meta-webhook-lifecycle.server";
import {
  createMemoryOAuthSessionStore,
  setOAuthSessionStoreForTests,
} from "../server/oauth-sessions.server";
import { resetPgProbeCache } from "../server/postgres-db.server";
import { getTenantChannels, upsertTenantChannels } from "../server/storefront-store.server";

const USER_A = "aaaaaaaa-1111-4111-8111-111111111111";
const USER_B = "bbbbbbbb-2222-4222-8222-222222222222";

const ENV_KEYS = [
  "META_APP_ID",
  "META_APP_SECRET",
  "META_TOKEN_ENCRYPTION_KEY",
  "SESSION_SECRET",
  "SUPABASE_URL",
  "SUPABASE_SERVICE_ROLE_KEY",
] as const;

const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
const originalFetch = globalThis.fetch;
const sharedSessions = createMemoryOAuthSessionStore();

/**
 * PostgREST mock that enforces BOTH `on_conflict` keys AND `PRIMARY KEY (id)` uniqueness
 * (catching cross-user or multi-asset `*_pkey` 23505 bugs on tables like `meta_token_vault`).
 */
function createStrictPkPostgrestFetch(options?: {
  activeUser?: () => string;
  extraMetaHandler?: (url: string, method: string, init?: RequestInit) => Response | Promise<Response | null> | null;
}) {
  const tables = new Map<string, Record<string, unknown>[]>();
  const getTable = (name: string): Record<string, unknown>[] => {
    let list = tables.get(name);
    if (!list) {
      list = [];
      tables.set(name, list);
    }
    return list;
  };

  const matchRow = (row: Record<string, unknown>, url: URL): boolean => {
    for (const [key, val] of url.searchParams.entries()) {
      if (
        key === "select" ||
        key === "order" ||
        key === "limit" ||
        key === "offset" ||
        key === "on_conflict" ||
        key === "columns"
      ) {
        continue;
      }
      if (val.startsWith("eq.")) {
        const expected = val.slice(3);
        const actual = row[key];
        if (String(actual ?? "") !== expected) return false;
      } else if (val.startsWith("neq.")) {
        if (String(row[key] ?? "") === val.slice(4)) return false;
      } else if (val.startsWith("in.(") && val.endsWith(")")) {
        const vals = val
          .slice(4, -1)
          .split(",")
          .map((s) => s.replace(/^"|"$/g, ""));
        if (!vals.includes(String(row[key] ?? ""))) return false;
      }
    }
    return true;
  };

  return {
    tables,
    fetch: vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const rawUrl =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const url = new URL(rawUrl);
      const method = (
        init?.method || (input instanceof Request ? input.method : "GET")
      ).toUpperCase();
      const headers = new Headers(
        init?.headers || (input instanceof Request ? input.headers : undefined),
      );
      const accept = headers.get("accept") || "";
      const prefer = headers.get("prefer") || "";
      const wantsSingle = accept.includes("application/vnd.pgrst.object+json");

      if (rawUrl.includes("/auth/v1/user")) {
        const uid = options?.activeUser?.() || USER_A;
        return new Response(JSON.stringify({ id: uid, email: `${uid}@test.local` }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }

      if (options?.extraMetaHandler) {
        const custom = await options.extraMetaHandler(rawUrl, method, init);
        if (custom) return custom;
      }

      if (url.pathname.includes("/rest/v1/rpc/")) {
        const rpcName = url.pathname.split("/rest/v1/rpc/")[1] || "";
        if (rpcName === "selliboo_consume_oauth_session") {
          return new Response(JSON.stringify({ ok: false, error: "unused" }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response(JSON.stringify(null), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }

      if (url.pathname.includes("/rest/v1/")) {
        const table = url.pathname.split("/rest/v1/")[1]?.split("?")[0] || "";
        const rows = getTable(table);

        if (method === "GET") {
          const matched = rows.filter((r) => matchRow(r, url));
          if (wantsSingle) {
            if (matched.length === 0) {
              return new Response(
                JSON.stringify({ code: "PGRST116", message: "The result contains 0 rows" }),
                { status: 406, headers: { "content-type": "application/json" } },
              );
            }
            return new Response(JSON.stringify(matched[0]), {
              status: 200,
              headers: { "content-type": "application/json" },
            });
          }
          return new Response(JSON.stringify(matched), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }

        if (method === "POST") {
          const bodyText = typeof init?.body === "string" ? init.body : "[]";
          const parsed = JSON.parse(bodyText) as Record<string, unknown> | Record<string, unknown>[];
          const incoming = Array.isArray(parsed) ? parsed : [parsed];
          const isUpsert = prefer.includes("resolution=merge-duplicates");
          const conflictCols = (url.searchParams.get("on_conflict") || "")
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean);
          const keyCols =
            conflictCols.length > 0
              ? conflictCols
              : incoming[0] && "id" in incoming[0]
                ? ["id"]
                : incoming[0] && "user_id" in incoming[0]
                  ? ["user_id"]
                  : [];

          const saved: Record<string, unknown>[] = [];
          for (const item of incoming) {
            const existingIdx =
              keyCols.length > 0
                ? rows.findIndex((r) =>
                    keyCols.every((c) => String(r[c] ?? "") === String(item[c] ?? "")),
                  )
                : -1;

            // Enforce PRIMARY KEY (id) uniqueness even when `on_conflict` targets another unique constraint
            if ("id" in item && item["id"] !== undefined && item["id"] !== null) {
              const pkCollisionIdx = rows.findIndex(
                (r, idx) => idx !== existingIdx && String(r["id"] ?? "") === String(item["id"]),
              );
              if (pkCollisionIdx >= 0) {
                return new Response(
                  JSON.stringify({
                    code: "23505",
                    message: `duplicate key value violates unique constraint "${table}_pkey"`,
                  }),
                  { status: 409, headers: { "content-type": "application/json" } },
                );
              }
            }

            if (existingIdx >= 0) {
              if (!isUpsert) {
                return new Response(
                  JSON.stringify({
                    code: "23505",
                    message: `duplicate key value violates unique constraint "${table}_pkey"`,
                  }),
                  { status: 409, headers: { "content-type": "application/json" } },
                );
              }
              const merged = {
                ...rows[existingIdx]!,
                ...item,
                version: Number(rows[existingIdx]!["version"] ?? 1) + 1,
              };
              rows[existingIdx] = merged;
              saved.push(merged);
            } else {
              const inserted = { ...item, version: Number(item["version"] ?? 1) };
              rows.push(inserted);
              saved.push(inserted);
            }
          }
          return new Response(JSON.stringify(wantsSingle ? saved[0] : saved), {
            status: 201,
            headers: { "content-type": "application/json" },
          });
        }

        if (method === "PATCH") {
          const patch = JSON.parse(String(init?.body || "{}")) as Record<string, unknown>;
          const updated: Record<string, unknown>[] = [];
          for (let i = 0; i < rows.length; i++) {
            if (matchRow(rows[i]!, url)) {
              rows[i] = { ...rows[i]!, ...patch };
              updated.push(rows[i]!);
            }
          }
          return new Response(JSON.stringify(wantsSingle ? updated[0] ?? null : updated), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }

        if (method === "DELETE") {
          for (let i = rows.length - 1; i >= 0; i--) {
            if (matchRow(rows[i]!, url)) rows.splice(i, 1);
          }
          return new Response(JSON.stringify([]), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
      }

      throw new Error(`Unexpected fetch in test: ${method} ${rawUrl}`);
    }) as typeof globalThis.fetch,
  };
}

beforeEach(() => {
  setOAuthSessionStoreForTests(sharedSessions);
  sharedSessions.clear();
  clearMetaStoreForTests();
  resetMetaStoreCache();
  resetPgProbeCache();
  for (const k of ENV_KEYS) delete process.env[k];
  process.env["SUPABASE_URL"] = "https://example.supabase.co";
  process.env["SUPABASE_SERVICE_ROLE_KEY"] = "service_role_key_test";
  process.env["META_APP_ID"] = "meta_app_123";
  process.env["META_APP_SECRET"] = "meta_secret_123";
  process.env["META_TOKEN_ENCRYPTION_KEY"] = "test_meta_vault_encryption_key_32_chars!";
  process.env["SESSION_SECRET"] = "test_channel_isolation_signing_secret_32!";
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
  resetPgProbeCache();
  for (const k of ENV_KEYS) {
    const val = savedEnv[k];
    if (val === undefined) delete process.env[k];
    else process.env[k] = val;
  }
});

describe("Multi-user & multi-asset Meta Postgres isolation and Instagram webhook health", () => {
  it("prevents *_pkey primary key collisions across multiple merchants and multiple assets per provider", async () => {
    const mock = createStrictPkPostgrestFetch();
    globalThis.fetch = mock.fetch;

    // 1. User A connects WABA #1 + WABA #2 under the same provider, plus FB & IG
    await storeMetaVaultToken({
      userId: USER_A,
      provider: "whatsapp_embedded",
      assetId: "waba_shared_1",
      rawToken: "tok_a_waba1",
    });
    await upsertDiscoveredMetaAssets({
      userId: USER_A,
      provider: "whatsapp_embedded",
      assets: [
        {
          apiVersion: "v21.0",
          id: "asset_wa_1",
          assetType: "whatsapp_waba",
          assetId: "waba_shared_1",
          provider: "whatsapp_embedded",
          name: "Impulse Studio Limited",
          tasks: [],
          selected: true,
          state: "subscribed_healthy",
          verifiedName: "Impulse Studio Limited",
        },
      ],
      grantedScopes: ["whatsapp_business_messaging"],
      declinedScopes: [],
    });
    // Same user, same provider, second WABA asset (previously collided on `gr_${userId}_${provider}`)
    await upsertDiscoveredMetaAssets({
      userId: USER_A,
      provider: "whatsapp_embedded",
      assets: [
        {
          apiVersion: "v21.0",
          id: "asset_wa_2",
          assetType: "whatsapp_waba",
          assetId: "waba_shared_2",
          provider: "whatsapp_embedded",
          name: "Test Messaging Account",
          tasks: [],
          selected: false,
          state: "discovered",
          verifiedName: "Test Messaging Account",
        },
      ],
      grantedScopes: ["whatsapp_business_messaging", "whatsapp_business_management"],
      declinedScopes: [],
    });
    await setAssetSubscriptionHealth({
      userId: USER_A,
      assetId: "waba_shared_1",
      assetType: "whatsapp_waba",
      providerKey: "whatsapp_waba",
      targetId: "waba_shared_1",
      subscribedFields: ["messages"],
      healthy: true,
    });
    await syncTenantAdAccounts(USER_A, [
      { adAccountId: "act_shared_99", name: "User A Ad Account", currency: "NGN", selected: true, accountStatus: 1, timezoneName: "Africa/Lagos", accessTier: "standard" },
    ]);
    await getOrUpdateScopedContactProfile({
      userId: USER_A,
      provider: "whatsapp",
      assetId: "waba_shared_1",
      scopedUserId: "2348012345678",
      displayName: "Ada Buyer",
    });
    await upsertIgConversionConfig({
      userId: USER_A,
      datasetId: "ds_1",
      pageId: "page_1",
      instagramAccountId: "ig_1",
      testMode: false,
      mappings: { paystackPaidEvent: "Purchase", leadQualifiedEvent: "LeadSubmitted", cartStartEvent: "AddToCart" },
      enabled: true,
      lawfulConsentBasisConfirmed: true,
    });
    await linkFacebookIdentityToUser({
      userId: USER_A,
      metaUserId: "meta_uid_shared",
      displayName: "User A Meta",
    });

    // 2. User B connects using the SAME Meta asset IDs/provider types without any *_pkey 23505 collision
    await storeMetaVaultToken({
      userId: USER_B,
      provider: "whatsapp_embedded",
      assetId: "waba_shared_1",
      rawToken: "tok_b_waba1",
    });
    await upsertDiscoveredMetaAssets({
      userId: USER_B,
      provider: "whatsapp_embedded",
      assets: [
        {
          apiVersion: "v21.0",
          id: "asset_wa_1",
          assetType: "whatsapp_waba",
          assetId: "waba_shared_1",
          provider: "whatsapp_embedded",
          name: "User B WABA",
          tasks: [],
          selected: true,
          state: "subscribed_healthy",
          verifiedName: "User B WABA",
        },
      ],
      grantedScopes: ["whatsapp_business_messaging"],
      declinedScopes: [],
    });
    await setAssetSubscriptionHealth({
      userId: USER_B,
      assetId: "waba_shared_1",
      assetType: "whatsapp_waba",
      providerKey: "whatsapp_waba",
      targetId: "waba_shared_1",
      subscribedFields: ["messages"],
      healthy: true,
    });
    await syncTenantAdAccounts(USER_B, [
      { adAccountId: "act_shared_99", name: "User B Ad Account", currency: "USD", selected: true, accountStatus: 1, timezoneName: "Africa/Lagos", accessTier: "standard" },
    ]);
    await getOrUpdateScopedContactProfile({
      userId: USER_B,
      provider: "whatsapp",
      assetId: "waba_shared_1",
      scopedUserId: "2348012345678",
      displayName: "Bisi Buyer",
    });
    await upsertIgConversionConfig({
      userId: USER_B,
      datasetId: "ds_2",
      pageId: "page_2",
      instagramAccountId: "ig_2",
      testMode: false,
      mappings: { paystackPaidEvent: "Purchase", leadQualifiedEvent: "LeadSubmitted", cartStartEvent: "AddToCart" },
      enabled: true,
      lawfulConsentBasisConfirmed: true,
    });
    await linkFacebookIdentityToUser({
      userId: USER_B,
      metaUserId: "meta_uid_shared_b",
      displayName: "User B Meta",
    });

    // Assert decrypted vault tokens & hydrated Postgres state stay strictly isolated per merchant
    const tokA = await getMetaVaultToken({
      userId: USER_A,
      provider: "whatsapp_embedded",
      assetId: "waba_shared_1",
    });
    const tokB = await getMetaVaultToken({
      userId: USER_B,
      provider: "whatsapp_embedded",
      assetId: "waba_shared_1",
    });
    expect(tokA).toBe("tok_a_waba1");
    expect(tokB).toBe("tok_b_waba1");

    const hydrated = await pgHydrateMetaFullState({});
    expect(hydrated.handled).toBe(true);
    expect(hydrated.state?.grants[USER_A]?.length).toBe(2);
    expect(hydrated.state?.grants[USER_B]?.length).toBe(1);
    expect(hydrated.state?.tokenVault[USER_A]?.[0]?.id.startsWith(`${USER_A}:`)).toBe(false);
    expect(hydrated.state?.tokenVault[USER_B]?.[0]?.id.startsWith(`${USER_B}:`)).toBe(false);
    expect(hydrated.state?.adAccounts[USER_A]?.[0]?.currency).toBe("NGN");
    expect(hydrated.state?.adAccounts[USER_B]?.[0]?.currency).toBe("USD");
    const rawVaultIds = (mock.tables.get("meta_token_vault") ?? []).map((r) => String(r["id"]));
    expect(rawVaultIds.some((id) => id.startsWith(`${USER_A}:`))).toBe(true);
    expect(rawVaultIds.some((id) => id.startsWith(`${USER_B}:`))).toBe(true);
    expect(mock.tables.get("meta_token_vault")?.length).toBe(2);
    expect(mock.tables.get("meta_grants")?.length).toBe(3);
  });

  it("keeps Page-linked Instagram accounts healthy when Meta routes webhooks through the linked Facebook Page", async () => {
    const activeUid = USER_A;
    const mock = createStrictPkPostgrestFetch({
      activeUser: () => activeUid,
      extraMetaHandler: async (rawUrl, method) => {
        if (rawUrl.includes("graph.facebook.com")) {
          if (rawUrl.includes("/debug_token")) {
            return new Response(
              JSON.stringify({
                data: {
                  is_valid: true,
                  app_id: "meta_app_123",
                  scopes: [
                    "pages_show_list",
                    "pages_manage_metadata",
                    "pages_messaging",
                    "pages_read_engagement",
                    "instagram_basic",
                    "instagram_manage_messages",
                    "instagram_manage_comments",
                  ],
                },
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            );
          }
          if (rawUrl.includes("/pg_selliboo_1?fields=name")) {
            return new Response(JSON.stringify({ id: "pg_selliboo_1", name: "Selliboo" }), {
              status: 200,
              headers: { "content-type": "application/json" },
            });
          }
          if (rawUrl.includes("/pg_selliboo_1?fields=id,tasks")) {
            return new Response(
              JSON.stringify({ id: "pg_selliboo_1", tasks: ["MANAGE", "MESSAGING"] }),
              { status: 200, headers: { "content-type": "application/json" } },
            );
          }
          if (rawUrl.includes("/pg_selliboo_1/subscribed_apps")) {
            if (method === "GET") {
              return new Response(
                JSON.stringify({
                  data: [
                    {
                      id: "meta_app_123",
                      subscribed_fields: ["messages", "messaging_postbacks", "feed"],
                    },
                  ],
                }),
                { status: 200, headers: { "content-type": "application/json" } },
              );
            }
            return new Response(JSON.stringify({ success: true }), {
              status: 200,
              headers: { "content-type": "application/json" },
            });
          }
          if (rawUrl.includes("/17841400999?fields=id,username")) {
            return new Response(
              JSON.stringify({ id: "17841400999", username: "official_selliboo" }),
              { status: 200, headers: { "content-type": "application/json" } },
            );
          }
          if (rawUrl.includes("/17841400999/subscribed_apps")) {
            if (method === "GET") {
              return new Response(JSON.stringify({ data: [] }), {
                status: 200,
                headers: { "content-type": "application/json" },
              });
            }
            return new Response(
              JSON.stringify({
                error: {
                  message: "(#100) Tried accessing nonexisting field (subscribed_apps) on node type (IGUser)",
                  type: "OAuthException",
                  code: 100,
                },
              }),
              { status: 400, headers: { "content-type": "application/json" } },
            );
          }
        }
        return null;
      },
    });
    globalThis.fetch = mock.fetch;

    await upsertTenantChannels(USER_A, () => ({
      userId: USER_A,
      metaUserId: "meta_u_ig",
      facebook: {
        connected: true,
        connectionMode: "oauth",
        pageId: "pg_selliboo_1",
        pageName: "Selliboo",
        appId: "meta_app_123",
        accessToken: "fb_page_tok_123",
        updatedAt: new Date().toISOString(),
      },
      instagram: {
        connected: true,
        connectionMode: "oauth",
        authProvider: "meta",
        accountId: "17841400999",
        handle: "official_selliboo",
        linkedPageId: "pg_selliboo_1",
        linkedPageName: "Selliboo",
        appId: "meta_app_123",
        grantedScopes: [
          "instagram_basic",
          "instagram_manage_messages",
          "instagram_manage_comments",
          "pages_messaging",
          "pages_manage_metadata",
        ],
        accessToken: "fb_page_tok_123",
        updatedAt: new Date().toISOString(),
      },
    }));

    const healthRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/channels/health", {
        method: "POST",
        headers: { Authorization: "Bearer jwt_test" },
      }),
    );
    expect(healthRes?.status).toBe(200);
    const body = (await healthRes!.json()) as {
      channels: {
        instagram: { health?: { status?: string; detail?: string } };
        facebook: { health?: { status?: string; detail?: string } };
      };
    };

    expect(body.channels.facebook.health?.status).toBe("healthy");
    expect(body.channels.instagram.health?.status).toBe("healthy");
    expect(body.channels.instagram.health?.detail).toContain("Live webhooks via linked Facebook Page");
  });

  it("still marks Page-linked Instagram as warning/action-needed on real permission (#200) webhook failures", async () => {
    const mock = createStrictPkPostgrestFetch({
      activeUser: () => USER_A,
      extraMetaHandler: async (rawUrl, method) => {
        if (rawUrl.includes("graph.facebook.com")) {
          if (rawUrl.includes("/debug_token")) {
            return new Response(
              JSON.stringify({
                data: {
                  is_valid: true,
                  app_id: "meta_app_123",
                  scopes: [
                    "pages_show_list",
                    "pages_manage_metadata",
                    "pages_messaging",
                    "pages_read_engagement",
                    "instagram_basic",
                    "instagram_manage_messages",
                    "instagram_manage_comments",
                  ],
                },
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            );
          }
          if (rawUrl.includes("/pg_selliboo_1?fields=name")) {
            return new Response(JSON.stringify({ id: "pg_selliboo_1", name: "Selliboo" }), {
              status: 200,
              headers: { "content-type": "application/json" },
            });
          }
          if (rawUrl.includes("/pg_selliboo_1?fields=id,tasks")) {
            return new Response(
              JSON.stringify({ id: "pg_selliboo_1", tasks: ["MANAGE", "MESSAGING"] }),
              { status: 200, headers: { "content-type": "application/json" } },
            );
          }
          if (rawUrl.includes("/pg_selliboo_1/subscribed_apps")) {
            // Fail the linked Page too: a healthy Page subscription is a valid IG fallback.
            return new Response(
              JSON.stringify({ error: { message: "(#200) Permissions error", type: "OAuthException", code: 200 } }),
              { status: 403, headers: { "content-type": "application/json" } },
            );
          }
          if (rawUrl.includes("/17841400999?fields=id,username")) {
            return new Response(
              JSON.stringify({ id: "17841400999", username: "official_selliboo" }),
              { status: 200, headers: { "content-type": "application/json" } },
            );
          }
          if (rawUrl.includes("/17841400999/subscribed_apps")) {
            if (method === "GET") {
              return new Response(JSON.stringify({ data: [] }), {
                status: 200,
                headers: { "content-type": "application/json" },
              });
            }
            return new Response(
              JSON.stringify({
                error: {
                  message: "(#200) Permissions error: missing instagram_manage_messages grant",
                  type: "OAuthException",
                  code: 200,
                },
              }),
              { status: 403, headers: { "content-type": "application/json" } },
            );
          }
        }
        return null;
      },
    });
    globalThis.fetch = mock.fetch;

    await upsertTenantChannels(USER_A, () => ({
      userId: USER_A,
      metaUserId: "meta_u_ig",
      facebook: {
        connected: true,
        connectionMode: "oauth",
        pageId: "pg_selliboo_1",
        pageName: "Selliboo",
        appId: "meta_app_123",
        accessToken: "fb_page_tok_123",
        updatedAt: new Date().toISOString(),
      },
      instagram: {
        connected: true,
        connectionMode: "oauth",
        authProvider: "meta",
        accountId: "17841400999",
        handle: "official_selliboo",
        linkedPageId: "pg_selliboo_1",
        linkedPageName: "Selliboo",
        appId: "meta_app_123",
        grantedScopes: ["instagram_basic", "instagram_manage_messages", "instagram_manage_comments"],
        accessToken: "fb_page_tok_123",
        updatedAt: new Date().toISOString(),
      },
    }));

    const healthRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/channels/health", {
        method: "POST",
        headers: { Authorization: "Bearer jwt_test" },
      }),
    );
    expect(healthRes?.status).toBe(200);
    const body = (await healthRes!.json()) as {
      channels: {
        instagram: { health?: { status?: string; detail?: string } };
      };
    };
    expect(body.channels.instagram.health?.status).toBe("warning");
    expect(body.channels.instagram.health?.detail).toContain("Webhook repair needed");
  });

  it("subscribes WhatsApp webhooks on the true WABA ID instead of parentBusinessId during /api/meta/assets/confirm", async () => {
    const activeUid = USER_A;
    const calledUrls: string[] = [];
    const mock = createStrictPkPostgrestFetch({
      activeUser: () => activeUid,
      extraMetaHandler: async (rawUrl, method) => {
        if (rawUrl.includes("graph.facebook.com")) {
          calledUrls.push(`${method} ${rawUrl}`);
          if (rawUrl.includes("/127514293552605/subscribed_apps")) {
            return new Response(
              JSON.stringify({
                error: {
                  message:
                    "Unsupported post request. Object with ID '127514293552605' does not exist, cannot be loaded due to missing permissions, or does not support this operation.",
                  type: "GraphMethodException",
                  code: 100,
                },
              }),
              { status: 400, headers: { "content-type": "application/json" } },
            );
          }
          if (rawUrl.includes("/waba_real_9988/subscribed_apps")) {
            return new Response(
              JSON.stringify(
                method === "GET"
                  ? { data: [{ id: "meta_app_123" }] }
                  : { success: true },
              ),
              { status: 200, headers: { "content-type": "application/json" } },
            );
          }
        }
        return null;
      },
    });
    globalThis.fetch = mock.fetch;

    const session = await createMetaDiscoverySession({
      userId: USER_A,
      useCase: "whatsapp",
      requiresSelection: true,
      appId: "meta_app_123",
      tokenType: "user_token",
      metaUserId: "meta_u_impulse",
      grantedScopes: ["whatsapp_business_management", "whatsapp_business_messaging", "business_management"],
      declinedScopes: [],
      apiVersion: "v21.0",
      businesses: [{ id: "127514293552605", name: "Impulse Studio Limited" }],
      assets: [
        {
          id: "asset_wa_phone_7711",
          assetId: "phone_7711",
          wabaId: "waba_real_9988",
          assetType: "whatsapp_waba",
          provider: "whatsapp_embedded",
          name: "Impulse Studio Limited",
          handle: "+234 704 668 3389",
          parentBusinessId: "127514293552605",
          businessName: "Impulse Studio Limited",
          tasks: ["MANAGE", "MESSAGING"],
          missingTasks: [],
          grantedScopes: ["whatsapp_business_management", "whatsapp_business_messaging", "business_management"],
          declinedScopes: [],
          verifiedName: "Impulse Studio Limited",
          rawToken: "tok_wa_impulse",
        },
      ],
    });

    const confirmRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/meta/assets/confirm", {
        method: "POST",
        headers: {
          Authorization: "Bearer jwt_test",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          sessionId: session.id,
          selectedAssetIds: ["phone_7711"],
          subscribeWebhooks: true,
        }),
      }),
    );

    expect(confirmRes?.status).toBe(200);
    const json = (await confirmRes!.json()) as {
      ok: boolean;
      subscriptionResults: Record<string, { ok: boolean; targetId?: string }>;
      healthProof: Array<{ subscribed: boolean; subscriptionError?: string }>;
    };
    expect(json.ok).toBe(true);
    expect(json.subscriptionResults["phone_7711"]?.ok).toBe(true);
    expect(json.subscriptionResults["phone_7711"]?.targetId).toBe("waba_real_9988");
    expect(json.healthProof[0]?.subscribed).toBe(true);
    expect(json.healthProof[0]?.subscriptionError).toBeUndefined();
    expect(calledUrls.some((u) => u.includes("/127514293552605/subscribed_apps"))).toBe(false);
    expect(calledUrls.some((u) => u.includes("/waba_real_9988/subscribed_apps"))).toBe(true);

    const saved = await getTenantChannels(USER_A);
    expect(saved?.whatsapp?.connected).toBe(true);
    expect(saved?.whatsapp?.wabaId).toBe("waba_real_9988");
    expect(saved?.whatsapp?.lastHealthCheck?.status).toBe("healthy");
  });

  it("recovers real WABA ID via Graph API when ensureMetaAssetWebhookSubscription is called without wabaId", async () => {
    const activeUid = USER_A;
    const mock = createStrictPkPostgrestFetch({
      activeUser: () => activeUid,
      extraMetaHandler: async (rawUrl, method) => {
        if (rawUrl.includes("graph.facebook.com")) {
          if (rawUrl.includes("/phone_8822?fields=id,whatsapp_business_account")) {
            return new Response(
              JSON.stringify({
                id: "phone_8822",
                whatsapp_business_account: { id: "waba_recovered_4411" },
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            );
          }
          if (rawUrl.includes("/127514293552605/subscribed_apps")) {
            return new Response(
              JSON.stringify({
                error: {
                  message: "Unsupported post request. Object with ID '127514293552605' does not exist",
                  code: 100,
                },
              }),
              { status: 400, headers: { "content-type": "application/json" } },
            );
          }
          if (rawUrl.includes("/waba_recovered_4411/subscribed_apps")) {
            return new Response(
              JSON.stringify(
                method === "GET"
                  ? { data: [{ id: "meta_app_123" }] }
                  : { success: true },
              ),
              { status: 200, headers: { "content-type": "application/json" } },
            );
          }
        }
        return null;
      },
    });
    globalThis.fetch = mock.fetch;

    await upsertTenantChannels(USER_A, () => ({
      userId: USER_A,
      whatsapp: {
        connected: true,
        connectionMode: "oauth",
        phoneNumberId: "phone_8822",
        businessId: "127514293552605",
        displayPhone: "+234 704 668 3389",
        accessToken: "tok_wa_recover",
        lastHealthCheck: {
          status: "warning",
          detail: "Connected (Impulse Studio Limited), webhook subscription warning: Unsupported post request.",
          checkedAt: new Date().toISOString(),
        },
        updatedAt: new Date().toISOString(),
      },
    }));

    const sub = await ensureMetaAssetWebhookSubscription({
      userId: USER_A,
      asset: {
        assetId: "phone_8822",
        assetType: "whatsapp_waba",
        provider: "whatsapp_embedded",
        parentBusinessId: "127514293552605",
        grantedScopes: ["whatsapp_business_management", "whatsapp_business_messaging"],
        appId: "meta_app_123",
        apiVersion: "v21.0",
      },
      token: "tok_wa_recover",
      force: true,
    });

    expect(sub.ok).toBe(true);
    expect(sub.targetId).toBe("waba_recovered_4411");

    const repaired = await getTenantChannels(USER_A);
    expect(repaired?.whatsapp?.wabaId).toBe("waba_recovered_4411");
    expect(repaired?.whatsapp?.lastHealthCheck?.status).toBe("healthy");
  });
});
