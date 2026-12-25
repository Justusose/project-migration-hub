import crypto from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { Database } from "../integrations/supabase/types";
import { adDaysAllowance, countByPlan } from "../lib/admin-metrics";
import { getUnifiedPlanSpec, normalizePlanId, type UnifiedPlanId } from "../lib/plans";
import {
  UnifiedPlanIdSchema,
  type ChannelHealthStatus,
  type OrderPipelineRecord,
  type OrderPipelineStage,
  type PaymentRecord,
} from "../lib/storefront-types";
import { computeSettlementStatus, isConfirmedSettlementStatus } from "../lib/payments-ledger";
import { redactWebhookAuditPayload, type WebhookJobStatus } from "../lib/webhook-security";
import { remainingRefundableAmount, validateRefundRequest } from "../lib/refunds";
import { recordMerchantSecurityNotification } from "./mfa-assurance.server";
import {
  WebhookDurabilityError,
  drainWebhookQueue,
  getWebhookReliabilityMetrics,
  getWebhookStorageDiagnostics,
  listRedactedWebhookDeadLetters,
  listRedactedWebhookJobAttempts,
  listRedactedWebhookQueueJobs,
  purgeExpiredWebhookPayloads,
  recoverStuckWebhookJobs,
  replayVerifiedWebhookJob,
} from "./webhook-reliability.server";
import {
  appendEnterpriseAuditDiff,
  appendCreditLedgerEntry,
  createImpersonationSession,
  createPlatformBroadcast,
  getAllStorefrontGovernance,
  getCreditLedgerForUser,
  getEnterpriseAuditDiffs,
  getPlatformGlobalSettings,
  getPlatformPlansConfig,
  listMerchantAppeals,
  listPlatformBroadcasts,
  listWebhookEvents,
  resolveMerchantAppeal,
  revokeImpersonationSession,
  revokeAllImpersonationSessionsForAdmin,
  savePlatformPlansConfig,
  setStorefrontGovernance,
  updatePlatformBroadcast,
  updatePlatformGlobalSettings,
  type EnterpriseAuditDiffEntry,
} from "./enterprise-store.server";
import { SELLIBOO_FULL_POSTGRES_SCHEMA_SQL } from "./postgres-schema.server";
import {
  getFullEnterpriseDatabaseReadiness,
  migrateLegacyStorageToPostgres,
  verifyLegacyStorageMigration,
} from "./storage-to-postgres-migration.server";
import {
  adminAdjustMerchantCredits,
  adminDeleteStoreCatalogProduct,
  adminDeleteStoreOrder,
  adminGetDailyAnalyticsSummary,
  adminGetMerchantFullSnapshot,
  adminMarkBillingInvoicePaid,
  adminUpdateOrderPaymentStatus,
  adminUpdateStoreCatalogProduct,
  adminUpdateStoreOrderStatus,
  adminUpdateStorefrontSettings,
  appendAdminAuditFallback,
  deleteAllTenantData,
  getAdminAuditFallback,
  getAllTenantStoreDataSnapshot,
  getAllWorkspaceControlsLocal,
  getSupabaseAdminClient,
  getTenantFullExportData,
  getTenantPaymentsWorkspace,
  invalidateWorkspaceControlCache,
  isPersistentStorageConfigured,
  isWorkspaceSuspended,
  setWorkspaceControlLocal,
  type StoredAdminAuditEntry,
  type StoredWorkspaceControlSnapshot,
} from "./storefront-store.server";
import {
  addTikTokUrlProperty,
  getTikTokMessagingWebhook,
  getTikTokRuntimeConfig,
  isTikTokMessagingEnabled,
  isTikTokOAuthConfigured,
  listTikTokUrlProperties,
  normalizeTikTokPropertyDomain,
  registerTikTokMessagingWebhook,
  tiktokWebhookCallbackUrl,
  verifyTikTokUrlProperty,
} from "./tiktok.server";
import { handleAdminWorkspaceRecords } from "./admin-records.server";
import {
  hasPermission,
  IMPERSONATION_MAX_MINUTES,
  IMPERSONATION_PURPOSES,
  IMPERSONATION_SCOPES,
  legacyRole,
  permissionsForRole,
  requiredPermissionFor,
  STAFF_ROLES,
  type Permission,
  type StaffRole,
} from "../lib/admin-permissions";
import {
  AdminAuthorizationUnavailableError,
  acceptStaffInvite,
  createStaffInvite,
  getActiveStaffRecord,
  getStaffRecord,
  listOpenInvites,
  listStaff,
  readTokenAssurance,
  revokeStaffInvite,
  setStaffStatus,
  type PlatformStaffRecord,
} from "./platform-staff.server";

export type AdminRole = "admin" | "moderator";

export interface AdminActor {
  userId: string;
  email: string;
  /** Legacy two-level role: only Super Admins are "admin". */
  role: AdminRole;
  staffRole: StaffRole;
  permissions: Permission[];
  emergency: boolean;
}

export type AdminDenial = "MFA_REQUIRED" | "ADMIN_AUTHZ_UNAVAILABLE" | null;

export interface AdminRouteDeps {
  verifySupabaseUser: (
    request: Request,
  ) => Promise<{ id: string; email?: string | undefined } | null>;
  getUserScopedSupabaseClient: (request: Request) => SupabaseClient<Database> | null;
  jsonResponse: (data: unknown, status?: number) => Response;
  checkTenantChannelsHealth: (
    userId: string,
    platform?: "whatsapp" | "instagram" | "facebook" | "tiktok",
  ) => Promise<{ channels: unknown; results: Record<string, ChannelHealthStatus> }>;
  disconnectTenantChannel: (
    userId: string,
    channel: "whatsapp" | "instagram" | "facebook" | "tiktok",
  ) => Promise<unknown>;
  replayWebhookEvent?: (
    webhookId: string,
  ) => Promise<{ ok: boolean; httpStatus: number; detail: string }>;
}

function getRequestIp(request?: Request): string {
  if (!request) return "";
  const fwd = request.headers.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0]?.trim() || "";
  return request.headers.get("x-real-ip")?.trim() || "";
}

/**
 * Resolve the caller's privileged identity. The only source of truth is an
 * active `platform_staff` row read fresh on every request, and the session must
 * be MFA-verified (aal2). Any failure to verify denies access (fail closed).
 */
export async function resolveAdminActor(
  request: Request,
  deps: Pick<AdminRouteDeps, "verifySupabaseUser">,
): Promise<{
  user: { id: string; email: string } | null;
  actor: AdminActor | null;
  denial: AdminDenial;
  staffRole: StaffRole | null;
}> {
  const user = await deps.verifySupabaseUser(request);
  if (!user) return { user: null, actor: null, denial: null, staffRole: null };
  const email = (user.email || "").trim();
  const base = { id: user.id, email };
  let staff: PlatformStaffRecord | null;
  try {
    staff = await getActiveStaffRecord(user.id);
  } catch {
    return { user: base, actor: null, denial: "ADMIN_AUTHZ_UNAVAILABLE", staffRole: null };
  }
  if (!staff) return { user: base, actor: null, denial: null, staffRole: null };
  if (readTokenAssurance(request).aal !== "aal2") {
    return { user: base, actor: null, denial: "MFA_REQUIRED", staffRole: staff.role };
  }
  return {
    user: base,
    actor: {
      userId: user.id,
      email: email || staff.email,
      role: legacyRole(staff.role),
      staffRole: staff.role,
      permissions: permissionsForRole(staff.role),
      emergency: Boolean(staff.emergencyExpiresAt),
    },
    denial: null,
    staffRole: staff.role,
  };
}

/** Super Admins (active or not) are never impersonation or deletion targets. Fails closed. */
async function isTargetUserSuperAdmin(userId: string, _email: string): Promise<boolean> {
  try {
    const rec = await getStaffRecord(userId);
    return rec?.role === "super_admin" && rec.status !== "revoked";
  } catch {
    return true;
  }
}

async function writeAdminAudit(
  actor: AdminActor,
  action: string,
  targetType: string,
  targetId: string,
  details = "",
  opts?: {
    beforeState?: Record<string, unknown> | null | undefined;
    afterState?: Record<string, unknown> | null | undefined;
    impersonatedUserId?: string | null | undefined;
    severity?: "standard" | "high" | "critical" | undefined;
    request?: Request | undefined;
  },
): Promise<void> {
  const sev = opts?.severity ?? "standard";
  if (
    opts?.beforeState !== undefined ||
    opts?.afterState !== undefined ||
    sev !== "standard" ||
    opts?.impersonatedUserId
  ) {
    await appendEnterpriseAuditDiff({
      admin_id: actor.userId,
      admin_email: actor.email || undefined,
      action,
      target_type: targetType,
      target_id: targetId,
      details: details.slice(0, 1000),
      before_state: opts?.beforeState ?? null,
      after_state: opts?.afterState ?? null,
      impersonated_user_id: opts?.impersonatedUserId ?? null,
      severity: sev,
      ip_address: getRequestIp(opts?.request),
    });
    return;
  }

  const entry: StoredAdminAuditEntry = {
    id: `aud_${crypto.randomUUID()}`,
    admin_id: actor.userId,
    admin_email: actor.email || undefined,
    action,
    target_type: targetType,
    target_id: targetId,
    details: details.slice(0, 1000),
    created_at: new Date().toISOString(),
  };

  const adminClient = getSupabaseAdminClient();
  if (adminClient) {
    try {
      const { error } = await adminClient.from("admin_audit_log").insert({
        admin_id: actor.userId,
        action,
        target_type: targetType,
        target_id: targetId,
        details: entry.details,
      });
      if (!error) return;
    } catch {
      // Fall through to local fallback audit log
    }
  }

  await appendAdminAuditFallback(entry);
}

interface AuthDirectoryUser {
  id: string;
  email: string;
  created_at: string;
  last_sign_in_at: string | null;
}

async function fetchAdminAuthUsersMap(): Promise<Map<string, AuthDirectoryUser>> {
  const map = new Map<string, AuthDirectoryUser>();
  const adminClient = getSupabaseAdminClient();
  if (!adminClient) return map;

  try {
    let page = 1;
    const perPage = 1000;
    while (page <= 25) {
      const { data, error } = await adminClient.auth.admin.listUsers({ page, perPage });
      if (error || !data?.users) break;
      for (const u of data.users) {
        map.set(u.id, {
          id: u.id,
          email: u.email || "",
          created_at: u.created_at || new Date().toISOString(),
          last_sign_in_at: u.last_sign_in_at ?? null,
        });
      }
      if (data.users.length < perPage) return map;
      page += 1;
    }
    if (map.size > 0) return map;
  } catch {
    // Fall back to RPC admin_list_users
  }

  try {
    const { data } = await adminClient.rpc("admin_list_users");
    for (const u of data ?? []) {
      map.set(u.id, {
        id: u.id,
        email: u.email || "",
        created_at: u.created_at || new Date().toISOString(),
        last_sign_in_at: u.last_sign_in_at ?? null,
      });
    }
  } catch {
    // Non-fatal
  }

  return map;
}

export interface UnifiedMerchantRow {
  userId: string;
  email: string;
  fullName: string;
  businessName: string;
  businessType: string;
  phone: string;
  plan: UnifiedPlanId;
  status: "active" | "suspended";
  bonusAdDays: number;
  adDaysTotal: number;
  adminNotes: string;
  messageCredits: number;
  monthlyIncludedCredits: number;
  invoicesCount: number;
  storefrontSlug: string | null;
  storefrontPublished: boolean;
  orderCount: number;
  paidSales: number;
  createdAt: string;
  lastSignInAt: string | null;
}

export interface UnifiedOrderRow {
  id: string;
  userId: string;
  merchantName: string;
  orderNumber: number;
  customerName: string;
  customerPhone: string;
  items: string;
  total: number;
  channel: string;
  status: string;
  stage: string;
  paymentStatus: string;
  source: "supabase" | "storefront_pipeline";
  createdAt: string;
}

export interface UnifiedProductRow {
  id: string;
  userId: string;
  merchantName: string;
  name: string;
  price: number;
  category: string;
  stockCount: number | null;
  visible: boolean;
  source: "supabase" | "catalog" | "storefront";
  createdAt: string;
}

export interface UnifiedChannelRow {
  id: string;
  userId: string;
  merchantName: string;
  platform: "whatsapp" | "instagram" | "facebook" | "tiktok";
  accountId: string;
  accountName: string;
  status: string;
  connectionMode: string;
  tokenExpiresAt: string | null;
  healthStatus: string | null;
  healthDetail: string | null;
  updatedAt: string;
}

export interface UnifiedLedgerItem {
  id: string;
  kind: "subscription_invoice" | "order_payment";
  userId: string;
  merchantName: string;
  merchantEmail: string;
  reference: string;
  description: string;
  planId: UnifiedPlanId | null;
  creditsAdded: number;
  orderNumber: number | null;
  customerName: string | null;
  amount: number;
  platformFee: number;
  merchantNet: number;
  status: "paid" | "pending" | "failed" | "refunded";
  settlementStatus: string;
  subaccountCode: string | null;
  date: string;
}

function getPipelineStage(rec: OrderPipelineRecord): OrderPipelineStage {
  return rec.useManualOverride && rec.manualStage ? rec.manualStage : rec.autoStage;
}

function mapStageToSupabaseOrderStatus(stage: OrderPipelineStage): string {
  if (stage === "delivered" || stage === "follow_up_due" || stage === "repeat") return "delivered";
  if (stage === "paid") return "paid";
  return "awaiting";
}

function buildOrderFromPipeline(
  userId: string,
  merchantName: string,
  rec: OrderPipelineRecord,
): UnifiedOrderRow {
  const stage = getPipelineStage(rec);
  const itemsText =
    rec.items.length > 0 ? rec.items.map((i) => `${i.qty} x ${i.name}`).join(", ") : "Order";
  const paymentStatus =
    stage === "paid" || stage === "delivered" || stage === "follow_up_due" || stage === "repeat"
      ? "paid"
      : "awaiting";
  return {
    id: rec.orderId || rec.key,
    userId,
    merchantName,
    orderNumber: rec.orderNumber ?? 0,
    customerName: rec.customerName || "Customer",
    customerPhone: rec.customerPhone || "",
    items: itemsText,
    total: rec.total || rec.subtotal || 0,
    channel: rec.channel || "Storefront",
    status: mapStageToSupabaseOrderStatus(stage),
    stage,
    paymentStatus,
    source: "storefront_pipeline",
    createdAt: rec.createdAt || rec.updatedAt,
  };
}

function paginateItems<T>(
  allItems: T[],
  reqUrl: URL,
  fallbackLimit = 500,
): {
  items: T[];
  pagination: {
    total: number;
    page: number;
    pageSize: number;
    totalPages: number;
  };
} {
  const total = allItems.length;
  const hasExplicitPage = reqUrl.searchParams.has("page") || reqUrl.searchParams.has("pageSize");
  if (!hasExplicitPage) {
    const slice = allItems.slice(0, fallbackLimit);
    return {
      items: slice,
      pagination: {
        total,
        page: 1,
        pageSize: Math.max(slice.length, 1),
        totalPages: 1,
      },
    };
  }
  const pageSize = Math.min(200, Math.max(5, Number(reqUrl.searchParams.get("pageSize") || 25)));
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(totalPages, Math.max(1, Number(reqUrl.searchParams.get("page") || 1)));
  const offset = (page - 1) * pageSize;
  return {
    items: allItems.slice(offset, offset + pageSize),
    pagination: {
      total,
      page,
      pageSize,
      totalPages,
    },
  };
}

