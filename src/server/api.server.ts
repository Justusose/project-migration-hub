import crypto from "node:crypto";
import { GoogleGenAI, Type } from "@google/genai";
import { z } from "zod";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../integrations/supabase/types";
import {
  formatNaira,
  isSafeHttpOrLocalUrl,
  normalizeNigerianWhatsApp,
  SLUG_REGEX,
  slugifyShopName,
  StorefrontSnapshotSchema,
  StoreSectionSchema,
  type PendingStorefrontInquiry,
  type PendingStorefrontOrder,
  type PublicStorefrontPayload,
  type StoreSection,
  type TenantChannelsPublicStatus,
} from "../lib/storefront-types";
import {
  ackPendingItemsForUser,
  addPendingInquiry,
  addPendingOrder,
  findTenantByMetaChannelId,
  findTenantByWhatsAppMetadata,
  getNextOrderNumberForUser,
  getPendingItemsForUser,
  getPendingOrderByNumber,
  getPendingOrderByReference,
  getStorefrontBySlug,
  getStorefrontByUserId,
  getSupabaseAdminConfig,
  getTenantChannels,
  getTenantExternalContact,
  isPersistentStorageConfigured,
  markOrderPaidByReference,
  saveTenantExternalContact,
  updateStorefrontPhoneForUser,
  upsertStorefront,
  upsertTenantChannels,
  type TenantSocialChannels,
} from "./storefront-store.server";

const DEFAULT_SUPABASE_URL = "https://vjmftozvmglitnkeikiz.supabase.co";
const DEFAULT_SUPABASE_KEY = "sb_publishable_m0T17Vd-N3l67Yb3LUwGWQ_6xbkOZcl";

