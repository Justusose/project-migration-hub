// Extracted from api.server.ts — behaviour unchanged.
import { normalizeCustomerProvider } from "../../../lib/customer-identity";
import { formatCatalogContextForAi } from "../../../lib/catalog";
import { META_GRAPH_API_VERSION, buildMetaReconnectUrl, checkMetaCapabilityAccess, type MetaCapabilityId } from "../../../lib/meta-permissions";
import { computeSharedFeeSplit } from "../../../lib/payments-ledger";
import { formatNaira, serializeMediaToken, type InboxMessageDelivery, type InboxThreadMeta } from "../../../lib/storefront-types";
import { getEffectiveMerchantFeePolicy, getPlatformGlobalSettings } from "../../enterprise-store.server";
import { createInstagramAdapter, sendFacebookPageMessengerMessage } from "../../instagram-adapters.server";
import { recordMetaGraphErrorIntoSnapshot } from "../../meta-permissions.server";
import { recordMerchantSecurityNotification, requireMfaAssurance } from "../../mfa-assurance.server";
import { sendMerchantWhatsAppCloudMedia, sendMerchantWhatsAppCloudText, resolveAuthorizedMerchantWhatsAppCredentials } from "../../merchant-whatsapp.server";
import {
  addPendingOrder,
  appendInboxWhisperNote,
  bindConversationCustomerIdentity,
  deleteInboxWhisperNote,
  getConnectedChannelAssetId,
  getNextOrderNumberForUser,
  getPendingOrderByNumber,
  getStorefrontByUserId,
  getTenantBusinessTikTok,
  getTenantCatalogWorkspace,
  getTenantChannels,
  getTenantCustomerIdentityById,
  getTenantInboxWorkspace,
  getTenantSettingsWorkspace,
  readTenantInboxMedia,
  recordInboxMessageDelivery,
  resolveTenantExternalContact,
  saveTenantInboxMedia,
  saveTenantQuickReplies,
  saveTenantStaff,
  saveTenantSuggestedReply,
  updateTenantPaymentsWorkspace,
  updateTenantThreadMeta,
  upsertTenantChannels,
} from "../../storefront-store.server";
import { sendTikTokBusinessDirectMessage } from "../../tiktok.server";
import { syncSocialInboxReplies } from "../../social-inbox-sync.server";
import crypto from "node:crypto";
import { GoogleGenAI } from "@google/genai";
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
import { issueInboxMediaToken, verifyInboxMediaToken } from "./media-token";
import {
  SendWhatsAppBodySchema,
  SendWhatsAppTemplateBodySchema,
  ThreadMetaSchema,
  QuickRepliesSaveSchema,
  StaffSaveSchema,
  SuggestReplySchema,
  ResolveSuggestReplySchema,
  UploadMediaSchema,
  InboxSendSchema,
  InboxRetrySchema,
  InboxWhisperSchema,
  InboxLinkCustomerSchema,
  InboxNewChatSchema,
} from "./schemas";
import { evaluateOutboundMediaCompatibility, extractInboxMediaRefs } from "./service";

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
  if (!db) return jsonResponse({ error: "Database unavailable." }, 503);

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
    const paystackOutcome = await createPaystackReminderLink({
      userId: user.id,
      request,
      amount: input.amount,
      customerName: input.customerName,
      customerPhone: input.customerPhone || "",
      orderNumber: input.orderNumber,
      itemsSummary: input.itemsSummary,
      channelLabel: "WhatsApp · Paystack",
    });
    if (!paystackOutcome.ok) return paystackOutcome.response;
    paymentUrl = paystackOutcome.paymentUrl;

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
  if (!db) return jsonResponse({ error: "Database unavailable." }, 503);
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
  if (!db) return jsonResponse({ error: "Database unavailable." }, 503);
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

  const mfa = await requireMfaAssurance(request, {
    action: "role_management",
    targetUserId: user.id,
    isImpersonated: Boolean(user.impersonatedBy),
    allowImpersonation: false,
  });
  if (!mfa.ok) return mfa.response;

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
  await recordMerchantSecurityNotification({
    userId: user.id,
    kind: "role_changed",
    title: "Team roles updated",
    body: `Inbox team assignments were updated (${saved.length} ${saved.length === 1 ? "member" : "members"}).`,
    metadata: { staffCount: saved.length },
  }).catch(() => undefined);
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
      { error: "Could not draft reply right now. Please try again." },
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

