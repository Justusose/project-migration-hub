export type DiagnosticChannelKey = "facebook" | "instagram" | "whatsapp" | "tiktok";

export type DiagnosticLevel = "healthy" | "warning" | "error" | "disconnected";

export type DiagnosticRecommendedAction =
  | "none"
  | "connect"
  | "reconnect"
  | "repair_webhook"
  | "check_encryption_key"
  | "switch_tiktok_mode"
  | "configure_secrets";

export interface ChannelWebhookStats24h {
  okCount: number;
  failedCount: number;
  skippedCount: number;
  lastEventAt?: string | undefined;
  lastEventType?: string | undefined;
  lastEventStatus?: "ok" | "failed" | "skipped" | undefined;
  lastEventSummary?: string | undefined;
  lastError?: string | undefined;
}

export interface UnifiedChannelDiagnosticRow {
  channel: DiagnosticChannelKey;
  label: string;
  connected: boolean;
  overallStatus: DiagnosticLevel;
  configuration: {
    status: DiagnosticLevel;
    secretsReady: boolean;
    verifyTokenReady: boolean;
    publicHttpsReady: boolean;
    detail: string;
  };
  token: {
    status: DiagnosticLevel;
    hasToken: boolean;
    decryptFailed: boolean;
    validity: string;
    expiresAt?: string | undefined;
    declinedScopesCount: number;
    authMode?: "account_holder" | "advertiser" | undefined;
    detail: string;
  };
  liveApi: {
    status: DiagnosticLevel;
    detail: string;
    checkedAt?: string | undefined;
  };
  webhooks: {
    status: DiagnosticLevel;
    detail: string;
    stats24h: ChannelWebhookStats24h;
  };
  outbound: {
    status: DiagnosticLevel;
    detail: string;
  };
  recommendedAction: DiagnosticRecommendedAction;
  actionLabel?: string | undefined;
}

export interface UnifiedFourChannelDiagnosticsReport {
  checkedAt: string;
  encryptionKeySource: "dedicated" | "fallback" | "ephemeral";
  encryptionWarning?: string | undefined;
  publicHttpsAppUrlReady: boolean;
  storageReady: boolean;
  channels: UnifiedChannelDiagnosticRow[];
}
