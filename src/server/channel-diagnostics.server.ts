import type {
  ChannelWebhookStats24h,
  DiagnosticChannelKey,
  DiagnosticLevel,
  DiagnosticRecommendedAction,
  UnifiedChannelDiagnosticRow,
  UnifiedFourChannelDiagnosticsReport,
} from "../lib/channel-diagnostics";
import { listWebhookEvents, type WebhookEventRecord } from "./enterprise-store.server";
import { getPgAdminConfig, getSecretEncryptionKeyStatus } from "./postgres-db.server";
import {
  getTenantBusinessTikTok,
  getTenantChannels,
  type TenantSocialChannels,
} from "./storefront-store.server";
import {
  isBusinessTikTokConfigured,
  isTikTokMessagingEnabled,
  resolveTikTokRedirectUri,
} from "./tiktok.server";

function classifyWebhookChannel(ev: WebhookEventRecord): DiagnosticChannelKey | null {
  const type = (ev.eventType || "").toLowerCase();
  const summary = (ev.payloadSummary || "").toLowerCase();
  if (ev.provider === "whatsapp") return "whatsapp";
  if (ev.provider === "tiktok") return "tiktok";
  if (ev.provider === "meta") {
    if (type.includes("instagram") || summary.includes("instagram")) return "instagram";
    if (type.includes("facebook") || summary.includes("facebook") || summary.includes("messenger")) {
      return "facebook";
    }
    return "facebook";
  }
  return null;
}

function summarize24hWebhooks(
  events: readonly WebhookEventRecord[],
  channel: DiagnosticChannelKey,
  nowMs: number,
): ChannelWebhookStats24h {
  const cutoffMs = nowMs - 24 * 60 * 60 * 1000;
  let okCount = 0;
  let failedCount = 0;
  let skippedCount = 0;
  let lastEvent: WebhookEventRecord | undefined;

  for (const ev of events) {
    if (
      ev.eventType === "subscription.failed" ||
      ev.eventType === "subscription.verified" ||
      ev.eventType === "subscription.degraded"
    ) {
      continue;
    }
    if (classifyWebhookChannel(ev) !== channel) continue;
    const evMs = Date.parse(ev.createdAt);
    if (!lastEvent || evMs > Date.parse(lastEvent.createdAt)) {
      lastEvent = ev;
    }
    if (Number.isFinite(evMs) && evMs >= cutoffMs) {
      if (ev.status === "ok") okCount += 1;
      else if (ev.status === "failed") failedCount += 1;
      else skippedCount += 1;
    }
  }

  return {
    okCount,
    failedCount,
    skippedCount,
    ...(lastEvent
      ? {
          lastEventAt: lastEvent.createdAt,
          lastEventType: lastEvent.eventType,
          lastEventStatus: lastEvent.status,
          lastEventSummary: lastEvent.payloadSummary,
          ...(lastEvent.errorMessage ? { lastError: lastEvent.errorMessage } : {}),
        }
      : {}),
  };
}

function worstLevel(levels: DiagnosticLevel[]): DiagnosticLevel {
  if (levels.includes("error")) return "error";
  if (levels.includes("warning")) return "warning";
  if (levels.every((l) => l === "disconnected")) return "disconnected";
  return "healthy";
}

function mapHealthStatusToLevel(status?: string): DiagnosticLevel {
  if (status === "healthy") return "healthy";
  if (status === "warning") return "warning";
  if (status === "error") return "error";
  return "warning";
}

function isPublicHttpsAppUrlConfigured(): boolean {
  const raw = process.env["APP_URL"]?.trim() || "";
  if (!raw) return false;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "https:" && parsed.hostname !== "localhost";
  } catch {
    return false;
  }
}

