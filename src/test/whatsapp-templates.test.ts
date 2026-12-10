import crypto from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handleApiRequest, syncPaymentOutcomeToSupabaseAndReceipt } from "../server/api.server";
import { upsertDiscoveredMetaAssets } from "../server/meta-platform.server";
import {
  addPendingInquiry,
  getTenantChannels,
  getTenantFollowUpsWorkspace,
  getTenantPaymentsWorkspace,
  getTenantSettingsWorkspace,
  updateTenantFollowUpsWorkspace,
  updateTenantPaymentsWorkspace,
  upsertStorefront,
  upsertTenantChannels,
} from "../server/storefront-store.server";
import type { PaymentRecord } from "../lib/storefront-types";
import { evaluateMetaChannelCapabilitySnapshot } from "../lib/meta-permissions";

const originalFetch = globalThis.fetch;

const SAVED_ENV_KEYS = ["META_APP_ID", "META_APP_SECRET", "WHATSAPP_APP_SECRET"] as const;

const savedEnv: Partial<Record<(typeof SAVED_ENV_KEYS)[number], string | undefined>> = {};

const WHATSAPP_WEBHOOK_SECRET = "wa_template_webhook_secret_test_123";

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

function signWebhookPayload(rawBody: string, secret = WHATSAPP_WEBHOOK_SECRET): string {
  return `sha256=${crypto.createHmac("sha256", secret).update(rawBody).digest("hex")}`;
}

interface GraphCall {
  url: string;
  method: string;
  authHeader: string;
  body: Record<string, unknown> | null;
}

