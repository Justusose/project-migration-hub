// Extracted from api.server.ts — behaviour unchanged.
import { type Database } from "../../../integrations/supabase/types";
import { aggregateInventoryLines, resolveCheckoutDeliveryFee } from "../../../lib/checkout-inventory";
import { formatLineItemsSummary } from "../../../lib/orders-pipeline";
import { buildPaymentNudgeMessage, computeSharedFeeSplit } from "../../../lib/payments-ledger";
import { type MerchantPayoutAccount } from "../../../lib/payout-security";
import { SLUG_REGEX, StorefrontSnapshotSchema, buildStorefrontHostname, extractStoreSlugFromHost, formatNaira, getStorefrontBaseDomain, getTrustModuleCompletion, isReservedSubdomain, isSafeHttpOrLocalUrl, normalizeNigerianWhatsApp, normalizeStorefrontThemeConfig, normalizeStorefrontTrustConfig, sanitizePublicPixels, type PaymentRecord, type PendingStorefrontInquiry, type PendingStorefrontOrder, validateAndApplyCoupon } from "../../../lib/storefront-types";
import { retypeDocumentToken } from "../../document-links.server";
import { getEffectiveMerchantFeePolicy, getPlatformGlobalSettings } from "../../enterprise-store.server";
import { hasCompleteMerchantWhatsAppCredentialSet } from "../../merchant-whatsapp.server";
import { recordWhatsAppConsent } from "../../whatsapp-templates.server";
import { pgAbortCheckout } from "../../storefront-pg-repo.server";
import { loadPublicStorefrontPayload, resolvePublishedStorefront } from "../../storefront-public.server";
import { ackPendingItemsForUser, addPendingInquiry, getAbandonedBagsForUser, getNextOrderNumberForUser, getOrdersForGuestTracking, getPendingItemsForUser, getStorefrontByUserId, getSupabaseAdminConfig, getTenantCatalogWorkspace, getTenantChannels, getTenantCustomersWorkspace, getTenantSettingsWorkspace, getTenantStorefrontAnalytics, isPersistentStorageConfigured, readPublicCatalogMedia, readTenantInboxMedia, recordStorefrontAnalyticsEvent, recordStorefrontCheckoutBundle, updateAbandonedBagStatus, updateTenantCustomersWorkspace, updateTenantFollowUpsWorkspace, updateTenantPaymentsWorkspace, upsertAbandonedBagRecord, upsertStorefront } from "../../storefront-store.server";
import crypto from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { verifySupabaseUser } from "../../shared/auth.server";
import { jsonResponse } from "../../shared/http.server";
import { buildPaystackSubaccountFields, checkRateLimit, createDocumentToken, extractPhoneTail, getClientIp, requireVerifiedPayoutDestination, resolvePublicPayerEmail, tryMirrorInquiryToSupabaseAdmin, tryMirrorOrderToSupabaseAdmin } from "../../api.server";
import { AckPendingBodySchema, CheckoutBodySchema, InquirySubmitSchema, ValidateCouponBodySchema, TrackOrderBodySchema, AbandonedBagBodySchema, PublicReviewBodySchema, TrackEventBodySchema, UpdateAbandonedBagStatusSchema } from "./schemas";

export async function handleGetMine(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  const [storefront, pending, tenantChannels] = await Promise.all([
    getStorefrontByUserId(user.id),
    getPendingItemsForUser(user.id),
    getTenantChannels(user.id),
  ]);

  return jsonResponse({
    storefront,
    pendingOrders: pending.orders,
    pendingInquiries: pending.inquiries,
    baseDomain: getStorefrontBaseDomain(),
    envStatus: {
      geminiConfigured: Boolean(process.env["GEMINI_API_KEY"]),
      paystackConfigured: Boolean(process.env["PAYSTACK_SECRET_KEY"]),
      whatsappConfigured: Boolean(process.env["WHATSAPP_VERIFY_TOKEN"]?.trim()),
      whatsappCloudApiConfigured: hasCompleteMerchantWhatsAppCredentialSet(
        tenantChannels?.whatsapp,
      ),
      storagePersistent: isPersistentStorageConfigured(),
    },
  });
}

