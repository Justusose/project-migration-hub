// Extracted from api.server.ts — behaviour unchanged.
import { computePriceRange } from "../../../lib/catalog";
import { resolveCheckoutDeliveryFee } from "../../../lib/checkout-inventory";
import { computeOrderTotals, createTimelineEvent, formatLineItemsSummary, hydrateOrdersPipelineWorkspace, parseItemsSummaryToLineItems, resolveStorefrontEffectiveOrderStatus, stageToDefaultSupabaseStatus, stripStorefrontSummarySuffix } from "../../../lib/orders-pipeline";
import { formatNaira, type OrderPipelineRecord } from "../../../lib/storefront-types";
import { ackPendingItemsForUser, getNextOrderNumberForUser, getPendingItemsForUser, getStorefrontByUserId, getTenantCatalogWorkspace, getTenantOrdersWorkspace, getTenantPaymentsWorkspace, getTenantSettingsWorkspace, updateTenantOrdersWorkspace } from "../../storefront-store.server";
import { getUserScopedSupabaseClient, verifySupabaseUser } from "../../shared/auth.server";
import { jsonResponse } from "../../shared/http.server";
import { fetchAllRowsPaged } from "../../shared/query.server";
import { hasActiveDocumentSigningKey } from "../../document-links.server";
import { createDocumentToken, ensureCustomerInUserSupabase } from "../../api.server";
import { fetchNextOrderNumberAtomic } from "../../../lib/inbox-helpers";
import { CreateOrderPipelineSchema, UpdateOrderPipelineSchema } from "./schemas";

let warnedMissingDocSigningKey = false;

export async function handleGetOrdersWorkspace(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  const db = getUserScopedSupabaseClient(request);
  if (!user || !db) return jsonResponse({ error: "Authentication required." }, 401);

  const [ordersWs, paymentWs, settingsWs, storefront, pending] = await Promise.all([
    getTenantOrdersWorkspace(user.id),
    getTenantPaymentsWorkspace(user.id),
    getTenantSettingsWorkspace(user.id),
    getStorefrontByUserId(user.id),
    getPendingItemsForUser(user.id),
  ]);

  const [ordersRes, convosRes, msgsRes, customersRes, followUpsRes, productsRes] =
    await Promise.all([
      fetchAllRowsPaged(() => db.from("orders").select("*").order("order_number", { ascending: false })),
      fetchAllRowsPaged(() => db.from("conversations").select("*").order("updated_at", { ascending: false })),
      db
        .from("messages")
        .select("conversation_id,body,sender,created_at")
        .order("created_at", { ascending: false })
        .limit(400),
      fetchAllRowsPaged(() => db.from("customers").select("id,name,phone,channel").order("created_at", { ascending: false })),
      fetchAllRowsPaged(() => db.from("follow_ups").select("id,customer_name,kind,status,scheduled_for,created_at").order("created_at", { ascending: false })),
      fetchAllRowsPaged(() => db.from("products").select("id,name,price").order("created_at", { ascending: true })),
    ]);

  if (ordersRes.error) {
    console.error("[orders/workspace] failed to load orders:", ordersRes.error.message);
    return jsonResponse({ error: "Could not load orders right now." }, 500);
  }

  const orders = ordersRes.data;
  const conversations = convosRes.data;
  const messages = msgsRes.data ?? [];
  const customers = customersRes.data;
  const followUps = followUpsRes.data;
  const products = productsRes.data;

  const canSignDocuments = hasActiveDocumentSigningKey();
  if (!canSignDocuments && !warnedMissingDocSigningKey) {
    warnedMissingDocSigningKey = true;
    console.warn(
      "[orders/workspace] No active DOCUMENT_SIGNING_KEY_<ID> configured; omitting shared document links until configured.",
    );
  }

  const { cards, ordersToPromoteToPaid } = hydrateOrdersPipelineWorkspace({
    orders,
    conversations,
    messages,
    customers,
    followUps,
    pendingOrders: pending.orders,
    paymentTransactions: paymentWs.transactions,
    ordersRecords: ordersWs.records,
    createDocToken: (key, orderNumber) =>
      canSignDocuments
        ? createDocumentToken({
            userId: user.id,
            key,
            ...(orderNumber !== undefined ? { orderNumber } : {}),
          })
        : undefined,
  });

  if (ordersToPromoteToPaid.length > 0) {
    await db
      .from("orders")
      .update({ status: "paid" })
      .in("id", ordersToPromoteToPaid)
      .in("status", ["quoted", "awaiting"]);
  }

  const catalogWs = await getTenantCatalogWorkspace(user.id);
  const catalogMap = catalogWs.products;
  const mergedProducts =
    products.length > 0
      ? products.map((p) => {
          const cat = catalogMap[p.id];
          const range = cat ? computePriceRange(cat) : null;
          return {
            id: p.id,
            name: p.name,
            price: range ? range.minPrice : p.price,
          };
        })
      : (storefront?.products ?? []).map((p) => ({ id: p.id, name: p.name, price: p.price }));

  return jsonResponse({
    cards,
    deliveryAreas: settingsWs.businessProfile.deliveryAreas,
    products: mergedProducts,
    currency: settingsWs.region.currency || "NGN",
    truncated: {
      orders: ordersRes.truncated,
      conversations: convosRes.truncated,
      customers: customersRes.truncated,
      followUps: followUpsRes.truncated,
      products: productsRes.truncated,
    },
  });
}