async function createPaystackReminderLink(params: {
  userId: string;
  request: Request;
  amount: number;
  customerName: string;
  customerPhone: string;
  orderNumber?: number | undefined;
  itemsSummary?: string | undefined;
  channelLabel?: string | undefined;
}): Promise<{ ok: true; paymentUrl: string | null } | { ok: false; response: Response }> {
  const orderAmount = Math.round(params.amount);
  if (!Number.isFinite(orderAmount) || orderAmount <= 0) {
    return { ok: true, paymentUrl: null };
  }
  const paystackKey = process.env["PAYSTACK_SECRET_KEY"]?.trim();
  const payoutCheck = await requireVerifiedPayoutDestination(params.userId);
  if (!payoutCheck.ok) return { ok: false, response: payoutCheck.response };

  const existingOrder = params.orderNumber
    ? await getPendingOrderByNumber(params.userId, params.orderNumber)
    : null;
  if (
    existingOrder?.paymentUrl &&
    existingOrder.status === "awaiting" &&
    existingOrder.total === orderAmount
  ) {
    return { ok: true, paymentUrl: existingOrder.paymentUrl };
  }
  if (!paystackKey) {
    return { ok: true, paymentUrl: null };
  }

  let paymentUrl: string | null = null;
  const [storefront, , feePolicy] = await Promise.all([
    getStorefrontByUserId(params.userId),
    getTenantSettingsWorkspace(params.userId),
    getEffectiveMerchantFeePolicy(params.userId),
  ]);
  const slug = storefront?.slug || "shop";
  const orderNum = params.orderNumber ?? (await getNextOrderNumberForUser(params.userId));
  const reference = `OJA-${orderNum}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
  const pendingId = `rem_${crypto.randomUUID()}`;
  const reqUrl = new URL(params.request.url);
  const callbackUrl = storefront?.published
    ? `${reqUrl.origin}/shop/${encodeURIComponent(slug)}?reference=${encodeURIComponent(reference)}`
    : `${reqUrl.origin}/payments?reference=${encodeURIComponent(reference)}`;

  const feeSplit = computeSharedFeeSplit(orderAmount, feePolicy.feePercent);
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
        userId: params.userId,
        orderKey: `ref:${pendingId}`,
        orderNumber: orderNum,
        customerName: params.customerName,
        customerPhone: params.customerPhone || "",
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
      await addPendingOrder({
        id: pendingId,
        slug,
        userId: params.userId,
        orderNumber: orderNum,
        customerName: params.customerName,
        customerPhone: params.customerPhone || "",
        deliveryAddress: "",
        itemsSummary: params.itemsSummary || `Order #${orderNum}`,
        total: orderAmount,
        status: "awaiting",
        channel: "Reminder · Paystack",
        paymentReference: reference,
        paymentUrl,
        createdAt: nowIso,
        syncedToSupabase: true,
      });
      await updateTenantPaymentsWorkspace(params.userId, (cur) => ({
        ...cur,
        transactions: {
          ...cur.transactions,
          [`ref:${pendingId}`]: {
            key: `ref:${pendingId}`,
            orderNumber: orderNum,
            customerName: params.customerName,
            customerPhone: params.customerPhone || "",
            customerEmail: "",
            channel: params.channelLabel || "WhatsApp · Paystack",
            itemsSummary: params.itemsSummary || `Order #${orderNum}`,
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
    // Non-fatal: still allow sending message cleanly even if Paystack is unreachable
  }

  return { ok: true, paymentUrl };
}

type InboxChannelName = "WhatsApp" | "Instagram" | "Facebook" | "TikTok" | "Website";

function normalizeInboxChannelName(raw: string | null | undefined): InboxChannelName {
  if (raw === "WhatsApp" || raw === "Instagram" || raw === "Facebook" || raw === "TikTok") {
    return raw;
  }
  return "Website";
}

function resolvePublicMediaOrigin(request: Request): string | null {
  const candidates = [process.env["APP_URL"]?.trim(), new URL(request.url).origin];
  for (const raw of candidates) {
    if (!raw) continue;
    try {
      const parsed = new URL(raw);
      const host = parsed.hostname.toLowerCase();
      if (
        parsed.protocol === "https:" &&
        host !== "localhost" &&
        host !== "127.0.0.1" &&
        host !== "0.0.0.0"
      ) {
        return parsed.origin;
      }
    } catch {
      // Try next origin candidate
    }
  }
  return null;
}

async function precheckWhatsAppOutbound(params: {
  userId: string;
  db: NonNullable<ReturnType<typeof getUserScopedSupabaseClient>>;
  conversationId: string;
  customerPhone?: string | undefined;
  customerName: string;
  customerId?: string | undefined;
}): Promise<{ ok: true } | { ok: false; response: Response }> {
  const credCheck = await resolveAuthorizedMerchantWhatsAppCredentials(params.userId, {
    requireMessagingCapability: true,
  });
  if (!credCheck.ok && credCheck.blocked) {
    return {
      ok: false,
      response: jsonResponse(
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
      ),
    };
  }
  if (!credCheck.ok) {
    // Easy Link (wa.me) mode or not yet configured on Cloud API: allow saving + building wa.me link
    return { ok: true };
  }

  const consentCheck = await checkWhatsAppConsentEligibility({
    userId: params.userId,
    customerPhone: params.customerPhone,
    customerName: params.customerName,
    customerId: params.customerId,
    category: "UTILITY",
  });
  if (!consentCheck.allowed && consentCheck.code === "WHATSAPP_CONSENT_WITHDRAWN") {
    return {
      ok: false,
      response: jsonResponse(
        {
          ok: false,
          sentViaCloudApi: false,
          cloudApiConfigured: true,
          code: consentCheck.code,
          error: consentCheck.error,
        },
        403,
      ),
    };
  }

  const windowCheck = await enforceWhatsApp24hWindowForText({
    userId: params.userId,
    db: params.db,
    conversationId: params.conversationId,
    customerPhone: params.customerPhone,
    customerName: params.customerName,
  });
  if (!windowCheck.ok) {
    return {
      ok: false,
      response: jsonResponse(
        {
          ok: false,
          sentViaCloudApi: false,
          cloudApiConfigured: true,
          code: windowCheck.code,
          error: windowCheck.error,
          window: windowCheck.window,
        },
        409,
      ),
    };
  }

  return { ok: true };
}

async function resolveConversationPhoneFallback(params: {
  db: NonNullable<ReturnType<typeof getUserScopedSupabaseClient>>;
  userId: string;
  explicitPhone?: string | undefined;
  customerId?: string | undefined;
  customerName: string;
  threadMeta?: InboxThreadMeta | undefined;
}): Promise<{ phone: string; customerId?: string | undefined }> {
  let phone = (params.explicitPhone || "").trim();
  let customerId = params.customerId || params.threadMeta?.customerId;

  if (customerId) {
    const { data } = await params.db
      .from("customers")
      .select("id,phone")
      .eq("id", customerId)
      .eq("user_id", params.userId)
      .maybeSingle();
    if (data?.phone && !phone) phone = data.phone;
  } else if (params.customerName.trim()) {
    const { data } = await params.db
      .from("customers")
      .select("id,phone")
      .eq("user_id", params.userId)
      .ilike("name", params.customerName.trim())
      .limit(2);
    if (data && data.length === 1 && data[0]) {
      customerId = data[0].id;
      if (!phone && data[0].phone) phone = data[0].phone;
    }
  }

  if (!phone && params.threadMeta?.provider === "whatsapp" && params.threadMeta.externalCustomerId) {
    const rawExt = params.threadMeta.externalCustomerId.replace(/\D/g, "");
    if (rawExt.length >= 7) phone = `+${rawExt}`;
  }

  return { phone, ...(customerId ? { customerId } : {}) };
}

interface OutboundDispatchResult {
  ok: boolean;
  provider: "whatsapp" | "instagram" | "facebook" | "tiktok" | "website";
  deliveryStatus: InboxMessageDelivery["status"];
  providerMessageId?: string | undefined;
  errorCode?: string | undefined;
  errorMessage?: string | undefined;
  reconnectChannel?: "whatsapp" | "instagram" | "facebook" | "tiktok" | undefined;
  reconnectUrl?: string | undefined;
  whatsappUrl?: string | null | undefined;
  retryText: string;
}

async function dispatchInboxExternalMessage(params: {
  userId: string;
  request: Request;
  channel: InboxChannelName;
  conversationId: string;
  customerName: string;
  customerPhone: string;
  customerIdentityId?: string | undefined;
  body: string;
  plainText?: string | undefined;
}): Promise<OutboundDispatchResult> {
  const provider = normalizeCustomerProvider(params.channel);
  const extracted = extractInboxMediaRefs(params.body);
  const textToSend = (params.plainText?.trim() || extracted.text || "").trim();
  const retryText = textToSend || (extracted.media[0]?.label ? `[${extracted.media[0].label}]` : "");
  const tenantCh = await getTenantChannels(params.userId);

  if (params.channel === "Website") {
    return {
      ok: true,
      provider: "website",
      deliveryStatus: "sent",
      retryText,
    };
  }

  if (params.channel === "WhatsApp") {
    const credCheck = await resolveAuthorizedMerchantWhatsAppCredentials(params.userId, {
      requireMessagingCapability: true,
    });
    if (!credCheck.ok) {
      const waDigits = params.customerPhone.replace(/\D/g, "");
      const waFormatted =
        waDigits.startsWith("0") && waDigits.length === 11
          ? `234${waDigits.slice(1)}`
          : waDigits;
      const fallbackText = textToSend || "Hello!";
      const whatsappUrl =
        waFormatted.length >= 7
          ? `https://wa.me/${waFormatted}?text=${encodeURIComponent(fallbackText)}`
          : null;

      if (credCheck.blocked || credCheck.code === "wa_credential_set_incomplete") {
        return {
          ok: false,
          provider: "whatsapp",
          deliveryStatus: "failed",
          errorCode: credCheck.code,
          errorMessage: credCheck.error || "WhatsApp Cloud API credentials need attention.",
          reconnectChannel: "whatsapp",
          reconnectUrl: credCheck.reconnectUrl,
          whatsappUrl,
          retryText,
        };
      }

      return {
        ok: true,
        provider: "whatsapp",
        deliveryStatus: "sent",
        whatsappUrl,
        retryText,
      };
    }

    let lastWamid: string | undefined;
    let usedCaptionForImage = false;

    for (let i = 0; i < extracted.media.length; i++) {
      const item = extracted.media[i]!;
      const compat = evaluateOutboundMediaCompatibility({
        channel: "WhatsApp",
        kind: item.kind,
        mimeType: item.mimeType,
      });
      if (!compat.supported) {
        return {
          ok: false,
          provider: "whatsapp",
          deliveryStatus: "failed",
          errorCode: "unsupported_media_mime",
          errorMessage: compat.reason || "Unsupported WhatsApp media format.",
          retryText,
        };
      }
      if (!item.mediaId) {
        return {
          ok: false,
          provider: "whatsapp",
          deliveryStatus: "failed",
          errorCode: "media_not_hosted",
          errorMessage: "Re-attach this photo or voice note from your device to upload to WhatsApp.",
          retryText,
        };
      }
      const stored = await readTenantInboxMedia(params.userId, item.mediaId);
      if (!stored) {
        return {
          ok: false,
          provider: "whatsapp",
          deliveryStatus: "failed",
          errorCode: "media_missing",
          errorMessage: "Attachment could not be loaded from storage. Please attach and send again.",
          retryText,
        };
      }

      const attachCaption =
        item.kind === "image" && i === extracted.media.length - 1 && textToSend.length > 0;
      const mediaRes = await sendMerchantWhatsAppCloudMedia({
        userId: params.userId,
        customerPhone: params.customerPhone,
        kind: item.kind,
        mimeType: stored.meta.mimeType || item.mimeType,
        bytes: stored.bytes,
        caption: attachCaption ? textToSend : undefined,
      });
      if (!mediaRes.sent) {
        return {
          ok: false,
          provider: "whatsapp",
          deliveryStatus: "failed",
          errorCode: mediaRes.code,
          errorMessage: mediaRes.error || "WhatsApp could not deliver this attachment.",
          ...(mediaRes.reconnectUrl ? { reconnectChannel: "whatsapp" as const, reconnectUrl: mediaRes.reconnectUrl } : {}),
          retryText,
        };
      }
      if (mediaRes.wabaMessageId) lastWamid = mediaRes.wabaMessageId;
      if (attachCaption) usedCaptionForImage = true;
    }

    if (textToSend && !usedCaptionForImage) {
      const textRes = await sendMerchantWhatsAppCloudText(
        params.userId,
        params.customerPhone,
        textToSend,
      );
      if (!textRes.sent) {
        return {
          ok: false,
          provider: "whatsapp",
          deliveryStatus: "failed",
          errorCode: textRes.code,
          errorMessage: textRes.error || "WhatsApp could not deliver this message.",
          ...(textRes.reconnectUrl ? { reconnectChannel: "whatsapp" as const, reconnectUrl: textRes.reconnectUrl } : {}),
          retryText,
        };
      }
      if (textRes.wabaMessageId) lastWamid = textRes.wabaMessageId;
    }

    return {
      ok: true,
      provider: "whatsapp",
      deliveryStatus: "sent",
      ...(lastWamid ? { providerMessageId: lastWamid } : {}),
      retryText,
    };
  }

  // Resolve social recipient ID for Instagram, Facebook, TikTok
  const resolution = await resolveTenantExternalContact({
    userId: params.userId,
    channelOrProvider: provider,
    assetId: getConnectedChannelAssetId(tenantCh, provider),
    customerIdentityId: params.customerIdentityId,
    conversationId: params.conversationId,
    customerName: params.customerName,
  });

  if (resolution.status === "ambiguous") {
    return {
      ok: false,
      provider,
      deliveryStatus: "failed",
      errorCode: resolution.code,
      errorMessage: resolution.reason,
      retryText,
    };
  }
  const recipientId = resolution.status === "resolved" ? resolution.recipientId : null;

  if (params.channel === "TikTok") {
    const bizTt = getTenantBusinessTikTok(tenantCh);
    if (!bizTt?.connected) {
      return {
        ok: false,
        provider: "tiktok",
        deliveryStatus: "failed",
        errorCode: "tiktok_disconnected",
        errorMessage: "Connect a TikTok Business account in Settings to send Business DMs.",
        reconnectChannel: "tiktok",
        retryText,
      };
    }
    if (extracted.media.length > 0 && !textToSend) {
      const compat = evaluateOutboundMediaCompatibility({
        channel: "TikTok",
        kind: extracted.media[0]!.kind,
        mimeType: extracted.media[0]!.mimeType,
      });
      return {
        ok: false,
        provider: "tiktok",
        deliveryStatus: "failed",
        errorCode: "tiktok_media_unsupported",
        errorMessage: compat.reason || "TikTok Business DM API only supports text replies.",
        retryText,
      };
    }
    if (bizTt.tokenDecryptFailed) {
      return {
        ok: false,
        provider: "tiktok",
        deliveryStatus: "failed",
        errorCode: "token_decrypt_failed",
        errorMessage:
          "Stored TikTok token could not be decrypted. Restore META_TOKEN_ENCRYPTION_KEY or reconnect TikTok.",
        reconnectChannel: "tiktok",
        retryText,
      };
    }
    const ttRes = await sendTikTokBusinessDirectMessage({
      channel: bizTt,
      recipientId: recipientId || undefined,
      text: textToSend,
    });
    if (ttRes.updatedChannel) {
      await upsertTenantChannels(params.userId, (cur) => ({
        ...cur,
        tiktokBusiness: ttRes.updatedChannel,
        ...(cur.tiktok?.accountType === "business" || cur.tiktok?.apiMode === "business_v1_3"
          ? { tiktok: ttRes.updatedChannel }
          : {}),
      }));
    }
    if (!ttRes.delivered) {
      return {
        ok: false,
        provider: "tiktok",
        deliveryStatus: "failed",
        errorCode: ttRes.errorCode || "tiktok_send_failed",
        errorMessage: ttRes.reason || "TikTok could not deliver this DM.",
        ...(ttRes.reconnectRequired ? { reconnectChannel: "tiktok" as const } : {}),
        retryText,
      };
    }
    return {
      ok: true,
      provider: "tiktok",
      deliveryStatus: "sent",
      ...(ttRes.providerMessageId ? { providerMessageId: ttRes.providerMessageId } : {}),
      retryText,
    };
  }

  if (params.channel === "Instagram") {
    const ig = tenantCh?.instagram;
    if (ig?.capabilitiesSnapshot) {
      const capId: MetaCapabilityId =
        ig.authProvider === "instagram_login" ? "ig_direct_messaging" : "ig_fb_messaging";
      const gate = checkMetaCapabilityAccess({
        snapshot: ig.capabilitiesSnapshot,
        channel: "instagram",
        capability: capId,
      });
      if (!gate.allowed) {
        return {
          ok: false,
          provider: "instagram",
          deliveryStatus: "failed",
          errorCode: gate.details.code,
          errorMessage: gate.details.error,
          reconnectChannel: "instagram",
          reconnectUrl: gate.details.reconnectUrl,
          retryText,
        };
      }
    }
    if (ig?.tokenDecryptFailed) {
      return {
        ok: false,
        provider: "instagram",
        deliveryStatus: "failed",
        errorCode: "token_decrypt_failed",
        errorMessage:
          "Stored Instagram token could not be decrypted. Restore META_TOKEN_ENCRYPTION_KEY or reconnect Instagram.",
        reconnectChannel: "instagram",
        retryText,
      };
    }
    if (!ig?.accessToken?.trim()) {
      return {
        ok: false,
        provider: "instagram",
        deliveryStatus: "failed",
        errorCode: "meta_channel_disconnected",
        errorMessage: "Connect your Instagram account in Settings to send automatic DMs.",
        reconnectChannel: "instagram",
        retryText,
      };
    }
    if (!recipientId) {
      return {
        ok: false,
        provider: "instagram",
        deliveryStatus: "failed",
        errorCode: "recipient_unlinked",
        errorMessage: `No Instagram sender ID is linked to ${params.customerName} yet.`,
        retryText,
      };
    }

    const adapter = createInstagramAdapter(ig);
    const binding = adapter.validateBinding();
    if (!binding.ok) {
      return {
        ok: false,
        provider: "instagram",
        deliveryStatus: "failed",
        errorCode: binding.code,
        errorMessage: binding.error,
        reconnectChannel: "instagram",
        retryText,
      };
    }

    let lastMsgId: string | undefined;
    if (extracted.media.length > 0) {
      const publicOrigin = resolvePublicMediaOrigin(params.request);
      if (!publicOrigin) {
        return {
          ok: false,
          provider: "instagram",
          deliveryStatus: "failed",
          errorCode: "public_https_required",
          errorMessage:
            "A public HTTPS domain (APP_URL) is required so Instagram servers can fetch attached photos/voice notes.",
          retryText,
        };
      }
      for (const item of extracted.media) {
        const compat = evaluateOutboundMediaCompatibility({
          channel: "Instagram",
          kind: item.kind,
          mimeType: item.mimeType,
        });
        if (!compat.supported) {
          return {
            ok: false,
            provider: "instagram",
            deliveryStatus: "failed",
            errorCode: "unsupported_media_mime",
            errorMessage: compat.reason || "Unsupported Instagram media format.",
            retryText,
          };
        }
        if (!item.mediaId) {
          return {
            ok: false,
            provider: "instagram",
            deliveryStatus: "failed",
            errorCode: "media_not_hosted",
            errorMessage: "Re-attach this media item before sending on Instagram.",
            retryText,
          };
        }
        const mediaToken = issueInboxMediaToken({ userId: params.userId, mediaId: item.mediaId });
        const mediaUrl = `${publicOrigin}/api/public/inbox-media/${encodeURIComponent(mediaToken)}`;
        const mediaSend = await adapter.sendDirectMessage({
          recipientId,
          mediaUrl,
          mediaKind: item.kind,
        });
        if (!mediaSend.ok) {
          if (mediaSend.graphError) {
            await recordMetaGraphErrorIntoSnapshot({
              userId: params.userId,
              channel: "instagram",
              error: mediaSend.graphError,
            });
          }
          return {
            ok: false,
            provider: "instagram",
            deliveryStatus: "failed",
            errorCode: mediaSend.code,
            errorMessage: mediaSend.remedialAction
              ? `${mediaSend.error || "Instagram could not send this attachment."} ${mediaSend.remedialAction}`
              : mediaSend.error || "Instagram could not send this attachment.",
            ...(mediaSend.reconnectUrl
              ? { reconnectChannel: "instagram" as const, reconnectUrl: mediaSend.reconnectUrl }
              : {}),
            retryText,
          };
        }
        if (mediaSend.messageId) lastMsgId = mediaSend.messageId;
      }
    }

    if (textToSend) {
      const textSend = await adapter.sendDirectMessage({ recipientId, text: textToSend });
      if (!textSend.ok) {
        if (textSend.graphError) {
          await recordMetaGraphErrorIntoSnapshot({
            userId: params.userId,
            channel: "instagram",
            error: textSend.graphError,
          });
        }
        return {
          ok: false,
          provider: "instagram",
          deliveryStatus: "failed",
          errorCode: textSend.code,
          errorMessage: textSend.remedialAction
            ? `${textSend.error || "Instagram API could not deliver this DM."} ${textSend.remedialAction}`
            : textSend.error || "Instagram API could not deliver this DM.",
          ...(textSend.reconnectUrl
            ? { reconnectChannel: "instagram" as const, reconnectUrl: textSend.reconnectUrl }
            : {}),
          retryText,
        };
      }
      if (textSend.messageId) lastMsgId = textSend.messageId;
    }

    return {
      ok: true,
      provider: "instagram",
      deliveryStatus: "sent",
      ...(lastMsgId ? { providerMessageId: lastMsgId } : {}),
      retryText,
    };
  }

  // Facebook Page Messenger
  const fb = tenantCh?.facebook;
  if (fb?.capabilitiesSnapshot) {
    const gate = checkMetaCapabilityAccess({
      snapshot: fb.capabilitiesSnapshot,
      channel: "facebook",
      capability: "fb_messaging",
    });
    if (!gate.allowed) {
      return {
        ok: false,
        provider: "facebook",
        deliveryStatus: "failed",
        errorCode: gate.details.code,
        errorMessage: gate.details.error,
        reconnectChannel: "facebook",
        reconnectUrl: gate.details.reconnectUrl,
        retryText,
      };
    }
  }
  if (fb?.tokenDecryptFailed) {
    return {
      ok: false,
      provider: "facebook",
      deliveryStatus: "failed",
      errorCode: "token_decrypt_failed",
      errorMessage:
        "Stored Facebook token could not be decrypted. Restore META_TOKEN_ENCRYPTION_KEY or reconnect Facebook.",
      reconnectChannel: "facebook",
      retryText,
    };
  }
  if (!fb?.accessToken?.trim() || !fb.pageId?.trim()) {
    return {
      ok: false,
      provider: "facebook",
      deliveryStatus: "failed",
      errorCode: "meta_channel_disconnected",
      errorMessage: "Connect your Facebook Page in Settings to send Messenger replies.",
      reconnectChannel: "facebook",
      retryText,
    };
  }
  if (!recipientId) {
    return {
      ok: false,
      provider: "facebook",
      deliveryStatus: "failed",
      errorCode: "recipient_unlinked",
      errorMessage: `No Facebook Messenger sender ID is linked to ${params.customerName} yet.`,
      retryText,
    };
  }

  let lastFbMsgId: string | undefined;
  if (extracted.media.length > 0) {
    const publicOrigin = resolvePublicMediaOrigin(params.request);
    if (!publicOrigin) {
      return {
        ok: false,
        provider: "facebook",
        deliveryStatus: "failed",
        errorCode: "public_https_required",
        errorMessage:
          "A public HTTPS domain (APP_URL) is required so Facebook Messenger can fetch attached photos/voice notes.",
        retryText,
      };
    }
    for (const item of extracted.media) {
      const compat = evaluateOutboundMediaCompatibility({
        channel: "Facebook",
        kind: item.kind,
        mimeType: item.mimeType,
      });
      if (!compat.supported) {
        return {
          ok: false,
          provider: "facebook",
          deliveryStatus: "failed",
          errorCode: "unsupported_media_mime",
          errorMessage: compat.reason || "Unsupported Facebook media format.",
          retryText,
        };
      }
      if (!item.mediaId) {
        return {
          ok: false,
          provider: "facebook",
          deliveryStatus: "failed",
          errorCode: "media_not_hosted",
          errorMessage: "Re-attach this media item before sending on Facebook Messenger.",
          retryText,
        };
      }
      const mediaToken = issueInboxMediaToken({ userId: params.userId, mediaId: item.mediaId });
      const mediaUrl = `${publicOrigin}/api/public/inbox-media/${encodeURIComponent(mediaToken)}`;
      const mediaSend = await sendFacebookPageMessengerMessage({
        pageId: fb.pageId,
        pageAccessToken: fb.accessToken,
        recipientId,
        mediaUrl,
        mediaKind: item.kind,
      });
      if (!mediaSend.ok) {
        if (mediaSend.graphError) {
          await recordMetaGraphErrorIntoSnapshot({
            userId: params.userId,
            channel: "facebook",
            error: mediaSend.graphError,
          });
        }
        return {
          ok: false,
          provider: "facebook",
          deliveryStatus: "failed",
          errorCode: mediaSend.code,
          errorMessage: mediaSend.error || "Facebook Messenger could not send this attachment.",
          ...(mediaSend.reconnectUrl
            ? { reconnectChannel: "facebook" as const, reconnectUrl: mediaSend.reconnectUrl }
            : {}),
          retryText,
        };
      }
      if (mediaSend.messageId) lastFbMsgId = mediaSend.messageId;
    }
  }

  if (textToSend) {
    const textSend = await sendFacebookPageMessengerMessage({
      pageId: fb.pageId,
      pageAccessToken: fb.accessToken,
      recipientId,
      text: textToSend,
    });
    if (!textSend.ok) {
      if (textSend.graphError) {
        await recordMetaGraphErrorIntoSnapshot({
          userId: params.userId,
          channel: "facebook",
          error: textSend.graphError,
        });
      }
      return {
        ok: false,
        provider: "facebook",
        deliveryStatus: "failed",
        errorCode: textSend.code,
        errorMessage: textSend.error || "Facebook Messenger API could not deliver this message.",
        ...(textSend.reconnectUrl
          ? { reconnectChannel: "facebook" as const, reconnectUrl: textSend.reconnectUrl }
          : {}),
        retryText,
      };
    }
    if (textSend.messageId) lastFbMsgId = textSend.messageId;
  }

  return {
    ok: true,
    provider: "facebook",
    deliveryStatus: "sent",
    ...(lastFbMsgId ? { providerMessageId: lastFbMsgId } : {}),
    retryText,
  };
}

export async function handlePublicInboxMedia(token: string): Promise<Response> {
  const verified = verifyInboxMediaToken(token);
  if (!verified.ok) {
    return jsonResponse(
      { error: verified.reason === "expired" ? "Media link expired." : "Invalid media token." },
      verified.reason === "expired" ? 410 : 401,
    );
  }
  const found = await readTenantInboxMedia(verified.payload.u, verified.payload.m);
  if (!found) {
    return jsonResponse({ error: "Media not found." }, 404);
  }
  return new Response(new Uint8Array(found.bytes), {
    status: 200,
    headers: {
      "content-type": found.meta.mimeType,
      "content-length": String(found.bytes.byteLength),
      "cache-control": "private, max-age=300",
      "x-content-type-options": "nosniff",
    },
  });
}

export async function handleInboxSend(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON payload." }, 400);
  }

  const parsed = InboxSendSchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse({ error: parsed.error.issues[0]?.message || "Invalid message payload." }, 400);
  }

  const d = parsed.data;
  const db = getUserScopedSupabaseClient(request);
  if (!db) return jsonResponse({ error: "Database unavailable." }, 503);
  const { data: convo, error: convoErr } = await db
    .from("conversations")
    .select("id,customer_name,channel,mode")
    .eq("id", d.conversationId)
    .eq("user_id", user.id)
    .maybeSingle();

  if (convoErr || !convo) {
    return jsonResponse({ error: "Conversation not found." }, 404);
  }

  const ws = await getTenantInboxWorkspace(user.id);
  const existingThreadMeta = ws.threadMeta[convo.id];
  const channel = normalizeInboxChannelName(convo.channel);

  const phoneResolution = await resolveConversationPhoneFallback({
    db,
    userId: user.id,
    explicitPhone: d.customerPhone,
    customerId: d.customerId,
    customerName: convo.customer_name,
    threadMeta: existingThreadMeta,
  });

  // Pre-validate WhatsApp Cloud API consent and 24h service window BEFORE inserting into timeline
  if (d.sender === "you" && channel === "WhatsApp") {
    const waPrecheck = await precheckWhatsAppOutbound({
      userId: user.id,
      db,
      conversationId: convo.id,
      customerPhone: phoneResolution.phone,
      customerName: convo.customer_name,
      customerId: phoneResolution.customerId,
    });
    if (!waPrecheck.ok) {
      return waPrecheck.response;
    }
  }

  let bodyToStore = d.body;
  let plainTextToSend = d.plainText?.trim() || "";
  let paymentUrl: string | null = null;

  if (d.sender === "you" && d.attachPaystackLink && d.amount && d.amount > 0) {
    const paystackOutcome = await createPaystackReminderLink({
      userId: user.id,
      request,
      amount: d.amount,
      customerName: convo.customer_name,
      customerPhone: phoneResolution.phone,
      orderNumber: d.orderNumber,
      itemsSummary: d.itemsSummary,
      channelLabel: `${channel} · Paystack`,
    });
    if (!paystackOutcome.ok) return paystackOutcome.response;
    paymentUrl = paystackOutcome.paymentUrl;

    if (paymentUrl) {
      if (!bodyToStore.includes(paymentUrl)) {
        bodyToStore = `${bodyToStore}\n\nPay online here: ${paymentUrl}`;
      }
      if (plainTextToSend && !plainTextToSend.includes(paymentUrl)) {
        plainTextToSend = `${plainTextToSend}\n\nPay online here: ${paymentUrl}`;
      }
    }
  }

  const nowIso = new Date().toISOString();
  const { data: insertedMsg, error: msgErr } = await db
    .from("messages")
    .insert({
      conversation_id: convo.id,
      user_id: user.id,
      sender: d.sender,
      body: bodyToStore,
    })
    .select("id,conversation_id,user_id,sender,body,created_at")
    .single();

  if (msgErr || !insertedMsg) {
    return jsonResponse({ error: "Could not save message." }, 500);
  }

  await db
    .from("conversations")
    .update({
      mode: d.sender === "you" ? "oja" : "you",
      updated_at: nowIso,
    })
    .eq("id", convo.id)
    .eq("user_id", user.id);

  if (d.sender === "customer") {
    const updatedMeta = await updateTenantThreadMeta(user.id, convo.id, {
      lastCustomerMessageAt: nowIso,
      statusLabel: "needs_action",
      ...(phoneResolution.customerId && !existingThreadMeta?.customerId
        ? { customerId: phoneResolution.customerId }
        : {}),
    });
    return jsonResponse({
      ok: true,
      message: insertedMsg,
      threadMeta: updatedMeta,
    });
  }

  const dispatch = await dispatchInboxExternalMessage({
    userId: user.id,
    request,
    channel,
    conversationId: convo.id,
    customerName: convo.customer_name,
    customerPhone: phoneResolution.phone,
    customerIdentityId: d.customerIdentityId || existingThreadMeta?.customerIdentityId,
    body: bodyToStore,
    plainText: plainTextToSend || undefined,
  });

  const delivery: InboxMessageDelivery = {
    messageId: insertedMsg.id,
    conversationId: convo.id,
    status: dispatch.deliveryStatus,
    provider: dispatch.provider,
    ...(dispatch.providerMessageId ? { providerMessageId: dispatch.providerMessageId } : {}),
    ...(dispatch.errorCode ? { errorCode: dispatch.errorCode } : {}),
    ...(dispatch.errorMessage ? { errorMessage: dispatch.errorMessage } : {}),
    ...(dispatch.reconnectChannel ? { reconnectChannel: dispatch.reconnectChannel } : {}),
    ...(dispatch.retryText ? { retryText: dispatch.retryText } : {}),
    attemptCount: 1,
    ...(dispatch.ok ? { sentAt: nowIso } : {}),
    updatedAt: nowIso,
  };

  const updatedMeta = await recordInboxMessageDelivery(user.id, convo.id, delivery, {
    ...(dispatch.ok ? { statusLabel: "waiting_customer" } : {}),
    ...(phoneResolution.customerId && !existingThreadMeta?.customerId
      ? { customerId: phoneResolution.customerId }
      : {}),
  });

  return jsonResponse({
    ok: true,
    message: insertedMsg,
    delivery,
    threadMeta: updatedMeta,
    ...(dispatch.whatsappUrl !== undefined ? { whatsappUrl: dispatch.whatsappUrl } : {}),
    ...(paymentUrl ? { paymentUrl } : {}),
    ...(!dispatch.ok && dispatch.errorMessage ? { replyError: dispatch.errorMessage } : {}),
    ...(dispatch.errorCode ? { replyCode: dispatch.errorCode } : {}),
    ...(dispatch.reconnectUrl ? { reconnectUrl: dispatch.reconnectUrl } : {}),
  });
}

export async function handleInboxRetry(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON payload." }, 400);
  }

  const parsed = InboxRetrySchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse({ error: parsed.error.issues[0]?.message || "Invalid retry request." }, 400);
  }

  const d = parsed.data;
  const db = getUserScopedSupabaseClient(request);
  if (!db) return jsonResponse({ error: "Database unavailable." }, 503);
  const [{ data: convo }, { data: msg }] = await Promise.all([
    db
      .from("conversations")
      .select("id,customer_name,channel")
      .eq("id", d.conversationId)
      .eq("user_id", user.id)
      .maybeSingle(),
    db
      .from("messages")
      .select("id,conversation_id,sender,body,created_at")
      .eq("id", d.messageId)
      .eq("conversation_id", d.conversationId)
      .eq("user_id", user.id)
      .maybeSingle(),
  ]);

  if (!convo || !msg) {
    return jsonResponse({ error: "Message or conversation not found." }, 404);
  }
  if (msg.sender !== "you") {
    return jsonResponse({ error: "Only outbound seller messages can be retried." }, 400);
  }

  const ws = await getTenantInboxWorkspace(user.id);
  const threadMeta = ws.threadMeta[convo.id];
  const existingDelivery = threadMeta?.messageDeliveries?.[msg.id];
  if (existingDelivery && (existingDelivery.status === "delivered" || existingDelivery.status === "read")) {
    return jsonResponse({
      ok: true,
      delivery: existingDelivery,
      threadMeta,
    });
  }

  const channel = normalizeInboxChannelName(convo.channel);
  const phoneResolution = await resolveConversationPhoneFallback({
    db,
    userId: user.id,
    customerId: threadMeta?.customerId,
    customerName: convo.customer_name,
    threadMeta,
  });

  if (channel === "WhatsApp") {
    const waPrecheck = await precheckWhatsAppOutbound({
      userId: user.id,
      db,
      conversationId: convo.id,
      customerPhone: phoneResolution.phone,
      customerName: convo.customer_name,
      customerId: phoneResolution.customerId,
    });
    if (!waPrecheck.ok) {
      return waPrecheck.response;
    }
  }

  const dispatch = await dispatchInboxExternalMessage({
    userId: user.id,
    request,
    channel,
    conversationId: convo.id,
    customerName: convo.customer_name,
    customerPhone: phoneResolution.phone,
    customerIdentityId: threadMeta?.customerIdentityId,
    body: msg.body,
    plainText: existingDelivery?.retryText,
  });

  const nowIso = new Date().toISOString();
  const nextDelivery: InboxMessageDelivery = {
    messageId: msg.id,
    conversationId: convo.id,
    status: dispatch.deliveryStatus,
    provider: dispatch.provider,
    ...(dispatch.providerMessageId ? { providerMessageId: dispatch.providerMessageId } : {}),
    ...(dispatch.ok
      ? {
          sentAt: existingDelivery?.sentAt || nowIso,
        }
      : {
          ...(dispatch.errorCode ? { errorCode: dispatch.errorCode } : {}),
          ...(dispatch.errorMessage ? { errorMessage: dispatch.errorMessage } : {}),
          ...(dispatch.reconnectChannel ? { reconnectChannel: dispatch.reconnectChannel } : {}),
        }),
    ...(dispatch.retryText ? { retryText: dispatch.retryText } : {}),
    attemptCount: (existingDelivery?.attemptCount ?? 1) + 1,
    updatedAt: nowIso,
  };

  const updatedMeta = await recordInboxMessageDelivery(user.id, convo.id, nextDelivery, {
    ...(dispatch.ok ? { statusLabel: "waiting_customer" } : {}),
  });

  return jsonResponse({
    ok: true,
    delivery: nextDelivery,
    threadMeta: updatedMeta,
    ...(dispatch.whatsappUrl !== undefined ? { whatsappUrl: dispatch.whatsappUrl } : {}),
    ...(!dispatch.ok && dispatch.errorMessage ? { replyError: dispatch.errorMessage } : {}),
    ...(dispatch.reconnectUrl ? { reconnectUrl: dispatch.reconnectUrl } : {}),
  });
}

