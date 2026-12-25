import type {
  OrderDeliveryMethod,
  OrderLineItem,
  OrderPipelineRecord,
  OrderPipelineStage,
  OrderRefundFlag,
  OrderTimelineEvent,
} from "./storefront-types";

export interface PipelineStageMeta {
  id: OrderPipelineStage;
  label: string;
  shortLabel: string;
  description: string;
  accentDot: string;
  badgeBg: string;
  badgeText: string;
}

export const PIPELINE_STAGES: PipelineStageMeta[] = [
  {
    id: "enquiry",
    label: "Enquiry",
    shortLabel: "Enquiry",
    description: "Customer chats and service questions with no quote yet",
    accentDot: "bg-[#64748B]",
    badgeBg: "bg-[#F1F5F9]",
    badgeText: "text-[#334155]",
  },
  {
    id: "quoted",
    label: "Quoted",
    shortLabel: "Quoted",
    description: "Price, sizes and delivery fee quoted — awaiting confirmation",
    accentDot: "bg-[#6D28D9]",
    badgeBg: "bg-[#F3E8FF]",
    badgeText: "text-[#5B21B6]",
  },
  {
    id: "awaiting_payment",
    label: "Awaiting payment",
    shortLabel: "Awaiting pay",
    description: "Order confirmed or checkout started — unpaid",
    accentDot: "bg-[#D97706]",
    badgeBg: "bg-[#FFF1D6]",
    badgeText: "text-[#7A4A00]",
  },
  {
    id: "paid",
    label: "Paid",
    shortLabel: "Paid",
    description: "Payment matched — ready to pack and mark delivered",
    accentDot: "bg-[#16A34A]",
    badgeBg: "bg-[#DCFCE7]",
    badgeText: "text-[#166534]",
  },
  {
    id: "delivered",
    label: "Delivered",
    shortLabel: "Delivered",
    description: "Handed over to customer or rider completed drop-off",
    accentDot: "bg-[#0284C7]",
    badgeBg: "bg-[#E0F2FE]",
    badgeText: "text-[#075985]",
  },
  {
    id: "follow_up_due",
    label: "Follow-up due",
    shortLabel: "Follow-up",
    description: "Unpaid >24h or delivered >3 days needing check-in",
    accentDot: "bg-[#C2410C]",
    badgeBg: "bg-[#FFEDD5]",
    badgeText: "text-[#9A3412]",
  },
  {
    id: "repeat",
    label: "Repeat",
    shortLabel: "Repeat",
    description: "Returning customers with repeat orders fulfilled",
    accentDot: "bg-[#0F766E]",
    badgeBg: "bg-[#CCFBF1]",
    badgeText: "text-[#115E59]",
  },
];

export const STAGE_META_MAP: Record<OrderPipelineStage, PipelineStageMeta> = Object.fromEntries(
  PIPELINE_STAGES.map((s) => [s.id, s]),
) as Record<OrderPipelineStage, PipelineStageMeta>;

export interface HydratedPipelineOrder extends OrderPipelineRecord {
  effectiveStage: OrderPipelineStage;
  autoReason: string;
  customerOrderCount: number;
  isRepeatBuyer: boolean;
  isFromStorefront: boolean;
  supabaseStatus: string;
  documentToken?: string | undefined;
  latestMessagePreview?: string | undefined;
  latestMessageAt?: string | undefined;
  hasFollowUpSent?: boolean | undefined;
}

export function formatLineItemsSummary(items: OrderLineItem[]): string {
  if (!items || items.length === 0) return "Custom inquiry";
  return items
    .map((item) => {
      const sizePart = item.size.trim() ? ` (${item.size.trim()})` : "";
      return `${item.name.trim()}${sizePart} ×${item.qty}`;
    })
    .join(", ");
}

export function parseItemsSummaryToLineItems(summary: string, totalFallback = 0): OrderLineItem[] {
  const clean = (summary || "").trim();
  if (!clean || clean.toLowerCase() === "custom inquiry") {
    return [];
  }

  const parts = clean
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);

  if (parts.length === 0) {
    return [
      {
        id: "item_1",
        name: clean,
        size: "",
        qty: 1,
        unitPrice: Math.max(0, Math.round(totalFallback)),
      },
    ];
  }

  const parsed = parts.map((part, idx): OrderLineItem => {
    // Support formats like: "Silk Gown (M) ×2" or "Silk Gown x2" or "2x Silk Gown"
    let qty = 1;
    let body = part;

    const trailingQty = /^(.*?)\s*[×x]\s*(\d+)$/i.exec(part);
    if (trailingQty?.[1] && trailingQty[2]) {
      body = trailingQty[1].trim();
      qty = Math.max(1, parseInt(trailingQty[2], 10) || 1);
    } else {
      const leadingQty = /^(\d+)\s*[×x]\s*(.+)$/i.exec(part);
      if (leadingQty?.[1] && leadingQty[2]) {
        qty = Math.max(1, parseInt(leadingQty[1], 10) || 1);
        body = leadingQty[2].trim();
      }
    }

    let size = "";
    const sizeMatch = /^(.*?)\s*\(([^()]{1,40})\)$/.exec(body);
    if (sizeMatch?.[1] && sizeMatch[2]) {
      body = sizeMatch[1].trim();
      size = sizeMatch[2].trim();
    }

    return {
      id: `item_${idx + 1}`,
      name: body || "Item",
      size,
      qty,
      unitPrice: 0,
    };
  });

  if (parsed.length === 1 && parsed[0] && totalFallback > 0) {
    parsed[0].unitPrice = Math.max(0, Math.round(totalFallback / parsed[0].qty));
  } else if (parsed.length > 1 && totalFallback > 0) {
    const totalUnits = parsed.reduce((sum, item) => sum + item.qty, 0) || 1;
    const perUnit = Math.floor(totalFallback / totalUnits);
    let distributed = 0;
    parsed.forEach((item, index) => {
      if (index === parsed.length - 1) {
        const remainder = Math.max(0, totalFallback - distributed);
        item.unitPrice = Math.max(0, Math.round(remainder / item.qty));
      } else {
        item.unitPrice = perUnit;
        distributed += perUnit * item.qty;
      }
    });
  }

  return parsed;
}

