import crypto from "node:crypto";
import { redactPiiAndTokensFromText, redactWebhookAuditPayload } from "../lib/webhook-security";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";
import {
  UNIFIED_PLAN_SPECS,
  UNIFIED_TOPUP_PACKS,
  type UnifiedPlanId,
  type UnifiedPlanSpec,
} from "../lib/plans";
import {
  assertStorageFallbackAllowed,
  batchUpsertRows,
  casSaveRow,
  casUpdateRow,
  isPgTableReady,
  isStrictPostgresRequired,
  isUuid,
  probePgTable as sharedProbePgTable,
  resetPgProbeCache,
  withOptimisticRetry,
} from "./postgres-db.server";
import { ENTERPRISE_POSTGRES_SCHEMA_SQL } from "./postgres-schema.server";

export { ENTERPRISE_POSTGRES_SCHEMA_SQL };

export interface PlatformTopupPackSpec {
  id: "pack_500" | "pack_2000" | "pack_5000";
  label: string;
  priceNgn: number;
  credits: number;
}

export interface PlatformSubscriptionPromo {
  id: string;
  code: string;
  discountPercent: number;
  maxUses: number | null;
  usedCount: number;
  active: boolean;
  expiresAt?: string | undefined;
  createdAt: string;
}

export interface PlatformPlansConfig {
  plans: UnifiedPlanSpec[];
  topupPacks: PlatformTopupPackSpec[];
  promos: PlatformSubscriptionPromo[];
  updatedAt: string;
  updatedBy?: string | undefined;
}

export interface PlatformGlobalSettings {
  maintenanceMode: boolean;
  maintenanceMessage: string;
  disableNewSignups: boolean;
  pauseAiAutoReplies: boolean;
  pauseSocialPublishing: boolean;
  pausePaystackCheckouts: boolean;
  whatsappWebhooksEnabled: boolean;
  metaWebhooksEnabled: boolean;
  tiktokWebhooksEnabled: boolean;
  defaultPlatformFeePercent: number;
  minPlatformFeeNgn: number;
  maxPlatformFeeNgn: number;
  customFeeOverrides: Record<string, number>;
  updatedAt: string;
  updatedBy?: string | undefined;
}

export interface CreditLedgerEntry {
  id: string;
  userId: string;
  delta: number;
  balanceAfter: number;
  kind: "admin_grant" | "admin_deduct" | "admin_reset" | "plan_upgrade" | "topup";
  reason: string;
  actorId: string;
  actorEmail?: string | undefined;
  createdAt: string;
}

export interface MerchantAppealRecord {
  id: string;
  userId: string;
  merchantName: string;
  merchantEmail: string;
  suspensionReason: string;
  appealMessage: string;
  status: "open" | "approved" | "rejected";
  resolutionNotes: string;
  resolvedBy?: string | undefined;
  resolvedByEmail?: string | undefined;
  resolvedAt?: string | undefined;
  createdAt: string;
  updatedAt: string;
}

export interface PlatformBroadcastRecord {
  id: string;
  title: string;
  body: string;
  severity: "info" | "warning" | "critical";
  targetPlan: "all" | UnifiedPlanId;
  targetStatus: "all" | "active" | "suspended";
  targetUserId?: string | undefined;
  dismissible: boolean;
  active: boolean;
  expiresAt?: string | undefined;
  createdBy: string;
  createdByEmail?: string | undefined;
  dismissedBy: string[];
  createdAt: string;
  updatedAt: string;
}

export interface WebhookEventRecord {
  id: string;
  provider: "paystack" | "whatsapp" | "meta" | "tiktok";
  eventType: string;
  tenantUserId?: string | undefined;
  tenantSlug?: string | undefined;
  status: "ok" | "failed" | "skipped";
  httpStatus: number;
  payloadSummary: string;
  rawPayload: string;
  errorMessage?: string | undefined;
  replayCount: number;
  lastReplayedAt?: string | undefined;
  signatureVerified?: boolean | undefined;
  receiptId?: string | undefined;
  createdAt: string;
}

export interface ImpersonationSessionRecord {
  id: string;
  tokenHash: string;
  adminId: string;
  adminEmail: string;
  targetUserId: string;
  targetEmail: string;
  targetBusinessName: string;
  reason: string;
  scope: "read_only" | "support_edit";
  purpose: string;
  ticketRef: string;
  expiresAt: string;
  revokedAt?: string | undefined;
  createdAt: string;
}

export interface StorefrontGovernanceRecord {
  slug: string;
  userId: string;
  frozen: boolean;
  freezeReason: string;
  trustApproved: boolean | null;
  customDomainStatus: "unconfigured" | "pending_dns" | "verified" | "rejected";
  customDomainNote: string;
  updatedAt: string;
  updatedBy?: string | undefined;
}

export interface EnterpriseAuditDiffEntry {
  id: string;
  admin_id: string;
  admin_email?: string | undefined;
  action: string;
  target_type: string;
  target_id: string;
  details: string;
  before_state?: Record<string, unknown> | null | undefined;
  after_state?: Record<string, unknown> | null | undefined;
  impersonated_user_id?: string | null | undefined;
  ip_address?: string | undefined;
  severity: "standard" | "high" | "critical";
  created_at: string;
}

interface EnterpriseStateFile {
  plansConfig: PlatformPlansConfig;
  globalSettings: PlatformGlobalSettings;
  creditLedger: CreditLedgerEntry[];
  appeals: MerchantAppealRecord[];
  broadcasts: PlatformBroadcastRecord[];
  webhooks: WebhookEventRecord[];
  impersonations: ImpersonationSessionRecord[];
  storefrontGovernance: Record<string, StorefrontGovernanceRecord>;
  auditDiffs: EnterpriseAuditDiffEntry[];
}

// ENTERPRISE_POSTGRES_SCHEMA_SQL is defined in ./postgres-schema.server.ts and re-exported above.

const DEFAULT_SUPABASE_URL = "https://vjmftozvmglitnkeikiz.supabase.co";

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
const ENTERPRISE_FILE = path.resolve(DATA_DIR, "enterprise-control.json");

function assertConfinedEnterprisePath(target: string): void {
  if (!target.startsWith(DATA_DIR + path.sep)) {
    throw new Error("Invalid enterprise path outside data directory");
  }
}

let runtimeSigningKey: string | null = null;
function getImpersonationSigningSecret(): string {
  const configured =
    process.env["SESSION_SECRET"]?.trim() || process.env["DOCUMENT_SIGNING_SECRET"]?.trim();
  if (configured) return configured;
  if (!runtimeSigningKey) {
    runtimeSigningKey = crypto.randomBytes(32).toString("hex");
  }
  return runtimeSigningKey;
}

function getResolvedSupabaseUrl(): string {
  return (
    process.env["SUPABASE_URL"]?.trim() ||
    process.env["VITE_SUPABASE_URL"]?.trim() ||
    DEFAULT_SUPABASE_URL
  );
}

function getResolvedSupabaseHost(): string {
  try {
    return new URL(getResolvedSupabaseUrl()).hostname;
  } catch {
    return getResolvedSupabaseUrl();
  }
}

function getRawSupabaseServiceClient() {
  const serviceKey = process.env["SUPABASE_SERVICE_ROLE_KEY"]?.trim();
  if (!serviceKey) return null;
  const url = getResolvedSupabaseUrl();
  return createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: (input, init) => fetch(input, { ...init, cache: "no-store" }) },
  });
}

function defaultPlansConfig(): PlatformPlansConfig {
  return {
    plans: UNIFIED_PLAN_SPECS.map((p) => ({ ...p, features: [...p.features] })),
    topupPacks: [
      { id: "pack_500", ...UNIFIED_TOPUP_PACKS.pack_500 },
      { id: "pack_2000", ...UNIFIED_TOPUP_PACKS.pack_2000 },
      { id: "pack_5000", ...UNIFIED_TOPUP_PACKS.pack_5000 },
    ],
    promos: [],
    updatedAt: new Date(0).toISOString(),
  };
}

function defaultGlobalSettings(): PlatformGlobalSettings {
  return {
    maintenanceMode: false,
    maintenanceMessage:
      "Scheduled platform maintenance is in progress. Existing storefronts remain viewable while writes pause briefly.",
    disableNewSignups: false,
    pauseAiAutoReplies: false,
    pauseSocialPublishing: false,
    pausePaystackCheckouts: false,
    whatsappWebhooksEnabled: true,
    metaWebhooksEnabled: true,
    tiktokWebhooksEnabled: true,
    defaultPlatformFeePercent: 2,
    minPlatformFeeNgn: 50,
    maxPlatformFeeNgn: 5000,
    customFeeOverrides: {},
    updatedAt: new Date(0).toISOString(),
  };
}

