import { z } from "zod";
import { formatNaira, isPaidRevenueStatus, normalizeNigerianWhatsApp } from "./storefront-types";
import { WhatsAppDeliveryStatusSchema } from "./whatsapp-templates";

export const CustomerPreferencesSchema = z.object({
  preferredChannel: z.enum(["WhatsApp", "Instagram", "Facebook", "Website"]).default("WhatsApp"),
  deliveryArea: z.string().max(120).default(""),
  deliveryAddress: z.string().max(260).default(""),
  favoriteItems: z.string().max(240).default(""),
  paymentPreference: z
    .enum(["Paystack link", "Bank transfer", "Pay on delivery"])
    .default("Paystack link"),
  language: z.string().max(40).default("English"),
});

export type CustomerPreferences = z.infer<typeof CustomerPreferencesSchema>;

export const CustomerFeedbackSchema = z.object({
  id: z.string().min(1).max(80),
  customerId: z.string().min(1).max(100),
  rating: z.number().int().min(1).max(5),
  comment: z.string().trim().min(1).max(800),
  orderNumber: z.number().int().min(1).optional(),
  productId: z.string().max(100).optional(),
  verifiedPurchase: z.boolean().optional(),
  authorName: z.string().max(80).optional(),
  source: z.enum(["follow_up", "storefront", "manual"]).default("manual"),
  createdAt: z.string(),
});

export type CustomerFeedback = z.infer<typeof CustomerFeedbackSchema>;

export const CustomerExtraProfileSchema = z.object({
  customerId: z.string().min(1).max(100),
  email: z.string().max(160).default(""),
  preferences: CustomerPreferencesSchema.default({
    preferredChannel: "WhatsApp",
    deliveryArea: "",
    deliveryAddress: "",
    favoriteItems: "",
    paymentPreference: "Paystack link",
    language: "English",
  }),
  feedbacks: z.array(CustomerFeedbackSchema).max(50).default([]),
  optedOut: z.boolean().default(false),
  optOutReason: z.string().max(240).default(""),
  optedOutAt: z.string().optional(),
  optOutSource: z.enum(["customer_keyword", "seller"]).optional(),
  updatedAt: z.string().optional(),
});

export type CustomerExtraProfile = z.infer<typeof CustomerExtraProfileSchema>;

export interface TenantCustomersWorkspace {
  profiles: Record<string, CustomerExtraProfile>;
  updatedAt: string;
}

export interface HydratedCustomerOrder {
  id: string;
  orderNumber: number;
  items: string;
  total: number;
  status: string;
  effectiveStage: string;
  channel: string;
  createdAt: string;
}

export type CustomerSegment =
  "all" | "vip" | "repeat" | "lapsed" | "unpaid" | "new_leads" | "opted_out";

