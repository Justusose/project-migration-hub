// Extracted from api.server.ts — behaviour unchanged.
import { formatCatalogContextForAi } from "../../../lib/catalog";
import { computeSharedFeeSplit } from "../../../lib/payments-ledger";
import { formatNaira, serializeMediaToken } from "../../../lib/storefront-types";
import { getPlatformGlobalSettings } from "../../enterprise-store.server";
import { addPendingOrder, bindConversationCustomerIdentity, getNextOrderNumberForUser, getPendingOrderByNumber, getStorefrontByUserId, getTenantCatalogWorkspace, getTenantCustomerIdentityById, getTenantInboxWorkspace, getTenantSettingsWorkspace, readTenantInboxMedia, saveTenantInboxMedia, saveTenantQuickReplies, saveTenantStaff, saveTenantSuggestedReply, updateTenantPaymentsWorkspace, updateTenantThreadMeta } from "../../storefront-store.server";
import crypto from "node:crypto";
import { GoogleGenAI } from "@google/genai";
import { resolveAuthorizedMerchantWhatsAppCredentials } from "../../merchant-whatsapp.server";
import { getUserScopedSupabaseClient, verifySupabaseUser } from "../../shared/auth.server";
import { jsonResponse } from "../../shared/http.server";
import { ALLOWED_AUDIO_MIMES, ALLOWED_IMAGE_MIMES, MAX_MEDIA_BYTES, buildPaystackSubaccountFields, buildPublicChannelsStatus, checkRateLimit, lookupProfileByUserIdFromSupabasePostgres, normalizeMime, requireVerifiedPayoutDestination, resolvePublicPayerEmail, sendWhatsAppCloudTextForUser } from "../../api.server";
import { evaluateWhatsApp24hWindow } from "../../../lib/whatsapp-templates";
import {
  checkWhatsAppConsentEligibility,
  enforceWhatsApp24hWindowForText,
  resolveLatestWhatsAppInboundAt,
  sendMerchantWhatsAppTemplate,
} from "../../whatsapp-templates.server";
import { SendWhatsAppBodySchema, SendWhatsAppTemplateBodySchema, ThreadMetaSchema, QuickRepliesSaveSchema, StaffSaveSchema, SuggestReplySchema, ResolveSuggestReplySchema, UploadMediaSchema } from "./schemas";

