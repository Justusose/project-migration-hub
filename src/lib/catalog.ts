import { z } from "zod";
import {
  formatNaira,
  isSafeHttpOrLocalUrl,
  type DeliveryAreaItem,
  type StorefrontProduct,
} from "./storefront-types";

export const CatalogMediaItemSchema = z.object({
  id: z.string().min(1).max(80),
  kind: z.enum(["image", "video"]),
  url: z.string().min(1).max(1500),
  mimeType: z.string().max(120).default(""),
  label: z.string().max(140).default(""),
  sizeBytes: z.number().int().min(0).optional(),
});

export type CatalogMediaItem = z.infer<typeof CatalogMediaItemSchema>;

export const CatalogVariantOptionSchema = z.object({
  id: z.string().min(1).max(80),
  name: z.string().trim().min(1).max(50),
  values: z.array(z.string().trim().min(1).max(60)).min(1).max(20),
});

export type CatalogVariantOption = z.infer<typeof CatalogVariantOptionSchema>;

export const CatalogVariantSchema = z.object({
  id: z.string().min(1).max(80),
  title: z.string().trim().min(1).max(140),
  sku: z.string().trim().max(80).default(""),
  options: z.record(z.string(), z.string()).default({}),
  price: z.number().int().min(0).max(500_000_000),
  compareAtPrice: z.number().int().min(0).max(500_000_000).nullable().optional(),
  stockCount: z.number().int().min(0).max(1_000_000).nullable().default(null),
  available: z.boolean().default(true),
  imageUrl: z.string().max(1500).optional(),
});

export type CatalogVariant = z.infer<typeof CatalogVariantSchema>;

export const CatalogSourceChannelSchema = z.enum(["manual", "whatsapp", "instagram", "website"]);

export type CatalogSourceChannel = z.infer<typeof CatalogSourceChannelSchema>;

