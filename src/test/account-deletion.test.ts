import { afterEach, describe, expect, it, vi } from "vitest";
import { handleApiRequest } from "../server/api.server";
import {
  getStorefrontByUserId,
  getTenantChannels,
  getTenantSocialContentWorkspace,
  readPublicCatalogMedia,
  readTenantInboxMedia,
  savePublicCatalogMedia,
  saveTenantInboxMedia,
  updateTenantSocialContentWorkspace,
  upsertStorefront,
  upsertTenantChannels,
} from "../server/storefront-store.server";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

function mockAuthFetchForUser(userId: string, email: string, aal: "aal1" | "aal2" = "aal2") {
  globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/auth/v1/user")) {
      return new Response(JSON.stringify({ id: userId, email, aal }), {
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
    throw new Error(`Unexpected fetch: ${url}`);
  }) as typeof globalThis.fetch;
}

describe("Account deletion endpoint (POST /api/settings/account/delete)", () => {
  it("requires authentication and exact DELETE MY ACCOUNT confirmation", async () => {
    const unauthRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/settings/account/delete", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ confirmation: "DELETE MY ACCOUNT" }),
      }),
    );
    expect(unauthRes?.status).toBe(401);

    mockAuthFetchForUser("user_delete_guard", "guard@selliboo.test", "aal1");
    const aal1Res = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/settings/account/delete", {
        method: "POST",
        headers: {
          Authorization: "Bearer valid_token_guard",
          "content-type": "application/json",
        },
        body: JSON.stringify({ confirmation: "DELETE MY ACCOUNT" }),
      }),
    );
    expect(aal1Res?.status).toBe(403);

    mockAuthFetchForUser("user_delete_guard", "guard@selliboo.test", "aal2");
    const badConfirmRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/settings/account/delete", {
        method: "POST",
        headers: {
          Authorization: "Bearer valid_token_guard",
          "content-type": "application/json",
        },
        body: JSON.stringify({ confirmation: "delete my account" }),
      }),
    );
    expect(badConfirmRes?.status).toBe(400);
  });

  it("permanently erases tenant storefront, channels, social posts, and binary media while preserving other users", async () => {
    const victimId = "user_delete_victim_1";
    const bystanderId = "user_delete_bystander_2";

    await upsertStorefront({
      userId: victimId,
      businessName: "Victim Shop",
      businessType: "retail",
      slug: "victim-shop-del",
      headline: "Fresh styles",
      about: "About victim shop",
      whatsappPhone: "2348030001111",
      deliveryNote: "Same day",
      published: true,
      products: [],
      sections: [],
    });

    await upsertTenantChannels(victimId, () => ({
      userId: victimId,
      instagram: {
        connected: true,
        connectionMode: "manual",
        accountId: "ig_victim",
        handle: "@victimshop",
        accessToken: "secret_ig_token",
        updatedAt: new Date().toISOString(),
      },
      tiktokBusiness: {
        connected: true,
        connectionMode: "manual",
        accountType: "business",
        apiMode: "business_v1_3",
        openId: "tt_victim",
        displayName: "Victim TikTok",
        accessToken: "secret_tt_token",
        updatedAt: new Date().toISOString(),
      },
    }));

    await updateTenantSocialContentWorkspace(victimId, (cur) => ({
      ...cur,
      posts: [
        {
          id: "post_del_1",
          userId: victimId,
          source: "selliboo",
          targets: ["instagram"],
          caption: "Closing sale",
          mediaType: "image",
          status: "published",
          channelResults: {},
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      ],
    }));

    await saveTenantInboxMedia({
      userId: victimId,
      mediaId: "inbox_victim_img_1",
      mimeType: "image/png",
      bytes: Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]),
    });

    await savePublicCatalogMedia({
      userId: victimId,
      mediaId: "cat_victim_img_1",
      kind: "image",
      mimeType: "image/png",
      bytes: Buffer.from([0x89, 0x50, 0x4e, 0x47, 5, 6, 7, 8]),
    });

    await upsertStorefront({
      userId: bystanderId,
      businessName: "Bystander Shop",
      businessType: "retail",
      slug: "bystander-shop-keep",
      headline: "Safe shop",
      about: "Unchanged",
      whatsappPhone: "2348030002222",
      deliveryNote: "Same day",
      published: true,
      products: [],
      sections: [],
    });

    mockAuthFetchForUser(victimId, "victim@selliboo.test");

    const delRes = await handleApiRequest(
      new Request("https://selliboo.com.ng/api/settings/account/delete", {
        method: "POST",
        headers: {
          Authorization: "Bearer valid_token_victim",
          "content-type": "application/json",
        },
        body: JSON.stringify({ confirmation: "DELETE MY ACCOUNT" }),
      }),
    );

    expect(delRes?.status).toBe(200);
    const body = (await delRes!.json()) as {
      deleted: boolean;
      deletedAt?: string;
      deletionRef?: string;
    };
    expect(body.deleted).toBe(true);
    expect(body.deletionRef).toMatch(/^DEL-[A-F0-9]{8}$/);
    expect(typeof body.deletedAt).toBe("string");

    expect(await getStorefrontByUserId(victimId)).toBeNull();
    expect(await getTenantChannels(victimId)).toBeNull();
    expect((await getTenantSocialContentWorkspace(victimId)).posts).toHaveLength(0);
    expect(await readTenantInboxMedia(victimId, "inbox_victim_img_1")).toBeNull();
    expect(await readPublicCatalogMedia("cat_victim_img_1")).toBeNull();

    // Bystander account must remain completely intact
    const bystanderStore = await getStorefrontByUserId(bystanderId);
    expect(bystanderStore?.businessName).toBe("Bystander Shop");
  });
});
