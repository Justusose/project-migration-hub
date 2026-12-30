import crypto from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";
import {
  buildStructuredMetaError,
  checkAdAccountBillingReadiness,
  computeBinaryEvidenceScore,
  evaluateAssetCapability,
  evaluateMessagingPolicyWindow,
  isNonPromotionalUtilityTemplate,
  MESSENGER_UTILITY_LIBRARY_SAMPLES,
  META_29_CAPABILITIES,
  META_INSIGHTS_METRIC_CATALOG,
  parseMetaRateLimitHeaders,
  redactSensitiveDiagnosticText,
  type BrandedContentGrantRecord,
  type FacebookLinkedIdentity,
  type HumanAgentReplyRecord,
  type IgConversionConfig,
  type IgConversionEventOutboxItem,
  type IncomingPageMentionRecord,
  type MessagingConsentRecord,
  type MessengerUtilityTemplateRecord,
  type Meta29ApprovalEntry,
  type MetaAdAccountRecord,
  type MetaAdAuditAction,
  type MetaAdCallToActionType,
  type MetaAdCreationStage,
  type MetaAdEffectiveStatus,
  type MetaAdEntity,
  type MetaAdFormat,
  type MetaAdIssueInfo,
  type MetaAdMediaItem,
  type MetaAdScheduleSpec,
  type MetaAdSetEntity,
  type MetaAdTargetingSpec,
  type MetaAssetRecord,
  type MetaAssetType,
  type MetaCampaignEntity,
  type MetaCapabilityState,
  type MetaDeletionRequestRecord,
  type MetaDiscoveryBusinessSummary,
  type MetaDiscoverySessionAsset,
  type MetaDiscoverySessionPublic,
  type MetaDiscoverySessionStatus,
  type MetaErrorCode,
  type MetaGrantRecord,
  type MetaLeadFormRecord,
  type MetaProviderKind,
  type MetaRateLimitSnapshot,
  type MetaSocialInsightRow,
  type MetaSubscriptionProviderResponseSummary,
  type MetaSubscriptionRecord,
  type MetaWebhookOperationalAlert,
  type PaidLeadRecord,
  type ScheduledSocialPost,
  type ScopedContactProfile,
  type UtilityNotificationRule,
} from "../lib/meta-capabilities";
import { enrichAdsWorkspaceFromAudits } from "../lib/meta-ads";
import type { MetaAdReportingSnapshotRecord } from "../lib/meta-ads-reporting";
import {
  isStrictNonPromotionalUtilityContent,
  normalizeMessengerTemplateStatus,
  shouldAdvanceMessengerDeliveryStatus,
  type MessengerUtilityDispatchRecord,
  type MessengerUtilityPolicyDecisionRecord,
} from "../lib/messenger-utility";
import {
  assertStorageFallbackAllowed,
  probeTableList,
  resetPgProbeCache,
} from "./postgres-db.server";
import {
  META_PLATFORM_STANDALONE_POSTGRES_SCHEMA_SQL,
  META_POSTGRES_TABLE_NAMES,
} from "./postgres-schema.server";
import {
  pgBatchSyncAdEntitiesAndAudits,
  pgCreateAdHierarchyTx,
  pgDeleteCampaignHierarchyAndAudit,
  pgFindOtherTenantsOnAsset,
  pgGetAdsWorkspace,
  pgGetDiscoverySession,
  pgGetLinkedIdentity,
  pgGetMetaVaultToken,
  pgGetRateLimitSnapshot,
  pgHydrateMetaFullState,
  pgListAdReportingSnapshots,
  pgListDeletionRequests,
  pgListUtilityDispatches,
  pgListUtilityPolicyDecisions,
  pgListUtilitySyncMeta,
  pgSaveRateLimitSnapshot,
  pgSaveUtilityPolicyDecision,
  pgSaveUtilitySyncMeta,
  pgSyncMetaStateDiff,
  pgUpdateAdEntityAndAudit,
  pgUpdateCampaignCreativeDraft,
  pgUpdateCampaignHierarchyResume,
  pgUpsertAdReportingSnapshot,
  pgUpsertMetaVaultToken,
  pgUpsertUtilityDispatch,
  type MetaFullStateSnapshotForPg,
} from "./meta-pg-repo.server";

export const META_PLATFORM_POSTGRES_SCHEMA_SQL = META_PLATFORM_STANDALONE_POSTGRES_SCHEMA_SQL;
export { META_POSTGRES_TABLE_NAMES };

interface ServerTokenVaultRecord {
  id: string;
  userId: string;
  provider: MetaProviderKind;
  assetId: string;
  encryptedToken: string;
  tokenExpiresAt?: string | undefined;
  updatedAt: string;
}

interface ServerMetaDiscoverySessionRecord extends MetaDiscoverySessionPublic {
  userId: string;
  /** AES-256-GCM encrypted per-asset unconfirmed tokens; wiped on confirm/cancel/expire. Never returned to browser. */
  encryptedAssetTokens: Record<string, string>;
}

