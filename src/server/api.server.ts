import crypto from "node:crypto";
import { GoogleGenAI, Type } from "@google/genai";
import { z } from "zod";
import { createClient } from "@supabase/supabase-js";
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
} from "../lib/storefront-types";
import {
  ackPendingItemsForUser,
  addPendingInquiry,
  addPendingOrder,
  getNextOrderNumberForUser,
  getPendingItemsForUser,
  getPendingOrderByReference,
  getStorefrontByPhoneDigits,
  getStorefrontBySlug,
  getStorefrontByUserId,
  getSupabaseAdminConfig,
  isPersistentStorageConfigured,
  markOrderPaidByReference,
  upsertStorefront,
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

async function tryMirrorOrderToSupabaseAdmin(order: PendingStorefrontOrder): Promise<boolean> {
  const serviceKey = process.env["SUPABASE_SERVICE_ROLE_KEY"];
  if (!serviceKey) return false;
  const { url } = getSupabasePublicConfig();
  try {
    const res = await fetch(`${url}/rest/v1/orders`, {
      method: "POST",
      headers: {
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
        "content-type": "application/json",
        Prefer: "return=minimal",
      },
      body: JSON.stringify({
        user_id: order.userId,
        order_number: order.orderNumber,
        customer_name: order.customerName,
        items: order.itemsSummary,
        total: order.total,
        status: order.status,
        channel: order.channel,
      }),
    });
    return res.ok;
  } catch {
    return false;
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
      whatsappConfigured: Boolean(process.env["WHATSAPP_VERIFY_TOKEN"]),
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

  const payload: PublicStorefrontPayload = {
    slug: snapshot.slug,
    businessName: snapshot.businessName,
    businessType: snapshot.businessType,
    headline: snapshot.headline || snapshot.businessName,
    about: snapshot.about,
    whatsappPhone: normalizeNigerianWhatsApp(snapshot.whatsappPhone),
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

  const waDigits = normalizeNigerianWhatsApp(snapshot.whatsappPhone);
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
    channel: "Website form",
    sectionTitle: section.title,
    body: summary,
    createdAt: new Date().toISOString(),
    syncedToSupabase: false,
  };
  await addPendingInquiry(inquiry);

  const waDigits = normalizeNigerianWhatsApp(snapshot.whatsappPhone);
  const whatsappUrl = waDigits
    ? `https://wa.me/${waDigits}?text=${encodeURIComponent(`Hello ${snapshot.businessName}, my name is ${parsed.data.customerName}.\n${summary}`)}`
    : null;

  return jsonResponse({
    ok: true,
    message: section.data.successMessage,
    whatsappUrl,
  });
}

async function handleWhatsAppWebhookGet(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const mode = url.searchParams.get("hub.mode");
  const token = url.searchParams.get("hub.verify_token") ?? "";
  const challenge = url.searchParams.get("hub.challenge") ?? "";

  const expectedToken = process.env["WHATSAPP_VERIFY_TOKEN"];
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

async function handleWhatsAppWebhookPost(request: Request): Promise<Response> {
  const rawBody = await request.text();
  const appSecret = process.env["WHATSAPP_APP_SECRET"];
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
            metadata?: { display_phone_number?: string };
            contacts?: Array<{ wa_id?: string; profile?: { name?: string } }>;
            messages?: Array<{ from?: string; text?: { body?: string }; type?: string }>;
          };
        }>;
      }>;
    };

    for (const entry of payload.entry ?? []) {
      for (const change of entry.changes ?? []) {
        const val = change.value;
        const bizPhone = val?.metadata?.display_phone_number ?? "";
        const storefront = await getStorefrontByPhoneDigits(bizPhone.replace(/\D/g, ""));
        if (!storefront) continue;

        const contactMap = new Map(
          (val?.contacts ?? []).map((c) => [c.wa_id ?? "", c.profile?.name ?? "WhatsApp Customer"]),
        );

        for (const msg of val?.messages ?? []) {
          const textBody = msg.text?.body?.trim();
          if (!textBody) continue;
          const senderName = contactMap.get(msg.from ?? "") || msg.from || "WhatsApp Customer";
          await addPendingInquiry({
            id: `wa_${crypto.randomUUID()}`,
            slug: storefront.slug,
            userId: storefront.userId,
            customerName: senderName,
            channel: "WhatsApp",
            sectionTitle: "WhatsApp message",
            body: textBody,
            createdAt: new Date().toISOString(),
            syncedToSupabase: false,
          });
        }
      }
    }

    return jsonResponse({ ok: true });
  } catch {
    return jsonResponse({ error: "Invalid WhatsApp webhook JSON." }, 400);
  }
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
