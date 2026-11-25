import { mkdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";
import type {
  PendingStorefrontInquiry,
  PendingStorefrontOrder,
  StorefrontSnapshot,
} from "../lib/storefront-types";

export interface TenantWhatsAppChannel {
  connected: boolean;
  phoneNumberId: string;
  displayPhone: string;
  accessToken?: string | undefined;
  verifyToken?: string | undefined;
  appSecret?: string | undefined;
  updatedAt: string;
}

export interface TenantInstagramChannel {
  connected: boolean;
  accountId: string;
  handle: string;
  accessToken?: string | undefined;
  verifyToken?: string | undefined;
  appSecret?: string | undefined;
  updatedAt: string;
}

export interface TenantFacebookChannel {
  connected: boolean;
  pageId: string;
  pageName: string;
  accessToken?: string | undefined;
  verifyToken?: string | undefined;
  appSecret?: string | undefined;
  updatedAt: string;
}

export interface TenantSocialChannels {
  userId: string;
  whatsapp?: TenantWhatsAppChannel | undefined;
  instagram?: TenantInstagramChannel | undefined;
  facebook?: TenantFacebookChannel | undefined;
  externalContacts?: Record<string, string> | undefined;
}

interface StoreDataFile {
  storefronts: Record<string, StorefrontSnapshot>;
  orders: PendingStorefrontOrder[];
  inquiries: PendingStorefrontInquiry[];
  channels: Record<string, TenantSocialChannels>;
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
      return { storefronts: {}, orders: [], inquiries: [], channels: {} };
    }
  }

  assertConfinedDataPath(DATA_FILE);
  try {
    const raw = await readFile(DATA_FILE, "utf8");
    const parsed = JSON.parse(raw) as Partial<StoreDataFile>;
    return normalizeStoreData(parsed);
  } catch {
    return { storefronts: {}, orders: [], inquiries: [], channels: {} };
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
    return next;
  });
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
    for (const [key, val] of Object.entries(data.storefronts)) {
      if (val.userId === snapshot.userId && key !== snapshot.slug) {
        delete data.storefronts[key];
      }
    }
    const saved: StorefrontSnapshot = {
      ...snapshot,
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
    await writeStoreFile(data);
    return order;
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