function getSupabasePublicConfig() {
  return {
    url: process.env["SUPABASE_URL"] || process.env["VITE_SUPABASE_URL"] || DEFAULT_SUPABASE_URL,
    key:
      process.env["SUPABASE_PUBLISHABLE_KEY"] ||
      process.env["VITE_SUPABASE_PUBLISHABLE_KEY"] ||
      DEFAULT_SUPABASE_KEY,
  };
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

async function verifySupabaseUser(
  request: Request,
): Promise<{ id: string; email?: string | undefined } | null> {
  const authHeader = request.headers.get("authorization") ?? "";
  if (!authHeader.toLowerCase().startsWith("bearer ")) return null;
  const token = authHeader.slice(7).trim();
  if (!token) return null;

  const { url, key } = getSupabasePublicConfig();
  try {
    const res = await fetch(`${url}/auth/v1/user`, {
      headers: {
        apikey: key,
        Authorization: `Bearer ${token}`,
      },
    });
    if (!res.ok) return null;
    const user = (await res.json()) as { id?: string; email?: string };
    if (!user.id) return null;
    return { id: user.id, email: user.email };
  } catch {
    return null;
  }
}

async function ensureCustomerInSupabaseAdmin(
  admin: SupabaseClient<Database>,
  params: {
    userId: string;
    name: string;
    phone?: string | undefined;
    channel: string;
    notes?: string | undefined;
    tag?: string | undefined;
  },
): Promise<void> {
  const cleanName = params.name.trim();
  if (!cleanName) return;
  try {
    const { data: existing } = await admin
      .from("customers")
      .select("id,phone")
      .eq("user_id", params.userId)
      .ilike("name", cleanName)
      .limit(1)
      .maybeSingle();

    if (existing) {
      if (params.phone && !existing.phone) {
        await admin.from("customers").update({ phone: params.phone }).eq("id", existing.id);
      }
      return;
    }

    await admin.from("customers").insert({
      user_id: params.userId,
      name: cleanName,
      phone: params.phone ?? "",
      channel: params.channel,
      notes: params.notes ?? "",
      tags: params.tag ? [params.tag] : [],
    });
  } catch {
    // Non-fatal; browser sync also ensures customer record
  }
}

async function tryMirrorOrderToSupabaseAdmin(order: PendingStorefrontOrder): Promise<boolean> {
  const cfg = getSupabaseAdminConfig();
  if (!cfg) return false;
  try {
    const admin = createClient<Database>(cfg.url, cfg.serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const { data: existingOrder } = await admin
      .from("orders")
      .select("id")
      .eq("user_id", order.userId)
      .eq("order_number", order.orderNumber)
      .limit(1)
      .maybeSingle();

    if (!existingOrder) {
      const { error } = await admin.from("orders").insert({
        user_id: order.userId,
        order_number: order.orderNumber,
        customer_name: order.customerName,
        items: order.itemsSummary,
        total: order.total,
        status: order.status,
        channel: order.channel,
      });
      if (error) return false;
    }

    await ensureCustomerInSupabaseAdmin(admin, {
      userId: order.userId,
      name: order.customerName,
      phone: order.customerPhone,
      channel: "Website",
      notes: order.deliveryAddress ? `Delivery: ${order.deliveryAddress}` : "",
      tag: "Website shopper",
    });

    return true;
  } catch {
    return false;
  }
}

async function tryMirrorInquiryToSupabaseAdmin(
  inquiry: PendingStorefrontInquiry,
): Promise<boolean> {
  const cfg = getSupabaseAdminConfig();
  if (!cfg) return false;
  try {
    const admin = createClient<Database>(cfg.url, cfg.serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const { data: existingConvo } = await admin
      .from("conversations")
      .select("id")
      .eq("user_id", inquiry.userId)
      .ilike("customer_name", inquiry.customerName.trim())
      .order("updated_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    let conversationId = existingConvo?.id ?? "";
    if (conversationId) {
      await admin
        .from("conversations")
        .update({ mode: "you", updated_at: new Date().toISOString() })
        .eq("id", conversationId);
    } else {
      const { data: created, error: convoErr } = await admin
        .from("conversations")
        .insert({
          user_id: inquiry.userId,
          customer_name: inquiry.customerName.trim(),
          channel: inquiry.channel,
          mode: "you",
        })
        .select("id")
        .single();
      if (convoErr || !created) return false;
      conversationId = created.id;
    }

    const { error: msgErr } = await admin.from("messages").insert({
      user_id: inquiry.userId,
      conversation_id: conversationId,
      sender: "customer",
      body: inquiry.body,
    });
    if (msgErr) return false;

    if (inquiry.customerPhone) {
      await ensureCustomerInSupabaseAdmin(admin, {
        userId: inquiry.userId,
        name: inquiry.customerName,
        phone: inquiry.customerPhone,
        channel: inquiry.channel,
      });
    }

    return true;
  } catch {
    return false;
  }
}

async function lookupProfileByUserIdFromSupabasePostgres(userId: string): Promise<{
  userId: string;
  slug: string;
  businessName: string;
  phone: string;
  published: boolean;
} | null> {
  const cfg = getSupabaseAdminConfig();
  if (!cfg) return null;
  try {
    const admin = createClient<Database>(cfg.url, cfg.serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: profile } = await admin
      .from("profiles")
      .select("id,business_name,phone,site_domain,site_published")
      .eq("id", userId)
      .maybeSingle();
    if (!profile) return null;
    return {
      userId: profile.id,
      slug: slugifyShopName(
        profile.site_domain || profile.business_name || `shop-${userId.slice(0, 6)}`,
      ),
      businessName: profile.business_name || "Oja Shop",
      phone: profile.phone || "",
      published: Boolean(profile.site_published),
    };
  } catch {
    return null;
  }
}

async function lookupTenantBySlugFromSupabasePostgres(cleanSlug: string): Promise<{
  userId: string;
  slug: string;
  businessName: string;
  whatsappPhone: string;
} | null> {
  const cfg = getSupabaseAdminConfig();
  if (!cfg) return null;
  try {
    const admin = createClient<Database>(cfg.url, cfg.serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: profiles } = await admin
      .from("profiles")
      .select("id,business_name,phone,site_domain");
    const matched = (profiles ?? []).find((p) => {
      const bizSlug = slugifyShopName(p.business_name || "");
      const domSlug = slugifyShopName(p.site_domain || "");
      return (
        bizSlug === cleanSlug ||
        (p.site_domain &&
          (p.site_domain.toLowerCase().trim() === cleanSlug || domSlug === cleanSlug))
      );
    });
    if (!matched) return null;
    return {
      userId: matched.id,
      slug: cleanSlug,
      businessName: matched.business_name || "Oja Shop",
      whatsappPhone: matched.phone || "",
    };
  } catch {
    return null;
  }
}

async function lookupTenantByPhoneFromSupabasePostgres(phoneDigits: string): Promise<{
  userId: string;
  slug: string;
  businessName: string;
  whatsappPhone: string;
} | null> {
  const digits = phoneDigits.replace(/\D/g, "");
  if (digits.length < 10) return null;
  const tail = digits.slice(-10);
  const cfg = getSupabaseAdminConfig();
  if (!cfg) return null;
  try {
    const admin = createClient<Database>(cfg.url, cfg.serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: profiles } = await admin
      .from("profiles")
      .select("id,business_name,phone,site_domain");
    const matched = (profiles ?? []).find((p) => {
      const d = (p.phone || "").replace(/\D/g, "");
      return d.length >= 10 && d.slice(-10) === tail;
    });
    if (!matched) return null;
    return {
      userId: matched.id,
      slug: slugifyShopName(matched.site_domain || matched.business_name || "shop"),
      businessName: matched.business_name || "Oja Shop",
      whatsappPhone: matched.phone || "",
    };
  } catch {
    return null;
  }
}

function safeTimingEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

const GenerateSectionBodySchema = z.object({
  prompt: z.string().trim().min(3, "Describe the section you want to add").max(600),
  shopName: z.string().trim().max(160).default("Oja Shop"),
  businessType: z.string().trim().max(80).default("General retail"),
});

const AckPendingBodySchema = z.object({
  orderIds: z.array(z.string().min(1)).max(100).default([]),
  inquiryIds: z.array(z.string().min(1)).max(100).default([]),
});

const CheckoutBodySchema = z.object({
  customerName: z.string().trim().min(2, "Enter your full name").max(120),
  customerPhone: z.string().trim().min(7, "Enter a valid phone or WhatsApp number").max(25),
  customerEmail: z
    .string()
    .trim()
    .email("Enter a valid email address")
    .optional()
    .or(z.literal("")),
  deliveryAddress: z.string().trim().min(4, "Enter a delivery address or pickup note").max(300),
  note: z.string().trim().max(400).optional(),
  paymentMethod: z.enum(["paystack", "whatsapp"]),
  items: z
    .array(
      z.object({
        productId: z.string().min(1),
        quantity: z.number().int().min(1).max(99),
      }),
    )
    .min(1, "Add at least one item to your bag"),
});

const InquirySubmitSchema = z.object({
  sectionId: z.string().min(1).max(80),
  customerName: z.string().trim().min(2, "Enter your name").max(120),
  contact: z.string().trim().max(80).optional(),
  answers: z.record(z.string().max(500)).default({}),
});

const SendWhatsAppBodySchema = z.object({
  customerName: z.string().trim().min(1, "Customer name is required").max(120),
  customerPhone: z.string().trim().max(30).optional(),
  message: z.string().trim().min(1, "Message is required").max(1600),
  orderNumber: z.number().int().positive().optional(),
  itemsSummary: z.string().trim().max(500).optional(),
  amount: z.number().int().min(0).optional(),
  attachPaystackLink: z.boolean().default(false),
});

const ConnectWhatsAppSchema = z.object({
  displayPhone: z.string().trim().min(7, "Enter your business WhatsApp number").max(30),
  phoneNumberId: z.string().trim().max(80).default(""),
  accessToken: z.string().trim().max(500).optional(),
  verifyToken: z.string().trim().max(120).optional(),
  appSecret: z.string().trim().max(120).optional(),
});

const ConnectInstagramSchema = z.object({
  accountId: z.string().trim().min(2, "Enter your Instagram Professional Account ID").max(80),
  handle: z.string().trim().max(80).default(""),
  accessToken: z.string().trim().max(500).optional(),
  verifyToken: z.string().trim().max(120).optional(),
  appSecret: z.string().trim().max(120).optional(),
});

const ConnectFacebookSchema = z.object({
  pageId: z.string().trim().min(2, "Enter your Facebook Page ID").max(80),
  pageName: z.string().trim().max(120).default(""),
  accessToken: z.string().trim().max(500).optional(),
  verifyToken: z.string().trim().max(120).optional(),
  appSecret: z.string().trim().max(120).optional(),
});

const ChannelReplySchema = z.object({
  channel: z.enum(["Instagram", "Facebook"]),
  customerName: z.string().trim().min(1).max(120),
  message: z.string().trim().min(1).max(1600),
});

async function handleGenerateSection(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON payload." }, 400);
  }

  const parsedInput = GenerateSectionBodySchema.safeParse(rawBody);
  if (!parsedInput.success) {
    return jsonResponse(
      { error: parsedInput.error.issues[0]?.message || "Invalid section request." },
      400,
    );
  }

  const apiKey = process.env["GEMINI_API_KEY"];
  if (!apiKey) {
    return jsonResponse(
      {
        error:
          "GEMINI_API_KEY is not configured. Add GEMINI_API_KEY in Settings > Secrets to generate storefront sections with AI.",
      },
      503,
    );
  }

  const { prompt, shopName, businessType } = parsedInput.data;

  try {
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { "User-Agent": "aistudio-build" } },
    });

    const response = await ai.models.generateContent({
      model: "gemini-4-hydrogen",
      contents: `Shop name: ${shopName}
Business focus: ${businessType}
Merchant request: ${prompt}

Choose the single best storefront section type for this request and populate ONLY the matching typed field plus title.`,
      config: {
        systemInstruction:
          "You design clean, trustworthy storefront sections for Nigerian SME retail shops. Use plain Nigerian English, Naira (₦) formatting for any prices or delivery fees, and practical copy without hype or placeholder lorem ipsum. Pick exactly one section type from: promo_banner, info_table, faq_accordion, highlight_grid, inquiry_form, announcement_strip. For ctaTarget or linkTarget use '#catalog' or '#contact'.",
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            type: {
              type: Type.STRING,
              enum: [
                "promo_banner",
                "info_table",
                "faq_accordion",
                "highlight_grid",
                "inquiry_form",
                "announcement_strip",
              ],
            },
            title: { type: Type.STRING },
            promo_banner: {
              type: Type.OBJECT,
              properties: {
                eyebrow: { type: Type.STRING },
                headline: { type: Type.STRING },
                body: { type: Type.STRING },
                ctaLabel: { type: Type.STRING },
                ctaTarget: { type: Type.STRING },
              },
              required: ["headline", "body", "ctaLabel", "ctaTarget"],
            },
            info_table: {
              type: Type.OBJECT,
              properties: {
                subtitle: { type: Type.STRING },
                col1Label: { type: Type.STRING },
                col2Label: { type: Type.STRING },
                rows: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      label: { type: Type.STRING },
                      detail: { type: Type.STRING },
                      note: { type: Type.STRING },
                    },
                    required: ["label", "detail"],
                  },
                },
              },
              required: ["col1Label", "col2Label", "rows"],
            },
            faq_accordion: {
              type: Type.OBJECT,
              properties: {
                subtitle: { type: Type.STRING },
                items: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      question: { type: Type.STRING },
                      answer: { type: Type.STRING },
                    },
                    required: ["question", "answer"],
                  },
                },
              },
              required: ["items"],
            },
            highlight_grid: {
              type: Type.OBJECT,
              properties: {
                subtitle: { type: Type.STRING },
                items: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      heading: { type: Type.STRING },
                      description: { type: Type.STRING },
                    },
                    required: ["heading", "description"],
                  },
                },
              },
              required: ["items"],
            },
            inquiry_form: {
              type: Type.OBJECT,
              properties: {
                subtitle: { type: Type.STRING },
                fields: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      label: { type: Type.STRING },
                      placeholder: { type: Type.STRING },
                      required: { type: Type.BOOLEAN },
                    },
                    required: ["label", "placeholder", "required"],
                  },
                },
                submitLabel: { type: Type.STRING },
                successMessage: { type: Type.STRING },
              },
              required: ["fields", "submitLabel", "successMessage"],
            },
            announcement_strip: {
              type: Type.OBJECT,
              properties: {
                message: { type: Type.STRING },
                linkLabel: { type: Type.STRING },
                linkTarget: { type: Type.STRING },
              },
              required: ["message"],
            },
          },
          required: ["type", "title"],
        },
      },
    });

    const text = response.text;
    if (!text) {
      return jsonResponse({ error: "AI returned an empty response. Please try again." }, 502);
    }

    const generated = JSON.parse(text) as Record<string, unknown>;
    const secType = generated["type"] as StoreSection["type"];
    const rawTitle = generated["title"];
    const candidate = {
      id: `sec_${crypto.randomUUID().slice(0, 8)}`,
      type: secType,
      title: typeof rawTitle === "string" && rawTitle.trim() ? rawTitle.trim() : "Custom section",
      visible: true,
      order: 0,
      promptOrigin: prompt,
      data: generated[secType],
    };

    const validated = StoreSectionSchema.safeParse(candidate);
    if (!validated.success) {
      return jsonResponse(
        {
          error: "Generated section did not match expected format. Try rephrasing your prompt.",
        },
        502,
      );
    }

    return jsonResponse({ section: validated.data });
  } catch (err) {
    console.error("[ai/generate-section]", err);
    return jsonResponse(
      {
        error:
          err instanceof Error
            ? `Could not generate section: ${err.message}`
            : "Could not generate section right now.",
      },
      502,
    );
  }
}