export async function handleSendWhatsApp(request: Request): Promise<Response> {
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
  const db = getUserScopedSupabaseClient(request);

  if (input.templateId || input.templateName) {
    const tplRes = await sendMerchantWhatsAppTemplate(user.id, {
      templateId: input.templateId,
      templateName: input.templateName,
      language: input.templateLanguage,
      recipientPhone: input.customerPhone ?? "",
      customerName: input.customerName,
      customerId: input.customerId,
      customerIdentityId: input.customerIdentityId,
      conversationId: input.conversationId,
      orderId: input.orderId,
      orderNumber: input.orderNumber,
      paymentKey: input.paymentKey,
      variables: input.templateVariables,
      contextSource: "inbox",
      contextPurpose: input.contextPurpose ?? "general",
      idempotencyKey: input.idempotencyKey,
      db,
    });
    if (!tplRes.ok) {
      return jsonResponse(
        {
          ok: false,
          sentViaCloudApi: false,
          error: tplRes.error,
          code: tplRes.code,
          missingPermissions: tplRes.missingPermissions,
          declinedPermissions: tplRes.declinedPermissions,
          reconnectUrl: tplRes.reconnectUrl,
          dispatch: tplRes.dispatch ?? null,
        },
        tplRes.httpStatus,
      );
    }
    return jsonResponse({
      ok: true,
      sentViaCloudApi: true,
      cloudApiConfigured: true,
      wabaMessageId: tplRes.wabaMessageId,
      dispatch: tplRes.dispatch,
      rendered: tplRes.rendered,
      finalMessage: tplRes.rendered?.fullText ?? "",
      paymentUrl: null,
    });
  }

  const credCheck = await resolveAuthorizedMerchantWhatsAppCredentials(user.id, {
    requireMessagingCapability: true,
  });
  if (!credCheck.ok && credCheck.blocked) {
    return jsonResponse(
      {
        ok: false,
        sentViaCloudApi: false,
        error: credCheck.error,
        code: credCheck.code,
        missingPermissions: credCheck.missingPermissions,
        declinedPermissions: credCheck.declinedPermissions,
        reconnectUrl: credCheck.reconnectUrl,
      },
      403,
    );
  }

  if (credCheck.ok) {
    const consentCheck = await checkWhatsAppConsentEligibility({
      userId: user.id,
      customerPhone: input.customerPhone,
      customerName: input.customerName,
      customerId: input.customerId,
      category: "UTILITY",
    });
    if (!consentCheck.allowed && consentCheck.code === "WHATSAPP_CONSENT_WITHDRAWN") {
      return jsonResponse(
        {
          ok: false,
          sentViaCloudApi: false,
          cloudApiConfigured: true,
          code: consentCheck.code,
          error: consentCheck.error,
        },
        403,
      );
    }

    const windowCheck = await enforceWhatsApp24hWindowForText({
      userId: user.id,
      db,
      conversationId: input.conversationId,
      customerPhone: input.customerPhone,
      customerName: input.customerName,
    });
    if (!windowCheck.ok) {
      return jsonResponse(
        {
          ok: false,
          sentViaCloudApi: false,
          cloudApiConfigured: true,
          code: windowCheck.code,
          error: windowCheck.error,
          window: windowCheck.window,
        },
        409,
      );
    }
  }

  let finalMessage = input.message ?? "";
  let paymentUrl: string | null = null;

  if (input.attachPaystackLink && input.amount && input.amount > 0) {
    const orderAmount = input.amount;
    const paystackKey = process.env["PAYSTACK_SECRET_KEY"]?.trim();
    const payoutCheck = await requireVerifiedPayoutDestination(user.id);
    if (!payoutCheck.ok) return payoutCheck.response;
    const existingOrder = input.orderNumber
      ? await getPendingOrderByNumber(user.id, input.orderNumber)
      : null;

    if (existingOrder?.paymentUrl && existingOrder.status === "awaiting") {
      paymentUrl = existingOrder.paymentUrl;
    } else if (paystackKey) {
      const [storefront] = await Promise.all([
        getStorefrontByUserId(user.id),
        getTenantSettingsWorkspace(user.id),
      ]);
      const slug = storefront?.slug || "shop";
      const orderNum = input.orderNumber ?? (await getNextOrderNumberForUser(user.id));
      const reference = `OJA-${orderNum}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
      const reqUrl = new URL(request.url);
      const callbackUrl = storefront?.published
        ? `${reqUrl.origin}/shop/${encodeURIComponent(slug)}?reference=${encodeURIComponent(reference)}`
        : `${reqUrl.origin}/payments`;

      const feeSplit = computeSharedFeeSplit(orderAmount);
      const subaccountCode = payoutCheck.account.subaccountCode;
      const expiresAt = new Date(Date.now() + 48 * 3600 * 1000).toISOString();

      try {
        const psBody: Record<string, unknown> = {
          email: resolvePublicPayerEmail(undefined, slug, orderNum),
          amount: feeSplit.checkoutAmount * 100,
          currency: payoutCheck.account.currency,
          reference,
          callback_url: callbackUrl,
          metadata: {
            slug,
            orderNumber: orderNum,
            customerName: input.customerName,
            customerPhone: input.customerPhone || "",
            orderAmount,
            customerFeeShare: feeSplit.customerFeeShare,
            sellerFeeShare: feeSplit.sellerFeeShare,
          },
          ...buildPaystackSubaccountFields({
            subaccountCode,
            chargeAmountNaira: feeSplit.checkoutAmount,
            platformFeeNaira: feeSplit.platformFee,
          }),
        };

        const psRes = await fetch("https://api.paystack.co/transaction/initialize", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${paystackKey}`,
            "content-type": "application/json",
          },
          body: JSON.stringify(psBody),
        });
        const psJson = (await psRes.json()) as {
          status?: boolean;
          data?: { authorization_url?: string };
        };
        if (psRes.ok && psJson.status && psJson.data?.authorization_url) {
          paymentUrl = psJson.data.authorization_url;
          const nowIso = new Date().toISOString();
          const pendingId = `rem_${crypto.randomUUID()}`;
          await addPendingOrder({
            id: pendingId,
            slug,
            userId: user.id,
            orderNumber: orderNum,
            customerName: input.customerName,
            customerPhone: input.customerPhone || "",
            deliveryAddress: "",
            itemsSummary: input.itemsSummary || `Order #${orderNum}`,
            total: orderAmount,
            status: "awaiting",
            channel: "Reminder · Paystack",
            paymentReference: reference,
            paymentUrl,
            createdAt: nowIso,
            syncedToSupabase: true,
          });
          await updateTenantPaymentsWorkspace(user.id, (cur) => ({
            ...cur,
            transactions: {
              ...cur.transactions,
              [`ref:${pendingId}`]: {
                key: `ref:${pendingId}`,
                orderNumber: orderNum,
                customerName: input.customerName,
                customerPhone: input.customerPhone || "",
                customerEmail: "",
                channel: "WhatsApp · Paystack",
                itemsSummary: input.itemsSummary || `Order #${orderNum}`,
                orderAmount,
                platformFee: feeSplit.platformFee,
                providerFee: feeSplit.providerFee,
                customerFeeShare: feeSplit.customerFeeShare,
                sellerFeeShare: feeSplit.sellerFeeShare,
                checkoutAmount: feeSplit.checkoutAmount,
                netSettlement: feeSplit.netSettlement,
                subaccountCode,
                reference,
                paymentUrl: paymentUrl ?? "",
                expiresAt,
                amountPaid: 0,
                status: "awaiting",
                paystackStatus: "pending",
                paystackChannel: "",
                receiptSent: false,
                receiptMessage: "",
                receiptChannel: "",
                nudgeDraft: "",
                settlementStatus: "pending",
                settlementBatchId: "",
                refundStatus: "none",
                refundAmount: 0,
                refundReference: "",
                refundReason: "",
                createdAt: nowIso,
                updatedAt: nowIso,
              },
            },
          }));
        }
      } catch {
        // Non-fatal: still build WhatsApp reminder message without Paystack link
      }
    }

    if (paymentUrl && !finalMessage.includes(paymentUrl)) {
      finalMessage = `${finalMessage}\n\nPay online here: ${paymentUrl}`;
    }
  }

  const waSend = await sendWhatsAppCloudTextForUser(
    user.id,
    input.customerPhone ?? "",
    finalMessage,
  );
  if (waSend.blocked) {
    return jsonResponse(
      {
        ok: false,
        sentViaCloudApi: false,
        error: waSend.error,
        code: waSend.code,
        missingPermissions: waSend.missingPermissions,
        declinedPermissions: waSend.declinedPermissions,
        reconnectUrl: waSend.reconnectUrl,
      },
      403,
    );
  }
  const whatsappUrl = waSend.waDigits
    ? `https://wa.me/${waSend.waDigits}?text=${encodeURIComponent(finalMessage)}`
    : null;

  return jsonResponse({
    ok: true,
    sentViaCloudApi: waSend.sent,
    cloudApiConfigured: waSend.cloudApiConfigured,
    ...(waSend.error ? { cloudApiError: waSend.error } : {}),
    ...(waSend.code ? { code: waSend.code } : {}),
    ...(waSend.missingPermissions ? { missingPermissions: waSend.missingPermissions } : {}),
    ...(waSend.reconnectUrl ? { reconnectUrl: waSend.reconnectUrl } : {}),
    whatsappUrl,
    finalMessage,
    paymentUrl,
  });
}