export async function handleCreateOrderPipeline(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  const db = getUserScopedSupabaseClient(request);
  if (!user || !db) return jsonResponse({ error: "Authentication required." }, 401);

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON payload." }, 400);
  }

  const parsed = CreateOrderPipelineSchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse(
      { error: parsed.error.issues[0]?.message || "Invalid order details." },
      400,
    );
  }

  const input = parsed.data;
  const now = new Date().toISOString();
  const deliverySettings = await getTenantSettingsWorkspace(user.id);
  let validatedDeliveryFee: number;
  try {
    validatedDeliveryFee = resolveCheckoutDeliveryFee(input.deliveryMethod, input.deliveryArea, deliverySettings.businessProfile.deliveryAreas);
  } catch {
    return jsonResponse({ error: "Please select a supported delivery area." }, 400);
  }
  const totals = computeOrderTotals({
    items: input.items,
    deliveryMethod: input.deliveryMethod,
    deliveryFee: validatedDeliveryFee,
    discount: input.discount,
  });

  const ensuredCustomerId = await ensureCustomerInUserSupabase(db, {
    userId: user.id,
    name: input.customerName,
    phone: input.customerPhone,
    channel: input.channel,
  });

  if (input.initialStage === "enquiry") {
    const { data: convo, error: convoErr } = await db
      .from("conversations")
      .insert({
        user_id: user.id,
        customer_name: input.customerName,
        channel: input.channel,
        mode: "you",
      })
      .select("id")
      .single();

    if (convoErr || !convo) {
      if (convoErr) console.error("[orders/create] failed to create enquiry:", convoErr.message);
      return jsonResponse({ error: "Could not create enquiry." }, 500);
    }

    const introText =
      input.enquiryMessage.trim() ||
      (input.items.length > 0
        ? `Inquiry about: ${formatLineItemsSummary(input.items)}`
        : "New customer inquiry");

    await db.from("messages").insert({
      conversation_id: convo.id,
      user_id: user.id,
      sender: "customer",
      body: introText,
    });

    const key = `inq:${convo.id}`;
    const record: OrderPipelineRecord = {
      key,
      conversationId: convo.id,
      customerName: input.customerName,
      customerPhone: input.customerPhone,
      channel: input.channel,
      items: input.items,
      deliveryMethod: input.deliveryMethod,
      deliveryArea: input.deliveryArea,
      deliveryAddress: input.deliveryAddress,
      deliveryFee: totals.deliveryFee,
      subtotal: totals.subtotal,
      discount: totals.discount,
      total: totals.total,
      autoStage: "enquiry",
      useManualOverride: false,
      notes: input.notes,
      cancelled: false,
      cancelledReason: "",
      refundFlag: "none",
      refundAmount: 0,
      refundNote: "",
      timeline: [
        createTimelineEvent("enquiry", `Enquiry logged via ${input.channel}`, "seller", now),
      ],
      createdAt: now,
      updatedAt: now,
    };

    await updateTenantOrdersWorkspace(user.id, (cur) => ({
      ...cur,
      records: { ...cur.records, [key]: record },
    }));

    return jsonResponse({ key, record }, 201);
  }

  const atomicNum = await fetchNextOrderNumberAtomic(
    db as unknown as {
      rpc?: (
        fn: string,
        args?: Record<string, unknown>,
      ) => PromiseLike<{
        data: unknown;
        error: { code?: string; message: string } | null;
      }>;
    },
    user.id,
  );
  let nextOrderNumber = atomicNum;
  if (nextOrderNumber === null) {
    const { data: maxRow } = await db
      .from("orders")
      .select("order_number")
      .order("order_number", { ascending: false })
      .limit(1)
      .maybeSingle();
    const storeNext = await getNextOrderNumberForUser(user.id);
    nextOrderNumber = Math.max((maxRow?.order_number ?? 1000) + 1, storeNext);
  }
  const supabaseStatus = input.initialStage === "quoted" ? "quoted" : "awaiting";
  const summary = formatLineItemsSummary(input.items);

  const createPayload = {
    user_id: user.id,
    order_number: nextOrderNumber,
    customer_name: input.customerName,
    ...(ensuredCustomerId ? { customer_id: ensuredCustomerId } : {}),
    items: summary,
    total: totals.total,
    status: supabaseStatus,
    channel: input.channel,
  };
  const { data: createdOrder, error: orderErr } = await db
    .from("orders")
    .insert(createPayload as never)
    .select("*")
    .single();

  if (orderErr || !createdOrder) {
    if (orderErr) console.error("[orders/create] failed to create order:", orderErr.message);
    return jsonResponse({ error: "Could not create order." }, 500);
  }

  const key = `ord:${createdOrder.id}`;
  const record: OrderPipelineRecord = {
    key,
    orderId: createdOrder.id,
    orderNumber: createdOrder.order_number,
    customerName: createdOrder.customer_name,
    customerPhone: input.customerPhone,
    channel: createdOrder.channel,
    items: input.items,
    deliveryMethod: input.deliveryMethod,
    deliveryArea: input.deliveryArea,
    deliveryAddress: input.deliveryAddress,
    deliveryFee: totals.deliveryFee,
    subtotal: totals.subtotal,
    discount: totals.discount,
    total: totals.total,
    autoStage: input.initialStage,
    useManualOverride: false,
    notes: input.notes,
    cancelled: false,
    cancelledReason: "",
    refundFlag: "none",
    refundAmount: 0,
    refundNote: "",
    ...(input.initialStage === "quoted" ? { quotedAt: now } : {}),
    timeline: [
      createTimelineEvent(
        input.initialStage === "quoted" ? "quoted" : "awaiting_payment",
        input.initialStage === "quoted"
          ? `Quote #${createdOrder.order_number} prepared (${formatNaira(totals.total)})`
          : `Order #${createdOrder.order_number} created — awaiting payment (${formatNaira(totals.total)})`,
        "seller",
        now,
      ),
    ],
    createdAt: createdOrder.created_at,
    updatedAt: now,
  };

  await updateTenantOrdersWorkspace(user.id, (cur) => ({
    ...cur,
    records: { ...cur.records, [key]: record },
  }));

  return jsonResponse({ key, record }, 201);
}