function buildWebhookDetail(
  connected: boolean,
  verifyTokenReady: boolean,
  stats: ChannelWebhookStats24h,
  liveHealthDetail?: string,
): { status: DiagnosticLevel; detail: string } {
  const needsRepair = Boolean(liveHealthDetail?.toLowerCase().includes("webhook repair needed"));
  if (!connected) {
    return { status: "disconnected", detail: "Not connected" };
  }
  if (!verifyTokenReady) {
    return { status: "warning", detail: "Verify token not configured on server" };
  }
  const failureHint = stats.lastError || stats.lastEventSummary || stats.lastEventType;
  if (needsRepair) {
    if (stats.failedCount > 0 && stats.okCount === 0 && failureHint) {
      return {
        status: "error",
        detail: `${stats.failedCount} failed in 24h · ${failureHint}`,
      };
    }
    return { status: "warning", detail: "Subscription needs repair" };
  }
  if (stats.failedCount > 0 && stats.okCount === 0) {
    return {
      status: "error",
      detail: `${stats.failedCount} failed in 24h${failureHint ? ` · ${failureHint}` : ""}`,
    };
  }
  if (stats.okCount > 0) {
    const parts = [`${stats.okCount} delivered (24h)`];
    if (stats.failedCount > 0) parts.push(`${stats.failedCount} failed`);
    if (stats.skippedCount > 0) parts.push(`${stats.skippedCount} skipped`);
    return { status: stats.failedCount > 0 ? "warning" : "healthy", detail: parts.join(" · ") };
  }
  if (stats.skippedCount > 0) {
    return {
      status: "warning",
      detail: `${stats.skippedCount} skipped (24h) · check account ID match`,
    };
  }
  return { status: "healthy", detail: "No inbound events in last 24h" };
}

function resolveAction(params: {
  connected: boolean;
  secretsReady: boolean;
  decryptFailed: boolean;
  tokenStatus: DiagnosticLevel;
  liveStatus?: DiagnosticLevel | undefined;
  liveHealthDetail?: string | undefined;
  isTikTokAdvertiser?: boolean | undefined;
  declinedCount: number;
}): { action: DiagnosticRecommendedAction; label?: string } {
  if (!params.secretsReady && !params.connected) {
    return { action: "configure_secrets", label: "Check server keys" };
  }
  if (!params.connected) {
    return { action: "connect", label: "Connect" };
  }
  if (params.decryptFailed) {
    return { action: "check_encryption_key", label: "Reconnect" };
  }
  if (params.isTikTokAdvertiser) {
    return { action: "switch_tiktok_mode", label: "Switch mode" };
  }
  if (params.liveHealthDetail?.toLowerCase().includes("webhook repair needed")) {
    return { action: "repair_webhook", label: "Repair webhook" };
  }
  if (params.tokenStatus === "error" || params.liveStatus === "error" || params.declinedCount > 0) {
    return { action: "reconnect", label: "Reconnect" };
  }
  if (!params.secretsReady) {
    return { action: "configure_secrets", label: "Check server keys" };
  }
  return { action: "none" };
}