export function computeOrderTotals(params: {
  items: OrderLineItem[];
  deliveryMethod: OrderDeliveryMethod;
  deliveryFee: number;
  discount: number;
  fallbackSubtotal?: number;
}): { subtotal: number; deliveryFee: number; discount: number; total: number } {
  const itemSum = params.items.reduce(
    (sum, item) => sum + Math.max(0, item.unitPrice) * Math.max(1, item.qty),
    0,
  );
  const subtotal =
    params.items.length > 0 && itemSum === 0 && (params.fallbackSubtotal ?? 0) > 0
      ? Math.max(0, Math.round(params.fallbackSubtotal ?? 0))
      : itemSum;
  const deliveryFee =
    params.deliveryMethod === "pickup" ? 0 : Math.max(0, Math.round(params.deliveryFee || 0));
  const discount = Math.max(0, Math.round(params.discount || 0));
  const total = Math.max(0, subtotal + deliveryFee - discount);
  return { subtotal, deliveryFee, discount, total };
}

export function computeAutomaticStage(params: {
  supabaseStatus?: string | null | undefined;
  hasOrder: boolean;
  itemsCount: number;
  quotedAt?: string | undefined;
  paidAt?: string | undefined;
  deliveredAt?: string | undefined;
  lastReminderAt?: string | undefined;
  createdAt: string;
  customerOrderCount: number;
  hasPostDeliveryFollowUp: boolean;
  cancelled?: boolean | undefined;
  refundFlag?: OrderRefundFlag | undefined;
  nowMs?: number | undefined;
}): { stage: OrderPipelineStage; reason: string } {
  const now = params.nowMs ?? Date.now();
  const status = (params.supabaseStatus ?? "").trim().toLowerCase();
  const createdMs = new Date(params.createdAt).getTime() || now;
  const ageHours = Math.max(0, (now - createdMs) / 36e5);
  const reminderHours = params.lastReminderAt
    ? Math.max(0, (now - new Date(params.lastReminderAt).getTime()) / 36e5)
    : Number.POSITIVE_INFINITY;

  if (!params.hasOrder || status === "enquiry") {
    if (params.quotedAt && params.itemsCount > 0) {
      return { stage: "quoted", reason: "Quote prepared with items & pricing" };
    }
    return { stage: "enquiry", reason: "Active customer conversation awaiting quote" };
  }

  if (status === "quoted") {
    return { stage: "quoted", reason: "Quote shared — awaiting buyer confirmation" };
  }

  if (status === "awaiting") {
    if (ageHours >= 24 && reminderHours >= 24 && !params.cancelled) {
      return {
        stage: "follow_up_due",
        reason: "Unpaid for over 24 hours — payment reminder due",
      };
    }
    return { stage: "awaiting_payment", reason: "Order logged — awaiting buyer payment" };
  }

  if (status === "paid" || status === "delivery") {
    return {
      stage: "paid",
      reason:
        status === "delivery"
          ? "Paid & dispatched — ready to mark delivered"
          : "Payment confirmed — ready for delivery",
    };
  }

  if (status === "delivered") {
    const deliveredMs = params.deliveredAt ? new Date(params.deliveredAt).getTime() : createdMs;
    const deliveredHours = Math.max(0, (now - deliveredMs) / 36e5);
    if (deliveredHours >= 72 && !params.hasPostDeliveryFollowUp && !params.cancelled) {
      return {
        stage: "follow_up_due",
        reason: "Delivered over 3 days ago — check-in due",
      };
    }
    if (params.customerOrderCount >= 2) {
      return {
        stage: "repeat",
        reason: `Repeat customer (${params.customerOrderCount} orders)`,
      };
    }
    return { stage: "delivered", reason: "Delivery confirmed" };
  }

  if (status === "cancelled" || status === "refunded") {
    if (params.paidAt) {
      return {
        stage: "paid",
        reason: status === "refunded" ? "Order refunded after payment" : "Order cancelled",
      };
    }
    return { stage: "awaiting_payment", reason: "Order cancelled before fulfillment" };
  }

  return { stage: "awaiting_payment", reason: "Active order" };
}

export function stageToDefaultSupabaseStatus(stage: OrderPipelineStage): string {
  switch (stage) {
    case "enquiry":
      return "enquiry";
    case "quoted":
      return "quoted";
    case "awaiting_payment":
      return "awaiting";
    case "paid":
      return "paid";
    case "delivered":
    case "repeat":
    case "follow_up_due":
      return "delivered";
  }
}

export function createTimelineEvent(
  type: OrderTimelineEvent["type"],
  label: string,
  actor: OrderTimelineEvent["actor"] = "auto",
  at = new Date().toISOString(),
): OrderTimelineEvent {
  const rand = Math.random().toString(36).slice(2, 8);
  return {
    id: `tl_${Date.now()}_${rand}`,
    at,
    type,
    label: label.slice(0, 240),
    actor,
  };
}

export function isDirectStorefrontOrderNotification(body: string | null | undefined): boolean {
  const text = (body ?? "").trim();
  if (!text) return false;
  return /^Order\s+#\d+\s*\(/i.test(text);
}