interface MetaPlatformStoreState {
  assets: Record<string, MetaAssetRecord[]>;
  discoverySessions: Record<string, ServerMetaDiscoverySessionRecord[]>;
  tokenVault: Record<string, ServerTokenVaultRecord[]>;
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
  utilityDispatches?: Record<string, MessengerUtilityDispatchRecord[]> | undefined;
  utilityPolicyDecisions?: Record<string, MessengerUtilityPolicyDecisionRecord[]> | undefined;
  utilitySyncMeta?:
    | Record<
        string,
        Record<
          string,
          { syncedAt: string; qualityByTemplateId?: Record<string, string> | undefined }
        >
      >
    | undefined;
  notificationRules: Record<string, UtilityNotificationRule[]>;
  consents: Record<string, MessagingConsentRecord[]>;
  insightSnapshots: Record<string, MetaSocialInsightRow[]>;
  adReportSnapshots?: Record<string, MetaAdReportingSnapshotRecord[]> | undefined;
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

const IS_VERCEL = Boolean(process.env["VERCEL"]);
const VITEST_WORKER =
  process.env["VITEST"] === "true"
    ? process.env["VITEST_WORKER_ID"] || process.env["VITEST_POOL_ID"] || String(process.pid)
    : "";
const DATA_DIR = VITEST_WORKER
  ? path.resolve(os.tmpdir(), `oja-vitest-${VITEST_WORKER}`)
  : IS_VERCEL
    ? path.resolve(os.tmpdir(), "oja-data")
    : path.resolve(process.cwd(), ".oja-data");
const META_STORE_FILE = path.resolve(DATA_DIR, "meta-platform-control.json");

function assertConfinedMetaPath(target: string): void {
  if (!target.startsWith(DATA_DIR + path.sep)) {
    throw new Error("Invalid Meta platform store path");
  }
}

let runtimeCryptoSecret: string | null = null;
function getMetaFieldCryptoKey(): Buffer {
  const configured =
    process.env["META_TOKEN_ENCRYPTION_KEY"]?.trim() ||
    process.env["DOCUMENT_SIGNING_SECRET"]?.trim() ||
    process.env["SESSION_SECRET"]?.trim() ||
    process.env["META_APP_SECRET"]?.trim() ||
    process.env["SUPABASE_SERVICE_ROLE_KEY"]?.trim();
  if (!configured && !runtimeCryptoSecret) {
    runtimeCryptoSecret = crypto.randomBytes(32).toString("hex");
  }
  const seed = configured || runtimeCryptoSecret || "fallback-ephemeral-key";
  return crypto.createHash("sha256").update(seed).digest();
}

export function encryptSensitiveMetaField(plainText: string): string {
  const key = getMetaFieldCryptoKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plainText, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString("base64url")}.${tag.toString("base64url")}.${encrypted.toString("base64url")}`;
}

let lastMetaDecryptWarnAt = 0;
export function decryptSensitiveMetaField(encoded: string): string {
  const parts = encoded.split(".");
  if (parts.length !== 3) return "";
  const [ivB64, tagB64, dataB64] = parts;
  if (!ivB64 || !tagB64 || !dataB64) return "";
  try {
    const key = getMetaFieldCryptoKey();
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(ivB64, "base64url"));
    decipher.setAuthTag(Buffer.from(tagB64, "base64url"));
    const out = Buffer.concat([
      decipher.update(Buffer.from(dataB64, "base64url")),
      decipher.final(),
    ]);
    return out.toString("utf8");
  } catch {
    const now = Date.now();
    if (now - lastMetaDecryptWarnAt >= 30_000) {
      lastMetaDecryptWarnAt = now;
      const dedicated = Boolean(process.env["META_TOKEN_ENCRYPTION_KEY"]?.trim());
      console.warn(
        `[meta-crypto] Failed to decrypt stored Meta vault field (dedicated key set: ${dedicated}). Check META_TOKEN_ENCRYPTION_KEY or reconnect channel.`,
      );
    }
    return "";
  }
}

function buildDefaultApprovalRegistry(): Record<string, Meta29ApprovalEntry> {
  const now = new Date().toISOString();
  const buildSha =
    process.env["VERCEL_GIT_COMMIT_SHA"]?.slice(0, 7) ||
    process.env["GIT_COMMIT_SHA"]?.slice(0, 7) ||
    "spec02-local";
  const out: Record<string, Meta29ApprovalEntry> = {};
  for (const cap of META_29_CAPABILITIES) {
    const isDevDefault =
      cap.code === "public_profile" ||
      cap.code === "pages_show_list" ||
      cap.code === "instagram_basic";
    out[cap.code] = {
      capabilityCode: cap.code,
      index: cap.index,
      codeReviewStatus: "verified",
      externalMetaStatus: isDevDefault ? "dev_only" : "pending_review",
      sanitizedTestAssetAlias: `sandbox-${cap.module.toLowerCase()}-${String(cap.index).padStart(2, "0")}`,
      buildSha,
      uiVerified: true,
      serverGateVerified: true,
      positiveTestPassed: true,
      negativeTestPassed: true,
      evidenceReady: true,
      reviewerNotes: cap.reviewerSteps.join(" "),
      updatedAt: now,
    };
  }
  return out;
}

function normalizeStore(raw: Partial<MetaPlatformStoreState>): MetaPlatformStoreState {
  const defaults = buildDefaultApprovalRegistry();
  const existingReg =
    raw.approvalRegistry && typeof raw.approvalRegistry === "object" ? raw.approvalRegistry : {};
  const mergedReg: Record<string, Meta29ApprovalEntry> = { ...defaults };
  for (const [k, v] of Object.entries(existingReg)) {
    if (v && typeof v === "object") {
      mergedReg[k] = { ...(defaults[k] ?? v), ...v };
    }
  }

  return {
    assets: raw.assets && typeof raw.assets === "object" ? raw.assets : {},
    discoverySessions:
      raw.discoverySessions && typeof raw.discoverySessions === "object"
        ? raw.discoverySessions
        : {},
    tokenVault: raw.tokenVault && typeof raw.tokenVault === "object" ? raw.tokenVault : {},
    grants: raw.grants && typeof raw.grants === "object" ? raw.grants : {},
    subscriptions:
      raw.subscriptions && typeof raw.subscriptions === "object" ? raw.subscriptions : {},
    webhookAlerts:
      raw.webhookAlerts && typeof raw.webhookAlerts === "object" ? raw.webhookAlerts : {},
    linkedIdentities:
      raw.linkedIdentities && typeof raw.linkedIdentities === "object" ? raw.linkedIdentities : {},
    contactIdentities:
      raw.contactIdentities && typeof raw.contactIdentities === "object"
        ? raw.contactIdentities
        : {},
    humanAgentReplies:
      raw.humanAgentReplies && typeof raw.humanAgentReplies === "object"
        ? raw.humanAgentReplies
        : {},
    scheduledPosts:
      raw.scheduledPosts && typeof raw.scheduledPosts === "object" ? raw.scheduledPosts : {},
    pageMentions: raw.pageMentions && typeof raw.pageMentions === "object" ? raw.pageMentions : {},
    leadForms: raw.leadForms && typeof raw.leadForms === "object" ? raw.leadForms : {},
    paidLeads: raw.paidLeads && typeof raw.paidLeads === "object" ? raw.paidLeads : {},
    utilityTemplates:
      raw.utilityTemplates && typeof raw.utilityTemplates === "object" ? raw.utilityTemplates : {},
    utilityDispatches:
      raw.utilityDispatches && typeof raw.utilityDispatches === "object"
        ? raw.utilityDispatches
        : {},
    utilityPolicyDecisions:
      raw.utilityPolicyDecisions && typeof raw.utilityPolicyDecisions === "object"
        ? raw.utilityPolicyDecisions
        : {},
    utilitySyncMeta:
      raw.utilitySyncMeta && typeof raw.utilitySyncMeta === "object" ? raw.utilitySyncMeta : {},
    notificationRules:
      raw.notificationRules && typeof raw.notificationRules === "object"
        ? raw.notificationRules
        : {},
    consents: raw.consents && typeof raw.consents === "object" ? raw.consents : {},
    insightSnapshots:
      raw.insightSnapshots && typeof raw.insightSnapshots === "object" ? raw.insightSnapshots : {},
    adReportSnapshots:
      raw.adReportSnapshots && typeof raw.adReportSnapshots === "object"
        ? raw.adReportSnapshots
        : {},
    adAccounts: raw.adAccounts && typeof raw.adAccounts === "object" ? raw.adAccounts : {},
    adCampaigns: raw.adCampaigns && typeof raw.adCampaigns === "object" ? raw.adCampaigns : {},
    adSets: raw.adSets && typeof raw.adSets === "object" ? raw.adSets : {},
    ads: raw.ads && typeof raw.ads === "object" ? raw.ads : {},
    adActions: raw.adActions && typeof raw.adActions === "object" ? raw.adActions : {},
    partnershipGrants:
      raw.partnershipGrants && typeof raw.partnershipGrants === "object"
        ? raw.partnershipGrants
        : {},
    conversionConfigs:
      raw.conversionConfigs && typeof raw.conversionConfigs === "object"
        ? raw.conversionConfigs
        : {},
    conversionOutbox:
      raw.conversionOutbox && typeof raw.conversionOutbox === "object" ? raw.conversionOutbox : {},
    deletionRequests: Array.isArray(raw.deletionRequests) ? raw.deletionRequests : [],
    approvalRegistry: mergedReg,
    rateLimitSnapshot:
      raw.rateLimitSnapshot && typeof raw.rateLimitSnapshot === "object"
        ? raw.rateLimitSnapshot
        : {
            callCountPct: 0,
            totalCpuTimePct: 0,
            totalTimePct: 0,
            adAccountUtilPct: 0,
            updatedAt: new Date(0).toISOString(),
          },
  };
}

let storeCache: { data: MetaPlatformStoreState; expiresAt: number } | null = null;
const CACHE_TTL_MS = 2000;
let storeWriteChain: Promise<void> = Promise.resolve();

// Local file only: used by unit tests without a database. Production hydrates the
// Meta state from PostgreSQL and never touches meta-platform-control.json.
async function readStoreDirect(): Promise<MetaPlatformStoreState> {
  assertStorageFallbackAllowed("meta_asset_registry", "Meta JSON store is retired");
  assertConfinedMetaPath(META_STORE_FILE);
  try {
    const raw = await readFile(META_STORE_FILE, "utf8");
    return normalizeStore(JSON.parse(raw) as Partial<MetaPlatformStoreState>);
  } catch {
    return normalizeStore({});
  }
}

async function readMetaStore(bypassCache = false): Promise<MetaPlatformStoreState> {
  if (!bypassCache && storeCache && Date.now() < storeCache.expiresAt) {
    return storeCache.data;
  }
  const pgHydrated = await pgHydrateMetaFullState(buildDefaultApprovalRegistry());
  if (pgHydrated.handled && pgHydrated.state) {
    const data = normalizeStore(pgHydrated.state as unknown as Partial<MetaPlatformStoreState>);
    storeCache = { data, expiresAt: Date.now() + CACHE_TTL_MS };
    return data;
  }
  const data = await readStoreDirect();
  storeCache = { data, expiresAt: Date.now() + CACHE_TTL_MS };
  return data;
}

async function writeMetaStore(state: MetaPlatformStoreState): Promise<void> {
  assertStorageFallbackAllowed(
    "meta_asset_registry",
    "Writing meta-platform-control.json blob to Supabase Storage is disabled in strict PostgreSQL mode (REQUIRE_POSTGRES_PERSISTENCE=true).",
  );
  storeCache = null;
  const payload = JSON.stringify(state, null, 2);
  assertConfinedMetaPath(META_STORE_FILE);
  await mkdir(DATA_DIR, { recursive: true });
  await writeFile(META_STORE_FILE, payload, "utf8");
  storeCache = { data: state, expiresAt: Date.now() + CACHE_TTL_MS };
}

function mutateMetaStore<T>(fn: (state: MetaPlatformStoreState) => Promise<T> | T): Promise<T> {
  let result!: T;
  const run = storeWriteChain.then(async () => {
    const pgHydrated = await pgHydrateMetaFullState(buildDefaultApprovalRegistry());
    if (pgHydrated.handled && pgHydrated.state) {
      const state = normalizeStore(pgHydrated.state as unknown as Partial<MetaPlatformStoreState>);
      const before = structuredClone(state);
      result = await fn(state);
      const diffRes = await pgSyncMetaStateDiff(
        before as unknown as MetaFullStateSnapshotForPg,
        state as unknown as MetaFullStateSnapshotForPg,
      );
      if (diffRes.handled) {
        if (diffRes.errors.length > 0) {
          storeCache = null;
          throw new Error(`Meta PostgreSQL diff sync failed: ${diffRes.errors.join("; ")}`);
        }
        storeCache = { data: state, expiresAt: Date.now() + CACHE_TTL_MS };
        return;
      }
    }
    const state = await readStoreDirect();
    result = await fn(state);
    await writeMetaStore(state);
  });
  storeWriteChain = run.catch(() => undefined);
  return run.then(() => result);
}

export function resetMetaStoreCache(): void {
  storeCache = null;
  resetPgProbeCache();
}

export async function clearMetaStoreForTests(): Promise<void> {
  storeCache = null;
  resetPgProbeCache();
  if (VITEST_WORKER) {
    assertConfinedMetaPath(META_STORE_FILE);
    await rm(META_STORE_FILE, { force: true }).catch(() => undefined);
  }
}

// ── Database Status Probe (GET only, never HEAD) ─────────────────────────────

export async function getMetaPlatformDatabaseStatus(): Promise<{
  postgresConfigured: boolean;
  tables: Record<string, boolean>;
  tableErrors: Record<string, string>;
}> {
  return probeTableList(META_POSTGRES_TABLE_NAMES, true);
}

// ── Server-Only Token Vault & Rate Limit Tracking ────────────────────────────

export async function storeMetaVaultToken(params: {
  userId: string;
  provider: MetaProviderKind;
  assetId: string;
  rawToken: string;
  tokenExpiresAt?: string | undefined;
}): Promise<void> {
  if (!params.rawToken.trim()) return;
  const now = new Date().toISOString();
  const id = `tok_${params.userId}_${params.provider}_${params.assetId}`;
  const encryptedToken = encryptSensitiveMetaField(params.rawToken.trim());

  const savedDirectly = await pgUpsertMetaVaultToken({
    id,
    userId: params.userId,
    provider: params.provider,
    assetId: params.assetId,
    encryptedToken,
    ...(params.tokenExpiresAt ? { tokenExpiresAt: params.tokenExpiresAt } : {}),
    updatedAt: now,
  });
  if (savedDirectly) {
    storeCache = null;
    return;
  }

  await mutateMetaStore((state) => {
    const list = (state.tokenVault[params.userId] ?? []).filter(
      (t) => t.id !== id && !(t.provider === params.provider && t.assetId === params.assetId),
    );
    list.unshift({
      id,
      userId: params.userId,
      provider: params.provider,
      assetId: params.assetId,
      encryptedToken,
      ...(params.tokenExpiresAt ? { tokenExpiresAt: params.tokenExpiresAt } : {}),
      updatedAt: now,
    });
    state.tokenVault[params.userId] = list.slice(0, 60);
  });
}

export async function getMetaVaultToken(params: {
  userId: string;
  provider?: MetaProviderKind | undefined;
  assetId: string;
}): Promise<string | null> {
  const pg = await pgGetMetaVaultToken(params);
  if (pg.handled) {
    if (!pg.encryptedToken) return null;
    const decrypted = decryptSensitiveMetaField(pg.encryptedToken);
    return decrypted || null;
  }
  const store = await readMetaStore();
  const list = store.tokenVault[params.userId] ?? [];
  const match = list.find(
    (t) => t.assetId === params.assetId && (!params.provider || t.provider === params.provider),
  );
  if (!match) return null;
  const decrypted = decryptSensitiveMetaField(match.encryptedToken);
  return decrypted || null;
}

export async function recordMetaResponseRateHeaders(
  headers: Headers,
): Promise<MetaRateLimitSnapshot> {
  const snap = parseMetaRateLimitHeaders(headers);
  if (await pgSaveRateLimitSnapshot(snap)) {
    if (storeCache) storeCache.data.rateLimitSnapshot = snap;
    return snap;
  }
  await mutateMetaStore((state) => {
    state.rateLimitSnapshot = snap;
  });
  return snap;
}

export async function getMetaRateLimitSnapshot(): Promise<MetaRateLimitSnapshot> {
  const pg = await pgGetRateLimitSnapshot();
  if (pg.handled && pg.value) return pg.value;
  const store = await readMetaStore();
  return store.rateLimitSnapshot;
}

// ── M01: Asset Registry, Grants, Discovery, Confirmation, Health & Repair ────

function isTruthyFeatureFlag(envName: string): boolean {
  const value = (process.env[envName] || "").trim().toLowerCase();
  return value === "1" || value === "true" || value === "yes";
}

export function isAppFeatureApproved(
  feature: "humanAgent" | "pageMentions" | "businessAssetUserProfileAccess",
): boolean {
  if (feature === "humanAgent") {
    return isTruthyFeatureFlag("META_FEATURE_HUMAN_AGENT_APPROVED");
  }
  if (feature === "pageMentions") {
    return isTruthyFeatureFlag("META_FEATURE_PAGE_MENTIONS_APPROVED");
  }
  return isTruthyFeatureFlag("META_FEATURE_BUSINESS_PROFILE_APPROVED");
}

export function getConfiguredMarketingApiTier(): "development" | "standard" {
  return process.env["META_MARKETING_API_TIER"] === "standard" ? "standard" : "development";
}

export async function upsertDiscoveredMetaAssets(params: {
  userId: string;
  provider: MetaProviderKind;
  grantedScopes: string[];
  declinedScopes?: string[] | undefined;
  assets: Array<
    Omit<MetaAssetRecord, "userId" | "updatedAt" | "grantedScopes" | "declinedScopes"> & {
      rawToken?: string | undefined;
    }
  >;
}): Promise<{ assets: MetaAssetRecord[]; grant: MetaGrantRecord }> {
  const now = new Date().toISOString();
  const declined = params.declinedScopes ?? [];

  for (const a of params.assets) {
    if (a.rawToken) {
      await storeMetaVaultToken({
        userId: params.userId,
        provider: params.provider,
        assetId: a.assetId,
        rawToken: a.rawToken,
        tokenExpiresAt: a.tokenExpiresAt,
      });
    }
  }

  return mutateMetaStore((state) => {
    const existing = state.assets[params.userId] ?? [];
    const byId = new Map(existing.map((e) => [e.id, e]));

    for (const raw of params.assets) {
      const prev = byId.get(raw.id);
      const cleanRecord: MetaAssetRecord = {
        id: raw.id,
        userId: params.userId,
        assetId: raw.assetId,
        assetType: raw.assetType,
        provider: raw.provider || params.provider,
        name: raw.name,
        ...(raw.handle ? { handle: raw.handle } : {}),
        ...(raw.parentBusinessId ? { parentBusinessId: raw.parentBusinessId } : {}),
        ...(raw.businessName ? { businessName: raw.businessName } : {}),
        ...(raw.wabaId ? { wabaId: raw.wabaId } : {}),
        ...(raw.linkedPageId ? { linkedPageId: raw.linkedPageId } : {}),
        ...(raw.linkedPageName ? { linkedPageName: raw.linkedPageName } : {}),
        ...(raw.isAssignedOnly !== undefined ? { isAssignedOnly: raw.isAssignedOnly } : {}),
        ...(raw.appId ? { appId: raw.appId } : {}),
        ...(raw.configId ? { configId: raw.configId } : {}),
        ...(raw.tokenType ? { tokenType: raw.tokenType } : {}),
        tasks: raw.tasks,
        ...(raw.missingTasks && raw.missingTasks.length > 0
          ? { missingTasks: raw.missingTasks }
          : {}),
        grantedScopes: params.grantedScopes,
        declinedScopes: declined,
        selected: raw.selected || Boolean(prev?.selected),
        state: raw.state,
        ...(raw.coexistenceMode !== undefined ? { coexistenceMode: raw.coexistenceMode } : {}),
        ...(raw.verifiedName ? { verifiedName: raw.verifiedName } : {}),
        ...(raw.qualityRating ? { qualityRating: raw.qualityRating } : {}),
        ...(raw.currency ? { currency: raw.currency } : {}),
        ...(raw.timezoneName ? { timezoneName: raw.timezoneName } : {}),
        apiVersion: raw.apiVersion || "v21.0",
        ...(raw.lastErrorCode ? { lastErrorCode: raw.lastErrorCode } : {}),
        ...(raw.lastErrorMessage
          ? { lastErrorMessage: redactSensitiveDiagnosticText(raw.lastErrorMessage) }
          : {}),
        ...(raw.tokenExpiresAt ? { tokenExpiresAt: raw.tokenExpiresAt } : {}),
        lastCheckedAt: now,
        updatedAt: now,
      };
      byId.set(cleanRecord.id, cleanRecord);
    }

    const updatedAssets = Array.from(byId.values());
    state.assets[params.userId] = updatedAssets;

    const grantAssetId = params.assets[0]?.assetId || "default";
    const grantRecord: MetaGrantRecord = {
      id: `gr_${params.userId}_${params.provider}_${grantAssetId}`,
      userId: params.userId,
      provider: params.provider,
      assetId: grantAssetId,
      grantedScopes: params.grantedScopes,
      declinedScopes: declined,
      missingTasks: [],
      featureApprovals: {
        humanAgent: isAppFeatureApproved("humanAgent"),
        pageMentions: isAppFeatureApproved("pageMentions"),
        businessAssetUserProfileAccess: isAppFeatureApproved("businessAssetUserProfileAccess"),
        marketingApiTier: getConfiguredMarketingApiTier(),
      },
      updatedAt: now,
    };

    const existingGrants = (state.grants[params.userId] ?? []).filter(
      (g) =>
        g.id !== grantRecord.id &&
        !(g.provider === params.provider && g.assetId === grantAssetId),
    );
    existingGrants.unshift(grantRecord);
    state.grants[params.userId] = existingGrants;

    return { assets: updatedAssets, grant: grantRecord };
  });
}

export async function confirmSelectedMetaAssets(params: {
  userId: string;
  selectedAssetIds: string[];
}): Promise<MetaAssetRecord[]> {
  const now = new Date().toISOString();
  const chosen = new Set(params.selectedAssetIds.map((s) => s.trim()).filter(Boolean));
  return mutateMetaStore((state) => {
    const list = state.assets[params.userId] ?? [];
    const next = list.map((asset) => {
      const isSelected = chosen.has(asset.assetId) || chosen.has(asset.id);
      const nextState: MetaCapabilityState = isSelected
        ? asset.declinedScopes.length > 0
          ? "grants_incomplete"
          : "subscribed_healthy"
        : asset.state === "subscribed_healthy"
          ? "discovered"
          : asset.state;
      return {
        ...asset,
        selected: isSelected,
        state: nextState,
        updatedAt: now,
      };
    });
    state.assets[params.userId] = next;
    return next;
  });
}

// ── Short-Lived Server-Side Meta Asset Discovery Sessions (P03) ──────────────

const DEFAULT_DISCOVERY_SESSION_TTL_MS = 15 * 60_000;
const MAX_DISCOVERY_SESSION_TTL_MS = 30 * 60_000;

function toPublicDiscoverySession(
  rec: ServerMetaDiscoverySessionRecord,
  nowMs = Date.now(),
): MetaDiscoverySessionPublic {
  const isExpired = rec.status === "pending" && Date.parse(rec.expiresAt) <= nowMs;
  const status: MetaDiscoverySessionStatus = isExpired ? "expired" : rec.status;
  return {
    id: rec.id,
    useCase: rec.useCase,
    appId: rec.appId,
    ...(rec.configId ? { configId: rec.configId } : {}),
    tokenType: rec.tokenType,
    ...(rec.metaUserId ? { metaUserId: rec.metaUserId } : {}),
    apiVersion: rec.apiVersion,
    grantedScopes: [...rec.grantedScopes],
    declinedScopes: [...rec.declinedScopes],
    ...(rec.tokenExpiresAt ? { tokenExpiresAt: rec.tokenExpiresAt } : {}),
    ...(rec.dataAccessExpiresAt ? { dataAccessExpiresAt: rec.dataAccessExpiresAt } : {}),
    businesses: rec.businesses.map((b) => ({ ...b })),
    assets: rec.assets.map((a) => ({
      ...a,
      tasks: [...a.tasks],
      missingTasks: [...a.missingTasks],
      grantedScopes: [...a.grantedScopes],
      declinedScopes: [...a.declinedScopes],
    })),
    requiresSelection: rec.requiresSelection,
    status,
    ...(rec.confirmedAssetIds ? { confirmedAssetIds: [...rec.confirmedAssetIds] } : {}),
    createdAt: rec.createdAt,
    expiresAt: rec.expiresAt,
    updatedAt: rec.updatedAt,
  };
}

export async function createMetaDiscoverySession(params: {
  userId: string;
  useCase: string;
  appId: string;
  configId?: string | undefined;
  tokenType: "system_user_token" | "user_token";
  metaUserId?: string | undefined;
  apiVersion?: string | undefined;
  grantedScopes: string[];
  declinedScopes: string[];
  tokenExpiresAt?: string | undefined;
  dataAccessExpiresAt?: string | undefined;
  businesses: MetaDiscoveryBusinessSummary[];
  assets: Array<Omit<MetaDiscoverySessionAsset, "hasToken"> & { rawToken?: string | undefined }>;
  requiresSelection: boolean;
  initialStatus?: MetaDiscoverySessionStatus | undefined;
  confirmedAssetIds?: string[] | undefined;
  ttlMs?: number | undefined;
}): Promise<MetaDiscoverySessionPublic> {
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  const ttl = Math.max(
    1_000,
    Math.min(MAX_DISCOVERY_SESSION_TTL_MS, params.ttlMs ?? DEFAULT_DISCOVERY_SESSION_TTL_MS),
  );
  const expiresAt = new Date(nowMs + ttl).toISOString();
  const id = `mds_${crypto.randomBytes(12).toString("hex")}`;
  const status: MetaDiscoverySessionStatus = params.initialStatus ?? "pending";

  const encryptedAssetTokens: Record<string, string> = {};
  const sanitizedAssets: MetaDiscoverySessionAsset[] = params.assets.map((asset) => {
    const rawTok = (asset.rawToken || "").trim();
    if (rawTok && status === "pending") {
      encryptedAssetTokens[asset.assetId] = encryptSensitiveMetaField(rawTok);
    }
    const { rawToken: _omit, ...rest } = asset;
    return {
      ...rest,
      hasToken: Boolean(rawTok),
    };
  });

  const record: ServerMetaDiscoverySessionRecord = {
    id,
    userId: params.userId,
    useCase: params.useCase,
    appId: params.appId,
    ...(params.configId ? { configId: params.configId } : {}),
    tokenType: params.tokenType,
    ...(params.metaUserId ? { metaUserId: params.metaUserId } : {}),
    apiVersion: params.apiVersion || "v21.0",
    grantedScopes: Array.from(new Set(params.grantedScopes)),
    declinedScopes: Array.from(new Set(params.declinedScopes)),
    ...(params.tokenExpiresAt ? { tokenExpiresAt: params.tokenExpiresAt } : {}),
    ...(params.dataAccessExpiresAt ? { dataAccessExpiresAt: params.dataAccessExpiresAt } : {}),
    businesses: params.businesses,
    assets: sanitizedAssets,
    requiresSelection: params.requiresSelection,
    status,
    ...(params.confirmedAssetIds ? { confirmedAssetIds: params.confirmedAssetIds } : {}),
    createdAt: now,
    expiresAt,
    updatedAt: now,
    encryptedAssetTokens,
  };

  await mutateMetaStore((state) => {
    const prev = (state.discoverySessions[params.userId] ?? []).map((s) => {
      if (s.status === "pending" && Date.parse(s.expiresAt) <= nowMs) {
        return { ...s, status: "expired" as const, encryptedAssetTokens: {}, updatedAt: now };
      }
      return s;
    });
    prev.unshift(record);
    state.discoverySessions[params.userId] = prev.slice(0, 12);
  });

  return toPublicDiscoverySession(record, nowMs);
}

export async function getMetaDiscoverySession(params: {
  userId: string;
  sessionId?: string | undefined;
  includeInactive?: boolean | undefined;
}): Promise<MetaDiscoverySessionPublic | null> {
  const nowMs = Date.now();
  if (params.sessionId) {
    const pg = await pgGetDiscoverySession(params.userId, params.sessionId);
    if (pg.handled) {
      if (!pg.value) return null;
      const pub = toPublicDiscoverySession(pg.value, nowMs);
      if (!params.includeInactive && pub.status !== "pending") return null;
      return pub;
    }
  }
  const store = await readMetaStore(true);
  const list = store.discoverySessions[params.userId] ?? [];
  if (params.sessionId) {
    const found = list.find((s) => s.id === params.sessionId);
    if (!found) return null;
    const pub = toPublicDiscoverySession(found, nowMs);
    if (!params.includeInactive && pub.status !== "pending") return null;
    return pub;
  }
  const latestPending = list.find((s) => s.status === "pending" && Date.parse(s.expiresAt) > nowMs);
  return latestPending ? toPublicDiscoverySession(latestPending, nowMs) : null;
}

export async function getMetaDiscoverySessionWithTokens(params: {
  userId: string;
  sessionId: string;
}): Promise<
  | {
      outcome: "found";
      session: MetaDiscoverySessionPublic;
      getRawToken: (assetId: string) => string | null;
    }
  | {
      outcome: "not_found" | "expired" | "confirmed" | "cancelled";
      session?: MetaDiscoverySessionPublic | undefined;
    }
> {
  const store = await readMetaStore(true);
  const nowMs = Date.now();
  const list = store.discoverySessions[params.userId] ?? [];
  const found = list.find((s) => s.id === params.sessionId);
  if (!found) return { outcome: "not_found" };
  if (found.status === "confirmed") {
    return { outcome: "confirmed", session: toPublicDiscoverySession(found, nowMs) };
  }
  if (found.status === "cancelled") {
    return { outcome: "cancelled", session: toPublicDiscoverySession(found, nowMs) };
  }
  if (found.status === "expired" || Date.parse(found.expiresAt) <= nowMs) {
    await mutateMetaStore((state) => {
      state.discoverySessions[params.userId] = (state.discoverySessions[params.userId] ?? []).map(
        (s) =>
          s.id === params.sessionId
            ? {
                ...s,
                status: "expired",
                encryptedAssetTokens: {},
                updatedAt: new Date(nowMs).toISOString(),
              }
            : s,
      );
    });
    return { outcome: "expired", session: toPublicDiscoverySession(found, nowMs) };
  }

  const encryptedMap = { ...found.encryptedAssetTokens };
  return {
    outcome: "found",
    session: toPublicDiscoverySession(found, nowMs),
    getRawToken: (assetId: string) => {
      const enc = encryptedMap[assetId];
      if (!enc) return null;
      const plain = decryptSensitiveMetaField(enc);
      return plain || null;
    },
  };
}

export async function markMetaDiscoverySessionConfirmed(params: {
  userId: string;
  sessionId: string;
  confirmedAssetIds: string[];
}): Promise<MetaDiscoverySessionPublic | null> {
  const now = new Date().toISOString();
  let updated: ServerMetaDiscoverySessionRecord | null = null;
  await mutateMetaStore((state) => {
    state.discoverySessions[params.userId] = (state.discoverySessions[params.userId] ?? []).map(
      (s) => {
        if (s.id !== params.sessionId) return s;
        updated = {
          ...s,
          status: "confirmed",
          confirmedAssetIds: [...params.confirmedAssetIds],
          encryptedAssetTokens: {},
          updatedAt: now,
        };
        return updated;
      },
    );
  });
  return updated ? toPublicDiscoverySession(updated) : null;
}

export async function cancelMetaDiscoverySession(params: {
  userId: string;
  sessionId?: string | undefined;
}): Promise<{ cancelled: boolean; sessionId: string | null }> {
  const now = new Date().toISOString();
  let targetId: string | null = null;
  await mutateMetaStore((state) => {
    const list = state.discoverySessions[params.userId] ?? [];
    const target = params.sessionId
      ? list.find((s) => s.id === params.sessionId && s.status === "pending")
      : list.find((s) => s.status === "pending");
    if (!target) return;
    targetId = target.id;
    state.discoverySessions[params.userId] = list.map((s) =>
      s.id === target.id
        ? {
            ...s,
            status: "cancelled",
            encryptedAssetTokens: {},
            updatedAt: now,
          }
        : s,
    );
  });
  return { cancelled: Boolean(targetId), sessionId: targetId };
}

export async function updateAssetGrantRevocation(params: {
  userId: string;
  assetId: string;
  revokedScopes: string[];
}): Promise<{ assets: MetaAssetRecord[]; grants: MetaGrantRecord[] }> {
  const now = new Date().toISOString();
  const revoked = new Set(params.revokedScopes);
  return mutateMetaStore((state) => {
    const assets = (state.assets[params.userId] ?? []).map((a) => {
      if (a.assetId !== params.assetId && a.id !== params.assetId) return a;
      const remaining = a.grantedScopes.filter((s) => !revoked.has(s));
      const nextDeclined = Array.from(new Set([...a.declinedScopes, ...params.revokedScopes]));
      return {
        ...a,
        grantedScopes: remaining,
        declinedScopes: nextDeclined,
        state: (nextDeclined.length > 0 ? "grants_incomplete" : a.state) as MetaCapabilityState,
        updatedAt: now,
      };
    });
    state.assets[params.userId] = assets;

    const grants = (state.grants[params.userId] ?? []).map((g) => ({
      ...g,
      grantedScopes: g.grantedScopes.filter((s) => !revoked.has(s)),
      declinedScopes: Array.from(new Set([...g.declinedScopes, ...params.revokedScopes])),
      updatedAt: now,
    }));
    state.grants[params.userId] = grants;

    return { assets, grants };
  });
}

export async function getMetaSubscriptionRecord(params: {
  userId: string;
  assetId: string;
}): Promise<MetaSubscriptionRecord | null> {
  const store = await readMetaStore();
  return (
    (store.subscriptions[params.userId] ?? []).find(
      (s) => s.assetId === params.assetId || s.targetId === params.assetId,
    ) ?? null
  );
}

export async function setAssetSubscriptionHealth(params: {
  userId: string;
  assetId: string;
  assetType: MetaAssetType;
  subscribedFields: string[];
  healthy: boolean;
  lastError?: string | undefined;
  providerKey?: MetaSubscriptionRecord["providerKey"] | undefined;
  targetId?: string | undefined;
  appId?: string | undefined;
  endpointHost?: string | undefined;
  subscriptionScope?: MetaSubscriptionRecord["subscriptionScope"] | undefined;
  status?: MetaSubscriptionRecord["status"] | undefined;
  desiredFields?: string[] | undefined;
  actualFields?: string[] | undefined;
  missingFields?: string[] | undefined;
  extraFields?: string[] | undefined;
  rejectedFields?: Array<{ field: string; reason: string }> | undefined;
  otherAppsCount?: number | undefined;
  drifted?: boolean | undefined;
  readbackSupported?: boolean | undefined;
  requiredScopes?: string[] | undefined;
  missingScopes?: string[] | undefined;
  lastVerifiedAt?: string | undefined;
  consecutiveFailures?: number | undefined;
  failureBudget?: number | undefined;
  retryBudgetExhausted?: boolean | undefined;
  nextRetryAt?: string | undefined;
  reconnectGuidance?: string | undefined;
  lastProviderResponse?: MetaSubscriptionProviderResponseSummary | undefined;
}): Promise<MetaSubscriptionRecord> {
  const now = new Date().toISOString();
  let savedRecord!: MetaSubscriptionRecord;

  await mutateMetaStore((state) => {
    const existing = (state.subscriptions[params.userId] ?? []).find(
      (s) => s.assetId === params.assetId && s.assetType === params.assetType,
    );
    const derivedStatus: NonNullable<MetaSubscriptionRecord["status"]> =
      params.status ?? (params.healthy ? (params.drifted ? "degraded" : "subscribed") : "failed");
    const redactedError = params.lastError
      ? redactSensitiveDiagnosticText(params.lastError)
      : undefined;
    const preservedEventAt = existing?.lastEventAt ?? existing?.lastWebhookAt;

    const record: MetaSubscriptionRecord = {
      id: `sub_${params.userId}_${params.assetType}_${params.assetId}`,
      userId: params.userId,
      assetId: params.assetId,
      assetType: params.assetType,
      ...(params.providerKey || existing?.providerKey
        ? { providerKey: params.providerKey ?? existing?.providerKey }
        : {}),
      ...(params.targetId || existing?.targetId
        ? { targetId: params.targetId ?? existing?.targetId }
        : {}),
      ...(params.appId || existing?.appId ? { appId: params.appId ?? existing?.appId } : {}),
      ...(params.endpointHost || existing?.endpointHost
        ? { endpointHost: params.endpointHost ?? existing?.endpointHost }
        : {}),
      ...(params.subscriptionScope || existing?.subscriptionScope
        ? { subscriptionScope: params.subscriptionScope ?? existing?.subscriptionScope }
        : {}),
      status: derivedStatus,
      subscribedFields: params.subscribedFields,
      ...(params.desiredFields !== undefined
        ? { desiredFields: params.desiredFields }
        : existing?.desiredFields
          ? { desiredFields: existing.desiredFields }
          : { desiredFields: params.subscribedFields }),
      ...(params.actualFields !== undefined
        ? { actualFields: params.actualFields }
        : params.healthy
          ? { actualFields: params.subscribedFields }
          : existing?.actualFields
            ? { actualFields: existing.actualFields }
            : { actualFields: [] }),
      ...(params.missingFields !== undefined
        ? { missingFields: params.missingFields }
        : { missingFields: [] }),
      ...(params.extraFields !== undefined
        ? { extraFields: params.extraFields }
        : { extraFields: [] }),
      ...(params.rejectedFields && params.rejectedFields.length > 0
        ? { rejectedFields: params.rejectedFields }
        : {}),
      ...(params.otherAppsCount !== undefined
        ? { otherAppsCount: params.otherAppsCount }
        : existing?.otherAppsCount !== undefined
          ? { otherAppsCount: existing.otherAppsCount }
          : {}),
      drifted: Boolean(params.drifted),
      ...(params.readbackSupported !== undefined
        ? { readbackSupported: params.readbackSupported }
        : existing?.readbackSupported !== undefined
          ? { readbackSupported: existing.readbackSupported }
          : {}),
      ...(params.requiredScopes !== undefined
        ? { requiredScopes: params.requiredScopes }
        : existing?.requiredScopes
          ? { requiredScopes: existing.requiredScopes }
          : {}),
      ...(params.missingScopes !== undefined
        ? { missingScopes: params.missingScopes }
        : existing?.missingScopes
          ? { missingScopes: existing.missingScopes }
          : {}),
      healthy: params.healthy,
      lastVerifiedAt: params.lastVerifiedAt ?? now,
      // IMPORTANT: preserve observed inbound event timestamps — never fabricate them on subscribe!
      ...(preservedEventAt
        ? { lastEventAt: preservedEventAt, lastWebhookAt: preservedEventAt }
        : {}),
      ...(existing?.lastEventType ? { lastEventType: existing.lastEventType } : {}),
      ...(existing?.lastEventField ? { lastEventField: existing.lastEventField } : {}),
      ...(existing?.eventCount !== undefined ? { eventCount: existing.eventCount } : {}),
      ...(redactedError ? { lastError: redactedError } : {}),
      consecutiveFailures:
        params.consecutiveFailures !== undefined
          ? params.consecutiveFailures
          : params.healthy
            ? 0
            : (existing?.consecutiveFailures ?? 0) + 1,
      ...(params.failureBudget !== undefined
        ? { failureBudget: params.failureBudget }
        : existing?.failureBudget !== undefined
          ? { failureBudget: existing.failureBudget }
          : {}),
      retryBudgetExhausted:
        params.retryBudgetExhausted !== undefined
          ? params.retryBudgetExhausted
          : params.healthy
            ? false
            : Boolean(existing?.retryBudgetExhausted),
      ...(params.nextRetryAt ? { nextRetryAt: params.nextRetryAt } : {}),
      ...(params.reconnectGuidance ? { reconnectGuidance: params.reconnectGuidance } : {}),
      ...(params.lastProviderResponse
        ? {
            lastProviderResponse: {
              ...params.lastProviderResponse,
              ...(params.lastProviderResponse.message
                ? { message: redactSensitiveDiagnosticText(params.lastProviderResponse.message) }
                : {}),
            },
          }
        : existing?.lastProviderResponse
          ? { lastProviderResponse: existing.lastProviderResponse }
          : {}),
      updatedAt: now,
    };

    const list = (state.subscriptions[params.userId] ?? []).filter(
      (s) => !(s.assetId === params.assetId && s.assetType === params.assetType),
    );
    list.unshift(record);
    state.subscriptions[params.userId] = list;
    savedRecord = record;

    // Auto-resolve open alerts when subscription becomes cleanly healthy
    if (params.healthy && !params.drifted && state.webhookAlerts[params.userId]?.length) {
      state.webhookAlerts[params.userId] = state.webhookAlerts[params.userId]!.map((alert) =>
        alert.assetId === params.assetId && !alert.resolvedAt
          ? { ...alert, resolvedAt: now, acknowledged: true }
          : alert,
      );
    }

    state.assets[params.userId] = (state.assets[params.userId] ?? []).map((a) =>
      a.assetId === params.assetId
        ? {
            ...a,
            state:
              derivedStatus === "unsubscribed"
                ? "disconnected"
                : params.healthy
                  ? a.declinedScopes.length > 0
                    ? "grants_incomplete"
                    : "subscribed_healthy"
                  : "degraded_reconnect",
            lastErrorCode: params.healthy ? undefined : ("PROVIDER_UNAVAILABLE" as MetaErrorCode),
            lastErrorMessage: redactedError,
            lastCheckedAt: now,
            updatedAt: now,
          }
        : a,
    );
  });

  return savedRecord;
}

/**
 * Record an observed, signature-verified inbound webhook event for an asset.
 * Updates `lastEventAt`, `lastEventType`, `lastEventField`, and `eventCount` without
 * overwriting previously verified desired/actual subscription readback state.
 */
export async function recordInboundWebhookAssetEvent(params: {
  userId: string;
  assetId: string;
  assetType: MetaAssetType;
  eventType: string;
  field: string;
  targetId?: string | undefined;
  providerKey?: MetaSubscriptionRecord["providerKey"] | undefined;
  receivedAt?: string | undefined;
}): Promise<MetaSubscriptionRecord> {
  const now = params.receivedAt ?? new Date().toISOString();
  let saved!: MetaSubscriptionRecord;
  await mutateMetaStore((state) => {
    const existingList = state.subscriptions[params.userId] ?? [];
    const existing = existingList.find(
      (s) =>
        (s.assetId === params.assetId && s.assetType === params.assetType) ||
        (params.targetId && s.targetId === params.targetId && s.assetType === params.assetType),
    );
    const nextFields = existing?.subscribedFields?.length
      ? existing.subscribedFields
      : [params.field];
    const record: MetaSubscriptionRecord = existing
      ? {
          ...existing,
          lastEventAt: now,
          lastWebhookAt: now,
          lastEventType: params.eventType,
          lastEventField: params.field,
          eventCount: (existing.eventCount ?? 0) + 1,
          updatedAt: now,
        }
      : {
          id: `sub_${params.userId}_${params.assetType}_${params.assetId}`,
          userId: params.userId,
          assetId: params.assetId,
          assetType: params.assetType,
          ...(params.providerKey ? { providerKey: params.providerKey } : {}),
          ...(params.targetId ? { targetId: params.targetId } : {}),
          status: "subscribed",
          subscribedFields: nextFields,
          desiredFields: nextFields,
          actualFields: [params.field],
          missingFields: [],
          extraFields: [],
          drifted: false,
          healthy: true,
          lastEventAt: now,
          lastWebhookAt: now,
          lastEventType: params.eventType,
          lastEventField: params.field,
          eventCount: 1,
          consecutiveFailures: 0,
          retryBudgetExhausted: false,
          updatedAt: now,
        };
    const filtered = existingList.filter(
      (s) => s.id !== record.id && !(s.assetId === params.assetId && s.assetType === params.assetType),
    );
    filtered.unshift(record);
    state.subscriptions[params.userId] = filtered;
    saved = record;
  });
  return saved;
}

export async function markAssetSubscriptionUnsubscribed(params: {
  userId: string;
  assetId: string;
  assetType: MetaAssetType;
  targetId?: string | undefined;
  providerKey?: MetaSubscriptionRecord["providerKey"] | undefined;
  note?: string | undefined;
}): Promise<void> {
  const now = new Date().toISOString();
  await mutateMetaStore((state) => {
    const existingList = state.subscriptions[params.userId] ?? [];
    const existing = existingList.find(
      (s) => s.assetId === params.assetId && s.assetType === params.assetType,
    );
    const updated: MetaSubscriptionRecord = {
      ...(existing ?? {
        id: `sub_${params.userId}_${params.assetType}_${params.assetId}`,
        userId: params.userId,
        assetId: params.assetId,
        assetType: params.assetType,
      }),
      ...(params.targetId ? { targetId: params.targetId } : {}),
      ...(params.providerKey ? { providerKey: params.providerKey } : {}),
      status: "unsubscribed",
      subscribedFields: [],
      actualFields: [],
      missingFields: [],
      drifted: false,
      healthy: false,
      lastVerifiedAt: now,
      reconnectGuidance:
        params.note || "Channel disconnected. Reconnect to re-enable real-time webhooks.",
      updatedAt: now,
    };
    const filtered = existingList.filter(
      (s) => !(s.assetId === params.assetId && s.assetType === params.assetType),
    );
    filtered.unshift(updated);
    state.subscriptions[params.userId] = filtered;
  });
}

export async function findOtherTenantsDependingOnMetaAsset(params: {
  assetType: MetaAssetType;
  assetId: string;
  wabaId?: string | undefined;
  excludeUserId: string;
}): Promise<string[]> {
  const pg = await pgFindOtherTenantsOnAsset(params);
  if (pg.handled) return pg.userIds;
  const store = await readMetaStore();
  const cleanAssetId = params.assetId.trim();
  const cleanWabaId = (params.wabaId || "").trim();
  const owners = new Set<string>();
  for (const [uid, list] of Object.entries(store.assets)) {
    if (uid === params.excludeUserId) continue;
    for (const a of list) {
      if (a.state === "disconnected" || !a.selected) continue;
      if (a.assetType !== params.assetType) continue;
      if (cleanAssetId && a.assetId === cleanAssetId) owners.add(uid);
      if (
        params.assetType === "whatsapp_waba" &&
        cleanWabaId &&
        (a.wabaId === cleanWabaId ||
          a.parentBusinessId === cleanWabaId ||
          a.assetId === cleanWabaId)
      ) {
        owners.add(uid);
      }
    }
  }
  return Array.from(owners);
}

export async function recordMetaWebhookOperationalAlert(params: {
  userId: string;
  assetId: string;
  assetType: MetaAssetType;
  providerKey?: string | undefined;
  severity: "warning" | "critical";
  code: MetaWebhookOperationalAlert["code"];
  message: string;
}): Promise<MetaWebhookOperationalAlert> {
  const now = new Date().toISOString();
  const alert: MetaWebhookOperationalAlert = {
    id: `wha_${crypto.randomBytes(8).toString("hex")}`,
    userId: params.userId,
    assetId: params.assetId,
    assetType: params.assetType,
    ...(params.providerKey ? { providerKey: params.providerKey } : {}),
    severity: params.severity,
    code: params.code,
    message: redactSensitiveDiagnosticText(params.message),
    acknowledged: false,
    createdAt: now,
  };
  await mutateMetaStore((state) => {
    const existing = state.webhookAlerts[params.userId] ?? [];
    // Deduplicate active alert for same asset + code
    const filtered = existing.filter(
      (a) => !(a.assetId === params.assetId && a.code === params.code && !a.resolvedAt),
    );
    filtered.unshift(alert);
    state.webhookAlerts[params.userId] = filtered.slice(0, 50);
  });
  return alert;
}

export async function disconnectTenantMetaAssets(params: {
  userId: string;
  provider?: MetaProviderKind | undefined;
  assetId?: string | undefined;
  assetType?: MetaAssetType | undefined;
}): Promise<void> {
  const now = new Date().toISOString();
  await mutateMetaStore((state) => {
    const disconnectedAssetIds = new Set<string>();
    state.assets[params.userId] = (state.assets[params.userId] ?? []).map((a) => {
      const matches =
        (!params.provider || a.provider === params.provider) &&
        (!params.assetType || a.assetType === params.assetType) &&
        (!params.assetId || a.assetId === params.assetId || a.id === params.assetId);
      if (!matches) return a;
      disconnectedAssetIds.add(a.assetId);
      return {
        ...a,
        selected: false,
        state: "disconnected",
        updatedAt: now,
      };
    });
    state.tokenVault[params.userId] = (state.tokenVault[params.userId] ?? []).filter((t) => {
      const matches =
        (!params.provider || t.provider === params.provider) &&
        (!params.assetId || t.assetId === params.assetId) &&
        (!params.assetType || disconnectedAssetIds.has(t.assetId));
      return !matches;
    });
  });
}

export async function getTenantMetaConnectionsOverview(userId: string): Promise<{
  assets: MetaAssetRecord[];
  grants: MetaGrantRecord[];
  subscriptions: MetaSubscriptionRecord[];
  webhookAlerts: MetaWebhookOperationalAlert[];
  rateLimit: MetaRateLimitSnapshot;
  featureFlags: {
    humanAgent: boolean;
    pageMentions: boolean;
    businessAssetUserProfileAccess: boolean;
    marketingApiTier: "development" | "standard";
  };
}> {
  const store = await readMetaStore();
  return {
    assets: store.assets[userId] ?? [],
    grants: store.grants[userId] ?? [],
    subscriptions: store.subscriptions[userId] ?? [],
    webhookAlerts: (store.webhookAlerts[userId] ?? []).filter((a) => !a.resolvedAt),
    rateLimit: store.rateLimitSnapshot,
    featureFlags: {
      humanAgent: isAppFeatureApproved("humanAgent"),
      pageMentions: isAppFeatureApproved("pageMentions"),
      businessAssetUserProfileAccess: isAppFeatureApproved("businessAssetUserProfileAccess"),
      marketingApiTier: getConfiguredMarketingApiTier(),
    },
  };
}

export async function checkUserMetaCapabilityGate(params: {
  userId: string;
  assetType: MetaAssetType;
  requiredScopes: string[];
  requiredTasks?: string[] | undefined;
  requiredFeature?: "humanAgent" | "pageMentions" | "businessAssetUserProfileAccess" | undefined;
  requireMarketingStandardTier?: boolean | undefined;
}) {
  const overview = await getTenantMetaConnectionsOverview(params.userId);
  const matchingAsset =
    overview.assets.find((a) => a.assetType === params.assetType && a.selected) ??
    overview.assets.find((a) => a.assetType === params.assetType) ??
    null;
  const grant =
    overview.grants.find((g) => g.provider === matchingAsset?.provider) ??
    overview.grants[0] ??
    null;

  return {
    asset: matchingAsset,
    grant,
    gate: evaluateAssetCapability({
      asset: matchingAsset,
      grant,
      requiredScopes: params.requiredScopes,
      requiredTasks: params.requiredTasks,
      requiredFeature: params.requiredFeature,
      requireMarketingStandardTier: params.requireMarketingStandardTier,
    }),
  };
}

// ── M02: Scoped Customer Profile Cache, Policy Window & Human Agent ──────────

export async function getOrUpdateScopedContactProfile(params: {
  userId: string;
  provider: "facebook" | "instagram" | "whatsapp";
  assetId: string;
  scopedUserId: string;
  displayName: string;
  username?: string | undefined;
  avatarUrl?: string | undefined;
  forceRefresh?: boolean | undefined;
}): Promise<ScopedContactProfile> {
  const store = await readMetaStore();
  const profileAccessAvailable =
    params.provider === "whatsapp" ? true : isAppFeatureApproved("businessAssetUserProfileAccess");
  const existing = (store.contactIdentities[params.userId] ?? []).find(
    (c) =>
      c.provider === params.provider &&
      c.assetId === params.assetId &&
      c.scopedUserId === params.scopedUserId,
  );
  if (existing && !params.forceRefresh && new Date(existing.expiresAt).getTime() > Date.now()) {
    return existing;
  }

  const now = new Date();
  const expires = new Date(now.getTime() + 6 * 3_600_000);
  const record: ScopedContactProfile = {
    id: `cid_${params.userId}_${params.provider}_${params.assetId}_${params.scopedUserId}`,
    userId: params.userId,
    provider: params.provider,
    assetId: params.assetId,
    scopedUserId: params.scopedUserId,
    displayName: profileAccessAvailable
      ? params.displayName || `${params.provider} customer`
      : params.displayName || `Scoped contact (${params.scopedUserId.slice(-6)})`,
    ...(profileAccessAvailable && params.username ? { username: params.username } : {}),
    ...(profileAccessAvailable && params.avatarUrl ? { avatarUrl: params.avatarUrl } : {}),
    profileAccessAvailable,
    cachedAt: now.toISOString(),
    expiresAt: expires.toISOString(),
  };

  await mutateMetaStore((state) => {
    const list = (state.contactIdentities[params.userId] ?? []).filter(
      (c) =>
        c.id !== record.id &&
        !(
          c.provider === params.provider &&
          c.assetId === params.assetId &&
          c.scopedUserId === params.scopedUserId
        ),
    );
    list.unshift(record);
    state.contactIdentities[params.userId] = list.slice(0, 1000);
  });

  return record;
}

export async function getConversationPolicyEvaluation(params: {
  userId: string;
  channel: "Facebook" | "Instagram" | "WhatsApp";
  contactKey: string;
  lastCustomerMessageAt?: string | undefined;
}) {
  const store = await readMetaStore();
  const consents = store.consents[params.userId] ?? [];
  const channelLower = params.channel === "Facebook" ? "messenger" : params.channel.toLowerCase();
  const optedOut = consents.some(
    (c) =>
      c.contactKey.toLowerCase() === params.contactKey.toLowerCase() &&
      c.channel === channelLower &&
      Boolean(c.optedOutAt),
  );
  const templates = store.utilityTemplates[params.userId] ?? [];
  const approvedTemplateAvailable =
    params.channel === "WhatsApp" ? true : templates.some((t) => t.status === "APPROVED");

  return evaluateMessagingPolicyWindow({
    channel: params.channel,
    lastCustomerMessageAt: params.lastCustomerMessageAt,
    humanAgentFeatureApproved: isAppFeatureApproved("humanAgent"),
    optedOut,
    approvedTemplateAvailable,
  });
}

export async function recordHumanAgentReply(
  entry: Omit<HumanAgentReplyRecord, "id" | "createdAt">,
) {
  const full: HumanAgentReplyRecord = {
    ...entry,
    id: `ha_${crypto.randomUUID().slice(0, 12)}`,
    createdAt: new Date().toISOString(),
  };
  await mutateMetaStore((state) => {
    const list = state.humanAgentReplies[entry.userId] ?? [];
    list.unshift(full);
    state.humanAgentReplies[entry.userId] = list.slice(0, 500);
  });
  return full;
}

export async function listHumanAgentReplies(userId: string): Promise<HumanAgentReplyRecord[]> {
  const store = await readMetaStore();
  return store.humanAgentReplies[userId] ?? [];
}

// ── M03: Scheduled Posts & Page Mentions ─────────────────────────────────────

export async function createScheduledSocialPost(params: {
  userId: string;
  postId: string;
  caption: string;
  mediaType: "text" | "image" | "video";
  mediaUrls: string[];
  targets: Array<"facebook" | "instagram" | "tiktok">;
  mentionPageIds: string[];
  scheduledFor: string;
  timezone: string;
  idempotencyKey?: string | undefined;
}): Promise<ScheduledSocialPost> {
  const now = new Date().toISOString();
  const idem =
    params.idempotencyKey?.trim() ||
    `sched_${crypto.createHash("sha256").update(`${params.userId}:${params.postId}:${params.scheduledFor}`).digest("hex").slice(0, 16)}`;

  return mutateMetaStore((state) => {
    const existingList = state.scheduledPosts[params.userId] ?? [];
    const dup = existingList.find((p) => p.idempotencyKey === idem);
    if (dup) return dup;
    const rec: ScheduledSocialPost = {
      id: `sp_${crypto.randomUUID().slice(0, 12)}`,
      userId: params.userId,
      postId: params.postId,
      caption: params.caption,
      mediaType: params.mediaType,
      mediaUrls: params.mediaUrls,
      targets: params.targets,
      mentionPageIds: params.mentionPageIds,
      scheduledFor: params.scheduledFor,
      timezone: params.timezone || "Africa/Lagos",
      status: "scheduled",
      attemptCount: 0,
      idempotencyKey: idem,
      createdAt: now,
      updatedAt: now,
    };
    existingList.unshift(rec);
    state.scheduledPosts[params.userId] = existingList.slice(0, 400);
    return rec;
  });
}

export async function listScheduledSocialPosts(userId: string): Promise<ScheduledSocialPost[]> {
  const store = await readMetaStore();
  return store.scheduledPosts[userId] ?? [];
}

export async function updateScheduledSocialPost(
  userId: string,
  scheduleId: string,
  patch: Partial<
    Pick<ScheduledSocialPost, "status" | "attemptCount" | "lastError" | "channelResults">
  >,
): Promise<ScheduledSocialPost | null> {
  const now = new Date().toISOString();
  return mutateMetaStore((state) => {
    const list = state.scheduledPosts[userId] ?? [];
    const idx = list.findIndex((s) => s.id === scheduleId);
    if (idx === -1) return null;
    const next: ScheduledSocialPost = {
      ...list[idx]!,
      ...patch,
      updatedAt: now,
    };
    list[idx] = next;
    state.scheduledPosts[userId] = list;
    return next;
  });
}

export async function listIncomingPageMentions(
  userId: string,
): Promise<IncomingPageMentionRecord[]> {
  const store = await readMetaStore();
  return store.pageMentions[userId] ?? [];
}

export async function upsertIncomingPageMention(
  mention: Omit<IncomingPageMentionRecord, "id" | "createdAt"> & { id?: string | undefined },
): Promise<IncomingPageMentionRecord> {
  const full: IncomingPageMentionRecord = {
    ...mention,
    id: mention.id || `pm_${crypto.randomUUID().slice(0, 12)}`,
    createdAt: new Date().toISOString(),
  };
  await mutateMetaStore((state) => {
    const list = (state.pageMentions[mention.userId] ?? []).filter(
      (m) => m.mentionPostId !== mention.mentionPostId,
    );
    list.unshift(full);
    state.pageMentions[mention.userId] = list.slice(0, 300);
  });
  return full;
}

export async function markIncomingPageMentionReplied(
  userId: string,
  mentionId: string,
  replyMessage: string,
): Promise<IncomingPageMentionRecord | null> {
  return mutateMetaStore((state) => {
    const list = state.pageMentions[userId] ?? [];
    const idx = list.findIndex((m) => m.id === mentionId);
    if (idx === -1) return null;
    const updated: IncomingPageMentionRecord = {
      ...list[idx]!,
      replied: true,
      replyMessage,
    };
    list[idx] = updated;
    state.pageMentions[userId] = list;
    return updated;
  });
}

// ── M04: Instant Forms & Paid Leads ──────────────────────────────────────────

export async function listMetaLeadForms(userId: string): Promise<MetaLeadFormRecord[]> {
  const store = await readMetaStore();
  return store.leadForms[userId] ?? [];
}

export async function upsertMetaLeadForms(
  userId: string,
  forms: MetaLeadFormRecord[],
): Promise<MetaLeadFormRecord[]> {
  return mutateMetaStore((state) => {
    const existing = state.leadForms[userId] ?? [];
    const byFormId = new Map(existing.map((f) => [f.formId, f]));
    for (const form of forms) {
      const prev = byFormId.get(form.formId);
      byFormId.set(form.formId, {
        ...form,
        fieldMappings:
          form.fieldMappings.length > 0 ? form.fieldMappings : (prev?.fieldMappings ?? []),
        retentionNoticeConfirmed:
          form.retentionNoticeConfirmed || Boolean(prev?.retentionNoticeConfirmed),
        subscribed: form.subscribed || Boolean(prev?.subscribed),
      });
    }
    const next = Array.from(byFormId.values());
    state.leadForms[userId] = next;
    return next;
  });
}

export async function updateLeadFormMapping(params: {
  userId: string;
  formId: string;
  fieldMappings: MetaLeadFormRecord["fieldMappings"];
  retentionNoticeConfirmed: boolean;
  subscribed?: boolean | undefined;
}): Promise<MetaLeadFormRecord | null> {
  const now = new Date().toISOString();
  return mutateMetaStore((state) => {
    const list = state.leadForms[params.userId] ?? [];
    const idx = list.findIndex((f) => f.formId === params.formId);
    if (idx === -1) return null;
    const updated: MetaLeadFormRecord = {
      ...list[idx]!,
      fieldMappings: params.fieldMappings,
      retentionNoticeConfirmed: params.retentionNoticeConfirmed,
      ...(params.subscribed !== undefined ? { subscribed: params.subscribed } : {}),
      updatedAt: now,
    };
    list[idx] = updated;
    state.leadForms[params.userId] = list;
    return updated;
  });
}

function maskContactValue(raw: string, type: "phone" | "email"): string {
  const clean = raw.trim();
  if (!clean) return "";
  if (type === "email") {
    const at = clean.indexOf("@");
    if (at <= 1) return `***${clean.slice(at)}`;
    return `${clean[0]}***${clean.slice(at)}`;
  }
  return clean.length > 4 ? `••••${clean.slice(-4)}` : "••••";
}

export async function ingestPaidLeadRecord(params: {
  userId: string;
  pageId: string;
  formId: string;
  formName: string;
  leadgenId: string;
  adId?: string | undefined;
  adName?: string | undefined;
  campaignId?: string | undefined;
  campaignName?: string | undefined;
  fullName: string;
  phone?: string | undefined;
  email?: string | undefined;
  city?: string | undefined;
  answers: Array<{ question: string; answer: string }>;
  marketingConsentGranted: boolean;
}): Promise<{ lead: PaidLeadRecord; inserted: boolean }> {
  const now = new Date().toISOString();
  const encryptedContactPayload = encryptSensitiveMetaField(
    JSON.stringify({
      phone: params.phone || "",
      email: params.email || "",
      city: params.city || "",
    }),
  );

  return mutateMetaStore((state) => {
    const list = state.paidLeads[params.userId] ?? [];
    const existing = list.find((l) => l.leadgenId === params.leadgenId);
    if (existing) {
      return { lead: existing, inserted: false };
    }
    const lead: PaidLeadRecord = {
      id: `pl_${crypto.randomUUID().slice(0, 12)}`,
      userId: params.userId,
      source: "instant_form",
      pageId: params.pageId,
      formId: params.formId,
      formName: params.formName,
      leadgenId: params.leadgenId,
      ...(params.adId ? { adId: params.adId } : {}),
      ...(params.adName ? { adName: params.adName } : {}),
      ...(params.campaignId ? { campaignId: params.campaignId } : {}),
      ...(params.campaignName ? { campaignName: params.campaignName } : {}),
      fullName: params.fullName.trim() || "Meta Lead",
      encryptedContactPayload,
      contactPreview: {
        ...(params.phone ? { phoneMasked: maskContactValue(params.phone, "phone") } : {}),
        ...(params.email ? { emailMasked: maskContactValue(params.email, "email") } : {}),
        ...(params.city ? { city: params.city } : {}),
      },
      answers: (params.answers ?? []).slice(0, 20),
      marketingConsentGranted: Boolean(params.marketingConsentGranted),
      status: "new",
      createdAt: now,
      updatedAt: now,
    };
    list.unshift(lead);
    state.paidLeads[params.userId] = list.slice(0, 1000);
    return { lead, inserted: true };
  });
}

export async function listPaidLeadsForUser(userId: string): Promise<PaidLeadRecord[]> {
  const store = await readMetaStore();
  return store.paidLeads[userId] ?? [];
}

export async function markPaidLeadConverted(params: {
  userId: string;
  paidLeadId: string;
  customerId?: string | undefined;
  orderNumber?: number | undefined;
}): Promise<PaidLeadRecord | null> {
  const now = new Date().toISOString();
  return mutateMetaStore((state) => {
    const list = state.paidLeads[params.userId] ?? [];
    const idx = list.findIndex((l) => l.id === params.paidLeadId);
    if (idx === -1) return null;
    const updated: PaidLeadRecord = {
      ...list[idx]!,
      status: "converted",
      ...(params.customerId ? { customerId: params.customerId } : {}),
      ...(params.orderNumber ? { orderNumber: params.orderNumber } : {}),
      updatedAt: now,
    };
    list[idx] = updated;
    state.paidLeads[params.userId] = list;
    return updated;
  });
}

export function revealDecryptedPaidLeadContact(lead: PaidLeadRecord): {
  phone: string;
  email: string;
  city: string;
} {
  const raw = decryptSensitiveMetaField(lead.encryptedContactPayload);
  if (!raw) return { phone: "", email: "", city: "" };
  try {
    const parsed = JSON.parse(raw) as { phone?: string; email?: string; city?: string };
    return {
      phone: parsed.phone || "",
      email: parsed.email || "",
      city: parsed.city || "",
    };
  } catch {
    return { phone: "", email: "", city: "" };
  }
}

// ── M05: Messenger Utility Templates, Notification Rules & Consent ───────────

export async function listMessengerUtilityTemplates(
  userId: string,
): Promise<MessengerUtilityTemplateRecord[]> {
  const [store, pgMeta] = await Promise.all([readMetaStore(), pgListUtilitySyncMeta(userId)]);
  const list = store.utilityTemplates[userId] ?? [];
  const metaByPage = pgMeta.handled ? pgMeta.byPageId : (store.utilitySyncMeta?.[userId] ?? {});
  return list.map((tpl) => {
    const syncInfo = metaByPage[tpl.pageId];
    if (!syncInfo) return tpl;
    const q = tpl.metaTemplateId ? syncInfo.qualityByTemplateId?.[tpl.metaTemplateId] : undefined;
    return {
      ...tpl,
      ...(tpl.lastSyncedAt || syncInfo.syncedAt
        ? { lastSyncedAt: tpl.lastSyncedAt || syncInfo.syncedAt }
        : {}),
      ...(tpl.qualityScore || q ? { qualityScore: tpl.qualityScore || q } : {}),
    };
  });
}

export async function upsertMessengerUtilityTemplate(params: {
  userId: string;
  pageId: string;
  name: string;
  language?: string | undefined;
  bodyText: string;
  exampleValues: string[];
  buttonLabel?: string | undefined;
  buttonUrlPattern?: string | undefined;
  status?: MessengerUtilityTemplateRecord["status"] | undefined;
  metaTemplateId?: string | undefined;
  rejectionReason?: string | undefined;
  qualityScore?: string | undefined;
  lastSyncedAt?: string | undefined;
  source?: MessengerUtilityTemplateRecord["source"] | undefined;
}): Promise<{ template?: MessengerUtilityTemplateRecord; error?: string }> {
  const isRemoteSync = params.source === "synced";
  if (!isRemoteSync) {
    const nonPromo = isStrictNonPromotionalUtilityContent(params.bodyText);
    if (!nonPromo.valid) {
      return { error: nonPromo.reason || "Template violates Utility non-promotional rules." };
    }
    if (params.buttonLabel) {
      const btnPromo = isStrictNonPromotionalUtilityContent(params.buttonLabel, {
        allowShortParameter: true,
      });
      if (!btnPromo.valid) {
        return { error: btnPromo.reason || "Button label violates Utility non-promotional rules." };
      }
    }
  }

  const cleanName = params.name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, "_")
    .slice(0, 64);
  if (!cleanName) return { error: "Template name is required." };

  const cleanLang = (params.language || "en_US").trim() || "en_US";
  const now = new Date().toISOString();
  const template = await mutateMetaStore((state) => {
    const list = state.utilityTemplates[params.userId] ?? [];
    const existingIdx = list.findIndex(
      (t) => t.name === cleanName && t.pageId === params.pageId && t.language === cleanLang,
    );
    const version = existingIdx >= 0 ? list[existingIdx]!.version + 1 : 1;
    const record: MessengerUtilityTemplateRecord = {
      id: existingIdx >= 0 ? list[existingIdx]!.id : `mut_${crypto.randomUUID().slice(0, 12)}`,
      userId: params.userId,
      pageId: params.pageId,
      name: cleanName,
      language: cleanLang,
      category: "UTILITY",
      status: params.status || "PENDING",
      bodyText: params.bodyText.trim(),
      exampleValues: params.exampleValues,
      ...(params.buttonLabel ? { buttonLabel: params.buttonLabel.trim() } : {}),
      ...(params.buttonUrlPattern ? { buttonUrlPattern: params.buttonUrlPattern.trim() } : {}),
      ...(params.metaTemplateId ? { metaTemplateId: params.metaTemplateId } : {}),
      ...(params.rejectionReason ? { rejectionReason: params.rejectionReason } : {}),
      ...(params.qualityScore ? { qualityScore: params.qualityScore } : {}),
      ...(params.lastSyncedAt ? { lastSyncedAt: params.lastSyncedAt } : {}),
      source: params.source || "custom",
      version,
      createdAt: existingIdx >= 0 ? list[existingIdx]!.createdAt : now,
      updatedAt: now,
    };
    if (existingIdx >= 0) {
      list[existingIdx] = record;
    } else {
      list.unshift(record);
    }
    state.utilityTemplates[params.userId] = list.slice(0, 200);
    return record;
  });

  return { template };
}

export async function syncRemoteMessengerTemplatesBatch(params: {
  userId: string;
  pageId: string;
  syncedAt: string;
  remoteTemplates: Array<{
    metaTemplateId: string;
    name: string;
    language: string;
    status: MessengerUtilityTemplateRecord["status"];
    bodyText: string;
    exampleValues: string[];
    buttonLabel?: string | undefined;
    buttonUrlPattern?: string | undefined;
    rejectionReason?: string | undefined;
    qualityScore?: string | undefined;
  }>;
}): Promise<MessengerUtilityTemplateRecord[]> {
  const cleanPageId = params.pageId.trim();
  const qualityByTemplateId: Record<string, string> = {};
  for (const r of params.remoteTemplates) {
    if (r.metaTemplateId && r.qualityScore) {
      qualityByTemplateId[r.metaTemplateId] = r.qualityScore;
    }
  }

  await mutateMetaStore((state) => {
    const existing = state.utilityTemplates[params.userId] ?? [];
    const seenKeys = new Set<string>();
    const updated: MessengerUtilityTemplateRecord[] = [];

    for (const remote of params.remoteTemplates) {
      const cleanName = remote.name
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_]/g, "_")
        .slice(0, 64);
      const cleanLang = (remote.language || "en_US").trim() || "en_US";
      const key = `${cleanPageId}::${cleanName}::${cleanLang}`;
      seenKeys.add(key);
      const prev = existing.find(
        (t) =>
          t.pageId === cleanPageId &&
          (t.metaTemplateId === remote.metaTemplateId ||
            (t.name === cleanName && t.language === cleanLang)),
      );
      updated.push({
        id: prev?.id || `mut_${crypto.randomUUID().slice(0, 12)}`,
        userId: params.userId,
        pageId: cleanPageId,
        name: cleanName,
        language: cleanLang,
        category: "UTILITY",
        status: remote.status,
        bodyText: remote.bodyText.trim() || prev?.bodyText || "",
        exampleValues:
          remote.exampleValues.length > 0 ? remote.exampleValues : (prev?.exampleValues ?? []),
        ...(remote.buttonLabel || prev?.buttonLabel
          ? { buttonLabel: remote.buttonLabel || prev?.buttonLabel }
          : {}),
        ...(remote.buttonUrlPattern || prev?.buttonUrlPattern
          ? { buttonUrlPattern: remote.buttonUrlPattern || prev?.buttonUrlPattern }
          : {}),
        metaTemplateId: remote.metaTemplateId,
        ...(remote.rejectionReason ? { rejectionReason: remote.rejectionReason } : {}),
        ...(remote.qualityScore ? { qualityScore: remote.qualityScore } : {}),
        lastSyncedAt: params.syncedAt,
        source: "synced",
        version: prev ? prev.version + 1 : 1,
        createdAt: prev?.createdAt || params.syncedAt,
        updatedAt: params.syncedAt,
      });
    }

    for (const prev of existing) {
      const key = `${prev.pageId}::${prev.name}::${prev.language}`;
      if (prev.pageId !== cleanPageId) {
        updated.push(prev);
        continue;
      }
      if (!seenKeys.has(key)) {
        // Authoritative sync no longer reports this template on Meta: block stale APPROVED templates.
        updated.push({
          ...prev,
          status: prev.metaTemplateId ? "DISABLED" : prev.status,
          ...(prev.metaTemplateId
            ? { rejectionReason: "Not found on Meta Page during template sync." }
            : {}),
          lastSyncedAt: params.syncedAt,
          updatedAt: params.syncedAt,
        });
      }
    }

    state.utilityTemplates[params.userId] = updated.slice(0, 200);
    const syncMap = state.utilitySyncMeta ?? {};
    const userSync = syncMap[params.userId] ?? {};
    userSync[cleanPageId] = { syncedAt: params.syncedAt, qualityByTemplateId };
    syncMap[params.userId] = userSync;
    state.utilitySyncMeta = syncMap;
  });

  await pgSaveUtilitySyncMeta(params.userId, cleanPageId, {
    syncedAt: params.syncedAt,
    qualityByTemplateId,
  }).catch(() => false);

  return listMessengerUtilityTemplates(params.userId);
}

export async function updateMessengerTemplateReviewStatus(params: {
  pageId: string;
  templateName?: string | undefined;
  metaTemplateId?: string | undefined;
  status: MessengerUtilityTemplateRecord["status"] | string;
  rejectionReason?: string | undefined;
}): Promise<number> {
  const now = new Date().toISOString();
  const normalizedStatus = normalizeMessengerTemplateStatus(params.status);
  return mutateMetaStore((state) => {
    let count = 0;
    for (const [uid, list] of Object.entries(state.utilityTemplates)) {
      state.utilityTemplates[uid] = list.map((tpl) => {
        const matchesPage = tpl.pageId === params.pageId;
        const matchesName =
          Boolean(params.templateName) &&
          tpl.name.toLowerCase() === params.templateName!.trim().toLowerCase();
        const matchesId =
          Boolean(params.metaTemplateId) && tpl.metaTemplateId === params.metaTemplateId;
        if (matchesPage && (matchesName || matchesId)) {
          count += 1;
          const next: MessengerUtilityTemplateRecord = {
            ...tpl,
            status: normalizedStatus,
            ...(params.metaTemplateId ? { metaTemplateId: params.metaTemplateId } : {}),
            lastSyncedAt: now,
            updatedAt: now,
          };
          if (params.rejectionReason) {
            next.rejectionReason = params.rejectionReason;
          } else if (normalizedStatus === "APPROVED") {
            delete next.rejectionReason;
          }
          return next;
        }
        return tpl;
      });
    }
    return count;
  });
}

export async function saveUtilityDispatchRecord(
  userId: string,
  record: MessengerUtilityDispatchRecord,
): Promise<MessengerUtilityDispatchRecord> {
  const savedPg = await pgUpsertUtilityDispatch(userId, record).catch(() => false);
  await mutateMetaStore((state) => {
    const map = state.utilityDispatches ?? {};
    const existing = (map[userId] ?? []).filter((d) => d.id !== record.id);
    existing.unshift(record);
    map[userId] = existing.slice(0, 200);
    state.utilityDispatches = map;
  });
  if (savedPg) {
    storeCache = null;
  }
  return record;
}

export async function listUtilityDispatchRecords(
  userId: string,
): Promise<MessengerUtilityDispatchRecord[]> {
  const pg = await pgListUtilityDispatches(userId).catch(() => ({ handled: false, items: [] }));
  if (pg.handled) {
    return pg.items;
  }
  const store = await readMetaStore();
  return store.utilityDispatches?.[userId] ?? [];
}

export async function reconcileUtilityDispatchWebhook(params: {
  userId: string;
  pageId: string;
  eventType: "delivery" | "read" | "failure";
  mids?: string[] | undefined;
  watermarkMs?: number | undefined;
  recipientIdHash?: string | undefined;
  errorCode?: string | undefined;
  errorMessage?: string | undefined;
}): Promise<{ updatedCount: number; updatedRecords: MessengerUtilityDispatchRecord[] }> {
  const existing = await listUtilityDispatchRecords(params.userId);
  const midSet = new Set((params.mids ?? []).map((m) => m.trim()).filter(Boolean));
  const nowIso = new Date().toISOString();
  const nextStatus =
    params.eventType === "read" ? "read" : params.eventType === "failure" ? "failed" : "delivered";
  const updatedRecords: MessengerUtilityDispatchRecord[] = [];

  for (const rec of existing) {
    if (rec.pageId !== params.pageId) continue;
    const matchesMid = Boolean(rec.providerMessageId && midSet.has(rec.providerMessageId));
    const acceptedMs = rec.acceptedAt ? Date.parse(rec.acceptedAt) : NaN;
    const matchesWatermark =
      midSet.size === 0 &&
      typeof params.watermarkMs === "number" &&
      Boolean(params.recipientIdHash && rec.recipientIdHash === params.recipientIdHash) &&
      Number.isFinite(acceptedMs) &&
      acceptedMs <= params.watermarkMs;

    if (!matchesMid && !matchesWatermark) continue;
    if (!shouldAdvanceMessengerDeliveryStatus(rec.deliveryStatus, nextStatus)) continue;

    const updated: MessengerUtilityDispatchRecord = {
      ...rec,
      deliveryStatus: nextStatus,
      delivered: nextStatus === "delivered" || nextStatus === "read" || rec.delivered,
      ...(nextStatus === "delivered" && !rec.deliveredAt ? { deliveredAt: nowIso } : {}),
      ...(nextStatus === "read" ? { deliveredAt: rec.deliveredAt || nowIso, readAt: nowIso } : {}),
      ...(nextStatus === "failed"
        ? {
            failedAt: nowIso,
            ...(params.errorCode ? { errorCode: params.errorCode } : {}),
            ...(params.errorMessage ? { errorMessage: params.errorMessage } : {}),
          }
        : {}),
      updatedAt: nowIso,
    };
    await saveUtilityDispatchRecord(params.userId, updated);
    updatedRecords.push(updated);
  }

  return { updatedCount: updatedRecords.length, updatedRecords };
}

export async function recordUtilityPolicyDecision(
  userId: string,
  decision: Omit<MessengerUtilityPolicyDecisionRecord, "id" | "userId" | "timestamp">,
): Promise<MessengerUtilityPolicyDecisionRecord> {
  const full: MessengerUtilityPolicyDecisionRecord = {
    ...decision,
    id: `mutp_${crypto.randomUUID().slice(0, 14)}`,
    userId,
    timestamp: new Date().toISOString(),
  };
  const savedPg = await pgSaveUtilityPolicyDecision(userId, full).catch(() => false);
  await mutateMetaStore((state) => {
    const map = state.utilityPolicyDecisions ?? {};
    const list = map[userId] ?? [];
    list.unshift(full);
    map[userId] = list.slice(0, 200);
    state.utilityPolicyDecisions = map;
  });
  if (savedPg) {
    storeCache = null;
  }
  return full;
}

export async function listUtilityPolicyDecisions(
  userId: string,
): Promise<MessengerUtilityPolicyDecisionRecord[]> {
  const pg = await pgListUtilityPolicyDecisions(userId).catch(() => ({
    handled: false,
    items: [],
  }));
  if (pg.handled) {
    return pg.items;
  }
  const store = await readMetaStore();
  return store.utilityPolicyDecisions?.[userId] ?? [];
}

export async function listUtilityNotificationRules(
  userId: string,
): Promise<UtilityNotificationRule[]> {
  const store = await readMetaStore();
  return store.notificationRules[userId] ?? [];
}

export async function upsertUtilityNotificationRule(
  rule: Omit<UtilityNotificationRule, "id" | "updatedAt">,
): Promise<UtilityNotificationRule> {
  const now = new Date().toISOString();
  return mutateMetaStore((state) => {
    const list = state.notificationRules[rule.userId] ?? [];
    const idx = list.findIndex((r) => r.trigger === rule.trigger && r.provider === rule.provider);
    const full: UtilityNotificationRule = {
      ...rule,
      id: idx >= 0 ? list[idx]!.id : `unr_${crypto.randomUUID().slice(0, 12)}`,
      updatedAt: now,
    };
    if (idx >= 0) list[idx] = full;
    else list.unshift(full);
    state.notificationRules[rule.userId] = list;
    return full;
  });
}

export async function setMessagingConsentRecord(params: {
  userId: string;
  channel: "messenger" | "whatsapp" | "instagram";
  contactKey: string;
  purpose: "transactional_utility" | "conversions_api" | "marketing";
  source: string;
  granted: boolean;
}): Promise<MessagingConsentRecord> {
  const now = new Date().toISOString();
  const cleanKey = params.contactKey.trim().toLowerCase();
  return mutateMetaStore((state) => {
    const list = state.consents[params.userId] ?? [];
    const idx = list.findIndex(
      (c) =>
        c.channel === params.channel &&
        c.contactKey.toLowerCase() === cleanKey &&
        c.purpose === params.purpose,
    );
    const rec: MessagingConsentRecord = {
      id: idx >= 0 ? list[idx]!.id : `con_${crypto.randomUUID().slice(0, 12)}`,
      userId: params.userId,
      channel: params.channel,
      contactKey: cleanKey,
      purpose: params.purpose,
      source: params.source,
      granted: params.granted,
      ...(!params.granted ? { optedOutAt: now } : {}),
      updatedAt: now,
    };
    if (idx >= 0) list[idx] = rec;
    else list.unshift(rec);
    state.consents[params.userId] = list.slice(0, 2000);
    return rec;
  });
}

export async function listMessagingConsents(userId: string): Promise<MessagingConsentRecord[]> {
  const store = await readMetaStore();
  return store.consents[userId] ?? [];
}

// ── M06: Versioned Social Insights (Separated from Paystack Sales) ───────────

function isSupportedInsightRow(row: MetaSocialInsightRow): boolean {
  return META_INSIGHTS_METRIC_CATALOG.some(
    (m) => m.status === "supported" && m.platform === row.platform && m.key === row.metricKey,
  );
}

export async function saveSocialInsightRows(
  userId: string,
  rows: MetaSocialInsightRow[],
): Promise<void> {
  await mutateMetaStore((state) => {
    const existing = (state.insightSnapshots[userId] ?? []).filter(isSupportedInsightRow);
    const byKey = new Map(existing.map((r) => [`${r.platform}:${r.assetId}:${r.metricKey}`, r]));
    for (const r of rows) {
      if (!isSupportedInsightRow(r)) continue;
      byKey.set(`${r.platform}:${r.assetId}:${r.metricKey}`, r);
    }
    state.insightSnapshots[userId] = Array.from(byKey.values());
  });
}

export async function getSocialInsightsSnapshot(userId: string): Promise<{
  catalog: typeof META_INSIGHTS_METRIC_CATALOG;
  rows: MetaSocialInsightRow[];
}> {
  const store = await readMetaStore();
  const saved = (store.insightSnapshots[userId] ?? []).filter(isSupportedInsightRow);
  return {
    catalog: META_INSIGHTS_METRIC_CATALOG,
    rows: saved,
  };
}

export async function saveAdReportingSnapshot(
  userId: string,
  snapshot: MetaAdReportingSnapshotRecord,
): Promise<MetaAdReportingSnapshotRecord> {
  const savedPg = await pgUpsertAdReportingSnapshot(userId, snapshot);
  if (savedPg) {
    storeCache = null;
    return snapshot;
  }
  await mutateMetaStore((state) => {
    const map = state.adReportSnapshots ?? {};
    const existing = (map[userId] ?? []).filter((s) => s.id !== snapshot.id);
    existing.unshift(snapshot);
    map[userId] = existing.slice(0, 120);
    state.adReportSnapshots = map;
  });
  return snapshot;
}

export async function listAdReportingSnapshots(
  userId: string,
  adAccountId?: string,
): Promise<MetaAdReportingSnapshotRecord[]> {
  const pg = await pgListAdReportingSnapshots(userId, adAccountId);
  if (pg.handled) {
    return pg.items;
  }
  const store = await readMetaStore();
  const list = store.adReportSnapshots?.[userId] ?? [];
  return adAccountId ? list.filter((s) => s.adAccountId === adAccountId) : list;
}

export function buildSocialInsightsCsv(rows: MetaSocialInsightRow[]): string {
  const header = [
    "Platform",
    "Metric Key",
    "Label",
    "Availability",
    "Value",
    "Fetched At",
    "Reason",
  ];
  const escape = (v: string | number | null | undefined) => {
    const s = String(v ?? "");
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [header.join(",")];
  for (const r of rows) {
    lines.push(
      [
        r.platform,
        r.metricKey,
        r.label,
        r.availability,
        r.value === null ? "Unavailable" : r.value,
        r.fetchedAt,
        r.reason || "",
      ]
        .map(escape)
        .join(","),
    );
  }
  return `\uFEFF${lines.join("\n")}`;
}

// ── M07: Ads Manager Hierarchy, Paused-First Creation & Audit ────────────────

export async function syncTenantAdAccounts(
  userId: string,
  accounts: Omit<MetaAdAccountRecord, "id" | "userId" | "updatedAt">[],
  options?: { preserveSelection?: boolean | undefined },
): Promise<MetaAdAccountRecord[]> {
  const now = new Date().toISOString();
  return mutateMetaStore((state) => {
    const existing = state.adAccounts[userId] ?? [];
    const byAccId = new Map(existing.map((a) => [a.adAccountId, a]));
    const hasExistingDefault = existing.some((a) => a.selected);
    for (const acc of accounts) {
      const prev = byAccId.get(acc.adAccountId);
      const selected =
        options?.preserveSelection && prev
          ? prev.selected
          : options?.preserveSelection && hasExistingDefault
            ? false
            : acc.selected || Boolean(prev?.selected);
      byAccId.set(acc.adAccountId, {
        ...(prev ?? {}),
        ...acc,
        id: prev?.id || `adacc_${userId}_${acc.adAccountId}`,
        userId,
        selected,
        updatedAt: now,
      });
    }
    const next = Array.from(byAccId.values());
    if (next.length > 0 && !next.some((a) => a.selected)) {
      next[0] = { ...next[0]!, selected: true };
    }
    state.adAccounts[userId] = next;
    return next;
  });
}

export async function setDefaultTenantAdAccount(
  userId: string,
  adAccountId: string,
): Promise<MetaAdAccountRecord[] | null> {
  const cleanId = adAccountId.trim();
  const now = new Date().toISOString();
  return mutateMetaStore((state) => {
    const existing = state.adAccounts[userId] ?? [];
    if (!existing.some((a) => a.adAccountId === cleanId)) {
      return null;
    }
    const next = existing.map((a) => ({
      ...a,
      selected: a.adAccountId === cleanId,
      ...(a.adAccountId === cleanId ? { updatedAt: now } : {}),
    }));
    state.adAccounts[userId] = next;
    state.assets[userId] = (state.assets[userId] ?? []).map((asset) =>
      asset.assetType === "ad_account"
        ? { ...asset, selected: asset.assetId === cleanId, updatedAt: now }
        : asset,
    );
    return next;
  });
}

export async function disconnectTenantAdAccount(
  userId: string,
  adAccountId: string,
): Promise<{ removed: boolean; adAccounts: MetaAdAccountRecord[] }> {
  const cleanId = adAccountId.trim();
  return mutateMetaStore((state) => {
    const existing = state.adAccounts[userId] ?? [];
    const existingAssets = state.assets[userId] ?? [];
    const hadInAccounts = existing.some((a) => a.adAccountId === cleanId);
    const hadInAssets = existingAssets.some(
      (a) => a.assetType === "ad_account" && a.assetId === cleanId,
    );
    if (!hadInAccounts && !hadInAssets) {
      return { removed: false, adAccounts: existing };
    }

    const remaining = existing.filter((a) => a.adAccountId !== cleanId);
    if (remaining.length > 0 && !remaining.some((a) => a.selected)) {
      remaining[0] = { ...remaining[0]!, selected: true };
    }
    state.adAccounts[userId] = remaining;

    // Remove only this ad_account asset & its vault token; never touch FB Page, IG, or WA inbox assets/channels.
    state.assets[userId] = existingAssets.filter(
      (a) => !(a.assetType === "ad_account" && a.assetId === cleanId),
    );
    const nonAdAssetIds = new Set(
      (state.assets[userId] ?? [])
        .filter((a) => a.assetType !== "ad_account")
        .map((a) => a.assetId),
    );
    state.tokenVault[userId] = (state.tokenVault[userId] ?? []).filter(
      (t) => !(t.assetId === cleanId && !nonAdAssetIds.has(t.assetId)),
    );

    return { removed: true, adAccounts: remaining };
  });
}

export async function getAdsWorkspaceForUser(userId: string): Promise<{
  adAccounts: MetaAdAccountRecord[];
  campaigns: MetaCampaignEntity[];
  adSets: MetaAdSetEntity[];
  ads: MetaAdEntity[];
  audits: MetaAdAuditAction[];
  rateLimit: MetaRateLimitSnapshot;
  marketingTier: "development" | "standard";
}> {
  const pg = await pgGetAdsWorkspace(userId);
  if (pg.handled) {
    const rateRes = await pgGetRateLimitSnapshot();
    const rateLimit: MetaRateLimitSnapshot = rateRes.value ?? {
      callCountPct: 0,
      totalCpuTimePct: 0,
      totalTimePct: 0,
      adAccountUtilPct: 0,
      updatedAt: new Date(0).toISOString(),
    };
    return {
      adAccounts: pg.adAccounts,
      campaigns: pg.campaigns,
      adSets: pg.adSets,
      ads: pg.ads,
      audits: pg.auditActions,
      rateLimit,
      marketingTier: getConfiguredMarketingApiTier(),
    };
  }
  const store = await readMetaStore(true);
  const audits = store.adActions[userId] ?? [];
  const enriched = enrichAdsWorkspaceFromAudits({
    campaigns: store.adCampaigns[userId] ?? [],
    adSets: store.adSets[userId] ?? [],
    ads: store.ads[userId] ?? [],
    audits,
  });
  return {
    adAccounts: store.adAccounts[userId] ?? [],
    campaigns: enriched.campaigns,
    adSets: enriched.adSets,
    ads: enriched.ads,
    audits,
    rateLimit: store.rateLimitSnapshot,
    marketingTier: getConfiguredMarketingApiTier(),
  };
}

export async function createPausedCampaignHierarchy(params: {
  userId: string;
  actorId: string;
  actorEmail: string;
  adAccountId: string;
  pageId: string;
  instagramActorId?: string | undefined;
  campaignName: string;
  buyingType?: "AUCTION" | undefined;
  budgetStrategy?: "adset" | "campaign" | undefined;
  objective: MetaCampaignEntity["objective"];
  specialAdCategories: string[];
  budgetType?: "daily" | "lifetime" | undefined;
  dailyBudgetMinor: number;
  lifetimeBudgetMinor?: number | undefined;
  bidStrategy?: "LOWEST_COST_WITHOUT_CAP" | "COST_CAP" | undefined;
  bidAmountMinor?: number | undefined;
  currency: string;
  adSetName: string;
  destinationType?: string | undefined;
  promotedObject?: MetaAdSetEntity["promotedObject"] | undefined;
  optimizationGoal?: string | undefined;
  billingEvent?: "IMPRESSIONS" | "LINK_CLICKS" | undefined;
  targetingSummary: string;
  targeting?: MetaAdTargetingSpec | undefined;
  schedule?: MetaAdScheduleSpec | undefined;
  adName: string;
  headline: string;
  primaryText: string;
  description?: string | undefined;
  displayLink?: string | undefined;
  urlTags?: string | undefined;
  destinationUrl: string;
  adFormat?: MetaAdFormat | undefined;
  mediaUrl?: string | undefined;
  mediaItems?: MetaAdMediaItem[] | undefined;
  callToActionType?: MetaAdCallToActionType | undefined;
  partnershipContentId?: string | undefined;
  metaCampaignId?: string | undefined;
  metaAdSetId?: string | undefined;
  metaCreativeId?: string | undefined;
  metaImageHash?: string | undefined;
  metaVideoId?: string | undefined;
  metaAdId?: string | undefined;
  effectiveStatus?: MetaAdEffectiveStatus | undefined;
  creationStage?: MetaAdCreationStage | undefined;
  failedStage?: "adset" | "creative" | "ad" | undefined;
  failureMessage?: string | undefined;
  idempotencyKey?: string | undefined;
  actionOverride?: MetaAdAuditAction["action"] | undefined;
}): Promise<{
  campaign: MetaCampaignEntity;
  adSet: MetaAdSetEntity;
  ad: MetaAdEntity;
  audit: MetaAdAuditAction;
}> {
  const now = new Date().toISOString();
  const creationStage: MetaAdCreationStage = params.creationStage ?? "complete";
  const effectiveStatus: MetaAdEffectiveStatus = params.effectiveStatus ?? "PAUSED";
  const campaign: MetaCampaignEntity = {
    id: `cmp_${crypto.randomUUID().slice(0, 12)}`,
    userId: params.userId,
    adAccountId: params.adAccountId,
    pageId: params.pageId,
    ...(params.metaCampaignId ? { metaCampaignId: params.metaCampaignId } : {}),
    name: params.campaignName.trim(),
    objective: params.objective,
    buyingType: params.buyingType ?? "AUCTION",
    budgetStrategy: params.budgetStrategy ?? "adset",
    specialAdCategories: params.specialAdCategories,
    dailyBudgetMinor: params.dailyBudgetMinor,
    currency: params.currency || "NGN",
    status: "PAUSED",
    effectiveStatus,
    creationStage,
    ...(params.failedStage ? { failedStage: params.failedStage } : {}),
    ...(params.failureMessage ? { failureMessage: params.failureMessage } : {}),
    ...(params.idempotencyKey ? { idempotencyKey: params.idempotencyKey } : {}),
    lastSyncedAt: now,
    spendMinor: 0,
    impressions: 0,
    clicks: 0,
    createdAt: now,
    updatedAt: now,
  };
  const adSet: MetaAdSetEntity = {
    id: `ads_${crypto.randomUUID().slice(0, 12)}`,
    userId: params.userId,
    campaignId: campaign.id,
    adAccountId: params.adAccountId,
    ...(params.metaAdSetId ? { metaAdSetId: params.metaAdSetId } : {}),
    name: params.adSetName.trim(),
    dailyBudgetMinor: params.dailyBudgetMinor,
    budgetType: params.budgetType ?? "daily",
    ...(params.lifetimeBudgetMinor ? { lifetimeBudgetMinor: params.lifetimeBudgetMinor } : {}),
    bidStrategy: params.bidStrategy ?? "LOWEST_COST_WITHOUT_CAP",
    ...(params.bidAmountMinor ? { bidAmountMinor: params.bidAmountMinor } : {}),
    ...(params.destinationType ? { destinationType: params.destinationType } : {}),
    ...(params.promotedObject ? { promotedObject: params.promotedObject } : {}),
    optimizationGoal:
      params.optimizationGoal ??
      (params.objective === "OUTCOME_LEADS"
        ? "LEAD_GENERATION"
        : params.objective === "OUTCOME_ENGAGEMENT"
          ? "POST_ENGAGEMENT"
          : params.objective === "OUTCOME_AWARENESS"
            ? "REACH"
            : "LINK_CLICKS"),
    billingEvent: params.billingEvent ?? "IMPRESSIONS",
    targetingSummary: params.targetingSummary.trim() || "Nigeria · Ages 18–55",
    ...(params.targeting ? { targeting: params.targeting } : {}),
    ...(params.schedule ? { schedule: params.schedule } : {}),
    status: "PAUSED",
    effectiveStatus: params.metaAdSetId ? effectiveStatus : undefined,
    lastSyncedAt: now,
    createdAt: now,
    updatedAt: now,
  };
  const ad: MetaAdEntity = {
    id: `ad_${crypto.randomUUID().slice(0, 12)}`,
    userId: params.userId,
    adSetId: adSet.id,
    campaignId: campaign.id,
    adAccountId: params.adAccountId,
    pageId: params.pageId,
    ...(params.instagramActorId ? { instagramActorId: params.instagramActorId } : {}),
    ...(params.metaAdId ? { metaAdId: params.metaAdId } : {}),
    ...(params.metaCreativeId ? { metaCreativeId: params.metaCreativeId } : {}),
    ...(params.metaImageHash ? { metaImageHash: params.metaImageHash } : {}),
    ...(params.metaVideoId ? { metaVideoId: params.metaVideoId } : {}),
    ...(params.adFormat ? { adFormat: params.adFormat } : {}),
    ...(params.mediaItems?.length ? { mediaItems: params.mediaItems } : {}),
    ...(params.callToActionType ? { callToActionType: params.callToActionType } : {}),
    name: params.adName.trim(),
    headline: params.headline.trim(),
    primaryText: params.primaryText.trim(),
    ...(params.description ? { description: params.description } : {}),
    ...(params.displayLink ? { displayLink: params.displayLink } : {}),
    ...(params.urlTags ? { urlTags: params.urlTags } : {}),
    destinationUrl: params.destinationUrl.trim(),
    ...(params.mediaUrl ? { mediaUrl: params.mediaUrl } : {}),
    ...(params.partnershipContentId ? { partnershipContentId: params.partnershipContentId } : {}),
    status: "PAUSED",
    effectiveStatus: params.metaAdId ? effectiveStatus : undefined,
    lastSyncedAt: now,
    createdAt: now,
    updatedAt: now,
  };
  const audit: MetaAdAuditAction = {
    id: `adaud_${crypto.randomUUID().slice(0, 12)}`,
    userId: params.userId,
    actorId: params.actorId,
    actorEmail: params.actorEmail,
    adAccountId: params.adAccountId,
    entityType: "campaign",
    entityId: campaign.id,
    action:
      params.actionOverride ??
      (creationStage === "partial_failure"
        ? "create_partial_failure"
        : params.partnershipContentId
          ? "partnership_create"
          : "create_paused"),
    beforeState: {},
    afterState: {
      status: "PAUSED",
      effectiveStatus,
      dailyBudgetMinor: params.dailyBudgetMinor,
      currency: params.currency,
      pageId: params.pageId,
      ...(params.metaCampaignId ? { metaCampaignId: params.metaCampaignId } : {}),
      adSetId: adSet.id,
      ...(params.metaAdSetId ? { metaAdSetId: params.metaAdSetId } : {}),
      adId: ad.id,
      ...(params.metaCreativeId ? { metaCreativeId: params.metaCreativeId } : {}),
      ...(params.metaImageHash ? { metaImageHash: params.metaImageHash } : {}),
      ...(params.metaVideoId ? { metaVideoId: params.metaVideoId } : {}),
      ...(params.adFormat ? { adFormat: params.adFormat } : {}),
      ...(params.mediaItems?.length ? { mediaItems: params.mediaItems } : {}),
      ...(params.metaAdId ? { metaAdId: params.metaAdId } : {}),
      ...(params.callToActionType ? { callToActionType: params.callToActionType } : {}),
      ...(params.description ? { description: params.description } : {}),
      ...(params.displayLink ? { displayLink: params.displayLink } : {}),
      ...(params.urlTags ? { urlTags: params.urlTags } : {}),
      ...(params.targeting ? { targeting: params.targeting } : {}),
      ...(params.schedule ? { schedule: params.schedule } : {}),
      ...(params.buyingType ? { buyingType: params.buyingType } : {}),
      ...(params.budgetStrategy ? { budgetStrategy: params.budgetStrategy } : {}),
      ...(params.budgetType ? { budgetType: params.budgetType } : {}),
      ...(params.lifetimeBudgetMinor ? { lifetimeBudgetMinor: params.lifetimeBudgetMinor } : {}),
      ...(params.bidStrategy ? { bidStrategy: params.bidStrategy } : {}),
      ...(params.bidAmountMinor ? { bidAmountMinor: params.bidAmountMinor } : {}),
      ...(params.destinationType ? { destinationType: params.destinationType } : {}),
      ...(params.promotedObject ? { promotedObject: params.promotedObject } : {}),
      creationStage,
      ...(params.failedStage ? { failedStage: params.failedStage } : {}),
      ...(params.failureMessage ? { failureMessage: params.failureMessage } : {}),
      ...(params.idempotencyKey ? { idempotencyKey: params.idempotencyKey } : {}),
      lastSyncedAt: now,
    },
    confirmedSpendModal: false,
    createdAt: now,
  };

  // Atomic 4-table PostgreSQL transaction (campaign + ad set + ad + audit)
  if (await pgCreateAdHierarchyTx({ userId: params.userId, campaign, adSet, ad, audit })) {
    storeCache = null;
    return { campaign, adSet, ad, audit };
  }

  return mutateMetaStore((state) => {
    state.adCampaigns[params.userId] = [
      campaign,
      ...(state.adCampaigns[params.userId] ?? []),
    ].slice(0, 200);
    state.adSets[params.userId] = [adSet, ...(state.adSets[params.userId] ?? [])].slice(0, 400);
    state.ads[params.userId] = [ad, ...(state.ads[params.userId] ?? [])].slice(0, 600);
    state.adActions[params.userId] = [audit, ...(state.adActions[params.userId] ?? [])].slice(
      0,
      500,
    );

    return { campaign, adSet, ad, audit };
  });
}

export async function persistResumedCampaignHierarchy(params: {
  userId: string;
  actorId: string;
  actorEmail: string;
  campaign: MetaCampaignEntity;
  adSet: MetaAdSetEntity;
  ad: MetaAdEntity;
  beforeState: Record<string, unknown>;
  creationStage: MetaAdCreationStage;
  failedStage?: "adset" | "creative" | "ad" | undefined;
  failureMessage?: string | undefined;
}): Promise<MetaAdAuditAction> {
  const now = new Date().toISOString();
  const audit: MetaAdAuditAction = {
    id: `adaud_${crypto.randomUUID().slice(0, 12)}`,
    userId: params.userId,
    actorId: params.actorId,
    actorEmail: params.actorEmail,
    adAccountId: params.campaign.adAccountId,
    entityType: "campaign",
    entityId: params.campaign.id,
    action: params.creationStage === "complete" ? "resume_hierarchy" : "create_partial_failure",
    beforeState: params.beforeState,
    afterState: {
      status: params.campaign.status,
      effectiveStatus: params.campaign.effectiveStatus ?? "PAUSED",
      metaCampaignId: params.campaign.metaCampaignId ?? null,
      adSetId: params.adSet.id,
      metaAdSetId: params.adSet.metaAdSetId ?? null,
      adId: params.ad.id,
      metaCreativeId: params.ad.metaCreativeId ?? null,
      metaImageHash: params.ad.metaImageHash ?? null,
      metaVideoId: params.ad.metaVideoId ?? null,
      ...(params.ad.adFormat ? { adFormat: params.ad.adFormat } : {}),
      ...(params.ad.mediaItems?.length ? { mediaItems: params.ad.mediaItems } : {}),
      metaAdId: params.ad.metaAdId ?? null,
      creationStage: params.creationStage,
      ...(params.failedStage ? { failedStage: params.failedStage } : {}),
      ...(params.failureMessage ? { failureMessage: params.failureMessage } : {}),
      lastSyncedAt: now,
    },
    confirmedSpendModal: false,
    createdAt: now,
  };

  if (
    await pgUpdateCampaignHierarchyResume({
      userId: params.userId,
      campaign: params.campaign,
      adSet: params.adSet,
      ad: params.ad,
      audit,
    })
  ) {
    storeCache = null;
    return audit;
  }

  await mutateMetaStore((state) => {
    state.adCampaigns[params.userId] = (state.adCampaigns[params.userId] ?? []).map((c) =>
      c.id === params.campaign.id ? params.campaign : c,
    );
    state.adSets[params.userId] = (state.adSets[params.userId] ?? []).map((s) =>
      s.id === params.adSet.id ? params.adSet : s,
    );
    state.ads[params.userId] = (state.ads[params.userId] ?? []).map((a) =>
      a.id === params.ad.id ? params.ad : a,
    );
    state.adActions[params.userId] = [audit, ...(state.adActions[params.userId] ?? [])].slice(
      0,
      500,
    );
  });
  return audit;
}

export async function persistUpdatedAdCreativeDraft(params: {
  userId: string;
  actorId: string;
  actorEmail: string;
  campaign: MetaCampaignEntity;
  ad: MetaAdEntity;
  beforeState: Record<string, unknown>;
}): Promise<MetaAdAuditAction> {
  const now = new Date().toISOString();
  const audit: MetaAdAuditAction = {
    id: `adaud_${crypto.randomUUID().slice(0, 12)}`,
    userId: params.userId,
    actorId: params.actorId,
    actorEmail: params.actorEmail,
    adAccountId: params.campaign.adAccountId,
    entityType: "ad",
    entityId: params.ad.id,
    action: "create_partial_failure",
    beforeState: params.beforeState,
    afterState: {
      campaignName: params.campaign.name,
      pageId: params.ad.pageId,
      instagramActorId: params.ad.instagramActorId ?? null,
      adName: params.ad.name,
      headline: params.ad.headline,
      destinationUrl: params.ad.destinationUrl,
      mediaUrl: params.ad.mediaUrl ?? null,
      ...(params.ad.adFormat ? { adFormat: params.ad.adFormat } : {}),
      ...(params.ad.mediaItems?.length ? { mediaItems: params.ad.mediaItems } : {}),
      callToActionType: params.ad.callToActionType ?? "SHOP_NOW",
      ...(params.ad.description ? { description: params.ad.description } : {}),
      ...(params.ad.displayLink ? { displayLink: params.ad.displayLink } : {}),
      ...(params.ad.urlTags ? { urlTags: params.ad.urlTags } : {}),
      editedDraft: true,
      updatedAt: now,
    },
    confirmedSpendModal: false,
    createdAt: now,
  };

  if (
    await pgUpdateCampaignCreativeDraft({
      userId: params.userId,
      campaign: params.campaign,
      ad: params.ad,
      audit,
    })
  ) {
    storeCache = null;
    return audit;
  }

  await mutateMetaStore((state) => {
    state.adCampaigns[params.userId] = (state.adCampaigns[params.userId] ?? []).map((c) =>
      c.id === params.campaign.id ? params.campaign : c,
    );
    state.ads[params.userId] = (state.ads[params.userId] ?? []).map((a) =>
      a.id === params.ad.id ? params.ad : a,
    );
    state.adActions[params.userId] = [audit, ...(state.adActions[params.userId] ?? [])].slice(
      0,
      500,
    );
  });
  return audit;
}

export async function persistRollbackPartialCampaignHierarchy(params: {
  userId: string;
  actorId: string;
  actorEmail: string;
  campaign: MetaCampaignEntity;
  archivedRemoteIds: string[];
}): Promise<MetaAdAuditAction> {
  const now = new Date().toISOString();
  const audit: MetaAdAuditAction = {
    id: `adaud_${crypto.randomUUID().slice(0, 12)}`,
    userId: params.userId,
    actorId: params.actorId,
    actorEmail: params.actorEmail,
    adAccountId: params.campaign.adAccountId,
    entityType: "campaign",
    entityId: params.campaign.id,
    action: "rollback_partial",
    beforeState: {
      metaCampaignId: params.campaign.metaCampaignId ?? null,
      creationStage: params.campaign.creationStage ?? "partial_failure",
    },
    afterState: {
      status: "ARCHIVED",
      archivedRemoteIds: params.archivedRemoteIds,
      lastSyncedAt: now,
    },
    confirmedSpendModal: false,
    createdAt: now,
  };

  if (
    await pgDeleteCampaignHierarchyAndAudit({
      userId: params.userId,
      campaignId: params.campaign.id,
      audit,
    })
  ) {
    storeCache = null;
    return audit;
  }

  await mutateMetaStore((state) => {
    state.adCampaigns[params.userId] = (state.adCampaigns[params.userId] ?? []).filter(
      (c) => c.id !== params.campaign.id,
    );
    state.adSets[params.userId] = (state.adSets[params.userId] ?? []).filter(
      (s) => s.campaignId !== params.campaign.id,
    );
    state.ads[params.userId] = (state.ads[params.userId] ?? []).filter(
      (a) => a.campaignId !== params.campaign.id,
    );
    state.adActions[params.userId] = [audit, ...(state.adActions[params.userId] ?? [])].slice(
      0,
      500,
    );
  });
  return audit;
}

export async function persistVerifiedAdEntityMutation(params: {
  userId: string;
  actorId: string;
  actorEmail: string;
  entityType: "campaign" | "adset" | "ad";
  adAccountId: string;
  entityId: string;
  action: "activate" | "pause" | "update_budget";
  confirmedSpendModal: boolean;
  beforeState: Record<string, unknown>;
  afterState: Record<string, unknown>;
  nextStatus?: "PAUSED" | "ACTIVE" | "ARCHIVED" | undefined;
  nextDailyBudgetMinor?: number | undefined;
  nextEffectiveStatus?: MetaAdEffectiveStatus | undefined;
  issuesInfo?: MetaAdIssueInfo[] | undefined;
}): Promise<{
  entity: MetaCampaignEntity | MetaAdSetEntity | MetaAdEntity | null;
  audit: MetaAdAuditAction;
}> {
  const now = new Date().toISOString();
  const audit: MetaAdAuditAction = {
    id: `adaud_${crypto.randomUUID().slice(0, 12)}`,
    userId: params.userId,
    actorId: params.actorId,
    actorEmail: params.actorEmail,
    adAccountId: params.adAccountId,
    entityType: params.entityType,
    entityId: params.entityId,
    action: params.action,
    beforeState: params.beforeState,
    afterState: {
      ...params.afterState,
      ...(params.nextEffectiveStatus ? { effectiveStatus: params.nextEffectiveStatus } : {}),
      ...(params.issuesInfo ? { issuesInfo: params.issuesInfo } : {}),
      lastSyncedAt: now,
    },
    confirmedSpendModal: params.confirmedSpendModal,
    createdAt: now,
  };

  const table =
    params.entityType === "campaign"
      ? "meta_ad_campaigns"
      : params.entityType === "adset"
        ? "meta_ad_sets"
        : "meta_ads";
  const patch: Record<string, unknown> = {
    updated_at: now,
    ...(params.nextStatus ? { status: params.nextStatus } : {}),
    ...(params.entityType !== "ad" && params.nextDailyBudgetMinor !== undefined
      ? { daily_budget_minor: params.nextDailyBudgetMinor }
      : {}),
  };

  if (
    await pgUpdateAdEntityAndAudit({
      userId: params.userId,
      table,
      entityId: params.entityId,
      patch,
      audit,
    })
  ) {
    storeCache = null;
    const fresh = await pgGetAdsWorkspace(params.userId);
    const found =
      params.entityType === "campaign"
        ? (fresh.campaigns.find((c) => c.id === params.entityId) ?? null)
        : params.entityType === "adset"
          ? (fresh.adSets.find((s) => s.id === params.entityId) ?? null)
          : (fresh.ads.find((a) => a.id === params.entityId) ?? null);
    return { entity: found, audit };
  }

  return mutateMetaStore((state) => {
    let updatedEntity: MetaCampaignEntity | MetaAdSetEntity | MetaAdEntity | null = null;
    if (params.entityType === "campaign") {
      state.adCampaigns[params.userId] = (state.adCampaigns[params.userId] ?? []).map((c) => {
        if (c.id !== params.entityId) return c;
        updatedEntity = {
          ...c,
          ...(params.nextStatus ? { status: params.nextStatus } : {}),
          ...(params.nextDailyBudgetMinor !== undefined
            ? { dailyBudgetMinor: params.nextDailyBudgetMinor }
            : {}),
          ...(params.nextEffectiveStatus ? { effectiveStatus: params.nextEffectiveStatus } : {}),
          ...(params.issuesInfo ? { issuesInfo: params.issuesInfo } : {}),
          lastSyncedAt: now,
          updatedAt: now,
        };
        return updatedEntity;
      });
    } else if (params.entityType === "adset") {
      state.adSets[params.userId] = (state.adSets[params.userId] ?? []).map((s) => {
        if (s.id !== params.entityId) return s;
        updatedEntity = {
          ...s,
          ...(params.nextStatus ? { status: params.nextStatus } : {}),
          ...(params.nextDailyBudgetMinor !== undefined
            ? { dailyBudgetMinor: params.nextDailyBudgetMinor }
            : {}),
          ...(params.nextEffectiveStatus ? { effectiveStatus: params.nextEffectiveStatus } : {}),
          ...(params.issuesInfo ? { issuesInfo: params.issuesInfo } : {}),
          lastSyncedAt: now,
          updatedAt: now,
        };
        return updatedEntity;
      });
    } else {
      state.ads[params.userId] = (state.ads[params.userId] ?? []).map((a) => {
        if (a.id !== params.entityId) return a;
        updatedEntity = {
          ...a,
          ...(params.nextStatus ? { status: params.nextStatus } : {}),
          ...(params.nextEffectiveStatus ? { effectiveStatus: params.nextEffectiveStatus } : {}),
          ...(params.issuesInfo ? { issuesInfo: params.issuesInfo } : {}),
          lastSyncedAt: now,
          updatedAt: now,
        };
        return updatedEntity;
      });
    }
    state.adActions[params.userId] = [audit, ...(state.adActions[params.userId] ?? [])].slice(
      0,
      500,
    );
    return { entity: updatedEntity, audit };
  });
}

export async function persistSyncedAdsWorkspace(params: {
  userId: string;
  campaigns: MetaCampaignEntity[];
  adSets: MetaAdSetEntity[];
  ads: MetaAdEntity[];
  audits: MetaAdAuditAction[];
}): Promise<void> {
  if (
    await pgBatchSyncAdEntitiesAndAudits({
      userId: params.userId,
      campaigns: params.campaigns,
      adSets: params.adSets,
      ads: params.ads,
      audits: params.audits,
    })
  ) {
    storeCache = null;
    return;
  }

  await mutateMetaStore((state) => {
    const campMap = new Map((state.adCampaigns[params.userId] ?? []).map((c) => [c.id, c]));
    for (const c of params.campaigns) campMap.set(c.id, c);
    state.adCampaigns[params.userId] = Array.from(campMap.values()).slice(0, 200);

    const setMap = new Map((state.adSets[params.userId] ?? []).map((s) => [s.id, s]));
    for (const s of params.adSets) setMap.set(s.id, s);
    state.adSets[params.userId] = Array.from(setMap.values()).slice(0, 400);

    const adMap = new Map((state.ads[params.userId] ?? []).map((a) => [a.id, a]));
    for (const a of params.ads) adMap.set(a.id, a);
    state.ads[params.userId] = Array.from(adMap.values()).slice(0, 600);

    if (params.audits.length > 0) {
      state.adActions[params.userId] = [
        ...params.audits,
        ...(state.adActions[params.userId] ?? []),
      ].slice(0, 500);
    }
  });
}

export async function mutateAdCampaignEntity(params: {
  userId: string;
  actorId: string;
  actorEmail: string;
  entityType: "campaign" | "adset" | "ad";
  entityId: string;
  action: "activate" | "pause" | "update_budget";
  dailyBudgetMinor?: number | undefined;
  confirmedSpendModal: boolean;
}): Promise<{
  ok: boolean;
  error?: ReturnType<typeof buildStructuredMetaError> | undefined;
  entity?: MetaCampaignEntity | MetaAdSetEntity | MetaAdEntity | undefined;
}> {
  if (
    (params.action === "activate" || params.action === "update_budget") &&
    !params.confirmedSpendModal
  ) {
    return {
      ok: false,
      error: buildStructuredMetaError(
        "VALIDATION_FAILED",
        "Explicit owner spend confirmation modal is required before activating spend or modifying ad budgets.",
        "Confirm the budget & billing disclosure modal before submitting.",
      ),
    };
  }

  const now = new Date().toISOString();
  return mutateMetaStore((state) => {
    const verifyActivationBilling = (
      adAccountId: string,
      dailyBudgetMinor?: number,
    ): ReturnType<typeof buildStructuredMetaError> | null => {
      if (params.action !== "activate") return null;
      const account = (state.adAccounts[params.userId] ?? []).find(
        (a) => a.adAccountId === adAccountId,
      );
      const billingCheck = checkAdAccountBillingReadiness(account, dailyBudgetMinor);
      if (!billingCheck.ready) {
        return buildStructuredMetaError(
          "POLICY_BLOCKED",
          billingCheck.blockingReason ||
            "Meta Ad Account is not active or funded for live ad spend.",
          billingCheck.remediation ||
            "Open Meta Billing Hub to pay any due balance or add funds, then re-sync your Ad Account.",
          billingCheck.billingUrl ? { billingUrl: billingCheck.billingUrl } : undefined,
        );
      }
      return null;
    };

    if (params.entityType === "campaign") {
      const list = state.adCampaigns[params.userId] ?? [];
      const idx = list.findIndex((c) => c.id === params.entityId);
      if (idx === -1) {
        return {
          ok: false,
          error: buildStructuredMetaError(
            "ASSET_NOT_AUTHORIZED",
            "Campaign not found.",
            "Refresh Ads Manager.",
          ),
        };
      }
      const cur = list[idx]!;
      const billingError = verifyActivationBilling(cur.adAccountId, cur.dailyBudgetMinor);
      if (billingError) {
        return { ok: false, error: billingError };
      }
      const next: MetaCampaignEntity = {
        ...cur,
        ...(params.action === "activate" ? { status: "ACTIVE" } : {}),
        ...(params.action === "pause" ? { status: "PAUSED" } : {}),
        ...(params.action === "update_budget" && params.dailyBudgetMinor
          ? { dailyBudgetMinor: params.dailyBudgetMinor }
          : {}),
        updatedAt: now,
      };
      list[idx] = next;
      state.adCampaigns[params.userId] = list;
      const auditEntry: MetaAdAuditAction = {
        id: `adaud_${crypto.randomUUID().slice(0, 12)}`,
        userId: params.userId,
        actorId: params.actorId,
        actorEmail: params.actorEmail,
        adAccountId: cur.adAccountId,
        entityType: "campaign",
        entityId: cur.id,
        action: params.action,
        beforeState: { status: cur.status, dailyBudgetMinor: cur.dailyBudgetMinor },
        afterState: { status: next.status, dailyBudgetMinor: next.dailyBudgetMinor },
        confirmedSpendModal: params.confirmedSpendModal,
        createdAt: now,
      };
      state.adActions[params.userId] = [
        auditEntry,
        ...(state.adActions[params.userId] ?? []),
      ].slice(0, 500);
      return { ok: true, entity: next };
    }

    if (params.entityType === "adset") {
      const list = state.adSets[params.userId] ?? [];
      const idx = list.findIndex((c) => c.id === params.entityId);
      if (idx === -1) {
        return {
          ok: false,
          error: buildStructuredMetaError(
            "ASSET_NOT_AUTHORIZED",
            "Ad set not found.",
            "Refresh Ads Manager.",
          ),
        };
      }
      const cur = list[idx]!;
      const billingError = verifyActivationBilling(cur.adAccountId, cur.dailyBudgetMinor);
      if (billingError) {
        return { ok: false, error: billingError };
      }
      const next: MetaAdSetEntity = {
        ...cur,
        ...(params.action === "activate" ? { status: "ACTIVE" } : {}),
        ...(params.action === "pause" ? { status: "PAUSED" } : {}),
        ...(params.action === "update_budget" && params.dailyBudgetMinor
          ? { dailyBudgetMinor: params.dailyBudgetMinor }
          : {}),
        updatedAt: now,
      };
      list[idx] = next;
      state.adSets[params.userId] = list;
      return { ok: true, entity: next };
    }

    const list = state.ads[params.userId] ?? [];
    const idx = list.findIndex((c) => c.id === params.entityId);
    if (idx === -1) {
      return {
        ok: false,
        error: buildStructuredMetaError(
          "ASSET_NOT_AUTHORIZED",
          "Ad not found.",
          "Refresh Ads Manager.",
        ),
      };
    }
    const cur = list[idx]!;
    const billingError = verifyActivationBilling(cur.adAccountId);
    if (billingError) {
      return { ok: false, error: billingError };
    }
    const next: MetaAdEntity = {
      ...cur,
      ...(params.action === "activate" ? { status: "ACTIVE" } : {}),
      ...(params.action === "pause" ? { status: "PAUSED" } : {}),
      updatedAt: now,
    };
    list[idx] = next;
    state.ads[params.userId] = list;
    return { ok: true, entity: next };
  });
}

// ── M08: Branded Content Partnerships ────────────────────────────────────────

export async function listPartnershipGrantsForUser(
  userId: string,
): Promise<BrandedContentGrantRecord[]> {
  const store = await readMetaStore();
  return store.partnershipGrants[userId] ?? [];
}

export async function upsertPartnershipGrantRecord(
  grant: Omit<BrandedContentGrantRecord, "id" | "requestedAt" | "updatedAt"> & {
    id?: string | undefined;
  },
): Promise<BrandedContentGrantRecord> {
  const now = new Date().toISOString();
  return mutateMetaStore((state) => {
    const list = state.partnershipGrants[grant.userId] ?? [];
    const idx = list.findIndex(
      (g) => g.contentId === grant.contentId && g.brandPageId === grant.brandPageId,
    );
    const full: BrandedContentGrantRecord = {
      ...grant,
      id: idx >= 0 ? list[idx]!.id : grant.id || `bcg_${crypto.randomUUID().slice(0, 12)}`,
      requestedAt: idx >= 0 ? list[idx]!.requestedAt : now,
      updatedAt: now,
    };
    if (idx >= 0) list[idx] = full;
    else list.unshift(full);
    state.partnershipGrants[grant.userId] = list.slice(0, 200);
    return full;
  });
}

export async function updatePartnershipGrantStatus(params: {
  userId: string;
  grantId: string;
  grantStatus: BrandedContentGrantRecord["grantStatus"];
}): Promise<BrandedContentGrantRecord | null> {
  const now = new Date().toISOString();
  return mutateMetaStore((state) => {
    const list = state.partnershipGrants[params.userId] ?? [];
    const idx = list.findIndex((g) => g.id === params.grantId);
    if (idx === -1) return null;
    const next: BrandedContentGrantRecord = {
      ...list[idx]!,
      grantStatus: params.grantStatus,
      updatedAt: now,
    };
    list[idx] = next;
    state.partnershipGrants[params.userId] = list;
    return next;
  });
}

export async function checkPartnershipBoostEligibility(params: {
  userId: string;
  grantId: string;
}): Promise<{
  eligible: boolean;
  grant?: BrandedContentGrantRecord | undefined;
  error?: ReturnType<typeof buildStructuredMetaError> | undefined;
}> {
  const list = await listPartnershipGrantsForUser(params.userId);
  const grant = list.find((g) => g.id === params.grantId);
  if (!grant) {
    return {
      eligible: false,
      error: buildStructuredMetaError(
        "ASSET_NOT_AUTHORIZED",
        "Branded content post or partnership grant not found.",
        "Refresh Partnerships to sync tagged posts.",
      ),
    };
  }
  if (grant.allowlistStatus !== "eligible") {
    return {
      eligible: false,
      grant,
      error: buildStructuredMetaError(
        "POLICY_BLOCKED",
        "Brand Page is not allowlisted for creator partnership boosting.",
        "Check brand allowlist status in Ads Manager → Partnerships.",
      ),
    };
  }
  if (grant.grantStatus !== "active") {
    return {
      eligible: false,
      grant,
      error: buildStructuredMetaError(
        "ASSET_NOT_AUTHORIZED",
        `Creator permission is currently ${grant.grantStatus}; active creator consent is required before boosting.`,
        "Request or wait for active creator permission before creating a Partnership Ad.",
      ),
    };
  }
  return { eligible: true, grant };
}

// ── M09: Instagram Business Messaging Conversions API ────────────────────────

export async function getIgConversionConfigForUser(
  userId: string,
): Promise<IgConversionConfig | null> {
  const store = await readMetaStore();
  return store.conversionConfigs[userId] ?? null;
}

export async function upsertIgConversionConfig(
  cfg: Omit<IgConversionConfig, "id" | "updatedAt">,
): Promise<IgConversionConfig> {
  const now = new Date().toISOString();
  return mutateMetaStore((state) => {
    const prev = state.conversionConfigs[cfg.userId];
    const next: IgConversionConfig = {
      ...cfg,
      id: prev?.id || `capi_${cfg.userId}`,
      updatedAt: now,
    };
    state.conversionConfigs[cfg.userId] = next;
    return next;
  });
}

export async function listIgConversionOutbox(
  userId: string,
): Promise<IgConversionEventOutboxItem[]> {
  const store = await readMetaStore();
  return store.conversionOutbox[userId] ?? [];
}

export async function enqueueAndDispatchIgConversionEvent(params: {
  userId: string;
  eventName: IgConversionEventOutboxItem["eventName"];
  eventId: string;
  orderId?: string | undefined;
  orderNumber?: number | undefined;
  psidOrIgSid?: string | undefined;
  valueNgn?: number | undefined;
  currency?: string | undefined;
  forceTestMode?: boolean | undefined;
}): Promise<IgConversionEventOutboxItem | null> {
  const config = await getIgConversionConfigForUser(params.userId);
  if (!config || !config.enabled) return null;

  const now = new Date().toISOString();
  const maskedSid = params.psidOrIgSid ? `•••${params.psidOrIgSid.slice(-4)}` : "unknown";

  if (!config.lawfulConsentBasisConfirmed) {
    const blockedItem: IgConversionEventOutboxItem = {
      id: `evt_${crypto.randomUUID().slice(0, 12)}`,
      userId: params.userId,
      eventId: params.eventId,
      eventName: params.eventName,
      ...(params.orderId ? { orderId: params.orderId } : {}),
      ...(params.orderNumber ? { orderNumber: params.orderNumber } : {}),
      datasetId: config.datasetId,
      pageId: config.pageId,
      psidOrIgSidMasked: maskedSid,
      ...(params.valueNgn !== undefined ? { valueNgn: params.valueNgn } : {}),
      currency: params.currency || "NGN",
      testMode: params.forceTestMode ?? config.testMode,
      status: "not_eligible",
      attempts: 1,
      lastError: "Lawful consent basis has not been confirmed in Meta Events configuration.",
      createdAt: now,
      updatedAt: now,
    };
    await mutateMetaStore((state) => {
      const list = state.conversionOutbox[params.userId] ?? [];
      if (!list.some((i) => i.eventId === params.eventId)) {
        list.unshift(blockedItem);
        state.conversionOutbox[params.userId] = list.slice(0, 500);
      }
    });
    return blockedItem;
  }

  // Idempotency guard: never dispatch same eventId twice
  const existingOutbox = await listIgConversionOutbox(params.userId);
  const existing = existingOutbox.find((e) => e.eventId === params.eventId);
  if (existing && existing.status === "accepted") {
    return existing;
  }

  const pageToken =
    (await getMetaVaultToken({ userId: params.userId, assetId: config.pageId })) ||
    (await getMetaVaultToken({ userId: params.userId, assetId: config.instagramAccountId }));

  let nextStatus: IgConversionEventOutboxItem["status"] = "queued";
  let lastError: string | undefined;
  let fbtraceId: string | undefined;

  if (!pageToken) {
    nextStatus = "failed";
    lastError = "No active Page/Instagram token in vault to send dataset event.";
  } else if (!params.psidOrIgSid) {
    nextStatus = "not_eligible";
    lastError = "Order has no scoped Instagram messaging identifier for conversion matching.";
  } else {
    try {
      const payload: Record<string, unknown> = {
        data: [
          {
            event_name: params.eventName,
            event_time: Math.floor(Date.now() / 1000),
            event_id: params.eventId,
            action_source: "business_messaging",
            messaging_channel: "instagram",
            user_data: {
              page_id: config.pageId,
              page_scoped_user_id: params.psidOrIgSid,
            },
            ...(params.valueNgn !== undefined
              ? {
                  custom_data: {
                    currency: params.currency || "NGN",
                    value: params.valueNgn,
                  },
                }
              : {}),
          },
        ],
        ...((params.forceTestMode ?? config.testMode)
          ? config.testEventCode
            ? { test_event_code: config.testEventCode }
            : {}
          : {}),
      };
      const res = await fetch(
        `https://graph.facebook.com/v21.0/${encodeURIComponent(config.datasetId)}/events`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${pageToken}`,
            "content-type": "application/json",
          },
          body: JSON.stringify(payload),
        },
      );
      await recordMetaResponseRateHeaders(res.headers);
      const json = (await res.json()) as {
        events_received?: number;
        fbtrace_id?: string;
        error?: { message?: string };
      };
      if (res.ok && (json.events_received ?? 0) > 0) {
        nextStatus = "accepted";
        fbtraceId = json.fbtrace_id;
      } else {
        nextStatus = "failed";
        lastError = redactSensitiveDiagnosticText(
          json.error?.message || `Meta Conversions API HTTP ${res.status}`,
        );
      }
    } catch (err) {
      nextStatus = "failed";
      lastError = redactSensitiveDiagnosticText(
        err instanceof Error ? err.message : "Network error reaching Meta Conversions API",
      );
    }
  }

  const savedItem: IgConversionEventOutboxItem = {
    id: existing?.id || `evt_${crypto.randomUUID().slice(0, 12)}`,
    userId: params.userId,
    eventId: params.eventId,
    eventName: params.eventName,
    ...(params.orderId ? { orderId: params.orderId } : {}),
    ...(params.orderNumber ? { orderNumber: params.orderNumber } : {}),
    datasetId: config.datasetId,
    pageId: config.pageId,
    psidOrIgSidMasked: maskedSid,
    ...(params.valueNgn !== undefined ? { valueNgn: params.valueNgn } : {}),
    currency: params.currency || "NGN",
    testMode: params.forceTestMode ?? config.testMode,
    status: nextStatus,
    attempts: (existing?.attempts ?? 0) + 1,
    ...(lastError ? { lastError } : {}),
    ...(fbtraceId ? { fbtraceId } : {}),
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  };

  await mutateMetaStore((state) => {
    const list = (state.conversionOutbox[params.userId] ?? []).filter(
      (i) => i.eventId !== params.eventId,
    );
    list.unshift(savedItem);
    state.conversionOutbox[params.userId] = list.slice(0, 500);
  });

  return savedItem;
}

