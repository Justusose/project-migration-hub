import crypto from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildCustomerIdentityKey,
  formatIdentityDisambiguationTag,
  maskProviderScopedId,
  parseCustomerIdentityKey,
} from "../lib/customer-identity";
import { FACEBOOK_LOGIN_INSTAGRAM_SCOPES } from "../lib/meta-permissions";
import { handleApiRequest } from "../server/api.server";
import {
  CUSTOMER_IDENTITY_UPGRADE_POSTGRES_SCHEMA_SQL,
  SELLIBOO_FULL_POSTGRES_SCHEMA_SQL,
} from "../server/postgres-schema.server";
import { ingestSocialCommentWebhook } from "../server/social-leads.server";
import {
  bindConversationCustomerIdentity,
  findConversationIdForCustomerIdentity,
  getTenantChannels,
  getTenantExternalContact,
  listTenantCustomerIdentities,
  resolveTenantExternalContact,
  saveTenantExternalContact,
  saveTenantExternalContactIdentity,
  updateTenantFollowUpsWorkspace,
  updateTenantSocialLeadsWorkspace,
  upsertTenantChannels,
} from "../server/storefront-store.server";
import {
  confirmSelectedMetaAssets,
  storeMetaVaultToken,
  upsertDiscoveredMetaAssets,
  upsertMessengerUtilityTemplate,
} from "../server/meta-platform.server";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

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