function normalizeEnterpriseState(raw: Partial<EnterpriseStateFile>): EnterpriseStateFile {
  const defPlans = defaultPlansConfig();
  const defSettings = defaultGlobalSettings();
  return {
    plansConfig:
      raw.plansConfig && Array.isArray(raw.plansConfig.plans) && raw.plansConfig.plans.length === 4
        ? {
            plans: raw.plansConfig.plans,
            topupPacks:
              Array.isArray(raw.plansConfig.topupPacks) && raw.plansConfig.topupPacks.length > 0
                ? raw.plansConfig.topupPacks
                : defPlans.topupPacks,
            promos: Array.isArray(raw.plansConfig.promos) ? raw.plansConfig.promos : [],
            updatedAt: raw.plansConfig.updatedAt || defPlans.updatedAt,
            updatedBy: raw.plansConfig.updatedBy,
          }
        : defPlans,
    globalSettings:
      raw.globalSettings && typeof raw.globalSettings === "object"
        ? { ...defSettings, ...raw.globalSettings }
        : defSettings,
    creditLedger: Array.isArray(raw.creditLedger) ? raw.creditLedger : [],
    appeals: Array.isArray(raw.appeals) ? raw.appeals : [],
    broadcasts: Array.isArray(raw.broadcasts) ? raw.broadcasts : [],
    webhooks: Array.isArray(raw.webhooks) ? raw.webhooks : [],
    impersonations: Array.isArray(raw.impersonations) ? raw.impersonations : [],
    storefrontGovernance:
      raw.storefrontGovernance && typeof raw.storefrontGovernance === "object"
        ? raw.storefrontGovernance
        : {},
    auditDiffs: Array.isArray(raw.auditDiffs) ? raw.auditDiffs : [],
  };
}

let enterpriseCache: { data: EnterpriseStateFile; expiresAt: number } | null = null;
const ENTERPRISE_CACHE_TTL_MS = 2500;
let enterpriseWriteChain: Promise<void> = Promise.resolve();

// Local file only: used by unit tests without a database. Production reads every
// enterprise record from PostgreSQL and never touches enterprise-control.json.
async function readEnterpriseStateDirect(): Promise<EnterpriseStateFile> {
  assertStorageFallbackAllowed("platform_settings", "enterprise JSON store is retired");
  assertConfinedEnterprisePath(ENTERPRISE_FILE);
  try {
    const raw = await readFile(ENTERPRISE_FILE, "utf8");
    return normalizeEnterpriseState(JSON.parse(raw) as Partial<EnterpriseStateFile>);
  } catch {
    return normalizeEnterpriseState({});
  }
}

async function readEnterpriseState(bypassCache = false): Promise<EnterpriseStateFile> {
  if (!bypassCache && enterpriseCache && Date.now() < enterpriseCache.expiresAt) {
    return enterpriseCache.data;
  }
  const state = await readEnterpriseStateDirect();
  enterpriseCache = { data: state, expiresAt: Date.now() + ENTERPRISE_CACHE_TTL_MS };
  return state;
}

async function writeEnterpriseState(state: EnterpriseStateFile): Promise<void> {
  assertStorageFallbackAllowed(
    "platform_settings",
    "enterprise JSON fallback blocked in strict Postgres mode",
  );
  enterpriseCache = null;
  const payload = JSON.stringify(state, null, 2);
  assertConfinedEnterprisePath(ENTERPRISE_FILE);
  await mkdir(DATA_DIR, { recursive: true });
  await writeFile(ENTERPRISE_FILE, payload, "utf8");
  enterpriseCache = { data: state, expiresAt: Date.now() + ENTERPRISE_CACHE_TTL_MS };
}

function mutateEnterprise<T>(fn: (state: EnterpriseStateFile) => Promise<T> | T): Promise<T> {
  let result!: T;
  const run = enterpriseWriteChain.then(async () => {
    const state = await readEnterpriseState(true);
    result = await fn(state);
    await writeEnterpriseState(state);
  });
  enterpriseWriteChain = run.catch(() => undefined);
  return run.then(() => result);
}

// Track optional Postgres enterprise tables availability safely via shared probe cache
const missingPgTableCache = new Map<string, number>();

async function probePgTable(
  tableName: string,
  bypassCache = false,
): Promise<{
  ok: boolean;
  errorCode?: string | undefined;
  errorMessage?: string | undefined;
  httpStatus?: number | undefined;
}> {
  const res = await sharedProbePgTable(tableName, bypassCache);
  if (!res.ok) missingPgTableCache.set(tableName, Date.now());
  else missingPgTableCache.delete(tableName);
  return res;
}

async function isPgTableAvailable(tableName: string, bypassCache = false): Promise<boolean> {
  return isPgTableReady(tableName, bypassCache);
}

export async function getEnterpriseDatabaseStatus(): Promise<{
  postgresConfigured: boolean;
  supabaseHost: string;
  tables: Record<string, boolean>;
  tableErrors: Record<string, string>;
}> {
  const tableNames = [
    "profiles",
    "workspace_controls",
    "user_roles",
    "admin_audit_log",
    "social_connections",
    "tenant_workspaces",
    "platform_plans",
    "platform_topup_packs",
    "platform_subscription_promos",
    "platform_settings",
    "platform_fee_overrides",
    "credit_ledger",
    "merchant_appeals",
    "platform_broadcasts",
    "platform_broadcast_dismissals",
    "webhook_events",
    "impersonation_sessions",
    "storefront_governance",
    "webhook_inbox_receipts",
    "webhook_queue_jobs",
    "webhook_idempotency_keys",
    "webhook_job_attempts",
    "webhook_dead_letters",
    "webhook_reliability_counters",
    "webhook_reliability_alerts",
  ];
  const admin = getRawSupabaseServiceClient();
  const supabaseHost = getResolvedSupabaseHost();
  const tables: Record<string, boolean> = {};
  const tableErrors: Record<string, string> = {};
  if (!admin) {
    for (const t of tableNames) tables[t] = false;
    return { postgresConfigured: false, supabaseHost, tables, tableErrors };
  }
  await Promise.all(
    tableNames.map(async (t) => {
      const probe = await probePgTable(t, true);
      tables[t] = probe.ok;
      if (!probe.ok) {
        const msg = probe.errorMessage || `HTTP ${probe.httpStatus || "error"}`;
        tableErrors[t] = probe.errorCode ? `${probe.errorCode}: ${msg}` : msg;
      }
    }),
  );
  return { postgresConfigured: true, supabaseHost, tables, tableErrors };
}

// ── Live Plan Catalog & Promos ───────────────────────────────────────────────

export async function getPlatformPlansConfig(): Promise<PlatformPlansConfig> {
  if (await isPgTableAvailable("platform_plans")) {
    const admin = getRawSupabaseServiceClient()!;
    const { data, error } = await admin.from("platform_plans").select("*");
    if (!error) {
      const defaults = defaultPlansConfig();
      const order: UnifiedPlanId[] = ["free", "starter", "growth", "pro"];
      const mapped =
        data && data.length >= 4
          ? order
              .map((id) => data.find((r) => r.id === id))
              .filter(Boolean)
              .map((r) => ({
                id: r.id as UnifiedPlanId,
                name: String(r.name),
                price: Number(r.price) || 0,
                adDays: Number(r.ad_days) || 0,
                monthlyCredits: Number(r.monthly_credits) || 250,
                tagline: String(r.tagline || ""),
                audience: String(r.audience || ""),
                seats: String(r.seats || ""),
                channelsSummary: String(r.channels_summary || ""),
                features: Array.isArray(r.features) ? r.features.map(String) : [],
                highlight: Boolean(r.highlight),
              }))
          : defaults.plans;

      let topupPacks: PlatformTopupPackSpec[] = defaults.topupPacks;
      if (await isPgTableAvailable("platform_topup_packs")) {
        const tpRes = await admin.from("platform_topup_packs").select("*");
        if (!tpRes.error && tpRes.data && tpRes.data.length > 0) {
          topupPacks = tpRes.data.map((r) => ({
            id: r.id as PlatformTopupPackSpec["id"],
            label: String(r.label || ""),
            priceNgn: Number(r.price_ngn) || 0,
            credits: Number(r.credits) || 0,
          }));
        }
      } else if (
        data?.[0] &&
        Array.isArray(data[0].topup_packs) &&
        data[0].topup_packs.length > 0
      ) {
        topupPacks = data[0].topup_packs as PlatformTopupPackSpec[];
      }

      let promos: PlatformSubscriptionPromo[] = [];
      if (await isPgTableAvailable("platform_subscription_promos")) {
        const prRes = await admin
          .from("platform_subscription_promos")
          .select("*")
          .order("created_at", { ascending: false });
        if (!prRes.error && prRes.data) {
          promos = prRes.data.map((r) => ({
            id: String(r.id),
            code: String(r.code),
            discountPercent: Number(r.discount_percent) || 0,
            maxUses: r.max_uses === null || r.max_uses === undefined ? null : Number(r.max_uses),
            usedCount: Number(r.used_count) || 0,
            active: r.active !== false,
            ...(r.expires_at ? { expiresAt: String(r.expires_at) } : {}),
            createdAt: String(r.created_at || defaults.updatedAt),
          }));
        }
      } else if (data?.[0] && Array.isArray(data[0].promos)) {
        promos = data[0].promos as PlatformSubscriptionPromo[];
      }

      return {
        plans: mapped.length === 4 ? mapped : defaults.plans,
        topupPacks,
        promos,
        updatedAt: String(data?.[0]?.updated_at || defaults.updatedAt),
        ...(data?.[0]?.updated_by ? { updatedBy: String(data[0].updated_by) } : {}),
      };
    }
  }
  assertStorageFallbackAllowed("platform_plans");
  const state = await readEnterpriseState();
  return state.plansConfig;
}