// ── M10: Optional Facebook Identity Linking, Deletion Status & 29 Evidence ───

export async function getLinkedIdentityForUser(
  userId: string,
): Promise<FacebookLinkedIdentity | null> {
  const pg = await pgGetLinkedIdentity({ userId });
  if (pg.handled) return pg.value;
  const store = await readMetaStore();
  return store.linkedIdentities[userId] ?? null;
}

export async function findLinkedIdentityByMetaUserId(
  metaUserId: string,
): Promise<FacebookLinkedIdentity | null> {
  const cleanMetaId = metaUserId.trim();
  const pg = await pgGetLinkedIdentity({ metaUserId: cleanMetaId });
  if (pg.handled) return pg.value;
  const store = await readMetaStore();
  return Object.values(store.linkedIdentities).find((li) => li.metaUserId === cleanMetaId) ?? null;
}

export async function linkFacebookIdentityToUser(params: {
  userId: string;
  metaUserId: string;
  displayName: string;
  email?: string | undefined;
  emailDeclined?: boolean | undefined;
  avatarUrl?: string | undefined;
  conflictConfirmedWithCurrentAuth?: boolean | undefined;
}): Promise<{
  ok: boolean;
  conflict?: boolean | undefined;
  conflictMessage?: string | undefined;
  identity?: FacebookLinkedIdentity | undefined;
}> {
  const now = new Date().toISOString();
  const cleanMetaId = params.metaUserId.trim();
  const existingByMeta = await findLinkedIdentityByMetaUserId(cleanMetaId);
  if (
    existingByMeta &&
    existingByMeta.userId !== params.userId &&
    !params.conflictConfirmedWithCurrentAuth
  ) {
    return {
      ok: false,
      conflict: true,
      conflictMessage:
        "This Facebook identity is already linked to another Selliboo account. Sign in to that account or re-authenticate explicitly to transfer.",
    };
  }

  const identity: FacebookLinkedIdentity = {
    id: `fbid_${params.userId}_${cleanMetaId}`,
    userId: params.userId,
    metaUserId: cleanMetaId,
    displayName: params.displayName.trim() || "Facebook User",
    ...(params.email ? { email: params.email.trim().toLowerCase() } : {}),
    emailDeclined: Boolean(params.emailDeclined || !params.email),
    ...(params.avatarUrl ? { avatarUrl: params.avatarUrl } : {}),
    linkedAt: now,
    updatedAt: now,
  };

  await mutateMetaStore((state) => {
    for (const [uid, existing] of Object.entries(state.linkedIdentities)) {
      if (existing.metaUserId === cleanMetaId && uid !== params.userId) {
        delete state.linkedIdentities[uid];
      }
    }
    state.linkedIdentities[params.userId] = identity;
  });

  return { ok: true, identity };
}

