import { describe, expect, it } from "vitest";
import {
  detectActiveMentionTrigger,
  displayCaptionWithMentionNames,
  extractFacebookPageIdentifier,
  extractRawMentionIds,
  mergeMentionSuggestions,
  serializeCaptionForPublish,
  type PageMentionSuggestion,
} from "../lib/page-mentions";

describe("Facebook-style inline Page Mentions helpers", () => {
  it("extracts Page IDs and usernames from URLs, handles, and raw IDs", () => {
    expect(extractFacebookPageIdentifier("123456789012345")).toBe("123456789012345");
    expect(extractFacebookPageIdentifier("@selliboostore")).toBe("selliboostore");
    expect(extractFacebookPageIdentifier("https://www.facebook.com/selliboostore/")).toBe(
      "selliboostore",
    );
    expect(extractFacebookPageIdentifier("https://fb.com/PartnerBrand")).toBe("PartnerBrand");
    expect(
      extractFacebookPageIdentifier("https://www.facebook.com/profile.php?id=987654321098"),
    ).toBe("987654321098");
    expect(extractFacebookPageIdentifier("https://facebook.com/pages/My-Shop/555666777888")).toBe(
      "555666777888",
    );
    expect(extractFacebookPageIdentifier("https://facebook.com/groups/12345")).toBeNull();
    expect(extractFacebookPageIdentifier("just regular text")).toBeNull();
  });

  it("detects inline @mention triggers while ignoring emails and raw @[ID] tokens", () => {
    expect(detectActiveMentionTrigger("@sell", 5)).toEqual({
      start: 0,
      end: 5,
      query: "sell",
    });
    expect(detectActiveMentionTrigger("Shoutout to @Nike NG", 20)).toEqual({
      start: 12,
      end: 20,
      query: "Nike NG",
    });
    expect(detectActiveMentionTrigger("Email us at help@selliboo.com", 29)).toBeNull();
    expect(detectActiveMentionTrigger("Tagged @[123456789]", 19)).toBeNull();
    expect(detectActiveMentionTrigger("Hello world @", 13)).toEqual({
      start: 12,
      end: 13,
      query: "",
    });
  });

  it("round-trips raw @[PAGE_ID] tokens to readable @Page Name display and back", () => {
    const nameMap = {
      "111111111": "Lagos Fashion",
      "222222222": "Lagos Fashion Hub",
    };
    const raw = "Big drop with @[222222222] and @[111111111] today!";
    const display = displayCaptionWithMentionNames(raw, nameMap);
    expect(display).toBe("Big drop with @Lagos Fashion Hub and @Lagos Fashion today!");

    const serialized = serializeCaptionForPublish(display, nameMap);
    expect(serialized).toBe(raw);
    expect(extractRawMentionIds(serialized)).toEqual(["222222222", "111111111"]);

    // Partial backspace stops being a locked mention token cleanly
    const broken = "Big drop with @Lagos Fashio";
    expect(serializeCaptionForPublish(broken, nameMap)).toBe(broken);
  });

  it("merges and deduplicates suggestions with URL/connected and recent Pages prioritized", () => {
    const recent: PageMentionSuggestion[] = [
      { id: "100", name: "Partner One", source: "recent" },
      { id: "200", name: "Other Store", source: "recent" },
    ];
    const api: PageMentionSuggestion[] = [
      { id: "300", name: "Partner Search", source: "search" },
      { id: "100", name: "Partner One", source: "search" },
      { id: "400", name: "My Page", source: "connected" },
      { id: "500", name: "Partner Connected", source: "connected" },
    ];
    const merged = mergeMentionSuggestions(recent, api, "partner");
    expect(merged.map((p) => p.id)).toEqual(["500", "100", "300"]);
  });
});
