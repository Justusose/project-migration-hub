import crypto from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { fetchAllRowsPaged } from "./shared/query.server";
import type { Database } from "../integrations/supabase/types";
import {
  computeRuleAttributionMetrics,
  createStarterSampleDrafts,
  CustomerFeedbackSchema,
  CustomerPreferencesSchema,
  detectDuplicateCustomerGroups,
  FollowUpChannelChoiceSchema,
  FollowUpDraftItemSchema,
  FollowUpRuleCategorySchema,
  FollowUpRuleSchema,
  FollowUpSchedulePolicySchema,
  FollowUpTargetSegmentSchema,
  isWithinQuietHours,
  normalizeNameKey,
  normalizePhoneKey,
  renderFollowUpTemplate,
  STARTER_FOLLOW_UP_TEMPLATES,
  type CustomerExtraProfile,
  type FollowUpDraftItem,
  type FollowUpRule,
  type HydratedCustomer,
  type HydratedCustomerOrder,
} from "../lib/customers-followups";
import type { RedactedCustomerIdentityCandidate } from "../lib/customer-identity";
import {
  isPaidRevenueStatus,
  normalizeNigerianWhatsApp,
  type WhatsAppTemplateItem,
} from "../lib/storefront-types";
import {
  findConversationIdForCustomerIdentity,
  getConnectedChannelAssetId,
  getPendingItemsForUser,
  getStorefrontByUserId,
  getTenantChannels,
  getTenantCustomerIdentityById,
  getTenantCustomersWorkspace,
  getTenantFollowUpsWorkspace,
  getTenantOrdersWorkspace,
  getTenantSettingsWorkspace,
  resolveTenantExternalContact,
  updateTenantCustomersWorkspace,
  updateTenantFollowUpsWorkspace,
  updateTenantSettingsWorkspace,
} from "./storefront-store.server";
import {
  createInstagramAdapter,
  sendFacebookPageMessengerMessage,
} from "./instagram-adapters.server";
import {
  hasCompleteMerchantWhatsAppCredentialSet,
  resolveAuthorizedMerchantWhatsAppCredentials,
} from "./merchant-whatsapp.server";
import {
  checkWhatsAppConsentEligibility,
  enforceWhatsApp24hWindowForText,
  sendMerchantWhatsAppTemplate,
} from "./whatsapp-templates.server";
import { renderWhatsAppTemplatePreview } from "../lib/whatsapp-templates";

export interface CustomersFollowUpsDeps {
  verifySupabaseUser: (
    request: Request,
  ) => Promise<{ id: string; email?: string | undefined } | null>;
  getUserScopedSupabaseClient: (request: Request) => SupabaseClient<Database> | null;
  jsonResponse: (data: unknown, status?: number) => Response;
  sendWhatsAppCloudTextForUser: (
    userId: string,
    customerPhone: string,
    text: string,
  ) => Promise<{
    sent: boolean;
    cloudApiConfigured: boolean;
    error?: string | undefined;
    waDigits: string;
  }>;
  createPaystackLinkForFollowUp: (params: {
    userId: string;
    origin: string;
    customerName: string;
    customerPhone: string;
    orderNumber?: number | undefined;
    amount: number;
    itemsSummary?: string | undefined;
  }) => Promise<string | null>;
}

const CreateCustomerSchema = z.object({
  name: z.string().trim().min(1, "Enter the customer's name").max(120),
  phone: z.string().trim().max(30).default(""),
  email: z.string().trim().max(160).default(""),
  channel: z.string().trim().max(60).default("WhatsApp"),
  notes: z.string().trim().max(2000).default(""),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).default([]),
  preferences: CustomerPreferencesSchema.optional(),
});

const UpdateCustomerProfileSchema = z.object({
  customerId: z.string().min(1).max(100),
  name: z.string().trim().min(1).max(120).optional(),
  phone: z.string().trim().max(30).optional(),
  email: z.string().trim().max(160).optional(),
  channel: z.string().trim().max(60).optional(),
  notes: z.string().trim().max(2000).optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(25).optional(),
  preferences: CustomerPreferencesSchema.optional(),
  optedOut: z.boolean().optional(),
  optOutReason: z.string().trim().max(240).optional(),
});

const AddCustomerFeedbackSchema = z.object({
  customerId: z.string().min(1).max(100),
  rating: z.number().int().min(1).max(5),
  comment: z.string().trim().min(2, "Write a brief feedback note").max(800),
  orderNumber: z.number().int().min(1).optional(),
  source: z.enum(["follow_up", "storefront", "manual"]).default("manual"),
});

const ImportCustomersSchema = z.object({
  rows: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(120),
        phone: z.string().trim().max(30).default(""),
        email: z.string().trim().max(160).default(""),
        channel: z.string().trim().max(60).default("Imported list"),
        tags: z.array(z.string().trim().min(1).max(40)).max(15).default([]),
        notes: z.string().trim().max(500).default(""),
      }),
    )
    .min(1)
    .max(500),
  updateExisting: z.boolean().default(true),
});

const MergeCustomersSchema = z.object({
  primaryId: z.string().min(1).max(100),
  secondaryIds: z.array(z.string().min(1).max(100)).min(1).max(20),
});

const SaveFollowUpRuleSchema = z.object({
  id: z.string().max(80).optional(),
  name: z.string().trim().min(2, "Enter a rule name").max(120),
  category: FollowUpRuleCategorySchema,
  enabled: z.boolean().default(true),
  triggerLabel: z.string().trim().max(180).default(""),
  delayValue: z.number().int().min(1).max(365).default(1),
  delayUnit: z.enum(["hours", "days"]).default("days"),
  targetSegment: FollowUpTargetSegmentSchema.default("all"),
  channel: FollowUpChannelChoiceSchema.default("auto"),
  templateBody: z.string().trim().min(5, "Write a template message").max(1500),
  attachPaystackLink: z.boolean().default(false),
  cooldownDays: z.number().int().min(1).max(90).default(7),
  maxSendsPerCustomer: z.number().int().min(1).max(20).default(2),
});

const CreateFollowUpDraftSchema = z.object({
  loadSamples: z.boolean().optional(),
  customerId: z.string().max(100).optional(),
  customerIdentityId: z.string().trim().max(160).optional(),
  conversationId: z.string().trim().max(160).optional(),
  assetId: z.string().trim().max(120).optional(),
  externalCustomerId: z.string().trim().max(160).optional(),
  customerName: z.string().trim().min(1).max(160).optional(),
  customerPhone: z.string().max(40).optional(),
  channel: z.enum(["WhatsApp", "Instagram", "Facebook"]).default("WhatsApp"),
  category: FollowUpRuleCategorySchema.default("promo_offer"),
  ruleId: z.string().max(80).optional(),
  ruleName: z.string().max(120).optional(),
  orderNumber: z.number().int().min(1).optional(),
  orderAmount: z.number().int().min(0).optional(),
  attachPaystackLink: z.boolean().default(false),
  message: z.string().trim().min(1).max(1800).optional(),
  scheduledFor: z.string().optional(),
  templateId: z.string().trim().max(140).optional(),
  templateName: z.string().trim().max(512).optional(),
  templateLanguage: z.string().trim().max(24).optional(),
  templateVariables: z.record(z.string().max(1000)).optional(),
});

const UpdateFollowUpDraftSchema = z.object({
  customerName: z.string().trim().min(1).max(160).optional(),
  customerPhone: z.string().max(40).optional(),
  channel: z.enum(["WhatsApp", "Instagram", "Facebook"]).optional(),
  category: FollowUpRuleCategorySchema.optional(),
  message: z.string().trim().min(1).max(1800).optional(),
  scheduledFor: z.string().nullable().optional(),
  status: z.enum(["draft", "scheduled", "sent", "dismissed"]).optional(),
  attachPaystackLink: z.boolean().optional(),
  templateId: z.string().trim().max(140).nullable().optional(),
  templateName: z.string().trim().max(512).nullable().optional(),
  templateLanguage: z.string().trim().max(24).nullable().optional(),
  templateVariables: z.record(z.string().max(1000)).nullable().optional(),
});

const SendDraftSchema = z.object({
  confirmLinkSent: z.boolean().optional(),
  bypassCap: z.boolean().optional(),
  messageOverride: z.string().trim().min(1).max(1800).optional(),
  templateId: z.string().trim().max(140).optional(),
  templateName: z.string().trim().max(512).optional(),
  templateLanguage: z.string().trim().max(24).optional(),
  templateVariables: z.record(z.string().max(1000)).optional(),
  idempotencyKey: z.string().trim().max(200).optional(),
});

const BulkSendSchema = z.object({
  draftIds: z.array(z.string().min(1).max(100)).min(1).max(100),
});

function buildDefaultExtraProfile(customerId: string): CustomerExtraProfile {
  return {
    customerId,
    email: "",
    preferences: {
      preferredChannel: "WhatsApp",
      deliveryArea: "",
      deliveryAddress: "",
      favoriteItems: "",
      paymentPreference: "Paystack link",
      language: "English",
    },
    feedbacks: [],
    optedOut: false,
    optOutReason: "",
  };
}

function detectOptOutFromMessages(
  messages: Array<{ sender: string; body: string; created_at: string }>,
  keywordsCsv: string,
): { optedOut: boolean; reason: string; optedOutAt?: string } {
  const keywords = keywordsCsv
    .split(",")
    .map((k) => k.trim().toLowerCase())
    .filter((k) => k.length >= 2);
  if (keywords.length === 0 || messages.length === 0) {
    return { optedOut: false, reason: "" };
  }

  const sorted = [...messages]
    .filter((m) => m.sender === "customer")
    .sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime());

  let optedOut = false;
  let reason = "";
  let optedOutAt: string | undefined;

  for (const m of sorted) {
    const clean = m.body.trim().toLowerCase();
    if (clean === "start" || clean === "resume" || clean === "subscribe") {
      optedOut = false;
      reason = "";
      optedOutAt = undefined;
      continue;
    }
    const matched = keywords.find((kw) => {
      if (clean === kw) return true;
      const escaped = kw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      return new RegExp(`(?:^|\\s|[.,!])${escaped}(?:$|\\s|[.,!])`, "i").test(clean);
    });
    if (matched) {
      optedOut = true;
      reason = `Customer replied "${matched.toUpperCase()}"`;
      optedOutAt = m.created_at;
    }
  }

  return { optedOut, reason, ...(optedOutAt ? { optedOutAt } : {}) };
}