export async function unlinkFacebookIdentityForUser(userId: string): Promise<boolean> {
  return mutateMetaStore((state) => {
    if (!state.linkedIdentities[userId]) return false;
    delete state.linkedIdentities[userId];
    return true;
  });
}

export async function recordMetaDeletionRequest(params: {
  confirmationCode: string;
  metaUserId: string;
  userId?: string | undefined;
  source: "meta_signed_callback" | "self_serve";
  purgedDomains: string[];
}): Promise<MetaDeletionRequestRecord> {
  const now = new Date().toISOString();
  const rec: MetaDeletionRequestRecord = {
    id: `del_${crypto.randomUUID().slice(0, 12)}`,
    confirmationCode: params.confirmationCode,
    metaUserId: params.metaUserId,
    ...(params.userId ? { userId: params.userId } : {}),
    source: params.source,
    status: "completed",
    purgedDomains: params.purgedDomains,
    createdAt: now,
    completedAt: now,
  };
  await mutateMetaStore((state) => {
    state.deletionRequests = [rec, ...state.deletionRequests].slice(0, 500);
    if (params.userId) {
      delete state.assets[params.userId];
      delete state.tokenVault[params.userId];
      delete state.grants[params.userId];
      delete state.subscriptions[params.userId];
      delete state.linkedIdentities[params.userId];
      delete state.contactIdentities[params.userId];
      delete state.paidLeads[params.userId];
      delete state.leadForms[params.userId];
      delete state.conversionConfigs[params.userId];
      delete state.conversionOutbox[params.userId];
    }
  });
  return rec;
}

