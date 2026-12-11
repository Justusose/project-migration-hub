import crypto from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildMessengerUtilityApiPayload,
  evaluateMessengerUtilityTemplateEligibility,
  isStrictNonPromotionalUtilityContent,
  normalizeMessengerTemplateStatus,
  shouldAdvanceMessengerDeliveryStatus,
  validateMessengerUtilitySendParams,
} from "../lib/messenger-utility";
import { handleApiRequest } from "../server/api.server";
import {
  clearMetaStoreForTests,
  confirmSelectedMetaAssets,
  listMessagingConsents,
  listMessengerUtilityTemplates,
  listUtilityDispatchRecords,
  listUtilityPolicyDecisions,
  resetMetaStoreCache,
  setMessagingConsentRecord,
  storeMetaVaultToken,
  upsertDiscoveredMetaAssets,
  upsertMessengerUtilityTemplate,
} from "../server/meta-platform.server";
import {
  saveTenantExternalContactIdentity,
  upsertTenantChannels,
} from "../server/storefront-store.server";

const originalFetch = globalThis.fetch;
const originalSecret = process.env["META_APP_SECRET"];

function uid(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().slice(0, 8)}`;
}

function signMetaWebhook(rawBody: string, secret = "test_meta_app_secret_utility"): string {
  return `sha256=${crypto.createHmac("sha256", secret).update(rawBody, "utf8").digest("hex")}`;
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

afterEach(async () => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
  resetMetaStoreCache();
  await clearMetaStoreForTests();
  if (originalSecret === undefined) delete process.env["META_APP_SECRET"];
  else process.env["META_APP_SECRET"] = originalSecret;
});

async function seedAuthorizedMessengerPage(params: {
  userId: string;
  pageId: string;
  scopes?: string[];
  tasks?: string[];
}) {
  const now = new Date().toISOString();
  await upsertTenantChannels(params.userId, (cur) => ({
    ...cur,
    facebook: {
      connected: true,
      pageId: params.pageId,
      pageName: "Test Utility Page",
      accessToken: "EAA_PAGE_UTILITY_TOKEN",
      updatedAt: now,
    },
  }));
  await upsertDiscoveredMetaAssets({
    userId: params.userId,
    provider: "facebook_business",
    grantedScopes: params.scopes ?? [
      "pages_show_list",
      "pages_manage_metadata",
      "pages_messaging",
      "pages_utility_messaging",
    ],
    declinedScopes: [],
    assets: [
      {
        id: `asset_${params.pageId}`,
        assetId: params.pageId,
        assetType: "facebook_page",
        provider: "facebook_business",
        name: "Test Utility Page",
        tasks: params.tasks ?? ["MANAGE", "MESSAGING"],
        selected: true,
        state: "subscribed_healthy",
        apiVersion: "v21.0",
        lastCheckedAt: now,
        rawToken: "EAA_PAGE_UTILITY_TOKEN",
      },
    ],
  });
  await confirmSelectedMetaAssets({ userId: params.userId, selectedAssetIds: [params.pageId] });
  await storeMetaVaultToken({
    userId: params.userId,
    provider: "facebook_business",
    assetId: params.pageId,
    rawToken: "EAA_PAGE_UTILITY_TOKEN",
  });
}

describe("Messenger Utility Messaging Compliance (pages_utility_messaging)", () => {
  it("enforces non-promotional content, contiguous parameter validation, Graph v21.0 UTILITY payload, and status ranking", () => {
    expect(
      isStrictNonPromotionalUtilityContent("Flash sale! 50% off with coupon SAVE50").valid,
    ).toBe(false);
    expect(
      isStrictNonPromotionalUtilityContent(
        "Hi {{1}}, your order #{{2}} has been dispatched via rider.",
      ).valid,
    ).toBe(true);

    expect(normalizeMessengerTemplateStatus("APPROVED")).toBe("APPROVED");
    expect(normalizeMessengerTemplateStatus("PAUSED")).toBe("PAUSED");
    expect(normalizeMessengerTemplateStatus("DISABLED")).toBe("DISABLED");
    expect(normalizeMessengerTemplateStatus("IN_APPEAL")).toBe("IN_APPEAL");

    const paramMismatch = validateMessengerUtilitySendParams({
      template: {
        name: "order_confirmed_v1",
        language: "en_US",
        bodyText: "Hello {{1}}, order #{{2}} total is {{3}}.",
      },
      variables: ["Ada", "1042"],
    });
    expect(paramMismatch.valid).toBe(false);

    const promoParam = validateMessengerUtilitySendParams({
      template: {
        name: "order_confirmed_v1",
        language: "en_US",
        bodyText: "Hello {{1}}, order #{{2}} update: {{3}}.",
      },
      variables: ["Ada", "1042", "Use promo code SAVE20 for 20% off!"],
    });
    expect(promoParam.valid).toBe(false);
    if (!promoParam.valid) {
      expect(promoParam.outcome).toBe("blocked_promotional_content");
    }

    const payload = buildMessengerUtilityApiPayload({
      recipientId: "psid_9988",
      templateName: "order_confirmed_v1",
      language: "en_US",
      variables: ["Ada", "1042", "₦18,500"],
    });
    expect(payload).toEqual({
      messaging_type: "UTILITY",
      recipient: { id: "psid_9988" },
      message: {
        template: {
          name: "order_confirmed_v1",
          language: { code: "en_US" },
          components: [
            {
              type: "body",
              parameters: [
                { type: "text", text: "Ada" },
                { type: "text", text: "1042" },
                { type: "text", text: "₦18,500" },
              ],
            },
          ],
        },
      },
    });

    expect(shouldAdvanceMessengerDeliveryStatus("accepted", "delivered")).toBe(true);
    expect(shouldAdvanceMessengerDeliveryStatus("delivered", "read")).toBe(true);
    expect(shouldAdvanceMessengerDeliveryStatus("delivered", "accepted")).toBe(false);
    expect(shouldAdvanceMessengerDeliveryStatus("read", "delivered")).toBe(false);

    // Unverified local template must fail eligibility check even if status claims APPROVED
    const unverifiedElig = evaluateMessengerUtilityTemplateEligibility({
      template: {
        id: "mut_local",
        userId: "u1",
        pageId: "pg_1",
        name: "local_only",
        language: "en_US",
        category: "UTILITY",
        status: "APPROVED",
        bodyText: "Hi {{1}}, your order #{{2}} is ready.",
        exampleValues: ["Ada", "101"],
        source: "custom",
      },
      connectedPageId: "pg_1",
    });
    expect(unverifiedElig.eligible).toBe(false);
  });

  it("synchronizes real template statuses from Meta Graph API and blocks pending, rejected, paused, disabled, unverified, promotional, unauthorized, and opted-out sends", async () => {
    const merchant = uid("m_util_sync");
    const pageId = "pg_util_8801";
    await seedAuthorizedMessengerPage({ userId: merchant, pageId });

    const customer = await saveTenantExternalContactIdentity({
      userId: merchant,
      channelOrProvider: "facebook",
      assetId: pageId,
      providerScopedId: "psid_ada_100",
      displayName: "Adaeze Okafor",
    });
    expect(customer).toBeTruthy();

    // Seed an unverified local template pretending to be APPROVED (no metaTemplateId)
    const unverifiedLocal = await upsertMessengerUtilityTemplate({
      userId: merchant,
      pageId,
      name: "unverified_local_tpl",
      language: "en_US",
      bodyText: "Hello {{1}}, order #{{2}} is confirmed.",
      exampleValues: ["Ada", "1001"],
      status: "APPROVED",
      source: "custom",
    });
    expect(unverifiedLocal.template).toBeDefined();

    const graphSendCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
    let midCounter = 0;

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/auth/v1/user")) {
        return new Response(JSON.stringify({ id: merchant, email: `${merchant}@selliboo.test` }), {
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
      if (
        url.includes(`/${pageId}/message_templates`) &&
        (!init?.method || init.method === "GET")
      ) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "meta_tpl_approved_1",
                name: "order_confirmed_v1",
                language: "en_US",
                category: "UTILITY",
                status: "APPROVED",
                quality_score: { score: "GREEN" },
                components: [
                  {
                    type: "BODY",
                    text: "Hello {{1}}, your order #{{2}} is confirmed. Total: {{3}}.",
                    example: { body_text: [["Adaeze", "1048", "₦25,000"]] },
                  },
                ],
              },
              {
                id: "meta_tpl_pending_2",
                name: "order_pending_v1",
                language: "en_US",
                category: "UTILITY",
                status: "PENDING",
                components: [{ type: "BODY", text: "Hi {{1}}, order #{{2}} is pending review." }],
              },
              {
                id: "meta_tpl_paused_3",
                name: "order_paused_v1",
                language: "en_US",
                category: "UTILITY",
                status: "PAUSED",
                rejected_reason: "LOW_QUALITY",
                components: [{ type: "BODY", text: "Hi {{1}}, order #{{2}} update." }],
              },
              {
                id: "meta_tpl_rejected_4",
                name: "order_rejected_v1",
                language: "en_US",
                category: "UTILITY",
                status: "REJECTED",
                rejected_reason: "PROMOTIONAL_CONTENT",
                components: [{ type: "BODY", text: "Hi {{1}}, order #{{2}} status." }],
              },
              {
                id: "meta_tpl_marketing_5",
                name: "reclassified_mkt_v1",
                language: "en_US",
                category: "MARKETING",
                status: "APPROVED",
                components: [{ type: "BODY", text: "Hi {{1}}, check our catalog update #{{2}}." }],
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes(`/${pageId}/messages`) && init?.method === "POST") {
        const body = JSON.parse(String(init.body || "{}")) as Record<string, unknown>;
        graphSendCalls.push({ url, body });
        midCounter += 1;
        return new Response(
          JSON.stringify({
            recipient_id: "psid_ada_100",
            message_id: `m_util_msg_${midCounter}`,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ error: "unexpected_url", url }), { status: 500 });
    }) as unknown as typeof fetch;

    // 1. Sync real templates from Meta Graph API
    const syncRes = await callApi(
      makeAuthRequest("https://selliboo.test/api/meta/utility-templates/sync", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ pageId }),
      }),
    );
    expect(syncRes.status).toBe(200);
    const syncJson = (await syncRes.json()) as {
      ok: boolean;
      syncedFromMeta: boolean;
      count: number;
      templates: Array<{ id: string; name: string; status: string; metaTemplateId?: string }>;
    };
    expect(syncJson.ok).toBe(true);
    expect(syncJson.syncedFromMeta).toBe(true);
    expect(syncJson.count).toBe(5);

    const byName = new Map(syncJson.templates.map((t) => [t.name, t]));
    expect(byName.get("order_confirmed_v1")?.status).toBe("APPROVED");
    expect(byName.get("order_confirmed_v1")?.metaTemplateId).toBe("meta_tpl_approved_1");
    expect(byName.get("order_pending_v1")?.status).toBe("PENDING");
    expect(byName.get("order_paused_v1")?.status).toBe("PAUSED");
    expect(byName.get("order_rejected_v1")?.status).toBe("REJECTED");
    // Reclassified MARKETING template must not stay APPROVED
    expect(byName.get("reclassified_mkt_v1")?.status).toBe("REJECTED");

    // 2. Unverified local-only template is blocked (0 Graph calls)
    const unverifiedSend = await callApi(
      makeAuthRequest("https://selliboo.test/api/meta/utility-templates/send", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          templateId: unverifiedLocal.template!.id,
          customerName: "Adaeze Okafor",
          customerIdentityId: customer!.id,
          variables: ["Adaeze", "1048"],
        }),
      }),
    );
    expect(unverifiedSend.status).toBe(403);
    expect((await unverifiedSend.json()).policyDecision.outcome).toBe(
      "blocked_unverified_template",
    );

    // 3. PENDING, PAUSED, REJECTED templates are ALL blocked (0 Graph calls)
    for (const blockedName of [
      "order_pending_v1",
      "order_paused_v1",
      "order_rejected_v1",
      "reclassified_mkt_v1",
    ]) {
      const tpl = byName.get(blockedName)!;
      const res = await callApi(
        makeAuthRequest("https://selliboo.test/api/meta/utility-templates/send", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            templateId: tpl.id,
            customerName: "Adaeze Okafor",
            customerIdentityId: customer!.id,
            variables: ["Adaeze", "1048"],
          }),
        }),
      );
      expect(res.status).toBe(403);
      const errJson = (await res.json()) as { policyDecision?: { outcome?: string } };
      expect(errJson.policyDecision?.outcome).toBe("blocked_unapproved_template");
    }
    expect(graphSendCalls).toHaveLength(0);

    // 4. Promotional variable injection is blocked on APPROVED template
    const approvedTpl = byName.get("order_confirmed_v1")!;
    const promoSend = await callApi(
      makeAuthRequest("https://selliboo.test/api/meta/utility-templates/send", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          templateId: approvedTpl.id,
          customerName: "Adaeze Okafor",
          customerIdentityId: customer!.id,
          variables: ["Adaeze", "1048", "50% off discount code SAVE50"],
        }),
      }),
    );
    expect(promoSend.status).toBe(403);
    expect((await promoSend.json()).policyDecision.outcome).toBe("blocked_promotional_content");

    // 5. Wrong parameter count is rejected
    const badCountSend = await callApi(
      makeAuthRequest("https://selliboo.test/api/meta/utility-templates/send", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          templateId: approvedTpl.id,
          customerName: "Adaeze Okafor",
          customerIdentityId: customer!.id,
          variables: ["Adaeze", "1048"],
        }),
      }),
    );
    expect(badCountSend.status).toBe(400);
    expect(graphSendCalls).toHaveLength(0);

    // 6. Rule binding rejects non-APPROVED template
    const badRuleRes = await callApi(
      makeAuthRequest("https://selliboo.test/api/meta/utility-templates/rules", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          trigger: "order_confirmed",
          provider: "messenger",
          templateName: "order_pending_v1",
          enabled: true,
        }),
      }),
    );
    expect(badRuleRes.status).toBe(403);

    // 7. Approved eligible send succeeds -> accepted=true, delivered=false, exact UTILITY payload & stored message_id
    const okSend = await callApi(
      makeAuthRequest("https://selliboo.test/api/meta/utility-templates/send", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          templateId: approvedTpl.id,
          customerName: "Adaeze Okafor",
          customerIdentityId: customer!.id,
          variables: ["Adaeze", "1048", "₦25,000"],
          orderNumber: 1048,
        }),
      }),
    );
    expect(okSend.status).toBe(200);
    const okJson = (await okSend.json()) as {
      ok: boolean;
      accepted: boolean;
      delivered: boolean;
      deliveryStatus: string;
      providerMessageId: string;
      dispatch: { id: string; deliveryStatus: string; providerMessageId: string };
    };
    expect(okJson.ok).toBe(true);
    expect(okJson.accepted).toBe(true);
    expect(okJson.delivered).toBe(false);
    expect(okJson.deliveryStatus).toBe("accepted");
    expect(okJson.providerMessageId).toBe("m_util_msg_1");
    expect(graphSendCalls).toHaveLength(1);
    expect(graphSendCalls[0]!.body).toEqual({
      messaging_type: "UTILITY",
      recipient: { id: "psid_ada_100" },
      message: {
        template: {
          name: "order_confirmed_v1",
          language: { code: "en_US" },
          components: [
            {
              type: "body",
              parameters: [
                { type: "text", text: "Adaeze" },
                { type: "text", text: "1048" },
                { type: "text", text: "₦25,000" },
              ],
            },
          ],
        },
      },
    });

    // 8. Opted-out customer is blocked
    await setMessagingConsentRecord({
      userId: merchant,
      channel: "messenger",
      contactKey: "psid_ada_100",
      purpose: "transactional_utility",
      source: "test_optout",
      granted: false,
    });
    const optedOutSend = await callApi(
      makeAuthRequest("https://selliboo.test/api/meta/utility-templates/send", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          templateId: approvedTpl.id,
          customerName: "Adaeze Okafor",
          customerIdentityId: customer!.id,
          variables: ["Adaeze", "1048", "₦25,000"],
        }),
      }),
    );
    expect(optedOutSend.status).toBe(403);
    expect((await optedOutSend.json()).policyDecision.outcome).toBe("blocked_opted_out");
    expect(graphSendCalls).toHaveLength(1);

    // 9. Missing pages_utility_messaging permission blocks dispatch
    await upsertDiscoveredMetaAssets({
      userId: merchant,
      provider: "facebook_business",
      grantedScopes: ["pages_show_list", "pages_messaging"],
      declinedScopes: ["pages_utility_messaging"],
      assets: [
        {
          id: `asset_${pageId}`,
          assetId: pageId,
          assetType: "facebook_page",
          provider: "facebook_business",
          name: "Test Utility Page",
          tasks: ["MANAGE", "MESSAGING"],
          selected: true,
          state: "grants_incomplete",
          apiVersion: "v21.0",
          lastCheckedAt: new Date().toISOString(),
        },
      ],
    });
    const noScopeSend = await callApi(
      makeAuthRequest("https://selliboo.test/api/meta/utility-templates/send", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          templateId: approvedTpl.id,
          customerName: "Adaeze Okafor",
          customerIdentityId: customer!.id,
          variables: ["Adaeze", "1048", "₦25,000"],
        }),
      }),
    );
    expect(noScopeSend.status).toBe(403);
    expect((await noScopeSend.json()).policyDecision.outcome).toBe("blocked_missing_permission");

    const decisions = await listUtilityPolicyDecisions(merchant);
    expect(decisions.length).toBeGreaterThanOrEqual(8);
  });

  it("reconciles Messenger delivery, read, template PAUSED webhook updates, and inbound STOP opt-outs via signed webhooks", async () => {
    const secret = "test_meta_app_secret_utility";
    process.env["META_APP_SECRET"] = secret;

    const merchant = uid("m_util_wh");
    const pageId = "pg_util_wh_9910";
    await seedAuthorizedMessengerPage({ userId: merchant, pageId });

    const customer = await saveTenantExternalContactIdentity({
      userId: merchant,
      channelOrProvider: "facebook",
      assetId: pageId,
      providerScopedId: "psid_tunde_200",
      displayName: "Tunde Bakare",
    });

    const tplRes = await upsertMessengerUtilityTemplate({
      userId: merchant,
      pageId,
      name: "dispatch_update_v1",
      language: "en_US",
      bodyText: "Hi {{1}}, your order #{{2}} is now out for delivery.",
      exampleValues: ["Tunde", "2050"],
      status: "APPROVED",
      metaTemplateId: "meta_tpl_wh_1",
      source: "synced",
    });
    const tpl = tplRes.template!;

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/auth/v1/user")) {
        return new Response(JSON.stringify({ id: merchant, email: `${merchant}@selliboo.test` }), {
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
      if (url.includes(`/${pageId}/messages`) && init?.method === "POST") {
        return new Response(
          JSON.stringify({
            recipient_id: "psid_tunde_200",
            message_id: "m_wh_track_101",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ error: "unexpected_url", url }), { status: 500 });
    }) as unknown as typeof fetch;

    const sendRes = await callApi(
      makeAuthRequest("https://selliboo.test/api/meta/utility-templates/send", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          templateId: tpl.id,
          customerName: "Tunde Bakare",
          customerIdentityId: customer!.id,
          variables: ["Tunde", "2050"],
        }),
      }),
    );
    expect(sendRes.status).toBe(200);
    const sendJson = (await sendRes.json()) as { accepted: boolean; delivered: boolean };
    expect(sendJson.accepted).toBe(true);
    expect(sendJson.delivered).toBe(false);

    // Signed Messenger delivery webhook promotes accepted -> delivered
    const deliveryPayload = JSON.stringify({
      object: "page",
      entry: [
        {
          id: pageId,
          time: Math.floor(Date.now() / 1000),
          messaging: [
            {
              sender: { id: "psid_tunde_200" },
              recipient: { id: pageId },
              delivery: {
                mids: ["m_wh_track_101"],
                watermark: Date.now() + 1000,
              },
            },
          ],
        },
      ],
    });
    const delivHookRes = await callApi(
      new Request("https://selliboo.test/api/webhooks/meta", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-hub-signature-256": signMetaWebhook(deliveryPayload, secret),
        },
        body: deliveryPayload,
      }),
    );
    expect(delivHookRes.status).toBe(200);

    let dispatches = await listUtilityDispatchRecords(merchant);
    expect(dispatches[0]?.providerMessageId).toBe("m_wh_track_101");
    expect(dispatches[0]?.deliveryStatus).toBe("delivered");
    expect(dispatches[0]?.delivered).toBe(true);
    expect(dispatches[0]?.deliveredAt).toBeTruthy();

    // Signed Messenger read webhook promotes delivered -> read
    const readPayload = JSON.stringify({
      object: "page",
      entry: [
        {
          id: pageId,
          time: Math.floor(Date.now() / 1000),
          messaging: [
            {
              sender: { id: "psid_tunde_200" },
              recipient: { id: pageId },
              read: {
                watermark: Date.now() + 5000,
              },
            },
          ],
        },
      ],
    });
    const readHookRes = await callApi(
      new Request("https://selliboo.test/api/webhooks/meta", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-hub-signature-256": signMetaWebhook(readPayload, secret),
        },
        body: readPayload,
      }),
    );
    expect(readHookRes.status).toBe(200);
    dispatches = await listUtilityDispatchRecords(merchant);
    expect(dispatches[0]?.deliveryStatus).toBe("read");
    expect(dispatches[0]?.readAt).toBeTruthy();

    // Signed inbound STOP message opts out customer automatically
    const stopPayload = JSON.stringify({
      object: "page",
      entry: [
        {
          id: pageId,
          time: Math.floor(Date.now() / 1000),
          messaging: [
            {
              sender: { id: "psid_tunde_200", name: "Tunde Bakare" },
              recipient: { id: pageId },
              timestamp: Date.now(),
              message: { mid: "m_stop_1", text: "STOP" },
            },
          ],
        },
      ],
    });
    const stopHookRes = await callApi(
      new Request("https://selliboo.test/api/webhooks/meta", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-hub-signature-256": signMetaWebhook(stopPayload, secret),
        },
        body: stopPayload,
      }),
    );
    expect(stopHookRes.status).toBe(200);
    const consents = await listMessagingConsents(merchant);
    expect(
      consents.some(
        (c) =>
          c.channel === "messenger" &&
          c.contactKey === "psid_tunde_200" &&
          c.granted === false &&
          Boolean(c.optedOutAt),
      ),
    ).toBe(true);

    // Signed template_status PAUSED webhook transitions template to PAUSED (not PENDING)
    const pausedTplPayload = JSON.stringify({
      object: "page",
      entry: [
        {
          id: pageId,
          time: Math.floor(Date.now() / 1000),
          changes: [
            {
              field: "message_template_status_update",
              value: {
                event: "PAUSED",
                message_template_id: "meta_tpl_wh_1",
                message_template_name: "dispatch_update_v1",
                reason: "QUALITY_PAUSED",
              },
            },
          ],
        },
      ],
    });
    const tplHookRes = await callApi(
      new Request("https://selliboo.test/api/webhooks/meta", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-hub-signature-256": signMetaWebhook(pausedTplPayload, secret),
        },
        body: pausedTplPayload,
      }),
    );
    expect(tplHookRes.status).toBe(200);
    const templatesAfter = await listMessengerUtilityTemplates(merchant);
    expect(templatesAfter.find((t) => t.id === tpl.id)?.status).toBe("PAUSED");
  });
});