export async function hydrateCustomersForUser(params: {
  userId: string;
  db: SupabaseClient<Database>;
}): Promise<{
  customers: HydratedCustomer[];
  autoCreatedCount: number;
  shopName: string;
  businessType: string;
  currency: string;
  orders: Array<{
    id: string;
    order_number: number;
    customer_name: string;
    items: string;
    total: number;
    status: string;
    channel: string;
    created_at: string;
    updated_at: string;
  }>;
  conversations: Array<{
    id: string;
    customer_name: string;
    channel: string;
    mode: string;
    created_at: string;
    updated_at: string;
  }>;
  messages: Array<{
    conversation_id: string;
    sender: string;
    body: string;
    created_at: string;
  }>;
}> {
  const { userId, db } = params;

  const [
    customersRes,
    ordersRes,
    convosRes,
    messagesRes,
    profileRes,
    customersWs,
    settingsWs,
    ordersWs,
    pending,
    storefront,
  ] = await Promise.all([
    db.from("customers").select("*").eq("user_id", userId).order("created_at", { ascending: false }),
    db
      .from("orders")
      .select("id,order_number,customer_name,items,total,status,channel,created_at,updated_at")
      .eq("user_id", userId)
      .order("created_at", { ascending: false }),
    db
      .from("conversations")
      .select("id,customer_name,channel,mode,created_at,updated_at")
      .eq("user_id", userId)
      .order("updated_at", { ascending: false }),
    db
      .from("messages")
      .select("conversation_id,sender,body,created_at")
      .eq("user_id", userId)
      .order("created_at", { ascending: false })
      .limit(1500),
    db.from("profiles").select("business_name,business_type").eq("id", userId).maybeSingle(),
    getTenantCustomersWorkspace(userId),
    getTenantSettingsWorkspace(userId),
    getTenantOrdersWorkspace(userId),
    getPendingItemsForUser(userId),
    getStorefrontByUserId(userId),
  ]);

  if (customersRes.error) throw new Error(customersRes.error.message);
  if (ordersRes.error) throw new Error(ordersRes.error.message);

  let rawCustomers = customersRes.data ?? [];
  const orders = ordersRes.data ?? [];
  const conversations = convosRes.data ?? [];
  const messages = messagesRes.data ?? [];

  const existingByLowerName = new Map<string, (typeof rawCustomers)[number]>();
  for (const c of rawCustomers) {
    const key = c.name.trim().toLowerCase();
    if (key && !existingByLowerName.has(key)) {
      existingByLowerName.set(key, c);
    }
  }

  // Pending phone hints from storefront checkouts/inquiries
  const phoneHints = new Map<string, { phone: string; channel: string; note: string }>();
  for (const po of pending.orders) {
    const k = po.customerName.trim().toLowerCase();
    if (k && po.customerPhone) {
      phoneHints.set(k, {
        phone: po.customerPhone,
        channel: po.channel || "Website",
        note: po.deliveryAddress ? `Delivery: ${po.deliveryAddress}` : "",
      });
    }
  }
  for (const pi of pending.inquiries) {
    const k = pi.customerName.trim().toLowerCase();
    if (k && pi.customerPhone && !phoneHints.has(k)) {
      phoneHints.set(k, {
        phone: pi.customerPhone,
        channel: pi.channel || "Website",
        note: "",
      });
    }
  }
  for (const rec of Object.values(ordersWs.records)) {
    const k = rec.customerName.trim().toLowerCase();
    if (k && rec.customerPhone && !phoneHints.has(k)) {
      phoneHints.set(k, {
        phone: rec.customerPhone,
        channel: rec.channel || "WhatsApp",
        note: rec.deliveryAddress ? `Delivery: ${rec.deliveryAddress}` : "",
      });
    }
  }

  // Automatic profile creation for any order or conversation customer missing a profile
  const toAutoCreate = new Map<
    string,
    { name: string; phone: string; channel: string; notes: string; tags: string[] }
  >();

  for (const o of orders) {
    const k = o.customer_name.trim().toLowerCase();
    if (!k || existingByLowerName.has(k) || toAutoCreate.has(k)) continue;
    const hint = phoneHints.get(k);
    toAutoCreate.set(k, {
      name: o.customer_name.trim(),
      phone: hint?.phone ?? "",
      channel: o.channel || hint?.channel || "WhatsApp",
      notes: hint?.note ?? "",
      tags: /website/i.test(o.channel) ? ["Website shopper"] : [],
    });
  }

  for (const c of conversations) {
    const k = c.customer_name.trim().toLowerCase();
    if (!k || existingByLowerName.has(k) || toAutoCreate.has(k)) continue;
    const hint = phoneHints.get(k);
    toAutoCreate.set(k, {
      name: c.customer_name.trim(),
      phone: hint?.phone ?? "",
      channel: c.channel || hint?.channel || "WhatsApp",
      notes: hint?.note ?? "",
      tags: [],
    });
  }

  let autoCreatedCount = 0;
  const autoCreatedIds = new Set<string>();
  if (toAutoCreate.size > 0) {
    const payload = Array.from(toAutoCreate.values()).slice(0, 100);
    const { data: insertedRows, error: insertErr } = await db
      .from("customers")
      .insert(
        payload.map((p) => ({
          user_id: userId,
          name: p.name,
          phone: p.phone,
          channel: p.channel,
          notes: p.notes,
          tags: p.tags,
        })),
      )
      .select("*");
    if (!insertErr && insertedRows) {
      autoCreatedCount = insertedRows.length;
      for (const r of insertedRows) autoCreatedIds.add(r.id);
      rawCustomers = [...insertedRows, ...rawCustomers];
    }
  }

  // Backfill missing phone numbers on existing rows when discovered from storefront/orders workspace
  for (const c of rawCustomers) {
    if (!c.phone) {
      const hint = phoneHints.get(c.name.trim().toLowerCase());
      if (hint?.phone) {
        c.phone = hint.phone;
        await db.from("customers").update({ phone: hint.phone }).eq("id", c.id);
      }
    }
  }

  // Index conversations & messages per customer name
  const convosByLowerName = new Map<string, typeof conversations>();
  for (const c of conversations) {
    const k = c.customer_name.trim().toLowerCase();
    const list = convosByLowerName.get(k) ?? [];
    list.push(c);
    convosByLowerName.set(k, list);
  }

  const msgsByConvoId = new Map<string, typeof messages>();
  for (const m of messages) {
    const list = msgsByConvoId.get(m.conversation_id) ?? [];
    list.push(m);
    msgsByConvoId.set(m.conversation_id, list);
  }

  // Suppressed contacts index from Settings Privacy Governance
  const suppressedList = settingsWs.privacy.suppressedContacts ?? [];
  const suppressedByLower = new Map<string, (typeof suppressedList)[number]>();
  const suppressedByPhone = new Map<string, (typeof suppressedList)[number]>();
  for (const s of suppressedList) {
    const sk = s.contact.trim().toLowerCase();
    if (sk) suppressedByLower.set(sk, s);
    const pk = normalizePhoneKey(s.contact);
    if (pk.length >= 10) suppressedByPhone.set(pk, s);
  }

  const nowMs = Date.now();
  const hydrated: HydratedCustomer[] = rawCustomers.map((c) => {
    const lowerName = c.name.trim().toLowerCase();
    const phoneKey = normalizePhoneKey(c.phone);
    const extra = customersWs.profiles[c.id] ?? buildDefaultExtraProfile(c.id);

    const customerOrdersRaw = orders.filter(
      (o) => o.customer_name.trim().toLowerCase() === lowerName,
    );

    const hydratedOrders: HydratedCustomerOrder[] = customerOrdersRaw.map((o) => {
      const pipe = ordersWs.records[`ord:${o.id}`];
      const effectiveStage =
        pipe?.useManualOverride && pipe.manualStage
          ? pipe.manualStage
          : pipe?.autoStage || o.status;
      return {
        id: o.id,
        orderNumber: o.order_number,
        items: o.items,
        total: pipe?.total ?? o.total,
        status: o.status,
        effectiveStage,
        channel: o.channel,
        createdAt: o.created_at,
      };
    });

    const paidOrders = hydratedOrders.filter((o) => isPaidRevenueStatus(o.status));
    const totalSpent = paidOrders.reduce((sum, o) => sum + (o.total || 0), 0);
    const owesAmount = hydratedOrders
      .filter((o) => o.status === "awaiting")
      .reduce((sum, o) => sum + (o.total || 0), 0);

    const orderTimestamps = hydratedOrders
      .map((o) => new Date(o.createdAt).getTime())
      .filter((ts) => Number.isFinite(ts));
    const lastPurchaseMs = orderTimestamps.length > 0 ? Math.max(...orderTimestamps) : null;
    const lastPurchaseAt = lastPurchaseMs ? new Date(lastPurchaseMs).toISOString() : null;
    const daysSinceLastPurchase =
      lastPurchaseMs !== null
        ? Math.max(0, Math.floor((nowMs - lastPurchaseMs) / 86_400_000))
        : null;

    const custConvos = convosByLowerName.get(lowerName) ?? [];
    const custMsgs = custConvos.flatMap((cv) => msgsByConvoId.get(cv.id) ?? []);
    const msgTimestamps = custMsgs
      .map((m) => new Date(m.created_at).getTime())
      .filter((ts) => Number.isFinite(ts));
    const createdMs = new Date(c.created_at).getTime();
    const lastContactMs = Math.max(
      lastPurchaseMs ?? 0,
      msgTimestamps.length > 0 ? Math.max(...msgTimestamps) : 0,
      Number.isFinite(createdMs) ? createdMs : nowMs,
    );
    const lastContactAt = new Date(lastContactMs).toISOString();
    const daysSinceLastContact = Math.max(0, Math.floor((nowMs - lastContactMs) / 86_400_000));

    // Opt-out reconciliation across customer profile, Settings suppression list, and inbound keywords
    const matchedSuppressed =
      suppressedByLower.get(lowerName) ||
      (phoneKey.length >= 10 ? suppressedByPhone.get(phoneKey) : undefined);

    const keywordDetected = settingsWs.privacy.autoHonorOptOut
      ? detectOptOutFromMessages(custMsgs, settingsWs.privacy.optOutKeywords)
      : { optedOut: false, reason: "" };

    const optedOut = Boolean(extra.optedOut || matchedSuppressed || keywordDetected.optedOut);
    const optOutReason =
      extra.optOutReason ||
      matchedSuppressed?.reason ||
      keywordDetected.reason ||
      (optedOut ? "Opted out of follow-ups" : "");
    const optedOutAt =
      extra.optedOutAt || matchedSuppressed?.createdAt || keywordDetected.optedOutAt;
    const optOutSource =
      extra.optOutSource ||
      (keywordDetected.optedOut ? "customer_keyword" : optedOut ? "seller" : undefined);

    const feedbacks = [...(extra.feedbacks ?? [])].sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
    );
    const averageRating =
      feedbacks.length > 0
        ? Math.round((feedbacks.reduce((s, f) => s + f.rating, 0) / feedbacks.length) * 10) / 10
        : null;

    const tags = Array.isArray(c.tags) ? c.tags : [];
    const isVip =
      totalSpent >= 50000 ||
      paidOrders.length >= 3 ||
      tags.some((t) => t.trim().toLowerCase() === "vip");
    const isRepeat = hydratedOrders.length >= 2;
    const isLapsed =
      (daysSinceLastPurchase !== null && daysSinceLastPurchase >= 30) ||
      (hydratedOrders.length > 0 && daysSinceLastContact >= 45);
    const hasUnpaid = owesAmount > 0;
    const isNewLead = hydratedOrders.length === 0;

    return {
      id: c.id,
      name: c.name,
      phone: c.phone || "",
      email: extra.email || "",
      channel: c.channel || "WhatsApp",
      notes: c.notes || "",
      tags,
      preferences: extra.preferences ?? buildDefaultExtraProfile(c.id).preferences,
      feedbacks,
      averageRating,
      orders: hydratedOrders,
      orderCount: hydratedOrders.length,
      paidOrderCount: paidOrders.length,
      totalSpent,
      owesAmount,
      lastPurchaseAt,
      lastContactAt,
      daysSinceLastPurchase,
      daysSinceLastContact,
      optedOut,
      optOutReason,
      ...(optedOutAt ? { optedOutAt } : {}),
      ...(optOutSource ? { optOutSource } : {}),
      segments: {
        vip: isVip,
        repeat: isRepeat,
        lapsed: isLapsed,
        unpaid: hasUnpaid,
        newLead: isNewLead,
        optedOut,
      },
      autoCreated: autoCreatedIds.has(c.id),
      createdAt: c.created_at,
      updatedAt: c.updated_at,
    };
  });

  const shopName = profileRes.data?.business_name?.trim() || storefront?.businessName || "Oja Shop";
  const businessType =
    profileRes.data?.business_type?.trim() ||
    storefront?.businessType ||
    "Retail & Online Commerce";

  return {
    customers: hydrated,
    autoCreatedCount,
    shopName,
    businessType,
    currency: settingsWs.region.currency || "NGN",
    orders,
    conversations,
    messages,
  };
}