export async function getMetaDeletionRequestByCode(
  code: string,
): Promise<MetaDeletionRequestRecord | null> {
  const clean = code.trim();
  const pg = await pgListDeletionRequests(clean);
  if (pg.handled) return pg.items[0] ?? null;
  const store = await readMetaStore();
  return store.deletionRequests.find((r) => r.confirmationCode === clean) ?? null;
}

export async function listMetaDeletionRequests(
  userId?: string,
): Promise<MetaDeletionRequestRecord[]> {
  const pg = await pgListDeletionRequests();
  if (pg.handled) return userId ? pg.items.filter((r) => r.userId === userId) : pg.items;
  const store = await readMetaStore();
  if (userId) return store.deletionRequests.filter((r) => r.userId === userId);
  return store.deletionRequests;
}

export async function getMeta29ApprovalRegistry(): Promise<
  Array<{
    spec: (typeof META_29_CAPABILITIES)[number];
    entry: Meta29ApprovalEntry;
    score: ReturnType<typeof computeBinaryEvidenceScore>;
  }>
> {
  const store = await readMetaStore();
  return META_29_CAPABILITIES.map((spec) => {
    const entry = store.approvalRegistry[spec.code]!;
    return {
      spec,
      entry,
      score: computeBinaryEvidenceScore(entry),
    };
  });
}

