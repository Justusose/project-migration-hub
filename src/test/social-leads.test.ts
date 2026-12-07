import { describe, expect, it } from "vitest";
import {
  buildSocialLeadDmDraft,
  classifyCommentIntent,
  formatAverageResponseTime,
  getLeadLastActionIso,
  getLeadLastActionMs,
  splitCommentByMatches,
} from "../lib/social-leads";

describe("Social Leads Intent Detection Engine", () => {
  it("classifies standard, shorthand, currency, and Pidgin price inquiries", () => {
    const cases = [
      "How much is this bag?",
      "hm pls",
      "prc",
      "hw mch for the black one",
      "Is it up to 15k?",
      "₦25000 or how many k?",
      "Abeg how much be this?",
      "wetin be the price",
    ];
    for (const comment of cases) {
      const res = classifyCommentIntent(comment);
      expect(res.isLead, `Expected lead for: ${comment}`).toBe(true);
      expect(res.category, `Expected price category for: ${comment}`).toBe("price");
      expect(res.matchedKeywords.length).toBeGreaterThan(0);
    }
  });

  it("classifies immediate purchase, bank transfer readiness, and Pidgin buying signals", () => {
    const cases = [
      "I want one please",
      "Send account details",
      "drop acct pls i want to pay now",
      "pack one for me",
      "Abeg keep this for me, i wan buy",
      "Oya send am, i dey buy",
    ];
    for (const comment of cases) {
      const res = classifyCommentIntent(comment);
      expect(res.isLead, `Expected lead for: ${comment}`).toBe(true);
      expect(res.category, `Expected purchase category for: ${comment}`).toBe("purchase");
      expect(res.confidence).toBe("high");
    }
  });

  it("classifies stock, sizes, and color variation checks", () => {
    const cases = [
      "Is size 42 still available?",
      "Do you have size XXL or plus size?",
      "Black available?",
      "e still dey on ground?",
      "Which color remain?",
    ];
    for (const comment of cases) {
      const res = classifyCommentIntent(comment);
      expect(res.isLead, `Expected lead for: ${comment}`).toBe(true);
      expect(res.category, `Expected stock_size category for: ${comment}`).toBe("stock_size");
    }
  });

  it("classifies delivery, Nigerian city/area mentions, and pickup inquiries", () => {
    const cases = [
      "Do you deliver to Lekki?",
      "Can you waybill to Port Harcourt?",
      "How much is delivery to PH?",
      "Where is your shop address pls?",
      "Can I pickup today on Mainland?",
    ];
    for (const comment of cases) {
      const res = classifyCommentIntent(comment);
      expect(res.isLead, `Expected lead for: ${comment}`).toBe(true);
      expect(
        ["delivery", "price"].includes(res.category ?? ""),
        `Expected delivery or price for: ${comment}`,
      ).toBe(true);
      if (comment.includes("How much is delivery")) {
        expect(res.secondaryCategories).toContain("delivery");
      }
    }
  });

  it("classifies DM/WhatsApp contact and wholesale/negotiation requests", () => {
    const dmRes = classifyCommentIntent("Check your DM pls, drop your WhatsApp number");
    expect(dmRes.isLead).toBe(true);
    expect(dmRes.category).toBe("contact_dm");

    const wholesaleRes = classifyCommentIntent("What is your wholesale price for a carton?");
    expect(wholesaleRes.isLead).toBe(true);
    expect(["wholesale", "price"]).toContain(wholesaleRes.category);
    expect(
      wholesaleRes.category === "wholesale" ||
        wholesaleRes.secondaryCategories.includes("wholesale"),
    ).toBe(true);
  });

  it("suppresses pure emojis, tag-only social mentions, and generic compliments", () => {
    const emojis = classifyCommentIntent("🔥🔥❤️❤️😍👏");
    expect(emojis.isLead).toBe(false);
    expect(emojis.suppressedReason).toBe("pure_emoji");

    const tagsOnly = classifyCommentIntent("@ada_obi @chinedu");
    expect(tagsOnly.isLead).toBe(false);
    expect(tagsOnly.suppressedReason).toBe("social_mention");
    expect(tagsOnly.suppressedLabel).toBe("Social Mention");

    const compliment = classifyCommentIntent("Beautiful work! Well done boss 👏");
    expect(compliment.isLead).toBe(false);
    expect(compliment.suppressedReason).toBe("compliment");
  });

  it("does NOT suppress tagged comments that also contain buying intent", () => {
    const res = classifyCommentIntent("@ada_obi how much is this in size 12?");
    expect(res.isLead).toBe(true);
    expect(res.category).toBe("price");
    expect(res.secondaryCategories).toContain("stock_size");
  });

  it("avoids false positives on substrings inside unrelated words", () => {
    const rhythm = classifyCommentIntent("Love the rhythm of this reel!");
    expect(rhythm.isLead).toBe(false);

    const phonePraise = classifyCommentIntent("Your phone camera is crisp");
    expect(phonePraise.isLead).toBe(false);
  });

  it("catches everyday sales-intent phrases commonly posted on TikTok and IG reels", () => {
    const cases: Array<[string, string]> = [
      ["I'm interested", "purchase"],
      ["Interested!", "purchase"],
      ["What's the price?", "price"],
      ["Can I get this?", "purchase"],
      ["I'd like to buy", "purchase"],
      ["What sizes do you have?", "stock_size"],
      ["How do I pay?", "purchase"],
      ["Where can I buy?", "purchase"],
      ["I want 2", "purchase"],
      ["Still selling?", "purchase"],
      ["Pay on delivery?", "purchase"],
    ];
    for (const [comment, expectedCategory] of cases) {
      const res = classifyCommentIntent(comment);
      expect(res.isLead, `Expected lead for: ${comment}`).toBe(true);
      expect(res.category, `Expected ${expectedCategory} for: ${comment}`).toBe(expectedCategory);
    }

    const noise = classifyCommentIntent("Nice video, keep it up!");
    expect(noise.isLead).toBe(false);
  });
});

