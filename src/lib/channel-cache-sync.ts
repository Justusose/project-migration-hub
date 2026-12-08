import type { QueryClient } from "@tanstack/react-query";
import type { MetaConnectionsOverviewResponse } from "@/lib/meta-sync";
import type {
  ConnectedSocialAccountSummary,
  SocialContentWorkspaceResponse,
} from "@/lib/social-content";
import type { SocialLeadsWorkspaceResponse } from "@/lib/social-leads";
import { fetchMyChannels, type SettingsWorkspaceResponse } from "@/lib/storefront-sync";
import type {
  TenantChannelsPublicStatus,
  TenantInboxWorkspacePublic,
} from "@/lib/storefront-types";

export type ChannelDisconnectTarget =
  "whatsapp" | "instagram" | "facebook" | "tiktok" | "tiktok_business";

interface InboxWorkspaceQueryData {
  workspace: TenantInboxWorkspacePublic;
  channels: TenantChannelsPublicStatus;
}

export interface ChannelCacheSnapshot {
  settingsWorkspace: SettingsWorkspaceResponse | undefined;
  tenantChannels: TenantChannelsPublicStatus | undefined;
  metaOverview: MetaConnectionsOverviewResponse | undefined;
  inboxWorkspace: InboxWorkspaceQueryData | undefined;
  socialContentWorkspace: SocialContentWorkspaceResponse | undefined;
  socialLeadsWorkspace: SocialLeadsWorkspaceResponse | undefined;
}

export function snapshotChannelCaches(qc: QueryClient): ChannelCacheSnapshot {
  return {
    settingsWorkspace: qc.getQueryData<SettingsWorkspaceResponse>(["settingsWorkspace"]),
    tenantChannels: qc.getQueryData<TenantChannelsPublicStatus>(["tenantChannels"]),
    metaOverview: qc.getQueryData<MetaConnectionsOverviewResponse>(["metaOverview"]),
    inboxWorkspace: qc.getQueryData<InboxWorkspaceQueryData>(["inboxWorkspace"]),
    socialContentWorkspace: qc.getQueryData<SocialContentWorkspaceResponse>([
      "socialContentWorkspace",
    ]),
    socialLeadsWorkspace: qc.getQueryData<SocialLeadsWorkspaceResponse>(["socialLeadsWorkspace"]),
  };
}

export function restoreChannelCaches(qc: QueryClient, snap: ChannelCacheSnapshot): void {
  if (snap.settingsWorkspace !== undefined) {
    qc.setQueryData(["settingsWorkspace"], snap.settingsWorkspace);
  }
  if (snap.tenantChannels !== undefined) {
    qc.setQueryData(["tenantChannels"], snap.tenantChannels);
  }
  if (snap.metaOverview !== undefined) {
    qc.setQueryData(["metaOverview"], snap.metaOverview);
  }
  if (snap.inboxWorkspace !== undefined) {
    qc.setQueryData(["inboxWorkspace"], snap.inboxWorkspace);
  }
  if (snap.socialContentWorkspace !== undefined) {
    qc.setQueryData(["socialContentWorkspace"], snap.socialContentWorkspace);
  }
  if (snap.socialLeadsWorkspace !== undefined) {
    qc.setQueryData(["socialLeadsWorkspace"], snap.socialLeadsWorkspace);
  }
}

export function buildOptimisticDisconnectedChannels(
  prev: TenantChannelsPublicStatus,
  target: ChannelDisconnectTarget,
): TenantChannelsPublicStatus {
  const disconnectedHealth = { status: "disconnected" as const, detail: "Not connected" };
  if (target === "whatsapp") {
    return {
      ...prev,
      whatsapp: {
        connected: false,
        connectionMode: "easy",
        phoneNumberId: "",
        displayPhone: "",
        hasAccessToken: false,
        hasCustomVerifyToken: false,
        webhookPath: prev.whatsapp.webhookPath,
        health: disconnectedHealth,
      },
    };
  }
  if (target === "instagram") {
    return {
      ...prev,
      instagram: {
        connected: false,
        connectionMode: "easy",
        accountId: "",
        handle: "",
        hasAccessToken: false,
        webhookPath: prev.instagram.webhookPath,
        health: disconnectedHealth,
      },
    };
  }
  if (target === "facebook") {
    return {
      ...prev,
      facebook: {
        connected: false,
        connectionMode: "easy",
        pageId: "",
        pageName: "",
        hasAccessToken: false,
        webhookPath: prev.facebook.webhookPath,
        health: disconnectedHealth,
      },
    };
  }
  const disconnectedTikTok = {
    connected: false,
    accountType: "business" as const,
    openId: "",
    displayName: "",
    hasAccessToken: false,
    webhookPath:
      prev.tiktokBusiness?.webhookPath ?? prev.tiktok?.webhookPath ?? "/api/webhooks/tiktok",
    health: disconnectedHealth,
  };
  return {
    ...prev,
    tiktokBusiness: disconnectedTikTok,
    tiktok: disconnectedTikTok,
  };
}

