// Extracted from api.server.ts — behaviour unchanged.
import { type Database } from "../../../integrations/supabase/types";
import { formatLineItemsSummary, parseItemsSummaryToLineItems } from "../../../lib/orders-pipeline";
import { computeSharedFeeSplit, isPaymentCompletedStatus, matchPaymentStatus, type PublicDocumentLineItem, type PublicOrderDocument } from "../../../lib/payments-ledger";
import { isSafeHttpOrLocalUrl } from "../../../lib/storefront-types";
import { DOCUMENT_PRIVATE_HEADERS, DocumentLinksUnavailableError, checkDocumentAccess, issueDocumentToken, peekDocumentToken, revokeDocumentLinks } from "../../document-links.server";
import { getPendingOrderByNumber, getStorefrontByUserId, getSupabaseAdminConfig, getTenantOrdersWorkspace, getTenantPaymentsWorkspace, getTenantSettingsWorkspace, readPublicCatalogMedia, readTenantInboxMedia } from "../../storefront-store.server";
import { type DocumentType } from "@/lib/document-token";
import { createClient } from "@supabase/supabase-js";
import { z } from "zod";
import { verifySupabaseUser } from "../../shared/auth.server";
import { jsonResponse } from "../../shared/http.server";
import { getPlatformSupportInfo, maskEmail, maskPhone } from "../../api.server";

export type DocumentAccessGrant = {
  verified: { u: string; k: string; n?: number | undefined };
  owner: boolean;
  allowedTypes: DocumentType[];
};

/** Owner session sees every type; everyone else needs a valid, unrevoked, type-bound link. */
export async function resolveDocumentAccess(
  request: Request,
  token: string,
  requestedType: DocumentType | null,
): Promise<DocumentAccessGrant | Response> {
  if (request.headers.get("authorization")) {
    const peek = peekDocumentToken(token);
    const user = peek ? await verifySupabaseUser(request) : null;
    if (peek && user && user.id === peek.u) {
      return {
        verified: { u: peek.u, k: peek.k, ...(peek.n !== undefined ? { n: peek.n } : {}) },
        owner: true,
        allowedTypes: ["invoice", "receipt"],
      };
    }
  }
  let res;
  try {
    res = await checkDocumentAccess(token, requestedType);
  } catch (err) {
    if (err instanceof DocumentLinksUnavailableError) {
      console.error("[documents] access check unavailable");
      return jsonResponse({ error: "Documents are temporarily unavailable. Please try again shortly." }, 503, DOCUMENT_PRIVATE_HEADERS);
    }
    throw err;
  }
  if (!res.ok) {
    const code =
      res.reason === "expired" || res.reason === "legacy_retired"
        ? "LINK_EXPIRED"
        : res.reason === "revoked"
          ? "LINK_REVOKED"
          : "LINK_INVALID";
    return jsonResponse(
      { error: "This link is no longer valid. Please ask the seller for a new one.", code },
      code === "LINK_INVALID" ? 404 : 410,
      DOCUMENT_PRIVATE_HEADERS,
    );
  }
  const t = res.token;
  return {
    verified: { u: t.u, k: t.k, ...(t.n !== undefined ? { n: t.n } : {}) },
    owner: false,
    allowedTypes: res.allowedTypes,
  };
}

