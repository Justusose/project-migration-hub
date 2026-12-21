import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";
import type { MetaChannelCapabilitySnapshot } from "../lib/meta-permissions";
import { clearMfaSecurityForTests } from "./mfa-assurance.server";
import {
  DEFAULT_CUSTOMER_ASSET_ID,
  buildCustomerIdentityKey,
  customerProviderDisplayName,
  maskProviderScopedId,
  normalizeComparableDisplayName,
  normalizeComparableHandle,
  normalizeCustomerAssetId,
  normalizeCustomerProvider,
  normalizeProviderScopedId,
  type CustomerIdentityProvider,
  type CustomerIdentityRecord,
  type CustomerIdentityResolution,
  type RedactedCustomerIdentityCandidate,
} from "../lib/customer-identity";
import {
  extractStoreSlugFromHost,
  normalizeStorefrontThemeConfig,
  normalizeStorefrontTrustConfig,
  sanitizePublicPixels,
  type AbandonedBagRecord,
  type ChannelHealthStatus,
  type InboxDeliveryStatus,
  type InboxMessageDelivery,
  type InboxQuickReply,
  type InboxStaffMember,
  type InboxSuggestedReply,
  type InboxThreadMeta,
  type InboxWhisperNote,
  type OrderPipelineRecord,
  type PaymentRecord,
  type PendingStorefrontInquiry,
  type PendingStorefrontOrder,
  type StorefrontAnalyticsDailyBucket,
  type StorefrontAnalyticsEventType,
  type StorefrontSnapshot,
  type TenantInboxWorkspacePublic,
  type TenantOrdersWorkspace,
  type TenantPaymentsWorkspace,
  type TenantSettingsWorkspace,
  type TenantStorefrontAnalytics,
} from "../lib/storefront-types";
import { createTimelineEvent } from "../lib/orders-pipeline";
import {
  buildAutomaticReceiptMessage,
  computeSettlementStatus,
  computeSharedFeeSplit,
  matchPaymentStatus,
} from "../lib/payments-ledger";
import {
  createStarterFollowUpRules,
  createStarterSampleDrafts,
  FollowUpSchedulePolicySchema,
  type TenantCustomersWorkspace,
  type TenantFollowUpsWorkspace,
} from "../lib/customers-followups";
import type { TenantCatalogWorkspace } from "../lib/catalog";
import type { TenantInsightsWorkspace } from "../lib/insights";
import type { SocialLeadRecord, TenantSocialLeadsWorkspace } from "../lib/social-leads";
import type { TenantSocialContentWorkspace } from "../lib/social-content";
import { getUnifiedPlanSpec, normalizePlanId } from "../lib/plans";
import { getDynamicPlanSpec } from "./enterprise-store.server";
import { isStrictPostgresRequired, PostgresRequiredError } from "./postgres-db.server";
import {
  pgHydrateStoreSnapshot,
  pgPersistStoreSnapshotDiff,
  type SnapshotDeps,
} from "./storefront-pg-snapshot.server";
import {
  ChannelAssetConflictError,
  pgAckPendingItemsForUser,
  pgAddPendingInquiry,
  deriveImmutableCustomerIdentityId,
  pgAddPendingOrder,
  pgAppendSocialLead,
  pgBindConversationToIdentity,
  pgDeleteAllTenantDataTx,
  pgFindActiveChannelRow,
  pgFindConversationIdByIdentity,
  pgFindPaymentKeyByReference,
  pgFindStorefrontByPhoneTail,
  pgFindStorefrontSlugByCustomDomain,
  pgGetAbandonedBags,
  pgGetCatalogWorkspace,
  pgGetCustomerIdentityById,
  pgGetCustomersWorkspace,
  pgGetFollowUpsWorkspace,
  pgGetInboxWorkspace,
  pgGetInsightsWorkspace,
  pgGetMediaAssetMeta,
  pgGetNextOrderNumber,
  pgGetOrdersWorkspace,
  pgGetPaymentsWorkspace,
  pgGetPendingItemsForUser,
  pgGetPendingOrderByNumber,
  pgGetPendingOrderByReference,
  pgGetSettingsWorkspace,
  pgGetSocialContentWorkspace,
  pgGetSocialLeadsWorkspace,
  pgGetStorefrontAnalytics,
  pgGetStorefrontBySlug,
  pgGetStorefrontByUserId,
  pgGetTenantChannels,
  pgGetThreadMetaByConversation,
  pgIncrementStorefrontCouponUsage,
  pgIncrementSuppressedNoise,
  pgListCustomerIdentities,
  pgMarkMatchingAbandonedBagRecovered,
  pgRecordAnalyticsEvent,
  pgRecordCheckoutBundleTx,
  pgSaveCustomerIdentity,
  pgSaveInboxStaff,
  pgSaveMediaAssetMeta,
  pgSaveQuickReplies,
  pgSaveSuggestedReply,
  pgSaveTenantChannels,
  pgSyncCatalogWorkspace,
  pgSyncCustomersWorkspace,
  pgSyncFollowUpsWorkspace,
  pgSyncOrdersWorkspace,
  pgSyncPaymentsWorkspace,
  pgSyncSocialContentWorkspace,
  pgSyncSocialLeadsWorkspace,
  pgUpdateAbandonedBagStatus,
  pgUpdateInsightsWorkspace,
  pgUpdateSettingsWorkspace,
  pgUpdateStorefrontPhone,
  pgUpdateThreadMeta,
  pgUpsertAbandonedBag,
  pgUpsertStorefront,
} from "./storefront-pg-repo.server";

export { ChannelAssetConflictError };

export interface TenantWhatsAppChannel {
  connected: boolean;
  connectionMode?: "oauth" | "easy" | "manual" | undefined;
  phoneNumberId: string;
  wabaId?: string | undefined;
  businessId?: string | undefined;
  appId?: string | undefined;
  configId?: string | undefined;
  tokenType?: "system_user_token" | "meta_user_token" | undefined;
  coexistenceMode?: boolean | undefined;
  displayPhone: string;
  accessToken?: string | undefined;
  verifyToken?: string | undefined;
  appSecret?: string | undefined;
  lastHealthCheck?: ChannelHealthStatus | undefined;
  capabilitiesSnapshot?: MetaChannelCapabilitySnapshot | undefined;
  tokenDecryptFailed?: boolean | undefined;
  updatedAt: string;
}

export interface InstagramConnectionHistoryEntry {
  authProvider: "meta" | "instagram_login";
  accountId: string;
  handle: string;
  linkedPageId?: string | undefined;
  linkedPageName?: string | undefined;
  connectedAt: string;
  replacedAt?: string | undefined;
  reason?: string | undefined;
}

export interface TenantInstagramChannel {
  connected: boolean;
  connectionMode?: "oauth" | "easy" | "manual" | undefined;
  authProvider?: "meta" | "instagram_login" | undefined;
  accountId: string;
  handle: string;
  linkedPageId?: string | undefined;
  linkedPageName?: string | undefined;
  appId?: string | undefined;
  configId?: string | undefined;
  tokenType?:
    | "facebook_page_token"
    | "meta_user_token"
    | "system_user_token"
    | "instagram_user_token"
    | undefined;
  tokenRef?: string | undefined;
  grantedScopes?: string[] | undefined;
  tokenExpiresAt?: string | undefined;
  lastTokenRefreshAt?: string | undefined;
  connectionHistory?: InstagramConnectionHistoryEntry[] | undefined;
  accessToken?: string | undefined;
  verifyToken?: string | undefined;
  appSecret?: string | undefined;
  lastHealthCheck?: ChannelHealthStatus | undefined;
  capabilitiesSnapshot?: MetaChannelCapabilitySnapshot | undefined;
  tokenDecryptFailed?: boolean | undefined;
  updatedAt: string;
}

export function computeInstagramTokenRef(
  accessToken?: string | null,
  provider: "meta" | "instagram_login" = "meta",
): string | undefined {
  const clean = (accessToken || "").trim();
  if (!clean) return undefined;
  const prefix = provider === "instagram_login" ? "ig_dir" : "ig_fb";
  const digest = createHash("sha256").update(clean).digest("hex").slice(0, 8);
  return `${prefix}_${digest}`;
}

export function getInstagramGraphApiBase(
  ig?: Pick<TenantInstagramChannel, "authProvider"> | null,
): string {
  return ig?.authProvider === "instagram_login"
    ? "https://graph.instagram.com/v21.0"
    : "https://graph.facebook.com/v21.0";
}

export interface TenantFacebookChannel {
  connected: boolean;
  connectionMode?: "oauth" | "easy" | "manual" | undefined;
  pageId: string;
  pageName: string;
  appId?: string | undefined;
  configId?: string | undefined;
  businessId?: string | undefined;
  tokenType?: "facebook_page_token" | "system_user_token" | "meta_user_token" | undefined;
  accessToken?: string | undefined;
  verifyToken?: string | undefined;
  appSecret?: string | undefined;
  lastHealthCheck?: ChannelHealthStatus | undefined;
  capabilitiesSnapshot?: MetaChannelCapabilitySnapshot | undefined;
  tokenDecryptFailed?: boolean | undefined;
  updatedAt: string;
}

export interface TenantTikTokChannel {
  connected: boolean;
  connectionMode?: "oauth" | "easy" | "manual" | undefined;
  accountType?: "business" | undefined;
  authMode?: "account_holder" | "advertiser" | undefined;
  apiMode?: "business_v1_3" | undefined;
  openId: string;
  advertiserIds?: string[] | undefined;
  unionId?: string | undefined;
  displayName: string;
  username?: string | undefined;
  avatarUrl?: string | undefined;
  bioDescription?: string | undefined;
  profileDeepLink?: string | undefined;
  isVerified?: boolean | undefined;
  stats?:
    | {
        followerCount?: number | undefined;
        followingCount?: number | undefined;
        likesCount?: number | undefined;
        videoCount?: number | undefined;
      }
    | undefined;
  scopes?: string[] | undefined;
  accessToken?: string | undefined;
  refreshToken?: string | undefined;
  tokenExpiresAt?: string | undefined;
  refreshExpiresAt?: string | undefined;
  tokenDecryptFailed?: boolean | undefined;
  lastHealthCheck?: ChannelHealthStatus | undefined;
  updatedAt: string;
}

export interface TenantSocialChannels {
  userId: string;
  metaUserId?: string | undefined;
  tiktok?: TenantTikTokChannel | undefined;
  tiktokBusiness?: TenantTikTokChannel | undefined;
  whatsapp?: TenantWhatsAppChannel | undefined;
  instagram?: TenantInstagramChannel | undefined;
  facebook?: TenantFacebookChannel | undefined;
  /** @deprecated Legacy pre-v3 name-keyed map kept read-only for migration compatibility. */
  externalContacts?: Record<string, string> | undefined;
  /** Immutable customer identities keyed strictly by opaque `cid_*` ID (never display name). */
  customerIdentities?: Record<string, CustomerIdentityRecord> | undefined;
}

export function getTenantBusinessTikTok(
  ch?: TenantSocialChannels | null,
): TenantTikTokChannel | undefined {
  if (
    ch?.tiktokBusiness &&
    (ch.tiktokBusiness.accountType === "business" || ch.tiktokBusiness.apiMode === "business_v1_3")
  ) {
    return ch.tiktokBusiness;
  }
  if (
    ch?.tiktok &&
    (ch.tiktok.accountType === "business" || ch.tiktok.apiMode === "business_v1_3")
  ) {
    return ch.tiktok;
  }
  return undefined;
}

export interface StoredInboxMediaMeta {
  id: string;
  userId: string;
  mimeType: string;
  sizeBytes: number;
  storageKey: string;
  createdAt: string;
}

export interface StoredCatalogMediaMeta {
  id: string;
  userId: string;
  kind: "image" | "video";
  mimeType: string;
  sizeBytes: number;
  storageKey: string;
  createdAt: string;
}

export interface StoredWorkspaceControlSnapshot {
  userId: string;
  plan: "free" | "starter" | "growth" | "pro";
  status: "active" | "suspended";
  bonus_ad_days: number;
  admin_notes: string;
  updatedAt: string;
}

export interface StoredAdminAuditEntry {
  id: string;
  admin_id: string;
  admin_email?: string | undefined;
  action: string;
  target_type: string;
  target_id: string;
  details: string;
  created_at: string;
}

export interface StoreDataFile {
  storefronts: Record<string, StorefrontSnapshot>;
  orders: PendingStorefrontOrder[];
  inquiries: PendingStorefrontInquiry[];
  channels: Record<string, TenantSocialChannels>;
  inboxWorkspaces: Record<string, TenantInboxWorkspacePublic>;
  settingsWorkspaces: Record<string, TenantSettingsWorkspace>;
  ordersWorkspaces: Record<string, TenantOrdersWorkspace>;
  paymentWorkspaces: Record<string, TenantPaymentsWorkspace>;
  customerWorkspaces: Record<string, TenantCustomersWorkspace>;
  followUpsWorkspaces: Record<string, TenantFollowUpsWorkspace>;
  catalogWorkspaces: Record<string, TenantCatalogWorkspace>;
  insightsWorkspaces: Record<string, TenantInsightsWorkspace>;
  socialLeadsWorkspaces: Record<string, TenantSocialLeadsWorkspace>;
  socialContentWorkspaces: Record<string, TenantSocialContentWorkspace>;
  analyticsWorkspaces: Record<string, TenantStorefrontAnalytics>;
  abandonedBags: Record<string, AbandonedBagRecord[]>;
  mediaIndex: Record<string, StoredInboxMediaMeta>;
  catalogMediaIndex: Record<string, StoredCatalogMediaMeta>;
  workspaceControlsSnapshots: Record<string, StoredWorkspaceControlSnapshot>;
  adminAuditFallback: StoredAdminAuditEntry[];
}

const STORAGE_BUCKET = "oja-storefronts";

const IS_VERCEL = Boolean(process.env["VERCEL"]);
const VITEST_WORKER =
  process.env["VITEST"] === "true"
    ? `${process.pid}-${process.env["VITEST_WORKER_ID"] || process.env["VITEST_POOL_ID"] || "0"}`
    : "";
const DATA_DIR = VITEST_WORKER
  ? path.resolve(os.tmpdir(), `oja-vitest-${VITEST_WORKER}`)
  : IS_VERCEL
    ? path.resolve(os.tmpdir(), "oja-data")
    : path.resolve(process.cwd(), ".oja-data");
const DATA_FILE = path.resolve(DATA_DIR, "storefronts.json");

function assertConfinedDataPath(target: string): void {
  if (!target.startsWith(DATA_DIR + path.sep)) {
    throw new Error("Invalid data path outside oja-data");
  }
}

export function getSupabaseAdminConfig(): { url: string; serviceKey: string } | null {
  const serviceKey = process.env["SUPABASE_SERVICE_ROLE_KEY"]?.trim();
  const url =
    process.env["SUPABASE_URL"]?.trim() ||
    process.env["VITE_SUPABASE_URL"]?.trim() ||
    "";
  if (!url || !serviceKey) return null;
  return { url, serviceKey };
}

export function getSupabaseAdminClient() {
  const cfg = getSupabaseAdminConfig();
  if (!cfg) return null;
  return createClient(cfg.url, cfg.serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: (input, init) => fetch(input, { ...init, cache: "no-store" }),
    },
  });
}

let bucketReady = false;

async function ensureStorageBucket(
  client: NonNullable<ReturnType<typeof getSupabaseAdminClient>>,
): Promise<void> {
  if (bucketReady) return;
  const { error: getErr } = await client.storage.getBucket(STORAGE_BUCKET);
  if (!getErr) {
    bucketReady = true;
    return;
  }
  const { error: createErr } = await client.storage.createBucket(STORAGE_BUCKET, {
    public: false,
  });
  if (!createErr || /already exists/i.test(createErr.message)) {
    bucketReady = true;
    return;
  }
  throw new Error(`Supabase Storage bucket error: ${createErr.message}`);
}

function normalizeStoreData(parsed: Partial<StoreDataFile>): StoreDataFile {
  return {
    storefronts:
      parsed.storefronts && typeof parsed.storefronts === "object" ? parsed.storefronts : {},
    orders: Array.isArray(parsed.orders) ? parsed.orders : [],
    inquiries: Array.isArray(parsed.inquiries) ? parsed.inquiries : [],
    channels: parsed.channels && typeof parsed.channels === "object" ? parsed.channels : {},
    inboxWorkspaces:
      parsed.inboxWorkspaces && typeof parsed.inboxWorkspaces === "object"
        ? parsed.inboxWorkspaces
        : {},
    settingsWorkspaces:
      parsed.settingsWorkspaces && typeof parsed.settingsWorkspaces === "object"
        ? parsed.settingsWorkspaces
        : {},
    ordersWorkspaces:
      parsed.ordersWorkspaces && typeof parsed.ordersWorkspaces === "object"
        ? parsed.ordersWorkspaces
        : {},
    paymentWorkspaces:
      parsed.paymentWorkspaces && typeof parsed.paymentWorkspaces === "object"
        ? parsed.paymentWorkspaces
        : {},
    customerWorkspaces:
      parsed.customerWorkspaces && typeof parsed.customerWorkspaces === "object"
        ? parsed.customerWorkspaces
        : {},
    followUpsWorkspaces:
      parsed.followUpsWorkspaces && typeof parsed.followUpsWorkspaces === "object"
        ? parsed.followUpsWorkspaces
        : {},
    catalogWorkspaces:
      parsed.catalogWorkspaces && typeof parsed.catalogWorkspaces === "object"
        ? parsed.catalogWorkspaces
        : {},
    insightsWorkspaces:
      parsed.insightsWorkspaces && typeof parsed.insightsWorkspaces === "object"
        ? parsed.insightsWorkspaces
        : {},
    socialLeadsWorkspaces:
      parsed.socialLeadsWorkspaces && typeof parsed.socialLeadsWorkspaces === "object"
        ? parsed.socialLeadsWorkspaces
        : {},
    socialContentWorkspaces:
      parsed.socialContentWorkspaces && typeof parsed.socialContentWorkspaces === "object"
        ? parsed.socialContentWorkspaces
        : {},
    analyticsWorkspaces:
      parsed.analyticsWorkspaces && typeof parsed.analyticsWorkspaces === "object"
        ? parsed.analyticsWorkspaces
        : {},
    abandonedBags:
      parsed.abandonedBags && typeof parsed.abandonedBags === "object" ? parsed.abandonedBags : {},
    mediaIndex: parsed.mediaIndex && typeof parsed.mediaIndex === "object" ? parsed.mediaIndex : {},
    catalogMediaIndex:
      parsed.catalogMediaIndex && typeof parsed.catalogMediaIndex === "object"
        ? parsed.catalogMediaIndex
        : {},
    workspaceControlsSnapshots:
      parsed.workspaceControlsSnapshots && typeof parsed.workspaceControlsSnapshots === "object"
        ? parsed.workspaceControlsSnapshots
        : {},
    adminAuditFallback: Array.isArray(parsed.adminAuditFallback) ? parsed.adminAuditFallback : [],
  };
}

let writeChain: Promise<void> = Promise.resolve();
const STORE_CACHE_TTL_MS = 3000;
let storeCache: { data: StoreDataFile; expiresAt: number } | null = null;
let inflightRead: Promise<StoreDataFile> | null = null;

/**
 * The whole-store snapshot is no longer a JSON blob. In production (strict
 * PostgreSQL mode, always on outside the test runner) it is hydrated from the
 * normalized tables, and writes persist only the changed sections back to them.
 * The local file below exists solely so unit tests can run without a database.
 */
const snapshotBaselines = new WeakMap<StoreDataFile, StoreDataFile>();

function snapshotDeps(): SnapshotDeps {
  return {
    emptyStore: () => normalizeStoreData({}),
    mergeSettings: mergeSettingsWorkspace,
    buildFollowUps: (shopName, existing) => buildDefaultFollowUpsWorkspace(shopName, existing),
  };
}

async function fetchStoreFileDirect(): Promise<StoreDataFile> {
  if (isStrictPostgresRequired()) {
    const data = await pgHydrateStoreSnapshot(snapshotDeps());
    snapshotBaselines.set(data, structuredClone(data));
    return data;
  }
  assertConfinedDataPath(DATA_FILE);
  try {
    const raw = await readFile(DATA_FILE, "utf8");
    const parsed = JSON.parse(raw) as Partial<StoreDataFile>;
    return normalizeStoreData(parsed);
  } catch {
    return normalizeStoreData({});
  }
}

async function readStoreFile(bypassCache = false): Promise<StoreDataFile> {
  const now = Date.now();
  if (!bypassCache && storeCache && now < storeCache.expiresAt) {
    return storeCache.data;
  }
  if (!bypassCache && inflightRead) {
    return inflightRead;
  }
  const loader = fetchStoreFileDirect().then((normalized) => {
    storeCache = { data: normalized, expiresAt: Date.now() + STORE_CACHE_TTL_MS };
    return normalized;
  });
  if (!bypassCache) {
    inflightRead = loader.finally(() => {
      inflightRead = null;
    });
    return inflightRead;
  }
  return loader;
}

async function writeStoreFile(data: StoreDataFile): Promise<void> {
  storeCache = null;
  if (isStrictPostgresRequired()) {
    const baseline = snapshotBaselines.get(data);
    if (!baseline) {
      throw new PostgresRequiredError(
        "tenant_storefronts",
        "store snapshot was not hydrated from PostgreSQL before writing",
      );
    }
    await pgPersistStoreSnapshotDiff(baseline, data, snapshotDeps());
    snapshotBaselines.set(data, structuredClone(data));
    return;
  }
  assertConfinedDataPath(DATA_FILE);
  await mkdir(DATA_DIR, { recursive: true });
  await writeFile(DATA_FILE, JSON.stringify(data, null, 2), "utf8");
  storeCache = { data, expiresAt: Date.now() + STORE_CACHE_TTL_MS };
}

