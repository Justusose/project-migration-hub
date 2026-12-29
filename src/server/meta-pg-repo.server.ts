import type { SupabaseClient } from "@supabase/supabase-js";
import type {
  BrandedContentGrantRecord,
  FacebookLinkedIdentity,
  HumanAgentReplyRecord,
  IgConversionConfig,
  IgConversionEventOutboxItem,
  IncomingPageMentionRecord,
  MessagingConsentRecord,
  MessengerUtilityTemplateRecord,
  Meta29ApprovalEntry,
  MetaAdAccountRecord,
  MetaAdAuditAction,
  MetaAdEntity,
  MetaAdSetEntity,
  MetaAssetRecord,
  MetaCampaignEntity,
  MetaDeletionRequestRecord,
  MetaDiscoverySessionPublic,
  MetaGrantRecord,
  MetaLeadFormRecord,
  MetaProviderKind,
  MetaRateLimitSnapshot,
  MetaSocialInsightRow,
  MetaSubscriptionRecord,
  MetaWebhookOperationalAlert,
  PaidLeadRecord,
  ScheduledSocialPost,
  ScopedContactProfile,
  UtilityNotificationRule,
} from "../lib/meta-capabilities";
import {
  batchUpsertRows,
  callPgRpc,
  casSaveRow,
  casUpdateRow,
  isUuid,
  requireOrCheckPgTable,
  withOptimisticRetry,
} from "./postgres-db.server";
import { enrichAdsWorkspaceFromAudits } from "../lib/meta-ads";
import type { MetaAdReportingSnapshotRecord } from "../lib/meta-ads-reporting";
import type {
  MessengerUtilityDispatchRecord,
  MessengerUtilityPolicyDecisionRecord,
} from "../lib/messenger-utility";

export interface MetaVaultTokenRowModel {
  id: string;
  userId: string;
  provider: MetaProviderKind;
  assetId: string;
  encryptedToken: string;
  tokenExpiresAt?: string | undefined;
  updatedAt: string;
}

export interface MetaDiscoverySessionRowModel extends MetaDiscoverySessionPublic {
  userId: string;
  encryptedAssetTokens: Record<string, string>;
}

async function pgMeta(table: string, userId?: string): Promise<SupabaseClient | null> {
  if (userId !== undefined && !isUuid(userId)) return null;
  return requireOrCheckPgTable(table);
}

function scopeUserDbId(userId: string | undefined | null, rawId: string | undefined | null): string {
  const cleanUser = String(userId ?? "").trim();
  const cleanId = String(rawId ?? "").trim();
  if (!cleanUser || !cleanId) return cleanId;
  const prefix = `${cleanUser}:`;
  return cleanId.startsWith(prefix) ? cleanId : `${prefix}${cleanId}`;
}

function unscopeUserDbId(userId: string | undefined | null, dbId: string | undefined | null): string {
  const cleanUser = String(userId ?? "").trim();
  const cleanId = String(dbId ?? "").trim();
  const prefix = `${cleanUser}:`;
  return cleanUser && cleanId.startsWith(prefix) ? cleanId.slice(prefix.length) : cleanId;
}

function expandScopedIdsForDelete(userId: string, rawIds: string[]): string[] {
  const out = new Set<string>();
  for (const id of rawIds) {
    const clean = String(id ?? "").trim();
    if (!clean) continue;
    out.add(clean);
    out.add(scopeUserDbId(userId, clean));
  }
  return Array.from(out);
}

// ── Row Mappers ──────────────────────────────────────────────────────────────

function mapAssetRow(r: Record<string, unknown>): MetaAssetRecord {
  const uid = String(r["user_id"]);
  return {
    id: unscopeUserDbId(uid, String(r["id"])),
    userId: uid,
    assetId: String(r["asset_id"]),
    assetType: r["asset_type"] as MetaAssetRecord["assetType"],
    provider: r["provider"] as MetaAssetRecord["provider"],
    name: String(r["name"] ?? ""),
    ...(r["handle"] ? { handle: String(r["handle"]) } : {}),
    ...(r["parent_business_id"] ? { parentBusinessId: String(r["parent_business_id"]) } : {}),
    ...(r["linked_page_id"] ? { linkedPageId: String(r["linked_page_id"]) } : {}),
    tasks: Array.isArray(r["tasks"]) ? (r["tasks"] as string[]) : [],
    grantedScopes: Array.isArray(r["granted_scopes"]) ? (r["granted_scopes"] as string[]) : [],
    declinedScopes: Array.isArray(r["declined_scopes"]) ? (r["declined_scopes"] as string[]) : [],
    selected: Boolean(r["selected"]),
    state: (r["state"] as MetaAssetRecord["state"]) || "discovered",
    ...(r["coexistence_mode"] !== undefined
      ? { coexistenceMode: Boolean(r["coexistence_mode"]) }
      : {}),
    ...(r["verified_name"] ? { verifiedName: String(r["verified_name"]) } : {}),
    ...(r["quality_rating"] ? { qualityRating: String(r["quality_rating"]) } : {}),
    ...(r["currency"] ? { currency: String(r["currency"]) } : {}),
    ...(r["timezone_name"] ? { timezoneName: String(r["timezone_name"]) } : {}),
    apiVersion: String(r["api_version"] ?? "v21.0"),
    ...(r["last_error_code"]
      ? { lastErrorCode: r["last_error_code"] as MetaAssetRecord["lastErrorCode"] }
      : {}),
    ...(r["last_error_message"] ? { lastErrorMessage: String(r["last_error_message"]) } : {}),
    ...(r["token_expires_at"] ? { tokenExpiresAt: String(r["token_expires_at"]) } : {}),
    lastCheckedAt: String(r["last_checked_at"] ?? r["updated_at"] ?? new Date().toISOString()),
    updatedAt: String(r["updated_at"] ?? new Date().toISOString()),
  };
}

export function toAssetDbRow(a: MetaAssetRecord): Record<string, unknown> {
  return {
    id: scopeUserDbId(a.userId, a.id),
    user_id: a.userId,
    asset_id: a.assetId,
    asset_type: a.assetType,
    provider: a.provider,
    name: a.name || "",
    handle: a.handle ?? "",
    parent_business_id: a.parentBusinessId ?? null,
    linked_page_id: a.linkedPageId ?? null,
    tasks: a.tasks ?? [],
    granted_scopes: a.grantedScopes ?? [],
    declined_scopes: a.declinedScopes ?? [],
    selected: Boolean(a.selected),
    state: a.state || "discovered",
    coexistence_mode: Boolean(a.coexistenceMode),
    verified_name: a.verifiedName ?? null,
    quality_rating: a.qualityRating ?? null,
    currency: a.currency ?? null,
    timezone_name: a.timezoneName ?? null,
    api_version: a.apiVersion || "v21.0",
    last_error_code: a.lastErrorCode ?? null,
    last_error_message: a.lastErrorMessage ?? null,
    token_expires_at: a.tokenExpiresAt ?? null,
    last_checked_at: a.lastCheckedAt || a.updatedAt || new Date().toISOString(),
    updated_at: a.updatedAt || new Date().toISOString(),
  };
}

export function toAdAccountDbRow(a: MetaAdAccountRecord): Record<string, unknown> {
  return {
    id: scopeUserDbId(a.userId, a.id),
    user_id: a.userId,
    ad_account_id: a.adAccountId,
    name: a.name,
    business_id: a.businessId ?? null,
    business_name: a.businessName ?? null,
    currency: a.currency || "NGN",
    timezone_name: a.timezoneName || "Africa/Lagos",
    account_status: a.accountStatus ?? 1,
    disable_reason: a.disableReason ?? null,
    spend_cap_minor: a.spendCapNairaOrMinor ?? null,
    amount_spent_minor: a.amountSpentMinor ?? null,
    balance_minor: a.balanceMinor ?? null,
    min_daily_budget_minor: a.minDailyBudgetMinor ?? null,
    is_prepay_account: a.isPrepayAccount ?? null,
    funding_source_display: a.fundingSourceDisplay ?? null,
    funding_source_type: a.fundingSourceType ?? null,
    has_payment_method: a.hasPaymentMethod ?? null,
    last_synced_at: a.lastSyncedAt ?? null,
    access_tier: a.accessTier || "development",
    selected: Boolean(a.selected),
    updated_at: a.updatedAt || new Date().toISOString(),
  };
}

function mapAdAccountRow(r: Record<string, unknown>): MetaAdAccountRecord {
  const uid = String(r["user_id"]);
  return {
    id: unscopeUserDbId(uid, String(r["id"])),
    userId: uid,
    adAccountId: String(r["ad_account_id"]),
    name: String(r["name"] ?? ""),
    ...(r["business_id"] ? { businessId: String(r["business_id"]) } : {}),
    ...(r["business_name"] ? { businessName: String(r["business_name"]) } : {}),
    currency: String(r["currency"] ?? "NGN"),
    timezoneName: String(r["timezone_name"] ?? "Africa/Lagos"),
    accountStatus: Number(r["account_status"] ?? 1),
    ...(r["disable_reason"] !== null && r["disable_reason"] !== undefined
      ? { disableReason: Number(r["disable_reason"]) }
      : {}),
    ...(r["spend_cap_minor"] !== null && r["spend_cap_minor"] !== undefined
      ? { spendCapNairaOrMinor: Number(r["spend_cap_minor"]) }
      : {}),
    ...(r["amount_spent_minor"] !== null && r["amount_spent_minor"] !== undefined
      ? { amountSpentMinor: Number(r["amount_spent_minor"]) }
      : {}),
    ...(r["balance_minor"] !== null && r["balance_minor"] !== undefined
      ? { balanceMinor: Number(r["balance_minor"]) }
      : {}),
    ...(r["min_daily_budget_minor"] !== null && r["min_daily_budget_minor"] !== undefined
      ? { minDailyBudgetMinor: Number(r["min_daily_budget_minor"]) }
      : {}),
    ...(typeof r["is_prepay_account"] === "boolean"
      ? { isPrepayAccount: r["is_prepay_account"] }
      : {}),
    ...(r["funding_source_display"]
      ? { fundingSourceDisplay: String(r["funding_source_display"]) }
      : {}),
    ...(r["funding_source_type"] !== null && r["funding_source_type"] !== undefined
      ? { fundingSourceType: Number(r["funding_source_type"]) }
      : {}),
    ...(typeof r["has_payment_method"] === "boolean"
      ? { hasPaymentMethod: r["has_payment_method"] }
      : {}),
    ...(r["last_synced_at"] ? { lastSyncedAt: String(r["last_synced_at"]) } : {}),
    accessTier: r["access_tier"] === "standard" ? "standard" : "development",
    selected: Boolean(r["selected"]),
    updatedAt: String(r["updated_at"] ?? new Date().toISOString()),
  };
}

// ── Token Vault (Server-Only RLS) ────────────────────────────────────────────

export async function pgUpsertMetaVaultToken(row: MetaVaultTokenRowModel): Promise<boolean> {
  const client = await pgMeta("meta_token_vault", row.userId);
  if (!client) return false;
  const { error } = await client.from("meta_token_vault").upsert(
    {
      id: scopeUserDbId(row.userId, row.id),
      user_id: row.userId,
      provider: row.provider,
      asset_id: row.assetId,
      encrypted_token: row.encryptedToken,
      token_expires_at: row.tokenExpiresAt ?? null,
      updated_at: row.updatedAt,
    },
    { onConflict: "user_id,provider,asset_id" },
  );
  if (error) throw new Error(`Failed to persist Meta vault token: ${error.message}`);
  return true;
}

export async function pgGetMetaVaultToken(params: {
  userId: string;
  provider?: MetaProviderKind | undefined;
  assetId: string;
}): Promise<{ handled: boolean; encryptedToken: string | null }> {
  const client = await pgMeta("meta_token_vault", params.userId);
  if (!client) return { handled: false, encryptedToken: null };
  let q = client
    .from("meta_token_vault")
    .select("encrypted_token")
    .eq("user_id", params.userId)
    .eq("asset_id", params.assetId);
  if (params.provider) q = q.eq("provider", params.provider);
  const { data, error } = await q.limit(1).maybeSingle();
  if (error) throw new Error(error.message);
  return {
    handled: true,
    encryptedToken: data?.encrypted_token ? String(data.encrypted_token) : null,
  };
}

export async function pgDeleteMetaVaultTokens(
  userId: string,
  assetIds?: string[],
): Promise<boolean> {
  const client = await pgMeta("meta_token_vault", userId);
  if (!client) return false;
  let q = client.from("meta_token_vault").delete().eq("user_id", userId);
  if (assetIds && assetIds.length > 0) q = q.in("asset_id", assetIds);
  const { error } = await q;
  if (error) throw new Error(error.message);
  return true;
}

// ── Assets & Grants ──────────────────────────────────────────────────────────

export async function pgListMetaAssets(
  userId: string,
): Promise<{ handled: boolean; items: MetaAssetRecord[] }> {
  const client = await pgMeta("meta_asset_registry", userId);
  if (!client) return { handled: false, items: [] };
  const { data, error } = await client
    .from("meta_asset_registry")
    .select("*")
    .eq("user_id", userId)
    .order("updated_at", { ascending: false });
  if (error) throw new Error(error.message);
  return {
    handled: true,
    items: (data ?? []).map((r) => mapAssetRow(r as Record<string, unknown>)),
  };
}

export async function pgUpsertMetaAssets(
  userId: string,
  assets: MetaAssetRecord[],
): Promise<boolean> {
  const client = await pgMeta("meta_asset_registry", userId);
  if (!client) return false;
  const res = await batchUpsertRows({
    client,
    table: "meta_asset_registry",
    rows: assets.map(toAssetDbRow),
    onConflict: "user_id,asset_type,asset_id",
  });
  if (res.errors.length > 0) throw new Error(res.errors[0]);
  return true;
}

