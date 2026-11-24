import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type {
  PendingStorefrontInquiry,
  PendingStorefrontOrder,
  StorefrontSnapshot,
} from "../lib/storefront-types";

interface StoreDataFile {
  storefronts: Record<string, StorefrontSnapshot>;
  orders: PendingStorefrontOrder[];
  inquiries: PendingStorefrontInquiry[];
}

const DATA_DIR = path.resolve(process.cwd(), ".oja-data");
const DATA_FILE = path.resolve(DATA_DIR, "storefronts.json");

function assertConfinedDataPath(target: string): void {
  if (!target.startsWith(DATA_DIR + path.sep)) {
    throw new Error("Invalid data path outside .oja-data");
  }
}

let writeChain: Promise<void> = Promise.resolve();

async function readStoreFile(): Promise<StoreDataFile> {
  assertConfinedDataPath(DATA_FILE);
  try {
    const raw = await readFile(DATA_FILE, "utf8");
    const parsed = JSON.parse(raw) as Partial<StoreDataFile>;
    return {
      storefronts:
        parsed.storefronts && typeof parsed.storefronts === "object" ? parsed.storefronts : {},
      orders: Array.isArray(parsed.orders) ? parsed.orders : [],
      inquiries: Array.isArray(parsed.inquiries) ? parsed.inquiries : [],
    };
  } catch {
    return { storefronts: {}, orders: [], inquiries: [] };
  }
}

async function writeStoreFile(data: StoreDataFile): Promise<void> {
  assertConfinedDataPath(DATA_FILE);
  await mkdir(DATA_DIR, { recursive: true });
  await writeFile(DATA_FILE, JSON.stringify(data, null, 2), "utf8");
}

function serialized<T>(fn: () => Promise<T>): Promise<T> {
  const next = writeChain.then(fn, fn);
  writeChain = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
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

export function upsertStorefront(
  snapshot: StorefrontSnapshot,
): Promise<{ ok: true; snapshot: StorefrontSnapshot } | { ok: false; conflict: string }> {
  return serialized(async () => {
    const data = await readStoreFile();
    const existingSlugOwner = data.storefronts[snapshot.slug];
    if (existingSlugOwner && existingSlugOwner.userId !== snapshot.userId) {
      return { ok: false, conflict: `The shop link "${snapshot.slug}" is already taken.` };
    }
    // Remove previous slug if user renamed their shop slug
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