export async function handleSyncStorefront(request: Request): Promise<Response> {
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

  const normalizedSlug = parsed.data.slug.toLowerCase().trim();
  if (isReservedSubdomain(normalizedSlug)) {
    return jsonResponse(
      { error: "That subdomain name is reserved. Choose another store subdomain." },
      400,
    );
  }

  // Sanitize any unsafe product or link URLs before persisting
  const cleanCustomDomain = parsed.data.customDomain
    ? parsed.data.customDomain
        .trim()
        .toLowerCase()
        .replace(/^https?:\/\//, "")
        .replace(/\/.*$/, "")
    : undefined;
  let normalizedTrust = parsed.data.trust
    ? normalizeStorefrontTrustConfig(parsed.data.trust)
    : undefined;
  if (normalizedTrust) {
    const completion = getTrustModuleCompletion(normalizedTrust);
    normalizedTrust = {
      identity: {
        ...normalizedTrust.identity,
        approved: completion.identity.isLive,
      },
      returnsPolicy: {
        ...normalizedTrust.returnsPolicy,
        approved: completion.returnsPolicy.isLive,
      },
      dispatchPolicy: {
        ...normalizedTrust.dispatchPolicy,
        approved: completion.dispatchPolicy.isLive,
      },
      paymentTrust: {
        ...normalizedTrust.paymentTrust,
        approved: completion.paymentTrust.isLive,
      },
      productProof: {
        ...normalizedTrust.productProof,
        approved: completion.productProof.isLive,
      },
      trackRecordAndFaq: {
        ...normalizedTrust.trackRecordAndFaq,
        approved: completion.trackRecordAndFaq.isLive,
      },
    };
  }

  const normalizedTheme = parsed.data.theme
    ? normalizeStorefrontThemeConfig(parsed.data.theme)
    : undefined;
  const sanitizedPixels = parsed.data.pixels ? sanitizePublicPixels(parsed.data.pixels) : undefined;

  const sanitizedSnapshot = {
    ...parsed.data,
    slug: normalizedSlug,
    ...(cleanCustomDomain ? { customDomain: cleanCustomDomain } : {}),
    ...(normalizedTrust ? { trust: normalizedTrust } : {}),
    ...(normalizedTheme ? { theme: normalizedTheme } : {}),
    ...(parsed.data.coupons !== undefined ? { coupons: parsed.data.coupons } : {}),
    ...(sanitizedPixels
      ? { pixels: sanitizedPixels }
      : parsed.data.pixels !== undefined
        ? { pixels: { metaPixelId: "", ga4MeasurementId: "" } }
        : {}),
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

export async function handleAckPending(request: Request): Promise<Response> {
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

export async function handlePublicGetStorefront(slug: string, request?: Request): Promise<Response> {
  const cleanSlug = slug.toLowerCase().trim();
  if (!SLUG_REGEX.test(cleanSlug)) {
    return jsonResponse({ error: "Shop not found." }, 404);
  }

  const hasAuth = Boolean(request?.headers.get("authorization"));
  const viewer = hasAuth && request ? await verifySupabaseUser(request) : null;

  const payload = await loadPublicStorefrontPayload(cleanSlug, viewer?.id);
  if (!payload) {
    return jsonResponse({ error: "This shop is not live yet." }, 404);
  }

  return jsonResponse(payload);
}

export async function handlePublicCreateOrder(request: Request, slug: string): Promise<Response> {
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
  const [catalogWs, settingsWs] = await Promise.all([
    getTenantCatalogWorkspace(snapshot.userId),
    getTenantSettingsWorkspace(snapshot.userId),
  ]);

  const legacyProducts = new Map(snapshot.products.filter((p) => p.visible).map((p) => [p.id, p]));

  let itemsSubtotal = 0;
  const lineSummaries: string[] = [];
  const stockDecrements: Array<{ productId: string; variantId?: string | undefined; qty: number }> =
    [];

  for (const item of input.items) {
    const catProd = catalogWs.products[item.productId];
    if (catProd) {
      if (!catProd.available) {
        return jsonResponse({ error: `${catProd.name} is currently unavailable.` }, 400);
      }

      if (catProd.variants.length > 0) {
        const variant = item.variantId
          ? catProd.variants.find((v) => v.id === item.variantId && v.available)
          : catProd.variants.find((v) => v.available);

        if (!variant) {
          return jsonResponse(
            { error: `Please select an available option for ${catProd.name}.` },
            400,
          );
        }
        if (typeof variant.stockCount === "number" && variant.stockCount < item.quantity) {
          return jsonResponse(
            {
              error: `Only ${variant.stockCount} left in stock for ${catProd.name} (${variant.title}).`,
            },
            400,
          );
        }
        itemsSubtotal += variant.price * item.quantity;
        lineSummaries.push(`${item.quantity} × ${catProd.name} (${variant.title})`);
        if (typeof variant.stockCount === "number") {
          stockDecrements.push({
            productId: catProd.id,
            variantId: variant.id,
            qty: item.quantity,
          });
        }
      } else {
        if (
          catProd.trackStock &&
          typeof catProd.stockCount === "number" &&
          catProd.stockCount < item.quantity
        ) {
          return jsonResponse(
            { error: `Only ${catProd.stockCount} left in stock for ${catProd.name}.` },
            400,
          );
        }
        itemsSubtotal += catProd.price * item.quantity;
        lineSummaries.push(
          item.variantTitle
            ? `${item.quantity} × ${catProd.name} (${item.variantTitle})`
            : `${item.quantity} × ${catProd.name}`,
        );
        if (catProd.trackStock && typeof catProd.stockCount === "number") {
          stockDecrements.push({ productId: catProd.id, qty: item.quantity });
        }
      }
      continue;
    }

    const legProd = legacyProducts.get(item.productId);
    if (!legProd) {
      return jsonResponse({ error: "One of the items in your bag is no longer available." }, 400);
    }
    if (typeof legProd.stockCount === "number") {
      return jsonResponse({ error: "This item needs a catalog update before checkout. Please contact the seller." }, 409);
    }
    itemsSubtotal += legProd.price * item.quantity;
    lineSummaries.push(`${item.quantity} × ${legProd.name}`);
  }

  // Authoritative delivery fee calculation from store delivery areas
  const selectedArea =
    input.deliveryMethod === "delivery" && input.deliveryAreaId
      ? settingsWs.businessProfile.deliveryAreas.find((a) => a.id === input.deliveryAreaId)
      : undefined;
  let deliveryFee: number;
  try {
    deliveryFee = resolveCheckoutDeliveryFee(input.deliveryMethod, input.deliveryAreaId, settingsWs.businessProfile.deliveryAreas);
  } catch {
    return jsonResponse({ error: "Please select a supported delivery area." }, 400);
  }


  let discountAmount = 0;
  let appliedCouponCode = "";
  if (input.couponCode && input.couponCode.trim()) {
    const couponCheck = validateAndApplyCoupon({
      coupons: snapshot.coupons,
      code: input.couponCode,
      itemsSubtotal,
    });
    if (!couponCheck.valid) {
      return jsonResponse({ error: couponCheck.reason || "Invalid promo code." }, 400);
    }
    discountAmount = couponCheck.discountAmount;
    appliedCouponCode = couponCheck.code;
  }

  const authoritativeTotal = Math.max(0, itemsSubtotal - discountAmount + deliveryFee);

  if (authoritativeTotal <= 0 && input.paymentMethod === "paystack") {
    return jsonResponse(
      {
        error:
          "Paystack requires an order total above ₦0. Use WhatsApp checkout for free/quote items.",
      },
      400,
    );
  }

  let orderNumber = await getNextOrderNumberForUser(snapshot.userId);
  const adminCfg = getSupabaseAdminConfig();
  if (adminCfg) {
    try {
      const admin = createClient<Database>(adminCfg.url, adminCfg.serviceKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const { data: maxSupa } = await admin
        .from("orders")
        .select("order_number")
        .eq("user_id", snapshot.userId)
        .order("order_number", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (maxSupa?.order_number) {
        orderNumber = Math.max(orderNumber, maxSupa.order_number + 1);
      }
    } catch {
      // Non-fatal fallback to store-derived order number
    }
  }
  const reference = `OJA-${orderNumber}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
  const orderId = `ord_${crypto.randomUUID()}`;
  const deliveryZoneText =
    input.deliveryMethod === "pickup"
      ? "Store pickup (₦0)"
      : selectedArea
        ? `Delivery: ${selectedArea.zone} (${formatNaira(deliveryFee)})`
        : "";
  const promoSummaryText = appliedCouponCode
    ? `Promo ${appliedCouponCode} (-${formatNaira(discountAmount)})`
    : "";
  const summaryParts = [lineSummaries.join(", "), deliveryZoneText, promoSummaryText].filter(
    Boolean,
  );
  const itemsSummary = summaryParts.join(" · ");
  const formattedDeliveryAddress =
    input.deliveryMethod === "pickup"
      ? `Store Pickup — ${input.deliveryAddress}`
      : selectedArea
        ? `${selectedArea.zone} — ${input.deliveryAddress}`
        : input.deliveryAddress;

  const tenantCh = await getTenantChannels(snapshot.userId);
  const activeWaPhone =
    (tenantCh?.whatsapp?.connected ? tenantCh.whatsapp.displayPhone : "") || snapshot.whatsappPhone;
  const waDigits = normalizeNigerianWhatsApp(activeWaPhone);
  const waText = [
    `Hello ${snapshot.businessName}, I placed Order #${orderNumber}:`,
    lineSummaries.join(", "),
    deliveryZoneText || undefined,
    promoSummaryText || undefined,
    `Total: ${formatNaira(authoritativeTotal)}`,
    `Name: ${input.customerName}`,
    `Phone: ${input.customerPhone}`,
    `Delivery: ${formattedDeliveryAddress}`,
    input.note ? `Note: ${input.note}` : "",
  ]
    .filter(Boolean)
    .join("\n");
  const whatsappUrl = waDigits
    ? `https://wa.me/${waDigits}?text=${encodeURIComponent(waText)}`
    : null;

  const reqUrl = new URL(request.url);
  const rawHostHeader =
    request.headers.get("x-forwarded-host") || request.headers.get("host") || reqUrl.host;
  const hostHeader = rawHostHeader.split(",")[0]?.trim() || reqUrl.host;
  const protoHeader =
    request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() ||
    reqUrl.protocol.replace(":", "") ||
    "https";
  const publicOrigin = hostHeader ? `${protoHeader}://${hostHeader}` : reqUrl.origin;
  const onSubdomain = extractStoreSlugFromHost(hostHeader) === cleanSlug;
  const feePolicy = await getEffectiveMerchantFeePolicy(snapshot.userId);
  const feeSplit = computeSharedFeeSplit(authoritativeTotal, feePolicy.feePercent);
  const expiresAt = new Date(Date.now() + 48 * 3600 * 1000).toISOString();
  const docKey = `ref:${orderId}`;
  const documentToken = createDocumentToken({
    userId: snapshot.userId,
    key: docKey,
    orderNumber,
  });
  const invoicePath = `/doc/${encodeURIComponent(documentToken)}?type=invoice`;
  const receiptPath = `/doc/${encodeURIComponent(retypeDocumentToken(documentToken, "receipt"))}?type=receipt`;
  const invoiceFullUrl = `${publicOrigin}${invoicePath}`;
  let effectiveReference = reference;
  let paymentUrl: string | undefined;
  let verifiedPayoutAccount: MerchantPayoutAccount | null = null;

  if (input.paymentMethod === "paystack") {
    const payoutCheck = await requireVerifiedPayoutDestination(snapshot.userId);
    if (!payoutCheck.ok) return payoutCheck.response;
    verifiedPayoutAccount = payoutCheck.account;
    const globalSettings = await getPlatformGlobalSettings();
    if (globalSettings.pausePaystackCheckouts) {
      return jsonResponse(
        {
          error:
            "Online Paystack checkout is temporarily paused for maintenance. Please choose Order via WhatsApp.",
        },
        503,
      );
    }
    const paystackKey = process.env["PAYSTACK_SECRET_KEY"]?.trim();
    if (!paystackKey) {
      return jsonResponse(
        {
          error:
            "Online Paystack checkout requires PAYSTACK_SECRET_KEY in Settings > Secrets. Please choose Order via WhatsApp for now.",
        },
        503,
      );
    }

  }

  const nowIso = new Date().toISOString();
  const pendingOrder: PendingStorefrontOrder = {
    id: orderId,
    slug: cleanSlug,
    userId: snapshot.userId,
    orderNumber,
    customerName: input.customerName,
    customerPhone: input.customerPhone,
    ...(input.customerEmail ? { customerEmail: input.customerEmail } : {}),
    deliveryAddress: formattedDeliveryAddress,
    ...(input.note ? { note: input.note } : {}),
    itemsSummary,
    total: authoritativeTotal,
    status: "awaiting",
    channel: input.paymentMethod === "paystack" ? "Website · Paystack" : "Website · WhatsApp",
    paymentReference: effectiveReference,
    ...(paymentUrl ? { paymentUrl } : {}),
    createdAt: nowIso,
    syncedToSupabase: false,
  };

  // Record in Payments ledger immediately so seller sees fee breakdown & Paystack link
  const initPaymentRecord: PaymentRecord = {
    key: docKey,
    orderId,
    orderNumber,
    customerName: input.customerName,
    customerPhone: input.customerPhone,
    customerEmail: input.customerEmail ?? "",
    channel: pendingOrder.channel,
    itemsSummary,
    orderAmount: authoritativeTotal,
    platformFee: feeSplit.platformFee,
    providerFee: feeSplit.providerFee,
    customerFeeShare: feeSplit.customerFeeShare,
    sellerFeeShare: feeSplit.sellerFeeShare,
    checkoutAmount: feeSplit.checkoutAmount,
    netSettlement: feeSplit.netSettlement,
    subaccountCode: verifiedPayoutAccount?.subaccountCode || "",
    reference: input.paymentMethod === "paystack" ? reference : "",
    paymentUrl: paymentUrl ?? "",
    ...(input.paymentMethod === "paystack" ? { expiresAt } : {}),
    amountPaid: 0,
    status: "awaiting",
    paystackStatus: "pending",
    paystackChannel: "",
    receiptSent: false,
    receiptMessage: "",
    receiptChannel: "",
    nudgeDraft: buildPaymentNudgeMessage({
      businessName: snapshot.businessName,
      customerName: input.customerName,
      orderNumber,
      itemsSummary,
      status: "awaiting",
      checkoutAmount: feeSplit.checkoutAmount,
      amountPaid: 0,
      paymentUrl,
      invoiceUrl: invoiceFullUrl,
    }),
    settlementStatus: "pending",
    settlementBatchId: "",
    refundStatus: "none",
    refundAmount: 0,
    refundReference: "",
    refundReason: "",
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  const inboxLines = [
    `Order #${orderNumber} (${pendingOrder.channel})`,
    `Items: ${itemsSummary}`,
    ...(appliedCouponCode
      ? [`Promo applied: ${appliedCouponCode} (-${formatNaira(discountAmount)})`]
      : []),
    `Total: ${formatNaira(authoritativeTotal)}`,
    `Phone: ${input.customerPhone}`,
    `Delivery: ${input.deliveryAddress}`,
    input.note ? `Note: ${input.note}` : "",
    paymentUrl ? `Paystack link: ${paymentUrl}` : "",
    `Invoice: ${invoiceFullUrl}`,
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
    createdAt: nowIso,
    syncedToSupabase: false,
  };

  try {
    await recordStorefrontCheckoutBundle({
      pendingOrder,
      paymentRecord: initPaymentRecord,
      inquiry: orderInquiry,
      ...(appliedCouponCode ? { appliedCouponCode } : {}),
      stockDecrements: aggregateInventoryLines(stockDecrements),
    });
  } catch (error) {
    console.error("[checkout/reserve]", error);
    return jsonResponse({ error: "Stock changed or checkout is unavailable. Please review your bag and try again." }, 409);
  }

  if (input.whatsappOptIn === true && input.customerPhone.trim()) {
    const cleanPhone = normalizeNigerianWhatsApp(input.customerPhone) || input.customerPhone.trim();
    await recordWhatsAppConsent({
      userId: snapshot.userId,
      contactKey: cleanPhone,
      customerPhone: cleanPhone,
      purpose: "transactional_utility",
      granted: true,
      source: "storefront_checkout",
    }).catch((err: unknown) => {
      console.warn(
        "[checkout/whatsapp-consent]",
        err instanceof Error ? err.message : "Could not record WhatsApp opt-in",
      );
    });
  }

  if (input.paymentMethod === "paystack" && verifiedPayoutAccount) {
    const payoutCheck = { account: verifiedPayoutAccount };
    const paystackKey = process.env["PAYSTACK_SECRET_KEY"]?.trim();
    if (!paystackKey) {
      await pgAbortCheckout(snapshot.userId, orderId);
      return jsonResponse({ error: "Online checkout is unavailable." }, 503);
    }
    const callbackUrl = onSubdomain
      ? `${publicOrigin}/?reference=${encodeURIComponent(reference)}`
      : `${publicOrigin}/shop/${encodeURIComponent(cleanSlug)}?reference=${encodeURIComponent(reference)}`;
    const payerEmail = resolvePublicPayerEmail(input.customerEmail, cleanSlug, orderNumber);
    const subaccountCode = payoutCheck.account.subaccountCode;

    try {
      const psBody: Record<string, unknown> = {
        email: payerEmail,
        amount: feeSplit.checkoutAmount * 100,
        currency: payoutCheck.account.currency,
        reference,
        callback_url: callbackUrl,
        metadata: {
          slug: cleanSlug,
          userId: snapshot.userId,
          orderId,
          orderNumber,
          customerName: input.customerName,
          customerPhone: input.customerPhone,
          deliveryAddress: formattedDeliveryAddress,
          itemsSummary: itemsSummary.slice(0, 400),
          orderAmount: authoritativeTotal,
          customerFeeShare: feeSplit.customerFeeShare,
          sellerFeeShare: feeSplit.sellerFeeShare,
          platformFee: feeSplit.platformFee,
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
        message?: string;
        data?: { authorization_url?: string; reference?: string };
      };

      if (!psRes.ok || !psJson.status || !psJson.data?.authorization_url) {
        await pgAbortCheckout(snapshot.userId, orderId);
        return jsonResponse({ error: psJson.message || "Could not start Paystack checkout." }, 502);
      }

      paymentUrl = psJson.data.authorization_url;
      if (psJson.data.reference && psJson.data.reference !== reference) {
        await pgAbortCheckout(snapshot.userId, orderId);
        return jsonResponse({ error: "Payment reference mismatch. Please try again." }, 502);
      }
      effectiveReference = reference;
    } catch (err) {
      await pgAbortCheckout(snapshot.userId, orderId);
      console.error("[paystack/initialize]", err);
      return jsonResponse({ error: "Could not reach Paystack. Try again or use WhatsApp." }, 502);
    }
    pendingOrder.paymentUrl = paymentUrl;
    await updateTenantPaymentsWorkspace(snapshot.userId, (current) => ({
      ...current,
      transactions: {
        ...current.transactions,
        [docKey]: { ...initPaymentRecord, paymentUrl: paymentUrl || "", reference: effectiveReference },
      },
    }));
  }

  // Optional mirrors may only run after the order and its stock hold commit.
  await Promise.all([
    tryMirrorOrderToSupabaseAdmin(pendingOrder),
    tryMirrorInquiryToSupabaseAdmin(orderInquiry),
  ]);

  return jsonResponse(
    {
      order: {
        id: pendingOrder.id,
        orderNumber: pendingOrder.orderNumber,
        itemsSummary: pendingOrder.itemsSummary,
        total: pendingOrder.total,
        discountAmount,
        ...(appliedCouponCode ? { couponCode: appliedCouponCode } : {}),
        checkoutAmount: feeSplit.checkoutAmount,
        customerFeeShare: feeSplit.customerFeeShare,
        status: pendingOrder.status,
        reference,
      },
      paymentUrl: paymentUrl ?? null,
      reference,
      whatsappUrl,
      documentToken,
      invoicePath,
      receiptPath,
    },
    201,
  );
}

export async function handlePublicValidateCoupon(request: Request, slug: string): Promise<Response> {
  const cleanSlug = slug.toLowerCase().trim();
  if (!SLUG_REGEX.test(cleanSlug)) {
    return jsonResponse({ error: "Shop not found." }, 404);
  }
  const snapshot = await resolvePublishedStorefront(cleanSlug);
  if (!snapshot) {
    return jsonResponse({ error: "This shop is not live yet." }, 404);
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid request." }, 400);
  }
  const parsed = ValidateCouponBodySchema.safeParse(body);
  if (!parsed.success) {
    return jsonResponse(
      { error: parsed.error.issues[0]?.message || "Enter a valid promo code." },
      400,
    );
  }

  const res = validateAndApplyCoupon({
    coupons: snapshot.coupons,
    code: parsed.data.code,
    itemsSubtotal: parsed.data.itemsSubtotal,
  });
  return jsonResponse(
    {
      valid: res.valid,
      code: res.code,
      discountAmount: res.discountAmount,
      ...(res.coupon
        ? {
            kind: res.coupon.kind,
            value: res.coupon.value,
            description: res.coupon.description,
          }
        : {}),
      ...(res.reason ? { reason: res.reason } : {}),
    },
    res.valid ? 200 : 400,
  );
}

export async function handlePublicTrackOrder(request: Request, slug: string): Promise<Response> {
  const cleanSlug = slug.toLowerCase().trim();
  if (!SLUG_REGEX.test(cleanSlug)) {
    return jsonResponse({ error: "Shop not found." }, 404);
  }
  if (!(await checkRateLimit(`track:${cleanSlug}:${getClientIp(request)}`, 20, 60_000))) {
    return jsonResponse({ error: "Too many tracking attempts. Please wait a minute." }, 429);
  }

  const snapshot = await resolvePublishedStorefront(cleanSlug);
  if (!snapshot) {
    return jsonResponse({ error: "This shop is not live yet." }, 404);
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid request." }, 400);
  }
  const parsed = TrackOrderBodySchema.safeParse(body);
  if (!parsed.success) {
    return jsonResponse(
      { error: parsed.error.issues[0]?.message || "Enter order number and phone." },
      400,
    );
  }

  const targetTail = extractPhoneTail(parsed.data.phone);
  if (targetTail.length < 10) {
    return jsonResponse({ error: "Enter a valid full phone number." }, 400);
  }

  const rawQuery = parsed.data.orderQuery.trim();
  const strippedNumStr = rawQuery.replace(/^#/, "");
  const queryOrderNum = /^\d{1,8}$/.test(strippedNumStr)
    ? Number.parseInt(strippedNumStr, 10)
    : null;
  const queryRef = rawQuery.toUpperCase();

  const { pendingOrders, pipelineRecords, paymentRecords } = await getOrdersForGuestTracking(
    snapshot.userId,
  );

  // Match candidate orders cleanly by orderNumber or reference AND strictly verify phone tail
  const matchedPending = pendingOrders.find((o) => {
    const idOk =
      (queryOrderNum !== null && o.orderNumber === queryOrderNum) ||
      (o.paymentReference && o.paymentReference.trim().toUpperCase() === queryRef);
    return idOk && extractPhoneTail(o.customerPhone) === targetTail;
  });

  const matchedPayment = paymentRecords.find((t) => {
    const idOk =
      (queryOrderNum !== null && t.orderNumber === queryOrderNum) ||
      (t.reference && t.reference.trim().toUpperCase() === queryRef);
    return idOk && extractPhoneTail(t.customerPhone) === targetTail;
  });

  const matchedPipeline = pipelineRecords.find((r) => {
    const idOk =
      (queryOrderNum !== null && r.orderNumber === queryOrderNum) ||
      (matchedPayment?.orderId && r.orderId === matchedPayment.orderId) ||
      (matchedPending && r.orderNumber === matchedPending.orderNumber);
    if (!idOk) return false;
    const phoneOk =
      extractPhoneTail(r.customerPhone) === targetTail ||
      Boolean(matchedPending) ||
      Boolean(matchedPayment);
    return phoneOk;
  });

  const resolvedOrderNum =
    matchedPending?.orderNumber ??
    matchedPayment?.orderNumber ??
    matchedPipeline?.orderNumber ??
    queryOrderNum;

  // Query ONLY the targeted order number and its candidate customer name(s) — never scan full tables
  let supaOrders: Database["public"]["Tables"]["orders"]["Row"][] = [];
  const supaCustomerPhonesByName = new Map<string, string[]>();
  const cfg = resolvedOrderNum !== null ? getSupabaseAdminConfig() : null;
  if (cfg && resolvedOrderNum !== null) {
    try {
      const admin = createClient<Database>(cfg.url, cfg.serviceKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const { data: ordRows } = await admin
        .from("orders")
        .select("*")
        .eq("user_id", snapshot.userId)
        .eq("order_number", resolvedOrderNum)
        .limit(5);
      supaOrders = ordRows ?? [];

      if (!matchedPending && !matchedPayment && !matchedPipeline && supaOrders.length > 0) {
        const candidateNames = Array.from(
          new Set(
            supaOrders
              .map((o) => (o.customer_name || "").trim())
              .filter(Boolean),
          ),
        );
        if (candidateNames.length > 0) {
          const { data: custRows } = await admin
            .from("customers")
            .select("id,name,phone")
            .eq("user_id", snapshot.userId)
            .in("name", candidateNames)
            .limit(20);
          for (const c of custRows ?? []) {
            if (c.name && c.phone) {
              const key = c.name.trim().toLowerCase();
              const list = supaCustomerPhonesByName.get(key) ?? [];
              list.push(c.phone);
              supaCustomerPhonesByName.set(key, list);
            }
          }
        }
      }
    } catch {
      // Non-fatal fallback to store records
    }
  }

  const matchedSupa =
    resolvedOrderNum !== null
      ? supaOrders.find((so) => {
          if (so.order_number !== resolvedOrderNum) return false;
          if (matchedPending || matchedPayment || matchedPipeline) return true;
          const candidatePhones =
            supaCustomerPhonesByName.get((so.customer_name || "").trim().toLowerCase()) ?? [];
          return candidatePhones.some((p) => extractPhoneTail(p) === targetTail);
        })
      : undefined;

  if (!matchedPending && !matchedPayment && !matchedPipeline && !matchedSupa) {
    return jsonResponse({ error: "No matching order found for that number and phone." }, 404);
  }

  const orderNumber =
    matchedPending?.orderNumber ??
    matchedPayment?.orderNumber ??
    matchedPipeline?.orderNumber ??
    matchedSupa?.order_number ??
    0;

  const isCancelled = Boolean(matchedPipeline?.cancelled);
  const pipelineStage = matchedPipeline?.useManualOverride
    ? matchedPipeline.manualStage || matchedPipeline.autoStage
    : matchedPipeline?.autoStage;
  const supaStatus =
    matchedSupa?.status ?? (matchedPending?.status === "paid" ? "paid" : undefined);
  const paymentConfirmed =
    matchedPayment?.status === "confirmed" ||
    matchedPayment?.status === "overpaid" ||
    matchedPending?.status === "paid" ||
    supaStatus === "paid" ||
    supaStatus === "delivery" ||
    supaStatus === "delivered";

  let statusStage: "awaiting_payment" | "paid" | "out_for_delivery" | "delivered" | "cancelled" =
    "awaiting_payment";
  if (isCancelled) {
    statusStage = "cancelled";
  } else if (pipelineStage === "delivered" || supaStatus === "delivered") {
    statusStage = "delivered";
  } else if (supaStatus === "delivery") {
    statusStage = "out_for_delivery";
  } else if (
    pipelineStage === "paid" ||
    pipelineStage === "follow_up_due" ||
    pipelineStage === "repeat" ||
    paymentConfirmed
  ) {
    statusStage = "paid";
  }

  const stageLabelMap = {
    awaiting_payment: "Awaiting payment confirmation",
    paid: "Payment confirmed · Preparing dispatch",
    out_for_delivery: "Out for delivery",
    delivered: "Delivered",
    cancelled: "Order cancelled",
  } as const;

  const docKey =
    matchedPayment?.key ??
    matchedPipeline?.key ??
    (matchedPending
      ? `ref:${matchedPending.id}`
      : matchedSupa
        ? `ord:${matchedSupa.id}`
        : `ord:${orderNumber}`);
  const documentToken = createDocumentToken({
    userId: snapshot.userId,
    key: docKey,
    ...(orderNumber > 0 ? { orderNumber } : {}),
  });

  const timeline = (matchedPipeline?.timeline ?? [])
    .filter((ev) => ev.type !== "note")
    .slice(0, 12)
    .map((ev) => ({
      id: ev.id,
      at: ev.at,
      label: ev.label,
      type: ev.type,
    }));

  if (timeline.length === 0) {
    const createdAt =
      matchedPending?.createdAt ||
      matchedSupa?.created_at ||
      matchedPayment?.createdAt ||
      new Date().toISOString();
    timeline.push({
      id: "tl_placed",
      at: createdAt,
      label: `Order #${orderNumber} placed`,
      type: "awaiting_payment",
    });
    if (paymentConfirmed) {
      timeline.unshift({
        id: "tl_paid",
        at: matchedPayment?.paidAt || matchedPipeline?.paidAt || createdAt,
        label: "Payment confirmed",
        type: "payment",
      });
    }
  }

  const tenantCh = await getTenantChannels(snapshot.userId);
  const activeWaPhone =
    (tenantCh?.whatsapp?.connected ? tenantCh.whatsapp.displayPhone : "") || snapshot.whatsappPhone;
  const waDigits = normalizeNigerianWhatsApp(activeWaPhone);
  const whatsappUrl = waDigits
    ? `https://wa.me/${waDigits}?text=${encodeURIComponent(
        `Hello ${snapshot.businessName}, I am checking on Order #${orderNumber} (${stageLabelMap[statusStage]}).`,
      )}`
    : null;

  const total =
    matchedPayment?.orderAmount ??
    matchedPipeline?.total ??
    matchedPending?.total ??
    matchedSupa?.total ??
    0;

  return jsonResponse({
    order: {
      orderNumber,
      reference: matchedPayment?.reference || matchedPending?.paymentReference || "",
      customerName:
        matchedPending?.customerName ||
        matchedPayment?.customerName ||
        matchedPipeline?.customerName ||
        matchedSupa?.customer_name ||
        "Customer",
      itemsSummary:
        matchedPayment?.itemsSummary ||
        matchedPending?.itemsSummary ||
        matchedSupa?.items ||
        (matchedPipeline?.items?.length
          ? formatLineItemsSummary(matchedPipeline.items)
          : "Order items"),
      total,
      deliveryMethod: matchedPipeline?.deliveryMethod ?? "delivery",
      deliveryAddress: matchedPipeline?.deliveryAddress || matchedPending?.deliveryAddress || "",
      statusStage,
      stageLabel: stageLabelMap[statusStage],
      isPaid: paymentConfirmed,
      paymentUrl:
        !paymentConfirmed && statusStage === "awaiting_payment"
          ? matchedPayment?.paymentUrl || matchedPending?.paymentUrl || ""
          : "",
      invoicePath: `/doc/${encodeURIComponent(documentToken)}?type=invoice`,
      receiptPath: paymentConfirmed ? `/doc/${encodeURIComponent(retypeDocumentToken(documentToken, "receipt"))}?type=receipt` : "",
      whatsappUrl,
      createdAt:
        matchedPending?.createdAt ||
        matchedPipeline?.createdAt ||
        matchedSupa?.created_at ||
        new Date().toISOString(),
      updatedAt:
        matchedPipeline?.updatedAt ||
        matchedPayment?.updatedAt ||
        matchedPending?.createdAt ||
        new Date().toISOString(),
      timeline,
    },
  });
}

export async function handlePublicCaptureAbandonedBag(request: Request, slug: string): Promise<Response> {
  const cleanSlug = slug.toLowerCase().trim();
  if (!SLUG_REGEX.test(cleanSlug)) {
    return jsonResponse({ error: "Shop not found." }, 404);
  }
  if (!(await checkRateLimit(`bag:${cleanSlug}:${getClientIp(request)}`, 25, 60_000))) {
    return jsonResponse({ error: "Too many requests." }, 429);
  }
  const snapshot = await resolvePublishedStorefront(cleanSlug);
  if (!snapshot) {
    return jsonResponse({ error: "This shop is not live yet." }, 404);
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid request." }, 400);
  }
  const parsed = AbandonedBagBodySchema.safeParse(body);
  if (!parsed.success) {
    return jsonResponse(
      { error: parsed.error.issues[0]?.message || "Invalid bag capture details." },
      400,
    );
  }

  const nowIso = new Date().toISOString();
  const bagId = `bag_${crypto.randomUUID().slice(0, 12)}`;
  const buyerName = parsed.data.customerName.trim() || "Shopper";
  const savedBag = await upsertAbandonedBagRecord({
    id: bagId,
    slug: cleanSlug,
    userId: snapshot.userId,
    customerName: buyerName,
    customerPhone: parsed.data.customerPhone,
    customerEmail: parsed.data.customerEmail,
    itemsSummary: parsed.data.itemsSummary,
    subtotal: parsed.data.subtotal,
    status: "open",
    createdAt: nowIso,
    updatedAt: nowIso,
  });

  // Also add/refresh a ready recovery draft in Follow-ups so the seller can send it in one tap
  const draftId = savedBag.recoveryDraftId || `fud_bag_${savedBag.id}`;
  const storeUrl = `https://${buildStorefrontHostname(cleanSlug)}`;
  const recoveryMessage = `Hi ${buyerName}! We noticed you left items in your bag on ${snapshot.businessName} (${parsed.data.itemsSummary} · ${formatNaira(parsed.data.subtotal)}). Need any help with delivery or payment? Complete your order anytime here: ${storeUrl}`;

  await updateTenantFollowUpsWorkspace(
    snapshot.userId,
    (cur) => {
      const idx = cur.drafts.findIndex((d) => d.id === draftId);
      const nextDraft = {
        id: draftId,
        customerId: "",
        customerName: buyerName,
        customerPhone: parsed.data.customerPhone,
        channel: "WhatsApp" as const,
        category: "unpaid_nudge" as const,
        ruleId: "rule_abandoned_bag",
        ruleName: "Abandoned Bag Recovery",
        orderAmount: parsed.data.subtotal,
        attachPaystackLink: false,
        paymentUrl: "",
        message: recoveryMessage,
        status: "draft" as const,
        isSample: false,
        createdAt: idx >= 0 && cur.drafts[idx] ? cur.drafts[idx].createdAt : nowIso,
        updatedAt: nowIso,
      };
      const nextDrafts = [...cur.drafts];
      if (idx >= 0) {
        nextDrafts[idx] = { ...nextDrafts[idx], ...nextDraft };
      } else {
        nextDrafts.unshift(nextDraft);
      }
      return { ...cur, drafts: nextDrafts.slice(0, 200) };
    },
    snapshot.businessName,
  );

  await updateAbandonedBagStatus(snapshot.userId, savedBag.id, "open", draftId);

  return jsonResponse({ ok: true, bagId: savedBag.id }, 201);
}

export async function handlePublicSubmitReview(request: Request, slug: string): Promise<Response> {
  const cleanSlug = slug.toLowerCase().trim();
  if (!SLUG_REGEX.test(cleanSlug)) {
    return jsonResponse({ error: "Shop not found." }, 404);
  }
  if (!(await checkRateLimit(`rev:${cleanSlug}:${getClientIp(request)}`, 10, 60_000))) {
    return jsonResponse({ error: "Too many review attempts. Please try again shortly." }, 429);
  }
  const snapshot = await resolvePublishedStorefront(cleanSlug);
  if (!snapshot) {
    return jsonResponse({ error: "This shop is not live yet." }, 404);
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid review request." }, 400);
  }
  const parsed = PublicReviewBodySchema.safeParse(body);
  if (!parsed.success) {
    return jsonResponse(
      { error: parsed.error.issues[0]?.message || "Check your review details." },
      400,
    );
  }

  const targetTail = extractPhoneTail(parsed.data.phone);
  if (targetTail.length < 10) {
    return jsonResponse({ error: "Enter a valid full phone number." }, 400);
  }

  const { pendingOrders, pipelineRecords, paymentRecords } = await getOrdersForGuestTracking(
    snapshot.userId,
  );
  const targetNum = parsed.data.orderNumber;

  const matchedPending = pendingOrders.find(
    (o) => o.orderNumber === targetNum && extractPhoneTail(o.customerPhone) === targetTail,
  );
  const matchedPayment = paymentRecords.find(
    (t) => t.orderNumber === targetNum && extractPhoneTail(t.customerPhone) === targetTail,
  );
  const matchedPipeline = pipelineRecords.find(
    (r) =>
      r.orderNumber === targetNum &&
      (extractPhoneTail(r.customerPhone) === targetTail ||
        Boolean(matchedPending) ||
        Boolean(matchedPayment)),
  );

  let supaCustomerId: string | null = null;
  let supaCustomerName = "";
  let matchedSupa = false;
  const cfg = getSupabaseAdminConfig();
  if (cfg) {
    try {
      const admin = createClient<Database>(cfg.url, cfg.serviceKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const { data: ordRow } = await admin
        .from("orders")
        .select("id,order_number,customer_name,status")
        .eq("user_id", snapshot.userId)
        .eq("order_number", targetNum)
        .limit(1)
        .maybeSingle();
      if (ordRow) {
        let matchingCust: { id: string; name: string | null; phone: string | null } | undefined;
        const cleanOrderCustName = (ordRow.customer_name || "").trim();
        if (cleanOrderCustName) {
          const escapedName = cleanOrderCustName.replace(/[\\%_]/g, "\\$&");
          const { data: custRows } = await admin
            .from("customers")
            .select("id,name,phone")
            .eq("user_id", snapshot.userId)
            .ilike("name", escapedName)
            .limit(10);
          matchingCust = (custRows ?? []).find((c) => extractPhoneTail(c.phone) === targetTail);
        }
        if (matchingCust) {
          supaCustomerId = matchingCust.id;
          supaCustomerName = matchingCust.name || "";
        }
        if (matchingCust || matchedPending || matchedPayment || matchedPipeline) {
          matchedSupa = true;
          if (!supaCustomerName) supaCustomerName = ordRow.customer_name || "";
        }
      }
    } catch {
      // Non-fatal fallback
    }
  }

  if (!matchedPending && !matchedPayment && !matchedPipeline && !matchedSupa) {
    return jsonResponse(
      {
        error:
          "We could not verify that order number and phone. Check your receipt or WhatsApp confirmation.",
      },
      403,
    );
  }

  if (matchedPipeline?.cancelled) {
    return jsonResponse({ error: "Cancelled orders cannot be reviewed." }, 400);
  }

  const rawBuyerName =
    supaCustomerName ||
    matchedPending?.customerName ||
    matchedPayment?.customerName ||
    matchedPipeline?.customerName ||
    "Verified Buyer";
  const parts = rawBuyerName.trim().split(/\s+/).filter(Boolean);
  const anonymizedAuthor =
    parts.length > 1 && parts[0] && parts[1]
      ? `${parts[0]} ${parts[1].charAt(0).toUpperCase()}.`
      : parts[0] || "Verified Buyer";

  const profileKey = supaCustomerId || `storefront_buyer:${targetTail}`;
  const customersWs = await getTenantCustomersWorkspace(snapshot.userId);
  const duplicate = Object.values(customersWs.profiles).some((prof) =>
    (prof.feedbacks ?? []).some(
      (fb) =>
        fb.orderNumber === targetNum && (fb.productId || "") === (parsed.data.productId || ""),
    ),
  );
  if (duplicate) {
    return jsonResponse(
      { error: "A review has already been submitted for this item on this order." },
      409,
    );
  }

  const nowIso = new Date().toISOString();
  const revId = `rev_${crypto.randomUUID().slice(0, 12)}`;
  await updateTenantCustomersWorkspace(snapshot.userId, (cur) => {
    const existing = cur.profiles[profileKey] ?? {
      customerId: profileKey,
      email: "",
      preferences: {
        preferredChannel: "Website" as const,
        deliveryArea: "",
        deliveryAddress: "",
        favoriteItems: "",
        paymentPreference: "Paystack link" as const,
        language: "English",
      },
      feedbacks: [],
      optedOut: false,
      optOutReason: "",
    };
    return {
      ...cur,
      profiles: {
        ...cur.profiles,
        [profileKey]: {
          ...existing,
          customerId: profileKey,
          feedbacks: [
            {
              id: revId,
              customerId: profileKey,
              rating: parsed.data.rating,
              comment: parsed.data.comment,
              orderNumber: targetNum,
              ...(parsed.data.productId ? { productId: parsed.data.productId } : {}),
              verifiedPurchase: true,
              authorName: anonymizedAuthor,
              source: "storefront" as const,
              createdAt: nowIso,
            },
            ...(existing.feedbacks ?? []),
          ].slice(0, 50),
          updatedAt: nowIso,
        },
      },
    };
  });

  return jsonResponse(
    {
      review: {
        id: revId,
        rating: parsed.data.rating,
        comment: parsed.data.comment,
        authorName: anonymizedAuthor,
        createdAt: nowIso,
        ...(parsed.data.productId ? { productId: parsed.data.productId } : {}),
        verifiedPurchase: true,
        orderNumber: targetNum,
      },
    },
    201,
  );
}

export async function handlePublicTrackEvent(request: Request, slug: string): Promise<Response> {
  const cleanSlug = slug.toLowerCase().trim();
  if (!SLUG_REGEX.test(cleanSlug)) {
    return jsonResponse({ error: "Shop not found." }, 404);
  }
  if (!(await checkRateLimit(`evt:${cleanSlug}:${getClientIp(request)}`, 90, 60_000))) {
    return jsonResponse({ ok: true });
  }
  const snapshot = await resolvePublishedStorefront(cleanSlug);
  if (!snapshot) {
    return jsonResponse({ ok: true });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid event." }, 400);
  }
  const parsed = TrackEventBodySchema.safeParse(body);
  if (!parsed.success) {
    return jsonResponse({ error: "Invalid event." }, 400);
  }

  await recordStorefrontAnalyticsEvent({
    userId: snapshot.userId,
    event: parsed.data.event,
    productId: parsed.data.productId,
  });
  return jsonResponse({ ok: true });
}

export async function handleGetStorefrontAnalytics(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  const [analytics, abandonedBags, storefront, catalogWs] = await Promise.all([
    getTenantStorefrontAnalytics(user.id),
    getAbandonedBagsForUser(user.id),
    getStorefrontByUserId(user.id),
    getTenantCatalogWorkspace(user.id),
  ]);

  const nameById = new Map<string, string>();
  for (const p of storefront?.products ?? []) nameById.set(p.id, p.name);
  for (const p of Object.values(catalogWs.products)) nameById.set(p.id, p.name);

  const topProducts = Object.entries(analytics.productViewCounts)
    .map(([productId, views]) => ({
      productId,
      name: nameById.get(productId) || "Product",
      views,
    }))
    .sort((a, b) => b.views - a.views)
    .slice(0, 8);

  const storeViews = Math.max(0, analytics.storeViews);
  const viewToBagPct =
    storeViews > 0 ? Number(((analytics.addToBags / storeViews) * 100).toFixed(1)) : 0;
  const bagToCheckoutPct =
    analytics.addToBags > 0
      ? Number(((analytics.checkoutStarts / analytics.addToBags) * 100).toFixed(1))
      : 0;
  const checkoutToPurchasePct =
    analytics.checkoutStarts > 0
      ? Number(((analytics.purchases / analytics.checkoutStarts) * 100).toFixed(1))
      : 0;

  return jsonResponse({
    analytics,
    abandonedBags,
    topProducts,
    conversion: {
      viewToBagPct,
      bagToCheckoutPct,
      checkoutToPurchasePct,
    },
  });
}

export async function handleUpdateAbandonedBagStatus(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Authentication required." }, 401);

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON payload." }, 400);
  }
  const parsed = UpdateAbandonedBagStatusSchema.safeParse(body);
  if (!parsed.success) {
    return jsonResponse({ error: "Invalid bag update." }, 400);
  }

  const updated = await updateAbandonedBagStatus(user.id, parsed.data.bagId, parsed.data.status);
  if (!updated) {
    return jsonResponse({ error: "Abandoned bag record not found." }, 404);
  }
  return jsonResponse({ bag: updated });
}

export async function handlePublicInquiry(request: Request, slug: string): Promise<Response> {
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

export async function handlePublicStorefrontLogo(slug: string, method: string): Promise<Response> {
  const cleanSlug = slug.toLowerCase().trim();
  if (!SLUG_REGEX.test(cleanSlug)) {
    return jsonResponse({ error: "Shop not found." }, 404);
  }

  const snapshot = await resolvePublishedStorefront(cleanSlug);
  if (!snapshot) {
    return jsonResponse({ error: "Storefront logo not found." }, 404);
  }

  const settingsWs = await getTenantSettingsWorkspace(snapshot.userId);
  const rawLogo = (settingsWs.businessProfile.logoUrl || "").trim();

  const inboxMatch = /^\/api\/inbox\/media\/([^/?#]+)/.exec(rawLogo);
  if (inboxMatch?.[1]) {
    const found = await readTenantInboxMedia(snapshot.userId, decodeURIComponent(inboxMatch[1]));
    if (!found) {
      return new Response(JSON.stringify({ error: "Storefront logo not found." }), {
        status: 404,
        headers: {
          "content-type": "application/json; charset=utf-8",
          "cache-control": "no-store, no-cache, must-revalidate",
        },
      });
    }
    if (method === "HEAD") {
      return new Response(null, {
        status: 200,
        headers: {
          "content-type": found.meta.mimeType,
          "content-length": String(found.bytes.byteLength),
          "cache-control": "private, max-age=300",
          "x-content-type-options": "nosniff",
        },
      });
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

  const catalogMatch = /^\/api\/catalog\/media\/([^/?#]+)/.exec(rawLogo);
  if (catalogMatch?.[1]) {
    const found = await readPublicCatalogMedia(decodeURIComponent(catalogMatch[1]));
    if (!found) {
      return new Response(JSON.stringify({ error: "Storefront logo not found." }), {
        status: 404,
        headers: {
          "content-type": "application/json; charset=utf-8",
          "cache-control": "no-store, no-cache, must-revalidate",
        },
      });
    }
    if (method === "HEAD") {
      return new Response(null, {
        status: 200,
        headers: {
          "content-type": found.meta.mimeType,
          "content-length": String(found.bytes.byteLength),
          "cache-control": "private, max-age=300",
          "x-content-type-options": "nosniff",
        },
      });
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

  return new Response(JSON.stringify({ error: "Storefront logo not found." }), {
    status: 404,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store, no-cache, must-revalidate",
    },
  });
}