function buildMetaRow(params: {
  channel: "facebook" | "instagram" | "whatsapp";
  label: string;
  cur: TenantSocialChannels | null;
  events: readonly WebhookEventRecord[];
  nowMs: number;
  publicHttpsReady: boolean;
}): UnifiedChannelDiagnosticRow {
  const { channel, label, cur, events, nowMs, publicHttpsReady } = params;
  const metaAppReady = Boolean(
    process.env["META_APP_ID"]?.trim() && process.env["META_APP_SECRET"]?.trim(),
  );
  const igDirectAppReady = Boolean(
    process.env["INSTAGRAM_APP_ID"]?.trim() && process.env["INSTAGRAM_APP_SECRET"]?.trim(),
  );
  const waAppReady = Boolean(
    (process.env["WHATSAPP_APP_ID"]?.trim() && process.env["WHATSAPP_APP_SECRET"]?.trim()) ||
      metaAppReady,
  );
  const verifyTokenReady =
    channel === "instagram"
      ? Boolean(
          process.env["INSTAGRAM_VERIFY_TOKEN"]?.trim() || process.env["META_VERIFY_TOKEN"]?.trim(),
        )
      : channel === "whatsapp"
        ? Boolean(
            process.env["WHATSAPP_VERIFY_TOKEN"]?.trim() ||
              process.env["META_VERIFY_TOKEN"]?.trim(),
          )
        : Boolean(process.env["META_VERIFY_TOKEN"]?.trim());

  const slot =
    channel === "facebook"
      ? cur?.facebook
      : channel === "instagram"
        ? cur?.instagram
        : cur?.whatsapp;

  const isDirectIg = channel === "instagram" && cur?.instagram?.authProvider === "instagram_login";
  const secretsReady =
    channel === "instagram"
      ? isDirectIg
        ? igDirectAppReady
        : metaAppReady || igDirectAppReady
      : channel === "whatsapp"
        ? waAppReady
        : metaAppReady;

  const connected = Boolean(slot?.connected);
  const hasToken = Boolean(slot?.accessToken?.trim());
  const decryptFailed = Boolean(slot?.tokenDecryptFailed);
  const snap = slot?.capabilitiesSnapshot;
  const declinedCount = snap?.declinedScopes?.length ?? 0;
  const isEasyWa =
    channel === "whatsapp" &&
    connected &&
    !hasToken &&
    !decryptFailed &&
    cur?.whatsapp?.connectionMode !== "oauth";

  const stats24h = summarize24hWebhooks(events, channel, nowMs);

  const configStatus: DiagnosticLevel = !secretsReady
    ? "warning"
    : !verifyTokenReady || (!publicHttpsReady && channel !== "whatsapp")
      ? "warning"
      : "healthy";
  const configDetail = !secretsReady
    ? "App ID / Secret missing"
    : !verifyTokenReady
      ? "Verify token missing"
      : !publicHttpsReady && channel !== "whatsapp"
        ? "APP_URL HTTPS needed for media"
        : "Server keys ready";

  let tokenLevel: DiagnosticLevel = "disconnected";
  let tokenValidity = "disconnected";
  let tokenDetail = "Not connected";
  if (connected) {
    if (decryptFailed) {
      tokenLevel = "error";
      tokenValidity = "decrypt_failed";
      tokenDetail = "Stored token unreadable (encryption key mismatch)";
    } else if (isEasyWa) {
      tokenLevel = "warning";
      tokenValidity = "link_mode";
      tokenDetail = "Easy Link mode (no Cloud API token)";
    } else if (!hasToken) {
      tokenLevel = "warning";
      tokenValidity = "missing";
      tokenDetail = "No access token stored";
    } else if (snap?.tokenStatus === "revoked" || snap?.tokenStatus === "expired") {
      tokenLevel = "error";
      tokenValidity = snap.tokenStatus;
      tokenDetail = `Token ${snap.tokenStatus}`;
    } else if (snap?.tokenStatus === "invalid") {
      tokenLevel = "error";
      tokenValidity = "invalid";
      tokenDetail = "Token invalid";
    } else if (declinedCount > 0) {
      tokenLevel = "warning";
      tokenValidity = snap?.tokenStatus ?? "partial";
      tokenDetail = `${declinedCount} permission(s) declined`;
    } else if (snap?.tokenStatus === "unverified") {
      tokenLevel = "warning";
      tokenValidity = "unverified";
      tokenDetail = "Active via direct API (introspection unverified)";
    } else {
      tokenLevel = "healthy";
      tokenValidity = "valid";
      tokenDetail = "Token valid";
    }
  }

  const liveLevel: DiagnosticLevel = !connected
    ? "disconnected"
    : slot?.lastHealthCheck
      ? mapHealthStatusToLevel(slot.lastHealthCheck.status)
      : "warning";
  const liveDetail = !connected
    ? "Not connected"
    : slot?.lastHealthCheck?.detail || "Run full check to verify live API";

  const webhook = buildWebhookDetail(connected, verifyTokenReady, stats24h, slot?.lastHealthCheck?.detail);

  let outboundLevel: DiagnosticLevel = "disconnected";
  let outboundDetail = "Not connected";
  if (connected) {
    if (decryptFailed) {
      outboundLevel = "error";
      outboundDetail = "Blocked (token unreadable)";
    } else if (isEasyWa) {
      outboundLevel = "warning";
      outboundDetail = "Manual wa.me links only";
    } else if (!hasToken) {
      outboundLevel = "warning";
      outboundDetail = "Missing token for API replies";
    } else if (tokenLevel === "error" || liveLevel === "error") {
      outboundLevel = "error";
      outboundDetail = "Blocked until reconnected";
    } else if (declinedCount > 0) {
      outboundLevel = "warning";
      outboundDetail = "Some permissions declined";
    } else {
      outboundLevel = "healthy";
      outboundDetail = "Ready for API replies";
    }
  }

  const { action, label: actionLabel } = resolveAction({
    connected,
    secretsReady,
    decryptFailed,
    tokenStatus: tokenLevel,
    liveStatus: liveLevel,
    liveHealthDetail: slot?.lastHealthCheck?.detail,
    declinedCount,
  });

  return {
    channel,
    label,
    connected,
    overallStatus: connected
      ? worstLevel([configStatus, tokenLevel, liveLevel, webhook.status, outboundLevel])
      : secretsReady
        ? "disconnected"
        : "warning",
    configuration: {
      status: configStatus,
      secretsReady,
      verifyTokenReady,
      publicHttpsReady,
      detail: configDetail,
    },
    token: {
      status: tokenLevel,
      hasToken,
      decryptFailed,
      validity: tokenValidity,
      ...(snap?.tokenExpiresAt ? { expiresAt: snap.tokenExpiresAt } : {}),
      declinedScopesCount: declinedCount,
      detail: tokenDetail,
    },
    liveApi: {
      status: liveLevel,
      detail: liveDetail,
      ...(slot?.lastHealthCheck?.checkedAt ? { checkedAt: slot.lastHealthCheck.checkedAt } : {}),
    },
    webhooks: {
      status: webhook.status,
      detail: webhook.detail,
      stats24h,
    },
    outbound: {
      status: outboundLevel,
      detail: outboundDetail,
    },
    recommendedAction: action,
    ...(actionLabel ? { actionLabel } : {}),
  };
}