export async function pgListMetaGrants(
  userId: string,
): Promise<{ handled: boolean; items: MetaGrantRecord[] }> {
  const client = await pgMeta("meta_grants", userId);
  if (!client) return { handled: false, items: [] };
  const { data, error } = await client.from("meta_grants").select("*").eq("user_id", userId);
  if (error) throw new Error(error.message);
  return {
    handled: true,
    items: (data ?? []).map((r) => {
      const uid = String(r.user_id);
      return {
        id: unscopeUserDbId(uid, String(r.id)),
        userId: uid,
        provider: r.provider as MetaGrantRecord["provider"],
        assetId: String(r.asset_id),
        grantedScopes: Array.isArray(r.granted_scopes) ? (r.granted_scopes as string[]) : [],
        declinedScopes: Array.isArray(r.declined_scopes) ? (r.declined_scopes as string[]) : [],
        missingTasks: Array.isArray(r.missing_tasks) ? (r.missing_tasks as string[]) : [],
        featureApprovals:
          r.feature_approvals && typeof r.feature_approvals === "object"
            ? {
                humanAgent: false,
                pageMentions: false,
                businessAssetUserProfileAccess: false,
                marketingApiTier: "unknown" as const,
                ...(r.feature_approvals as Partial<MetaGrantRecord["featureApprovals"]>),
              }
            : {
                humanAgent: false,
                pageMentions: false,
                businessAssetUserProfileAccess: false,
                marketingApiTier: "unknown" as const,
              },
        updatedAt: String(r.updated_at ?? new Date().toISOString()),
      };
    }),
  };
}

export async function pgUpsertMetaGrants(
  userId: string,
  grants: MetaGrantRecord[],
): Promise<boolean> {
  const client = await pgMeta("meta_grants", userId);
  if (!client) return false;
  const rows = grants.map((g) => ({
    id: scopeUserDbId(g.userId, g.id),
    user_id: g.userId,
    provider: g.provider,
    asset_id: g.assetId,
    granted_scopes: g.grantedScopes ?? [],
    declined_scopes: g.declinedScopes ?? [],
    missing_tasks: g.missingTasks ?? [],
    feature_approvals: g.featureApprovals ?? {},
    updated_at: g.updatedAt || new Date().toISOString(),
  }));
  const res = await batchUpsertRows({
    client,
    table: "meta_grants",
    rows,
    onConflict: "user_id,provider,asset_id",
  });
  if (res.errors.length > 0) throw new Error(res.errors[0]);
  return true;
}

// ── Discovery Sessions (Server-Only RLS, encrypted temp tokens) ──────────────

export async function pgUpsertDiscoverySession(
  session: MetaDiscoverySessionRowModel,
): Promise<boolean> {
  const client = await pgMeta("meta_discovery_sessions", session.userId);
  if (!client) return false;
  const { encryptedAssetTokens, ...publicPayload } = session;
  const { error } = await client.from("meta_discovery_sessions").upsert(
    {
      id: session.id,
      user_id: session.userId,
      channel: session.useCase || "meta",
      status: session.status,
      meta_user_id: session.metaUserId ?? null,
      businesses: session.businesses ?? [],
      assets: session.assets ?? [],
      encrypted_asset_tokens: encryptedAssetTokens ?? {},
      payload: publicPayload,
      expires_at: session.expiresAt,
      created_at: session.createdAt,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "id" },
  );
  if (error) throw new Error(error.message);
  return true;
}

export async function pgGetDiscoverySession(
  userId: string,
  sessionId: string,
): Promise<{ handled: boolean; value: MetaDiscoverySessionRowModel | null }> {
  const client = await pgMeta("meta_discovery_sessions", userId);
  if (!client) return { handled: false, value: null };
  const { data, error } = await client
    .from("meta_discovery_sessions")
    .select("*")
    .eq("user_id", userId)
    .eq("id", sessionId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) return { handled: true, value: null };
  const pub = (data.payload ?? {}) as MetaDiscoverySessionPublic;
  return {
    handled: true,
    value: {
      ...pub,
      id: String(data.id),
      userId: String(data.user_id),
      useCase: pub.useCase || String(data.channel ?? "meta"),
      status: data.status as MetaDiscoverySessionPublic["status"],
      expiresAt: String(data.expires_at),
      encryptedAssetTokens:
        data.encrypted_asset_tokens && typeof data.encrypted_asset_tokens === "object"
          ? (data.encrypted_asset_tokens as Record<string, string>)
          : {},
    },
  };
}

// ── Subscriptions & Webhook Alerts ───────────────────────────────────────────

export async function pgListMetaSubscriptions(
  userId: string,
): Promise<{ handled: boolean; items: MetaSubscriptionRecord[] }> {
  const client = await pgMeta("meta_subscription_state", userId);
  if (!client) return { handled: false, items: [] };
  const { data, error } = await client
    .from("meta_subscription_state")
    .select("*")
    .eq("user_id", userId);
  if (error) throw new Error(error.message);
  return {
    handled: true,
    items: (data ?? []).map((r) => {
      const uid = String(r.user_id);
      return {
        ...((r.payload as Partial<MetaSubscriptionRecord>) ?? {}),
        id: unscopeUserDbId(uid, String(r.id)),
        userId: uid,
        assetId: String(r.asset_id),
        assetType: r.asset_type as MetaSubscriptionRecord["assetType"],
        subscribedFields: Array.isArray(r.subscribed_fields) ? (r.subscribed_fields as string[]) : [],
        healthy: Boolean(r.healthy),
        ...(r.last_webhook_at ? { lastWebhookAt: String(r.last_webhook_at) } : {}),
        ...(r.last_error ? { lastError: String(r.last_error) } : {}),
        updatedAt: String(r.updated_at ?? new Date().toISOString()),
      };
    }) as MetaSubscriptionRecord[],
  };
}

export async function pgUpsertMetaSubscriptions(
  userId: string,
  subs: MetaSubscriptionRecord[],
): Promise<boolean> {
  const client = await pgMeta("meta_subscription_state", userId);
  if (!client) return false;
  const rows = subs.map((s) => ({
    id: scopeUserDbId(s.userId, s.id),
    user_id: s.userId,
    asset_id: s.assetId,
    asset_type: s.assetType,
    subscribed_fields: s.subscribedFields ?? [],
    healthy: Boolean(s.healthy),
    last_webhook_at: s.lastWebhookAt ?? null,
    last_error: s.lastError ?? null,
    payload: s,
    updated_at: s.updatedAt || new Date().toISOString(),
  }));
  const res = await batchUpsertRows({
    client,
    table: "meta_subscription_state",
    rows,
    onConflict: "user_id,asset_type,asset_id",
  });
  if (res.errors.length > 0) throw new Error(res.errors[0]);
  return true;
}

export async function pgFindOtherTenantsOnAsset(params: {
  assetId: string;
  assetType: string;
  excludeUserId: string;
}): Promise<{ handled: boolean; userIds: string[] }> {
  const client = await pgMeta("meta_asset_registry");
  if (!client) return { handled: false, userIds: [] };
  let q = client
    .from("meta_asset_registry")
    .select("user_id")
    .eq("asset_id", params.assetId)
    .eq("asset_type", params.assetType)
    .eq("selected", true);
  if (isUuid(params.excludeUserId)) q = q.neq("user_id", params.excludeUserId);
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return {
    handled: true,
    userIds: [...new Set((data ?? []).map((r) => String(r.user_id)))],
  };
}

export async function pgInsertWebhookAlert(
  userId: string,
  alert: MetaWebhookOperationalAlert,
): Promise<boolean> {
  const client = await pgMeta("meta_webhook_alerts", userId);
  if (!client) return false;
  const ar = alert as unknown as Record<string, unknown>;
  const { error } = await client.from("meta_webhook_alerts").upsert(
    {
      id: alert.id,
      user_id: userId,
      asset_id: String(ar["assetId"] ?? ""),
      asset_type: String(ar["assetType"] ?? ""),
      severity: String(ar["severity"] ?? "warning"),
      code: String(ar["code"] ?? ""),
      message: String(ar["message"] ?? ""),
      payload: alert,
      created_at: String(ar["createdAt"] ?? new Date().toISOString()),
      updated_at: new Date().toISOString(),
    },
    { onConflict: "id" },
  );
  if (error) throw new Error(error.message);
  return true;
}

export async function pgListWebhookAlerts(
  userId: string,
): Promise<{ handled: boolean; items: MetaWebhookOperationalAlert[] }> {
  const client = await pgMeta("meta_webhook_alerts", userId);
  if (!client) return { handled: false, items: [] };
  const { data, error } = await client
    .from("meta_webhook_alerts")
    .select("payload")
    .eq("user_id", userId)
    .order("created_at", { ascending: false })
    .limit(50);
  if (error) throw new Error(error.message);
  return {
    handled: true,
    items: (data ?? []).map((r) => r.payload as MetaWebhookOperationalAlert),
  };
}

// ── Rate Limit Snapshot (CAS) ────────────────────────────────────────────────

export async function pgSaveRateLimitSnapshot(snap: MetaRateLimitSnapshot): Promise<boolean> {
  const client = await pgMeta("meta_rate_limit_snapshots");
  if (!client) return false;
  await withOptimisticRetry(async () => {
    const { data } = await client
      .from("meta_rate_limit_snapshots")
      .select("version")
      .eq("id", "global")
      .maybeSingle();
    await casSaveRow({
      client,
      table: "meta_rate_limit_snapshots",
      match: { id: "global" },
      expectedVersion: data ? Number(data.version ?? 1) : null,
      row: {
        id: "global",
        call_count_pct: snap.callCountPct,
        total_cpu_time_pct: snap.totalCpuTimePct,
        total_time_pct: snap.totalTimePct,
        ad_account_util_pct: snap.adAccountUtilPct,
        updated_at: snap.updatedAt,
      },
      recordKey: "meta_rate_limit_snapshots:global",
    });
  });
  return true;
}

export async function pgGetRateLimitSnapshot(): Promise<{
  handled: boolean;
  value: MetaRateLimitSnapshot | null;
}> {
  const client = await pgMeta("meta_rate_limit_snapshots");
  if (!client) return { handled: false, value: null };
  const { data, error } = await client
    .from("meta_rate_limit_snapshots")
    .select("*")
    .eq("id", "global")
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) return { handled: true, value: null };
  return {
    handled: true,
    value: {
      callCountPct: Number(data.call_count_pct ?? 0),
      totalCpuTimePct: Number(data.total_cpu_time_pct ?? 0),
      totalTimePct: Number(data.total_time_pct ?? 0),
      adAccountUtilPct: Number(data.ad_account_util_pct ?? 0),
      updatedAt: String(data.updated_at ?? new Date(0).toISOString()),
    },
  };
}

// ── Ad Accounts, Campaigns, Ad Sets, Ads & Atomic Hierarchy RPC ──────────────

export async function pgSyncAdAccounts(
  userId: string,
  accounts: MetaAdAccountRecord[],
): Promise<boolean> {
  const client = await pgMeta("meta_ad_accounts", userId);
  if (!client) return false;
  const res = await batchUpsertRows({
    client,
    table: "meta_ad_accounts",
    rows: accounts.map(toAdAccountDbRow),
    onConflict: "user_id,ad_account_id",
  });
  if (res.errors.length > 0) throw new Error(res.errors[0]);
  return true;
}

export async function pgDeleteAdAccount(userId: string, adAccountId: string): Promise<boolean> {
  const client = await pgMeta("meta_ad_accounts", userId);
  if (!client) return false;
  const { error } = await client
    .from("meta_ad_accounts")
    .delete()
    .eq("user_id", userId)
    .eq("ad_account_id", adAccountId);
  if (error) throw new Error(error.message);
  return true;
}

