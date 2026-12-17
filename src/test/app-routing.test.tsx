import { QueryClient } from "@tanstack/react-query";
import { createRouter, rootRouteId } from "@tanstack/react-router";
import { describe, expect, it } from "vitest";

import { routeTree } from "@/routeTree.gen";
import {
  buildSafeSocialProfileUrl,
  buildStorefrontCanonicalUrl,
  buildStorefrontHostname,
  buildStorefrontLiveUrl,
  createEmptyStorefrontTrustConfig,
  DEFAULT_STOREFRONT_BASE_DOMAIN,
  extractStoreSlugFromHost,
  getTrustModuleCompletion,
  isAccessibleDarkAccentHex,
  isReservedSubdomain,
  isSafeHttpOrLocalUrl,
  normalizeNigerianWhatsApp,
  resolveStorefrontThemeTokens,
  sanitizeApprovedStorefrontTrust,
  sanitizePublicPixels,
  slugifyShopName,
  StoreSectionSchema,
  validateAndApplyCoupon,
} from "@/lib/storefront-types";
import { buildCartLineKey, formatProductPriceDisplay } from "@/lib/storefront-cart";
import { buildProductJsonLd, buildStoreJsonLd, serializeJsonLd } from "@/lib/storefront-seo";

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
    expect(detailMatches.at(-1)?.routeId).toBe("/shop/$slug_/products_/$productId");

    const trackMatches = router.matchRoutes("/shop/zuri-essentials/track");
    expect(trackMatches.at(-1)?.routeId).toBe("/shop/$slug_/track");
  });

  it("matches /payments, /manage-accounts, and /inbox subpages routes", () => {
    const router = createRouter({ routeTree, context: { queryClient: new QueryClient() } });

    const matches = router.matchRoutes("/payments");
    expect(matches.at(-1)?.routeId).toBe("/_authenticated/payments");

    const manageMatches = router.matchRoutes("/manage-accounts");
    expect(manageMatches.at(-1)?.routeId).toBe("/_authenticated/manage-accounts");

    expect(router.matchRoutes("/inbox").at(-1)?.routeId).toBe("/_authenticated/inbox");
    expect(router.matchRoutes("/inbox/new").at(-1)?.routeId).toBe("/_authenticated/inbox_/new");
    expect(router.matchRoutes("/inbox/team").at(-1)?.routeId).toBe("/_authenticated/inbox_/team");
    expect(router.matchRoutes("/inbox/quick-replies").at(-1)?.routeId).toBe(
      "/_authenticated/inbox_/quick-replies",
    );
    expect(router.matchRoutes("/inbox/customer").at(-1)?.routeId).toBe(
      "/_authenticated/inbox_/customer",
    );
  });

  it("matches /doc/$token public invoice and receipt route", () => {
    const router = createRouter({ routeTree, context: { queryClient: new QueryClient() } });

    const matches = router.matchRoutes("/doc/sample-token.sig");

    expect(matches.at(-1)?.routeId).toBe("/doc/$token");
  });

  it("matches /terms, /privacy, /delete-account, and /data-deletion public routes", () => {
    const router = createRouter({ routeTree, context: { queryClient: new QueryClient() } });

    const termsMatches = router.matchRoutes("/terms");
    expect(termsMatches.at(-1)?.routeId).toBe("/terms");

    const privacyMatches = router.matchRoutes("/privacy");
    expect(privacyMatches.at(-1)?.routeId).toBe("/privacy");

    const deleteAccountMatches = router.matchRoutes("/delete-account");
    expect(deleteAccountMatches.at(-1)?.routeId).toBe("/delete-account");

    const dataDeletionMatches = router.matchRoutes("/data-deletion");
    expect(dataDeletionMatches.at(-1)?.routeId).toBe("/data-deletion");

    const launchMatches = router.matchRoutes("/launch");
    expect(launchMatches.at(-1)?.routeId).toBe("/launch");
  });

  it("provides a compliant PWA manifest, 192px/512px icons, and API-safe service worker", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const publicDir = path.resolve(process.cwd(), "public");
    const manifest = JSON.parse(
      fs.readFileSync(path.join(publicDir, "manifest.webmanifest"), "utf8"),
    ) as {
      id?: string;
      name?: string;
      short_name?: string;
      start_url?: string;
      scope?: string;
      display?: string;
      icons?: Array<{ src: string; sizes: string; type: string; purpose?: string }>;
    };

    expect(manifest.id).toBe("/");
    expect(manifest.start_url).toBe("/launch");
    expect(manifest.scope).toBe("/");
    expect(manifest.display).toBe("standalone");
    expect(manifest.short_name?.length).toBeLessThanOrEqual(12);

    const icons = manifest.icons ?? [];
    expect(icons.some((i) => i.sizes === "192x192" && i.purpose === "any")).toBe(true);
    expect(icons.some((i) => i.sizes === "512x512" && i.purpose === "any")).toBe(true);
    expect(icons.some((i) => i.sizes === "512x512" && i.purpose === "maskable")).toBe(true);
    for (const icon of icons) {
      expect(fs.existsSync(path.join(publicDir, icon.src.replace(/^\//, "")))).toBe(true);
    }

    const swSource = fs.readFileSync(path.join(publicDir, "sw.js"), "utf8");
    expect(swSource).toContain('url.pathname.startsWith("/api/")');
  });
});

describe("Storefront helpers & validation", () => {
  it("normalizes Nigerian WhatsApp numbers and shop slugs", () => {
    expect(slugifyShopName("Zuri Essentials & Co!")).toBe("zuri-essentials-co");
    expect(normalizeNigerianWhatsApp("0803 123 4567")).toBe("2348031234567");
    expect(normalizeNigerianWhatsApp("+234 803 123 4567")).toBe("2348031234567");
  });

  it("extracts official subdomain store slugs and rejects reserved hosts", () => {
    expect(DEFAULT_STOREFRONT_BASE_DOMAIN).toBe("selliboo.com.ng");
    expect(extractStoreSlugFromHost("zuri-essentials.selliboo.com.ng", "selliboo.com.ng")).toBe(
      "zuri-essentials",
    );
    expect(extractStoreSlugFromHost("zuri-essentials.selliboo.com.ng:3000")).toBe(
      "zuri-essentials",
    );
    expect(extractStoreSlugFromHost("zuri-essentials.selliboo.ng")).toBe("zuri-essentials");
    expect(extractStoreSlugFromHost("zuri-essentials.selliboo.com")).toBe("zuri-essentials");
    expect(extractStoreSlugFromHost("zuri-essentials.selliboo.app")).toBe("zuri-essentials");
    expect(extractStoreSlugFromHost("www.selliboo.com.ng", "selliboo.com.ng")).toBeNull();
    expect(extractStoreSlugFromHost("app.selliboo.com.ng", "selliboo.com.ng")).toBeNull();
    expect(extractStoreSlugFromHost("api.selliboo.com.ng", "selliboo.com.ng")).toBeNull();
    expect(isReservedSubdomain("selliboo")).toBe(true);
    expect(isReservedSubdomain("zuri-essentials")).toBe(false);
    expect(buildStorefrontHostname("zuri-essentials", "oja.ng")).toBe(
      "zuri-essentials.selliboo.com.ng",
    );
    expect(buildStorefrontHostname("zuri-essentials", "selliboo.ng")).toBe(
      "zuri-essentials.selliboo.com.ng",
    );
    expect(buildStorefrontHostname("zuri-essentials")).toBe("zuri-essentials.selliboo.com.ng");
    expect(buildStorefrontCanonicalUrl("zuri-essentials", "/products/item-1")).toBe(
      "https://zuri-essentials.selliboo.com.ng/products/item-1",
    );
    expect(extractStoreSlugFromHost("zuri-essentials.selliboo.localhost:3000")).toBe(
      "zuri-essentials",
    );
    expect(buildStorefrontLiveUrl("zuri-essentials", "/products/item-1")).toBe(
      "http://localhost:3000/shop/zuri-essentials/products/item-1",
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

  it("excludes unapproved or incomplete trust sections from public storefront payload", () => {
    const empty = createEmptyStorefrontTrustConfig();
    expect(sanitizeApprovedStorefrontTrust(empty)).toBeUndefined();

    // Approved=true but blank fields must still be excluded
    const approvedButBlank = {
      ...empty,
      returnsPolicy: {
        ...empty.returnsPolicy,
        approved: true,
      },
      trackRecordAndFaq: {
        ...empty.trackRecordAndFaq,
        faqs: [{ id: "f1", question: "Only a question", answer: "" }],
        approved: true,
      },
    };
    expect(sanitizeApprovedStorefrontTrust(approvedButBlank)).toBeUndefined();

    // Filled but approved=false must also be excluded
    const filledNotApproved = {
      ...empty,
      identity: {
        ...empty.identity,
        physicalAddress: "14 Admiralty Way, Lekki",
        approved: false,
      },
    };
    expect(sanitizeApprovedStorefrontTrust(filledNotApproved)).toBeUndefined();

    // Completed AND approved modules pass through cleanly while unapproved siblings stay hidden
    const mixed = {
      ...empty,
      identity: {
        ...empty.identity,
        physicalAddress: "14 Admiralty Way, Lekki",
        instagramHandle: "@zuriessentials",
        approved: true,
      },
      returnsPolicy: {
        ...empty.returnsPolicy,
        returnWindow: "48 hours",
        approved: false,
      },
      trackRecordAndFaq: {
        ...empty.trackRecordAndFaq,
        faqs: [
          { id: "f1", question: "Do you deliver nationwide?", answer: "Yes, 2-4 days." },
          { id: "f2", question: "Unfinished question", answer: "" },
        ],
        approved: true,
      },
    };

    const completion = getTrustModuleCompletion(mixed);
    expect(completion.identity.isLive).toBe(true);
    expect(completion.returnsPolicy.isLive).toBe(false);
    expect(completion.trackRecordAndFaq.isLive).toBe(true);
    expect(completion.liveCount).toBe(2);

    const publicTrust = sanitizeApprovedStorefrontTrust(mixed);
    expect(publicTrust?.identity?.physicalAddress).toBe("14 Admiralty Way, Lekki");
    expect(publicTrust?.returnsPolicy).toBeUndefined();
    expect(publicTrust?.productProof).toBeUndefined();
    expect(publicTrust?.trackRecordAndFaq?.faqs).toHaveLength(1);
    expect(publicTrust?.trackRecordAndFaq?.faqs[0]?.question).toBe("Do you deliver nationwide?");
  });

  it("supports all 6 trust modules including brand story, product proof, and sanitized photo testimonials", () => {
    const empty = createEmptyStorefrontTrustConfig();
    const full = {
      ...empty,
      identity: {
        ...empty.identity,
        physicalAddress: "14 Admiralty Way, Lekki",
        brandStory: "Crafted in Lagos since 2021.",
        founderPhotoUrl: "javascript:alert(1)",
        approved: true,
      },
      productProof: {
        ...empty.productProof,
        authenticityGuarantee: "100% original small-batch stock",
        sizeAndUsageGuide: "UK 8–16 sizing guide included",
        storageAndCareNote: "Keep cool and dry",
        preOrderLeadTime: "Made-to-order takes 3 days",
        approved: true,
      },
      trackRecordAndFaq: {
        ...empty.trackRecordAndFaq,
        ordersFulfilledLabel: "750+ orders delivered",
        testimonials: [
          {
            id: "t1",
            customerName: "Chidinma O.",
            quote: "Delivered fast and packed neatly.",
            caption: "WhatsApp feedback",
            mediaUrl: "/api/catalog/media/cat_123456",
          },
          {
            id: "t2",
            customerName: "Unsafe entry",
            quote: "",
            caption: "",
            mediaUrl: "javascript:alert(2)",
          },
        ],
        approved: true,
      },
    };

    const completion = getTrustModuleCompletion(full);
    expect(completion.totalModules).toBe(6);
    expect(completion.productProof.isLive).toBe(true);
    expect(completion.liveCount).toBe(3);

    const publicTrust = sanitizeApprovedStorefrontTrust(full);
    expect(publicTrust?.identity?.brandStory).toBe("Crafted in Lagos since 2021.");
    expect(publicTrust?.identity?.founderPhotoUrl).toBe("");
    expect(publicTrust?.productProof?.preOrderLeadTime).toBe("Made-to-order takes 3 days");
    expect(publicTrust?.productProof?.storageAndCareNote).toBe("Keep cool and dry");
    expect(publicTrust?.trackRecordAndFaq?.testimonials).toHaveLength(1);
    expect(publicTrust?.trackRecordAndFaq?.testimonials[0]?.mediaUrl).toBe(
      "/api/catalog/media/cat_123456",
    );
  });

  it("builds safe social profile URLs and rejects unsafe schemes", () => {
    expect(buildSafeSocialProfileUrl("instagram", "@zuri.ng")).toBe(
      "https://instagram.com/zuri.ng",
    );
    expect(buildSafeSocialProfileUrl("tiktok", "zurishop")).toBe("https://tiktok.com/@zurishop");
    expect(buildSafeSocialProfileUrl("facebook", "https://facebook.com/zurishop")).toBe(
      "https://facebook.com/zurishop",
    );
    expect(buildSafeSocialProfileUrl("instagram", "javascript:alert(1)")).toBeNull();
    expect(buildSafeSocialProfileUrl("facebook", "//evil.example")).toBeNull();
  });

  it("validates and computes promo discounts safely with edge cases", () => {
    const now = new Date("2026-06-01T12:00:00Z").getTime();
    const coupons = [
      {
        id: "c1",
        code: "SAVE10",
        kind: "percent" as const,
        value: 10,
        minSubtotal: 10_000,
        maxUses: 5,
        usedCount: 1,
        active: true,
        description: "",
        createdAt: "2026-01-01T00:00:00Z",
      },
      {
        id: "c2",
        code: "FLAT5K",
        kind: "fixed" as const,
        value: 5_000,
        minSubtotal: 0,
        usedCount: 0,
        active: true,
        description: "",
        createdAt: "2026-01-01T00:00:00Z",
      },
      {
        id: "c3",
        code: "PAUSED",
        kind: "percent" as const,
        value: 20,
        minSubtotal: 0,
        usedCount: 0,
        active: false,
        description: "",
        createdAt: "2026-01-01T00:00:00Z",
      },
      {
        id: "c4",
        code: "EXPIRED",
        kind: "percent" as const,
        value: 15,
        minSubtotal: 0,
        usedCount: 0,
        expiresAt: "2026-05-01T00:00:00Z",
        active: true,
        description: "",
        createdAt: "2026-01-01T00:00:00Z",
      },
      {
        id: "c5",
        code: "MAXED",
        kind: "fixed" as const,
        value: 1_000,
        minSubtotal: 0,
        maxUses: 2,
        usedCount: 2,
        active: true,
        description: "",
        createdAt: "2026-01-01T00:00:00Z",
      },
    ];

    expect(
      validateAndApplyCoupon({ coupons, code: "save10", itemsSubtotal: 25_000, nowMs: now }),
    ).toMatchObject({ valid: true, code: "SAVE10", discountAmount: 2_500 });

    expect(
      validateAndApplyCoupon({ coupons, code: "SAVE10", itemsSubtotal: 5_000, nowMs: now }),
    ).toMatchObject({ valid: false });

    // Fixed discount capped cleanly at itemsSubtotal
    expect(
      validateAndApplyCoupon({ coupons, code: "FLAT5K", itemsSubtotal: 3_200, nowMs: now }),
    ).toMatchObject({ valid: true, discountAmount: 3_200 });

    expect(
      validateAndApplyCoupon({ coupons, code: "PAUSED", itemsSubtotal: 10_000, nowMs: now }).valid,
    ).toBe(false);
    expect(
      validateAndApplyCoupon({ coupons, code: "EXPIRED", itemsSubtotal: 10_000, nowMs: now }).valid,
    ).toBe(false);
    expect(
      validateAndApplyCoupon({ coupons, code: "MAXED", itemsSubtotal: 10_000, nowMs: now }).valid,
    ).toBe(false);
  });

  it("enforces WCAG AA contrast on custom theme accent colors and sanitizes pixels", () => {
    expect(isAccessibleDarkAccentHex("#0B5D46")).toBe(true);
    expect(isAccessibleDarkAccentHex("#F7F6FC")).toBe(false);
    expect(isAccessibleDarkAccentHex("not-a-color")).toBe(false);

    const lightFallbackTokens = resolveStorefrontThemeTokens({
      preset: "royal_violet",
      fontPair: "playfair_jakarta",
      accentHex: "#FFFF00",
    });
    expect(lightFallbackTokens.accent).toBe("#512AD8");
    expect(lightFallbackTokens.headingFontFamily).toContain("Playfair Display");

    expect(
      sanitizePublicPixels({ metaPixelId: "123456789012345", ga4MeasurementId: "g-abc123def4" }),
    ).toEqual({
      metaPixelId: "123456789012345",
      ga4MeasurementId: "G-ABC123DEF4",
    });
    expect(
      sanitizePublicPixels({
        metaPixelId: "alert(1)",
        ga4MeasurementId: "UA-BAD-1",
      }),
    ).toBeUndefined();
  });

  it("builds Store and Product JSON-LD and escapes XSS characters safely", () => {
    const store = {
      slug: "zuri",
      businessName: "Zuri </script><script>alert(1)</script>",
      businessType: "Beauty",
      headline: "Organic skincare",
      about: "Crafted in Lagos",
      tagline: "Crafted in Lagos",
      city: "Lagos",
      whatsappPhone: "2348031234567",
      deliveryNote: "Same-day dispatch",
      officialDomain: "zuri.selliboo.com.ng",
      baseDomain: "selliboo.com.ng",
      paystackConfigured: true,
      products: [
        {
          id: "prod_1",
          name: "Whipped Shea Butter",
          price: 8500,
          description: "Pure unrefined shea butter.",
          visible: true,
          stockCount: 12,
        },
      ],
      reviews: [
        {
          id: "rev_1",
          authorName: "Amina",
          rating: 5,
          comment: "Smells amazing & absorbs fast!",
          createdAt: "2026-05-10T10:00:00Z",
          productId: "prod_1",
          verifiedPurchase: true,
        },
      ],
      sections: [],
    };

    const storeSchema = buildStoreJsonLd(store);
    expect(storeSchema["@type"]).toBe("Store");
    expect(storeSchema["aggregateRating"]).toMatchObject({ ratingValue: 5, reviewCount: 1 });

    const prodSchema = buildProductJsonLd(store, store.products[0]!);
    expect(prodSchema["@type"]).toBe("Product");
    expect(prodSchema["aggregateRating"]).toMatchObject({ ratingValue: 5, reviewCount: 1 });

    const serialized = serializeJsonLd(storeSchema);
    expect(serialized).not.toContain("<");
    expect(serialized).not.toContain(">");
    expect(serialized).toContain("\\u003c/script\\u003e");
  });
});