function buildTikTokRow(params: {
  cur: TenantSocialChannels | null;
  events: readonly WebhookEventRecord[];
  nowMs: number;
  publicHttpsReady: boolean;
}): UnifiedChannelDiagnosticRow {
  const { cur, events, nowMs, publicHttpsReady } = params;
  const bizTt = getTenantBusinessTikTok(cur);
  const secretsReady = isBusinessTikTokConfigured();
  const redirectUri = resolveTikTokRedirectUri("");
  const connected = Boolean(bizTt?.connected);
  const hasToken = Boolean(bizTt?.accessToken?.trim());
  const decryptFailed = Boolean(bizTt?.tokenDecryptFailed);
  const isAdvertiser = connected && bizTt?.authMode === "advertiser";
  const stats24h = summarize24hWebhooks(events, "tiktok", nowMs);

  const configStatus: DiagnosticLevel = secretsReady ? "healthy" : "warning";
  const configDetail = secretsReady
    ? `Ready · callback ${redirectUri.replace(/^https?:\/\//, "")}`
    : "TikTok Business app keys missing";

  const messagingEnabled = isTikTokMessagingEnabled();
  const grantedScopes = Array.isArray(bizTt?.scopes)
    ? bizTt.scopes.map((s) => s.trim().toLowerCase()).filter(Boolean)
    : [];
  const hasRecordedScopes = grantedScopes.length > 0;
  const missingDmScopes =
    messagingEnabled && hasRecordedScopes
      ? ["message.list.read", "message.list.send"].filter((req) => !grantedScopes.includes(req))
      : [];

  let tokenLevel: DiagnosticLevel = "disconnected";
  let tokenValidity = "disconnected";
  let tokenDetail = "Not connected";
  if (connected) {
    if (decryptFailed) {
      tokenLevel = "error";
      tokenValidity = "decrypt_failed";
      tokenDetail = "Stored token unreadable (encryption key mismatch)";
    } else if (!hasToken) {
      tokenLevel = "warning";
      tokenValidity = "missing";
      tokenDetail = "No access token stored";
    } else if (isAdvertiser) {
      tokenLevel = "warning";
      tokenValidity = "advertiser_mode";
      tokenDetail = "Advertiser mode (posting & comments require Account Holder mode)";
    } else if (missingDmScopes.length > 0) {
      tokenLevel = "warning";
      tokenValidity = "missing_dm_scopes";
      tokenDetail = `Missing DM scope${missingDmScopes.length > 1 ? "s" : ""}: ${missingDmScopes.join(", ")} — enable TIKTOK_MESSAGING_ENABLED & reconnect`;
    } else {
      tokenLevel = "healthy";
      tokenValidity = "valid";
      tokenDetail = messagingEnabled
        ? "Account Holder token active"
        : "Account Holder token active (Business DMs inactive)";
    }
  }

  const liveLevel: DiagnosticLevel = !connected
    ? "disconnected"
    : bizTt?.lastHealthCheck
      ? mapHealthStatusToLevel(bizTt.lastHealthCheck.status)
      : "warning";
  const liveDetail = !connected
    ? "Not connected"
    : bizTt?.lastHealthCheck?.detail || "Run full check to verify live API";

  const webhook = buildWebhookDetail(connected, secretsReady, stats24h, bizTt?.lastHealthCheck?.detail);

  let outboundLevel: DiagnosticLevel = "disconnected";
  let outboundDetail = "Not connected";
  if (connected) {
    if (decryptFailed) {
      outboundLevel = "error";
      outboundDetail = "Blocked (token unreadable)";
    } else if (isAdvertiser) {
      outboundLevel = "warning";
      outboundDetail = "DMs unavailable in Advertiser mode";
    } else if (!hasToken) {
      outboundLevel = "warning";
      outboundDetail = "Missing token for TikTok Business API";
    } else if (missingDmScopes.length > 0) {
      outboundLevel = "warning";
      outboundDetail = `Reconnect required for Business DMs (${missingDmScopes.join(", ")})`;
    } else {
      outboundLevel = "healthy";
      outboundDetail = messagingEnabled
        ? "Ready for text Business DMs"
        : "Publishing & comments active (Business DMs inactive)";
    }
  }

  const { action, label: actionLabel } = resolveAction({
    connected,
    secretsReady,
    decryptFailed,
    tokenStatus: tokenLevel,
    liveStatus: liveLevel,
    liveHealthDetail: bizTt?.lastHealthCheck?.detail,
    isTikTokAdvertiser: isAdvertiser,
    declinedCount: 0,
  });

  return {
    channel: "tiktok",
    label: "TikTok Business",
    connected,
    overallStatus: connected
      ? worstLevel([configStatus, tokenLevel, liveLevel, webhook.status, outboundLevel])
      : secretsReady
        ? "disconnected"
        : "warning",
    configuration: {
      status: configStatus,
      secretsReady,
      verifyTokenReady: secretsReady,
      publicHttpsReady,
      detail: configDetail,
    },
    token: {
      status: tokenLevel,
      hasToken,
      decryptFailed,
      validity: tokenValidity,
      ...(bizTt?.tokenExpiresAt ? { expiresAt: bizTt.tokenExpiresAt } : {}),
      declinedScopesCount: 0,
      ...(bizTt?.authMode ? { authMode: bizTt.authMode } : {}),
      detail: tokenDetail,
    },
    liveApi: {
      status: liveLevel,
      detail: liveDetail,
      ...(bizTt?.lastHealthCheck?.checkedAt ? { checkedAt: bizTt.lastHealthCheck.checkedAt } : {}),
    },
    webhooks: {
      status: webhook.status,
      detail: webhook.detail,
      stats24h,
    },
    outbound: {
      status: outboundLevel,
      detail: outboundDetail,
    },
    recommendedAction: action,
    ...(actionLabel ? { actionLabel } : {}),
  };
}