export async function pgGetAdsWorkspace(userId: string): Promise<{
  handled: boolean;
  adAccounts: MetaAdAccountRecord[];
  campaigns: MetaCampaignEntity[];
  adSets: MetaAdSetEntity[];
  ads: MetaAdEntity[];
  auditActions: MetaAdAuditAction[];
}> {
  const client = await pgMeta("meta_ad_accounts", userId);
  if (!client) {
    return { handled: false, adAccounts: [], campaigns: [], adSets: [], ads: [], auditActions: [] };
  }
  const [accRes, campRes, setRes, adRes, actRes] = await Promise.all([
    client.from("meta_ad_accounts").select("*").eq("user_id", userId),
    client
      .from("meta_ad_campaigns")
      .select("*")
      .eq("user_id", userId)
      .order("created_at", { ascending: false }),
    client
      .from("meta_ad_sets")
      .select("*")
      .eq("user_id", userId)
      .order("created_at", { ascending: false }),
    client
      .from("meta_ads")
      .select("*")
      .eq("user_id", userId)
      .order("created_at", { ascending: false }),
    client
      .from("meta_ad_actions")
      .select("*")
      .eq("user_id", userId)
      .order("created_at", { ascending: false })
      .limit(200),
  ]);
  if (accRes.error) throw new Error(accRes.error.message);

  const rawCampaigns: MetaCampaignEntity[] = (campRes.data ?? []).map((r) => ({
    id: String(r.id),
    userId: String(r.user_id),
    adAccountId: String(r.ad_account_id),
    pageId: String(r.page_id),
    ...(r.meta_campaign_id ? { metaCampaignId: String(r.meta_campaign_id) } : {}),
    name: String(r.name),
    objective: r.objective as MetaCampaignEntity["objective"],
    specialAdCategories: Array.isArray(r.special_ad_categories)
      ? (r.special_ad_categories as string[])
      : [],
    dailyBudgetMinor: Number(r.daily_budget_minor ?? 0),
    currency: String(r.currency ?? "NGN"),
    status: r.status as MetaCampaignEntity["status"],
    spendMinor: Number(r.spend_minor ?? 0),
    impressions: Number(r.impressions ?? 0),
    clicks: Number(r.clicks ?? 0),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  }));
  const rawAdSets: MetaAdSetEntity[] = (setRes.data ?? []).map((r) => ({
    id: String(r.id),
    userId: String(r.user_id),
    campaignId: String(r.campaign_id),
    adAccountId: String(r.ad_account_id),
    ...(r.meta_ad_set_id ? { metaAdSetId: String(r.meta_ad_set_id) } : {}),
    name: String(r.name),
    dailyBudgetMinor: Number(r.daily_budget_minor ?? 0),
    optimizationGoal: String(r.optimization_goal ?? "CONVERSATIONS"),
    billingEvent:
      String(r.billing_event ?? "IMPRESSIONS") === "LINK_CLICKS"
        ? ("LINK_CLICKS" as const)
        : ("IMPRESSIONS" as const),
    targetingSummary: String(r.targeting_summary ?? ""),
    status: r.status as MetaAdSetEntity["status"],
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  }));
  const rawAds: MetaAdEntity[] = (adRes.data ?? []).map((r) => ({
    id: String(r.id),
    userId: String(r.user_id),
    adSetId: String(r.ad_set_id),
    campaignId: String(r.campaign_id),
    adAccountId: String(r.ad_account_id),
    pageId: String(r.page_id),
    ...(r.instagram_actor_id ? { instagramActorId: String(r.instagram_actor_id) } : {}),
    ...(r.meta_ad_id ? { metaAdId: String(r.meta_ad_id) } : {}),
    name: String(r.name),
    headline: String(r.headline ?? ""),
    primaryText: String(r.primary_text ?? ""),
    destinationUrl: String(r.destination_url ?? ""),
    ...(r.media_url ? { mediaUrl: String(r.media_url) } : {}),
    ...(r.partnership_content_id ? { partnershipContentId: String(r.partnership_content_id) } : {}),
    status: r.status as MetaAdEntity["status"],
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  }));
  const auditActions: MetaAdAuditAction[] = (actRes.data ?? []).map((r) => ({
    id: String(r.id),
    userId: String(r.user_id),
    actorId: String(r.actor_id),
    actorEmail: String(r.actor_email ?? ""),
    adAccountId: String(r.ad_account_id),
    entityType: r.entity_type as MetaAdAuditAction["entityType"],
    entityId: String(r.entity_id),
    action: r.action as MetaAdAuditAction["action"],
    beforeState: (r.before_state ?? {}) as Record<string, unknown>,
    afterState: (r.after_state ?? {}) as Record<string, unknown>,
    confirmedSpendModal: Boolean(r.confirmed_spend_modal),
    createdAt: String(r.created_at),
  }));

  const enriched = enrichAdsWorkspaceFromAudits({
    campaigns: rawCampaigns,
    adSets: rawAdSets,
    ads: rawAds,
    audits: auditActions,
  });

  return {
    handled: true,
    adAccounts: (accRes.data ?? []).map((r) => mapAdAccountRow(r as Record<string, unknown>)),
    campaigns: enriched.campaigns,
    adSets: enriched.adSets,
    ads: enriched.ads,
    auditActions,
  };
}

export async function pgCreateAdHierarchyTx(params: {
  userId: string;
  campaign: MetaCampaignEntity;
  adSet: MetaAdSetEntity;
  ad: MetaAdEntity;
  audit: MetaAdAuditAction;
}): Promise<boolean> {
  const client = await pgMeta("meta_ad_campaigns", params.userId);
  if (!client) return false;
  const cRow = {
    id: params.campaign.id,
    user_id: params.userId,
    ad_account_id: params.campaign.adAccountId,
    page_id: params.campaign.pageId,
    meta_campaign_id: params.campaign.metaCampaignId ?? null,
    name: params.campaign.name,
    objective: params.campaign.objective,
    special_ad_categories: params.campaign.specialAdCategories,
    daily_budget_minor: params.campaign.dailyBudgetMinor,
    currency: params.campaign.currency,
    status: params.campaign.status,
    spend_minor: params.campaign.spendMinor,
    impressions: params.campaign.impressions,
    clicks: params.campaign.clicks,
    created_at: params.campaign.createdAt,
    updated_at: params.campaign.updatedAt,
  };
  const sRow = {
    id: params.adSet.id,
    user_id: params.userId,
    campaign_id: params.adSet.campaignId,
    ad_account_id: params.adSet.adAccountId,
    meta_ad_set_id: params.adSet.metaAdSetId ?? null,
    name: params.adSet.name,
    daily_budget_minor: params.adSet.dailyBudgetMinor,
    optimization_goal: params.adSet.optimizationGoal,
    billing_event: params.adSet.billingEvent,
    targeting_summary: params.adSet.targetingSummary,
    status: params.adSet.status,
    created_at: params.adSet.createdAt,
    updated_at: params.adSet.updatedAt,
  };
  const aRow = {
    id: params.ad.id,
    user_id: params.userId,
    ad_set_id: params.ad.adSetId,
    campaign_id: params.ad.campaignId,
    ad_account_id: params.ad.adAccountId,
    page_id: params.ad.pageId,
    instagram_actor_id: params.ad.instagramActorId ?? null,
    meta_ad_id: params.ad.metaAdId ?? null,
    name: params.ad.name,
    headline: params.ad.headline,
    primary_text: params.ad.primaryText,
    destination_url: params.ad.destinationUrl,
    media_url: params.ad.mediaUrl ?? null,
    partnership_content_id: params.ad.partnershipContentId ?? null,
    status: params.ad.status,
    created_at: params.ad.createdAt,
    updated_at: params.ad.updatedAt,
  };
  const auditRow = {
    id: params.audit.id,
    user_id: params.userId,
    actor_id: params.audit.actorId,
    actor_email: params.audit.actorEmail,
    ad_account_id: params.audit.adAccountId,
    entity_type: params.audit.entityType,
    entity_id: params.audit.entityId,
    action: params.audit.action,
    before_state: params.audit.beforeState,
    after_state: params.audit.afterState,
    confirmed_spend_modal: params.audit.confirmedSpendModal,
    created_at: params.audit.createdAt,
  };

  const rpcRes = await callPgRpc(client, "selliboo_tx_create_ad_hierarchy", {
    p_user_id: params.userId,
    p_campaign: cRow,
    p_ad_set: sRow,
    p_ad: aRow,
    p_audit: auditRow,
  });
  if (rpcRes.ok) return true;
  if (!rpcRes.missing) throw new Error(`Ad hierarchy transaction failed: ${rpcRes.error}`);
  // Sequential fallback with compensating delete on failure
  const cIns = await client.from("meta_ad_campaigns").insert(cRow);
  if (cIns.error) throw new Error(cIns.error.message);
  const sIns = await client.from("meta_ad_sets").insert(sRow);
  if (sIns.error) {
    await client.from("meta_ad_campaigns").delete().eq("id", cRow.id);
    throw new Error(sIns.error.message);
  }
  const adIns = await client.from("meta_ads").insert(aRow);
  if (adIns.error) {
    await client.from("meta_ad_campaigns").delete().eq("id", cRow.id);
    throw new Error(adIns.error.message);
  }
  await client.from("meta_ad_actions").insert(auditRow);
  return true;
}

export async function pgUpdateAdEntityAndAudit(params: {
  userId: string;
  table: "meta_ad_campaigns" | "meta_ad_sets" | "meta_ads";
  entityId: string;
  patch: Record<string, unknown>;
  audit: MetaAdAuditAction;
}): Promise<boolean> {
  const client = await pgMeta(params.table, params.userId);
  if (!client) return false;
  await withOptimisticRetry(async () => {
    const { data, error } = await client
      .from(params.table)
      .select("version")
      .eq("user_id", params.userId)
      .eq("id", params.entityId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) return;
    await casUpdateRow({
      client,
      table: params.table,
      match: { user_id: params.userId, id: params.entityId },
      expectedVersion: Number(data.version ?? 1),
      patch: params.patch,
      recordKey: `${params.table}:${params.entityId}`,
    });
  });
  await client.from("meta_ad_actions").insert({
    id: params.audit.id,
    user_id: params.userId,
    actor_id: params.audit.actorId,
    actor_email: params.audit.actorEmail,
    ad_account_id: params.audit.adAccountId,
    entity_type: params.audit.entityType,
    entity_id: params.audit.entityId,
    action: params.audit.action,
    before_state: params.audit.beforeState,
    after_state: params.audit.afterState,
    confirmed_spend_modal: params.audit.confirmedSpendModal,
    created_at: params.audit.createdAt,
  });
  return true;
}

export async function pgUpdateCampaignHierarchyResume(params: {
  userId: string;
  campaign: MetaCampaignEntity;
  adSet: MetaAdSetEntity;
  ad: MetaAdEntity;
  audit: MetaAdAuditAction;
}): Promise<boolean> {
  const client = await pgMeta("meta_ad_campaigns", params.userId);
  if (!client) return false;
  await withOptimisticRetry(async () => {
    const { data } = await client
      .from("meta_ad_campaigns")
      .select("version")
      .eq("user_id", params.userId)
      .eq("id", params.campaign.id)
      .maybeSingle();
    if (!data) return;
    await casUpdateRow({
      client,
      table: "meta_ad_campaigns",
      match: { user_id: params.userId, id: params.campaign.id },
      expectedVersion: Number(data.version ?? 1),
      patch: {
        meta_campaign_id: params.campaign.metaCampaignId ?? null,
        status: params.campaign.status,
        updated_at: params.campaign.updatedAt,
      },
      recordKey: `meta_ad_campaigns:${params.campaign.id}`,
    });
  });
  await withOptimisticRetry(async () => {
    const { data } = await client
      .from("meta_ad_sets")
      .select("version")
      .eq("user_id", params.userId)
      .eq("id", params.adSet.id)
      .maybeSingle();
    if (!data) return;
    await casUpdateRow({
      client,
      table: "meta_ad_sets",
      match: { user_id: params.userId, id: params.adSet.id },
      expectedVersion: Number(data.version ?? 1),
      patch: {
        meta_ad_set_id: params.adSet.metaAdSetId ?? null,
        status: params.adSet.status,
        updated_at: params.adSet.updatedAt,
      },
      recordKey: `meta_ad_sets:${params.adSet.id}`,
    });
  });
  await withOptimisticRetry(async () => {
    const { data } = await client
      .from("meta_ads")
      .select("version")
      .eq("user_id", params.userId)
      .eq("id", params.ad.id)
      .maybeSingle();
    if (!data) return;
    await casUpdateRow({
      client,
      table: "meta_ads",
      match: { user_id: params.userId, id: params.ad.id },
      expectedVersion: Number(data.version ?? 1),
      patch: {
        meta_ad_id: params.ad.metaAdId ?? null,
        status: params.ad.status,
        updated_at: params.ad.updatedAt,
      },
      recordKey: `meta_ads:${params.ad.id}`,
    });
  });
  await client.from("meta_ad_actions").insert({
    id: params.audit.id,
    user_id: params.userId,
    actor_id: params.audit.actorId,
    actor_email: params.audit.actorEmail,
    ad_account_id: params.audit.adAccountId,
    entity_type: params.audit.entityType,
    entity_id: params.audit.entityId,
    action: params.audit.action,
    before_state: params.audit.beforeState,
    after_state: params.audit.afterState,
    confirmed_spend_modal: params.audit.confirmedSpendModal,
    created_at: params.audit.createdAt,
  });
  return true;
}

export async function pgUpdateCampaignCreativeDraft(params: {
  userId: string;
  campaign: MetaCampaignEntity;
  ad: MetaAdEntity;
  audit: MetaAdAuditAction;
}): Promise<boolean> {
  const client = await pgMeta("meta_ad_campaigns", params.userId);
  if (!client) return false;
  await withOptimisticRetry(async () => {
    const { data } = await client
      .from("meta_ad_campaigns")
      .select("version")
      .eq("user_id", params.userId)
      .eq("id", params.campaign.id)
      .maybeSingle();
    if (!data) return;
    await casUpdateRow({
      client,
      table: "meta_ad_campaigns",
      match: { user_id: params.userId, id: params.campaign.id },
      expectedVersion: Number(data.version ?? 1),
      patch: {
        name: params.campaign.name,
        page_id: params.campaign.pageId,
        updated_at: params.campaign.updatedAt,
      },
      recordKey: `meta_ad_campaigns:${params.campaign.id}`,
    });
  });
  await withOptimisticRetry(async () => {
    const { data } = await client
      .from("meta_ads")
      .select("version")
      .eq("user_id", params.userId)
      .eq("id", params.ad.id)
      .maybeSingle();
    if (!data) return;
    await casUpdateRow({
      client,
      table: "meta_ads",
      match: { user_id: params.userId, id: params.ad.id },
      expectedVersion: Number(data.version ?? 1),
      patch: {
        name: params.ad.name,
        page_id: params.ad.pageId,
        instagram_actor_id: params.ad.instagramActorId ?? null,
        headline: params.ad.headline,
        primary_text: params.ad.primaryText,
        destination_url: params.ad.destinationUrl,
        media_url: params.ad.mediaUrl ?? null,
        updated_at: params.ad.updatedAt,
      },
      recordKey: `meta_ads:${params.ad.id}`,
    });
  });
  await client.from("meta_ad_actions").insert({
    id: params.audit.id,
    user_id: params.userId,
    actor_id: params.audit.actorId,
    actor_email: params.audit.actorEmail,
    ad_account_id: params.audit.adAccountId,
    entity_type: params.audit.entityType,
    entity_id: params.audit.entityId,
    action: params.audit.action,
    before_state: params.audit.beforeState,
    after_state: params.audit.afterState,
    confirmed_spend_modal: params.audit.confirmedSpendModal,
    created_at: params.audit.createdAt,
  });
  return true;
}

