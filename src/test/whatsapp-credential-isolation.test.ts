import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handleApiRequest } from "../server/api.server";
import { upsertDiscoveredMetaAssets } from "../server/meta-platform.server";
import {
  isPlatformWhatsAppConfigured,
  matchesPlatformWhatsAppCredential,
  sendPlatformOperationalWhatsAppText,
  type PlatformWhatsAppOperationalPurpose,
} from "../server/platform-whatsapp.server";
import {
  addPendingInquiry,
  getPendingItemsForUser,
  getTenantChannels,
  upsertStorefront,
  upsertTenantChannels,
} from "../server/storefront-store.server";

const originalFetch = globalThis.fetch;

const TRACKED_ENV_KEYS = [
  "WHATSAPP_ACCESS_TOKEN",
  "WHATSAPP_PHONE_NUMBER_ID",
  "WHATSAPP_WABA_ID",
  "PLATFORM_WHATSAPP_ACCESS_TOKEN",
  "PLATFORM_WHATSAPP_PHONE_NUMBER_ID",
  "PLATFORM_WHATSAPP_WABA_ID",
  "META_APP_ID",
  "META_APP_SECRET",
  "META_VERIFY_TOKEN",
  "WHATSAPP_APP_SECRET",
  "WHATSAPP_VERIFY_TOKEN",
  "WHATSAPP_USE_META_APP_SECRET",
] as const;

const savedEnv: Partial<Record<(typeof TRACKED_ENV_KEYS)[number], string | undefined>> = {};

const PLATFORM_LEGACY_TOKEN = "EAAG_LEGACY_GLOBAL_PLATFORM_SECRET_TOKEN_999";
const PLATFORM_LEGACY_PHONE_ID = "100000000099901";
const PLATFORM_LEGACY_WABA_ID = "200000000099901";
const PLATFORM_DEDICATED_TOKEN = "EAAG_PLATFORM_OPS_SECRET_TOKEN_888";
const PLATFORM_DEDICATED_PHONE_ID = "100000000088801";
const PLATFORM_DEDICATED_WABA_ID = "200000000088801";

