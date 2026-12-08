import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import {
  buildOptimisticDisconnectedChannels,
  buildOptimisticMetaOverviewDisconnect,
  restoreChannelCaches,
  snapshotChannelCaches,
  syncChannelCachesFromMetaOverview,
  syncChannelCachesFromStatus,
} from "../lib/channel-cache-sync";
import type { MetaConnectionsOverviewResponse } from "../lib/meta-sync";
import type { SocialContentWorkspaceResponse } from "../lib/social-content";
import type { SocialLeadsWorkspaceResponse } from "../lib/social-leads";
import type { SettingsWorkspaceResponse } from "../lib/storefront-sync";
import type { TenantChannelsPublicStatus } from "../lib/storefront-types";

function sampleChannels(): TenantChannelsPublicStatus {
  return {
    slug: "adanna-lagos",
    metaOAuthAvailable: true,
    instagramOAuthAvailable: true,
    tiktokBusinessOAuthAvailable: true,
    whatsapp: {
      connected: true,
      connectionMode: "oauth",
      phoneNumberId: "wa_phone_1",
      wabaId: "waba_1",
      displayPhone: "+2348031234567",
      hasAccessToken: true,
      hasCustomVerifyToken: false,
      webhookPath: "/api/webhooks/whatsapp/adanna-lagos",
      health: { status: "healthy", detail: "Cloud API connected" },
    },
    instagram: {
      connected: true,
      connectionMode: "oauth",
      authProvider: "meta",
      accountId: "ig_acc_1",
      handle: "adanna.lagos",
      hasAccessToken: true,
      webhookPath: "/api/webhooks/meta/adanna-lagos",
      health: { status: "healthy", detail: "Connected" },
    },
    facebook: {
      connected: true,
      connectionMode: "oauth",
      pageId: "fb_pg_1",
      pageName: "Adanna Fashion Lagos",
      hasAccessToken: true,
      webhookPath: "/api/webhooks/meta/adanna-lagos",
      health: { status: "healthy", detail: "Connected" },
    },
    tiktokBusiness: {
      connected: true,
      connectionMode: "oauth",
      accountType: "business",
      openId: "tt_open_1",
      displayName: "Adanna Studio",
      username: "adanna.tiktok",
      hasAccessToken: true,
      webhookPath: "/api/webhooks/tiktok",
      health: { status: "healthy", detail: "Connected" },
    },
    tiktok: {
      connected: true,
      connectionMode: "oauth",
      accountType: "business",
      openId: "tt_open_1",
      displayName: "Adanna Studio",
      username: "adanna.tiktok",
      hasAccessToken: true,
      webhookPath: "/api/webhooks/tiktok",
      health: { status: "healthy", detail: "Connected" },
    },
    websiteChat: {
      connected: true,
      shopPath: "/shop/adanna-lagos",
    },
  };
}