function installMockFetch(
  userId: string,
  graphCalls: Array<{ url: string; body: Record<string, unknown> }>,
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
      const parsedBody =
        typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {};
      graphCalls.push({ url: rawUrl, body: parsedBody });
      return new Response(
        JSON.stringify({
          recipient_id: (parsedBody["recipient"] as { id?: string } | undefined)?.id ?? "unknown",
          message_id: `mid_${crypto.randomUUID().slice(0, 8)}`,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response(JSON.stringify({ error: "unexpected_fetch", url: rawUrl }), {
      status: 500,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;
}

describe("Immutable Customer Identity & Fail-Closed Routing", () => {
  it("builds and parses canonical v2 scoped identity keys without display names", () => {
    const key = buildCustomerIdentityKey("instagram", "17841400111", "igsid_998877");
    expect(key).toBe("v2:instagram:17841400111:igsid_998877");
    expect(parseCustomerIdentityKey(key)).toEqual({
      provider: "instagram",
      assetId: "17841400111",
      providerScopedId: "igsid_998877",
    });
    expect(parseCustomerIdentityKey("instagram:ada buyer")).toBeNull();
    expect(maskProviderScopedId("igsid_998877")).toBe("***8877");
    expect(formatIdentityDisambiguationTag("igsid_998877", "@ada_lagos")).toBe("@ada_lagos");
    expect(formatIdentityDisambiguationTag("igsid_998877")).toBe("ID …8877");
  });

  it("stores two customers with identical display names on the same Instagram asset without overwriting or creating name-based keys", async () => {
    const merchant = uid("m_same_name");
    const assetId = "178414009001";

    const ada1 = await saveTenantExternalContactIdentity({
      userId: merchant,
      channelOrProvider: "Instagram",
      assetId,
      providerScopedId: "igsid_ada_first_1111",
      displayName: "Ada Buyer",
      handle: "@ada_ikeja",
    });
    const ada2 = await saveTenantExternalContactIdentity({
      userId: merchant,
      channelOrProvider: "Instagram",
      assetId,
      providerScopedId: "igsid_ada_second_2222",
      displayName: "Ada Buyer",
      handle: "@ada_lekki",
    });

    expect(ada1).not.toBeNull();
    expect(ada2).not.toBeNull();
    expect(ada1!.id).not.toBe(ada2!.id);
    expect(ada1!.identityKey).not.toBe(ada2!.identityKey);

    const all = await listTenantCustomerIdentities(merchant, "instagram");
    expect(all.length).toBe(2);
    expect(all.map((r) => r.providerScopedId).sort()).toEqual([
      "igsid_ada_first_1111",
      "igsid_ada_second_2222",
    ]);

    // Legacy name-keyed map MUST remain unused (no `instagram:ada buyer` key written)
    const ch = await getTenantChannels(merchant);
    expect(ch?.externalContacts?.["instagram:ada buyer"]).toBeUndefined();

    // Compatibility helper getTenantExternalContact MUST return null when ambiguous (never pick one!)
    expect(await getTenantExternalContact(merchant, "Instagram", "Ada Buyer")).toBeNull();

    // Even the legacy saveTenantExternalContact signature writes immutable scoped records
    const merchantLegacyCall = uid("m_legacy_sig");
    await saveTenantExternalContact(merchantLegacyCall, "Instagram", "Tunde Shopper", "ig_101");
    await saveTenantExternalContact(merchantLegacyCall, "Instagram", "Tunde Shopper", "ig_202");
    const legacyList = await listTenantCustomerIdentities(merchantLegacyCall, "instagram");
    expect(legacyList.length).toBe(2);
    expect(
      await getTenantExternalContact(merchantLegacyCall, "Instagram", "Tunde Shopper"),
    ).toBeNull();
  });

  it("isolates identities across connected assets and keeps IDs immutable when a customer changes display name", async () => {
    const merchant = uid("m_assets");

    const fbPageA = await saveTenantExternalContactIdentity({
      userId: merchant,
      channelOrProvider: "facebook",
      assetId: "page_ALPHA",
      providerScopedId: "psid_alpha_555",
      displayName: "Chidi Okafor",
    });
    const fbPageB = await saveTenantExternalContactIdentity({
      userId: merchant,
      channelOrProvider: "facebook",
      assetId: "page_BETA",
      providerScopedId: "psid_beta_777",
      displayName: "Chidi Okafor",
    });

    expect(fbPageA!.id).not.toBe(fbPageB!.id);

    // Resolving on page_ALPHA returns strictly psid_alpha_555 (never leaks psid_beta_777)
    const resA = await resolveTenantExternalContact({
      userId: merchant,
      channelOrProvider: "facebook",
      assetId: "page_ALPHA",
      customerName: "Chidi Okafor",
    });
    expect(resA.status).toBe("resolved");
    if (resA.status === "resolved") expect(resA.recipientId).toBe("psid_alpha_555");

    // Passing page_A's customerIdentityId while targeting page_B MUST fail closed
    const crossAsset = await resolveTenantExternalContact({
      userId: merchant,
      channelOrProvider: "facebook",
      assetId: "page_BETA",
      customerIdentityId: fbPageA!.id,
    });
    expect(crossAsset.status).toBe("not_found");

    // Updating display name keeps `id`, `identityKey`, and `providerScopedId` identical
    const renamed = await saveTenantExternalContactIdentity({
      userId: merchant,
      channelOrProvider: "facebook",
      assetId: "page_ALPHA",
      providerScopedId: "psid_alpha_555",
      displayName: "Chidi Luxury Ventures",
    });
    expect(renamed!.id).toBe(fbPageA!.id);
    expect(renamed!.identityKey).toBe(fbPageA!.identityKey);
    expect(renamed!.providerScopedId).toBe("psid_alpha_555");
    expect(renamed!.displayName).toBe("Chidi Luxury Ventures");
  });

  it("blocks cross-tenant customerIdentityId lookups", async () => {
    const merchantA = uid("m_tenant_a");
    const merchantB = uid("m_tenant_b");

    const idA = await saveTenantExternalContactIdentity({
      userId: merchantA,
      channelOrProvider: "instagram",
      assetId: "ig_asset_a",
      providerScopedId: "igsid_secret_a",
      displayName: "Bola Buyer",
    });

    const crossTenant = await resolveTenantExternalContact({
      userId: merchantB,
      channelOrProvider: "instagram",
      customerIdentityId: idA!.id,
    });
    expect(crossTenant.status).toBe("not_found");

    // Thread-meta binding route also rejects binding another tenant's identity ID
    const graphCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
    installMockFetch(merchantB, graphCalls);
    const bindRes = await callApi(
      makeAuthRequest("https://selliboo.test/api/inbox/thread-meta", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          conversationId: "conv_b_1",
          customerIdentityId: idA!.id,
        }),
      }),
    );
    expect(bindRes.status).toBe(404);
  });

  it("fails closed with HTTP 409 on ambiguous /api/channels/reply and routes strictly when conversationId or customerIdentityId is supplied", async () => {
    const merchant = uid("m_reply_route");
    const igAccountId = "178414005555";
    const now = new Date().toISOString();

    await upsertTenantChannels(merchant, (cur) => ({
      ...cur,
      instagram: {
        connected: true,
        connectionMode: "oauth",
        authProvider: "meta",
        accountId: igAccountId,
        handle: "shop.test",
        linkedPageId: "page_5555",
        linkedPageName: "Shop Test",
        accessToken: "EAAFB_TOKEN_VALID_TEST",
        grantedScopes: [...FACEBOOK_LOGIN_INSTAGRAM_SCOPES],
        updatedAt: now,
      },
    }));

    const ada1 = (await saveTenantExternalContactIdentity({
      userId: merchant,
      channelOrProvider: "instagram",
      assetId: igAccountId,
      providerScopedId: "igsid_ada_secret_1001",
      displayName: "Ada Buyer",
      handle: "@ada_one",
    }))!;
    const ada2 = (await saveTenantExternalContactIdentity({
      userId: merchant,
      channelOrProvider: "instagram",
      assetId: igAccountId,
      providerScopedId: "igsid_ada_secret_2002",
      displayName: "Ada Buyer",
      handle: "@ada_two",
    }))!;

    await bindConversationCustomerIdentity({
      userId: merchant,
      conversationId: "conv_ada_1",
      identity: ada1,
    });
    await bindConversationCustomerIdentity({
      userId: merchant,
      conversationId: "conv_ada_2",
      identity: ada2,
    });

    expect(await findConversationIdForCustomerIdentity(merchant, ada1.id)).toBe("conv_ada_1");
    expect(await findConversationIdForCustomerIdentity(merchant, ada2.id)).toBe("conv_ada_2");

    const graphCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
    installMockFetch(merchant, graphCalls);

    // 1. Name-only reply MUST return HTTP 409, redact raw IGSIDs, and make ZERO Graph API calls
    const ambiguousRes = await callApi(
      makeAuthRequest("https://selliboo.test/api/channels/reply", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          channel: "Instagram",
          customerName: "Ada Buyer",
          message: "Here is your invoice link: https://paystack.com/pay/secret",
        }),
      }),
    );
    expect(ambiguousRes.status).toBe(409);
    const ambJson = (await ambiguousRes.json()) as {
      ok: boolean;
      delivered: boolean;
      code: string;
      candidateCount: number;
      candidates: Array<{ identityId: string; maskedId: string }>;
    };
    expect(ambJson.ok).toBe(false);
    expect(ambJson.delivered).toBe(false);
    expect(ambJson.code).toBe("ambiguous_customer_identity");
    expect(ambJson.candidateCount).toBe(2);
    expect(JSON.stringify(ambJson.candidates)).not.toContain("igsid_ada_secret_1001");
    expect(JSON.stringify(ambJson.candidates)).not.toContain("igsid_ada_secret_2002");
    expect(graphCalls.length).toBe(0);

    // 2. Reply with conversationId="conv_ada_1" routes strictly to igsid_ada_secret_1001
    const reply1 = await callApi(
      makeAuthRequest("https://selliboo.test/api/channels/reply", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          channel: "Instagram",
          customerName: "Ada Buyer",
          conversationId: "conv_ada_1",
          message: "Invoice for Ada #1",
        }),
      }),
    );
    expect(reply1.status).toBe(200);
    expect((await reply1.json()).delivered).toBe(true);
    expect(graphCalls.length).toBe(1);
    expect((graphCalls[0]!.body["recipient"] as { id: string }).id).toBe("igsid_ada_secret_1001");

    // 3. Reply with customerIdentityId=ada2.id routes strictly to igsid_ada_secret_2002
    const reply2 = await callApi(
      makeAuthRequest("https://selliboo.test/api/channels/reply", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          channel: "Instagram",
          customerIdentityId: ada2.id,
          message: "Invoice for Ada #2",
        }),
      }),
    );
    expect(reply2.status).toBe(200);
    expect((await reply2.json()).delivered).toBe(true);
    expect(graphCalls.length).toBe(2);
    expect((graphCalls[1]!.body["recipient"] as { id: string }).id).toBe("igsid_ada_secret_2002");
  });

  it("blocks ambiguous follow-up draft dispatch, social-lead DM, and Messenger utility template with HTTP 409 and routes accurately when bound", async () => {
    const merchant = uid("m_multi_flows");
    const pageId = "page_multi_88";
    const igAccountId = "178414008888";
    const now = new Date().toISOString();

    await upsertTenantChannels(merchant, (cur) => ({
      ...cur,
      facebook: {
        connected: true,
        connectionMode: "oauth",
        pageId,
        pageName: "Multi Flow Page",
        accessToken: "EAAFB_PAGE_TOKEN",
        grantedScopes: ["pages_messaging", "pages_utility_messaging", "pages_show_list"],
        updatedAt: now,
      },
      instagram: {
        connected: true,
        connectionMode: "oauth",
        authProvider: "meta",
        accountId: igAccountId,
        handle: "multiflow.ig",
        linkedPageId: pageId,
        linkedPageName: "Multi Flow Page",
        accessToken: "EAAFB_IG_TOKEN",
        grantedScopes: [...FACEBOOK_LOGIN_INSTAGRAM_SCOPES],
        updatedAt: now,
      },
    }));

    const ig1 = (await saveTenantExternalContactIdentity({
      userId: merchant,
      channelOrProvider: "instagram",
      assetId: igAccountId,
      providerScopedId: "igsid_ngozi_1",
      displayName: "Ngozi Eze",
    }))!;
    await saveTenantExternalContactIdentity({
      userId: merchant,
      channelOrProvider: "instagram",
      assetId: igAccountId,
      providerScopedId: "igsid_ngozi_2",
      displayName: "Ngozi Eze",
    });

    const fb1 = (await saveTenantExternalContactIdentity({
      userId: merchant,
      channelOrProvider: "facebook",
      assetId: pageId,
      providerScopedId: "psid_ngozi_1",
      displayName: "Ngozi Eze",
    }))!;
    await saveTenantExternalContactIdentity({
      userId: merchant,
      channelOrProvider: "facebook",
      assetId: pageId,
      providerScopedId: "psid_ngozi_2",
      displayName: "Ngozi Eze",
    });

    // Seed two follow-up drafts: one unbound (name-only), one bound to ig1.id
    await updateTenantFollowUpsWorkspace(merchant, (cur) => ({
      ...cur,
      drafts: [
        {
          id: "fu_ambiguous",
          ruleId: "",
          ruleName: "Unpaid nudge",
          category: "unpaid_nudge",
          customerId: "",
          customerName: "Ngozi Eze",
          customerPhone: "",
          channel: "Instagram",
          attachPaystackLink: false,
          paymentUrl: "",
          message: "Complete payment for order #201",
          status: "draft",
          isSample: false,
          createdAt: now,
          updatedAt: now,
        },
        {
          id: "fu_bound",
          ruleId: "",
          ruleName: "Unpaid nudge",
          category: "unpaid_nudge",
          customerId: "",
          customerIdentityId: ig1.id,
          assetId: igAccountId,
          customerName: "Ngozi Eze",
          customerPhone: "",
          channel: "Instagram",
          attachPaystackLink: false,
          paymentUrl: "",
          message: "Complete payment for order #202",
          status: "draft",
          isSample: false,
          createdAt: now,
          updatedAt: now,
        },
      ],
    }));

    // Seed a social lead without a live comment ID or commenterId whose display name collides
    const leadIngest = await ingestSocialCommentWebhook({
      userId: merchant,
      platform: "instagram",
      assetId: igAccountId,
      postId: "post_1",
      commentId: "manual_non_live_comment_1",
      commenterHandle: "@ngozi_dupe",
      commenterName: "Ngozi Eze",
      commentText: "How much is this bag please?",
    });
    expect(leadIngest.stored).toBe(true);
    const dupeLeadId = leadIngest.lead!.id;
    // Also verify a live comment with commenterId attaches customerIdentityId & assetId
    const boundLeadIngest = await ingestSocialCommentWebhook({
      userId: merchant,
      platform: "instagram",
      assetId: igAccountId,
      postId: "post_1",
      commentId: "17999999999999999",
      commenterHandle: "@ngozi_verified",
      commenterName: "Ngozi Eze",
      commenterId: "igsid_ngozi_1",
      commentText: "Price please, I want to buy!",
    });
    expect(boundLeadIngest.lead?.customerIdentityId).toBe(ig1.id);
    expect(boundLeadIngest.lead?.assetId).toBe(igAccountId);

    // Seed Messenger utility template + page asset connection
    await upsertDiscoveredMetaAssets({
      userId: merchant,
      provider: "facebook_business",
      grantedScopes: ["pages_messaging", "pages_utility_messaging", "pages_show_list"],
      declinedScopes: [],
      assets: [
        {
          id: `asset_${pageId}`,
          assetId: pageId,
          assetType: "facebook_page",
          provider: "facebook_business",
          name: "Multi Flow Page",
          tasks: ["MANAGE", "MESSAGING"],
          selected: true,
          state: "subscribed_healthy",
          apiVersion: "v21.0",
          lastCheckedAt: now,
          rawToken: "EAAFB_PAGE_TOKEN",
        },
      ],
    });
    await confirmSelectedMetaAssets({ userId: merchant, selectedAssetIds: [pageId] });
    await storeMetaVaultToken({
      userId: merchant,
      provider: "facebook_business",
      assetId: pageId,
      rawToken: "EAAFB_PAGE_TOKEN",
    });
    const tplRes = await upsertMessengerUtilityTemplate({
      userId: merchant,
      pageId,
      name: "order_shipped_v1",
      language: "en_US",
      bodyText: "Hi {{1}}, your order {{2}} status is {{3}}.",
      exampleValues: ["Ngozi", "201", "Dispatched"],
      status: "APPROVED",
      metaTemplateId: "meta_tpl_shipped_1",
      source: "synced",
    });
    expect(tplRes.template).toBeDefined();
    const tpl = tplRes.template!;

    const graphCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
    installMockFetch(merchant, graphCalls);

    // A. Unbound follow-up draft returns HTTP 409, zero Graph calls
    const fuAmbRes = await callApi(
      makeAuthRequest("https://selliboo.test/api/follow-ups/drafts/fu_ambiguous/send", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      }),
    );
    expect(fuAmbRes.status).toBe(409);
    expect((await fuAmbRes.json()).code).toBe("ambiguous_customer_identity");
    expect(graphCalls.length).toBe(0);

    // B. Bound follow-up draft routes strictly to igsid_ngozi_1
    const fuBoundRes = await callApi(
      makeAuthRequest("https://selliboo.test/api/follow-ups/drafts/fu_bound/send", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ bypassCap: true }),
      }),
    );
    expect(fuBoundRes.status).toBe(200);
    expect((await fuBoundRes.json()).sent).toBe(true);
    expect(graphCalls.length).toBe(1);
    expect((graphCalls[0]!.body["recipient"] as { id: string }).id).toBe("igsid_ngozi_1");

    // C. Ambiguous social-lead DM without real commentId returns HTTP 409, zero extra Graph calls
    await updateTenantSocialLeadsWorkspace(merchant, (cur) => cur);
    const slAmbRes = await callApi(
      makeAuthRequest("https://selliboo.test/api/social-leads/reply-dm", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          leadId: dupeLeadId,
          message: "Price is ₦25,000, here is your checkout link!",
        }),
      }),
    );
    expect(slAmbRes.status).toBe(409);
    expect((await slAmbRes.json()).code).toBe("ambiguous_customer_identity");
    expect(graphCalls.length).toBe(1);

    // D. Ambiguous Messenger utility template returns HTTP 409; bound identity sends to psid_ngozi_1
    const utilAmbRes = await callApi(
      makeAuthRequest("https://selliboo.test/api/meta/utility-templates/send", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          templateId: tpl.id,
          customerName: "Ngozi Eze",
          variables: ["Ngozi", "201", "Dispatched"],
        }),
      }),
    );
    expect(utilAmbRes.status).toBe(409);
    expect((await utilAmbRes.json()).code).toBe("ambiguous_customer_identity");
    expect(graphCalls.length).toBe(1);

    const utilBoundRes = await callApi(
      makeAuthRequest("https://selliboo.test/api/meta/utility-templates/send", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          templateId: tpl.id,
          customerName: "Ngozi Eze",
          customerIdentityId: fb1.id,
          variables: ["Ngozi", "201", "Dispatched"],
        }),
      }),
    );
    expect(utilBoundRes.status).toBe(200);
    const utilBoundJson = (await utilBoundRes.json()) as {
      ok: boolean;
      accepted: boolean;
      delivered: boolean;
      deliveryStatus: string;
      providerMessageId?: string;
    };
    expect(utilBoundJson.accepted).toBe(true);
    expect(utilBoundJson.delivered).toBe(false);
    expect(utilBoundJson.deliveryStatus).toBe("accepted");
    expect(utilBoundJson.providerMessageId).toBeTruthy();
    expect(graphCalls.length).toBe(2);
    expect((graphCalls[1]!.body["recipient"] as { id: string }).id).toBe("psid_ngozi_1");

    // E. Ambiguous scoped profile lookup returns HTTP 409 instead of returning wrong buyer's profile
    const profAmbRes = await callApi(
      makeAuthRequest(
        "https://selliboo.test/api/meta/inbox/profile?provider=instagram&customerName=Ngozi%20Eze",
      ),
    );
    expect(profAmbRes.status).toBe(409);
    expect((await profAmbRes.json()).code).toBe("ambiguous_customer_identity");
  });

  it("declares immutability trigger, scoped unique index, and thread FK in both full schema and upgrade SQL", () => {
    for (const sql of [
      SELLIBOO_FULL_POSTGRES_SCHEMA_SQL,
      CUSTOMER_IDENTITY_UPGRADE_POSTGRES_SCHEMA_SQL,
    ]) {
      expect(sql).toContain("selliboo_guard_customer_identity_immutable");
      expect(sql).toContain("trg_tenant_external_contacts_immutable");
      expect(sql).toContain("tenant_external_contacts_scoped_uidx");
      expect(sql).toContain("tenant_inbox_threads_identity_idx");
      expect(sql).toContain("REFERENCES public.tenant_external_contacts(id) ON DELETE SET NULL");
      expect(sql).toContain("provider_scoped_id");
    }
  });
});