export async function getDynamicPlanSpec(planId: UnifiedPlanId): Promise<UnifiedPlanSpec> {
  const cfg = await getPlatformPlansConfig();
  return cfg.plans.find((p) => p.id === planId) ?? cfg.plans[0]!;
}

export async function savePlatformPlansConfig(params: {
  plans?: UnifiedPlanSpec[] | undefined;
  topupPacks?: PlatformTopupPackSpec[] | undefined;
  promos?: PlatformSubscriptionPromo[] | undefined;
  updatedBy: string;
}): Promise<PlatformPlansConfig> {
  const now = new Date().toISOString();
  if (await isPgTableAvailable("platform_plans")) {
    const admin = getRawSupabaseServiceClient()!;
    const current = await getPlatformPlansConfig();
    const next: PlatformPlansConfig = {
      plans: params.plans ?? current.plans,
      topupPacks: params.topupPacks ?? current.topupPacks,
      promos: params.promos ?? current.promos,
      updatedAt: now,
      updatedBy: params.updatedBy,
    };
    const planRows = next.plans.map((p) => ({
      id: p.id,
      name: p.name,
      price: p.price,
      ad_days: p.adDays,
      monthly_credits: p.monthlyCredits,
      tagline: p.tagline,
      audience: p.audience,
      seats: p.seats,
      channels_summary: p.channelsSummary,
      features: p.features,
      topup_packs: next.topupPacks,
      promos: next.promos,
      highlight: Boolean(p.highlight),
      updated_by: params.updatedBy,
      updated_at: now,
    }));
    const upRes = await batchUpsertRows({
      client: admin,
      table: "platform_plans",
      rows: planRows,
      onConflict: "id",
    });
    if (upRes.errors.length > 0) throw new Error(upRes.errors[0]);

    if (await isPgTableAvailable("platform_topup_packs")) {
      await batchUpsertRows({
        client: admin,
        table: "platform_topup_packs",
        rows: next.topupPacks.map((tp) => ({
          id: tp.id,
          label: tp.label,
          price_ngn: tp.priceNgn,
          credits: tp.credits,
          updated_at: now,
        })),
        onConflict: "id",
      });
    }
    if (await isPgTableAvailable("platform_subscription_promos")) {
      await batchUpsertRows({
        client: admin,
        table: "platform_subscription_promos",
        rows: next.promos.map((pr) => ({
          id: pr.id,
          code: pr.code.trim().toUpperCase(),
          discount_percent: pr.discountPercent,
          max_uses: pr.maxUses,
          used_count: pr.usedCount,
          active: pr.active,
          expires_at: pr.expiresAt ?? null,
          created_at: pr.createdAt || now,
          updated_at: now,
        })),
        onConflict: "id",
      });
    }
    return next;
  }

  assertStorageFallbackAllowed("platform_plans");
  return mutateEnterprise((state) => {
    state.plansConfig = {
      plans: params.plans ?? state.plansConfig.plans,
      topupPacks: params.topupPacks ?? state.plansConfig.topupPacks,
      promos: params.promos ?? state.plansConfig.promos,
      updatedAt: now,
      updatedBy: params.updatedBy,
    };
    return state.plansConfig;
  });
}

// ── Global Settings & Kill Switches (CAS Optimistic Locking) ─────────────────

export async function getPlatformGlobalSettings(): Promise<PlatformGlobalSettings> {
  if (await isPgTableAvailable("platform_settings")) {
    const admin = getRawSupabaseServiceClient()!;
    const { data, error } = await admin
      .from("platform_settings")
      .select("*")
      .eq("id", "global")
      .maybeSingle();
    if (!error) {
      if (!data) return defaultGlobalSettings();
      const overrides: Record<string, number> =
        data.custom_fee_overrides && typeof data.custom_fee_overrides === "object"
          ? { ...(data.custom_fee_overrides as Record<string, number>) }
          : {};
      if (await isPgTableAvailable("platform_fee_overrides")) {
        const ovRes = await admin.from("platform_fee_overrides").select("user_id,fee_percent");
        if (!ovRes.error && ovRes.data) {
          for (const o of ovRes.data) {
            overrides[String(o.user_id)] = Number(o.fee_percent);
          }
        }
      }
      return {
        maintenanceMode: Boolean(data.maintenance_mode),
        maintenanceMessage: String(data.maintenance_message || ""),
        disableNewSignups: Boolean(data.disable_new_signups),
        pauseAiAutoReplies: Boolean(data.pause_ai_auto_replies),
        pauseSocialPublishing: Boolean(data.pause_social_publishing),
        pausePaystackCheckouts: Boolean(data.pause_paystack_checkouts),
        whatsappWebhooksEnabled: data.whatsapp_webhooks_enabled !== false,
        metaWebhooksEnabled: data.meta_webhooks_enabled !== false,
        tiktokWebhooksEnabled: data.tiktok_webhooks_enabled !== false,
        defaultPlatformFeePercent: Number(data.default_platform_fee_percent ?? 2),
        minPlatformFeeNgn: Number(data.min_platform_fee_ngn ?? 50),
        maxPlatformFeeNgn: Number(data.max_platform_fee_ngn ?? 5000),
        customFeeOverrides: overrides,
        updatedAt: String(data.updated_at || new Date().toISOString()),
        updatedBy: data.updated_by ? String(data.updated_by) : undefined,
      };
    }
  }
  assertStorageFallbackAllowed("platform_settings");
  const state = await readEnterpriseState();
  return state.globalSettings;
}

export async function updatePlatformGlobalSettings(
  patch: Partial<Omit<PlatformGlobalSettings, "updatedAt" | "updatedBy">>,
  updatedBy: string,
): Promise<PlatformGlobalSettings> {
  if (await isPgTableAvailable("platform_settings")) {
    const admin = getRawSupabaseServiceClient()!;
    return withOptimisticRetry(async () => {
      const { data, error } = await admin
        .from("platform_settings")
        .select("*")
        .eq("id", "global")
        .maybeSingle();
      if (error) throw new Error(error.message);
      const cur: PlatformGlobalSettings = data
        ? {
            maintenanceMode: Boolean(data.maintenance_mode),
            maintenanceMessage: String(data.maintenance_message || ""),
            disableNewSignups: Boolean(data.disable_new_signups),
            pauseAiAutoReplies: Boolean(data.pause_ai_auto_replies),
            pauseSocialPublishing: Boolean(data.pause_social_publishing),
            pausePaystackCheckouts: Boolean(data.pause_paystack_checkouts),
            whatsappWebhooksEnabled: data.whatsapp_webhooks_enabled !== false,
            metaWebhooksEnabled: data.meta_webhooks_enabled !== false,
            tiktokWebhooksEnabled: data.tiktok_webhooks_enabled !== false,
            defaultPlatformFeePercent: Number(data.default_platform_fee_percent ?? 2),
            minPlatformFeeNgn: Number(data.min_platform_fee_ngn ?? 50),
            maxPlatformFeeNgn: Number(data.max_platform_fee_ngn ?? 5000),
            customFeeOverrides:
              data.custom_fee_overrides && typeof data.custom_fee_overrides === "object"
                ? (data.custom_fee_overrides as Record<string, number>)
                : {},
            updatedAt: String(data.updated_at || new Date(0).toISOString()),
            updatedBy: data.updated_by ? String(data.updated_by) : undefined,
          }
        : defaultGlobalSettings();
      const now = new Date().toISOString();
      const next: PlatformGlobalSettings = {
        ...cur,
        ...patch,
        updatedAt: now,
        updatedBy,
      };
      await casSaveRow({
        client: admin,
        table: "platform_settings",
        match: { id: "global" },
        expectedVersion: data ? Number(data.version ?? 1) : null,
        row: {
          id: "global",
          maintenance_mode: next.maintenanceMode,
          maintenance_message: next.maintenanceMessage,
          disable_new_signups: next.disableNewSignups,
          pause_ai_auto_replies: next.pauseAiAutoReplies,
          pause_social_publishing: next.pauseSocialPublishing,
          pause_paystack_checkouts: next.pausePaystackCheckouts,
          whatsapp_webhooks_enabled: next.whatsappWebhooksEnabled,
          meta_webhooks_enabled: next.metaWebhooksEnabled,
          tiktok_webhooks_enabled: next.tiktokWebhooksEnabled,
          default_platform_fee_percent: next.defaultPlatformFeePercent,
          min_platform_fee_ngn: next.minPlatformFeeNgn,
          max_platform_fee_ngn: next.maxPlatformFeeNgn,
          custom_fee_overrides: next.customFeeOverrides,
          updated_at: now,
          updated_by: updatedBy,
        },
        recordKey: "platform_settings:global",
      });
      if (patch.customFeeOverrides && (await isPgTableAvailable("platform_fee_overrides"))) {
        const ovRows = Object.entries(next.customFeeOverrides)
          .filter(([uid]) => isUuid(uid))
          .map(([uid, pct]) => ({
            user_id: uid,
            fee_percent: pct,
            updated_by: updatedBy,
            updated_at: now,
          }));
        await batchUpsertRows({
          client: admin,
          table: "platform_fee_overrides",
          rows: ovRows,
          onConflict: "user_id",
        });
      }
      return next;
    });
  }

  assertStorageFallbackAllowed("platform_settings");
  const now = new Date().toISOString();
  return mutateEnterprise((state) => {
    state.globalSettings = {
      ...state.globalSettings,
      ...patch,
      updatedAt: now,
      updatedBy,
    };
    return state.globalSettings;
  });
}