export async function pgDeleteCampaignHierarchyAndAudit(params: {
  userId: string;
  campaignId: string;
  audit: MetaAdAuditAction;
}): Promise<boolean> {
  const client = await pgMeta("meta_ad_campaigns", params.userId);
  if (!client) return false;
  const { error } = await client
    .from("meta_ad_campaigns")
    .delete()
    .eq("user_id", params.userId)
    .eq("id", params.campaignId);
  if (error) throw new Error(error.message);
  await client.from("meta_ad_actions").insert({
    id: params.audit.id,
    user_id: params.userId,
    actor_id: params.audit.actorId,
    actor_email: params.audit.actorEmail,
    ad_account_id: params.audit.adAccountId,
    entity_type: params.audit.entityType,
    entity_id: params.audit.entityId,
    action: params.audit.action,
    before_state: params.audit.beforeState,
    after_state: params.audit.afterState,
    confirmed_spend_modal: params.audit.confirmedSpendModal,
    created_at: params.audit.createdAt,
  });
  return true;
}

export async function pgBatchSyncAdEntitiesAndAudits(params: {
  userId: string;
  campaigns: MetaCampaignEntity[];
  adSets: MetaAdSetEntity[];
  ads: MetaAdEntity[];
  audits: MetaAdAuditAction[];
}): Promise<boolean> {
  const client = await pgMeta("meta_ad_campaigns", params.userId);
  if (!client) return false;
  if (params.campaigns.length > 0) {
    const res = await batchUpsertRows({
      client,
      table: "meta_ad_campaigns",
      onConflict: "id",
      rows: params.campaigns.map((c) => ({
        id: c.id,
        user_id: params.userId,
        ad_account_id: c.adAccountId,
        page_id: c.pageId,
        meta_campaign_id: c.metaCampaignId ?? null,
        name: c.name,
        objective: c.objective,
        special_ad_categories: c.specialAdCategories ?? [],
        daily_budget_minor: c.dailyBudgetMinor ?? 0,
        currency: c.currency || "NGN",
        status: c.status || "PAUSED",
        spend_minor: c.spendMinor ?? 0,
        impressions: c.impressions ?? 0,
        clicks: c.clicks ?? 0,
        created_at: c.createdAt,
        updated_at: c.updatedAt,
      })),
    });
    if (res.errors.length > 0) throw new Error(res.errors[0]);
  }
  if (params.adSets.length > 0) {
    const res = await batchUpsertRows({
      client,
      table: "meta_ad_sets",
      onConflict: "id",
      rows: params.adSets.map((s) => ({
        id: s.id,
        user_id: params.userId,
        campaign_id: s.campaignId,
        ad_account_id: s.adAccountId,
        meta_ad_set_id: s.metaAdSetId ?? null,
        name: s.name,
        daily_budget_minor: s.dailyBudgetMinor ?? 0,
        optimization_goal: s.optimizationGoal || "CONVERSATIONS",
        billing_event: s.billingEvent || "IMPRESSIONS",
        targeting_summary: s.targetingSummary || "",
        status: s.status || "PAUSED",
        created_at: s.createdAt,
        updated_at: s.updatedAt,
      })),
    });
    if (res.errors.length > 0) throw new Error(res.errors[0]);
  }
  if (params.ads.length > 0) {
    const res = await batchUpsertRows({
      client,
      table: "meta_ads",
      onConflict: "id",
      rows: params.ads.map((a) => ({
        id: a.id,
        user_id: params.userId,
        ad_set_id: a.adSetId,
        campaign_id: a.campaignId,
        ad_account_id: a.adAccountId,
        page_id: a.pageId,
        instagram_actor_id: a.instagramActorId ?? null,
        meta_ad_id: a.metaAdId ?? null,
        name: a.name,
        headline: a.headline || "",
        primary_text: a.primaryText || "",
        destination_url: a.destinationUrl || "",
        media_url: a.mediaUrl ?? null,
        partnership_content_id: a.partnershipContentId ?? null,
        status: a.status || "PAUSED",
        created_at: a.createdAt,
        updated_at: a.updatedAt,
      })),
    });
    if (res.errors.length > 0) throw new Error(res.errors[0]);
  }
  if (params.audits.length > 0) {
    const res = await batchUpsertRows({
      client,
      table: "meta_ad_actions",
      onConflict: "id",
      rows: params.audits.map((a) => ({
        id: a.id,
        user_id: params.userId,
        actor_id: a.actorId,
        actor_email: a.actorEmail || "",
        ad_account_id: a.adAccountId,
        entity_type: a.entityType,
        entity_id: a.entityId,
        action: a.action,
        before_state: a.beforeState ?? {},
        after_state: a.afterState ?? {},
        confirmed_spend_modal: Boolean(a.confirmedSpendModal),
        created_at: a.createdAt,
      })),
    });
    if (res.errors.length > 0) throw new Error(res.errors[0]);
  }
  return true;
}

// ── Remaining Meta Tables Generic Batch Sync (for backfill & full persistence)

export interface MetaFullStateSnapshotForPg {
  assets: Record<string, MetaAssetRecord[]>;
  discoverySessions: Record<string, MetaDiscoverySessionRowModel[]>;
  tokenVault: Record<string, MetaVaultTokenRowModel[]>;
  grants: Record<string, MetaGrantRecord[]>;
  subscriptions: Record<string, MetaSubscriptionRecord[]>;
  webhookAlerts: Record<string, MetaWebhookOperationalAlert[]>;
  linkedIdentities: Record<string, FacebookLinkedIdentity>;
  contactIdentities: Record<string, ScopedContactProfile[]>;
  humanAgentReplies: Record<string, HumanAgentReplyRecord[]>;
  scheduledPosts: Record<string, ScheduledSocialPost[]>;
  pageMentions: Record<string, IncomingPageMentionRecord[]>;
  leadForms: Record<string, MetaLeadFormRecord[]>;
  paidLeads: Record<string, PaidLeadRecord[]>;
  utilityTemplates: Record<string, MessengerUtilityTemplateRecord[]>;
  notificationRules: Record<string, UtilityNotificationRule[]>;
  consents: Record<string, MessagingConsentRecord[]>;
  insightSnapshots: Record<string, MetaSocialInsightRow[]>;
  adAccounts: Record<string, MetaAdAccountRecord[]>;
  adCampaigns: Record<string, MetaCampaignEntity[]>;
  adSets: Record<string, MetaAdSetEntity[]>;
  ads: Record<string, MetaAdEntity[]>;
  adActions: Record<string, MetaAdAuditAction[]>;
  partnershipGrants: Record<string, BrandedContentGrantRecord[]>;
  conversionConfigs: Record<string, IgConversionConfig>;
  conversionOutbox: Record<string, IgConversionEventOutboxItem[]>;
  deletionRequests: MetaDeletionRequestRecord[];
  approvalRegistry: Record<string, Meta29ApprovalEntry>;
  rateLimitSnapshot: MetaRateLimitSnapshot;
}

export async function pgSyncLinkedIdentity(identity: FacebookLinkedIdentity): Promise<boolean> {
  const client = await pgMeta("meta_linked_identity", identity.userId);
  if (!client) return false;
  const { error } = await client.from("meta_linked_identity").upsert(
    {
      id: scopeUserDbId(identity.userId, identity.id),
      user_id: identity.userId,
      meta_user_id: identity.metaUserId,
      display_name: identity.displayName || "",
      email: identity.email ?? null,
      email_declined: Boolean(identity.emailDeclined),
      avatar_url: identity.avatarUrl ?? null,
      linked_at: identity.linkedAt,
      updated_at: identity.updatedAt,
    },
    { onConflict: "user_id" },
  );
  if (error) throw new Error(error.message);
  return true;
}

export async function pgDeleteLinkedIdentity(userId: string): Promise<boolean> {
  const client = await pgMeta("meta_linked_identity", userId);
  if (!client) return false;
  const { error } = await client.from("meta_linked_identity").delete().eq("user_id", userId);
  if (error) throw new Error(error.message);
  return true;
}

export async function pgGetLinkedIdentity(params: {
  userId?: string;
  metaUserId?: string;
}): Promise<{ handled: boolean; value: FacebookLinkedIdentity | null }> {
  const client = await pgMeta("meta_linked_identity", params.userId);
  if (!client) return { handled: false, value: null };
  let q = client.from("meta_linked_identity").select("*");
  if (params.userId) q = q.eq("user_id", params.userId);
  else if (params.metaUserId) q = q.eq("meta_user_id", params.metaUserId);
  else return { handled: true, value: null };
  const { data, error } = await q.maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) return { handled: true, value: null };
  const uid = String(data.user_id);
  return {
    handled: true,
    value: {
      id: unscopeUserDbId(uid, String(data.id)),
      userId: uid,
      metaUserId: String(data.meta_user_id),
      displayName: String(data.display_name ?? ""),
      ...(data.email ? { email: String(data.email) } : {}),
      emailDeclined: Boolean(data.email_declined),
      ...(data.avatar_url ? { avatarUrl: String(data.avatar_url) } : {}),
      linkedAt: String(data.linked_at),
      updatedAt: String(data.updated_at),
    },
  };
}

export async function pgUpsertDeletionRequest(rec: MetaDeletionRequestRecord): Promise<boolean> {
  const client = await pgMeta("meta_deletion_requests");
  if (!client) return false;
  const { error } = await client.from("meta_deletion_requests").upsert(
    {
      id: rec.id,
      confirmation_code: rec.confirmationCode,
      meta_user_id: rec.metaUserId,
      user_id: rec.userId ?? null,
      source: rec.source,
      status: rec.status,
      purged_domains: rec.purgedDomains ?? [],
      created_at: rec.createdAt,
      completed_at: rec.completedAt ?? null,
    },
    { onConflict: "confirmation_code" },
  );
  if (error) throw new Error(error.message);
  return true;
}

export async function pgListDeletionRequests(
  confirmationCode?: string,
): Promise<{ handled: boolean; items: MetaDeletionRequestRecord[] }> {
  const client = await pgMeta("meta_deletion_requests");
  if (!client) return { handled: false, items: [] };
  let q = client
    .from("meta_deletion_requests")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(200);
  if (confirmationCode) q = q.eq("confirmation_code", confirmationCode);
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return {
    handled: true,
    items: (data ?? []).map((r) => ({
      id: String(r.id),
      confirmationCode: String(r.confirmation_code),
      metaUserId: String(r.meta_user_id),
      ...(r.user_id ? { userId: String(r.user_id) } : {}),
      source: r.source as MetaDeletionRequestRecord["source"],
      status: r.status as MetaDeletionRequestRecord["status"],
      purgedDomains: Array.isArray(r.purged_domains) ? (r.purged_domains as string[]) : [],
      createdAt: String(r.created_at),
      ...(r.completed_at ? { completedAt: String(r.completed_at) } : {}),
    })),
  };
}

export async function pgUpsertApprovalEntry(entry: Meta29ApprovalEntry): Promise<boolean> {
  const client = await pgMeta("meta_approval_registry");
  if (!client) return false;
  const { error } = await client.from("meta_approval_registry").upsert(
    {
      capability_code: entry.capabilityCode,
      capability_index: entry.index,
      code_review_status: entry.codeReviewStatus,
      external_meta_status: entry.externalMetaStatus,
      sanitized_test_asset_alias: entry.sanitizedTestAssetAlias,
      build_sha: entry.buildSha,
      ui_verified: Boolean(entry.uiVerified),
      server_gate_verified: Boolean(entry.serverGateVerified),
      positive_test_passed: Boolean(entry.positiveTestPassed),
      negative_test_passed: Boolean(entry.negativeTestPassed),
      evidence_ready: Boolean(entry.evidenceReady),
      reviewer_notes: entry.reviewerNotes,
      updated_at: entry.updatedAt,
    },
    { onConflict: "capability_code" },
  );
  if (error) throw new Error(error.message);
  return true;
}

export async function pgListApprovalEntries(): Promise<{
  handled: boolean;
  items: Meta29ApprovalEntry[];
}> {
  const client = await pgMeta("meta_approval_registry");
  if (!client) return { handled: false, items: [] };
  const { data, error } = await client
    .from("meta_approval_registry")
    .select("*")
    .order("capability_index", { ascending: true });
  if (error) throw new Error(error.message);
  return {
    handled: true,
    items: (data ?? []).map((r) => ({
      capabilityCode: String(r.capability_code),
      index: Number(r.capability_index),
      codeReviewStatus: r.code_review_status as Meta29ApprovalEntry["codeReviewStatus"],
      externalMetaStatus: r.external_meta_status as Meta29ApprovalEntry["externalMetaStatus"],
      sanitizedTestAssetAlias: String(r.sanitized_test_asset_alias ?? ""),
      buildSha: String(r.build_sha ?? ""),
      uiVerified: Boolean(r.ui_verified),
      serverGateVerified: Boolean(r.server_gate_verified),
      positiveTestPassed: Boolean(r.positive_test_passed),
      negativeTestPassed: Boolean(r.negative_test_passed),
      evidenceReady: Boolean(r.evidence_ready),
      reviewerNotes: String(r.reviewer_notes ?? ""),
      updatedAt: String(r.updated_at),
    })),
  };
}

/**
 * Hydrates a complete MetaPlatformStoreState snapshot directly from the 28 normalized
 * PostgreSQL tables (used for clean per-table primary persistence in `meta-platform.server.ts`).
 */