function installTestFetch(params: {
  userId: string;
  graphCalls: GraphCall[];
  customGraphHandler?: (
    url: string,
    init?: RequestInit,
  ) => Response | Promise<Response> | undefined;
  supabaseRows?: {
    customers?: Array<Record<string, unknown>>;
    orders?: Array<Record<string, unknown>>;
    conversations?: Array<Record<string, unknown>>;
    messages?: Array<Record<string, unknown>>;
  };
}) {
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const rawUrl =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;

    if (rawUrl.includes("/auth/v1/user")) {
      return new Response(
        JSON.stringify({ id: params.userId, email: `${params.userId}@selliboo.test` }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }

    if (rawUrl.includes("/rest/v1/")) {
      const accept = new Headers(init?.headers).get("accept") || "";
      const isSingle = accept.includes("vnd.pgrst.object+json");
      let rows: Array<Record<string, unknown>> = [];
      if (rawUrl.includes("/customers")) rows = params.supabaseRows?.customers ?? [];
      else if (rawUrl.includes("/orders")) rows = params.supabaseRows?.orders ?? [];
      else if (rawUrl.includes("/conversations")) rows = params.supabaseRows?.conversations ?? [];
      else if (rawUrl.includes("/messages")) rows = params.supabaseRows?.messages ?? [];

      if (init?.method === "POST" || init?.method === "PATCH") {
        const body =
          typeof init.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {};
        const created = { id: uid("row"), ...body };
        return new Response(JSON.stringify(isSingle ? created : [created]), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (isSingle) {
        return new Response(JSON.stringify(rows[0] ?? null), {
          status: rows[0] ? 200 : 406,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify(rows), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    if (rawUrl.includes("graph.facebook.com")) {
      const headers = new Headers(init?.headers);
      let parsedBody: Record<string, unknown> | null = null;
      if (typeof init?.body === "string") {
        try {
          parsedBody = JSON.parse(init.body) as Record<string, unknown>;
        } catch {
          parsedBody = null;
        }
      }
      params.graphCalls.push({
        url: rawUrl,
        method: init?.method ?? "GET",
        authHeader: headers.get("authorization") ?? "",
        body: parsedBody,
      });
      if (params.customGraphHandler) {
        const custom = await params.customGraphHandler(rawUrl, init);
        if (custom) return custom;
      }
      return new Response(
        JSON.stringify({
          messaging_product: "whatsapp",
          messages: [{ id: `wamid.test_${crypto.randomUUID().slice(0, 8)}` }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }

    throw new Error(`Unexpected fetch URL in whatsapp-templates test: ${rawUrl}`);
  }) as typeof fetch;
}

async function seedMerchantWhatsAppCredentials(params: {
  userId: string;
  grantedScopes?: string[];
  connectionMode?: "oauth" | "manual";
}) {
  const slug = `shop-${params.userId}`;
  const phoneId = uid("wa_phone");
  const wabaId = uid("wa_waba");
  const token = `EAAG_MERCHANT_TPL_${crypto.randomUUID().slice(0, 12)}`;
  const displayPhone = `+23480${Math.floor(10000000 + Math.random() * 89999999)}`;

  await upsertStorefront({
    userId: params.userId,
    slug,
    businessName: "Kolawole Clothiers",
    businessType: "fashion",
    headline: "Kolawole Clothiers",
    about: "Test merchant storefront",
    whatsappPhone: displayPhone,
    deliveryNote: "Same day dispatch",
    published: true,
    products: [],
    sections: [],
    updatedAt: new Date().toISOString(),
  });

  const grantedScopes = params.grantedScopes ?? [
    "whatsapp_business_management",
    "whatsapp_business_messaging",
  ];
  const waSnapshot = evaluateMetaChannelCapabilitySnapshot({
    channel: "whatsapp",
    provider: "meta",
    assetId: phoneId,
    assetName: "Kolawole Clothiers",
    tokenStatus: "valid",
    grantedScopes,
    declinedScopes: [],
    assetTasks: ["MANAGE", "MESSAGING"],
  });

  await upsertTenantChannels(params.userId, (cur) => ({
    ...cur,
    whatsapp: {
      connected: true,
      connectionMode: params.connectionMode ?? "oauth",
      phoneNumberId: phoneId,
      wabaId,
      accessToken: token,
      displayPhone,
      appId: "meta_app_test",
      appSecret: WHATSAPP_WEBHOOK_SECRET,
      capabilitiesSnapshot: waSnapshot,
      updatedAt: new Date().toISOString(),
    },
  }));

  await upsertDiscoveredMetaAssets({
    userId: params.userId,
    provider: "whatsapp_embedded",
    grantedScopes: params.grantedScopes ?? [
      "whatsapp_business_management",
      "whatsapp_business_messaging",
    ],
    declinedScopes: [],
    assets: [
      {
        id: `asset_wa_${phoneId}`,
        assetType: "whatsapp_waba",
        assetId: phoneId,
        wabaId,
        provider: "whatsapp_embedded",
        name: "Kolawole Clothiers",
        handle: displayPhone,
        tasks: ["MANAGE", "MESSAGING"],
        selected: true,
        state: "subscribed_healthy",
        apiVersion: "v21.0",
        lastCheckedAt: new Date().toISOString(),
      },
    ],
  });

  return { slug, phoneId, wabaId, token, displayPhone };
}

beforeEach(() => {
  for (const k of SAVED_ENV_KEYS) {
    savedEnv[k] = process.env[k];
  }
  process.env["WHATSAPP_APP_SECRET"] = WHATSAPP_WEBHOOK_SECRET;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  for (const k of SAVED_ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  vi.restoreAllMocks();
});

describe("WhatsApp template messaging", () => {
  it("syncs templates from the merchant WABA strictly with merchant credentials and preserves Meta statuses", async () => {
    const merchantId = uid("tpl_sync");
    const creds = await seedMerchantWhatsAppCredentials({ userId: merchantId });
    const graphCalls: GraphCall[] = [];

    installTestFetch({
      userId: merchantId,
      graphCalls,
      customGraphHandler: (url) => {
        if (url.includes(`/${creds.phoneId}?fields=whatsapp_business_account`)) {
          return new Response(JSON.stringify({ whatsapp_business_account: { id: creds.wabaId } }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (url.includes(`/${creds.wabaId}/message_templates`)) {
          return new Response(
            JSON.stringify({
              data: [
                {
                  id: "meta_tpl_1",
                  name: "order_receipt_v1",
                  language: "en_US",
                  category: "UTILITY",
                  status: "APPROVED",
                  quality_score: { score: "GREEN" },
                  components: [
                    {
                      type: "HEADER",
                      format: "TEXT",
                      text: "Receipt {{1}}",
                      example: { header_text: ["Kolawole"] },
                    },
                    {
                      type: "BODY",
                      text: "Hi {{1}}, payment of {{2}} for Order #{{3}} was confirmed.",
                      example: { body_text: [["Ada", "₦25,000", "101"]] },
                    },
                    { type: "FOOTER", text: "Thank you for shopping" },
                  ],
                },
                {
                  id: "meta_tpl_2",
                  name: "promo_weekend",
                  language: "en",
                  category: "MARKETING",
                  status: "REJECTED",
                  rejected_reason: "PROMOTIONAL_CONTENT",
                  components: [{ type: "BODY", text: "20% off today!" }],
                },
                {
                  id: "meta_tpl_3",
                  name: "delivery_paused",
                  language: "en_GB",
                  category: "UTILITY",
                  status: "PAUSED",
                  components: [
                    {
                      type: "BODY",
                      text: "Driver is outside for {{1}}",
                      example: { body_text: [["#102"]] },
                    },
                  ],
                },
                {
                  id: "meta_tpl_4",
                  name: "legacy_notice",
                  language: "pcm",
                  category: "UTILITY",
                  status: "DISABLED",
                  components: [{ type: "BODY", text: "Your package don land" }],
                },
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return undefined;
      },
    });

    const res = await callApi(
      makeAuthRequest("https://selliboo.test/api/settings/templates/sync", { method: "POST" }),
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      syncedFromMeta: boolean;
      message: string;
      templates: Array<{
        name: string;
        status: string;
        language: string;
        rejectionReason?: string;
      }>;
    };
    expect(json.syncedFromMeta).toBe(true);
    expect(json.templates).toHaveLength(4);
    expect(json.templates.find((t) => t.name === "order_receipt_v1")?.status).toBe("approved");
    expect(json.templates.find((t) => t.name === "order_receipt_v1")?.language).toBe("en_US");
    expect(json.templates.find((t) => t.name === "promo_weekend")?.status).toBe("rejected");
    expect(json.templates.find((t) => t.name === "promo_weekend")?.rejectionReason).toBe(
      "PROMOTIONAL_CONTENT",
    );
    expect(json.templates.find((t) => t.name === "delivery_paused")?.status).toBe("paused");
    expect(json.templates.find((t) => t.name === "legacy_notice")?.status).toBe("disabled");

    // Must use only merchant token
    expect(graphCalls.length).toBeGreaterThanOrEqual(2);
    for (const c of graphCalls) {
      expect(c.authHeader).toBe(`Bearer ${creds.token}`);
    }
  });

  it("blocks template sync & creation when whatsapp_business_management scope is missing", async () => {
    const merchantId = uid("tpl_noscope");
    await seedMerchantWhatsAppCredentials({
      userId: merchantId,
      grantedScopes: ["whatsapp_business_messaging"],
    });
    const graphCalls: GraphCall[] = [];
    installTestFetch({ userId: merchantId, graphCalls });

    const syncRes = await callApi(
      makeAuthRequest("https://selliboo.test/api/settings/templates/sync", { method: "POST" }),
    );
    expect(syncRes.status).toBe(403);
    const syncJson = (await syncRes.json()) as { code?: string };
    expect(syncJson.code).toBe("meta_permission_missing");

    const createRes = await callApi(
      makeAuthRequest("https://selliboo.test/api/settings/templates/create", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "order_alert_v1",
          category: "UTILITY",
          language: "en_US",
          bodyText: "Hello {{1}}, order {{2}} is ready.",
          bodyExamples: ["Sade", "1042"],
        }),
      }),
    );
    expect(createRes.status).toBe(403);
    expect(graphCalls).toHaveLength(0);
  });

  it("validates template creation payloads and submits valid templates to Meta WABA for review", async () => {
    const merchantId = uid("tpl_create");
    const creds = await seedMerchantWhatsAppCredentials({ userId: merchantId });
    const graphCalls: GraphCall[] = [];
    installTestFetch({
      userId: merchantId,
      graphCalls,
      customGraphHandler: (url, init) => {
        if (url.includes(`/${creds.wabaId}/message_templates`) && init?.method === "POST") {
          return new Response(
            JSON.stringify({
              id: "waba_tpl_created_77",
              status: "PENDING",
              category: "UTILITY",
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return undefined;
      },
    });

    // Missing example values -> 400 validation failure, zero Meta calls
    const badRes = await callApi(
      makeAuthRequest("https://selliboo.test/api/settings/templates/create", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "order_dispatch_notice",
          category: "UTILITY",
          language: "en_US",
          bodyText: "Hi {{1}}, your order #{{2}} is on the way.",
          bodyExamples: ["Tolu"],
        }),
      }),
    );
    expect(badRes.status).toBe(400);
    expect(graphCalls).toHaveLength(0);

    // Valid template creation with header, body, footer & CTA URL button -> 201 pending
    const okRes = await callApi(
      makeAuthRequest("https://selliboo.test/api/settings/templates/create", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "order_dispatch_notice",
          category: "UTILITY",
          language: "en_US",
          headerFormat: "TEXT",
          headerText: "Order #{{1}}",
          headerExample: "1042",
          bodyText: "Hi {{1}}, your order #{{2}} has been dispatched.",
          bodyExamples: ["Tolu", "1042"],
          footerText: "Kolawole Clothiers",
          buttons: [
            {
              type: "URL",
              text: "Track receipt",
              url: "https://selliboo.test/doc/{{1}}",
              exampleUrl: "https://selliboo.test/doc/tok_123",
            },
          ],
        }),
      }),
    );
    expect(okRes.status).toBe(201);
    const createdJson = (await okRes.json()) as {
      ok: boolean;
      template: { id: string; status: string; language: string };
    };
    expect(createdJson.ok).toBe(true);
    expect(createdJson.template.status).toBe("pending");
    expect(createdJson.template.language).toBe("en_US");
    expect(graphCalls).toHaveLength(1);
    expect(graphCalls[0]?.authHeader).toBe(`Bearer ${creds.token}`);
    expect(graphCalls[0]?.body?.["name"]).toBe("order_dispatch_notice");
    expect(graphCalls[0]?.body?.["language"]).toBe("en_US");

    // Signed Meta webhook `message_template_status_update` promotes pending -> approved
    const statusHookPayload = JSON.stringify({
      object: "whatsapp_business_account",
      entry: [
        {
          id: creds.wabaId,
          changes: [
            {
              field: "message_template_status_update",
              value: {
                event: "APPROVED",
                message_template_id: "waba_tpl_created_77",
                message_template_name: "order_dispatch_notice",
                message_template_language: "en_US",
              },
            },
          ],
        },
      ],
    });
    const hookRes = await callApi(
      new Request("https://selliboo.test/api/webhooks/whatsapp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-hub-signature-256": signWebhookPayload(statusHookPayload),
        },
        body: statusHookPayload,
      }),
    );
    expect(hookRes.status).toBe(200);

    const settingsAfter = await getTenantSettingsWorkspace(merchantId);
    const promoted = settingsAfter.templates.find((t) => t.name === "order_dispatch_notice");
    expect(promoted?.status).toBe("approved");
  });

  it("enforces approved status, exact locale, category compatibility, variable validation, consent, and duplicate-notification guard without plain-text fallback", async () => {
    const merchantId = uid("tpl_guards");
    const creds = await seedMerchantWhatsAppCredentials({ userId: merchantId });
    const graphCalls: GraphCall[] = [];
    installTestFetch({ userId: merchantId, graphCalls });

    const settings = await getTenantSettingsWorkspace(merchantId);
    await (
      await import("../server/storefront-store.server")
    ).updateTenantSettingsWorkspace(merchantId, (cur) => ({
      ...cur,
      templates: [
        {
          id: "tpl_approved_util",
          metaTemplateId: "tpl_approved_util",
          name: "payment_receipt_util",
          category: "UTILITY",
          language: "en_US",
          status: "approved",
          body: "Hi {{1}}, payment of {{2}} received for Order #{{3}}.",
          wabaId: creds.wabaId,
          components: {
            header: { format: "TEXT", text: "Receipt #{{1}}", example: "1050" },
            body: {
              text: "Hi {{1}}, payment of {{2}} received for Order #{{3}}.",
              exampleValues: ["Chidi", "₦18,000", "1050"],
            },
          },
          updatedAt: new Date().toISOString(),
        },
        {
          id: "tpl_pending_util",
          name: "order_pending_tpl",
          category: "UTILITY",
          language: "en",
          status: "pending",
          body: "Hello {{1}}, pending review.",
          updatedAt: new Date().toISOString(),
        },
        {
          id: "tpl_approved_mkt",
          name: "weekend_promo",
          category: "MARKETING",
          language: "en_US",
          status: "approved",
          body: "Hi {{1}}, enjoy 15% off today!",
          updatedAt: new Date().toISOString(),
        },
      ],
    }));
    expect(settings.templates.length).toBeGreaterThanOrEqual(0);

    const customerPhone = "2348035550199";

    // 1. Pending template blocked (409)
    const pendingRes = await callApi(
      makeAuthRequest("https://selliboo.test/api/whatsapp/templates/send", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          templateId: "tpl_pending_util",
          language: "en",
          recipientPhone: customerPhone,
          customerName: "Chidi",
          variables: { "body:1": "Chidi" },
          contextSource: "orders",
          contextPurpose: "order_update",
        }),
      }),
    );
    expect(pendingRes.status).toBe(409);
    expect(((await pendingRes.json()) as { code: string }).code).toBe(
      "WHATSAPP_TEMPLATE_NOT_APPROVED",
    );

    // 2. Exact locale mismatch blocked (400)
    const localeRes = await callApi(
      makeAuthRequest("https://selliboo.test/api/whatsapp/templates/send", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          templateId: "tpl_approved_util",
          language: "en",
          recipientPhone: customerPhone,
          customerName: "Chidi",
          variables: {
            "header:1": "1050",
            "body:1": "Chidi",
            "body:2": "₦18,000",
            "body:3": "1050",
          },
          contextSource: "payments",
          contextPurpose: "payment_receipt",
        }),
      }),
    );
    expect(localeRes.status).toBe(400);
    expect(((await localeRes.json()) as { code: string }).code).toBe(
      "WHATSAPP_TEMPLATE_LOCALE_MISMATCH",
    );

    // 3. MARKETING category blocked for transactional order/payment contexts (400)
    const mktInPaymentRes = await callApi(
      makeAuthRequest("https://selliboo.test/api/whatsapp/templates/send", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          templateId: "tpl_approved_mkt",
          language: "en_US",
          recipientPhone: customerPhone,
          customerName: "Chidi",
          variables: { "body:1": "Chidi" },
          contextSource: "payments",
          contextPurpose: "payment_receipt",
        }),
      }),
    );
    expect(mktInPaymentRes.status).toBe(400);
    expect(((await mktInPaymentRes.json()) as { code: string }).code).toBe(
      "WHATSAPP_TEMPLATE_CATEGORY_MISMATCH",
    );

    // 4. Missing required template variables blocked (400)
    const missingVarsRes = await callApi(
      makeAuthRequest("https://selliboo.test/api/whatsapp/templates/send", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          templateId: "tpl_approved_util",
          language: "en_US",
          recipientPhone: customerPhone,
          customerName: "Chidi",
          variables: { "body:1": "Chidi" },
          contextSource: "payments",
          contextPurpose: "payment_receipt",
        }),
      }),
    );
    expect(missingVarsRes.status).toBe(400);
    expect(((await missingVarsRes.json()) as { code: string }).code).toBe(
      "WHATSAPP_TEMPLATE_VARIABLES_INVALID",
    );

    // 5. Missing customer opt-in blocked (403)
    const noConsentRes = await callApi(
      makeAuthRequest("https://selliboo.test/api/whatsapp/templates/send", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          templateId: "tpl_approved_util",
          language: "en_US",
          recipientPhone: customerPhone,
          customerName: "Chidi",
          variables: {
            "header:1": "1050",
            "body:1": "Chidi",
            "body:2": "₦18,000",
            "body:3": "1050",
          },
          contextSource: "payments",
          contextPurpose: "payment_receipt",
        }),
      }),
    );
    expect(noConsentRes.status).toBe(403);
    expect(((await noConsentRes.json()) as { code: string }).code).toBe("WHATSAPP_OPT_IN_REQUIRED");
    expect(graphCalls).toHaveLength(0);

    // 6. Grant UTILITY opt-in only -> MARKETING still blocked, UTILITY succeeds once, duplicate blocked
    const optInRes = await callApi(
      makeAuthRequest("https://selliboo.test/api/whatsapp/consent", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          contactKey: customerPhone,
          customerPhone,
          purpose: "transactional_utility",
          granted: true,
          source: "checkout_opt_in",
        }),
      }),
    );
    expect(optInRes.status).toBe(200);

    const mktNeedsOptInRes = await callApi(
      makeAuthRequest("https://selliboo.test/api/whatsapp/templates/send", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          templateId: "tpl_approved_mkt",
          language: "en_US",
          recipientPhone: customerPhone,
          customerName: "Chidi",
          variables: { "body:1": "Chidi" },
          contextSource: "followups",
          contextPurpose: "follow_up",
        }),
      }),
    );
    expect(mktNeedsOptInRes.status).toBe(403);
    expect(((await mktNeedsOptInRes.json()) as { code: string }).code).toBe(
      "WHATSAPP_MARKETING_OPT_IN_REQUIRED",
    );

    const firstSendRes = await callApi(
      makeAuthRequest("https://selliboo.test/api/whatsapp/templates/send", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          templateId: "tpl_approved_util",
          language: "en_US",
          recipientPhone: customerPhone,
          customerName: "Chidi",
          paymentKey: "ord:order_1050",
          orderId: "order_1050",
          variables: {
            "header:1": "1050",
            "body:1": "Chidi",
            "body:2": "₦18,000",
            "body:3": "1050",
          },
          contextSource: "payments",
          contextPurpose: "payment_receipt",
        }),
      }),
    );
    expect(firstSendRes.status).toBe(200);
    expect(graphCalls).toHaveLength(1);

    // Duplicate send with same content / idempotency blocked (409) with NO second Cloud API call
    const dupRes = await callApi(
      makeAuthRequest("https://selliboo.test/api/whatsapp/templates/send", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          templateId: "tpl_approved_util",
          language: "en_US",
          recipientPhone: customerPhone,
          customerName: "Chidi",
          paymentKey: "ord:order_1050",
          orderId: "order_1050",
          variables: {
            "header:1": "1050",
            "body:1": "Chidi",
            "body:2": "₦18,000",
            "body:3": "1050",
          },
          contextSource: "payments",
          contextPurpose: "payment_receipt",
        }),
      }),
    );
    expect(dupRes.status).toBe(409);
    expect(((await dupRes.json()) as { code: string }).code).toBe(
      "WHATSAPP_DUPLICATE_NOTIFICATION",
    );
    expect(graphCalls).toHaveLength(1);
  });

  it("blocks ordinary plain-text sends outside the 24h customer-service window across Inbox, Payments, and Follow-ups with zero fallback", async () => {
    const merchantId = uid("tpl_24h");
    const creds = await seedMerchantWhatsAppCredentials({ userId: merchantId });
    const graphCalls: GraphCall[] = [];
    const oldCustomerPhone = "2348091112233";

    // Seed an expired (>24h ago) inbound inquiry + payment record + follow-up draft
    await addPendingInquiry({
      id: `wa_old_${crypto.randomUUID()}`,
      slug: creds.slug,
      userId: merchantId,
      customerName: "Ngozi",
      customerPhone: oldCustomerPhone,
      channel: "WhatsApp",
      sectionTitle: "WhatsApp message",
      body: "Old message from 30 hours ago",
      createdAt: new Date(Date.now() - 30 * 3_600_000).toISOString(),
      syncedToSupabase: false,
    });

    await updateTenantPaymentsWorkspace(merchantId, (cur) => ({
      ...cur,
      transactions: {
        ...cur.transactions,
        "ord:ord_24h": {
          key: "ord:ord_24h",
          orderId: "ord_24h",
          orderNumber: 2401,
          customerName: "Ngozi",
          customerPhone: oldCustomerPhone,
          customerEmail: "ngozi@test.com",
          channel: "WhatsApp",
          itemsSummary: "Silk Scarf x1",
          orderAmount: 15000,
          platformFee: 0,
          providerFee: 0,
          customerFeeShare: 0,
          sellerFeeShare: 0,
          checkoutAmount: 15000,
          netSettlement: 15000,
          subaccountCode: "",
          reference: "OJA-2401-TEST",
          paymentUrl: "https://paystack.com/pay/test",
          expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
          amountPaid: 0,
          status: "awaiting",
          paystackStatus: "pending",
          paystackChannel: "",
          receiptSent: false,
          receiptMessage: "",
          receiptChannel: "",
          nudgeDraft: "Please complete your payment.",
          settlementStatus: "pending",
          settlementBatchId: "",
          refundStatus: "none",
          refundAmount: 0,
          refundReference: "",
          refundReason: "",
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      },
    }));

    await updateTenantFollowUpsWorkspace(merchantId, (cur) => ({
      ...cur,
      drafts: [
        {
          id: "fu_24h_test",
          ruleId: "unpaid_order_nudge",
          ruleName: "Unpaid Order Nudge",
          category: "unpaid_nudge",
          customerId: "cust_ngozi",
          customerName: "Ngozi",
          customerPhone: oldCustomerPhone,
          channel: "WhatsApp",
          orderNumber: 2401,
          orderAmount: 15000,
          paymentUrl: "https://paystack.com/pay/test",
          attachPaystackLink: false,
          isSample: false,
          message: "Friendly reminder for order #2401",
          status: "draft",
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      ],
    }));

    installTestFetch({ userId: merchantId, graphCalls });

    // Window check reports closed
    const winRes = await callApi(
      makeAuthRequest(
        `https://selliboo.test/api/whatsapp/window?phone=${encodeURIComponent(oldCustomerPhone)}&customerName=Ngozi`,
      ),
    );
    expect(winRes.status).toBe(200);
    const winJson = (await winRes.json()) as {
      cloudApiConfigured: boolean;
      window: { windowOpen: boolean; hoursRemaining: number };
    };
    expect(winJson.cloudApiConfigured).toBe(true);
    expect(winJson.window.windowOpen).toBe(false);
    expect(winJson.window.hoursRemaining).toBe(0);

    // 1. Inbox ordinary text send blocked (409)
    const inboxRes = await callApi(
      makeAuthRequest("https://selliboo.test/api/whatsapp/send", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          customerName: "Ngozi",
          customerPhone: oldCustomerPhone,
          message: "Ordinary text outside window",
        }),
      }),
    );
    expect(inboxRes.status).toBe(409);
    expect(((await inboxRes.json()) as { code: string }).code).toBe("WHATSAPP_24H_WINDOW_CLOSED");

    // 2. Payments ordinary nudge blocked (409)
    const payRes = await callApi(
      makeAuthRequest("https://selliboo.test/api/payments/send-nudge", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          key: "ord:ord_24h",
          kind: "nudge",
          message: "Please pay now",
        }),
      }),
    );
    expect(payRes.status).toBe(409);
    expect(((await payRes.json()) as { code: string }).code).toBe("WHATSAPP_24H_WINDOW_CLOSED");

    // 3. Follow-ups ordinary draft send blocked (409)
    const fuRes = await callApi(
      makeAuthRequest("https://selliboo.test/api/follow-ups/drafts/fu_24h_test/send", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ bypassCap: true }),
      }),
    );
    expect(fuRes.status).toBe(409);
    expect(((await fuRes.json()) as { code: string }).code).toBe("WHATSAPP_24H_WINDOW_CLOSED");

    // Zero Graph API calls made for any of those three blocked plain-text sends!
    expect(graphCalls).toHaveLength(0);
  });

  it("acceptance test: sends a real approved template to an opted-in recipient outside the 24h window, tracks accepted -> sent -> delivered -> read (and failed) webhooks, and enforces inbound STOP/START consent", async () => {
    const merchantId = uid("tpl_accept");
    const creds = await seedMerchantWhatsAppCredentials({ userId: merchantId });
    const graphCalls: GraphCall[] = [];
    const recipientPhone = "2348067778899";

    const paymentRec: PaymentRecord = {
      key: "ord:ord_acc_1",
      orderId: "ord_acc_1",
      orderNumber: 8810,
      customerName: "Amaka Obi",
      customerPhone: recipientPhone,
      customerEmail: "amaka@test.com",
      channel: "WhatsApp",
      itemsSummary: "Aso-Oke Set x1",
      orderAmount: 45000,
      platformFee: 0,
      providerFee: 0,
      customerFeeShare: 0,
      sellerFeeShare: 0,
      checkoutAmount: 45000,
      netSettlement: 45000,
      subaccountCode: "",
      reference: "OJA-8810-ACC",
      paymentUrl: "https://paystack.com/pay/acc",
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      amountPaid: 45000,
      status: "confirmed",
      paystackStatus: "success",
      paystackChannel: "card",
      paidAt: new Date().toISOString(),
      receiptSent: false,
      receiptMessage: "Payment confirmed for Order #8810 (₦45,000).",
      receiptChannel: "",
      nudgeDraft: "",
      settlementStatus: "pending",
      settlementBatchId: "",
      refundStatus: "none",
      refundAmount: 0,
      refundReference: "",
      refundReason: "",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    await updateTenantPaymentsWorkspace(merchantId, (cur) => ({
      ...cur,
      transactions: { ...cur.transactions, [paymentRec.key]: paymentRec },
    }));

    const { updateTenantSettingsWorkspace } = await import("../server/storefront-store.server");
    await updateTenantSettingsWorkspace(merchantId, (cur) => ({
      ...cur,
      templates: [
        {
          id: "tpl_acc_receipt",
          metaTemplateId: "tpl_acc_receipt",
          name: "order_receipt_confirmed",
          category: "UTILITY",
          language: "en_US",
          status: "approved",
          body: "Hi {{1}}, Order #{{2}} payment of {{3}} is confirmed. Receipt: {{4}} — {{5}}",
          wabaId: creds.wabaId,
          components: {
            body: {
              text: "Hi {{1}}, Order #{{2}} payment of {{3}} is confirmed. Receipt: {{4}} — {{5}}",
              exampleValues: [
                "Amaka",
                "8810",
                "₦45,000",
                "https://selliboo.test/doc/abc",
                "Kolawole",
              ],
            },
          },
          updatedAt: new Date().toISOString(),
        },
      ],
    }));

    // Seed expired (>48h ago) inbound message -> customer is OUTSIDE the 24h customer-service window
    await addPendingInquiry({
      id: `wa_expired_${crypto.randomUUID()}`,
      slug: creds.slug,
      userId: merchantId,
      customerName: "Amaka Obi",
      customerPhone: recipientPhone,
      channel: "WhatsApp",
      sectionTitle: "WhatsApp message",
      body: "Initial inquiry two days ago",
      createdAt: new Date(Date.now() - 48 * 3_600_000).toISOString(),
      syncedToSupabase: false,
    });

    const issuedWamid = "wamid.HBgLMjM0ODA2Nzc3ODg5ORUCABIYFjNBMDk4";
    installTestFetch({
      userId: merchantId,
      graphCalls,
      customGraphHandler: (url, init) => {
        if (url.includes(`/${creds.phoneId}/messages`) && init?.method === "POST") {
          return new Response(
            JSON.stringify({
              messaging_product: "whatsapp",
              messages: [{ id: issuedWamid, message_status: "accepted" }],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return undefined;
      },
    });

    // Step 1: Verified payment auto-receipt while NOT opted in yet -> must NOT fall back to ordinary text outside 24h!
    const preConsentReceipt = await syncPaymentOutcomeToSupabaseAndReceipt({
      userId: merchantId,
      paymentRecord: paymentRec,
      autoSendReceipt: true,
      origin: "https://selliboo.test",
    });
    expect(preConsentReceipt.receiptSent).toBe(false);
    expect(graphCalls).toHaveLength(0);

    // Step 2: Record WhatsApp opt-in consent for Amaka
    const consentRes = await callApi(
      makeAuthRequest("https://selliboo.test/api/whatsapp/consent", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          contactKey: recipientPhone,
          customerPhone: recipientPhone,
          purpose: "transactional_utility",
          granted: true,
          source: "whatsapp_opt_in_form",
        }),
      }),
    );
    expect(consentRes.status).toBe(200);

    // Step 3: Trigger auto-receipt outside 24h window -> sends real Cloud API `type: "template"` payload!
    const receiptAfterOptIn = await syncPaymentOutcomeToSupabaseAndReceipt({
      userId: merchantId,
      paymentRecord: paymentRec,
      autoSendReceipt: true,
      origin: "https://selliboo.test",
    });
    expect(receiptAfterOptIn.receiptSent).toBe(true);
    expect(receiptAfterOptIn.receiptChannel).toBe("WhatsApp template");
    expect(receiptAfterOptIn.lastDeliveryStatus).toBe("accepted");
    expect(graphCalls).toHaveLength(1);
    expect(graphCalls[0]?.url).toContain(`/${creds.phoneId}/messages`);
    expect(graphCalls[0]?.authHeader).toBe(`Bearer ${creds.token}`);
    expect(graphCalls[0]?.body).toMatchObject({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: recipientPhone,
      type: "template",
      template: {
        name: "order_receipt_confirmed",
        language: { code: "en_US" },
      },
    });

    // Verify rendered preview body matches template interpolation
    const dispatchesRes = await callApi(
      makeAuthRequest(
        "https://selliboo.test/api/whatsapp/templates/dispatches?paymentKey=ord:ord_acc_1",
      ),
    );
    expect(dispatchesRes.status).toBe(200);
    const dispatchListJson = (await dispatchesRes.json()) as {
      dispatches: Array<{
        id: string;
        status: string;
        wabaMessageId?: string;
        renderedBody: string;
      }>;
    };
    expect(dispatchListJson.dispatches).toHaveLength(1);
    expect(dispatchListJson.dispatches[0]?.status).toBe("accepted");
    expect(dispatchListJson.dispatches[0]?.wabaMessageId).toBe(issuedWamid);
    expect(dispatchListJson.dispatches[0]?.renderedBody).toContain("Order #8810");

    // Step 4: Delivery lifecycle webhooks: sent -> delivered -> read
    for (const statusStep of ["sent", "delivered", "read"] as const) {
      const hookBody = JSON.stringify({
        object: "whatsapp_business_account",
        entry: [
          {
            id: creds.wabaId,
            changes: [
              {
                field: "messages",
                value: {
                  messaging_product: "whatsapp",
                  metadata: {
                    display_phone_number: creds.displayPhone,
                    phone_number_id: creds.phoneId,
                  },
                  statuses: [
                    {
                      id: issuedWamid,
                      status: statusStep,
                      timestamp: String(Math.floor(Date.now() / 1000)),
                      recipient_id: recipientPhone,
                    },
                  ],
                },
              },
            ],
          },
        ],
      });
      const stRes = await callApi(
        new Request("https://selliboo.test/api/webhooks/whatsapp", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-hub-signature-256": signWebhookPayload(hookBody),
          },
          body: hookBody,
        }),
      );
      expect(stRes.status).toBe(200);
    }

    const pwsRead = await getTenantPaymentsWorkspace(merchantId);
    expect(pwsRead.transactions[paymentRec.key]?.lastDeliveryStatus).toBe("read");

    // Out-of-order regression check: stale "sent" must NOT downgrade "read"
    const staleBody = JSON.stringify({
      object: "whatsapp_business_account",
      entry: [
        {
          id: creds.wabaId,
          changes: [
            {
              field: "messages",
              value: {
                messaging_product: "whatsapp",
                metadata: {
                  display_phone_number: creds.displayPhone,
                  phone_number_id: creds.phoneId,
                },
                statuses: [
                  {
                    id: issuedWamid,
                    status: "sent",
                    timestamp: String(Math.floor(Date.now() / 1000)),
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    await callApi(
      new Request("https://selliboo.test/api/webhooks/whatsapp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-hub-signature-256": signWebhookPayload(staleBody),
        },
        body: staleBody,
      }),
    );
    const pwsStillRead = await getTenantPaymentsWorkspace(merchantId);
    expect(pwsStillRead.transactions[paymentRec.key]?.lastDeliveryStatus).toBe("read");

    // Step 5: Inbound signed WhatsApp "STOP" keyword withdraws consent and blocks future templates
    const stopBody = JSON.stringify({
      object: "whatsapp_business_account",
      entry: [
        {
          id: creds.wabaId,
          changes: [
            {
              field: "messages",
              value: {
                messaging_product: "whatsapp",
                metadata: {
                  display_phone_number: creds.displayPhone,
                  phone_number_id: creds.phoneId,
                },
                contacts: [{ wa_id: recipientPhone, profile: { name: "Amaka Obi" } }],
                messages: [
                  {
                    from: recipientPhone,
                    id: `wamid.stop_${crypto.randomUUID().slice(0, 8)}`,
                    timestamp: String(Math.floor(Date.now() / 1000)),
                    type: "text",
                    text: { body: "STOP" },
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    const stopHookRes = await callApi(
      new Request("https://selliboo.test/api/webhooks/whatsapp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-hub-signature-256": signWebhookPayload(stopBody),
        },
        body: stopBody,
      }),
    );
    expect(stopHookRes.status).toBe(200);

    // Even inside the 24h window now created by her inbound message, ordinary text & templates are blocked because she sent STOP
    const blockedAfterStop = await callApi(
      makeAuthRequest("https://selliboo.test/api/whatsapp/templates/send", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          templateId: "tpl_acc_receipt",
          language: "en_US",
          recipientPhone,
          customerName: "Amaka Obi",
          variables: {
            "body:1": "Amaka",
            "body:2": "9999",
            "body:3": "₦10,000",
            "body:4": "https://selliboo.test/doc/new",
            "body:5": "Kolawole Clothiers",
          },
          contextSource: "orders",
          contextPurpose: "order_update",
        }),
      }),
    );
    expect(blockedAfterStop.status).toBe(403);
    expect(((await blockedAfterStop.json()) as { code: string }).code).toBe(
      "WHATSAPP_CONSENT_WITHDRAWN",
    );

    // Consent list endpoint reflects withdrawn status & suppressed contact
    const consentListRes = await callApi(
      makeAuthRequest("https://selliboo.test/api/whatsapp/consent"),
    );
    expect(consentListRes.status).toBe(200);
    const consentListJson = (await consentListRes.json()) as {
      consents: Array<{ contactKey: string; granted: boolean }>;
      suppressedContacts: Array<{ contact: string }>;
    };
    expect(consentListJson.suppressedContacts.some((s) => s.contact.includes("8067778899"))).toBe(
      true,
    );

    // Step 6: Inbound "START" restores consent and allows follow-up template dispatch + failed status tracking
    const startBody = JSON.stringify({
      object: "whatsapp_business_account",
      entry: [
        {
          id: creds.wabaId,
          changes: [
            {
              field: "messages",
              value: {
                messaging_product: "whatsapp",
                metadata: {
                  display_phone_number: creds.displayPhone,
                  phone_number_id: creds.phoneId,
                },
                contacts: [{ wa_id: recipientPhone, profile: { name: "Amaka Obi" } }],
                messages: [
                  {
                    from: recipientPhone,
                    id: `wamid.start_${crypto.randomUUID().slice(0, 8)}`,
                    timestamp: String(Math.floor(Date.now() / 1000)),
                    type: "text",
                    text: { body: "START" },
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    const startHookRes = await callApi(
      new Request("https://selliboo.test/api/webhooks/whatsapp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-hub-signature-256": signWebhookPayload(startBody),
        },
        body: startBody,
      }),
    );
    expect(startHookRes.status).toBe(200);

    const failedWamid = "wamid.FAILED_TEST_991";
    installTestFetch({
      userId: merchantId,
      graphCalls,
      customGraphHandler: (url, init) => {
        if (url.includes(`/${creds.phoneId}/messages`) && init?.method === "POST") {
          return new Response(
            JSON.stringify({
              messaging_product: "whatsapp",
              messages: [{ id: failedWamid, message_status: "accepted" }],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return undefined;
      },
    });

    await updateTenantFollowUpsWorkspace(merchantId, (cur) => ({
      ...cur,
      drafts: [
        {
          id: "fu_tpl_ok",
          ruleId: "order_followup",
          ruleName: "Order Follow-up",
          category: "thank_you_review",
          customerId: "cust_amaka",
          customerName: "Amaka Obi",
          customerPhone: recipientPhone,
          channel: "WhatsApp",
          orderNumber: 9999,
          paymentUrl: "",
          attachPaystackLink: false,
          isSample: false,
          message: "Follow-up",
          status: "draft",
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      ],
    }));

    const fuSendRes = await callApi(
      makeAuthRequest("https://selliboo.test/api/follow-ups/drafts/fu_tpl_ok/send", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          bypassCap: true,
          templateId: "tpl_acc_receipt",
          templateName: "order_receipt_confirmed",
          templateLanguage: "en_US",
          templateVariables: {
            "body:1": "Amaka",
            "body:2": "9999",
            "body:3": "₦10,000",
            "body:4": "https://selliboo.test/doc/new",
            "body:5": "Kolawole Clothiers",
          },
        }),
      }),
    );
    expect(fuSendRes.status).toBe(200);
    const fuSendJson = (await fuSendRes.json()) as {
      ok: boolean;
      providerUsed: string;
      lastDeliveryStatus: string;
      wabaMessageId: string;
    };
    expect(fuSendJson.ok).toBe(true);
    expect(fuSendJson.providerUsed).toBe("whatsapp_cloud_template");
    expect(fuSendJson.lastDeliveryStatus).toBe("accepted");
    expect(fuSendJson.wabaMessageId).toBe(failedWamid);

    // Webhook marks second template dispatch as failed with error code/reason
    const failedBody = JSON.stringify({
      object: "whatsapp_business_account",
      entry: [
        {
          id: creds.wabaId,
          changes: [
            {
              field: "messages",
              value: {
                messaging_product: "whatsapp",
                metadata: {
                  display_phone_number: creds.displayPhone,
                  phone_number_id: creds.phoneId,
                },
                statuses: [
                  {
                    id: failedWamid,
                    status: "failed",
                    timestamp: String(Math.floor(Date.now() / 1000)),
                    errors: [{ code: 131026, message: "Message undeliverable" }],
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    const failHookRes = await callApi(
      new Request("https://selliboo.test/api/webhooks/whatsapp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-hub-signature-256": signWebhookPayload(failedBody),
        },
        body: failedBody,
      }),
    );
    expect(failHookRes.status).toBe(200);

    const fuWsAfterFail = await getTenantFollowUpsWorkspace(merchantId);
    expect(fuWsAfterFail.drafts[0]?.lastDeliveryStatus).toBe("failed");

    const dispatchesAfterFail = await callApi(
      makeAuthRequest(
        "https://selliboo.test/api/whatsapp/templates/dispatches?followUpId=fu_tpl_ok",
      ),
    );
    const failDispatchJson = (await dispatchesAfterFail.json()) as {
      dispatches: Array<{ status: string; errorCode?: string; errorMessage?: string }>;
    };
    expect(failDispatchJson.dispatches[0]?.status).toBe("failed");
    expect(failDispatchJson.dispatches[0]?.errorCode).toBe("131026");
    expect(failDispatchJson.dispatches[0]?.errorMessage).toContain("Message undeliverable");
  });
});