async function loadUnifiedAdminDataset() {
  const adminClient = getSupabaseAdminClient();
  const [storeData, localControls, authUsersMap, plansConfig] = await Promise.all([
    getAllTenantStoreDataSnapshot(),
    getAllWorkspaceControlsLocal(),
    fetchAdminAuthUsersMap(),
    getPlatformPlansConfig(),
  ]);

  let dbProfiles: Array<{
    id: string;
    full_name: string;
    business_name: string;
    business_type: string;
    phone: string;
    site_domain: string;
    site_published: boolean;
    created_at: string;
  }> = [];
  let dbControls: Array<{
    user_id: string;
    plan: string;
    status: string;
    bonus_ad_days: number;
    admin_notes: string;
    updated_at: string;
  }> = [];
  let dbOrders: Array<{
    id: string;
    user_id: string;
    order_number: number;
    customer_name: string;
    items: string;
    total: number;
    channel: string;
    status: string;
    created_at: string;
  }> = [];
  let dbProducts: Array<{
    id: string;
    user_id: string;
    name: string;
    price: number;
    description: string;
    visible: boolean;
    created_at: string;
  }> = [];
  let dbChannels: Array<{
    id: string;
    user_id: string;
    platform: string;
    account_id: string;
    account_name: string;
    status: string;
    token_expires_at: string | null;
    updated_at: string;
  }> = [];

  if (adminClient) {
    const [pRes, cRes, oRes, prRes, chRes] = await Promise.all([
      adminClient
        .from("profiles")
        .select(
          "id,full_name,business_name,business_type,phone,site_domain,site_published,created_at",
        )
        .order("created_at", { ascending: false })
        .limit(10000),
      adminClient.from("workspace_controls").select("*").limit(10000),
      adminClient
        .from("orders")
        .select("id,user_id,order_number,customer_name,items,total,channel,status,created_at")
        .order("created_at", { ascending: false })
        .limit(10000),
      adminClient
        .from("products")
        .select("id,user_id,name,price,description,visible,created_at")
        .order("created_at", { ascending: false })
        .limit(10000),
      adminClient
        .from("social_connections")
        .select("id,user_id,platform,account_id,account_name,status,token_expires_at,updated_at")
        .order("updated_at", { ascending: false })
        .limit(10000),
    ]);

    dbProfiles = pRes.data ?? [];
    dbControls = cRes.data ?? [];
    dbOrders = oRes.data ?? [];
    dbProducts = prRes.data ?? [];
    dbChannels = chRes.data ?? [];
  }

  const profileMap = new Map(dbProfiles.map((p) => [p.id, p]));
  const dbControlMap = new Map(dbControls.map((c) => [c.user_id, c]));
  const storefrontByUser = new Map(storeData.storefronts.map((sf) => [sf.userId, sf]));
  const dynamicPlanMap = new Map(plansConfig.plans.map((p) => [p.id, p]));

  const allUserIds = new Set<string>([
    ...profileMap.keys(),
    ...dbControlMap.keys(),
    ...authUsersMap.keys(),
    ...Object.keys(localControls),
    ...storefrontByUser.keys(),
    ...Object.keys(storeData.settingsWorkspaces),
    ...Object.keys(storeData.ordersWorkspaces),
    ...Object.keys(storeData.catalogWorkspaces),
    ...Object.keys(storeData.paymentWorkspaces),
  ]);

  const merchantNameFor = (uid: string): string => {
    const p = profileMap.get(uid);
    if (p?.business_name) return p.business_name;
    const sf = storefrontByUser.get(uid);
    if (sf?.businessName) return sf.businessName;
    if (p?.full_name) return p.full_name;
    return authUsersMap.get(uid)?.email || "Unnamed workspace";
  };

  // Merge orders (dedupe by supabaseOrderId or (userId, orderNumber))
  const orders: UnifiedOrderRow[] = [];
  const seenDbOrderIds = new Set<string>();
  const seenOrderKeys = new Set<string>();

  for (const o of dbOrders) {
    seenDbOrderIds.add(o.id);
    seenOrderKeys.add(`${o.user_id}:${o.order_number}`);
    orders.push({
      id: o.id,
      userId: o.user_id,
      merchantName: merchantNameFor(o.user_id),
      orderNumber: o.order_number,
      customerName: o.customer_name,
      customerPhone: "",
      items: o.items,
      total: o.total,
      channel: o.channel,
      status: o.status,
      stage: o.status,
      paymentStatus: o.status === "awaiting" ? "awaiting" : "paid",
      source: "supabase",
      createdAt: o.created_at,
    });
  }

  for (const [uid, ws] of Object.entries(storeData.ordersWorkspaces)) {
    const mName = merchantNameFor(uid);
    for (const rec of Object.values(ws.records ?? {})) {
      if (rec.orderId && seenDbOrderIds.has(rec.orderId)) continue;
      if (rec.orderNumber && seenOrderKeys.has(`${uid}:${rec.orderNumber}`)) continue;
      if (rec.orderNumber) seenOrderKeys.add(`${uid}:${rec.orderNumber}`);
      orders.push(buildOrderFromPipeline(uid, mName, rec));
    }
  }

  for (const pend of storeData.pendingOrders) {
    if (seenDbOrderIds.has(pend.id)) continue;
    if (pend.orderNumber && seenOrderKeys.has(`${pend.userId}:${pend.orderNumber}`)) continue;
    seenOrderKeys.add(`${pend.userId}:${pend.orderNumber}`);
    orders.push({
      id: pend.id,
      userId: pend.userId,
      merchantName: merchantNameFor(pend.userId),
      orderNumber: pend.orderNumber,
      customerName: pend.customerName,
      customerPhone: pend.customerPhone,
      items: pend.itemsSummary,
      total: pend.total,
      channel: pend.channel || "Storefront",
      status: pend.status === "paid" ? "paid" : "awaiting",
      stage: pend.status === "paid" ? "paid" : "awaiting_payment",
      paymentStatus: pend.status,
      source: "storefront_pipeline",
      createdAt: pend.createdAt,
    });
  }

  orders.sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  // Order totals per merchant
  const orderStatsByUser = new Map<string, { count: number; sales: number }>();
  for (const o of orders) {
    const cur = orderStatsByUser.get(o.userId) ?? { count: 0, sales: 0 };
    cur.count += 1;
    if (o.status !== "awaiting" || o.paymentStatus === "paid") {
      cur.sales += o.total;
    }
    orderStatsByUser.set(o.userId, cur);
  }

  // Merge products
  const products: UnifiedProductRow[] = [];
  const seenProductKeys = new Set<string>();

  for (const pr of dbProducts) {
    seenProductKeys.add(`${pr.user_id}:${pr.id}`);
    products.push({
      id: pr.id,
      userId: pr.user_id,
      merchantName: merchantNameFor(pr.user_id),
      name: pr.name,
      price: pr.price,
      category: "",
      stockCount: null,
      visible: pr.visible,
      source: "supabase",
      createdAt: pr.created_at,
    });
  }

  for (const [uid, catWs] of Object.entries(storeData.catalogWorkspaces)) {
    const mName = merchantNameFor(uid);
    for (const cp of Object.values(catWs.products ?? {})) {
      if (cp.externalCatalogId && seenProductKeys.has(`${uid}:${cp.externalCatalogId}`)) continue;
      if (seenProductKeys.has(`${uid}:${cp.id}`)) continue;
      seenProductKeys.add(`${uid}:${cp.id}`);
      products.push({
        id: cp.id,
        userId: uid,
        merchantName: mName,
        name: cp.name,
        price: cp.price,
        category: cp.category || "",
        stockCount: typeof cp.stockCount === "number" ? cp.stockCount : null,
        visible: cp.available,
        source: "catalog",
        createdAt: cp.updatedAt || catWs.updatedAt,
      });
    }
  }

  // Merge channels
  const channels: UnifiedChannelRow[] = [];
  const seenChannelKeys = new Set<string>();

  for (const ch of storeData.channels) {
    const key = `${ch.userId}:${ch.platform}`;
    seenChannelKeys.add(key);
    channels.push({
      id: `${ch.userId}_${ch.platform}`,
      userId: ch.userId,
      merchantName: merchantNameFor(ch.userId),
      platform: ch.platform,
      accountId: ch.accountId,
      accountName: ch.accountName,
      status: ch.status,
      connectionMode: ch.connectionMode,
      tokenExpiresAt: ch.tokenExpiresAt,
      healthStatus: ch.lastHealthCheck?.status ?? null,
      healthDetail: ch.lastHealthCheck?.detail ?? null,
      updatedAt: ch.updatedAt,
    });
  }

  for (const dbCh of dbChannels) {
    const plat = dbCh.platform.toLowerCase();
    if (plat !== "whatsapp" && plat !== "instagram" && plat !== "facebook" && plat !== "tiktok") {
      continue;
    }
    const key = `${dbCh.user_id}:${plat}`;
    if (seenChannelKeys.has(key)) continue;
    seenChannelKeys.add(key);
    channels.push({
      id: dbCh.id,
      userId: dbCh.user_id,
      merchantName: merchantNameFor(dbCh.user_id),
      platform: plat,
      accountId: dbCh.account_id,
      accountName: dbCh.account_name,
      status: dbCh.status,
      connectionMode: "oauth",
      tokenExpiresAt: dbCh.token_expires_at,
      healthStatus: null,
      healthDetail: null,
      updatedAt: dbCh.updated_at,
    });
  }

  // Build merchants array
  const merchants: UnifiedMerchantRow[] = [];
  for (const uid of allUserIds) {
    const p = profileMap.get(uid);
    const dbCtrl = dbControlMap.get(uid);
    const locCtrl = localControls[uid];
    const authUser = authUsersMap.get(uid);
    const sf = storefrontByUser.get(uid);
    const settings = storeData.settingsWorkspaces[uid];

    const rawPlan = dbCtrl?.plan ?? locCtrl?.plan ?? settings?.billing.planId ?? "free";
    const plan = normalizePlanId(rawPlan);
    const status: "active" | "suspended" =
      dbCtrl?.status === "suspended" || locCtrl?.status === "suspended" ? "suspended" : "active";
    const bonusAdDays = dbCtrl?.bonus_ad_days ?? locCtrl?.bonus_ad_days ?? 0;
    const adminNotes = dbCtrl?.admin_notes ?? locCtrl?.admin_notes ?? "";
    const spec = dynamicPlanMap.get(plan) ?? getUnifiedPlanSpec(plan);
    const stats = orderStatsByUser.get(uid) ?? { count: 0, sales: 0 };

    merchants.push({
      userId: uid,
      email: authUser?.email || "",
      fullName: p?.full_name || "",
      businessName: p?.business_name || sf?.businessName || "",
      businessType: p?.business_type || sf?.businessType || "",
      phone: p?.phone || "",
      plan,
      status,
      bonusAdDays,
      adDaysTotal: adDaysAllowance({ plan, status, bonus_ad_days: bonusAdDays }),
      adminNotes,
      messageCredits: settings?.billing.messageCredits ?? spec.monthlyCredits,
      monthlyIncludedCredits: settings?.billing.monthlyIncludedCredits ?? spec.monthlyCredits,
      invoicesCount: settings?.billing.invoices.length ?? 0,
      storefrontSlug: sf?.slug ?? null,
      storefrontPublished: Boolean(sf?.published || p?.site_published),
      orderCount: stats.count,
      paidSales: stats.sales,
      createdAt:
        p?.created_at || authUser?.created_at || settings?.updatedAt || new Date().toISOString(),
      lastSignInAt: authUser?.last_sign_in_at ?? null,
    });
  }

  merchants.sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  // Build Paystack Ledger items
  const ledger: UnifiedLedgerItem[] = [];
  for (const [uid, settings] of Object.entries(storeData.settingsWorkspaces)) {
    const mName = merchantNameFor(uid);
    const mEmail = authUsersMap.get(uid)?.email || "";
    const subCode = settings.payments.subaccountCode?.trim() || null;
    for (const inv of settings.billing.invoices ?? []) {
      ledger.push({
        id: inv.id,
        kind: "subscription_invoice",
        userId: uid,
        merchantName: mName,
        merchantEmail: mEmail,
        reference: inv.reference || inv.id,
        description: inv.description,
        planId: inv.planId ? normalizePlanId(inv.planId) : null,
        creditsAdded: inv.creditsAdded ?? 0,
        orderNumber: null,
        customerName: null,
        amount: inv.amount,
        platformFee: inv.amount,
        merchantNet: 0,
        status: inv.status === "paid" ? "paid" : "pending",
        settlementStatus:
          inv.status === "paid" ? "Settled to selliboo" : "Awaiting Paystack verification",
        subaccountCode: null,
        date: inv.date,
      });
    }
    const pws = storeData.paymentWorkspaces[uid];
    for (const tx of Object.values(pws?.transactions ?? {}) as PaymentRecord[]) {
      const txStatus: UnifiedLedgerItem["status"] =
        tx.refundStatus === "refunded"
          ? "refunded"
          : tx.status === "confirmed" || tx.status === "overpaid"
            ? "paid"
            : tx.status === "expired"
              ? "failed"
              : "pending";
      const txAmount =
        tx.amountPaid > 0
          ? tx.amountPaid
          : tx.checkoutAmount > 0
            ? tx.checkoutAmount
            : tx.orderAmount;
      ledger.push({
        id: tx.key,
        kind: "order_payment",
        userId: uid,
        merchantName: mName,
        merchantEmail: mEmail,
        reference: tx.reference || tx.key,
        description: `Order #${tx.orderNumber ?? "—"} · ${tx.customerName}`,
        planId: null,
        creditsAdded: 0,
        orderNumber: tx.orderNumber ?? null,
        customerName: tx.customerName,
        amount: txAmount,
        platformFee: tx.platformFee,
        merchantNet: tx.netSettlement,
        status: txStatus,
        settlementStatus: computeSettlementStatus({
          paymentStatus: tx.status,
          explicitStatus: tx.settlementStatus,
          settlementBatchId: tx.settlementBatchId,
          settledAt: tx.settledAt,
        }),
        subaccountCode: tx.subaccountCode || subCode,
        date: tx.paidAt || tx.updatedAt || tx.createdAt,
      });
    }
  }
  for (const [uid, pws] of Object.entries(storeData.paymentWorkspaces)) {
    if (storeData.settingsWorkspaces[uid]) continue;
    const mName = merchantNameFor(uid);
    const mEmail = authUsersMap.get(uid)?.email || "";
    for (const tx of Object.values(pws.transactions ?? {}) as PaymentRecord[]) {
      const txStatus: UnifiedLedgerItem["status"] =
        tx.refundStatus === "refunded"
          ? "refunded"
          : tx.status === "confirmed" || tx.status === "overpaid"
            ? "paid"
            : tx.status === "expired"
              ? "failed"
              : "pending";
      const txAmount =
        tx.amountPaid > 0
          ? tx.amountPaid
          : tx.checkoutAmount > 0
            ? tx.checkoutAmount
            : tx.orderAmount;
      ledger.push({
        id: tx.key,
        kind: "order_payment",
        userId: uid,
        merchantName: mName,
        merchantEmail: mEmail,
        reference: tx.reference || tx.key,
        description: `Order #${tx.orderNumber ?? "—"} · ${tx.customerName}`,
        planId: null,
        creditsAdded: 0,
        orderNumber: tx.orderNumber ?? null,
        customerName: tx.customerName,
        amount: txAmount,
        platformFee: tx.platformFee,
        merchantNet: tx.netSettlement,
        status: txStatus,
        settlementStatus: computeSettlementStatus({
          paymentStatus: tx.status,
          explicitStatus: tx.settlementStatus,
          settlementBatchId: tx.settlementBatchId,
          settledAt: tx.settledAt,
        }),
        subaccountCode: tx.subaccountCode || null,
        date: tx.paidAt || tx.updatedAt || tx.createdAt,
      });
    }
  }

  ledger.sort((a, b) => b.date.localeCompare(a.date));

  return {
    merchants,
    orders,
    products,
    channels,
    ledger,
    storefronts: storeData.storefronts,
    authUsersMap,
    plansConfig,
    storeData,
  };
}

