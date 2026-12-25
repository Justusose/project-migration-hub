import type { TenantChannelsPublicStatus } from "@/lib/storefront-types";

export interface ExpiringChannelWarning {
  channel: "Facebook" | "Instagram" | "TikTok" | "WhatsApp";
  expiresAt: string;
  daysRemaining: number;
  expired: boolean;
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * Returns connected social/messaging channels whose access token is expired
 * or expiring within `thresholdDays` (default: 7 days).
 */
export function getExpiringConnectedChannels(
  channels: TenantChannelsPublicStatus | null | undefined,
  nowMs = Date.now(),
  thresholdDays = 7,
): ExpiringChannelWarning[] {
  if (!channels) return [];
  const warnings: ExpiringChannelWarning[] = [];
  const candidates: Array<{
    channel: ExpiringChannelWarning["channel"];
    connected: boolean;
    expiresAt?: string | undefined;
  }> = [
    {
      channel: "Instagram",
      connected: Boolean(channels.instagram?.connected),
      expiresAt: channels.instagram?.tokenExpiresAt,
    },
    {
      channel: "TikTok",
      connected: Boolean(channels.tiktokBusiness?.connected || channels.tiktok?.connected),
      expiresAt: channels.tiktokBusiness?.tokenExpiresAt ?? channels.tiktok?.tokenExpiresAt,
    },
  ];

  for (const item of candidates) {
    if (!item.connected || !item.expiresAt) continue;
    const expMs = Date.parse(item.expiresAt);
    if (!Number.isFinite(expMs)) continue;
    const diffMs = expMs - nowMs;
    const daysRemaining = Math.max(0, Math.ceil(diffMs / MS_PER_DAY));
    if (diffMs <= thresholdDays * MS_PER_DAY) {
      warnings.push({
        channel: item.channel,
        expiresAt: item.expiresAt,
        daysRemaining,
        expired: diffMs <= 0,
      });
    }
  }

  return warnings.sort((a, b) => a.daysRemaining - b.daysRemaining);
}