export async function buildUnifiedFourChannelDiagnostics(
  userId: string,
): Promise<UnifiedFourChannelDiagnosticsReport> {
  const nowIso = new Date().toISOString();
  const nowMs = Date.parse(nowIso);
  const encStatus = getSecretEncryptionKeyStatus();
  const publicHttpsReady = isPublicHttpsAppUrlConfigured();
  const storageReady = Boolean(getPgAdminConfig());

  const [cur, allEvents] = await Promise.all([
    getTenantChannels(userId).catch(() => null),
    listWebhookEvents(250).catch(() => [] as WebhookEventRecord[]),
  ]);

  // Strict tenant isolation: only aggregate events scoped to this workspace.
  const tenantEvents = allEvents.filter((ev) => ev.tenantUserId === userId);

  return {
    checkedAt: nowIso,
    encryptionKeySource: encStatus.source,
    ...(encStatus.warning ? { encryptionWarning: encStatus.warning } : {}),
    publicHttpsAppUrlReady: publicHttpsReady,
    storageReady,
    channels: [
      buildMetaRow({
        channel: "facebook",
        label: "Facebook Messenger",
        cur,
        events: tenantEvents,
        nowMs,
        publicHttpsReady,
      }),
      buildMetaRow({
        channel: "instagram",
        label: "Instagram",
        cur,
        events: tenantEvents,
        nowMs,
        publicHttpsReady,
      }),
      buildMetaRow({
        channel: "whatsapp",
        label: "WhatsApp Business",
        cur,
        events: tenantEvents,
        nowMs,
        publicHttpsReady,
      }),
      buildTikTokRow({
        cur,
        events: tenantEvents,
        nowMs,
        publicHttpsReady,
      }),
    ],
  };
}