async function handleGetMine(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  const [storefront, pending] = await Promise.all([
    getStorefrontByUserId(user.id),
    getPendingItemsForUser(user.id),
  ]);

  return jsonResponse({
    storefront,
    pendingOrders: pending.orders,
    pendingInquiries: pending.inquiries,
    envStatus: {
      geminiConfigured: Boolean(process.env["GEMINI_API_KEY"]),
      paystackConfigured: Boolean(process.env["PAYSTACK_SECRET_KEY"]),
      whatsappConfigured: Boolean(process.env["WHATSAPP_VERIFY_TOKEN"]?.trim()),
      whatsappCloudApiConfigured: Boolean(
        process.env["WHATSAPP_ACCESS_TOKEN"]?.trim() &&
        process.env["WHATSAPP_PHONE_NUMBER_ID"]?.trim(),
      ),
      storagePersistent: isPersistentStorageConfigured(),
    },
  });
}

async function handleSyncStorefront(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  if (!isPersistentStorageConfigured()) {
    return jsonResponse(
      {
        error:
          "SUPABASE_SERVICE_ROLE_KEY is missing in Vercel Environment Variables. Add it and redeploy so your published storefront persists.",
      },
      503,
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON payload." }, 400);
  }

  const parsed = StorefrontSnapshotSchema.safeParse(body);
  if (!parsed.success) {
    return jsonResponse(
      { error: parsed.error.issues[0]?.message || "Invalid storefront data." },
      400,
    );
  }

  if (parsed.data.userId !== user.id) {
    return jsonResponse({ error: "You can only update your own storefront." }, 403);
  }

  // Sanitize any unsafe product or link URLs before persisting
  const sanitizedSnapshot = {
    ...parsed.data,
    slug: parsed.data.slug.toLowerCase().trim(),
    products: parsed.data.products.map((p) => ({
      ...p,
      imageUrl: p.imageUrl && isSafeHttpOrLocalUrl(p.imageUrl) ? p.imageUrl.trim() : undefined,
    })),
  };

  try {
    const result = await upsertStorefront(sanitizedSnapshot);
    if (!result.ok) {
      return jsonResponse({ error: result.conflict }, 409);
    }

    return jsonResponse({ storefront: result.snapshot });
  } catch (err) {
    console.error("[storefront/sync]", err);
    return jsonResponse(
      {
        error:
          err instanceof Error
            ? err.message
            : "Could not persist storefront data. Check server logs.",
      },
      500,
    );
  }
}

async function handleAckPending(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON payload." }, 400);
  }

  const parsed = AckPendingBodySchema.safeParse(body);
  if (!parsed.success) {
    return jsonResponse({ error: "Invalid acknowledgment payload." }, 400);
  }

  await ackPendingItemsForUser(user.id, parsed.data.orderIds, parsed.data.inquiryIds);
  return jsonResponse({ ok: true });
}

async function lookupStorefrontFromSupabasePostgres(cleanSlug: string) {
  const cfg = getSupabaseAdminConfig();
  if (!cfg) return null;

  try {
    const admin = createClient(cfg.url, cfg.serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: profiles } = await admin
      .from("profiles")
      .select(
        "id,business_name,business_type,phone,site_headline,site_about,site_domain,site_published",
      )
      .eq("site_published", true);

    const matched = (profiles ?? []).find((p) => {
      const bizSlug = slugifyShopName(p.business_name || "");
      const domSlug = slugifyShopName(p.site_domain || "");
      return (
        bizSlug === cleanSlug ||
        (p.site_domain &&
          (p.site_domain.toLowerCase().trim() === cleanSlug || domSlug === cleanSlug))
      );
    });

    if (!matched) return null;

    const { data: products } = await admin
      .from("products")
      .select("id,name,price,description,visible")
      .eq("user_id", matched.id)
      .eq("visible", true)
      .order("created_at");

    return {
      slug: cleanSlug,
      userId: matched.id,
      businessName: matched.business_name || "Oja Shop",
      businessType: matched.business_type || "General retail",
      headline: matched.site_headline || matched.business_name || "Oja Shop",
      about: matched.site_about || "",
      whatsappPhone: matched.phone || "",
      deliveryNote: "",
      published: true,
      products: (products ?? []).map((p) => ({
        id: p.id,
        name: p.name,
        price: p.price,
        description: p.description || "",
        visible: p.visible,
      })),
      sections: [],
    };
  } catch {
    return null;
  }
}

async function resolvePublishedStorefront(cleanSlug: string) {
  let snapshot = await getStorefrontBySlug(cleanSlug);
  if (!snapshot) {
    snapshot = await lookupStorefrontFromSupabasePostgres(cleanSlug);
  }
  if (!snapshot || !snapshot.published) return null;
  return snapshot;
}

async function handlePublicGetStorefront(slug: string): Promise<Response> {
  const cleanSlug = slug.toLowerCase().trim();
  if (!SLUG_REGEX.test(cleanSlug)) {
    return jsonResponse({ error: "Shop not found." }, 404);
  }

  const snapshot = await resolvePublishedStorefront(cleanSlug);
  if (!snapshot) {
    return jsonResponse({ error: "This shop is not live yet." }, 404);
  }

  const tenantCh = await getTenantChannels(snapshot.userId);
  const activeWaPhone =
    (tenantCh?.whatsapp?.connected ? tenantCh.whatsapp.displayPhone : "") || snapshot.whatsappPhone;

  const payload: PublicStorefrontPayload = {
    slug: snapshot.slug,
    businessName: snapshot.businessName,
    businessType: snapshot.businessType,
    headline: snapshot.headline || snapshot.businessName,
    about: snapshot.about,
    whatsappPhone: normalizeNigerianWhatsApp(activeWaPhone),
    deliveryNote: snapshot.deliveryNote,
    products: snapshot.products.filter((p) => p.visible),
    sections: [...snapshot.sections].filter((s) => s.visible).sort((a, b) => a.order - b.order),
    paystackConfigured: Boolean(process.env["PAYSTACK_SECRET_KEY"]),
  };

  return jsonResponse(payload);
}

