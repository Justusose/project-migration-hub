import { QueryClient } from "@tanstack/react-query";
import { createRouter, rootRouteId } from "@tanstack/react-router";
import { describe, expect, it } from "vitest";

import { routeTree } from "@/routeTree.gen";
import {
  isSafeHttpOrLocalUrl,
  normalizeNigerianWhatsApp,
  slugifyShopName,
  StoreSectionSchema,
} from "@/lib/storefront-types";

// Match routes without running loaders or rendering: loaders may need a server or
// network the test run lacks, and jsdom never loads the stylesheets React waits on.
describe("App routing", () => {
  it("matches a page for / instead of falling back to not found", () => {
    const router = createRouter({ routeTree, context: { queryClient: new QueryClient() } });

    const matches = router.matchRoutes("/");

    expect(matches.at(-1)?.routeId).not.toBe(rootRouteId);
  });

  it("matches /shop/$slug public storefront route", () => {
    const router = createRouter({ routeTree, context: { queryClient: new QueryClient() } });

    const matches = router.matchRoutes("/shop/zuri-essentials");

    expect(matches.at(-1)?.routeId).toBe("/shop/$slug");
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