export async function getEffectiveMerchantFeePolicy(userId: string): Promise<{
  feePercent: number;
  minFeeNgn: number;
  maxFeeNgn: number;
}> {
  const settings = await getPlatformGlobalSettings();
  const override = settings.customFeeOverrides[userId];
  return {
    feePercent:
      typeof override === "number" && Number.isFinite(override) && override >= 0
        ? override
        : settings.defaultPlatformFeePercent,
    minFeeNgn: settings.minPlatformFeeNgn,
    maxFeeNgn: settings.maxPlatformFeeNgn,
  };
}

// ── Credit Ledger ────────────────────────────────────────────────────────────

export async function appendCreditLedgerEntry(
  entry: Omit<CreditLedgerEntry, "id" | "createdAt">,
): Promise<CreditLedgerEntry> {
  const full: CreditLedgerEntry = {
    ...entry,
    id: `cred_${crypto.randomUUID()}`,
    createdAt: new Date().toISOString(),
  };

  if (await isPgTableAvailable("credit_ledger")) {
    const admin = getRawSupabaseServiceClient()!;
    const { error } = await admin.from("credit_ledger").insert({
      id: full.id,
      user_id: full.userId,
      delta: full.delta,
      balance_after: full.balanceAfter,
      kind: full.kind,
      reason: full.reason,
      actor_id: full.actorId,
      actor_email: full.actorEmail || "",
      created_at: full.createdAt,
    });
    if (error) throw new Error(`Failed to append credit ledger entry: ${error.message}`);
    return full;
  }

  assertStorageFallbackAllowed("credit_ledger");
  await mutateEnterprise((state) => {
    state.creditLedger = [full, ...state.creditLedger].slice(0, 2000);
  });
  return full;
}

export async function getCreditLedgerForUser(
  userId: string,
  limit = 50,
): Promise<CreditLedgerEntry[]> {
  if (await isPgTableAvailable("credit_ledger")) {
    const admin = getRawSupabaseServiceClient()!;
    const { data, error } = await admin
      .from("credit_ledger")
      .select("*")
      .eq("user_id", userId)
      .order("created_at", { ascending: false })
      .limit(limit);
    if (!error && data) {
      return data.map((r) => ({
        id: String(r.id),
        userId: String(r.user_id),
        delta: Number(r.delta),
        balanceAfter: Number(r.balance_after),
        kind: r.kind as CreditLedgerEntry["kind"],
        reason: String(r.reason || ""),
        actorId: String(r.actor_id),
        actorEmail: r.actor_email ? String(r.actor_email) : undefined,
        createdAt: String(r.created_at),
      }));
    }
  }
  assertStorageFallbackAllowed("credit_ledger");
  const state = await readEnterpriseState();
  return state.creditLedger.filter((c) => c.userId === userId).slice(0, limit);
}

// ── Merchant Suspension Appeals ──────────────────────────────────────────────

export async function createMerchantAppeal(params: {
  userId: string;
  merchantName: string;
  merchantEmail: string;
  suspensionReason: string;
  appealMessage: string;
}): Promise<MerchantAppealRecord> {
  const now = new Date().toISOString();
  const record: MerchantAppealRecord = {
    id: `apl_${crypto.randomUUID().slice(0, 12)}`,
    userId: params.userId,
    merchantName: params.merchantName,
    merchantEmail: params.merchantEmail,
    suspensionReason: params.suspensionReason,
    appealMessage: params.appealMessage.trim().slice(0, 2000),
    status: "open",
    resolutionNotes: "",
    createdAt: now,
    updatedAt: now,
  };

  if (await isPgTableAvailable("merchant_appeals")) {
    const admin = getRawSupabaseServiceClient()!;
    const { error } = await admin.from("merchant_appeals").insert({
      id: record.id,
      user_id: record.userId,
      merchant_name: record.merchantName,
      merchant_email: record.merchantEmail,
      suspension_reason: record.suspensionReason,
      appeal_message: record.appealMessage,
      status: record.status,
      resolution_notes: "",
      created_at: record.createdAt,
      updated_at: record.updatedAt,
    });
    if (error) throw new Error(`Failed to create appeal: ${error.message}`);
    return record;
  }

  assertStorageFallbackAllowed("merchant_appeals");
  await mutateEnterprise((state) => {
    state.appeals = [record, ...state.appeals].slice(0, 1000);
  });
  return record;
}