async function handlePublicCreateOrder(request: Request, slug: string): Promise<Response> {
  const cleanSlug = slug.toLowerCase().trim();
  if (!SLUG_REGEX.test(cleanSlug)) {
    return jsonResponse({ error: "Shop not found." }, 404);
  }

  const snapshot = await resolvePublishedStorefront(cleanSlug);
  if (!snapshot) {
    return jsonResponse({ error: "This shop is not live right now." }, 404);
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid order request." }, 400);
  }

  const parsed = CheckoutBodySchema.safeParse(body);
  if (!parsed.success) {
    return jsonResponse(
      { error: parsed.error.issues[0]?.message || "Please check your order details." },
      400,
    );
  }

  const input = parsed.data;
  const publishedProducts = new Map(
    snapshot.products.filter((p) => p.visible).map((p) => [p.id, p]),
  );

  let authoritativeTotal = 0;
  const lineSummaries: string[] = [];

  for (const item of input.items) {
    const prod = publishedProducts.get(item.productId);
    if (!prod) {
      return jsonResponse({ error: "One of the items in your bag is no longer available." }, 400);
    }
    if (typeof prod.stockCount === "number" && prod.stockCount < item.quantity) {
      return jsonResponse(
        { error: `Only ${prod.stockCount} left in stock for ${prod.name}.` },
        400,
      );
    }
    authoritativeTotal += prod.price * item.quantity;
    lineSummaries.push(`${item.quantity} × ${prod.name}`);
  }

  if (authoritativeTotal <= 0 && input.paymentMethod === "paystack") {
    return jsonResponse(
      {
        error:
          "Paystack requires an order total above ₦0. Use WhatsApp checkout for free/quote items.",
      },
      400,
    );
  }

  const orderNumber = await getNextOrderNumberForUser(snapshot.userId);
  const reference = `OJA-${orderNumber}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
  const orderId = `ord_${crypto.randomUUID()}`;
  const itemsSummary = lineSummaries.join(", ");

  const tenantCh = await getTenantChannels(snapshot.userId);
  const activeWaPhone =
    (tenantCh?.whatsapp?.connected ? tenantCh.whatsapp.displayPhone : "") || snapshot.whatsappPhone;
  const waDigits = normalizeNigerianWhatsApp(activeWaPhone);
  const waText = [
    `Hello ${snapshot.businessName}, I placed Order #${orderNumber}:`,
    itemsSummary,
    `Total: ${formatNaira(authoritativeTotal)}`,
    `Name: ${input.customerName}`,
    `Phone: ${input.customerPhone}`,
    `Delivery: ${input.deliveryAddress}`,
    input.note ? `Note: ${input.note}` : "",
  ]
    .filter(Boolean)
    .join("\n");
  const whatsappUrl = waDigits
    ? `https://wa.me/${waDigits}?text=${encodeURIComponent(waText)}`
    : null;

  let paymentUrl: string | undefined;

  if (input.paymentMethod === "paystack") {
    const paystackKey = process.env["PAYSTACK_SECRET_KEY"];
    if (!paystackKey) {
      return jsonResponse(
        {
          error:
            "Online Paystack checkout requires PAYSTACK_SECRET_KEY in Settings > Secrets. Please choose Order via WhatsApp for now.",
        },
        503,
      );
    }

    const reqUrl = new URL(request.url);
    const callbackUrl = `${reqUrl.origin}/shop/${encodeURIComponent(cleanSlug)}?reference=${encodeURIComponent(reference)}`;
    const payerEmail =
      input.customerEmail && input.customerEmail.trim()
        ? input.customerEmail.trim()
        : `${cleanSlug}+order${orderNumber}@oja-shop.local`;

    try {
      const psRes = await fetch("https://api.paystack.co/transaction/initialize", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${paystackKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          email: payerEmail,
          amount: authoritativeTotal * 100,
          currency: "NGN",
          reference,
          callback_url: callbackUrl,
          metadata: {
            slug: cleanSlug,
            orderId,
            orderNumber,
            customerName: input.customerName,
            customerPhone: input.customerPhone,
            deliveryAddress: input.deliveryAddress,
          },
        }),
      });

      const psJson = (await psRes.json()) as {
        status?: boolean;
        message?: string;
        data?: { authorization_url?: string; reference?: string };
      };

      if (!psRes.ok || !psJson.status || !psJson.data?.authorization_url) {
        return jsonResponse({ error: psJson.message || "Could not start Paystack checkout." }, 502);
      }

      paymentUrl = psJson.data.authorization_url;
    } catch (err) {
      console.error("[paystack/initialize]", err);
      return jsonResponse({ error: "Could not reach Paystack. Try again or use WhatsApp." }, 502);
    }
  }

  const pendingOrder: PendingStorefrontOrder = {
    id: orderId,
    slug: cleanSlug,
    userId: snapshot.userId,
    orderNumber,
    customerName: input.customerName,
    customerPhone: input.customerPhone,
    ...(input.customerEmail ? { customerEmail: input.customerEmail } : {}),
    deliveryAddress: input.deliveryAddress,
    ...(input.note ? { note: input.note } : {}),
    itemsSummary,
    total: authoritativeTotal,
    status: "awaiting",
    channel: input.paymentMethod === "paystack" ? "Website · Paystack" : "Website · WhatsApp",
    paymentReference: reference,
    ...(paymentUrl ? { paymentUrl } : {}),
    createdAt: new Date().toISOString(),
    syncedToSupabase: false,
  };

  pendingOrder.syncedToSupabase = await tryMirrorOrderToSupabaseAdmin(pendingOrder);
  await addPendingOrder(pendingOrder);

  const inboxLines = [
    `Order #${orderNumber} (${pendingOrder.channel})`,
    `Items: ${itemsSummary}`,
    `Total: ${formatNaira(authoritativeTotal)}`,
    `Phone: ${input.customerPhone}`,
    `Delivery: ${input.deliveryAddress}`,
    input.note ? `Note: ${input.note}` : "",
    paymentUrl ? `Paystack link: ${paymentUrl}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  const orderInquiry: PendingStorefrontInquiry = {
    id: `ord_inq_${crypto.randomUUID()}`,
    slug: cleanSlug,
    userId: snapshot.userId,
    customerName: input.customerName,
    customerPhone: input.customerPhone,
    channel: input.paymentMethod === "whatsapp" ? "WhatsApp" : "Website",
    sectionTitle: `Order #${orderNumber}`,
    body: inboxLines,
    createdAt: new Date().toISOString(),
    syncedToSupabase: false,
  };
  orderInquiry.syncedToSupabase = await tryMirrorInquiryToSupabaseAdmin(orderInquiry);
  await addPendingInquiry(orderInquiry);

  return jsonResponse(
    {
      order: {
        id: pendingOrder.id,
        orderNumber: pendingOrder.orderNumber,
        itemsSummary: pendingOrder.itemsSummary,
        total: pendingOrder.total,
        status: pendingOrder.status,
        reference,
      },
      paymentUrl: paymentUrl ?? null,
      reference,
      whatsappUrl,
    },
    201,
  );
}

