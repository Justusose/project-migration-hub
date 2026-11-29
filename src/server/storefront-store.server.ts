import { mkdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";
import {
  extractStoreSlugFromHost,
  type ChannelHealthStatus,
  type InboxQuickReply,
  type InboxStaffMember,
  type InboxSuggestedReply,
  type InboxThreadMeta,
  type PaymentRecord,
  type PendingStorefrontInquiry,
  type PendingStorefrontOrder,
  type StorefrontSnapshot,
  type TenantInboxWorkspacePublic,
  type TenantOrdersWorkspace,
  type TenantPaymentsWorkspace,
  type TenantSettingsWorkspace,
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

export interface TenantWhatsAppChannel {
  connected: boolean;
  connectionMode?: "oauth" | "easy" | "manual" | undefined;
  phoneNumberId: string;
  displayPhone: string;
  accessToken?: string | undefined;
  verifyToken?: string | undefined;
  appSecret?: string | undefined;
  lastHealthCheck?: ChannelHealthStatus | undefined;
  updatedAt: string;
}

export interface TenantInstagramChannel {
  connected: boolean;
  connectionMode?: "oauth" | "easy" | "manual" | undefined;
  accountId: string;
  handle: string;
  accessToken?: string | undefined;
  verifyToken?: string | undefined;
  appSecret?: string | undefined;
  lastHealthCheck?: ChannelHealthStatus | undefined;
  updatedAt: string;
}

export interface TenantFacebookChannel {
  connected: boolean;
  connectionMode?: "oauth" | "easy" | "manual" | undefined;
  pageId: string;
  pageName: string;
  accessToken?: string | undefined;
  verifyToken?: string | undefined;
  appSecret?: string | undefined;
  lastHealthCheck?: ChannelHealthStatus | undefined;
  updatedAt: string;
}

export interface TenantTikTokChannel {
  connected: boolean;
  connectionMode?: "oauth" | undefined;
  openId: string;
  displayName: string;
  accessToken?: string | undefined;
  refreshToken?: string | undefined;
  tokenExpiresAt?: string | undefined;
  lastHealthCheck?: ChannelHealthStatus | undefined;
  updatedAt: string;
}

export interface TenantSocialChannels {
  userId: string;
  tiktok?: TenantTikTokChannel | undefined;
  whatsapp?: TenantWhatsAppChannel | undefined;
  instagram?: TenantInstagramChannel | undefined;
  facebook?: TenantFacebookChannel | undefined;
  externalContacts?: Record<string, string> | undefined;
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

interface StoreDataFile {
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
  mediaIndex: Record<string, StoredInboxMediaMeta>;
  catalogMediaIndex: Record<string, StoredCatalogMediaMeta>;
}

const DEFAULT_SUPABASE_URL = "https://vjmftozvmglitnkeikiz.supabase.co";
const STORAGE_BUCKET = "oja-storefronts";
const STORAGE_OBJECT = "storefronts.json";

const IS_VERCEL = Boolean(process.env["VERCEL"]);
const DATA_DIR = IS_VERCEL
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
  if (!serviceKey) return null;
  const url =
    process.env["SUPABASE_URL"]?.trim() ||
    process.env["VITE_SUPABASE_URL"]?.trim() ||
    DEFAULT_SUPABASE_URL;
  return { url, serviceKey };
}

function getSupabaseAdminClient() {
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
    mediaIndex: parsed.mediaIndex && typeof parsed.mediaIndex === "object" ? parsed.mediaIndex : {},
    catalogMediaIndex:
      parsed.catalogMediaIndex && typeof parsed.catalogMediaIndex === "object"
        ? parsed.catalogMediaIndex
        : {},
  };
}

let writeChain: Promise<void> = Promise.resolve();

async function readStoreFile(): Promise<StoreDataFile> {
  const admin = getSupabaseAdminClient();
  if (admin) {
    const { data, error } = await admin.storage.from(STORAGE_BUCKET).download(STORAGE_OBJECT);
    if (!error && data) {
      const text = await data.text();
      const parsed = JSON.parse(text) as Partial<StoreDataFile>;
      return normalizeStoreData(parsed);
    }
    // If bucket or file hasn't been created yet, return empty store rather than stale /tmp
    if (error) {
      return normalizeStoreData({});
    }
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

async function writeStoreFile(data: StoreDataFile): Promise<void> {
  const payload = JSON.stringify(data, null, 2);
  const admin = getSupabaseAdminClient();
  if (admin) {
    await ensureStorageBucket(admin);
    const { error } = await admin.storage
      .from(STORAGE_BUCKET)
      .upload(STORAGE_OBJECT, Buffer.from(payload, "utf8"), {
        contentType: "application/json",
        upsert: true,
      });
    if (error) {
      throw new Error(`Could not save storefront to Supabase Storage: ${error.message}`);
    }
    return;
  }

  assertConfinedDataPath(DATA_FILE);
  await mkdir(DATA_DIR, { recursive: true });
  await writeFile(DATA_FILE, payload, "utf8");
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
  const data = await readStoreFile();
  return data.storefronts[slug] ?? null;
}

export async function findStorefrontSlugByHost(hostHeader: string): Promise<string | null> {
  const subSlug = extractStoreSlugFromHost(hostHeader);
  if (subSlug) return subSlug;

  const cleanHost =
    (hostHeader || "").split(",")[0]?.trim().toLowerCase().replace(/:\d+$/, "") ?? "";
  if (!cleanHost) return null;

  const data = await readStoreFile();
  const matched = Object.values(data.storefronts).find(
    (s) => s.published && s.customDomain && s.customDomain.trim().toLowerCase() === cleanHost,
  );
  return matched ? matched.slug : null;
}

export async function getStorefrontByUserId(userId: string): Promise<StorefrontSnapshot | null> {
  const data = await readStoreFile();
  return Object.values(data.storefronts).find((s) => s.userId === userId) ?? null;
}

export async function getStorefrontByPhoneDigits(
  phoneDigits: string,
): Promise<StorefrontSnapshot | null> {
  if (!phoneDigits) return null;
  const data = await readStoreFile();
  const tail = phoneDigits.slice(-10);
  return (
    Object.values(data.storefronts).find((s) => {
      const digits = s.whatsappPhone.replace(/\D/g, "");
      return digits.length >= 10 && digits.slice(-10) === tail;
    }) ?? null
  );
}

export async function getTenantChannels(userId: string): Promise<TenantSocialChannels | null> {
  const data = await readStoreFile();
  return data.channels[userId] ?? null;
}

export function upsertTenantChannels(
  userId: string,
  updater: (current: TenantSocialChannels) => TenantSocialChannels,
): Promise<TenantSocialChannels> {
  return serialized(async () => {
    const data = await readStoreFile();
    const current: TenantSocialChannels = data.channels[userId] ?? { userId };
    const next = updater(current);
    data.channels[userId] = next;
    await writeStoreFile(data);
    await mirrorSocialConnections(userId, next);
    return next;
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
    rows.push(base("whatsapp", ch.whatsapp.phoneNumberId, ch.whatsapp.displayPhone, ch.whatsapp.accessToken));
  if (ch.instagram?.connected)
    rows.push(base("instagram", ch.instagram.accountId, ch.instagram.handle, ch.instagram.accessToken));
  if (ch.facebook?.connected)
    rows.push(base("facebook", ch.facebook.pageId, ch.facebook.pageName, ch.facebook.accessToken));
  if (ch.tiktok?.connected)
    rows.push({
      ...base("tiktok", ch.tiktok.openId, ch.tiktok.displayName, ch.tiktok.accessToken),
      refresh_token: ch.tiktok.refreshToken || null,
      token_expires_at: ch.tiktok.tokenExpiresAt || null,
    });
  return rows;
}

/** Keeps public.social_connections (service-managed tokens) in step with the tenant channel store. */
async function mirrorSocialConnections(userId: string, ch: TenantSocialChannels): Promise<void> {
  const cfg = getSupabaseAdminConfig();
  if (!cfg) return;
  const headers = {
    apikey: cfg.serviceKey,
    Authorization: `Bearer ${cfg.serviceKey}`,
    "content-type": "application/json",
  };
  const rows = socialConnectionRows({ ...ch, userId });
  const keep = rows.map((r) => r.platform);
  try {
    if (rows.length) {
      await fetch(`${cfg.url}/rest/v1/social_connections?on_conflict=user_id,platform`, {
        method: "POST",
        headers: { ...headers, Prefer: "resolution=merge-duplicates,return=minimal" },
        body: JSON.stringify(rows),
      });
    }
    const filter = keep.length ? `&platform=not.in.(${keep.join(",")})` : "";
    await fetch(
      `${cfg.url}/rest/v1/social_connections?user_id=eq.${encodeURIComponent(userId)}${filter}`,
      { method: "DELETE", headers },
    );
  } catch (err) {
    console.error("social_connections mirror failed", err);
  }
}

export function saveTenantExternalContact(
  userId: string,
  channel: string,
  customerName: string,
  externalId: string,
): Promise<void> {
  const cleanId = externalId.trim();
  const key = `${channel.toLowerCase()}:${customerName.trim().toLowerCase()}`;
  if (!cleanId || !customerName.trim()) return Promise.resolve();
  return serialized(async () => {
    const data = await readStoreFile();
    const current: TenantSocialChannels = data.channels[userId] ?? { userId };
    current.externalContacts = {
      ...(current.externalContacts ?? {}),
      [key]: cleanId,
    };
    data.channels[userId] = current;
    await writeStoreFile(data);
  });
}

export async function getTenantExternalContact(
  userId: string,
  channel: string,
  customerName: string,
): Promise<string | null> {
  const data = await readStoreFile();
  const key = `${channel.toLowerCase()}:${customerName.trim().toLowerCase()}`;
  return data.channels[userId]?.externalContacts?.[key] ?? null;
}

export async function findTenantByWhatsAppMetadata(params: {
  phoneNumberId?: string | undefined;
  displayPhone?: string | undefined;
}): Promise<{
  userId: string;
  slug: string;
  channels: TenantSocialChannels | null;
} | null> {
  const data = await readStoreFile();
  const cleanId = params.phoneNumberId?.trim();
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
  }

  const digits = (params.displayPhone ?? "").replace(/\D/g, "");
  if (digits.length >= 10) {
    const tail = digits.slice(-10);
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

export async function findTenantByTikTokOpenId(openId: string): Promise<{
  userId: string;
  slug: string;
  channels: TenantSocialChannels;
} | null> {
  const cleanId = openId.trim();
  if (!cleanId) return null;
  const data = await readStoreFile();
  const matchedCh = Object.values(data.channels).find(
    (ch) => ch.tiktok?.connected && ch.tiktok.openId.trim() === cleanId,
  );
  if (!matchedCh) return null;
  const sf = Object.values(data.storefronts).find((s) => s.userId === matchedCh.userId);
  return { userId: matchedCh.userId, slug: sf?.slug || "shop", channels: matchedCh };
}

export function upsertStorefront(
  snapshot: StorefrontSnapshot,
): Promise<{ ok: true; snapshot: StorefrontSnapshot } | { ok: false; conflict: string }> {
  return serialized(async () => {
    const data = await readStoreFile();
    const existingSlugOwner = data.storefronts[snapshot.slug];
    if (existingSlugOwner && existingSlugOwner.userId !== snapshot.userId) {
      return {
        ok: false,
        conflict: `The shop link "${snapshot.slug}" is already taken.`,
      };
    }
    let previousTrust = existingSlugOwner?.trust;
    for (const [key, val] of Object.entries(data.storefronts)) {
      if (val.userId === snapshot.userId && key !== snapshot.slug) {
        if (!previousTrust && val.trust) previousTrust = val.trust;
        delete data.storefronts[key];
      }
    }
    const resolvedTrust = snapshot.trust ?? previousTrust;
    const saved: StorefrontSnapshot = {
      ...snapshot,
      ...(resolvedTrust ? { trust: resolvedTrust } : {}),
      updatedAt: new Date().toISOString(),
    };
    data.storefronts[snapshot.slug] = saved;
    await writeStoreFile(data);
    return { ok: true, snapshot: saved };
  });
}

export function updateStorefrontPhoneForUser(userId: string, displayPhone: string): Promise<void> {
  const cleanPhone = displayPhone.trim();
  if (!cleanPhone) return Promise.resolve();
  return serialized(async () => {
    const data = await readStoreFile();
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
    const data = await readStoreFile();
    data.orders.unshift(order);
    await writeStoreFile(data);
    return order;
  });
}

export function markOrderPaidByReference(
  reference: string,
): Promise<PendingStorefrontOrder | null> {
  return serialized(async () => {
    const data = await readStoreFile();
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
  amountPaidNaira: number;
  paystackStatus: string;
  paystackChannel?: string | undefined;
  paidAt?: string | undefined;
}): Promise<{
  userId: string;
  paymentRecord: PaymentRecord;
  pendingOrder: PendingStorefrontOrder | null;
  autoSendReceipt: boolean;
} | null> {
  return serialized(async () => {
    const data = await readStoreFile();
    const now = new Date().toISOString();
    const cleanRef = params.reference.trim();

    let targetUserId = "";
    let existingRec: PaymentRecord | undefined;

    for (const [uid, pws] of Object.entries(data.paymentWorkspaces)) {
      const found = Object.values(pws.transactions).find((t) => t.reference.trim() === cleanRef);
      if (found) {
        targetUserId = uid;
        existingRec = found;
        break;
      }
    }

    const pendingOrder = data.orders.find((o) => o.paymentReference === cleanRef) ?? null;
    if (!targetUserId && pendingOrder) {
      targetUserId = pendingOrder.userId;
    }

    if (!targetUserId) return null;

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
    const isSameRef = existingRec?.reference === cleanRef;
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

    const match = matchPaymentStatus({
      amountPaid: effectivePaid,
      expectedCheckoutAmount: expectedCheckout,
      orderAmount,
      paystackStatus: params.paystackStatus,
      expiresAt: existingRec?.expiresAt,
    });

    const isSettlingStatus = match.status === "confirmed" || match.status === "overpaid";
    const paidAt =
      isSettlingStatus || match.status === "part-paid"
        ? params.paidAt || existingRec?.paidAt || now
        : existingRec?.paidAt;

    const settlementStatus = computeSettlementStatus({
      paymentStatus: match.status,
      paidAt,
      payoutSchedule: settings.payments.payoutSchedule,
      explicitStatus: existingRec?.settlementStatus,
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
      paystackStatus: params.paystackStatus,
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
      refundReference: existingRec?.refundReference || "",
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
  return serialized(async () => {
    const data = await readStoreFile();
    return data.orders.find((o) => o.paymentReference === reference) ?? null;
  });
}

export function getPendingOrderByNumber(
  userId: string,
  orderNumber: number,
): Promise<PendingStorefrontOrder | null> {
  return serialized(async () => {
    const data = await readStoreFile();
    return data.orders.find((o) => o.userId === userId && o.orderNumber === orderNumber) ?? null;
  });
}

export function getNextOrderNumberForUser(userId: string): Promise<number> {
  return serialized(async () => {
    const data = await readStoreFile();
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
    const data = await readStoreFile();
    data.inquiries.unshift(inquiry);
    await writeStoreFile(data);
    return inquiry;
  });
}

export async function getPendingItemsForUser(userId: string): Promise<{
  orders: PendingStorefrontOrder[];
  inquiries: PendingStorefrontInquiry[];
}> {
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
    const data = await readStoreFile();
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
  const data = await readStoreFile();
  return ensureWorkspace(data.inboxWorkspaces[userId]);
}

export function updateTenantThreadMeta(
  userId: string,
  conversationId: string,
  patch: Partial<InboxThreadMeta>,
): Promise<InboxThreadMeta> {
  return serialized(async () => {
    const data = await readStoreFile();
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

export function saveTenantQuickReplies(
  userId: string,
  quickReplies: InboxQuickReply[],
): Promise<InboxQuickReply[]> {
  return serialized(async () => {
    const data = await readStoreFile();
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
    const data = await readStoreFile();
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
    const data = await readStoreFile();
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

    const data = await readStoreFile();
    data.mediaIndex[params.mediaId] = meta;
    await writeStoreFile(data);
    return meta;
  });
}

export async function readTenantInboxMedia(
  userId: string,
  mediaId: string,
): Promise<{ meta: StoredInboxMediaMeta; bytes: Buffer } | null> {
  if (!SAFE_MEDIA_ID_REGEX.test(mediaId)) return null;
  const data = await readStoreFile();
  const meta = data.mediaIndex[mediaId];
  if (!meta || meta.userId !== userId) return null;

  const admin = getSupabaseAdminClient();
  if (admin) {
    const { data: blob, error } = await admin.storage
      .from(STORAGE_BUCKET)
      .download(meta.storageKey);
    if (!error && blob) {
      const ab = await blob.arrayBuffer();
      return { meta, bytes: Buffer.from(ab) };
    }
    return null;
  }

  const localPath = path.resolve(DATA_DIR, "media", userId, mediaId);
  assertConfinedDataPath(localPath);
  try {
    const bytes = await readFile(localPath);
    return { meta, bytes };
  } catch {
    return null;
  }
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

    const data = await readStoreFile();
    data.catalogMediaIndex[params.mediaId] = meta;
    await writeStoreFile(data);
    return meta;
  });
}

export async function readPublicCatalogMedia(
  mediaId: string,
): Promise<{ meta: StoredCatalogMediaMeta; bytes: Buffer } | null> {
  if (!SAFE_MEDIA_ID_REGEX.test(mediaId)) return null;
  const data = await readStoreFile();
  const meta = data.catalogMediaIndex[mediaId];
  if (!meta) return null;

  const admin = getSupabaseAdminClient();
  if (admin) {
    const { data: blob, error } = await admin.storage
      .from(STORAGE_BUCKET)
      .download(meta.storageKey);
    if (!error && blob) {
      const ab = await blob.arrayBuffer();
      return { meta, bytes: Buffer.from(ab) };
    }
    return null;
  }

  const localPath = path.resolve(DATA_DIR, "catalog-media", meta.userId, mediaId);
  assertConfinedDataPath(localPath);
  try {
    const bytes = await readFile(localPath);
    return { meta, bytes };
  } catch {
    return null;
  }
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
      planId: "starter",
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
    notifications: { ...def.notifications, ...(raw.notifications ?? {}) },
    billing: {
      ...def.billing,
      ...(raw.billing ?? {}),
      invoices: Array.isArray(raw.billing?.invoices) ? raw.billing.invoices : def.billing.invoices,
    },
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
  const data = await readStoreFile();
  return mergeSettingsWorkspace(data.settingsWorkspaces[userId]);
}

export function updateTenantSettingsWorkspace(
  userId: string,
  updater: (current: TenantSettingsWorkspace) => TenantSettingsWorkspace,
): Promise<TenantSettingsWorkspace> {
  return serialized(async () => {
    const data = await readStoreFile();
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
    const data = await readStoreFile();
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
    const data = await readStoreFile();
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
    const data = await readStoreFile();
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
    const latestData = await readStoreFile();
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
    const data = await readStoreFile();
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
    const data = await readStoreFile();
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
    const data = await readStoreFile();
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
  pendingOrders: PendingStorefrontOrder[];
  pendingInquiries: PendingStorefrontInquiry[];
}> {
  const data = await readStoreFile();
  const storefront = Object.values(data.storefronts).find((s) => s.userId === userId) ?? null;
  const ch = data.channels[userId];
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
    pendingOrders: data.orders.filter((o) => o.userId === userId),
    pendingInquiries: data.inquiries.filter((i) => i.userId === userId),
  };
}

export function deleteAllTenantData(userId: string): Promise<void> {
  return serialized(async () => {
    const data = await readStoreFile();
    for (const [slug, sf] of Object.entries(data.storefronts)) {
      if (sf.userId === userId) {
        delete data.storefronts[slug];
      }
    }
    data.orders = data.orders.filter((o) => o.userId !== userId);
    data.inquiries = data.inquiries.filter((i) => i.userId !== userId);
    delete data.channels[userId];
    delete data.inboxWorkspaces[userId];
    delete data.settingsWorkspaces[userId];
    delete data.ordersWorkspaces[userId];
    delete data.paymentWorkspaces[userId];
    delete data.customerWorkspaces[userId];
    delete data.followUpsWorkspaces[userId];
    delete data.catalogWorkspaces[userId];
    delete data.insightsWorkspaces[userId];
    for (const [mediaId, meta] of Object.entries(data.mediaIndex)) {
      if (meta.userId === userId) {
        delete data.mediaIndex[mediaId];
      }
    }
    for (const [mediaId, meta] of Object.entries(data.catalogMediaIndex)) {
      if (meta.userId === userId) {
        delete data.catalogMediaIndex[mediaId];
      }
    }
    await writeStoreFile(data);
  });
}