export const CatalogProductSchema = z.object({
  id: z.string().min(1).max(100),
  name: z.string().trim().min(1).max(160),
  sku: z.string().trim().max(80).default(""),
  category: z.string().trim().max(80).default(""),
  description: z.string().trim().max(1500).default(""),
  price: z.number().int().min(0).max(500_000_000),
  compareAtPrice: z.number().int().min(0).max(500_000_000).nullable().optional(),
  available: z.boolean().default(true),
  trackStock: z.boolean().default(true),
  stockCount: z.number().int().min(0).max(1_000_000).nullable().default(null),
  lowStockThreshold: z.number().int().min(0).max(10_000).default(5),
  inventoryVersion: z.number().int().positive().optional(),
  variantOptions: z.array(CatalogVariantOptionSchema).max(4).default([]),
  variants: z.array(CatalogVariantSchema).max(60).default([]),
  photos: z.array(CatalogMediaItemSchema).max(12).default([]),
  videos: z.array(CatalogMediaItemSchema).max(6).default([]),
  sourceChannel: CatalogSourceChannelSchema.default("manual"),
  externalCatalogId: z.string().max(140).optional(),
  quoteNotes: z.string().trim().max(400).default(""),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type CatalogProduct = z.infer<typeof CatalogProductSchema>;

export const CatalogImportLogSchema = z.object({
  id: z.string().min(1).max(80),
  source: z.enum(["whatsapp", "instagram"]),
  mode: z.enum(["meta_api", "csv_paste"]),
  importedCount: z.number().int().min(0),
  updatedCount: z.number().int().min(0),
  at: z.string(),
});

export type CatalogImportLog = z.infer<typeof CatalogImportLogSchema>;

export interface TenantCatalogWorkspace {
  products: Record<string, CatalogProduct>;
  importLogs: CatalogImportLog[];
  updatedAt: string;
}

export interface ImportedCatalogDraft {
  name: string;
  price: number;
  compareAtPrice?: number | null | undefined;
  sku: string;
  category: string;
  description: string;
  stockCount: number | null;
  available: boolean;
  imageUrl?: string | undefined;
  videoUrl?: string | undefined;
  variantSummary?: string | undefined;
  externalCatalogId?: string | undefined;
}

export const NIGERIA_DELIVERY_PRESETS: Array<{ zone: string; fee: number; eta: string }> = [
  { zone: "Store Pickup", fee: 0, eta: "Same day · Ready in 2h" },
  { zone: "Lagos Mainland", fee: 2500, eta: "Same day / 24h" },
  { zone: "Lekki / VI / Ikoyi", fee: 3500, eta: "Same day / 24h" },
  { zone: "Ajah / Sangotedo", fee: 4500, eta: "Same day / 24h" },
  { zone: "Abuja (FCT)", fee: 5500, eta: "2–3 working days" },
  { zone: "Port Harcourt", fee: 5500, eta: "2–4 working days" },
  { zone: "Ibadan", fee: 4000, eta: "1–2 working days" },
  { zone: "Nationwide Waybill", fee: 6000, eta: "2–4 working days" },
];

export function computeEffectiveStock(
  product: Pick<
    CatalogProduct,
    "available" | "trackStock" | "stockCount" | "lowStockThreshold" | "variants"
  >,
): {
  totalStock: number | null;
  lowStock: boolean;
  outOfStock: boolean;
  availableVariantsCount: number;
} {
  if (product.variants.length > 0) {
    const activeVariants = product.variants.filter((v) => v.available);
    const trackedVariants = product.variants.filter((v) => typeof v.stockCount === "number");
    if (trackedVariants.length === 0) {
      return {
        totalStock: null,
        lowStock: false,
        outOfStock: !product.available || activeVariants.length === 0,
        availableVariantsCount: activeVariants.length,
      };
    }
    const sum = activeVariants.reduce(
      (acc, v) => acc + (typeof v.stockCount === "number" ? v.stockCount : 0),
      0,
    );
    const threshold = Math.max(1, product.lowStockThreshold || 5);
    return {
      totalStock: sum,
      lowStock: sum > 0 && sum <= threshold,
      outOfStock: sum <= 0 || activeVariants.length === 0,
      availableVariantsCount: activeVariants.length,
    };
  }

  if (!product.trackStock || product.stockCount === null || product.stockCount === undefined) {
    return {
      totalStock: null,
      lowStock: false,
      outOfStock: !product.available,
      availableVariantsCount: 0,
    };
  }

  const threshold = Math.max(1, product.lowStockThreshold || 5);
  return {
    totalStock: product.stockCount,
    lowStock: product.stockCount > 0 && product.stockCount <= threshold,
    outOfStock: product.stockCount <= 0,
    availableVariantsCount: 0,
  };
}

export function computePriceRange(product: Pick<CatalogProduct, "price" | "variants">): {
  minPrice: number;
  maxPrice: number;
  display: string;
} {
  const activePrices = product.variants
    .filter((v) => v.available)
    .map((v) => v.price)
    .filter((p) => Number.isFinite(p) && p >= 0);

  if (activePrices.length === 0) {
    return {
      minPrice: product.price,
      maxPrice: product.price,
      display: formatNaira(product.price),
    };
  }

  const minPrice = Math.min(...activePrices);
  const maxPrice = Math.max(...activePrices);
  return {
    minPrice,
    maxPrice,
    display:
      minPrice === maxPrice
        ? formatNaira(minPrice)
        : `${formatNaira(minPrice)} – ${formatNaira(maxPrice)}`,
  };
}

export function generateVariantCombinations(params: {
  options: CatalogVariantOption[];
  basePrice: number;
  baseSku?: string;
  existingVariants?: CatalogVariant[];
}): CatalogVariant[] {
  const cleanOptions = params.options
    .map((opt) => ({
      name: opt.name.trim(),
      values: opt.values.map((v) => v.trim()).filter(Boolean),
    }))
    .filter((opt) => opt.name.length > 0 && opt.values.length > 0);

  if (cleanOptions.length === 0) return [];

  let combos: Array<Record<string, string>> = [{}];
  for (const opt of cleanOptions) {
    const next: Array<Record<string, string>> = [];
    for (const row of combos) {
      for (const val of opt.values) {
        next.push({ ...row, [opt.name]: val });
        if (next.length >= 60) break;
      }
      if (next.length >= 60) break;
    }
    combos = next;
  }

  const existingByTitle = new Map(
    (params.existingVariants ?? []).map((v) => [v.title.trim().toLowerCase(), v]),
  );

  return combos.map((optMap, index) => {
    const title = Object.values(optMap).join(" · ");
    const prev = existingByTitle.get(title.toLowerCase());
    if (prev) {
      return {
        ...prev,
        options: optMap,
      };
    }
    const skuSuffix = Object.values(optMap)
      .map((val) =>
        val
          .replace(/[^a-zA-Z0-9]/g, "")
          .slice(0, 4)
          .toUpperCase(),
      )
      .filter(Boolean)
      .join("-");
    const generatedSku = params.baseSku?.trim()
      ? `${params.baseSku.trim()}-${skuSuffix || index + 1}`
      : "";

    return {
      id: `var_${Date.now().toString(36)}_${index}_${Math.random().toString(36).slice(2, 5)}`,
      title,
      sku: generatedSku,
      options: optMap,
      price: Math.max(0, Math.round(params.basePrice || 0)),
      compareAtPrice: null,
      stockCount: 5,
      available: true,
    };
  });
}

export function catalogProductToStorefrontProduct(product: CatalogProduct): StorefrontProduct {
  const range = computePriceRange(product);
  const stock = computeEffectiveStock(product);
  const coverPhoto = product.photos[0]?.url;

  return {
    id: product.id,
    name: product.name,
    price: range.minPrice,
    description: product.description,
    visible: product.available,
    ...(product.category ? { category: product.category } : {}),
    ...(typeof stock.totalStock === "number" ? { stockCount: stock.totalStock } : {}),
    ...(coverPhoto && isSafeHttpOrLocalUrl(coverPhoto) ? { imageUrl: coverPhoto } : {}),
  };
}

export function parseNairaPriceInput(raw: string | number | null | undefined): number {
  if (typeof raw === "number") {
    return Number.isFinite(raw) ? Math.max(0, Math.round(raw)) : 0;
  }
  const text = String(raw || "").trim();
  if (!text) return 0;
  const cleaned = text.replace(/ngn|₦|,|\s/gi, "");
  const num = Number.parseFloat(cleaned);
  if (!Number.isFinite(num) || num < 0) return 0;
  return Math.round(num);
}

function splitDelimitedLine(line: string, delimiter: string): string[] {
  const cells: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i] ?? "";
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      cells.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

export function parseSocialCatalogImport(
  rawText: string,
  _source: "whatsapp" | "instagram",
): { items: ImportedCatalogDraft[]; errors: string[] } {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { items: [], errors: ["Paste catalog items or upload a CSV export first."] };
  }

  // 1) Try JSON array format (Meta Graph API / Commerce export)
  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      const rawArr = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === "object" && Array.isArray((parsed as { data?: unknown }).data)
          ? (parsed as { data: unknown[] }).data
          : [];
      if (rawArr.length > 0) {
        const items: ImportedCatalogDraft[] = [];
        for (const entry of rawArr) {
          if (!entry || typeof entry !== "object") continue;
          const rec = entry as Record<string, unknown>;
          const name = String(rec["name"] ?? rec["title"] ?? "").trim();
          if (!name) continue;
          const price = parseNairaPriceInput(
            (rec["price"] as string | number | undefined) ??
              (rec["sale_price"] as string | number | undefined) ??
              0,
          );
          const imageUrl = String(
            rec["image_url"] ?? rec["image_link"] ?? rec["imageUrl"] ?? "",
          ).trim();
          const videoUrl = String(rec["video_url"] ?? rec["videoUrl"] ?? "").trim();
          const availRaw = String(
            rec["availability"] ?? rec["available"] ?? "in stock",
          ).toLowerCase();
          const available = !(
            availRaw === "false" ||
            availRaw.includes("out of stock") ||
            availRaw === "unavailable"
          );
          const rawStock = rec["inventory"] ?? rec["stock"] ?? rec["stockCount"];
          const stockCount =
            typeof rawStock === "number"
              ? Math.max(0, Math.round(rawStock))
              : typeof rawStock === "string" && /^\d+$/.test(rawStock.trim())
                ? Math.max(0, Number.parseInt(rawStock.trim(), 10))
                : null;

          items.push({
            name: name.slice(0, 160),
            price,
            sku: String(rec["retailer_id"] ?? rec["sku"] ?? "")
              .trim()
              .slice(0, 80),
            category: String(rec["category"] ?? rec["product_type"] ?? "")
              .trim()
              .slice(0, 80),
            description: String(rec["description"] ?? "")
              .trim()
              .slice(0, 1200),
            stockCount,
            available,
            ...(isSafeHttpOrLocalUrl(imageUrl) ? { imageUrl } : {}),
            ...(isSafeHttpOrLocalUrl(videoUrl) ? { videoUrl } : {}),
            ...(rec["id"] ? { externalCatalogId: String(rec["id"]).slice(0, 120) } : {}),
          });
        }
        if (items.length > 0) return { items, errors: [] };
      }
    } catch {
      // Fall through to CSV / text parser
    }
  }

  const lines = trimmed
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length === 0) {
    return { items: [], errors: ["No catalog rows detected."] };
  }

  const firstLine = lines[0] ?? "";
  const delimiter = firstLine.includes("\t") ? "\t" : ",";
  const firstCols = splitDelimitedLine(firstLine, delimiter).map((c) => c.toLowerCase());
  const looksLikeCsvHeader =
    firstCols.length >= 2 &&
    firstCols.some((c) =>
      [
        "name",
        "title",
        "product",
        "item",
        "price",
        "amount",
        "availability",
        "sku",
        "retailer_id",
        "image_link",
        "image_url",
      ].includes(c),
    );

  const items: ImportedCatalogDraft[] = [];
  const errors: string[] = [];

  if (looksLikeCsvHeader) {
    const findIdx = (candidates: string[]) =>
      firstCols.findIndex((h) => candidates.some((c) => h === c || h.includes(c)));

    const nameIdx = findIdx(["title", "name", "product"]);
    const priceIdx = findIdx(["sale_price", "price", "amount"]);
    const descIdx = findIdx(["description", "details"]);
    const catIdx = findIdx(["category", "product_type", "collection"]);
    const skuIdx = findIdx(["retailer_id", "sku", "id"]);
    const stockIdx = findIdx(["inventory", "stock", "quantity", "qty"]);
    const availIdx = findIdx(["availability", "available", "status"]);
    const imgIdx = findIdx(["image_link", "image_url", "image", "photo"]);
    const videoIdx = findIdx(["video_url", "video"]);
    const variantIdx = findIdx(["variant", "size", "color"]);

    for (let i = 1; i < lines.length; i++) {
      const row = splitDelimitedLine(lines[i] ?? "", delimiter);
      const name = (nameIdx >= 0 ? row[nameIdx] : row[0])?.trim() || "";
      if (!name) {
        errors.push(`Line ${i + 1}: missing product name.`);
        continue;
      }
      const rawPrice = priceIdx >= 0 ? row[priceIdx] : row[1];
      const price = parseNairaPriceInput(rawPrice);
      const rawStock = stockIdx >= 0 ? row[stockIdx]?.trim() : "";
      const stockCount =
        rawStock && /^\d+$/.test(rawStock) ? Math.max(0, Number.parseInt(rawStock, 10)) : null;
      const availVal = (availIdx >= 0 ? row[availIdx] : "")?.toLowerCase() ?? "";
      const available = !(
        availVal === "false" ||
        availVal.includes("out of stock") ||
        availVal === "hidden" ||
        availVal === "unavailable"
      );
      const imageUrl = (imgIdx >= 0 ? row[imgIdx] : "")?.trim() || "";
      const videoUrl = (videoIdx >= 0 ? row[videoIdx] : "")?.trim() || "";

      items.push({
        name: name.slice(0, 160),
        price,
        sku: ((skuIdx >= 0 ? row[skuIdx] : "") || "").trim().slice(0, 80),
        category: ((catIdx >= 0 ? row[catIdx] : "") || "").trim().slice(0, 80),
        description: ((descIdx >= 0 ? row[descIdx] : "") || "").trim().slice(0, 1200),
        stockCount,
        available,
        ...(isSafeHttpOrLocalUrl(imageUrl) ? { imageUrl } : {}),
        ...(isSafeHttpOrLocalUrl(videoUrl) ? { videoUrl } : {}),
        ...(variantIdx >= 0 && row[variantIdx]?.trim()
          ? { variantSummary: row[variantIdx]!.trim() }
          : {}),
      });
    }
    return { items, errors };
  }

  // 2) Smart WhatsApp / Instagram pasted product list parser
  // Supports lines like:
  // "Ankara Tote Bag - ₦18,500 | Stock: 12 | Bags"
  // "Adire Silk Bubu - 25000 - Sizes M, L, XL"
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const parts = line.split(/\s*\|\s*/);
    const primary = parts[0] ?? line;
    const priceMatch =
      primary.match(/(?:₦|ngn\s*)([\d,]+(?:\.\d+)?)/i) ??
      primary.match(/(?:-|–|:)\s*([\d,]{3,})(?:\s|$)/);

    const price = priceMatch?.[1] ? parseNairaPriceInput(priceMatch[1]) : 0;
    let name = primary;
    if (priceMatch?.[0]) {
      name = primary
        .replace(priceMatch[0], " ")
        .trim()
        .replace(/[-–:|]+$/g, "")
        .trim();
    }
    if (!name) {
      errors.push(`Line ${i + 1}: could not read product name.`);
      continue;
    }

    let stockCount: number | null = null;
    let category = "";
    let description = "";
    let imageUrl = "";

    for (const extra of parts.slice(1)) {
      const lower = extra.toLowerCase();
      const stockMatch =
        extra.match(/(?:stock|qty|left)\s*:?\s*(\d+)/i) ?? extra.match(/^(\d+)\s+in\s+stock$/i);
      if (stockMatch?.[1]) {
        stockCount = Number.parseInt(stockMatch[1], 10);
      } else if (isSafeHttpOrLocalUrl(extra)) {
        imageUrl = extra.trim();
      } else if (!category && extra.length <= 40 && !lower.includes(" ")) {
        category = extra.trim();
      } else if (!category && extra.length <= 36) {
        category = extra.trim();
      } else {
        description = description ? `${description} · ${extra.trim()}` : extra.trim();
      }
    }

    items.push({
      name: name.slice(0, 160),
      price,
      sku: "",
      category,
      description,
      stockCount,
      available: true,
      ...(imageUrl ? { imageUrl } : {}),
    });
  }

  return { items, errors };
}

