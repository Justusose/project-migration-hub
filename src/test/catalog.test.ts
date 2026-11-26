import { QueryClient } from "@tanstack/react-query";
import { createRouter } from "@tanstack/react-router";
import { describe, expect, it } from "vitest";

import {
  buildCatalogQuoteText,
  catalogProductToStorefrontProduct,
  computeEffectiveStock,
  computePriceRange,
  formatCatalogContextForAi,
  generateVariantCombinations,
  parseNairaPriceInput,
  parseSocialCatalogImport,
  SAMPLE_CATALOG_CSV,
  type CatalogProduct,
} from "@/lib/catalog";
import { computeScaledDimensions, formatBytesLabel } from "@/lib/media-compression";
import { routeTree } from "@/routeTree.gen";

function makeBaseProduct(overrides: Partial<CatalogProduct> = {}): CatalogProduct {
  const now = "2026-11-26T00:00:00.000Z";
  return {
    id: "prod_1",
    name: "Ankara Tote Bag",
    sku: "ANK-01",
    category: "Bags",
    description: "Handcrafted cotton Ankara tote",
    price: 18500,
    compareAtPrice: null,
    available: true,
    trackStock: true,
    stockCount: 12,
    lowStockThreshold: 5,
    variantOptions: [],
    variants: [],
    photos: [],
    videos: [],
    sourceChannel: "manual",
    quoteNotes: "",
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe("Catalog routing", () => {
  it("matches /catalog authenticated route", () => {
    const router = createRouter({ routeTree, context: { queryClient: new QueryClient() } });
    const matches = router.matchRoutes("/catalog");
    expect(matches.at(-1)?.routeId).toBe("/_authenticated/catalog");
  });
});

describe("Catalog helpers", () => {
  it("parses Naira inputs cleanly", () => {
    expect(parseNairaPriceInput("₦18,500")).toBe(18500);
    expect(parseNairaPriceInput("NGN 24,000.00")).toBe(24000);
    expect(parseNairaPriceInput(7500)).toBe(7500);
    expect(parseNairaPriceInput("invalid")).toBe(0);
  });

  it("generates variant combinations and preserves existing edits", () => {
    const firstPass = generateVariantCombinations({
      options: [
        { id: "opt_1", name: "Size", values: ["Small", "Large"] },
        { id: "opt_2", name: "Color", values: ["Indigo"] },
      ],
      basePrice: 18500,
      baseSku: "ANK",
    });

    expect(firstPass).toHaveLength(2);
    expect(firstPass[0]?.title).toBe("Small · Indigo");
    expect(firstPass[0]?.sku).toBe("ANK-SMAL-INDI");

    const customized = firstPass.map((v, idx) =>
      idx === 0 ? { ...v, price: 21000, stockCount: 9 } : v,
    );

    const secondPass = generateVariantCombinations({
      options: [
        { id: "opt_1", name: "Size", values: ["Small", "Large"] },
        { id: "opt_2", name: "Color", values: ["Indigo", "Coral"] },
      ],
      basePrice: 18500,
      baseSku: "ANK",
      existingVariants: customized,
    });

    expect(secondPass).toHaveLength(4);
    const preserved = secondPass.find((v) => v.title === "Small · Indigo");
    expect(preserved?.price).toBe(21000);
    expect(preserved?.stockCount).toBe(9);
  });

  it("computes effective stock and price range across variants", () => {
    const product = makeBaseProduct({
      lowStockThreshold: 5,
      variants: [
        {
          id: "v1",
          title: "Medium · Blue",
          sku: "ANK-M",
          options: { Size: "Medium", Color: "Blue" },
          price: 18500,
          compareAtPrice: null,
          stockCount: 3,
          available: true,
        },
        {
          id: "v2",
          title: "Large · Blue",
          sku: "ANK-L",
          options: { Size: "Large", Color: "Blue" },
          price: 22000,
          compareAtPrice: null,
          stockCount: 1,
          available: true,
        },
        {
          id: "v3",
          title: "XL · Blue",
          sku: "ANK-XL",
          options: { Size: "XL", Color: "Blue" },
          price: 25000,
          compareAtPrice: null,
          stockCount: 10,
          available: false,
        },
      ],
    });

    const stock = computeEffectiveStock(product);
    expect(stock.totalStock).toBe(4);
    expect(stock.lowStock).toBe(true);
    expect(stock.outOfStock).toBe(false);
    expect(stock.availableVariantsCount).toBe(2);

    const range = computePriceRange(product);
    expect(range.minPrice).toBe(18500);
    expect(range.maxPrice).toBe(22000);
    expect(range.display).toContain("18,500");
    expect(range.display).toContain("22,000");

    const sfProduct = catalogProductToStorefrontProduct(product);
    expect(sfProduct.price).toBe(18500);
    expect(sfProduct.stockCount).toBe(4);
  });

  it("parses CSV, JSON, and pasted WhatsApp product lists", () => {
    const csvRes = parseSocialCatalogImport(SAMPLE_CATALOG_CSV, "whatsapp");
    expect(csvRes.errors).toHaveLength(0);
    expect(csvRes.items).toHaveLength(3);
    expect(csvRes.items[0]?.name).toBe("Ankara Structured Tote Bag");
    expect(csvRes.items[0]?.price).toBe(18500);
    expect(csvRes.items[0]?.stockCount).toBe(14);

    const jsonRes = parseSocialCatalogImport(
      JSON.stringify({
        data: [
          {
            id: "meta_1",
            name: "Adire Kimono",
            price: "32000 NGN",
            availability: "in stock",
            inventory: 6,
            image_url: "https://example.com/kimono.jpg",
          },
        ],
      }),
      "instagram",
    );
    expect(jsonRes.items).toHaveLength(1);
    expect(jsonRes.items[0]?.price).toBe(32000);
    expect(jsonRes.items[0]?.imageUrl).toBe("https://example.com/kimono.jpg");

    const pastedRes = parseSocialCatalogImport(
      "Shea Glow Butter - ₦7,500 | Stock: 20 | Skincare\nSilk Scarf - 12000 | Accessories",
      "whatsapp",
    );
    expect(pastedRes.errors).toHaveLength(0);
    expect(pastedRes.items).toHaveLength(2);
    expect(pastedRes.items[0]?.name).toBe("Shea Glow Butter");
    expect(pastedRes.items[0]?.price).toBe(7500);
    expect(pastedRes.items[0]?.stockCount).toBe(20);
    expect(pastedRes.items[0]?.category).toBe("Skincare");
    expect(pastedRes.items[1]?.price).toBe(12000);
  });

  it("formats catalog context for AI replies and builds Naira quotes", () => {
    const product = makeBaseProduct({
      quoteNotes: "Custom embroidery takes 24h",
      variants: [
        {
          id: "v1",
          title: "Standard",
          sku: "ANK-STD",
          options: { Size: "Standard" },
          price: 18500,
          compareAtPrice: null,
          stockCount: 8,
          available: true,
        },
      ],
    });

    const ctx = formatCatalogContextForAi(
      [product],
      [{ id: "area_1", zone: "Lagos Mainland", fee: 2500, eta: "Same day / 24h" }],
    );
    expect(ctx.catalogText).toContain("Ankara Tote Bag");
    expect(ctx.catalogText).toContain("Custom embroidery takes 24h");
    expect(ctx.deliveryText).toContain("Lagos Mainland");
    expect(ctx.deliveryText).toContain("2,500");

    const quote = buildCatalogQuoteText({
      businessName: "Zuri Essentials",
      customerName: "Adaobi Okonkwo",
      lines: [{ name: "Ankara Tote Bag", variantTitle: "Standard", qty: 2, unitPrice: 18500 }],
      deliveryMethod: "delivery",
      deliveryArea: { id: "area_1", zone: "Lagos Mainland", fee: 2500, eta: "Same day / 24h" },
    });
    expect(quote).toContain("Hi Adaobi,");
    expect(quote).toContain("2x Ankara Tote Bag (Standard)");
    expect(quote).toContain("Lagos Mainland");
    expect(quote).toContain("39,500");
  });

  it("scales photo and video dimensions cleanly without upscaling and formats KB sizes", () => {
    expect(computeScaledDimensions(4000, 3000, 1200)).toEqual({ width: 1200, height: 900 });
    expect(computeScaledDimensions(800, 600, 1200)).toEqual({ width: 800, height: 600 });
    expect(computeScaledDimensions(1081, 1920, 720, true)).toEqual({ width: 404, height: 720 });
    expect(formatBytesLabel(94 * 1024)).toBe("94 KB");
    expect(formatBytesLabel(1.5 * 1024 * 1024)).toBe("1.5 MB");
  });
});
