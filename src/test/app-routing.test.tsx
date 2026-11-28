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
  isReservedSubdomain,
  isSafeHttpOrLocalUrl,
  normalizeNigerianWhatsApp,
  sanitizeApprovedStorefrontTrust,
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
    expect(detailMatches.at(-1)?.routeId).toBe("/shop/$slug_/products_/$productId");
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
});