export function formatCatalogContextForAi(
  products: CatalogProduct[],
  deliveryAreas: DeliveryAreaItem[],
): { catalogText: string; deliveryText: string } {
  const activeProducts = products.filter((p) => p.available).slice(0, 20);
  const catalogLines = activeProducts.map((p) => {
    const stock = computeEffectiveStock(p);
    const priceDisplay = computePriceRange(p).display;
    const variantSummary =
      p.variants.length > 0
        ? ` | Variants: ${p.variants
            .filter((v) => v.available)
            .slice(0, 8)
            .map(
              (v) =>
                `${v.title} (${formatNaira(v.price)}${
                  typeof v.stockCount === "number" ? `, ${v.stockCount} left` : ""
                })`,
            )
            .join("; ")}`
        : "";
    const stockNote =
      stock.totalStock === null
        ? "In stock"
        : stock.totalStock > 0
          ? `${stock.totalStock} in stock`
          : "Out of stock";
    const note = p.quoteNotes ? ` | Note: ${p.quoteNotes}` : "";
    return `- ${p.name}: ${priceDisplay} [${stockNote}]${variantSummary}${note}`;
  });

  const deliveryLines = deliveryAreas
    .slice(0, 15)
    .map((d) => `- ${d.zone}: ${formatNaira(d.fee)} (${d.eta})`);

  return {
    catalogText:
      catalogLines.length > 0 ? catalogLines.join("\n") : "No active catalog products listed yet.",
    deliveryText:
      deliveryLines.length > 0 ? deliveryLines.join("\n") : "No delivery zones configured yet.",
  };
}