export async function handleGetPublicDocumentLogo(request: Request, token: string): Promise<Response> {
  const grant = await resolveDocumentAccess(request, token, null);
  if (grant instanceof Response) return grant;
  const verified = grant.verified;

  const settingsWs = await getTenantSettingsWorkspace(verified.u);
  const rawLogo = (settingsWs.businessProfile.logoUrl || "").trim();
  const inboxMatch = /^\/api\/inbox\/media\/([^/?#]+)/.exec(rawLogo);
  if (inboxMatch?.[1]) {
    const found = await readTenantInboxMedia(verified.u, decodeURIComponent(inboxMatch[1]));
    if (!found) {
      return jsonResponse({ error: "Merchant logo not found." }, 404);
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
      return jsonResponse({ error: "Merchant logo not found." }, 404);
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

  return jsonResponse({ error: "Merchant logo not found." }, 404);
}

export const DocumentLinkManageSchema = z.object({
  action: z.enum(["revoke", "regenerate"]),
  key: z.string().trim().min(1).max(300),
  type: z.enum(["all", "invoice", "receipt"]).default("all"),
  reason: z.string().trim().max(500).default(""),
  orderNumber: z.number().int().positive().optional(),
});

/** Merchant-only: cancel shared links for one of their documents, optionally issuing fresh ones. */
export async function handleManageDocumentLinks(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  if (!user) return jsonResponse({ error: "Sign in required." }, 401);
  const parsed = DocumentLinkManageSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return jsonResponse({ error: "Invalid request." }, 400);
  const { action, key, type, reason } = parsed.data;
  const hintedOrderNumber = parsed.data.orderNumber;

  // Ownership: the document must belong to the signed-in merchant.
  const [paymentWs, ordersWs] = await Promise.all([
    getTenantPaymentsWorkspace(user.id),
    getTenantOrdersWorkspace(user.id),
  ]);
  const tx = paymentWs.transactions[key];
  const rec = ordersWs.records[key];
  let orderNumber: number | undefined = tx?.orderNumber ?? rec?.orderNumber;
  let owned = Boolean(tx || rec);
  if (!owned && key.startsWith("ord:")) {
    const cfg = getSupabaseAdminConfig();
    if (cfg) {
      const admin = createClient<Database>(cfg.url, cfg.serviceKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const { data } = await admin
        .from("orders")
        .select("id,order_number")
        .eq("id", key.slice(4))
        .eq("user_id", user.id)
        .maybeSingle();
      if (data) {
        owned = true;
        orderNumber = orderNumber ?? (data as { order_number?: number }).order_number ?? undefined;
      }
    }
  }
  if (!owned && key.startsWith("ref:") && hintedOrderNumber !== undefined) {
    const pending = await getPendingOrderByNumber(user.id, hintedOrderNumber);
    if (pending && `ref:${pending.id}` === key) {
      owned = true;
      orderNumber = hintedOrderNumber;
    }
  }
  if (!owned) return jsonResponse({ error: "Document not found." }, 404);

  try {
    const revokedAt = await revokeDocumentLinks({
      userId: user.id,
      documentKey: key,
      documentType: type,
      reason: reason || (action === "regenerate" ? "regenerated" : "revoked by merchant"),
      revokedBy: user.impersonatedBy?.adminId ?? user.id,
    });
    if (action === "revoke") return jsonResponse({ ok: true });
    const paid = tx ? isPaymentCompletedStatus(tx.status) : false;
    const issue = (t: DocumentType) =>
      issueDocumentToken({
        userId: user.id,
        key,
        type: t,
        nowMs: revokedAt + 1000,
        ...(orderNumber !== undefined ? { orderNumber } : {}),
      });
    const invoiceToken = issue("invoice");
    const receiptToken = paid ? issue("receipt") : null;
    const origin = new URL(request.url).origin;
    return jsonResponse({
      ok: true,
      invoiceToken,
      invoiceUrl: `${origin}/doc/${encodeURIComponent(invoiceToken)}?type=invoice`,
      receiptUrl: receiptToken
        ? `${origin}/doc/${encodeURIComponent(receiptToken)}?type=receipt`
        : null,
    });
  } catch (err) {
    if (err instanceof DocumentLinksUnavailableError) {
      return jsonResponse({ error: "Could not update document links right now." }, 503);
    }
    throw err;
  }
}

export async function handleGetPublicDocument(request: Request, token: string): Promise<Response> {
  const rawType = new URL(request.url).searchParams.get("type");
  const requestedType: DocumentType | null =
    rawType === "invoice" || rawType === "receipt" ? rawType : null;
  const grant = await resolveDocumentAccess(request, token, requestedType);
  if (grant instanceof Response) return grant;
  const verified = grant.verified;

  const [paymentWs, ordersWs, settingsWs, storefront, pendingByNum] = await Promise.all([
    getTenantPaymentsWorkspace(verified.u),
    getTenantOrdersWorkspace(verified.u),
    getTenantSettingsWorkspace(verified.u),
    getStorefrontByUserId(verified.u),
    verified.n !== undefined
      ? getPendingOrderByNumber(verified.u, verified.n)
      : Promise.resolve(null),
  ]);

  let txRecord = paymentWs.transactions[verified.k];
  if (!txRecord && verified.k.startsWith("ord:")) {
    const targetId = verified.k.slice(4);
    txRecord = Object.values(paymentWs.transactions).find((t) => t.orderId === targetId);
  }
  if (!txRecord && verified.n !== undefined) {
    txRecord = Object.values(paymentWs.transactions).find((t) => t.orderNumber === verified.n);
  }

  let pipelineRecord = ordersWs.records[verified.k];
  if (!pipelineRecord && verified.k.startsWith("ord:")) {
    const targetId = verified.k.slice(4);
    pipelineRecord = Object.values(ordersWs.records).find((r) => r.orderId === targetId);
  }
  if (!pipelineRecord && verified.n !== undefined) {
    pipelineRecord = Object.values(ordersWs.records).find((r) => r.orderNumber === verified.n);
  }

  const cfg = getSupabaseAdminConfig();
  let supaOrder: Database["public"]["Tables"]["orders"]["Row"] | null = null;
  let supaProfile: Pick<
    Database["public"]["Tables"]["profiles"]["Row"],
    "business_name" | "phone" | "site_domain"
  > | null = null;
  let customerPhoneFromDb = "";
  let merchantEmail = "";

  if (cfg) {
    try {
      const admin = createClient<Database>(cfg.url, cfg.serviceKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const orderNumHint = txRecord?.orderNumber ?? pipelineRecord?.orderNumber ?? verified.n;

      const [profileRes, orderRes, authUserRes] = await Promise.all([
        admin
          .from("profiles")
          .select("business_name,phone,site_domain")
          .eq("id", verified.u)
          .maybeSingle(),
        verified.k.startsWith("ord:")
          ? admin
              .from("orders")
              .select("*")
              .eq("user_id", verified.u)
              .eq("id", verified.k.slice(4))
              .maybeSingle()
          : orderNumHint !== undefined
            ? admin
                .from("orders")
                .select("*")
                .eq("user_id", verified.u)
                .eq("order_number", orderNumHint)
                .maybeSingle()
            : Promise.resolve({ data: null }),
        admin.auth.admin.getUserById(verified.u),
      ]);

      supaProfile = profileRes.data ?? null;
      supaOrder = orderRes.data ?? null;
      merchantEmail = authUserRes.data?.user?.email || "";

      const lookupName =
        txRecord?.customerName ||
        pipelineRecord?.customerName ||
        supaOrder?.customer_name ||
        pendingByNum?.customerName ||
        "";
      if (
        lookupName &&
        !txRecord?.customerPhone &&
        !pipelineRecord?.customerPhone &&
        !pendingByNum?.customerPhone
      ) {
        const custRes = await admin
          .from("customers")
          .select("phone")
          .eq("user_id", verified.u)
          .ilike("name", lookupName.trim())
          .limit(1)
          .maybeSingle();
        customerPhoneFromDb = custRes.data?.phone || "";
      }
    } catch {
      // Non-fatal: continue hydrating from local JSON/storage records
    }
  }

  const orderNumber =
    txRecord?.orderNumber ??
    pipelineRecord?.orderNumber ??
    supaOrder?.order_number ??
    pendingByNum?.orderNumber ??
    verified.n;

  const pendingOrder =
    pendingByNum ??
    (orderNumber !== undefined ? await getPendingOrderByNumber(verified.u, orderNumber) : null);

  if (!txRecord && !pipelineRecord && !supaOrder && !pendingOrder) {
    return jsonResponse({ error: "Invoice or receipt not found." }, 404);
  }

  const orderAmount = Math.max(
    0,
    txRecord?.orderAmount || pipelineRecord?.total || supaOrder?.total || pendingOrder?.total || 0,
  );
  const feeSplit = computeSharedFeeSplit(orderAmount);
  const checkoutAmount = txRecord?.checkoutAmount || feeSplit.checkoutAmount;
  const customerFeeShare = txRecord?.customerFeeShare ?? feeSplit.customerFeeShare;
  const supabaseStatus =
    supaOrder?.status ?? (pendingOrder?.status === "paid" ? "paid" : undefined);

  const inferredPaid =
    txRecord?.amountPaid !== undefined && txRecord.amountPaid > 0
      ? txRecord.amountPaid
      : supabaseStatus === "paid" || supabaseStatus === "delivery" || supabaseStatus === "delivered"
        ? orderAmount
        : 0;

  const match = matchPaymentStatus({
    amountPaid: inferredPaid,
    expectedCheckoutAmount: checkoutAmount,
    orderAmount,
    paystackStatus: txRecord?.paystackStatus,
    expiresAt: txRecord?.expiresAt,
    supabaseOrderStatus: supabaseStatus,
  });
  const isPaid = isPaymentCompletedStatus(match.status, supabaseStatus);
  const paidAt =
    txRecord?.paidAt ||
    (isPaid ? pipelineRecord?.paidAt || supaOrder?.updated_at || supaOrder?.created_at : undefined);

  const rawItemsSummary =
    txRecord?.itemsSummary ||
    supaOrder?.items ||
    pendingOrder?.itemsSummary ||
    (pipelineRecord?.items?.length ? formatLineItemsSummary(pipelineRecord.items) : "") ||
    "Order items";

  const deliveryFee =
    pipelineRecord && pipelineRecord.deliveryMethod !== "pickup"
      ? Math.max(0, pipelineRecord.deliveryFee)
      : 0;
  const discount = Math.max(0, pipelineRecord?.discount ?? 0);
  const itemsTotalFallback = Math.max(0, orderAmount - deliveryFee + discount);

  const parsedItems =
    pipelineRecord?.items && pipelineRecord.items.length > 0
      ? pipelineRecord.items
      : parseItemsSummaryToLineItems(rawItemsSummary, itemsTotalFallback);

  const items: PublicDocumentLineItem[] = parsedItems.map((it) => {
    const qty = Math.max(1, it.qty || 1);
    const unitPrice = Math.max(0, it.unitPrice || 0);
    return {
      name: it.name || "Item",
      ...(it.size?.trim() ? { size: it.size.trim() } : {}),
      qty,
      unitPrice,
      lineTotal: qty * unitPrice,
    };
  });

  if (items.length === 0) {
    items.push({
      name: rawItemsSummary,
      qty: 1,
      unitPrice: itemsTotalFallback || orderAmount,
      lineTotal: itemsTotalFallback || orderAmount,
    });
  }

  const itemsSum = items.reduce((sum, it) => sum + it.lineTotal, 0);
  const subtotal = pipelineRecord?.subtotal || itemsSum || orderAmount;

  const rawLogoUrl = (settingsWs.businessProfile.logoUrl || "").trim();
  const safeLogoUrl = /^\/api\/inbox\/media\/([^/?#]+)/.test(rawLogoUrl)
    ? `/api/documents/${encodeURIComponent(token)}/logo`
    : rawLogoUrl && isSafeHttpOrLocalUrl(rawLogoUrl)
      ? rawLogoUrl
      : null;

  const doc: PublicOrderDocument = {
    token,
    ...(orderNumber !== undefined ? { orderNumber } : {}),
    reference: txRecord?.reference || pendingOrder?.paymentReference || "",
    status: match.status,
    isPaid,
    channel:
      txRecord?.channel ||
      pipelineRecord?.channel ||
      supaOrder?.channel ||
      pendingOrder?.channel ||
      "WhatsApp",
    issuedAt:
      txRecord?.createdAt ||
      pipelineRecord?.createdAt ||
      supaOrder?.created_at ||
      pendingOrder?.createdAt ||
      new Date().toISOString(),
    ...(paidAt ? { paidAt } : {}),
    ...(txRecord?.expiresAt ? { expiresAt: txRecord.expiresAt } : {}),
    business: {
      name: supaProfile?.business_name || storefront?.businessName || "Oja Merchant",
      tagline: settingsWs.businessProfile.tagline || storefront?.headline || "",
      city: settingsWs.businessProfile.city || "",
      phone: supaProfile?.phone || storefront?.whatsappPhone || "",
      email: merchantEmail,
      logoUrl: safeLogoUrl,
      ...(storefront?.published && storefront.slug ? { slug: storefront.slug } : {}),
    },
    customer: {
      name:
        txRecord?.customerName ||
        pipelineRecord?.customerName ||
        supaOrder?.customer_name ||
        pendingOrder?.customerName ||
        "Customer",
      phone:
        txRecord?.customerPhone ||
        pipelineRecord?.customerPhone ||
        pendingOrder?.customerPhone ||
        customerPhoneFromDb ||
        "",
      email: txRecord?.customerEmail || pendingOrder?.customerEmail || "",
      deliveryMethod: pipelineRecord?.deliveryMethod ?? "delivery",
      deliveryArea: pipelineRecord?.deliveryArea || "",
      deliveryAddress: pipelineRecord?.deliveryAddress || pendingOrder?.deliveryAddress || "",
    },
    items,
    itemsSummary: rawItemsSummary,
    subtotal,
    deliveryFee,
    discount,
    orderAmount,
    customerFeeShare,
    checkoutAmount,
    amountPaid: inferredPaid || (isPaid ? checkoutAmount : 0),
    balanceDue: isPaid ? 0 : match.balanceDue,
    overpaidBy: match.overpaidBy,
    currency: settingsWs.payments.checkoutCurrency || "NGN",
    paymentUrl: isPaid ? "" : txRecord?.paymentUrl || pendingOrder?.paymentUrl || "",
    paystackChannel: txRecord?.paystackChannel || "",
    refundStatus: txRecord?.refundStatus ?? pipelineRecord?.refundFlag ?? "none",
    refundAmount: txRecord?.refundAmount ?? pipelineRecord?.refundAmount ?? 0,
    refundReference: txRecord?.refundReference || "",
    platform: getPlatformSupportInfo(),
  };

  doc.allowedTypes = grant.allowedTypes;
  doc.ownerView = grant.owner;
  if (!grant.owner) {
    doc.customer.phone = maskPhone(doc.customer.phone);
    doc.customer.email = maskEmail(doc.customer.email);
  }
  return jsonResponse(doc, 200, DOCUMENT_PRIVATE_HEADERS);
}