async function syncCustomerOptOutToSettings(params: {
  userId: string;
  customerName: string;
  customerPhone: string;
  optedOut: boolean;
  reason: string;
}): Promise<void> {
  const { userId, customerName, customerPhone, optedOut, reason } = params;
  const cleanName = customerName.trim();
  const phoneKey = normalizePhoneKey(customerPhone);

  await updateTenantSettingsWorkspace(userId, (cur) => {
    const existing = cur.privacy.suppressedContacts ?? [];
    const filtered = existing.filter((s) => {
      const sameName = s.contact.trim().toLowerCase() === cleanName.toLowerCase();
      const samePhone = phoneKey.length >= 10 && normalizePhoneKey(s.contact) === phoneKey;
      return !sameName && !samePhone;
    });

    const nextList = optedOut
      ? [
          {
            id: `sup_${crypto.randomUUID().slice(0, 8)}`,
            contact: customerPhone.trim() || cleanName,
            reason: reason.trim() || `${cleanName} opted out`,
            createdAt: new Date().toISOString(),
          },
          ...filtered,
        ].slice(0, 200)
      : filtered;

    return {
      ...cur,
      privacy: {
        ...cur.privacy,
        suppressedContacts: nextList,
      },
    };
  });
}

async function appendOutboundMessageToInbox(params: {
  userId: string;
  db: SupabaseClient<Database>;
  customerName: string;
  channel: string;
  body: string;
  conversationId?: string | undefined;
  customerIdentityId?: string | undefined;
}): Promise<void> {
  const cleanName = params.customerName.trim();
  if (!cleanName || !params.body.trim()) return;
  try {
    let convoId =
      params.conversationId ||
      (params.customerIdentityId
        ? await findConversationIdForCustomerIdentity(params.userId, params.customerIdentityId)
        : null) ||
      "";
    if (!convoId && !params.customerIdentityId) {
      const { data: matches } = await params.db
        .from("conversations")
        .select("id")
        .eq("user_id", params.userId)
        .ilike("customer_name", cleanName)
        .order("updated_at", { ascending: false })
        .limit(2);
      if ((matches ?? []).length === 1) {
        convoId = matches![0]!.id;
      }
    }
    if (convoId) {
      await params.db
        .from("conversations")
        .update({ mode: "oja", updated_at: new Date().toISOString() })
        .eq("id", convoId)
        .eq("user_id", params.userId);
    } else {
      const { data: created } = await params.db
        .from("conversations")
        .insert({
          user_id: params.userId,
          customer_name: cleanName,
          channel: params.channel,
          mode: "oja",
        })
        .select("id")
        .single();
      convoId = created?.id ?? "";
    }

    if (convoId) {
      await params.db.from("messages").insert({
        user_id: params.userId,
        conversation_id: convoId,
        sender: "you",
        body: params.body,
      });
    }
  } catch {
    // Non-fatal Inbox mirror
  }
}

async function dispatchDraftThroughProvider(params: {
  userId: string;
  origin: string;
  db: SupabaseClient<Database>;
  draft: FollowUpDraftItem;
  messageText: string;
  deps: CustomersFollowUpsDeps;
  confirmLinkSent?: boolean | undefined;
  idempotencyKey?: string | undefined;
}): Promise<{
  sent: boolean;
  httpStatus?: number | undefined;
  requiresLinkOpen?: boolean | undefined;
  providerUsed: FollowUpDraftItem["providerUsed"];
  whatsappUrl?: string | null | undefined;
  paymentUrl?: string | undefined;
  finalMessage: string;
  lastTemplateDispatchId?: string | undefined;
  lastDeliveryStatus?: "accepted" | "sent" | "delivered" | "read" | "failed" | undefined;
  wabaMessageId?: string | undefined;
  error?: string | undefined;
  code?: string | undefined;
  candidateCount?: number | undefined;
  candidates?: RedactedCustomerIdentityCandidate[] | undefined;
}> {
  const { userId, origin, db, draft, deps, confirmLinkSent, idempotencyKey } = params;
  let finalMessage = params.messageText.trim();
  let paymentUrl = draft.paymentUrl || "";

  if (draft.attachPaystackLink && !paymentUrl && draft.orderAmount && draft.orderAmount > 0) {
    const generated = await deps.createPaystackLinkForFollowUp({
      userId,
      origin,
      customerName: draft.customerName,
      customerPhone: draft.customerPhone,
      orderNumber: draft.orderNumber,
      amount: draft.orderAmount,
      itemsSummary: draft.ruleName,
    });
    if (generated) paymentUrl = generated;
  }

  if (paymentUrl && !finalMessage.includes(paymentUrl)) {
    finalMessage = `${finalMessage}\n\nPay securely here: ${paymentUrl}`;
  }

  if (draft.channel === "Instagram" || draft.channel === "Facebook") {
    const tenantCh = await getTenantChannels(userId);
    const provider = draft.channel === "Instagram" ? "instagram" : "facebook";
    const token =
      draft.channel === "Instagram"
        ? tenantCh?.instagram?.accessToken
        : tenantCh?.facebook?.accessToken;
    const resolution = await resolveTenantExternalContact({
      userId,
      channelOrProvider: provider,
      assetId: draft.assetId || getConnectedChannelAssetId(tenantCh, provider),
      customerIdentityId: draft.customerIdentityId,
      conversationId: draft.conversationId,
      explicitRecipientId: draft.externalCustomerId,
      customerName: draft.customerName,
    });

    if (resolution.status === "ambiguous") {
      return {
        sent: false,
        providerUsed: undefined,
        ...(paymentUrl ? { paymentUrl } : {}),
        finalMessage,
        code: resolution.code,
        candidateCount: resolution.candidateCount,
        candidates: resolution.candidates,
        error: resolution.reason,
      };
    }

    const recipientId = resolution.status === "resolved" ? resolution.recipientId : null;

    if (!token || !recipientId) {
      const reason = !token
        ? `Connect your ${draft.channel} token in Settings to deliver directly via Meta API.`
        : `No ${draft.channel} thread ID linked for ${draft.customerName} yet (deliveries unlock after their first DM).`;
      if (confirmLinkSent) {
        await appendOutboundMessageToInbox({
          userId,
          db,
          customerName: draft.customerName,
          channel: draft.channel,
          body: finalMessage,
          conversationId: draft.conversationId,
          customerIdentityId: draft.customerIdentityId,
        });
        return {
          sent: true,
          providerUsed: "manual",
          ...(paymentUrl ? { paymentUrl } : {}),
          finalMessage,
        };
      }
      return {
        sent: false,
        providerUsed: undefined,
        ...(paymentUrl ? { paymentUrl } : {}),
        finalMessage,
        error: reason,
      };
    }

    try {
      const outcome =
        draft.channel === "Instagram" && tenantCh?.instagram
          ? await createInstagramAdapter(tenantCh.instagram).sendDirectMessage({
              recipientId,
              text: finalMessage,
            })
          : await sendFacebookPageMessengerMessage({
              pageId: tenantCh?.facebook?.pageId ?? "",
              pageAccessToken: token,
              recipientId,
              text: finalMessage,
            });

      if (outcome.ok) {
        await appendOutboundMessageToInbox({
          userId,
          db,
          customerName: draft.customerName,
          channel: draft.channel,
          body: finalMessage,
          conversationId:
            draft.conversationId ??
            (resolution.status === "resolved" ? resolution.identity?.conversationId : undefined),
          customerIdentityId:
            draft.customerIdentityId ??
            (resolution.status === "resolved" ? resolution.identity?.id : undefined),
        });
        return {
          sent: true,
          providerUsed: draft.channel === "Instagram" ? "instagram_api" : "facebook_api",
          ...(paymentUrl ? { paymentUrl } : {}),
          finalMessage,
        };
      }
      return {
        sent: false,
        providerUsed: undefined,
        ...(paymentUrl ? { paymentUrl } : {}),
        finalMessage,
        error: outcome.error || `Meta ${draft.channel} API could not deliver this message.`,
      };
    } catch {
      return {
        sent: false,
        providerUsed: undefined,
        ...(paymentUrl ? { paymentUrl } : {}),
        finalMessage,
        error: `Could not reach Meta ${draft.channel} API.`,
      };
    }
  }

  // WhatsApp Template Dispatch (no plain-text fallback)
  if (draft.templateId || draft.templateName) {
    const tplRes = await sendMerchantWhatsAppTemplate(userId, {
      templateId: draft.templateId,
      templateName: draft.templateName,
      language: draft.templateLanguage,
      recipientPhone: draft.customerPhone || "",
      customerName: draft.customerName,
      customerId: draft.customerId || undefined,
      customerIdentityId: draft.customerIdentityId,
      conversationId: draft.conversationId,
      orderNumber: draft.orderNumber,
      followUpId: draft.id,
      variables: draft.templateVariables,
      contextSource: "followups",
      contextPurpose: draft.category === "unpaid_nudge" ? "payment_nudge" : "follow_up",
      idempotencyKey,
      db,
    });
    if (!tplRes.ok) {
      return {
        sent: false,
        httpStatus: tplRes.httpStatus,
        providerUsed: undefined,
        ...(paymentUrl ? { paymentUrl } : {}),
        finalMessage,
        code: tplRes.code,
        error: tplRes.error,
      };
    }
    return {
      sent: true,
      providerUsed: "whatsapp_cloud_template",
      whatsappUrl: null,
      ...(paymentUrl ? { paymentUrl } : {}),
      finalMessage: tplRes.rendered?.fullText || finalMessage,
      lastTemplateDispatchId: tplRes.dispatch?.id,
      lastDeliveryStatus: "accepted",
      wabaMessageId: tplRes.wabaMessageId,
    };
  }

  // Ordinary WhatsApp text: enforce 24h customer-service window and consent when Cloud API is active
  const credCheck = await resolveAuthorizedMerchantWhatsAppCredentials(userId, {
    requireMessagingCapability: true,
  });
  if (!credCheck.ok && credCheck.blocked) {
    return {
      sent: false,
      httpStatus: 403,
      providerUsed: undefined,
      ...(paymentUrl ? { paymentUrl } : {}),
      finalMessage,
      code: credCheck.code,
      error: credCheck.error,
    };
  }
  if (credCheck.ok) {
    const consentCheck = await checkWhatsAppConsentEligibility({
      userId,
      customerPhone: draft.customerPhone,
      customerName: draft.customerName,
      customerId: draft.customerId || undefined,
      category: "UTILITY",
    });
    if (!consentCheck.allowed && consentCheck.code === "WHATSAPP_CONSENT_WITHDRAWN") {
      return {
        sent: false,
        httpStatus: 403,
        providerUsed: undefined,
        ...(paymentUrl ? { paymentUrl } : {}),
        finalMessage,
        code: consentCheck.code,
        error: consentCheck.error,
      };
    }

    const windowCheck = await enforceWhatsApp24hWindowForText({
      userId,
      db,
      conversationId: draft.conversationId,
      customerPhone: draft.customerPhone,
      customerName: draft.customerName,
    });
    if (!windowCheck.ok) {
      return {
        sent: false,
        httpStatus: 409,
        providerUsed: undefined,
        ...(paymentUrl ? { paymentUrl } : {}),
        finalMessage,
        code: windowCheck.code,
        error: windowCheck.error,
      };
    }
  }

  // Default: WhatsApp provider (Cloud API first, wa.me link fallback when Cloud API not configured)
  const waSend = await deps.sendWhatsAppCloudTextForUser(
    userId,
    draft.customerPhone || "",
    finalMessage,
  );
  const whatsappUrl = waSend.waDigits
    ? `https://wa.me/${waSend.waDigits}?text=${encodeURIComponent(finalMessage)}`
    : null;

  if (waSend.sent) {
    await appendOutboundMessageToInbox({
      userId,
      db,
      customerName: draft.customerName,
      channel: "WhatsApp",
      body: finalMessage,
    });
    return {
      sent: true,
      providerUsed: "whatsapp_cloud",
      whatsappUrl,
      ...(paymentUrl ? { paymentUrl } : {}),
      finalMessage,
    };
  }

  if (confirmLinkSent) {
    await appendOutboundMessageToInbox({
      userId,
      db,
      customerName: draft.customerName,
      channel: "WhatsApp",
      body: finalMessage,
    });
    return {
      sent: true,
      providerUsed: whatsappUrl ? "whatsapp_link" : "manual",
      whatsappUrl,
      ...(paymentUrl ? { paymentUrl } : {}),
      finalMessage,
    };
  }

  return {
    sent: false,
    requiresLinkOpen: Boolean(whatsappUrl),
    providerUsed: undefined,
    whatsappUrl,
    ...(paymentUrl ? { paymentUrl } : {}),
    finalMessage,
    error:
      waSend.error ||
      (whatsappUrl
        ? "WhatsApp Cloud API is not configured — open WhatsApp link to send directly."
        : "Add a WhatsApp number for this customer to send."),
  };
}

