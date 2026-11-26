import { describe, expect, it } from "vitest";
import {
  computeRuleAttributionMetrics,
  createStarterFollowUpRules,
  createStarterSampleDrafts,
  detectDuplicateCustomerGroups,
  isWithinQuietHours,
  parseCustomerImportCsv,
  renderFollowUpTemplate,
  type HydratedCustomer,
} from "../lib/customers-followups";

function makeCustomer(
  partial: Partial<HydratedCustomer> & { id: string; name: string },
): HydratedCustomer {
  const now = "2026-11-20T10:00:00.000Z";
  return {
    phone: "",
    email: "",
    channel: "WhatsApp",
    notes: "",
    tags: [],
    preferences: {
      preferredChannel: "WhatsApp",
      deliveryArea: "",
      deliveryAddress: "",
      favoriteItems: "",
      paymentPreference: "Paystack link",
      language: "English",
    },
    feedbacks: [],
    averageRating: null,
    orders: [],
    orderCount: 0,
    paidOrderCount: 0,
    totalSpent: 0,
    owesAmount: 0,
    lastPurchaseAt: null,
    lastContactAt: now,
    daysSinceLastPurchase: null,
    daysSinceLastContact: 1,
    optedOut: false,
    optOutReason: "",
    segments: {
      vip: false,
      repeat: false,
      lapsed: false,
      unpaid: false,
      newLead: true,
      optedOut: false,
    },
    autoCreated: false,
    createdAt: now,
    updatedAt: now,
    ...partial,
  };
}

describe("customers CRM and follow-ups domain logic", () => {
  it("detects duplicate customer profiles sharing Nigerian phone numbers or names", () => {
    const groups = detectDuplicateCustomerGroups([
      makeCustomer({ id: "c1", name: "Ada Obi", phone: "0803 451 2210", totalSpent: 35000 }),
      makeCustomer({ id: "c2", name: "Adaeze Obi", phone: "+2348034512210", totalSpent: 5000 }),
      makeCustomer({ id: "c3", name: "Tunde Bakare", phone: "0809 111 2222" }),
      makeCustomer({ id: "c4", name: "Tunde Bakare!", phone: "" }),
      makeCustomer({ id: "c5", name: "Unique Buyer", phone: "0701 999 8888" }),
    ]);

    expect(groups).toHaveLength(2);
    expect(
      groups.some(
        (g) =>
          g.customers.map((c) => c.id).includes("c1") &&
          g.customers.map((c) => c.id).includes("c2"),
      ),
    ).toBe(true);
    expect(
      groups.some(
        (g) =>
          g.customers.map((c) => c.id).includes("c3") &&
          g.customers.map((c) => c.id).includes("c4"),
      ),
    ).toBe(true);
  });

  it("parses CSV and TSV contact imports and flags rows missing a customer name", () => {
    const parsed = parseCustomerImportCsv(
      `name,phone,email,channel,tags,notes
Bisi Adebayo,0803 119 4501,bisi@example.com,WhatsApp,VIP|Lagos Island,Weekend buyer
,0809 224 8810,,Instagram,Wholesale,Missing name
Zainab Musa,0701 445 9920,zainab@example.com,Website,Abuja,Neutral packaging`,
    );

    expect(parsed.rows).toHaveLength(2);
    expect(parsed.errors).toHaveLength(1);
    expect(parsed.rows[0]).toMatchObject({
      name: "Bisi Adebayo",
      phone: "0803 119 4501",
      email: "bisi@example.com",
      channel: "WhatsApp",
      tags: ["VIP", "Lagos Island"],
      notes: "Weekend buyer",
    });
  });

  it("seeds 3 starter rules and 5 editable starter sample drafts", () => {
    const rules = createStarterFollowUpRules("2026-11-26T08:00:00.000Z");
    expect(rules).toHaveLength(3);
    expect(rules.map((r) => r.category)).toEqual([
      "thank_you_review",
      "unpaid_nudge",
      "reorder_reminder",
    ]);

    const samples = createStarterSampleDrafts("Zuri Fabrics", "2026-11-26T08:00:00.000Z");
    expect(samples).toHaveLength(5);
    expect(samples.every((s) => s.isSample && s.status === "draft")).toBe(true);
    expect(samples[0]?.message).toContain("Zuri Fabrics");
  });

  it("renders template variables cleanly", () => {
    const rendered = renderFollowUpTemplate(
      "Hi {{first_name}}, order #{{order_number}} ({{items}} — {{amount}}) at {{shop_name}}.",
      {
        customerName: "Chioma Adeyemi",
        shopName: "Zuri Fabrics",
        orderNumber: 1042,
        items: "2 × Ankara sets",
        amount: 31000,
      },
    );

    expect(rendered).toBe("Hi Chioma, order #1042 (2 × Ankara sets — ₦31,000) at Zuri Fabrics.");
  });

  it("evaluates overnight Africa/Lagos quiet hours accurately", () => {
    // 22:30 UTC -> 23:30 Africa/Lagos (WAT = UTC+1) -> inside 21:00-08:00
    expect(isWithinQuietHours(new Date("2026-11-26T22:30:00.000Z"), "21:00", "08:00")).toBe(true);
    // 11:00 UTC -> 12:00 Africa/Lagos -> outside 21:00-08:00
    expect(isWithinQuietHours(new Date("2026-11-26T11:00:00.000Z"), "21:00", "08:00")).toBe(false);
  });

  it("attributes replies and repeat paid orders per rule after send timestamp", () => {
    const rules = createStarterFollowUpRules("2026-11-01T08:00:00.000Z");
    const stats = computeRuleAttributionMetrics({
      rules,
      drafts: [
        {
          id: "d1",
          ruleId: "rule_unpaid_nudge",
          ruleName: "Unpaid-order nudge",
          category: "unpaid_nudge",
          customerId: "c1",
          customerName: "Tunde Bakare",
          customerPhone: "0809 712 8841",
          channel: "WhatsApp",
          attachPaystackLink: true,
          paymentUrl: "",
          message: "Nudge",
          status: "sent",
          isSample: false,
          sentAt: "2026-11-10T10:00:00.000Z",
          providerUsed: "whatsapp_cloud",
          createdAt: "2026-11-10T09:55:00.000Z",
          updatedAt: "2026-11-10T10:00:00.000Z",
        },
      ],
      conversations: [{ id: "conv_1", customer_name: "Tunde Bakare" }],
      messages: [
        {
          conversation_id: "conv_1",
          sender: "customer",
          created_at: "2026-11-10T12:00:00.000Z",
        },
      ],
      orders: [
        {
          customer_name: "Tunde Bakare",
          total: 24500,
          status: "paid",
          created_at: "2026-11-10T13:00:00.000Z",
        },
        {
          customer_name: "Tunde Bakare",
          total: 10000,
          status: "paid",
          created_at: "2026-11-05T10:00:00.000Z", // before follow-up send -> ignored
        },
      ],
    });

    const unpaidStat = stats.find((s) => s.ruleId === "rule_unpaid_nudge");
    expect(unpaidStat).toMatchObject({
      sentCount: 1,
      deliveredApiCount: 1,
      repliesCount: 1,
      replyRatePercent: 100,
      repeatOrdersCount: 1,
      recoveredRevenue: 24500,
    });
  });
});