async function handleVerifyPayment(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const reference = url.searchParams.get("reference")?.trim();
  if (!reference) {
    return jsonResponse({ error: "Missing payment reference." }, 400);
  }

  const existing = await getPendingOrderByReference(reference);
  if (!existing) {
    return jsonResponse({ error: "Order reference not found." }, 404);
  }

  if (existing.status === "paid") {
    return jsonResponse({
      status: "paid",
      order: {
        orderNumber: existing.orderNumber,
        customerName: existing.customerName,
        itemsSummary: existing.itemsSummary,
        total: existing.total,
        reference: existing.paymentReference,
      },
    });
  }

  const paystackKey = process.env["PAYSTACK_SECRET_KEY"];
  if (!paystackKey) {
    return jsonResponse({ error: "PAYSTACK_SECRET_KEY is not configured." }, 503);
  }

  try {
    const res = await fetch(
      `https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`,
      {
        headers: {
          Authorization: `Bearer ${paystackKey}`,
        },
      },
    );
    const json = (await res.json()) as {
      status?: boolean;
      data?: { status?: string; amount?: number; reference?: string };
    };

    if (
      res.ok &&
      json.status &&
      json.data?.status === "success" &&
      (json.data.amount ?? 0) >= existing.total * 100
    ) {
      const updated = await markOrderPaidByReference(reference);
      return jsonResponse({
        status: "paid",
        order: {
          orderNumber: (updated ?? existing).orderNumber,
          customerName: (updated ?? existing).customerName,
          itemsSummary: (updated ?? existing).itemsSummary,
          total: (updated ?? existing).total,
          reference,
        },
      });
    }

    return jsonResponse({
      status: json.data?.status || "awaiting",
      order: {
        orderNumber: existing.orderNumber,
        customerName: existing.customerName,
        itemsSummary: existing.itemsSummary,
        total: existing.total,
        reference,
      },
    });
  } catch (err) {
    console.error("[payments/verify]", err);
    return jsonResponse({ error: "Could not verify payment with Paystack." }, 502);
  }
}

async function handlePaystackWebhook(request: Request): Promise<Response> {
  const paystackKey = process.env["PAYSTACK_SECRET_KEY"];
  if (!paystackKey) {
    return jsonResponse({ error: "PAYSTACK_SECRET_KEY is not configured." }, 503);
  }

  const signature = request.headers.get("x-paystack-signature") ?? "";
  const rawBody = await request.text();
  const expected = crypto.createHmac("sha512", paystackKey).update(rawBody).digest("hex");

  if (!signature || !safeTimingEqual(signature, expected)) {
    return jsonResponse({ error: "Invalid Paystack signature." }, 401);
  }

  try {
    const payload = JSON.parse(rawBody) as {
      event?: string;
      data?: { reference?: string };
    };
    if (payload.event === "charge.success" && payload.data?.reference) {
      await markOrderPaidByReference(payload.data.reference);
    }
    return jsonResponse({ received: true });
  } catch {
    return jsonResponse({ error: "Invalid webhook JSON." }, 400);
  }
}

async function handlePublicInquiry(request: Request, slug: string): Promise<Response> {
  const cleanSlug = slug.toLowerCase().trim();
  if (!SLUG_REGEX.test(cleanSlug)) {
    return jsonResponse({ error: "Shop not found." }, 404);
  }

  const snapshot = await resolvePublishedStorefront(cleanSlug);
  if (!snapshot) {
    return jsonResponse({ error: "This shop is not live right now." }, 404);
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid request payload." }, 400);
  }

  const parsed = InquirySubmitSchema.safeParse(body);
  if (!parsed.success) {
    return jsonResponse(
      { error: parsed.error.issues[0]?.message || "Please complete the form." },
      400,
    );
  }

  const section = snapshot.sections.find(
    (s) => s.id === parsed.data.sectionId && s.type === "inquiry_form" && s.visible,
  );
  if (!section || section.type !== "inquiry_form") {
    return jsonResponse({ error: "Form section not found." }, 404);
  }

  const lines = Object.entries(parsed.data.answers)
    .filter(([, v]) => v.trim())
    .map(([k, v]) => `${k}: ${v.trim()}`);
  if (parsed.data.contact) {
    lines.unshift(`Contact: ${parsed.data.contact}`);
  }
  const summary = `[${section.title}]\n${lines.join("\n")}`;

  const inquiry: PendingStorefrontInquiry = {
    id: `inq_${crypto.randomUUID()}`,
    slug: cleanSlug,
    userId: snapshot.userId,
    customerName: parsed.data.customerName,
    ...(parsed.data.contact ? { customerPhone: parsed.data.contact } : {}),
    channel: "Website form",
    sectionTitle: section.title,
    body: summary,
    createdAt: new Date().toISOString(),
    syncedToSupabase: false,
  };
  inquiry.syncedToSupabase = await tryMirrorInquiryToSupabaseAdmin(inquiry);
  await addPendingInquiry(inquiry);

  const tenantCh = await getTenantChannels(snapshot.userId);
  const activeWaPhone =
    (tenantCh?.whatsapp?.connected ? tenantCh.whatsapp.displayPhone : "") || snapshot.whatsappPhone;
  const waDigits = normalizeNigerianWhatsApp(activeWaPhone);
  const whatsappUrl = waDigits
    ? `https://wa.me/${waDigits}?text=${encodeURIComponent(`Hello ${snapshot.businessName}, my name is ${parsed.data.customerName}.\n${summary}`)}`
    : null;

  return jsonResponse({
    ok: true,
    message: section.data.successMessage,
    whatsappUrl,
  });
}

async function resolveTenantBySlug(cleanSlug: string): Promise<{
  userId: string;
  slug: string;
  channels: TenantSocialChannels | null;
} | null> {
  const sf = await getStorefrontBySlug(cleanSlug);
  if (sf) {
    return {
      userId: sf.userId,
      slug: sf.slug,
      channels: await getTenantChannels(sf.userId),
    };
  }
  const pg = await lookupTenantBySlugFromSupabasePostgres(cleanSlug);
  if (pg) {
    return {
      userId: pg.userId,
      slug: pg.slug,
      channels: await getTenantChannels(pg.userId),
    };
  }
  return null;
}