export async function pgHydrateMetaFullState(
  defaults: Record<string, Meta29ApprovalEntry>,
): Promise<{ handled: boolean; state: MetaFullStateSnapshotForPg | null }> {
  const client = await pgMeta("meta_asset_registry");
  if (!client) return { handled: false, state: null };

  // Verify core companion table exists so partial DDL rollout falls back cleanly unless strict mode
  const outboxCheck = await pgMeta("meta_ad_accounts");
  if (!outboxCheck) return { handled: false, state: null };

  const safeSelect = async (table: string, limit = 2000): Promise<Record<string, unknown>[]> => {
    const res = await client.from(table).select("*").limit(limit);
    if (res.error) return [];
    return (res.data ?? []) as Record<string, unknown>[];
  };

  const [
    assetRows,
    discRows,
    vaultRows,
    grantRows,
    subRows,
    alertRows,
    linkedRows,
    contactRows,
    haRows,
    schedRows,
    mentionRows,
    formRows,
    leadRows,
    tmplRows,
    ruleRows,
    consentRows,
    insightRows,
    adAccRows,
    campRows,
    setRows,
    adRows,
    actionRows,
    partnerRows,
    convCfgRows,
    convOutRows,
    delRows,
    regRows,
    rlRows,
  ] = await Promise.all([
    safeSelect("meta_asset_registry"),
    safeSelect("meta_discovery_sessions", 500),
    safeSelect("meta_token_vault"),
    safeSelect("meta_grants"),
    safeSelect("meta_subscription_state"),
    safeSelect("meta_webhook_alerts", 1000),
    safeSelect("meta_linked_identity"),
    safeSelect("meta_contact_identities"),
    safeSelect("meta_human_agent_replies", 1000),
    safeSelect("meta_scheduled_posts", 1000),
    safeSelect("meta_page_mentions", 1000),
    safeSelect("meta_lead_forms"),
    safeSelect("meta_paid_leads", 1500),
    safeSelect("meta_utility_templates"),
    safeSelect("meta_notification_rules"),
    safeSelect("meta_consent_records", 2000),
    safeSelect("meta_insight_snapshots", 1000),
    safeSelect("meta_ad_accounts"),
    safeSelect("meta_ad_campaigns"),
    safeSelect("meta_ad_sets"),
    safeSelect("meta_ads"),
    safeSelect("meta_ad_actions", 1000),
    safeSelect("meta_partnership_grants"),
    safeSelect("meta_conversion_configs"),
    safeSelect("meta_conversion_outbox", 1000),
    safeSelect("meta_deletion_requests", 500),
    safeSelect("meta_approval_registry", 100),
    safeSelect("meta_rate_limit_snapshots", 5),
  ]);

  const groupByUser = <T>(
    rows: Record<string, unknown>[],
    map: (r: Record<string, unknown>) => T,
  ): Record<string, T[]> => {
    const out: Record<string, T[]> = {};
    for (const r of rows) {
      const uid = String(r["user_id"] ?? "");
      if (!uid) continue;
      (out[uid] ??= []).push(map(r));
    }
    return out;
  };

  const approvalRegistry: Record<string, Meta29ApprovalEntry> = { ...defaults };
  for (const r of regRows) {
    const code = String(r["capability_code"] ?? "");
    if (!code) continue;
    approvalRegistry[code] = {
      ...(defaults[code] ?? {}),
      capabilityCode: code,
      index: Number(r["capability_index"] ?? 0),
      codeReviewStatus: r["code_review_status"] as Meta29ApprovalEntry["codeReviewStatus"],
      externalMetaStatus: r["external_meta_status"] as Meta29ApprovalEntry["externalMetaStatus"],
      sanitizedTestAssetAlias: String(r["sanitized_test_asset_alias"] ?? ""),
      buildSha: String(r["build_sha"] ?? ""),
      uiVerified: Boolean(r["ui_verified"]),
      serverGateVerified: Boolean(r["server_gate_verified"]),
      positiveTestPassed: Boolean(r["positive_test_passed"]),
      negativeTestPassed: Boolean(r["negative_test_passed"]),
      evidenceReady: Boolean(r["evidence_ready"]),
      reviewerNotes: String(r["reviewer_notes"] ?? ""),
      updatedAt: String(r["updated_at"] ?? new Date().toISOString()),
    };
  }

  const linkedIdentities: Record<string, FacebookLinkedIdentity> = {};
  for (const r of linkedRows) {
    const uid = String(r["user_id"] ?? "");
    if (!uid) continue;
    linkedIdentities[uid] = {
      id: unscopeUserDbId(uid, String(r["id"])),
      userId: uid,
      metaUserId: String(r["meta_user_id"]),
      displayName: String(r["display_name"] ?? ""),
      ...(r["email"] ? { email: String(r["email"]) } : {}),
      emailDeclined: Boolean(r["email_declined"]),
      ...(r["avatar_url"] ? { avatarUrl: String(r["avatar_url"]) } : {}),
      linkedAt: String(r["linked_at"]),
      updatedAt: String(r["updated_at"]),
    };
  }

  const conversionConfigs: Record<string, IgConversionConfig> = {};
  for (const r of convCfgRows) {
    const uid = String(r["user_id"] ?? "");
    if (!uid) continue;
    conversionConfigs[uid] = {
      id: unscopeUserDbId(uid, String(r["id"])),
      userId: uid,
      pageId: String(r["page_id"]),
      instagramAccountId: String(r["instagram_account_id"]),
      datasetId: String(r["dataset_id"]),
      ...(r["test_event_code"] ? { testEventCode: String(r["test_event_code"]) } : {}),
      testMode: r["test_mode"] !== false,
      enabled: Boolean(r["enabled"]),
      lawfulConsentBasisConfirmed: Boolean(r["lawful_consent_basis_confirmed"]),
      mappings: (r["mappings"] ?? {}) as IgConversionConfig["mappings"],
      updatedAt: String(r["updated_at"]),
    };
  }

  const rl = rlRows[0];
  return {
    handled: true,
    state: {
      assets: groupByUser(assetRows, mapAssetRow),
      discoverySessions: groupByUser(discRows, (r) => ({
        ...((r["payload"] as MetaDiscoverySessionPublic) ?? {}),
        id: String(r["id"]),
        userId: String(r["user_id"]),
        useCase:
          (r["payload"] as Partial<MetaDiscoverySessionPublic> | null)?.useCase ||
          String(r["channel"] ?? "meta"),
        status: r["status"] as MetaDiscoverySessionPublic["status"],
        expiresAt: String(r["expires_at"]),
        encryptedAssetTokens: (r["encrypted_asset_tokens"] ?? {}) as Record<string, string>,
      })),
      tokenVault: groupByUser(vaultRows, (r) => {
        const uid = String(r["user_id"]);
        return {
          id: unscopeUserDbId(uid, String(r["id"])),
          userId: uid,
          provider: r["provider"] as MetaProviderKind,
          assetId: String(r["asset_id"]),
          encryptedToken: String(r["encrypted_token"]),
          ...(r["token_expires_at"] ? { tokenExpiresAt: String(r["token_expires_at"]) } : {}),
          updatedAt: String(r["updated_at"]),
        };
      }),
      grants: groupByUser(grantRows, (r) => {
        const uid = String(r["user_id"]);
        return {
          id: unscopeUserDbId(uid, String(r["id"])),
          userId: uid,
          provider: r["provider"] as MetaGrantRecord["provider"],
          assetId: String(r["asset_id"]),
          grantedScopes: Array.isArray(r["granted_scopes"]) ? (r["granted_scopes"] as string[]) : [],
          declinedScopes: Array.isArray(r["declined_scopes"])
            ? (r["declined_scopes"] as string[])
            : [],
          missingTasks: Array.isArray(r["missing_tasks"]) ? (r["missing_tasks"] as string[]) : [],
          featureApprovals: (r["feature_approvals"] ?? {}) as MetaGrantRecord["featureApprovals"],
          updatedAt: String(r["updated_at"]),
        };
      }),
      subscriptions: groupByUser(subRows, (r) => {
        const uid = String(r["user_id"]);
        return {
          ...((r["payload"] as Partial<MetaSubscriptionRecord>) ?? {}),
          id: unscopeUserDbId(uid, String(r["id"])),
          userId: uid,
          assetId: String(r["asset_id"]),
          assetType: r["asset_type"] as MetaSubscriptionRecord["assetType"],
          subscribedFields: Array.isArray(r["subscribed_fields"])
            ? (r["subscribed_fields"] as string[])
            : [],
          healthy: Boolean(r["healthy"]),
          ...(r["last_webhook_at"] ? { lastWebhookAt: String(r["last_webhook_at"]) } : {}),
          ...(r["last_error"] ? { lastError: String(r["last_error"]) } : {}),
          updatedAt: String(r["updated_at"]),
        };
      }) as Record<string, MetaSubscriptionRecord[]>,
      webhookAlerts: groupByUser(alertRows, (r) => r["payload"] as MetaWebhookOperationalAlert),
      linkedIdentities,
      contactIdentities: groupByUser(contactRows, (r) => {
        const uid = String(r["user_id"]);
        return {
          id: unscopeUserDbId(uid, String(r["id"])),
          userId: uid,
          provider: r["provider"] as ScopedContactProfile["provider"],
          assetId: String(r["asset_id"]),
          scopedUserId: String(r["scoped_user_id"]),
          displayName: String(r["display_name"] ?? ""),
          ...(r["username"] ? { username: String(r["username"]) } : {}),
          ...(r["avatar_url"] ? { avatarUrl: String(r["avatar_url"]) } : {}),
          profileAccessAvailable: Boolean(r["profile_access_available"]),
          cachedAt: String(r["cached_at"]),
          expiresAt: String(r["expires_at"]),
        };
      }),
      humanAgentReplies: groupByUser(haRows, (r) => ({
        id: String(r["id"]),
        userId: String(r["user_id"]),
        conversationId: String(r["conversation_id"]),
        assetId: String(r["asset_id"]),
        provider: r["provider"] as HumanAgentReplyRecord["provider"],
        agentUserId: String(r["agent_user_id"]),
        agentLabel: String(r["agent_label"] ?? ""),
        supportReason: String(r["support_reason"] ?? ""),
        messagePreview: String(r["message_preview"] ?? ""),
        deliveryStatus: r["delivery_status"] as HumanAgentReplyRecord["deliveryStatus"],
        ...(r["remote_message_id"] ? { remoteMessageId: String(r["remote_message_id"]) } : {}),
        createdAt: String(r["created_at"]),
      })),
      scheduledPosts: groupByUser(schedRows, (r) => ({
        id: String(r["id"]),
        userId: String(r["user_id"]),
        postId: String(r["post_id"]),
        caption: String(r["caption"] ?? ""),
        mediaType: r["media_type"] as ScheduledSocialPost["mediaType"],
        mediaUrls: Array.isArray(r["media_urls"]) ? (r["media_urls"] as string[]) : [],
        targets: Array.isArray(r["targets"])
          ? (r["targets"] as ScheduledSocialPost["targets"])
          : [],
        mentionPageIds: Array.isArray(r["mention_page_ids"])
          ? (r["mention_page_ids"] as string[])
          : [],
        scheduledFor: String(r["scheduled_for"]),
        timezone: String(r["timezone"] ?? "Africa/Lagos"),
        status: r["status"] as ScheduledSocialPost["status"],
        attemptCount: Number(r["attempt_count"] ?? 0),
        idempotencyKey: String(r["idempotency_key"]),
        ...(r["last_error"] ? { lastError: String(r["last_error"]) } : {}),
        channelResults: (r["channel_results"] ?? {}) as ScheduledSocialPost["channelResults"],
        createdAt: String(r["created_at"]),
        updatedAt: String(r["updated_at"]),
      })),
      pageMentions: groupByUser(mentionRows, (r) => ({
        id: String(r["id"]),
        userId: String(r["user_id"]),
        pageId: String(r["page_id"]),
        pageName: String(r["page_name"] ?? ""),
        mentionPostId: String(r["mention_post_id"]),
        authorName: String(r["author_name"] ?? ""),
        ...(r["author_id"] ? { authorId: String(r["author_id"]) } : {}),
        message: String(r["message"] ?? ""),
        ...(r["permalink_url"] ? { permalinkUrl: String(r["permalink_url"]) } : {}),
        replied: Boolean(r["replied"]),
        ...(r["reply_message"] ? { replyMessage: String(r["reply_message"]) } : {}),
        createdAt: String(r["created_at"]),
      })),
      leadForms: groupByUser(formRows, (r) => {
        const uid = String(r["user_id"]);
        return {
          id: unscopeUserDbId(uid, String(r["id"])),
          userId: uid,
          pageId: String(r["page_id"]),
          pageName: String(r["page_name"] ?? ""),
          formId: String(r["form_id"]),
          formName: String(r["form_name"] ?? ""),
          status: r["status"] as MetaLeadFormRecord["status"],
          leadsCount: Number(r["leads_count"] ?? 0),
          subscribed: Boolean(r["subscribed"]),
          retentionNoticeConfirmed: Boolean(r["retention_notice_confirmed"]),
          fieldMappings: Array.isArray(r["field_mappings"])
            ? (r["field_mappings"] as MetaLeadFormRecord["fieldMappings"])
            : [],
          ...(r["sync_cursor"] ? { syncCursor: String(r["sync_cursor"]) } : {}),
          ...(r["last_synced_at"] ? { lastSyncedAt: String(r["last_synced_at"]) } : {}),
          createdAt: String(r["created_at"]),
          updatedAt: String(r["updated_at"]),
        };
      }),
      paidLeads: groupByUser(leadRows, (r) => ({
        id: String(r["id"]),
        userId: String(r["user_id"]),
        source: r["source"] as PaidLeadRecord["source"],
        pageId: String(r["page_id"]),
        formId: String(r["form_id"]),
        formName: String(r["form_name"] ?? ""),
        leadgenId: String(r["leadgen_id"]),
        ...(r["ad_id"] ? { adId: String(r["ad_id"]) } : {}),
        ...(r["ad_name"] ? { adName: String(r["ad_name"]) } : {}),
        ...(r["campaign_id"] ? { campaignId: String(r["campaign_id"]) } : {}),
        ...(r["campaign_name"] ? { campaignName: String(r["campaign_name"]) } : {}),
        fullName: String(r["full_name"] ?? ""),
        encryptedContactPayload: String(r["encrypted_contact_payload"] ?? ""),
        contactPreview: (r["contact_preview"] ?? {}) as PaidLeadRecord["contactPreview"],
        answers: Array.isArray(r["answers"]) ? (r["answers"] as PaidLeadRecord["answers"]) : [],
        marketingConsentGranted: Boolean(r["marketing_consent_granted"]),
        status: r["status"] as PaidLeadRecord["status"],
        ...(r["customer_id"] ? { customerId: String(r["customer_id"]) } : {}),
        ...(r["order_number"] !== null && r["order_number"] !== undefined
          ? { orderNumber: Number(r["order_number"]) }
          : {}),
        createdAt: String(r["created_at"]),
        updatedAt: String(r["updated_at"]),
      })),
      utilityTemplates: groupByUser(tmplRows, (r) => ({
        id: String(r["id"]),
        userId: String(r["user_id"]),
        pageId: String(r["page_id"]),
        name: String(r["name"]),
        language: String(r["language"] ?? "en_US"),
        category: "UTILITY" as const,
        status: r["status"] as MessengerUtilityTemplateRecord["status"],
        bodyText: String(r["body_text"] ?? ""),
        exampleValues: Array.isArray(r["example_values"]) ? (r["example_values"] as string[]) : [],
        ...(r["button_label"] ? { buttonLabel: String(r["button_label"]) } : {}),
        ...(r["button_url_pattern"] ? { buttonUrlPattern: String(r["button_url_pattern"]) } : {}),
        ...(r["meta_template_id"] ? { metaTemplateId: String(r["meta_template_id"]) } : {}),
        ...(r["rejection_reason"] ? { rejectionReason: String(r["rejection_reason"]) } : {}),
        source: r["source"] as MessengerUtilityTemplateRecord["source"],
        version: Number(r["version"] ?? 1),
        createdAt: String(r["created_at"]),
        updatedAt: String(r["updated_at"]),
      })),
      notificationRules: groupByUser(ruleRows, (r) => ({
        id: String(r["id"]),
        userId: String(r["user_id"]),
        trigger: r["trigger"] as UtilityNotificationRule["trigger"],
        provider: r["provider"] as UtilityNotificationRule["provider"],
        templateName: String(r["template_name"]),
        enabled: Boolean(r["enabled"]),
        requireExplicitConsent: r["require_explicit_consent"] !== false,
        updatedAt: String(r["updated_at"]),
      })),
      consents: groupByUser(consentRows, (r) => ({
        id: String(r["id"]),
        userId: String(r["user_id"]),
        channel: r["channel"] as MessagingConsentRecord["channel"],
        contactKey: String(r["contact_key"]),
        purpose: r["purpose"] as MessagingConsentRecord["purpose"],
        source: String(r["source"] ?? ""),
        granted: Boolean(r["granted"]),
        ...(r["opted_out_at"] ? { optedOutAt: String(r["opted_out_at"]) } : {}),
        updatedAt: String(r["updated_at"]),
      })),
      insightSnapshots: groupByUser(
        insightRows.filter((r) => {
          const p = String(r["platform"] ?? "");
          return (
            p !== "meta_ads" &&
            p !== "meta_utility_dispatch" &&
            p !== "meta_utility_policy" &&
            p !== "meta_utility_sync"
          );
        }),
        (r) => r["payload"] as MetaSocialInsightRow,
      ),
      adAccounts: groupByUser(adAccRows, mapAdAccountRow),
      adCampaigns: groupByUser(campRows, (r) => ({
        id: String(r["id"]),
        userId: String(r["user_id"]),
        adAccountId: String(r["ad_account_id"]),
        pageId: String(r["page_id"]),
        ...(r["meta_campaign_id"] ? { metaCampaignId: String(r["meta_campaign_id"]) } : {}),
        name: String(r["name"]),
        objective: r["objective"] as MetaCampaignEntity["objective"],
        specialAdCategories: Array.isArray(r["special_ad_categories"])
          ? (r["special_ad_categories"] as string[])
          : [],
        dailyBudgetMinor: Number(r["daily_budget_minor"] ?? 0),
        currency: String(r["currency"] ?? "NGN"),
        status: r["status"] as MetaCampaignEntity["status"],
        spendMinor: Number(r["spend_minor"] ?? 0),
        impressions: Number(r["impressions"] ?? 0),
        clicks: Number(r["clicks"] ?? 0),
        createdAt: String(r["created_at"]),
        updatedAt: String(r["updated_at"]),
      })),
      adSets: groupByUser(setRows, (r) => ({
        id: String(r["id"]),
        userId: String(r["user_id"]),
        campaignId: String(r["campaign_id"]),
        adAccountId: String(r["ad_account_id"]),
        ...(r["meta_ad_set_id"] ? { metaAdSetId: String(r["meta_ad_set_id"]) } : {}),
        name: String(r["name"]),
        dailyBudgetMinor: Number(r["daily_budget_minor"] ?? 0),
        optimizationGoal: String(r["optimization_goal"] ?? "CONVERSATIONS"),
        billingEvent:
          String(r["billing_event"] ?? "IMPRESSIONS") === "LINK_CLICKS"
            ? ("LINK_CLICKS" as const)
            : ("IMPRESSIONS" as const),
        targetingSummary: String(r["targeting_summary"] ?? ""),
        status: r["status"] as MetaAdSetEntity["status"],
        createdAt: String(r["created_at"]),
        updatedAt: String(r["updated_at"]),
      })),
      ads: groupByUser(adRows, (r) => ({
        id: String(r["id"]),
        userId: String(r["user_id"]),
        adSetId: String(r["ad_set_id"]),
        campaignId: String(r["campaign_id"]),
        adAccountId: String(r["ad_account_id"]),
        pageId: String(r["page_id"]),
        ...(r["instagram_actor_id"] ? { instagramActorId: String(r["instagram_actor_id"]) } : {}),
        ...(r["meta_ad_id"] ? { metaAdId: String(r["meta_ad_id"]) } : {}),
        name: String(r["name"]),
        headline: String(r["headline"] ?? ""),
        primaryText: String(r["primary_text"] ?? ""),
        destinationUrl: String(r["destination_url"] ?? ""),
        ...(r["media_url"] ? { mediaUrl: String(r["media_url"]) } : {}),
        ...(r["partnership_content_id"]
          ? { partnershipContentId: String(r["partnership_content_id"]) }
          : {}),
        status: r["status"] as MetaAdEntity["status"],
        createdAt: String(r["created_at"]),
        updatedAt: String(r["updated_at"]),
      })),
      adActions: groupByUser(actionRows, (r) => ({
        id: String(r["id"]),
        userId: String(r["user_id"]),
        actorId: String(r["actor_id"]),
        actorEmail: String(r["actor_email"] ?? ""),
        adAccountId: String(r["ad_account_id"]),
        entityType: r["entity_type"] as MetaAdAuditAction["entityType"],
        entityId: String(r["entity_id"]),
        action: r["action"] as MetaAdAuditAction["action"],
        beforeState: (r["before_state"] ?? {}) as Record<string, unknown>,
        afterState: (r["after_state"] ?? {}) as Record<string, unknown>,
        confirmedSpendModal: Boolean(r["confirmed_spend_modal"]),
        createdAt: String(r["created_at"]),
      })),
      partnershipGrants: groupByUser(partnerRows, (r) => ({
        id: String(r["id"]),
        userId: String(r["user_id"]),
        brandPageId: String(r["brand_page_id"]),
        brandPageName: String(r["brand_page_name"] ?? ""),
        creatorHandle: String(r["creator_handle"] ?? ""),
        creatorId: String(r["creator_id"] ?? ""),
        contentId: String(r["content_id"]),
        ...(r["permalink_url"] ? { permalinkUrl: String(r["permalink_url"]) } : {}),
        captionPreview: String(r["caption_preview"] ?? ""),
        allowlistStatus: r["allowlist_status"] as BrandedContentGrantRecord["allowlistStatus"],
        grantStatus: r["grant_status"] as BrandedContentGrantRecord["grantStatus"],
        requestedAt: String(r["requested_at"]),
        updatedAt: String(r["updated_at"]),
      })),
      conversionConfigs,
      conversionOutbox: groupByUser(convOutRows, (r) => ({
        id: String(r["id"]),
        userId: String(r["user_id"]),
        eventId: String(r["event_id"]),
        eventName: r["event_name"] as IgConversionEventOutboxItem["eventName"],
        ...(r["order_id"] ? { orderId: String(r["order_id"]) } : {}),
        ...(r["order_number"] !== null && r["order_number"] !== undefined
          ? { orderNumber: Number(r["order_number"]) }
          : {}),
        datasetId: String(r["dataset_id"]),
        pageId: String(r["page_id"]),
        psidOrIgSidMasked: String(r["psid_or_igsid_masked"] ?? ""),
        ...(r["value_ngn"] !== null && r["value_ngn"] !== undefined
          ? { valueNgn: Number(r["value_ngn"]) }
          : {}),
        currency: String(r["currency"] ?? "NGN"),
        testMode: r["test_mode"] !== false,
        status: r["status"] as IgConversionEventOutboxItem["status"],
        attempts: Number(r["attempts"] ?? 0),
        ...(r["last_error"] ? { lastError: String(r["last_error"]) } : {}),
        ...(r["fbtrace_id"] ? { fbtraceId: String(r["fbtrace_id"]) } : {}),
        createdAt: String(r["created_at"]),
        updatedAt: String(r["updated_at"]),
      })),
      deletionRequests: delRows.map((r) => ({
        id: String(r["id"]),
        confirmationCode: String(r["confirmation_code"]),
        metaUserId: String(r["meta_user_id"]),
        ...(r["user_id"] ? { userId: String(r["user_id"]) } : {}),
        source: r["source"] as MetaDeletionRequestRecord["source"],
        status: r["status"] as MetaDeletionRequestRecord["status"],
        purgedDomains: Array.isArray(r["purged_domains"]) ? (r["purged_domains"] as string[]) : [],
        createdAt: String(r["created_at"]),
        ...(r["completed_at"] ? { completedAt: String(r["completed_at"]) } : {}),
      })),
      approvalRegistry,
      rateLimitSnapshot: rl
        ? {
            callCountPct: Number(rl["call_count_pct"] ?? 0),
            totalCpuTimePct: Number(rl["total_cpu_time_pct"] ?? 0),
            totalTimePct: Number(rl["total_time_pct"] ?? 0),
            adAccountUtilPct: Number(rl["ad_account_util_pct"] ?? 0),
            updatedAt: String(rl["updated_at"] ?? new Date(0).toISOString()),
          }
        : {
            callCountPct: 0,
            totalCpuTimePct: 0,
            totalTimePct: 0,
            adAccountUtilPct: 0,
            updatedAt: new Date(0).toISOString(),
          },
    },
  };
}