function sampleOverview(): MetaConnectionsOverviewResponse {
  return {
    assets: [
      {
        id: "a1",
        userId: "u1",
        assetId: "fb_pg_1",
        assetType: "facebook_page",
        name: "Adanna Fashion Lagos",
        selected: true,
        state: "subscribed_healthy",
        apiVersion: "v21.0",
        tasks: ["MANAGE"],
        provider: "facebook_business",
        grantedScopes: ["pages_messaging"],
        declinedScopes: [],
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
      {
        id: "a2",
        userId: "u1",
        assetId: "ig_acc_1",
        assetType: "instagram_account",
        name: "Adanna IG",
        handle: "adanna.lagos",
        selected: true,
        state: "subscribed_healthy",
        apiVersion: "v21.0",
        tasks: ["MANAGE"],
        provider: "instagram_via_meta",
        grantedScopes: ["instagram_manage_messages"],
        declinedScopes: [],
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
    ],
    grants: [],
    subscriptions: [
      {
        id: "s1",
        userId: "u1",
        assetId: "fb_pg_1",
        assetType: "facebook_page",
        targetId: "fb_pg_1",
        endpointHost: "https://graph.facebook.com",
        providerKey: "facebook_page",
        appId: "app1",
        subscribedFields: ["messages"],
        desiredFields: ["messages"],
        status: "subscribed",
        drifted: false,
        healthy: true,
        consecutiveFailures: 0,
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
    ],
    rateLimit: {
      callCountPct: 5,
      totalCpuTimePct: 2,
      totalTimePct: 2,
      adAccountUtilPct: 0,
      throttledUntil: undefined,
      updatedAt: "2026-12-01T00:00:00.000Z",
    },
    featureFlags: {
      humanAgent: true,
      pageMentions: true,
      businessAssetUserProfileAccess: true,
      marketingApiTier: "standard",
    },
    linkedIdentity: null,
    deletionHistory: [],
    connectedSummary: {
      facebookConnected: true,
      facebookPageId: "fb_pg_1",
      facebookPageName: "Adanna Fashion Lagos",
      instagramConnected: true,
      instagramAccountId: "ig_acc_1",
      instagramHandle: "adanna.lagos",
      instagramAuthProvider: "meta",
      whatsappConnected: true,
      whatsappPhoneNumberId: "wa_phone_1",
      whatsappWabaId: "waba_1",
      whatsappDisplayPhone: "+2348031234567",
      whatsappCoexistenceMode: false,
    },
  };
}

describe("channel-cache-sync instant updates", () => {
  it("synchronizes settings, inbox, social studio, social leads, and meta overview immediately when a channel disconnects", () => {
    const qc = new QueryClient();
    const channels = sampleChannels();
    qc.setQueryData<SettingsWorkspaceResponse>(["settingsWorkspace"], {
      settings: {} as SettingsWorkspaceResponse["settings"],
      channels,
      envStatus: {
        paystackConfigured: true,
        geminiConfigured: true,
        metaOAuthConfigured: true,
        storagePersistent: true,
      },
      sessionContext: {
        email: "merchant@selliboo.test",
        userAgent: "vitest",
        ipHint: "",
        serverTime: "2026-12-01T00:00:00.000Z",
      },
    });
    qc.setQueryData(["inboxWorkspace"], { workspace: {}, channels });
    qc.setQueryData<SocialContentWorkspaceResponse>(["socialContentWorkspace"], {
      accounts: [
        {
          platform: "facebook",
          label: "Facebook Page",
          connected: true,
          canPublishLive: true,
          canSyncPosts: true,
          canEditLive: true,
          canDeleteLive: true,
          accountName: "Adanna Fashion Lagos",
          accountId: "fb_pg_1",
          modeLabel: "Live Page API",
          statusNote: "Connected",
        },
        {
          platform: "instagram",
          label: "Instagram",
          connected: true,
          canPublishLive: true,
          canSyncPosts: true,
          canEditLive: true,
          canDeleteLive: true,
          accountName: "@adanna.lagos",
          accountId: "ig_acc_1",
          modeLabel: "Instagram Business API",
          statusNote: "Connected",
        },
      ],
      items: [],
      catalogProducts: [],
      storefrontSlug: "adanna-lagos",
      businessName: "Adanna",
    });
    qc.setQueryData<SocialLeadsWorkspaceResponse>(["socialLeadsWorkspace"], {
      leads: [],
      posts: [],
      metrics: {} as SocialLeadsWorkspaceResponse["metrics"],
      catalogProducts: [],
      storefrontSlug: "adanna-lagos",
      businessName: "Adanna",
      connectedChannels: { instagram: true, facebook: true, tiktok: true },
      suppressedNoiseCount: 0,
    });
    qc.setQueryData(["metaOverview"], sampleOverview());

    const snap = snapshotChannelCaches(qc);
    const optimistic = buildOptimisticDisconnectedChannels(channels, "facebook");
    syncChannelCachesFromStatus(qc, optimistic);

    const nextSettings = qc.getQueryData<SettingsWorkspaceResponse>(["settingsWorkspace"]);
    const nextStudio = qc.getQueryData<SocialContentWorkspaceResponse>(["socialContentWorkspace"]);
    const nextLeads = qc.getQueryData<SocialLeadsWorkspaceResponse>(["socialLeadsWorkspace"]);
    const nextOverview = qc.getQueryData<MetaConnectionsOverviewResponse>(["metaOverview"]);

    expect(nextSettings?.channels.facebook.connected).toBe(false);
    expect(nextSettings?.channels.instagram.connected).toBe(true);
    expect(nextStudio?.accounts.find((a) => a.platform === "facebook")?.connected).toBe(false);
    expect(nextStudio?.accounts.find((a) => a.platform === "instagram")?.connected).toBe(true);
    expect(nextLeads?.connectedChannels.facebook).toBe(false);
    expect(nextLeads?.connectedChannels.instagram).toBe(true);
    expect(nextOverview?.connectedSummary.facebookConnected).toBe(false);
    expect(nextOverview?.assets.find((a) => a.assetId === "fb_pg_1")?.selected).toBe(false);

    // Clean rollback when API call fails
    restoreChannelCaches(qc, snap);
    const restoredSettings = qc.getQueryData<SettingsWorkspaceResponse>(["settingsWorkspace"]);
    expect(restoredSettings?.channels.facebook.connected).toBe(true);
  });

  it("synchronizes channels and studios from MetaConnectionsOverviewResponse immediately", () => {
    const qc = new QueryClient();
    const channels = buildOptimisticDisconnectedChannels(sampleChannels(), "facebook");
    qc.setQueryData(["tenantChannels"], channels);
    qc.setQueryData<SettingsWorkspaceResponse>(["settingsWorkspace"], {
      settings: {} as SettingsWorkspaceResponse["settings"],
      channels,
      envStatus: {
        paystackConfigured: true,
        geminiConfigured: true,
        metaOAuthConfigured: true,
        storagePersistent: true,
      },
      sessionContext: {
        email: "merchant@selliboo.test",
        userAgent: "vitest",
        ipHint: "",
        serverTime: "2026-12-01T00:00:00.000Z",
      },
    });
    qc.setQueryData<SocialLeadsWorkspaceResponse>(["socialLeadsWorkspace"], {
      leads: [],
      posts: [],
      metrics: {} as SocialLeadsWorkspaceResponse["metrics"],
      catalogProducts: [],
      storefrontSlug: "adanna-lagos",
      businessName: "Adanna",
      connectedChannels: { instagram: true, facebook: false, tiktok: true },
      suppressedNoiseCount: 0,
    });

    const overview = sampleOverview();
    syncChannelCachesFromMetaOverview(qc, overview);

    expect(
      qc.getQueryData<TenantChannelsPublicStatus>(["tenantChannels"])?.facebook.connected,
    ).toBe(true);
    expect(
      qc.getQueryData<SettingsWorkspaceResponse>(["settingsWorkspace"])?.channels.facebook.pageName,
    ).toBe("Adanna Fashion Lagos");
    expect(
      qc.getQueryData<SocialLeadsWorkspaceResponse>(["socialLeadsWorkspace"])?.connectedChannels
        .facebook,
    ).toBe(true);

    const optDisc = buildOptimisticMetaOverviewDisconnect(overview, "facebook_page", "fb_pg_1");
    syncChannelCachesFromMetaOverview(qc, optDisc);
    expect(
      qc.getQueryData<SettingsWorkspaceResponse>(["settingsWorkspace"])?.channels.facebook
        .connected,
    ).toBe(false);
    expect(optDisc.subscriptions[0]?.status).toBe("unsubscribed");
  });
});
