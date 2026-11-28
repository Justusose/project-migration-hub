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