async function handleWhatsAppWebhookGet(request: Request, tenantSlug?: string): Promise<Response> {
  const url = new URL(request.url);
  const mode = url.searchParams.get("hub.mode");
  const token = (url.searchParams.get("hub.verify_token") ?? "").trim();
  const challenge = url.searchParams.get("hub.challenge") ?? "";

  let expectedToken = process.env["WHATSAPP_VERIFY_TOKEN"]?.trim() ?? "";

  if (tenantSlug) {
    const cleanSlug = tenantSlug.toLowerCase().trim();
    const tenant = await resolveTenantBySlug(cleanSlug);
    if (!tenant) {
      return new Response("Unknown business webhook endpoint", { status: 404 });
    }
    const tenantToken = tenant.channels?.whatsapp?.verifyToken?.trim();
    if (tenantToken) {
      expectedToken = tenantToken;
    }
  }

  if (!expectedToken) {
    return new Response("WHATSAPP_VERIFY_TOKEN not configured", { status: 503 });
  }

  if (mode === "subscribe" && safeTimingEqual(token, expectedToken)) {
    return new Response(challenge, {
      status: 200,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  }

  return new Response("Verification failed", { status: 403 });
}

interface WhatsAppWebhookMessage {
  from?: string;
  type?: string;
  text?: { body?: string };
  button?: { text?: string };
  interactive?: {
    button_reply?: { title?: string };
    list_reply?: { title?: string };
  };
  image?: { caption?: string };
  video?: { caption?: string };
  document?: { caption?: string; filename?: string };
  order?: {
    text?: string;
    product_items?: Array<{ product_retailer_id?: string; quantity?: number; item_price?: number }>;
  };
}

function extractWhatsAppMessageBody(msg: WhatsAppWebhookMessage): string {
  const directText = msg.text?.body?.trim();
  if (directText) return directText;

  const buttonText = msg.button?.text?.trim();
  if (buttonText) return buttonText;

  const interactiveReply =
    msg.interactive?.button_reply?.title?.trim() || msg.interactive?.list_reply?.title?.trim();
  if (interactiveReply) return interactiveReply;

  const mediaCaption =
    msg.image?.caption?.trim() || msg.video?.caption?.trim() || msg.document?.caption?.trim();
  if (mediaCaption) return mediaCaption;

  if (msg.order?.product_items?.length) {
    const summary = msg.order.product_items
      .map((item) => `${item.quantity ?? 1} × ${item.product_retailer_id || "item"}`)
      .join(", ");
    return msg.order.text?.trim()
      ? `${msg.order.text.trim()} (${summary})`
      : `WhatsApp order: ${summary}`;
  }

  if (msg.document?.filename) {
    return `[Document: ${msg.document.filename}]`;
  }

  if (msg.type) {
    return `[${msg.type} message on WhatsApp]`;
  }

  return "";
}

async function handleWhatsAppWebhookPost(request: Request, tenantSlug?: string): Promise<Response> {
  const rawBody = await request.text();
  let scopedTenant: {
    userId: string;
    slug: string;
    channels: TenantSocialChannels | null;
  } | null = null;

  if (tenantSlug) {
    scopedTenant = await resolveTenantBySlug(tenantSlug.toLowerCase().trim());
    if (!scopedTenant) {
      return jsonResponse({ error: "Business webhook route not found." }, 404);
    }
  }

  const appSecret =
    scopedTenant?.channels?.whatsapp?.appSecret?.trim() ||
    process.env["WHATSAPP_APP_SECRET"]?.trim();
  if (appSecret) {
    const signature = request.headers.get("x-hub-signature-256") ?? "";
    const expected = `sha256=${crypto.createHmac("sha256", appSecret).update(rawBody).digest("hex")}`;
    if (!signature || !safeTimingEqual(signature, expected)) {
      return jsonResponse({ error: "Invalid WhatsApp webhook signature." }, 401);
    }
  }

  try {
    const payload = JSON.parse(rawBody) as {
      entry?: Array<{
        changes?: Array<{
          value?: {
            metadata?: { phone_number_id?: string; display_phone_number?: string };
            contacts?: Array<{ wa_id?: string; profile?: { name?: string } }>;
            messages?: WhatsAppWebhookMessage[];
          };
        }>;
      }>;
    };

    let ingested = 0;

    for (const entry of payload.entry ?? []) {
      for (const change of entry.changes ?? []) {
        const val = change.value;
        const bizPhone = val?.metadata?.display_phone_number ?? "";
        const phoneNumberId = val?.metadata?.phone_number_id ?? "";

        const matched =
          scopedTenant ??
          (await findTenantByWhatsAppMetadata({ phoneNumberId, displayPhone: bizPhone })) ??
          (await lookupTenantByPhoneFromSupabasePostgres(bizPhone));

        // Strict SaaS isolation: never fall back to another business's inbox
        if (!matched) continue;

        const contactMap = new Map(
          (val?.contacts ?? []).map((c) => [c.wa_id ?? "", c.profile?.name ?? "WhatsApp Customer"]),
        );

        for (const msg of val?.messages ?? []) {
          const textBody = extractWhatsAppMessageBody(msg);
          if (!textBody) continue;
          const senderPhone = msg.from ? normalizeNigerianWhatsApp(msg.from) : "";
          const senderName = contactMap.get(msg.from ?? "") || msg.from || "WhatsApp Customer";
          const inquiry: PendingStorefrontInquiry = {
            id: `wa_${crypto.randomUUID()}`,
            slug: matched.slug,
            userId: matched.userId,
            customerName: senderName,
            ...(senderPhone ? { customerPhone: senderPhone } : {}),
            channel: "WhatsApp",
            sectionTitle: "WhatsApp message",
            body: textBody,
            createdAt: new Date().toISOString(),
            syncedToSupabase: false,
          };
          if (msg.from) {
            await saveTenantExternalContact(matched.userId, "WhatsApp", senderName, msg.from);
          }
          inquiry.syncedToSupabase = await tryMirrorInquiryToSupabaseAdmin(inquiry);
          await addPendingInquiry(inquiry);
          ingested++;
        }
      }
    }

    return jsonResponse({ ok: true, ingested });
  } catch {
    return jsonResponse({ error: "Invalid WhatsApp webhook JSON." }, 400);
  }
}

async function handleMetaWebhookGet(request: Request, tenantSlug?: string): Promise<Response> {
  const url = new URL(request.url);
  const mode = url.searchParams.get("hub.mode");
  const token = (url.searchParams.get("hub.verify_token") ?? "").trim();
  const challenge = url.searchParams.get("hub.challenge") ?? "";

  let expectedToken = process.env["WHATSAPP_VERIFY_TOKEN"]?.trim() ?? "";
  if (tenantSlug) {
    const tenant = await resolveTenantBySlug(tenantSlug.toLowerCase().trim());
    if (!tenant) return new Response("Unknown business webhook endpoint", { status: 404 });
    expectedToken =
      tenant.channels?.instagram?.verifyToken?.trim() ||
      tenant.channels?.facebook?.verifyToken?.trim() ||
      expectedToken;
  }

  if (!expectedToken) {
    return new Response("Verify token not configured", { status: 503 });
  }
  if (mode === "subscribe" && safeTimingEqual(token, expectedToken)) {
    return new Response(challenge, {
      status: 200,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  }
  return new Response("Verification failed", { status: 403 });
}

async function handleMetaWebhookPost(request: Request, tenantSlug?: string): Promise<Response> {
  const rawBody = await request.text();
  let scopedTenant: {
    userId: string;
    slug: string;
    channels: TenantSocialChannels | null;
  } | null = null;

  if (tenantSlug) {
    scopedTenant = await resolveTenantBySlug(tenantSlug.toLowerCase().trim());
    if (!scopedTenant) {
      return jsonResponse({ error: "Business webhook route not found." }, 404);
    }
  }

  const appSecret =
    scopedTenant?.channels?.instagram?.appSecret?.trim() ||
    scopedTenant?.channels?.facebook?.appSecret?.trim() ||
    process.env["WHATSAPP_APP_SECRET"]?.trim();

  if (appSecret) {
    const signature = request.headers.get("x-hub-signature-256") ?? "";
    const expected = `sha256=${crypto.createHmac("sha256", appSecret).update(rawBody).digest("hex")}`;
    if (!signature || !safeTimingEqual(signature, expected)) {
      return jsonResponse({ error: "Invalid Meta webhook signature." }, 401);
    }
  }

  try {
    const payload = JSON.parse(rawBody) as {
      object?: string;
      entry?: Array<{
        id?: string;
        messaging?: Array<{
          sender?: { id?: string; username?: string; name?: string };
          recipient?: { id?: string };
          message?: { text?: string; is_echo?: boolean; attachments?: Array<{ type?: string }> };
        }>;
      }>;
    };

    const channelKind: "Instagram" | "Facebook" =
      payload.object === "instagram" ? "Instagram" : "Facebook";
    const storeChannelKey: "instagram" | "facebook" =
      payload.object === "instagram" ? "instagram" : "facebook";

    let ingested = 0;

    for (const entry of payload.entry ?? []) {
      const targetId = entry.id ?? "";
      const matched = scopedTenant ?? (await findTenantByMetaChannelId(storeChannelKey, targetId));
      if (!matched) continue;

      for (const ev of entry.messaging ?? []) {
        if (ev.message?.is_echo) continue;
        const senderId = ev.sender?.id ?? "";
        if (!senderId || senderId === targetId) continue;

        const textBody =
          ev.message?.text?.trim() ||
          (ev.message?.attachments?.length
            ? `[${ev.message.attachments[0]?.type || "media"} sent on ${channelKind}]`
            : "");
        if (!textBody) continue;

        const customerName =
          ev.sender?.name?.trim() ||
          (ev.sender?.username ? `@${ev.sender.username.replace(/^@/, "")}` : "") ||
          `${channelKind} ${senderId.slice(-6)}`;

        await saveTenantExternalContact(matched.userId, channelKind, customerName, senderId);

        const inquiry: PendingStorefrontInquiry = {
          id: `meta_${crypto.randomUUID()}`,
          slug: matched.slug,
          userId: matched.userId,
          customerName,
          channel: channelKind,
          sectionTitle: `${channelKind} message`,
          body: textBody,
          createdAt: new Date().toISOString(),
          syncedToSupabase: false,
        };
        inquiry.syncedToSupabase = await tryMirrorInquiryToSupabaseAdmin(inquiry);
        await addPendingInquiry(inquiry);
        ingested++;
      }
    }

    return jsonResponse({ ok: true, ingested });
  } catch {
    return jsonResponse({ error: "Invalid Meta webhook JSON." }, 400);
  }
}

async function buildPublicChannelsStatus(userId: string): Promise<TenantChannelsPublicStatus> {
  const [storefront, profile, tenantCh] = await Promise.all([
    getStorefrontByUserId(userId),
    lookupProfileByUserIdFromSupabasePostgres(userId),
    getTenantChannels(userId),
  ]);

  const slug = storefront?.slug || profile?.slug || `shop-${userId.slice(0, 6)}`;
  const published = storefront?.published ?? profile?.published ?? false;

  return {
    slug,
    whatsapp: {
      connected: Boolean(tenantCh?.whatsapp?.connected),
      phoneNumberId: tenantCh?.whatsapp?.phoneNumberId ?? "",
      displayPhone:
        tenantCh?.whatsapp?.displayPhone || storefront?.whatsappPhone || profile?.phone || "",
      hasAccessToken: Boolean(tenantCh?.whatsapp?.accessToken),
      hasCustomVerifyToken: Boolean(tenantCh?.whatsapp?.verifyToken),
      webhookPath: `/api/webhooks/whatsapp/${encodeURIComponent(slug)}`,
    },
    instagram: {
      connected: Boolean(tenantCh?.instagram?.connected),
      accountId: tenantCh?.instagram?.accountId ?? "",
      handle: tenantCh?.instagram?.handle ?? "",
      hasAccessToken: Boolean(tenantCh?.instagram?.accessToken),
      webhookPath: `/api/webhooks/meta/${encodeURIComponent(slug)}`,
    },
    facebook: {
      connected: Boolean(tenantCh?.facebook?.connected),
      pageId: tenantCh?.facebook?.pageId ?? "",
      pageName: tenantCh?.facebook?.pageName ?? "",
      hasAccessToken: Boolean(tenantCh?.facebook?.accessToken),
      webhookPath: `/api/webhooks/meta/${encodeURIComponent(slug)}`,
    },
    websiteChat: {
      connected: published,
      shopPath: `/shop/${encodeURIComponent(slug)}`,
    },
  };
}

async function handleGetChannels(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);
  const status = await buildPublicChannelsStatus(user.id);
  return jsonResponse({ channels: status });
}

async function handleConnectChannel(
  request: Request,
  channel: "whatsapp" | "instagram" | "facebook",
): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON payload." }, 400);
  }

  if (channel === "whatsapp") {
    const parsed = ConnectWhatsAppSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonResponse(
        { error: parsed.error.issues[0]?.message || "Invalid WhatsApp details." },
        400,
      );
    }
    const d = parsed.data;
    await upsertTenantChannels(user.id, (cur) => ({
      ...cur,
      whatsapp: {
        connected: true,
        phoneNumberId: d.phoneNumberId,
        displayPhone: d.displayPhone,
        accessToken: d.accessToken || cur.whatsapp?.accessToken,
        verifyToken: d.verifyToken || cur.whatsapp?.verifyToken,
        appSecret: d.appSecret || cur.whatsapp?.appSecret,
        updatedAt: new Date().toISOString(),
      },
    }));
    await updateStorefrontPhoneForUser(user.id, d.displayPhone);
  } else if (channel === "instagram") {
    const parsed = ConnectInstagramSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonResponse(
        { error: parsed.error.issues[0]?.message || "Invalid Instagram details." },
        400,
      );
    }
    const d = parsed.data;
    await upsertTenantChannels(user.id, (cur) => ({
      ...cur,
      instagram: {
        connected: true,
        accountId: d.accountId,
        handle: d.handle.replace(/^@/, ""),
        accessToken: d.accessToken || cur.instagram?.accessToken,
        verifyToken: d.verifyToken || cur.instagram?.verifyToken,
        appSecret: d.appSecret || cur.instagram?.appSecret,
        updatedAt: new Date().toISOString(),
      },
    }));
  } else {
    const parsed = ConnectFacebookSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonResponse(
        { error: parsed.error.issues[0]?.message || "Invalid Facebook details." },
        400,
      );
    }
    const d = parsed.data;
    await upsertTenantChannels(user.id, (cur) => ({
      ...cur,
      facebook: {
        connected: true,
        pageId: d.pageId,
        pageName: d.pageName,
        accessToken: d.accessToken || cur.facebook?.accessToken,
        verifyToken: d.verifyToken || cur.facebook?.verifyToken,
        appSecret: d.appSecret || cur.facebook?.appSecret,
        updatedAt: new Date().toISOString(),
      },
    }));
  }

  const status = await buildPublicChannelsStatus(user.id);
  return jsonResponse({ channels: status });
}