/**
 * Diff-syncs only the modified Meta domain rows to their normalized PostgreSQL tables.
 * Unchanged tables and unchanged tenants are NOT written, eliminating cross-tenant overwrites.
 */
export async function pgSyncMetaStateDiff(
  before: MetaFullStateSnapshotForPg,
  after: MetaFullStateSnapshotForPg,
): Promise<{
  handled: boolean;
  syncedRows: number;
  tableCounts: Record<string, number>;
  errors: string[];
}> {
  const client = await pgMeta("meta_asset_registry");
  if (!client) return { handled: false, syncedRows: 0, tableCounts: {}, errors: [] };
  const tableCounts: Record<string, number> = {};
  const errors: string[] = [];
  let syncedRows = 0;

  const changedUsers = <T>(a: Record<string, T>, b: Record<string, T>): string[] => {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    const out: string[] = [];
    for (const k of keys) {
      if (!isUuid(k)) continue;
      if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) out.push(k);
    }
    return out;
  };

  const upsert = async (table: string, rows: Record<string, unknown>[], onConflict: string) => {
    if (rows.length === 0) return;
    const res = await batchUpsertRows({ client, table, rows, onConflict });
    syncedRows += res.synced;
    if (res.synced > 0) tableCounts[table] = (tableCounts[table] ?? 0) + res.synced;
    errors.push(...res.errors);
  };

  // Sync assets
  const assetUsers = changedUsers(before.assets, after.assets);
  for (const uid of assetUsers) {
    const items = after.assets[uid] ?? [];
    await upsert("meta_asset_registry", items.map(toAssetDbRow), "user_id,asset_type,asset_id");
    const keepIds = new Set(items.map((x) => x.id));
    const removed = (before.assets[uid] ?? []).filter((x) => !keepIds.has(x.id)).map((x) => x.id);
    if (removed.length > 0) {
      await client
        .from("meta_asset_registry")
        .delete()
        .eq("user_id", uid)
        .in("id", expandScopedIdsForDelete(uid, removed));
    }
  }

  // Sync token vault
  for (const uid of changedUsers(before.tokenVault, after.tokenVault)) {
    const items = after.tokenVault[uid] ?? [];
    await upsert(
      "meta_token_vault",
      items.map((t) => ({
        id: scopeUserDbId(uid, t.id),
        user_id: uid,
        provider: t.provider,
        asset_id: t.assetId,
        encrypted_token: t.encryptedToken,
        token_expires_at: t.tokenExpiresAt ?? null,
        updated_at: t.updatedAt,
      })),
      "user_id,provider,asset_id",
    );
    const keepIds = new Set(items.map((x) => x.id));
    const removed = (before.tokenVault[uid] ?? [])
      .filter((x) => !keepIds.has(x.id))
      .map((x) => x.id);
    if (removed.length > 0) {
      await client
        .from("meta_token_vault")
        .delete()
        .eq("user_id", uid)
        .in("id", expandScopedIdsForDelete(uid, removed));
    }
  }

  // Sync discovery sessions
  for (const uid of changedUsers(before.discoverySessions, after.discoverySessions)) {
    const items = after.discoverySessions[uid] ?? [];
    await upsert(
      "meta_discovery_sessions",
      items.map((s) => {
        const { encryptedAssetTokens, ...pub } = s;
        return {
          id: s.id,
          user_id: uid,
          channel: s.useCase || "meta",
          status: s.status,
          meta_user_id: s.metaUserId ?? null,
          businesses: s.businesses ?? [],
          assets: s.assets ?? [],
          encrypted_asset_tokens: encryptedAssetTokens ?? {},
          payload: pub,
          expires_at: s.expiresAt,
          created_at: s.createdAt,
          updated_at: new Date().toISOString(),
        };
      }),
      "id",
    );
  }

  // Sync grants
  for (const uid of changedUsers(before.grants, after.grants)) {
    const items = after.grants[uid] ?? [];
    await upsert(
      "meta_grants",
      items.map((g) => ({
        id: scopeUserDbId(uid, g.id),
        user_id: uid,
        provider: g.provider,
        asset_id: g.assetId,
        granted_scopes: g.grantedScopes ?? [],
        declined_scopes: g.declinedScopes ?? [],
        missing_tasks: g.missingTasks ?? [],
        feature_approvals: g.featureApprovals ?? {},
        updated_at: g.updatedAt,
      })),
      "user_id,provider,asset_id",
    );
  }

  // Sync subscriptions
  for (const uid of changedUsers(before.subscriptions, after.subscriptions)) {
    const items = after.subscriptions[uid] ?? [];
    await upsert(
      "meta_subscription_state",
      items.map((s) => ({
        id: scopeUserDbId(uid, s.id),
        user_id: uid,
        asset_id: s.assetId,
        asset_type: s.assetType,
        subscribed_fields: s.subscribedFields ?? [],
        healthy: Boolean(s.healthy),
        last_webhook_at: s.lastWebhookAt ?? null,
        last_error: s.lastError ?? null,
        payload: s,
        updated_at: s.updatedAt,
      })),
      "user_id,asset_type,asset_id",
    );
  }

  // Sync webhook alerts
  for (const uid of changedUsers(before.webhookAlerts, after.webhookAlerts)) {
    const items = after.webhookAlerts[uid] ?? [];
    await upsert(
      "meta_webhook_alerts",
      items.map((a) => {
        const ar = a as unknown as Record<string, unknown>;
        return {
          id: a.id,
          user_id: uid,
          asset_id: String(ar["assetId"] ?? ""),
          asset_type: String(ar["assetType"] ?? ""),
          severity: String(ar["severity"] ?? "warning"),
          code: String(ar["code"] ?? ""),
          message: String(ar["message"] ?? ""),
          payload: a,
          created_at: String(ar["createdAt"] ?? new Date().toISOString()),
          updated_at: new Date().toISOString(),
        };
      }),
      "id",
    );
  }

  // Sync linked identities
  for (const uid of changedUsers(before.linkedIdentities, after.linkedIdentities)) {
    const idn = after.linkedIdentities[uid];
    if (!idn) {
      await client.from("meta_linked_identity").delete().eq("user_id", uid);
    } else {
      await upsert(
        "meta_linked_identity",
        [
          {
            id: scopeUserDbId(uid, idn.id),
            user_id: uid,
            meta_user_id: idn.metaUserId,
            display_name: idn.displayName || "",
            email: idn.email ?? null,
            email_declined: Boolean(idn.emailDeclined),
            avatar_url: idn.avatarUrl ?? null,
            linked_at: idn.linkedAt,
            updated_at: idn.updatedAt,
          },
        ],
        "user_id",
      );
    }
  }

  // Sync contact identities
  for (const uid of changedUsers(before.contactIdentities, after.contactIdentities)) {
    const items = after.contactIdentities[uid] ?? [];
    await upsert(
      "meta_contact_identities",
      items.map((c) => ({
        id: scopeUserDbId(uid, c.id),
        user_id: uid,
        provider: c.provider,
        asset_id: c.assetId,
        scoped_user_id: c.scopedUserId,
        display_name: c.displayName || "",
        username: c.username ?? null,
        avatar_url: c.avatarUrl ?? null,
        profile_access_available: Boolean(c.profileAccessAvailable),
        cached_at: c.cachedAt,
        expires_at: c.expiresAt,
        updated_at: new Date().toISOString(),
      })),
      "user_id,provider,asset_id,scoped_user_id",
    );
  }

  // Sync human agent replies
  for (const uid of changedUsers(before.humanAgentReplies, after.humanAgentReplies)) {
    const items = after.humanAgentReplies[uid] ?? [];
    await upsert(
      "meta_human_agent_replies",
      items.map((h) => ({
        id: h.id,
        user_id: uid,
        conversation_id: h.conversationId,
        asset_id: h.assetId,
        provider: h.provider,
        agent_user_id: h.agentUserId,
        agent_label: h.agentLabel || "",
        support_reason: h.supportReason,
        message_preview: h.messagePreview || "",
        delivery_status: h.deliveryStatus,
        remote_message_id: h.remoteMessageId ?? null,
        created_at: h.createdAt,
      })),
      "id",
    );
  }

  // Sync scheduled posts
  for (const uid of changedUsers(before.scheduledPosts, after.scheduledPosts)) {
    const items = after.scheduledPosts[uid] ?? [];
    await upsert(
      "meta_scheduled_posts",
      items.map((p) => ({
        id: p.id,
        user_id: uid,
        post_id: p.postId,
        caption: p.caption || "",
        media_type: p.mediaType || "text",
        media_urls: p.mediaUrls ?? [],
        targets: p.targets ?? [],
        mention_page_ids: p.mentionPageIds ?? [],
        scheduled_for: p.scheduledFor,
        timezone: p.timezone || "Africa/Lagos",
        status: p.status || "scheduled",
        attempt_count: p.attemptCount ?? 0,
        idempotency_key: p.idempotencyKey,
        last_error: p.lastError ?? null,
        channel_results: p.channelResults ?? {},
        created_at: p.createdAt,
        updated_at: p.updatedAt,
      })),
      "user_id,idempotency_key",
    );
  }

  // Sync page mentions
  for (const uid of changedUsers(before.pageMentions, after.pageMentions)) {
    const items = after.pageMentions[uid] ?? [];
    await upsert(
      "meta_page_mentions",
      items.map((m) => ({
        id: m.id,
        user_id: uid,
        page_id: m.pageId,
        page_name: m.pageName || "",
        mention_post_id: m.mentionPostId,
        author_name: m.authorName || "",
        author_id: m.authorId ?? null,
        message: m.message || "",
        permalink_url: m.permalinkUrl ?? null,
        replied: Boolean(m.replied),
        reply_message: m.replyMessage ?? null,
        created_at: m.createdAt,
        updated_at: new Date().toISOString(),
      })),
      "user_id,page_id,mention_post_id",
    );
  }

  // Sync lead forms
  for (const uid of changedUsers(before.leadForms, after.leadForms)) {
    const items = after.leadForms[uid] ?? [];
    await upsert(
      "meta_lead_forms",
      items.map((f) => ({
        id: scopeUserDbId(uid, f.id),
        user_id: uid,
        page_id: f.pageId,
        page_name: f.pageName || "",
        form_id: f.formId,
        form_name: f.formName || "",
        status: f.status || "ACTIVE",
        leads_count: f.leadsCount ?? 0,
        subscribed: Boolean(f.subscribed),
        retention_notice_confirmed: Boolean(f.retentionNoticeConfirmed),
        field_mappings: f.fieldMappings ?? [],
        sync_cursor: f.syncCursor ?? null,
        last_synced_at: f.lastSyncedAt ?? null,
        created_at: f.createdAt,
        updated_at: f.updatedAt,
      })),
      "user_id,form_id",
    );
  }

  // Sync paid leads
  for (const uid of changedUsers(before.paidLeads, after.paidLeads)) {
    const items = after.paidLeads[uid] ?? [];
    await upsert(
      "meta_paid_leads",
      items.map((l) => ({
        id: l.id,
        user_id: uid,
        source: l.source || "instant_form",
        page_id: l.pageId,
        form_id: l.formId,
        form_name: l.formName || "",
        leadgen_id: l.leadgenId,
        ad_id: l.adId ?? null,
        ad_name: l.adName ?? null,
        campaign_id: l.campaignId ?? null,
        campaign_name: l.campaignName ?? null,
        full_name: l.fullName || "",
        encrypted_contact_payload: l.encryptedContactPayload || "",
        contact_preview: l.contactPreview ?? {},
        answers: l.answers ?? [],
        marketing_consent_granted: Boolean(l.marketingConsentGranted),
        status: l.status || "new",
        customer_id: l.customerId ?? null,
        order_number: l.orderNumber ?? null,
        created_at: l.createdAt,
        updated_at: l.updatedAt,
      })),
      "user_id,leadgen_id",
    );
  }

  // Sync utility templates
  for (const uid of changedUsers(before.utilityTemplates, after.utilityTemplates)) {
    const items = after.utilityTemplates[uid] ?? [];
    await upsert(
      "meta_utility_templates",
      items.map((t) => ({
        id: t.id,
        user_id: uid,
        page_id: t.pageId,
        name: t.name,
        language: t.language || "en_US",
        category: t.category || "UTILITY",
        status: t.status || "PENDING",
        body_text: t.bodyText,
        example_values: t.exampleValues ?? [],
        button_label: t.buttonLabel ?? null,
        button_url_pattern: t.buttonUrlPattern ?? null,
        meta_template_id: t.metaTemplateId ?? null,
        rejection_reason: t.rejectionReason ?? null,
        source: t.source || "custom",
        created_at: t.createdAt,
        updated_at: t.updatedAt,
      })),
      "user_id,page_id,name,language",
    );
  }

  // Sync notification rules
  for (const uid of changedUsers(before.notificationRules, after.notificationRules)) {
    const items = after.notificationRules[uid] ?? [];
    await upsert(
      "meta_notification_rules",
      items.map((r) => ({
        id: r.id,
        user_id: uid,
        trigger: r.trigger,
        provider: r.provider,
        template_name: r.templateName,
        enabled: Boolean(r.enabled),
        require_explicit_consent: r.requireExplicitConsent !== false,
        updated_at: r.updatedAt,
      })),
      "user_id,trigger,provider",
    );
  }

  // Sync consent records
  for (const uid of changedUsers(before.consents, after.consents)) {
    const items = after.consents[uid] ?? [];
    await upsert(
      "meta_consent_records",
      items.map((c) => ({
        id: c.id,
        user_id: uid,
        channel: c.channel,
        contact_key: c.contactKey,
        purpose: c.purpose,
        source: c.source || "",
        granted: Boolean(c.granted),
        opted_out_at: c.optedOutAt ?? null,
        updated_at: c.updatedAt,
      })),
      "user_id,channel,contact_key,purpose",
    );
  }

  // Sync insight snapshots
  for (const uid of changedUsers(before.insightSnapshots, after.insightSnapshots)) {
    const items = after.insightSnapshots[uid] ?? [];
    await upsert(
      "meta_insight_snapshots",
      items.map((s) => {
        const sr = s as unknown as Record<string, unknown>;
        return {
          id: String(sr["id"] ?? `${uid}:${sr["platform"]}:${sr["assetId"]}:${sr["metricKey"]}`),
          user_id: uid,
          platform: String(sr["platform"] ?? "instagram"),
          asset_id: String(sr["assetId"] ?? ""),
          metric_key: String(sr["metricKey"] ?? ""),
          payload: s,
          fetched_at: String(sr["fetchedAt"] ?? new Date().toISOString()),
          updated_at: new Date().toISOString(),
        };
      }),
      "id",
    );
  }

  // Sync ad hierarchy in parent -> child FK order
  for (const uid of changedUsers(before.adAccounts, after.adAccounts)) {
    const items = after.adAccounts[uid] ?? [];
    await upsert("meta_ad_accounts", items.map(toAdAccountDbRow), "user_id,ad_account_id");
    const keepIds = new Set(items.map((x) => x.adAccountId));
    const removed = (before.adAccounts[uid] ?? [])
      .filter((x) => !keepIds.has(x.adAccountId))
      .map((x) => x.adAccountId);
    if (removed.length > 0) {
      await client
        .from("meta_ad_accounts")
        .delete()
        .eq("user_id", uid)
        .in("ad_account_id", removed);
    }
  }

  for (const uid of changedUsers(before.adCampaigns, after.adCampaigns)) {
    const items = after.adCampaigns[uid] ?? [];
    await upsert(
      "meta_ad_campaigns",
      items.map((c) => ({
        id: c.id,
        user_id: uid,
        ad_account_id: c.adAccountId,
        page_id: c.pageId,
        meta_campaign_id: c.metaCampaignId ?? null,
        name: c.name,
        objective: c.objective,
        special_ad_categories: c.specialAdCategories ?? [],
        daily_budget_minor: c.dailyBudgetMinor ?? 0,
        currency: c.currency || "NGN",
        status: c.status || "PAUSED",
        spend_minor: c.spendMinor ?? 0,
        impressions: c.impressions ?? 0,
        clicks: c.clicks ?? 0,
        created_at: c.createdAt,
        updated_at: c.updatedAt,
      })),
      "id",
    );
  }

  for (const uid of changedUsers(before.adSets, after.adSets)) {
    const items = after.adSets[uid] ?? [];
    await upsert(
      "meta_ad_sets",
      items.map((s) => ({
        id: s.id,
        user_id: uid,
        campaign_id: s.campaignId,
        ad_account_id: s.adAccountId,
        meta_ad_set_id: s.metaAdSetId ?? null,
        name: s.name,
        daily_budget_minor: s.dailyBudgetMinor ?? 0,
        optimization_goal: s.optimizationGoal || "CONVERSATIONS",
        billing_event: s.billingEvent || "IMPRESSIONS",
        targeting_summary: s.targetingSummary || "",
        status: s.status || "PAUSED",
        created_at: s.createdAt,
        updated_at: s.updatedAt,
      })),
      "id",
    );
  }

  for (const uid of changedUsers(before.ads, after.ads)) {
    const items = after.ads[uid] ?? [];
    await upsert(
      "meta_ads",
      items.map((a) => ({
        id: a.id,
        user_id: uid,
        ad_set_id: a.adSetId,
        campaign_id: a.campaignId,
        ad_account_id: a.adAccountId,
        page_id: a.pageId,
        instagram_actor_id: a.instagramActorId ?? null,
        meta_ad_id: a.metaAdId ?? null,
        name: a.name,
        headline: a.headline || "",
        primary_text: a.primaryText || "",
        destination_url: a.destinationUrl || "",
        media_url: a.mediaUrl ?? null,
        partnership_content_id: a.partnershipContentId ?? null,
        status: a.status || "PAUSED",
        created_at: a.createdAt,
        updated_at: a.updatedAt,
      })),
      "id",
    );
  }

  for (const uid of changedUsers(before.adActions, after.adActions)) {
    const items = after.adActions[uid] ?? [];
    await upsert(
      "meta_ad_actions",
      items.map((a) => ({
        id: a.id,
        user_id: uid,
        actor_id: a.actorId,
        actor_email: a.actorEmail || "",
        ad_account_id: a.adAccountId,
        entity_type: a.entityType,
        entity_id: a.entityId,
        action: a.action,
        before_state: a.beforeState ?? {},
        after_state: a.afterState ?? {},
        confirmed_spend_modal: Boolean(a.confirmedSpendModal),
        created_at: a.createdAt,
      })),
      "id",
    );
  }

  // Sync partnership grants
  for (const uid of changedUsers(before.partnershipGrants, after.partnershipGrants)) {
    const items = after.partnershipGrants[uid] ?? [];
    await upsert(
      "meta_partnership_grants",
      items.map((g) => ({
        id: g.id,
        user_id: uid,
        brand_page_id: g.brandPageId,
        brand_page_name: g.brandPageName || "",
        creator_handle: g.creatorHandle || "",
        creator_id: g.creatorId || "",
        content_id: g.contentId,
        permalink_url: g.permalinkUrl ?? null,
        caption_preview: g.captionPreview || "",
        allowlist_status: g.allowlistStatus || "not_allowlisted",
        grant_status: g.grantStatus || "pending",
        requested_at: g.requestedAt,
        updated_at: g.updatedAt,
      })),
      "user_id,brand_page_id,content_id",
    );
  }

  // Sync conversion configs & outbox
  for (const uid of changedUsers(before.conversionConfigs, after.conversionConfigs)) {
    const c = after.conversionConfigs[uid];
    if (!c) continue;
    await upsert(
      "meta_conversion_configs",
      [
        {
          id: scopeUserDbId(uid, c.id),
          user_id: uid,
          page_id: c.pageId,
          instagram_account_id: c.instagramAccountId,
          dataset_id: c.datasetId,
          test_event_code: c.testEventCode ?? null,
          test_mode: c.testMode !== false,
          enabled: Boolean(c.enabled),
          lawful_consent_basis_confirmed: Boolean(c.lawfulConsentBasisConfirmed),
          mappings: c.mappings ?? {},
          updated_at: c.updatedAt,
        },
      ],
      "user_id",
    );
  }

  for (const uid of changedUsers(before.conversionOutbox, after.conversionOutbox)) {
    const items = after.conversionOutbox[uid] ?? [];
    await upsert(
      "meta_conversion_outbox",
      items.map((o) => ({
        id: o.id,
        user_id: uid,
        event_id: o.eventId,
        event_name: o.eventName,
        order_id: o.orderId ?? null,
        order_number: o.orderNumber ?? null,
        dataset_id: o.datasetId,
        page_id: o.pageId,
        psid_or_igsid_masked: o.psidOrIgSidMasked || "",
        value_ngn: o.valueNgn ?? null,
        currency: o.currency || "NGN",
        test_mode: o.testMode !== false,
        status: o.status || "queued",
        attempts: o.attempts ?? 0,
        last_error: o.lastError ?? null,
        fbtrace_id: o.fbtraceId ?? null,
        created_at: o.createdAt,
        updated_at: o.updatedAt,
      })),
      "user_id,event_id",
    );
  }

  // Sync global tables (deletion requests, approval registry, rate limits)
  if (JSON.stringify(before.deletionRequests) !== JSON.stringify(after.deletionRequests)) {
    await upsert(
      "meta_deletion_requests",
      after.deletionRequests.map((d) => ({
        id: d.id,
        confirmation_code: d.confirmationCode,
        meta_user_id: d.metaUserId,
        user_id: d.userId ?? null,
        source: d.source,
        status: d.status,
        purged_domains: d.purgedDomains ?? [],
        created_at: d.createdAt,
        completed_at: d.completedAt ?? null,
      })),
      "confirmation_code",
    );
  }

  if (JSON.stringify(before.approvalRegistry) !== JSON.stringify(after.approvalRegistry)) {
    const changed = Object.values(after.approvalRegistry).filter(
      (e) => JSON.stringify(before.approvalRegistry[e.capabilityCode]) !== JSON.stringify(e),
    );
    await upsert(
      "meta_approval_registry",
      changed.map((e) => ({
        capability_code: e.capabilityCode,
        capability_index: e.index,
        code_review_status: e.codeReviewStatus,
        external_meta_status: e.externalMetaStatus,
        sanitized_test_asset_alias: e.sanitizedTestAssetAlias,
        build_sha: e.buildSha,
        ui_verified: Boolean(e.uiVerified),
        server_gate_verified: Boolean(e.serverGateVerified),
        positive_test_passed: Boolean(e.positiveTestPassed),
        negative_test_passed: Boolean(e.negativeTestPassed),
        evidence_ready: Boolean(e.evidenceReady),
        reviewer_notes: e.reviewerNotes,
        updated_at: e.updatedAt,
      })),
      "capability_code",
    );
  }

  if (JSON.stringify(before.rateLimitSnapshot) !== JSON.stringify(after.rateLimitSnapshot)) {
    await pgSaveRateLimitSnapshot(after.rateLimitSnapshot).catch(() => false);
  }

  return { handled: true, syncedRows, tableCounts, errors };
}