function serialized<T>(fn: () => Promise<T>): Promise<T> {
  const next = writeChain.then(fn, fn);
  writeChain = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

export function isPersistentStorageConfigured(): boolean {
  return !IS_VERCEL || Boolean(getSupabaseAdminConfig());
}

export async function getStorefrontBySlug(slug: string): Promise<StorefrontSnapshot | null> {
  const pg = await pgGetStorefrontBySlug(slug);
  if (pg.handled) return pg.value;
  const data = await readStoreFile();
  return data.storefronts[slug] ?? null;
}

export async function findStorefrontSlugByHost(hostHeader: string): Promise<string | null> {
  const subSlug = extractStoreSlugFromHost(hostHeader);
  if (subSlug) return subSlug;

  const cleanHost =
    (hostHeader || "").split(",")[0]?.trim().toLowerCase().replace(/:\d+$/, "") ?? "";
  if (
    !cleanHost ||
    cleanHost === "localhost" ||
    cleanHost === "127.0.0.1" ||
    cleanHost === "::1" ||
    cleanHost === "[::1]" ||
    cleanHost === "0.0.0.0" ||
    cleanHost.endsWith(".run.app") ||
    cleanHost.endsWith(".lovable.app") ||
    cleanHost.endsWith(".lovableproject.com") ||
    cleanHost.endsWith(".vercel.app")
  ) {
    return null;
  }

  const pg = await pgFindStorefrontSlugByCustomDomain(cleanHost);
  if (pg.handled) return pg.value;

  const data = await readStoreFile();
  const matched = Object.values(data.storefronts).find(
    (s) => s.published && s.customDomain && s.customDomain.trim().toLowerCase() === cleanHost,
  );
  return matched ? matched.slug : null;
}

export async function getStorefrontByUserId(userId: string): Promise<StorefrontSnapshot | null> {
  const pg = await pgGetStorefrontByUserId(userId);
  if (pg.handled) return pg.value;
  const data = await readStoreFile();
  return Object.values(data.storefronts).find((s) => s.userId === userId) ?? null;
}

export async function getStorefrontByPhoneDigits(
  phoneDigits: string,
): Promise<StorefrontSnapshot | null> {
  if (!phoneDigits) return null;
  const tail = phoneDigits.slice(-10);
  const pg = await pgFindStorefrontByPhoneTail(tail);
  if (pg.handled) return pg.value;
  const data = await readStoreFile();
  return (
    Object.values(data.storefronts).find((s) => {
      const digits = s.whatsappPhone.replace(/\D/g, "");
      return digits.length >= 10 && digits.slice(-10) === tail;
    }) ?? null
  );
}

export async function getTenantChannels(
  userId: string,
  options?: { bypassCache?: boolean | undefined },
): Promise<TenantSocialChannels | null> {
  const pgCfg = await pgGetTenantChannels(userId);
  if (pgCfg.handled) {
    const pgRows = await readSocialConnectionsFromPostgres(userId);
    if (!pgRows || pgRows.length === 0) return pgCfg.value;
    return mergeChannelsWithPostgresRows(userId, pgCfg.value, pgRows);
  }
  const bypass = Boolean(options?.bypassCache);
  let stored: TenantSocialChannels | null = null;
  try {
    const data = await readStoreFile(bypass);
    stored = data.channels[userId] ?? null;
  } catch (err) {
    console.error(
      "[storefront-store] channel read failed, falling back to social_connections:",
      err instanceof Error ? err.message : "unknown",
    );
  }
  const pgRows = await readSocialConnectionsFromPostgres(userId);
  if (!pgRows || pgRows.length === 0) return stored;
  return mergeChannelsWithPostgresRows(userId, stored, pgRows);
}

export function upsertTenantChannels(
  userId: string,
  updater: (current: TenantSocialChannels) => TenantSocialChannels,
): Promise<TenantSocialChannels> {
  return serialized(async () => {
    const pgCfg = await pgGetTenantChannels(userId);
    if (pgCfg.handled) {
      const pgRows = await readSocialConnectionsFromPostgres(userId);
      const hydrated =
        pgRows && pgRows.length > 0
          ? mergeChannelsWithPostgresRows(userId, pgCfg.value, pgRows)
          : pgCfg.value;
      const current: TenantSocialChannels = hydrated ?? { userId };
      const next = updater(current);
      const saved = await pgSaveTenantChannels(userId, next, current);
      if (saved) {
        await mirrorSocialConnections(userId, next, current);
        return next;
      }
    }

    let data: StoreDataFile | null = null;
    let storageReadError: unknown = null;
    try {
      data = await readStoreFile(true);
    } catch (err) {
      storageReadError = err;
    }

    const pgRows = await readSocialConnectionsFromPostgres(userId);
    const storedCurrent = data?.channels[userId] ?? null;
    const hydrated =
      pgRows && pgRows.length > 0
        ? mergeChannelsWithPostgresRows(userId, storedCurrent, pgRows)
        : storedCurrent;
    const current: TenantSocialChannels = hydrated ?? { userId };
    const next = updater(current);

    let storageWriteError: unknown = storageReadError;
    if (data) {
      data.channels[userId] = next;
      try {
        await writeStoreFile(data);
        storageWriteError = null;
      } catch (err) {
        storageWriteError = err;
      }
    }

    const mirrored = await mirrorSocialConnections(userId, next, current);
    if (storageWriteError && !mirrored) {
      throw storageWriteError;
    }
    if (storageWriteError) {
      console.error(
        "[storefront-store] Storage sync failed after Postgres social_connections save:",
        storageWriteError instanceof Error ? storageWriteError.message : "unknown",
      );
    }
    return next;
  });
}

export function disconnectMetaOAuthByMetaUserId(metaUserId: string): Promise<string[]> {
  const cleanMetaId = metaUserId.trim();
  if (!cleanMetaId) return Promise.resolve([]);
  return serialized(async () => {
    const data = await readStoreFile(true);
    const now = new Date().toISOString();
    const affectedUserIds: string[] = [];

    for (const [uid, cur] of Object.entries(data.channels)) {
      if ((cur.metaUserId || "").trim() !== cleanMetaId) continue;

      const next: TenantSocialChannels = {
        ...cur,
        metaUserId: undefined,
      };
      if (cur.facebook?.connectionMode === "oauth") {
        next.facebook = {
          ...cur.facebook,
          connected: false,
          accessToken: "",
          lastHealthCheck: {
            status: "disconnected",
            detail: "Disconnected via Meta app deauthorization",
            checkedAt: now,
          },
          updatedAt: now,
        };
      }
      if (
        cur.instagram?.connectionMode === "oauth" &&
        cur.instagram.authProvider !== "instagram_login"
      ) {
        next.instagram = {
          ...cur.instagram,
          connected: false,
          accessToken: "",
          lastHealthCheck: {
            status: "disconnected",
            detail: "Disconnected via Meta app deauthorization",
            checkedAt: now,
          },
          updatedAt: now,
        };
      }
      if (cur.whatsapp?.connectionMode === "oauth") {
        next.whatsapp = {
          ...cur.whatsapp,
          connected: false,
          accessToken: "",
          lastHealthCheck: {
            status: "disconnected",
            detail: "Disconnected via Meta app deauthorization",
            checkedAt: now,
          },
          updatedAt: now,
        };
      }

      data.channels[uid] = next;
      affectedUserIds.push(uid);
    }

    if (affectedUserIds.length > 0) {
      await writeStoreFile(data);
      for (const uid of affectedUserIds) {
        const updatedCh = data.channels[uid];
        if (updatedCh) {
          await mirrorSocialConnections(uid, updatedCh);
        }
      }
    }

    return affectedUserIds;
  });
}

export async function findOtherTenantUsingInstagramAccount(
  accountId: string,
  excludeUserId: string,
): Promise<{ userId: string; handle: string; authProvider: "meta" | "instagram_login" } | null> {
  const cleanId = accountId.trim();
  if (!cleanId) return null;
  const pg = await pgFindActiveChannelRow({
    platform: "instagram",
    accountId: cleanId,
    excludeUserId,
  });
  if (pg.handled) {
    if (!pg.row) return null;
    const meta = (pg.row["metadata"] as Record<string, unknown> | undefined) ?? {};
    return {
      userId: String(pg.row["user_id"]),
      handle: String(pg.row["handle"] ?? meta["handle"] ?? cleanId),
      authProvider:
        pg.row["auth_provider"] === "instagram_login" || meta["authProvider"] === "instagram_login"
          ? "instagram_login"
          : "meta",
    };
  }
  const data = await readStoreFile(true);
  for (const [uid, cur] of Object.entries(data.channels)) {
    if (uid === excludeUserId) continue;
    const ig = cur.instagram;
    if (ig?.connected && (ig.accountId || "").trim() === cleanId) {
      return {
        userId: uid,
        handle: ig.handle || cleanId,
        authProvider: ig.authProvider === "instagram_login" ? "instagram_login" : "meta",
      };
    }
  }
  return null;
}

export async function findOtherTenantUsingFacebookPage(
  pageId: string,
  excludeUserId: string,
): Promise<{ userId: string; pageName: string } | null> {
  const cleanId = pageId.trim();
  if (!cleanId) return null;
  const pg = await pgFindActiveChannelRow({
    platform: "facebook",
    accountId: cleanId,
    excludeUserId,
  });
  if (pg.handled) {
    if (!pg.row) return null;
    const meta = (pg.row["metadata"] as Record<string, unknown> | undefined) ?? {};
    return {
      userId: String(pg.row["user_id"]),
      pageName: String(pg.row["account_name"] ?? pg.row["display_name"] ?? meta["pageName"] ?? cleanId),
    };
  }
  const data = await readStoreFile(true);
  for (const [uid, cur] of Object.entries(data.channels)) {
    if (uid === excludeUserId) continue;
    const fb = cur.facebook;
    if (fb?.connected && (fb.pageId || "").trim() === cleanId) {
      return {
        userId: uid,
        pageName: fb.pageName || cleanId,
      };
    }
  }
  return null;
}

export async function findOtherTenantUsingWhatsAppPhone(
  phoneNumberId: string,
  excludeUserId: string,
): Promise<{ userId: string; displayPhone: string; wabaId?: string | undefined } | null> {
  const cleanId = phoneNumberId.trim();
  if (!cleanId) return null;
  const pg = await pgFindActiveChannelRow({
    platform: "whatsapp",
    accountId: cleanId,
    excludeUserId,
  });
  if (pg.handled) {
    if (!pg.row) return null;
    const waba = pg.row["waba_id"] ? String(pg.row["waba_id"]) : undefined;
    return {
      userId: String(pg.row["user_id"]),
      displayPhone: String(pg.row["display_phone"] ?? pg.row["display_name"] ?? cleanId),
      ...(waba ? { wabaId: waba } : {}),
    };
  }
  const data = await readStoreFile(true);
  for (const [uid, cur] of Object.entries(data.channels)) {
    if (uid === excludeUserId) continue;
    const wa = cur.whatsapp;
    if (wa?.connected && (wa.phoneNumberId || "").trim() === cleanId) {
      return {
        userId: uid,
        displayPhone: wa.displayPhone || cleanId,
        ...(wa.wabaId ? { wabaId: wa.wabaId } : {}),
      };
    }
  }
  return null;
}

export async function findOtherTenantUsingWhatsAppWaba(
  wabaId: string,
  excludeUserId: string,
): Promise<{ userId: string; phoneNumberId: string; displayPhone: string } | null> {
  const cleanWabaId = wabaId.trim();
  if (!cleanWabaId) return null;
  const pg = await pgFindActiveChannelRow({
    platform: "whatsapp",
    wabaId: cleanWabaId,
    excludeUserId,
  });
  if (pg.handled) {
    if (!pg.row) return null;
    const phoneNumberId = String(pg.row["account_id"] ?? "");
    return {
      userId: String(pg.row["user_id"]),
      phoneNumberId,
      displayPhone: String(pg.row["display_phone"] ?? (phoneNumberId || cleanWabaId)),
    };
  }
  const data = await readStoreFile(true);
  for (const [uid, cur] of Object.entries(data.channels)) {
    if (uid === excludeUserId) continue;
    const wa = cur.whatsapp;
    if (wa?.connected && (wa.wabaId || "").trim() === cleanWabaId) {
      return {
        userId: uid,
        phoneNumberId: wa.phoneNumberId || "",
        displayPhone: wa.displayPhone || wa.phoneNumberId || cleanWabaId,
      };
    }
  }
  return null;
}

export async function findOtherTenantUsingTikTokAccount(
  openId: string,
  excludeUserId: string,
): Promise<{ userId: string; displayName: string; username?: string | undefined } | null> {
  const cleanId = openId.trim();
  if (!cleanId) return null;
  let pgHandled = false;
  for (const platform of ["tiktok_business", "tiktok"] as const) {
    const pg = await pgFindActiveChannelRow({
      platform,
      accountId: cleanId,
      excludeUserId,
    });
    if (pg.handled) {
      pgHandled = true;
      if (pg.row) {
        const meta = (pg.row["metadata"] as Record<string, unknown> | undefined) ?? {};
        const handle = String(pg.row["handle"] ?? meta["username"] ?? "").trim();
        return {
          userId: String(pg.row["user_id"]),
          displayName: String(pg.row["account_name"] ?? meta["displayName"] ?? cleanId),
          ...(handle ? { username: handle } : {}),
        };
      }
    }
  }
  if (pgHandled) return null;
  const data = await readStoreFile(true);
  for (const [uid, cur] of Object.entries(data.channels)) {
    if (uid === excludeUserId) continue;
    for (const slot of [cur.tiktokBusiness, cur.tiktok]) {
      if (slot?.connected && (slot.openId || "").trim() === cleanId) {
        return {
          userId: uid,
          displayName: slot.displayName || cleanId,
          ...(slot.username ? { username: slot.username } : {}),
        };
      }
    }
  }
  return null;
}

export function disconnectInstagramByAccountId(
  accountId: string,
  reason = "Disconnected via Direct Instagram Login deauthorization",
): Promise<string[]> {
  const cleanId = accountId.trim();
  if (!cleanId) return Promise.resolve([]);
  return serialized(async () => {
    const data = await readStoreFile(true);
    const now = new Date().toISOString();
    const affectedUserIds: string[] = [];

    for (const [uid, cur] of Object.entries(data.channels)) {
      const ig = cur.instagram;
      if (!ig || (ig.accountId || "").trim() !== cleanId) continue;
      if (ig.authProvider !== "instagram_login") continue;

      const next: TenantSocialChannels = {
        ...cur,
        instagram: {
          ...ig,
          connected: false,
          accessToken: "",
          lastHealthCheck: {
            status: "disconnected",
            detail: reason,
            checkedAt: now,
          },
          ...(ig.capabilitiesSnapshot
            ? {
                capabilitiesSnapshot: {
                  ...ig.capabilitiesSnapshot,
                  tokenStatus: "revoked",
                  lastCheckedAt: now,
                },
              }
            : {}),
          updatedAt: now,
        },
      };

      data.channels[uid] = next;
      affectedUserIds.push(uid);
    }

    if (affectedUserIds.length > 0) {
      await writeStoreFile(data);
      for (const uid of affectedUserIds) {
        const updatedCh = data.channels[uid];
        if (updatedCh) {
          await mirrorSocialConnections(uid, updatedCh);
        }
      }
    }

    return affectedUserIds;
  });
}

type SocialPlatform = "whatsapp" | "instagram" | "facebook" | "tiktok";

function socialConnectionRows(ch: TenantSocialChannels) {
  const rows: Array<{
    user_id: string;
    platform: SocialPlatform;
    account_id: string;
    account_name: string;
    status: string;
    access_token: string | null;
    refresh_token: string | null;
    token_expires_at: string | null;
  }> = [];
  const base = (platform: SocialPlatform, accountId: string, name: string, token?: string) => ({
    user_id: ch.userId,
    platform,
    account_id: accountId,
    account_name: name,
    status: "connected",
    access_token: token || null,
    refresh_token: null as string | null,
    token_expires_at: null as string | null,
  });
  if (ch.whatsapp?.connected)
    rows.push(
      base(
        "whatsapp",
        ch.whatsapp.phoneNumberId,
        ch.whatsapp.displayPhone,
        ch.whatsapp.accessToken,
      ),
    );
  if (ch.instagram?.connected)
    rows.push({
      ...base("instagram", ch.instagram.accountId, ch.instagram.handle, ch.instagram.accessToken),
      token_expires_at: ch.instagram.tokenExpiresAt || null,
    });
  if (ch.facebook?.connected)
    rows.push(base("facebook", ch.facebook.pageId, ch.facebook.pageName, ch.facebook.accessToken));
  const primaryTikTok = getTenantBusinessTikTok(ch);
  if (primaryTikTok?.connected)
    rows.push({
      ...base("tiktok", primaryTikTok.openId, primaryTikTok.displayName, primaryTikTok.accessToken),
      refresh_token: primaryTikTok.refreshToken || null,
      token_expires_at: primaryTikTok.tokenExpiresAt || null,
    });
  return rows;
}

interface SocialConnectionDbRow {
  platform: string;
  account_id: string;
  account_name: string;
  access_token: string | null;
  refresh_token: string | null;
  token_expires_at: string | null;
  status: string;
  updated_at: string;
}

/** Reads durable per-tenant rows from public.social_connections (no cache). */
async function readSocialConnectionsFromPostgres(
  userId: string,
): Promise<SocialConnectionDbRow[] | null> {
  const cfg = getSupabaseAdminConfig();
  if (!cfg) return null;
  try {
    const res = await fetch(
      `${cfg.url}/rest/v1/social_connections?user_id=eq.${encodeURIComponent(userId)}&select=platform,account_id,account_name,access_token,refresh_token,token_expires_at,status,updated_at`,
      {
        headers: {
          apikey: cfg.serviceKey,
          Authorization: `Bearer ${cfg.serviceKey}`,
        },
        cache: "no-store",
      },
    );
    if (!res.ok) return null;
    const rows = (await res.json()) as unknown;
    return Array.isArray(rows) ? (rows as SocialConnectionDbRow[]) : null;
  } catch {
    return null;
  }
}

function mergeChannelsWithPostgresRows(
  userId: string,
  stored: TenantSocialChannels | null,
  rows: SocialConnectionDbRow[],
): TenantSocialChannels | null {
  const activeRows = rows.filter(
    (r) =>
      r &&
      typeof r.platform === "string" &&
      r.status === "connected" &&
      typeof r.account_id === "string" &&
      r.account_id.trim().length > 0,
  );
  if (activeRows.length === 0) return stored;

  const merged: TenantSocialChannels = stored ? { ...stored } : { userId };
  let changed = false;

  for (const row of activeRows) {
    const rowTs = Date.parse(row.updated_at || "") || 0;
    const rowUpdatedAt = row.updated_at || new Date().toISOString();
    const platform = row.platform.toLowerCase();

    if (platform === "instagram") {
      const cur = merged.instagram;
      const curTs = cur?.updatedAt ? Date.parse(cur.updatedAt) || 0 : 0;
      if (
        !cur ||
        (!cur.connected && rowTs >= curTs) ||
        (cur.connected && !cur.accessToken && row.access_token)
      ) {
        const cleanHandle = (row.account_name || "").replace(/^@/, "");
        merged.instagram = {
          ...(cur ?? {}),
          connected: true,
          connectionMode: cur?.connectionMode ?? "oauth",
          accountId: row.account_id,
          handle: cleanHandle || cur?.handle || "",
          accessToken: row.access_token || cur?.accessToken || "",
          ...(row.token_expires_at ? { tokenExpiresAt: row.token_expires_at } : {}),
          updatedAt: rowUpdatedAt,
        };
        changed = true;
      }
    } else if (platform === "facebook") {
      const cur = merged.facebook;
      const curTs = cur?.updatedAt ? Date.parse(cur.updatedAt) || 0 : 0;
      if (
        !cur ||
        (!cur.connected && rowTs >= curTs) ||
        (cur.connected && !cur.accessToken && row.access_token)
      ) {
        merged.facebook = {
          ...(cur ?? {}),
          connected: true,
          connectionMode: cur?.connectionMode ?? "oauth",
          pageId: row.account_id,
          pageName: row.account_name || cur?.pageName || "Facebook Page",
          accessToken: row.access_token || cur?.accessToken || "",
          updatedAt: rowUpdatedAt,
        };
        changed = true;
      }
    } else if (platform === "whatsapp") {
      const cur = merged.whatsapp;
      const curTs = cur?.updatedAt ? Date.parse(cur.updatedAt) || 0 : 0;
      if (
        !cur ||
        (!cur.connected && rowTs >= curTs) ||
        (cur.connected && !cur.accessToken && row.access_token)
      ) {
        merged.whatsapp = {
          ...(cur ?? {}),
          connected: true,
          connectionMode: cur?.connectionMode ?? "oauth",
          phoneNumberId: row.account_id,
          displayPhone: row.account_name || cur?.displayPhone || "",
          accessToken: row.access_token || cur?.accessToken || "",
          updatedAt: rowUpdatedAt,
        };
        changed = true;
      }
    } else if (platform === "tiktok") {
      const cur = getTenantBusinessTikTok(merged);
      const curTs = cur?.updatedAt ? Date.parse(cur.updatedAt) || 0 : 0;
      if (
        !cur ||
        (!cur.connected && rowTs >= curTs) ||
        (cur.connected && !cur.accessToken && row.access_token)
      ) {
        merged.tiktokBusiness = {
          ...(cur ?? {}),
          connected: true,
          connectionMode: cur?.connectionMode ?? "oauth",
          accountType: "business",
          apiMode: "business_v1_3",
          openId: row.account_id,
          displayName: row.account_name || cur?.displayName || "TikTok Business",
          accessToken: row.access_token || cur?.accessToken || "",
          ...(row.refresh_token ? { refreshToken: row.refresh_token } : {}),
          ...(row.token_expires_at ? { tokenExpiresAt: row.token_expires_at } : {}),
          updatedAt: rowUpdatedAt,
        };
        changed = true;
      }
    }
  }

  return changed || stored ? merged : null;
}

/** Keeps public.social_connections (service-managed tokens) in step with the tenant channel store. */
async function mirrorSocialConnections(
  userId: string,
  ch: TenantSocialChannels,
  previous?: TenantSocialChannels,
): Promise<boolean> {
  const cfg = getSupabaseAdminConfig();
  if (!cfg) return false;
  const headers = {
    apikey: cfg.serviceKey,
    Authorization: `Bearer ${cfg.serviceKey}`,
    "content-type": "application/json",
  };
  const rows = socialConnectionRows({ ...ch, userId });
  const keep = rows.map((r) => r.platform);

  // Only delete platforms that are explicitly disconnected (connected === false)
  // or were connected in `previous` and removed in `ch` — never wipe untouched rows.
  const toDelete: SocialPlatform[] = [];
  const checkPlatformDisconnect = (
    platform: SocialPlatform,
    curConn: { connected?: boolean } | undefined,
    prevConn: { connected?: boolean } | undefined,
  ) => {
    if (keep.includes(platform)) return;
    if (curConn?.connected === false || prevConn?.connected === true) {
      toDelete.push(platform);
    }
  };
  checkPlatformDisconnect("whatsapp", ch.whatsapp, previous?.whatsapp);
  checkPlatformDisconnect("instagram", ch.instagram, previous?.instagram);
  checkPlatformDisconnect("facebook", ch.facebook, previous?.facebook);
  checkPlatformDisconnect(
    "tiktok",
    getTenantBusinessTikTok(ch),
    previous ? getTenantBusinessTikTok(previous) : undefined,
  );

  try {
    if (rows.length) {
      const upsertRes = await fetch(
        `${cfg.url}/rest/v1/social_connections?on_conflict=user_id,platform`,
        {
          method: "POST",
          headers: { ...headers, Prefer: "resolution=merge-duplicates,return=minimal" },
          body: JSON.stringify(rows),
        },
      );
      if (!upsertRes.ok) {
        console.error(
          `[storefront-store] social_connections upsert failed with HTTP ${upsertRes.status} for platforms=${keep.join(",")}`,
        );
        return false;
      }
    }
    if (toDelete.length > 0) {
      const delRes = await fetch(
        `${cfg.url}/rest/v1/social_connections?user_id=eq.${encodeURIComponent(userId)}&platform=in.(${toDelete.join(",")})`,
        { method: "DELETE", headers },
      );
      if (!delRes.ok) {
        console.error(
          `[storefront-store] social_connections cleanup failed with HTTP ${delRes.status}`,
        );
      }
    }
    return true;
  } catch (err) {
    console.error(
      "[storefront-store] social_connections mirror failed:",
      err instanceof Error ? err.message : "unknown",
    );
    return false;
  }
}

export function getConnectedChannelAssetId(
  channels: TenantSocialChannels | null | undefined,
  provider: CustomerIdentityProvider,
): string {
  if (!channels) return DEFAULT_CUSTOMER_ASSET_ID;
  switch (provider) {
    case "instagram":
      return normalizeCustomerAssetId(channels.instagram?.accountId);
    case "facebook":
      return normalizeCustomerAssetId(channels.facebook?.pageId);
    case "whatsapp":
      return normalizeCustomerAssetId(
        channels.whatsapp?.phoneNumberId || channels.whatsapp?.wabaId,
      );
    case "tiktok": {
      const biz = getTenantBusinessTikTok(channels);
      return normalizeCustomerAssetId(biz?.openId || channels.tiktok?.openId);
    }
  }
}

export interface SaveCustomerIdentityInput {
  userId: string;
  channelOrProvider: string;
  assetId?: string | null | undefined;
  providerScopedId: string;
  displayName?: string | null | undefined;
  handle?: string | null | undefined;
  phone?: string | null | undefined;
  conversationId?: string | null | undefined;
}

/**
 * Persists an immutable customer identity keyed strictly by
 * `(merchantId, provider, assetId, providerScopedId)`.
 * Display names and handles are stored strictly as mutable display attributes,
 * so two customers sharing the same name on the same channel never overwrite each other.
 */
export function saveTenantExternalContactIdentity(
  input: SaveCustomerIdentityInput,
): Promise<CustomerIdentityRecord | null> {
  const provider = normalizeCustomerProvider(input.channelOrProvider);
  const providerScopedId = normalizeProviderScopedId(provider, input.providerScopedId);
  if (!providerScopedId || !input.userId.trim()) return Promise.resolve(null);

  const assetId = normalizeCustomerAssetId(input.assetId);
  const identityKey = buildCustomerIdentityKey(provider, assetId, providerScopedId);
  const id = deriveImmutableCustomerIdentityId(input.userId, provider, assetId, providerScopedId);
  const nowIso = new Date().toISOString();
  const cleanDisplay = (input.displayName ?? "").trim();
  const cleanHandle = (input.handle ?? "").trim() || undefined;
  const cleanPhone = (input.phone ?? "").trim() || undefined;
  const cleanConvoId = (input.conversationId ?? "").trim() || undefined;

  const baseRecord: CustomerIdentityRecord = {
    id,
    merchantId: input.userId,
    provider,
    assetId,
    providerScopedId,
    identityKey,
    displayName: cleanDisplay,
    ...(cleanHandle ? { handle: cleanHandle } : {}),
    ...(cleanPhone ? { phone: cleanPhone } : {}),
    ...(cleanConvoId ? { conversationId: cleanConvoId } : {}),
    firstSeenAt: nowIso,
    lastSeenAt: nowIso,
    updatedAt: nowIso,
  };

  return serialized(async () => {
    const pg = await pgSaveCustomerIdentity(baseRecord);
    if (pg.handled) return pg.record;

    const data = await readStoreFile(true);
    const current: TenantSocialChannels = data.channels[input.userId] ?? { userId: input.userId };
    const existing = current.customerIdentities?.[id];
    const merged: CustomerIdentityRecord = {
      id,
      merchantId: input.userId,
      provider,
      assetId,
      providerScopedId,
      identityKey,
      displayName: cleanDisplay || existing?.displayName || "",
      ...(cleanHandle || existing?.handle ? { handle: cleanHandle || existing?.handle } : {}),
      ...(cleanPhone || existing?.phone ? { phone: cleanPhone || existing?.phone } : {}),
      ...(cleanConvoId || existing?.conversationId
        ? { conversationId: cleanConvoId || existing?.conversationId }
        : {}),
      firstSeenAt: existing?.firstSeenAt ?? nowIso,
      lastSeenAt: nowIso,
      updatedAt: nowIso,
    };
    current.customerIdentities = {
      ...(current.customerIdentities ?? {}),
      [id]: merged,
    };
    data.channels[input.userId] = current;
    await writeStoreFile(data);
    return merged;
  });
}

/**
 * Binds an inbox conversation ID to an immutable customer identity in both
 * `tenant_external_contacts` and `tenant_inbox_threads`.
 */
export async function bindConversationCustomerIdentity(params: {
  userId: string;
  conversationId: string;
  identity: Pick<
    CustomerIdentityRecord,
    "id" | "provider" | "assetId" | "providerScopedId" | "handle"
  >;
}): Promise<void> {
  const { userId, conversationId, identity } = params;
  if (!userId.trim() || !conversationId.trim() || !identity.id.trim()) return;

  await serialized(async () => {
    const pgBound = await pgBindConversationToIdentity(userId, identity.id, conversationId);
    if (!pgBound) {
      const data = await readStoreFile(true);
      const ch = data.channels[userId];
      const existing = ch?.customerIdentities?.[identity.id];
      if (ch && existing) {
        ch.customerIdentities = {
          ...ch.customerIdentities,
          [identity.id]: {
            ...existing,
            conversationId,
            updatedAt: new Date().toISOString(),
          },
        };
        data.channels[userId] = ch;
        await writeStoreFile(data);
      }
    }
  });

  await updateTenantThreadMeta(userId, conversationId, {
    customerIdentityId: identity.id,
    provider: identity.provider,
    assetId: identity.assetId,
    externalCustomerId: identity.providerScopedId,
    ...(identity.handle ? { customerHandle: identity.handle } : {}),
  });
}

export async function findConversationIdForCustomerIdentity(
  userId: string,
  identityId: string,
): Promise<string | null> {
  if (!userId.trim() || !identityId.trim()) return null;
  const pg = await pgFindConversationIdByIdentity(userId, identityId);
  if (pg.handled) return pg.conversationId;
  const data = await readStoreFile();
  const fromIdentity = data.channels[userId]?.customerIdentities?.[identityId]?.conversationId;
  if (fromIdentity) return fromIdentity;
  const threads = data.inboxWorkspaces?.[userId]?.threadMeta ?? {};
  for (const meta of Object.values(threads)) {
    if (meta.customerIdentityId === identityId && meta.conversationId) {
      return meta.conversationId;
    }
  }
  return null;
}

export async function listTenantCustomerIdentities(
  userId: string,
  channelOrProvider?: string,
): Promise<CustomerIdentityRecord[]> {
  const provider = channelOrProvider ? normalizeCustomerProvider(channelOrProvider) : undefined;
  const pg = await pgListCustomerIdentities(userId, provider);
  if (pg.handled) return pg.identities;
  const data = await readStoreFile();
  const map = data.channels[userId]?.customerIdentities ?? {};
  const list = Object.values(map);
  return provider ? list.filter((r) => r.provider === provider) : list;
}

export async function getTenantCustomerIdentityById(
  userId: string,
  identityId: string,
): Promise<CustomerIdentityRecord | null> {
  if (!userId.trim() || !identityId.trim()) return null;
  const pg = await pgGetCustomerIdentityById(userId, identityId);
  if (pg.handled) return pg.record;
  const data = await readStoreFile();
  return data.channels[userId]?.customerIdentities?.[identityId] ?? null;
}

export interface ResolveCustomerIdentityInput {
  userId: string;
  channelOrProvider: string;
  assetId?: string | null | undefined;
  customerIdentityId?: string | null | undefined;
  conversationId?: string | null | undefined;
  explicitRecipientId?: string | null | undefined;
  customerName?: string | null | undefined;
  handle?: string | null | undefined;
}

function toRedactedCandidate(rec: CustomerIdentityRecord): RedactedCustomerIdentityCandidate {
  return {
    identityId: rec.id,
    displayName:
      rec.displayName || rec.handle || `${customerProviderDisplayName(rec.provider)} customer`,
    ...(rec.handle ? { handle: rec.handle } : {}),
    provider: rec.provider,
    assetId: rec.assetId,
    maskedId: maskProviderScopedId(rec.providerScopedId),
    ...(rec.conversationId ? { conversationId: rec.conversationId } : {}),
  };
}

/**
 * Resolves a customer's outbound recipient ID strictly and fails closed on ambiguity.
 * Precedence:
 *   1. Immutable `customerIdentityId` (verifying merchant, provider, and asset scope)
 *   2. Bound `conversationId` (`tenant_inbox_threads` -> `tenant_external_contacts`)
 *   3. Explicit provider-scoped `explicitRecipientId`
 *   4. Unique display-name/handle match ONLY when zero ambiguity exists (`distinct.length === 1`).
 *      If 2+ distinct provider-scoped customer IDs share the same display name, returns
 *      `{ status: "ambiguous" }` so messages/invoices/payment links NEVER route to the wrong buyer.
 */
export async function resolveTenantExternalContact(
  input: ResolveCustomerIdentityInput,
): Promise<CustomerIdentityResolution> {
  const provider = normalizeCustomerProvider(input.channelOrProvider);
  const providerLabel = customerProviderDisplayName(provider);
  const requestedAsset = normalizeCustomerAssetId(input.assetId);
  const hasExplicitAsset = requestedAsset !== DEFAULT_CUSTOMER_ASSET_ID;

  // 1. Direct immutable customerIdentityId lookup (strictly scoped to merchant & provider)
  const cleanIdentityId = (input.customerIdentityId ?? "").trim();
  if (cleanIdentityId) {
    const rec = await getTenantCustomerIdentityById(input.userId, cleanIdentityId);
    if (!rec) {
      return {
        status: "not_found",
        reason: `Customer identity ${cleanIdentityId} was not found in this workspace.`,
      };
    }
    if (rec.provider !== provider) {
      return {
        status: "not_found",
        reason: `Customer identity belongs to ${customerProviderDisplayName(rec.provider)}, not ${providerLabel}.`,
      };
    }
    if (
      hasExplicitAsset &&
      rec.assetId !== DEFAULT_CUSTOMER_ASSET_ID &&
      rec.assetId !== requestedAsset
    ) {
      return {
        status: "not_found",
        reason: `Customer identity is scoped to a different connected ${providerLabel} asset (${rec.assetId}).`,
      };
    }
    return {
      status: "resolved",
      recipientId: rec.providerScopedId,
      identity: rec,
      matchedBy: "identity_id",
    };
  }

  // 2. Conversation-bound lookup (`tenant_inbox_threads` / `conversation_id` FK)
  const cleanConvoId = (input.conversationId ?? "").trim();
  if (cleanConvoId) {
    const pgMeta = await pgGetThreadMetaByConversation(input.userId, cleanConvoId);
    let threadMeta: InboxThreadMeta | null = pgMeta.handled ? pgMeta.value : null;
    if (!pgMeta.handled) {
      const data = await readStoreFile();
      threadMeta = data.inboxWorkspaces?.[input.userId]?.threadMeta?.[cleanConvoId] ?? null;
    }

    if (threadMeta?.customerIdentityId) {
      const bound = await getTenantCustomerIdentityById(
        input.userId,
        threadMeta.customerIdentityId,
      );
      if (bound && bound.provider === provider) {
        if (
          hasExplicitAsset &&
          bound.assetId !== DEFAULT_CUSTOMER_ASSET_ID &&
          bound.assetId !== requestedAsset
        ) {
          return {
            status: "not_found",
            reason: `This conversation belongs to a different connected ${providerLabel} asset (${bound.assetId}).`,
          };
        }
        return {
          status: "resolved",
          recipientId: bound.providerScopedId,
          identity: bound,
          matchedBy: "conversation_id",
        };
      }
    }

    if (
      threadMeta?.externalCustomerId &&
      (!threadMeta.provider || threadMeta.provider === provider)
    ) {
      const boundAsset = normalizeCustomerAssetId(threadMeta.assetId);
      if (
        hasExplicitAsset &&
        boundAsset !== DEFAULT_CUSTOMER_ASSET_ID &&
        boundAsset !== requestedAsset
      ) {
        return {
          status: "not_found",
          reason: `This conversation belongs to a different connected ${providerLabel} asset (${boundAsset}).`,
        };
      }
      return {
        status: "resolved",
        recipientId: normalizeProviderScopedId(provider, threadMeta.externalCustomerId),
        matchedBy: "conversation_id",
      };
    }

    // Also scan identities bound directly via `conversationId`
    const allForProvider = await listTenantCustomerIdentities(input.userId, provider);
    const byConvo = allForProvider.filter((r) => r.conversationId === cleanConvoId);
    const uniqueConvoIds = new Map<string, CustomerIdentityRecord>();
    for (const r of byConvo) uniqueConvoIds.set(r.providerScopedId, r);
    if (uniqueConvoIds.size === 1) {
      const only = Array.from(uniqueConvoIds.values())[0]!;
      return {
        status: "resolved",
        recipientId: only.providerScopedId,
        identity: only,
        matchedBy: "conversation_id",
      };
    }
    if (uniqueConvoIds.size > 1) {
      const candidates = Array.from(uniqueConvoIds.values()).map(toRedactedCandidate);
      return {
        status: "ambiguous",
        code: "ambiguous_customer_identity",
        candidateCount: candidates.length,
        candidates,
        reason: `Multiple ${providerLabel} customer identities are linked to this conversation. Re-select the exact customer identity before sending.`,
      };
    }
  }

  // 3. Explicit provider-scoped recipient ID
  const explicit = normalizeProviderScopedId(provider, input.explicitRecipientId ?? "");
  if (explicit) {
    const idForExplicit = deriveImmutableCustomerIdentityId(
      input.userId,
      provider,
      requestedAsset,
      explicit,
    );
    const existing = await getTenantCustomerIdentityById(input.userId, idForExplicit);
    return {
      status: "resolved",
      recipientId: explicit,
      ...(existing ? { identity: existing } : {}),
      matchedBy: existing ? "scoped_key" : "explicit_recipient_id",
    };
  }

  // 4. Display-name / handle lookup — strictly read-only compatibility & FAIL-CLOSED on collision
  const nameNeedle = normalizeComparableDisplayName(input.customerName);
  const handleNeedle = normalizeComparableHandle(input.handle || input.customerName);
  if (!nameNeedle && !handleNeedle) {
    return {
      status: "not_found",
      reason: `No ${providerLabel} customer identity was specified.`,
    };
  }

  const pgList = await pgListCustomerIdentities(input.userId, provider);
  let identities: CustomerIdentityRecord[];
  let legacyMap: Record<string, string>;
  if (pgList.handled) {
    identities = pgList.identities;
    legacyMap = pgList.legacyMap;
  } else {
    const data = await readStoreFile();
    const ch = data.channels[input.userId];
    identities = Object.values(ch?.customerIdentities ?? {}).filter((r) => r.provider === provider);
    legacyMap = ch?.externalContacts ?? {};
  }

  // Respect connected asset boundary: never match an identity bound to a *different* real asset.
  const assetEligible = hasExplicitAsset
    ? identities.filter(
        (r) => r.assetId === requestedAsset || r.assetId === DEFAULT_CUSTOMER_ASSET_ID,
      )
    : identities;

  // Prefer matches on the exact connected asset when present, otherwise allow unbound `"default"`
  const matchesNameOrHandle = (r: CustomerIdentityRecord): boolean => {
    const recName = normalizeComparableDisplayName(r.displayName);
    const recHandle = normalizeComparableHandle(r.handle);
    if (nameNeedle && recName && recName === nameNeedle) return true;
    if (handleNeedle && recHandle && recHandle === handleNeedle) return true;
    if (handleNeedle && recName && recName.replace(/^@+/, "") === handleNeedle) return true;
    return false;
  };

  const matchedAll = assetEligible.filter(matchesNameOrHandle);
  const exactAssetMatches = hasExplicitAsset
    ? matchedAll.filter((r) => r.assetId === requestedAsset)
    : matchedAll;
  const pool = exactAssetMatches.length > 0 ? exactAssetMatches : matchedAll;

  const distinctByScopedId = new Map<string, CustomerIdentityRecord>();
  for (const r of pool) {
    const prev = distinctByScopedId.get(r.providerScopedId);
    if (!prev || r.lastSeenAt > prev.lastSeenAt) {
      distinctByScopedId.set(r.providerScopedId, r);
    }
  }

  // Include any legacy pre-v3 name-keyed entry ONLY if it does not introduce ambiguity
  const legacyKey = `${provider}:${nameNeedle}`;
  const legacyExt = legacyMap[legacyKey]?.trim();
  if (legacyExt) {
    const normLegacy = normalizeProviderScopedId(provider, legacyExt);
    if (normLegacy && !distinctByScopedId.has(normLegacy)) {
      const nowIso = new Date().toISOString();
      distinctByScopedId.set(normLegacy, {
        id: deriveImmutableCustomerIdentityId(
          input.userId,
          provider,
          DEFAULT_CUSTOMER_ASSET_ID,
          normLegacy,
        ),
        merchantId: input.userId,
        provider,
        assetId: DEFAULT_CUSTOMER_ASSET_ID,
        providerScopedId: normLegacy,
        identityKey: buildCustomerIdentityKey(provider, DEFAULT_CUSTOMER_ASSET_ID, normLegacy),
        displayName: (input.customerName ?? "").trim(),
        firstSeenAt: nowIso,
        lastSeenAt: nowIso,
        updatedAt: nowIso,
      });
    }
  }

  if (distinctByScopedId.size === 0) {
    return {
      status: "not_found",
      reason: `No ${providerLabel} customer ID is linked to ${(input.customerName ?? input.handle ?? "this customer").trim()} yet.`,
    };
  }

  if (distinctByScopedId.size > 1) {
    const candidates = Array.from(distinctByScopedId.values()).map(toRedactedCandidate);
    const label = (input.customerName ?? input.handle ?? "this name").trim();
    return {
      status: "ambiguous",
      code: "ambiguous_customer_identity",
      candidateCount: candidates.length,
      candidates,
      reason: `Blocked to prevent misrouting: ${candidates.length} distinct ${providerLabel} customers share the display name "${label}". Open the specific conversation or pass a customerIdentityId.`,
    };
  }

  const only = Array.from(distinctByScopedId.values())[0]!;
  return {
    status: "resolved",
    recipientId: only.providerScopedId,
    identity: only,
    matchedBy: legacyExt && pool.length === 0 ? "legacy_key" : "unique_display_name",
  };
}

/**
 * Persists an external contact under its immutable `(merchant, provider, asset, scopedId)` identity.
 * Display names are never used as identity keys.
 */
export async function saveTenantExternalContact(
  userId: string,
  channel: string,
  customerName: string,
  externalId: string,
  options?: {
    assetId?: string | null | undefined;
    handle?: string | null | undefined;
    phone?: string | null | undefined;
    conversationId?: string | null | undefined;
  },
): Promise<void> {
  const cleanId = externalId.trim();
  if (!cleanId) return;
  const cleanName = customerName.trim();
  const inferredHandle = options?.handle ?? (cleanName.startsWith("@") ? cleanName : undefined);
  await saveTenantExternalContactIdentity({
    userId,
    channelOrProvider: channel,
    assetId: options?.assetId,
    providerScopedId: cleanId,
    displayName: cleanName,
    handle: inferredHandle,
    phone: options?.phone,
    conversationId: options?.conversationId,
  });
}

/**
 * Returns the recipient's provider-scoped ID ONLY when unambiguously resolved.
 * Returns `null` both when not found AND when multiple distinct customers share a display name.
 */
export async function getTenantExternalContact(
  userId: string,
  channel: string,
  customerName: string,
  options?: {
    assetId?: string | null | undefined;
    customerIdentityId?: string | null | undefined;
    conversationId?: string | null | undefined;
    handle?: string | null | undefined;
  },
): Promise<string | null> {
  const res = await resolveTenantExternalContact({
    userId,
    channelOrProvider: channel,
    assetId: options?.assetId,
    customerIdentityId: options?.customerIdentityId,
    conversationId: options?.conversationId,
    customerName,
    handle: options?.handle,
  });
  return res.status === "resolved" ? res.recipientId : null;
}

export async function findTenantByWhatsAppMetadata(params: {
  phoneNumberId?: string | undefined;
  displayPhone?: string | undefined;
  wabaId?: string | undefined;
}): Promise<{
  userId: string;
  slug: string;
  channels: TenantSocialChannels | null;
} | null> {
  const cleanId = params.phoneNumberId?.trim();
  if (cleanId) {
    const pgRow = await pgFindActiveChannelRow({ platform: "whatsapp", accountId: cleanId });
    if (pgRow.handled) {
      if (!pgRow.row) return null;
      const uid = String(pgRow.row["user_id"]);
      const [sfRes, chRes] = await Promise.all([
        pgGetStorefrontByUserId(uid),
        pgGetTenantChannels(uid),
      ]);
      return {
        userId: uid,
        slug: sfRes.value?.slug || "shop",
        channels: chRes.value,
      };
    }
  }

  const data = await readStoreFile();
  if (cleanId) {
    const matchedCh = Object.values(data.channels).find(
      (ch) => ch.whatsapp?.connected && ch.whatsapp.phoneNumberId.trim() === cleanId,
    );
    if (matchedCh) {
      const sf = Object.values(data.storefronts).find((s) => s.userId === matchedCh.userId);
      return {
        userId: matchedCh.userId,
        slug: sf?.slug || "shop",
        channels: matchedCh,
      };
    }
    // Never fall through to fuzzy displayPhone matching when an explicit phone_number_id did not match
    return null;
  }

  const digits = (params.displayPhone ?? "").replace(/\D/g, "");
  if (digits.length >= 10) {
    const tail = digits.slice(-10);
    const pgSf = await pgFindStorefrontByPhoneTail(tail);
    if (pgSf.handled && pgSf.value) {
      const chRes = await pgGetTenantChannels(pgSf.value.userId);
      return {
        userId: pgSf.value.userId,
        slug: pgSf.value.slug,
        channels: chRes.value,
      };
    }
    const matchedCh = Object.values(data.channels).find((ch) => {
      const d = (ch.whatsapp?.displayPhone ?? "").replace(/\D/g, "");
      return ch.whatsapp?.connected && d.length >= 10 && d.slice(-10) === tail;
    });
    if (matchedCh) {
      const sf = Object.values(data.storefronts).find((s) => s.userId === matchedCh.userId);
      return {
        userId: matchedCh.userId,
        slug: sf?.slug || "shop",
        channels: matchedCh,
      };
    }

    const sf = Object.values(data.storefronts).find((s) => {
      const d = s.whatsappPhone.replace(/\D/g, "");
      return d.length >= 10 && d.slice(-10) === tail;
    });
    if (sf) {
      return {
        userId: sf.userId,
        slug: sf.slug,
        channels: data.channels[sf.userId] ?? null,
      };
    }
  }

  const cleanWabaId = params.wabaId?.trim();
  if (cleanWabaId) {
    const pgRow = await pgFindActiveChannelRow({ platform: "whatsapp", wabaId: cleanWabaId });
    if (pgRow.handled) {
      if (!pgRow.row) return null;
      const uid = String(pgRow.row["user_id"]);
      const [sfRes, chRes] = await Promise.all([
        pgGetStorefrontByUserId(uid),
        pgGetTenantChannels(uid),
      ]);
      return {
        userId: uid,
        slug: sfRes.value?.slug || "shop",
        channels: chRes.value,
      };
    }
    const matchedCh = Object.values(data.channels).find(
      (ch) => ch.whatsapp?.connected && (ch.whatsapp.wabaId?.trim() || "") === cleanWabaId,
    );
    if (matchedCh) {
      const sf = Object.values(data.storefronts).find((s) => s.userId === matchedCh.userId);
      return {
        userId: matchedCh.userId,
        slug: sf?.slug || "shop",
        channels: matchedCh,
      };
    }
  }

  return null;
}

export async function findTenantByMetaChannelId(
  channel: "instagram" | "facebook",
  targetId: string,
): Promise<{
  userId: string;
  slug: string;
  channels: TenantSocialChannels;
} | null> {
  const cleanId = targetId.trim();
  if (!cleanId) return null;
  const pgRow = await pgFindActiveChannelRow({ platform: channel, accountId: cleanId });
  if (pgRow.handled) {
    if (!pgRow.row) return null;
    const uid = String(pgRow.row["user_id"]);
    const [sfRes, chRes] = await Promise.all([
      pgGetStorefrontByUserId(uid),
      pgGetTenantChannels(uid),
    ]);
    if (!chRes.value) return null;
    return {
      userId: uid,
      slug: sfRes.value?.slug || "shop",
      channels: chRes.value,
    };
  }
  const data = await readStoreFile();
  const matchedCh = Object.values(data.channels).find((ch) =>
    channel === "instagram"
      ? ch.instagram?.connected && ch.instagram.accountId.trim() === cleanId
      : ch.facebook?.connected && ch.facebook.pageId.trim() === cleanId,
  );
  if (!matchedCh) return null;
  const sf = Object.values(data.storefronts).find((s) => s.userId === matchedCh.userId);
  return {
    userId: matchedCh.userId,
    slug: sf?.slug || "shop",
    channels: matchedCh,
  };
}

export async function findTenantByTikTokOpenId(
  openId: string,
  _accountType?: "business",
): Promise<{
  userId: string;
  slug: string;
  channels: TenantSocialChannels;
  matchedAccountType: "business";
} | null> {
  const cleanId = openId.trim();
  if (!cleanId) return null;
  const pgBiz = await pgFindActiveChannelRow({ platform: "tiktok_business", accountId: cleanId });
  if (pgBiz.handled) {
    const matchRow =
      pgBiz.row ?? (await pgFindActiveChannelRow({ platform: "tiktok", accountId: cleanId })).row;
    if (!matchRow) return null;
    const uid = String(matchRow["user_id"]);
    const [sfRes, chRes] = await Promise.all([
      pgGetStorefrontByUserId(uid),
      pgGetTenantChannels(uid),
    ]);
    if (!chRes.value) return null;
    return {
      userId: uid,
      slug: sfRes.value?.slug || "shop",
      channels: chRes.value,
      matchedAccountType: "business",
    };
  }
  const data = await readStoreFile();
  const matchedCh = Object.values(data.channels).find((ch) => {
    const biz = getTenantBusinessTikTok(ch);
    return Boolean(biz?.connected && biz.openId.trim() === cleanId);
  });
  if (!matchedCh) return null;
  const sf = Object.values(data.storefronts).find((s) => s.userId === matchedCh.userId);
  return {
    userId: matchedCh.userId,
    slug: sf?.slug || "shop",
    channels: matchedCh,
    matchedAccountType: "business",
  };
}

export function upsertStorefront(
  snapshot: StorefrontSnapshot,
): Promise<{ ok: true; snapshot: StorefrontSnapshot } | { ok: false; conflict: string }> {
  const buildMerged = (
    existingSlugOwner: StorefrontSnapshot | null,
    existingUserStorefront: StorefrontSnapshot | null,
  ): StorefrontSnapshot => {
    const previousTrust = existingSlugOwner?.trust ?? existingUserStorefront?.trust;
    const previousTheme = existingSlugOwner?.theme ?? existingUserStorefront?.theme;
    const previousCoupons = existingSlugOwner?.coupons ?? existingUserStorefront?.coupons;
    const previousPixels = existingSlugOwner?.pixels ?? existingUserStorefront?.pixels;
    const resolvedTrust = snapshot.trust ?? previousTrust;
    const resolvedTheme =
      snapshot.theme !== undefined ? normalizeStorefrontThemeConfig(snapshot.theme) : previousTheme;
    const prevCouponUsedById = new Map((previousCoupons ?? []).map((c) => [c.id, c.usedCount]));
    const resolvedCoupons =
      snapshot.coupons !== undefined
        ? snapshot.coupons.map((c) => ({
            ...c,
            usedCount: Math.max(c.usedCount, prevCouponUsedById.get(c.id) ?? 0),
          }))
        : previousCoupons;
    const resolvedPixels =
      snapshot.pixels !== undefined ? sanitizePublicPixels(snapshot.pixels) : previousPixels;
    return {
      ...snapshot,
      ...(resolvedTrust ? { trust: resolvedTrust } : {}),
      ...(resolvedTheme ? { theme: resolvedTheme } : {}),
      ...(resolvedCoupons ? { coupons: resolvedCoupons } : {}),
      ...(resolvedPixels ? { pixels: resolvedPixels } : {}),
      updatedAt: new Date().toISOString(),
    };
  };

  return serialized(async () => {
    const pg = await pgUpsertStorefront(snapshot, buildMerged);
    if (pg.handled) return pg.result;

    const data = await readStoreFile(true);
    const existingSlugOwner = data.storefronts[snapshot.slug] ?? null;
    if (existingSlugOwner && existingSlugOwner.userId !== snapshot.userId) {
      return {
        ok: false,
        conflict: `The shop link "${snapshot.slug}" is already taken.`,
      };
    }
    let existingUserStorefront: StorefrontSnapshot | null = null;
    for (const [key, val] of Object.entries(data.storefronts)) {
      if (val.userId === snapshot.userId && key !== snapshot.slug) {
        if (!existingUserStorefront) existingUserStorefront = val;
        delete data.storefronts[key];
      }
    }
    const saved = buildMerged(existingSlugOwner, existingUserStorefront);
    data.storefronts[snapshot.slug] = saved;
    await writeStoreFile(data);
    return { ok: true, snapshot: saved };
  });
}

export function updateStorefrontPhoneForUser(userId: string, displayPhone: string): Promise<void> {
  const cleanPhone = displayPhone.trim();
  if (!cleanPhone) return Promise.resolve();
  return serialized(async () => {
    if (await pgUpdateStorefrontPhone(userId, cleanPhone)) return;
    const data = await readStoreFile(true);
    let changed = false;
    for (const sf of Object.values(data.storefronts)) {
      if (sf.userId === userId && sf.whatsappPhone !== cleanPhone) {
        sf.whatsappPhone = cleanPhone;
        sf.updatedAt = new Date().toISOString();
        changed = true;
      }
    }
    if (changed) {
      await writeStoreFile(data);
    }
  });
}

export function addPendingOrder(order: PendingStorefrontOrder): Promise<PendingStorefrontOrder> {
  return serialized(async () => {
    if (await pgAddPendingOrder(order)) return order;
    const data = await readStoreFile(true);
    data.orders.unshift(order);
    await writeStoreFile(data);
    return order;
  });
}

export function recordStorefrontCheckoutBundle(params: {
  pendingOrder: PendingStorefrontOrder;
  paymentRecord: PaymentRecord;
  inquiry: PendingStorefrontInquiry;
  appliedCouponCode?: string | undefined;
  stockDecrements?: Array<{ productId: string; variantId?: string | undefined; qty: number }>;
}): Promise<void> {
  return serialized(async () => {
    const { pendingOrder, paymentRecord, inquiry } = params;
    const nowIso = new Date().toISOString();

    const txHandled = await pgRecordCheckoutBundleTx({
      pendingOrder,
      paymentRecord,
      inquiry,
      appliedCouponCode: params.appliedCouponCode,
      stockDecrements: params.stockDecrements,
    });
    if (txHandled) {
      return;
    }

    // Never substitute a per-process file lock for a database stock transaction.
    if (params.stockDecrements?.length) {
      throw new Error("Atomic inventory checkout requires database storage.");
    }

    const data = await readStoreFile(true);

    data.orders.unshift(pendingOrder);

    // Increment promo coupon usage if applied
    const cleanSlug = pendingOrder.slug.trim().toLowerCase();
    const cleanCode = params.appliedCouponCode?.trim().toUpperCase();
    if (cleanSlug && cleanCode) {
      const sf = data.storefronts[cleanSlug];
      if (sf && Array.isArray(sf.coupons)) {
        let couponChanged = false;
        sf.coupons = sf.coupons.map((c) => {
          if (c.code.trim().toUpperCase() === cleanCode) {
            couponChanged = true;
            return { ...c, usedCount: c.usedCount + 1 };
          }
          return c;
        });
        if (couponChanged) {
          sf.updatedAt = nowIso;
          data.storefronts[cleanSlug] = sf;
        }
      }
    }

    // Record storefront purchase analytics
    const analytics = createNormalizedAnalytics(data.analyticsWorkspaces[pendingOrder.userId]);
    const dayKey = nowIso.slice(0, 10);
    const dayBucket: StorefrontAnalyticsDailyBucket = {
      ...(analytics.daily[dayKey] ?? createEmptyDailyBucket(dayKey)),
    };
    const revenue = Math.max(0, Math.round(pendingOrder.total));
    analytics.purchases += 1;
    analytics.revenue += revenue;
    dayBucket.purchases += 1;
    dayBucket.revenue += revenue;
    analytics.daily[dayKey] = dayBucket;
    const dateKeys = Object.keys(analytics.daily).sort();
    if (dateKeys.length > 60) {
      for (const oldKey of dateKeys.slice(0, dateKeys.length - 60)) {
        delete analytics.daily[oldKey];
      }
    }
    analytics.updatedAt = nowIso;
    data.analyticsWorkspaces[pendingOrder.userId] = analytics;

    // Mark matching abandoned bag recovered
    const targetTail = phoneTailDigits(pendingOrder.customerPhone);
    const bagList = data.abandonedBags[pendingOrder.userId];
    if (targetTail.length >= 10 && Array.isArray(bagList) && bagList.length > 0) {
      data.abandonedBags[pendingOrder.userId] = bagList.map((b) =>
        b.status === "open" && phoneTailDigits(b.customerPhone) === targetTail
          ? { ...b, status: "recovered", updatedAt: nowIso }
          : b,
      );
    }

    // Save initial payment ledger entry
    const rawPay = data.paymentWorkspaces[pendingOrder.userId];
    const payWs: TenantPaymentsWorkspace = {
      transactions:
        rawPay?.transactions && typeof rawPay.transactions === "object"
          ? { ...rawPay.transactions }
          : {},
      updatedAt: nowIso,
    };
    payWs.transactions[paymentRecord.key] = paymentRecord;
    data.paymentWorkspaces[pendingOrder.userId] = payWs;

    // Save order inquiry
    data.inquiries.unshift(inquiry);

    await writeStoreFile(data);
  });
}

export function markOrderPaidByReference(
  reference: string,
): Promise<PendingStorefrontOrder | null> {
  return serialized(async () => {
    const data = await readStoreFile(true);
    const order = data.orders.find((o) => o.paymentReference === reference);
    if (!order) return null;
    order.status = "paid";
    order.syncedToSupabase = false;

    const ws: TenantOrdersWorkspace = data.ordersWorkspaces[order.userId] ?? {
      records: {},
      updatedAt: new Date().toISOString(),
    };
    const now = new Date().toISOString();
    const existingEntry = Object.values(ws.records).find(
      (r) =>
        r.orderNumber === order.orderNumber &&
        r.customerName.trim().toLowerCase() === order.customerName.trim().toLowerCase(),
    );
    if (existingEntry) {
      existingEntry.autoStage = "paid";
      existingEntry.paidAt = now;
      existingEntry.updatedAt = now;
      existingEntry.timeline = [
        createTimelineEvent("payment", `Paystack payment confirmed (${reference})`, "payment", now),
        ...existingEntry.timeline,
      ].slice(0, 120);
      ws.records[existingEntry.key] = existingEntry;
      ws.updatedAt = now;
      data.ordersWorkspaces[order.userId] = ws;
    }

    await writeStoreFile(data);
    return order;
  });
}

export function recordPaystackVerificationOutcome(params: {
  reference: string;
  expectedUserId?: string | undefined;
  expectedPaymentKey?: string | undefined;
  amountPaidNaira: number;
  paystackStatus: string;
  paystackChannel?: string | undefined;
  paidAt?: string | undefined;
  fallbackOrder?:
    | {
        userId: string;
        slug: string;
        orderId?: string | undefined;
        orderNumber?: number | undefined;
        customerName?: string | undefined;
        customerPhone?: string | undefined;
        customerEmail?: string | undefined;
        deliveryAddress?: string | undefined;
        itemsSummary?: string | undefined;
        orderAmount?: number | undefined;
        channel?: string | undefined;
        createdAt?: string | undefined;
      }
    | undefined;
}): Promise<{
  userId: string;
  paymentRecord: PaymentRecord;
  pendingOrder: PendingStorefrontOrder | null;
  autoSendReceipt: boolean;
} | null> {
  return serialized(async () => {
    const data = await readStoreFile(true);
    const now = new Date().toISOString();
    const cleanRef = params.reference.trim();
    const cleanRefLower = cleanRef.toLowerCase();

    let targetUserId = "";
    let existingRec: PaymentRecord | undefined;

    for (const [uid, pws] of Object.entries(data.paymentWorkspaces)) {
      const found = Object.values(pws.transactions).find(
        (t) => t.reference?.trim().toLowerCase() === cleanRefLower,
      );
      if (found) {
        targetUserId = uid;
        existingRec = found;
        break;
      }
    }

    let pendingOrder =
      data.orders.find((o) => o.paymentReference?.trim().toLowerCase() === cleanRefLower) ?? null;
    if (!targetUserId && pendingOrder) {
      targetUserId = pendingOrder.userId;
    }

    if (!targetUserId && params.fallbackOrder?.userId) {
      targetUserId = params.fallbackOrder.userId;
    }

    if (!targetUserId) return null;
    if (params.expectedUserId && targetUserId !== params.expectedUserId) return null;
    if (pendingOrder && pendingOrder.userId !== targetUserId) return null;
    if (
      params.expectedPaymentKey &&
      (!existingRec || existingRec.key !== params.expectedPaymentKey)
    ) {
      return null;
    }

    if (!pendingOrder && params.fallbackOrder) {
      const fb = params.fallbackOrder;
      const maxNum = data.orders
        .filter((o) => o.userId === targetUserId)
        .reduce((m, o) => Math.max(m, o.orderNumber), 1000);
      const orderNum = fb.orderNumber && fb.orderNumber > 0 ? fb.orderNumber : maxNum + 1;
      const recoveredId = fb.orderId?.trim() || `ord_${crypto.randomUUID()}`;
      pendingOrder = {
        id: recoveredId,
        slug: fb.slug,
        userId: targetUserId,
        orderNumber: orderNum,
        customerName: fb.customerName?.trim() || "Customer",
        customerPhone: fb.customerPhone?.trim() || "",
        ...(fb.customerEmail?.trim() ? { customerEmail: fb.customerEmail.trim() } : {}),
        deliveryAddress: fb.deliveryAddress?.trim() || "",
        itemsSummary: fb.itemsSummary?.trim() || `Order #${orderNum}`,
        total:
          typeof fb.orderAmount === "number" && fb.orderAmount > 0
            ? fb.orderAmount
            : Math.max(0, params.amountPaidNaira),
        status: "awaiting",
        channel: fb.channel || "Website · Paystack",
        paymentReference: cleanRef,
        createdAt: fb.createdAt || now,
        syncedToSupabase: false,
      };
      data.orders.unshift(pendingOrder);
    }

    const settings = mergeSettingsWorkspace(data.settingsWorkspaces[targetUserId]);
    const storefront = Object.values(data.storefronts).find((s) => s.userId === targetUserId);
    const pws: TenantPaymentsWorkspace = data.paymentWorkspaces[targetUserId] ?? {
      transactions: {},
      updatedAt: now,
    };

    const baseKey =
      existingRec?.key ?? (pendingOrder ? `ref:${pendingOrder.id}` : `ref:${cleanRef}`);

    const orderAmount =
      existingRec?.orderAmount ?? pendingOrder?.total ?? Math.max(0, params.amountPaidNaira);
    const feeSplit = computeSharedFeeSplit(orderAmount);
    const expectedCheckout = existingRec?.checkoutAmount ?? feeSplit.checkoutAmount;

    // Accumulate partial payments across new balance references; stay idempotent on repeated polls of the same reference
    const isSameRef = existingRec?.reference?.trim().toLowerCase() === cleanRefLower;
    const isPriorVerifiedSuccess =
      isSameRef && existingRec?.paystackStatus === "success" && (existingRec?.amountPaid ?? 0) > 0;
    const effectivePaid =
      params.paystackStatus === "success"
        ? isSameRef
          ? isPriorVerifiedSuccess
            ? Math.max(existingRec?.amountPaid ?? 0, params.amountPaidNaira)
            : params.amountPaidNaira
          : existingRec?.status === "part-paid"
            ? (existingRec.amountPaid ?? 0) + params.amountPaidNaira
            : Math.max(existingRec?.amountPaid ?? 0, params.amountPaidNaira)
        : (existingRec?.amountPaid ?? 0);

    const effectivePaystackStatus =
      isPriorVerifiedSuccess && params.paystackStatus !== "success"
        ? "success"
        : params.paystackStatus;

    const match = matchPaymentStatus({
      amountPaid: effectivePaid,
      expectedCheckoutAmount: expectedCheckout,
      orderAmount,
      paystackStatus: effectivePaystackStatus,
      expiresAt: existingRec?.expiresAt,
    });

    const isSettlingStatus = match.status === "confirmed" || match.status === "overpaid";
    const paidAt =
      isSettlingStatus || match.status === "part-paid"
        ? params.paidAt || existingRec?.paidAt || now
        : existingRec?.paidAt;

    const settlementStatus = computeSettlementStatus({
      paymentStatus: match.status,
      explicitStatus: existingRec?.settlementStatus,
      settlementBatchId: existingRec?.settlementBatchId,
      settledAt: existingRec?.settledAt,
    });

    const receiptMessage = isSettlingStatus
      ? buildAutomaticReceiptMessage({
          businessName: storefront?.businessName || "Oja Store",
          customerName: existingRec?.customerName || pendingOrder?.customerName || "Customer",
          orderNumber: existingRec?.orderNumber ?? pendingOrder?.orderNumber,
          itemsSummary: existingRec?.itemsSummary || pendingOrder?.itemsSummary || "Order payment",
          orderAmount,
          customerFeeShare: existingRec?.customerFeeShare ?? feeSplit.customerFeeShare,
          amountPaid: effectivePaid,
          reference: cleanRef,
          paystackChannel: params.paystackChannel,
          paidAt,
        })
      : existingRec?.receiptMessage || "";

    const updatedRec: PaymentRecord = {
      key: baseKey,
      ...(existingRec?.orderId ? { orderId: existingRec.orderId } : {}),
      ...(existingRec?.orderNumber !== undefined
        ? { orderNumber: existingRec.orderNumber }
        : pendingOrder?.orderNumber !== undefined
          ? { orderNumber: pendingOrder.orderNumber }
          : {}),
      customerName: existingRec?.customerName || pendingOrder?.customerName || "Customer",
      customerPhone: existingRec?.customerPhone || pendingOrder?.customerPhone || "",
      customerEmail: existingRec?.customerEmail || pendingOrder?.customerEmail || "",
      channel: existingRec?.channel || pendingOrder?.channel || "Website · Paystack",
      itemsSummary: existingRec?.itemsSummary || pendingOrder?.itemsSummary || "",
      orderAmount,
      platformFee: existingRec?.platformFee ?? feeSplit.platformFee,
      providerFee: existingRec?.providerFee ?? feeSplit.providerFee,
      customerFeeShare: existingRec?.customerFeeShare ?? feeSplit.customerFeeShare,
      sellerFeeShare: existingRec?.sellerFeeShare ?? feeSplit.sellerFeeShare,
      checkoutAmount: expectedCheckout,
      netSettlement: existingRec?.netSettlement ?? feeSplit.netSettlement,
      subaccountCode: existingRec?.subaccountCode || settings.payments.subaccountCode || "",
      reference: cleanRef,
      paymentUrl: existingRec?.paymentUrl || pendingOrder?.paymentUrl || "",
      ...(existingRec?.expiresAt ? { expiresAt: existingRec.expiresAt } : {}),
      amountPaid: effectivePaid,
      status: match.status,
      paystackStatus: effectivePaystackStatus,
      paystackChannel: params.paystackChannel || existingRec?.paystackChannel || "",
      ...(paidAt ? { paidAt } : {}),
      receiptSent: existingRec?.receiptSent ?? false,
      ...(existingRec?.receiptSentAt ? { receiptSentAt: existingRec.receiptSentAt } : {}),
      receiptMessage,
      receiptChannel: existingRec?.receiptChannel || "",
      nudgeDraft: existingRec?.nudgeDraft || "",
      ...(existingRec?.lastNudgeAt ? { lastNudgeAt: existingRec.lastNudgeAt } : {}),
      settlementStatus,
      settlementBatchId: existingRec?.settlementBatchId || "",
      ...(existingRec?.settledAt ? { settledAt: existingRec.settledAt } : {}),
      refundStatus:
        match.status === "overpaid" && (!existingRec || existingRec.refundStatus === "none")
          ? "requested"
          : (existingRec?.refundStatus ?? "none"),
      refundAmount:
        match.status === "overpaid" && (!existingRec || existingRec.refundAmount === 0)
          ? match.overpaidBy
          : (existingRec?.refundAmount ?? 0),
      refundPendingAmount: existingRec?.refundPendingAmount ?? 0,
      refundReference: existingRec?.refundReference || "",
      refundFailureReason: existingRec?.refundFailureReason || "",
      refundConfirmationIds: existingRec?.refundConfirmationIds ?? [],
      refundReason:
        match.status === "overpaid" && (!existingRec || !existingRec.refundReason)
          ? `Overpaid by ₦${match.overpaidBy.toLocaleString("en-US")}`
          : existingRec?.refundReason || "",
      ...(existingRec?.refundedAt ? { refundedAt: existingRec.refundedAt } : {}),
      createdAt: existingRec?.createdAt || pendingOrder?.createdAt || now,
      updatedAt: now,
    };

    pws.transactions[baseKey] = updatedRec;
    pws.updatedAt = now;
    data.paymentWorkspaces[targetUserId] = pws;

    if (pendingOrder && isSettlingStatus) {
      pendingOrder.status = "paid";
      pendingOrder.syncedToSupabase = false;
    }

    const ows: TenantOrdersWorkspace = data.ordersWorkspaces[targetUserId] ?? {
      records: {},
      updatedAt: now,
    };
    const matchedOrderEntry = Object.values(ows.records).find(
      (r) =>
        (updatedRec.orderId && r.orderId === updatedRec.orderId) ||
        (updatedRec.orderNumber &&
          r.orderNumber === updatedRec.orderNumber &&
          r.customerName.trim().toLowerCase() === updatedRec.customerName.trim().toLowerCase()),
    );
    if (matchedOrderEntry) {
      if (isSettlingStatus) {
        matchedOrderEntry.autoStage = "paid";
        matchedOrderEntry.paidAt = paidAt || now;
      }
      const tlLabel =
        match.status === "confirmed"
          ? `Paystack payment confirmed (${cleanRef} · ₦${effectivePaid.toLocaleString("en-US")})`
          : match.status === "part-paid"
            ? `Partial Paystack payment ₦${effectivePaid.toLocaleString("en-US")} received (${cleanRef})`
            : match.status === "overpaid"
              ? `Paystack overpayment ₦${effectivePaid.toLocaleString("en-US")} received (${cleanRef})`
              : `Paystack status: ${match.status} (${cleanRef})`;
      matchedOrderEntry.timeline = [
        createTimelineEvent("payment", tlLabel, "payment", now),
        ...matchedOrderEntry.timeline,
      ].slice(0, 120);
      matchedOrderEntry.updatedAt = now;
      ows.records[matchedOrderEntry.key] = matchedOrderEntry;
      ows.updatedAt = now;
      data.ordersWorkspaces[targetUserId] = ows;
    }

    await writeStoreFile(data);
    return {
      userId: targetUserId,
      paymentRecord: updatedRec,
      pendingOrder,
      autoSendReceipt: Boolean(settings.payments.autoSendReceipt && isSettlingStatus),
    };
  });
}

export function getPendingOrderByReference(
  reference: string,
): Promise<PendingStorefrontOrder | null> {
  const cleanRef = reference.trim().toLowerCase();
  if (!cleanRef) return Promise.resolve(null);
  return serialized(async () => {
    const pg = await pgGetPendingOrderByReference(reference);
    if (pg.handled) return pg.value;
    const data = await readStoreFile(true);
    const direct = data.orders.find((o) => o.paymentReference?.trim().toLowerCase() === cleanRef);
    if (direct) return direct;

    for (const [uid, pws] of Object.entries(data.paymentWorkspaces)) {
      const rec = Object.values(pws.transactions).find(
        (t) => t.reference?.trim().toLowerCase() === cleanRef,
      );
      if (!rec) continue;
      const storefront = Object.values(data.storefronts).find((s) => s.userId === uid);
      return {
        id: rec.orderId || (rec.key.startsWith("ref:") ? rec.key.slice(4) : rec.key),
        slug: storefront?.slug || "",
        userId: uid,
        orderNumber: rec.orderNumber ?? 0,
        customerName: rec.customerName || "Customer",
        customerPhone: rec.customerPhone || "",
        ...(rec.customerEmail ? { customerEmail: rec.customerEmail } : {}),
        deliveryAddress: "",
        itemsSummary: rec.itemsSummary || "Order payment",
        total: rec.orderAmount,
        status: rec.status === "confirmed" || rec.status === "overpaid" ? "paid" : "awaiting",
        channel: rec.channel || "Website · Paystack",
        paymentReference: rec.reference || reference.trim(),
        ...(rec.paymentUrl ? { paymentUrl: rec.paymentUrl } : {}),
        createdAt: rec.createdAt,
        syncedToSupabase: false,
      };
    }

    return null;
  });
}

export async function getPaymentDocumentKeyByReference(
  userId: string,
  reference: string,
): Promise<string | null> {
  const cleanRef = reference.trim().toLowerCase();
  if (!cleanRef) return null;
  const pg = await pgFindPaymentKeyByReference(userId, reference);
  if (pg.handled) return pg.value;
  const data = await readStoreFile(true);
  const pws = data.paymentWorkspaces[userId];
  if (!pws) return null;
  const rec = Object.values(pws.transactions).find(
    (t) => t.reference?.trim().toLowerCase() === cleanRef,
  );
  if (!rec) return null;
  return rec.orderId ? `ord:${rec.orderId}` : rec.key;
}

export function getPendingOrderByNumber(
  userId: string,
  orderNumber: number,
): Promise<PendingStorefrontOrder | null> {
  return serialized(async () => {
    const pg = await pgGetPendingOrderByNumber(userId, orderNumber);
    if (pg.handled) return pg.value;
    const data = await readStoreFile(true);
    return data.orders.find((o) => o.userId === userId && o.orderNumber === orderNumber) ?? null;
  });
}

export function getNextOrderNumberForUser(userId: string): Promise<number> {
  return serialized(async () => {
    const pg = await pgGetNextOrderNumber(userId);
    if (pg.handled) return pg.value;
    const data = await readStoreFile(true);
    const maxNum = data.orders
      .filter((o) => o.userId === userId)
      .reduce((m, o) => Math.max(m, o.orderNumber), 1000);
    return maxNum + 1;
  });
}

export function addPendingInquiry(
  inquiry: PendingStorefrontInquiry,
): Promise<PendingStorefrontInquiry> {
  return serialized(async () => {
    if (await pgAddPendingInquiry(inquiry)) return inquiry;
    const data = await readStoreFile(true);
    const existingIdx = data.inquiries.findIndex(
      (item) => item.id === inquiry.id && item.userId === inquiry.userId,
    );
    if (existingIdx >= 0) {
      const prev = data.inquiries[existingIdx]!;
      data.inquiries[existingIdx] = {
        ...prev,
        ...inquiry,
        syncedToSupabase: Boolean(prev.syncedToSupabase) || Boolean(inquiry.syncedToSupabase),
      };
    } else {
      data.inquiries.unshift(inquiry);
    }
    await writeStoreFile(data);
    return inquiry;
  });
}

export async function getPendingItemsForUser(userId: string): Promise<{
  orders: PendingStorefrontOrder[];
  inquiries: PendingStorefrontInquiry[];
}> {
  const pg = await pgGetPendingItemsForUser(userId, false);
  if (pg.handled) return { orders: pg.orders, inquiries: pg.inquiries };
  const data = await readStoreFile();
  return {
    orders: data.orders.filter((o) => o.userId === userId && !o.syncedToSupabase),
    inquiries: data.inquiries.filter((i) => i.userId === userId && !i.syncedToSupabase),
  };
}

export function ackPendingItemsForUser(
  userId: string,
  orderIds: string[],
  inquiryIds: string[],
): Promise<void> {
  return serialized(async () => {
    if (await pgAckPendingItemsForUser(userId, orderIds, inquiryIds)) return;
    const data = await readStoreFile(true);
    const orderSet = new Set(orderIds);
    const inquirySet = new Set(inquiryIds);
    for (const o of data.orders) {
      if (o.userId === userId && orderSet.has(o.id)) {
        o.syncedToSupabase = true;
      }
    }
    for (const inq of data.inquiries) {
      if (inq.userId === userId && inquirySet.has(inq.id)) {
        inq.syncedToSupabase = true;
      }
    }
    await writeStoreFile(data);
  });
}

const DEFAULT_QUICK_REPLIES: InboxQuickReply[] = [
  {
    id: "qr_confirm",
    title: "Order received",
    body: "Thank you for reaching out! We have received your order details and will confirm stock and dispatch shortly.",
    channel: "all",
  },
  {
    id: "qr_delivery",
    title: "Delivery fee & timeline",
    body: "Lagos delivery is 24 hours (₦2,500–₦3,500 depending on location). Nationwide waybill takes 2–4 working days.",
    channel: "all",
  },
  {
    id: "qr_payment",
    title: "Payment confirmation",
    body: "You can complete payment securely using the Paystack link above, or reply here once your transfer is sent so we dispatch right away.",
    channel: "all",
  },
];

function ensureWorkspace(raw?: TenantInboxWorkspacePublic): TenantInboxWorkspacePublic {
  if (!raw) {
    return {
      threadMeta: {},
      quickReplies: [...DEFAULT_QUICK_REPLIES],
      staff: [],
      pendingSuggestions: {},
    };
  }
  return {
    threadMeta: raw.threadMeta && typeof raw.threadMeta === "object" ? raw.threadMeta : {},
    quickReplies: Array.isArray(raw.quickReplies) ? raw.quickReplies : [...DEFAULT_QUICK_REPLIES],
    staff: Array.isArray(raw.staff) ? raw.staff : [],
    pendingSuggestions:
      raw.pendingSuggestions && typeof raw.pendingSuggestions === "object"
        ? raw.pendingSuggestions
        : {},
  };
}

export async function getTenantInboxWorkspace(userId: string): Promise<TenantInboxWorkspacePublic> {
  const pg = await pgGetInboxWorkspace(userId);
  if (pg.handled) {
    return {
      threadMeta: pg.value.threadMeta,
      quickReplies:
        pg.value.quickReplies.length > 0 ? pg.value.quickReplies : [...DEFAULT_QUICK_REPLIES],
      staff: pg.value.staff,
      pendingSuggestions: pg.value.pendingSuggestions,
    };
  }
  const data = await readStoreFile();
  return ensureWorkspace(data.inboxWorkspaces[userId]);
}

export function updateTenantThreadMeta(
  userId: string,
  conversationId: string,
  patch: Partial<InboxThreadMeta>,
): Promise<InboxThreadMeta> {
  return serialized(async () => {
    const pg = await pgUpdateThreadMeta(userId, conversationId, patch);
    if (pg.handled) return pg.value;
    const data = await readStoreFile(true);
    const ws = ensureWorkspace(data.inboxWorkspaces[userId]);
    const current = ws.threadMeta[conversationId] ?? {
      conversationId,
      internalNote: "",
    };
    const next: InboxThreadMeta = {
      ...current,
      ...patch,
      conversationId,
      updatedAt: new Date().toISOString(),
    };
    ws.threadMeta[conversationId] = next;
    data.inboxWorkspaces[userId] = ws;
    await writeStoreFile(data);
    return next;
  });
}

export async function recordInboxMessageDelivery(
  userId: string,
  conversationId: string,
  delivery: InboxMessageDelivery,
  threadPatch?: Partial<InboxThreadMeta>,
): Promise<InboxThreadMeta> {
  const currentWs = await getTenantInboxWorkspace(userId);
  const currentThread = currentWs.threadMeta[conversationId];
  const existingMap = currentThread?.messageDeliveries ?? {};
  // Keep latest 150 message delivery entries per thread to keep JSONB payload compact.
  const trimmedEntries = Object.entries({
    ...existingMap,
    [delivery.messageId]: delivery,
  }).slice(-150);
  return updateTenantThreadMeta(userId, conversationId, {
    ...threadPatch,
    messageDeliveries: Object.fromEntries(trimmedEntries),
  });
}

export async function appendInboxWhisperNote(
  userId: string,
  conversationId: string,
  note: InboxWhisperNote,
): Promise<InboxThreadMeta> {
  const currentWs = await getTenantInboxWorkspace(userId);
  const existing = currentWs.threadMeta[conversationId]?.whisperNotes ?? [];
  const nextNotes = [...existing, note].slice(-100);
  return updateTenantThreadMeta(userId, conversationId, {
    whisperNotes: nextNotes,
  });
}

export async function deleteInboxWhisperNote(
  userId: string,
  conversationId: string,
  noteId: string,
): Promise<InboxThreadMeta> {
  const currentWs = await getTenantInboxWorkspace(userId);
  const existing = currentWs.threadMeta[conversationId]?.whisperNotes ?? [];
  const nextNotes = existing.filter((n) => n.id !== noteId);
  return updateTenantThreadMeta(userId, conversationId, {
    whisperNotes: nextNotes,
  });
}

export async function reconcileInboxMessageDeliveryReceipt(params: {
  userId: string;
  provider: "whatsapp" | "instagram" | "facebook";
  status: InboxDeliveryStatus;
  timestampIso: string;
  providerMessageIds?: string[] | undefined;
  watermarkMs?: number | undefined;
  senderScopedId?: string | undefined;
  errorCode?: string | undefined;
  errorMessage?: string | undefined;
}): Promise<{ updated: number }> {
  const ws = await getTenantInboxWorkspace(params.userId);
  const idsSet = new Set((params.providerMessageIds ?? []).map((id) => id.trim()).filter(Boolean));
  const rankMap: Record<InboxDeliveryStatus, number> = {
    queued: 0,
    failed: 1,
    sent: 2,
    delivered: 3,
    read: 4,
  };
  let updated = 0;

  for (const thread of Object.values(ws.threadMeta)) {
    const deliveries = thread.messageDeliveries;
    if (!deliveries) continue;

    const matchesSender = Boolean(
      params.senderScopedId &&
        thread.externalCustomerId &&
        thread.externalCustomerId === params.senderScopedId &&
        thread.provider === params.provider,
    );

    let threadChanged = false;
    const nextDeliveries: Record<string, InboxMessageDelivery> = { ...deliveries };

    for (const [msgId, rec] of Object.entries(deliveries)) {
      if (rec.provider !== params.provider) continue;
      const matchesById = Boolean(rec.providerMessageId && idsSet.has(rec.providerMessageId));
      const sentMs = rec.sentAt ? Date.parse(rec.sentAt) : NaN;
      const matchesByWatermark = Boolean(
        !matchesById &&
          matchesSender &&
          typeof params.watermarkMs === "number" &&
          Number.isFinite(params.watermarkMs) &&
          Number.isFinite(sentMs) &&
          sentMs <= params.watermarkMs,
      );
      if (!matchesById && !matchesByWatermark) continue;

      const allowAdvance =
        params.status === "failed"
          ? rec.status === "queued" || rec.status === "sent"
          : rankMap[params.status] > rankMap[rec.status];
      if (!allowAdvance) continue;

      threadChanged = true;
      updated++;
      nextDeliveries[msgId] = {
        ...rec,
        status: params.status,
        ...(params.status === "failed"
          ? {
              ...(params.errorCode ? { errorCode: params.errorCode } : {}),
              ...(params.errorMessage ? { errorMessage: params.errorMessage } : {}),
            }
          : {
              errorCode: undefined,
              errorMessage: undefined,
            }),
        ...(params.status === "delivered"
          ? { deliveredAt: rec.deliveredAt || params.timestampIso }
          : {}),
        ...(params.status === "read"
          ? {
              deliveredAt: rec.deliveredAt || params.timestampIso,
              readAt: rec.readAt || params.timestampIso,
            }
          : {}),
        updatedAt: params.timestampIso,
      };
    }

    if (threadChanged) {
      await updateTenantThreadMeta(params.userId, thread.conversationId, {
        messageDeliveries: nextDeliveries,
      });
    }
  }

  return { updated };
}

export function saveTenantQuickReplies(
  userId: string,
  quickReplies: InboxQuickReply[],
): Promise<InboxQuickReply[]> {
  return serialized(async () => {
    if (await pgSaveQuickReplies(userId, quickReplies)) return quickReplies;
    const data = await readStoreFile(true);
    const ws = ensureWorkspace(data.inboxWorkspaces[userId]);
    ws.quickReplies = quickReplies;
    data.inboxWorkspaces[userId] = ws;
    await writeStoreFile(data);
    return ws.quickReplies;
  });
}

export function saveTenantStaff(
  userId: string,
  staff: InboxStaffMember[],
): Promise<InboxStaffMember[]> {
  return serialized(async () => {
    if (await pgSaveInboxStaff(userId, staff)) return staff;
    const data = await readStoreFile(true);
    const ws = ensureWorkspace(data.inboxWorkspaces[userId]);
    ws.staff = staff;
    data.inboxWorkspaces[userId] = ws;
    await writeStoreFile(data);
    return ws.staff;
  });
}

export function saveTenantSuggestedReply(
  userId: string,
  conversationId: string,
  suggestion: InboxSuggestedReply | null,
): Promise<void> {
  return serialized(async () => {
    if (await pgSaveSuggestedReply(userId, conversationId, suggestion)) return;
    const data = await readStoreFile(true);
    const ws = ensureWorkspace(data.inboxWorkspaces[userId]);
    if (suggestion) {
      ws.pendingSuggestions[conversationId] = suggestion;
    } else {
      delete ws.pendingSuggestions[conversationId];
    }
    data.inboxWorkspaces[userId] = ws;
    await writeStoreFile(data);
  });
}

const SAFE_MEDIA_ID_REGEX = /^[a-zA-Z0-9_-]{4,80}$/;

export function saveTenantInboxMedia(params: {
  userId: string;
  mediaId: string;
  mimeType: string;
  bytes: Buffer;
}): Promise<StoredInboxMediaMeta> {
  if (!SAFE_MEDIA_ID_REGEX.test(params.mediaId)) {
    throw new Error("Invalid media identifier");
  }
  const storageKey = `media/${params.userId}/${params.mediaId}`;
  return serialized(async () => {
    const admin = getSupabaseAdminClient();
    if (admin) {
      await ensureStorageBucket(admin);
      const { error } = await admin.storage.from(STORAGE_BUCKET).upload(storageKey, params.bytes, {
        contentType: params.mimeType,
        upsert: true,
      });
      if (error) {
        throw new Error(`Could not save media: ${error.message}`);
      }
    } else {
      const localPath = path.resolve(DATA_DIR, "media", params.userId, params.mediaId);
      assertConfinedDataPath(localPath);
      await mkdir(path.dirname(localPath), { recursive: true });
      await writeFile(localPath, params.bytes);
    }

    const meta: StoredInboxMediaMeta = {
      id: params.mediaId,
      userId: params.userId,
      mimeType: params.mimeType,
      sizeBytes: params.bytes.byteLength,
      storageKey,
      createdAt: new Date().toISOString(),
    };

    const savedInPg = await pgSaveMediaAssetMeta({ ...meta, scope: "inbox" });
    if (!savedInPg) {
      const data = await readStoreFile(true);
      data.mediaIndex[params.mediaId] = meta;
      await writeStoreFile(data);
    }
    return meta;
  });
}

export async function readTenantInboxMedia(
  userId: string,
  mediaId: string,
): Promise<{ meta: StoredInboxMediaMeta; bytes: Buffer } | null> {
  if (!SAFE_MEDIA_ID_REGEX.test(mediaId)) return null;
  const pgMeta = await pgGetMediaAssetMeta(mediaId, "inbox");
  let meta: StoredInboxMediaMeta | undefined = pgMeta.handled
    ? (pgMeta.value ?? undefined)
    : undefined;
  if (!pgMeta.handled) {
    let data = await readStoreFile();
    meta = data.mediaIndex[mediaId];
    if (!meta) {
      data = await readStoreFile(true);
      meta = data.mediaIndex[mediaId];
    }
  }
  if (meta && meta.userId !== userId) return null;

  const storageKey = meta?.storageKey || `media/${userId}/${mediaId}`;
  const admin = getSupabaseAdminClient();
  if (admin) {
    const { data: blob, error } = await admin.storage.from(STORAGE_BUCKET).download(storageKey);
    if (!error && blob) {
      const bytes = Buffer.from(await blob.arrayBuffer());
      const effectiveMeta: StoredInboxMediaMeta = meta ?? {
        id: mediaId,
        userId,
        mimeType: sniffCatalogMediaMime(bytes, "image/png"),
        sizeBytes: bytes.byteLength,
        storageKey,
        createdAt: new Date().toISOString(),
      };
      return { meta: effectiveMeta, bytes };
    }
    return null;
  }

  const localPath = path.resolve(DATA_DIR, "media", userId, mediaId);
  assertConfinedDataPath(localPath);
  try {
    const bytes = await readFile(localPath);
    const effectiveMeta: StoredInboxMediaMeta = meta ?? {
      id: mediaId,
      userId,
      mimeType: sniffCatalogMediaMime(bytes, "image/png"),
      sizeBytes: bytes.byteLength,
      storageKey,
      createdAt: new Date().toISOString(),
    };
    return { meta: effectiveMeta, bytes };
  } catch {
    return null;
  }
}

function sniffCatalogMediaMime(bytes: Buffer, fallbackMime?: string): string {
  if (
    bytes.byteLength >= 12 &&
    bytes.subarray(0, 4).toString("ascii") === "RIFF" &&
    bytes.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "image/webp";
  }
  if (bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    bytes.byteLength >= 4 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return "image/png";
  }
  if (bytes.byteLength >= 4 && bytes.subarray(0, 4).toString("ascii") === "GIF8") {
    return "image/gif";
  }
  if (
    bytes.byteLength >= 4 &&
    bytes[0] === 0x1a &&
    bytes[1] === 0x45 &&
    bytes[2] === 0xdf &&
    bytes[3] === 0xa3
  ) {
    return "video/webm";
  }
  if (bytes.byteLength >= 8 && bytes.subarray(4, 8).toString("ascii") === "ftyp") {
    return "video/mp4";
  }
  return fallbackMime || "application/octet-stream";
}

export function savePublicCatalogMedia(params: {
  userId: string;
  mediaId: string;
  kind: "image" | "video";
  mimeType: string;
  bytes: Buffer;
}): Promise<StoredCatalogMediaMeta> {
  if (!SAFE_MEDIA_ID_REGEX.test(params.mediaId)) {
    throw new Error("Invalid catalog media identifier");
  }
  const storageKey = `catalog-media/${params.userId}/${params.mediaId}`;
  return serialized(async () => {
    const admin = getSupabaseAdminClient();
    if (admin) {
      await ensureStorageBucket(admin);
      const { error } = await admin.storage.from(STORAGE_BUCKET).upload(storageKey, params.bytes, {
        contentType: params.mimeType,
        upsert: true,
      });
      if (error) {
        throw new Error(`Could not save catalog media: ${error.message}`);
      }
    } else {
      const localPath = path.resolve(DATA_DIR, "catalog-media", params.userId, params.mediaId);
      assertConfinedDataPath(localPath);
      await mkdir(path.dirname(localPath), { recursive: true });
      await writeFile(localPath, params.bytes);
    }

    const meta: StoredCatalogMediaMeta = {
      id: params.mediaId,
      userId: params.userId,
      kind: params.kind,
      mimeType: params.mimeType,
      sizeBytes: params.bytes.byteLength,
      storageKey,
      createdAt: new Date().toISOString(),
    };

    const savedInPg = await pgSaveMediaAssetMeta({ ...meta, scope: "catalog" });
    if (!savedInPg) {
      const data = await readStoreFile(true);
      data.catalogMediaIndex[params.mediaId] = meta;
      await writeStoreFile(data);
    }
    return meta;
  });
}

export async function readPublicCatalogMedia(
  mediaId: string,
): Promise<{ meta: StoredCatalogMediaMeta; bytes: Buffer } | null> {
  if (!SAFE_MEDIA_ID_REGEX.test(mediaId)) return null;
  const pgMeta = await pgGetMediaAssetMeta(mediaId, "catalog");
  let data: StoreDataFile | null = null;
  let meta: StoredCatalogMediaMeta | undefined;
  if (pgMeta.handled && pgMeta.value) {
    meta = {
      id: pgMeta.value.id,
      userId: pgMeta.value.userId,
      kind: pgMeta.value.kind === "video" ? "video" : "image",
      mimeType: pgMeta.value.mimeType,
      sizeBytes: pgMeta.value.sizeBytes,
      storageKey: pgMeta.value.storageKey,
      createdAt: pgMeta.value.createdAt,
    };
  } else if (!pgMeta.handled) {
    data = await readStoreFile();
    meta = data.catalogMediaIndex[mediaId];
    if (!meta) {
      data = await readStoreFile(true);
      meta = data.catalogMediaIndex[mediaId];
    }
  }

  const admin = getSupabaseAdminClient();
  if (meta) {
    if (admin) {
      const { data: blob, error } = await admin.storage
        .from(STORAGE_BUCKET)
        .download(meta.storageKey);
      if (!error && blob) {
        const bytes = Buffer.from(await blob.arrayBuffer());
        return {
          meta: { ...meta, mimeType: sniffCatalogMediaMime(bytes, meta.mimeType) },
          bytes,
        };
      }
    } else {
      const localPath = path.resolve(DATA_DIR, "catalog-media", meta.userId, mediaId);
      assertConfinedDataPath(localPath);
      try {
        const bytes = await readFile(localPath);
        return {
          meta: { ...meta, mimeType: sniffCatalogMediaMime(bytes, meta.mimeType) },
          bytes,
        };
      } catch {
        // Fall through to directory probe below
      }
    }
  }

  // Fallback recovery: if catalogMediaIndex missed an entry due to concurrent writes or worker lag,
  // probe storage directly across known tenant folders under catalog-media/<userId>/<mediaId>.
  const candidateUserIds = new Set<string>();
  if (data) {
    for (const sf of Object.values(data.storefronts)) {
      if (sf.userId) candidateUserIds.add(sf.userId);
    }
    for (const uid of Object.keys(data.catalogWorkspaces)) candidateUserIds.add(uid);
    for (const uid of Object.keys(data.settingsWorkspaces)) candidateUserIds.add(uid);
    for (const uid of Object.keys(data.channels)) candidateUserIds.add(uid);
  }

  if (admin) {
    try {
      const { data: listed } = await admin.storage
        .from(STORAGE_BUCKET)
        .list("catalog-media", { limit: 200 });
      for (const entry of listed ?? []) {
        if (entry.name && entry.name !== mediaId) {
          candidateUserIds.add(entry.name);
        }
      }
    } catch {
      // Continue with known tenant IDs
    }

    for (const uid of candidateUserIds) {
      const storageKey = `catalog-media/${uid}/${mediaId}`;
      const { data: blob, error } = await admin.storage.from(STORAGE_BUCKET).download(storageKey);
      if (!error && blob) {
        const bytes = Buffer.from(await blob.arrayBuffer());
        const mimeType = sniffCatalogMediaMime(bytes);
        return {
          meta: {
            id: mediaId,
            userId: uid,
            kind: mimeType.startsWith("video/") ? "video" : "image",
            mimeType,
            sizeBytes: bytes.byteLength,
            storageKey,
            createdAt: new Date().toISOString(),
          },
          bytes,
        };
      }
    }
    return null;
  }

  try {
    const localRoot = path.resolve(DATA_DIR, "catalog-media");
    assertConfinedDataPath(localRoot);
    const dirs = await readdir(localRoot);
    for (const d of dirs) {
      if (d) candidateUserIds.add(d);
    }
  } catch {
    // Directory may not exist yet
  }

  for (const uid of candidateUserIds) {
    const localPath = path.resolve(DATA_DIR, "catalog-media", uid, mediaId);
    assertConfinedDataPath(localPath);
    try {
      const bytes = await readFile(localPath);
      const mimeType = sniffCatalogMediaMime(bytes);
      return {
        meta: {
          id: mediaId,
          userId: uid,
          kind: mimeType.startsWith("video/") ? "video" : "image",
          mimeType,
          sizeBytes: bytes.byteLength,
          storageKey: `catalog-media/${uid}/${mediaId}`,
          createdAt: new Date().toISOString(),
        },
        bytes,
      };
    } catch {
      // Try next candidate folder
    }
  }

  return null;
}

export function createDefaultSettingsWorkspace(): TenantSettingsWorkspace {
  const now = new Date().toISOString();
  return {
    businessProfile: {
      logoUrl: "",
      tagline: "",
      city: "Lagos",
      hours: [
        { day: "Mon", open: true, from: "08:30", to: "18:30" },
        { day: "Tue", open: true, from: "08:30", to: "18:30" },
        { day: "Wed", open: true, from: "08:30", to: "18:30" },
        { day: "Thu", open: true, from: "08:30", to: "18:30" },
        { day: "Fri", open: true, from: "08:30", to: "18:30" },
        { day: "Sat", open: true, from: "09:30", to: "17:00" },
        { day: "Sun", open: false, from: "12:00", to: "16:00" },
      ],
      deliveryAreas: [
        { id: "zone_lagos_mainland", zone: "Lagos Mainland", fee: 2500, eta: "Same day / 24h" },
        { id: "zone_lagos_island", zone: "Lagos Island & Lekki", fee: 3500, eta: "Same day / 24h" },
        { id: "zone_nationwide", zone: "Nationwide Waybill", fee: 5500, eta: "2–4 working days" },
      ],
    },
    payments: {
      provider: "paystack",
      bankName: "",
      accountNumber: "",
      accountName: "",
      payoutSchedule: "daily",
      subaccountCode: "",
      checkoutCurrency: "NGN",
      autoSendReceipt: true,
      verificationStatus: "unverified",
      payoutHistory: [],
      payoutNotifications: [],
    },
    templates: [
      {
        id: "tpl_order_confirm",
        name: "order_confirmation_v1",
        category: "UTILITY",
        language: "en",
        status: "approved",
        body: "Hello {{1}}, we have received your order #{{2}} totaling {{3}}. We will notify you once dispatch starts.",
        updatedAt: now,
      },
      {
        id: "tpl_payment_reminder",
        name: "payment_link_reminder",
        category: "UTILITY",
        language: "en",
        status: "approved",
        body: "Hi {{1}}, your order #{{2}} ({{3}}) is reserved. Complete payment securely here: {{4}}",
        updatedAt: now,
      },
      {
        id: "tpl_dispatch_update",
        name: "delivery_dispatch_alert",
        category: "UTILITY",
        language: "en",
        status: "link_mode",
        body: "Good news {{1}}! Your order #{{2}} is out for delivery with {{3}}. Rider contact: {{4}}",
        updatedAt: now,
      },
      {
        id: "tpl_promo_restock",
        name: "catalog_restock_notice",
        category: "MARKETING",
        language: "en",
        status: "pending",
        body: "Hi {{1}}, fresh stock just landed at {{2}}! Tap to shop before items sell out: {{3}}",
        updatedAt: now,
      },
    ],
    notifications: {
      pushEnabled: false,
      inAppSound: true,
      newMessageAlert: true,
      newOrderAlert: true,
      paymentConfirmedAlert: true,
      unpaidReminderDigest: true,
      lowStockAlert: false,
      dailySummaryHour: "18:00",
    },
    billing: {
      planId: "free",
      messageCredits: 250,
      monthlyIncludedCredits: 250,
      creditsUsedThisMonth: 0,
      autoTopUp: false,
      invoices: [],
    },
    region: {
      language: "en-NG",
      country: "NG",
      currency: "NGN",
      timezone: "Africa/Lagos",
      dateFormat: "DD/MM/YYYY",
      timeFormat: "12h",
      autoFormatPhones: true,
    },
    privacy: {
      autoHonorOptOut: true,
      optOutKeywords: "STOP, UNSUBSCRIBE, CANCEL, NO MORE",
      optOutAutoReply:
        "You have been opted out of promotional updates. Reply START anytime to resume.",
      quietHoursEnabled: true,
      quietHoursStart: "21:00",
      quietHoursEnd: "08:00",
      suppressedContacts: [],
    },
    whatsappDispatches: [],
    updatedAt: now,
  };
}

function mergeSettingsWorkspace(raw?: Partial<TenantSettingsWorkspace>): TenantSettingsWorkspace {
  const def = createDefaultSettingsWorkspace();
  if (!raw) return def;
  return {
    businessProfile: {
      ...def.businessProfile,
      ...(raw.businessProfile ?? {}),
      hours:
        Array.isArray(raw.businessProfile?.hours) && raw.businessProfile.hours.length === 7
          ? raw.businessProfile.hours
          : def.businessProfile.hours,
      deliveryAreas: Array.isArray(raw.businessProfile?.deliveryAreas)
        ? raw.businessProfile.deliveryAreas
        : def.businessProfile.deliveryAreas,
    },
    payments: { ...def.payments, ...(raw.payments ?? {}) },
    templates: Array.isArray(raw.templates) ? raw.templates : def.templates,
    whatsappDispatches: Array.isArray(raw.whatsappDispatches)
      ? raw.whatsappDispatches.slice(0, 500)
      : [],
    notifications: { ...def.notifications, ...(raw.notifications ?? {}) },
    billing: (() => {
      const merged = {
        ...def.billing,
        ...(raw.billing ?? {}),
      };
      const normalizedPlan = normalizePlanId(merged.planId as string);
      const spec = getUnifiedPlanSpec(normalizedPlan);
      const invoices = Array.isArray(raw.billing?.invoices)
        ? raw.billing.invoices.map((inv) => ({
            ...inv,
            ...(inv.planId ? { planId: normalizePlanId(inv.planId as string) } : {}),
          }))
        : def.billing.invoices;
      return {
        ...merged,
        planId: normalizedPlan,
        monthlyIncludedCredits:
          typeof raw.billing?.monthlyIncludedCredits === "number" &&
          raw.billing.monthlyIncludedCredits > 0 &&
          (raw.billing?.planId as string) === normalizedPlan
            ? raw.billing.monthlyIncludedCredits
            : spec.monthlyCredits,
        invoices,
      };
    })(),
    region: { ...def.region, ...(raw.region ?? {}) },
    privacy: {
      ...def.privacy,
      ...(raw.privacy ?? {}),
      suppressedContacts: Array.isArray(raw.privacy?.suppressedContacts)
        ? raw.privacy.suppressedContacts
        : def.privacy.suppressedContacts,
    },
    updatedAt: raw.updatedAt || def.updatedAt,
  };
}

export async function getTenantSettingsWorkspace(userId: string): Promise<TenantSettingsWorkspace> {
  const pg = await pgGetSettingsWorkspace(userId);
  if (pg.handled) return mergeSettingsWorkspace(pg.value ?? undefined);
  const data = await readStoreFile();
  return mergeSettingsWorkspace(data.settingsWorkspaces[userId]);
}

export function updateTenantSettingsWorkspace(
  userId: string,
  updater: (current: TenantSettingsWorkspace) => TenantSettingsWorkspace,
): Promise<TenantSettingsWorkspace> {
  return serialized(async () => {
    const pg = await pgUpdateSettingsWorkspace(userId, mergeSettingsWorkspace, updater);
    if (pg.handled) return pg.value;
    const data = await readStoreFile(true);
    const current = mergeSettingsWorkspace(data.settingsWorkspaces[userId]);
    const next: TenantSettingsWorkspace = {
      ...updater(current),
      updatedAt: new Date().toISOString(),
    };
    data.settingsWorkspaces[userId] = next;
    await writeStoreFile(data);
    return next;
  });
}

export async function getTenantOrdersWorkspace(userId: string): Promise<TenantOrdersWorkspace> {
  const pg = await pgGetOrdersWorkspace(userId);
  if (pg.handled) return pg.value;
  const data = await readStoreFile();
  const ws = data.ordersWorkspaces[userId];
  if (!ws || typeof ws !== "object") {
    return { records: {}, updatedAt: new Date().toISOString() };
  }
  return {
    records: ws.records && typeof ws.records === "object" ? ws.records : {},
    updatedAt: ws.updatedAt || new Date().toISOString(),
  };
}

export function updateTenantOrdersWorkspace(
  userId: string,
  updater: (current: TenantOrdersWorkspace) => TenantOrdersWorkspace,
): Promise<TenantOrdersWorkspace> {
  return serialized(async () => {
    const pg = await pgGetOrdersWorkspace(userId);
    if (pg.handled) {
      const prevKeys = Object.keys(pg.value.records);
      const next: TenantOrdersWorkspace = {
        ...updater(pg.value),
        updatedAt: new Date().toISOString(),
      };
      if (await pgSyncOrdersWorkspace(userId, next, prevKeys)) return next;
    }
    const data = await readStoreFile(true);
    const raw = data.ordersWorkspaces[userId];
    const current: TenantOrdersWorkspace = {
      records: raw?.records && typeof raw.records === "object" ? raw.records : {},
      updatedAt: raw?.updatedAt || new Date().toISOString(),
    };
    const next: TenantOrdersWorkspace = {
      ...updater(current),
      updatedAt: new Date().toISOString(),
    };
    data.ordersWorkspaces[userId] = next;
    await writeStoreFile(data);
    return next;
  });
}

export async function getTenantPaymentsWorkspace(userId: string): Promise<TenantPaymentsWorkspace> {
  const pg = await pgGetPaymentsWorkspace(userId);
  if (pg.handled) return pg.value;
  const data = await readStoreFile();
  const ws = data.paymentWorkspaces[userId];
  if (!ws || typeof ws !== "object") {
    return { transactions: {}, updatedAt: new Date().toISOString() };
  }
  return {
    transactions: ws.transactions && typeof ws.transactions === "object" ? ws.transactions : {},
    updatedAt: ws.updatedAt || new Date().toISOString(),
  };
}

export function updateTenantPaymentsWorkspace(
  userId: string,
  updater: (current: TenantPaymentsWorkspace) => TenantPaymentsWorkspace,
): Promise<TenantPaymentsWorkspace> {
  return serialized(async () => {
    const pg = await pgGetPaymentsWorkspace(userId);
    if (pg.handled) {
      const prevKeys = Object.keys(pg.value.transactions);
      const next: TenantPaymentsWorkspace = {
        ...updater(pg.value),
        updatedAt: new Date().toISOString(),
      };
      if (await pgSyncPaymentsWorkspace(userId, next, prevKeys)) return next;
    }
    const data = await readStoreFile(true);
    const raw = data.paymentWorkspaces[userId];
    const current: TenantPaymentsWorkspace = {
      transactions:
        raw?.transactions && typeof raw.transactions === "object" ? raw.transactions : {},
      updatedAt: raw?.updatedAt || new Date().toISOString(),
    };
    const next: TenantPaymentsWorkspace = {
      ...updater(current),
      updatedAt: new Date().toISOString(),
    };
    data.paymentWorkspaces[userId] = next;
    await writeStoreFile(data);
    return next;
  });
}

export async function getTenantCustomersWorkspace(
  userId: string,
): Promise<TenantCustomersWorkspace> {
  const pg = await pgGetCustomersWorkspace(userId);
  if (pg.handled) return pg.value;
  const data = await readStoreFile();
  const ws = data.customerWorkspaces[userId];
  if (!ws || typeof ws !== "object") {
    return { profiles: {}, updatedAt: new Date().toISOString() };
  }
  return {
    profiles: ws.profiles && typeof ws.profiles === "object" ? ws.profiles : {},
    updatedAt: ws.updatedAt || new Date().toISOString(),
  };
}

export function updateTenantCustomersWorkspace(
  userId: string,
  updater: (current: TenantCustomersWorkspace) => TenantCustomersWorkspace,
): Promise<TenantCustomersWorkspace> {
  return serialized(async () => {
    const pg = await pgGetCustomersWorkspace(userId);
    if (pg.handled) {
      const prevKeys = Object.keys(pg.value.profiles);
      const next: TenantCustomersWorkspace = {
        ...updater(pg.value),
        updatedAt: new Date().toISOString(),
      };
      if (await pgSyncCustomersWorkspace(userId, next, prevKeys)) return next;
    }
    const data = await readStoreFile(true);
    const raw = data.customerWorkspaces[userId];
    const current: TenantCustomersWorkspace = {
      profiles: raw?.profiles && typeof raw.profiles === "object" ? raw.profiles : {},
      updatedAt: raw?.updatedAt || new Date().toISOString(),
    };
    const next: TenantCustomersWorkspace = {
      ...updater(current),
      updatedAt: new Date().toISOString(),
    };
    data.customerWorkspaces[userId] = next;
    await writeStoreFile(data);
    return next;
  });
}

function buildDefaultFollowUpsWorkspace(
  shopName?: string,
  raw?: Partial<TenantFollowUpsWorkspace>,
): TenantFollowUpsWorkspace {
  const now = new Date().toISOString();
  const policyParsed = FollowUpSchedulePolicySchema.safeParse(raw?.policy ?? {});
  const defaultPolicy = policyParsed.success
    ? policyParsed.data
    : {
        globalCooldownDays: 3,
        maxMessagesPer30Days: 4,
        respectQuietHours: true,
        quietHoursStart: "21:00",
        quietHoursEnd: "08:00",
        appendOptOutFooter: true,
      };
  const hasRules = Array.isArray(raw?.rules) && raw.rules.length > 0;
  const samplesSeeded = raw?.samplesSeeded === true;
  const rules = hasRules ? raw.rules! : createStarterFollowUpRules(now);
  const drafts = Array.isArray(raw?.drafts)
    ? raw.drafts
    : samplesSeeded
      ? []
      : createStarterSampleDrafts(shopName, now);

  return {
    rules,
    drafts,
    policy: defaultPolicy,
    samplesSeeded: raw?.samplesSeeded ?? true,
    updatedAt: raw?.updatedAt || now,
  };
}

export async function getTenantFollowUpsWorkspace(
  userId: string,
  shopName?: string,
): Promise<TenantFollowUpsWorkspace> {
  const pg = await pgGetFollowUpsWorkspace(userId);
  if (pg.handled) {
    const sfRes = shopName ? null : await pgGetStorefrontByUserId(userId);
    const effectiveShopName = shopName || sfRes?.value?.businessName || "Oja Shop";
    const existing = pg.value;
    if (
      existing &&
      existing.samplesSeeded &&
      Array.isArray(existing.rules) &&
      existing.rules.length > 0
    ) {
      return buildDefaultFollowUpsWorkspace(effectiveShopName, existing);
    }
    const initialized = buildDefaultFollowUpsWorkspace(effectiveShopName, existing ?? undefined);
    await pgSyncFollowUpsWorkspace(userId, initialized);
    return initialized;
  }
  const data = await readStoreFile();
  const existing = data.followUpsWorkspaces[userId];
  const storefront = Object.values(data.storefronts).find((s) => s.userId === userId);
  const effectiveShopName = shopName || storefront?.businessName || "Oja Shop";
  if (
    existing &&
    existing.samplesSeeded &&
    Array.isArray(existing.rules) &&
    existing.rules.length > 0
  ) {
    return buildDefaultFollowUpsWorkspace(effectiveShopName, existing);
  }
  return serialized(async () => {
    const latestData = await readStoreFile(true);
    const cur = latestData.followUpsWorkspaces[userId];
    const initialized = buildDefaultFollowUpsWorkspace(effectiveShopName, cur);
    latestData.followUpsWorkspaces[userId] = initialized;
    await writeStoreFile(latestData);
    return initialized;
  });
}

export function updateTenantFollowUpsWorkspace(
  userId: string,
  updater: (current: TenantFollowUpsWorkspace) => TenantFollowUpsWorkspace,
  shopName?: string,
): Promise<TenantFollowUpsWorkspace> {
  return serialized(async () => {
    const pg = await pgGetFollowUpsWorkspace(userId);
    if (pg.handled) {
      const sfRes = shopName ? null : await pgGetStorefrontByUserId(userId);
      const effectiveShopName = shopName || sfRes?.value?.businessName || "Oja Shop";
      const current = buildDefaultFollowUpsWorkspace(effectiveShopName, pg.value ?? undefined);
      const next: TenantFollowUpsWorkspace = {
        ...updater(current),
        samplesSeeded: true,
        updatedAt: new Date().toISOString(),
      };
      if (await pgSyncFollowUpsWorkspace(userId, next)) return next;
    }
    const data = await readStoreFile(true);
    const storefront = Object.values(data.storefronts).find((s) => s.userId === userId);
    const effectiveShopName = shopName || storefront?.businessName || "Oja Shop";
    const current = buildDefaultFollowUpsWorkspace(
      effectiveShopName,
      data.followUpsWorkspaces[userId],
    );
    const next: TenantFollowUpsWorkspace = {
      ...updater(current),
      samplesSeeded: true,
      updatedAt: new Date().toISOString(),
    };
    data.followUpsWorkspaces[userId] = next;
    await writeStoreFile(data);
    return next;
  });
}

export async function getTenantCatalogWorkspace(userId: string): Promise<TenantCatalogWorkspace> {
  const pg = await pgGetCatalogWorkspace(userId);
  if (pg.handled) return pg.value;
  const data = await readStoreFile();
  const ws = data.catalogWorkspaces[userId];
  if (!ws || typeof ws !== "object") {
    return { products: {}, importLogs: [], updatedAt: new Date().toISOString() };
  }
  return {
    products: ws.products && typeof ws.products === "object" ? ws.products : {},
    importLogs: Array.isArray(ws.importLogs) ? ws.importLogs : [],
    updatedAt: ws.updatedAt || new Date().toISOString(),
  };
}

export function updateTenantCatalogWorkspace(
  userId: string,
  updater: (current: TenantCatalogWorkspace) => TenantCatalogWorkspace,
): Promise<TenantCatalogWorkspace> {
  return serialized(async () => {
    const pg = await pgGetCatalogWorkspace(userId);
    if (pg.handled) {
      const prevKeys = Object.keys(pg.value.products);
      const next: TenantCatalogWorkspace = {
        ...updater(pg.value),
        updatedAt: new Date().toISOString(),
      };
      if (await pgSyncCatalogWorkspace(userId, next, prevKeys)) return next;
    }
    const data = await readStoreFile(true);
    const raw = data.catalogWorkspaces[userId];
    const current: TenantCatalogWorkspace = {
      products: raw?.products && typeof raw.products === "object" ? raw.products : {},
      importLogs: Array.isArray(raw?.importLogs) ? raw.importLogs : [],
      updatedAt: raw?.updatedAt || new Date().toISOString(),
    };
    const next: TenantCatalogWorkspace = {
      ...updater(current),
      updatedAt: new Date().toISOString(),
    };
    data.catalogWorkspaces[userId] = next;
    await writeStoreFile(data);
    return next;
  });
}

export async function getTenantInsightsWorkspace(userId: string): Promise<TenantInsightsWorkspace> {
  const pg = await pgGetInsightsWorkspace(userId);
  if (pg.handled) return pg.value;
  const data = await readStoreFile();
  const ws = data.insightsWorkspaces[userId];
  if (!ws || typeof ws !== "object") {
    return { updatedAt: new Date().toISOString() };
  }
  return {
    ...(ws.lastAiBrief ? { lastAiBrief: ws.lastAiBrief } : {}),
    updatedAt: ws.updatedAt || new Date().toISOString(),
  };
}

export function updateTenantInsightsWorkspace(
  userId: string,
  updater: (current: TenantInsightsWorkspace) => TenantInsightsWorkspace,
): Promise<TenantInsightsWorkspace> {
  return serialized(async () => {
    const pg = await pgUpdateInsightsWorkspace(userId, updater);
    if (pg.handled) return pg.value;
    const data = await readStoreFile(true);
    const raw = data.insightsWorkspaces[userId];
    const current: TenantInsightsWorkspace = {
      ...(raw?.lastAiBrief ? { lastAiBrief: raw.lastAiBrief } : {}),
      updatedAt: raw?.updatedAt || new Date().toISOString(),
    };
    const next: TenantInsightsWorkspace = {
      ...updater(current),
      updatedAt: new Date().toISOString(),
    };
    data.insightsWorkspaces[userId] = next;
    await writeStoreFile(data);
    return next;
  });
}

function normalizeSocialLeadsWorkspace(
  raw?: Partial<TenantSocialLeadsWorkspace>,
): TenantSocialLeadsWorkspace {
  return {
    leads: Array.isArray(raw?.leads) ? raw.leads : [],
    suppressedNoiseCount:
      typeof raw?.suppressedNoiseCount === "number" && Number.isFinite(raw.suppressedNoiseCount)
        ? Math.max(0, Math.floor(raw.suppressedNoiseCount))
        : 0,
    updatedAt: raw?.updatedAt || new Date().toISOString(),
  };
}

export async function getTenantSocialLeadsWorkspace(
  userId: string,
): Promise<TenantSocialLeadsWorkspace> {
  const pg = await pgGetSocialLeadsWorkspace(userId);
  if (pg.handled) return pg.value;
  const data = await readStoreFile();
  return normalizeSocialLeadsWorkspace(data.socialLeadsWorkspaces[userId]);
}

export function updateTenantSocialLeadsWorkspace(
  userId: string,
  updater: (current: TenantSocialLeadsWorkspace) => TenantSocialLeadsWorkspace,
): Promise<TenantSocialLeadsWorkspace> {
  return serialized(async () => {
    const pg = await pgGetSocialLeadsWorkspace(userId);
    if (pg.handled) {
      const nextRaw = updater(pg.value);
      const saved: TenantSocialLeadsWorkspace = {
        leads: nextRaw.leads.slice(0, 500),
        suppressedNoiseCount: Math.max(0, Math.floor(nextRaw.suppressedNoiseCount)),
        updatedAt: new Date().toISOString(),
      };
      if (await pgSyncSocialLeadsWorkspace(userId, saved)) return saved;
    }
    const data = await readStoreFile(true);
    const current = normalizeSocialLeadsWorkspace(data.socialLeadsWorkspaces[userId]);
    const next: TenantSocialLeadsWorkspace = {
      ...updater(current),
      updatedAt: new Date().toISOString(),
    };
    data.socialLeadsWorkspaces[userId] = {
      leads: next.leads.slice(0, 500),
      suppressedNoiseCount: Math.max(0, Math.floor(next.suppressedNoiseCount)),
      updatedAt: next.updatedAt,
    };
    await writeStoreFile(data);
    return data.socialLeadsWorkspaces[userId];
  });
}

export function appendTenantSocialLead(
  userId: string,
  lead: SocialLeadRecord,
): Promise<{ saved: SocialLeadRecord; inserted: boolean }> {
  return serialized(async () => {
    const pg = await pgAppendSocialLead(userId, lead);
    if (pg.handled) return { saved: pg.saved, inserted: pg.inserted };
    const data = await readStoreFile(true);
    const current = normalizeSocialLeadsWorkspace(data.socialLeadsWorkspaces[userId]);
    const existingIdx = current.leads.findIndex(
      (item) => item.platform === lead.platform && item.commentId === lead.commentId,
    );
    if (existingIdx >= 0 && current.leads[existingIdx]) {
      return { saved: current.leads[existingIdx], inserted: false };
    }
    const nextLeads = [lead, ...current.leads].slice(0, 500);
    data.socialLeadsWorkspaces[userId] = {
      leads: nextLeads,
      suppressedNoiseCount: current.suppressedNoiseCount,
      updatedAt: new Date().toISOString(),
    };
    await writeStoreFile(data);
    return { saved: lead, inserted: true };
  });
}

export function incrementTenantSuppressedNoise(userId: string, amount = 1): Promise<void> {
  return serialized(async () => {
    if (await pgIncrementSuppressedNoise(userId, amount)) return;
    const data = await readStoreFile(true);
    const current = normalizeSocialLeadsWorkspace(data.socialLeadsWorkspaces[userId]);
    data.socialLeadsWorkspaces[userId] = {
      leads: current.leads,
      suppressedNoiseCount: current.suppressedNoiseCount + Math.max(0, Math.floor(amount)),
      updatedAt: new Date().toISOString(),
    };
    await writeStoreFile(data);
  });
}

function normalizeSocialContentWorkspace(
  raw?: Partial<TenantSocialContentWorkspace>,
): TenantSocialContentWorkspace {
  return {
    posts: Array.isArray(raw?.posts) ? raw.posts : [],
    syncedPosts: Array.isArray(raw?.syncedPosts) ? raw.syncedPosts : [],
    ...(raw?.lastSyncedAt ? { lastSyncedAt: raw.lastSyncedAt } : {}),
    updatedAt: raw?.updatedAt || new Date().toISOString(),
  };
}

export async function getTenantSocialContentWorkspace(
  userId: string,
): Promise<TenantSocialContentWorkspace> {
  const pg = await pgGetSocialContentWorkspace(userId);
  if (pg.handled) return pg.value;
  const data = await readStoreFile();
  return normalizeSocialContentWorkspace(data.socialContentWorkspaces[userId]);
}

export function updateTenantSocialContentWorkspace(
  userId: string,
  updater: (current: TenantSocialContentWorkspace) => TenantSocialContentWorkspace,
): Promise<TenantSocialContentWorkspace> {
  return serialized(async () => {
    const pg = await pgGetSocialContentWorkspace(userId);
    if (pg.handled) {
      const next = updater(pg.value);
      const saved: TenantSocialContentWorkspace = {
        posts: next.posts.slice(0, 250),
        syncedPosts: next.syncedPosts.slice(0, 250),
        ...(next.lastSyncedAt ? { lastSyncedAt: next.lastSyncedAt } : {}),
        updatedAt: new Date().toISOString(),
      };
      if (await pgSyncSocialContentWorkspace(userId, saved)) return saved;
    }
    const data = await readStoreFile(true);
    const current = normalizeSocialContentWorkspace(data.socialContentWorkspaces[userId]);
    const next = updater(current);
    const saved: TenantSocialContentWorkspace = {
      posts: next.posts.slice(0, 250),
      syncedPosts: next.syncedPosts.slice(0, 250),
      ...(next.lastSyncedAt ? { lastSyncedAt: next.lastSyncedAt } : {}),
      updatedAt: new Date().toISOString(),
    };
    data.socialContentWorkspaces[userId] = saved;
    await writeStoreFile(data);
    return saved;
  });
}

export async function getTenantFullExportData(userId: string): Promise<{
  storefront: StorefrontSnapshot | null;
  channels: Record<string, unknown>;
  inboxWorkspace: TenantInboxWorkspacePublic;
  settings: TenantSettingsWorkspace;
  ordersWorkspace: TenantOrdersWorkspace;
  paymentWorkspace: TenantPaymentsWorkspace;
  customersWorkspace: TenantCustomersWorkspace;
  followUpsWorkspace: TenantFollowUpsWorkspace;
  catalogWorkspace: TenantCatalogWorkspace;
  insightsWorkspace: TenantInsightsWorkspace;
  socialContentWorkspace: TenantSocialContentWorkspace;
  analyticsWorkspace: TenantStorefrontAnalytics;
  abandonedBags: AbandonedBagRecord[];
  pendingOrders: PendingStorefrontOrder[];
  pendingInquiries: PendingStorefrontInquiry[];
}> {
  const data = await readStoreFile();
  const storefront = Object.values(data.storefronts).find((s) => s.userId === userId) ?? null;
  const ch = data.channels[userId];
  const bizTikTok = getTenantBusinessTikTok(ch);
  const safeChannels = {
    whatsapp: ch?.whatsapp
      ? {
          connected: ch.whatsapp.connected,
          connectionMode: ch.whatsapp.connectionMode,
          displayPhone: ch.whatsapp.displayPhone,
          phoneNumberId: ch.whatsapp.phoneNumberId,
          updatedAt: ch.whatsapp.updatedAt,
        }
      : null,
    instagram: ch?.instagram
      ? {
          connected: ch.instagram.connected,
          connectionMode: ch.instagram.connectionMode,
          handle: ch.instagram.handle,
          accountId: ch.instagram.accountId,
          updatedAt: ch.instagram.updatedAt,
        }
      : null,
    facebook: ch?.facebook
      ? {
          connected: ch.facebook.connected,
          connectionMode: ch.facebook.connectionMode,
          pageName: ch.facebook.pageName,
          pageId: ch.facebook.pageId,
          updatedAt: ch.facebook.updatedAt,
        }
      : null,
    tiktok: bizTikTok
      ? {
          connected: bizTikTok.connected,
          connectionMode: bizTikTok.connectionMode,
          accountType: bizTikTok.accountType,
          openId: bizTikTok.openId,
          username: bizTikTok.username,
          displayName: bizTikTok.displayName,
          updatedAt: bizTikTok.updatedAt,
        }
      : null,
  };

  return {
    storefront,
    channels: safeChannels,
    inboxWorkspace: ensureWorkspace(data.inboxWorkspaces[userId]),
    settings: mergeSettingsWorkspace(data.settingsWorkspaces[userId]),
    ordersWorkspace: data.ordersWorkspaces[userId] ?? {
      records: {},
      updatedAt: new Date().toISOString(),
    },
    paymentWorkspace: data.paymentWorkspaces[userId] ?? {
      transactions: {},
      updatedAt: new Date().toISOString(),
    },
    customersWorkspace: data.customerWorkspaces[userId] ?? {
      profiles: {},
      updatedAt: new Date().toISOString(),
    },
    followUpsWorkspace: buildDefaultFollowUpsWorkspace(
      storefront?.businessName,
      data.followUpsWorkspaces[userId],
    ),
    catalogWorkspace: data.catalogWorkspaces[userId] ?? {
      products: {},
      importLogs: [],
      updatedAt: new Date().toISOString(),
    },
    insightsWorkspace: data.insightsWorkspaces[userId] ?? {
      updatedAt: new Date().toISOString(),
    },
    socialContentWorkspace: normalizeSocialContentWorkspace(data.socialContentWorkspaces[userId]),
    analyticsWorkspace: createNormalizedAnalytics(data.analyticsWorkspaces[userId]),
    abandonedBags: Array.isArray(data.abandonedBags[userId]) ? data.abandonedBags[userId] : [],
    pendingOrders: data.orders.filter((o) => o.userId === userId),
    pendingInquiries: data.inquiries.filter((i) => i.userId === userId),
  };
}

export function deleteAllTenantData(userId: string): Promise<void> {
  const cleanUserId = userId.trim();
  if (
    !cleanUserId ||
    cleanUserId === "." ||
    cleanUserId === ".." ||
    cleanUserId.includes("/") ||
    cleanUserId.includes("\\")
  ) {
    return Promise.reject(new Error("Invalid user identifier"));
  }

  return serialized(async () => {
    const deletedInPg = await pgDeleteAllTenantDataTx(cleanUserId);
    workspaceStatusCache.delete(cleanUserId);
    clearMfaSecurityForTests(cleanUserId);

    const mediaStorageKeys = new Set<string>();
    if (!deletedInPg) {
      const data = await readStoreFile(true);
      for (const [slug, sf] of Object.entries(data.storefronts)) {
        if (sf.userId === cleanUserId) {
          delete data.storefronts[slug];
        }
      }
      data.orders = data.orders.filter((o) => o.userId !== cleanUserId);
      data.inquiries = data.inquiries.filter((i) => i.userId !== cleanUserId);
      delete data.channels[cleanUserId];
      delete data.inboxWorkspaces[cleanUserId];
      delete data.settingsWorkspaces[cleanUserId];
      delete data.ordersWorkspaces[cleanUserId];
      delete data.paymentWorkspaces[cleanUserId];
      delete data.customerWorkspaces[cleanUserId];
      delete data.followUpsWorkspaces[cleanUserId];
      delete data.catalogWorkspaces[cleanUserId];
      delete data.insightsWorkspaces[cleanUserId];
      delete data.socialLeadsWorkspaces[cleanUserId];
      delete data.socialContentWorkspaces[cleanUserId];
      delete data.analyticsWorkspaces[cleanUserId];
      delete data.abandonedBags[cleanUserId];
      delete data.workspaceControlsSnapshots[cleanUserId];

      for (const [mediaId, meta] of Object.entries(data.mediaIndex)) {
        if (meta.userId === cleanUserId) {
          if (meta.storageKey) mediaStorageKeys.add(meta.storageKey);
          delete data.mediaIndex[mediaId];
        }
      }
      for (const [mediaId, meta] of Object.entries(data.catalogMediaIndex)) {
        if (meta.userId === cleanUserId) {
          if (meta.storageKey) mediaStorageKeys.add(meta.storageKey);
          delete data.catalogMediaIndex[mediaId];
        }
      }
      await writeStoreFile(data);
    }

    // Purge stored binary media blobs (Supabase Storage + local fallback directories)
    const admin = getSupabaseAdminClient();
    if (admin) {
      try {
        for (const folder of ["media", "catalog-media"] as const) {
          const prefix = `${folder}/${cleanUserId}`;
          const { data: listed } = await admin.storage.from(STORAGE_BUCKET).list(prefix, {
            limit: 1000,
          });
          for (const entry of listed ?? []) {
            if (entry.name) mediaStorageKeys.add(`${prefix}/${entry.name}`);
          }
        }
        const allKeys = [...mediaStorageKeys];
        for (let i = 0; i < allKeys.length; i += 100) {
          const batch = allKeys.slice(i, i + 100);
          if (batch.length > 0) {
            await admin.storage.from(STORAGE_BUCKET).remove(batch);
          }
        }
      } catch {
        // Best-effort storage cleanup; never block account deletion
      }
    }

    for (const folder of ["media", "catalog-media"] as const) {
      try {
        const parentDir = path.resolve(DATA_DIR, folder);
        const tenantMediaDir = path.resolve(parentDir, cleanUserId);
        assertConfinedDataPath(tenantMediaDir);
        if (path.dirname(tenantMediaDir) === parentDir) {
          await rm(tenantMediaDir, { recursive: true, force: true });
        }
      } catch {
        // Ignore missing local folders
      }
    }
  });
}

function createNormalizedAnalytics(
  raw?: Partial<TenantStorefrontAnalytics>,
): TenantStorefrontAnalytics {
  return {
    storeViews: typeof raw?.storeViews === "number" ? raw.storeViews : 0,
    productViews: typeof raw?.productViews === "number" ? raw.productViews : 0,
    addToBags: typeof raw?.addToBags === "number" ? raw.addToBags : 0,
    checkoutStarts: typeof raw?.checkoutStarts === "number" ? raw.checkoutStarts : 0,
    purchases: typeof raw?.purchases === "number" ? raw.purchases : 0,
    revenue: typeof raw?.revenue === "number" ? raw.revenue : 0,
    productViewCounts:
      raw?.productViewCounts && typeof raw.productViewCounts === "object"
        ? raw.productViewCounts
        : {},
    daily: raw?.daily && typeof raw.daily === "object" ? raw.daily : {},
    updatedAt: raw?.updatedAt || new Date().toISOString(),
  };
}

function createEmptyDailyBucket(date: string): StorefrontAnalyticsDailyBucket {
  return {
    date,
    storeViews: 0,
    productViews: 0,
    addToBags: 0,
    checkoutStarts: 0,
    purchases: 0,
    revenue: 0,
  };
}

export function incrementStorefrontCouponUsage(slug: string, code: string): Promise<void> {
  const cleanSlug = slug.trim().toLowerCase();
  const cleanCode = code.trim().toUpperCase();
  if (!cleanSlug || !cleanCode) return Promise.resolve();
  return serialized(async () => {
    if (await pgIncrementStorefrontCouponUsage(cleanSlug, cleanCode)) return;
    const data = await readStoreFile(true);
    const sf = data.storefronts[cleanSlug];
    if (!sf || !Array.isArray(sf.coupons)) return;
    let changed = false;
    sf.coupons = sf.coupons.map((c) => {
      if (c.code.trim().toUpperCase() === cleanCode) {
        changed = true;
        return { ...c, usedCount: c.usedCount + 1 };
      }
      return c;
    });
    if (changed) {
      sf.updatedAt = new Date().toISOString();
      data.storefronts[cleanSlug] = sf;
      await writeStoreFile(data);
    }
  });
}

export function recordStorefrontAnalyticsEvent(params: {
  userId: string;
  event: StorefrontAnalyticsEventType;
  productId?: string | undefined;
  revenue?: number | undefined;
}): Promise<void> {
  return serialized(async () => {
    if (await pgRecordAnalyticsEvent(params)) return;
    const data = await readStoreFile(true);
    const current = createNormalizedAnalytics(data.analyticsWorkspaces[params.userId]);
    const nowIso = new Date().toISOString();
    const dayKey = nowIso.slice(0, 10);
    const dayBucket: StorefrontAnalyticsDailyBucket = {
      ...(current.daily[dayKey] ?? createEmptyDailyBucket(dayKey)),
    };

    if (params.event === "store_view") {
      current.storeViews += 1;
      dayBucket.storeViews += 1;
    } else if (params.event === "product_view") {
      current.productViews += 1;
      dayBucket.productViews += 1;
      if (params.productId) {
        current.productViewCounts[params.productId] =
          (current.productViewCounts[params.productId] ?? 0) + 1;
      }
    } else if (params.event === "add_to_bag") {
      current.addToBags += 1;
      dayBucket.addToBags += 1;
    } else if (params.event === "checkout_start") {
      current.checkoutStarts += 1;
      dayBucket.checkoutStarts += 1;
    } else if (params.event === "purchase") {
      const amount = Math.max(0, Math.round(params.revenue ?? 0));
      current.purchases += 1;
      current.revenue += amount;
      dayBucket.purchases += 1;
      dayBucket.revenue += amount;
    }

    current.daily[dayKey] = dayBucket;
    // Keep up to the most recent 60 daily buckets to bound JSON growth
    const dateKeys = Object.keys(current.daily).sort();
    if (dateKeys.length > 60) {
      for (const oldKey of dateKeys.slice(0, dateKeys.length - 60)) {
        delete current.daily[oldKey];
      }
    }
    current.updatedAt = nowIso;
    data.analyticsWorkspaces[params.userId] = current;
    await writeStoreFile(data);
  });
}

export async function getTenantStorefrontAnalytics(
  userId: string,
): Promise<TenantStorefrontAnalytics> {
  const pg = await pgGetStorefrontAnalytics(userId);
  if (pg.handled) return createNormalizedAnalytics(pg.value ?? undefined);
  const data = await readStoreFile();
  return createNormalizedAnalytics(data.analyticsWorkspaces[userId]);
}

function phoneTailDigits(phone: string): string {
  const d = (phone || "").replace(/\D/g, "");
  return d.length >= 10 ? d.slice(-10) : d;
}

export function upsertAbandonedBagRecord(bag: AbandonedBagRecord): Promise<AbandonedBagRecord> {
  return serialized(async () => {
    const pg = await pgUpsertAbandonedBag(bag);
    if (pg.handled) return pg.value;
    const data = await readStoreFile(true);
    const existingList = data.abandonedBags[bag.userId];
    const list = Array.isArray(existingList) ? [...existingList] : [];
    const targetTail = phoneTailDigits(bag.customerPhone);
    const existingIdx = list.findIndex(
      (b) =>
        b.id === bag.id ||
        (b.status === "open" &&
          targetTail.length >= 10 &&
          phoneTailDigits(b.customerPhone) === targetTail),
    );
    const nowIso = new Date().toISOString();
    let saved: AbandonedBagRecord;
    if (existingIdx >= 0 && list[existingIdx]) {
      saved = {
        ...list[existingIdx],
        ...bag,
        id: list[existingIdx].id,
        createdAt: list[existingIdx].createdAt,
        updatedAt: nowIso,
      };
      list[existingIdx] = saved;
    } else {
      saved = { ...bag, updatedAt: nowIso };
      list.unshift(saved);
    }
    data.abandonedBags[bag.userId] = list.slice(0, 120);
    await writeStoreFile(data);
    return saved;
  });
}

export async function getAbandonedBagsForUser(userId: string): Promise<AbandonedBagRecord[]> {
  const pg = await pgGetAbandonedBags(userId);
  if (pg.handled) return [...pg.value].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const data = await readStoreFile();
  const list = Array.isArray(data.abandonedBags[userId]) ? data.abandonedBags[userId] : [];
  return [...list].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function updateAbandonedBagStatus(
  userId: string,
  bagId: string,
  status: "open" | "recovered" | "dismissed",
  recoveryDraftId?: string,
): Promise<AbandonedBagRecord | null> {
  return serialized(async () => {
    const pg = await pgUpdateAbandonedBagStatus(userId, bagId, status, recoveryDraftId);
    if (pg.handled) return pg.value;
    const data = await readStoreFile(true);
    const existingList = data.abandonedBags[userId];
    const list = Array.isArray(existingList) ? [...existingList] : [];
    const idx = list.findIndex((b) => b.id === bagId);
    if (idx < 0 || !list[idx]) return null;
    const updated: AbandonedBagRecord = {
      ...list[idx],
      status,
      ...(recoveryDraftId ? { recoveryDraftId } : {}),
      updatedAt: new Date().toISOString(),
    };
    list[idx] = updated;
    data.abandonedBags[userId] = list;
    await writeStoreFile(data);
    return updated;
  });
}

export function markMatchingAbandonedBagRecovered(
  userId: string,
  customerPhone: string,
): Promise<void> {
  const targetTail = phoneTailDigits(customerPhone);
  if (targetTail.length < 10) return Promise.resolve();
  return serialized(async () => {
    if (await pgMarkMatchingAbandonedBagRecovered(userId, targetTail)) return;
    const data = await readStoreFile(true);
    const list = data.abandonedBags[userId];
    if (!Array.isArray(list) || list.length === 0) return;
    let changed = false;
    const nowIso = new Date().toISOString();
    data.abandonedBags[userId] = list.map((b) => {
      if (b.status === "open" && phoneTailDigits(b.customerPhone) === targetTail) {
        changed = true;
        return { ...b, status: "recovered", updatedAt: nowIso };
      }
      return b;
    });
    if (changed) {
      await writeStoreFile(data);
    }
  });
}

export async function getOrdersForGuestTracking(userId: string): Promise<{
  pendingOrders: PendingStorefrontOrder[];
  pipelineRecords: OrderPipelineRecord[];
  paymentRecords: PaymentRecord[];
}> {
  const [pgItems, pgOrders, pgPayments] = await Promise.all([
    pgGetPendingItemsForUser(userId, true),
    pgGetOrdersWorkspace(userId),
    pgGetPaymentsWorkspace(userId),
  ]);
  if (pgItems.handled || pgOrders.handled || pgPayments.handled) {
    return {
      pendingOrders: pgItems.handled ? pgItems.orders : [],
      pipelineRecords: pgOrders.handled ? Object.values(pgOrders.value.records) : [],
      paymentRecords: pgPayments.handled ? Object.values(pgPayments.value.transactions) : [],
    };
  }
  const data = await readStoreFile();
  const pendingOrders = data.orders.filter((o) => o.userId === userId);
  const ows = data.ordersWorkspaces[userId];
  const pipelineRecords =
    ows?.records && typeof ows.records === "object" ? Object.values(ows.records) : [];
  const pws = data.paymentWorkspaces[userId];
  const paymentRecords =
    pws?.transactions && typeof pws.transactions === "object"
      ? Object.values(pws.transactions)
      : [];
  return { pendingOrders, pipelineRecords, paymentRecords };
}

const WORKSPACE_STATUS_CACHE_TTL_MS = 15_000;
const workspaceStatusCache = new Map<string, { suspended: boolean; expiresAt: number }>();

export function invalidateWorkspaceControlCache(userId?: string): void {
  if (userId) {
    workspaceStatusCache.delete(userId);
  } else {
    workspaceStatusCache.clear();
  }
}

export async function isWorkspaceSuspended(userId: string): Promise<boolean> {
  const cleanId = (userId || "").trim();
  if (!cleanId) return false;

  const cached = workspaceStatusCache.get(cleanId);
  const now = Date.now();
  if (cached && now < cached.expiresAt) {
    return cached.suspended;
  }

  const snap = isStrictPostgresRequired()
    ? undefined
    : (await readStoreFile()).workspaceControlsSnapshots[cleanId];

  const admin = getSupabaseAdminClient();
  if (admin) {
    try {
      const { data: ctrl, error } = await admin
        .from("workspace_controls")
        .select("status")
        .eq("user_id", cleanId)
        .maybeSingle();
      if (!error && ctrl) {
        const suspended = ctrl.status === "suspended";
        workspaceStatusCache.set(cleanId, {
          suspended,
          expiresAt: now + WORKSPACE_STATUS_CACHE_TTL_MS,
        });
        return suspended;
      }
    } catch {
      // Fall back to stored workspace snapshot
    }
  }

  const suspended = snap?.status === "suspended";
  workspaceStatusCache.set(cleanId, {
    suspended,
    expiresAt: now + WORKSPACE_STATUS_CACHE_TTL_MS,
  });
  return suspended;
}

export function setWorkspaceControlLocal(
  userId: string,
  patch: Partial<Omit<StoredWorkspaceControlSnapshot, "userId" | "updatedAt">>,
): Promise<StoredWorkspaceControlSnapshot> {
  return serialized(async () => {
    const data = await readStoreFile(true);
    const cur = data.workspaceControlsSnapshots[userId];
    const next: StoredWorkspaceControlSnapshot = {
      userId,
      plan: normalizePlanId(patch.plan ?? cur?.plan ?? "free"),
      status:
        patch.status === "suspended"
          ? "suspended"
          : patch.status === "active"
            ? "active"
            : (cur?.status ?? "active"),
      bonus_ad_days:
        typeof patch.bonus_ad_days === "number"
          ? Math.max(0, Math.round(patch.bonus_ad_days))
          : (cur?.bonus_ad_days ?? 0),
      admin_notes:
        typeof patch.admin_notes === "string"
          ? patch.admin_notes.slice(0, 2000)
          : (cur?.admin_notes ?? ""),
      updatedAt: new Date().toISOString(),
    };
    data.workspaceControlsSnapshots[userId] = next;

    // Sync billing planId & monthly credit quota inside settings workspace when plan changes
    if (patch.plan !== undefined) {
      const settings = mergeSettingsWorkspace(data.settingsWorkspaces[userId]);
      const spec = await getDynamicPlanSpec(next.plan).catch(() => getUnifiedPlanSpec(next.plan));
      settings.billing = {
        ...settings.billing,
        planId: next.plan,
        monthlyIncludedCredits: spec.monthlyCredits,
      };
      settings.updatedAt = next.updatedAt;
      data.settingsWorkspaces[userId] = settings;
    }

    await writeStoreFile(data);
    workspaceStatusCache.set(userId, {
      suspended: next.status === "suspended",
      expiresAt: Date.now() + WORKSPACE_STATUS_CACHE_TTL_MS,
    });
    return next;
  });
}

export async function getAllWorkspaceControlsLocal(): Promise<
  Record<string, StoredWorkspaceControlSnapshot>
> {
  const data = await readStoreFile();
  return { ...data.workspaceControlsSnapshots };
}

export function appendAdminAuditFallback(entry: StoredAdminAuditEntry): Promise<void> {
  if (isStrictPostgresRequired()) {
    // admin_audit_log is the only audit store; a failed insert is reported, never filed elsewhere.
    console.error("[admin-audit] could not write admin_audit_log entry", entry.action, entry.id);
    return Promise.resolve();
  }
  return serialized(async () => {
    const data = await readStoreFile(true);
    data.adminAuditFallback = [entry, ...data.adminAuditFallback].slice(0, 500);
    await writeStoreFile(data);
  });
}

export async function getAdminAuditFallback(): Promise<StoredAdminAuditEntry[]> {
  if (isStrictPostgresRequired()) return [];
  const data = await readStoreFile();
  return [...data.adminAuditFallback];
}

export interface RedactedAdminTenantData {
  storefronts: Array<{
    slug: string;
    userId: string;
    businessName: string;
    businessType: string;
    published: boolean;
    customDomain: string;
    productCount: number;
    trustRequested: boolean;
    trustApproved: boolean;
    abandonedBagsCount: number;
    storeViews: number;
    updatedAt?: string | undefined;
  }>;
  settingsWorkspaces: Record<string, TenantSettingsWorkspace>;
  ordersWorkspaces: Record<string, TenantOrdersWorkspace>;
  paymentWorkspaces: Record<string, TenantPaymentsWorkspace>;
  catalogWorkspaces: Record<string, TenantCatalogWorkspace>;
  pendingOrders: PendingStorefrontOrder[];
  channels: Array<{
    userId: string;
    platform: "whatsapp" | "instagram" | "facebook" | "tiktok";
    accountId: string;
    accountName: string;
    status: "connected" | "disconnected";
    connectionMode: string;
    tokenExpiresAt: string | null;
    lastHealthCheck?: ChannelHealthStatus | undefined;
    updatedAt: string;
  }>;
  workspaceControlsSnapshots: Record<string, StoredWorkspaceControlSnapshot>;
}

export async function getAllTenantStoreDataSnapshot(): Promise<RedactedAdminTenantData> {
  const data = await readStoreFile();
  const storefronts = Object.values(data.storefronts).map((sf) => {
    const bags = Array.isArray(data.abandonedBags[sf.userId]) ? data.abandonedBags[sf.userId]! : [];
    const analytics = data.analyticsWorkspaces[sf.userId];
    return {
      slug: sf.slug,
      userId: sf.userId,
      businessName: sf.businessName,
      businessType: sf.businessType,
      published: sf.published,
      customDomain: sf.customDomain || "",
      productCount: sf.products.length,
      trustRequested: Boolean(
        sf.trust?.identity?.physicalAddress ||
        sf.trust?.identity?.registrationLabel ||
        sf.trust?.identity?.supportPhone,
      ),
      trustApproved: Boolean(sf.trust?.identity?.approved),
      abandonedBagsCount: bags.filter((b) => b.status === "open").length,
      storeViews: analytics?.storeViews ?? 0,
      updatedAt: sf.updatedAt,
    };
  });

  const normalizedSettings: Record<string, TenantSettingsWorkspace> = {};
  for (const [uid, ws] of Object.entries(data.settingsWorkspaces)) {
    normalizedSettings[uid] = mergeSettingsWorkspace(ws);
  }

  const channels: RedactedAdminTenantData["channels"] = [];
  for (const [uid, ch] of Object.entries(data.channels)) {
    if (ch.whatsapp?.connected || ch.whatsapp?.phoneNumberId) {
      channels.push({
        userId: uid,
        platform: "whatsapp",
        accountId: ch.whatsapp.phoneNumberId || ch.whatsapp.displayPhone || "whatsapp",
        accountName: ch.whatsapp.displayPhone || ch.whatsapp.phoneNumberId || "WhatsApp",
        status: ch.whatsapp.connected ? "connected" : "disconnected",
        connectionMode: ch.whatsapp.connectionMode || "easy",
        tokenExpiresAt: null,
        lastHealthCheck: ch.whatsapp.lastHealthCheck,
        updatedAt: ch.whatsapp.updatedAt,
      });
    }
    if (ch.instagram?.connected || ch.instagram?.accountId || ch.instagram?.handle) {
      channels.push({
        userId: uid,
        platform: "instagram",
        accountId: ch.instagram.accountId || ch.instagram.handle || "instagram",
        accountName: ch.instagram.handle || ch.instagram.accountId || "Instagram",
        status: ch.instagram.connected ? "connected" : "disconnected",
        connectionMode: ch.instagram.connectionMode || "easy",
        tokenExpiresAt: null,
        lastHealthCheck: ch.instagram.lastHealthCheck,
        updatedAt: ch.instagram.updatedAt,
      });
    }
    if (ch.facebook?.connected || ch.facebook?.pageId || ch.facebook?.pageName) {
      channels.push({
        userId: uid,
        platform: "facebook",
        accountId: ch.facebook.pageId || ch.facebook.pageName || "facebook",
        accountName: ch.facebook.pageName || ch.facebook.pageId || "Facebook Page",
        status: ch.facebook.connected ? "connected" : "disconnected",
        connectionMode: ch.facebook.connectionMode || "easy",
        tokenExpiresAt: null,
        lastHealthCheck: ch.facebook.lastHealthCheck,
        updatedAt: ch.facebook.updatedAt,
      });
    }
    const bizTt = getTenantBusinessTikTok(ch);
    if (bizTt && (bizTt.connected || bizTt.openId)) {
      channels.push({
        userId: uid,
        platform: "tiktok",
        accountId: bizTt.openId || "tiktok",
        accountName: bizTt.username ? `@${bizTt.username}` : bizTt.displayName || "TikTok",
        status: bizTt.connected ? "connected" : "disconnected",
        connectionMode: bizTt.connectionMode || "oauth",
        tokenExpiresAt: bizTt.tokenExpiresAt || null,
        lastHealthCheck: bizTt.lastHealthCheck,
        updatedAt: bizTt.updatedAt,
      });
    }
  }

  return {
    storefronts,
    settingsWorkspaces: normalizedSettings,
    ordersWorkspaces: { ...data.ordersWorkspaces },
    paymentWorkspaces: { ...data.paymentWorkspaces },
    catalogWorkspaces: { ...data.catalogWorkspaces },
    pendingOrders: [...data.orders],
    channels,
    workspaceControlsSnapshots: { ...data.workspaceControlsSnapshots },
  };
}

export function adminUpdateStoreCatalogProduct(params: {
  userId: string;
  productId: string;
  name?: string | undefined;
  price?: number | undefined;
  visible?: boolean | undefined;
}): Promise<boolean> {
  return serialized(async () => {
    const data = await readStoreFile(true);
    let touched = false;
    const nowIso = new Date().toISOString();

    const catWs = data.catalogWorkspaces[params.userId];
    if (catWs?.products?.[params.productId]) {
      const prod = catWs.products[params.productId]!;
      catWs.products[params.productId] = {
        ...prod,
        ...(params.name !== undefined ? { name: params.name } : {}),
        ...(params.price !== undefined ? { price: Math.max(0, Math.round(params.price)) } : {}),
        ...(params.visible !== undefined ? { available: params.visible } : {}),
        updatedAt: nowIso,
      };
      catWs.updatedAt = nowIso;
      touched = true;
    }

    for (const [slug, sf] of Object.entries(data.storefronts)) {
      if (sf.userId !== params.userId) continue;
      let sfChanged = false;
      const nextProducts = sf.products.map((p) => {
        if (p.id !== params.productId) return p;
        sfChanged = true;
        return {
          ...p,
          ...(params.name !== undefined ? { name: params.name } : {}),
          ...(params.price !== undefined ? { price: Math.max(0, Math.round(params.price)) } : {}),
          ...(params.visible !== undefined ? { visible: params.visible } : {}),
        };
      });
      if (sfChanged) {
        data.storefronts[slug] = { ...sf, products: nextProducts, updatedAt: nowIso };
        touched = true;
      }
    }

    if (touched) await writeStoreFile(data);
    return touched;
  });
}

export function adminDeleteStoreCatalogProduct(params: {
  userId: string;
  productId: string;
}): Promise<boolean> {
  return serialized(async () => {
    const data = await readStoreFile(true);
    let touched = false;
    const nowIso = new Date().toISOString();

    const catWs = data.catalogWorkspaces[params.userId];
    if (catWs?.products?.[params.productId]) {
      delete catWs.products[params.productId];
      catWs.updatedAt = nowIso;
      touched = true;
    }

    for (const [slug, sf] of Object.entries(data.storefronts)) {
      if (sf.userId !== params.userId) continue;
      const nextProducts = sf.products.filter((p) => p.id !== params.productId);
      if (nextProducts.length !== sf.products.length) {
        data.storefronts[slug] = { ...sf, products: nextProducts, updatedAt: nowIso };
        touched = true;
      }
    }

    if (touched) await writeStoreFile(data);
    return touched;
  });
}

export function adminUpdateStoreOrderStatus(params: {
  orderId: string;
  userId?: string | undefined;
  status: string;
}): Promise<boolean> {
  return serialized(async () => {
    const data = await readStoreFile(true);
    let touched = false;
    const nowIso = new Date().toISOString();

    for (const order of data.orders) {
      if (
        order.id === params.orderId ||
        (params.userId &&
          order.userId === params.userId &&
          `pending_${order.id}` === params.orderId)
      ) {
        if (
          params.status === "paid" ||
          params.status === "delivery" ||
          params.status === "delivered"
        ) {
          order.status = "paid";
        } else {
          order.status = "awaiting";
        }
        touched = true;
      }
    }

    const stage =
      params.status === "delivered"
        ? ("delivered" as const)
        : params.status === "paid" || params.status === "delivery"
          ? ("paid" as const)
          : ("awaiting_payment" as const);

    const candidateUserIds = params.userId ? [params.userId] : Object.keys(data.ordersWorkspaces);

    for (const uid of candidateUserIds) {
      const ws = data.ordersWorkspaces[uid];
      if (!ws?.records) continue;
      for (const [recKey, rec] of Object.entries(ws.records)) {
        if (
          recKey === params.orderId ||
          rec.key === params.orderId ||
          rec.orderId === params.orderId
        ) {
          rec.autoStage = stage;
          rec.manualStage = stage;
          rec.useManualOverride = true;
          rec.updatedAt = nowIso;
          ws.updatedAt = nowIso;
          touched = true;
        }
      }
    }

    if (touched) await writeStoreFile(data);
    return touched;
  });
}

export function adminDeleteStoreOrder(params: {
  orderId: string;
  userId?: string | undefined;
}): Promise<boolean> {
  return serialized(async () => {
    const data = await readStoreFile(true);
    let touched = false;
    const prevLen = data.orders.length;
    data.orders = data.orders.filter(
      (o) => o.id !== params.orderId && `pending_${o.id}` !== params.orderId,
    );
    if (data.orders.length !== prevLen) touched = true;

    const candidateUserIds = params.userId ? [params.userId] : Object.keys(data.ordersWorkspaces);
    for (const uid of candidateUserIds) {
      const ws = data.ordersWorkspaces[uid];
      if (!ws?.records) continue;
      for (const [recKey, rec] of Object.entries(ws.records)) {
        if (
          recKey === params.orderId ||
          rec.key === params.orderId ||
          rec.orderId === params.orderId
        ) {
          delete ws.records[recKey];
          ws.updatedAt = new Date().toISOString();
          touched = true;
        }
      }
    }

    if (touched) await writeStoreFile(data);
    return touched;
  });
}

export function adminAdjustMerchantCredits(params: {
  userId: string;
  mode: "grant" | "deduct" | "reset_usage";
  amount: number;
}): Promise<{
  before: { messageCredits: number; creditsUsedThisMonth: number; monthlyIncludedCredits: number };
  after: { messageCredits: number; creditsUsedThisMonth: number; monthlyIncludedCredits: number };
}> {
  return serialized(async () => {
    const data = await readStoreFile(true);
    const settings = mergeSettingsWorkspace(data.settingsWorkspaces[params.userId]);
    const before = {
      messageCredits: settings.billing.messageCredits,
      creditsUsedThisMonth: settings.billing.creditsUsedThisMonth,
      monthlyIncludedCredits: settings.billing.monthlyIncludedCredits,
    };

    const amt = Math.max(0, Math.round(params.amount));
    if (params.mode === "grant") {
      settings.billing.messageCredits = Math.min(10_000_000, settings.billing.messageCredits + amt);
    } else if (params.mode === "deduct") {
      settings.billing.messageCredits = Math.max(0, settings.billing.messageCredits - amt);
    } else if (params.mode === "reset_usage") {
      settings.billing.creditsUsedThisMonth = 0;
      if (amt > 0) {
        settings.billing.messageCredits = Math.max(settings.billing.messageCredits, amt);
      } else {
        settings.billing.messageCredits = Math.max(
          settings.billing.messageCredits,
          settings.billing.monthlyIncludedCredits,
        );
      }
    }

    settings.updatedAt = new Date().toISOString();
    data.settingsWorkspaces[params.userId] = settings;
    await writeStoreFile(data);

    return {
      before,
      after: {
        messageCredits: settings.billing.messageCredits,
        creditsUsedThisMonth: settings.billing.creditsUsedThisMonth,
        monthlyIncludedCredits: settings.billing.monthlyIncludedCredits,
      },
    };
  });
}

export function adminMarkBillingInvoicePaid(params: {
  userId: string;
  referenceOrId: string;
  verifiedAmountNgn?: number | undefined;
}): Promise<{
  found: boolean;
  alreadyPaid: boolean;
  invoice?: TenantSettingsWorkspace["billing"]["invoices"][number];
  beforePlan?: string;
  afterPlan?: string;
}> {
  return serialized(async () => {
    const data = await readStoreFile(true);
    const settings = mergeSettingsWorkspace(data.settingsWorkspaces[params.userId]);
    const idx = settings.billing.invoices.findIndex(
      (i) => i.id === params.referenceOrId || i.reference === params.referenceOrId,
    );
    if (idx === -1) return { found: false, alreadyPaid: false };
    const inv = settings.billing.invoices[idx]!;
    if (inv.status === "paid") {
      return { found: true, alreadyPaid: true, invoice: inv };
    }

    const beforePlan = settings.billing.planId;
    const nowIso = new Date().toISOString();
    const updatedInv = {
      ...inv,
      status: "paid" as const,
      amount:
        typeof params.verifiedAmountNgn === "number" && params.verifiedAmountNgn > 0
          ? params.verifiedAmountNgn
          : inv.amount,
      date: nowIso,
    };
    settings.billing.invoices[idx] = updatedInv;

    if (inv.planId) {
      const nextPlan = normalizePlanId(inv.planId);
      const spec = await getDynamicPlanSpec(nextPlan).catch(() => getUnifiedPlanSpec(nextPlan));
      settings.billing.planId = nextPlan;
      settings.billing.monthlyIncludedCredits = spec.monthlyCredits;
      settings.billing.messageCredits = Math.max(
        settings.billing.messageCredits,
        spec.monthlyCredits,
      );
      const curCtrl = data.workspaceControlsSnapshots[params.userId];
      data.workspaceControlsSnapshots[params.userId] = {
        userId: params.userId,
        plan: nextPlan,
        status: curCtrl?.status ?? "active",
        bonus_ad_days: curCtrl?.bonus_ad_days ?? 0,
        admin_notes: curCtrl?.admin_notes ?? "",
        updatedAt: nowIso,
      };
    }

    if (typeof inv.creditsAdded === "number" && inv.creditsAdded > 0) {
      settings.billing.messageCredits += inv.creditsAdded;
    }

    settings.updatedAt = nowIso;
    data.settingsWorkspaces[params.userId] = settings;
    await writeStoreFile(data);

    return {
      found: true,
      alreadyPaid: false,
      invoice: updatedInv,
      beforePlan,
      afterPlan: settings.billing.planId,
    };
  });
}

export function adminUpdateOrderPaymentStatus(params: {
  userId: string;
  keyOrRef: string;
  action: "mark_paid" | "mark_refund_requested" | "mark_refund_pending" | "mark_refund_failed";
  amountPaid?: number | undefined;
  refundAmount?: number | undefined;
  refundReference?: string | undefined;
  refundReason?: string | undefined;
  refundFailureReason?: string | undefined;
}): Promise<{
  found: boolean;
  before?: PaymentRecord;
  after?: PaymentRecord;
}> {
  return serialized(async () => {
    const data = await readStoreFile(true);
    const pws = data.paymentWorkspaces[params.userId];
    if (!pws?.transactions) return { found: false };
    const entry = Object.entries(pws.transactions).find(
      ([k, v]) =>
        k === params.keyOrRef || v.key === params.keyOrRef || v.reference === params.keyOrRef,
    );
    if (!entry) return { found: false };

    const [txKey, cur] = entry;
    const before = { ...cur };
    const nowIso = new Date().toISOString();
    let updated: PaymentRecord;

    if (params.action === "mark_paid") {
      const paidAmt =
        typeof params.amountPaid === "number" && params.amountPaid > 0
          ? params.amountPaid
          : cur.checkoutAmount || cur.orderAmount;
      const matched = matchPaymentStatus({
        amountPaid: paidAmt,
        expectedCheckoutAmount: cur.checkoutAmount || cur.orderAmount,
        orderAmount: cur.orderAmount,
        paystackStatus: "success",
      });
      updated = {
        ...cur,
        amountPaid: paidAmt,
        status: matched.status,
        paystackStatus: "success",
        paidAt: cur.paidAt || nowIso,
        settlementStatus: computeSettlementStatus({
          paymentStatus: matched.status,
          explicitStatus: cur.settlementStatus,
          settlementBatchId: cur.settlementBatchId,
          settledAt: cur.settledAt,
        }),
        updatedAt: nowIso,
      };
    } else {
      const lifecycleStatus =
        params.action === "mark_refund_requested"
          ? "requested"
          : params.action === "mark_refund_pending"
            ? "pending"
            : "failed";
      updated = {
        ...cur,
        refundStatus: lifecycleStatus,
        refundPendingAmount: lifecycleStatus === "failed" ? 0 : (params.refundAmount ?? 0),
        // Provider acceptance is not confirmation; preserve the confirmed total.
        refundAmount: cur.refundAmount,
        refundReason: params.refundReason || "Admin initiated Paystack refund",
        refundReference:
          lifecycleStatus === "pending" && params.refundReference
            ? `PS-RFND-${params.refundReference}`
            : params.refundReference || cur.refundReference,
        refundFailureReason:
          lifecycleStatus === "failed"
            ? params.refundFailureReason || "Paystack refund failed"
            : "",
        updatedAt: nowIso,
      };
    }

    pws.transactions[txKey] = updated;
    pws.updatedAt = nowIso;
    data.paymentWorkspaces[params.userId] = pws;

    // Mirror order status when marked paid
    if (params.action === "mark_paid") {
      const ows = data.ordersWorkspaces[params.userId];
      if (ows?.records?.[txKey]) {
        ows.records[txKey] = {
          ...ows.records[txKey]!,
          autoStage: "paid",
          manualStage: "paid",
          useManualOverride: true,
          updatedAt: nowIso,
        };
        ows.updatedAt = nowIso;
      }
      for (const ord of data.orders) {
        if (ord.userId === params.userId && ord.orderNumber === cur.orderNumber) {
          ord.status = "paid";
        }
      }
    }

    await writeStoreFile(data);
    return { found: true, before, after: updated };
  });
}

export async function adminGetMerchantFullSnapshot(userId: string) {
  const data = await readStoreFile();
  const storefront = Object.values(data.storefronts).find((sf) => sf.userId === userId) ?? null;
  const settings = mergeSettingsWorkspace(data.settingsWorkspaces[userId]);
  const ordersWorkspace = data.ordersWorkspaces[userId] ?? null;
  const paymentWorkspace = data.paymentWorkspaces[userId] ?? null;
  const catalogWorkspace = data.catalogWorkspaces[userId] ?? null;
  const channels = data.channels[userId] ?? null;
  const pendingOrders = data.orders.filter((o) => o.userId === userId);
  const analytics = createNormalizedAnalytics(data.analyticsWorkspaces[userId]);
  const abandonedBags = Array.isArray(data.abandonedBags[userId])
    ? data.abandonedBags[userId]!
    : [];
  const workspaceControl = data.workspaceControlsSnapshots[userId] ?? null;

  return {
    storefront,
    settings,
    ordersWorkspace,
    pendingOrders,
    paymentWorkspace,
    catalogWorkspace,
    channels,
    analytics,
    abandonedBags,
    workspaceControl,
  };
}

export function adminUpdateStorefrontSettings(params: {
  slug: string;
  published?: boolean | undefined;
  customDomain?: string | undefined;
  trustApproved?: boolean | undefined;
  newSlug?: string | undefined;
}): Promise<{ found: boolean; before?: StorefrontSnapshot; after?: StorefrontSnapshot }> {
  return serialized(async () => {
    const data = await readStoreFile(true);
    const clean = params.slug.trim().toLowerCase();
    const cur = data.storefronts[clean];
    if (!cur) return { found: false };
    const before = { ...cur };
    const nowIso = new Date().toISOString();

    const nextSlug = params.newSlug?.trim().toLowerCase() || clean;
    if (nextSlug !== clean && data.storefronts[nextSlug]) {
      throw new Error(`Slug "${nextSlug}" is already claimed by another merchant.`);
    }

    const updated: StorefrontSnapshot = {
      ...cur,
      slug: nextSlug,
      ...(params.published !== undefined ? { published: params.published } : {}),
      ...(params.customDomain !== undefined ? { customDomain: params.customDomain.trim() } : {}),
      ...(params.trustApproved !== undefined
        ? {
            trust: (() => {
              const base = normalizeStorefrontTrustConfig(cur.trust);
              return {
                ...base,
                identity: {
                  ...base.identity,
                  approved: params.trustApproved!,
                },
              };
            })(),
          }
        : {}),
      updatedAt: nowIso,
    };

    if (nextSlug !== clean) {
      delete data.storefronts[clean];
    }
    data.storefronts[nextSlug] = updated;
    await writeStoreFile(data);
    return { found: true, before, after: updated };
  });
}

export async function adminGetDailyAnalyticsSummary(days = 90): Promise<
  Array<{
    date: string;
    storeViews: number;
    checkoutStarts: number;
    purchases: number;
    storefrontRevenue: number;
  }>
> {
  const data = await readStoreFile();
  const cutoff = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
  const byDay = new Map<
    string,
    {
      date: string;
      storeViews: number;
      checkoutStarts: number;
      purchases: number;
      storefrontRevenue: number;
    }
  >();

  for (const ws of Object.values(data.analyticsWorkspaces)) {
    for (const [dayKey, bucket] of Object.entries(ws.daily ?? {})) {
      if (dayKey < cutoff) continue;
      const cur = byDay.get(dayKey) ?? {
        date: dayKey,
        storeViews: 0,
        checkoutStarts: 0,
        purchases: 0,
        storefrontRevenue: 0,
      };
      cur.storeViews += bucket.storeViews || 0;
      cur.checkoutStarts += bucket.checkoutStarts || 0;
      cur.purchases += bucket.purchases || 0;
      cur.storefrontRevenue += bucket.revenue || 0;
      byDay.set(dayKey, cur);
    }
  }

  return [...byDay.values()].sort((a, b) => a.date.localeCompare(b.date));
}

export async function findLocalVerifiedSubaccountOwner(
  subaccountCode: string,
): Promise<string | null> {
  const clean = subaccountCode.trim().toLowerCase();
  if (!clean) return null;
  const data = await readStoreFile(true);
  for (const [uid, ws] of Object.entries(data.settingsWorkspaces ?? {})) {
    const pay = ws?.payments;
    if (
      pay?.verificationStatus === "verified" &&
      pay.subaccountCode.trim().toLowerCase() === clean
    ) {
      return uid;
    }
  }
  return null;
}