export function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  let s = String(value);
  if (/^[=+\-@\t\r]/.test(s)) {
    s = `'${s}`;
  }
  if (/[",\n\r']/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function formatSafeCsv(
  headers: readonly string[],
  rows: ReadonlyArray<ReadonlyArray<unknown>>,
): string {
  const lines = [headers.map(escapeCsvCell).join(",")];
  for (const row of rows) {
    lines.push(row.map(escapeCsvCell).join(","));
  }
  return lines.join("\r\n");
}

const MerchantUpdateSchema = z.object({
  full_name: z.string().max(160).optional(),
  business_name: z.string().max(160).optional(),
  business_type: z.string().max(120).optional(),
  phone: z.string().max(40).optional(),
  plan: UnifiedPlanIdSchema.optional(),
  status: z.enum(["active", "suspended"]).optional(),
  bonus_ad_days: z.number().int().min(0).max(365).optional(),
  admin_notes: z.string().max(2000).optional(),
  custom_fee_percent: z.number().min(0).max(20).nullable().optional(),
});

const CreditAdjustSchema = z.object({
  mode: z.enum(["grant", "deduct", "reset_usage"]),
  amount: z.number().int().min(0).max(1_000_000),
  reason: z.string().min(2).max(300),
});

const ImpersonateSchema = z.object({
  reason: z.string().trim().min(10, "Describe the documented purpose (10+ characters).").max(300),
  purpose: z.enum(IMPERSONATION_PURPOSES).default("customer_support"),
  ticketRef: z.string().trim().min(2, "A support ticket or case reference is required.").max(80),
  scope: z.enum(IMPERSONATION_SCOPES).default("read_only"),
  durationMinutes: z.number().int().min(5).max(IMPERSONATION_MAX_MINUTES).optional(),
});

const BulkMerchantSchema = z.object({
  userIds: z.array(z.string().min(1).max(120)).min(1).max(200),
  action: z.enum(["suspend", "reactivate", "set_plan"]),
  plan: UnifiedPlanIdSchema.optional(),
});

const OrderPatchSchema = z.object({
  status: z.enum(["awaiting", "paid", "delivery", "delivered"]),
  userId: z.string().optional(),
});

const ProductPatchSchema = z.object({
  name: z.string().min(1).max(160).optional(),
  price: z.number().int().min(0).max(500_000_000).optional(),
  visible: z.boolean().optional(),
  userId: z.string().optional(),
});

const TeamInviteSchema = z.object({
  email: z.string().trim().email().max(200),
  role: z.enum(STAFF_ROLES),
  reason: z.string().trim().min(5, "Explain why this person needs staff access.").max(300),
});

const StaffChangeSchema = z.object({
  action: z.enum(["suspend", "reactivate", "revoke", "change_role"]),
  role: z.enum(STAFF_ROLES).optional(),
  reason: z.string().trim().min(5, "Give a reason for this change.").max(300),
});

const StorefrontPatchSchema = z.object({
  published: z.boolean().optional(),
  frozen: z.boolean().optional(),
  freezeReason: z.string().max(400).optional(),
  trustApproved: z.boolean().optional(),
  customDomain: z.string().max(160).optional(),
  customDomainStatus: z.enum(["unconfigured", "pending_dns", "verified", "rejected"]).optional(),
  customDomainNote: z.string().max(400).optional(),
  newSlug: z.string().min(3).max(48).optional(),
});

const PlanCatalogSaveSchema = z.object({
  plans: z
    .array(
      z.object({
        id: UnifiedPlanIdSchema,
        name: z.string().min(1).max(60),
        price: z.number().int().min(0).max(10_000_000),
        adDays: z.number().int().min(0).max(365),
        monthlyCredits: z.number().int().min(0).max(10_000_000),
        tagline: z.string().max(240),
        audience: z.string().max(240),
        seats: z.string().max(80),
        channelsSummary: z.string().max(160),
        features: z.array(z.string().max(200)).max(20),
        highlight: z.boolean().optional(),
      }),
    )
    .length(4)
    .optional(),
  topupPacks: z
    .array(
      z.object({
        id: z.enum(["pack_500", "pack_2000", "pack_5000"]),
        label: z.string().min(1).max(80),
        priceNgn: z.number().int().min(100).max(5_000_000),
        credits: z.number().int().min(1).max(1_000_000),
      }),
    )
    .optional(),
  defaultPlatformFeePercent: z.number().min(0).max(20).optional(),
  minPlatformFeeNgn: z.number().int().min(0).max(50_000).optional(),
  maxPlatformFeeNgn: z.number().int().min(100).max(500_000).optional(),
});

const PromoCreateSchema = z.object({
  code: z.string().min(2).max(40),
  discountPercent: z.number().int().min(1).max(100),
  maxUses: z.number().int().min(1).max(100_000).nullable().optional(),
  expiresAt: z.string().max(40).optional(),
});

const GlobalSystemPatchSchema = z.object({
  maintenanceMode: z.boolean().optional(),
  maintenanceMessage: z.string().max(500).optional(),
  disableNewSignups: z.boolean().optional(),
  pauseAiAutoReplies: z.boolean().optional(),
  pauseSocialPublishing: z.boolean().optional(),
  pausePaystackCheckouts: z.boolean().optional(),
  whatsappWebhooksEnabled: z.boolean().optional(),
  metaWebhooksEnabled: z.boolean().optional(),
  tiktokWebhooksEnabled: z.boolean().optional(),
  defaultPlatformFeePercent: z.number().min(0).max(20).optional(),
  minPlatformFeeNgn: z.number().int().min(0).max(50_000).optional(),
  maxPlatformFeeNgn: z.number().int().min(100).max(500_000).optional(),
});

const BroadcastCreateSchema = z.object({
  title: z.string().min(2).max(140),
  body: z.string().min(4).max(1500),
  severity: z.enum(["info", "warning", "critical"]),
  targetPlan: z.enum(["all", "free", "starter", "growth", "pro"]).default("all"),
  targetStatus: z.enum(["all", "active", "suspended"]).default("all"),
  targetUserId: z.string().max(120).optional(),
  dismissible: z.boolean().default(true),
  expiresAt: z.string().max(40).optional(),
});

const AppealResolveSchema = z.object({
  status: z.enum(["approved", "rejected"]),
  resolutionNotes: z.string().max(1500).default(""),
});

export async function handleAdminRoute(
  request: Request,
  deps: AdminRouteDeps,
): Promise<Response | null> {
  const reqUrl = new URL(request.url);
  const { pathname } = reqUrl;
  if (!pathname.startsWith("/api/admin/") && pathname !== "/api/admin") {
    return null;
  }

  const method = request.method.toUpperCase();
  const { jsonResponse } = deps;

  const resolved = await resolveAdminActor(request, deps);
  const { user } = resolved;

  if (pathname === "/api/admin/me" && method === "GET") {
    if (!user) return jsonResponse({ error: "Authentication required." }, 401);
    const actor = resolved.actor;
    const suspended = actor ? false : await isWorkspaceSuspended(user.id).catch(() => false);
    return jsonResponse({
      isAdmin: Boolean(actor),
      role: actor?.role ?? null,
      staffRole: resolved.staffRole,
      permissions: actor?.permissions ?? [],
      emergency: actor?.emergency ?? false,
      mfaRequired: resolved.denial === "MFA_REQUIRED",
      authorizationUnavailable: resolved.denial === "ADMIN_AUTHZ_UNAVAILABLE",
      email: user.email,
      userId: user.id,
      suspended,
    });
  }

  // POST /api/admin/team/invites/accept — the invitee is not staff yet, but must be MFA-verified.
  if (pathname === "/api/admin/team/invites/accept" && method === "POST") {
    if (!user) return jsonResponse({ error: "Authentication required." }, 401);
    if (readTokenAssurance(request).aal !== "aal2") {
      return jsonResponse(
        { error: "Set up two-step verification before accepting staff access.", code: "MFA_REQUIRED" },
        403,
      );
    }
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return jsonResponse({ error: "Invalid JSON payload." }, 400);
    }
    const token = z.object({ token: z.string().min(20).max(200) }).safeParse(body);
    if (!token.success) return jsonResponse({ error: "Invalid invitation link." }, 400);
    try {
      const res = await acceptStaffInvite({ token: token.data.token, userId: user.id, email: user.email });
      if (!res.ok) {
        const msg =
          res.error === "email_mismatch"
            ? "This invitation was sent to a different email address."
            : "This invitation is invalid, expired or already used.";
        return jsonResponse({ error: msg }, res.error === "email_mismatch" ? 403 : 410);
      }
      await appendEnterpriseAuditDiff({
        admin_id: user.id,
        admin_email: user.email,
        action: "staff_invite_accepted",
        target_type: "platform_staff",
        target_id: user.id,
        details: `Accepted ${res.role} invitation`,
        severity: "critical",
        ip_address: getRequestIp(request),
      });
      return jsonResponse({ ok: true, staffRole: res.role });
    } catch {
      return jsonResponse({ error: "Staff access could not be verified right now." }, 503);
    }
  }

  if (!user) return jsonResponse({ error: "Authentication required." }, 401);
  if (resolved.denial === "ADMIN_AUTHZ_UNAVAILABLE") {
    return jsonResponse(
      { error: "Administrative authorization could not be verified.", code: "ADMIN_AUTHZ_UNAVAILABLE" },
      503,
    );
  }
  if (resolved.denial === "MFA_REQUIRED") {
    return jsonResponse(
      { error: "Two-step verification is required for staff access.", code: "MFA_REQUIRED" },
      403,
    );
  }
  const actor = resolved.actor;
  if (!actor) return jsonResponse({ error: "Platform staff access required." }, 403);
  const needed = requiredPermissionFor(method, pathname);
  if (!hasPermission(actor.staffRole, needed)) {
    return jsonResponse(
      { error: "Your staff role does not allow this action.", code: "PERMISSION_DENIED", permission: needed },
      403,
    );
  }

  // POST /api/admin/impersonation/end
  if (pathname === "/api/admin/impersonation/end" && method === "POST") {
    let body: { sessionId?: string } = {};
    try {
      body = (await request.json()) as { sessionId?: string };
    } catch {
      body = {};
    }
    const sid = body.sessionId?.trim();
    if (sid) {
      await revokeImpersonationSession(sid, actor.userId);
      await writeAdminAudit(actor, "end_impersonation", "impersonation", sid, "Session closed", {
        severity: "high",
        request,
      });
    }
    return jsonResponse({ ok: true });
  }

  // GET /api/admin/overview (admin + moderator)
  if (pathname === "/api/admin/overview" && method === "GET") {
    const rangeParam = reqUrl.searchParams.get("range") || "30d";
    const rangeDays =
      rangeParam === "7d" ? 7 : rangeParam === "90d" ? 90 : rangeParam === "12m" ? 365 : 30;
    const [dataset, appeals, govMap, webhooks, globalSettings, dailyStoreAnalytics] =
      await Promise.all([
        loadUnifiedAdminDataset(),
        listMerchantAppeals(),
        getAllStorefrontGovernance(),
        listWebhookEvents(250),
        getPlatformGlobalSettings(),
        adminGetDailyAnalyticsSummary(rangeDays),
      ]);

    const controls = dataset.merchants.map((m) => ({
      plan: m.plan,
      status: m.status,
      bonus_ad_days: m.bonusAdDays,
    }));
    const paidOrders = dataset.orders.filter(
      (o) => o.status !== "awaiting" || o.paymentStatus === "paid",
    );
    const gmv = paidOrders.reduce((s, o) => s + o.total, 0);
    const paidLedgerTotal = dataset.ledger
      .filter((l) => l.kind === "subscription_invoice" && l.status === "paid")
      .reduce((s, l) => s + l.amount, 0);

    // Dynamic MRR using live editable plan catalog prices
    const dynamicPriceMap = new Map(dataset.plansConfig.plans.map((p) => [p.id, p.price]));
    const liveMrr = dataset.merchants
      .filter((m) => m.status === "active")
      .reduce((sum, m) => sum + (dynamicPriceMap.get(m.plan) ?? 0), 0);

    // Build daily time-series over requested range
    const dateBuckets = new Map<
      string,
      {
        date: string;
        label: string;
        gmv: number;
        subscriptionRevenue: number;
        ordersCount: number;
        paidOrdersCount: number;
        newMerchants: number;
        storefrontViews: number;
      }
    >();

    const useMonthly = rangeDays >= 300;
    const nowMs = Date.now();
    const totalSteps = useMonthly ? 12 : rangeDays;
    for (let i = totalSteps - 1; i >= 0; i -= 1) {
      const d = new Date(nowMs - (useMonthly ? i * 30 * 86_400_000 : i * 86_400_000));
      const key = useMonthly ? d.toISOString().slice(0, 7) : d.toISOString().slice(0, 10);
      const label = useMonthly
        ? d.toLocaleDateString("en-NG", { month: "short", year: "2-digit" })
        : d.toLocaleDateString("en-NG", { month: "short", day: "numeric" });
      if (!dateBuckets.has(key)) {
        dateBuckets.set(key, {
          date: key,
          label,
          gmv: 0,
          subscriptionRevenue: 0,
          ordersCount: 0,
          paidOrdersCount: 0,
          newMerchants: 0,
          storefrontViews: 0,
        });
      }
    }

    const bucketKeyFor = (iso: string) => (useMonthly ? iso.slice(0, 7) : iso.slice(0, 10));
    for (const o of dataset.orders) {
      const b = dateBuckets.get(bucketKeyFor(o.createdAt));
      if (!b) continue;
      b.ordersCount += 1;
      if (o.status !== "awaiting" || o.paymentStatus === "paid") {
        b.paidOrdersCount += 1;
        b.gmv += o.total;
      }
    }
    for (const l of dataset.ledger) {
      if (l.kind === "subscription_invoice" && l.status === "paid") {
        const b = dateBuckets.get(bucketKeyFor(l.date));
        if (b) b.subscriptionRevenue += l.amount;
      }
    }
    for (const m of dataset.merchants) {
      const b = dateBuckets.get(bucketKeyFor(m.createdAt));
      if (b) b.newMerchants += 1;
    }
    for (const st of dailyStoreAnalytics) {
      const b = dateBuckets.get(bucketKeyFor(st.date));
      if (b) b.storefrontViews += st.storeViews;
    }

    const operationalPulse = {
      openAppealsCount: appeals.filter((a) => a.status === "open").length,
      pendingTransactionsCount: dataset.ledger.filter((l) => l.status === "pending").length,
      failedChannelsCount: dataset.channels.filter((c) => c.healthStatus === "error").length,
      failedWebhooksCount: webhooks.filter((w) => w.status === "failed").length,
      suspendedMerchantsCount: dataset.merchants.filter((m) => m.status === "suspended").length,
      frozenStorefrontsCount: Object.values(govMap).filter((g) => g.frozen).length,
      maintenanceMode: globalSettings.maintenanceMode,
    };

    return jsonResponse({
      summary: {
        totalMerchants: dataset.merchants.length,
        activeMerchants: dataset.merchants.filter((m) => m.status === "active").length,
        suspendedMerchants: operationalPulse.suspendedMerchantsCount,
        totalOrders: dataset.orders.length,
        paidOrdersCount: paidOrders.length,
        gmv,
        mrr: liveMrr,
        planCounts: countByPlan(controls),
        connectedChannelsCount: dataset.channels.filter((c) => c.status === "connected").length,
        subscriptionRevenuePaid: paidLedgerTotal,
        storefrontsCount: dataset.storefronts.length,
        publishedStorefrontsCount: dataset.storefronts.filter((s) => s.published).length,
      },
      plansCatalog: dataset.plansConfig.plans,
      dailySeries: [...dateBuckets.values()],
      operationalPulse,
      recentOrders: dataset.orders.slice(0, 8),
      recentLedger: dataset.ledger.slice(0, 8),
    });
  }

  // Merchant creation + per-workspace record CRUD (Super Admin writes)
  {
    const isRecordsPath =
      (pathname === "/api/admin/merchants" && method === "POST") ||
      /^\/api\/admin\/merchants\/[^/]+\/(records\/|rate-limits)/.test(pathname);
    if (isRecordsPath) {
      if (method !== "GET" && actor.role !== "admin") {
        return jsonResponse({ error: "Super Admin permission required." }, 403);
      }
      const res = await handleAdminWorkspaceRecords({
        request,
        method,
        pathname,
        searchParams: reqUrl.searchParams,
        json: jsonResponse,
        audit: (action, targetId, details, opts) =>
          writeAdminAudit(actor, action, "workspace", targetId, details, { ...opts, request }),
      });
      if (res) return res;
    }
  }

  // GET /api/admin/merchants (paginated + filtered)
  if (pathname === "/api/admin/merchants" && method === "GET") {
    const dataset = await loadUnifiedAdminDataset();
    const q = (reqUrl.searchParams.get("q") || "").trim().toLowerCase();
    const planFilter = (reqUrl.searchParams.get("plan") || "all").trim();
    const statusFilter = (reqUrl.searchParams.get("status") || "all").trim();
    const filtered = dataset.merchants.filter((m) => {
      if (planFilter !== "all" && m.plan !== planFilter) return false;
      if (statusFilter !== "all" && m.status !== statusFilter) return false;
      if (q) {
        const hay =
          `${m.businessName} ${m.fullName} ${m.email} ${m.phone} ${m.storefrontSlug || ""} ${m.userId}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    const paged = paginateItems(filtered, reqUrl);
    return jsonResponse({ merchants: paged.items, pagination: paged.pagination });
  }

  // POST /api/admin/merchants/bulk (Super Admin only)
  if (pathname === "/api/admin/merchants/bulk" && method === "POST") {
    if (actor.role !== "admin") {
      return jsonResponse(
        { error: "Super Admin permission required for bulk merchant actions." },
        403,
      );
    }
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return jsonResponse({ error: "Invalid JSON payload." }, 400);
    }
    const parsed = BulkMerchantSchema.safeParse(body);
    if (!parsed.success) {
      return jsonResponse(
        { error: parsed.error.issues[0]?.message || "Invalid bulk request." },
        400,
      );
    }
    const { userIds, action, plan } = parsed.data;
    if (action === "set_plan" && !plan) {
      return jsonResponse({ error: "Select a plan for bulk plan update." }, 400);
    }

    const targets = userIds.filter((uid) => !(action === "suspend" && uid === actor.userId));
    if (targets.length === 0) {
      return jsonResponse({ error: "You cannot suspend your own Super Admin account." }, 400);
    }

    const adminClient = getSupabaseAdminClient();
    const updatedIds: string[] = [];

    for (const uid of targets) {
      const patch: Partial<Omit<StoredWorkspaceControlSnapshot, "userId" | "updatedAt">> =
        action === "suspend"
          ? { status: "suspended" }
          : action === "reactivate"
            ? { status: "active" }
            : { plan: plan! };

      await setWorkspaceControlLocal(uid, patch);
      invalidateWorkspaceControlCache(uid);

      if (adminClient) {
        await adminClient.from("workspace_controls").upsert({
          user_id: uid,
          ...(action === "suspend" ? { status: "suspended" } : {}),
          ...(action === "reactivate" ? { status: "active" } : {}),
          ...(action === "set_plan" && plan ? { plan } : {}),
        });
      }
      updatedIds.push(uid);
    }

    await writeAdminAudit(
      actor,
      action === "suspend"
        ? "bulk_suspend_merchants"
        : action === "reactivate"
          ? "bulk_reactivate_merchants"
          : "bulk_change_plan",
      "workspace",
      updatedIds.join(",").slice(0, 120),
      `count=${updatedIds.length}${plan ? `, plan=${plan}` : ""}`,
      {
        severity: action === "suspend" ? "high" : "standard",
        afterState: { action, plan: plan ?? null, userIds: updatedIds },
        request,
      },
    );

    return jsonResponse({
      ok: true,
      updatedCount: updatedIds.length,
      skippedSelf: targets.length !== userIds.length,
    });
  }

  // Sub-actions under /api/admin/merchants/:userId/*
  const merchantCreditsMatch = /^\/api\/admin\/merchants\/([^/]+)\/credits$/.exec(pathname);
  if (merchantCreditsMatch?.[1] && method === "POST") {
    if (!hasPermission(actor.staffRole, "finance.manage")) {
      return jsonResponse({ error: "Super Admin permission required to adjust credits." }, 403);
    }
    const targetUserId = decodeURIComponent(merchantCreditsMatch[1]);
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return jsonResponse({ error: "Invalid JSON payload." }, 400);
    }
    const parsed = CreditAdjustSchema.safeParse(body);
    if (!parsed.success) {
      return jsonResponse(
        { error: parsed.error.issues[0]?.message || "Invalid credit adjustment." },
        400,
      );
    }
    const { mode, amount, reason } = parsed.data;
    const adj = await adminAdjustMerchantCredits({ userId: targetUserId, mode, amount });
    const delta = adj.after.messageCredits - adj.before.messageCredits;
    const entry = await appendCreditLedgerEntry({
      userId: targetUserId,
      delta,
      balanceAfter: adj.after.messageCredits,
      kind: mode === "grant" ? "admin_grant" : mode === "deduct" ? "admin_deduct" : "admin_reset",
      reason,
      actorId: actor.userId,
      actorEmail: actor.email,
    });
    await writeAdminAudit(
      actor,
      `credits_${mode}`,
      "workspace",
      targetUserId,
      `${reason} (delta=${delta}, balance=${adj.after.messageCredits})`,
      {
        beforeState: adj.before,
        afterState: adj.after,
        severity: "high",
        request,
      },
    );
    return jsonResponse({ ok: true, before: adj.before, after: adj.after, entry });
  }

  const merchantImpersonateMatch = /^\/api\/admin\/merchants\/([^/]+)\/impersonate$/.exec(pathname);
  if (merchantImpersonateMatch?.[1] && method === "POST") {
    if (!hasPermission(actor.staffRole, "merchants.impersonate")) {
      return jsonResponse(
        { error: "Your staff role does not allow impersonation." },
        403,
      );
    }
    const targetUserId = decodeURIComponent(merchantImpersonateMatch[1]);
    if (targetUserId === actor.userId) {
      return jsonResponse({ error: "You are already signed into your own workspace." }, 400);
    }
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return jsonResponse({ error: "Invalid JSON payload." }, 400);
    }
    const parsed = ImpersonateSchema.safeParse(body);
    if (!parsed.success) {
      return jsonResponse(
        { error: parsed.error.issues[0]?.message || "Provide a clear support reason." },
        400,
      );
    }

    const dataset = await loadUnifiedAdminDataset();
    const merchant = dataset.merchants.find((m) => m.userId === targetUserId);
    if (await isTargetUserSuperAdmin(targetUserId, merchant?.email || "")) {
      return jsonResponse(
        { error: "Security policy prohibits impersonating another Super Admin account." },
        403,
      );
    }
    if (!merchant) {
      return jsonResponse({ error: "Merchant workspace not found." }, 404);
    }

    const { token, session } = await createImpersonationSession({
      adminId: actor.userId,
      adminEmail: actor.email,
      targetUserId,
      targetEmail: merchant.email,
      targetBusinessName: merchant.businessName || merchant.email || targetUserId,
      reason: parsed.data.reason,
      purpose: parsed.data.purpose,
      ticketRef: parsed.data.ticketRef,
      scope: parsed.data.scope,
      durationMinutes: parsed.data.durationMinutes ?? 15,
    });

    await writeAdminAudit(
      actor,
      "start_impersonation",
      "workspace",
      targetUserId,
      `Support session (${session.id}, ${parsed.data.scope}, ${parsed.data.purpose}, ticket ${parsed.data.ticketRef}): ${parsed.data.reason}`,
      {
        impersonatedUserId: targetUserId,
        severity: "critical",
        afterState: {
          sessionId: session.id,
          expiresAt: session.expiresAt,
          targetEmail: merchant.email,
          scope: parsed.data.scope,
          purpose: parsed.data.purpose,
          ticketRef: parsed.data.ticketRef,
        },
        request,
      },
    );

    await recordMerchantSecurityNotification({
      userId: targetUserId,
      kind: "impersonation_started",
      title: "Support session started",
      body: `A ${parsed.data.scope} support session was opened (ticket ${parsed.data.ticketRef}).`,
      metadata: {
        sessionId: session.id,
        adminId: actor.userId,
        adminEmail: actor.email,
        scope: parsed.data.scope,
        purpose: parsed.data.purpose,
        ticketRef: parsed.data.ticketRef,
        expiresAt: session.expiresAt,
      },
    }).catch(() => undefined);

    return jsonResponse({ token, session });
  }

  const merchantRevokeMatch = /^\/api\/admin\/merchants\/([^/]+)\/revoke-sessions$/.exec(pathname);
  if (merchantRevokeMatch?.[1] && method === "POST") {
    if (actor.role !== "admin") {
      return jsonResponse({ error: "Super Admin permission required." }, 403);
    }
    const targetUserId = decodeURIComponent(merchantRevokeMatch[1]);
    const adminClient = getSupabaseAdminClient();
    let globalRevoked = false;
    if (adminClient) {
      try {
        const { error } = await adminClient.auth.admin.signOut(targetUserId, "global");
        if (!error) globalRevoked = true;
      } catch {
        // Non-fatal fallback
      }
    }
    await writeAdminAudit(
      actor,
      "revoke_merchant_sessions",
      "user",
      targetUserId,
      globalRevoked ? "Signed out all active Supabase sessions" : "Session revocation logged",
      { severity: "critical", request },
    );
    return jsonResponse({ ok: true, globalRevoked });
  }

  const merchantExportMatch = /^\/api\/admin\/merchants\/([^/]+)\/export$/.exec(pathname);
  if (merchantExportMatch?.[1] && method === "GET") {
    if (actor.role !== "admin") {
      return jsonResponse({ error: "Super Admin permission required for GDPR export." }, 403);
    }
    const targetUserId = decodeURIComponent(merchantExportMatch[1]);
    const [tenantExport, dataset] = await Promise.all([
      getTenantFullExportData(targetUserId),
      loadUnifiedAdminDataset(),
    ]);
    const merchant = dataset.merchants.find((m) => m.userId === targetUserId) ?? null;
    await writeAdminAudit(
      actor,
      "export_merchant_gdpr",
      "workspace",
      targetUserId,
      merchant?.businessName || targetUserId,
      { severity: "high", request },
    );
    const payload = JSON.stringify(
      { exportedAt: new Date().toISOString(), merchant, data: tenantExport },
      null,
      2,
    );
    return new Response(payload, {
      status: 200,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "content-disposition": `attachment; filename="selliboo-gdpr-${targetUserId.slice(0, 8)}.json"`,
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      },
    });
  }

  // GET / PATCH / DELETE /api/admin/merchants/:userId
  const merchantMatch = /^\/api\/admin\/merchants\/([^/]+)$/.exec(pathname);
  if (merchantMatch?.[1]) {
    const targetUserId = decodeURIComponent(merchantMatch[1]);

    if (method === "GET") {
      const [dataset, snapshot, creditLedger, appeals, globalSettings, auditAll] =
        await Promise.all([
          loadUnifiedAdminDataset(),
          adminGetMerchantFullSnapshot(targetUserId),
          getCreditLedgerForUser(targetUserId, 50),
          listMerchantAppeals(targetUserId),
          getPlatformGlobalSettings(),
          getEnterpriseAuditDiffs(),
        ]);
      const merchant = dataset.merchants.find((m) => m.userId === targetUserId);
      if (!merchant) {
        return jsonResponse({ error: "Merchant workspace not found." }, 404);
      }
      const merchantOrders = dataset.orders.filter((o) => o.userId === targetUserId);
      const merchantProducts = dataset.products.filter((p) => p.userId === targetUserId);
      const merchantChannels = dataset.channels.filter((c) => c.userId === targetUserId);
      const merchantLedger = dataset.ledger.filter((l) => l.userId === targetUserId);
      const customFeeOverride = globalSettings.customFeeOverrides[targetUserId] ?? null;

      return jsonResponse({
        merchant,
        snapshot,
        orders: merchantOrders,
        products: merchantProducts,
        channels: merchantChannels,
        ledger: merchantLedger,
        creditLedger,
        appeals,
        customFeeOverride,
        defaultFeePercent: globalSettings.defaultPlatformFeePercent,
        recentAudit: auditAll
          .filter((a) => a.target_id === targetUserId || a.impersonated_user_id === targetUserId)
          .slice(0, 30),
      });
    }

    if (method === "PATCH") {
      if (actor.role !== "admin") {
        return jsonResponse(
          { error: "Super Admin permission required to modify merchants or plans." },
          403,
        );
      }
      let body: unknown;
      try {
        body = await request.json();
      } catch {
        return jsonResponse({ error: "Invalid JSON payload." }, 400);
      }
      const parsed = MerchantUpdateSchema.safeParse(body);
      if (!parsed.success) {
        return jsonResponse(
          { error: parsed.error.issues[0]?.message || "Invalid merchant update." },
          400,
        );
      }
      const input = parsed.data;
      if (targetUserId === actor.userId && input.status === "suspended") {
        return jsonResponse({ error: "You cannot suspend your own Super Admin account." }, 400);
      }

      const localControlsBefore = await getAllWorkspaceControlsLocal();
      const globalBefore = await getPlatformGlobalSettings();
      const beforeState: Record<string, unknown> = {
        plan: localControlsBefore[targetUserId]?.plan ?? "free",
        status: localControlsBefore[targetUserId]?.status ?? "active",
        bonus_ad_days: localControlsBefore[targetUserId]?.bonus_ad_days ?? 0,
        admin_notes: localControlsBefore[targetUserId]?.admin_notes ?? "",
        custom_fee_percent: globalBefore.customFeeOverrides[targetUserId] ?? null,
      };

      const adminClient = getSupabaseAdminClient();
      if (
        adminClient &&
        (input.full_name !== undefined ||
          input.business_name !== undefined ||
          input.business_type !== undefined ||
          input.phone !== undefined)
      ) {
        await adminClient
          .from("profiles")
          .update({
            ...(input.full_name !== undefined ? { full_name: input.full_name } : {}),
            ...(input.business_name !== undefined ? { business_name: input.business_name } : {}),
            ...(input.business_type !== undefined ? { business_type: input.business_type } : {}),
            ...(input.phone !== undefined ? { phone: input.phone } : {}),
          })
          .eq("id", targetUserId);
      }

      const ctrl = await setWorkspaceControlLocal(targetUserId, {
        ...(input.plan !== undefined ? { plan: input.plan } : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
        ...(input.bonus_ad_days !== undefined ? { bonus_ad_days: input.bonus_ad_days } : {}),
        ...(input.admin_notes !== undefined ? { admin_notes: input.admin_notes } : {}),
      });
      invalidateWorkspaceControlCache(targetUserId);

      if (adminClient) {
        await adminClient.from("workspace_controls").upsert({
          user_id: targetUserId,
          plan: ctrl.plan,
          status: ctrl.status,
          bonus_ad_days: ctrl.bonus_ad_days,
          admin_notes: ctrl.admin_notes,
        });
      }

      let nextCustomFee: number | null = globalBefore.customFeeOverrides[targetUserId] ?? null;
      if (input.custom_fee_percent !== undefined) {
        const nextMap = { ...globalBefore.customFeeOverrides };
        if (input.custom_fee_percent === null) {
          delete nextMap[targetUserId];
          nextCustomFee = null;
        } else {
          nextMap[targetUserId] = input.custom_fee_percent;
          nextCustomFee = input.custom_fee_percent;
        }
        await updatePlatformGlobalSettings({ customFeeOverrides: nextMap }, actor.email);
      }

      const afterState: Record<string, unknown> = {
        plan: ctrl.plan,
        status: ctrl.status,
        bonus_ad_days: ctrl.bonus_ad_days,
        admin_notes: ctrl.admin_notes,
        custom_fee_percent: nextCustomFee,
        ...(input.business_name !== undefined ? { business_name: input.business_name } : {}),
      };

      const auditAction =
        input.status === "suspended" &&
        input.plan === undefined &&
        input.business_name === undefined
          ? "suspend_merchant"
          : input.status === "active" &&
              input.plan === undefined &&
              input.business_name === undefined
            ? "reactivate_merchant"
            : "update_merchant";
      await writeAdminAudit(
        actor,
        auditAction,
        "workspace",
        targetUserId,
        `plan=${ctrl.plan}, status=${ctrl.status}, bonus=${ctrl.bonus_ad_days}${
          nextCustomFee !== null ? `, fee=${nextCustomFee}%` : ""
        }`,
        {
          beforeState,
          afterState,
          severity: input.status === "suspended" ? "high" : "standard",
          request,
        },
      );

      return jsonResponse({ ok: true, control: ctrl, customFeeOverride: nextCustomFee });
    }

    if (method === "DELETE") {
      if (actor.role !== "admin") {
        return jsonResponse({ error: "Super Admin permission required to purge workspaces." }, 403);
      }
      if (targetUserId === actor.userId) {
        return jsonResponse({ error: "You cannot purge your own Super Admin account." }, 400);
      }
      const dataset = await loadUnifiedAdminDataset();
      const targetMerchant = dataset.merchants.find((m) => m.userId === targetUserId);
      if (await isTargetUserSuperAdmin(targetUserId, targetMerchant?.email || "")) {
        return jsonResponse({ error: "Cannot purge another Super Admin account." }, 403);
      }

      let body: { confirmText?: string } = {};
      try {
        body = (await request.json()) as { confirmText?: string };
      } catch {
        return jsonResponse({ error: "Confirmation phrase required." }, 400);
      }
      const confirm = (body.confirmText || "").trim().toLowerCase();
      const accepted = [
        "purge",
        targetMerchant?.businessName.trim().toLowerCase(),
        targetMerchant?.email.trim().toLowerCase(),
      ].filter(Boolean);
      if (!confirm || !accepted.includes(confirm)) {
        return jsonResponse(
          { error: "Typed confirmation does not match workspace name, email, or PURGE." },
          400,
        );
      }

      await deleteAllTenantData(targetUserId);
      invalidateWorkspaceControlCache(targetUserId);

      const adminClient = getSupabaseAdminClient();
      if (adminClient) {
        await Promise.all([
          adminClient.from("messages").delete().eq("user_id", targetUserId),
          adminClient.from("conversations").delete().eq("user_id", targetUserId),
          adminClient.from("follow_ups").delete().eq("user_id", targetUserId),
          adminClient.from("orders").delete().eq("user_id", targetUserId),
          adminClient.from("products").delete().eq("user_id", targetUserId),
          adminClient.from("customers").delete().eq("user_id", targetUserId),
          adminClient.from("social_connections").delete().eq("user_id", targetUserId),
          adminClient.from("workspace_controls").delete().eq("user_id", targetUserId),
          adminClient.from("user_roles").delete().eq("user_id", targetUserId),
          adminClient.from("profiles").delete().eq("id", targetUserId),
        ]);
        await adminClient.auth.admin.deleteUser(targetUserId).catch(() => undefined);
      }

      await writeAdminAudit(
        actor,
        "purge_merchant_workspace",
        "workspace",
        targetUserId,
        targetMerchant?.businessName || targetMerchant?.email || targetUserId,
        {
          beforeState: targetMerchant ? { ...targetMerchant } : { userId: targetUserId },
          afterState: { purged: true },
          severity: "critical",
          request,
        },
      );
      return jsonResponse({ ok: true });
    }
  }

  // GET /api/admin/storefronts (admin + moderator)
  if (pathname === "/api/admin/storefronts" && method === "GET") {
    const [dataset, govMap] = await Promise.all([
      loadUnifiedAdminDataset(),
      getAllStorefrontGovernance(),
    ]);
    const merchantByUser = new Map(dataset.merchants.map((m) => [m.userId, m]));
    const q = (reqUrl.searchParams.get("q") || "").trim().toLowerCase();
    const filter = (reqUrl.searchParams.get("filter") || "all").trim();

    const rows = dataset.storefronts
      .map((sf) => {
        const m = merchantByUser.get(sf.userId);
        const gov = govMap[sf.slug];
        const domainStatus =
          gov?.customDomainStatus || (sf.customDomain ? "pending_dns" : "unconfigured");
        const effectiveTrustApproved = gov?.trustApproved ?? sf.trustApproved;
        return {
          slug: sf.slug,
          userId: sf.userId,
          businessName: sf.businessName || m?.businessName || sf.slug,
          merchantEmail: m?.email || "",
          plan: m?.plan ?? "free",
          workspaceSuspended: m?.status === "suspended",
          published: sf.published,
          frozen: Boolean(gov?.frozen),
          freezeReason: gov?.freezeReason || "",
          customDomain: sf.customDomain || "",
          customDomainStatus: domainStatus,
          customDomainNote: gov?.customDomainNote || "",
          productCount: sf.productCount,
          trustRequested: sf.trustRequested,
          trustApproved: Boolean(effectiveTrustApproved),
          abandonedBagsCount: sf.abandonedBagsCount,
          storeViews: sf.storeViews,
          updatedAt: sf.updatedAt || "",
        };
      })
      .filter((r) => {
        if (filter === "published" && !r.published) return false;
        if (filter === "frozen" && !r.frozen) return false;
        if (filter === "trust_pending" && (!r.trustRequested || r.trustApproved)) return false;
        if (filter === "custom_domain" && !r.customDomain) return false;
        if (q) {
          const hay =
            `${r.slug} ${r.businessName} ${r.merchantEmail} ${r.customDomain}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });

    const paged = paginateItems(rows, reqUrl);
    return jsonResponse({ storefronts: paged.items, pagination: paged.pagination });
  }

  // PATCH /api/admin/storefronts/:slug (admin + moderator; slug rename requires admin)
  const storefrontPatchMatch = /^\/api\/admin\/storefronts\/([^/]+)$/.exec(pathname);
  if (storefrontPatchMatch?.[1] && method === "PATCH") {
    const slug = decodeURIComponent(storefrontPatchMatch[1]).toLowerCase().trim();
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return jsonResponse({ error: "Invalid JSON payload." }, 400);
    }
    const parsed = StorefrontPatchSchema.safeParse(body);
    if (!parsed.success) {
      return jsonResponse({ error: parsed.error.issues[0]?.message || "Invalid update." }, 400);
    }
    const input = parsed.data;
    if (input.newSlug && actor.role !== "admin") {
      return jsonResponse(
        { error: "Super Admin permission required to change storefront slugs." },
        403,
      );
    }

    const existingGov = await getAllStorefrontGovernance();
    const dataset = await loadUnifiedAdminDataset();
    const sfRow = dataset.storefronts.find((s) => s.slug === slug);
    if (!sfRow) {
      return jsonResponse({ error: "Storefront not found." }, 404);
    }

    const beforeState = {
      published: sfRow.published,
      customDomain: sfRow.customDomain,
      trustApproved: sfRow.trustApproved,
      frozen: existingGov[slug]?.frozen ?? false,
      customDomainStatus: existingGov[slug]?.customDomainStatus ?? "unconfigured",
    };

    if (
      input.published !== undefined ||
      input.customDomain !== undefined ||
      input.trustApproved !== undefined ||
      input.newSlug !== undefined
    ) {
      try {
        await adminUpdateStorefrontSettings({
          slug,
          published: input.published,
          customDomain: input.customDomain,
          trustApproved: input.trustApproved,
          newSlug: input.newSlug,
        });
      } catch (err) {
        return jsonResponse(
          { error: err instanceof Error ? err.message : "Could not update storefront." },
          409,
        );
      }
    }

    const gov = await setStorefrontGovernance({
      slug: input.newSlug?.toLowerCase().trim() || slug,
      userId: sfRow.userId,
      frozen: input.frozen,
      freezeReason: input.freezeReason,
      trustApproved: input.trustApproved,
      customDomainStatus: input.customDomainStatus,
      customDomainNote: input.customDomainNote,
      updatedBy: actor.email || actor.userId,
    });

    await writeAdminAudit(
      actor,
      input.frozen === true
        ? "freeze_storefront"
        : input.frozen === false
          ? "unfreeze_storefront"
          : "update_storefront_governance",
      "storefront",
      slug,
      `${input.freezeReason || input.customDomainNote || "Updated governance"}`,
      {
        beforeState,
        afterState: {
          published: input.published ?? sfRow.published,
          frozen: gov.frozen,
          trustApproved: gov.trustApproved,
          customDomainStatus: gov.customDomainStatus,
        },
        severity: input.frozen !== undefined ? "high" : "standard",
        request,
      },
    );

    return jsonResponse({ ok: true, governance: gov });
  }

  // GET /api/admin/orders (paginated + filtered)
  if (pathname === "/api/admin/orders" && method === "GET") {
    const dataset = await loadUnifiedAdminDataset();
    const q = (reqUrl.searchParams.get("q") || "").trim().toLowerCase();
    const statusFilter = (reqUrl.searchParams.get("status") || "all").trim();
    const filtered = dataset.orders.filter((o) => {
      if (statusFilter !== "all" && o.status !== statusFilter && o.stage !== statusFilter) {
        return false;
      }
      if (q) {
        const hay =
          `${o.orderNumber} ${o.customerName} ${o.merchantName} ${o.items} ${o.channel}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    const paged = paginateItems(filtered, reqUrl);
    return jsonResponse({ orders: paged.items, pagination: paged.pagination });
  }

  // PATCH / DELETE /api/admin/orders/:id (admin + moderator)
  const orderMatch = /^\/api\/admin\/orders\/([^/]+)$/.exec(pathname);
  if (orderMatch?.[1]) {
    const orderId = decodeURIComponent(orderMatch[1]);
    const adminClient = getSupabaseAdminClient();

    if (method === "PATCH") {
      let body: unknown;
      try {
        body = await request.json();
      } catch {
        return jsonResponse({ error: "Invalid JSON payload." }, 400);
      }
      const parsed = OrderPatchSchema.safeParse(body);
      if (!parsed.success) {
        return jsonResponse({ error: parsed.error.issues[0]?.message || "Invalid status." }, 400);
      }
      const { status, userId } = parsed.data;
      if (adminClient) {
        await adminClient.from("orders").update({ status }).eq("id", orderId);
      }
      await adminUpdateStoreOrderStatus({ orderId, userId, status });
      await writeAdminAudit(actor, "change_order_status", "order", orderId, `status=${status}`, {
        afterState: { status },
        request,
      });
      return jsonResponse({ ok: true });
    }

    if (method === "DELETE") {
      const userId = reqUrl.searchParams.get("userId") || undefined;
      if (adminClient) {
        await adminClient.from("orders").delete().eq("id", orderId);
      }
      await adminDeleteStoreOrder({ orderId, userId });
      await writeAdminAudit(actor, "delete_order", "order", orderId, "", {
        severity: "high",
        request,
      });
      return jsonResponse({ ok: true });
    }
  }

  // GET /api/admin/products (paginated + filtered)
  if (pathname === "/api/admin/products" && method === "GET") {
    const dataset = await loadUnifiedAdminDataset();
    const q = (reqUrl.searchParams.get("q") || "").trim().toLowerCase();
    const visibilityFilter = (reqUrl.searchParams.get("visible") || "all").trim();
    const filtered = dataset.products.filter((p) => {
      if (visibilityFilter === "visible" && !p.visible) return false;
      if (visibilityFilter === "hidden" && p.visible) return false;
      if (q) {
        const hay = `${p.name} ${p.merchantName} ${p.category}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    const paged = paginateItems(filtered, reqUrl);
    return jsonResponse({ products: paged.items, pagination: paged.pagination });
  }

  // PATCH / DELETE /api/admin/products/:id (admin + moderator)
  const productMatch = /^\/api\/admin\/products\/([^/]+)$/.exec(pathname);
  if (productMatch?.[1]) {
    const productId = decodeURIComponent(productMatch[1]);
    const adminClient = getSupabaseAdminClient();

    if (method === "PATCH") {
      let body: unknown;
      try {
        body = await request.json();
      } catch {
        return jsonResponse({ error: "Invalid JSON payload." }, 400);
      }
      const parsed = ProductPatchSchema.safeParse(body);
      if (!parsed.success) {
        return jsonResponse(
          { error: parsed.error.issues[0]?.message || "Invalid product update." },
          400,
        );
      }
      const input = parsed.data;
      if (adminClient) {
        await adminClient
          .from("products")
          .update({
            ...(input.name !== undefined ? { name: input.name } : {}),
            ...(input.price !== undefined ? { price: input.price } : {}),
            ...(input.visible !== undefined ? { visible: input.visible } : {}),
          })
          .eq("id", productId);
      }
      if (input.userId) {
        await adminUpdateStoreCatalogProduct({
          userId: input.userId,
          productId,
          name: input.name,
          price: input.price,
          visible: input.visible,
        });
      }
      const action =
        input.visible === false && input.name === undefined && input.price === undefined
          ? "hide_product"
          : input.visible === true && input.name === undefined && input.price === undefined
            ? "show_product"
            : "edit_product";
      await writeAdminAudit(
        actor,
        action,
        "product",
        productId,
        JSON.stringify({
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.price !== undefined ? { price: input.price } : {}),
          ...(input.visible !== undefined ? { visible: input.visible } : {}),
        }),
        { afterState: input, request },
      );
      return jsonResponse({ ok: true });
    }

    if (method === "DELETE") {
      const userId = reqUrl.searchParams.get("userId") || undefined;
      if (adminClient) {
        await adminClient.from("products").delete().eq("id", productId);
      }
      if (userId) {
        await adminDeleteStoreCatalogProduct({ userId, productId });
      }
      await writeAdminAudit(actor, "delete_product", "product", productId, "", {
        severity: "high",
        request,
      });
      return jsonResponse({ ok: true });
    }
  }

  // GET /api/admin/channels (paginated + filtered)
  if (pathname === "/api/admin/channels" && method === "GET") {
    const dataset = await loadUnifiedAdminDataset();
    const q = (reqUrl.searchParams.get("q") || "").trim().toLowerCase();
    const platform = (reqUrl.searchParams.get("platform") || "all").trim();
    const filtered = dataset.channels.filter((c) => {
      if (platform !== "all" && c.platform !== platform) return false;
      if (q) {
        const hay = `${c.merchantName} ${c.accountName} ${c.accountId} ${c.platform}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    const paged = paginateItems(filtered, reqUrl);
    return jsonResponse({ channels: paged.items, pagination: paged.pagination });
  }

  // POST /api/admin/channels/:userId/:platform/health (admin + moderator)
  const channelHealthMatch =
    /^\/api\/admin\/channels\/([^/]+)\/(whatsapp|instagram|facebook|tiktok)\/health$/.exec(
      pathname,
    );
  if (channelHealthMatch?.[1] && channelHealthMatch[2] && method === "POST") {
    const targetUserId = decodeURIComponent(channelHealthMatch[1]);
    const platform = channelHealthMatch[2] as "whatsapp" | "instagram" | "facebook" | "tiktok";
    const result = await deps.checkTenantChannelsHealth(targetUserId, platform);
    const platHealth = result.results[platform];
    await writeAdminAudit(
      actor,
      "check_channel_health",
      "channel",
      `${targetUserId}:${platform}`,
      platHealth ? `${platHealth.status}: ${platHealth.detail}` : "checked",
      { request },
    );
    return jsonResponse({
      ok: true,
      platform,
      health: platHealth ?? null,
      channels: result.channels,
    });
  }

  // DELETE /api/admin/channels/:userId/:platform (admin + moderator)
  const channelDeleteMatch =
    /^\/api\/admin\/channels\/([^/]+)\/(whatsapp|instagram|facebook|tiktok)$/.exec(pathname);
  if (channelDeleteMatch?.[1] && channelDeleteMatch[2] && method === "DELETE") {
    const targetUserId = decodeURIComponent(channelDeleteMatch[1]);
    const platform = channelDeleteMatch[2] as "whatsapp" | "instagram" | "facebook" | "tiktok";
    await deps.disconnectTenantChannel(targetUserId, platform);

    const adminClient = getSupabaseAdminClient();
    if (adminClient) {
      await adminClient
        .from("social_connections")
        .delete()
        .eq("user_id", targetUserId)
        .eq("platform", platform);
    }

    await writeAdminAudit(
      actor,
      "disconnect_channel",
      "channel",
      `${targetUserId}:${platform}`,
      "",
      {
        severity: "high",
        request,
      },
    );
    return jsonResponse({ ok: true });
  }

  // POST /api/admin/ledger/:id/verify & /refund (Super Admin only)
  const ledgerVerifyMatch = /^\/api\/admin\/ledger\/([^/]+)\/verify$/.exec(pathname);
  if (ledgerVerifyMatch?.[1] && method === "POST") {
    if (!hasPermission(actor.staffRole, "finance.manage")) {
      return jsonResponse(
        { error: "Super Admin permission required to verify Paystack entries." },
        403,
      );
    }
    const targetId = decodeURIComponent(ledgerVerifyMatch[1]);
    const dataset = await loadUnifiedAdminDataset();
    const item = dataset.ledger.find((l) => l.id === targetId || l.reference === targetId);
    if (!item) return jsonResponse({ error: "Ledger transaction not found." }, 404);

    const paystackKey = process.env["PAYSTACK_SECRET_KEY"]?.trim();
    if (!paystackKey) {
      return jsonResponse({ error: "PAYSTACK_SECRET_KEY is not configured in Secrets." }, 503);
    }

    const psRes = await fetch(
      `https://api.paystack.co/transaction/verify/${encodeURIComponent(item.reference)}`,
      { headers: { Authorization: `Bearer ${paystackKey}` } },
    );
    const psJson = (await psRes.json()) as {
      status?: boolean;
      message?: string;
      data?: { status?: string; amount?: number; reference?: string };
    };
    if (!psRes.ok || !psJson.status || !psJson.data) {
      return jsonResponse({ error: psJson.message || "Paystack verification failed." }, 502);
    }

    const psStatus = psJson.data.status || "pending";
    const paidNaira = Math.round((psJson.data.amount ?? 0) / 100);
    if (psStatus !== "success") {
      return jsonResponse({ ok: true, verifiedStatus: psStatus, settled: false });
    }

    if (item.kind === "subscription_invoice") {
      const outcome = await adminMarkBillingInvoicePaid({
        userId: item.userId,
        referenceOrId: item.reference,
        verifiedAmountNgn: paidNaira,
      });
      await writeAdminAudit(
        actor,
        "admin_verify_paystack_invoice",
        "ledger",
        item.reference,
        `Verified paid ₦${paidNaira}`,
        {
          beforeState: { status: item.status, plan: outcome.beforePlan },
          afterState: { status: "paid", plan: outcome.afterPlan },
          severity: "high",
          request,
        },
      );
      return jsonResponse({ ok: true, verifiedStatus: "success", settled: true });
    }

    const orderOutcome = await adminUpdateOrderPaymentStatus({
      userId: item.userId,
      keyOrRef: item.id,
      action: "mark_paid",
      amountPaid: paidNaira,
    });
    await writeAdminAudit(
      actor,
      "admin_verify_paystack_order",
      "ledger",
      item.reference,
      `Verified paid ₦${paidNaira}`,
      {
        beforeState: orderOutcome.before ? { status: orderOutcome.before.status } : null,
        afterState: orderOutcome.after ? { status: orderOutcome.after.status } : null,
        severity: "high",
        request,
      },
    );
    return jsonResponse({
      ok: true,
      verifiedStatus: "success",
      settled: isConfirmedSettlementStatus(orderOutcome.after?.settlementStatus),
    });
  }

  const ledgerRefundMatch = /^\/api\/admin\/ledger\/([^/]+)\/refund$/.exec(pathname);
  if (ledgerRefundMatch?.[1] && method === "POST") {
    if (!hasPermission(actor.staffRole, "finance.manage")) {
      return jsonResponse(
        { error: "Super Admin permission required to issue Paystack refunds." },
        403,
      );
    }
    const targetId = decodeURIComponent(ledgerRefundMatch[1]);
    const dataset = await loadUnifiedAdminDataset();
    const item = dataset.ledger.find((l) => l.id === targetId || l.reference === targetId);
    if (!item || item.kind !== "order_payment") {
      return jsonResponse({ error: "Refundable order payment not found." }, 404);
    }
    const paystackKey = process.env["PAYSTACK_SECRET_KEY"]?.trim();
    if (!paystackKey) {
      return jsonResponse({ error: "PAYSTACK_SECRET_KEY is not configured in Secrets." }, 503);
    }

    let body: { amountNgn?: number; reason?: string } = {};
    try {
      body = (await request.json()) as { amountNgn?: number; reason?: string };
    } catch {
      body = {};
    }

    const paymentWorkspace = await getTenantPaymentsWorkspace(item.userId);
    const payment = Object.values(paymentWorkspace.transactions).find(
      (tx) => tx.key === item.id || tx.reference === item.reference,
    );
    if (!payment) return jsonResponse({ error: "Internal payment intent not found." }, 404);
    const remaining = remainingRefundableAmount(payment);
    const refundNgn =
      typeof body.amountNgn === "number" && body.amountNgn > 0
        ? Math.round(body.amountNgn)
        : remaining;
    const validation = validateRefundRequest(payment, {
      amount: refundNgn,
      refundType: refundNgn === remaining ? "full" : "partial",
    });
    if (!validation.ok) return jsonResponse({ error: validation.error }, 409);
    const reason = (body.reason || "Admin initiated Paystack refund").trim().slice(0, 200);

    const internalRefundReference = `RFND-${crypto.randomBytes(8).toString("hex").toUpperCase()}`;
    await adminUpdateOrderPaymentStatus({
      userId: item.userId,
      keyOrRef: item.id,
      action: "mark_refund_requested",
      refundAmount: refundNgn,
      refundReference: internalRefundReference,
      refundReason: reason,
    });

    let psJson: {
      status?: boolean;
      message?: string;
      data?: { id?: number | string };
    };
    try {
      const psRes = await fetch("https://api.paystack.co/refund", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${paystackKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          transaction: item.reference,
          amount: refundNgn * 100,
          merchant_note: reason,
        }),
      });
      psJson = (await psRes.json()) as typeof psJson;
      if (!psRes.ok || !psJson.status || !psJson.data?.id) {
        const failure = psJson.message || "Paystack did not accept the refund request.";
        await adminUpdateOrderPaymentStatus({
          userId: item.userId,
          keyOrRef: item.id,
          action: "mark_refund_failed",
          refundReference: internalRefundReference,
          refundReason: reason,
          refundFailureReason: failure,
        });
        return jsonResponse({ error: failure, confirmationStatus: "failed" }, 502);
      }
    } catch (err) {
      const failure = err instanceof Error ? err.message : "Paystack could not be reached.";
      await adminUpdateOrderPaymentStatus({
        userId: item.userId,
        keyOrRef: item.id,
        action: "mark_refund_failed",
        refundReference: internalRefundReference,
        refundReason: reason,
        refundFailureReason: failure,
      });
      return jsonResponse(
        {
          error: "Paystack refund submission failed; no refund was confirmed.",
          confirmationStatus: "failed",
        },
        502,
      );
    }

    const refundOutcome = await adminUpdateOrderPaymentStatus({
      userId: item.userId,
      keyOrRef: item.id,
      action: "mark_refund_pending",
      refundAmount: refundNgn,
      refundReference: psJson.data?.id ? String(psJson.data.id) : undefined,
      refundReason: reason,
    });
    await writeAdminAudit(
      actor,
      "admin_paystack_refund",
      "ledger",
      item.reference,
      `Paystack accepted ₦${refundNgn} refund; confirmation pending: ${reason}`,
      {
        beforeState: refundOutcome.before
          ? { refundStatus: refundOutcome.before.refundStatus }
          : null,
        afterState: refundOutcome.after
          ? { refundStatus: refundOutcome.after.refundStatus, refundAmount: refundNgn }
          : null,
        severity: "critical",
        request,
      },
    );
    return jsonResponse({ ok: true, refundAmount: refundNgn, confirmationStatus: "pending" }, 202);
  }

  // GET /api/admin/ledger (paginated + filtered)
  if (pathname === "/api/admin/ledger" && method === "GET") {
    const dataset = await loadUnifiedAdminDataset();
    const q = (reqUrl.searchParams.get("q") || "").trim().toLowerCase();
    const kindFilter = (reqUrl.searchParams.get("kind") || "all").trim();
    const statusFilter = (reqUrl.searchParams.get("status") || "all").trim();

    const filtered = dataset.ledger.filter((l) => {
      if (kindFilter !== "all" && l.kind !== kindFilter) return false;
      if (statusFilter !== "all" && l.status !== statusFilter) return false;
      if (q) {
        const hay =
          `${l.reference} ${l.merchantName} ${l.merchantEmail} ${l.description}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const totalVolume = dataset.ledger
      .filter((l) => l.status === "paid")
      .reduce((s, l) => s + l.amount, 0);
    const subVolume = dataset.ledger
      .filter((l) => l.kind === "subscription_invoice" && l.status === "paid")
      .reduce((s, l) => s + l.amount, 0);
    const orderFeeVolume = dataset.ledger
      .filter((l) => l.kind === "order_payment" && l.status === "paid")
      .reduce((s, l) => s + l.platformFee, 0);

    const paged = paginateItems(filtered, reqUrl);
    return jsonResponse({
      ledger: paged.items,
      pagination: paged.pagination,
      totals: {
        totalPaidVolume: totalVolume,
        subscriptionPaidVolume: subVolume,
        platformFeeVolume: orderFeeVolume,
        pendingCount: dataset.ledger.filter((l) => l.status === "pending").length,
      },
    });
  }

  // GET / PUT /api/admin/plans + promos
  if (pathname === "/api/admin/plans" && method === "GET") {
    const [plansCfg, globalSettings] = await Promise.all([
      getPlatformPlansConfig(),
      getPlatformGlobalSettings(),
    ]);
    return jsonResponse({
      plans: plansCfg.plans,
      topupPacks: plansCfg.topupPacks,
      promos: plansCfg.promos,
      updatedAt: plansCfg.updatedAt,
      defaultPlatformFeePercent: globalSettings.defaultPlatformFeePercent,
      minPlatformFeeNgn: globalSettings.minPlatformFeeNgn,
      maxPlatformFeeNgn: globalSettings.maxPlatformFeeNgn,
      customFeeOverridesCount: Object.keys(globalSettings.customFeeOverrides).length,
    });
  }

  if (pathname === "/api/admin/plans" && method === "PUT") {
    if (!hasPermission(actor.staffRole, "finance.manage")) {
      return jsonResponse({ error: "Super Admin permission required to edit pricing plans." }, 403);
    }
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return jsonResponse({ error: "Invalid JSON payload." }, 400);
    }
    const parsed = PlanCatalogSaveSchema.safeParse(body);
    if (!parsed.success) {
      return jsonResponse(
        { error: parsed.error.issues[0]?.message || "Invalid plan catalog update." },
        400,
      );
    }
    const beforePlans = await getPlatformPlansConfig();
    const beforeSettings = await getPlatformGlobalSettings();
    const cleanedPlans = parsed.data.plans?.map((p) => ({
      id: p.id,
      name: p.name,
      price: p.price,
      adDays: p.adDays,
      monthlyCredits: p.monthlyCredits,
      tagline: p.tagline,
      audience: p.audience,
      seats: p.seats,
      channelsSummary: p.channelsSummary,
      features: p.features,
      highlight: Boolean(p.highlight),
    }));
    const savedPlans = await savePlatformPlansConfig({
      plans: cleanedPlans,
      topupPacks: parsed.data.topupPacks,
      updatedBy: actor.email || actor.userId,
    });

    if (
      parsed.data.defaultPlatformFeePercent !== undefined ||
      parsed.data.minPlatformFeeNgn !== undefined ||
      parsed.data.maxPlatformFeeNgn !== undefined
    ) {
      await updatePlatformGlobalSettings(
        {
          ...(parsed.data.defaultPlatformFeePercent !== undefined
            ? { defaultPlatformFeePercent: parsed.data.defaultPlatformFeePercent }
            : {}),
          ...(parsed.data.minPlatformFeeNgn !== undefined
            ? { minPlatformFeeNgn: parsed.data.minPlatformFeeNgn }
            : {}),
          ...(parsed.data.maxPlatformFeeNgn !== undefined
            ? { maxPlatformFeeNgn: parsed.data.maxPlatformFeeNgn }
            : {}),
        },
        actor.email || actor.userId,
      );
    }

    await writeAdminAudit(
      actor,
      "update_platform_pricing_catalog",
      "plans",
      "catalog",
      `Updated plans & platform fees`,
      {
        beforeState: {
          plans: beforePlans.plans.map((p) => ({
            id: p.id,
            price: p.price,
            credits: p.monthlyCredits,
          })),
          feePercent: beforeSettings.defaultPlatformFeePercent,
        },
        afterState: {
          plans: savedPlans.plans.map((p) => ({
            id: p.id,
            price: p.price,
            credits: p.monthlyCredits,
          })),
          feePercent:
            parsed.data.defaultPlatformFeePercent ?? beforeSettings.defaultPlatformFeePercent,
        },
        severity: "high",
        request,
      },
    );

    return jsonResponse({ ok: true, config: savedPlans });
  }

  if (pathname === "/api/admin/plans/promos" && method === "POST") {
    if (!hasPermission(actor.staffRole, "finance.manage")) {
      return jsonResponse({ error: "Super Admin permission required." }, 403);
    }
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return jsonResponse({ error: "Invalid JSON payload." }, 400);
    }
    const parsed = PromoCreateSchema.safeParse(body);
    if (!parsed.success) {
      return jsonResponse({ error: parsed.error.issues[0]?.message || "Invalid promo." }, 400);
    }
    const cfg = await getPlatformPlansConfig();
    const cleanCode = parsed.data.code.trim().toUpperCase();
    if (cfg.promos.some((p) => p.code === cleanCode)) {
      return jsonResponse({ error: "Promo code already exists." }, 409);
    }
    const promo = {
      id: `prm_${crypto.randomUUID().slice(0, 10)}`,
      code: cleanCode,
      discountPercent: parsed.data.discountPercent,
      maxUses: parsed.data.maxUses ?? null,
      usedCount: 0,
      active: true,
      expiresAt: parsed.data.expiresAt || undefined,
      createdAt: new Date().toISOString(),
    };
    await savePlatformPlansConfig({
      promos: [promo, ...cfg.promos],
      updatedBy: actor.email || actor.userId,
    });
    await writeAdminAudit(
      actor,
      "create_subscription_promo",
      "promo",
      promo.code,
      `${promo.discountPercent}% off`,
      { afterState: promo, request },
    );
    return jsonResponse({ ok: true, promo }, 201);
  }

  const promoMatch = /^\/api\/admin\/plans\/promos\/([^/]+)$/.exec(pathname);
  if (promoMatch?.[1] && (method === "DELETE" || method === "PATCH")) {
    if (!hasPermission(actor.staffRole, "finance.manage")) {
      return jsonResponse({ error: "Super Admin permission required." }, 403);
    }
    const promoId = decodeURIComponent(promoMatch[1]);
    const cfg = await getPlatformPlansConfig();
    const target = cfg.promos.find((p) => p.id === promoId);
    if (!target) return jsonResponse({ error: "Promo not found." }, 404);
    const nextPromos =
      method === "DELETE"
        ? cfg.promos.filter((p) => p.id !== promoId)
        : cfg.promos.map((p) => (p.id === promoId ? { ...p, active: !p.active } : p));
    await savePlatformPlansConfig({
      promos: nextPromos,
      updatedBy: actor.email || actor.userId,
    });
    await writeAdminAudit(
      actor,
      method === "DELETE" ? "delete_subscription_promo" : "toggle_subscription_promo",
      "promo",
      target.code,
      method === "DELETE" ? "Deleted" : `active=${!target.active}`,
      { request },
    );
    return jsonResponse({ ok: true, promos: nextPromos });
  }

  // System Kill Switches, Diagnostics, PostgreSQL Migration & Webhooks
  if (pathname === "/api/admin/system" && method === "GET") {
    const [globalSettings, dbStatus] = await Promise.all([
      getPlatformGlobalSettings(),
      getFullEnterpriseDatabaseReadiness(),
    ]);
    const diagnostics = {
      supabaseServiceRole: Boolean(process.env["SUPABASE_SERVICE_ROLE_KEY"]?.trim()),
      paystackConfigured: Boolean(process.env["PAYSTACK_SECRET_KEY"]?.trim()),
      geminiConfigured: Boolean(process.env["GEMINI_API_KEY"]?.trim()),
      metaOAuthConfigured: Boolean(
        process.env["META_APP_ID"]?.trim() && process.env["META_APP_SECRET"]?.trim(),
      ),
      whatsappVerifyConfigured: Boolean(process.env["WHATSAPP_VERIFY_TOKEN"]?.trim()),
      tiktokOAuthConfigured: isTikTokOAuthConfigured(),
      persistentStorageConfigured: isPersistentStorageConfigured(),
      sessionSigningConfigured: Boolean(
        process.env["SESSION_SECRET"]?.trim() || process.env["DOCUMENT_SIGNING_SECRET"]?.trim(),
      ),
    };
    return jsonResponse({
      settings: globalSettings,
      diagnostics,
      databaseStatus: dbStatus,
    });
  }

  if (pathname.startsWith("/api/admin/health")) {
    const health = await import("./health.server");
    const ops = await import("./ops-alerts.server");
    const { overallStatus } = await import("../lib/health");
    if (pathname === "/api/admin/health" && method === "GET") {
      const [checks, alerts] = await Promise.all([health.runHealthChecks(), ops.listOpsAlerts(50)]);
      return jsonResponse({ overall: overallStatus(checks), checks, alerts, checkedAt: new Date().toISOString() });
    }
    if (pathname === "/api/admin/health/workers" && method === "GET") {
      const [workers, providers] = await Promise.all([health.workerDiagnostics(), health.providerHistory(24)]);
      return jsonResponse({ workers, providers });
    }
    if (pathname === "/api/admin/health/run" && method === "POST") {
      const o = await ops.runMonitor();
      await writeAdminAudit(actor, "ops_monitor_run", "system", "health", `opened=${o.opened} resolved=${o.resolved}`, { request });
      return jsonResponse({ opened: o.opened, resolved: o.resolved, notified: o.notified });
    }
    if (pathname === "/api/admin/health/logs" && method === "GET") {
      const { handleAdminHealthLogs } = await import("./domains/scheduler/handlers");
      return handleAdminHealthLogs();
    }
    if (pathname === "/api/admin/health/ping-healthcheck" && method === "POST") {
      const { handleAdminHealthcheckPing } = await import("./domains/scheduler/handlers");
      const res = await handleAdminHealthcheckPing();
      await writeAdminAudit(actor, "healthcheck_manual_ping", "system", "healthcheck_io", `status=${res.status}`, { request });
      return res;
    }
    if (pathname === "/api/admin/health/run-runner" && method === "POST") {
      const { handleAdminRunRunner } = await import("./domains/scheduler/handlers");
      const res = await handleAdminRunRunner();
      await writeAdminAudit(actor, "scheduler_runner_manual_run", "system", "scheduler_runner", `status=${res.status}`, { request });
      return res;
    }
    const am = /^\/api\/admin\/health\/alerts\/([0-9a-f-]{36})$/i.exec(pathname);
    if (am?.[1] && method === "POST") {
      let body: { status?: string } = {};
      try {
        body = (await request.json()) as { status?: string };
      } catch {
        /* handled below */
      }
      if (body.status !== "acknowledged" && body.status !== "resolved") {
        return jsonResponse({ error: "status must be acknowledged or resolved" }, 400);
      }
      const row = await ops.setOpsAlertStatus(am[1], body.status, actor.userId);
      if (!row) return jsonResponse({ error: "Alert not found or already resolved." }, 404);
      await writeAdminAudit(actor, `ops_alert_${body.status}`, "ops_alert", am[1], String(row.title ?? ""), { request });
      return jsonResponse({ ok: true, alert: row });
    }
    return jsonResponse({ error: "Not found." }, 404);
  }

  if (pathname === "/api/admin/rate-limits" && method === "GET") {
    const { getRateLimitOverview } = await import("./rate-limit.server");
    try {
      return jsonResponse(await getRateLimitOverview());
    } catch {
      return jsonResponse({ error: "Rate-limit data is unavailable right now." }, 503);
    }
  }

  if (pathname === "/api/admin/rate-limits/reset" && method === "POST") {
    const body = (await request.json().catch(() => null)) as { subject?: unknown; reason?: unknown } | null;
    const subject = typeof body?.subject === "string" ? body.subject.trim() : "";
    const reason = typeof body?.reason === "string" ? body.reason.trim() : "";
    if (subject.length < 3 || subject.length > 200 || reason.length < 5) {
      return jsonResponse({ error: "Give the IP, user or shop to unblock and a short reason." }, 400);
    }
    const { resetRateLimitSubject } = await import("./rate-limit.server");
    const cleared = await resetRateLimitSubject(subject);
    await appendEnterpriseAuditDiff({
      admin_id: actor.userId,
      admin_email: actor.email || undefined,
      action: "rate_limit_reset",
      target_type: "rate_limit_subject",
      target_id: subject,
      details: `${reason} (cleared ${cleared} counters)`,
      severity: "high",
      ip_address: getRequestIp(request),
    });
    return jsonResponse({ ok: true, cleared });
  }

  if (pathname === "/api/admin/database/drift" && method === "GET") {
    const { checkLiveSchemaDrift } = await import("./schema-drift.server");
    return jsonResponse(await checkLiveSchemaDrift());
  }

  if (pathname === "/api/admin/database/schema-doc.md" && method === "GET") {
    const { SCHEMA_DOC_MARKDOWN } = await import("./schema-drift.server");
    return new Response(SCHEMA_DOC_MARKDOWN, {
      status: 200,
      headers: {
        "Content-Type": "text/markdown; charset=utf-8",
        "Content-Disposition": 'attachment; filename="selliboo-database-schema.md"',
        "Cache-Control": "no-store",
      },
    });
  }

  if (pathname === "/api/admin/database/status" && method === "GET") {
    const dbStatus = await getFullEnterpriseDatabaseReadiness();
    return jsonResponse({ ok: true, databaseStatus: dbStatus });
  }

  if (pathname === "/api/admin/database/schema.sql" && method === "GET") {
    if (actor.role !== "admin") {
      return jsonResponse({ error: "Super Admin permission required." }, 403);
    }
    return new Response(SELLIBOO_FULL_POSTGRES_SCHEMA_SQL, {
      status: 200,
      headers: {
        "Content-Type": "text/sql; charset=utf-8",
        "Content-Disposition": 'attachment; filename="selliboo_enterprise_postgres_schema.sql"',
        "Cache-Control": "no-store",
      },
    });
  }

  if (pathname === "/api/admin/system" && method === "PUT") {
    if (actor.role !== "admin") {
      return jsonResponse(
        { error: "Super Admin permission required to alter kill switches." },
        403,
      );
    }
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return jsonResponse({ error: "Invalid JSON payload." }, 400);
    }
    const parsed = GlobalSystemPatchSchema.safeParse(body);
    if (!parsed.success) {
      return jsonResponse({ error: parsed.error.issues[0]?.message || "Invalid settings." }, 400);
    }
    const before = await getPlatformGlobalSettings();
    const cleanedPatch = Object.fromEntries(
      Object.entries(parsed.data).filter(([, val]) => val !== undefined),
    );
    const after = await updatePlatformGlobalSettings(cleanedPatch, actor.email || actor.userId);
    await writeAdminAudit(
      actor,
      "update_system_kill_switches",
      "system",
      "global",
      Object.keys(parsed.data).join(", "),
      {
        beforeState: {
          maintenanceMode: before.maintenanceMode,
          disableNewSignups: before.disableNewSignups,
          pauseAiAutoReplies: before.pauseAiAutoReplies,
          pauseSocialPublishing: before.pauseSocialPublishing,
          pausePaystackCheckouts: before.pausePaystackCheckouts,
          whatsappWebhooksEnabled: before.whatsappWebhooksEnabled,
          metaWebhooksEnabled: before.metaWebhooksEnabled,
          tiktokWebhooksEnabled: before.tiktokWebhooksEnabled,
        },
        afterState: {
          maintenanceMode: after.maintenanceMode,
          disableNewSignups: after.disableNewSignups,
          pauseAiAutoReplies: after.pauseAiAutoReplies,
          pauseSocialPublishing: after.pauseSocialPublishing,
          pausePaystackCheckouts: after.pausePaystackCheckouts,
          whatsappWebhooksEnabled: after.whatsappWebhooksEnabled,
          metaWebhooksEnabled: after.metaWebhooksEnabled,
          tiktokWebhooksEnabled: after.tiktokWebhooksEnabled,
        },
        severity: "critical",
        request,
      },
    );
    return jsonResponse({ ok: true, settings: after });
  }

  if (
    (pathname === "/api/admin/system/migrate" || pathname === "/api/admin/database/migrate") &&
    method === "POST"
  ) {
    if (actor.role !== "admin") {
      return jsonResponse({ error: "Super Admin permission required." }, 403);
    }
    let dryRun = false;
    try {
      const text = await request.text();
      if (text.trim()) {
        const parsed = JSON.parse(text) as { dryRun?: unknown };
        dryRun = parsed?.dryRun === true;
      }
    } catch {
      return jsonResponse({ error: "Invalid JSON payload." }, 400);
    }
    const res = await migrateLegacyStorageToPostgres({ dryRun });
    await writeAdminAudit(
      actor,
      dryRun ? "dry_run_storage_to_postgres" : "backfill_tenants_to_postgres",
      "system",
      "enterprise_postgres",
      res.available
        ? `dryRun=${dryRun} syncedRows=${res.syncedRows} skippedNonUuid=${res.skippedNonUuidRows} errors=${res.errors.length}`
        : res.skippedReason || "skipped",
      { severity: dryRun ? "standard" : "high", request },
    );
    return jsonResponse(
      res.available ? res : { ...res, error: res.skippedReason || "PostgreSQL tables not ready." },
      res.available ? 200 : 412,
    );
  }

  if (pathname === "/api/admin/system/tiktok" && method === "GET") {
    const configured = isTikTokOAuthConfigured();
    const [propertiesResult, webhookResult, commentWebhookResult] = configured
      ? await Promise.all([
          listTikTokUrlProperties(),
          getTikTokMessagingWebhook("DIRECT_MESSAGE"),
          getTikTokMessagingWebhook("COMMENT"),
        ])
      : [
          {
            ok: false,
            properties: [],
            message: "TIKTOK_BUSINESS_APP_ID and TIKTOK_BUSINESS_APP_SECRET are not configured.",
          },
          {
            ok: false,
            eventType: "DIRECT_MESSAGE" as const,
            registered: false,
            message: "TIKTOK_BUSINESS_APP_ID and TIKTOK_BUSINESS_APP_SECRET are not configured.",
          },
          {
            ok: false,
            eventType: "COMMENT" as const,
            registered: false,
            message: "TIKTOK_BUSINESS_APP_ID and TIKTOK_BUSINESS_APP_SECRET are not configured.",
          },
        ];
    return jsonResponse({
      configured,
      messagingEnabled: isTikTokMessagingEnabled(),
      requestedScopes: getTikTokRuntimeConfig()
        .businessScopes.split(/[,\s]+/)
        .map((s) => s.trim())
        .filter(Boolean),
      defaultDomain: normalizeTikTokPropertyDomain(),
      webhookCallbackUrl: tiktokWebhookCallbackUrl(),
      propertiesResult,
      webhookResult,
      commentWebhookResult,
    });
  }

  if (pathname === "/api/admin/system/tiktok/property" && method === "POST") {
    if (actor.role !== "admin") {
      return jsonResponse(
        { error: "Super Admin permission required to manage TikTok domain verification." },
        403,
      );
    }
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return jsonResponse({ error: "Invalid JSON payload." }, 400);
    }
    const schema = z.object({
      action: z.enum(["add", "verify"]),
      domain: z.string().trim().max(255).optional(),
    });
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      return jsonResponse(
        { error: parsed.error.issues[0]?.message || "Invalid TikTok property request." },
        400,
      );
    }
    const domain = normalizeTikTokPropertyDomain(parsed.data.domain);
    if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i.test(domain)) {
      return jsonResponse({ error: "Enter a valid domain name (e.g. selliboo.com.ng)." }, 400);
    }
    const result =
      parsed.data.action === "add"
        ? await addTikTokUrlProperty(domain)
        : await verifyTikTokUrlProperty(domain);

    await writeAdminAudit(
      actor,
      parsed.data.action === "add" ? "tiktok_property_add" : "tiktok_property_verify",
      "system",
      domain,
      `ok=${result.ok} status=${result.statusLabel}`,
      { severity: "high", request },
    );
    return jsonResponse(result, result.ok ? 200 : 400);
  }

  if (pathname === "/api/admin/system/tiktok/webhook" && method === "POST") {
    if (actor.role !== "admin") {
      return jsonResponse(
        { error: "Super Admin permission required to register TikTok webhooks." },
        403,
      );
    }
    let body: unknown = {};
    try {
      const text = await request.text();
      if (text.trim()) body = JSON.parse(text);
    } catch {
      return jsonResponse({ error: "Invalid JSON payload." }, 400);
    }
    const schema = z.object({
      callbackUrl: z.string().trim().url().max(500).optional(),
      eventType: z.enum(["DIRECT_MESSAGE", "COMMENT"]).optional(),
    });
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      return jsonResponse(
        { error: parsed.error.issues[0]?.message || "Enter a valid HTTPS webhook URL." },
        400,
      );
    }
    if (parsed.data.callbackUrl) {
      const parsedUrl = new URL(parsed.data.callbackUrl);
      if (parsedUrl.protocol !== "https:") {
        return jsonResponse({ error: "Webhook callback URL must use https://." }, 400);
      }
    }
    const eventType = parsed.data.eventType ?? "DIRECT_MESSAGE";
    const result = await registerTikTokMessagingWebhook(parsed.data.callbackUrl, eventType);
    await writeAdminAudit(
      actor,
      "tiktok_webhook_register",
      "system",
      `${eventType}:${result.callbackUrl}`,
      `ok=${result.ok}`,
      { severity: "high", request },
    );
    return jsonResponse(result, result.ok ? 200 : 400);
  }

  if (pathname === "/api/admin/database/verify-migration" && method === "GET") {
    if (actor.role !== "admin") {
      return jsonResponse({ error: "Super Admin permission required." }, 403);
    }
    const verification = await verifyLegacyStorageMigration();
    return jsonResponse({ ok: true, verification });
  }

  if (pathname === "/api/admin/webhooks/metrics" && method === "GET") {
    const metrics = await getWebhookReliabilityMetrics();
    return jsonResponse({ ok: true, metrics });
  }

  if (pathname === "/api/admin/webhooks/storage" && method === "GET") {
    const storage = await getWebhookStorageDiagnostics(true);
    return jsonResponse({ ok: true, storage });
  }

  if (pathname === "/api/admin/webhooks/dlq" && method === "GET") {
    const rawEp = (reqUrl.searchParams.get("endpoint") || "all").trim();
    const endpoint =
      rawEp === "meta" ||
      rawEp === "instagram" ||
      rawEp === "whatsapp" ||
      rawEp === "paystack" ||
      rawEp === "tiktok"
        ? rawEp
        : "all";
    const includeResolved = reqUrl.searchParams.get("includeResolved") === "true";
    const items = await listRedactedWebhookDeadLetters({
      endpoint,
      includeResolved,
      limit: 500,
    });
    const paged = paginateItems(items, reqUrl);
    return jsonResponse({ ok: true, items: paged.items, pagination: paged.pagination });
  }

  const queueAttemptsMatch = /^\/api\/admin\/webhooks\/queue\/([^/]+)\/attempts$/.exec(pathname);
  if (queueAttemptsMatch?.[1] && method === "GET") {
    const jobId = decodeURIComponent(queueAttemptsMatch[1]);
    const attempts = await listRedactedWebhookJobAttempts(jobId);
    return jsonResponse({ ok: true, jobId, attempts });
  }

  if (pathname === "/api/admin/webhooks/queue" && method === "GET") {
    const rawStatus = (reqUrl.searchParams.get("status") || "all").trim();
    const allowedStatuses = new Set([
      "all",
      "pending",
      "processing",
      "retry_scheduled",
      "completed",
      "dead_letter",
    ]);
    const status = (allowedStatuses.has(rawStatus) ? rawStatus : "all") as WebhookJobStatus | "all";
    const rawEp = (reqUrl.searchParams.get("endpoint") || "all").trim();
    const endpoint =
      rawEp === "meta" || rawEp === "instagram" || rawEp === "whatsapp" ? rawEp : "all";
    const items = await listRedactedWebhookQueueJobs({ status, endpoint, limit: 500 });
    const paged = paginateItems(items, reqUrl);
    return jsonResponse({ ok: true, items: paged.items, pagination: paged.pagination });
  }

  if (pathname === "/api/admin/webhooks/queue/drain" && method === "POST") {
    if (actor.role !== "admin") {
      return jsonResponse(
        { error: "Super Admin permission required to drain webhook queue." },
        403,
      );
    }
    try {
      const recovered = await recoverStuckWebhookJobs();
      const drained = await drainWebhookQueue({ limit: 200 });
      await writeAdminAudit(
        actor,
        "drain_webhook_queue",
        "webhook_queue",
        "global",
        `Recovered=${recovered.recoveredIds.length} processed=${drained.processed} completed=${drained.completed} dlq=${drained.deadLettered}`,
        { severity: "standard", request },
      );
      return jsonResponse({ ok: true, recovered, drained });
    } catch (err) {
      if (err instanceof WebhookDurabilityError) {
        return jsonResponse({ error: err.message, code: err.code, durable: false }, 503);
      }
      throw err;
    }
  }

  if (pathname === "/api/admin/webhooks/retention/purge" && method === "POST") {
    if (actor.role !== "admin") {
      return jsonResponse(
        { error: "Super Admin permission required to purge expired webhook payloads." },
        403,
      );
    }
    try {
      const result = await purgeExpiredWebhookPayloads();
      await writeAdminAudit(
        actor,
        "purge_webhook_payloads",
        "webhook_queue",
        "retention",
        `Purged rawPayloads=${result.purgedRawPayloads} idempotencyKeys=${result.prunedIdempotencyKeys}`,
        { severity: "high", request },
      );
      return jsonResponse({ ok: true, ...result });
    } catch (err) {
      if (err instanceof WebhookDurabilityError) {
        return jsonResponse({ error: err.message, code: err.code, durable: false }, 503);
      }
      throw err;
    }
  }

  const queueReplayMatch = /^\/api\/admin\/webhooks\/queue\/([^/]+)\/replay$/.exec(pathname);
  if (queueReplayMatch?.[1] && method === "POST") {
    if (actor.role !== "admin") {
      return jsonResponse(
        { error: "Super Admin permission required to replay queued webhooks." },
        403,
      );
    }
    const jobId = decodeURIComponent(queueReplayMatch[1]);
    let force = false;
    try {
      const text = await request.text();
      if (text.trim()) {
        const parsed = JSON.parse(text) as { force?: unknown };
        force = parsed.force === true;
      }
    } catch {
      return jsonResponse({ error: "Invalid JSON payload." }, 400);
    }
    let result: Awaited<ReturnType<typeof replayVerifiedWebhookJob>>;
    try {
      result = await replayVerifiedWebhookJob({
        jobId,
        actorEmail: actor.email,
        allowCompletedReprocess: force,
      });
    } catch (err) {
      if (err instanceof WebhookDurabilityError) {
        return jsonResponse({ error: err.message, code: err.code, durable: false }, 503);
      }
      throw err;
    }
    await writeAdminAudit(actor, "replay_webhook_job", "webhook_queue", jobId, result.detail, {
      severity: "high",
      request,
    });
    return jsonResponse(result, result.ok ? 200 : result.httpStatus);
  }

  if (pathname === "/api/admin/webhooks" && method === "GET") {
    const providerFilter = (reqUrl.searchParams.get("provider") || "all").trim();
    const statusFilter = (reqUrl.searchParams.get("status") || "all").trim();
    const q = (reqUrl.searchParams.get("q") || "").trim().toLowerCase();
    const events = await listWebhookEvents(500);
    const filtered = events.filter((w) => {
      if (providerFilter !== "all" && w.provider !== providerFilter) return false;
      if (statusFilter !== "all" && w.status !== statusFilter) return false;
      if (q) {
        const hay =
          `${w.eventType} ${w.payloadSummary} ${w.tenantSlug || ""} ${w.errorMessage || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    const paged = paginateItems(filtered, reqUrl);
    // Always redact rawPayload in admin API responses so customer message bodies & secrets never appear in UI/screenshots
    const redactedItems = paged.items.map((w) => ({
      ...w,
      rawPayload: redactWebhookAuditPayload(w.rawPayload, 2000),
    }));
    return jsonResponse({ events: redactedItems, pagination: paged.pagination });
  }

  const webhookReplayMatch = /^\/api\/admin\/webhooks\/([^/]+)\/replay$/.exec(pathname);
  if (webhookReplayMatch?.[1] && method === "POST") {
    if (actor.role !== "admin") {
      return jsonResponse({ error: "Super Admin permission required to replay webhooks." }, 403);
    }
    const webhookId = decodeURIComponent(webhookReplayMatch[1]);
    if (!deps.replayWebhookEvent) {
      return jsonResponse({ error: "Webhook replay handler not configured." }, 503);
    }
    const result = await deps.replayWebhookEvent(webhookId);
    await writeAdminAudit(actor, "replay_webhook_event", "webhook", webhookId, result.detail, {
      severity: "high",
      request,
    });
    return jsonResponse(result, result.ok ? 200 : result.httpStatus || 400);
  }

  // Platform Broadcasts & Appeals
  if (pathname === "/api/admin/broadcasts" && method === "GET") {
    const broadcasts = await listPlatformBroadcasts();
    return jsonResponse({ broadcasts });
  }

  if (pathname === "/api/admin/broadcasts" && method === "POST") {
    if (actor.role !== "admin") {
      return jsonResponse({ error: "Super Admin permission required to publish broadcasts." }, 403);
    }
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return jsonResponse({ error: "Invalid JSON payload." }, 400);
    }
    const parsed = BroadcastCreateSchema.safeParse(body);
    if (!parsed.success) {
      return jsonResponse({ error: parsed.error.issues[0]?.message || "Invalid broadcast." }, 400);
    }
    const broadcast = await createPlatformBroadcast({
      ...parsed.data,
      createdBy: actor.userId,
      createdByEmail: actor.email,
    });
    await writeAdminAudit(
      actor,
      "publish_platform_broadcast",
      "broadcast",
      broadcast.id,
      `${broadcast.severity}: ${broadcast.title} (target=${broadcast.targetPlan}/${broadcast.targetStatus})`,
      { afterState: { title: broadcast.title, severity: broadcast.severity }, request },
    );
    return jsonResponse({ ok: true, broadcast }, 201);
  }

  const broadcastMatch = /^\/api\/admin\/broadcasts\/([^/]+)$/.exec(pathname);
  if (broadcastMatch?.[1] && method === "PATCH") {
    if (actor.role !== "admin") {
      return jsonResponse({ error: "Super Admin permission required." }, 403);
    }
    let body: { active?: boolean } = {};
    try {
      body = (await request.json()) as { active?: boolean };
    } catch {
      return jsonResponse({ error: "Invalid JSON." }, 400);
    }
    const updated = await updatePlatformBroadcast(decodeURIComponent(broadcastMatch[1]), {
      active: body.active,
    });
    if (!updated) return jsonResponse({ error: "Broadcast not found." }, 404);
    await writeAdminAudit(
      actor,
      "toggle_platform_broadcast",
      "broadcast",
      updated.id,
      `active=${updated.active}`,
      { request },
    );
    return jsonResponse({ ok: true, broadcast: updated });
  }

  if (pathname === "/api/admin/appeals" && method === "GET") {
    const statusFilter = (reqUrl.searchParams.get("status") || "all").trim();
    const all = await listMerchantAppeals();
    const filtered = statusFilter === "all" ? all : all.filter((a) => a.status === statusFilter);
    const paged = paginateItems(filtered, reqUrl);
    return jsonResponse({ appeals: paged.items, pagination: paged.pagination });
  }

  const appealResolveMatch = /^\/api\/admin\/appeals\/([^/]+)$/.exec(pathname);
  if (appealResolveMatch?.[1] && method === "PATCH") {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return jsonResponse({ error: "Invalid JSON payload." }, 400);
    }
    const parsed = AppealResolveSchema.safeParse(body);
    if (!parsed.success) {
      return jsonResponse({ error: parsed.error.issues[0]?.message || "Invalid resolution." }, 400);
    }
    const appealId = decodeURIComponent(appealResolveMatch[1]);
    const updated = await resolveMerchantAppeal({
      id: appealId,
      status: parsed.data.status,
      resolutionNotes: parsed.data.resolutionNotes,
      resolvedBy: actor.userId,
      resolvedByEmail: actor.email,
    });
    if (!updated) return jsonResponse({ error: "Appeal not found." }, 404);

    if (parsed.data.status === "approved") {
      await setWorkspaceControlLocal(updated.userId, { status: "active" });
      invalidateWorkspaceControlCache(updated.userId);
      const adminClient = getSupabaseAdminClient();
      if (adminClient) {
        await adminClient.from("workspace_controls").upsert({
          user_id: updated.userId,
          status: "active",
        });
      }
    }

    await writeAdminAudit(
      actor,
      parsed.data.status === "approved" ? "approve_suspension_appeal" : "reject_suspension_appeal",
      "appeal",
      appealId,
      `${updated.merchantName}: ${parsed.data.resolutionNotes || parsed.data.status}`,
      {
        beforeState: { status: "open" },
        afterState: {
          status: parsed.data.status,
          workspaceReactivated: parsed.data.status === "approved",
        },
        severity: "high",
        request,
      },
    );
    return jsonResponse({ ok: true, appeal: updated });
  }

  // Staff directory: invitations, suspension, reactivation, role change, revocation.
  if (pathname === "/api/admin/team" && method === "GET") {
    try {
      const [staff, invites] = await Promise.all([listStaff(), listOpenInvites()]);
      return jsonResponse({ staff, invites });
    } catch {
      return jsonResponse({ error: "Staff directory is unavailable." }, 503);
    }
  }

  if (pathname === "/api/admin/team/invites" && method === "POST") {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return jsonResponse({ error: "Invalid JSON payload." }, 400);
    }
    const parsed = TeamInviteSchema.safeParse(body);
    if (!parsed.success) {
      return jsonResponse({ error: parsed.error.issues[0]?.message || "Invalid invitation." }, 400);
    }
    try {
      const { token, invite } = await createStaffInvite({
        email: parsed.data.email,
        role: parsed.data.role,
        invitedBy: actor.userId,
        reason: parsed.data.reason,
      });
      await writeAdminAudit(actor, "staff_invited", "platform_staff_invite", invite.id, `${invite.role} → ${invite.email}`, {
        afterState: { email: invite.email, role: invite.role, expiresAt: invite.expiresAt, reason: invite.reason },
        severity: "critical",
        request,
      });
      const origin = new URL(request.url).origin;
      return jsonResponse({ ok: true, invite, inviteUrl: `${origin}/staff-invite?token=${encodeURIComponent(token)}` });
    } catch {
      return jsonResponse({ error: "Could not create the invitation." }, 503);
    }
  }

  const inviteDeleteMatch = /^\/api\/admin\/team\/invites\/([^/]+)$/.exec(pathname);
  if (inviteDeleteMatch?.[1] && method === "DELETE") {
    const inviteId = decodeURIComponent(inviteDeleteMatch[1]);
    try {
      const ok = await revokeStaffInvite(inviteId);
      if (!ok) return jsonResponse({ error: "Invitation not found or already used." }, 404);
      await writeAdminAudit(actor, "staff_invite_revoked", "platform_staff_invite", inviteId, "", {
        severity: "high",
        request,
      });
      return jsonResponse({ ok: true });
    } catch {
      return jsonResponse({ error: "Could not revoke the invitation." }, 503);
    }
  }

  const staffMatch = /^\/api\/admin\/team\/([^/]+)$/.exec(pathname);
  if (staffMatch?.[1] && method === "PATCH") {
    const targetId = decodeURIComponent(staffMatch[1]);
    if (targetId === actor.userId) {
      return jsonResponse({ error: "Another Super Admin must change your own access." }, 400);
    }
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return jsonResponse({ error: "Invalid JSON payload." }, 400);
    }
    const parsed = StaffChangeSchema.safeParse(body);
    if (!parsed.success) {
      return jsonResponse({ error: parsed.error.issues[0]?.message || "Invalid request." }, 400);
    }
    const { action, reason } = parsed.data;
    const status = action === "suspend" ? "suspended" : action === "revoke" ? "revoked" : "active";
    const role = action === "change_role" ? (parsed.data.role ?? null) : null;
    if (action === "change_role" && !role) return jsonResponse({ error: "Choose a role." }, 400);
    try {
      const before = await getStaffRecord(targetId);
      if (!before) return jsonResponse({ error: "Staff member not found." }, 404);
      if (action === "change_role" && before.status !== "active") {
        return jsonResponse({ error: "Reactivate this person before changing their role." }, 400);
      }
      const res = await setStaffStatus({ actorId: actor.userId, targetId, status, role, reason });
      if (!res.ok) {
        const messages: Record<string, string> = {
          last_super_admin: "At least one permanent Super Admin must remain active.",
          revoked_requires_invite: "Revoked access cannot be restored; send a new invitation.",
          not_found: "Staff member not found.",
        };
        return jsonResponse({ error: messages[res.error] || "Change refused." }, 409);
      }
      let sessionsRevoked = 0;
      if (status !== "active") sessionsRevoked = await revokeAllImpersonationSessionsForAdmin(targetId);
      await writeAdminAudit(actor, `staff_${action}`, "platform_staff", targetId, reason, {
        beforeState: { role: before.role, status: before.status },
        afterState: { role: role ?? before.role, status, impersonationSessionsRevoked: sessionsRevoked },
        severity: "critical",
        request,
      });
      return jsonResponse({ ok: true, sessionsRevoked });
    } catch {
      return jsonResponse({ error: "Staff access could not be changed right now." }, 503);
    }
  }

  // GET /api/admin/audit (with severity, impersonation, date range, before/after diffs & pagination)
  if (pathname === "/api/admin/audit" && method === "GET") {
    const q = (reqUrl.searchParams.get("q") || "").trim().toLowerCase();
    const actionFilter = (reqUrl.searchParams.get("action") || "").trim().toLowerCase();
    const adminFilter = (reqUrl.searchParams.get("adminId") || "").trim();
    const severityFilter = (reqUrl.searchParams.get("severity") || "all").trim();
    const impersonatedOnly = reqUrl.searchParams.get("impersonatedOnly") === "true";
    const dateFrom = (reqUrl.searchParams.get("dateFrom") || "").trim();
    const dateTo = (reqUrl.searchParams.get("dateTo") || "").trim();

    const adminClient = getSupabaseAdminClient();
    const [authUsersMap, fallbackEntries, diffEntries] = await Promise.all([
      fetchAdminAuthUsersMap(),
      getAdminAuditFallback(),
      getEnterpriseAuditDiffs(),
    ]);

    let dbEntries: Array<{
      id: string;
      admin_id: string;
      action: string;
      target_type: string;
      target_id: string;
      details: string;
      created_at: string;
      before_state?: Record<string, unknown> | null;
      after_state?: Record<string, unknown> | null;
      impersonated_user_id?: string | null;
      severity?: string;
      ip_address?: string;
    }> = [];
    if (adminClient) {
      const { data } = await adminClient
        .from("admin_audit_log")
        .select("*")
        .order("created_at", { ascending: false })
        .limit(1000);
      dbEntries = (data ?? []) as typeof dbEntries;
    }

    const dedup = new Map<string, EnterpriseAuditDiffEntry>();
    for (const e of diffEntries) {
      dedup.set(`${e.admin_id}:${e.action}:${e.target_id}:${e.created_at.slice(0, 19)}`, {
        ...e,
        admin_email: e.admin_email || authUsersMap.get(e.admin_id)?.email || "",
      });
    }
    for (const e of dbEntries) {
      const k = `${e.admin_id}:${e.action}:${e.target_id}:${e.created_at.slice(0, 19)}`;
      if (!dedup.has(k)) {
        dedup.set(k, {
          id: e.id,
          admin_id: e.admin_id,
          admin_email: authUsersMap.get(e.admin_id)?.email || "",
          action: e.action,
          target_type: e.target_type,
          target_id: e.target_id,
          details: e.details,
          before_state: e.before_state ?? null,
          after_state: e.after_state ?? null,
          impersonated_user_id: e.impersonated_user_id ?? null,
          severity: e.severity === "critical" || e.severity === "high" ? e.severity : "standard",
          ip_address: e.ip_address || "",
          created_at: e.created_at,
        });
      }
    }
    for (const e of fallbackEntries) {
      const k = `${e.admin_id}:${e.action}:${e.target_id}:${e.created_at.slice(0, 19)}`;
      if (!dedup.has(k)) {
        dedup.set(k, {
          ...e,
          admin_email: e.admin_email || authUsersMap.get(e.admin_id)?.email || "",
          severity: "standard",
        });
      }
    }

    const combined = [...dedup.values()].sort((a, b) => b.created_at.localeCompare(a.created_at));

    const filtered = combined.filter((e) => {
      if (actionFilter && actionFilter !== "all" && e.action.toLowerCase() !== actionFilter) {
        return false;
      }
      if (adminFilter && adminFilter !== "all" && e.admin_id !== adminFilter) {
        return false;
      }
      if (severityFilter && severityFilter !== "all" && e.severity !== severityFilter) {
        return false;
      }
      if (impersonatedOnly && !e.impersonated_user_id) {
        return false;
      }
      if (dateFrom && e.created_at.slice(0, 10) < dateFrom) return false;
      if (dateTo && e.created_at.slice(0, 10) > dateTo) return false;
      if (q) {
        const hay =
          `${e.action} ${e.target_type} ${e.target_id} ${e.details} ${e.admin_email || ""} ${e.impersonated_user_id || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const paged = paginateItems(filtered, reqUrl, 300);
    return jsonResponse({ entries: paged.items, pagination: paged.pagination });
  }

  // GET /api/admin/export/:resource
  const exportMatch =
    /^\/api\/admin\/export\/(merchants|storefronts|orders|products|channels|ledger|audit)$/.exec(
      pathname,
    );
  if (exportMatch?.[1] && method === "GET") {
    const resource = exportMatch[1] as
      "merchants" | "storefronts" | "orders" | "products" | "channels" | "ledger" | "audit";

    if (resource === "ledger" && !hasPermission(actor.staffRole, "finance.read")) {
      return jsonResponse(
        { error: "Super Admin permission required to export financial ledgers." },
        403,
      );
    }

    let csvText = "";
    if (resource === "merchants") {
      const { merchants } = await loadUnifiedAdminDataset();
      csvText = formatSafeCsv(
        [
          "User ID",
          "Business Name",
          "Owner Name",
          "Email",
          "Phone",
          "Plan",
          "Status",
          "Ad Days",
          "Message Credits",
          "Orders",
          "Paid Sales (NGN)",
          "Storefront Slug",
          "Joined",
        ],
        merchants.map((m) => [
          m.userId,
          m.businessName,
          m.fullName,
          m.email,
          m.phone,
          m.plan,
          m.status,
          m.adDaysTotal,
          m.messageCredits,
          m.orderCount,
          m.paidSales,
          m.storefrontSlug || "",
          m.createdAt,
        ]),
      );
    } else if (resource === "storefronts") {
      const [{ storefronts }, govMap] = await Promise.all([
        loadUnifiedAdminDataset(),
        getAllStorefrontGovernance(),
      ]);
      csvText = formatSafeCsv(
        [
          "Slug",
          "Business Name",
          "Published",
          "Frozen",
          "Trust Approved",
          "Custom Domain",
          "Products",
          "Views",
          "Open Abandoned Bags",
        ],
        storefronts.map((s) => [
          s.slug,
          s.businessName,
          s.published ? "Yes" : "No",
          govMap[s.slug]?.frozen ? "Yes" : "No",
          (govMap[s.slug]?.trustApproved ?? s.trustApproved) ? "Yes" : "No",
          s.customDomain || "",
          s.productCount,
          s.storeViews,
          s.abandonedBagsCount,
        ]),
      );
    } else if (resource === "orders") {
      const { orders } = await loadUnifiedAdminDataset();
      csvText = formatSafeCsv(
        [
          "Order ID",
          "Order #",
          "Merchant",
          "Customer",
          "Items",
          "Total (NGN)",
          "Channel",
          "Status",
          "Source",
          "Created At",
        ],
        orders.map((o) => [
          o.id,
          o.orderNumber,
          o.merchantName,
          o.customerName,
          o.items,
          o.total,
          o.channel,
          o.status,
          o.source,
          o.createdAt,
        ]),
      );
    } else if (resource === "products") {
      const { products } = await loadUnifiedAdminDataset();
      csvText = formatSafeCsv(
        [
          "Product ID",
          "Merchant",
          "Product Name",
          "Price (NGN)",
          "Category",
          "Visible",
          "Source",
          "Updated At",
        ],
        products.map((p) => [
          p.id,
          p.merchantName,
          p.name,
          p.price,
          p.category,
          p.visible ? "Yes" : "No",
          p.source,
          p.createdAt,
        ]),
      );
    } else if (resource === "channels") {
      const { channels } = await loadUnifiedAdminDataset();
      csvText = formatSafeCsv(
        ["Merchant", "Platform", "Account", "Account ID", "Status", "Mode", "Health", "Updated At"],
        channels.map((c) => [
          c.merchantName,
          c.platform,
          c.accountName,
          c.accountId,
          c.status,
          c.connectionMode,
          c.healthStatus || "",
          c.updatedAt,
        ]),
      );
    } else if (resource === "ledger") {
      const { ledger } = await loadUnifiedAdminDataset();
      csvText = formatSafeCsv(
        [
          "Date",
          "Type",
          "Reference",
          "Merchant",
          "Email",
          "Description",
          "Amount (NGN)",
          "Platform Fee (NGN)",
          "Merchant Net (NGN)",
          "Status",
          "Settlement",
        ],
        ledger.map((l) => [
          l.date,
          l.kind,
          l.reference,
          l.merchantName,
          l.merchantEmail,
          l.description,
          l.amount,
          l.platformFee,
          l.merchantNet,
          l.status,
          l.settlementStatus,
        ]),
      );
    } else if (resource === "audit") {
      const [fallback, diffs, authUsersMap] = await Promise.all([
        getAdminAuditFallback(),
        getEnterpriseAuditDiffs(),
        fetchAdminAuthUsersMap(),
      ]);
      const adminClient = getSupabaseAdminClient();
      const dbData = adminClient
        ? ((
            await adminClient
              .from("admin_audit_log")
              .select("*")
              .order("created_at", { ascending: false })
              .limit(1000)
          ).data ?? [])
        : [];
      const rows = [
        ...diffs.map((e) => ({
          ...e,
          admin_email: e.admin_email || authUsersMap.get(e.admin_id)?.email || "",
        })),
        ...dbData.map((e) => ({
          ...e,
          admin_email: authUsersMap.get(e.admin_id)?.email || "",
          severity: "standard",
        })),
        ...fallback.map((e) => ({
          ...e,
          admin_email: e.admin_email || authUsersMap.get(e.admin_id)?.email || "",
          severity: "standard",
        })),
      ].sort((a, b) => b.created_at.localeCompare(a.created_at));
      csvText = formatSafeCsv(
        ["Timestamp", "Severity", "Admin Email", "Action", "Target Type", "Target ID", "Details"],
        rows.map((e) => [
          e.created_at,
          e.severity,
          e.admin_email,
          e.action,
          e.target_type,
          e.target_id,
          e.details,
        ]),
      );
    }

    const dayStamp = new Date().toISOString().slice(0, 10);
    await writeAdminAudit(actor, `export_${resource}_csv`, "export", resource, "", { request });
    return new Response(csvText, {
      status: 200,
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="selliboo-${resource}-${dayStamp}.csv"`,
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      },
    });
  }

  return jsonResponse({ error: "Admin API route not found." }, 404);
}