export async function pgUpsertAdReportingSnapshot(
  userId: string,
  snapshot: MetaAdReportingSnapshotRecord,
): Promise<boolean> {
  const client = await pgMeta("meta_insight_snapshots", userId);
  if (!client) return false;
  const metricKey = `ads_report:${snapshot.level}:${snapshot.dateStart}:${snapshot.dateEnd}:${snapshot.attributionKey}`;
  const { error } = await client.from("meta_insight_snapshots").upsert(
    {
      id: snapshot.id,
      user_id: userId,
      platform: "meta_ads",
      asset_id: snapshot.adAccountId,
      metric_key: metricKey,
      payload: snapshot,
      fetched_at: snapshot.syncedAt,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "id" },
  );
  if (error) throw new Error(error.message);
  return true;
}

export async function pgListAdReportingSnapshots(
  userId: string,
  adAccountId?: string,
): Promise<{ handled: boolean; items: MetaAdReportingSnapshotRecord[] }> {
  const client = await pgMeta("meta_insight_snapshots", userId);
  if (!client) return { handled: false, items: [] };
  let query = client
    .from("meta_insight_snapshots")
    .select("payload,fetched_at")
    .eq("user_id", userId)
    .eq("platform", "meta_ads")
    .order("fetched_at", { ascending: false })
    .limit(120);
  if (adAccountId) {
    query = query.eq("asset_id", adAccountId);
  }
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return {
    handled: true,
    items: (data ?? [])
      .map((r) => r["payload"] as MetaAdReportingSnapshotRecord | null)
      .filter((x): x is MetaAdReportingSnapshotRecord => Boolean(x && x.id)),
  };
}