export function buildCatalogQuoteText(params: {
  businessName: string;
  customerName?: string;
  lines: Array<{
    name: string;
    variantTitle?: string;
    qty: number;
    unitPrice: number;
  }>;
  deliveryMethod: "delivery" | "pickup";
  deliveryArea?: DeliveryAreaItem | null;
  note?: string;
}): string {
  const firstName = params.customerName?.trim().split(/\s+/)[0];
  const greeting = firstName ? `Hi ${firstName},` : "Hello,";
  const subtotal = params.lines.reduce((s, l) => s + l.unitPrice * l.qty, 0);
  const deliveryFee = params.deliveryMethod === "pickup" ? 0 : (params.deliveryArea?.fee ?? 0);
  const total = subtotal + deliveryFee;

  const itemLines = params.lines.map((l) => {
    const label = l.variantTitle ? `${l.name} (${l.variantTitle})` : l.name;
    return `• ${l.qty}x ${label} — ${formatNaira(l.unitPrice * l.qty)}`;
  });

  const deliveryLine =
    params.deliveryMethod === "pickup"
      ? "• Delivery: Store pickup (₦0)"
      : params.deliveryArea
        ? `• Delivery (${params.deliveryArea.zone} · ${params.deliveryArea.eta}): ${formatNaira(deliveryFee)}`
        : "• Delivery: Confirmed at checkout";

  const extra = params.note?.trim() ? `\n\n${params.note.trim()}` : "";

  return `${greeting} here is your quote from ${params.businessName}:\n${itemLines.join("\n")}\n${deliveryLine}\nTotal: ${formatNaira(total)}${extra}\n\nLet us know once you are ready and we will send your Paystack link.`;
}

export const SAMPLE_CATALOG_CSV = `title,price,category,sku,stock,availability,description,image_link
Ankara Structured Tote Bag,18500,Bags,ANK-TOTE-01,14,in stock,Handcrafted cotton Ankara tote with inner zip pocket,
Adire Silk Resort Bubu,28000,Dresses,ADR-BUBU-02,9,in stock,Breathable hand-dyed silk-feel Adire gown,
Shea & Hibiscus Glow Butter (250ml),7500,Skincare,SHB-GLOW-250,24,in stock,Whipped unrefined shea body butter,`;