export async function handleInboxWhisper(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON payload." }, 400);
  }

  const parsed = InboxWhisperSchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse({ error: parsed.error.issues[0]?.message || "Invalid whisper note request." }, 400);
  }

  const d = parsed.data;
  const db = getUserScopedSupabaseClient(request);
  if (!db) return jsonResponse({ error: "Database unavailable." }, 503);
  const { data: convo } = await db
    .from("conversations")
    .select("id")
    .eq("id", d.conversationId)
    .eq("user_id", user.id)
    .maybeSingle();

  if (!convo) {
    return jsonResponse({ error: "Conversation not found." }, 404);
  }

  if (d.action === "delete") {
    const threadMeta = await deleteInboxWhisperNote(user.id, d.conversationId, d.noteId);
    return jsonResponse({ ok: true, threadMeta });
  }

  const authorLabel = user.email?.split("@")[0] || "Owner";
  const threadMeta = await appendInboxWhisperNote(user.id, d.conversationId, {
    id: `wh_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`,
    body: d.body,
    authorLabel,
    createdAt: new Date().toISOString(),
  });

  return jsonResponse({ ok: true, threadMeta });
}

export async function handleLinkInboxCustomer(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON payload." }, 400);
  }

  const parsed = InboxLinkCustomerSchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse({ error: parsed.error.issues[0]?.message || "Invalid customer link payload." }, 400);
  }

  const d = parsed.data;
  const db = getUserScopedSupabaseClient(request);
  if (!db) return jsonResponse({ error: "Database unavailable." }, 503);
  const { data: convo } = await db
    .from("conversations")
    .select("id")
    .eq("id", d.conversationId)
    .eq("user_id", user.id)
    .maybeSingle();
  if (!convo) {
    return jsonResponse({ error: "Conversation not found." }, 404);
  }

  if (d.customerId) {
    const { data: customer } = await db
      .from("customers")
      .select("id")
      .eq("id", d.customerId)
      .eq("user_id", user.id)
      .maybeSingle();
    if (!customer) {
      return jsonResponse({ error: "Selected customer not found." }, 404);
    }
  }

  const threadMeta = await updateTenantThreadMeta(user.id, d.conversationId, {
    customerId: d.customerId || undefined,
  });

  return jsonResponse({ ok: true, threadMeta });
}

