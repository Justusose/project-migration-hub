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

export const ENTERPRISE_POSTGRES_SCHEMA_SQL = `-- Selliboo Enterprise Control Plane PostgreSQL Schema
-- Run in Supabase SQL Editor or Lovable Database Migration Runner

CREATE TABLE IF NOT EXISTS public.tenant_workspaces (
  user_id uuid NOT NULL,
  domain text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, domain)
);
CREATE INDEX IF NOT EXISTS tenant_workspaces_domain_idx ON public.tenant_workspaces (domain, updated_at DESC);

CREATE TABLE IF NOT EXISTS public.platform_plans (
  id text PRIMARY KEY,
  name text NOT NULL,
  price integer NOT NULL DEFAULT 0,
  ad_days integer NOT NULL DEFAULT 0,
  monthly_credits integer NOT NULL DEFAULT 250,
  tagline text NOT NULL DEFAULT '',
  audience text NOT NULL DEFAULT '',
  seats text NOT NULL DEFAULT '',
  channels_summary text NOT NULL DEFAULT '',
  features jsonb NOT NULL DEFAULT '[]'::jsonb,
  topup_packs jsonb NOT NULL DEFAULT '[]'::jsonb,
  promos jsonb NOT NULL DEFAULT '[]'::jsonb,
  highlight boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.platform_settings (
  id text PRIMARY KEY DEFAULT 'global',
  maintenance_mode boolean NOT NULL DEFAULT false,
  maintenance_message text NOT NULL DEFAULT '',
  disable_new_signups boolean NOT NULL DEFAULT false,
  pause_ai_auto_replies boolean NOT NULL DEFAULT false,
  pause_social_publishing boolean NOT NULL DEFAULT false,
  pause_paystack_checkouts boolean NOT NULL DEFAULT false,
  whatsapp_webhooks_enabled boolean NOT NULL DEFAULT true,
  meta_webhooks_enabled boolean NOT NULL DEFAULT true,
  tiktok_webhooks_enabled boolean NOT NULL DEFAULT true,
  default_platform_fee_percent numeric(5,2) NOT NULL DEFAULT 2.00,
  min_platform_fee_ngn integer NOT NULL DEFAULT 50,
  max_platform_fee_ngn integer NOT NULL DEFAULT 5000,
  custom_fee_overrides jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by text DEFAULT ''
);

CREATE TABLE IF NOT EXISTS public.credit_ledger (
  id text PRIMARY KEY,
  user_id text NOT NULL,
  delta integer NOT NULL,
  balance_after integer NOT NULL,
  kind text NOT NULL,
  reason text NOT NULL DEFAULT '',
  actor_id text NOT NULL,
  actor_email text DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS credit_ledger_user_idx ON public.credit_ledger (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.merchant_appeals (
  id text PRIMARY KEY,
  user_id text NOT NULL,
  merchant_name text NOT NULL DEFAULT '',
  merchant_email text NOT NULL DEFAULT '',
  suspension_reason text NOT NULL DEFAULT '',
  appeal_message text NOT NULL,
  status text NOT NULL DEFAULT 'open',
  resolution_notes text NOT NULL DEFAULT '',
  resolved_by text DEFAULT '',
  resolved_by_email text DEFAULT '',
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS merchant_appeals_status_idx ON public.merchant_appeals (status, created_at DESC);

CREATE TABLE IF NOT EXISTS public.platform_broadcasts (
  id text PRIMARY KEY,
  title text NOT NULL,
  body text NOT NULL,
  severity text NOT NULL DEFAULT 'info',
  target_plan text NOT NULL DEFAULT 'all',
  target_status text NOT NULL DEFAULT 'all',
  target_user_id text,
  dismissible boolean NOT NULL DEFAULT true,
  active boolean NOT NULL DEFAULT true,
  expires_at timestamptz,
  created_by text NOT NULL,
  created_by_email text DEFAULT '',
  dismissed_by jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.webhook_events (
  id text PRIMARY KEY,
  provider text NOT NULL,
  event_type text NOT NULL,
  tenant_user_id text,
  tenant_slug text,
  status text NOT NULL,
  http_status integer NOT NULL DEFAULT 200,
  payload_summary text NOT NULL DEFAULT '',
  raw_payload text NOT NULL DEFAULT '',
  error_message text DEFAULT '',
  replay_count integer NOT NULL DEFAULT 0,
  last_replayed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS webhook_events_created_idx ON public.webhook_events (created_at DESC);

CREATE TABLE IF NOT EXISTS public.impersonation_sessions (
  id text PRIMARY KEY,
  token_hash text NOT NULL,
  admin_id text NOT NULL,
  admin_email text NOT NULL DEFAULT '',
  target_user_id text NOT NULL,
  target_email text NOT NULL DEFAULT '',
  target_business_name text NOT NULL DEFAULT '',
  reason text NOT NULL DEFAULT '',
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.storefront_governance (
  slug text PRIMARY KEY,
  user_id text NOT NULL,
  frozen boolean NOT NULL DEFAULT false,
  freeze_reason text NOT NULL DEFAULT '',
  trust_approved boolean,
  custom_domain_status text NOT NULL DEFAULT 'unconfigured',
  custom_domain_note text NOT NULL DEFAULT '',
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by text DEFAULT ''
);

ALTER TABLE IF EXISTS public.admin_audit_log
  ADD COLUMN IF NOT EXISTS before_state jsonb,
  ADD COLUMN IF NOT EXISTS after_state jsonb,
  ADD COLUMN IF NOT EXISTS impersonated_user_id text,
  ADD COLUMN IF NOT EXISTS severity text NOT NULL DEFAULT 'standard',
  ADD COLUMN IF NOT EXISTS ip_address text DEFAULT '';

GRANT USAGE ON SCHEMA public TO service_role;
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
NOTIFY pgrst, 'reload schema';
`;