export function buildOptimisticMetaOverviewDisconnect(
  prev: MetaConnectionsOverviewResponse,
  assetType: "facebook_page" | "instagram_account" | "whatsapp_waba",
  assetId: string,
): MetaConnectionsOverviewResponse {
  const nextAssets = prev.assets.map((asset) =>
    asset.assetType === assetType && asset.assetId === assetId
      ? { ...asset, selected: false, state: "disconnected" as const }
      : asset,
  );
  const nextSubscriptions = prev.subscriptions.map((sub) =>
    sub.assetId === assetId ? { ...sub, status: "unsubscribed" as const } : sub,
  );
  const curSummary = prev.connectedSummary;
  const nextSummary = {
    ...curSummary,
    ...(assetType === "facebook_page" && curSummary.facebookPageId === assetId
      ? { facebookConnected: false, facebookPageId: null, facebookPageName: null }
      : {}),
    ...(assetType === "instagram_account" && curSummary.instagramAccountId === assetId
      ? {
          instagramConnected: false,
          instagramAccountId: null,
          instagramHandle: null,
          instagramAuthProvider: null,
        }
      : {}),
    ...(assetType === "whatsapp_waba" && curSummary.whatsappPhoneNumberId === assetId
      ? {
          whatsappConnected: false,
          whatsappPhoneNumberId: null,
          whatsappWabaId: null,
          whatsappDisplayPhone: null,
          whatsappCoexistenceMode: false,
        }
      : {}),
  };

  return {
    ...prev,
    assets: nextAssets,
    subscriptions: nextSubscriptions,
    connectedSummary: nextSummary,
  };
}

function patchSocialContentAccountsFromChannels(
  accounts: ConnectedSocialAccountSummary[],
  channels: TenantChannelsPublicStatus,
): ConnectedSocialAccountSummary[] {
  const businessTt =
    channels.tiktokBusiness ??
    (channels.tiktok?.connected && channels.tiktok.accountType === "business"
      ? channels.tiktok
      : undefined);

  return accounts.map((acc) => {
    if (acc.platform === "facebook") {
      if (!channels.facebook.connected) {
        return {
          ...acc,
          connected: false,
          canPublishLive: false,
          canSyncPosts: false,
          canEditLive: false,
          canDeleteLive: false,
          accountName: "",
          accountId: "",
          statusNote: "Connect your Facebook Page in Settings to publish and sync posts.",
        };
      }
      const hasToken = Boolean(channels.facebook.hasAccessToken && channels.facebook.pageId);
      return {
        ...acc,
        connected: true,
        canPublishLive: hasToken,
        canSyncPosts: hasToken,
        accountName: channels.facebook.pageName || acc.accountName || channels.facebook.pageId,
        accountId: channels.facebook.pageId || acc.accountId,
        modeLabel: hasToken ? "Live Page API" : "Draft / manual link mode",
        statusNote: hasToken
          ? "Connected — ready to publish and sync Page posts."
          : "Page linked — connect Facebook sign-in to publish live.",
      };
    }

    if (acc.platform === "instagram") {
      if (!channels.instagram.connected) {
        return {
          ...acc,
          connected: false,
          canPublishLive: false,
          canSyncPosts: false,
          canEditLive: false,
          canDeleteLive: false,
          accountName: "",
          accountId: "",
          statusNote:
            "Connect your Instagram account in Settings to publish photos, reels & sync posts.",
        };
      }
      const hasToken = Boolean(channels.instagram.hasAccessToken && channels.instagram.accountId);
      const handleLabel = channels.instagram.handle
        ? `@${channels.instagram.handle}`
        : channels.instagram.accountId;
      return {
        ...acc,
        connected: true,
        canPublishLive: hasToken,
        canSyncPosts: hasToken,
        accountName: handleLabel || acc.accountName,
        accountId: channels.instagram.accountId || acc.accountId,
        modeLabel:
          channels.instagram.authProvider === "instagram_login"
            ? "Instagram Login API"
            : hasToken
              ? "Instagram Business API"
              : "Handle link mode",
        statusNote: hasToken
          ? "Connected — ready to publish photos/videos and sync posts."
          : "Handle saved — sign in with Instagram to publish live.",
      };
    }

    if (!businessTt?.connected) {
      return {
        ...acc,
        connected: false,
        canPublishLive: false,
        canSyncPosts: false,
        canEditLive: false,
        canDeleteLive: false,
        accountName: "",
        accountId: "",
        statusNote: "Connect TikTok Business in Settings to publish videos and sync posts.",
      };
    }
    const hasToken = Boolean(businessTt.hasAccessToken);
    return {
      ...acc,
      connected: true,
      canPublishLive: hasToken,
      canSyncPosts: hasToken,
      accountName:
        businessTt.displayName ||
        (businessTt.username ? `@${businessTt.username}` : "") ||
        acc.accountName,
      accountId: businessTt.openId || acc.accountId,
      modeLabel: hasToken ? "TikTok Business API" : "Handle link mode",
      statusNote: hasToken
        ? "Connected — ready to publish and sync TikTok posts."
        : "Handle linked — connect TikTok Business OAuth for live publishing.",
    };
  });
}