export function stripStorefrontSummarySuffix(summary: string | null | undefined): string {
  const clean = (summary ?? "").trim();
  if (!clean) return "";
  return clean.replace(/\s*·\s*(?:Store pickup\b|Delivery:\s*|Promo\s+).*$/i, "").trim();
}

export function resolveStorefrontEffectiveOrderStatus(params: {
  supabaseStatus?: string | null | undefined;
  pendingStatus?: "awaiting" | "paid" | null | undefined;
  paymentStatus?: string | null | undefined;
}): string {
  const supa = (params.supabaseStatus ?? "").trim().toLowerCase();
  if (
    supa === "delivered" ||
    supa === "delivery" ||
    supa === "paid" ||
    supa === "cancelled" ||
    supa === "refunded"
  ) {
    return supa;
  }
  const pay = (params.paymentStatus ?? "").trim().toLowerCase();
  if (params.pendingStatus === "paid" || pay === "confirmed" || pay === "overpaid") {
    return "paid";
  }
  if (supa) return supa;
  if (params.pendingStatus === "awaiting") return "awaiting";
  return "awaiting";
}

export interface PipelineOrderRowInput {
  id: string;
  order_number: number;
  customer_name: string;
  items: string;
  total: number;
  status: string;
  channel: string;
  created_at: string;
  updated_at: string;
}

export interface PipelineConversationRowInput {
  id: string;
  customer_name: string;
  channel: string;
  mode?: string;
  created_at: string;
  updated_at: string;
}

export interface PipelineMessageRowInput {
  conversation_id: string;
  body: string;
  sender: string;
  created_at: string;
}

export interface PipelineCustomerRowInput {
  id: string;
  name: string;
  phone: string;
  channel: string;
}

export interface PipelineFollowUpRowInput {
  id: string;
  customer_name: string;
  kind: string;
  status: string;
  scheduled_for?: string | null;
  created_at: string;
}