export async function handleSendWhatsAppTemplate(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON payload." }, 400);
  }

  const parsed = SendWhatsAppTemplateBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse(
      { error: parsed.error.issues[0]?.message || "Invalid WhatsApp template dispatch request." },
      400,
    );
  }

  const d = parsed.data;
  const db = getUserScopedSupabaseClient(request);
  const res = await sendMerchantWhatsAppTemplate(user.id, {
    templateId: d.templateId,
    templateName: d.templateName,
    language: d.language,
    recipientPhone: d.recipientPhone,
    customerName: d.customerName,
    customerId: d.customerId,
    customerIdentityId: d.customerIdentityId,
    conversationId: d.conversationId,
    orderId: d.orderId,
    orderNumber: d.orderNumber,
    paymentKey: d.paymentKey,
    followUpId: d.followUpId,
    variables: d.variables,
    contextSource: d.contextSource,
    contextPurpose: d.contextPurpose,
    idempotencyKey: d.idempotencyKey,
    db,
  });

  if (!res.ok) {
    return jsonResponse(
      {
        ok: false,
        error: res.error,
        code: res.code,
        dispatch: res.dispatch ?? null,
        missingPermissions: res.missingPermissions,
        declinedPermissions: res.declinedPermissions,
        reconnectUrl: res.reconnectUrl,
      },
      res.httpStatus,
    );
  }

  return jsonResponse({
    ok: true,
    wabaMessageId: res.wabaMessageId,
    dispatch: res.dispatch,
    rendered: res.rendered,
  });
}