function patchChannelsWithMetaSummary(
  prev: TenantChannelsPublicStatus,
  summary: MetaConnectionsOverviewResponse["connectedSummary"],
): TenantChannelsPublicStatus {
  const disconnectedHealth = { status: "disconnected" as const, detail: "Not connected" };
  const healthyOAuth = { status: "healthy" as const, detail: "Connected via Meta OAuth" };

  const nextFacebook = summary.facebookConnected
    ? {
        ...prev.facebook,
        connected: true,
        connectionMode: prev.facebook.connected
          ? (prev.facebook.connectionMode ?? "oauth")
          : ("oauth" as const),
        pageId: summary.facebookPageId ?? prev.facebook.pageId,
        pageName: summary.facebookPageName ?? prev.facebook.pageName,
        ...(summary.facebookConfigId ? { configId: summary.facebookConfigId } : {}),
        hasAccessToken: prev.facebook.connected ? prev.facebook.hasAccessToken : true,
        health: prev.facebook.connected ? prev.facebook.health : healthyOAuth,
      }
    : {
        connected: false,
        connectionMode: "easy" as const,
        pageId: "",
        pageName: "",
        hasAccessToken: false,
        webhookPath: prev.facebook.webhookPath,
        health: disconnectedHealth,
      };

  const resolvedAuthProvider: "meta" | "instagram_login" | undefined =
    summary.instagramAuthProvider === "instagram_login" || summary.instagramAuthProvider === "meta"
      ? summary.instagramAuthProvider
      : prev.instagram.authProvider;

  const nextInstagram: TenantChannelsPublicStatus["instagram"] = summary.instagramConnected
    ? {
        ...prev.instagram,
        connected: true,
        connectionMode: prev.instagram.connected
          ? (prev.instagram.connectionMode ?? "oauth")
          : ("oauth" as const),
        accountId: summary.instagramAccountId ?? prev.instagram.accountId,
        handle: summary.instagramHandle ?? prev.instagram.handle,
        ...(resolvedAuthProvider ? { authProvider: resolvedAuthProvider } : {}),
        ...(summary.instagramConfigId ? { configId: summary.instagramConfigId } : {}),
        hasAccessToken: prev.instagram.connected ? prev.instagram.hasAccessToken : true,
        health: prev.instagram.connected ? prev.instagram.health : healthyOAuth,
      }
    : {
        connected: false,
        connectionMode: "easy" as const,
        accountId: "",
        handle: "",
        hasAccessToken: false,
        webhookPath: prev.instagram.webhookPath,
        health: disconnectedHealth,
      };

  const nextWhatsapp = summary.whatsappConnected
    ? {
        ...prev.whatsapp,
        connected: true,
        connectionMode: prev.whatsapp.connected
          ? (prev.whatsapp.connectionMode ?? "oauth")
          : ("oauth" as const),
        phoneNumberId: summary.whatsappPhoneNumberId ?? prev.whatsapp.phoneNumberId,
        ...(summary.whatsappWabaId ? { wabaId: summary.whatsappWabaId } : {}),
        ...(summary.whatsappConfigId ? { configId: summary.whatsappConfigId } : {}),
        ...(summary.whatsappCoexistenceMode !== undefined
          ? { coexistenceMode: summary.whatsappCoexistenceMode }
          : {}),
        displayPhone: summary.whatsappDisplayPhone ?? prev.whatsapp.displayPhone,
        hasAccessToken: prev.whatsapp.connected ? prev.whatsapp.hasAccessToken : true,
        health: prev.whatsapp.connected ? prev.whatsapp.health : healthyOAuth,
      }
    : {
        connected: false,
        connectionMode: "easy" as const,
        phoneNumberId: "",
        displayPhone: "",
        hasAccessToken: false,
        hasCustomVerifyToken: false,
        webhookPath: prev.whatsapp.webhookPath,
        health: disconnectedHealth,
      };

  return {
    ...prev,
    facebook: nextFacebook,
    instagram: nextInstagram,
    whatsapp: nextWhatsapp,
  };
}

