import { QueryClient } from "@tanstack/react-query";
import { createRouter, rootRouteId } from "@tanstack/react-router";
import { describe, expect, it } from "vitest";

import { routeTree } from "@/routeTree.gen";
import {
  buildStorefrontCanonicalUrl,
  buildStorefrontHostname,
  extractStoreSlugFromHost,
  isSafeHttpOrLocalUrl,
  normalizeNigerianWhatsApp,
  slugifyShopName,
  StoreSectionSchema,
} from "@/lib/storefront-types";
import { buildCartLineKey, formatProductPriceDisplay } from "@/lib/storefront-cart";

// Match routes without running loaders or rendering: loaders may need a server or
// network the test run lacks, and jsdom never loads the stylesheets React waits on.
describe("App routing", () => {
  it("matches a page for / instead of falling back to not found", () => {
    const router = createRouter({ routeTree, context: { queryClient: new QueryClient() } });

    const matches = router.matchRoutes("/");

    expect(matches.at(-1)?.routeId).not.toBe(rootRouteId);
  });

  it("matches /shop/$slug public storefront landing route", () => {
    const router = createRouter({ routeTree, context: { queryClient: new QueryClient() } });

    const matches = router.matchRoutes("/shop/zuri-essentials");

    expect(matches.at(-1)?.routeId).toBe("/shop/$slug");
  });

  it("matches /shop/$slug/products and /shop/$slug/products/$productId routes", () => {
    const router = createRouter({ routeTree, context: { queryClient: new QueryClient() } });

    const productsMatches = router.matchRoutes("/shop/zuri-essentials/products");
    expect(productsMatches.at(-1)?.routeId).toBe("/shop/$slug_/products");

    const detailMatches = router.matchRoutes("/shop/zuri-essentials/products/prod_123");
    expect(detailMatches.at(-1)?.routeId).toBe("/shop/$slug_/products/$productId");
  });

  it("matches /payments route", () => {
    const router = createRouter({ routeTree, context: { queryClient: new QueryClient() } });

    const matches = router.matchRoutes("/payments");

    expect(matches.at(-1)?.routeId).toBe("/_authenticated/payments");
  });

  it("matches /doc/$token public invoice and receipt route", () => {
    const router = createRouter({ routeTree, context: { queryClient: new QueryClient() } });

    const matches = router.matchRoutes("/doc/sample-token.sig");

    expect(matches.at(-1)?.routeId).toBe("/doc/$token");
  });
});

describe("Storefront helpers & validation", () => {
  it("normalizes Nigerian WhatsApp numbers and shop slugs", () => {
    expect(slugifyShopName("Zuri Essentials & Co!")).toBe("zuri-essentials-co");
    expect(normalizeNigerianWhatsApp("0803 123 4567")).toBe("2348031234567");
    expect(normalizeNigerianWhatsApp("+234 803 123 4567")).toBe("2348031234567");
  });

  it("extracts official subdomain store slugs and rejects reserved hosts", () => {
    expect(extractStoreSlugFromHost("zuri-essentials.oja.ng", "oja.ng")).toBe("zuri-essentials");
    expect(extractStoreSlugFromHost("zuri-essentials.oja.ng:3000", "oja.ng")).toBe(
      "zuri-essentials",
    );
    expect(extractStoreSlugFromHost("www.oja.ng", "oja.ng")).toBeNull();
    expect(extractStoreSlugFromHost("app.oja.ng", "oja.ng")).toBeNull();
    expect(extractStoreSlugFromHost("api.oja.ng", "oja.ng")).toBeNull();
    expect(buildStorefrontHostname("zuri-essentials", "oja.ng")).toBe("zuri-essentials.oja.ng");
    expect(buildStorefrontCanonicalUrl("zuri-essentials", "/products/item-1", "oja.ng")).toBe(
      "https://zuri-essentials.oja.ng/products/item-1",
    );
  });

  it("formats cart keys and price ranges consistently", () => {
    expect(buildCartLineKey("prod_1")).toBe("prod_1");
    expect(buildCartLineKey("prod_1", "var_2")).toBe("prod_1::var_2");
    expect(
      formatProductPriceDisplay({
        id: "prod_1",
        name: "Tote",
        price: 15000,
        minPrice: 15000,
        maxPrice: 22000,
        description: "",
        visible: true,
      }),
    ).toBe("₦15,000 – ₦22,000");
  });

  it("rejects unsafe javascript: or data: URLs", () => {
    expect(isSafeHttpOrLocalUrl("https://example.com/bag.jpg")).toBe(true);
    expect(isSafeHttpOrLocalUrl("/assets/bag.png")).toBe(true);
    expect(isSafeHttpOrLocalUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeHttpOrLocalUrl("//evil.example/x")).toBe(false);
  });

  it("validates generated StoreSection discriminated union payloads", () => {
    const parsed = StoreSectionSchema.safeParse({
      id: "sec_1",
      type: "info_table",
      title: "Delivery Zones",
      visible: true,
      order: 0,
      data: {
        subtitle: "Same-day dispatch before 2pm",
        col1Label: "Zone",
        col2Label: "Fee",
        rows: [{ label: "Lagos Mainland", detail: "₦2,500" }],
      },
    });
    expect(parsed.success).toBe(true);
  });
});
