import crypto from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { Database } from "../integrations/supabase/types";
import {
  CatalogMediaItemSchema,
  CatalogProductSchema,
  CatalogSourceChannelSchema,
  CatalogVariantOptionSchema,
  CatalogVariantSchema,
  catalogProductToStorefrontProduct,
  parseNairaPriceInput,
  type CatalogImportLog,
  type CatalogProduct,
  type ImportedCatalogDraft,
} from "../lib/catalog";
import {
  DeliveryAreaItemSchema,
  extractSubdomainSlugFromSavedDomain,
  isSafeHttpOrLocalUrl,
  slugifyShopName,
  type StorefrontProduct,
} from "../lib/storefront-types";
import {
  getStorefrontByUserId,
  getTenantCatalogWorkspace,
  getTenantChannels,
  getTenantSettingsWorkspace,
  isPersistentStorageConfigured,
  readPublicCatalogMedia,
  savePublicCatalogMedia,
  updateTenantCatalogWorkspace,
  updateTenantSettingsWorkspace,
  upsertStorefront,
} from "./storefront-store.server";

export interface CatalogRouteDeps {
  verifySupabaseUser: (
    request: Request,
  ) => Promise<{ id: string; email?: string | undefined } | null>;
  getUserScopedSupabaseClient: (request: Request) => SupabaseClient<Database> | null;
  jsonResponse: (data: unknown, status?: number) => Response;
}

const ALLOWED_CATALOG_IMAGE_MIMES = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
  "image/gif",
  "image/avif",
]);

const ALLOWED_CATALOG_VIDEO_MIMES = new Set([
  "video/mp4",
  "video/webm",
  "video/quicktime",
  "video/mov",
]);

const MAX_IMAGE_BYTES = 6 * 1024 * 1024;
const MAX_VIDEO_BYTES = 18 * 1024 * 1024;

const ProductUpsertInputSchema = z.object({
  name: z.string().trim().min(1, "Enter a product name").max(160),
  sku: z.string().trim().max(80).default(""),
  category: z.string().trim().max(80).default(""),
  description: z.string().trim().max(1500).default(""),
  price: z.number().int().min(0).max(500_000_000),
  compareAtPrice: z.number().int().min(0).max(500_000_000).nullable().optional(),
  available: z.boolean().default(true),
  trackStock: z.boolean().default(true),
  stockCount: z.number().int().min(0).max(1_000_000).nullable().default(null),
  lowStockThreshold: z.number().int().min(0).max(10_000).default(5),
  variantOptions: z.array(CatalogVariantOptionSchema).max(4).default([]),
  variants: z.array(CatalogVariantSchema).max(60).default([]),
  photos: z.array(CatalogMediaItemSchema).max(12).default([]),
  videos: z.array(CatalogMediaItemSchema).max(6).default([]),
  sourceChannel: CatalogSourceChannelSchema.default("manual"),
  externalCatalogId: z.string().max(140).optional(),
  quoteNotes: z.string().trim().max(400).default(""),
});

const QuickPatchSchema = z.object({
  available: z.boolean().optional(),
  stockCount: z.number().int().min(0).max(1_000_000).nullable().optional(),
  stockDelta: z.number().int().min(-1000).max(1000).optional(),
});

const DeliveryAreasInputSchema = z.object({
  deliveryAreas: z.array(DeliveryAreaItemSchema).max(30),
});

const CatalogMediaUploadSchema = z.object({
  kind: z.enum(["image", "video"]),
  mimeType: z.string().min(3).max(120),
  base64Data: z.string().min(8).max(26_000_000),
  label: z.string().max(140).optional(),
});

const ImportItemInputSchema = z.object({
  name: z.string().trim().min(1).max(160),
  price: z.number().int().min(0).max(500_000_000),
  compareAtPrice: z.number().int().min(0).max(500_000_000).nullable().optional(),
  sku: z.string().trim().max(80).default(""),
  category: z.string().trim().max(80).default(""),
  description: z.string().trim().max(1500).default(""),
  stockCount: z.number().int().min(0).max(1_000_000).nullable().default(null),
  available: z.boolean().default(true),
  imageUrl: z.string().max(1000).optional(),
  videoUrl: z.string().max(1000).optional(),
  variantSummary: z.string().max(240).optional(),
  externalCatalogId: z.string().max(140).optional(),
});

const SocialImportSchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("meta_api"),
    source: z.enum(["whatsapp", "instagram"]),
    updateExisting: z.boolean().default(true),
  }),
  z.object({
    mode: z.literal("parsed"),
    source: z.enum(["whatsapp", "instagram"]),
    updateExisting: z.boolean().default(true),
    items: z.array(ImportItemInputSchema).min(1).max(250),
  }),
]);