export function syncChannelCachesFromStatus(
  qc: QueryClient,
  channels: TenantChannelsPublicStatus,
): void {
  qc.setQueryData<TenantChannelsPublicStatus>(["tenantChannels"], channels);

  qc.setQueryData<SettingsWorkspaceResponse | undefined>(["settingsWorkspace"], (prev) =>
    prev ? { ...prev, channels } : prev,
  );

  qc.setQueryData<InboxWorkspaceQueryData | undefined>(["inboxWorkspace"], (prev) =>
    prev ? { ...prev, channels } : prev,
  );

  qc.setQueryData<SocialContentWorkspaceResponse | undefined>(["socialContentWorkspace"], (prev) =>
    prev
      ? {
          ...prev,
          accounts: patchSocialContentAccountsFromChannels(prev.accounts, channels),
        }
      : prev,
  );

  const businessTt =
    channels.tiktokBusiness ??
    (channels.tiktok?.connected && channels.tiktok.accountType === "business"
      ? channels.tiktok
      : undefined);

  qc.setQueryData<SocialLeadsWorkspaceResponse | undefined>(["socialLeadsWorkspace"], (prev) =>
    prev
      ? {
          ...prev,
          connectedChannels: {
            instagram: Boolean(channels.instagram.connected),
            facebook: Boolean(channels.facebook.connected),
            tiktok: Boolean(businessTt?.connected),
          },
          ...(prev.metaSyncStatus
            ? {
                metaSyncStatus: {
                  ...prev.metaSyncStatus,
                  facebookConnected: Boolean(channels.facebook.connected),
                  instagramConnected: Boolean(channels.instagram.connected),
                },
              }
            : {}),
          ...(prev.tiktokSyncStatus
            ? {
                tiktokSyncStatus: {
                  ...prev.tiktokSyncStatus,
                  connected: Boolean(businessTt?.connected),
                },
              }
            : {}),
        }
      : prev,
  );

  qc.setQueryData<MetaConnectionsOverviewResponse | undefined>(["metaOverview"], (prev) => {
    if (!prev) return prev;
    return {
      ...prev,
      assets: prev.assets.map((asset) => {
        if (asset.assetType === "facebook_page" && !channels.facebook.connected) {
          return { ...asset, selected: false };
        }
        if (asset.assetType === "instagram_account" && !channels.instagram.connected) {
          return { ...asset, selected: false };
        }
        if (
          (asset.assetType === "whatsapp_waba" || asset.assetType === "whatsapp_phone") &&
          !channels.whatsapp.connected
        ) {
          return { ...asset, selected: false };
        }
        return asset;
      }),
      connectedSummary: {
        ...prev.connectedSummary,
        facebookConnected: Boolean(channels.facebook.connected),
        facebookPageId: channels.facebook.connected ? channels.facebook.pageId || null : null,
        facebookPageName: channels.facebook.connected ? channels.facebook.pageName || null : null,
        ...(channels.facebook.connected && channels.facebook.configId
          ? { facebookConfigId: channels.facebook.configId }
          : { facebookConfigId: null }),
        instagramConnected: Boolean(channels.instagram.connected),
        instagramAccountId: channels.instagram.connected
          ? channels.instagram.accountId || null
          : null,
        instagramHandle: channels.instagram.connected ? channels.instagram.handle || null : null,
        instagramAuthProvider: channels.instagram.connected
          ? channels.instagram.authProvider || null
          : null,
        ...(channels.instagram.connected && channels.instagram.configId
          ? { instagramConfigId: channels.instagram.configId }
          : { instagramConfigId: null }),
        whatsappConnected: Boolean(channels.whatsapp.connected),
        whatsappPhoneNumberId: channels.whatsapp.connected
          ? channels.whatsapp.phoneNumberId || null
          : null,
        whatsappWabaId: channels.whatsapp.connected ? channels.whatsapp.wabaId || null : null,
        whatsappDisplayPhone: channels.whatsapp.connected
          ? channels.whatsapp.displayPhone || null
          : null,
        whatsappCoexistenceMode: channels.whatsapp.connected
          ? Boolean(channels.whatsapp.coexistenceMode)
          : false,
        ...(channels.whatsapp.connected && channels.whatsapp.configId
          ? { whatsappConfigId: channels.whatsapp.configId }
          : { whatsappConfigId: null }),
      },
    };
  });
}