export async function handleListWhatsAppDispatches(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  const url = new URL(request.url);
  const orderId = url.searchParams.get("orderId")?.trim();
  const paymentKey = url.searchParams.get("paymentKey")?.trim();
  const conversationId = url.searchParams.get("conversationId")?.trim();
  const followUpId = url.searchParams.get("followUpId")?.trim();

  const settings = await getTenantSettingsWorkspace(user.id);
  const all = settings.whatsappDispatches ?? [];
  const filtered = all.filter((d) => {
    if (orderId && d.orderId !== orderId) return false;
    if (paymentKey && d.paymentKey !== paymentKey) return false;
    if (conversationId && d.conversationId !== conversationId) return false;
    if (followUpId && d.followUpId !== followUpId) return false;
    return true;
  });

  return jsonResponse({
    dispatches: filtered,
    templates: settings.templates,
  });
}

export async function handleCheckWhatsAppWindow(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  const url = new URL(request.url);
  const phone = url.searchParams.get("phone")?.trim() || undefined;
  const conversationId = url.searchParams.get("conversationId")?.trim() || undefined;
  const customerName = url.searchParams.get("customerName")?.trim() || undefined;
  const customerId = url.searchParams.get("customerId")?.trim() || undefined;

  const db = getUserScopedSupabaseClient(request);
  const [credRes, lastInboundAt, utilityConsent, marketingConsent] = await Promise.all([
    resolveAuthorizedMerchantWhatsAppCredentials(user.id, { requireMessagingCapability: false }),
    resolveLatestWhatsAppInboundAt({
      userId: user.id,
      db,
      conversationId,
      customerPhone: phone,
      customerName,
    }),
    checkWhatsAppConsentEligibility({
      userId: user.id,
      customerPhone: phone,
      customerName,
      customerId,
      category: "UTILITY",
    }),
    checkWhatsAppConsentEligibility({
      userId: user.id,
      customerPhone: phone,
      customerName,
      customerId,
      category: "MARKETING",
    }),
  ]);

  const window = evaluateWhatsApp24hWindow(lastInboundAt);
  const withdrawn =
    (!utilityConsent.allowed && utilityConsent.code === "WHATSAPP_CONSENT_WITHDRAWN") ||
    (!marketingConsent.allowed && marketingConsent.code === "WHATSAPP_CONSENT_WITHDRAWN");

  return jsonResponse({
    cloudApiConfigured: credRes.ok,
    window,
    consent: {
      withdrawn,
      utilityAllowed: utilityConsent.allowed,
      marketingAllowed: marketingConsent.allowed,
      reason: !utilityConsent.allowed
        ? utilityConsent.error
        : !marketingConsent.allowed
          ? marketingConsent.error
          : undefined,
    },
  });
}

export async function handleGetInboxWorkspace(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  const [workspace, channels] = await Promise.all([
    getTenantInboxWorkspace(user.id),
    buildPublicChannelsStatus(user.id),
  ]);
  return jsonResponse({ workspace, channels });
}