const DEFAULT_SUPABASE_URL = "https://vjmftozvmglitnkeikiz.supabase.co";
const STORAGE_BUCKET = "oja-storefronts";
const ENTERPRISE_OBJECT = "enterprise-control.json";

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

async function readEnterpriseStateDirect(): Promise<EnterpriseStateFile> {
  const admin = getRawSupabaseServiceClient();
  if (admin) {
    const { data, error } = await admin.storage.from(STORAGE_BUCKET).download(ENTERPRISE_OBJECT);
    if (!error && data) {
      const text = await data.text();
      return normalizeEnterpriseState(JSON.parse(text) as Partial<EnterpriseStateFile>);
    }
    if (error) {
      return normalizeEnterpriseState({});
    }
  }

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
  enterpriseCache = null;
  const payload = JSON.stringify(state, null, 2);
  const admin = getRawSupabaseServiceClient();
  if (admin) {
    await admin.storage.getBucket(STORAGE_BUCKET).catch(() => null);
    const { error } = await admin.storage
      .from(STORAGE_BUCKET)
      .upload(ENTERPRISE_OBJECT, Buffer.from(payload, "utf8"), {
        contentType: "application/json",
        upsert: true,
      });
    if (!error) {
      enterpriseCache = { data: state, expiresAt: Date.now() + ENTERPRISE_CACHE_TTL_MS };
      return;
    }
  }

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

// Track optional Postgres enterprise tables availability safely (re-checked periodically)
const missingPgTableCache = new Map<string, number>();

async function probePgTable(
  tableName: string,
  bypassCache = false,
): Promise<{ ok: boolean; errorCode?: string; errorMessage?: string; httpStatus?: number }> {
  const admin = getRawSupabaseServiceClient();
  if (!admin) {
    return {
      ok: false,
      errorCode: "NO_SERVICE_KEY",
      errorMessage: "SUPABASE_SERVICE_ROLE_KEY is missing.",
    };
  }
  if (!bypassCache) {
    const missedAt = missingPgTableCache.get(tableName);
    if (missedAt && Date.now() - missedAt < 15_000) {
      return {
        ok: false,
        errorCode: "CACHED_MISSING",
        errorMessage: `Table ${tableName} recently failed check; retrying shortly.`,
      };
    }
  }
  // Use HTTP GET (.limit(1)) instead of HEAD (head: true) because HTTP HEAD responses strip
  // PostgREST JSON error bodies (such as PGRST205 schema cache or 42501 permission errors).
  const { error, status } = await admin.from(tableName).select("*").limit(1);
  if (error) {
    missingPgTableCache.set(tableName, Date.now());
    const detailParts = [error.message, error.details, error.hint]
      .map((s) => (typeof s === "string" ? s.trim() : ""))
      .filter(Boolean);
    const errorMessage = detailParts.join(" — ") || `PostgREST HTTP ${status || "error"}`;
    return {
      ok: false,
      ...(error.code ? { errorCode: error.code } : {}),
      ...(status ? { httpStatus: status } : {}),
      errorMessage,
    };
  }
  missingPgTableCache.delete(tableName);
  return { ok: true };
}

async function isPgTableAvailable(tableName: string, bypassCache = false): Promise<boolean> {
  const res = await probePgTable(tableName, bypassCache);
  return res.ok;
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
    "tenant_workspaces",
    "platform_plans",
    "platform_settings",
    "credit_ledger",
    "merchant_appeals",
    "platform_broadcasts",
    "webhook_events",
    "impersonation_sessions",
    "storefront_governance",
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
  const state = await readEnterpriseState();
  if (await isPgTableAvailable("platform_plans")) {
    const admin = getRawSupabaseServiceClient()!;
    const { data } = await admin.from("platform_plans").select("*");
    if (data && data.length >= 4) {
      const order: UnifiedPlanId[] = ["free", "starter", "growth", "pro"];
      const mapped = order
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
        }));
      if (mapped.length === 4) {
        const first = data[0];
        return {
          plans: mapped,
          topupPacks:
            Array.isArray(first?.topup_packs) && first.topup_packs.length > 0
              ? (first.topup_packs as PlatformTopupPackSpec[])
              : state.plansConfig.topupPacks,
          promos: Array.isArray(first?.promos)
            ? (first.promos as PlatformSubscriptionPromo[])
            : state.plansConfig.promos,
          updatedAt: String(first?.updated_at || state.plansConfig.updatedAt),
        };
      }
    }
  }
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
  const next = await mutateEnterprise((state) => {
    state.plansConfig = {
      plans: params.plans ?? state.plansConfig.plans,
      topupPacks: params.topupPacks ?? state.plansConfig.topupPacks,
      promos: params.promos ?? state.plansConfig.promos,
      updatedAt: now,
      updatedBy: params.updatedBy,
    };
    return state.plansConfig;
  });

  if (await isPgTableAvailable("platform_plans")) {
    const admin = getRawSupabaseServiceClient()!;
    for (const p of next.plans) {
      await admin.from("platform_plans").upsert({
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
        updated_at: now,
      });
    }
  }
  return next;
}