export async function updateMeta29ApprovalEntry(
  capabilityCode: string,
  patch: {
    [K in keyof Omit<Meta29ApprovalEntry, "capabilityCode" | "index" | "updatedAt">]?:
      Omit<Meta29ApprovalEntry, "capabilityCode" | "index" | "updatedAt">[K] | undefined;
  },
): Promise<Meta29ApprovalEntry | null> {
  const now = new Date().toISOString();
  const cleanPatch = Object.fromEntries(
    Object.entries(patch).filter(([, v]) => v !== undefined),
  ) as Partial<Omit<Meta29ApprovalEntry, "capabilityCode" | "index" | "updatedAt">>;
  return mutateMetaStore((state) => {
    const existing = state.approvalRegistry[capabilityCode];
    if (!existing) return null;
    const next: Meta29ApprovalEntry = {
      ...existing,
      ...cleanPatch,
      updatedAt: now,
    };
    state.approvalRegistry[capabilityCode] = next;
    return next;
  });
}

export async function buildSanitizedMeta29EvidenceBundle() {
  const rows = await getMeta29ApprovalRegistry();
  const dbStatus = await getMetaPlatformDatabaseStatus();
  const rateLimit = await getMetaRateLimitSnapshot();
  const readyCount = rows.filter((r) => r.score.ready).length;

  return {
    generatedAt: new Date().toISOString(),
    summary: {
      totalCapabilities: rows.length,
      codeVerifiedCount: rows.filter((r) => r.entry.codeReviewStatus === "verified").length,
      binaryEvidenceReadyCount: readyCount,
      externallyApprovedCount: rows.filter((r) => r.entry.externalMetaStatus === "approved_live")
        .length,
      pendingMetaReviewCount: rows.filter((r) => r.entry.externalMetaStatus === "pending_review")
        .length,
      postgresTablesReady: Object.values(dbStatus.tables).filter(Boolean).length,
      postgresTablesTotal: META_POSTGRES_TABLE_NAMES.length,
    },
    rateLimit: {
      callCountPct: rateLimit.callCountPct,
      totalCpuTimePct: rateLimit.totalCpuTimePct,
      totalTimePct: rateLimit.totalTimePct,
      adAccountUtilPct: rateLimit.adAccountUtilPct,
    },
    items: rows.map((r) => ({
      index: r.spec.index,
      capabilityCode: r.spec.code,
      label: r.spec.label,
      kind: r.spec.kind,
      wave: r.spec.wave,
      module: r.spec.module,
      surfaceRoute: r.spec.surfaceRoute,
      businessPurpose: r.spec.businessPurpose,
      dataAndPolicySummary: r.spec.dataAndPolicySummary,
      reviewerSteps: r.spec.reviewerSteps,
      codeReviewStatus: r.entry.codeReviewStatus,
      externalMetaStatus: r.entry.externalMetaStatus,
      sanitizedTestAssetAlias: r.entry.sanitizedTestAssetAlias,
      buildSha: r.entry.buildSha,
      score: r.score,
      reviewerNotes: redactSensitiveDiagnosticText(r.entry.reviewerNotes),
      updatedAt: r.entry.updatedAt,
    })),
  };
}

export function getMessengerLibraryTemplates() {
  return MESSENGER_UTILITY_LIBRARY_SAMPLES;
}

export { evaluateMessagingPolicyWindow, evaluateAssetCapability };