function normalizeMime(raw: string): string {
  const clean = raw.split(";")[0]?.trim().toLowerCase() || "";
  if (clean === "image/jpg") return "image/jpeg";
  if (clean === "video/mov") return "video/quicktime";
  return clean;
}

function mergeHydratedCatalog(params: {
  workspaceProducts: Record<string, CatalogProduct>;
  dbProducts: Array<{
    id: string;
    name: string;
    price: number;
    description: string;
    visible: boolean;
    created_at: string;
    updated_at: string;
  }>;
  storefrontProducts: StorefrontProduct[];
}): CatalogProduct[] {
  const byId = new Map<string, CatalogProduct>();
  const sfById = new Map(params.storefrontProducts.map((p) => [p.id, p]));
  const now = new Date().toISOString();

  for (const [id, prod] of Object.entries(params.workspaceProducts)) {
    const validated = CatalogProductSchema.safeParse(prod);
    if (validated.success) {
      byId.set(id, validated.data);
    }
  }

  for (const dbRow of params.dbProducts) {
    const existing = byId.get(dbRow.id);
    const sf = sfById.get(dbRow.id);
    if (existing) {
      // Keep Supabase core fields aligned if edited externally (e.g. Website page)
      const nextPhotos =
        existing.photos.length > 0
          ? existing.photos
          : sf?.imageUrl && isSafeHttpOrLocalUrl(sf.imageUrl)
            ? [
                {
                  id: `img_${dbRow.id.slice(0, 8)}`,
                  kind: "image" as const,
                  url: sf.imageUrl,
                  mimeType: "",
                  label: dbRow.name,
                },
              ]
            : [];
      byId.set(dbRow.id, {
        ...existing,
        name: dbRow.name || existing.name,
        price: typeof dbRow.price === "number" ? dbRow.price : existing.price,
        description: dbRow.description ?? existing.description,
        available: typeof dbRow.visible === "boolean" ? dbRow.visible : existing.available,
        category: existing.category || sf?.category || "",
        stockCount:
          existing.variants.length === 0 &&
          existing.stockCount === null &&
          typeof sf?.stockCount === "number"
            ? sf.stockCount
            : existing.stockCount,
        photos: nextPhotos,
      });
    } else {
      const photos =
        sf?.imageUrl && isSafeHttpOrLocalUrl(sf.imageUrl)
          ? [
              {
                id: `img_${dbRow.id.slice(0, 8)}`,
                kind: "image" as const,
                url: sf.imageUrl,
                mimeType: "",
                label: dbRow.name,
              },
            ]
          : [];
      byId.set(dbRow.id, {
        id: dbRow.id,
        name: dbRow.name,
        sku: "",
        category: sf?.category || "",
        description: dbRow.description || sf?.description || "",
        price: dbRow.price ?? sf?.price ?? 0,
        compareAtPrice: null,
        available: typeof dbRow.visible === "boolean" ? dbRow.visible : (sf?.visible ?? true),
        trackStock: typeof sf?.stockCount === "number",
        stockCount: typeof sf?.stockCount === "number" ? sf.stockCount : null,
        lowStockThreshold: 5,
        variantOptions: [],
        variants: [],
        photos,
        videos: [],
        sourceChannel: "website",
        quoteNotes: "",
        createdAt: dbRow.created_at || now,
        updatedAt: dbRow.updated_at || now,
      });
    }
  }

  // Also include storefront-only items if any exist without a DB row
  for (const sf of params.storefrontProducts) {
    if (byId.has(sf.id)) continue;
    byId.set(sf.id, {
      id: sf.id,
      name: sf.name,
      sku: "",
      category: sf.category || "",
      description: sf.description || "",
      price: sf.price ?? 0,
      compareAtPrice: null,
      available: sf.visible ?? true,
      trackStock: typeof sf.stockCount === "number",
      stockCount: typeof sf.stockCount === "number" ? sf.stockCount : null,
      lowStockThreshold: 5,
      variantOptions: [],
      variants: [],
      photos:
        sf.imageUrl && isSafeHttpOrLocalUrl(sf.imageUrl)
          ? [
              {
                id: `img_${sf.id.slice(0, 8)}`,
                kind: "image" as const,
                url: sf.imageUrl,
                mimeType: "",
                label: sf.name,
              },
            ]
          : [],
      videos: [],
      sourceChannel: "website",
      quoteNotes: "",
      createdAt: now,
      updatedAt: now,
    });
  }

  return Array.from(byId.values()).sort(
    (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
  );
}

async function syncProductsToStorefront(
  userId: string,
  db: SupabaseClient<Database>,
  catalogProducts: CatalogProduct[],
): Promise<void> {
  const existingSf = await getStorefrontByUserId(userId);
  const sfProducts = catalogProducts.map(catalogProductToStorefrontProduct);

  if (existingSf) {
    await upsertStorefront({
      ...existingSf,
      products: sfProducts,
    });
    return;
  }

  // Bootstrap storefront record if profile exists so Website + Storefront + AI suggestions stay synced
  const { data: profile } = await db
    .from("profiles")
    .select("business_name,business_type,site_headline,site_about,site_domain,site_published,phone")
    .eq("id", userId)
    .maybeSingle();

  if (!profile) return;
  const savedSub = extractSubdomainSlugFromSavedDomain(profile.site_domain);
  const slug = slugifyShopName(savedSub || profile.business_name || "my-selliboo-shop");
  await upsertStorefront({
    slug,
    userId,
    businessName: profile.business_name || "selliboo Shop",
    businessType: profile.business_type || "General retail",
    headline: profile.site_headline || profile.business_name || "selliboo Shop",
    about: profile.site_about || "",
    whatsappPhone: profile.phone || "",
    deliveryNote: "",
    published: Boolean(profile.site_published),
    products: sfProducts,
    sections: [],
  });
}

async function fetchMetaCatalogProducts(accessToken: string): Promise<{
  ok: boolean;
  items: ImportedCatalogDraft[];
  reason?: string;
}> {
  try {
    const res = await fetch(
      "https://graph.facebook.com/v21.0/me/businesses?fields=id,name,owned_product_catalogs{id,name,products.limit(100){id,name,description,price,sale_price,currency,availability,inventory,image_url,retailer_id,category}}",
      {
        headers: { Authorization: `Bearer ${accessToken}` },
      },
    );
    const json = (await res.json()) as {
      data?: Array<{
        owned_product_catalogs?: {
          data?: Array<{
            id?: string;
            name?: string;
            products?: {
              data?: Array<{
                id?: string;
                name?: string;
                description?: string;
                price?: string | number;
                sale_price?: string | number;
                currency?: string;
                availability?: string;
                inventory?: number;
                image_url?: string;
                retailer_id?: string;
                category?: string;
              }>;
            };
          }>;
        };
      }>;
      error?: { message?: string };
    };

    if (!res.ok) {
      return {
        ok: false,
        items: [],
        reason:
          json.error?.message ||
          "Meta Commerce Catalog permissions are not enabled for this connected token yet.",
      };
    }

    const collected: ImportedCatalogDraft[] = [];
    for (const biz of json.data ?? []) {
      for (const cat of biz.owned_product_catalogs?.data ?? []) {
        for (const p of cat.products?.data ?? []) {
          if (!p.name?.trim()) continue;
          const rawPrice = p.sale_price ?? p.price ?? 0;
          const price = parseNairaPriceInput(rawPrice);
          const availLower = (p.availability || "in stock").toLowerCase();
          const available = !availLower.includes("out of stock");
          const img = p.image_url?.trim() || "";
          collected.push({
            name: p.name.trim().slice(0, 160),
            price,
            sku: (p.retailer_id || "").trim().slice(0, 80),
            category: (p.category || "").trim().slice(0, 80),
            description: (p.description || "").trim().slice(0, 1200),
            stockCount:
              typeof p.inventory === "number" ? Math.max(0, Math.round(p.inventory)) : null,
            available,
            ...(isSafeHttpOrLocalUrl(img) ? { imageUrl: img } : {}),
            ...(p.id ? { externalCatalogId: p.id.slice(0, 120) } : {}),
          });
        }
      }
    }

    if (collected.length === 0) {
      return {
        ok: false,
        items: [],
        reason:
          "No Commerce Manager product catalogs were found on this Meta account. Export or paste your items below to import immediately.",
      };
    }

    return { ok: true, items: collected };
  } catch (err) {
    return {
      ok: false,
      items: [],
      reason:
        err instanceof Error ? err.message : "Could not reach Meta Graph API for catalog products.",
    };
  }
}

export async function handleCatalogRoute(
  request: Request,
  deps: CatalogRouteDeps,
): Promise<Response | null> {
  const url = new URL(request.url);
  const { pathname } = url;
  if (!pathname.startsWith("/api/catalog")) return null;

  const method = request.method.toUpperCase();

  // Publicly accessible product photo & video stream (for storefront + dashboard thumbnails)
  const mediaGetMatch = /^\/api\/catalog\/media\/([^/]+)$/.exec(pathname);
  if (mediaGetMatch?.[1] && (method === "GET" || method === "HEAD")) {
    const mediaId = decodeURIComponent(mediaGetMatch[1]);
    if (mediaId === "tiktokfezWr2LJwtCKE7xRyacQwPwoOf2vd7HQ.txt") {
      const token = "tiktok-developers-site-verification=fezWr2LJwtCKE7xRyacQwPwoOf2vd7HQ";
      return new Response(method === "HEAD" ? null : token, {
        status: 200,
        headers: {
          "content-type": "text/plain; charset=utf-8",
          "content-length": String(token.length),
          "cache-control": "public, max-age=3600",
          "x-content-type-options": "nosniff",
        },
      });
    }
    const etag = `"${mediaId}"`;
    if (request.headers.get("if-none-match") === etag) {
      return new Response(null, {
        status: 304,
        headers: {
          etag,
          "cache-control": "public, max-age=31536000, immutable",
        },
      });
    }

    const found = await readPublicCatalogMedia(mediaId);
    if (!found) {
      return new Response(JSON.stringify({ error: "Catalog media not found." }), {
        status: 404,
        headers: {
          "content-type": "application/json; charset=utf-8",
          "cache-control": "no-store, no-cache, must-revalidate",
        },
      });
    }

    const totalSize = found.bytes.byteLength;
    if (method === "HEAD") {
      return new Response(null, {
        status: 200,
        headers: {
          "content-type": found.meta.mimeType,
          "content-length": String(totalSize),
          ...(found.meta.kind === "video" ? { "accept-ranges": "bytes" } : {}),
          etag,
          "cache-control": "public, max-age=31536000, immutable",
          "x-content-type-options": "nosniff",
        },
      });
    }

    const rangeHeader = request.headers.get("range");
    if (rangeHeader && found.meta.kind === "video") {
      const m = /^bytes=(\d+)-(\d*)$/.exec(rangeHeader.trim());
      if (m?.[1]) {
        const start = Math.min(Number.parseInt(m[1], 10), Math.max(0, totalSize - 1));
        const end = m[2] ? Math.min(Number.parseInt(m[2], 10), totalSize - 1) : totalSize - 1;
        const chunk = found.bytes.subarray(start, end + 1);
        return new Response(new Uint8Array(chunk), {
          status: 206,
          headers: {
            "content-type": found.meta.mimeType,
            "content-length": String(chunk.byteLength),
            "content-range": `bytes ${start}-${end}/${totalSize}`,
            "accept-ranges": "bytes",
            etag,
            "cache-control": "public, max-age=31536000, immutable",
            "x-content-type-options": "nosniff",
          },
        });
      }
    }

    return new Response(new Uint8Array(found.bytes), {
      status: 200,
      headers: {
        "content-type": found.meta.mimeType,
        "content-length": String(totalSize),
        ...(found.meta.kind === "video" ? { "accept-ranges": "bytes" } : {}),
        etag,
        "cache-control": "public, max-age=31536000, immutable",
        "x-content-type-options": "nosniff",
      },
    });
  }

  // All remaining /api/catalog/* routes require authentication
  const user = await deps.verifySupabaseUser(request);
  const db = deps.getUserScopedSupabaseClient(request);
  if (!user || !db) return deps.jsonResponse({ error: "Authentication required." }, 401);

  if (pathname === "/api/catalog/workspace" && method === "GET") {
    const [{ data: dbProducts }, catalogWs, storefront, settingsWs, channels, { data: profile }] =
      await Promise.all([
        db.from("products").select("*").order("created_at", { ascending: false }),
        getTenantCatalogWorkspace(user.id),
        getStorefrontByUserId(user.id),
        getTenantSettingsWorkspace(user.id),
        getTenantChannels(user.id),
        db.from("profiles").select("business_name,site_domain").eq("id", user.id).maybeSingle(),
      ]);

    const products = mergeHydratedCatalog({
      workspaceProducts: catalogWs.products,
      dbProducts: dbProducts ?? [],
      storefrontProducts: storefront?.products ?? [],
    });

    // Persist hydrated catalog entries if any storefront/DB items were missing in catalogWs
    const missingInWs = products.filter((p) => !catalogWs.products[p.id]);
    if (missingInWs.length > 0) {
      await updateTenantCatalogWorkspace(user.id, (cur) => {
        const nextProducts = { ...cur.products };
        for (const item of missingInWs) {
          nextProducts[item.id] = item;
        }
        return { ...cur, products: nextProducts };
      });
    }

    return deps.jsonResponse({
      products,
      deliveryAreas: settingsWs.businessProfile.deliveryAreas,
      importLogs: catalogWs.importLogs,
      currency: settingsWs.region.currency || "NGN",
      businessName: storefront?.businessName || profile?.business_name || "Your Shop",
      shopSlug:
        storefront?.slug ||
        slugifyShopName(
          extractSubdomainSlugFromSavedDomain(profile?.site_domain) ||
            profile?.business_name ||
            "my-selliboo-shop",
        ),
      channels: {
        whatsappConnected: Boolean(channels?.whatsapp?.connected),
        whatsappHasApi: Boolean(channels?.whatsapp?.accessToken),
        whatsappPhone: channels?.whatsapp?.displayPhone || "",
        instagramConnected: Boolean(channels?.instagram?.connected),
        instagramHasApi: Boolean(channels?.instagram?.accessToken),
        instagramHandle: channels?.instagram?.handle || "",
      },
    });
  }

  if (pathname === "/api/catalog/media" && method === "POST") {
    if (!isPersistentStorageConfigured()) {
      return deps.jsonResponse(
        {
          error:
            "SUPABASE_SERVICE_ROLE_KEY is missing in Vercel Environment Variables. Add it so uploaded photos and videos persist.",
        },
        503,
      );
    }

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return deps.jsonResponse({ error: "Invalid JSON payload." }, 400);
    }

    const parsed = CatalogMediaUploadSchema.safeParse(rawBody);
    if (!parsed.success) {
      return deps.jsonResponse({ error: "Invalid media file payload." }, 400);
    }

    const mime = normalizeMime(parsed.data.mimeType);
    const isImage = parsed.data.kind === "image";
    const allowed = isImage ? ALLOWED_CATALOG_IMAGE_MIMES : ALLOWED_CATALOG_VIDEO_MIMES;
    if (!allowed.has(mime)) {
      return deps.jsonResponse(
        {
          error: isImage
            ? `Unsupported photo format (${mime}). Use JPG, PNG, WebP, or GIF.`
            : `Unsupported video format (${mime}). Use MP4, WebM, or MOV.`,
        },
        400,
      );
    }

    const base64Clean = parsed.data.base64Data.replace(/^data:.*?;base64,/i, "");
    const bytes = Buffer.from(base64Clean, "base64");
    const maxBytes = isImage ? MAX_IMAGE_BYTES : MAX_VIDEO_BYTES;
    if (bytes.byteLength <= 0 || bytes.byteLength > maxBytes) {
      return deps.jsonResponse(
        {
          error: isImage ? "Photo must be under 6 MB." : "Video must be under 18 MB.",
        },
        400,
      );
    }

    const mediaId = `cat_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    await savePublicCatalogMedia({
      userId: user.id,
      mediaId,
      kind: parsed.data.kind,
      mimeType: mime,
      bytes,
    });

    return deps.jsonResponse({
      id: mediaId,
      kind: parsed.data.kind,
      mimeType: mime,
      url: `/api/catalog/media/${mediaId}`,
      label: parsed.data.label || (isImage ? "Product photo" : "Product video"),
      sizeBytes: bytes.byteLength,
    });
  }

  if (pathname === "/api/catalog/products" && method === "POST") {
    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return deps.jsonResponse({ error: "Invalid JSON payload." }, 400);
    }

    const parsed = ProductUpsertInputSchema.safeParse(rawBody);
    if (!parsed.success) {
      return deps.jsonResponse(
        { error: parsed.error.issues[0]?.message || "Invalid product details." },
        400,
      );
    }

    const input = parsed.data;
    const now = new Date().toISOString();

    for (const p of input.photos) {
      if (!isSafeHttpOrLocalUrl(p.url)) {
        return deps.jsonResponse(
          { error: "Photo URL must start with https://, http://, or /" },
          400,
        );
      }
    }
    for (const v of input.videos) {
      if (!isSafeHttpOrLocalUrl(v.url)) {
        return deps.jsonResponse(
          { error: "Video URL must start with https://, http://, or /" },
          400,
        );
      }
    }

    const effectivePrice =
      input.variants.length > 0 ? Math.min(...input.variants.map((v) => v.price)) : input.price;

    const { data: inserted, error: insertErr } = await db
      .from("products")
      .insert({
        user_id: user.id,
        name: input.name,
        price: effectivePrice,
        description: input.description,
        visible: input.available,
      })
      .select("id,created_at,updated_at")
      .single();

    if (insertErr || !inserted) {
      if (insertErr) console.error("[catalog] failed to create product:", insertErr.message);
      return deps.jsonResponse({ error: "Could not create product." }, 500);
    }

    const newProduct: CatalogProduct = {
      id: inserted.id,
      name: input.name,
      sku: input.sku,
      category: input.category,
      description: input.description,
      price: input.price,
      compareAtPrice: input.compareAtPrice ?? null,
      available: input.available,
      trackStock: input.trackStock,
      stockCount:
        input.variants.length > 0 ? null : input.trackStock ? (input.stockCount ?? 0) : null,
      lowStockThreshold: input.lowStockThreshold,
      variantOptions: input.variantOptions,
      variants: input.variants,
      photos: input.photos,
      videos: input.videos,
      sourceChannel: input.sourceChannel,
      ...(input.externalCatalogId ? { externalCatalogId: input.externalCatalogId } : {}),
      quoteNotes: input.quoteNotes,
      createdAt: inserted.created_at || now,
      updatedAt: now,
    };

    const updatedWs = await updateTenantCatalogWorkspace(user.id, (cur) => ({
      ...cur,
      products: {
        ...cur.products,
        [newProduct.id]: newProduct,
      },
    }));

    await syncProductsToStorefront(user.id, db, Object.values(updatedWs.products));
    return deps.jsonResponse({ product: newProduct }, 201);
  }

  const productQuickMatch = /^\/api\/catalog\/products\/([^/]+)\/quick$/.exec(pathname);
  if (productQuickMatch?.[1] && method === "PATCH") {
    const productId = decodeURIComponent(productQuickMatch[1]);
    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return deps.jsonResponse({ error: "Invalid JSON payload." }, 400);
    }

    const parsed = QuickPatchSchema.safeParse(rawBody);
    if (!parsed.success) {
      return deps.jsonResponse({ error: "Invalid quick update payload." }, 400);
    }

    const catalogWs = await getTenantCatalogWorkspace(user.id);
    const existing = catalogWs.products[productId];
    if (!existing) {
      return deps.jsonResponse({ error: "Product not found in catalog." }, 404);
    }

    const nextAvailable =
      typeof parsed.data.available === "boolean" ? parsed.data.available : existing.available;

    let nextStockCount = existing.stockCount;
    let nextTrackStock = existing.trackStock;
    if (parsed.data.stockCount !== undefined) {
      nextStockCount = parsed.data.stockCount;
      nextTrackStock = parsed.data.stockCount !== null;
    } else if (typeof parsed.data.stockDelta === "number" && existing.variants.length === 0) {
      const base = existing.stockCount ?? 0;
      nextStockCount = base + parsed.data.stockDelta;
      if (nextStockCount < 0) {
        return deps.jsonResponse({ error: "Stock adjustment exceeds available inventory." }, 409);
      }
      nextTrackStock = true;
    }

    const now = new Date().toISOString();
    const updatedProduct: CatalogProduct = {
      ...existing,
      available: nextAvailable,
      trackStock: nextTrackStock,
      stockCount: nextStockCount,
      updatedAt: now,
    };

    if (typeof parsed.data.available === "boolean") {
      await db
        .from("products")
        .update({ visible: nextAvailable })
        .eq("id", productId)
        .eq("user_id", user.id);
    }

    const updatedWs = await updateTenantCatalogWorkspace(user.id, (cur) => ({
      ...cur,
      products: {
        ...cur.products,
        [productId]: updatedProduct,
      },
    }));

    await syncProductsToStorefront(user.id, db, Object.values(updatedWs.products));
    return deps.jsonResponse({ product: updatedProduct });
  }

  const productIdMatch = /^\/api\/catalog\/products\/([^/]+)$/.exec(pathname);
  if (productIdMatch?.[1]) {
    const productId = decodeURIComponent(productIdMatch[1]);

    if (method === "PUT") {
      let rawBody: unknown;
      try {
        rawBody = await request.json();
      } catch {
        return deps.jsonResponse({ error: "Invalid JSON payload." }, 400);
      }

      const parsed = ProductUpsertInputSchema.safeParse(rawBody);
      if (!parsed.success) {
        return deps.jsonResponse(
          { error: parsed.error.issues[0]?.message || "Invalid product details." },
          400,
        );
      }

      const input = parsed.data;
      for (const p of input.photos) {
        if (!isSafeHttpOrLocalUrl(p.url)) {
          return deps.jsonResponse(
            { error: "Photo URL must start with https://, http://, or /" },
            400,
          );
        }
      }
      for (const v of input.videos) {
        if (!isSafeHttpOrLocalUrl(v.url)) {
          return deps.jsonResponse(
            { error: "Video URL must start with https://, http://, or /" },
            400,
          );
        }
      }

      const effectivePrice =
        input.variants.length > 0 ? Math.min(...input.variants.map((v) => v.price)) : input.price;

      const { data: existingDb } = await db
        .from("products")
        .select("id,created_at")
        .eq("id", productId)
        .eq("user_id", user.id)
        .maybeSingle();

      if (existingDb) {
        const { error: upErr } = await db
          .from("products")
          .update({
            name: input.name,
            price: effectivePrice,
            description: input.description,
            visible: input.available,
          })
          .eq("id", productId)
          .eq("user_id", user.id);

        if (upErr) {
          console.error("[catalog] failed to update product:", upErr.message);
          return deps.jsonResponse({ error: "Could not update product." }, 500);
        }
      } else {
        await db.from("products").insert({
          id: productId,
          user_id: user.id,
          name: input.name,
          price: effectivePrice,
          description: input.description,
          visible: input.available,
        });
      }

      const catalogWs = await getTenantCatalogWorkspace(user.id);
      const prev = catalogWs.products[productId];
      const now = new Date().toISOString();

      const updatedProduct: CatalogProduct = {
        id: productId,
        ...(prev?.inventoryVersion ? { inventoryVersion: prev.inventoryVersion } : {}),
        name: input.name,
        sku: input.sku,
        category: input.category,
        description: input.description,
        price: input.price,
        compareAtPrice: input.compareAtPrice ?? null,
        available: input.available,
        trackStock: input.trackStock,
        stockCount:
          input.variants.length > 0 ? null : input.trackStock ? (input.stockCount ?? 0) : null,
        lowStockThreshold: input.lowStockThreshold,
        variantOptions: input.variantOptions,
        variants: input.variants,
        photos: input.photos,
        videos: input.videos,
        sourceChannel: prev?.sourceChannel || input.sourceChannel,
        ...(input.externalCatalogId || prev?.externalCatalogId
          ? { externalCatalogId: input.externalCatalogId || prev?.externalCatalogId }
          : {}),
        quoteNotes: input.quoteNotes,
        createdAt: prev?.createdAt || existingDb?.created_at || now,
        updatedAt: now,
      };

      const updatedWs = await updateTenantCatalogWorkspace(user.id, (cur) => ({
        ...cur,
        products: {
          ...cur.products,
          [productId]: updatedProduct,
        },
      }));

      await syncProductsToStorefront(user.id, db, Object.values(updatedWs.products));
      return deps.jsonResponse({ product: updatedProduct });
    }

    if (method === "DELETE") {
      const { error: delErr } = await db
        .from("products")
        .delete()
        .eq("id", productId)
        .eq("user_id", user.id);

      if (delErr) {
        console.error("[catalog] failed to delete product:", delErr.message);
        return deps.jsonResponse({ error: "Could not delete product." }, 500);
      }

      const updatedWs = await updateTenantCatalogWorkspace(user.id, (cur) => {
        const nextProducts = { ...cur.products };
        delete nextProducts[productId];
        return { ...cur, products: nextProducts };
      });

      await syncProductsToStorefront(user.id, db, Object.values(updatedWs.products));
      return deps.jsonResponse({ ok: true });
    }
  }

  if (pathname === "/api/catalog/delivery-areas" && method === "PUT") {
    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return deps.jsonResponse({ error: "Invalid JSON payload." }, 400);
    }

    const parsed = DeliveryAreasInputSchema.safeParse(rawBody);
    if (!parsed.success) {
      return deps.jsonResponse(
        { error: parsed.error.issues[0]?.message || "Invalid delivery fee list." },
        400,
      );
    }

    const updatedSettings = await updateTenantSettingsWorkspace(user.id, (cur) => ({
      ...cur,
      businessProfile: {
        ...cur.businessProfile,
        deliveryAreas: parsed.data.deliveryAreas,
      },
    }));

    return deps.jsonResponse({
      deliveryAreas: updatedSettings.businessProfile.deliveryAreas,
    });
  }

  if (pathname === "/api/catalog/import/social" && method === "POST") {
    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return deps.jsonResponse({ error: "Invalid JSON payload." }, 400);
    }

    const parsed = SocialImportSchema.safeParse(rawBody);
    if (!parsed.success) {
      return deps.jsonResponse(
        { error: parsed.error.issues[0]?.message || "Invalid catalog import request." },
        400,
      );
    }

    const { source, updateExisting } = parsed.data;
    let itemsToImport: ImportedCatalogDraft[] = [];

    if (parsed.data.mode === "meta_api") {
      const channels = await getTenantChannels(user.id);
      const token =
        source === "instagram"
          ? channels?.instagram?.accessToken || channels?.facebook?.accessToken
          : channels?.whatsapp?.accessToken;

      if (!token) {
        return deps.jsonResponse({
          ok: false,
          connectedApi: false,
          reason:
            source === "instagram"
              ? "Instagram Shop API token is not connected yet. Upload a Meta Commerce CSV or paste your product list below to import immediately."
              : "WhatsApp Commerce API token is not connected yet. Paste your WhatsApp catalog items or upload a CSV export below to import immediately.",
        });
      }

      const metaRes = await fetchMetaCatalogProducts(token);
      if (!metaRes.ok || metaRes.items.length === 0) {
        return deps.jsonResponse({
          ok: false,
          connectedApi: true,
          reason:
            metaRes.reason ||
            "No products returned from Meta Commerce API. Paste or upload your catalog CSV below.",
        });
      }
      itemsToImport = metaRes.items;
    } else {
      itemsToImport = parsed.data.items;
    }

    const catalogWs = await getTenantCatalogWorkspace(user.id);
    const existingList = Object.values(catalogWs.products);
    const bySku = new Map<string, CatalogProduct>();
    const byName = new Map<string, CatalogProduct>();
    for (const p of existingList) {
      if (p.sku.trim()) bySku.set(p.sku.trim().toLowerCase(), p);
      byName.set(p.name.trim().toLowerCase(), p);
    }

    const now = new Date().toISOString();
    let importedCount = 0;
    let updatedCount = 0;
    const nextProductsMap: Record<string, CatalogProduct> = { ...catalogWs.products };

    for (const item of itemsToImport) {
      const matched =
        (item.sku.trim() ? bySku.get(item.sku.trim().toLowerCase()) : undefined) ||
        byName.get(item.name.trim().toLowerCase());

      if (matched && !updateExisting) {
        continue;
      }

      const photos =
        item.imageUrl && isSafeHttpOrLocalUrl(item.imageUrl)
          ? [
              {
                id: `img_${crypto.randomUUID().slice(0, 8)}`,
                kind: "image" as const,
                url: item.imageUrl,
                mimeType: "",
                label: item.name,
              },
            ]
          : (matched?.photos ?? []);

      const videos =
        item.videoUrl && isSafeHttpOrLocalUrl(item.videoUrl)
          ? [
              {
                id: `vid_${crypto.randomUUID().slice(0, 8)}`,
                kind: "video" as const,
                url: item.videoUrl,
                mimeType: "",
                label: `${item.name} video`,
              },
            ]
          : (matched?.videos ?? []);

      if (matched) {
        await db
          .from("products")
          .update({
            name: item.name,
            price: item.price,
            description: item.description || matched.description,
            visible: item.available,
          })
          .eq("id", matched.id)
          .eq("user_id", user.id);

        const updated: CatalogProduct = {
          ...matched,
          name: item.name,
          price: item.price,
          compareAtPrice: item.compareAtPrice ?? matched.compareAtPrice ?? null,
          sku: item.sku || matched.sku,
          category: item.category || matched.category,
          description: item.description || matched.description,
          available: item.available,
          trackStock: item.stockCount !== null ? true : matched.trackStock,
          stockCount:
            matched.variants.length > 0
              ? null
              : item.stockCount !== null
                ? item.stockCount
                : matched.stockCount,
          photos,
          videos,
          sourceChannel: source,
          ...(item.externalCatalogId ? { externalCatalogId: item.externalCatalogId } : {}),
          updatedAt: now,
        };
        nextProductsMap[matched.id] = updated;
        updatedCount++;
      } else {
        const { data: inserted, error: insertErr } = await db
          .from("products")
          .insert({
            user_id: user.id,
            name: item.name,
            price: item.price,
            description: item.description,
            visible: item.available,
          })
          .select("id,created_at")
          .single();

        if (insertErr || !inserted) continue;

        const created: CatalogProduct = {
          id: inserted.id,
          name: item.name,
          sku: item.sku,
          category: item.category,
          description: item.description,
          price: item.price,
          compareAtPrice: item.compareAtPrice ?? null,
          available: item.available,
          trackStock: item.stockCount !== null,
          stockCount: item.stockCount,
          lowStockThreshold: 5,
          variantOptions: [],
          variants: item.variantSummary
            ? item.variantSummary
                .split(/[,;/]+/)
                .map((v) => v.trim())
                .filter(Boolean)
                .slice(0, 12)
                .map((vTitle, idx) => ({
                  id: `var_${Date.now().toString(36)}_${idx}`,
                  title: vTitle,
                  sku: item.sku ? `${item.sku}-${idx + 1}` : "",
                  options: { Option: vTitle },
                  price: item.price,
                  compareAtPrice: null,
                  stockCount: item.stockCount ?? 5,
                  available: item.available,
                }))
            : [],
          photos,
          videos,
          sourceChannel: source,
          ...(item.externalCatalogId ? { externalCatalogId: item.externalCatalogId } : {}),
          quoteNotes: "",
          createdAt: inserted.created_at || now,
          updatedAt: now,
        };
        nextProductsMap[created.id] = created;
        byName.set(created.name.toLowerCase(), created);
        if (created.sku) bySku.set(created.sku.toLowerCase(), created);
        importedCount++;
      }
    }

    const logEntry: CatalogImportLog = {
      id: `imp_${crypto.randomUUID().slice(0, 10)}`,
      source,
      mode: parsed.data.mode === "meta_api" ? "meta_api" : "csv_paste",
      importedCount,
      updatedCount,
      at: now,
    };

    const updatedWs = await updateTenantCatalogWorkspace(user.id, (cur) => ({
      ...cur,
      products: nextProductsMap,
      importLogs: [logEntry, ...cur.importLogs].slice(0, 15),
    }));

    await syncProductsToStorefront(user.id, db, Object.values(updatedWs.products));

    return deps.jsonResponse({
      ok: true,
      importedCount,
      updatedCount,
      log: logEntry,
    });
  }

  return null;
}