function uid(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().slice(0, 8)}`;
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

interface RecordedGraphCall {
  url: string;
  method: string;
  authHeader: string;
  body: Record<string, unknown> | null;
}

function installMockFetch(
  userId: string,
  graphCalls: RecordedGraphCall[],
  customGraphHandler?: (
    url: string,
    init?: RequestInit,
  ) => Response | Promise<Response> | undefined,
) {
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const rawUrl =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;

    if (rawUrl.includes("/auth/v1/user")) {
      return new Response(JSON.stringify({ id: userId, email: `${userId}@selliboo.test` }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (rawUrl.includes("/rest/v1/")) {
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (rawUrl.includes("graph.facebook.com") || rawUrl.includes("graph.instagram.com")) {
      const headers = new Headers(init?.headers);
      let parsedBody: Record<string, unknown> | null = null;
      if (typeof init?.body === "string") {
        try {
          parsedBody = JSON.parse(init.body) as Record<string, unknown>;
        } catch {
          parsedBody = null;
        }
      }
      graphCalls.push({
        url: rawUrl,
        method: init?.method ?? "GET",
        authHeader: headers.get("authorization") ?? "",
        body: parsedBody,
      });
      if (customGraphHandler) {
        const custom = await customGraphHandler(rawUrl, init);
        if (custom) return custom;
      }
      return new Response(
        JSON.stringify({
          messaging_product: "whatsapp",
          messages: [{ id: `wamid.${crypto.randomUUID().slice(0, 8)}` }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    throw new Error(`Unexpected fetch URL in isolation test: ${rawUrl}`);
  }) as typeof fetch;
}

beforeEach(() => {
  for (const key of TRACKED_ENV_KEYS) {
    savedEnv[key] = process.env[key];
  }
  // Always populate BOTH legacy and dedicated platform env vars to catch any accidental fallback
  process.env["WHATSAPP_ACCESS_TOKEN"] = PLATFORM_LEGACY_TOKEN;
  process.env["WHATSAPP_PHONE_NUMBER_ID"] = PLATFORM_LEGACY_PHONE_ID;
  process.env["WHATSAPP_WABA_ID"] = PLATFORM_LEGACY_WABA_ID;
  process.env["PLATFORM_WHATSAPP_ACCESS_TOKEN"] = PLATFORM_DEDICATED_TOKEN;
  process.env["PLATFORM_WHATSAPP_PHONE_NUMBER_ID"] = PLATFORM_DEDICATED_PHONE_ID;
  process.env["PLATFORM_WHATSAPP_WABA_ID"] = PLATFORM_DEDICATED_WABA_ID;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  for (const key of TRACKED_ENV_KEYS) {
    if (savedEnv[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = savedEnv[key];
    }
  }
  vi.restoreAllMocks();
});

describe("WhatsApp merchant credential isolation", () => {
  it("never falls back to global env when a merchant has no WhatsApp credentials", async () => {
    const merchantId = uid("m_empty");
    const graphCalls: RecordedGraphCall[] = [];
    installMockFetch(merchantId, graphCalls);

    const sendRes = await callApi(
      makeAuthRequest("https://selliboo.test/api/whatsapp/send", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          customerName: "Ada",
          customerPhone: "08031234567",
          message: "Your order is ready!",
        }),
      }),
    );
    expect(sendRes.status).toBe(200);
    const sendJson = (await sendRes.json()) as {
      sentViaCloudApi: boolean;
      cloudApiConfigured: boolean;
    };
    expect(sendJson.sentViaCloudApi).toBe(false);
    expect(sendJson.cloudApiConfigured).toBe(false);
    expect(graphCalls).toHaveLength(0);

    const mineRes = await callApi(makeAuthRequest("https://selliboo.test/api/storefront/mine"));
    expect(mineRes.status).toBe(200);
    const mineJson = (await mineRes.json()) as {
      envStatus: { whatsappCloudApiConfigured: boolean };
    };
    expect(mineJson.envStatus.whatsappCloudApiConfigured).toBe(false);

    const followUpsRes = await callApi(
      makeAuthRequest("https://selliboo.test/api/follow-ups/workspace"),
    );
    expect(followUpsRes.status).toBe(200);
    const fuJson = (await followUpsRes.json()) as {
      providerStatus: { whatsappCloudApi: boolean };
    };
    expect(fuJson.providerStatus.whatsappCloudApi).toBe(false);
    expect(graphCalls).toHaveLength(0);
  });

  it("refuses to send or fall back when any field of (accessToken, wabaId, phoneNumberId) is missing or in easy mode", async () => {
    const cases: Array<{
      label: string;
      whatsapp: {
        connected: true;
        connectionMode: "manual" | "oauth" | "easy";
        phoneNumberId: string;
        wabaId?: string;
        accessToken?: string;
        displayPhone: string;
      };
      expectedCode?: string;
    }> = [
      {
        label: "missing accessToken",
        whatsapp: {
          connected: true,
          connectionMode: "manual",
          phoneNumberId: uid("ph"),
          wabaId: uid("waba"),
          displayPhone: "+2348011111111",
        },
        expectedCode: "wa_credential_set_incomplete",
      },
      {
        label: "missing wabaId",
        whatsapp: {
          connected: true,
          connectionMode: "manual",
          phoneNumberId: uid("ph"),
          accessToken: "merchant_tok_no_waba_123",
          displayPhone: "+2348011111112",
        },
        expectedCode: "wa_credential_set_incomplete",
      },
      {
        label: "missing phoneNumberId",
        whatsapp: {
          connected: true,
          connectionMode: "oauth",
          phoneNumberId: "",
          wabaId: uid("waba"),
          accessToken: "merchant_tok_no_phone_123",
          displayPhone: "+2348011111113",
        },
        expectedCode: "wa_credential_set_incomplete",
      },
      {
        label: "easy link mode",
        whatsapp: {
          connected: true,
          connectionMode: "easy",
          phoneNumberId: uid("ph"),
          wabaId: uid("waba"),
          accessToken: "merchant_tok_easy_123",
          displayPhone: "+2348011111114",
        },
      },
    ];

    for (const tc of cases) {
      const merchantId = uid("m_inc");
      await upsertTenantChannels(merchantId, (cur) => ({
        ...cur,
        whatsapp: {
          ...tc.whatsapp,
          updatedAt: new Date().toISOString(),
        },
      }));

      const graphCalls: RecordedGraphCall[] = [];
      installMockFetch(merchantId, graphCalls);

      const res = await callApi(
        makeAuthRequest("https://selliboo.test/api/whatsapp/send", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            customerName: "Chidi",
            customerPhone: "08031234567",
            message: `Test case: ${tc.label}`,
          }),
        }),
      );
      expect(res.status).toBe(200);
      const json = (await res.json()) as {
        sentViaCloudApi: boolean;
        cloudApiConfigured: boolean;
        code?: string;
      };
      expect(json.sentViaCloudApi).toBe(false);
      expect(json.cloudApiConfigured).toBe(false);
      if (tc.expectedCode) {
        expect(json.code).toBe(tc.expectedCode);
      }
      expect(graphCalls).toHaveLength(0);
    }
  });

  it("rejects manual connect when token is omitted, matches platform credentials, or has a WABA mismatch", async () => {
    const merchantId = uid("m_manual");
    const graphCalls: RecordedGraphCall[] = [];
    installMockFetch(merchantId, graphCalls, (url) => {
      if (url.includes("ph_mismatch_1")) {
        return new Response(
          JSON.stringify({
            id: "ph_mismatch_1",
            display_phone_number: "+234 809 000 1111",
            verified_name: "Shop A",
            quality_rating: "GREEN",
            whatsapp_business_account: { id: "waba_actual_999" },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return undefined;
    });

    // 1. Omitted token must NOT inherit WHATSAPP_ACCESS_TOKEN
    const noTokRes = await callApi(
      makeAuthRequest("https://selliboo.test/api/channels/whatsapp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          connectionMode: "manual",
          phoneNumberId: "ph_fresh_1",
          wabaId: "waba_fresh_1",
          displayPhone: "+2348090000001",
        }),
      }),
    );
    expect(noTokRes.status).toBe(400);
    expect(graphCalls).toHaveLength(0);
    expect((await getTenantChannels(merchantId))?.whatsapp).toBeUndefined();

    // 2. Explicit legacy platform token rejected before any Graph call
    const legacyTokRes = await callApi(
      makeAuthRequest("https://selliboo.test/api/channels/whatsapp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          connectionMode: "manual",
          phoneNumberId: "ph_fresh_2",
          wabaId: "waba_fresh_2",
          accessToken: PLATFORM_LEGACY_TOKEN,
          displayPhone: "+2348090000002",
        }),
      }),
    );
    expect(legacyTokRes.status).toBe(400);
    expect(((await legacyTokRes.json()) as { code?: string }).code).toBe(
      "wa_platform_credential_forbidden",
    );
    expect(graphCalls).toHaveLength(0);

    // 3. Dedicated platform phoneNumberId rejected before any Graph call
    const platPhoneRes = await callApi(
      makeAuthRequest("https://selliboo.test/api/channels/whatsapp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          connectionMode: "manual",
          phoneNumberId: PLATFORM_DEDICATED_PHONE_ID,
          wabaId: "waba_fresh_3",
          accessToken: "merchant_own_token_3",
          displayPhone: "+2348090000003",
        }),
      }),
    );
    expect(platPhoneRes.status).toBe(400);
    expect(((await platPhoneRes.json()) as { code?: string }).code).toBe(
      "wa_platform_credential_forbidden",
    );
    expect(graphCalls).toHaveLength(0);

    // 4. Mismatched WABA ID rejected with wa_credential_set_mismatch
    const mismatchRes = await callApi(
      makeAuthRequest("https://selliboo.test/api/channels/whatsapp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          connectionMode: "manual",
          phoneNumberId: "ph_mismatch_1",
          wabaId: "waba_claimed_111",
          accessToken: "merchant_own_token_4",
          displayPhone: "+2348090000004",
        }),
      }),
    );
    expect(mismatchRes.status).toBe(400);
    expect(((await mismatchRes.json()) as { code?: string }).code).toBe(
      "wa_credential_set_mismatch",
    );
    expect(graphCalls).toHaveLength(1);
    expect(graphCalls[0]?.authHeader).toBe("Bearer merchant_own_token_4");
    expect((await getTenantChannels(merchantId))?.whatsapp).toBeUndefined();
  });

  it("refuses to silently reuse a previous number's access token when changing phoneNumberId", async () => {
    const merchantId = uid("m_swap");
    const oldPhone = uid("ph_old");
    const oldWaba = uid("waba_old");
    await upsertTenantChannels(merchantId, (cur) => ({
      ...cur,
      whatsapp: {
        connected: true,
        connectionMode: "manual",
        phoneNumberId: oldPhone,
        wabaId: oldWaba,
        accessToken: "merchant_old_token_abc",
        displayPhone: "+2348012340001",
        updatedAt: new Date().toISOString(),
      },
    }));

    const graphCalls: RecordedGraphCall[] = [];
    installMockFetch(merchantId, graphCalls);

    const swapRes = await callApi(
      makeAuthRequest("https://selliboo.test/api/channels/whatsapp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          connectionMode: "manual",
          phoneNumberId: uid("ph_new"),
          wabaId: oldWaba,
          displayPhone: "+2348012340002",
        }),
      }),
    );
    expect(swapRes.status).toBe(400);
    expect(((await swapRes.json()) as { code?: string }).code).toBe("wa_credential_set_incomplete");
    expect(graphCalls).toHaveLength(0);
  });

  it("blocks legacy merchant rows holding platform credentials across send, health check, and template sync", async () => {
    const merchantId = uid("m_legacy");
    await upsertTenantChannels(merchantId, (cur) => ({
      ...cur,
      whatsapp: {
        connected: true,
        connectionMode: "manual",
        phoneNumberId: uid("ph_leg"),
        wabaId: uid("waba_leg"),
        accessToken: PLATFORM_LEGACY_TOKEN,
        displayPhone: "+2348022223333",
        updatedAt: new Date().toISOString(),
      },
    }));

    const graphCalls: RecordedGraphCall[] = [];
    installMockFetch(merchantId, graphCalls);

    // Send blocked with 403
    const sendRes = await callApi(
      makeAuthRequest("https://selliboo.test/api/whatsapp/send", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          customerName: "Tunde",
          customerPhone: "08031234567",
          message: "Invoice link",
        }),
      }),
    );
    expect(sendRes.status).toBe(403);
    expect(((await sendRes.json()) as { code?: string }).code).toBe(
      "wa_platform_credential_forbidden",
    );

    // Template sync blocked with 403
    const tplRes = await callApi(
      makeAuthRequest("https://selliboo.test/api/settings/templates/sync", {
        method: "POST",
      }),
    );
    expect(tplRes.status).toBe(403);
    expect(((await tplRes.json()) as { code?: string }).code).toBe(
      "wa_platform_credential_forbidden",
    );

    // Health check reports error without calling Meta Graph API
    const healthRes = await callApi(
      makeAuthRequest("https://selliboo.test/api/channels/health", {
        method: "POST",
      }),
    );
    expect(healthRes.status).toBe(200);
    const healthJson = (await healthRes.json()) as {
      channels?: { whatsapp?: { health?: { status?: string } } };
    };
    expect(healthJson.channels?.whatsapp?.health?.status).toBe("error");

    expect(graphCalls).toHaveLength(0);
  });

  it("blocks sending when runtime Meta asset registry WABA ID conflicts with channel WABA ID or another tenant owns the phone", async () => {
    // 1. Asset registry WABA mismatch
    const m1 = uid("m_reg");
    const phone1 = uid("ph_reg");
    await upsertDiscoveredMetaAssets({
      userId: m1,
      provider: "whatsapp_embedded",
      grantedScopes: ["whatsapp_business_management", "whatsapp_business_messaging"],
      assets: [
        {
          id: `asset_wa_${phone1}`,
          assetId: phone1,
          wabaId: "waba_registry_truth",
          assetType: "whatsapp_waba",
          provider: "whatsapp_embedded",
          name: "Merchant WABA",
          handle: "+2348055551111",
          parentBusinessId: "biz_1",
          tasks: ["MANAGE", "MESSAGING"],
          selected: true,
          state: "subscribed_healthy",
          apiVersion: "v21.0",
          lastCheckedAt: new Date().toISOString(),
        },
      ],
    });
    await upsertTenantChannels(m1, (cur) => ({
      ...cur,
      whatsapp: {
        connected: true,
        connectionMode: "oauth",
        phoneNumberId: phone1,
        wabaId: "waba_tampered_other",
        accessToken: "merchant_valid_token_m1",
        displayPhone: "+2348055551111",
        updatedAt: new Date().toISOString(),
      },
    }));

    const graphCalls: RecordedGraphCall[] = [];
    installMockFetch(m1, graphCalls);

    const mismatchSend = await callApi(
      makeAuthRequest("https://selliboo.test/api/whatsapp/send", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          customerName: "Bola",
          customerPhone: "08031234567",
          message: "Payment reminder",
        }),
      }),
    );
    expect(mismatchSend.status).toBe(403);
    expect(((await mismatchSend.json()) as { code?: string }).code).toBe(
      "wa_credential_set_mismatch",
    );
    expect(graphCalls).toHaveLength(0);

    // 2. Cross-tenant phone conflict
    const sharedPhone = uid("ph_shared");
    const ownerA = uid("m_ownerA");
    const ownerB = uid("m_ownerB");
    await upsertTenantChannels(ownerA, (cur) => ({
      ...cur,
      whatsapp: {
        connected: true,
        connectionMode: "manual",
        phoneNumberId: sharedPhone,
        wabaId: uid("waba_a"),
        accessToken: "merchant_tok_owner_a",
        displayPhone: "+2348066661111",
        updatedAt: new Date().toISOString(),
      },
    }));
    await upsertTenantChannels(ownerB, (cur) => ({
      ...cur,
      whatsapp: {
        connected: true,
        connectionMode: "manual",
        phoneNumberId: sharedPhone,
        wabaId: uid("waba_b"),
        accessToken: "merchant_tok_owner_b",
        displayPhone: "+2348066661111",
        updatedAt: new Date().toISOString(),
      },
    }));

    installMockFetch(ownerB, graphCalls);
    const conflictSend = await callApi(
      makeAuthRequest("https://selliboo.test/api/whatsapp/send", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          customerName: "Kemi",
          customerPhone: "08031234567",
          message: "Order update",
        }),
      }),
    );
    expect(conflictSend.status).toBe(403);
    expect(((await conflictSend.json()) as { code?: string }).code).toBe("meta_asset_conflict");
    expect(graphCalls).toHaveLength(0);
  });

  it("prevents Embedded Signup from inheriting WHATSAPP_ACCESS_TOKEN and rejects mismatched WABA or platform phone", async () => {
    process.env["META_APP_ID"] = "meta_app_test_1";
    process.env["META_APP_SECRET"] = "meta_secret_test_1";

    const merchantId = uid("m_emb");
    const graphCalls: RecordedGraphCall[] = [];
    installMockFetch(merchantId, graphCalls, (url) => {
      if (url.includes("/oauth/access_token")) {
        return new Response(JSON.stringify({ access_token: "emb_merchant_tok_777" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("ph_emb_bad")) {
        return new Response(
          JSON.stringify({
            id: "ph_emb_bad",
            display_phone_number: "+2348077771111",
            verified_name: "Mismatch Biz",
            whatsapp_business_account: { id: "waba_real_777" },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return undefined;
    });

    // 1. Without code: must NOT fall back to platform token
    const embPhone = uid("ph_emb_notok");
    const noCodeRes = await callApi(
      makeAuthRequest("https://selliboo.test/api/meta/embedded-signup/complete", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          wabaId: uid("waba_emb"),
          phoneNumberId: embPhone,
          displayPhone: "+2348077770000",
        }),
      }),
    );
    expect(noCodeRes.status).toBe(200);
    expect(graphCalls).toHaveLength(0);
    const saved = await getTenantChannels(merchantId);
    expect(saved?.whatsapp?.accessToken).toBeUndefined();
    expect(saved?.whatsapp?.capabilitiesSnapshot?.tokenStatus).toBe("missing");

    // 2. Platform phoneNumberId rejected
    const platRes = await callApi(
      makeAuthRequest("https://selliboo.test/api/meta/embedded-signup/complete", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          wabaId: uid("waba_emb_p"),
          phoneNumberId: PLATFORM_LEGACY_PHONE_ID,
        }),
      }),
    );
    expect(platRes.status).toBe(400);
    expect(((await platRes.json()) as { code?: string }).code).toBe(
      "wa_platform_credential_forbidden",
    );

    // 3. Code exchange with WABA mismatch rejected
    const badWabaRes = await callApi(
      makeAuthRequest("https://selliboo.test/api/meta/embedded-signup/complete", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          code: "valid_signup_code_123",
          wabaId: "waba_wrong_123",
          phoneNumberId: "ph_emb_bad",
        }),
      }),
    );
    expect(badWabaRes.status).toBe(400);
    expect(((await badWabaRes.json()) as { code?: string }).code).toBe(
      "wa_credential_set_mismatch",
    );
    for (const c of graphCalls) {
      expect(c.authHeader).not.toContain(PLATFORM_LEGACY_TOKEN);
      expect(c.authHeader).not.toContain(PLATFORM_DEDICATED_TOKEN);
    }
  });

  it("never uses global env token during health check, template sync, or inbound webhook media download", async () => {
    const merchantId = uid("m_ops");
    const slug = uid("shop_ops");
    const phoneId = uid("ph_ops");
    const appSecret = "wh_test_secret_123";
    process.env["META_APP_SECRET"] = appSecret;
    process.env["WHATSAPP_APP_SECRET"] = appSecret;

    await upsertStorefront({
      userId: merchantId,
      businessName: "Ops Test Shop",
      businessType: "fashion",
      slug,
      headline: "Lagos fashion",
      about: "Test storefront",
      whatsappPhone: "2348088881111",
      deliveryNote: "Same day",
      published: true,
      products: [],
      sections: [],
    });
    // Merchant has phoneNumberId + wabaId, NO accessToken
    await upsertTenantChannels(merchantId, (cur) => ({
      ...cur,
      whatsapp: {
        connected: true,
        connectionMode: "oauth",
        phoneNumberId: phoneId,
        wabaId: uid("waba_ops"),
        displayPhone: "+2348088881111",
        updatedAt: new Date().toISOString(),
      },
    }));

    const graphCalls: RecordedGraphCall[] = [];
    installMockFetch(merchantId, graphCalls);

    const healthRes = await callApi(
      makeAuthRequest("https://selliboo.test/api/channels/health", { method: "POST" }),
    );
    expect(healthRes.status).toBe(200);
    const healthJson = (await healthRes.json()) as {
      channels?: { whatsapp?: { health?: { status?: string } } };
    };
    expect(healthJson.channels?.whatsapp?.health?.status).toBe("warning");

    const tplRes = await callApi(
      makeAuthRequest("https://selliboo.test/api/settings/templates/sync", { method: "POST" }),
    );
    expect(tplRes.status).toBe(200);
    const tplJson = (await tplRes.json()) as { syncedFromMeta: boolean; code?: string };
    expect(tplJson.syncedFromMeta).toBe(false);
    expect(tplJson.code).toBe("wa_credential_set_incomplete");

    // Signed inbound WhatsApp image webhook must NOT fetch media using global env token
    const webhookBody = JSON.stringify({
      object: "whatsapp_business_account",
      entry: [
        {
          id: "waba_ops_entry",
          changes: [
            {
              field: "messages",
              value: {
                messaging_product: "whatsapp",
                metadata: {
                  display_phone_number: "+2348088881111",
                  phone_number_id: phoneId,
                },
                contacts: [{ wa_id: "2348039990000", profile: { name: "Ngozi" } }],
                messages: [
                  {
                    id: `wamid.img_${crypto.randomUUID().slice(0, 8)}`,
                    from: "2348039990000",
                    timestamp: String(Math.floor(Date.now() / 1000)),
                    type: "image",
                    image: { id: "media_id_should_not_fetch", caption: "Receipt" },
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    const sig = `sha256=${crypto.createHmac("sha256", appSecret).update(webhookBody).digest("hex")}`;
    const whRes = await callApi(
      new Request(`https://selliboo.test/api/webhooks/whatsapp`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-hub-signature-256": sig,
        },
        body: webhookBody,
      }),
    );
    expect(whRes.status).toBe(200);
    expect(graphCalls).toHaveLength(0);
  });

  it("sends strictly with the merchant's own verified credential set when complete", async () => {
    const merchantId = uid("m_ok");
    const merchantPhone = uid("ph_ok");
    const merchantWaba = uid("waba_ok");
    const merchantToken = "EAAG_MERCHANT_DEDICATED_TOKEN_555";

    await upsertTenantChannels(merchantId, (cur) => ({
      ...cur,
      whatsapp: {
        connected: true,
        connectionMode: "manual",
        phoneNumberId: merchantPhone,
        wabaId: merchantWaba,
        accessToken: merchantToken,
        displayPhone: "+2348099995555",
        updatedAt: new Date().toISOString(),
      },
    }));

    await addPendingInquiry({
      id: `wa_iso_${crypto.randomUUID()}`,
      slug: `shop-${merchantId}`,
      userId: merchantId,
      customerName: "Sade",
      customerPhone: "2348031234567",
      channel: "WhatsApp",
      sectionTitle: "WhatsApp message",
      body: "Hi, is my order ready?",
      createdAt: new Date().toISOString(),
      syncedToSupabase: false,
    });

    const graphCalls: RecordedGraphCall[] = [];
    installMockFetch(merchantId, graphCalls);

    const res = await callApi(
      makeAuthRequest("https://selliboo.test/api/whatsapp/send", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          customerName: "Sade",
          customerPhone: "08031234567",
          message: "Order #1042 confirmed!",
        }),
      }),
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as { sentViaCloudApi: boolean; cloudApiConfigured: boolean };
    expect(json.sentViaCloudApi).toBe(true);
    expect(json.cloudApiConfigured).toBe(true);
    expect(graphCalls).toHaveLength(1);
    expect(graphCalls[0]?.url).toContain(`/${merchantPhone}/messages`);
    expect(graphCalls[0]?.authHeader).toBe(`Bearer ${merchantToken}`);
    expect(graphCalls[0]?.url).not.toContain(PLATFORM_LEGACY_PHONE_ID);
    expect(graphCalls[0]?.url).not.toContain(PLATFORM_DEDICATED_PHONE_ID);

    const mineRes = await callApi(makeAuthRequest("https://selliboo.test/api/storefront/mine"));
    const mineJson = (await mineRes.json()) as {
      envStatus: { whatsappCloudApiConfigured: boolean };
    };
    expect(mineJson.envStatus.whatsappCloudApiConfigured).toBe(true);
  });

  it("isolates platform-owned WhatsApp messaging strictly to authorized Selliboo operational calls", async () => {
    const graphCalls: RecordedGraphCall[] = [];
    installMockFetch("platform", graphCalls);

    expect(isPlatformWhatsAppConfigured()).toBe(true);
    expect(
      matchesPlatformWhatsAppCredential({ accessToken: PLATFORM_DEDICATED_TOKEN }).matchesToken,
    ).toBe(true);
    expect(
      matchesPlatformWhatsAppCredential({ phoneNumberId: PLATFORM_LEGACY_PHONE_ID })
        .matchesPhoneNumberId,
    ).toBe(true);
    expect(
      matchesPlatformWhatsAppCredential({
        accessToken: "merchant_random_token",
        phoneNumberId: "999888777",
      }).matchesAny,
    ).toBe(false);

    // Rejects non-allowlisted / merchant purpose
    const badPurpose = await sendPlatformOperationalWhatsAppText({
      purpose: "merchant_order_receipt" as unknown as PlatformWhatsAppOperationalPurpose,
      authorizedBy: { kind: "super_admin", email: "ops@selliboo.com" },
      recipientPhone: "08031234567",
      text: "Not allowed",
    });
    expect(badPurpose.sent).toBe(false);
    expect(badPurpose.code).toBe("platform_whatsapp_purpose_denied");

    // Rejects unauthorized caller
    const badCaller = await sendPlatformOperationalWhatsAppText({
      purpose: "platform_security_alert",
      authorizedBy: { kind: "super_admin", email: "not-an-email" },
      recipientPhone: "08031234567",
      text: "Not allowed",
    });
    expect(badCaller.sent).toBe(false);
    expect(badCaller.code).toBe("platform_whatsapp_caller_unauthorized");
    expect(graphCalls).toHaveLength(0);

    // Rejects incomplete platform credential set (missing WABA ID)
    delete process.env["PLATFORM_WHATSAPP_WABA_ID"];
    delete process.env["WHATSAPP_WABA_ID"];
    expect(isPlatformWhatsAppConfigured()).toBe(false);
    const incomplete = await sendPlatformOperationalWhatsAppText({
      purpose: "platform_security_alert",
      authorizedBy: { kind: "super_admin", email: "ops@selliboo.com" },
      recipientPhone: "08031234567",
      text: "Alert",
    });
    expect(incomplete.sent).toBe(false);
    expect(incomplete.code).toBe("platform_whatsapp_not_configured");
    expect(graphCalls).toHaveLength(0);

    // Restored complete set -> succeeds strictly with dedicated platform credentials
    process.env["PLATFORM_WHATSAPP_WABA_ID"] = PLATFORM_DEDICATED_WABA_ID;
    const ok = await sendPlatformOperationalWhatsAppText({
      purpose: "platform_security_alert",
      authorizedBy: { kind: "super_admin", email: "ops@selliboo.com" },
      recipientPhone: "08031234567",
      text: "Security notice: admin login detected.",
    });
    expect(ok.sent).toBe(true);
    expect(graphCalls).toHaveLength(1);
    expect(graphCalls[0]?.url).toContain(`/${PLATFORM_DEDICATED_PHONE_ID}/messages`);
    expect(graphCalls[0]?.authHeader).toBe(`Bearer ${PLATFORM_DEDICATED_TOKEN}`);
  });

  it("enforces static module boundary: only platform-whatsapp.server.ts references platform WhatsApp env vars", () => {
    const serverDir = path.resolve(process.cwd(), "src/server");
    const files = fs.readdirSync(serverDir).filter((f) => f.endsWith(".ts"));
    const forbiddenTokens = [
      "WHATSAPP_ACCESS_TOKEN",
      "WHATSAPP_PHONE_NUMBER_ID",
      "WHATSAPP_WABA_ID",
      "PLATFORM_WHATSAPP_ACCESS_TOKEN",
      "PLATFORM_WHATSAPP_PHONE_NUMBER_ID",
      "PLATFORM_WHATSAPP_WABA_ID",
    ];
    const violations: string[] = [];
    for (const file of files) {
      if (file === "platform-whatsapp.server.ts") continue;
      const content = fs.readFileSync(path.join(serverDir, file), "utf8");
      for (const token of forbiddenTokens) {
        if (content.includes(token)) {
          violations.push(`${file} references ${token}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it("verifies WhatsApp health and repairs webhooks when Meta rejects whatsapp_business_account field (#100) on phone node", async () => {
    const merchantId = uid("m_wa_100");
    const phoneId = uid("ph_100");
    const wabaId = uid("waba_100");
    const graphCalls: RecordedGraphCall[] = [];

    await upsertTenantChannels(merchantId, (cur) => ({
      ...cur,
      whatsapp: {
        connected: true,
        connectionMode: "oauth",
        displayPhone: "+2347046683389",
        phoneNumberId: phoneId,
        wabaId,
        accessToken: "merchant_wa_tok_real_100",
        updatedAt: new Date().toISOString(),
        lastHealthCheck: {
          status: "warning",
          detail: "Cloud API verified · Webhook repair needed",
          checkedAt: new Date().toISOString(),
        },
      },
    }));

    installMockFetch(merchantId, graphCalls, (url, init) => {
      if (url.includes(`/${phoneId}?`) && url.includes("whatsapp_business_account")) {
        return new Response(
          JSON.stringify({
            error: {
              message:
                "(#100) Tried accessing nonexisting field (whatsapp_business_account) on node type (WhatsAppBusinessPhoneNumber)",
              type: "OAuthException",
              code: 100,
            },
          }),
          { status: 400, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes(`/${phoneId}?`)) {
        return new Response(
          JSON.stringify({
            id: phoneId,
            display_phone_number: "+234 704 668 3389",
            verified_name: "Selliboo Merchant",
            quality_rating: "GREEN",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes(`/${wabaId}/phone_numbers`)) {
        return new Response(JSON.stringify({ data: [{ id: phoneId }] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes(`/${wabaId}/subscribed_apps`)) {
        return new Response(
          JSON.stringify(
            init?.method === "POST" ? { success: true } : { data: [{ id: "meta_app_test_1" }] },
          ),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (
        url.includes("/me/businesses") ||
        url.includes("/me/assigned_whatsapp_business_accounts")
      ) {
        return new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return undefined;
    });

    const healthRes = await callApi(
      makeAuthRequest("https://selliboo.test/api/channels/health", {
        method: "POST",
      }),
    );
    expect(healthRes.status).toBe(200);
    const healthJson = (await healthRes.json()) as {
      channels?: { whatsapp?: { health?: { status?: string; detail?: string } } };
    };
    expect(healthJson.channels?.whatsapp?.health?.status).toBe("healthy");
    expect(healthJson.channels?.whatsapp?.health?.detail).toContain("WABA webhooks active");
    expect(healthJson.channels?.whatsapp?.health?.detail).not.toContain("(#100)");
  });

  it("ingests inbound customer WhatsApp messages via unified /api/webhooks/meta for OAuth WABA connections", async () => {
    const merchantId = uid("m_wa_meta_unified");
    const phoneId = uid("ph_meta_u");
    const wabaId = uid("waba_meta_u");
    const slug = uid("shop-wa-u").toLowerCase();

    process.env["META_APP_ID"] = "777888999000111";
    process.env["META_APP_SECRET"] = "meta-oauth-secret-unified-wa";

    await upsertStorefront({
      userId: merchantId,
      slug,
      businessName: "Unified Meta Store",
      businessType: "fashion",
      headline: "Unified Meta Store",
      about: "Test storefront",
      deliveryNote: "Same day",
      whatsappPhone: "+2347046683389",
      published: true,
      products: [],
      sections: [],
    });
    await upsertTenantChannels(merchantId, (cur) => ({
      ...cur,
      whatsapp: {
        connected: true,
        connectionMode: "oauth",
        appId: "777888999000111",
        displayPhone: "+2347046683389",
        phoneNumberId: phoneId,
        wabaId,
        accessToken: "merchant_wa_tok_unified",
        updatedAt: new Date().toISOString(),
      },
    }));

    const payload = JSON.stringify({
      object: "whatsapp_business_account",
      entry: [
        {
          id: wabaId,
          changes: [
            {
              field: "messages",
              value: {
                messaging_product: "whatsapp",
                metadata: {
                  phone_number_id: phoneId,
                  display_phone_number: "+2347046683389",
                },
                contacts: [{ wa_id: "2348091112233", profile: { name: "Ada Customer" } }],
                messages: [
                  {
                    id: `wamid.unified.${crypto.randomUUID()}`,
                    from: "2348091112233",
                    timestamp: String(Math.floor(Date.now() / 1000)),
                    type: "text",
                    text: { body: "Hello, is the black gown still available?" },
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    const sig = `sha256=${crypto
      .createHmac("sha256", "meta-oauth-secret-unified-wa")
      .update(Buffer.from(payload, "utf8"))
      .digest("hex")}`;

    const res = await callApi(
      new Request("https://selliboo.test/api/webhooks/meta", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-hub-signature-256": sig,
        },
        body: payload,
      }),
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as { ingested: number; ignored: number };
    expect(json.ingested).toBe(1);
    expect(json.ignored).toBe(0);

    const pending = await getPendingItemsForUser(merchantId);
    expect(pending.inquiries).toHaveLength(1);
    expect(pending.inquiries[0]?.channel).toBe("WhatsApp");
    expect(pending.inquiries[0]?.customerName).toBe("Ada Customer");
    expect(pending.inquiries[0]?.body).toBe("Hello, is the black gown still available?");
  });

  it("ingests inbound WhatsApp messages on /api/webhooks/whatsapp/app/:metaAppId and heals stale businessId-as-wabaId", async () => {
    const merchantId = uid("m_wa_app_scoped");
    const phoneId = uid("ph_app_scoped");
    const staleBizId = uid("biz_not_waba");
    const realWabaId = uid("waba_real_scoped");
    const slug = uid("shop-wa-scoped").toLowerCase();

    process.env["META_APP_ID"] = "555666777888999";
    process.env["META_APP_SECRET"] = "meta-oauth-secret-scoped-wa";
    delete process.env["WHATSAPP_APP_SECRET"];

    await upsertStorefront({
      userId: merchantId,
      slug,
      businessName: "App Scoped WA Store",
      businessType: "fashion",
      headline: "App Scoped WA Store",
      about: "Test storefront",
      deliveryNote: "Same day",
      whatsappPhone: "+2347046683389",
      published: true,
      products: [],
      sections: [],
    });
    await upsertTenantChannels(merchantId, (cur) => ({
      ...cur,
      whatsapp: {
        connected: true,
        connectionMode: "oauth",
        appId: "555666777888999",
        displayPhone: "+2347046683389",
        phoneNumberId: phoneId,
        businessId: staleBizId,
        // Stale bug state where businessId was saved instead of real WABA ID
        wabaId: staleBizId,
        accessToken: "merchant_wa_tok_scoped",
        updatedAt: new Date().toISOString(),
      },
    }));

    const payload = JSON.stringify({
      object: "whatsapp_business_account",
      entry: [
        {
          id: realWabaId,
          changes: [
            {
              field: "messages",
              value: {
                messaging_product: "whatsapp",
                metadata: {
                  phone_number_id: phoneId,
                  display_phone_number: "+2347046683389",
                },
                contacts: [{ wa_id: "2348012345678", profile: { name: "Tunde Buyer" } }],
                messages: [
                  {
                    id: `wamid.scoped.${crypto.randomUUID()}`,
                    from: "2348012345678",
                    timestamp: String(Math.floor(Date.now() / 1000)),
                    type: "text",
                    text: { body: "How much for delivery to Ikeja?" },
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    const sig = `sha256=${crypto
      .createHmac("sha256", "meta-oauth-secret-scoped-wa")
      .update(Buffer.from(payload, "utf8"))
      .digest("hex")}`;

    const res = await callApi(
      new Request("https://selliboo.test/api/webhooks/whatsapp/app/555666777888999", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-hub-signature-256": sig,
        },
        body: payload,
      }),
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as { ingested: number; ignored: number };
    expect(json.ingested).toBe(1);
    expect(json.ignored).toBe(0);

    const pending = await getPendingItemsForUser(merchantId);
    expect(pending.inquiries).toHaveLength(1);
    expect(pending.inquiries[0]?.body).toBe("How much for delivery to Ikeja?");

    const refreshed = await getTenantChannels(merchantId);
    expect(refreshed?.whatsapp?.wabaId).toBe(realWabaId);
  });

  it("verifies GET /api/webhooks/whatsapp/app/:metaAppId using META_VERIFY_TOKEN while keeping unscoped GET isolated", async () => {
    process.env["META_APP_ID"] = "444555666777888";
    process.env["META_VERIFY_TOKEN"] = "meta-verify-app-scoped-only";
    delete process.env["WHATSAPP_VERIFY_TOKEN"];
    delete process.env["WHATSAPP_USE_META_APP_SECRET"];

    // 1. Unscoped /api/webhooks/whatsapp must still fail closed (503) without WHATSAPP_VERIFY_TOKEN
    const unscopedRes = await callApi(
      new Request(
        "https://selliboo.test/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=meta-verify-app-scoped-only&hub.challenge=chal_unscoped",
      ),
    );
    expect(unscopedRes.status).toBe(503);

    // 2. App-scoped /api/webhooks/whatsapp/app/:metaAppId succeeds with META_VERIFY_TOKEN
    const scopedOkRes = await callApi(
      new Request(
        "https://selliboo.test/api/webhooks/whatsapp/app/444555666777888?hub.mode=subscribe&hub.verify_token=meta-verify-app-scoped-only&hub.challenge=chal_scoped_ok",
      ),
    );
    expect(scopedOkRes.status).toBe(200);
    expect(await scopedOkRes.text()).toBe("chal_scoped_ok");

    // 3. Mismatched token still returns 403
    const scopedBadRes = await callApi(
      new Request(
        "https://selliboo.test/api/webhooks/whatsapp/app/444555666777888?hub.mode=subscribe&hub.verify_token=wrong-token&hub.challenge=chal_bad",
      ),
    );
    expect(scopedBadRes.status).toBe(403);
  });

  it("ingests inbound WhatsApp messages on /api/webhooks/meta when META_APP_ID is unset and tolerates numeric timestamps / nullable fields", async () => {
    const merchantId = uid("m_wa_no_env_appid");
    const phoneId = uid("ph_no_env_appid");
    const wabaId = uid("waba_no_env_appid");
    const slug = uid("shop-no-env-appid").toLowerCase();

    delete process.env["META_APP_ID"];
    process.env["META_APP_SECRET"] = "meta-secret-without-env-appid";
    process.env["META_VERIFY_TOKEN"] = "meta-verify-without-env-appid";

    await upsertStorefront({
      userId: merchantId,
      slug,
      businessName: "No AppId Store",
      businessType: "fashion",
      headline: "No AppId Store",
      about: "Test storefront",
      deliveryNote: "Same day",
      whatsappPhone: "+2347046683389",
      published: true,
      products: [],
      sections: [],
    });
    await upsertTenantChannels(merchantId, (cur) => ({
      ...cur,
      whatsapp: {
        connected: true,
        connectionMode: "oauth",
        appId: "999000111222333",
        displayPhone: "+2347046683389",
        phoneNumberId: phoneId,
        wabaId,
        accessToken: "merchant_wa_tok_no_env",
        updatedAt: new Date().toISOString(),
      },
    }));

    const payload = JSON.stringify({
      object: "whatsapp_business_account",
      entry: [
        {
          id: wabaId,
          changes: [
            {
              field: "messages",
              value: {
                messaging_product: "whatsapp",
                metadata: {
                  phone_number_id: phoneId,
                  display_phone_number: "+2347046683389",
                },
                contacts: [{ wa_id: "2348090001122", profile: { name: "Chika Buyer" } }],
                messages: [
                  {
                    id: `wamid.num.${crypto.randomUUID()}`,
                    from: "2348090001122",
                    timestamp: Math.floor(Date.now() / 1000),
                    type: "text",
                    text: { body: "Do you deliver to Abuja?" },
                    interactive: null,
                  },
                ],
                statuses: null,
              },
            },
          ],
        },
      ],
    });
    const sig = `sha256=${crypto
      .createHmac("sha256", "meta-secret-without-env-appid")
      .update(Buffer.from(payload, "utf8"))
      .digest("hex")}`;

    const graphCalls: RecordedGraphCall[] = [];
    installMockFetch(merchantId, graphCalls);

    const res = await callApi(
      new Request("https://selliboo.test/api/webhooks/meta", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-hub-signature-256": sig,
        },
        body: payload,
      }),
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as { ingested: number; ignored: number };
    expect(json.ingested).toBe(1);
    expect(json.ignored).toBe(0);

    const pending = await getPendingItemsForUser(merchantId);
    expect(pending.inquiries).toHaveLength(1);
    expect(pending.inquiries[0]?.customerName).toBe("Chika Buyer");
    expect(pending.inquiries[0]?.body).toBe("Do you deliver to Abuja?");

    // Verify /api/meta/webhooks/health exposes safe readiness + tenant delivery diagnostics without secrets
    const healthRes = await callApi(
      makeAuthRequest("https://selliboo.test/api/meta/webhooks/health"),
    );
    expect(healthRes.status).toBe(200);
    const healthRaw = await healthRes.text();
    expect(healthRaw).not.toContain("meta-secret-without-env-appid");
    expect(healthRaw).not.toContain("meta-verify-without-env-appid");
    const healthJson = JSON.parse(healthRaw) as {
      whatsappDiagnostics?: {
        appScopedReady: boolean;
        metaUnifiedReady: boolean;
        anyInboundReady: boolean;
        recentTenantEvents: Array<{ eventType: string; status: string }>;
      };
    };
    expect(healthJson.whatsappDiagnostics?.metaUnifiedReady).toBe(true);
    expect(healthJson.whatsappDiagnostics?.anyInboundReady).toBe(true);
    expect(healthJson.whatsappDiagnostics?.recentTenantEvents.length).toBeGreaterThanOrEqual(1);
  });
});