export async function pgUpsertUtilityDispatch(
  userId: string,
  record: MessengerUtilityDispatchRecord,
): Promise<boolean> {
  const client = await pgMeta("meta_insight_snapshots", userId);
  if (!client) return false;
  const { error } = await client.from("meta_insight_snapshots").upsert(
    {
      id: record.id,
      user_id: userId,
      platform: "meta_utility_dispatch",
      asset_id: record.pageId,
      metric_key: record.providerMessageId || record.id,
      payload: record,
      fetched_at: record.createdAt,
      updated_at: record.updatedAt,
    },
    { onConflict: "id" },
  );
  if (error) throw new Error(error.message);
  return true;
}

export async function pgListUtilityDispatches(
  userId: string,
): Promise<{ handled: boolean; items: MessengerUtilityDispatchRecord[] }> {
  const client = await pgMeta("meta_insight_snapshots", userId);
  if (!client) return { handled: false, items: [] };
  const { data, error } = await client
    .from("meta_insight_snapshots")
    .select("payload,fetched_at")
    .eq("user_id", userId)
    .eq("platform", "meta_utility_dispatch")
    .order("fetched_at", { ascending: false })
    .limit(200);
  if (error) throw new Error(error.message);
  return {
    handled: true,
    items: (data ?? [])
      .map((r) => r["payload"] as MessengerUtilityDispatchRecord | null)
      .filter((x): x is MessengerUtilityDispatchRecord => Boolean(x && x.id)),
  };
}

export async function pgSaveUtilityPolicyDecision(
  userId: string,
  decision: MessengerUtilityPolicyDecisionRecord,
): Promise<boolean> {
  const client = await pgMeta("meta_insight_snapshots", userId);
  if (!client) return false;
  const { error } = await client.from("meta_insight_snapshots").upsert(
    {
      id: decision.id,
      user_id: userId,
      platform: "meta_utility_policy",
      asset_id: decision.pageId || "unlinked_page",
      metric_key: decision.outcome,
      payload: decision,
      fetched_at: decision.timestamp,
      updated_at: decision.timestamp,
    },
    { onConflict: "id" },
  );
  if (error) throw new Error(error.message);
  return true;
}

export async function pgListUtilityPolicyDecisions(
  userId: string,
): Promise<{ handled: boolean; items: MessengerUtilityPolicyDecisionRecord[] }> {
  const client = await pgMeta("meta_insight_snapshots", userId);
  if (!client) return { handled: false, items: [] };
  const { data, error } = await client
    .from("meta_insight_snapshots")
    .select("payload,fetched_at")
    .eq("user_id", userId)
    .eq("platform", "meta_utility_policy")
    .order("fetched_at", { ascending: false })
    .limit(200);
  if (error) throw new Error(error.message);
  return {
    handled: true,
    items: (data ?? [])
      .map((r) => r["payload"] as MessengerUtilityPolicyDecisionRecord | null)
      .filter((x): x is MessengerUtilityPolicyDecisionRecord => Boolean(x && x.id)),
  };
}

export async function pgSaveUtilitySyncMeta(
  userId: string,
  pageId: string,
  meta: {
    syncedAt: string;
    qualityByTemplateId?: Record<string, string> | undefined;
  },
): Promise<boolean> {
  const client = await pgMeta("meta_insight_snapshots", userId);
  if (!client) return false;
  const { error } = await client.from("meta_insight_snapshots").upsert(
    {
      id: `mut_sync_${userId}_${pageId}`,
      user_id: userId,
      platform: "meta_utility_sync",
      asset_id: pageId,
      metric_key: "last_sync",
      payload: meta,
      fetched_at: meta.syncedAt,
      updated_at: meta.syncedAt,
    },
    { onConflict: "id" },
  );
  if (error) throw new Error(error.message);
  return true;
}

export async function pgListUtilitySyncMeta(userId: string): Promise<{
  handled: boolean;
  byPageId: Record<
    string,
    { syncedAt: string; qualityByTemplateId?: Record<string, string> | undefined }
  >;
}> {
  const client = await pgMeta("meta_insight_snapshots", userId);
  if (!client) return { handled: false, byPageId: {} };
  const { data, error } = await client
    .from("meta_insight_snapshots")
    .select("asset_id,payload")
    .eq("user_id", userId)
    .eq("platform", "meta_utility_sync");
  if (error) throw new Error(error.message);
  const byPageId: Record<
    string,
    { syncedAt: string; qualityByTemplateId?: Record<string, string> | undefined }
  > = {};
  for (const row of data ?? []) {
    const assetId = String(row["asset_id"] ?? "");
    const payload = row["payload"] as
      { syncedAt?: string; qualityByTemplateId?: Record<string, string> } | null | undefined;
    if (assetId && payload?.syncedAt) {
      byPageId[assetId] = {
        syncedAt: payload.syncedAt,
        ...(payload.qualityByTemplateId
          ? { qualityByTemplateId: payload.qualityByTemplateId }
          : {}),
      };
    }
  }
  return { handled: true, byPageId };
}