export async function handleUpdateOrderPipeline(request: Request): Promise<Response> {
  const user = await verifySupabaseUser(request);
  const db = getUserScopedSupabaseClient(request);
  if (!user || !db) return jsonResponse({ error: "Authentication required." }, 401);

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON payload." }, 400);
  }

  const parsed = UpdateOrderPipelineSchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse(
      { error: parsed.error.issues[0]?.message || "Invalid update payload." },
      400,
    );
  }

  const input = parsed.data;
  const now = new Date().toISOString();
  const ws = await getTenantOrdersWorkspace(user.id);
  let record: OrderPipelineRecord | undefined = ws.records[input.key];

  // Hydrate missing workspace record cleanly from Supabase if key matches ord:<id> or inq:<id>
  if (!record && input.key.startsWith("ord:")) {
    const orderId = input.key.slice(4);
    const { data: ord, error: ordErr } = await db
      .from("orders")
      .select("*")
      .eq("id", orderId)
      .maybeSingle();
    if (ordErr || !ord) {
      return jsonResponse({ error: "Order not found." }, 404);
    }
    const { data: cust } = await db
      .from("customers")
      .select("phone")
      .ilike("name", ord.customer_name.trim())
      .limit(1)
      .maybeSingle();

    const parsedItems = parseItemsSummaryToLineItems(ord.items, ord.total);
    record = {
      key: input.key,
      orderId: ord.id,
      orderNumber: ord.order_number,
      customerName: ord.customer_name,
      customerPhone: cust?.phone ?? "",
      channel: ord.channel || "WhatsApp",
      items: parsedItems,
      deliveryMethod: "delivery",
      deliveryArea: "",
      deliveryAddress: "",
      deliveryFee: 0,
      subtotal: ord.total,
      discount: 0,
      total: ord.total,
      autoStage:
        ord.status === "delivered"
          ? "delivered"
          : ord.status === "paid" || ord.status === "delivery"
            ? "paid"
            : ord.status === "quoted"
              ? "quoted"
              : "awaiting_payment",
      useManualOverride: false,
      notes: "",
      cancelled: ord.status === "cancelled",
      cancelledReason: "",
      refundFlag: ord.status === "refunded" ? "refunded" : "none",
      refundAmount: 0,
      refundNote: "",
      timeline: [
        createTimelineEvent(
          "system",
          `Order #${ord.order_number} loaded from ${ord.channel}`,
          "auto",
          ord.created_at,
        ),
      ],
      createdAt: ord.created_at,
      updatedAt: ord.updated_at,
    };
  } else if (!record && input.key.startsWith("inq:")) {
    const convoId = input.key.slice(4);
    const { data: convo, error: convoErr } = await db
      .from("conversations")
      .select("*")
      .eq("id", convoId)
      .maybeSingle();
    if (convoErr || !convo) {
      return jsonResponse({ error: "Enquiry conversation not found." }, 404);
    }
    const { data: cust } = await db
      .from("customers")
      .select("phone")
      .ilike("name", convo.customer_name.trim())
      .limit(1)
      .maybeSingle();

    record = {
      key: input.key,
      conversationId: convo.id,
      customerName: convo.customer_name,
      customerPhone: cust?.phone ?? "",
      channel: convo.channel || "WhatsApp",
      items: [],
      deliveryMethod: "delivery",
      deliveryArea: "",
      deliveryAddress: "",
      deliveryFee: 0,
      subtotal: 0,
      discount: 0,
      total: 0,
      autoStage: "enquiry",
      useManualOverride: false,
      notes: "",
      cancelled: false,
      cancelledReason: "",
      refundFlag: "none",
      refundAmount: 0,
      refundNote: "",
      timeline: [
        createTimelineEvent(
          "enquiry",
          `Customer inquiry started on ${convo.channel || "WhatsApp"}`,
          "customer",
          convo.created_at,
        ),
      ],
      createdAt: convo.created_at,
      updatedAt: convo.updated_at,
    };
  } else if (!record && input.key.startsWith("ref:")) {
    const refId = input.key.slice(4);
    const [pending, paymentWs] = await Promise.all([
      getPendingItemsForUser(user.id),
      getTenantPaymentsWorkspace(user.id),
    ]);
    const pendingOrd = pending.orders.find(
      (o) => o.id === refId || o.paymentReference?.trim() === refId,
    );
    const tx =
      paymentWs.transactions[input.key] ??
      (pendingOrd?.paymentReference
        ? Object.values(paymentWs.transactions).find(
            (t) =>
              t.reference?.trim().toLowerCase() ===
              pendingOrd.paymentReference?.trim().toLowerCase(),
          )
        : undefined);
    if (pendingOrd || tx) {
      const custName = pendingOrd?.customerName || tx?.customerName || "Customer";
      const targetNum = pendingOrd?.orderNumber ?? tx?.orderNumber;
      const effectiveStatus = resolveStorefrontEffectiveOrderStatus({
        pendingStatus: pendingOrd?.status,
        paymentStatus: tx?.status,
      });
      const summary = pendingOrd?.itemsSummary || tx?.itemsSummary || "Storefront order";
      const total = pendingOrd?.total ?? tx?.orderAmount ?? 0;
      const channel = pendingOrd?.channel || tx?.channel || "Website · Paystack";

      let existingSupa: {
        id: string;
        order_number: number;
        status: string;
        created_at: string;
        updated_at: string;
      } | null = null;
      if (targetNum) {
        const { data: matchRows } = await db
          .from("orders")
          .select("id,order_number,status,created_at,updated_at,customer_name")
          .eq("order_number", targetNum)
          .limit(5);
        existingSupa =
          (matchRows ?? []).find(
            (r) => r.customer_name.trim().toLowerCase() === custName.trim().toLowerCase(),
          ) ?? null;
      }

      let supaId = existingSupa?.id;
      let supaNum = existingSupa?.order_number ?? targetNum ?? 1001;
      let supaCreatedAt = existingSupa?.created_at ?? pendingOrd?.createdAt ?? tx?.createdAt ?? now;
      let supaUpdatedAt = existingSupa?.updated_at ?? tx?.updatedAt ?? now;

      if (!supaId) {
        let desiredNum = targetNum;
        if (desiredNum === undefined) {
          const atomicNum = await fetchNextOrderNumberAtomic(
            db as unknown as {
              rpc?: (
                fn: string,
                args?: Record<string, unknown>,
              ) => PromiseLike<{
                data: unknown;
                error: { code?: string; message: string } | null;
              }>;
            },
            user.id,
          );
          if (atomicNum !== null) {
            desiredNum = atomicNum;
          } else {
            const { data: maxRow } = await db
              .from("orders")
              .select("order_number")
              .order("order_number", { ascending: false })
              .limit(1)
              .maybeSingle();
            const storeNext = await getNextOrderNumberForUser(user.id);
            desiredNum = Math.max((maxRow?.order_number ?? 1000) + 1, storeNext);
          }
        }
        const { data: created } = await db
          .from("orders")
          .insert({
            user_id: user.id,
            order_number: desiredNum,
            customer_name: custName,
            items: summary,
            total,
            status: effectiveStatus,
            channel,
          })
          .select("id,order_number,created_at,updated_at")
          .single();
        if (created) {
          supaId = created.id;
          supaNum = created.order_number;
          supaCreatedAt = created.created_at;
          supaUpdatedAt = created.updated_at;
        }
      } else if (
        effectiveStatus === "paid" &&
        (existingSupa?.status === "awaiting" || existingSupa?.status === "quoted")
      ) {
        await db.from("orders").update({ status: "paid" }).eq("id", supaId);
      }

      if (pendingOrd && supaId) {
        await ackPendingItemsForUser(user.id, [pendingOrd.id], []);
      }

      const parsedItems = parseItemsSummaryToLineItems(
        stripStorefrontSummarySuffix(summary),
        total,
      );
      record = {
        key: supaId ? `ord:${supaId}` : input.key,
        ...(supaId ? { orderId: supaId } : {}),
        orderNumber: supaNum,
        customerName: custName,
        customerPhone: pendingOrd?.customerPhone || tx?.customerPhone || "",
        channel,
        items: parsedItems,
        deliveryMethod:
          /Store pickup\b/i.test(summary) ||
          /^Store Pickup\b/i.test(pendingOrd?.deliveryAddress ?? "")
            ? "pickup"
            : "delivery",
        deliveryArea: "",
        deliveryAddress: pendingOrd?.deliveryAddress ?? "",
        deliveryFee: 0,
        subtotal: total,
        discount: 0,
        total,
        autoStage: effectiveStatus === "paid" ? "paid" : "awaiting_payment",
        useManualOverride: false,
        notes: pendingOrd?.note ? `Checkout note: ${pendingOrd.note}` : "",
        cancelled: false,
        cancelledReason: "",
        refundFlag: "none",
        refundAmount: 0,
        refundNote: "",
        ...(effectiveStatus === "paid" ? { paidAt: tx?.paidAt || now } : {}),
        timeline: [
          createTimelineEvent(
            "awaiting_payment",
            `Order #${supaNum} placed via ${channel}`,
            "customer",
            supaCreatedAt,
          ),
          ...(effectiveStatus === "paid"
            ? [
                createTimelineEvent(
                  "payment",
                  "Paystack payment confirmed",
                  "payment",
                  tx?.paidAt || supaUpdatedAt,
                ),
              ]
            : []),
        ],
        createdAt: supaCreatedAt,
        updatedAt: supaUpdatedAt,
      };
    }
  }

  if (!record) {
    return jsonResponse({ error: "Pipeline record not found." }, 404);
  }

  const nextItems = input.items !== undefined ? input.items : record.items;
  const nextMethod = input.deliveryMethod ?? record.deliveryMethod;
  const nextArea = input.deliveryArea !== undefined ? input.deliveryArea : record.deliveryArea;
  const nextAddress =
    input.deliveryAddress !== undefined ? input.deliveryAddress : record.deliveryAddress;
  let nextFeeInput = record.deliveryFee;
  // Do not recalculate historical/settled orders when unrelated actions are taken.
  if (input.deliveryMethod !== undefined || input.deliveryArea !== undefined || input.deliveryFee !== undefined) {
    const deliverySettings = await getTenantSettingsWorkspace(user.id);
    try {
      nextFeeInput = resolveCheckoutDeliveryFee(nextMethod, nextArea, deliverySettings.businessProfile.deliveryAreas);
    } catch {
      return jsonResponse({ error: "Please select a supported delivery area." }, 400);
    }
  }
  const nextDiscount = input.discount !== undefined ? input.discount : record.discount;

  const totals = computeOrderTotals({
    items: nextItems,
    deliveryMethod: nextMethod,
    deliveryFee: nextFeeInput,
    discount: nextDiscount,
    fallbackSubtotal: nextItems.length === 0 ? record.subtotal : 0,
  });

  const nextPhone = input.customerPhone !== undefined ? input.customerPhone : record.customerPhone;
  const nextNotes = input.notes !== undefined ? input.notes : record.notes;
  const newEvents = [...record.timeline];

  if (nextPhone && nextPhone !== record.customerPhone) {
    await ensureCustomerInUserSupabase(db, {
      userId: user.id,
      name: record.customerName,
      phone: nextPhone,
      channel: record.channel,
    });
  }

  if (input.deliveryFee !== undefined && totals.deliveryFee !== record.deliveryFee) {
    newEvents.unshift(
      createTimelineEvent(
        "delivery_fee",
        nextMethod === "pickup"
          ? "Switched to pickup (₦0 delivery fee)"
          : `Delivery fee updated to ${formatNaira(totals.deliveryFee)}${nextArea ? ` (${nextArea})` : ""}`,
        "seller",
        now,
      ),
    );
  } else if (input.items !== undefined && totals.subtotal !== record.subtotal) {
    newEvents.unshift(
      createTimelineEvent(
        "system",
        `Items updated (${formatLineItemsSummary(nextItems)} · ${formatNaira(totals.total)})`,
        "seller",
        now,
      ),
    );
  }

  let updatedOrderId = record.orderId;
  let updatedOrderNumber = record.orderNumber;
  let finalKey = record.key;
  let quotedAt = record.quotedAt;
  let paidAt = record.paidAt;
  let deliveredAt = record.deliveredAt;
  let lastReminderAt = record.lastReminderAt;
  let cancelled = input.cancelled ?? record.cancelled;
  const cancelledReason =
    input.cancelledReason !== undefined ? input.cancelledReason : record.cancelledReason;
  let cancelledAt = record.cancelledAt;
  let refundFlag = input.refundFlag ?? record.refundFlag;
  const refundAmount = input.refundAmount ?? record.refundAmount;
  const refundNote = input.refundNote !== undefined ? input.refundNote : record.refundNote;
  let useManualOverride =
    input.useManualOverride !== undefined ? input.useManualOverride : record.useManualOverride;
  let manualStage = input.manualStage ?? record.manualStage;
  let autoStage = record.autoStage;

  // Helper to materialize Supabase order if upgrading from Enquiry
  const ensureSupabaseOrder = async (targetStatus: string) => {
    const itemsSummary = formatLineItemsSummary(nextItems);
    if (updatedOrderId) {
      await db
        .from("orders")
        .update({
          status: targetStatus,
          items: itemsSummary,
          total: totals.total,
        })
        .eq("id", updatedOrderId);
      return;
    }

    const atomicNum = await fetchNextOrderNumberAtomic(
      db as unknown as {
        rpc?: (
          fn: string,
          args?: Record<string, unknown>,
        ) => PromiseLike<{
          data: unknown;
          error: { code?: string; message: string } | null;
        }>;
      },
      user.id,
    );
    let nextNum = atomicNum;
    if (nextNum === null) {
      const { data: maxRow } = await db
        .from("orders")
        .select("order_number")
        .order("order_number", { ascending: false })
        .limit(1)
        .maybeSingle();
      const storeNext = await getNextOrderNumberForUser(user.id);
      nextNum = Math.max((maxRow?.order_number ?? 1000) + 1, storeNext);
    }
    const { data: created, error: createErr } = await db
      .from("orders")
      .insert({
        user_id: user.id,
        order_number: nextNum,
        customer_name: record.customerName,
        items: itemsSummary,
        total: totals.total,
        status: targetStatus,
        channel: record.channel,
      })
      .select("*")
      .single();
    if (!createErr && created) {
      updatedOrderId = created.id;
      updatedOrderNumber = created.order_number;
      finalKey = `ord:${created.id}`;
    }
  };

  switch (input.action) {
    case "convert_to_quote": {
      quotedAt = now;
      autoStage = "quoted";
      useManualOverride = false;
      await ensureSupabaseOrder("quoted");
      newEvents.unshift(
        createTimelineEvent(
          "quoted",
          `Quote ${updatedOrderNumber ? `#${updatedOrderNumber} ` : ""}prepared (${formatNaira(totals.total)})`,
          "seller",
          now,
        ),
      );
      break;
    }
    case "convert_to_awaiting": {
      autoStage = "awaiting_payment";
      useManualOverride = false;
      await ensureSupabaseOrder("awaiting");
      newEvents.unshift(
        createTimelineEvent(
          "awaiting_payment",
          `Moved to awaiting payment (${formatNaira(totals.total)})`,
          "seller",
          now,
        ),
      );
      break;
    }
    case "mark_paid": {
      paidAt = paidAt || now;
      autoStage = "paid";
      useManualOverride = false;
      await ensureSupabaseOrder("paid");
      newEvents.unshift(
        createTimelineEvent("payment", "Payment received and matched by seller", "seller", now),
      );
      break;
    }
    case "mark_delivery_transit": {
      await ensureSupabaseOrder("delivery");
      newEvents.unshift(
        createTimelineEvent(
          "system",
          `Rider dispatched${nextArea ? ` to ${nextArea}` : ""}`,
          "seller",
          now,
        ),
      );
      break;
    }
    case "mark_delivered": {
      deliveredAt = now;
      autoStage = "delivered";
      useManualOverride = false;
      await ensureSupabaseOrder("delivered");
      newEvents.unshift(createTimelineEvent("delivered", "Marked as delivered", "seller", now));
      break;
    }
    case "set_override": {
      if (input.manualStage) {
        manualStage = input.manualStage;
        useManualOverride = true;
        if (updatedOrderId && !cancelled && refundFlag !== "refunded") {
          const targetStatus = stageToDefaultSupabaseStatus(input.manualStage);
          if (targetStatus !== "enquiry") {
            await ensureSupabaseOrder(targetStatus);
          }
        }
        newEvents.unshift(
          createTimelineEvent(
            "override",
            `Stage manually pinned to ${input.manualStage.replace(/_/g, " ")}`,
            "seller",
            now,
          ),
        );
      }
      break;
    }
    case "clear_override": {
      useManualOverride = false;
      newEvents.unshift(
        createTimelineEvent("override", "Resumed automatic stage progression", "seller", now),
      );
      break;
    }
    case "set_cancel": {
      cancelled = Boolean(input.cancelled);
      cancelledAt = cancelled ? now : undefined;
      if (updatedOrderId) {
        const restoredStatus = deliveredAt
          ? "delivered"
          : paidAt
            ? "paid"
            : quotedAt
              ? "quoted"
              : "awaiting";
        await db
          .from("orders")
          .update({ status: cancelled ? "cancelled" : restoredStatus })
          .eq("id", updatedOrderId);
      }
      newEvents.unshift(
        createTimelineEvent(
          "cancelled",
          cancelled
            ? `Order cancelled${cancelledReason ? `: ${cancelledReason}` : ""}`
            : "Cancellation flag cleared",
          "seller",
          now,
        ),
      );
      break;
    }
    case "set_refund": {
      refundFlag = input.refundFlag ?? "none";
      if (updatedOrderId) {
        const nextStatus =
          refundFlag === "refunded"
            ? "refunded"
            : cancelled
              ? "cancelled"
              : deliveredAt
                ? "delivered"
                : paidAt
                  ? "paid"
                  : "awaiting";
        await db.from("orders").update({ status: nextStatus }).eq("id", updatedOrderId);
      }
      const refundLabel =
        refundFlag === "none"
          ? "Manual refund reconciliation cleared"
          : refundFlag === "requested"
            ? "Manual refund request recorded"
            : refundFlag === "partial"
              ? `Manual partial refund reconciled${refundAmount > 0 ? ` (${formatNaira(refundAmount)})` : ""}`
              : refundFlag === "refunded"
                ? `Manual full refund reconciled${refundAmount > 0 ? ` (${formatNaira(refundAmount)})` : ""}`
                : `Manual refund status: ${refundFlag}`;
      newEvents.unshift(createTimelineEvent("refund", refundLabel, "seller", now));
      break;
    }
    case "save_notes": {
      newEvents.unshift(createTimelineEvent("note", "Internal notes updated", "seller", now));
      break;
    }
    case "log_reminder": {
      lastReminderAt = now;
      newEvents.unshift(
        createTimelineEvent(
          "follow_up",
          input.reminderLabel || "Payment link / reminder sent",
          "seller",
          now,
        ),
      );
      break;
    }
    case "log_followup": {
      lastReminderAt = now;
      newEvents.unshift(
        createTimelineEvent(
          "follow_up",
          input.reminderLabel || "Post-delivery follow-up check-in sent",
          "seller",
          now,
        ),
      );
      break;
    }
    case "save_details": {
      if (updatedOrderId) {
        await db
          .from("orders")
          .update({
            items: formatLineItemsSummary(nextItems),
            total: totals.total,
          })
          .eq("id", updatedOrderId);
      }
      break;
    }
  }

  const updatedRecord: OrderPipelineRecord = {
    ...record,
    key: finalKey,
    ...(updatedOrderId ? { orderId: updatedOrderId } : {}),
    ...(updatedOrderNumber ? { orderNumber: updatedOrderNumber } : {}),
    items: nextItems,
    deliveryMethod: nextMethod,
    deliveryArea: nextArea,
    deliveryAddress: nextAddress,
    deliveryFee: totals.deliveryFee,
    subtotal: totals.subtotal,
    discount: totals.discount,
    total: totals.total,
    customerPhone: nextPhone,
    notes: nextNotes,
    autoStage,
    ...(manualStage ? { manualStage } : {}),
    useManualOverride,
    cancelled,
    cancelledReason,
    ...(cancelledAt ? { cancelledAt } : {}),
    refundFlag,
    refundAmount,
    refundNote,
    ...(quotedAt ? { quotedAt } : {}),
    ...(paidAt ? { paidAt } : {}),
    ...(deliveredAt ? { deliveredAt } : {}),
    ...(lastReminderAt ? { lastReminderAt } : {}),
    timeline: newEvents.slice(0, 120),
    updatedAt: now,
  };

  await updateTenantOrdersWorkspace(user.id, (cur) => {
    const nextRecords = { ...cur.records };
    if (finalKey !== record.key && record.key.startsWith("inq:")) {
      // Mark old inquiry record with linked orderId so it no longer duplicates as an open inquiry
      nextRecords[record.key] = {
        ...record,
        ...(updatedOrderId ? { orderId: updatedOrderId } : {}),
        ...(updatedOrderNumber ? { orderNumber: updatedOrderNumber } : {}),
        updatedAt: now,
      };
    }
    nextRecords[finalKey] = updatedRecord;
    return {
      ...cur,
      records: nextRecords,
    };
  });

  return jsonResponse({ record: updatedRecord });
}