export async function handleCustomersAndFollowUpsRoute(
  request: Request,
  deps: CustomersFollowUpsDeps,
): Promise<Response | null> {
  const url = new URL(request.url);
  const { pathname } = url;
  const method = request.method.toUpperCase();
  const { verifySupabaseUser, getUserScopedSupabaseClient, jsonResponse } = deps;

  // ───────────────────────────── CUSTOMERS ROUTES ─────────────────────────────
  if (pathname === "/api/customers/workspace" && method === "GET") {
    const user = await verifySupabaseUser(request);
    const db = getUserScopedSupabaseClient(request);
    if (!user || !db) return jsonResponse({ error: "Authentication required." }, 401);

    try {
      const hydrated = await hydrateCustomersForUser({ userId: user.id, db });
      const duplicateGroups = detectDuplicateCustomerGroups(hydrated.customers);
      return jsonResponse({
        customers: hydrated.customers,
        duplicateGroups,
        autoCreatedCount: hydrated.autoCreatedCount,
        shopName: hydrated.shopName,
        currency: hydrated.currency,
      });
    } catch (err) {
      return jsonResponse(
        { error: err instanceof Error ? err.message : "Could not load customers." },
        500,
      );
    }
  }

  if (pathname === "/api/customers/create" && method === "POST") {
    const user = await verifySupabaseUser(request);
    const db = getUserScopedSupabaseClient(request);
    if (!user || !db) return jsonResponse({ error: "Authentication required." }, 401);

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return jsonResponse({ error: "Invalid JSON payload." }, 400);
    }
    const parsed = CreateCustomerSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonResponse(
        { error: parsed.error.issues[0]?.message || "Invalid customer details." },
        400,
      );
    }
    const input = parsed.data;
    const { data: created, error } = await db
      .from("customers")
      .insert({
        user_id: user.id,
        name: input.name,
        phone: input.phone,
        channel: input.channel,
        notes: input.notes,
        tags: input.tags,
      })
      .select("*")
      .single();

    if (error || !created) {
      return jsonResponse({ error: error?.message || "Could not create customer." }, 500);
    }

    if (input.email || input.preferences) {
      await updateTenantCustomersWorkspace(user.id, (cur) => {
        const base = buildDefaultExtraProfile(created.id);
        return {
          ...cur,
          profiles: {
            ...cur.profiles,
            [created.id]: {
              ...base,
              email: input.email,
              preferences: input.preferences ?? base.preferences,
              updatedAt: new Date().toISOString(),
            },
          },
        };
      });
    }

    return jsonResponse({ customer: created }, 201);
  }

  if (pathname === "/api/customers/profile" && method === "PUT") {
    const user = await verifySupabaseUser(request);
    const db = getUserScopedSupabaseClient(request);
    if (!user || !db) return jsonResponse({ error: "Authentication required." }, 401);

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return jsonResponse({ error: "Invalid JSON payload." }, 400);
    }
    const parsed = UpdateCustomerProfileSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonResponse(
        { error: parsed.error.issues[0]?.message || "Invalid customer update." },
        400,
      );
    }

    const input = parsed.data;
    const { data: existing, error: fetchErr } = await db
      .from("customers")
      .select("*")
      .eq("id", input.customerId)
      .maybeSingle();

    if (fetchErr || !existing) {
      return jsonResponse({ error: "Customer not found." }, 404);
    }

    const patch: Database["public"]["Tables"]["customers"]["Update"] = {};
    if (input.name !== undefined) patch.name = input.name;
    if (input.phone !== undefined) patch.phone = input.phone;
    if (input.channel !== undefined) patch.channel = input.channel;
    if (input.notes !== undefined) patch.notes = input.notes;
    if (input.tags !== undefined) patch.tags = input.tags;

    if (Object.keys(patch).length > 0) {
      const { error: updErr } = await db.from("customers").update(patch).eq("id", input.customerId);
      if (updErr) {
        console.error("[customers/update] failed to update customer:", updErr.message);
        return jsonResponse({ error: "Could not update customer." }, 500);
      }
    }

    const now = new Date().toISOString();
    await updateTenantCustomersWorkspace(user.id, (cur) => {
      const prev = cur.profiles[input.customerId] ?? buildDefaultExtraProfile(input.customerId);
      const nextProfile: CustomerExtraProfile = {
        ...prev,
        ...(input.email !== undefined ? { email: input.email } : {}),
        ...(input.preferences !== undefined ? { preferences: input.preferences } : {}),
        ...(input.optedOut !== undefined
          ? {
              optedOut: input.optedOut,
              optOutReason:
                input.optOutReason ??
                (input.optedOut ? prev.optOutReason || "Marked opted out by seller" : ""),
              optedOutAt: input.optedOut ? prev.optedOutAt || now : undefined,
              optOutSource: input.optedOut ? "seller" : undefined,
            }
          : {}),
        updatedAt: now,
      };
      return {
        ...cur,
        profiles: {
          ...cur.profiles,
          [input.customerId]: nextProfile,
        },
      };
    });

    if (input.optedOut !== undefined) {
      await syncCustomerOptOutToSettings({
        userId: user.id,
        customerName: input.name ?? existing.name,
        customerPhone: input.phone ?? existing.phone,
        optedOut: input.optedOut,
        reason: input.optOutReason ?? "Updated from Customers page",
      });
    }

    return jsonResponse({ ok: true });
  }

  if (pathname === "/api/customers/feedback" && method === "POST") {
    const user = await verifySupabaseUser(request);
    const db = getUserScopedSupabaseClient(request);
    if (!user || !db) return jsonResponse({ error: "Authentication required." }, 401);

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return jsonResponse({ error: "Invalid JSON payload." }, 400);
    }
    const parsed = AddCustomerFeedbackSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonResponse(
        { error: parsed.error.issues[0]?.message || "Invalid feedback details." },
        400,
      );
    }
    const input = parsed.data;

    const { data: existing } = await db
      .from("customers")
      .select("id")
      .eq("id", input.customerId)
      .maybeSingle();
    if (!existing) {
      return jsonResponse({ error: "Customer not found." }, 404);
    }

    const feedback = CustomerFeedbackSchema.parse({
      id: `fb_${crypto.randomUUID().slice(0, 8)}`,
      customerId: input.customerId,
      rating: input.rating,
      comment: input.comment,
      ...(input.orderNumber !== undefined ? { orderNumber: input.orderNumber } : {}),
      source: input.source,
      createdAt: new Date().toISOString(),
    });

    await updateTenantCustomersWorkspace(user.id, (cur) => {
      const prev = cur.profiles[input.customerId] ?? buildDefaultExtraProfile(input.customerId);
      return {
        ...cur,
        profiles: {
          ...cur.profiles,
          [input.customerId]: {
            ...prev,
            feedbacks: [feedback, ...prev.feedbacks].slice(0, 50),
            updatedAt: new Date().toISOString(),
          },
        },
      };
    });

    return jsonResponse({ feedback }, 201);
  }

  if (pathname === "/api/customers/import" && method === "POST") {
    const user = await verifySupabaseUser(request);
    const db = getUserScopedSupabaseClient(request);
    if (!user || !db) return jsonResponse({ error: "Authentication required." }, 401);

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return jsonResponse({ error: "Invalid JSON payload." }, 400);
    }
    const parsed = ImportCustomersSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonResponse(
        { error: parsed.error.issues[0]?.message || "Invalid import payload." },
        400,
      );
    }

    const { data: existingRows, error: fetchErr } = await fetchAllRowsPaged(() =>
      db.from("customers").select("*").order("created_at", { ascending: false }),
    );
    if (fetchErr) {
      console.error("[customers/import] failed to load existing customers:", fetchErr.message);
      return jsonResponse({ error: "Could not load existing customers." }, 500);
    }

    const byName = new Map<string, NonNullable<typeof existingRows>[number]>();
    const byPhone = new Map<string, NonNullable<typeof existingRows>[number]>();
    for (const c of existingRows ?? []) {
      const nk = normalizeNameKey(c.name);
      if (nk) byName.set(nk, c);
      const pk = normalizePhoneKey(c.phone);
      if (pk.length >= 10) byPhone.set(pk, c);
    }

    let imported = 0;
    let updated = 0;
    let skipped = 0;
    const emailUpdates: Array<{ id: string; email: string }> = [];

    for (const row of parsed.data.rows) {
      const nk = normalizeNameKey(row.name);
      const pk = normalizePhoneKey(row.phone);
      const match = (pk.length >= 10 ? byPhone.get(pk) : undefined) || byName.get(nk);

      if (match) {
        if (parsed.data.updateExisting) {
          const mergedTags = Array.from(new Set([...(match.tags ?? []), ...row.tags]));
          const nextPhone = match.phone || row.phone;
          const nextNotes = match.notes || row.notes;
          if (
            nextPhone !== match.phone ||
            nextNotes !== match.notes ||
            mergedTags.length !== (match.tags ?? []).length
          ) {
            await db
              .from("customers")
              .update({ phone: nextPhone, notes: nextNotes, tags: mergedTags })
              .eq("id", match.id);
            updated++;
          } else {
            skipped++;
          }
          if (row.email) emailUpdates.push({ id: match.id, email: row.email });
        } else {
          skipped++;
        }
        continue;
      }

      const { data: created, error: insErr } = await db
        .from("customers")
        .insert({
          user_id: user.id,
          name: row.name,
          phone: row.phone,
          channel: row.channel || "Imported list",
          tags: row.tags,
          notes: row.notes,
        })
        .select("*")
        .single();

      if (!insErr && created) {
        imported++;
        if (nk) byName.set(nk, created);
        if (pk.length >= 10) byPhone.set(pk, created);
        if (row.email) emailUpdates.push({ id: created.id, email: row.email });
      } else {
        skipped++;
      }
    }

    if (emailUpdates.length > 0) {
      await updateTenantCustomersWorkspace(user.id, (cur) => {
        const nextProfiles = { ...cur.profiles };
        for (const item of emailUpdates) {
          const prev = nextProfiles[item.id] ?? buildDefaultExtraProfile(item.id);
          nextProfiles[item.id] = {
            ...prev,
            email: prev.email || item.email,
            updatedAt: new Date().toISOString(),
          };
        }
        return { ...cur, profiles: nextProfiles };
      });
    }

    return jsonResponse({ imported, updated, skipped });
  }

  if (pathname === "/api/customers/merge" && method === "POST") {
    const user = await verifySupabaseUser(request);
    const db = getUserScopedSupabaseClient(request);
    if (!user || !db) return jsonResponse({ error: "Authentication required." }, 401);

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return jsonResponse({ error: "Invalid JSON payload." }, 400);
    }
    const parsed = MergeCustomersSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonResponse({ error: "Select a primary profile and duplicates to merge." }, 400);
    }

    const secondaryIds = parsed.data.secondaryIds.filter((id) => id !== parsed.data.primaryId);
    if (secondaryIds.length === 0) {
      return jsonResponse({ error: "Choose at least one duplicate profile to merge." }, 400);
    }

    const allIds = [parsed.data.primaryId, ...secondaryIds];
    const { data: rows, error: fetchErr } = await db.from("customers").select("*").in("id", allIds);

    if (fetchErr || !rows) {
      if (fetchErr) console.error("[customers/merge] failed to load profiles:", fetchErr.message);
      return jsonResponse({ error: "Could not load profiles." }, 500);
    }

    const primary = rows.find((r) => r.id === parsed.data.primaryId);
    const secondaries = rows.filter((r) => secondaryIds.includes(r.id));
    if (!primary || secondaries.length === 0) {
      return jsonResponse({ error: "Selected duplicate profiles were not found." }, 404);
    }

    const mergedPhone =
      primary.phone.trim() || secondaries.find((s) => s.phone.trim())?.phone.trim() || "";
    const mergedTags = Array.from(
      new Set([...(primary.tags ?? []), ...secondaries.flatMap((s) => s.tags ?? [])]),
    );
    const noteParts = Array.from(
      new Set(
        [primary.notes, ...secondaries.map((s) => s.notes)].map((n) => n.trim()).filter(Boolean),
      ),
    );
    const mergedNotes = noteParts.join("\n");

    const { error: updErr } = await db
      .from("customers")
      .update({
        phone: mergedPhone,
        tags: mergedTags,
        notes: mergedNotes,
      })
      .eq("id", primary.id);

    if (updErr) {
      console.error("[customers/merge] failed to merge customer:", updErr.message);
      return jsonResponse({ error: "Could not merge customer profiles." }, 500);
    }

    // Reassign Supabase orders, conversations, and follow_ups from secondary names to primary name
    for (const sec of secondaries) {
      if (sec.name.trim().toLowerCase() !== primary.name.trim().toLowerCase()) {
        await Promise.all([
          db
            .from("orders")
            .update({ customer_name: primary.name })
            .ilike("customer_name", sec.name),
          db
            .from("conversations")
            .update({ customer_name: primary.name })
            .ilike("customer_name", sec.name),
          db
            .from("follow_ups")
            .update({ customer_name: primary.name })
            .ilike("customer_name", sec.name),
        ]);
      }
    }

    // Merge customerWorkspaces extras
    await updateTenantCustomersWorkspace(user.id, (cur) => {
      const nextProfiles = { ...cur.profiles };
      const pExtra = nextProfiles[primary.id] ?? buildDefaultExtraProfile(primary.id);
      let email = pExtra.email;
      const feedbacks = [...pExtra.feedbacks];
      let optedOut = pExtra.optedOut;
      let optOutReason = pExtra.optOutReason;
      let optedOutAt = pExtra.optedOutAt;
      const prefs = { ...pExtra.preferences };

      for (const sec of secondaries) {
        const sExtra = nextProfiles[sec.id];
        if (!sExtra) continue;
        if (!email && sExtra.email) email = sExtra.email;
        if (sExtra.feedbacks.length > 0) {
          const seenFb = new Set(feedbacks.map((f) => f.id));
          for (const fb of sExtra.feedbacks) {
            if (!seenFb.has(fb.id)) {
              feedbacks.push({ ...fb, customerId: primary.id });
            }
          }
        }
        if (sExtra.optedOut && !optedOut) {
          optedOut = true;
          optOutReason = sExtra.optOutReason;
          optedOutAt = sExtra.optedOutAt;
        }
        if (!prefs.deliveryArea && sExtra.preferences.deliveryArea) {
          prefs.deliveryArea = sExtra.preferences.deliveryArea;
        }
        if (!prefs.deliveryAddress && sExtra.preferences.deliveryAddress) {
          prefs.deliveryAddress = sExtra.preferences.deliveryAddress;
        }
        if (!prefs.favoriteItems && sExtra.preferences.favoriteItems) {
          prefs.favoriteItems = sExtra.preferences.favoriteItems;
        }
        delete nextProfiles[sec.id];
      }

      nextProfiles[primary.id] = {
        ...pExtra,
        email,
        feedbacks: feedbacks.slice(0, 50),
        preferences: prefs,
        optedOut,
        optOutReason,
        ...(optedOutAt ? { optedOutAt } : {}),
        updatedAt: new Date().toISOString(),
      };
      return { ...cur, profiles: nextProfiles };
    });

    // Update any drafts in followUpsWorkspaces referencing merged profiles
    const secondaryIdSet = new Set(secondaries.map((s) => s.id));
    const secondaryNameSet = new Set(secondaries.map((s) => s.name.trim().toLowerCase()));
    await updateTenantFollowUpsWorkspace(user.id, (cur) => ({
      ...cur,
      drafts: cur.drafts.map((d) =>
        secondaryIdSet.has(d.customerId) ||
        secondaryNameSet.has(d.customerName.trim().toLowerCase())
          ? {
              ...d,
              customerId: primary.id,
              customerName: primary.name,
              customerPhone: mergedPhone || d.customerPhone,
            }
          : d,
      ),
    }));

    await db.from("customers").delete().in("id", secondaryIds);

    return jsonResponse({ ok: true, mergedCount: secondaries.length, primaryId: primary.id });
  }

  // ───────────────────────────── FOLLOW-UPS ROUTES ─────────────────────────────
  if (pathname === "/api/follow-ups/workspace" && method === "GET") {
    const user = await verifySupabaseUser(request);
    const db = getUserScopedSupabaseClient(request);
    if (!user || !db) return jsonResponse({ error: "Authentication required." }, 401);

    try {
      const [hydrated, channels, settingsWs] = await Promise.all([
        hydrateCustomersForUser({ userId: user.id, db }),
        getTenantChannels(user.id),
        getTenantSettingsWorkspace(user.id),
      ]);
      const fuWs = await getTenantFollowUpsWorkspace(user.id, hydrated.shopName);

      const ruleStats = computeRuleAttributionMetrics({
        rules: fuWs.rules,
        drafts: fuWs.drafts,
        orders: hydrated.orders,
        conversations: hydrated.conversations,
        messages: hydrated.messages,
      });

      const custById = new Map(hydrated.customers.map((c) => [c.id, c]));
      const custByLowerName = new Map(
        hydrated.customers.map((c) => [c.name.trim().toLowerCase(), c]),
      );

      const enrichedDrafts = fuWs.drafts.map((d) => {
        const cust =
          (d.customerId ? custById.get(d.customerId) : undefined) ||
          custByLowerName.get(d.customerName.trim().toLowerCase());
        return {
          ...d,
          customerPhone: d.customerPhone || cust?.phone || "",
          optedOut: Boolean(cust?.optedOut),
          optOutReason: cust?.optOutReason || "",
        };
      });

      const waConfigured = hasCompleteMerchantWhatsAppCredentialSet(channels?.whatsapp);

      const whatsappTemplates: WhatsAppTemplateItem[] = settingsWs.templates ?? [];

      return jsonResponse({
        rules: fuWs.rules,
        drafts: enrichedDrafts,
        policy: fuWs.policy,
        ruleStats,
        starterTemplates: STARTER_FOLLOW_UP_TEMPLATES,
        whatsappTemplates,
        customers: hydrated.customers.map((c) => ({
          id: c.id,
          name: c.name,
          phone: c.phone,
          channel: c.channel,
          optedOut: c.optedOut,
          optOutReason: c.optOutReason,
          orderCount: c.orderCount,
          totalSpent: c.totalSpent,
          owesAmount: c.owesAmount,
          lastPurchaseAt: c.lastPurchaseAt,
          segments: c.segments,
          orders: c.orders.slice(0, 3),
        })),
        optOutCount: hydrated.customers.filter((c) => c.optedOut).length,
        shopName: hydrated.shopName,
        quietHoursActiveNow:
          fuWs.policy.respectQuietHours &&
          isWithinQuietHours(new Date(), fuWs.policy.quietHoursStart, fuWs.policy.quietHoursEnd),
        providerStatus: {
          whatsappCloudApi: waConfigured,
          whatsappDisplayPhone: channels?.whatsapp?.displayPhone || "",
          instagramConnected: Boolean(
            channels?.instagram?.connected && channels.instagram.accessToken,
          ),
          facebookConnected: Boolean(
            channels?.facebook?.connected && channels.facebook.accessToken,
          ),
        },
      });
    } catch (err) {
      return jsonResponse(
        { error: err instanceof Error ? err.message : "Could not load follow-ups." },
        500,
      );
    }
  }

  if (pathname === "/api/follow-ups/rules" && method === "POST") {
    const user = await verifySupabaseUser(request);
    if (!user) return jsonResponse({ error: "Authentication required." }, 401);

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return jsonResponse({ error: "Invalid JSON payload." }, 400);
    }
    const parsed = SaveFollowUpRuleSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonResponse(
        { error: parsed.error.issues[0]?.message || "Invalid rule details." },
        400,
      );
    }
    const input = parsed.data;
    const now = new Date().toISOString();
    let savedRule: FollowUpRule | undefined;

    await updateTenantFollowUpsWorkspace(user.id, (cur) => {
      const existing = input.id ? cur.rules.find((r) => r.id === input.id) : undefined;
      const ruleId = existing?.id || `rule_${crypto.randomUUID().slice(0, 8)}`;
      savedRule = FollowUpRuleSchema.parse({
        id: ruleId,
        name: input.name,
        category: input.category,
        enabled: input.enabled,
        triggerLabel: input.triggerLabel || `${input.delayValue} ${input.delayUnit} trigger`,
        delayValue: input.delayValue,
        delayUnit: input.delayUnit,
        targetSegment: input.targetSegment,
        channel: input.channel,
        templateBody: input.templateBody,
        attachPaystackLink: input.attachPaystackLink,
        cooldownDays: input.cooldownDays,
        maxSendsPerCustomer: input.maxSendsPerCustomer,
        isStarter: existing?.isStarter ?? false,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      });

      const rules = existing
        ? cur.rules.map((r) => (r.id === ruleId ? savedRule! : r))
        : [savedRule, ...cur.rules];

      return { ...cur, rules };
    });

    return jsonResponse({ rule: savedRule });
  }

  const ruleDeleteMatch = /^\/api\/follow-ups\/rules\/([^/]+)$/.exec(pathname);
  if (ruleDeleteMatch?.[1] && method === "DELETE") {
    const user = await verifySupabaseUser(request);
    if (!user) return jsonResponse({ error: "Authentication required." }, 401);
    const ruleId = decodeURIComponent(ruleDeleteMatch[1]);
    await updateTenantFollowUpsWorkspace(user.id, (cur) => ({
      ...cur,
      rules: cur.rules.filter((r) => r.id !== ruleId),
    }));
    return jsonResponse({ ok: true });
  }

  const ruleRunMatch = /^\/api\/follow-ups\/rules\/([^/]+)\/run$/.exec(pathname);
  if (ruleRunMatch?.[1] && method === "POST") {
    const user = await verifySupabaseUser(request);
    const db = getUserScopedSupabaseClient(request);
    if (!user || !db) return jsonResponse({ error: "Authentication required." }, 401);
    const ruleId = decodeURIComponent(ruleRunMatch[1]);

    const [hydrated, fuWs] = await Promise.all([
      hydrateCustomersForUser({ userId: user.id, db }),
      getTenantFollowUpsWorkspace(user.id),
    ]);

    const rule = fuWs.rules.find((r) => r.id === ruleId);
    if (!rule) {
      return jsonResponse({ error: "Follow-up rule not found." }, 404);
    }

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const globalCutoff = nowMs - fuWs.policy.globalCooldownDays * 86_400_000;
    const thirtyDayCutoff = nowMs - 30 * 86_400_000;
    const ruleCutoff = nowMs - rule.cooldownDays * 86_400_000;

    let createdCount = 0;
    let skippedOptOut = 0;
    let skippedFrequencyCap = 0;
    let skippedAlreadyQueued = 0;

    const newDrafts: FollowUpDraftItem[] = [];

    for (const c of hydrated.customers) {
      // Eligibility check by rule category + targetSegment
      let matches = false;
      let refOrder = c.orders[0];

      if (rule.category === "unpaid_nudge") {
        const unpaidOrd = c.orders.find((o) => o.status === "awaiting");
        if (unpaidOrd) {
          matches = true;
          refOrder = unpaidOrd;
        }
      } else if (rule.category === "thank_you_review") {
        const paidOrd = c.orders.find((o) => isPaidRevenueStatus(o.status));
        if (paidOrd) {
          matches = true;
          refOrder = paidOrd;
        }
      } else if (rule.category === "reorder_reminder") {
        if (c.orderCount >= 1) {
          matches = true;
        }
      } else {
        if (rule.targetSegment === "all") matches = true;
        else if (rule.targetSegment === "vip") matches = c.segments.vip;
        else if (rule.targetSegment === "repeat") matches = c.segments.repeat;
        else if (rule.targetSegment === "lapsed") matches = c.segments.lapsed;
        else if (rule.targetSegment === "unpaid") matches = c.segments.unpaid;
        else if (rule.targetSegment === "recent_buyers") matches = c.paidOrderCount >= 1;
      }

      if (!matches) continue;

      if (c.optedOut) {
        skippedOptOut++;
        continue;
      }

      const custLower = c.name.trim().toLowerCase();
      const alreadyPending = fuWs.drafts.some(
        (d) =>
          (d.status === "draft" || d.status === "scheduled") &&
          d.ruleId === rule.id &&
          d.customerName.trim().toLowerCase() === custLower,
      );
      if (alreadyPending) {
        skippedAlreadyQueued++;
        continue;
      }

      // Frequency cap checks
      const sentToCustomer = fuWs.drafts.filter(
        (d) => d.status === "sent" && d.customerName.trim().toLowerCase() === custLower && d.sentAt,
      );
      const sentInGlobalCooldown = sentToCustomer.some(
        (d) => new Date(d.sentAt!).getTime() >= globalCutoff,
      );
      const sentIn30Days = sentToCustomer.filter(
        (d) => new Date(d.sentAt!).getTime() >= thirtyDayCutoff,
      ).length;
      const sentForRule = sentToCustomer.filter((d) => d.ruleId === rule.id);
      const sentInRuleCooldown = sentForRule.some(
        (d) => new Date(d.sentAt!).getTime() >= ruleCutoff,
      );

      if (
        sentInGlobalCooldown ||
        sentIn30Days >= fuWs.policy.maxMessagesPer30Days ||
        sentInRuleCooldown ||
        sentForRule.length >= rule.maxSendsPerCustomer
      ) {
        skippedFrequencyCap++;
        continue;
      }

      const preferredCh =
        rule.channel === "auto"
          ? c.channel.toLowerCase().includes("instagram")
            ? "Instagram"
            : c.channel.toLowerCase().includes("facebook")
              ? "Facebook"
              : "WhatsApp"
          : rule.channel;

      const rendered = renderFollowUpTemplate(rule.templateBody, {
        customerName: c.name,
        shopName: hydrated.shopName,
        orderNumber: refOrder?.orderNumber,
        items: refOrder?.items || c.preferences.favoriteItems || "your items",
        amount: refOrder?.total ?? (c.owesAmount > 0 ? c.owesAmount : undefined),
      });

      newDrafts.push({
        id: `fu_${crypto.randomUUID().slice(0, 10)}`,
        ruleId: rule.id,
        ruleName: rule.name,
        category: rule.category,
        customerId: c.id,
        customerName: c.name,
        customerPhone: c.phone,
        channel: preferredCh,
        ...(refOrder?.orderNumber ? { orderNumber: refOrder.orderNumber } : {}),
        ...(refOrder?.total !== undefined ? { orderAmount: refOrder.total } : {}),
        attachPaystackLink: rule.attachPaystackLink,
        paymentUrl: "",
        message: rendered,
        status: "draft",
        isSample: false,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
      createdCount++;
    }

    if (newDrafts.length > 0) {
      await updateTenantFollowUpsWorkspace(
        user.id,
        (cur) => ({
          ...cur,
          drafts: [...newDrafts, ...cur.drafts].slice(0, 300),
        }),
        hydrated.shopName,
      );
    }

    return jsonResponse({
      createdCount,
      skippedOptOut,
      skippedFrequencyCap,
      skippedAlreadyQueued,
    });
  }

  if (pathname === "/api/follow-ups/policy" && method === "PUT") {
    const user = await verifySupabaseUser(request);
    if (!user) return jsonResponse({ error: "Authentication required." }, 401);

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return jsonResponse({ error: "Invalid JSON payload." }, 400);
    }
    const parsed = FollowUpSchedulePolicySchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonResponse(
        { error: parsed.error.issues[0]?.message || "Invalid scheduling policy." },
        400,
      );
    }
    const nextPolicy = parsed.data;

    await updateTenantFollowUpsWorkspace(user.id, (cur) => ({
      ...cur,
      policy: nextPolicy,
    }));

    await updateTenantSettingsWorkspace(user.id, (cur) => ({
      ...cur,
      privacy: {
        ...cur.privacy,
        quietHoursEnabled: nextPolicy.respectQuietHours,
        quietHoursStart: nextPolicy.quietHoursStart,
        quietHoursEnd: nextPolicy.quietHoursEnd,
      },
    }));

    return jsonResponse({ policy: nextPolicy });
  }

  if (pathname === "/api/follow-ups/drafts" && method === "POST") {
    const user = await verifySupabaseUser(request);
    const db = getUserScopedSupabaseClient(request);
    if (!user || !db) return jsonResponse({ error: "Authentication required." }, 401);

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return jsonResponse({ error: "Invalid JSON payload." }, 400);
    }
    const parsed = CreateFollowUpDraftSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonResponse(
        { error: parsed.error.issues[0]?.message || "Invalid follow-up draft." },
        400,
      );
    }
    const input = parsed.data;
    const hydrated = await hydrateCustomersForUser({ userId: user.id, db });
    const now = new Date().toISOString();

    if (input.loadSamples) {
      const starterSamples = createStarterSampleDrafts(hydrated.shopName, now);
      await updateTenantFollowUpsWorkspace(
        user.id,
        (cur) => {
          const existingIds = new Set(cur.drafts.map((d) => d.id));
          const missing = starterSamples.filter((s) => !existingIds.has(s.id));
          return {
            ...cur,
            drafts: [...missing, ...cur.drafts],
          };
        },
        hydrated.shopName,
      );
      return jsonResponse({ ok: true });
    }

    if (!input.customerName || (!input.message && !input.templateId && !input.templateName)) {
      return jsonResponse({ error: "Choose a customer and enter a message or template." }, 400);
    }

    const cust = hydrated.customers.find(
      (c) =>
        (input.customerId && c.id === input.customerId) ||
        c.name.trim().toLowerCase() === input.customerName!.trim().toLowerCase(),
    );

    if (cust?.optedOut) {
      return jsonResponse(
        {
          error: `${cust.name} has opted out (${cust.optOutReason || "do not message"}). Respecting opt-out status.`,
        },
        409,
      );
    }

    let resolvedMessage = (input.message ?? "").trim();
    if (!resolvedMessage && (input.templateId || input.templateName)) {
      const settingsWs = await getTenantSettingsWorkspace(user.id);
      const tpl = settingsWs.templates.find(
        (t) =>
          (input.templateId && t.id === input.templateId) ||
          (input.templateName &&
            t.name === input.templateName &&
            (!input.templateLanguage || t.language === input.templateLanguage)),
      );
      resolvedMessage = tpl
        ? renderWhatsAppTemplatePreview(tpl, input.templateVariables).fullText
        : `WhatsApp template: ${input.templateName || input.templateId}`;
    }

    let verifiedIdentity = null;
    if (input.customerIdentityId) {
      verifiedIdentity = await getTenantCustomerIdentityById(user.id, input.customerIdentityId);
      if (!verifiedIdentity) {
        return jsonResponse({ error: "Customer identity not found in your workspace." }, 404);
      }
    }

    const status = input.scheduledFor ? "scheduled" : "draft";
    const draft = FollowUpDraftItemSchema.parse({
      id: `fu_${crypto.randomUUID().slice(0, 10)}`,
      ruleId: input.ruleId ?? "",
      ruleName: input.ruleName ?? "Custom follow-up",
      category: input.category,
      customerId: cust?.id ?? input.customerId ?? "",
      ...(verifiedIdentity
        ? {
            customerIdentityId: verifiedIdentity.id,
            assetId: verifiedIdentity.assetId,
            externalCustomerId: verifiedIdentity.providerScopedId,
            ...(verifiedIdentity.conversationId
              ? { conversationId: verifiedIdentity.conversationId }
              : {}),
          }
        : {
            ...(input.assetId ? { assetId: input.assetId } : {}),
            ...(input.externalCustomerId ? { externalCustomerId: input.externalCustomerId } : {}),
          }),
      ...(input.conversationId ? { conversationId: input.conversationId } : {}),
      customerName: cust?.name ?? input.customerName,
      customerPhone: input.customerPhone || verifiedIdentity?.phone || cust?.phone || "",
      channel: input.channel,
      ...(input.orderNumber !== undefined ? { orderNumber: input.orderNumber } : {}),
      ...(input.orderAmount !== undefined ? { orderAmount: input.orderAmount } : {}),
      attachPaystackLink: input.attachPaystackLink,
      paymentUrl: "",
      message: resolvedMessage,
      ...(input.templateId ? { templateId: input.templateId } : {}),
      ...(input.templateName ? { templateName: input.templateName } : {}),
      ...(input.templateLanguage ? { templateLanguage: input.templateLanguage } : {}),
      ...(input.templateVariables ? { templateVariables: input.templateVariables } : {}),
      status,
      isSample: false,
      ...(input.scheduledFor ? { scheduledFor: new Date(input.scheduledFor).toISOString() } : {}),
      createdAt: now,
      updatedAt: now,
    });

    await updateTenantFollowUpsWorkspace(
      user.id,
      (cur) => ({
        ...cur,
        drafts: [draft, ...cur.drafts].slice(0, 300),
      }),
      hydrated.shopName,
    );

    return jsonResponse({ draft }, 201);
  }

  const draftItemMatch = /^\/api\/follow-ups\/drafts\/([^/]+)$/.exec(pathname);
  if (draftItemMatch?.[1]) {
    const draftId = decodeURIComponent(draftItemMatch[1]);
    if (method === "PUT") {
      const user = await verifySupabaseUser(request);
      if (!user) return jsonResponse({ error: "Authentication required." }, 401);

      let rawBody: unknown;
      try {
        rawBody = await request.json();
      } catch {
        return jsonResponse({ error: "Invalid JSON payload." }, 400);
      }
      const parsed = UpdateFollowUpDraftSchema.safeParse(rawBody);
      if (!parsed.success) {
        return jsonResponse(
          { error: parsed.error.issues[0]?.message || "Invalid draft update." },
          400,
        );
      }

      const input = parsed.data;
      let updatedDraft: FollowUpDraftItem | undefined;
      await updateTenantFollowUpsWorkspace(user.id, (cur) => ({
        ...cur,
        drafts: cur.drafts.map((d) => {
          if (d.id !== draftId) return d;
          const nextScheduled =
            input.scheduledFor === null
              ? undefined
              : input.scheduledFor !== undefined
                ? new Date(input.scheduledFor).toISOString()
                : d.scheduledFor;
          const nextStatus =
            input.status ??
            (input.scheduledFor === null
              ? "draft"
              : input.scheduledFor !== undefined
                ? "scheduled"
                : d.status);
          const {
            scheduledFor: _omitSched,
            templateId: prevTplId,
            templateName: prevTplName,
            templateLanguage: prevTplLang,
            templateVariables: prevTplVars,
            ...rest
          } = d;
          const nextTplId = input.templateId === null ? undefined : (input.templateId ?? prevTplId);
          const nextTplName =
            input.templateName === null ? undefined : (input.templateName ?? prevTplName);
          const nextTplLang =
            input.templateLanguage === null ? undefined : (input.templateLanguage ?? prevTplLang);
          const nextTplVars =
            input.templateVariables === null ? undefined : (input.templateVariables ?? prevTplVars);
          updatedDraft = {
            ...rest,
            ...(input.customerName !== undefined ? { customerName: input.customerName } : {}),
            ...(input.customerPhone !== undefined ? { customerPhone: input.customerPhone } : {}),
            ...(input.channel !== undefined ? { channel: input.channel } : {}),
            ...(input.category !== undefined ? { category: input.category } : {}),
            ...(input.message !== undefined ? { message: input.message } : {}),
            ...(input.attachPaystackLink !== undefined
              ? { attachPaystackLink: input.attachPaystackLink }
              : {}),
            ...(nextTplId ? { templateId: nextTplId } : {}),
            ...(nextTplName ? { templateName: nextTplName } : {}),
            ...(nextTplLang ? { templateLanguage: nextTplLang } : {}),
            ...(nextTplVars ? { templateVariables: nextTplVars } : {}),
            status: nextStatus,
            ...(nextScheduled ? { scheduledFor: nextScheduled } : {}),
            updatedAt: new Date().toISOString(),
          };
          return updatedDraft;
        }),
      }));

      if (!updatedDraft) {
        return jsonResponse({ error: "Follow-up item not found." }, 404);
      }
      return jsonResponse({ draft: updatedDraft });
    }

    if (method === "DELETE") {
      const user = await verifySupabaseUser(request);
      if (!user) return jsonResponse({ error: "Authentication required." }, 401);
      await updateTenantFollowUpsWorkspace(user.id, (cur) => ({
        ...cur,
        drafts: cur.drafts.filter((d) => d.id !== draftId),
      }));
      return jsonResponse({ ok: true });
    }
  }

  const draftSendMatch = /^\/api\/follow-ups\/drafts\/([^/]+)\/send$/.exec(pathname);
  if (draftSendMatch?.[1] && method === "POST") {
    const user = await verifySupabaseUser(request);
    const db = getUserScopedSupabaseClient(request);
    if (!user || !db) return jsonResponse({ error: "Authentication required." }, 401);
    const draftId = decodeURIComponent(draftSendMatch[1]);

    let rawBody: unknown = {};
    try {
      rawBody = await request.json();
    } catch {
      rawBody = {};
    }
    const parsed = SendDraftSchema.safeParse(rawBody);
    const input = parsed.success ? parsed.data : {};

    const [hydrated, fuWs] = await Promise.all([
      hydrateCustomersForUser({ userId: user.id, db }),
      getTenantFollowUpsWorkspace(user.id),
    ]);

    const draft = fuWs.drafts.find((d) => d.id === draftId);
    if (!draft) {
      return jsonResponse({ error: "Follow-up draft not found." }, 404);
    }

    const cust = hydrated.customers.find(
      (c) =>
        (draft.customerId && c.id === draft.customerId) ||
        c.name.trim().toLowerCase() === draft.customerName.trim().toLowerCase(),
    );

    // Strictly enforce Opt-out
    if (cust?.optedOut) {
      await updateTenantFollowUpsWorkspace(user.id, (cur) => ({
        ...cur,
        drafts: cur.drafts.map((d) =>
          d.id === draftId
            ? { ...d, status: "skipped_opt_out", updatedAt: new Date().toISOString() }
            : d,
        ),
      }));
      return jsonResponse(
        {
          error: `${draft.customerName} is opted out (${cust.optOutReason || "STOP"}). Delivery blocked to honor opt-out status.`,
        },
        409,
      );
    }

    // Check frequency cap unless explicitly overridden by owner
    if (!input.bypassCap) {
      const custLower = draft.customerName.trim().toLowerCase();
      const cutoff = Date.now() - fuWs.policy.globalCooldownDays * 86_400_000;
      const recentSent = fuWs.drafts.find(
        (d) =>
          d.id !== draftId &&
          d.status === "sent" &&
          d.customerName.trim().toLowerCase() === custLower &&
          d.sentAt &&
          new Date(d.sentAt).getTime() >= cutoff,
      );
      if (recentSent && fuWs.policy.globalCooldownDays > 0) {
        return jsonResponse(
          {
            capBlocked: true,
            error: `${draft.customerName} already received a follow-up within the ${fuWs.policy.globalCooldownDays}-day cap. Wait or confirm "Send anyway".`,
          },
          409,
        );
      }
    }

    let messageText = (input.messageOverride ?? draft.message).trim();
    if (
      fuWs.policy.appendOptOutFooter &&
      draft.category !== "unpaid_nudge" &&
      !/opt[\s-]?out|reply\s+stop/i.test(messageText)
    ) {
      messageText = `${messageText}\n\nReply STOP to opt out.`;
    }

    const enrichedDraft: FollowUpDraftItem = {
      ...draft,
      customerPhone: draft.customerPhone || cust?.phone || "",
      ...(input.templateId ? { templateId: input.templateId } : {}),
      ...(input.templateName ? { templateName: input.templateName } : {}),
      ...(input.templateLanguage ? { templateLanguage: input.templateLanguage } : {}),
      ...(input.templateVariables ? { templateVariables: input.templateVariables } : {}),
    };

    const result = await dispatchDraftThroughProvider({
      userId: user.id,
      origin: url.origin,
      db,
      draft: enrichedDraft,
      messageText,
      deps,
      confirmLinkSent: input.confirmLinkSent,
      idempotencyKey: input.idempotencyKey,
    });

    const now = new Date().toISOString();
    let savedDraft: FollowUpDraftItem = enrichedDraft;

    await updateTenantFollowUpsWorkspace(user.id, (cur) => ({
      ...cur,
      drafts: cur.drafts.map((d) => {
        if (d.id !== draftId) return d;
        const { providerError: _omitErr, ...rest } = d;
        savedDraft = {
          ...rest,
          customerPhone: enrichedDraft.customerPhone,
          ...(enrichedDraft.templateId ? { templateId: enrichedDraft.templateId } : {}),
          ...(enrichedDraft.templateName ? { templateName: enrichedDraft.templateName } : {}),
          ...(enrichedDraft.templateLanguage
            ? { templateLanguage: enrichedDraft.templateLanguage }
            : {}),
          ...(enrichedDraft.templateVariables
            ? { templateVariables: enrichedDraft.templateVariables }
            : {}),
          message: result.finalMessage,
          ...(result.paymentUrl ? { paymentUrl: result.paymentUrl } : {}),
          status: result.sent ? "sent" : d.status,
          ...(result.sent ? { sentAt: now, providerUsed: result.providerUsed } : {}),
          ...(result.lastTemplateDispatchId
            ? { lastTemplateDispatchId: result.lastTemplateDispatchId }
            : {}),
          ...(result.lastDeliveryStatus ? { lastDeliveryStatus: result.lastDeliveryStatus } : {}),
          ...(result.wabaMessageId ? { wabaMessageId: result.wabaMessageId } : {}),
          ...(!result.sent && result.error ? { providerError: result.error } : {}),
          updatedAt: now,
        };
        return savedDraft;
      }),
    }));

    if (result.sent) {
      try {
        await db.from("follow_ups").insert({
          user_id: user.id,
          customer_name: enrichedDraft.customerName,
          kind: enrichedDraft.ruleName,
          message: result.finalMessage,
          status: "sent",
          scheduled_for: now,
        });
      } catch {
        // Non-fatal Supabase follow_ups mirror
      }
    }

    if (result.code === "ambiguous_customer_identity") {
      return jsonResponse(
        {
          ok: false,
          sent: false,
          code: result.code,
          candidateCount: result.candidateCount,
          candidates: result.candidates,
          error: result.error,
          draft: savedDraft,
        },
        409,
      );
    }

    if (!result.sent && result.httpStatus && result.httpStatus >= 400) {
      return jsonResponse(
        {
          ok: false,
          sent: false,
          code: result.code,
          error: result.error,
          draft: savedDraft,
        },
        result.httpStatus,
      );
    }

    return jsonResponse({
      ok: true,
      sent: result.sent,
      requiresLinkOpen: Boolean(result.requiresLinkOpen),
      providerUsed: result.providerUsed,
      whatsappUrl: result.whatsappUrl ?? null,
      paymentUrl: result.paymentUrl ?? null,
      finalMessage: result.finalMessage,
      lastTemplateDispatchId: result.lastTemplateDispatchId,
      lastDeliveryStatus: result.lastDeliveryStatus,
      wabaMessageId: result.wabaMessageId,
      error: result.error,
      draft: savedDraft,
    });
  }

  if (pathname === "/api/follow-ups/drafts/bulk-send" && method === "POST") {
    const user = await verifySupabaseUser(request);
    const db = getUserScopedSupabaseClient(request);
    if (!user || !db) return jsonResponse({ error: "Authentication required." }, 401);

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return jsonResponse({ error: "Invalid JSON payload." }, 400);
    }
    const parsed = BulkSendSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonResponse({ error: "Select at least one draft to approve and send." }, 400);
    }

    const [hydrated, fuWs] = await Promise.all([
      hydrateCustomersForUser({ userId: user.id, db }),
      getTenantFollowUpsWorkspace(user.id),
    ]);

    const custByLowerName = new Map(
      hydrated.customers.map((c) => [c.name.trim().toLowerCase(), c]),
    );
    const selectedSet = new Set(parsed.data.draftIds);
    const cutoff = Date.now() - fuWs.policy.globalCooldownDays * 86_400_000;
    const sentThisBatch = new Set<string>();

    let sentApiCount = 0;
    let skippedOptOut = 0;
    let skippedCap = 0;
    let linkPendingCount = 0;
    const whatsappLinks: Array<{ id: string; customerName: string; whatsappUrl: string }> = [];
    const updates = new Map<string, FollowUpDraftItem>();
    const now = new Date().toISOString();

    for (const draft of fuWs.drafts) {
      if (!selectedSet.has(draft.id) || draft.status === "sent") continue;
      const custLower = draft.customerName.trim().toLowerCase();
      const cust = custByLowerName.get(custLower);

      if (cust?.optedOut) {
        skippedOptOut++;
        updates.set(draft.id, { ...draft, status: "skipped_opt_out", updatedAt: now });
        continue;
      }

      const recentlySent =
        sentThisBatch.has(custLower) ||
        (fuWs.policy.globalCooldownDays > 0 &&
          fuWs.drafts.some(
            (d) =>
              d.status === "sent" &&
              d.customerName.trim().toLowerCase() === custLower &&
              d.sentAt &&
              new Date(d.sentAt).getTime() >= cutoff,
          ));
      if (recentlySent) {
        skippedCap++;
        continue;
      }

      let messageText = draft.message;
      if (
        fuWs.policy.appendOptOutFooter &&
        draft.category !== "unpaid_nudge" &&
        !/opt[\s-]?out|reply\s+stop/i.test(messageText)
      ) {
        messageText = `${messageText}\n\nReply STOP to opt out.`;
      }

      const enriched: FollowUpDraftItem = {
        ...draft,
        customerPhone: draft.customerPhone || cust?.phone || "",
      };

      const res = await dispatchDraftThroughProvider({
        userId: user.id,
        origin: url.origin,
        db,
        draft: enriched,
        messageText,
        deps,
      });

      if (res.sent) {
        sentApiCount++;
        sentThisBatch.add(custLower);
        updates.set(draft.id, {
          ...enriched,
          message: res.finalMessage,
          ...(res.paymentUrl ? { paymentUrl: res.paymentUrl } : {}),
          status: "sent",
          sentAt: now,
          providerUsed: res.providerUsed,
          ...(res.lastTemplateDispatchId
            ? { lastTemplateDispatchId: res.lastTemplateDispatchId }
            : {}),
          ...(res.lastDeliveryStatus ? { lastDeliveryStatus: res.lastDeliveryStatus } : {}),
          ...(res.wabaMessageId ? { wabaMessageId: res.wabaMessageId } : {}),
          updatedAt: now,
        });
      } else {
        linkPendingCount++;
        if (res.whatsappUrl) {
          whatsappLinks.push({
            id: draft.id,
            customerName: draft.customerName,
            whatsappUrl: res.whatsappUrl,
          });
        }
        updates.set(draft.id, {
          ...enriched,
          message: res.finalMessage,
          ...(res.paymentUrl ? { paymentUrl: res.paymentUrl } : {}),
          ...(res.error ? { providerError: res.error } : {}),
          updatedAt: now,
        });
      }
    }

    if (updates.size > 0) {
      await updateTenantFollowUpsWorkspace(user.id, (cur) => ({
        ...cur,
        drafts: cur.drafts.map((d) => updates.get(d.id) ?? d),
      }));
    }

    return jsonResponse({
      sentApiCount,
      linkPendingCount,
      skippedOptOut,
      skippedCap,
      whatsappLinks,
    });
  }

  return null;
}
