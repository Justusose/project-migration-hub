import { useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import type { Permission, StaffRole, StaffStatus, ImpersonationPurpose, ImpersonationScope } from "@/lib/admin-permissions";
import { getActiveAccessToken, resolveAuthenticatedSession } from "@/lib/auth-session";
import {
  UNIFIED_PLAN_SPECS,
  UNIFIED_TOPUP_PACKS,
  type UnifiedPlanId,
  type UnifiedPlanSpec,
} from "@/lib/plans";
import type {
  RedactedWebhookDeadLetterItem,
  RedactedWebhookQueueItem,
  WebhookReliabilityMetricsSnapshot,
} from "@/lib/webhook-security";
import { MfaRequiredError, parseMfaChallengeDetail } from "@/lib/mfa-security";

export type AdminRole = "admin" | "moderator";

export interface AdminSession {
  isAdmin: boolean;
  role: AdminRole | null;
  staffRole: StaffRole | null;
  permissions: Permission[];
  emergency: boolean;
  /** Staff member whose session is not yet verified with a second factor. */
  mfaRequired: boolean;
  authorizationUnavailable: boolean;
  email: string;
  userId: string;
  suspended: boolean;
}

const NO_ADMIN_SESSION: AdminSession = {
  isAdmin: false,
  role: null,
  staffRole: null,
  permissions: [],
  emergency: false,
  mfaRequired: false,
  authorizationUnavailable: false,
  email: "",
  userId: "",
  suspended: false,
};

export interface AdminPagination {
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface AdminMerchantRow {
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

export interface AdminStorefrontRow {
  slug: string;
  userId: string;
  businessName: string;
  merchantEmail: string;
  plan: UnifiedPlanId;
  workspaceSuspended: boolean;
  published: boolean;
  frozen: boolean;
  freezeReason: string;
  customDomain: string;
  customDomainStatus: "unconfigured" | "pending_dns" | "verified" | "rejected";
  customDomainNote: string;
  productCount: number;
  trustRequested: boolean;
  trustApproved: boolean;
  abandonedBagsCount: number;
  storeViews: number;
  updatedAt: string;
}

export interface AdminOrderRow {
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

export interface AdminProductRow {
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

export interface AdminChannelRow {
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

export interface AdminLedgerItem {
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

export interface AdminOverviewSeriesPoint {
  date: string;
  label: string;
  gmv: number;
  subscriptionRevenue: number;
  ordersCount: number;
  paidOrdersCount: number;
  newMerchants: number;
  storefrontViews: number;
}

export interface AdminOverviewPulse {
  openAppealsCount: number;
  pendingTransactionsCount: number;
  failedChannelsCount: number;
  failedWebhooksCount: number;
  suspendedMerchantsCount: number;
  frozenStorefrontsCount: number;
  maintenanceMode: boolean;
}

export interface AdminOverviewResponse {
  summary: {
    totalMerchants: number;
    activeMerchants: number;
    suspendedMerchants: number;
    totalOrders: number;
    paidOrdersCount: number;
    gmv: number;
    mrr: number;
    planCounts: Record<UnifiedPlanId, number>;
    connectedChannelsCount: number;
    subscriptionRevenuePaid: number;
    storefrontsCount: number;
    publishedStorefrontsCount: number;
  };
  plansCatalog: UnifiedPlanSpec[];
  dailySeries: AdminOverviewSeriesPoint[];
  operationalPulse: AdminOverviewPulse;
  recentOrders: AdminOrderRow[];
  recentLedger: AdminLedgerItem[];
}

export interface AdminCreditLedgerEntry {
  id: string;
  userId: string;
  delta: number;
  balanceAfter: number;
  kind: "admin_grant" | "admin_deduct" | "admin_reset" | "plan_upgrade" | "topup";
  reason: string;
  actorId: string;
  actorEmail?: string;
  createdAt: string;
}

export interface AdminAppealRecord {
  id: string;
  userId: string;
  merchantName: string;
  merchantEmail: string;
  suspensionReason: string;
  appealMessage: string;
  status: "open" | "approved" | "rejected";
  resolutionNotes: string;
  resolvedBy?: string;
  resolvedByEmail?: string;
  resolvedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface AdminBroadcastRecord {
  id: string;
  title: string;
  body: string;
  severity: "info" | "warning" | "critical";
  targetPlan: "all" | UnifiedPlanId;
  targetStatus: "all" | "active" | "suspended";
  targetUserId?: string;
  dismissible: boolean;
  active: boolean;
  expiresAt?: string;
  createdBy: string;
  createdByEmail?: string;
  dismissedBy: string[];
  createdAt: string;
  updatedAt: string;
}

export interface AdminWebhookEvent {
  id: string;
  provider: "paystack" | "whatsapp" | "meta" | "tiktok";
  eventType: string;
  tenantUserId?: string;
  tenantSlug?: string;
  status: "ok" | "failed" | "skipped";
  httpStatus: number;
  payloadSummary: string;
  rawPayload: string;
  errorMessage?: string;
  replayCount: number;
  lastReplayedAt?: string;
  createdAt: string;
}

export interface AdminTopupPackSpec {
  id: "pack_500" | "pack_2000" | "pack_5000";
  label: string;
  priceNgn: number;
  credits: number;
}

export interface AdminSubscriptionPromo {
  id: string;
  code: string;
  discountPercent: number;
  maxUses: number | null;
  usedCount: number;
  active: boolean;
  expiresAt?: string;
  createdAt: string;
}

export interface AdminPlansCatalogResponse {
  plans: UnifiedPlanSpec[];
  topupPacks: AdminTopupPackSpec[];
  promos: AdminSubscriptionPromo[];
  updatedAt: string;
  defaultPlatformFeePercent: number;
  minPlatformFeeNgn: number;
  maxPlatformFeeNgn: number;
  customFeeOverridesCount: number;
}

export interface AdminGlobalSystemSettings {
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
  updatedBy?: string;
}

export interface AdminSystemResponse {
  settings: AdminGlobalSystemSettings;
  diagnostics: {
    supabaseServiceRole: boolean;
    paystackConfigured: boolean;
    geminiConfigured: boolean;
    metaOAuthConfigured: boolean;
    whatsappVerifyConfigured: boolean;
    tiktokOAuthConfigured: boolean;
    persistentStorageConfigured: boolean;
    sessionSigningConfigured: boolean;
  };
  databaseStatus: {
    postgresConfigured: boolean;
    supabaseHost?: string;
    strictMode?: boolean;
    readyCount?: number;
    totalCount?: number;
    allReady?: boolean;
    domains?: {
      core: { ready: number; total: number };
      enterprise: { ready: number; total: number };
      storefront: { ready: number; total: number };
      meta: { ready: number; total: number };
      webhooks: { ready: number; total: number };
    };
    tables: Record<string, boolean>;
    tableErrors?: Record<string, string>;
  };
}

export interface AdminStaffMember {
  userId: string;
  email: string;
  role: StaffRole;
  status: StaffStatus;
  grantedBy: string | null;
  reason: string;
  emergencyExpiresAt: string | null;
  suspendedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AdminStaffInvite {
  id: string;
  email: string;
  role: StaffRole;
  invitedBy: string;
  reason: string;
  expiresAt: string;
  createdAt: string;
}

export interface AdminAuditEntry {
  id: string;
  admin_id: string;
  admin_email: string;
  action: string;
  target_type: string;
  target_id: string;
  details: string;
  before_state?: Record<string, unknown> | null;
  after_state?: Record<string, unknown> | null;
  impersonated_user_id?: string | null;
  severity?: "standard" | "high" | "critical";
  ip_address?: string;
  created_at: string;
}

export interface AdminMerchantDetailResponse {
  merchant: AdminMerchantRow;
  snapshot: {
    storefront: {
      slug: string;
      businessName: string;
      published: boolean;
      customDomain?: string;
      products: Array<{ id: string; name: string; price: number }>;
    } | null;
    settings: {
      businessProfile: {
        tagline?: string;
        city?: string;
        hours?: string;
        deliveryAreas?: Array<{ zone: string; fee: number }>;
      };
      payments: {
        subaccountCode?: string;
        bankName?: string;
        accountNumber?: string;
        accountName?: string;
        checkoutCurrency?: string;
      };
      billing: {
        planId: UnifiedPlanId;
        messageCredits: number;
        monthlyIncludedCredits: number;
        creditsUsedThisMonth: number;
        invoices: Array<{
          id: string;
          date: string;
          description: string;
          amount: number;
          status: "paid" | "pending";
          reference?: string;
        }>;
      };
    };
    abandonedBags: Array<{
      id: string;
      customerName: string;
      customerPhone: string;
      total: number;
      status: string;
      updatedAt: string;
    }>;
    analytics: {
      storeViews: number;
      productViews: number;
      addToBags: number;
      checkoutStarts: number;
      purchases: number;
      revenue: number;
    };
  };
  orders: AdminOrderRow[];
  products: AdminProductRow[];
  channels: AdminChannelRow[];
  ledger: AdminLedgerItem[];
  creditLedger: AdminCreditLedgerEntry[];
  appeals: AdminAppealRecord[];
  customFeeOverride: number | null;
  defaultFeePercent: number;
  recentAudit: AdminAuditEntry[];
}

// ── In-Memory Time-Boxed Impersonation Store (NEVER written to web storage) ──

export interface ActiveImpersonationState {
  token: string;
  sessionId: string;
  targetUserId: string;
  targetBusinessName: string;
  targetEmail: string;
  expiresAt: string;
  reason: string;
}

let activeImpersonation: ActiveImpersonationState | null = null;
const impersonationListeners = new Set<() => void>();
let fetchInterceptorInstalled = false;

function notifyImpersonationListeners() {
  for (const fn of impersonationListeners) fn();
}

export function getActiveImpersonation(): ActiveImpersonationState | null {
  if (activeImpersonation && new Date(activeImpersonation.expiresAt).getTime() <= Date.now()) {
    activeImpersonation = null;
  }
  return activeImpersonation;
}

export function subscribeImpersonation(listener: () => void): () => void {
  impersonationListeners.add(listener);
  return () => impersonationListeners.delete(listener);
}

export function useActiveImpersonation(): ActiveImpersonationState | null {
  return useSyncExternalStore(subscribeImpersonation, getActiveImpersonation, () => null);
}

export function withImpersonationFetch(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  const imp = getActiveImpersonation();
  if (!imp) return globalThis.fetch(input, init);
  try {
    const origin =
      typeof window !== "undefined" && window.location?.origin
        ? window.location.origin
        : "https://selliboo.com.ng";
    const rawUrl =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const parsed = new URL(rawUrl, origin);
    if (
      parsed.origin === origin &&
      parsed.pathname.startsWith("/api/") &&
      !parsed.pathname.startsWith("/api/admin/")
    ) {
      const headers = new Headers(
        init?.headers ?? (input instanceof Request ? input.headers : undefined),
      );
      if (!headers.has("x-impersonation-token")) {
        headers.set("x-impersonation-token", imp.token);
      }
      return globalThis.fetch(input, { ...init, headers });
    }
  } catch {
    // Ignore URL parse error and fall through to standard fetch
  }
  return globalThis.fetch(input, init);
}

export function installImpersonationFetchInterceptor(): void {
  if (typeof window === "undefined" || fetchInterceptorInstalled) return;
  fetchInterceptorInstalled = true;
  try {
    const ownDesc = Object.getOwnPropertyDescriptor(window, "fetch");
    if (ownDesc && !ownDesc.configurable && !ownDesc.writable) {
      return;
    }
    const nativeFetch = window.fetch.bind(window);
    const wrappedFetch = (input: RequestInfo | URL, init?: RequestInit) => {
      const imp = getActiveImpersonation();
      if (!imp) return nativeFetch(input, init);
      try {
        const rawUrl =
          typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        const parsed = new URL(rawUrl, window.location.origin);
        if (
          parsed.origin === window.location.origin &&
          parsed.pathname.startsWith("/api/") &&
          !parsed.pathname.startsWith("/api/admin/")
        ) {
          const headers = new Headers(
            init?.headers ?? (input instanceof Request ? input.headers : undefined),
          );
          if (!headers.has("x-impersonation-token")) {
            headers.set("x-impersonation-token", imp.token);
          }
          return nativeFetch(input, { ...init, headers });
        }
      } catch {
        // Ignore URL parse error
      }
      return nativeFetch(input, init);
    };
    if (ownDesc?.writable) {
      window.fetch = wrappedFetch;
    } else {
      Object.defineProperty(window, "fetch", {
        value: wrappedFetch,
        configurable: true,
        writable: true,
      });
    }
  } catch {
    // Sandboxed iframe / getter-only window.fetch: explicit withImpersonationFetch handles /api/* calls
  }
}

export function setActiveImpersonation(next: ActiveImpersonationState | null): void {
  activeImpersonation = next;
  notifyImpersonationListeners();
}

export async function clearImpersonationSession(): Promise<void> {
  const cur = getActiveImpersonation();
  activeImpersonation = null;
  notifyImpersonationListeners();
  if (cur?.sessionId) {
    try {
      await adminFetch("/api/admin/impersonation/end", {
        method: "POST",
        body: JSON.stringify({ sessionId: cur.sessionId }),
      });
    } catch {
      // Token already cleared from memory
    }
  }
}

// ── Auth & Fetch Helpers ─────────────────────────────────────────────────────

async function getAccessToken(): Promise<string | null> {
  return getActiveAccessToken();
}

async function adminFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const token = await getAccessToken();
  if (!token) throw new Error("Authentication required.");
  const res = await withImpersonationFetch(path, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(init?.body ? { "content-type": "application/json" } : {}),
      ...(init?.headers ?? {}),
    },
  });
  const text = await res.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (!res.ok) {
    const mfaDetail = parseMfaChallengeDetail(res.status, json);
    if (mfaDetail) {
      throw new MfaRequiredError(mfaDetail);
    }
    const msg =
      json && typeof json === "object" && "error" in json && typeof json.error === "string"
        ? json.error
        : `Request failed (${res.status})`;
    throw new Error(msg);
  }
  return json as T;
}

/** Server-decided staff session. Any failure means "not staff" (fail closed). */
export async function fetchAdminSession(): Promise<AdminSession> {
  const resolved = await resolveAuthenticatedSession();
  const u = resolved.user;
  if (!u) return NO_ADMIN_SESSION;
  const base = { ...NO_ADMIN_SESSION, email: u.email ?? "", userId: u.id };
  try {
    const token = await getAccessToken();
    if (!token) return base;
    const res = await fetch("/api/admin/me", { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) return base;
    return { ...base, ...((await res.json()) as Partial<AdminSession>) };
  } catch {
    return { ...base, authorizationUnavailable: true };
  }
}

export async function fetchIsAdmin(): Promise<boolean> {
  const session = await fetchAdminSession();
  return session.isAdmin;
}

export function useAdminSession() {
  return useQuery({
    queryKey: ["admin", "session"],
    queryFn: fetchAdminSession,
    staleTime: 30_000,
  });
}

export function useIsAdmin() {
  const session = useAdminSession();
  return {
    ...session,
    data: session.data?.isAdmin ?? false,
  };
}

// ── Public / Merchant Platform Hooks ─────────────────────────────────────────

const DEFAULT_TOPUP_LIST: AdminTopupPackSpec[] = [
  { id: "pack_500", ...UNIFIED_TOPUP_PACKS.pack_500 },
  { id: "pack_2000", ...UNIFIED_TOPUP_PACKS.pack_2000 },
  { id: "pack_5000", ...UNIFIED_TOPUP_PACKS.pack_5000 },
];

export function usePlatformPlans() {
  return useQuery({
    queryKey: ["platform", "plans"],
    staleTime: 60_000,
    queryFn: async () => {
      try {
        const res = await fetch("/api/platform/plans");
        if (res.ok) {
          return (await res.json()) as {
            plans: UnifiedPlanSpec[];
            topupPacks: AdminTopupPackSpec[];
            activePromoCount: number;
          };
        }
      } catch {
        // Fallback to static plan constants
      }
      return {
        plans: [...UNIFIED_PLAN_SPECS],
        topupPacks: DEFAULT_TOPUP_LIST,
        activePromoCount: 0,
      };
    },
    initialData: {
      plans: [...UNIFIED_PLAN_SPECS],
      topupPacks: DEFAULT_TOPUP_LIST,
      activePromoCount: 0,
    },
  });
}

export function usePlatformStatus() {
  return useQuery({
    queryKey: ["platform", "status"],
    staleTime: 30_000,
    refetchInterval: 60_000,
    queryFn: async () => {
      const token = await getAccessToken();
      const res = await fetch("/api/platform/status", {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) {
        return {
          maintenanceMode: false,
          maintenanceMessage: "",
          disableNewSignups: false,
          pauseAiAutoReplies: false,
          pauseSocialPublishing: false,
          pausePaystackCheckouts: false,
          broadcasts: [] as AdminBroadcastRecord[],
        };
      }
      return (await res.json()) as {
        maintenanceMode: boolean;
        maintenanceMessage: string;
        disableNewSignups: boolean;
        pauseAiAutoReplies: boolean;
        pauseSocialPublishing: boolean;
        pausePaystackCheckouts: boolean;
        broadcasts: AdminBroadcastRecord[];
      };
    },
  });
}

export async function dismissPlatformBroadcast(id: string): Promise<void> {
  await adminFetch(`/api/platform/broadcasts/${encodeURIComponent(id)}/dismiss`, {
    method: "POST",
  });
}

export async function fetchMyAppeals() {
  return adminFetch<{
    suspended: boolean;
    suspensionReason: string;
    appeals: AdminAppealRecord[];
  }>("/api/appeals/mine");
}

export async function submitMyAppeal(message: string) {
  return adminFetch<{ ok: true; appeal: AdminAppealRecord }>("/api/appeals/mine", {
    method: "POST",
    body: JSON.stringify({ message }),
  });
}

// ── Admin Queries ────────────────────────────────────────────────────────────

function buildQs(params?: Record<string, string | number | boolean | undefined>): string {
  const sp = new URLSearchParams();
  if (!params) return "";
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === "" || v === "all") continue;
    sp.set(k, String(v));
  }
  const str = sp.toString();
  return str ? `?${str}` : "";
}

export function useAdminOverview(range: "7d" | "30d" | "90d" | "12m" = "30d") {
  return useQuery({
    queryKey: ["admin", "overview", range],
    queryFn: () => adminFetch<AdminOverviewResponse>(`/api/admin/overview?range=${range}`),
  });
}

export function useAdminMerchantsPage(filters?: {
  page?: number;
  pageSize?: number;
  q?: string;
  plan?: string;
  status?: string;
}) {
  const qs = buildQs({
    page: filters?.page ?? 1,
    pageSize: filters?.pageSize ?? 25,
    q: filters?.q,
    plan: filters?.plan,
    status: filters?.status,
  });
  return useQuery({
    queryKey: ["admin", "merchants", qs],
    queryFn: () =>
      adminFetch<{ merchants: AdminMerchantRow[]; pagination: AdminPagination }>(
        `/api/admin/merchants${qs}`,
      ),
  });
}

export function useAdminMerchants() {
  return useQuery({
    queryKey: ["admin", "merchants", "all"],
    queryFn: async () => {
      const res = await adminFetch<{ merchants: AdminMerchantRow[] }>("/api/admin/merchants");
      return res.merchants;
    },
  });
}

export function useAdminMerchantDetail(userId: string) {
  return useQuery({
    queryKey: ["admin", "merchant", userId],
    queryFn: () =>
      adminFetch<AdminMerchantDetailResponse>(`/api/admin/merchants/${encodeURIComponent(userId)}`),
    enabled: Boolean(userId),
  });
}

export function useAdminStorefrontsPage(filters?: {
  page?: number;
  pageSize?: number;
  q?: string;
  filter?: string;
}) {
  const qs = buildQs({
    page: filters?.page ?? 1,
    pageSize: filters?.pageSize ?? 25,
    q: filters?.q,
    filter: filters?.filter,
  });
  return useQuery({
    queryKey: ["admin", "storefronts", qs],
    queryFn: () =>
      adminFetch<{ storefronts: AdminStorefrontRow[]; pagination: AdminPagination }>(
        `/api/admin/storefronts${qs}`,
      ),
  });
}

export function useAdminOrdersPage(filters?: {
  page?: number;
  pageSize?: number;
  q?: string;
  status?: string;
}) {
  const qs = buildQs({
    page: filters?.page ?? 1,
    pageSize: filters?.pageSize ?? 25,
    q: filters?.q,
    status: filters?.status,
  });
  return useQuery({
    queryKey: ["admin", "orders", qs],
    queryFn: () =>
      adminFetch<{ orders: AdminOrderRow[]; pagination: AdminPagination }>(
        `/api/admin/orders${qs}`,
      ),
  });
}

export function useAdminProductsPage(filters?: {
  page?: number;
  pageSize?: number;
  q?: string;
  visible?: string;
}) {
  const qs = buildQs({
    page: filters?.page ?? 1,
    pageSize: filters?.pageSize ?? 25,
    q: filters?.q,
    visible: filters?.visible,
  });
  return useQuery({
    queryKey: ["admin", "products", qs],
    queryFn: () =>
      adminFetch<{ products: AdminProductRow[]; pagination: AdminPagination }>(
        `/api/admin/products${qs}`,
      ),
  });
}

export function useAdminChannelsPage(filters?: {
  page?: number;
  pageSize?: number;
  q?: string;
  platform?: string;
}) {
  const qs = buildQs({
    page: filters?.page ?? 1,
    pageSize: filters?.pageSize ?? 25,
    q: filters?.q,
    platform: filters?.platform,
  });
  return useQuery({
    queryKey: ["admin", "channels", qs],
    queryFn: () =>
      adminFetch<{ channels: AdminChannelRow[]; pagination: AdminPagination }>(
        `/api/admin/channels${qs}`,
      ),
  });
}

export function useAdminLedgerPage(filters?: {
  page?: number;
  pageSize?: number;
  q?: string;
  kind?: string;
  status?: string;
}) {
  const qs = buildQs({
    page: filters?.page ?? 1,
    pageSize: filters?.pageSize ?? 25,
    q: filters?.q,
    kind: filters?.kind,
    status: filters?.status,
  });
  return useQuery({
    queryKey: ["admin", "ledger", qs],
    queryFn: () =>
      adminFetch<{
        ledger: AdminLedgerItem[];
        pagination: AdminPagination;
        totals: {
          totalPaidVolume: number;
          subscriptionPaidVolume: number;
          platformFeeVolume: number;
          pendingCount: number;
        };
      }>(`/api/admin/ledger${qs}`),
  });
}

export function useAdminPlansConfig() {
  return useQuery({
    queryKey: ["admin", "plans"],
    queryFn: () => adminFetch<AdminPlansCatalogResponse>("/api/admin/plans"),
  });
}

export function useAdminSystemInfo() {
  return useQuery({
    queryKey: ["admin", "system"],
    queryFn: () => adminFetch<AdminSystemResponse>("/api/admin/system"),
  });
}

export function useAdminWebhooks(filters?: {
  page?: number;
  pageSize?: number;
  provider?: string;
  status?: string;
  q?: string;
}) {
  const qs = buildQs({
    page: filters?.page ?? 1,
    pageSize: filters?.pageSize ?? 25,
    provider: filters?.provider,
    status: filters?.status,
    q: filters?.q,
  });
  return useQuery({
    queryKey: ["admin", "webhooks", qs],
    queryFn: () =>
      adminFetch<{ events: AdminWebhookEvent[]; pagination: AdminPagination }>(
        `/api/admin/webhooks${qs}`,
      ),
  });
}

export function useAdminWebhookMetrics() {
  return useQuery({
    queryKey: ["admin", "webhooks", "metrics"],
    queryFn: () =>
      adminFetch<{ ok: true; metrics: WebhookReliabilityMetricsSnapshot }>(
        "/api/admin/webhooks/metrics",
      ),
  });
}

export function useAdminWebhookQueue(filters?: {
  page?: number;
  pageSize?: number;
  status?: string;
  endpoint?: string;
}) {
  const qs = buildQs({
    page: filters?.page ?? 1,
    pageSize: filters?.pageSize ?? 25,
    status: filters?.status,
    endpoint: filters?.endpoint,
  });
  return useQuery({
    queryKey: ["admin", "webhooks", "queue", qs],
    queryFn: () =>
      adminFetch<{
        ok: true;
        items: RedactedWebhookQueueItem[];
        pagination: AdminPagination;
      }>(`/api/admin/webhooks/queue${qs}`),
  });
}

export function useAdminWebhookDlq(filters?: {
  page?: number;
  pageSize?: number;
  endpoint?: string;
  includeResolved?: boolean;
}) {
  const qs = buildQs({
    page: filters?.page ?? 1,
    pageSize: filters?.pageSize ?? 25,
    endpoint: filters?.endpoint,
    includeResolved: filters?.includeResolved ? "true" : undefined,
  });
  return useQuery({
    queryKey: ["admin", "webhooks", "dlq", qs],
    queryFn: () =>
      adminFetch<{
        ok: true;
        items: RedactedWebhookDeadLetterItem[];
        pagination: AdminPagination;
      }>(`/api/admin/webhooks/dlq${qs}`),
  });
}

export function useAdminBroadcasts() {
  return useQuery({
    queryKey: ["admin", "broadcasts"],
    queryFn: async () => {
      const res = await adminFetch<{ broadcasts: AdminBroadcastRecord[] }>("/api/admin/broadcasts");
      return res.broadcasts;
    },
  });
}

export function useAdminAppeals(status = "all") {
  const qs = buildQs({ status, pageSize: 100 });
  return useQuery({
    queryKey: ["admin", "appeals", qs],
    queryFn: async () => {
      const res = await adminFetch<{ appeals: AdminAppealRecord[] }>(`/api/admin/appeals${qs}`);
      return res.appeals;
    },
  });
}

export function useAdminTeam() {
  return useQuery({
    queryKey: ["admin", "team"],
    queryFn: async () => {
      return adminFetch<{ staff: AdminStaffMember[]; invites: AdminStaffInvite[] }>("/api/admin/team");
    },
  });
}

export function useAdminAudit(filters?: {
  page?: number;
  pageSize?: number;
  q?: string;
  action?: string;
  adminId?: string;
  severity?: string;
  impersonatedOnly?: boolean;
  dateFrom?: string;
  dateTo?: string;
}) {
  const qs = buildQs({
    page: filters?.page ?? 1,
    pageSize: filters?.pageSize ?? 50,
    q: filters?.q?.trim(),
    action: filters?.action,
    adminId: filters?.adminId,
    severity: filters?.severity,
    impersonatedOnly: filters?.impersonatedOnly ? "true" : undefined,
    dateFrom: filters?.dateFrom,
    dateTo: filters?.dateTo,
  });
  return useQuery({
    queryKey: ["admin", "audit", qs],
    queryFn: () =>
      adminFetch<{ entries: AdminAuditEntry[]; pagination: AdminPagination }>(
        `/api/admin/audit${qs}`,
      ),
  });
}

// ── Admin God-Power Mutations ────────────────────────────────────────────────

export async function adminUpdateMerchant(
  userId: string,
  payload: {
    full_name?: string;
    business_name?: string;
    business_type?: string;
    phone?: string;
    plan?: UnifiedPlanId;
    status?: "active" | "suspended";
    bonus_ad_days?: number;
    admin_notes?: string;
    custom_fee_percent?: number | null;
  },
) {
  return adminFetch<{ ok: true }>(`/api/admin/merchants/${encodeURIComponent(userId)}`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export async function adminAdjustMerchantCredits(
  userId: string,
  payload: { mode: "grant" | "deduct" | "reset_usage"; amount: number; reason: string },
) {
  return adminFetch<{ ok: true }>(`/api/admin/merchants/${encodeURIComponent(userId)}/credits`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function adminStartImpersonation(
  userId: string,
  payload: {
    reason: string;
    purpose: ImpersonationPurpose;
    ticketRef: string;
    scope: ImpersonationScope;
    durationMinutes?: number;
  },
): Promise<ActiveImpersonationState> {
  const res = await adminFetch<{
    token: string;
    session: {
      id: string;
      targetUserId: string;
      targetBusinessName: string;
      targetEmail: string;
      expiresAt: string;
      reason: string;
    };
  }>(`/api/admin/merchants/${encodeURIComponent(userId)}/impersonate`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
  const state: ActiveImpersonationState = {
    token: res.token,
    sessionId: res.session.id,
    targetUserId: res.session.targetUserId,
    targetBusinessName: res.session.targetBusinessName,
    targetEmail: res.session.targetEmail,
    expiresAt: res.session.expiresAt,
    reason: res.session.reason,
  };
  setActiveImpersonation(state);
  return state;
}

export async function adminRevokeMerchantSessions(userId: string) {
  return adminFetch<{ ok: true; globalRevoked: boolean }>(
    `/api/admin/merchants/${encodeURIComponent(userId)}/revoke-sessions`,
    { method: "POST" },
  );
}

export async function adminDownloadMerchantGdprExport(userId: string): Promise<void> {
  const token = await getAccessToken();
  if (!token) throw new Error("Authentication required.");
  const res = await fetch(`/api/admin/merchants/${encodeURIComponent(userId)}/export`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw new Error(`Export failed (${res.status})`);
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `selliboo-gdpr-${userId.slice(0, 8)}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export async function adminPurgeMerchantWorkspace(userId: string, confirmText: string) {
  return adminFetch<{ ok: true }>(`/api/admin/merchants/${encodeURIComponent(userId)}`, {
    method: "DELETE",
    body: JSON.stringify({ confirmText }),
  });
}

export async function adminBulkMerchants(payload: {
  userIds: string[];
  action: "suspend" | "reactivate" | "set_plan";
  plan?: UnifiedPlanId;
}) {
  return adminFetch<{ ok: true; updatedCount: number; skippedSelf: boolean }>(
    "/api/admin/merchants/bulk",
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

export async function adminUpdateStorefront(
  slug: string,
  payload: {
    published?: boolean;
    frozen?: boolean;
    freezeReason?: string;
    trustApproved?: boolean;
    customDomain?: string;
    customDomainStatus?: "unconfigured" | "pending_dns" | "verified" | "rejected";
    customDomainNote?: string;
    newSlug?: string;
  },
) {
  return adminFetch<{ ok: true }>(`/api/admin/storefronts/${encodeURIComponent(slug)}`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export async function adminUpdateOrderStatus(orderId: string, status: string, userId?: string) {
  return adminFetch<{ ok: true }>(`/api/admin/orders/${encodeURIComponent(orderId)}`, {
    method: "PATCH",
    body: JSON.stringify({ status, ...(userId ? { userId } : {}) }),
  });
}

export async function adminDeleteOrder(orderId: string, userId?: string) {
  const qs = userId ? `?userId=${encodeURIComponent(userId)}` : "";
  return adminFetch<{ ok: true }>(`/api/admin/orders/${encodeURIComponent(orderId)}${qs}`, {
    method: "DELETE",
  });
}

export async function adminUpdateProduct(
  productId: string,
  payload: { name?: string; price?: number; visible?: boolean; userId?: string },
) {
  return adminFetch<{ ok: true }>(`/api/admin/products/${encodeURIComponent(productId)}`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export async function adminDeleteProduct(productId: string, userId?: string) {
  const qs = userId ? `?userId=${encodeURIComponent(userId)}` : "";
  return adminFetch<{ ok: true }>(`/api/admin/products/${encodeURIComponent(productId)}${qs}`, {
    method: "DELETE",
  });
}

export async function adminCheckChannelHealth(
  userId: string,
  platform: "whatsapp" | "instagram" | "facebook" | "tiktok",
) {
  return adminFetch<{
    ok: true;
    platform: string;
    health: { status: string; detail: string; checkedAt: string } | null;
  }>(`/api/admin/channels/${encodeURIComponent(userId)}/${platform}/health`, {
    method: "POST",
  });
}

export async function adminDisconnectChannel(
  userId: string,
  platform: "whatsapp" | "instagram" | "facebook" | "tiktok",
) {
  return adminFetch<{ ok: true }>(`/api/admin/channels/${encodeURIComponent(userId)}/${platform}`, {
    method: "DELETE",
  });
}

export async function adminVerifyLedgerPaystack(ledgerIdOrRef: string) {
  return adminFetch<{ ok: true; verifiedStatus: string; settled: boolean }>(
    `/api/admin/ledger/${encodeURIComponent(ledgerIdOrRef)}/verify`,
    { method: "POST" },
  );
}

export async function adminRefundLedgerPaystack(
  ledgerIdOrRef: string,
  payload: { amountNgn?: number; reason?: string },
) {
  return adminFetch<{ ok: true; refundAmount: number; confirmationStatus?: "pending" }>(
    `/api/admin/ledger/${encodeURIComponent(ledgerIdOrRef)}/refund`,
    { method: "POST", body: JSON.stringify(payload) },
  );
}

export async function adminSavePlansCatalog(payload: {
  plans?: UnifiedPlanSpec[];
  topupPacks?: AdminTopupPackSpec[];
  defaultPlatformFeePercent?: number;
  minPlatformFeeNgn?: number;
  maxPlatformFeeNgn?: number;
}) {
  return adminFetch<{ ok: true }>("/api/admin/plans", {
    method: "PUT",
    body: JSON.stringify(payload),
  });
}

export async function adminCreatePromo(payload: {
  code: string;
  discountPercent: number;
  maxUses?: number | null;
  expiresAt?: string;
}) {
  return adminFetch<{ ok: true; promo: AdminSubscriptionPromo }>("/api/admin/plans/promos", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function adminTogglePromo(promoId: string) {
  return adminFetch<{ ok: true }>(`/api/admin/plans/promos/${encodeURIComponent(promoId)}`, {
    method: "PATCH",
  });
}

export async function adminDeletePromo(promoId: string) {
  return adminFetch<{ ok: true }>(`/api/admin/plans/promos/${encodeURIComponent(promoId)}`, {
    method: "DELETE",
  });
}

export async function adminUpdateSystemSettings(payload: Partial<AdminGlobalSystemSettings>) {
  return adminFetch<{ ok: true; settings: AdminGlobalSystemSettings }>("/api/admin/system", {
    method: "PUT",
    body: JSON.stringify(payload),
  });
}

export interface AdminBackfillPostgresResponse {
  available: boolean;
  dryRun?: boolean;
  syncedRows: number;
  skippedNonUuidRows?: number;
  tableCounts?: Record<string, number>;
  missingTables?: string[];
  errors?: string[];
  skippedReason?: string;
  sourcesFound?: {
    storefrontsJson: boolean;
    metaPlatformJson: boolean;
    enterpriseControlJson: boolean;
  };
}

export async function adminBackfillPostgres(options?: { dryRun?: boolean }) {
  return adminFetch<AdminBackfillPostgresResponse>("/api/admin/system/migrate", {
    method: "POST",
    body: JSON.stringify({ dryRun: Boolean(options?.dryRun) }),
  });
}

export interface AdminMigrationVerification {
  verified: boolean;
  checkedRecords: number;
  missingCount: number;
  missing: Record<string, string[]>;
  errors: string[];
}

export async function adminVerifyPostgresMigration() {
  return adminFetch<{ ok: boolean; verification: AdminMigrationVerification }>(
    "/api/admin/database/verify-migration",
  );
}

export interface AdminTikTokUrlProperty {
  url: string;
  propertyType: number;
  status: number;
  statusLabel: "Pending" | "Verified" | "Failed" | "Unknown";
  signature?: string;
}

export interface AdminTikTokWebhookStatus {
  ok: boolean;
  eventType?: "DIRECT_MESSAGE" | "COMMENT";
  registered: boolean;
  callbackUrl?: string;
  message: string;
  rawDetails?: string;
}

export interface AdminTikTokStatusResponse {
  configured: boolean;
  messagingEnabled: boolean;
  requestedScopes?: string[];
  defaultDomain: string;
  webhookCallbackUrl: string;
  propertiesResult: {
    ok: boolean;
    properties: AdminTikTokUrlProperty[];
    message: string;
    rawDetails?: string;
  };
  webhookResult: AdminTikTokWebhookStatus;
  commentWebhookResult?: AdminTikTokWebhookStatus;
}

export function useAdminTikTokStatus(enabled = true) {
  return useQuery({
    queryKey: ["admin", "system", "tiktok"],
    queryFn: () => adminFetch<AdminTikTokStatusResponse>("/api/admin/system/tiktok"),
    enabled,
  });
}

export async function adminTikTokPropertyAction(params: {
  action: "add" | "verify";
  domain: string;
}) {
  return adminFetch<{
    ok: boolean;
    domain: string;
    status: number;
    statusLabel: "Pending" | "Verified" | "Failed" | "Unknown";
    signature?: string;
    message: string;
    rawDetails?: string;
  }>("/api/admin/system/tiktok/property", {
    method: "POST",
    body: JSON.stringify(params),
  });
}

export async function adminTikTokRegisterWebhook(
  callbackUrl?: string,
  eventType: "DIRECT_MESSAGE" | "COMMENT" = "DIRECT_MESSAGE",
) {
  return adminFetch<{
    ok: boolean;
    eventType?: "DIRECT_MESSAGE" | "COMMENT";
    callbackUrl: string;
    message: string;
  }>("/api/admin/system/tiktok/webhook", {
    method: "POST",
    body: JSON.stringify({
      ...(callbackUrl ? { callbackUrl } : {}),
      eventType,
    }),
  });
}

export type AdminSchemaDrift =
  | ({ ok: true } & import("./schema-drift").DriftReport)
  | { ok: false; error: string };

export interface AdminRateLimitOverview {
  windowHours: number;
  blocks: Array<{ policy: string; scope: string; subject: string; path: string; ip_address: string; hits: number; limit_value: number; created_at: string }>;
  topSubjects: Array<{ subject: string; scope: string; policy: string; count: number }>;
  byPolicy: Record<string, number>;
  providers: Array<{ provider: string; used: number; limit: number; windowSeconds: number }>;
  activeCounters: number;
}

export async function adminGetRateLimits() {
  return adminFetch<AdminRateLimitOverview>("/api/admin/rate-limits");
}

export async function adminResetRateLimit(subject: string, reason: string) {
  return adminFetch<{ ok: true; cleared: number }>("/api/admin/rate-limits/reset", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ subject, reason }),
  });
}

export async function adminCheckSchemaDrift() {
  return adminFetch<AdminSchemaDrift>("/api/admin/database/drift");
}

export async function adminDownloadSchemaDoc() {
  const token = await getAccessToken();
  if (!token) throw new Error("Authentication required.");
  const res = await withImpersonationFetch("/api/admin/database/schema-doc.md", {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw new Error("Could not download schema documentation.");
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement("a");
  a.href = url;
  a.download = "selliboo-database-schema.md";
  a.click();
  URL.revokeObjectURL(url);
}

export async function adminReplayWebhook(webhookId: string) {
  return adminFetch<{ ok: boolean; httpStatus: number; detail: string }>(
    `/api/admin/webhooks/${encodeURIComponent(webhookId)}/replay`,
    { method: "POST" },
  );
}

export async function adminDrainWebhookQueue() {
  return adminFetch<{
    ok: true;
    recovered: { recoveredIds: string[] };
    drained: { processed: number; completed: number; deadLettered: number };
  }>("/api/admin/webhooks/queue/drain", { method: "POST" });
}

export async function adminReplayWebhookQueueJob(jobId: string, force = false) {
  return adminFetch<{ ok: boolean; httpStatus: number; detail: string }>(
    `/api/admin/webhooks/queue/${encodeURIComponent(jobId)}/replay`,
    {
      method: "POST",
      body: JSON.stringify({ force }),
    },
  );
}

export async function adminCreateBroadcast(payload: {
  title: string;
  body: string;
  severity: "info" | "warning" | "critical";
  targetPlan: "all" | UnifiedPlanId;
  targetStatus: "all" | "active" | "suspended";
  targetUserId?: string;
  dismissible: boolean;
  expiresAt?: string;
}) {
  return adminFetch<{ ok: true; broadcast: AdminBroadcastRecord }>("/api/admin/broadcasts", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function adminToggleBroadcast(id: string, active: boolean) {
  return adminFetch<{ ok: true }>(`/api/admin/broadcasts/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify({ active }),
  });
}

export async function adminResolveAppeal(
  id: string,
  payload: { status: "approved" | "rejected"; resolutionNotes: string },
) {
  return adminFetch<{ ok: true }>(`/api/admin/appeals/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export async function adminInviteStaff(payload: { email: string; role: StaffRole; reason: string }) {
  return adminFetch<{ ok: true; inviteUrl: string; invite: AdminStaffInvite }>("/api/admin/team/invites", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function adminRevokeStaffInvite(inviteId: string) {
  return adminFetch<{ ok: true }>(`/api/admin/team/invites/${encodeURIComponent(inviteId)}`, {
    method: "DELETE",
  });
}

export async function adminChangeStaff(
  userId: string,
  payload: { action: "suspend" | "reactivate" | "revoke" | "change_role"; role?: StaffRole; reason: string },
) {
  return adminFetch<{ ok: true; sessionsRevoked: number }>(`/api/admin/team/${encodeURIComponent(userId)}`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export async function acceptStaffInvite(token: string) {
  return adminFetch<{ ok: true; staffRole: StaffRole }>("/api/admin/team/invites/accept", {
    method: "POST",
    body: JSON.stringify({ token }),
  });
}

export async function downloadServerAdminCsv(
  resource: "merchants" | "storefronts" | "orders" | "products" | "channels" | "ledger" | "audit",
): Promise<void> {
  const token = await getAccessToken();
  if (!token) throw new Error("Authentication required.");
  const res = await fetch(`/api/admin/export/${resource}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    let msg = `Export failed (${res.status})`;
    try {
      const j = (await res.json()) as { error?: string };
      if (j.error) msg = j.error;
    } catch {
      // Ignore parse error
    }
    throw new Error(msg);
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `selliboo-${resource}-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

// ── Workspace records CRUD (Super Admin) ─────────────────────────────────────

export type WorkspaceRecord = Record<string, unknown> & { id: string; created_at: string };

export function useAdminWorkspaceRecords(userId: string, resource: string, q: string, page: number) {
  const qs = new URLSearchParams({ q, page: String(page) }).toString();
  return useQuery({
    queryKey: ["admin", "records", userId, resource, q, page],
    queryFn: () =>
      adminFetch<{ records: WorkspaceRecord[]; total: number; page: number; pageSize: number }>(
        `/api/admin/merchants/${encodeURIComponent(userId)}/records/${resource}?${qs}`,
      ),
  });
}

export async function adminCreateWorkspaceRecord(userId: string, resource: string, data: Record<string, unknown>) {
  return adminFetch<{ ok: true; record: WorkspaceRecord }>(
    `/api/admin/merchants/${encodeURIComponent(userId)}/records/${resource}`,
    { method: "POST", body: JSON.stringify(data) },
  );
}

export async function adminUpdateWorkspaceRecord(
  userId: string,
  resource: string,
  id: string,
  data: Record<string, unknown>,
) {
  return adminFetch<{ ok: true; record: WorkspaceRecord }>(
    `/api/admin/merchants/${encodeURIComponent(userId)}/records/${resource}/${encodeURIComponent(id)}`,
    { method: "PATCH", body: JSON.stringify(data) },
  );
}

export async function adminDeleteWorkspaceRecord(userId: string, resource: string, id: string) {
  return adminFetch<{ ok: true }>(
    `/api/admin/merchants/${encodeURIComponent(userId)}/records/${resource}/${encodeURIComponent(id)}`,
    { method: "DELETE" },
  );
}

export async function adminCreateMerchant(payload: import("@/lib/admin-records").CreateMerchantInput) {
  return adminFetch<{ ok: true; userId: string }>(`/api/admin/merchants`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

// ── Per-merchant custom rate limits ──────────────────────────────────────────
export type AdminMerchantLimit = import("@/lib/rate-limit-policy").MerchantLimit & {
  note: string;
  used: number;
  updated_at: string;
};

export function useAdminMerchantLimits(userId: string) {
  return useQuery({
    queryKey: ["admin", "merchant-limits", userId],
    queryFn: () =>
      adminFetch<{ limits: AdminMerchantLimit[] }>(`/api/admin/merchants/${encodeURIComponent(userId)}/rate-limits`),
  });
}

export async function adminSaveMerchantLimit(
  userId: string,
  id: string | null,
  data: Partial<import("@/lib/admin-records").MerchantLimitInput>,
) {
  const base = `/api/admin/merchants/${encodeURIComponent(userId)}/rate-limits`;
  return adminFetch<{ ok: true }>(id ? `${base}/${encodeURIComponent(id)}` : base, {
    method: id ? "PATCH" : "POST",
    body: JSON.stringify(data),
  });
}

export async function adminDeleteMerchantLimit(userId: string, id: string) {
  return adminFetch<{ ok: true }>(
    `/api/admin/merchants/${encodeURIComponent(userId)}/rate-limits/${encodeURIComponent(id)}`,
    { method: "DELETE" },
  );
}

// ── Operational health ───────────────────────────────────────────────────────
export interface AdminHealthCheck {
  area: string;
  key: string;
  status: "ok" | "degraded" | "down";
  summary: string;
  latencyMs?: number;
  metrics?: Record<string, number | string | null>;
}
export interface AdminOpsAlert {
  id: string;
  area: string;
  severity: "warning" | "critical";
  title: string;
  status: "open" | "acknowledged" | "resolved";
  first_seen_at: string;
  last_seen_at: string;
  resolved_at: string | null;
  notify_last_result: string;
}
export function useAdminHealth() {
  return useQuery({
    queryKey: ["admin", "health"],
    queryFn: () =>
      adminFetch<{ overall: string; checks: AdminHealthCheck[]; alerts: AdminOpsAlert[]; checkedAt: string }>("/api/admin/health"),
    refetchInterval: 60_000,
  });
}
export function useAdminWorkerHealth() {
  return useQuery({
    queryKey: ["admin", "health", "workers"],
    queryFn: () =>
      adminFetch<{
        workers: { queue: { byStatus: Record<string, number>; retried: number; openDeadLetters: number }; heartbeats: { id: string; last_seen_at: string }[]; openRefunds: Record<string, number> } | null;
        providers: { provider: string; hour_start: string; calls: number; errors: number; total_latency_ms: number; max_latency_ms: number; last_error_status: number | null }[];
      }>("/api/admin/health/workers"),
  });
}
export const adminRunHealthMonitor = () =>
  adminFetch<{ opened: number; resolved: number; notified: number }>("/api/admin/health/run", { method: "POST" });
export const adminSetOpsAlertStatus = (id: string, status: "acknowledged" | "resolved") =>
  adminFetch<{ ok: true }>(`/api/admin/health/alerts/${encodeURIComponent(id)}`, { method: "POST", body: JSON.stringify({ status }) });

export interface AdminHealthLogEntry {
  id: string;
  timestamp: string;
  source: "runner" | "healthcheck" | "monitor" | "recovery" | "alert" | "job";
  status: "ok" | "warn" | "error";
  title: string;
  detail: string;
  durationMs?: number | null;
}

export interface AdminHealthLogsResponse {
  checkedAt: string;
  runner: {
    status: "healthy" | "degraded" | "missing";
    lastRunAt: string | null;
    ageSeconds: number | null;
    healthyThresholdSeconds: number;
    cronSecretConfigured: boolean;
    lastSummary: {
      ok: boolean | null;
      ran: number;
      failed: number;
      skipped: number;
      remaining: number;
      durationMs: number | null;
      lastError: string | null;
    };
  };
  healthcheck: {
    configured: boolean;
    valid: boolean;
    host: string | null;
    reason: string | null;
    lastPingAt: string | null;
    lastPingOk: boolean | null;
    lastPingStatus: number | null;
    lastPingLatencyMs: number | null;
    lastPingError: string | null;
    history: Array<{
      at: string;
      ok: boolean;
      trigger: string;
      durationMs?: number;
      httpStatus?: number | null;
      error?: string | null;
    }>;
  };
  heartbeats: Array<{ id: string; last_seen_at: string; detail: Record<string, unknown> }>;
  jobCounts: Record<string, number>;
  attentionJobs: Array<{
    id: string;
    kind: string;
    platform: string;
    source_id: string;
    status: string;
    attempts: number;
    run_at: string;
    last_error: string | null;
    updated_at: string;
    provider_id: string | null;
  }>;
  logs: AdminHealthLogEntry[];
}

export function useAdminHealthLogs() {
  return useQuery({
    queryKey: ["admin", "health", "logs"],
    queryFn: () => adminFetch<AdminHealthLogsResponse>("/api/admin/health/logs"),
    refetchInterval: 30_000,
  });
}

export const adminPingHealthcheck = () =>
  adminFetch<{
    configured: boolean;
    ok: boolean;
    status: number | null;
    latencyMs: number | null;
    host: string | null;
    error: string | null;
  }>("/api/admin/health/ping-healthcheck", { method: "POST" });

export const adminRunSchedulerRunner = () =>
  adminFetch<{
    ok: boolean;
    ran: number;
    failed: number;
    skipped: number;
    remaining: number;
    durationMs: number;
    monitorRan: boolean;
  }>("/api/admin/health/run-runner", { method: "POST" });