describe("Social Leads Helpers", () => {
  it("splits comments safely around matched keywords for inline highlighting", () => {
    const segments = splitCommentByMatches("Abeg how much for size 42 in Lekki?", [
      "abeg how much",
      "size 42",
      "Lekki",
    ]);
    const highlighted = segments.filter((s) => s.highlighted).map((s) => s.text.toLowerCase());
    expect(highlighted).toEqual(["abeg how much", "size 42", "lekki"]);
    expect(segments.map((s) => s.text).join("")).toBe("Abeg how much for size 42 in Lekki?");
  });

  it("builds a pre-filled DM draft with handle, formatted price, and selliboo link", () => {
    const draft = buildSocialLeadDmDraft({
      lead: {
        commenterHandle: "@tolu_style",
        intentCategory: "price",
        productName: "Silk Boubou",
        productPrice: 18500,
      },
      businessName: "Ada Luxe",
      product: {
        id: "prod_1",
        name: "Silk Boubou",
        price: 18500,
        visible: true,
      },
      storefrontSlug: "ada-luxe",
      baseDomain: "selliboo.com.ng",
    });

    expect(draft).toContain("Hi @tolu_style");
    expect(draft).toContain("₦18,500");
    expect(draft).toMatch(/(?:ada-luxe\.selliboo\.com\.ng|\/shop\/ada-luxe)\/products\/prod_1/);
  });

  it("formats average response time cleanly", () => {
    expect(formatAverageResponseTime(null)).toBe("—");
    expect(formatAverageResponseTime(0.4)).toBe("< 1m");
    expect(formatAverageResponseTime(18)).toBe("18m");
    expect(formatAverageResponseTime(90)).toBe("1.5h");
  });

  it("computes the most recent action timestamp across comment creation, reply, and reply history", () => {
    const olderCreatedLead = {
      createdAt: "2026-12-01T10:00:00.000Z",
      updatedAt: "2026-12-07T13:45:00.000Z",
      repliedAt: "2026-12-07T13:45:00.000Z",
      replyHistory: [
        {
          id: "sr_1",
          kind: "dm" as const,
          text: "Sent price!",
          provider: "instagram_graph_api",
          delivered: true,
          createdAt: "2026-12-07T13:46:30.000Z",
        },
      ],
    };
    const newerCommentNoActionLead = {
      createdAt: "2026-12-07T12:00:00.000Z",
      updatedAt: "2026-12-07T12:00:00.000Z",
    };

    expect(getLeadLastActionMs(olderCreatedLead)).toBeGreaterThan(
      getLeadLastActionMs(newerCommentNoActionLead),
    );
    expect(getLeadLastActionIso(olderCreatedLead)).toBe("2026-12-07T13:46:30.000Z");
  });
});