export async function handleSaveThreadMeta(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON payload." }, 400);
  }

  const parsed = ThreadMetaSchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse({ error: parsed.error.issues[0]?.message || "Invalid thread data." }, 400);
  }

  const d = parsed.data;
  if (d.customerIdentityId) {
    const identity = await getTenantCustomerIdentityById(user.id, d.customerIdentityId);
    if (!identity) {
      return jsonResponse({ error: "Customer identity not found in your workspace." }, 404);
    }
    await bindConversationCustomerIdentity({
      userId: user.id,
      conversationId: d.conversationId,
      identity,
    });
  }
  const updated = await updateTenantThreadMeta(user.id, d.conversationId, {
    ...(d.internalNote !== undefined ? { internalNote: d.internalNote } : {}),
    ...(d.assignedToId !== undefined ? { assignedToId: d.assignedToId || undefined } : {}),
    ...(d.statusLabel !== undefined ? { statusLabel: d.statusLabel } : {}),
  });
  return jsonResponse({ threadMeta: updated });
}

export async function handleSaveQuickReplies(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON payload." }, 400);
  }

  const parsed = QuickRepliesSaveSchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse({ error: "Invalid quick replies." }, 400);
  }

  const saved = await saveTenantQuickReplies(user.id, parsed.data.quickReplies);
  return jsonResponse({ quickReplies: saved });
}

export async function handleSaveStaffTeam(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON payload." }, 400);
  }

  const parsed = StaffSaveSchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse({ error: "Invalid team list." }, 400);
  }

  const saved = await saveTenantStaff(user.id, parsed.data.staff);
  return jsonResponse({ staff: saved });
}

export async function handleSuggestReply(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  const globalSettings = await getPlatformGlobalSettings();
  if (globalSettings.pauseAiAutoReplies) {
    return jsonResponse(
      { error: "AI reply suggestions are temporarily paused by platform operations." },
      503,
    );
  }

  if (!(await checkRateLimit(`suggest:${user.id}`, 15, 60_000))) {
    return jsonResponse({ error: "Too many AI draft requests. Wait a moment and try again." }, 429);
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON payload." }, 400);
  }

  const parsed = SuggestReplySchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse({ error: "Invalid suggestion request." }, 400);
  }

  const apiKey = process.env["GEMINI_API_KEY"];
  if (!apiKey) {
    return jsonResponse(
      {
        error:
          "GEMINI_API_KEY is not configured. Add GEMINI_API_KEY in Settings > Secrets to generate reply drafts with AI, or use your Saved Quick Replies below.",
      },
      503,
    );
  }

  const [storefront, profile, catalogWs, settingsWs] = await Promise.all([
    getStorefrontByUserId(user.id),
    lookupProfileByUserIdFromSupabasePostgres(user.id),
    getTenantCatalogWorkspace(user.id),
    getTenantSettingsWorkspace(user.id),
  ]);

  const bizName = storefront?.businessName || profile?.businessName || "Oja Shop";
  const catalogProducts = Object.values(catalogWs.products);
  const { catalogText, deliveryText } =
    catalogProducts.length > 0
      ? formatCatalogContextForAi(catalogProducts, settingsWs.businessProfile.deliveryAreas)
      : {
          catalogText:
            (storefront?.products ?? [])
              .filter((p) => p.visible)
              .slice(0, 16)
              .map((p) => `- ${p.name}: ${formatNaira(p.price)}`)
              .join("\n") || "General retail products",
          deliveryText:
            settingsWs.businessProfile.deliveryAreas
              .slice(0, 12)
              .map((d) => `- ${d.zone}: ${formatNaira(d.fee)} (${d.eta})`)
              .join("\n") || "No delivery fees configured yet.",
        };

  const convoText = parsed.data.recentMessages
    .slice(-8)
    .map((m) => `${m.sender === "customer" ? parsed.data.customerName : bizName}: ${m.body}`)
    .join("\n");

  try {
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { "User-Agent": "aistudio-build" } },
    });

    const response = await ai.models.generateContent({
      model: "gemini-4-hydrogen",
      contents: `Business: ${bizName}
Channel: ${parsed.data.channel}
Customer: ${parsed.data.customerName}
Active Order Context: ${parsed.data.orderSummary || "None yet"}

Catalog Items, Variants & Prices:
${catalogText}

Delivery Fees by Area:
${deliveryText}

Recent conversation:
${convoText || "(New customer conversation)"}

Write ONE warm, concise reply from ${bizName} using ONLY the exact item names, variant prices, stock status, and delivery area fees listed above. Wait for seller approval — do not invent prices, tracking numbers, or bank accounts not listed.`,
      config: {
        systemInstruction:
          "You draft concise, polite customer replies and accurate price quotes for Nigerian SME sellers on WhatsApp and Instagram. Use natural Nigerian English, Naira (₦) formatting for any amounts, quote exact Catalog prices and delivery fees when asked, and keep replies under 75 words.",
      },
    });

    const draftText = response.text?.trim();
    if (!draftText) {
      return jsonResponse({ error: "AI returned an empty draft. Please try again." }, 502);
    }

    const suggestion = {
      id: `sug_${crypto.randomUUID().slice(0, 10)}`,
      conversationId: parsed.data.conversationId,
      draft: draftText,
      createdAt: new Date().toISOString(),
      source: "ai" as const,
      status: "pending" as const,
    };

    await saveTenantSuggestedReply(user.id, parsed.data.conversationId, suggestion);
    return jsonResponse({ suggestion });
  } catch (err) {
    console.error("[inbox/suggest-reply]", err);
    return jsonResponse(
      {
        error:
          err instanceof Error
            ? `Could not draft reply: ${err.message}`
            : "Could not draft reply right now.",
      },
      502,
    );
  }
}