async function handleDisconnectChannel(
  request: Request,
  channel: "whatsapp" | "instagram" | "facebook",
): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  await upsertTenantChannels(user.id, (cur) => {
    const next: TenantSocialChannels = { ...cur };
    delete next[channel];
    return next;
  });

  const status = await buildPublicChannelsStatus(user.id);
  return jsonResponse({ channels: status });
}

async function handleChannelReply(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON payload." }, 400);
  }

  const parsed = ChannelReplySchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse({ error: parsed.error.issues[0]?.message || "Invalid reply." }, 400);
  }

  const { channel, customerName, message } = parsed.data;
  const tenantCh = await getTenantChannels(user.id);
  const token =
    channel === "Instagram" ? tenantCh?.instagram?.accessToken : tenantCh?.facebook?.accessToken;
  const recipientId = await getTenantExternalContact(user.id, channel, customerName);

  if (!token) {
    return jsonResponse({
      ok: true,
      delivered: false,
      reason: `Connect your ${channel} access token in Settings to send replies automatically.`,
    });
  }

  if (!recipientId) {
    return jsonResponse({
      ok: true,
      delivered: false,
      reason: `No ${channel} sender ID is linked to ${customerName} yet (replies are automatic once they message your connected account).`,
    });
  }

  try {
    const res = await fetch("https://graph.facebook.com/v21.0/me/messages", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        recipient: { id: recipientId },
        message: { text: message },
      }),
    });
    const json = (await res.json()) as { error?: { message?: string } };
    if (res.ok) {
      return jsonResponse({ ok: true, delivered: true });
    }
    return jsonResponse({
      ok: true,
      delivered: false,
      reason: json.error?.message || `Meta ${channel} API could not deliver this message.`,
    });
  } catch {
    return jsonResponse({
      ok: true,
      delivered: false,
      reason: `Could not reach Meta ${channel} API.`,
    });
  }
}