export function hydrateOrdersPipelineWorkspace(params: {
  orders: PipelineOrderRowInput[];
  conversations: PipelineConversationRowInput[];
  messages: PipelineMessageRowInput[];
  customers: PipelineCustomerRowInput[];
  followUps: PipelineFollowUpRowInput[];
  pendingOrders: Array<{
    id: string;
    orderNumber: number;
    customerName: string;
    customerPhone: string;
    deliveryAddress?: string | undefined;
    note?: string | undefined;
    itemsSummary: string;
    total: number;
    status: "awaiting" | "paid";
    channel: string;
    paymentReference?: string | undefined;
    paymentUrl?: string | undefined;
    createdAt: string;
  }>;
  paymentTransactions: Record<
    string,
    {
      key: string;
      orderId?: string | undefined;
      orderNumber?: number | undefined;
      customerName: string;
      customerPhone: string;
      channel: string;
      itemsSummary: string;
      orderAmount: number;
      status: string;
      reference: string;
      paymentUrl?: string | undefined;
      amountPaid?: number | undefined;
      paystackStatus?: string | undefined;
      paidAt?: string | undefined;
      createdAt: string;
      updatedAt: string;
    }
  >;
  ordersRecords: Record<string, OrderPipelineRecord>;
  createDocToken: (key: string, orderNumber?: number) => string | undefined;
  nowMs?: number | undefined;
}): {
  cards: HydratedPipelineOrder[];
  ordersToPromoteToPaid: string[];
} {
  const {
    orders,
    conversations,
    messages,
    customers,
    followUps,
    pendingOrders,
    paymentTransactions,
    ordersRecords,
    createDocToken,
    nowMs,
  } = params;

  const customerByLowerName = new Map(customers.map((c) => [c.name.trim().toLowerCase(), c]));
  const convosByLowerName = new Map<string, PipelineConversationRowInput[]>();
  for (const c of conversations) {
    const k = c.customer_name.trim().toLowerCase();
    const list = convosByLowerName.get(k) ?? [];
    list.push(c);
    convosByLowerName.set(k, list);
  }

  const orderCountByLowerName = new Map<string, number>();
  const supaOrderKeys = new Set<string>();
  for (const o of orders) {
    const statusLower = (o.status || "").toLowerCase();
    const lowerName = o.customer_name.trim().toLowerCase();
    supaOrderKeys.add(`${o.order_number}::${lowerName}`);
    if (statusLower === "cancelled" || statusLower === "refunded") continue;
    orderCountByLowerName.set(lowerName, (orderCountByLowerName.get(lowerName) ?? 0) + 1);
  }
  for (const p of pendingOrders) {
    const lowerName = p.customerName.trim().toLowerCase();
    if (!supaOrderKeys.has(`${p.orderNumber}::${lowerName}`)) {
      orderCountByLowerName.set(lowerName, (orderCountByLowerName.get(lowerName) ?? 0) + 1);
    }
  }

  const pendingByOrderNumber = new Map<number, (typeof pendingOrders)[number]>();
  for (const p of pendingOrders) {
    if (!pendingByOrderNumber.has(p.orderNumber)) {
      pendingByOrderNumber.set(p.orderNumber, p);
    }
  }

  type TxEntry = (typeof paymentTransactions)[string];
  const rankTx = (tx: TxEntry): number => {
    let score = 0;
    if (tx.status === "confirmed" || tx.status === "overpaid") score += 100;
    else if (tx.status === "part-paid" || (tx.amountPaid ?? 0) > 0) score += 60;
    if (tx.paystackStatus === "success") score += 40;
    if (tx.reference?.trim()) score += 20;
    if (tx.paymentUrl?.trim()) score += 10;
    return score;
  };
  const pickBetterTx = (a: TxEntry | undefined, b: TxEntry | undefined): TxEntry | undefined => {
    if (!a) return b;
    if (!b) return a;
    const ra = rankTx(a);
    const rb = rankTx(b);
    if (rb !== ra) return rb > ra ? b : a;
    return new Date(b.updatedAt || b.createdAt || 0).getTime() >=
      new Date(a.updatedAt || a.createdAt || 0).getTime()
      ? b
      : a;
  };

  const txByOrderId = new Map<string, TxEntry>();
  const txByOrderNumber = new Map<number, TxEntry>();
  const txByRefLower = new Map<string, TxEntry>();
  for (const tx of Object.values(paymentTransactions)) {
    if (tx.orderId) txByOrderId.set(tx.orderId, pickBetterTx(txByOrderId.get(tx.orderId), tx)!);
    if (tx.orderNumber) {
      txByOrderNumber.set(tx.orderNumber, pickBetterTx(txByOrderNumber.get(tx.orderNumber), tx)!);
    }
    const refLower = tx.reference.trim().toLowerCase();
    if (refLower) txByRefLower.set(refLower, pickBetterTx(txByRefLower.get(refLower), tx)!);
  }

  const latestMsgByConvoId = new Map<string, PipelineMessageRowInput>();
  for (const m of messages) {
    if (!latestMsgByConvoId.has(m.conversation_id)) {
      latestMsgByConvoId.set(m.conversation_id, m);
    }
  }

  const cards: HydratedPipelineOrder[] = [];
  const linkedOrderNumbersByConvo = new Set<string>();
  const matchedPendingIds = new Set<string>();
  const usedTxKeys = new Set<string>();
  const ordersToPromoteToPaid: string[] = [];

  for (const ord of orders) {
    const key = `ord:${ord.id}`;
    const stored = ordersRecords[key];
    const customerLower = ord.customer_name.trim().toLowerCase();

    const exactPendings = pendingOrders.filter(
      (p) =>
        p.orderNumber === ord.order_number && p.customerName.trim().toLowerCase() === customerLower,
    );
    const exactPending = exactPendings.sort((a, b) => {
      const score = (p: typeof a) =>
        (p.status === "paid" ? 100 : 0) +
        (p.paymentReference?.trim() ? 20 : 0) +
        (p.paymentUrl?.trim() ? 10 : 0);
      const ds = score(b) - score(a);
      if (ds !== 0) return ds;
      return new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime();
    })[0];
    const numPending = pendingByOrderNumber.get(ord.order_number);
    const pendingMatch =
      exactPending ??
      (numPending && numPending.customerName.trim().toLowerCase() === customerLower
        ? numPending
        : undefined);
    if (pendingMatch) matchedPendingIds.add(pendingMatch.id);

    let txCandidate = pickBetterTx(paymentTransactions[key], txByOrderId.get(ord.id));
    for (const t of Object.values(paymentTransactions)) {
      if (
        t.orderNumber === ord.order_number &&
        t.customerName.trim().toLowerCase() === customerLower
      ) {
        txCandidate = pickBetterTx(txCandidate, t);
      }
    }
    if (pendingMatch?.paymentReference) {
      txCandidate = pickBetterTx(
        txCandidate,
        txByRefLower.get(pendingMatch.paymentReference.trim().toLowerCase()),
      );
    }
    if (txCandidate) usedTxKeys.add(txCandidate.key);

    const effectiveSupabaseStatus = resolveStorefrontEffectiveOrderStatus({
      supabaseStatus: ord.status,
      pendingStatus: pendingMatch?.status,
      paymentStatus: txCandidate?.status,
    });
    if (
      effectiveSupabaseStatus === "paid" &&
      (ord.status === "awaiting" || ord.status === "quoted")
    ) {
      ordersToPromoteToPaid.push(ord.id);
    }

    const cust = customerByLowerName.get(customerLower);
    const customerConvos = convosByLowerName.get(customerLower) ?? [];
    const convoMatch = customerConvos[0];
    const ordMs = new Date(ord.created_at).getTime();

    for (const cv of customerConvos) {
      const convoMs = new Date(cv.updated_at).getTime();
      const latestForCv = latestMsgByConvoId.get(cv.id);
      if (
        effectiveSupabaseStatus === "quoted" ||
        effectiveSupabaseStatus === "awaiting" ||
        effectiveSupabaseStatus === "paid" ||
        effectiveSupabaseStatus === "delivery" ||
        convoMs - ordMs <= 2 * 3600 * 1000 ||
        isDirectStorefrontOrderNotification(latestForCv?.body)
      ) {
        linkedOrderNumbersByConvo.add(cv.id);
      }
    }

    const items: OrderLineItem[] =
      stored?.items && stored.items.length > 0
        ? stored.items
        : parseItemsSummaryToLineItems(stripStorefrontSummarySuffix(ord.items), ord.total);

    const deliveryMethod: OrderDeliveryMethod =
      stored?.deliveryMethod ??
      (/Store pickup\b/i.test(ord.items) ||
      /^Store Pickup\b/i.test(pendingMatch?.deliveryAddress ?? "")
        ? "pickup"
        : "delivery");
    const deliveryFee = stored?.deliveryFee ?? 0;
    const discount = stored?.discount ?? 0;
    const computedTotals = computeOrderTotals({
      items,
      deliveryMethod,
      deliveryFee,
      discount,
      fallbackSubtotal: Math.max(0, ord.total - deliveryFee + discount),
    });

    const customerFollowUps = followUps.filter(
      (f) => f.customer_name.trim().toLowerCase() === customerLower,
    );
    const postDeliveryFollowUp = customerFollowUps.some(
      (f) =>
        f.status === "sent" &&
        new Date(f.created_at).getTime() >= ordMs &&
        !/payment/i.test(f.kind),
    );
    const latestReminder = customerFollowUps
      .filter((f) => f.status === "sent" && /payment/i.test(f.kind))
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())[0];

    const paidAt =
      stored?.paidAt ||
      txCandidate?.paidAt ||
      (effectiveSupabaseStatus === "paid" ? ord.updated_at || ord.created_at : undefined);
    const customerOrderCount = orderCountByLowerName.get(customerLower) ?? 1;
    const { stage: autoStage, reason: autoReason } = computeAutomaticStage({
      supabaseStatus: effectiveSupabaseStatus,
      hasOrder: true,
      itemsCount: items.length,
      quotedAt: stored?.quotedAt,
      paidAt,
      deliveredAt: stored?.deliveredAt,
      lastReminderAt: stored?.lastReminderAt || latestReminder?.created_at,
      createdAt: ord.created_at,
      customerOrderCount,
      hasPostDeliveryFollowUp: postDeliveryFollowUp,
      cancelled: stored?.cancelled || effectiveSupabaseStatus === "cancelled",
      refundFlag:
        stored?.refundFlag ?? (effectiveSupabaseStatus === "refunded" ? "refunded" : "none"),
      nowMs,
    });

    const useManualOverride = Boolean(stored?.useManualOverride && stored?.manualStage);
    const effectiveStage =
      useManualOverride && stored?.manualStage ? stored.manualStage : autoStage;

    const baseTimeline =
      stored?.timeline && stored.timeline.length > 0
        ? stored.timeline
        : [
            createTimelineEvent(
              effectiveSupabaseStatus === "quoted" ? "quoted" : "awaiting_payment",
              effectiveSupabaseStatus === "quoted"
                ? `Quote #${ord.order_number} created via ${ord.channel}`
                : `Order #${ord.order_number} created via ${ord.channel}`,
              "auto",
              ord.created_at,
            ),
            ...(effectiveSupabaseStatus === "paid" ||
            effectiveSupabaseStatus === "delivery" ||
            effectiveSupabaseStatus === "delivered"
              ? [
                  createTimelineEvent(
                    "payment",
                    "Payment received and matched",
                    "payment",
                    paidAt || ord.updated_at || ord.created_at,
                  ),
                ]
              : []),
            ...(effectiveSupabaseStatus === "delivered"
              ? [
                  createTimelineEvent(
                    "delivered",
                    "Delivered to customer",
                    "seller",
                    ord.updated_at || ord.created_at,
                  ),
                ]
              : []),
          ];

    const latestMsg = convoMatch ? latestMsgByConvoId.get(convoMatch.id) : undefined;
    const documentToken = createDocToken(key, ord.order_number);

    cards.push({
      key,
      orderId: ord.id,
      orderNumber: ord.order_number,
      conversationId: stored?.conversationId ?? convoMatch?.id,
      customerName: ord.customer_name,
      customerPhone: stored?.customerPhone || cust?.phone || pendingMatch?.customerPhone || "",
      channel: ord.channel || "WhatsApp",
      items,
      deliveryMethod,
      deliveryArea: stored?.deliveryArea ?? "",
      deliveryAddress: stored?.deliveryAddress || pendingMatch?.deliveryAddress || "",
      deliveryFee: computedTotals.deliveryFee,
      subtotal: computedTotals.subtotal,
      discount: computedTotals.discount,
      total: ord.total > 0 && computedTotals.total === 0 ? ord.total : computedTotals.total,
      autoStage,
      manualStage: stored?.manualStage,
      useManualOverride,
      notes: stored?.notes ?? (pendingMatch?.note ? `Checkout note: ${pendingMatch.note}` : ""),
      cancelled: stored?.cancelled || effectiveSupabaseStatus === "cancelled",
      cancelledReason: stored?.cancelledReason ?? "",
      cancelledAt: stored?.cancelledAt,
      refundFlag:
        stored?.refundFlag ?? (effectiveSupabaseStatus === "refunded" ? "refunded" : "none"),
      refundAmount: stored?.refundAmount ?? 0,
      refundNote: stored?.refundNote ?? "",
      quotedAt: stored?.quotedAt,
      paidAt,
      deliveredAt: stored?.deliveredAt,
      lastReminderAt: stored?.lastReminderAt || latestReminder?.created_at,
      timeline: baseTimeline,
      createdAt: ord.created_at,
      updatedAt: stored?.updatedAt || txCandidate?.updatedAt || ord.updated_at,
      effectiveStage,
      autoReason: useManualOverride
        ? `Manual override (${effectiveStage.replace(/_/g, " ")})`
        : autoReason,
      customerOrderCount,
      isRepeatBuyer: customerOrderCount >= 2,
      isFromStorefront: Boolean(pendingMatch) || /website/i.test(ord.channel),
      supabaseStatus: effectiveSupabaseStatus,
      documentToken,
      latestMessagePreview: latestMsg?.body,
      latestMessageAt: latestMsg?.created_at,
      hasFollowUpSent: postDeliveryFollowUp,
    });
  }

  // Hydrate direct storefront orders from pendingOrders / paymentTransactions not yet in Supabase orders
  for (const pOrd of pendingOrders) {
    if (matchedPendingIds.has(pOrd.id)) continue;
    const customerLower = pOrd.customerName.trim().toLowerCase();
    if (supaOrderKeys.has(`${pOrd.orderNumber}::${customerLower}`)) continue;

    const txMatch =
      (pOrd.paymentReference
        ? txByRefLower.get(pOrd.paymentReference.trim().toLowerCase())
        : undefined) ??
      paymentTransactions[`ref:${pOrd.id}`] ??
      Object.values(paymentTransactions).find(
        (t) =>
          t.orderNumber === pOrd.orderNumber &&
          t.customerName.trim().toLowerCase() === customerLower,
      );
    if (txMatch) usedTxKeys.add(txMatch.key);

    const cardKey =
      (txMatch && ordersRecords[txMatch.key] ? txMatch.key : undefined) ??
      (ordersRecords[`ref:${pOrd.id}`] ? `ref:${pOrd.id}` : txMatch?.key || `ref:${pOrd.id}`);
    const stored = ordersRecords[cardKey];

    const effectiveSupabaseStatus = resolveStorefrontEffectiveOrderStatus({
      supabaseStatus: stored?.paidAt ? "paid" : undefined,
      pendingStatus: pOrd.status,
      paymentStatus: txMatch?.status,
    });

    const cust = customerByLowerName.get(customerLower);
    const customerConvos = convosByLowerName.get(customerLower) ?? [];
    for (const cv of customerConvos) {
      linkedOrderNumbersByConvo.add(cv.id);
    }
    const convoMatch = customerConvos[0];

    const items: OrderLineItem[] =
      stored?.items && stored.items.length > 0
        ? stored.items
        : parseItemsSummaryToLineItems(stripStorefrontSummarySuffix(pOrd.itemsSummary), pOrd.total);
    const deliveryMethod: OrderDeliveryMethod =
      stored?.deliveryMethod ??
      (/Store pickup\b/i.test(pOrd.itemsSummary) ||
      /^Store Pickup\b/i.test(pOrd.deliveryAddress ?? "")
        ? "pickup"
        : "delivery");
    const deliveryFee = stored?.deliveryFee ?? 0;
    const discount = stored?.discount ?? 0;
    const computedTotals = computeOrderTotals({
      items,
      deliveryMethod,
      deliveryFee,
      discount,
      fallbackSubtotal: Math.max(0, pOrd.total - deliveryFee + discount),
    });

    const paidAt =
      stored?.paidAt ||
      txMatch?.paidAt ||
      (effectiveSupabaseStatus === "paid" ? txMatch?.updatedAt || pOrd.createdAt : undefined);
    const customerOrderCount = Math.max(1, orderCountByLowerName.get(customerLower) ?? 1);
    const { stage: autoStage, reason: autoReason } = computeAutomaticStage({
      supabaseStatus: effectiveSupabaseStatus,
      hasOrder: true,
      itemsCount: items.length,
      quotedAt: stored?.quotedAt,
      paidAt,
      deliveredAt: stored?.deliveredAt,
      lastReminderAt: stored?.lastReminderAt,
      createdAt: pOrd.createdAt,
      customerOrderCount,
      hasPostDeliveryFollowUp: false,
      cancelled: stored?.cancelled,
      refundFlag: stored?.refundFlag ?? "none",
      nowMs,
    });

    const useManualOverride = Boolean(stored?.useManualOverride && stored?.manualStage);
    const effectiveStage =
      useManualOverride && stored?.manualStage ? stored.manualStage : autoStage;

    const baseTimeline =
      stored?.timeline && stored.timeline.length > 0
        ? stored.timeline
        : [
            createTimelineEvent(
              "awaiting_payment",
              `Order #${pOrd.orderNumber} placed via ${pOrd.channel}`,
              "customer",
              pOrd.createdAt,
            ),
            ...(effectiveSupabaseStatus === "paid"
              ? [
                  createTimelineEvent(
                    "payment",
                    "Paystack payment confirmed",
                    "payment",
                    paidAt || pOrd.createdAt,
                  ),
                ]
              : []),
          ];

    const latestMsg = convoMatch ? latestMsgByConvoId.get(convoMatch.id) : undefined;
    const documentToken = createDocToken(cardKey, pOrd.orderNumber);

    cards.push({
      key: cardKey,
      orderNumber: pOrd.orderNumber,
      conversationId: stored?.conversationId ?? convoMatch?.id,
      customerName: pOrd.customerName,
      customerPhone: stored?.customerPhone || pOrd.customerPhone || cust?.phone || "",
      channel: pOrd.channel || "Website · Paystack",
      items,
      deliveryMethod,
      deliveryArea: stored?.deliveryArea ?? "",
      deliveryAddress: stored?.deliveryAddress || pOrd.deliveryAddress || "",
      deliveryFee: computedTotals.deliveryFee,
      subtotal: computedTotals.subtotal,
      discount: computedTotals.discount,
      total: pOrd.total > 0 && computedTotals.total === 0 ? pOrd.total : computedTotals.total,
      autoStage,
      manualStage: stored?.manualStage,
      useManualOverride,
      notes: stored?.notes ?? (pOrd.note ? `Checkout note: ${pOrd.note}` : ""),
      cancelled: stored?.cancelled ?? false,
      cancelledReason: stored?.cancelledReason ?? "",
      cancelledAt: stored?.cancelledAt,
      refundFlag: stored?.refundFlag ?? "none",
      refundAmount: stored?.refundAmount ?? 0,
      refundNote: stored?.refundNote ?? "",
      quotedAt: stored?.quotedAt,
      paidAt,
      deliveredAt: stored?.deliveredAt,
      lastReminderAt: stored?.lastReminderAt,
      timeline: baseTimeline,
      createdAt: pOrd.createdAt,
      updatedAt: stored?.updatedAt || txMatch?.updatedAt || pOrd.createdAt,
      effectiveStage,
      autoReason: useManualOverride
        ? `Manual override (${effectiveStage.replace(/_/g, " ")})`
        : autoReason,
      customerOrderCount,
      isRepeatBuyer: customerOrderCount >= 2,
      isFromStorefront: true,
      supabaseStatus: effectiveSupabaseStatus,
      documentToken,
      latestMessagePreview: latestMsg?.body,
      latestMessageAt: latestMsg?.created_at,
      hasFollowUpSent: false,
    });
  }

  for (const tx of Object.values(paymentTransactions)) {
    if (usedTxKeys.has(tx.key)) continue;
    if (tx.orderId) continue;
    if (!tx.orderNumber && !/website/i.test(tx.channel)) continue;

    const customerLower = tx.customerName.trim().toLowerCase();
    if (tx.orderNumber && supaOrderKeys.has(`${tx.orderNumber}::${customerLower}`)) continue;

    const stored = ordersRecords[tx.key];
    const effectiveSupabaseStatus = resolveStorefrontEffectiveOrderStatus({
      supabaseStatus: stored?.paidAt ? "paid" : undefined,
      paymentStatus: tx.status,
    });

    const cust = customerByLowerName.get(customerLower);
    const customerConvos = convosByLowerName.get(customerLower) ?? [];
    for (const cv of customerConvos) {
      linkedOrderNumbersByConvo.add(cv.id);
    }
    const convoMatch = customerConvos[0];

    const items: OrderLineItem[] =
      stored?.items && stored.items.length > 0
        ? stored.items
        : parseItemsSummaryToLineItems(
            stripStorefrontSummarySuffix(tx.itemsSummary),
            tx.orderAmount,
          );
    const deliveryMethod: OrderDeliveryMethod =
      stored?.deliveryMethod ?? (/Store pickup\b/i.test(tx.itemsSummary) ? "pickup" : "delivery");
    const deliveryFee = stored?.deliveryFee ?? 0;
    const discount = stored?.discount ?? 0;
    const computedTotals = computeOrderTotals({
      items,
      deliveryMethod,
      deliveryFee,
      discount,
      fallbackSubtotal: Math.max(0, tx.orderAmount - deliveryFee + discount),
    });

    const paidAt =
      stored?.paidAt ||
      tx.paidAt ||
      (effectiveSupabaseStatus === "paid" ? tx.updatedAt || tx.createdAt : undefined);
    const customerOrderCount = Math.max(1, orderCountByLowerName.get(customerLower) ?? 1);
    const { stage: autoStage, reason: autoReason } = computeAutomaticStage({
      supabaseStatus: effectiveSupabaseStatus,
      hasOrder: true,
      itemsCount: items.length,
      quotedAt: stored?.quotedAt,
      paidAt,
      deliveredAt: stored?.deliveredAt,
      lastReminderAt: stored?.lastReminderAt,
      createdAt: tx.createdAt,
      customerOrderCount,
      hasPostDeliveryFollowUp: false,
      cancelled: stored?.cancelled,
      refundFlag: stored?.refundFlag ?? "none",
      nowMs,
    });

    const useManualOverride = Boolean(stored?.useManualOverride && stored?.manualStage);
    const effectiveStage =
      useManualOverride && stored?.manualStage ? stored.manualStage : autoStage;
    const latestMsg = convoMatch ? latestMsgByConvoId.get(convoMatch.id) : undefined;
    const documentToken = createDocToken(tx.key, tx.orderNumber);

    cards.push({
      key: tx.key,
      ...(tx.orderNumber !== undefined ? { orderNumber: tx.orderNumber } : {}),
      conversationId: stored?.conversationId ?? convoMatch?.id,
      customerName: tx.customerName,
      customerPhone: stored?.customerPhone || tx.customerPhone || cust?.phone || "",
      channel: tx.channel || "Website · Paystack",
      items,
      deliveryMethod,
      deliveryArea: stored?.deliveryArea ?? "",
      deliveryAddress: stored?.deliveryAddress ?? "",
      deliveryFee: computedTotals.deliveryFee,
      subtotal: computedTotals.subtotal,
      discount: computedTotals.discount,
      total:
        tx.orderAmount > 0 && computedTotals.total === 0 ? tx.orderAmount : computedTotals.total,
      autoStage,
      manualStage: stored?.manualStage,
      useManualOverride,
      notes: stored?.notes ?? "",
      cancelled: stored?.cancelled ?? false,
      cancelledReason: stored?.cancelledReason ?? "",
      cancelledAt: stored?.cancelledAt,
      refundFlag: stored?.refundFlag ?? "none",
      refundAmount: stored?.refundAmount ?? 0,
      refundNote: stored?.refundNote ?? "",
      quotedAt: stored?.quotedAt,
      paidAt,
      deliveredAt: stored?.deliveredAt,
      lastReminderAt: stored?.lastReminderAt,
      timeline:
        stored?.timeline && stored.timeline.length > 0
          ? stored.timeline
          : [
              createTimelineEvent(
                "awaiting_payment",
                `Order ${tx.orderNumber ? `#${tx.orderNumber} ` : ""}placed via ${tx.channel}`,
                "customer",
                tx.createdAt,
              ),
              ...(effectiveSupabaseStatus === "paid"
                ? [
                    createTimelineEvent(
                      "payment",
                      "Paystack payment confirmed",
                      "payment",
                      paidAt || tx.createdAt,
                    ),
                  ]
                : []),
            ],
      createdAt: tx.createdAt,
      updatedAt: stored?.updatedAt || tx.updatedAt,
      effectiveStage,
      autoReason: useManualOverride
        ? `Manual override (${effectiveStage.replace(/_/g, " ")})`
        : autoReason,
      customerOrderCount,
      isRepeatBuyer: customerOrderCount >= 2,
      isFromStorefront: true,
      supabaseStatus: effectiveSupabaseStatus,
      documentToken,
      latestMessagePreview: latestMsg?.body,
      latestMessageAt: latestMsg?.created_at,
      hasFollowUpSent: false,
    });
  }

  // Include active Enquiry / Quoted conversations not linked to an order
  for (const convo of conversations) {
    if (linkedOrderNumbersByConvo.has(convo.id)) continue;
    const key = `inq:${convo.id}`;
    const stored = ordersRecords[key];
    // Skip enquiries that were already converted into an order record
    if (stored?.orderId) continue;

    const latestMsg = latestMsgByConvoId.get(convo.id);
    // Direct storefront checkout order logs in Inbox are purchases, never standalone enquiries
    if (!stored && isDirectStorefrontOrderNotification(latestMsg?.body)) continue;

    const customerLower = convo.customer_name.trim().toLowerCase();
    const cust = customerByLowerName.get(customerLower);
    const items = stored?.items ?? [];
    const deliveryMethod = stored?.deliveryMethod ?? "delivery";
    const totals = computeOrderTotals({
      items,
      deliveryMethod,
      deliveryFee: stored?.deliveryFee ?? 0,
      discount: stored?.discount ?? 0,
    });
    const customerOrderCount = orderCountByLowerName.get(customerLower) ?? 0;

    const { stage: autoStage, reason: autoReason } = computeAutomaticStage({
      supabaseStatus: "enquiry",
      hasOrder: false,
      itemsCount: items.length,
      quotedAt: stored?.quotedAt,
      createdAt: convo.created_at,
      customerOrderCount,
      hasPostDeliveryFollowUp: false,
      cancelled: stored?.cancelled,
      refundFlag: stored?.refundFlag ?? "none",
      nowMs,
    });

    const useManualOverride = Boolean(stored?.useManualOverride && stored?.manualStage);
    const effectiveStage =
      useManualOverride && stored?.manualStage ? stored.manualStage : autoStage;

    cards.push({
      key,
      conversationId: convo.id,
      customerName: convo.customer_name,
      customerPhone: stored?.customerPhone || cust?.phone || "",
      channel: convo.channel || "WhatsApp",
      items,
      deliveryMethod,
      deliveryArea: stored?.deliveryArea ?? "",
      deliveryAddress: stored?.deliveryAddress ?? "",
      deliveryFee: totals.deliveryFee,
      subtotal: totals.subtotal,
      discount: totals.discount,
      total: totals.total,
      autoStage,
      manualStage: stored?.manualStage,
      useManualOverride,
      notes: stored?.notes ?? "",
      cancelled: stored?.cancelled ?? false,
      cancelledReason: stored?.cancelledReason ?? "",
      cancelledAt: stored?.cancelledAt,
      refundFlag: stored?.refundFlag ?? "none",
      refundAmount: stored?.refundAmount ?? 0,
      refundNote: stored?.refundNote ?? "",
      quotedAt: stored?.quotedAt,
      paidAt: stored?.paidAt,
      deliveredAt: stored?.deliveredAt,
      lastReminderAt: stored?.lastReminderAt,
      timeline:
        stored?.timeline && stored.timeline.length > 0
          ? stored.timeline
          : [
              createTimelineEvent(
                "enquiry",
                `Customer inquiry started on ${convo.channel || "WhatsApp"}`,
                "customer",
                convo.created_at,
              ),
            ],
      createdAt: convo.created_at,
      updatedAt: stored?.updatedAt || convo.updated_at,
      effectiveStage,
      autoReason: useManualOverride
        ? `Manual override (${effectiveStage.replace(/_/g, " ")})`
        : autoReason,
      customerOrderCount,
      isRepeatBuyer: customerOrderCount >= 1,
      isFromStorefront: /website/i.test(convo.channel),
      supabaseStatus: "enquiry",
      latestMessagePreview: latestMsg?.body,
      latestMessageAt: latestMsg?.created_at,
      hasFollowUpSent: false,
    });
  }

  // Include standalone manual enquiries saved in ordersWorkspaces (without a conversationId or orderId)
  const seenKeys = new Set(cards.map((c) => c.key));
  for (const stored of Object.values(ordersRecords)) {
    if (seenKeys.has(stored.key) || stored.orderId) continue;
    if (stored.key.startsWith("ref:") && stored.orderNumber) continue;
    const customerLower = stored.customerName.trim().toLowerCase();
    const customerOrderCount = orderCountByLowerName.get(customerLower) ?? 0;
    const totals = computeOrderTotals({
      items: stored.items,
      deliveryMethod: stored.deliveryMethod,
      deliveryFee: stored.deliveryFee,
      discount: stored.discount,
    });
    const { stage: autoStage, reason: autoReason } = computeAutomaticStage({
      supabaseStatus: stored.quotedAt ? "quoted" : "enquiry",
      hasOrder: false,
      itemsCount: stored.items.length,
      quotedAt: stored.quotedAt,
      createdAt: stored.createdAt,
      customerOrderCount,
      hasPostDeliveryFollowUp: false,
      cancelled: stored.cancelled,
      refundFlag: stored.refundFlag,
      nowMs,
    });
    const useManualOverride = Boolean(stored.useManualOverride && stored.manualStage);
    const effectiveStage = useManualOverride && stored.manualStage ? stored.manualStage : autoStage;

    cards.push({
      ...stored,
      deliveryFee: totals.deliveryFee,
      subtotal: totals.subtotal,
      discount: totals.discount,
      total: totals.total,
      autoStage,
      effectiveStage,
      autoReason: useManualOverride
        ? `Manual override (${effectiveStage.replace(/_/g, " ")})`
        : autoReason,
      customerOrderCount,
      isRepeatBuyer: customerOrderCount >= 1,
      isFromStorefront: false,
      supabaseStatus: stored.quotedAt ? "quoted" : "enquiry",
    });
  }

  cards.sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
  return { cards, ordersToPromoteToPaid };
}
