import { describe, expect, it } from "vitest";
import { getExpiringConnectedChannels } from "@/lib/token-expiry";
import type { TenantChannelsPublicStatus } from "@/lib/storefront-types";

const baseChannels = (
  overrides: Partial<TenantChannelsPublicStatus> = {},
): TenantChannelsPublicStatus => ({
  slug: "test",
  whatsapp: { connected: false, displayPhone: "", wabaId: "", phoneNumberId: "", hasAccessToken: false, hasCustomVerifyToken: false, webhookPath: "" },
  facebook: { connected: false, pageId: "", pageName: "", hasAccessToken: false, webhookPath: "" },
  instagram: { connected: false, accountId: "", handle: "", hasAccessToken: false, webhookPath: "" },
  websiteChat: { connected: true, shopPath: "/shop/test" },
  ...overrides,
});

describe("getExpiringConnectedChannels", () => {
  const now = Date.parse("2026-12-25T12:00:00.000Z");

  it("ignores healthy or disconnected tokens and sorts expired/soon-expiring first", () => {
    const warnings = getExpiringConnectedChannels(
      baseChannels({
        instagram: {
          connected: true,
          accountId: "ig_1",
          handle: "shop",
          hasAccessToken: true,
          webhookPath: "",
          tokenExpiresAt: "2026-12-28T12:00:00.000Z", // 3 days
        },
        tiktokBusiness: {
          connected: true,
          openId: "tt_1",
          displayName: "Shop TikTok",
          hasAccessToken: true,
          webhookPath: "",
          tokenExpiresAt: "2026-12-24T12:00:00.000Z", // expired
        },
      }),
      now,
      7,
    );

    expect(warnings.map((w) => [w.channel, w.expired, w.daysRemaining])).toEqual([
      ["TikTok", true, 0],
      ["Instagram", false, 3],
    ]);

    const healthy = getExpiringConnectedChannels(
      baseChannels({
        instagram: {
          connected: true,
          accountId: "ig_1",
          handle: "shop",
          hasAccessToken: true,
          webhookPath: "",
          tokenExpiresAt: "2027-01-20T12:00:00.000Z",
        },
        tiktokBusiness: {
          connected: false,
          openId: "tt_1",
          displayName: "Disconnected",
          hasAccessToken: false,
          webhookPath: "",
          tokenExpiresAt: "2026-12-20T12:00:00.000Z",
        },
      }),
      now,
      7,
    );
    expect(healthy).toEqual([]);
  });
});