export function syncChannelCachesFromMetaOverview(
  qc: QueryClient,
  overview: MetaConnectionsOverviewResponse,
): void {
  qc.setQueryData<MetaConnectionsOverviewResponse>(["metaOverview"], overview);
  const summary = overview.connectedSummary;
  if (!summary) return;

  qc.setQueryData<TenantChannelsPublicStatus | undefined>(["tenantChannels"], (prev) =>
    prev ? patchChannelsWithMetaSummary(prev, summary) : prev,
  );

  qc.setQueryData<SettingsWorkspaceResponse | undefined>(["settingsWorkspace"], (prev) =>
    prev
      ? {
          ...prev,
          channels: patchChannelsWithMetaSummary(prev.channels, summary),
        }
      : prev,
  );

  qc.setQueryData<InboxWorkspaceQueryData | undefined>(["inboxWorkspace"], (prev) =>
    prev
      ? {
          ...prev,
          channels: patchChannelsWithMetaSummary(prev.channels, summary),
        }
      : prev,
  );

  qc.setQueryData<SocialContentWorkspaceResponse | undefined>(
    ["socialContentWorkspace"],
    (prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        accounts: prev.accounts.map((acc) => {
          if (acc.platform === "facebook") {
            if (!summary.facebookConnected) {
              return {
                ...acc,
                connected: false,
                canPublishLive: false,
                canSyncPosts: false,
                canEditLive: false,
                canDeleteLive: false,
                accountName: "",
                accountId: "",
              };
            }
            return {
              ...acc,
              connected: true,
              canPublishLive: true,
              canSyncPosts: true,
              accountName: summary.facebookPageName || summary.facebookPageId || acc.accountName,
              accountId: summary.facebookPageId || acc.accountId,
            };
          }
          if (acc.platform === "instagram") {
            if (!summary.instagramConnected) {
              return {
                ...acc,
                connected: false,
                canPublishLive: false,
                canSyncPosts: false,
                canEditLive: false,
                canDeleteLive: false,
                accountName: "",
                accountId: "",
              };
            }
            return {
              ...acc,
              connected: true,
              canPublishLive: true,
              canSyncPosts: true,
              accountName: summary.instagramHandle
                ? `@${summary.instagramHandle}`
                : summary.instagramAccountId || acc.accountName,
              accountId: summary.instagramAccountId || acc.accountId,
            };
          }
          return acc;
        }),
      };
    },
  );

  qc.setQueryData<SocialLeadsWorkspaceResponse | undefined>(["socialLeadsWorkspace"], (prev) =>
    prev
      ? {
          ...prev,
          connectedChannels: {
            ...prev.connectedChannels,
            facebook: Boolean(summary.facebookConnected),
            instagram: Boolean(summary.instagramConnected),
          },
          ...(prev.metaSyncStatus
            ? {
                metaSyncStatus: {
                  ...prev.metaSyncStatus,
                  facebookConnected: Boolean(summary.facebookConnected),
                  instagramConnected: Boolean(summary.instagramConnected),
                },
              }
            : {}),
        }
      : prev,
  );
}

export function invalidateChannelRelatedQueries(qc: QueryClient): void {
  void qc.invalidateQueries({ queryKey: ["settingsWorkspace"] });
  void qc.invalidateQueries({ queryKey: ["tenantChannels"] });
  void qc.invalidateQueries({ queryKey: ["metaOverview"] });
  void qc.invalidateQueries({ queryKey: ["metaWebhookHealth"] });
  void qc.invalidateQueries({ queryKey: ["inboxWorkspace"] });
  void qc.invalidateQueries({ queryKey: ["socialContentWorkspace"] });
  void qc.invalidateQueries({ queryKey: ["socialLeadsWorkspace"] });
  void qc.invalidateQueries({ queryKey: ["socialLeadsUnreadCount"] });
  void qc.invalidateQueries({ queryKey: ["dashboard"] });
  void qc.invalidateQueries({ queryKey: ["executiveDashboard"] });
  void qc.invalidateQueries({ queryKey: ["profile"] });
}

export async function refreshChannelsFast(
  qc: QueryClient,
): Promise<TenantChannelsPublicStatus | null> {
  const channels = await fetchMyChannels();
  if (channels) {
    syncChannelCachesFromStatus(qc, channels);
  }
  invalidateChannelRelatedQueries(qc);
  return channels;
}