export interface HydratedCustomer {
  id: string;
  name: string;
  phone: string;
  email: string;
  channel: string;
  notes: string;
  tags: string[];
  preferences: CustomerPreferences;
  feedbacks: CustomerFeedback[];
  averageRating: number | null;
  orders: HydratedCustomerOrder[];
  orderCount: number;
  paidOrderCount: number;
  totalSpent: number;
  owesAmount: number;
  lastPurchaseAt: string | null;
  lastContactAt: string;
  daysSinceLastPurchase: number | null;
  daysSinceLastContact: number;
  optedOut: boolean;
  optOutReason: string;
  optedOutAt?: string | undefined;
  optOutSource?: "customer_keyword" | "seller" | undefined;
  segments: {
    vip: boolean;
    repeat: boolean;
    lapsed: boolean;
    unpaid: boolean;
    newLead: boolean;
    optedOut: boolean;
  };
  autoCreated: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface DuplicateCustomerGroup {
  key: string;
  reason: string;
  customers: HydratedCustomer[];
}

export function normalizePhoneKey(phone: string): string {
  const digits = normalizeNigerianWhatsApp(phone || "");
  if (digits.length >= 10) return digits.slice(-10);
  return (phone || "").replace(/\D/g, "");
}

export function normalizeNameKey(name: string): string {
  return (name || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function detectDuplicateCustomerGroups(
  customers: HydratedCustomer[],
): DuplicateCustomerGroup[] {
  const parent = new Map<string, string>();
  const reasons = new Map<string, string>();

  for (const c of customers) parent.set(c.id, c.id);

  const find = (id: string): string => {
    let cur = parent.get(id) ?? id;
    while (cur !== (parent.get(cur) ?? cur)) {
      cur = parent.get(cur) ?? cur;
    }
    return cur;
  };

  const union = (a: string, b: string, reason: string) => {
    const ra = find(a);
    const rb = find(b);
    if (ra === rb) return;
    parent.set(rb, ra);
    if (!reasons.has(ra)) reasons.set(ra, reason);
  };

  const byPhone = new Map<string, HydratedCustomer[]>();
  const byName = new Map<string, HydratedCustomer[]>();

  for (const c of customers) {
    const pk = normalizePhoneKey(c.phone);
    if (pk.length >= 10) {
      const list = byPhone.get(pk) ?? [];
      list.push(c);
      byPhone.set(pk, list);
    }
    const nk = normalizeNameKey(c.name);
    if (nk.length >= 2) {
      const list = byName.get(nk) ?? [];
      list.push(c);
      byName.set(nk, list);
    }
  }

  for (const [pk, list] of byPhone.entries()) {
    if (list.length > 1 && list[0]) {
      for (let i = 1; i < list.length; i++) {
        const item = list[i];
        if (item) union(list[0].id, item.id, `Shared phone (${pk})`);
      }
    }
  }

  for (const [, list] of byName.entries()) {
    if (list.length > 1 && list[0]) {
      for (let i = 1; i < list.length; i++) {
        const item = list[i];
        if (item) union(list[0].id, item.id, "Matching customer name");
      }
    }
  }

  const groupsMap = new Map<string, HydratedCustomer[]>();
  for (const c of customers) {
    const root = find(c.id);
    const list = groupsMap.get(root) ?? [];
    list.push(c);
    groupsMap.set(root, list);
  }

  const result: DuplicateCustomerGroup[] = [];
  for (const [root, list] of groupsMap.entries()) {
    if (list.length > 1) {
      result.push({
        key: root,
        reason: reasons.get(root) || "Matching contact details",
        customers: [...list].sort(
          (a, b) => b.totalSpent - a.totalSpent || b.orderCount - a.orderCount,
        ),
      });
    }
  }
  return result;
}

export interface ParsedImportCustomerRow {
  name: string;
  phone: string;
  email: string;
  channel: string;
  tags: string[];
  notes: string;
}

function splitCsvLine(line: string, delimiter: string): string[] {
  const cells: string[] = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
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

export function parseCustomerImportCsv(rawText: string): {
  rows: ParsedImportCustomerRow[];
  errors: string[];
} {
  const lines = rawText
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length === 0) {
    return { rows: [], errors: ["Paste at least one contact row or upload a CSV file."] };
  }

  const firstLine = lines[0] ?? "";
  const delimiter = firstLine.includes("\t") ? "\t" : ",";
  const firstCells = splitCsvLine(firstLine, delimiter).map((c) => c.toLowerCase());

  const hasHeader = firstCells.some((c) =>
    ["name", "full name", "customer", "customer_name", "phone", "whatsapp", "mobile"].includes(c),
  );

  let nameIdx = 0;
  let phoneIdx = 1;
  let channelIdx = 2;
  let tagsIdx = 3;
  let notesIdx = 4;
  let emailIdx = -1;

  if (hasHeader) {
    nameIdx = firstCells.findIndex((c) =>
      ["name", "full name", "customer", "customer_name"].includes(c),
    );
    phoneIdx = firstCells.findIndex((c) =>
      ["phone", "whatsapp", "whatsapp number", "mobile", "tel", "telephone"].includes(c),
    );
    emailIdx = firstCells.findIndex((c) => ["email", "e-mail"].includes(c));
    channelIdx = firstCells.findIndex((c) => ["channel", "source"].includes(c));
    tagsIdx = firstCells.findIndex((c) => ["tags", "tag", "segment"].includes(c));
    notesIdx = firstCells.findIndex((c) => ["notes", "note"].includes(c));
    if (nameIdx < 0) nameIdx = 0;
  }

  const startIndex = hasHeader ? 1 : 0;
  const rows: ParsedImportCustomerRow[] = [];
  const errors: string[] = [];

  for (let i = startIndex; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const cols = splitCsvLine(line, delimiter);
    const name = (cols[nameIdx] ?? "").trim();
    const phone = phoneIdx >= 0 ? (cols[phoneIdx] ?? "").trim() : "";
    const email = emailIdx >= 0 ? (cols[emailIdx] ?? "").trim() : "";
    const rawChannelCol = channelIdx >= 0 ? cols[channelIdx] : undefined;
    const channel = rawChannelCol?.trim() || "Imported list";
    const rawTags = tagsIdx >= 0 ? (cols[tagsIdx] ?? "") : "";
    const tags = rawTags
      .split(/[;|]/)
      .map((t) => t.trim())
      .filter(Boolean)
      .slice(0, 10);
    const notes = notesIdx >= 0 ? (cols[notesIdx] ?? "").trim() : "";

    if (!name) {
      errors.push(`Row ${i + 1}: Missing customer name.`);
      continue;
    }

    rows.push({
      name: name.slice(0, 120),
      phone: phone.slice(0, 30),
      email: email.slice(0, 140),
      channel: channel.slice(0, 50),
      tags,
      notes: notes.slice(0, 500),
    });
  }

  return { rows, errors };
}

export const FollowUpRuleCategorySchema = z.enum([
  "thank_you_review",
  "unpaid_nudge",
  "reorder_reminder",
  "new_sales_update",
  "promo_offer",
]);

export type FollowUpRuleCategory = z.infer<typeof FollowUpRuleCategorySchema>;

export const FollowUpTargetSegmentSchema = z.enum([
  "all",
  "vip",
  "repeat",
  "lapsed",
  "unpaid",
  "recent_buyers",
]);

export type FollowUpTargetSegment = z.infer<typeof FollowUpTargetSegmentSchema>;

export const FollowUpChannelChoiceSchema = z.enum(["auto", "WhatsApp", "Instagram", "Facebook"]);

export type FollowUpChannelChoice = z.infer<typeof FollowUpChannelChoiceSchema>;

export const FollowUpRuleSchema = z.object({
  id: z.string().min(1).max(80),
  name: z.string().trim().min(2).max(120),
  category: FollowUpRuleCategorySchema,
  enabled: z.boolean().default(true),
  triggerLabel: z.string().max(180).default(""),
  delayValue: z.number().int().min(1).max(365).default(1),
  delayUnit: z.enum(["hours", "days"]).default("days"),
  targetSegment: FollowUpTargetSegmentSchema.default("all"),
  channel: FollowUpChannelChoiceSchema.default("auto"),
  templateBody: z.string().trim().min(5).max(1500),
  attachPaystackLink: z.boolean().default(false),
  cooldownDays: z.number().int().min(1).max(90).default(7),
  maxSendsPerCustomer: z.number().int().min(1).max(20).default(2),
  isStarter: z.boolean().default(false),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type FollowUpRule = z.infer<typeof FollowUpRuleSchema>;

export const FollowUpDraftStatusSchema = z.enum([
  "draft",
  "scheduled",
  "sent",
  "skipped_opt_out",
  "dismissed",
]);

export type FollowUpDraftStatus = z.infer<typeof FollowUpDraftStatusSchema>;

export const FollowUpDraftItemSchema = z.object({
  id: z.string().min(1).max(100),
  ruleId: z.string().max(80).default(""),
  ruleName: z.string().max(120).default("Manual follow-up"),
  category: FollowUpRuleCategorySchema.default("promo_offer"),
  customerId: z.string().max(100).default(""),
  customerIdentityId: z.string().max(100).optional(),
  conversationId: z.string().max(100).optional(),
  assetId: z.string().max(160).optional(),
  externalCustomerId: z.string().max(160).optional(),
  customerName: z.string().trim().min(1).max(160),
  customerPhone: z.string().max(40).default(""),
  channel: z.enum(["WhatsApp", "Instagram", "Facebook"]).default("WhatsApp"),
  orderNumber: z.number().int().min(1).optional(),
  orderAmount: z.number().int().min(0).optional(),
  attachPaystackLink: z.boolean().default(false),
  paymentUrl: z.string().max(600).default(""),
  message: z.string().trim().min(1).max(1800),
  templateId: z.string().max(120).optional(),
  templateName: z.string().max(512).optional(),
  templateLanguage: z.string().max(16).optional(),
  templateVariables: z.record(z.string().max(1000)).optional(),
  status: FollowUpDraftStatusSchema.default("draft"),
  isSample: z.boolean().default(false),
  scheduledFor: z.string().optional(),
  sentAt: z.string().optional(),
  providerUsed: z
    .enum([
      "whatsapp_cloud",
      "whatsapp_cloud_template",
      "whatsapp_link",
      "instagram_api",
      "facebook_api",
      "manual",
    ])
    .optional(),
  lastTemplateDispatchId: z.string().max(120).optional(),
  lastDeliveryStatus: WhatsAppDeliveryStatusSchema.optional(),
  wabaMessageId: z.string().max(180).optional(),
  providerError: z.string().max(300).optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type FollowUpDraftItem = z.infer<typeof FollowUpDraftItemSchema>;

export const FollowUpSchedulePolicySchema = z.object({
  globalCooldownDays: z.number().int().min(0).max(60).default(3),
  maxMessagesPer30Days: z.number().int().min(1).max(30).default(4),
  respectQuietHours: z.boolean().default(true),
  quietHoursStart: z.string().max(10).default("21:00"),
  quietHoursEnd: z.string().max(10).default("08:00"),
  appendOptOutFooter: z.boolean().default(true),
});

export type FollowUpSchedulePolicy = z.infer<typeof FollowUpSchedulePolicySchema>;

export interface TenantFollowUpsWorkspace {
  rules: FollowUpRule[];
  drafts: FollowUpDraftItem[];
  policy: FollowUpSchedulePolicy;
  samplesSeeded: boolean;
  updatedAt: string;
}

export interface FollowUpRuleAttribution {
  ruleId: string;
  sentCount: number;
  deliveredApiCount: number;
  draftCount: number;
  scheduledCount: number;
  repliesCount: number;
  replyRatePercent: number;
  repeatOrdersCount: number;
  recoveredRevenue: number;
}

export const FOLLOW_UP_CATEGORY_META: Record<
  FollowUpRuleCategory,
  { label: string; shortLabel: string; defaultTrigger: string }
> = {
  thank_you_review: {
    label: "Thank-you & review request",
    shortLabel: "Thank-you & review",
    defaultTrigger: "After order paid or delivered",
  },
  unpaid_nudge: {
    label: "Unpaid-order nudge",
    shortLabel: "Unpaid nudge",
    defaultTrigger: "Order awaiting payment",
  },
  reorder_reminder: {
    label: "Reorder reminder",
    shortLabel: "Reorder reminder",
    defaultTrigger: "Days since last purchase",
  },
  new_sales_update: {
    label: "New-sales & restock update",
    shortLabel: "New sales update",
    defaultTrigger: "New arrivals or restock broadcast",
  },
  promo_offer: {
    label: "Promo offer",
    shortLabel: "Promo offer",
    defaultTrigger: "VIP or lapsed win-back offer",
  },
};

export interface FollowUpTemplateSample {
  id: string;
  title: string;
  category: FollowUpRuleCategory;
  channel: "WhatsApp" | "Instagram" | "Facebook";
  body: string;
}

export const STARTER_FOLLOW_UP_TEMPLATES: FollowUpTemplateSample[] = [
  {
    id: "tpl_sample_thank_you",
    title: "Thank-you & review request",
    category: "thank_you_review",
    channel: "WhatsApp",
    body: "Hi {{first_name}}, thank you for your order #{{order_number}} with {{shop_name}}! We hope you love {{items}}. Reply with a quick 1–5 rating or photo review whenever you can — it means a lot to our small business.",
  },
  {
    id: "tpl_sample_unpaid",
    title: "Unpaid-order nudge with link",
    category: "unpaid_nudge",
    channel: "WhatsApp",
    body: "Hi {{first_name}}, gentle reminder that your order #{{order_number}} ({{items}} — {{amount}}) is still reserved for you at {{shop_name}}. Tap the Paystack link below to complete payment so we can dispatch today.",
  },
  {
    id: "tpl_sample_reorder",
    title: "Reorder reminder",
    category: "reorder_reminder",
    channel: "WhatsApp",
    body: "Hi {{first_name}}, it has been a few weeks since your last order ({{items}}) from {{shop_name}}. Ready for a refill or want to see what just landed? Reply YES and I will send fresh photos.",
  },
  {
    id: "tpl_sample_new_sales",
    title: "New-sales & restock update",
    category: "new_sales_update",
    channel: "Instagram",
    body: "Hey {{first_name}}! Fresh weekend stock just landed at {{shop_name}} and a few pieces match what you loved before. Want first pick before we post on our page?",
  },
  {
    id: "tpl_sample_promo",
    title: "VIP promo offer",
    category: "promo_offer",
    channel: "WhatsApp",
    body: "Hello {{first_name}}, as one of our valued repeat buyers at {{shop_name}}, enjoy 10% off or free Lagos dispatch on your next order this week with code LOYAL10. Reply to claim!",
  },
];

export function createStarterFollowUpRules(nowIso = new Date().toISOString()): FollowUpRule[] {
  return [
    {
      id: "rule_thank_you_review",
      name: "Thank-you & review request",
      category: "thank_you_review",
      enabled: true,
      triggerLabel: "1 day after order is paid or delivered",
      delayValue: 1,
      delayUnit: "days",
      targetSegment: "recent_buyers",
      channel: "auto",
      templateBody: STARTER_FOLLOW_UP_TEMPLATES[0]!.body,
      attachPaystackLink: false,
      cooldownDays: 14,
      maxSendsPerCustomer: 2,
      isStarter: true,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
    {
      id: "rule_unpaid_nudge",
      name: "Unpaid-order nudge",
      category: "unpaid_nudge",
      enabled: true,
      triggerLabel: "24 hours while order awaits payment",
      delayValue: 24,
      delayUnit: "hours",
      targetSegment: "unpaid",
      channel: "WhatsApp",
      templateBody: STARTER_FOLLOW_UP_TEMPLATES[1]!.body,
      attachPaystackLink: true,
      cooldownDays: 2,
      maxSendsPerCustomer: 3,
      isStarter: true,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
    {
      id: "rule_reorder_reminder",
      name: "Reorder reminder",
      category: "reorder_reminder",
      enabled: true,
      triggerLabel: "21 days after last completed purchase",
      delayValue: 21,
      delayUnit: "days",
      targetSegment: "repeat",
      channel: "auto",
      templateBody: STARTER_FOLLOW_UP_TEMPLATES[2]!.body,
      attachPaystackLink: false,
      cooldownDays: 21,
      maxSendsPerCustomer: 2,
      isStarter: true,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
  ];
}

export function createStarterSampleDrafts(
  shopName = "your shop",
  nowIso = new Date().toISOString(),
): FollowUpDraftItem[] {
  const safeShop = shopName.trim() || "your shop";
  return [
    {
      id: "sample_draft_thank_you",
      ruleId: "rule_thank_you_review",
      ruleName: "Thank-you & review request",
      category: "thank_you_review",
      customerId: "",
      customerName: "Chioma Adeyemi",
      customerPhone: "0803 451 2210",
      channel: "WhatsApp",
      orderNumber: 1042,
      orderAmount: 31000,
      attachPaystackLink: false,
      paymentUrl: "",
      message: `Hi Chioma, thank you for your order #1042 with ${safeShop}! We hope you love your Ankara two-piece. Reply with a quick 1–5 rating or photo review whenever you can — it helps our shop grow.`,
      status: "draft",
      isSample: true,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
    {
      id: "sample_draft_unpaid",
      ruleId: "rule_unpaid_nudge",
      ruleName: "Unpaid-order nudge",
      category: "unpaid_nudge",
      customerId: "",
      customerName: "Tunde Bakare",
      customerPhone: "0809 712 8841",
      channel: "WhatsApp",
      orderNumber: 1045,
      orderAmount: 24500,
      attachPaystackLink: true,
      paymentUrl: "",
      message: `Hi Tunde, gentle reminder that order #1045 (2 × Shea Glow Body Butter — ₦24,500) is still reserved at ${safeShop}. Complete payment securely whenever you are ready so we can dispatch today.`,
      status: "draft",
      isSample: true,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
    {
      id: "sample_draft_reorder",
      ruleId: "rule_reorder_reminder",
      ruleName: "Reorder reminder",
      category: "reorder_reminder",
      customerId: "",
      customerName: "Ngozi Okafor",
      customerPhone: "0812 304 9912",
      channel: "WhatsApp",
      orderNumber: 1018,
      orderAmount: 18500,
      attachPaystackLink: false,
      paymentUrl: "",
      message: `Hi Ngozi, it has been 3 weeks since your last skincare bundle from ${safeShop}. Ready for a restock? Reply YES and we will set one aside before weekend dispatch closes.`,
      status: "draft",
      isSample: true,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
    {
      id: "sample_draft_new_sales",
      ruleId: "",
      ruleName: "New-sales & restock update",
      category: "new_sales_update",
      customerId: "",
      customerName: "Kemi Balogun",
      customerPhone: "0706 550 1184",
      channel: "Instagram",
      attachPaystackLink: false,
      paymentUrl: "",
      message: `Hey Kemi! Fresh emerald silk sets just landed at ${safeShop} and sizes 10–14 are back in stock. Want first pick before we post on our Instagram page tonight?`,
      status: "draft",
      isSample: true,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
    {
      id: "sample_draft_promo",
      ruleId: "",
      ruleName: "VIP promo offer",
      category: "promo_offer",
      customerId: "",
      customerName: "Aisha Bello",
      customerPhone: "0805 883 4109",
      channel: "WhatsApp",
      attachPaystackLink: false,
      paymentUrl: "",
      message: `Hello Aisha, thank you for being one of our top customers at ${safeShop}! Enjoy 10% off + free Lagos delivery on any order placed before Sunday with code VIP10. Reply here to order.`,
      status: "draft",
      isSample: true,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
  ];
}

export function renderFollowUpTemplate(
  template: string,
  vars: {
    customerName: string;
    shopName?: string | undefined;
    orderNumber?: number | undefined;
    items?: string | undefined;
    amount?: number | undefined;
  },
): string {
  const firstName = vars.customerName.trim().split(/\s+/)[0] || vars.customerName.trim() || "there";
  const amountStr =
    typeof vars.amount === "number" && vars.amount > 0 ? formatNaira(vars.amount) : "your order";
  const orderNumStr = vars.orderNumber ? String(vars.orderNumber) : "recent";
  const itemsStr = vars.items?.trim() || "your items";
  const shopStr = vars.shopName?.trim() || "our shop";

  return template
    .replace(/\{\{\s*first_name\s*\}\}/gi, firstName)
    .replace(/\{\{\s*customer_name\s*\}\}/gi, vars.customerName.trim() || "Customer")
    .replace(/\{\{\s*order_number\s*\}\}/gi, orderNumStr)
    .replace(/\{\{\s*items\s*\}\}/gi, itemsStr)
    .replace(/\{\{\s*amount\s*\}\}/gi, amountStr)
    .replace(/\{\{\s*shop_name\s*\}\}/gi, shopStr)
    .trim();
}

export function isWithinQuietHours(
  date: Date,
  startHHMM: string,
  endHHMM: string,
  timeZone = "Africa/Lagos",
): boolean {
  const parseMinutes = (hhmm: string): number => {
    const [hStr, mStr] = hhmm.split(":");
    const h = Number(hStr);
    const m = Number(mStr);
    if (!Number.isFinite(h) || !Number.isFinite(m)) return 0;
    return h * 60 + m;
  };
  let nowMinutes = date.getHours() * 60 + date.getMinutes();
  try {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone,
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).formatToParts(date);
    const h = Number(parts.find((p) => p.type === "hour")?.value ?? date.getHours());
    const m = Number(parts.find((p) => p.type === "minute")?.value ?? date.getMinutes());
    if (Number.isFinite(h) && Number.isFinite(m)) {
      nowMinutes = h * 60 + m;
    }
  } catch {
    // Fall back to local date hours/minutes
  }

  const start = parseMinutes(startHHMM || "21:00");
  const end = parseMinutes(endHHMM || "08:00");
  if (start === end) return false;
  if (start < end) {
    return nowMinutes >= start && nowMinutes < end;
  }
  return nowMinutes >= start || nowMinutes < end;
}

export function computeRuleAttributionMetrics(params: {
  rules: FollowUpRule[];
  drafts: FollowUpDraftItem[];
  orders: Array<{
    customer_name: string;
    total: number;
    status: string;
    created_at: string;
  }>;
  conversations: Array<{
    id: string;
    customer_name: string;
  }>;
  messages: Array<{
    conversation_id: string;
    sender: string;
    created_at: string;
  }>;
}): FollowUpRuleAttribution[] {
  const convoByLowerCustomer = new Map<string, string[]>();
  for (const c of params.conversations) {
    const key = c.customer_name.trim().toLowerCase();
    const list = convoByLowerCustomer.get(key) ?? [];
    list.push(c.id);
    convoByLowerCustomer.set(key, list);
  }

  const customerMsgsByConvo = new Map<string, number[]>();
  for (const m of params.messages) {
    if (m.sender !== "customer") continue;
    const ts = new Date(m.created_at).getTime();
    if (!Number.isFinite(ts)) continue;
    const list = customerMsgsByConvo.get(m.conversation_id) ?? [];
    list.push(ts);
    customerMsgsByConvo.set(m.conversation_id, list);
  }

  return params.rules.map((rule) => {
    const ruleDrafts = params.drafts.filter((d) => d.ruleId === rule.id);
    const sentDrafts = ruleDrafts.filter((d) => d.status === "sent");
    const deliveredApiCount = sentDrafts.filter(
      (d) =>
        d.providerUsed === "whatsapp_cloud" ||
        d.providerUsed === "instagram_api" ||
        d.providerUsed === "facebook_api",
    ).length;

    let repliesCount = 0;
    let repeatOrdersCount = 0;
    let recoveredRevenue = 0;

    // Track earliest sent timestamp per customer for this rule to avoid double counting
    const earliestSentByCustomer = new Map<string, number>();
    for (const d of sentDrafts) {
      const key = d.customerName.trim().toLowerCase();
      const sentTs = new Date(d.sentAt || d.updatedAt || d.createdAt).getTime();
      if (!Number.isFinite(sentTs)) continue;
      const cur = earliestSentByCustomer.get(key);
      if (cur === undefined || sentTs < cur) {
        earliestSentByCustomer.set(key, sentTs);
      }
    }

    for (const [custLower, sentTs] of earliestSentByCustomer.entries()) {
      const convoIds = convoByLowerCustomer.get(custLower) ?? [];
      const windowEnd = sentTs + 14 * 86_400_000;
      const hasReply = convoIds.some((cid) =>
        (customerMsgsByConvo.get(cid) ?? []).some((mts) => mts > sentTs && mts <= windowEnd),
      );
      if (hasReply) repliesCount++;

      const matchingOrders = params.orders.filter((o) => {
        if (o.customer_name.trim().toLowerCase() !== custLower) return false;
        const ots = new Date(o.created_at).getTime();
        return (
          Number.isFinite(ots) && ots > sentTs && ots <= windowEnd && isPaidRevenueStatus(o.status)
        );
      });

      if (matchingOrders.length > 0) {
        repeatOrdersCount += matchingOrders.length;
        recoveredRevenue += matchingOrders.reduce((s, o) => s + (o.total || 0), 0);
      }
    }

    const sentCount = sentDrafts.length;
    const replyRatePercent = sentCount > 0 ? Math.round((repliesCount / sentCount) * 100) : 0;

    return {
      ruleId: rule.id,
      sentCount,
      deliveredApiCount,
      draftCount: ruleDrafts.filter((d) => d.status === "draft").length,
      scheduledCount: ruleDrafts.filter((d) => d.status === "scheduled").length,
      repliesCount,
      replyRatePercent,
      repeatOrdersCount,
      recoveredRevenue,
    };
  });
}