async function handleSendWhatsApp(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON payload." }, 400);
  }

  const parsed = SendWhatsAppBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse(
      { error: parsed.error.issues[0]?.message || "Invalid WhatsApp request." },
      400,
    );
  }

  const input = parsed.data;
  let finalMessage = input.message;
  let paymentUrl: string | null = null;

  if (input.attachPaystackLink && input.amount && input.amount > 0) {
    const paystackKey = process.env["PAYSTACK_SECRET_KEY"]?.trim();
    const existingOrder = input.orderNumber
      ? await getPendingOrderByNumber(user.id, input.orderNumber)
      : null;

    if (existingOrder?.paymentUrl && existingOrder.status === "awaiting") {
      paymentUrl = existingOrder.paymentUrl;
    } else if (paystackKey) {
      const storefront = await getStorefrontByUserId(user.id);
      const slug = storefront?.slug || "shop";
      const orderNum = input.orderNumber ?? (await getNextOrderNumberForUser(user.id));
      const reference = `OJA-${orderNum}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
      const reqUrl = new URL(request.url);
      const callbackUrl = storefront?.published
        ? `${reqUrl.origin}/shop/${encodeURIComponent(slug)}?reference=${encodeURIComponent(reference)}`
        : `${reqUrl.origin}/orders`;

      try {
        const psRes = await fetch("https://api.paystack.co/transaction/initialize", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${paystackKey}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            email: `${slug}+order${orderNum}@oja-shop.local`,
            amount: input.amount * 100,
            currency: "NGN",
            reference,
            callback_url: callbackUrl,
            metadata: {
              slug,
              orderNumber: orderNum,
              customerName: input.customerName,
              customerPhone: input.customerPhone || "",
            },
          }),
        });
        const psJson = (await psRes.json()) as {
          status?: boolean;
          data?: { authorization_url?: string };
        };
        if (psRes.ok && psJson.status && psJson.data?.authorization_url) {
          paymentUrl = psJson.data.authorization_url;
          await addPendingOrder({
            id: `rem_${crypto.randomUUID()}`,
            slug,
            userId: user.id,
            orderNumber: orderNum,
            customerName: input.customerName,
            customerPhone: input.customerPhone || "",
            deliveryAddress: "",
            itemsSummary: input.itemsSummary || `Order #${orderNum}`,
            total: input.amount,
            status: "awaiting",
            channel: "Reminder · Paystack",
            paymentReference: reference,
            paymentUrl,
            createdAt: new Date().toISOString(),
            syncedToSupabase: true,
          });
        }
      } catch {
        // Non-fatal: still build WhatsApp reminder message without Paystack link
      }
    }

    if (paymentUrl && !finalMessage.includes(paymentUrl)) {
      finalMessage = `${finalMessage}\n\nPay online here: ${paymentUrl}`;
    }
  }

  const waDigits = normalizeNigerianWhatsApp(input.customerPhone ?? "");
  const whatsappUrl = waDigits
    ? `https://wa.me/${waDigits}?text=${encodeURIComponent(finalMessage)}`
    : null;

  // Prefer the signed-in business's own WhatsApp Cloud API credentials over platform env vars
  const tenantCh = await getTenantChannels(user.id);
  const tenantToken = tenantCh?.whatsapp?.connected ? tenantCh.whatsapp.accessToken?.trim() : "";
  const tenantPhoneId = tenantCh?.whatsapp?.connected
    ? tenantCh.whatsapp.phoneNumberId?.trim()
    : "";

  const envToken = process.env["WHATSAPP_ACCESS_TOKEN"]?.trim() ?? "";
  const envPhoneId = process.env["WHATSAPP_PHONE_NUMBER_ID"]?.trim() ?? "";

  const accessToken = tenantToken || envToken;
  const phoneNumberId = tenantPhoneId || envPhoneId;
  const cloudApiConfigured = Boolean(accessToken && phoneNumberId);

  if (cloudApiConfigured && accessToken && phoneNumberId && waDigits) {
    try {
      const waRes = await fetch(
        `https://graph.facebook.com/v21.0/${encodeURIComponent(phoneNumberId)}/messages`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${accessToken}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            messaging_product: "whatsapp",
            to: waDigits,
            type: "text",
            text: { body: finalMessage },
          }),
        },
      );
      const waJson = (await waRes.json()) as { error?: { message?: string } };
      if (waRes.ok) {
        return jsonResponse({
          ok: true,
          sentViaCloudApi: true,
          cloudApiConfigured: true,
          whatsappUrl,
          finalMessage,
          paymentUrl,
        });
      }
      return jsonResponse({
        ok: true,
        sentViaCloudApi: false,
        cloudApiConfigured: true,
        cloudApiError: waJson.error?.message || "Meta WhatsApp API could not deliver this message.",
        whatsappUrl,
        finalMessage,
        paymentUrl,
      });
    } catch {
      return jsonResponse({
        ok: true,
        sentViaCloudApi: false,
        cloudApiConfigured: true,
        cloudApiError: "Could not reach WhatsApp Cloud API.",
        whatsappUrl,
        finalMessage,
        paymentUrl,
      });
    }
  }

  return jsonResponse({
    ok: true,
    sentViaCloudApi: false,
    cloudApiConfigured,
    whatsappUrl,
    finalMessage,
    paymentUrl,
  });
}

export async function handleApiRequest(request: Request): Promise<Response | null> {
  const url = new URL(request.url);
  const { pathname } = url;
  if (!pathname.startsWith("/api/")) return null;

  const method = request.method.toUpperCase();

  if (pathname === "/api/health" && method === "GET") {
    return jsonResponse({ ok: true });
  }

  if (pathname === "/api/ai/generate-section" && method === "POST") {
    return handleGenerateSection(request);
  }

  if (pathname === "/api/whatsapp/send" && method === "POST") {
    return handleSendWhatsApp(request);
  }

  if (pathname === "/api/channels" && method === "GET") {
    return handleGetChannels(request);
  }

  if (pathname === "/api/channels/reply" && method === "POST") {
    return handleChannelReply(request);
  }

  const channelMatch = /^\/api\/channels\/(whatsapp|instagram|facebook)$/.exec(pathname);
  if (channelMatch?.[1]) {
    const ch = channelMatch[1] as "whatsapp" | "instagram" | "facebook";
    if (method === "POST") return handleConnectChannel(request, ch);
    if (method === "DELETE") return handleDisconnectChannel(request, ch);
  }

  if (pathname === "/api/storefront/mine" && method === "GET") {
    return handleGetMine(request);
  }

  if (pathname === "/api/storefront/sync" && method === "POST") {
    return handleSyncStorefront(request);
  }

  if (pathname === "/api/storefront/ack-pending" && method === "POST") {
    return handleAckPending(request);
  }

  if (pathname === "/api/payments/verify" && method === "GET") {
    return handleVerifyPayment(request);
  }

  if (pathname === "/api/webhooks/paystack" && method === "POST") {
    return handlePaystackWebhook(request);
  }

  if (pathname === "/api/webhooks/whatsapp") {
    if (method === "GET") return handleWhatsAppWebhookGet(request);
    if (method === "POST") return handleWhatsAppWebhookPost(request);
  }

  const tenantWaMatch = /^\/api\/webhooks\/whatsapp\/([^/]+)$/.exec(pathname);
  if (tenantWaMatch?.[1]) {
    const tenantSlug = decodeURIComponent(tenantWaMatch[1]);
    if (method === "GET") return handleWhatsAppWebhookGet(request, tenantSlug);
    if (method === "POST") return handleWhatsAppWebhookPost(request, tenantSlug);
  }

  if (pathname === "/api/webhooks/meta") {
    if (method === "GET") return handleMetaWebhookGet(request);
    if (method === "POST") return handleMetaWebhookPost(request);
  }

  const tenantMetaMatch = /^\/api\/webhooks\/meta\/([^/]+)$/.exec(pathname);
  if (tenantMetaMatch?.[1]) {
    const tenantSlug = decodeURIComponent(tenantMetaMatch[1]);
    if (method === "GET") return handleMetaWebhookGet(request, tenantSlug);
    if (method === "POST") return handleMetaWebhookPost(request, tenantSlug);
  }

  const storefrontMatch = /^\/api\/storefront\/([^/]+)$/.exec(pathname);
  if (storefrontMatch?.[1] && method === "GET") {
    return handlePublicGetStorefront(decodeURIComponent(storefrontMatch[1]));
  }

  const orderMatch = /^\/api\/storefront\/([^/]+)\/order$/.exec(pathname);
  if (orderMatch?.[1] && method === "POST") {
    return handlePublicCreateOrder(request, decodeURIComponent(orderMatch[1]));
  }

  const inquiryMatch = /^\/api\/storefront\/([^/]+)\/inquiry$/.exec(pathname);
  if (inquiryMatch?.[1] && method === "POST") {
    return handlePublicInquiry(request, decodeURIComponent(inquiryMatch[1]));
  }

  return jsonResponse({ error: "API route not found." }, 404);
}