// ── Global Settings & Kill Switches ──────────────────────────────────────────

export async function getPlatformGlobalSettings(): Promise<PlatformGlobalSettings> {
  const state = await readEnterpriseState();
  if (await isPgTableAvailable("platform_settings")) {
    const admin = getRawSupabaseServiceClient()!;
    const { data } = await admin
      .from("platform_settings")
      .select("*")
      .eq("id", "global")
      .maybeSingle();
    if (data) {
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
        customFeeOverrides:
          data.custom_fee_overrides && typeof data.custom_fee_overrides === "object"
            ? (data.custom_fee_overrides as Record<string, number>)
            : {},
        updatedAt: String(data.updated_at || new Date().toISOString()),
        updatedBy: data.updated_by ? String(data.updated_by) : undefined,
      };
    }
  }
  return state.globalSettings;
}

export async function updatePlatformGlobalSettings(
  patch: Partial<Omit<PlatformGlobalSettings, "updatedAt" | "updatedBy">>,
  updatedBy: string,
): Promise<PlatformGlobalSettings> {
  const now = new Date().toISOString();
  const next = await mutateEnterprise((state) => {
    state.globalSettings = {
      ...state.globalSettings,
      ...patch,
      updatedAt: now,
      updatedBy,
    };
    return state.globalSettings;
  });

  if (await isPgTableAvailable("platform_settings")) {
    const admin = getRawSupabaseServiceClient()!;
    await admin.from("platform_settings").upsert({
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
    });
  }

  return next;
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

  await mutateEnterprise((state) => {
    state.creditLedger = [full, ...state.creditLedger].slice(0, 2000);
  });

  if (await isPgTableAvailable("credit_ledger")) {
    const admin = getRawSupabaseServiceClient()!;
    await admin.from("credit_ledger").insert({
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
  }
  return full;
}

export async function getCreditLedgerForUser(
  userId: string,
  limit = 50,
): Promise<CreditLedgerEntry[]> {
  if (await isPgTableAvailable("credit_ledger")) {
    const admin = getRawSupabaseServiceClient()!;
    const { data } = await admin
      .from("credit_ledger")
      .select("*")
      .eq("user_id", userId)
      .order("created_at", { ascending: false })
      .limit(limit);
    if (data && data.length > 0) {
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

  await mutateEnterprise((state) => {
    state.appeals = [record, ...state.appeals].slice(0, 1000);
  });

  if (await isPgTableAvailable("merchant_appeals")) {
    const admin = getRawSupabaseServiceClient()!;
    await admin.from("merchant_appeals").insert({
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
  }
  return record;
}

export async function listMerchantAppeals(userId?: string): Promise<MerchantAppealRecord[]> {
  if (await isPgTableAvailable("merchant_appeals")) {
    const admin = getRawSupabaseServiceClient()!;
    let q = admin.from("merchant_appeals").select("*").order("created_at", { ascending: false });
    if (userId) q = q.eq("user_id", userId);
    const { data } = await q.limit(500);
    if (data && data.length > 0) {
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
  const now = new Date().toISOString();
  const updated = await mutateEnterprise((state) => {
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

  if (updated && (await isPgTableAvailable("merchant_appeals"))) {
    const admin = getRawSupabaseServiceClient()!;
    await admin
      .from("merchant_appeals")
      .update({
        status: updated.status,
        resolution_notes: updated.resolutionNotes,
        resolved_by: updated.resolvedBy,
        resolved_by_email: updated.resolvedByEmail,
        resolved_at: now,
        updated_at: now,
      })
      .eq("id", params.id);
  }
  return updated;
}

// ── Platform Broadcasts ──────────────────────────────────────────────────────

export async function listPlatformBroadcasts(): Promise<PlatformBroadcastRecord[]> {
  if (await isPgTableAvailable("platform_broadcasts")) {
    const admin = getRawSupabaseServiceClient()!;
    const { data } = await admin
      .from("platform_broadcasts")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(200);
    if (data && data.length > 0) {
      return data.map((r) => ({
        id: String(r.id),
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
        dismissedBy: Array.isArray(r.dismissed_by) ? r.dismissed_by.map(String) : [],
        createdAt: String(r.created_at),
        updatedAt: String(r.updated_at),
      }));
    }
  }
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

  await mutateEnterprise((state) => {
    state.broadcasts = [record, ...state.broadcasts].slice(0, 200);
  });

  if (await isPgTableAvailable("platform_broadcasts")) {
    const admin = getRawSupabaseServiceClient()!;
    await admin.from("platform_broadcasts").insert({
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
  }
  return record;
}

export async function updatePlatformBroadcast(
  id: string,
  patch: { active?: boolean | undefined },
): Promise<PlatformBroadcastRecord | null> {
  const now = new Date().toISOString();
  const next = await mutateEnterprise((state) => {
    const idx = state.broadcasts.findIndex((b) => b.id === id);
    if (idx === -1) return null;
    state.broadcasts[idx] = {
      ...state.broadcasts[idx]!,
      ...(patch.active !== undefined ? { active: patch.active } : {}),
      updatedAt: now,
    };
    return state.broadcasts[idx]!;
  });

  if (next && (await isPgTableAvailable("platform_broadcasts"))) {
    const admin = getRawSupabaseServiceClient()!;
    await admin
      .from("platform_broadcasts")
      .update({ active: next.active, updated_at: now })
      .eq("id", id);
  }
  return next;
}

export async function dismissBroadcastForUser(broadcastId: string, userId: string): Promise<void> {
  const updated = await mutateEnterprise((state) => {
    const b = state.broadcasts.find((x) => x.id === broadcastId);
    if (!b) return null;
    if (!b.dismissedBy.includes(userId)) {
      b.dismissedBy = [...b.dismissedBy, userId].slice(-5000);
      b.updatedAt = new Date().toISOString();
    }
    return b;
  });

  if (updated && (await isPgTableAvailable("platform_broadcasts"))) {
    const admin = getRawSupabaseServiceClient()!;
    await admin
      .from("platform_broadcasts")
      .update({ dismissed_by: updated.dismissedBy, updated_at: updated.updatedAt })
      .eq("id", broadcastId);
  }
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

  await mutateEnterprise((state) => {
    state.webhooks = [record, ...state.webhooks].slice(0, 1000);
  });

  if (await isPgTableAvailable("webhook_events")) {
    const admin = getRawSupabaseServiceClient()!;
    await admin.from("webhook_events").insert({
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
      replay_count: 0,
      created_at: record.createdAt,
    });
  }
  return record;
}

export async function listWebhookEvents(limit = 300): Promise<WebhookEventRecord[]> {
  if (await isPgTableAvailable("webhook_events")) {
    const admin = getRawSupabaseServiceClient()!;
    const { data } = await admin
      .from("webhook_events")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(limit);
    if (data && data.length > 0) {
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
        createdAt: String(r.created_at),
      }));
    }
  }
  const state = await readEnterpriseState();
  return state.webhooks.slice(0, limit);
}

export async function getWebhookEventById(id: string): Promise<WebhookEventRecord | null> {
  const list = await listWebhookEvents(1000);
  return list.find((w) => w.id === id) ?? null;
}

export async function markWebhookEventReplayed(
  id: string,
  status: "ok" | "failed",
  httpStatus: number,
  errorMessage?: string,
): Promise<WebhookEventRecord | null> {
  const now = new Date().toISOString();
  const next = await mutateEnterprise((state) => {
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

  if (next && (await isPgTableAvailable("webhook_events"))) {
    const admin = getRawSupabaseServiceClient()!;
    await admin
      .from("webhook_events")
      .update({
        status: next.status,
        http_status: next.httpStatus,
        error_message: next.errorMessage ?? "",
        replay_count: next.replayCount,
        last_replayed_at: now,
      })
      .eq("id", id);
  }
  return next;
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
  durationMinutes?: number | undefined;
}): Promise<{ token: string; session: ImpersonationSessionRecord }> {
  const minutes = Math.min(60, Math.max(5, Math.round(params.durationMinutes ?? 30)));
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
    expiresAt,
    createdAt: new Date(nowMs).toISOString(),
  };

  await mutateEnterprise((state) => {
    state.impersonations = [session, ...state.impersonations].slice(0, 500);
  });

  if (await isPgTableAvailable("impersonation_sessions")) {
    const admin = getRawSupabaseServiceClient()!;
    await admin.from("impersonation_sessions").insert({
      id: session.id,
      token_hash: session.tokenHash,
      admin_id: session.adminId,
      admin_email: session.adminEmail,
      target_user_id: session.targetUserId,
      target_email: session.targetEmail,
      target_business_name: session.targetBusinessName,
      reason: session.reason,
      expires_at: session.expiresAt,
      created_at: session.createdAt,
    });
  }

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
  const state = await readEnterpriseState();
  let rec = state.impersonations.find((s) => s.id === parsed.sid);

  if (!rec && (await isPgTableAvailable("impersonation_sessions"))) {
    const admin = getRawSupabaseServiceClient()!;
    const { data } = await admin
      .from("impersonation_sessions")
      .select("*")
      .eq("id", parsed.sid)
      .maybeSingle();
    if (data) {
      rec = {
        id: String(data.id),
        tokenHash: String(data.token_hash),
        adminId: String(data.admin_id),
        adminEmail: String(data.admin_email || ""),
        targetUserId: String(data.target_user_id),
        targetEmail: String(data.target_email || ""),
        targetBusinessName: String(data.target_business_name || ""),
        reason: String(data.reason || ""),
        expiresAt: String(data.expires_at),
        revokedAt: data.revoked_at ? String(data.revoked_at) : undefined,
        createdAt: String(data.created_at),
      };
    }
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
  const revoked = await mutateEnterprise((state) => {
    const idx = state.impersonations.findIndex(
      (s) => s.id === sessionId && (!adminId || s.adminId === adminId),
    );
    if (idx === -1) return false;
    state.impersonations[idx] = { ...state.impersonations[idx]!, revokedAt: now };
    return true;
  });

  if (await isPgTableAvailable("impersonation_sessions")) {
    const admin = getRawSupabaseServiceClient()!;
    await admin.from("impersonation_sessions").update({ revoked_at: now }).eq("id", sessionId);
  }
  return revoked;
}

// ── Storefront Governance & Domain Verification ──────────────────────────────

export async function getAllStorefrontGovernance(): Promise<
  Record<string, StorefrontGovernanceRecord>
> {
  if (await isPgTableAvailable("storefront_governance")) {
    const admin = getRawSupabaseServiceClient()!;
    const { data } = await admin.from("storefront_governance").select("*");
    if (data && data.length > 0) {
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
  const state = await readEnterpriseState();
  return state.storefrontGovernance;
}

export async function getStorefrontGovernanceBySlug(
  slug: string,
): Promise<StorefrontGovernanceRecord | null> {
  const clean = slug.trim().toLowerCase();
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
  const now = new Date().toISOString();
  const next = await mutateEnterprise((state) => {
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

  if (await isPgTableAvailable("storefront_governance")) {
    const admin = getRawSupabaseServiceClient()!;
    await admin.from("storefront_governance").upsert({
      slug: next.slug,
      user_id: next.userId,
      frozen: next.frozen,
      freeze_reason: next.freezeReason,
      trust_approved: next.trustApproved,
      custom_domain_status: next.customDomainStatus,
      custom_domain_note: next.customDomainNote,
      updated_at: now,
      updated_by: params.updatedBy,
    });
  }
  return next;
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

  await mutateEnterprise((state) => {
    state.auditDiffs = [full, ...state.auditDiffs].slice(0, 3000);
  });

  const admin = getRawSupabaseServiceClient();
  if (admin) {
    // Try extended columns first, fall back to base admin_audit_log columns cleanly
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
    if (extRes.error) {
      await admin
        .from("admin_audit_log")
        .insert({
          admin_id: full.admin_id,
          action: full.action,
          target_type: full.target_type,
          target_id: full.target_id,
          details: full.details.slice(0, 1000),
        })
        .then(
          () => undefined,
          () => undefined,
        );
    }
  }
  return full;
}

export async function getEnterpriseAuditDiffs(): Promise<EnterpriseAuditDiffEntry[]> {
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