export async function handleResolveSuggestedReply(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON payload." }, 400);
  }

  const parsed = ResolveSuggestReplySchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse({ error: "Invalid suggestion action." }, 400);
  }

  await saveTenantSuggestedReply(user.id, parsed.data.conversationId, null);
  return jsonResponse({ ok: true });
}

export async function handleUploadInboxMedia(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  if (!(await checkRateLimit(`upload:${user.id}`, 20, 60_000))) {
    return jsonResponse({ error: "Upload limit reached. Please wait a moment." }, 429);
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON payload." }, 400);
  }

  const parsed = UploadMediaSchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse({ error: "Invalid media payload." }, 400);
  }

  const mime = normalizeMime(parsed.data.mimeType);
  const allowed = parsed.data.kind === "image" ? ALLOWED_IMAGE_MIMES : ALLOWED_AUDIO_MIMES;
  if (!allowed.has(mime)) {
    return jsonResponse({ error: `Unsupported ${parsed.data.kind} format (${mime}).` }, 400);
  }

  const base64Clean = parsed.data.base64Data.replace(/^data:[^;]+;base64,/, "");
  const bytes = Buffer.from(base64Clean, "base64");
  if (bytes.byteLength <= 0 || bytes.byteLength > MAX_MEDIA_BYTES) {
    return jsonResponse({ error: "Media file must be between 1 byte and 6 MB." }, 400);
  }

  const mediaId = `med_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
  await saveTenantInboxMedia({
    userId: user.id,
    mediaId,
    mimeType: mime,
    bytes,
  });

  const url = `/api/inbox/media/${mediaId}`;
  const token = serializeMediaToken({
    kind: parsed.data.kind,
    url,
    mimeType: mime,
    label: parsed.data.label || (parsed.data.kind === "image" ? "Photo" : "Voice note"),
  });

  return jsonResponse({ url, token, mimeType: mime });
}

export async function handleGetInboxMedia(request: Request, mediaId: string): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  const found = await readTenantInboxMedia(user.id, mediaId);
  if (!found) {
    return jsonResponse({ error: "Media not found." }, 404);
  }

  return new Response(new Uint8Array(found.bytes), {
    status: 200,
    headers: {
      "content-type": found.meta.mimeType,
      "content-length": String(found.bytes.byteLength),
      "cache-control": "private, max-age=3600",
      "x-content-type-options": "nosniff",
    },
  });
}