export async function listMerchantAppeals(userId?: string): Promise<MerchantAppealRecord[]> {
  if (await isPgTableAvailable("merchant_appeals")) {
    const admin = getRawSupabaseServiceClient()!;
    let q = admin.from("merchant_appeals").select("*").order("created_at", { ascending: false });
    if (userId) q = q.eq("user_id", userId);
    const { data, error } = await q.limit(500);
    if (!error && data) {
      return data.map((r) => ({
        id: String(r.id),
        userId: String(r.user_id),
        merchantName: String(r.merchant_name || ""),
        merchantEmail: String(r.merchant_email || ""),
        suspensionReason: String(r.suspension_reason || ""),
        appealMessage: String(r.appeal_message || ""),
        status: r.status as MerchantAppealRecord["status"],
        resolutionNotes: String(r.resolution_notes || ""),
        resolvedBy: r.resolved_by ? String(r.resolved_by) : undefined,
        resolvedByEmail: r.resolved_by_email ? String(r.resolved_by_email) : undefined,
        resolvedAt: r.resolved_at ? String(r.resolved_at) : undefined,
        createdAt: String(r.created_at),
        updatedAt: String(r.updated_at),
      }));
    }
  }
  assertStorageFallbackAllowed("merchant_appeals");
  const state = await readEnterpriseState();
  const list = userId ? state.appeals.filter((a) => a.userId === userId) : state.appeals;
  return [...list].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function resolveMerchantAppeal(params: {
  id: string;
  status: "approved" | "rejected";
  resolutionNotes: string;
  resolvedBy: string;
  resolvedByEmail: string;
}): Promise<MerchantAppealRecord | null> {
  if (await isPgTableAvailable("merchant_appeals")) {
    const admin = getRawSupabaseServiceClient()!;
    return withOptimisticRetry(async () => {
      const { data, error } = await admin
        .from("merchant_appeals")
        .select("*")
        .eq("id", params.id)
        .maybeSingle();
      if (error) throw new Error(error.message);
      if (!data) return null;
      const now = new Date().toISOString();
      const notes = params.resolutionNotes.trim().slice(0, 1500);
      await casUpdateRow({
        client: admin,
        table: "merchant_appeals",
        match: { id: params.id },
        expectedVersion: Number(data.version ?? 1),
        patch: {
          status: params.status,
          resolution_notes: notes,
          resolved_by: params.resolvedBy,
          resolved_by_email: params.resolvedByEmail,
          resolved_at: now,
          updated_at: now,
        },
        recordKey: `merchant_appeals:${params.id}`,
      });
      return {
        id: String(data.id),
        userId: String(data.user_id),
        merchantName: String(data.merchant_name || ""),
        merchantEmail: String(data.merchant_email || ""),
        suspensionReason: String(data.suspension_reason || ""),
        appealMessage: String(data.appeal_message || ""),
        status: params.status,
        resolutionNotes: notes,
        resolvedBy: params.resolvedBy,
        resolvedByEmail: params.resolvedByEmail,
        resolvedAt: now,
        createdAt: String(data.created_at),
        updatedAt: now,
      };
    });
  }

  assertStorageFallbackAllowed("merchant_appeals");
  const now = new Date().toISOString();
  return mutateEnterprise((state) => {
    const idx = state.appeals.findIndex((a) => a.id === params.id);
    if (idx === -1) return null;
    const cur = state.appeals[idx]!;
    const next: MerchantAppealRecord = {
      ...cur,
      status: params.status,
      resolutionNotes: params.resolutionNotes.trim().slice(0, 1500),
      resolvedBy: params.resolvedBy,
      resolvedByEmail: params.resolvedByEmail,
      resolvedAt: now,
      updatedAt: now,
    };
    state.appeals[idx] = next;
    return next;
  });
}

// ── Platform Broadcasts ──────────────────────────────────────────────────────

export async function listPlatformBroadcasts(): Promise<PlatformBroadcastRecord[]> {
  if (await isPgTableAvailable("platform_broadcasts")) {
    const admin = getRawSupabaseServiceClient()!;
    const { data, error } = await admin
      .from("platform_broadcasts")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(200);
    if (!error && data) {
      const dismissalMap = new Map<string, Set<string>>();
      if (await isPgTableAvailable("platform_broadcast_dismissals")) {
        const dRes = await admin
          .from("platform_broadcast_dismissals")
          .select("broadcast_id,user_id");
        if (!dRes.error && dRes.data) {
          for (const row of dRes.data) {
            const set = dismissalMap.get(String(row.broadcast_id)) ?? new Set<string>();
            set.add(String(row.user_id));
            dismissalMap.set(String(row.broadcast_id), set);
          }
        }
      }
      return data.map((r) => {
        const id = String(r.id);
        const mergedDismissed = new Set<string>(
          Array.isArray(r.dismissed_by) ? r.dismissed_by.map(String) : [],
        );
        for (const uid of dismissalMap.get(id) ?? []) mergedDismissed.add(uid);
        return {
          id,
          title: String(r.title),
          body: String(r.body),
          severity: r.severity as PlatformBroadcastRecord["severity"],
          targetPlan: r.target_plan as PlatformBroadcastRecord["targetPlan"],
          targetStatus: r.target_status as PlatformBroadcastRecord["targetStatus"],
          targetUserId: r.target_user_id ? String(r.target_user_id) : undefined,
          dismissible: r.dismissible !== false,
          active: Boolean(r.active),
          expiresAt: r.expires_at ? String(r.expires_at) : undefined,
          createdBy: String(r.created_by),
          createdByEmail: r.created_by_email ? String(r.created_by_email) : undefined,
          dismissedBy: [...mergedDismissed],
          createdAt: String(r.created_at),
          updatedAt: String(r.updated_at),
        };
      });
    }
  }
  assertStorageFallbackAllowed("platform_broadcasts");
  const state = await readEnterpriseState();
  return [...state.broadcasts].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function createPlatformBroadcast(params: {
  title: string;
  body: string;
  severity: "info" | "warning" | "critical";
  targetPlan: "all" | UnifiedPlanId;
  targetStatus: "all" | "active" | "suspended";
  targetUserId?: string | undefined;
  dismissible: boolean;
  expiresAt?: string | undefined;
  createdBy: string;
  createdByEmail: string;
}): Promise<PlatformBroadcastRecord> {
  const now = new Date().toISOString();
  const record: PlatformBroadcastRecord = {
    id: `brd_${crypto.randomUUID().slice(0, 12)}`,
    title: params.title.trim(),
    body: params.body.trim(),
    severity: params.severity,
    targetPlan: params.targetPlan,
    targetStatus: params.targetStatus,
    targetUserId: params.targetUserId?.trim() || undefined,
    dismissible: params.dismissible,
    active: true,
    expiresAt: params.expiresAt,
    createdBy: params.createdBy,
    createdByEmail: params.createdByEmail,
    dismissedBy: [],
    createdAt: now,
    updatedAt: now,
  };

  if (await isPgTableAvailable("platform_broadcasts")) {
    const admin = getRawSupabaseServiceClient()!;
    const { error } = await admin.from("platform_broadcasts").insert({
      id: record.id,
      title: record.title,
      body: record.body,
      severity: record.severity,
      target_plan: record.targetPlan,
      target_status: record.targetStatus,
      target_user_id: record.targetUserId ?? null,
      dismissible: record.dismissible,
      active: record.active,
      expires_at: record.expiresAt ?? null,
      created_by: record.createdBy,
      created_by_email: record.createdByEmail ?? "",
      dismissed_by: [],
      created_at: now,
      updated_at: now,
    });
    if (error) throw new Error(`Failed to create broadcast: ${error.message}`);
    return record;
  }

  assertStorageFallbackAllowed("platform_broadcasts");
  await mutateEnterprise((state) => {
    state.broadcasts = [record, ...state.broadcasts].slice(0, 200);
  });
  return record;
}

export async function updatePlatformBroadcast(
  id: string,
  patch: { active?: boolean | undefined },
): Promise<PlatformBroadcastRecord | null> {
  if (await isPgTableAvailable("platform_broadcasts")) {
    const admin = getRawSupabaseServiceClient()!;
    return withOptimisticRetry(async () => {
      const { data, error } = await admin
        .from("platform_broadcasts")
        .select("*")
        .eq("id", id)
        .maybeSingle();
      if (error) throw new Error(error.message);
      if (!data) return null;
      const now = new Date().toISOString();
      const nextActive = patch.active !== undefined ? patch.active : Boolean(data.active);
      await casUpdateRow({
        client: admin,
        table: "platform_broadcasts",
        match: { id },
        expectedVersion: Number(data.version ?? 1),
        patch: { active: nextActive, updated_at: now },
        recordKey: `platform_broadcasts:${id}`,
      });
      return {
        id: String(data.id),
        title: String(data.title),
        body: String(data.body),
        severity: data.severity as PlatformBroadcastRecord["severity"],
        targetPlan: data.target_plan as PlatformBroadcastRecord["targetPlan"],
        targetStatus: data.target_status as PlatformBroadcastRecord["targetStatus"],
        targetUserId: data.target_user_id ? String(data.target_user_id) : undefined,
        dismissible: data.dismissible !== false,
        active: nextActive,
        expiresAt: data.expires_at ? String(data.expires_at) : undefined,
        createdBy: String(data.created_by),
        createdByEmail: data.created_by_email ? String(data.created_by_email) : undefined,
        dismissedBy: Array.isArray(data.dismissed_by) ? data.dismissed_by.map(String) : [],
        createdAt: String(data.created_at),
        updatedAt: now,
      };
    });
  }

  assertStorageFallbackAllowed("platform_broadcasts");
  const now = new Date().toISOString();
  return mutateEnterprise((state) => {
    const idx = state.broadcasts.findIndex((b) => b.id === id);
    if (idx === -1) return null;
    state.broadcasts[idx] = {
      ...state.broadcasts[idx]!,
      ...(patch.active !== undefined ? { active: patch.active } : {}),
      updatedAt: now,
    };
    return state.broadcasts[idx]!;
  });
}

export async function dismissBroadcastForUser(broadcastId: string, userId: string): Promise<void> {
  if (await isPgTableAvailable("platform_broadcast_dismissals")) {
    const admin = getRawSupabaseServiceClient()!;
    await admin
      .from("platform_broadcast_dismissals")
      .upsert(
        { broadcast_id: broadcastId, user_id: userId, dismissed_at: new Date().toISOString() },
        { onConflict: "broadcast_id,user_id" },
      );
    return;
  }
  if (await isPgTableAvailable("platform_broadcasts")) {
    const admin = getRawSupabaseServiceClient()!;
    await withOptimisticRetry(async () => {
      const { data, error } = await admin
        .from("platform_broadcasts")
        .select("dismissed_by,version")
        .eq("id", broadcastId)
        .maybeSingle();
      if (error || !data) return;
      const list = Array.isArray(data.dismissed_by) ? data.dismissed_by.map(String) : [];
      if (list.includes(userId)) return;
      await casUpdateRow({
        client: admin,
        table: "platform_broadcasts",
        match: { id: broadcastId },
        expectedVersion: Number(data.version ?? 1),
        patch: {
          dismissed_by: [...list, userId].slice(-5000),
          updated_at: new Date().toISOString(),
        },
        recordKey: `platform_broadcasts:${broadcastId}`,
      });
    });
    return;
  }

  assertStorageFallbackAllowed("platform_broadcasts");
  await mutateEnterprise((state) => {
    const b = state.broadcasts.find((x) => x.id === broadcastId);
    if (!b) return null;
    if (!b.dismissedBy.includes(userId)) {
      b.dismissedBy = [...b.dismissedBy, userId].slice(-5000);
      b.updatedAt = new Date().toISOString();
    }
    return b;
  });
}

export async function getActiveBroadcastsForMerchant(params: {
  userId: string;
  plan: UnifiedPlanId;
  status: "active" | "suspended";
}): Promise<PlatformBroadcastRecord[]> {
  const all = await listPlatformBroadcasts();
  const now = Date.now();
  return all.filter((b) => {
    if (!b.active) return false;
    if (b.expiresAt && new Date(b.expiresAt).getTime() < now) return false;
    if (b.dismissible && b.dismissedBy.includes(params.userId)) return false;
    if (b.targetUserId && b.targetUserId !== params.userId) return false;
    if (b.targetPlan !== "all" && b.targetPlan !== params.plan) return false;
    if (b.targetStatus !== "all" && b.targetStatus !== params.status) return false;
    return true;
  });
}

// ── Webhook Event Logs & Replay ──────────────────────────────────────────────

export async function recordWebhookEvent(
  event: Omit<WebhookEventRecord, "id" | "replayCount" | "createdAt">,
): Promise<WebhookEventRecord> {
  const isUnverified = event.signatureVerified === false || event.eventType === "signature_error";
  const safeSummary = redactPiiAndTokensFromText(event.payloadSummary).slice(0, 400);
  const safeError = event.errorMessage
    ? redactPiiAndTokensFromText(event.errorMessage).slice(0, 400)
    : undefined;
  const storedRaw = isUnverified
    ? redactWebhookAuditPayload(event.rawPayload, 2000)
    : event.provider === "paystack"
      ? event.rawPayload.slice(0, 12000)
      : redactWebhookAuditPayload(event.rawPayload, 4000);
  const record: WebhookEventRecord = {
    ...event,
    id: `whk_${crypto.randomUUID().slice(0, 12)}`,
    payloadSummary: safeSummary,
    rawPayload: storedRaw,
    ...(safeError ? { errorMessage: safeError } : {}),
    signatureVerified: isUnverified ? false : (event.signatureVerified ?? true),
    replayCount: 0,
    createdAt: new Date().toISOString(),
  };

  if (await isPgTableAvailable("webhook_events")) {
    const admin = getRawSupabaseServiceClient()!;
    const { error } = await admin.from("webhook_events").insert({
      id: record.id,
      provider: record.provider,
      event_type: record.eventType,
      tenant_user_id: record.tenantUserId ?? null,
      tenant_slug: record.tenantSlug ?? null,
      status: record.status,
      http_status: record.httpStatus,
      payload_summary: record.payloadSummary,
      raw_payload: record.rawPayload,
      error_message: record.errorMessage ?? "",
      signature_verified: record.signatureVerified !== false,
      receipt_id: record.receiptId ?? null,
      replay_count: 0,
      created_at: record.createdAt,
      updated_at: record.createdAt,
    });
    if (error) throw new Error(`Failed to record webhook event: ${error.message}`);
    return record;
  }

  if (isStrictPostgresRequired()) {
    // The event log is an audit trail: losing one entry during an outage must not
    // change how the webhook itself is answered (e.g. turn a 401 into a 503).
    console.error("[webhook-events] webhook_events unavailable; entry not recorded", record.id);
    return record;
  }
  await mutateEnterprise((state) => {
    state.webhooks = [record, ...state.webhooks].slice(0, 1000);
  });
  return record;
}

export async function listWebhookEvents(limit = 300): Promise<WebhookEventRecord[]> {
  if (await isPgTableAvailable("webhook_events")) {
    const admin = getRawSupabaseServiceClient()!;
    const { data, error } = await admin
      .from("webhook_events")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(limit);
    if (!error && data) {
      return data.map((r) => ({
        id: String(r.id),
        provider: r.provider as WebhookEventRecord["provider"],
        eventType: String(r.event_type),
        tenantUserId: r.tenant_user_id ? String(r.tenant_user_id) : undefined,
        tenantSlug: r.tenant_slug ? String(r.tenant_slug) : undefined,
        status: r.status as WebhookEventRecord["status"],
        httpStatus: Number(r.http_status || 200),
        payloadSummary: String(r.payload_summary || ""),
        rawPayload: String(r.raw_payload || ""),
        errorMessage: r.error_message ? String(r.error_message) : undefined,
        replayCount: Number(r.replay_count || 0),
        lastReplayedAt: r.last_replayed_at ? String(r.last_replayed_at) : undefined,
        signatureVerified: r.signature_verified !== false,
        receiptId: r.receipt_id ? String(r.receipt_id) : undefined,
        createdAt: String(r.created_at),
      }));
    }
  }
  assertStorageFallbackAllowed("webhook_events");
  const state = await readEnterpriseState();
  return state.webhooks.slice(0, limit);
}

export async function getWebhookEventById(id: string): Promise<WebhookEventRecord | null> {
  if (await isPgTableAvailable("webhook_events")) {
    const admin = getRawSupabaseServiceClient()!;
    const { data, error } = await admin
      .from("webhook_events")
      .select("*")
      .eq("id", id)
      .maybeSingle();
    if (!error) {
      if (!data) return null;
      return {
        id: String(data.id),
        provider: data.provider as WebhookEventRecord["provider"],
        eventType: String(data.event_type),
        tenantUserId: data.tenant_user_id ? String(data.tenant_user_id) : undefined,
        tenantSlug: data.tenant_slug ? String(data.tenant_slug) : undefined,
        status: data.status as WebhookEventRecord["status"],
        httpStatus: Number(data.http_status || 200),
        payloadSummary: String(data.payload_summary || ""),
        rawPayload: String(data.raw_payload || ""),
        errorMessage: data.error_message ? String(data.error_message) : undefined,
        replayCount: Number(data.replay_count || 0),
        lastReplayedAt: data.last_replayed_at ? String(data.last_replayed_at) : undefined,
        signatureVerified: data.signature_verified !== false,
        receiptId: data.receipt_id ? String(data.receipt_id) : undefined,
        createdAt: String(data.created_at),
      };
    }
  }
  const list = await listWebhookEvents(1000);
  return list.find((w) => w.id === id) ?? null;
}

export async function markWebhookEventReplayed(
  id: string,
  status: "ok" | "failed",
  httpStatus: number,
  errorMessage?: string,
): Promise<WebhookEventRecord | null> {
  if (await isPgTableAvailable("webhook_events")) {
    const admin = getRawSupabaseServiceClient()!;
    return withOptimisticRetry(async () => {
      const { data, error } = await admin
        .from("webhook_events")
        .select("*")
        .eq("id", id)
        .maybeSingle();
      if (error) throw new Error(error.message);
      if (!data) return null;
      const now = new Date().toISOString();
      const nextCount = Number(data.replay_count || 0) + 1;
      await casUpdateRow({
        client: admin,
        table: "webhook_events",
        match: { id },
        expectedVersion: Number(data.version ?? 1),
        patch: {
          status,
          http_status: httpStatus,
          error_message: errorMessage ?? "",
          replay_count: nextCount,
          last_replayed_at: now,
          updated_at: now,
        },
        recordKey: `webhook_events:${id}`,
      });
      return {
        id: String(data.id),
        provider: data.provider as WebhookEventRecord["provider"],
        eventType: String(data.event_type),
        tenantUserId: data.tenant_user_id ? String(data.tenant_user_id) : undefined,
        tenantSlug: data.tenant_slug ? String(data.tenant_slug) : undefined,
        status,
        httpStatus,
        payloadSummary: String(data.payload_summary || ""),
        rawPayload: String(data.raw_payload || ""),
        errorMessage,
        replayCount: nextCount,
        lastReplayedAt: now,
        createdAt: String(data.created_at),
      };
    });
  }

  assertStorageFallbackAllowed("webhook_events");
  const now = new Date().toISOString();
  return mutateEnterprise((state) => {
    const idx = state.webhooks.findIndex((w) => w.id === id);
    if (idx === -1) return null;
    const cur = state.webhooks[idx]!;
    const updated: WebhookEventRecord = {
      ...cur,
      status,
      httpStatus,
      errorMessage,
      replayCount: cur.replayCount + 1,
      lastReplayedAt: now,
    };
    state.webhooks[idx] = updated;
    return updated;
  });
}

// ── Time-Boxed Merchant Impersonation (HMAC + Session Store) ─────────────────

function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

export async function createImpersonationSession(params: {
  adminId: string;
  adminEmail: string;
  targetUserId: string;
  targetEmail: string;
  targetBusinessName: string;
  reason: string;
  purpose: string;
  ticketRef: string;
  scope: "read_only" | "support_edit";
  durationMinutes?: number | undefined;
}): Promise<{ token: string; session: ImpersonationSessionRecord }> {
  const minutes = Math.min(30, Math.max(5, Math.round(params.durationMinutes ?? 15)));
  const nowMs = Date.now();
  const expiresAt = new Date(nowMs + minutes * 60_000).toISOString();
  const sessionId = `imp_${crypto.randomUUID().slice(0, 12)}`;
  const nonce = crypto.randomBytes(16).toString("hex");
  const payload = Buffer.from(
    JSON.stringify({
      sid: sessionId,
      aid: params.adminId,
      tid: params.targetUserId,
      exp: expiresAt,
      nonce,
    }),
    "utf8",
  ).toString("base64url");
  const sig = crypto
    .createHmac("sha256", getImpersonationSigningSecret())
    .update(payload)
    .digest("base64url");
  const token = `${payload}.${sig}`;
  const tokenHash = hashToken(token);

  const session: ImpersonationSessionRecord = {
    id: sessionId,
    tokenHash,
    adminId: params.adminId,
    adminEmail: params.adminEmail,
    targetUserId: params.targetUserId,
    targetEmail: params.targetEmail,
    targetBusinessName: params.targetBusinessName,
    reason: params.reason.trim().slice(0, 300),
    scope: params.scope,
    purpose: params.purpose.slice(0, 60),
    ticketRef: params.ticketRef.trim().slice(0, 80),
    expiresAt,
    createdAt: new Date(nowMs).toISOString(),
  };

  if (await isPgTableAvailable("impersonation_sessions")) {
    const admin = getRawSupabaseServiceClient()!;
    const { error } = await admin.from("impersonation_sessions").insert({
      id: session.id,
      token_hash: session.tokenHash,
      admin_id: session.adminId,
      admin_email: session.adminEmail,
      target_user_id: session.targetUserId,
      target_email: session.targetEmail,
      target_business_name: session.targetBusinessName,
      reason: session.reason,
      scope: session.scope,
      purpose: session.purpose,
      ticket_ref: session.ticketRef,
      expires_at: session.expiresAt,
      created_at: session.createdAt,
      updated_at: session.createdAt,
    });
    if (error) throw new Error(`Failed to create impersonation session: ${error.message}`);
    return { token, session };
  }

  assertStorageFallbackAllowed("impersonation_sessions");
  await mutateEnterprise((state) => {
    state.impersonations = [session, ...state.impersonations].slice(0, 500);
  });

  return { token, session };
}

export async function verifyImpersonationToken(
  token: string,
  callerAdminId: string,
): Promise<ImpersonationSessionRecord | null> {
  const parts = token.trim().split(".");
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  if (!payload || !sig) return null;

  const expectedSig = crypto
    .createHmac("sha256", getImpersonationSigningSecret())
    .update(payload)
    .digest("base64url");
  if (expectedSig.length !== sig.length) return null;
  if (!crypto.timingSafeEqual(Buffer.from(expectedSig), Buffer.from(sig))) return null;

  let parsed: { sid?: string; aid?: string; tid?: string; exp?: string };
  try {
    parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
      sid?: string;
      aid?: string;
      tid?: string;
      exp?: string;
    };
  } catch {
    return null;
  }

  if (!parsed.sid || parsed.aid !== callerAdminId || !parsed.exp) return null;
  if (new Date(parsed.exp).getTime() <= Date.now()) return null;

  const expectedHash = hashToken(token.trim());
  let rec: ImpersonationSessionRecord | undefined;

  if (await isPgTableAvailable("impersonation_sessions")) {
    const admin = getRawSupabaseServiceClient()!;
    const { data, error } = await admin
      .from("impersonation_sessions")
      .select("*")
      .eq("id", parsed.sid)
      .maybeSingle();
    if (!error && data) {
      rec = {
        id: String(data.id),
        tokenHash: String(data.token_hash),
        adminId: String(data.admin_id),
        adminEmail: String(data.admin_email || ""),
        targetUserId: String(data.target_user_id),
        targetEmail: String(data.target_email || ""),
        targetBusinessName: String(data.target_business_name || ""),
        reason: String(data.reason || ""),
        scope: data.scope === "support_edit" ? "support_edit" : "read_only",
        purpose: String(data.purpose || ""),
        ticketRef: String(data.ticket_ref || ""),
        expiresAt: String(data.expires_at),
        revokedAt: data.revoked_at ? String(data.revoked_at) : undefined,
        createdAt: String(data.created_at),
      };
    } else if (!error) {
      return null;
    }
  } else {
    assertStorageFallbackAllowed("impersonation_sessions");
    const state = await readEnterpriseState();
    rec = state.impersonations.find((s) => s.id === parsed.sid);
  }

  if (!rec) return null;
  if (rec.revokedAt) return null;
  if (rec.adminId !== callerAdminId) return null;
  if (rec.tokenHash !== expectedHash) return null;
  if (new Date(rec.expiresAt).getTime() <= Date.now()) return null;
  return rec;
}

export async function revokeImpersonationSession(
  sessionId: string,
  adminId?: string,
): Promise<boolean> {
  const now = new Date().toISOString();
  if (await isPgTableAvailable("impersonation_sessions")) {
    const admin = getRawSupabaseServiceClient()!;
    let q = admin
      .from("impersonation_sessions")
      .update({ revoked_at: now, updated_at: now })
      .eq("id", sessionId);
    if (adminId) q = q.eq("admin_id", adminId);
    const { data, error } = await q.select("id");
    if (error) throw new Error(error.message);
    return Array.isArray(data) && data.length > 0;
  }

  assertStorageFallbackAllowed("impersonation_sessions");
  return mutateEnterprise((state) => {
    const idx = state.impersonations.findIndex(
      (s) => s.id === sessionId && (!adminId || s.adminId === adminId),
    );
    if (idx === -1) return false;
    state.impersonations[idx] = { ...state.impersonations[idx]!, revokedAt: now };
    return true;
  });
}

/** Revoke every open impersonation session started by an admin (suspension/revocation). */
export async function revokeAllImpersonationSessionsForAdmin(adminId: string): Promise<number> {
  const now = new Date().toISOString();
  if (await isPgTableAvailable("impersonation_sessions")) {
    const admin = getRawSupabaseServiceClient()!;
    const { data, error } = await admin
      .from("impersonation_sessions")
      .update({ revoked_at: now, updated_at: now })
      .eq("admin_id", adminId)
      .is("revoked_at", null)
      .select("id");
    if (error) throw new Error(error.message);
    return Array.isArray(data) ? data.length : 0;
  }
  assertStorageFallbackAllowed("impersonation_sessions");
  return mutateEnterprise((state) => {
    let n = 0;
    state.impersonations = state.impersonations.map((s) => {
      if (s.adminId !== adminId || s.revokedAt) return s;
      n += 1;
      return { ...s, revokedAt: now };
    });
    return n;
  });
}

// ── Storefront Governance & Domain Verification ──────────────────────────────

export async function getAllStorefrontGovernance(): Promise<
  Record<string, StorefrontGovernanceRecord>
> {
  if (await isPgTableAvailable("storefront_governance")) {
    const admin = getRawSupabaseServiceClient()!;
    const { data, error } = await admin.from("storefront_governance").select("*");
    if (!error && data) {
      const out: Record<string, StorefrontGovernanceRecord> = {};
      for (const r of data) {
        out[String(r.slug)] = {
          slug: String(r.slug),
          userId: String(r.user_id),
          frozen: Boolean(r.frozen),
          freezeReason: String(r.freeze_reason || ""),
          trustApproved: r.trust_approved === null ? null : Boolean(r.trust_approved),
          customDomainStatus:
            (r.custom_domain_status as StorefrontGovernanceRecord["customDomainStatus"]) ||
            "unconfigured",
          customDomainNote: String(r.custom_domain_note || ""),
          updatedAt: String(r.updated_at || new Date().toISOString()),
          updatedBy: r.updated_by ? String(r.updated_by) : undefined,
        };
      }
      return out;
    }
  }
  assertStorageFallbackAllowed("storefront_governance");
  const state = await readEnterpriseState();
  return state.storefrontGovernance;
}

export async function getStorefrontGovernanceBySlug(
  slug: string,
): Promise<StorefrontGovernanceRecord | null> {
  const clean = slug.trim().toLowerCase();
  if (await isPgTableAvailable("storefront_governance")) {
    const admin = getRawSupabaseServiceClient()!;
    const { data, error } = await admin
      .from("storefront_governance")
      .select("*")
      .eq("slug", clean)
      .maybeSingle();
    if (!error) {
      if (!data) return null;
      return {
        slug: String(data.slug),
        userId: String(data.user_id),
        frozen: Boolean(data.frozen),
        freezeReason: String(data.freeze_reason || ""),
        trustApproved: data.trust_approved === null ? null : Boolean(data.trust_approved),
        customDomainStatus:
          (data.custom_domain_status as StorefrontGovernanceRecord["customDomainStatus"]) ||
          "unconfigured",
        customDomainNote: String(data.custom_domain_note || ""),
        updatedAt: String(data.updated_at || new Date().toISOString()),
        updatedBy: data.updated_by ? String(data.updated_by) : undefined,
      };
    }
  }
  const map = await getAllStorefrontGovernance();
  return map[clean] ?? null;
}

export async function setStorefrontGovernance(params: {
  slug: string;
  userId: string;
  frozen?: boolean | undefined;
  freezeReason?: string | undefined;
  trustApproved?: boolean | null | undefined;
  customDomainStatus?: StorefrontGovernanceRecord["customDomainStatus"] | undefined;
  customDomainNote?: string | undefined;
  updatedBy: string;
}): Promise<StorefrontGovernanceRecord> {
  const cleanSlug = params.slug.trim().toLowerCase();
  if (await isPgTableAvailable("storefront_governance")) {
    const admin = getRawSupabaseServiceClient()!;
    return withOptimisticRetry(async () => {
      const { data, error } = await admin
        .from("storefront_governance")
        .select("*")
        .eq("slug", cleanSlug)
        .maybeSingle();
      if (error) throw new Error(error.message);
      const now = new Date().toISOString();
      const updated: StorefrontGovernanceRecord = {
        slug: cleanSlug,
        userId: params.userId,
        frozen: params.frozen !== undefined ? params.frozen : Boolean(data?.frozen),
        freezeReason:
          params.freezeReason !== undefined
            ? params.freezeReason
            : String(data?.freeze_reason || ""),
        trustApproved:
          params.trustApproved !== undefined
            ? params.trustApproved
            : data?.trust_approved === null || data?.trust_approved === undefined
              ? null
              : Boolean(data.trust_approved),
        customDomainStatus:
          params.customDomainStatus !== undefined
            ? params.customDomainStatus
            : (data?.custom_domain_status as StorefrontGovernanceRecord["customDomainStatus"]) ||
              "unconfigured",
        customDomainNote:
          params.customDomainNote !== undefined
            ? params.customDomainNote
            : String(data?.custom_domain_note || ""),
        updatedAt: now,
        updatedBy: params.updatedBy,
      };
      await casSaveRow({
        client: admin,
        table: "storefront_governance",
        match: { slug: cleanSlug },
        expectedVersion: data ? Number(data.version ?? 1) : null,
        row: {
          slug: updated.slug,
          user_id: updated.userId,
          frozen: updated.frozen,
          freeze_reason: updated.freezeReason,
          trust_approved: updated.trustApproved,
          custom_domain_status: updated.customDomainStatus,
          custom_domain_note: updated.customDomainNote,
          updated_at: now,
          updated_by: params.updatedBy,
        },
        recordKey: `storefront_governance:${cleanSlug}`,
      });
      return updated;
    });
  }

  assertStorageFallbackAllowed("storefront_governance");
  const now = new Date().toISOString();
  return mutateEnterprise((state) => {
    const prev = state.storefrontGovernance[cleanSlug] ?? {
      slug: cleanSlug,
      userId: params.userId,
      frozen: false,
      freezeReason: "",
      trustApproved: null,
      customDomainStatus: "unconfigured" as const,
      customDomainNote: "",
      updatedAt: now,
    };
    const updated: StorefrontGovernanceRecord = {
      ...prev,
      userId: params.userId,
      ...(params.frozen !== undefined ? { frozen: params.frozen } : {}),
      ...(params.freezeReason !== undefined ? { freezeReason: params.freezeReason } : {}),
      ...(params.trustApproved !== undefined ? { trustApproved: params.trustApproved } : {}),
      ...(params.customDomainStatus !== undefined
        ? { customDomainStatus: params.customDomainStatus }
        : {}),
      ...(params.customDomainNote !== undefined
        ? { customDomainNote: params.customDomainNote }
        : {}),
      updatedAt: now,
      updatedBy: params.updatedBy,
    };
    state.storefrontGovernance[cleanSlug] = updated;
    return updated;
  });
}

// ── Audit Diff Persistence ───────────────────────────────────────────────────

export async function appendEnterpriseAuditDiff(
  entry: Omit<EnterpriseAuditDiffEntry, "id" | "created_at">,
): Promise<EnterpriseAuditDiffEntry> {
  const full: EnterpriseAuditDiffEntry = {
    ...entry,
    id: `aud_${crypto.randomUUID()}`,
    created_at: new Date().toISOString(),
  };

  if (await isPgTableAvailable("admin_audit_log")) {
    const admin = getRawSupabaseServiceClient()!;
    const extRes = await admin.from("admin_audit_log").insert({
      admin_id: full.admin_id,
      action: full.action,
      target_type: full.target_type,
      target_id: full.target_id,
      details: full.details.slice(0, 1000),
      before_state: full.before_state ?? null,
      after_state: full.after_state ?? null,
      impersonated_user_id: full.impersonated_user_id ?? null,
      severity: full.severity,
      ip_address: full.ip_address || "",
    });
    if (!extRes.error) return full;
    const baseRes = await admin.from("admin_audit_log").insert({
      admin_id: full.admin_id,
      action: full.action,
      target_type: full.target_type,
      target_id: full.target_id,
      details: full.details.slice(0, 1000),
    });
    if (!baseRes.error) return full;
  }

  assertStorageFallbackAllowed("admin_audit_log");
  await mutateEnterprise((state) => {
    state.auditDiffs = [full, ...state.auditDiffs].slice(0, 3000);
  });
  return full;
}

export async function getEnterpriseAuditDiffs(): Promise<EnterpriseAuditDiffEntry[]> {
  if (await isPgTableAvailable("admin_audit_log")) {
    const admin = getRawSupabaseServiceClient()!;
    const { data, error } = await admin
      .from("admin_audit_log")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(500);
    if (!error && data) {
      return data.map((r) => ({
        id: String(r.id),
        admin_id: String(r.admin_id),
        admin_email: r.admin_email ? String(r.admin_email) : undefined,
        action: String(r.action),
        target_type: String(r.target_type || ""),
        target_id: String(r.target_id || ""),
        details: String(r.details || ""),
        before_state: (r.before_state as Record<string, unknown> | null) ?? null,
        after_state: (r.after_state as Record<string, unknown> | null) ?? null,
        impersonated_user_id: r.impersonated_user_id ? String(r.impersonated_user_id) : null,
        ip_address: r.ip_address ? String(r.ip_address) : undefined,
        severity: (r.severity as EnterpriseAuditDiffEntry["severity"]) || "standard",
        created_at: String(r.created_at),
      }));
    }
  }
  assertStorageFallbackAllowed("admin_audit_log");
  const state = await readEnterpriseState();
  return state.auditDiffs;
}

// ── Storage-to-PostgreSQL Backfill Importer ──────────────────────────────────

const BACKFILL_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function backfillTenantsToPostgres(snapshot: {
  storefronts: Array<{ userId: string } & Record<string, unknown>>;
  settingsWorkspaces: Record<string, unknown>;
  ordersWorkspaces: Record<string, unknown>;
  paymentWorkspaces: Record<string, unknown>;
  catalogWorkspaces: Record<string, unknown>;
  channels: Array<{ userId: string } & Record<string, unknown>>;
}): Promise<{ available: boolean; syncedRows: number; skippedReason?: string }> {
  const probe = await probePgTable("tenant_workspaces", true);
  if (!probe.ok) {
    const isSchemaCacheStale =
      probe.errorCode === "PGRST205" ||
      (probe.errorMessage || "").toLowerCase().includes("schema cache");
    const host = getResolvedSupabaseHost();
    const skippedReason = isSchemaCacheStale
      ? `Supabase PostgREST schema cache on ${host} has not reloaded yet for tenant_workspaces (${probe.errorCode || "PGRST205"}). Run \`NOTIFY pgrst, 'reload schema';\` in Supabase SQL Editor, wait 5 seconds, and try again.`
      : probe.errorMessage
        ? `PostgreSQL table tenant_workspaces on ${host} unavailable (${probe.errorCode || `HTTP ${probe.httpStatus || "error"}`}: ${probe.errorMessage}).`
        : `PostgreSQL table tenant_workspaces has not been created yet on ${host}. Apply the Enterprise Schema SQL first.`;
    return {
      available: false,
      syncedRows: 0,
      skippedReason,
    };
  }
  missingPgTableCache.clear();
  resetPgProbeCache();
  const admin = getRawSupabaseServiceClient()!;
  const now = new Date().toISOString();
  const deduped = new Map<
    string,
    { user_id: string; domain: string; payload: unknown; updated_at: string }
  >();

  const putRow = (uid: string, domain: string, payload: unknown) => {
    if (!uid || !BACKFILL_UUID_RE.test(uid)) return;
    deduped.set(`${uid}:${domain}`, {
      user_id: uid,
      domain,
      payload,
      updated_at: now,
    });
  };

  for (const sf of snapshot.storefronts) {
    putRow(sf.userId, "storefront", sf);
  }
  for (const [uid, val] of Object.entries(snapshot.settingsWorkspaces)) {
    putRow(uid, "settings", val);
  }
  for (const [uid, val] of Object.entries(snapshot.ordersWorkspaces)) {
    putRow(uid, "orders", val);
  }
  for (const [uid, val] of Object.entries(snapshot.paymentWorkspaces)) {
    putRow(uid, "payments", val);
  }
  for (const [uid, val] of Object.entries(snapshot.catalogWorkspaces)) {
    putRow(uid, "catalog", val);
  }
  // Group multi-platform channels per merchant so (user_id, domain) is unique per upsert batch
  const channelsByUser = new Map<string, Array<{ userId: string } & Record<string, unknown>>>();
  for (const ch of snapshot.channels) {
    if (!ch.userId || !BACKFILL_UUID_RE.test(ch.userId)) continue;
    const list = channelsByUser.get(ch.userId) ?? [];
    list.push(ch);
    channelsByUser.set(ch.userId, list);
  }
  for (const [uid, items] of channelsByUser.entries()) {
    putRow(uid, "channels", { userId: uid, items });
  }

  const rows = [...deduped.values()];

  // Upsert in batches of 100
  let syncedRows = 0;
  let lastBatchError = "";
  for (let i = 0; i < rows.length; i += 100) {
    const batch = rows.slice(i, i + 100);
    const { error } = await admin.from("tenant_workspaces").upsert(batch, {
      onConflict: "user_id,domain",
    });
    if (!error) {
      syncedRows += batch.length;
    } else if (!lastBatchError) {
      lastBatchError = error.message || error.details || error.code || "Batch upsert error";
    }
  }

  if (lastBatchError && syncedRows === 0 && rows.length > 0) {
    return {
      available: false,
      syncedRows: 0,
      skippedReason: `Sync failed while writing to tenant_workspaces: ${lastBatchError}`,
    };
  }

  return { available: true, syncedRows };
}