export async function handleCreateNewInboxChat(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON payload." }, 400);
  }

  const parsed = InboxNewChatSchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse({ error: parsed.error.issues[0]?.message || "Invalid chat request." }, 400);
  }

  const d = parsed.data;
  const db = getUserScopedSupabaseClient(request);
  if (!db) return jsonResponse({ error: "Database unavailable." }, 503);
  let resolvedCustomerId = "";
  let customerName = d.customerName.trim();
  let phone = (d.phone || "").trim();

  if (d.existingCustomerId) {
    const { data: existing } = await db
      .from("customers")
      .select("id,name,phone")
      .eq("id", d.existingCustomerId)
      .eq("user_id", user.id)
      .maybeSingle();
    if (!existing) {
      return jsonResponse({ error: "Selected customer was not found." }, 404);
    }
    resolvedCustomerId = existing.id;
    customerName = existing.name;
    if (!phone) phone = existing.phone || "";
  } else {
    const { data: createdCustomer } = await db
      .from("customers")
      .insert({
        user_id: user.id,
        name: customerName,
        phone,
        channel: d.channel,
      })
      .select("id")
      .single();
    if (createdCustomer?.id) {
      resolvedCustomerId = createdCustomer.id;
    }
  }

  const { data: convo, error: convoErr } = await db
    .from("conversations")
    .insert({
      user_id: user.id,
      customer_name: customerName,
      channel: d.channel,
      mode: "you",
    })
    .select("id,user_id,customer_name,channel,mode,updated_at,created_at")
    .single();

  if (convoErr || !convo) {
    return jsonResponse({ error: "Could not start conversation." }, 500);
  }

  let threadMeta = await updateTenantThreadMeta(user.id, convo.id, {
    ...(resolvedCustomerId ? { customerId: resolvedCustomerId } : {}),
    statusLabel: "needs_action",
  });

  let insertedMsg: {
    id: string;
    conversation_id: string;
    user_id: string;
    sender: string;
    body: string;
    created_at: string;
  } | null = null;
  let delivery: InboxMessageDelivery | undefined;
  let whatsappUrl: string | null | undefined;
  let replyError: string | undefined;

  const firstText = (d.firstMessage || "").trim();
  if (firstText) {
    let blockedByPrecheck = false;
    if (d.channel === "WhatsApp") {
      const waPrecheck = await precheckWhatsAppOutbound({
        userId: user.id,
        db,
        conversationId: convo.id,
        customerPhone: phone,
        customerName,
        customerId: resolvedCustomerId,
      });
      if (!waPrecheck.ok) {
        blockedByPrecheck = true;
        try {
          const payload = (await waPrecheck.response.json()) as { error?: string };
          replyError =
            typeof payload?.error === "string" && payload.error.trim()
              ? payload.error
              : "WhatsApp policy blocked this message. Send an approved template or wait for the customer to reply.";
        } catch {
          replyError =
            "WhatsApp policy blocked this message. Send an approved template or wait for the customer to reply.";
        }
      }
    }

    if (!blockedByPrecheck) {
      const nowIso = new Date().toISOString();
      const { data: msgRow, error: msgErr } = await db
        .from("messages")
        .insert({
          conversation_id: convo.id,
          user_id: user.id,
          sender: "you",
          body: firstText,
        })
        .select("id,conversation_id,user_id,sender,body,created_at")
        .single();

      if (msgErr || !msgRow) {
        console.error("[inbox/new-chat] message insert failed:", msgErr?.message);
        replyError = "Conversation started, but your first message could not be saved.";
      } else {
        insertedMsg = msgRow;
        const { error: modeErr } = await db
          .from("conversations")
          .update({ mode: "oja", updated_at: nowIso })
          .eq("id", convo.id)
          .eq("user_id", user.id);
        if (modeErr) {
          console.error("[inbox/new-chat] conversation update failed:", modeErr.message);
        }

        const dispatch = await dispatchInboxExternalMessage({
          userId: user.id,
          request,
          channel: d.channel,
          conversationId: convo.id,
          customerName,
          customerPhone: phone,
          body: firstText,
          plainText: firstText,
        });

        delivery = {
          messageId: msgRow.id,
          conversationId: convo.id,
          status: dispatch.deliveryStatus,
          provider: dispatch.provider,
          ...(dispatch.providerMessageId ? { providerMessageId: dispatch.providerMessageId } : {}),
          ...(dispatch.errorCode ? { errorCode: dispatch.errorCode } : {}),
          ...(dispatch.errorMessage ? { errorMessage: dispatch.errorMessage } : {}),
          ...(dispatch.reconnectChannel ? { reconnectChannel: dispatch.reconnectChannel } : {}),
          ...(dispatch.retryText ? { retryText: dispatch.retryText } : {}),
          attemptCount: 1,
          ...(dispatch.ok ? { sentAt: nowIso } : {}),
          updatedAt: nowIso,
        };
        threadMeta = await recordInboxMessageDelivery(user.id, convo.id, delivery, {
          statusLabel: dispatch.ok ? "waiting_customer" : "needs_action",
        });
        whatsappUrl = dispatch.whatsappUrl;
        if (!dispatch.ok && dispatch.errorMessage) replyError = dispatch.errorMessage;
      }
    }
  }

  return jsonResponse({
    ok: true,
    conversation: convo,
    customerId: resolvedCustomerId || null,
    threadMeta,
    ...(insertedMsg ? { message: insertedMsg } : {}),
    ...(delivery ? { delivery } : {}),
    ...(whatsappUrl !== undefined ? { whatsappUrl } : {}),
    ...(replyError ? { replyError } : {}),
  });
}

export async function handleSyncSocialInbox(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  const db = getUserScopedSupabaseClient(request);
  if (!db) return jsonResponse({ error: "Database unavailable." }, 503);
  if (!user || !db) return jsonResponse({ error: "Authentication required." }, 401);

  const summary = await syncSocialInboxReplies(user.id, db);
  return jsonResponse(summary);
}
