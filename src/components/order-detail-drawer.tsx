import { useEffect, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  CreditCard,
  ExternalLink,
  FileText,
  MessageSquare,
  Plus,
  ReceiptText,
  RotateCcw,
  Send,
  ShieldAlert,
  Trash2,
  Truck,
  X,
} from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { DocumentSharingPanel } from "@/components/document-sharing-panel";
import {
  WhatsAppDeliveryStatusLabel,
  WhatsAppTemplateSendModal,
} from "@/components/whatsapp-template-send-modal";
import { supabase } from "@/integrations/supabase/client";
import {
  formatNaira,
  normalizeNigerianWhatsApp,
  type DeliveryAreaItem,
  type OrderDeliveryMethod,
  type OrderLineItem,
  type OrderPipelineStage,
  type OrderRefundFlag,
} from "@/lib/storefront-types";
import {
  computeOrderTotals,
  formatLineItemsSummary,
  PIPELINE_STAGES,
  STAGE_META_MAP,
  type HydratedPipelineOrder,
} from "@/lib/orders-pipeline";
import {
  appendMessageToCustomerInbox,
  sendWhatsAppOrBuildLink,
  updatePipelineOrder,
  type OrderPipelineAction,
} from "@/lib/storefront-sync";
import {
  dispatchIgConversionClient,
  fetchUtilityTemplatesWorkspace,
  sendUtilityTemplateClient,
} from "@/lib/meta-sync";
import {
  evaluateMessengerUtilityTemplateEligibility,
  extractMessengerTemplatePlaceholders,
} from "@/lib/messenger-utility";
import type { MessengerUtilityTemplateRecord } from "@/lib/meta-capabilities";

interface OrderDetailDrawerProps {
  card: HydratedPipelineOrder | null;
  onClose: () => void;
  products: Array<{ id: string; name: string; price: number }>;
  deliveryAreas: DeliveryAreaItem[];
  businessName: string;
  onToast: (msg: string) => void;
  onKeyChanged: (newKey: string) => void;
}

interface ReminderResultBox {
  orderKey: string;
  phone: string;
  finalMessage: string;
  whatsappUrl: string | null;
  paymentUrl: string | null;
  sentViaCloudApi: boolean;
  cloudApiError?: string | undefined;
}

function formatShortDate(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function OrderDetailDrawer({
  card,
  onClose,
  products,
  deliveryAreas,
  businessName,
  onToast,
  onKeyChanged,
}: OrderDetailDrawerProps) {
  const qc = useQueryClient();

  const [items, setItems] = useState<OrderLineItem[]>([]);
  const [deliveryMethod, setDeliveryMethod] = useState<OrderDeliveryMethod>("delivery");
  const [deliveryArea, setDeliveryArea] = useState("");
  const [deliveryAddress, setDeliveryAddress] = useState("");
  const [deliveryFee, setDeliveryFee] = useState(0);
  const [discount, setDiscount] = useState(0);
  const [customerPhone, setCustomerPhone] = useState("");
  const [notes, setNotes] = useState("");
  const [cancelledReason, setCancelledReason] = useState("");
  const [refundFlag, setRefundFlag] = useState<OrderRefundFlag>("none");
  const [refundAmount, setRefundAmount] = useState(0);
  const [refundNote, setRefundNote] = useState("");
  const [overrideStage, setOverrideStage] = useState<OrderPipelineStage>("enquiry");
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [reminderBox, setReminderBox] = useState<ReminderResultBox | null>(null);
  const [activeTab, setActiveTab] = useState<"details" | "flags" | "timeline">("details");
  const [utilityTemplates, setUtilityTemplates] = useState<MessengerUtilityTemplateRecord[]>([]);
  const [selectedTemplateId, setSelectedTemplateId] = useState("");
  const [waTemplateModalOpen, setWaTemplateModalOpen] = useState(false);
  const lastSyncedRef = useRef<string>("");

  useEffect(() => {
    let active = true;
    void fetchUtilityTemplatesWorkspace().then((res) => {
      if (active && res.ok && res.data) {
        setUtilityTemplates(res.data.templates);
        if (res.data.templates[0]) {
          setSelectedTemplateId((prev) => prev || res.data!.templates[0]!.id);
        }
      }
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!card) {
      lastSyncedRef.current = "";
      return;
    }
    const syncStamp = `${card.key}::${card.updatedAt}`;
    if (lastSyncedRef.current === syncStamp) return;
    const isNewCard = !lastSyncedRef.current.startsWith(`${card.key}::`);
    lastSyncedRef.current = syncStamp;

    setItems(
      card.items.length > 0
        ? card.items
        : [{ id: "item_1", name: "", size: "", qty: 1, unitPrice: 0 }],
    );
    setDeliveryMethod(card.deliveryMethod);
    setDeliveryArea(card.deliveryArea);
    setDeliveryAddress(card.deliveryAddress);
    setDeliveryFee(card.deliveryFee);
    setDiscount(card.discount);
    setCustomerPhone(card.customerPhone);
    setNotes(card.notes);
    setCancelledReason(card.cancelledReason);
    setRefundFlag(card.refundFlag);
    setRefundAmount(card.refundAmount);
    setRefundNote(card.refundNote);
    setOverrideStage(card.manualStage ?? card.effectiveStage);
    if (isNewCard) {
      setActiveTab("details");
      setReminderBox((prev) => (prev && prev.orderKey !== card.key ? null : prev));
    }
  }, [card]);

  if (!card) return null;

  const cleanItems = items
    .map((it) => ({ ...it, name: it.name.trim(), size: it.size.trim() }))
    .filter((it) => it.name.length > 0);

  const liveTotals = computeOrderTotals({
    items: cleanItems,
    deliveryMethod,
    deliveryFee,
    discount,
    fallbackSubtotal: cleanItems.length === 0 ? card.subtotal : 0,
  });

  const refreshAll = async () => {
    await Promise.all([
      qc.invalidateQueries({ queryKey: ["ordersWorkspace"] }),
      qc.invalidateQueries({ queryKey: ["orders"] }),
      qc.invalidateQueries({ queryKey: ["dashboard"] }),
      qc.invalidateQueries({ queryKey: ["customers"] }),
      qc.invalidateQueries({ queryKey: ["follow_ups"] }),
      qc.invalidateQueries({ queryKey: ["conversations"] }),
      qc.invalidateQueries({ queryKey: ["messages"] }),
    ]);
  };

  const runAction = async (
    action: OrderPipelineAction,
    toastMsg: string,
    extra: Partial<Omit<Parameters<typeof updatePipelineOrder>[0], "key">> = {},
  ) => {
    setBusyAction(action);
    const { data, error } = await updatePipelineOrder({
      items: cleanItems,
      deliveryMethod,
      deliveryArea: deliveryMethod === "pickup" ? "Store pickup" : deliveryArea.trim(),
      deliveryAddress: deliveryMethod === "pickup" ? "" : deliveryAddress.trim(),
      deliveryFee: deliveryMethod === "pickup" ? 0 : Math.max(0, Math.round(deliveryFee || 0)),
      discount: Math.max(0, Math.round(discount || 0)),
      customerPhone: customerPhone.trim(),
      notes: notes.trim(),
      ...extra,
      key: card.key,
      action,
    });
    setBusyAction(null);

    if (error || !data) {
      onToast(error || "Could not update order.");
      return null;
    }

    if (data.key !== card.key) {
      onKeyChanged(data.key);
    }
    await refreshAll();
    onToast(toastMsg);
    return data;
  };

  const handleSendWhatsAppReminder = async (kind: "payment" | "followup" | "quote") => {
    setBusyAction("whatsapp_" + kind);
    try {
      const itemsText =
        cleanItems.length > 0 ? formatLineItemsSummary(cleanItems) : "your selected items";
      const orderTag = card.orderNumber ? `#${card.orderNumber}` : "your request";
      const deliveryLine =
        deliveryMethod === "pickup"
          ? "Pickup from store"
          : `${deliveryArea ? deliveryArea + " delivery" : "Delivery"}: ${formatNaira(liveTotals.deliveryFee)}`;

      let message = "";
      if (kind === "quote") {
        message = `Hi ${card.customerName}, here is your quote from ${businessName || "us"} for ${itemsText} (${deliveryLine}). Total: ${formatNaira(liveTotals.total)}. Reply YES to confirm and pay.`;
      } else if (kind === "followup") {
        message = `Hi ${card.customerName}, checking in on your order ${orderTag} (${itemsText}). Hope you're loving it! Let us know if you'd like to reorder or need anything else.`;
      } else {
        message = `Hi ${card.customerName}, a friendly reminder for order ${orderTag} (${itemsText}). Delivery fee ${formatNaira(liveTotals.deliveryFee)}, total ${formatNaira(liveTotals.total)}.`;
      }

      const waRes = await sendWhatsAppOrBuildLink({
        customerName: card.customerName,
        customerPhone: customerPhone.trim() || undefined,
        message,
        ...(card.orderNumber ? { orderNumber: card.orderNumber } : {}),
        orderId: card.key,
        ...(card.conversationId ? { conversationId: card.conversationId } : {}),
        contextPurpose: kind === "followup" ? "follow_up" : "order_update",
        itemsSummary: itemsText,
        amount: liveTotals.total,
        attachPaystackLink: kind === "payment" || kind === "quote",
      });

      if (waRes.code === "WHATSAPP_24H_WINDOW_CLOSED") {
        onToast(
          waRes.error ||
            "24h WhatsApp customer-service window is closed. Send an approved template instead.",
        );
        setWaTemplateModalOpen(true);
        setBusyAction(null);
        return;
      }

      if (waRes.code === "WHATSAPP_CONSENT_WITHDRAWN") {
        onToast(waRes.error || "Customer opted out of WhatsApp messages.");
        setBusyAction(null);
        return;
      }

      const { data, error } = waRes;
      if (error || !data) {
        onToast(error || "Could not prepare WhatsApp message.");
        setBusyAction(null);
        return;
      }

      await supabase.from("follow_ups").insert({
        customer_name: card.customerName,
        kind:
          kind === "followup"
            ? "Post-delivery check-in"
            : kind === "quote"
              ? "Quote sent"
              : "Payment reminder",
        message: data.finalMessage,
        status: data.sentViaCloudApi ? "sent" : "draft",
        scheduled_for: data.sentViaCloudApi ? new Date().toISOString() : null,
      });

      await appendMessageToCustomerInbox({
        customerName: card.customerName,
        body: data.finalMessage,
        sender: "you",
        channel: "WhatsApp",
        mode: "oja",
      });

      await updatePipelineOrder({
        key: card.key,
        action: kind === "followup" ? "log_followup" : "log_reminder",
        customerPhone: customerPhone.trim(),
        reminderLabel:
          kind === "followup"
            ? data.sentViaCloudApi
              ? "Follow-up check-in sent via WhatsApp"
              : "Follow-up check-in drafted"
            : kind === "quote"
              ? data.sentViaCloudApi
                ? "Price quote sent via WhatsApp"
                : "Price quote prepared"
              : data.sentViaCloudApi
                ? "Payment reminder + Paystack link sent via WhatsApp"
                : "Payment reminder prepared",
      });

      setReminderBox({
        orderKey: card.key,
        phone: customerPhone.trim(),
        finalMessage: data.finalMessage,
        whatsappUrl: data.whatsappUrl,
        paymentUrl: data.paymentUrl,
        sentViaCloudApi: data.sentViaCloudApi,
        cloudApiError: data.cloudApiError,
      });

      await refreshAll();
      onToast(
        data.sentViaCloudApi
          ? "Sent directly to customer on WhatsApp!"
          : data.whatsappUrl
            ? "Message prepared — tap Open in WhatsApp below."
            : "Add customer's WhatsApp number below to open chat.",
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : "Could not send message.");
    } finally {
      setBusyAction(null);
    }
  };

  const stageMeta = STAGE_META_MAP[card.effectiveStage];
  const autoMeta = STAGE_META_MAP[card.autoStage];
  const waDigits = normalizeNigerianWhatsApp(customerPhone);
  const directWaUrl =
    reminderBox?.whatsappUrl ||
    (waDigits && reminderBox?.finalMessage
      ? `https://wa.me/${waDigits}?text=${encodeURIComponent(reminderBox.finalMessage)}`
      : null);

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-[#16132B]/40"
      role="dialog"
      aria-modal="true"
      aria-label={card.orderNumber ? `Order #${card.orderNumber}` : `Enquiry ${card.customerName}`}
    >
      <div className="flex h-full w-full max-w-[560px] flex-col bg-white shadow-2xl border-l border-[#E5E2F5]">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-[#E5E2F5] px-5 py-4 bg-[#F7F6FC]">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-display text-lg font-bold text-[#16132B] truncate">
                {card.orderNumber ? `Order #${card.orderNumber}` : "Customer enquiry"}
              </h2>
              <span
                className={`inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-xs font-semibold ${stageMeta.badgeBg} ${stageMeta.badgeText}`}
              >
                <span className={`h-1.5 w-1.5 rounded-full ${stageMeta.accentDot}`} />
                {stageMeta.label}
              </span>
              {card.useManualOverride && (
                <span className="text-[11px] font-semibold text-[#6D28D9]">Manual</span>
              )}
              {card.cancelled && (
                <span className="inline-flex items-center gap-1 rounded-md bg-[#FEE2E2] px-2 py-0.5 text-xs font-semibold text-[#B42318]">
                  Cancelled
                </span>
              )}
              {card.refundFlag !== "none" && (
                <span className="inline-flex items-center gap-1 rounded-md bg-[#FEF3C7] px-2 py-0.5 text-xs font-semibold text-[#92400E]">
                  Refund: {card.refundFlag}
                </span>
              )}
            </div>
            <p className="mt-1 flex flex-wrap items-center gap-1.5 text-sm text-[#524E6E] truncate">
              <span className="font-semibold text-[#16132B]">{card.customerName}</span>
              <span>· {card.channel}</span>
              {card.isRepeatBuyer ? <span>· Repeat ({card.customerOrderCount} orders)</span> : null}
              {card.lastDeliveryStatus ? (
                <>
                  <span>·</span>
                  <WhatsAppDeliveryStatusLabel status={card.lastDeliveryStatus} />
                </>
              ) : null}
            </p>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-[#E5E2F5] bg-white text-[#524E6E] hover:bg-[#F2EEFE]"
            aria-label="Close detail panel"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Sub-tabs */}
        <div className="flex border-b border-[#E5E2F5] px-5 bg-white">
          {(
            [
              ["details", "Items, fee & stage"],
              ["flags", "Cancel & refund"],
              ["timeline", `Timeline (${card.timeline.length})`],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setActiveTab(id)}
              className={`min-h-[42px] px-3 text-xs font-semibold border-b-2 transition-colors whitespace-nowrap ${
                activeTab === id
                  ? "border-[#6039F5] text-[#6039F5]"
                  : "border-transparent text-[#524E6E] hover:text-[#16132B]"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {/* Scrollable body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
          {/* Primary contextual actions strip */}
          <div className="rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] p-3.5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs text-[#524E6E]">
                <span className="font-semibold text-[#16132B]">Auto logic:</span> {autoMeta.label} —{" "}
                {card.autoReason}
              </div>
              {card.conversationId && (
                <Link
                  to="/inbox"
                  className="inline-flex items-center gap-1 text-xs font-semibold text-[#6039F5] hover:underline"
                >
                  <MessageSquare className="h-3.5 w-3.5" /> View in Inbox
                </Link>
              )}
            </div>

            <div className="flex flex-wrap gap-2">
              {(card.effectiveStage === "enquiry" || !card.orderId) && (
                <>
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => void runAction("convert_to_quote", "Quote prepared")}
                    className="min-h-[40px] inline-flex items-center gap-1.5 rounded-lg bg-[#6D28D9] px-3.5 text-xs font-semibold text-white hover:bg-[#5B21B6] disabled:opacity-60"
                  >
                    Save as quote
                  </button>
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() =>
                      void runAction("convert_to_awaiting", "Order created — awaiting payment")
                    }
                    className="min-h-[40px] inline-flex items-center gap-1.5 rounded-lg bg-[#6039F5] px-3.5 text-xs font-semibold text-white hover:bg-[#4C26DC] disabled:opacity-60"
                  >
                    Create order
                  </button>
                </>
              )}

              {card.effectiveStage === "quoted" && (
                <>
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => void handleSendWhatsAppReminder("quote")}
                    className="min-h-[40px] inline-flex items-center gap-1.5 rounded-lg bg-[#6039F5] px-3.5 text-xs font-semibold text-white hover:bg-[#4C26DC] disabled:opacity-60"
                  >
                    <Send className="h-3.5 w-3.5" /> Send quote + link
                  </button>
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() =>
                      void runAction("convert_to_awaiting", "Moved to awaiting payment")
                    }
                    className="min-h-[40px] inline-flex items-center gap-1.5 rounded-lg border border-[#C6C0DE] bg-white px-3.5 text-xs font-semibold text-[#16132B] hover:bg-[#F2EEFE]"
                  >
                    Mark awaiting pay
                  </button>
                </>
              )}

              {(card.effectiveStage === "awaiting_payment" ||
                (card.effectiveStage === "follow_up_due" &&
                  card.supabaseStatus === "awaiting")) && (
                <>
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => void handleSendWhatsAppReminder("payment")}
                    className="min-h-[40px] inline-flex items-center gap-1.5 rounded-lg bg-[#6039F5] px-3.5 text-xs font-semibold text-white hover:bg-[#4C26DC] disabled:opacity-60"
                  >
                    <CreditCard className="h-3.5 w-3.5" />
                    {busyAction === "whatsapp_payment" ? "Sending…" : "Send payment link"}
                  </button>
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => void runAction("mark_paid", "Payment matched — marked Paid")}
                    className="min-h-[40px] inline-flex items-center gap-1.5 rounded-lg border border-[#6039F5] bg-white px-3.5 text-xs font-semibold text-[#6039F5] hover:bg-[#F2EEFE]"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" /> Match payment
                  </button>
                </>
              )}

              {card.effectiveStage === "paid" && (
                <>
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => void runAction("mark_delivered", "Marked as delivered")}
                    className="min-h-[40px] inline-flex items-center gap-1.5 rounded-lg bg-[#6039F5] px-4 text-xs font-semibold text-white hover:bg-[#4C26DC] disabled:opacity-60"
                  >
                    <Check className="h-3.5 w-3.5" /> Mark delivered
                  </button>
                  {card.supabaseStatus !== "delivery" && (
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() =>
                        void runAction("mark_delivery_transit", "Rider marked in delivery")
                      }
                      className="min-h-[40px] inline-flex items-center gap-1.5 rounded-lg border border-[#C6C0DE] bg-white px-3.5 text-xs font-semibold text-[#16132B] hover:bg-[#F2EEFE]"
                    >
                      <Truck className="h-3.5 w-3.5" /> Dispatch rider
                    </button>
                  )}
                </>
              )}

              {(card.effectiveStage === "delivered" ||
                card.effectiveStage === "repeat" ||
                (card.effectiveStage === "follow_up_due" &&
                  card.supabaseStatus !== "awaiting")) && (
                <>
                  {!card.deliveredAt && card.orderId && (
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => void runAction("mark_delivered", "Marked as delivered")}
                      className="min-h-[40px] inline-flex items-center gap-1.5 rounded-lg bg-[#6039F5] px-3.5 text-xs font-semibold text-white hover:bg-[#4C26DC]"
                    >
                      <Check className="h-3.5 w-3.5" /> Mark delivered
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => void handleSendWhatsAppReminder("followup")}
                    className="min-h-[40px] inline-flex items-center gap-1.5 rounded-lg border border-[#6039F5] bg-white px-3.5 text-xs font-semibold text-[#6039F5] hover:bg-[#F2EEFE]"
                  >
                    <Send className="h-3.5 w-3.5" /> Send follow-up
                  </button>
                </>
              )}

              {card.documentToken && (
                <>
                  <Link
                    to="/doc/$token"
                    params={{ token: card.documentToken }}
                    search={{ type: "invoice" }}
                    className="min-h-[40px] inline-flex items-center gap-1.5 rounded-lg border border-[#C6C0DE] bg-white px-3.5 text-xs font-semibold text-[#16132B] hover:bg-[#F2EEFE]"
                  >
                    <FileText className="h-3.5 w-3.5" aria-hidden="true" /> View invoice
                  </Link>
                  {(card.effectiveStage === "paid" ||
                    card.effectiveStage === "delivered" ||
                    card.effectiveStage === "repeat" ||
                    card.supabaseStatus === "paid" ||
                    card.supabaseStatus === "delivery" ||
                    card.supabaseStatus === "delivered") && (
                    <Link
                      to="/doc/$token"
                      params={{ token: card.documentToken }}
                      search={{ type: "receipt" }}
                      className="min-h-[40px] inline-flex items-center gap-1.5 rounded-lg border border-[#C6C0DE] bg-white px-3.5 text-xs font-semibold text-[#6039F5] hover:bg-[#F2EEFE]"
                    >
                      <ReceiptText className="h-3.5 w-3.5" aria-hidden="true" /> Receipt
                    </Link>
                  )}
                </>
              )}
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => setWaTemplateModalOpen(true)}
                className="min-h-[40px] inline-flex items-center gap-1.5 rounded-lg border border-[#C6C0DE] bg-white px-3.5 text-xs font-semibold text-[#4C26DC] hover:bg-[#F2EEFE]"
              >
                <Send className="h-3.5 w-3.5" /> WhatsApp template
              </button>
            </div>

            {card.documentToken && (
              <DocumentSharingPanel documentKey={card.key} orderNumber={card.orderNumber} />
            )}

            {reminderBox && reminderBox.orderKey === card.key && (
              <div className="rounded-lg border border-[#C6C0DE] bg-[#F7F6FC] p-3 space-y-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-[#16132B]">
                    {reminderBox.sentViaCloudApi
                      ? "Sent on WhatsApp Cloud API"
                      : "Message ready for customer"}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      if (navigator.clipboard) {
                        void navigator.clipboard.writeText(reminderBox.finalMessage);
                        onToast("Copied message");
                      }
                    }}
                    className="inline-flex items-center gap-1 font-semibold text-[#6039F5] hover:underline"
                  >
                    <Copy className="h-3 w-3" /> Copy
                  </button>
                </div>
                <p className="whitespace-pre-wrap text-[#16132B] leading-relaxed">
                  {reminderBox.finalMessage}
                </p>
                {reminderBox.cloudApiError && (
                  <p className="text-[#92400E]">{reminderBox.cloudApiError}</p>
                )}
                <div className="flex flex-wrap gap-2 pt-1">
                  {directWaUrl && (
                    <a
                      href={directWaUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 rounded-lg bg-[#6039F5] px-3 py-1.5 font-semibold text-white hover:bg-[#4C26DC]"
                    >
                      Open WhatsApp <ExternalLink className="h-3 w-3" />
                    </a>
                  )}
                  {reminderBox.paymentUrl && (
                    <button
                      type="button"
                      onClick={() => {
                        if (navigator.clipboard && reminderBox.paymentUrl) {
                          void navigator.clipboard.writeText(reminderBox.paymentUrl);
                          onToast("Paystack link copied");
                        }
                      }}
                      className="inline-flex items-center gap-1 rounded-lg border border-[#C6C0DE] bg-white px-3 py-1.5 font-semibold text-[#16132B]"
                    >
                      Copy Paystack link
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>

          {activeTab === "details" && (
            <div className="space-y-5">
              {/* Manual stage override control */}
              <div className="rounded-xl border border-[#E5E2F5] p-3.5 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h3 className="text-xs font-bold uppercase tracking-wide text-[#524E6E]">
                      Pipeline stage & override
                    </h3>
                    <p className="text-xs text-[#524E6E]">
                      Auto-advances on events, or pin a stage manually.
                    </p>
                  </div>
                  {card.useManualOverride && (
                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() =>
                        void runAction("clear_override", "Resumed automatic stage progression")
                      }
                      className="inline-flex items-center gap-1 text-xs font-semibold text-[#6039F5] hover:underline"
                    >
                      <RotateCcw className="h-3 w-3" /> Resume auto
                    </button>
                  )}
                </div>
                <div className="flex flex-wrap gap-2 items-center">
                  <select
                    value={overrideStage}
                    onChange={(e) => setOverrideStage(e.target.value as OrderPipelineStage)}
                    className="flex-1 min-w-[180px] min-h-[40px] rounded-lg border border-[#C6C0DE] bg-white px-2.5 text-sm text-[#16132B]"
                  >
                    {PIPELINE_STAGES.map((st) => (
                      <option key={st.id} value={st.id}>
                        {st.label} {st.id === card.autoStage ? "(Auto)" : ""}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() =>
                      void runAction(
                        "set_override",
                        `Stage pinned to ${STAGE_META_MAP[overrideStage].label}`,
                        {
                          manualStage: overrideStage,
                          useManualOverride: true,
                        },
                      )
                    }
                    className="min-h-[40px] rounded-lg border border-[#C6C0DE] bg-white px-3.5 text-xs font-semibold text-[#16132B] hover:bg-[#F2EEFE]"
                  >
                    Set stage
                  </button>
                </div>
              </div>

              {/* Contact Phone */}
              <div>
                <label className="block text-xs font-bold uppercase tracking-wide text-[#524E6E] mb-1.5">
                  Customer WhatsApp phone
                </label>
                <input
                  type="tel"
                  value={customerPhone}
                  onChange={(e) => setCustomerPhone(e.target.value)}
                  placeholder="0803 000 0000"
                  className="w-full min-h-[42px] rounded-xl border border-[#C6C0DE] px-3 text-sm font-mono text-[#16132B]"
                />
              </div>

              {/* Line items & sizes */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-bold uppercase tracking-wide text-[#524E6E]">
                    Items, sizes & prices
                  </h3>
                  <button
                    type="button"
                    onClick={() =>
                      setItems((prev) => [
                        ...prev,
                        {
                          id: `item_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
                          name: products[0]?.name || "",
                          size: "",
                          qty: 1,
                          unitPrice: products[0]?.price ?? 0,
                        },
                      ])
                    }
                    className="inline-flex items-center gap-1 text-xs font-semibold text-[#6039F5] hover:underline"
                  >
                    <Plus className="h-3.5 w-3.5" /> Add line
                  </button>
                </div>

                <div className="space-y-2">
                  {items.map((item) => (
                    <div
                      key={item.id}
                      className="grid grid-cols-12 gap-2 rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] p-2.5 items-center"
                    >
                      <div className="col-span-6">
                        <input
                          list="oja-drawer-products"
                          value={item.name}
                          onChange={(e) => {
                            const val = e.target.value;
                            const found = products.find(
                              (p) => p.name.toLowerCase() === val.toLowerCase(),
                            );
                            setItems((prev) =>
                              prev.map((x) =>
                                x.id === item.id
                                  ? {
                                      ...x,
                                      name: val,
                                      ...(found && x.unitPrice === 0
                                        ? { unitPrice: found.price }
                                        : {}),
                                    }
                                  : x,
                              ),
                            );
                          }}
                          placeholder="Item or service"
                          className="w-full min-h-[38px] rounded-lg border border-[#C6C0DE] bg-white px-2.5 text-sm"
                        />
                        <datalist id="oja-drawer-products">
                          {products.map((p) => (
                            <option key={p.id} value={p.name} />
                          ))}
                        </datalist>
                      </div>
                      <div className="col-span-3">
                        <input
                          value={item.size}
                          onChange={(e) =>
                            setItems((prev) =>
                              prev.map((x) =>
                                x.id === item.id ? { ...x, size: e.target.value } : x,
                              ),
                            )
                          }
                          placeholder="Size"
                          className="w-full min-h-[38px] rounded-lg border border-[#C6C0DE] bg-white px-2 text-xs"
                        />
                      </div>
                      <div className="col-span-3 flex items-center justify-end gap-1">
                        {items.length > 1 && (
                          <button
                            type="button"
                            onClick={() => setItems((prev) => prev.filter((x) => x.id !== item.id))}
                            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[#B42318] hover:bg-[#FEF2F2]"
                            aria-label="Remove item"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>

                      <div className="col-span-4">
                        <label className="block text-[10px] font-medium text-[#524E6E] mb-0.5">
                          Qty
                        </label>
                        <input
                          type="number"
                          min={1}
                          value={item.qty}
                          onChange={(e) =>
                            setItems((prev) =>
                              prev.map((x) =>
                                x.id === item.id
                                  ? { ...x, qty: Math.max(1, parseInt(e.target.value, 10) || 1) }
                                  : x,
                              ),
                            )
                          }
                          className="w-full min-h-[36px] rounded-lg border border-[#C6C0DE] bg-white px-2 text-xs font-mono tabular-nums"
                        />
                      </div>
                      <div className="col-span-5">
                        <label className="block text-[10px] font-medium text-[#524E6E] mb-0.5">
                          Unit price (₦)
                        </label>
                        <input
                          type="number"
                          min={0}
                          value={item.unitPrice}
                          onChange={(e) =>
                            setItems((prev) =>
                              prev.map((x) =>
                                x.id === item.id
                                  ? {
                                      ...x,
                                      unitPrice: Math.max(0, parseInt(e.target.value, 10) || 0),
                                    }
                                  : x,
                              ),
                            )
                          }
                          className="w-full min-h-[36px] rounded-lg border border-[#C6C0DE] bg-white px-2 text-xs font-mono tabular-nums"
                        />
                      </div>
                      <div className="col-span-3 text-right self-end pb-1.5">
                        <span className="text-xs font-mono font-semibold text-[#16132B] tabular-nums">
                          {formatNaira(item.qty * item.unitPrice)}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Simple delivery fee & area */}
              <div className="rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] p-3.5 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold uppercase tracking-wide text-[#524E6E]">
                    Delivery method & fee
                  </span>
                  <div className="inline-flex rounded-lg border border-[#C6C0DE] bg-white p-0.5">
                    {(["delivery", "pickup"] as const).map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setDeliveryMethod(m)}
                        className={`min-h-[32px] rounded-md px-3 text-xs font-semibold ${
                          deliveryMethod === m ? "bg-[#6039F5] text-white" : "text-[#524E6E]"
                        }`}
                      >
                        {m === "delivery" ? "Delivery" : "Pickup"}
                      </button>
                    ))}
                  </div>
                </div>

                {deliveryMethod === "delivery" && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div>
                      <label className="block text-xs font-medium text-[#524E6E] mb-1">
                        Delivery area
                      </label>
                      {deliveryAreas.length > 0 ? (
                        <select
                          value={deliveryArea}
                          onChange={(e) => {
                            const zone = e.target.value;
                            setDeliveryArea(zone);
                            const matched = deliveryAreas.find((a) => a.zone === zone);
                            if (matched) setDeliveryFee(matched.fee);
                          }}
                          className="w-full min-h-[38px] rounded-lg border border-[#C6C0DE] bg-white px-2.5 text-sm"
                        >
                          <option value="">Choose saved area…</option>
                          {deliveryAreas.map((a) => (
                            <option key={a.id} value={a.zone}>
                              {a.zone} ({formatNaira(a.fee)})
                            </option>
                          ))}
                          {deliveryArea && !deliveryAreas.some((a) => a.zone === deliveryArea) && (
                            <option value={deliveryArea}>{deliveryArea}</option>
                          )}
                        </select>
                      ) : (
                        <input
                          value={deliveryArea}
                          disabled
                          placeholder="No delivery areas configured"
                          className="w-full min-h-[38px] rounded-lg border border-[#C6C0DE] bg-white px-2.5 text-sm"
                        />
                      )}
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-[#524E6E] mb-1">
                        Delivery fee (₦)
                      </label>
                      <input
                        type="number"
                        min={0}
                        value={deliveryFee}
                        readOnly
                        className="w-full min-h-[38px] rounded-lg border border-[#C6C0DE] bg-white px-2.5 text-sm font-mono tabular-nums"
                      />
                    </div>

                    <div className="sm:col-span-2">
                      <label className="block text-xs font-medium text-[#524E6E] mb-1">
                        Delivery address / landmark
                      </label>
                      <input
                        value={deliveryAddress}
                        onChange={(e) => setDeliveryAddress(e.target.value)}
                        placeholder="Street address or rider landmark"
                        className="w-full min-h-[38px] rounded-lg border border-[#C6C0DE] bg-white px-2.5 text-sm"
                      />
                    </div>
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#E5E2F5] pt-2.5 text-xs">
                  <div className="space-y-0.5">
                    <p className="text-[#524E6E]">
                      Subtotal:{" "}
                      <span className="font-mono font-semibold text-[#16132B] tabular-nums">
                        {formatNaira(liveTotals.subtotal)}
                      </span>{" "}
                      · Delivery:{" "}
                      <span className="font-mono font-semibold text-[#16132B] tabular-nums">
                        {formatNaira(liveTotals.deliveryFee)}
                      </span>
                    </p>
                    <p className="text-sm font-bold text-[#16132B]">
                      Total:{" "}
                      <span className="font-mono tabular-nums">
                        {formatNaira(liveTotals.total)}
                      </span>
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() =>
                      void runAction("save_details", "Items, delivery fee & total saved")
                    }
                    className="min-h-[38px] rounded-lg bg-[#6039F5] px-4 text-xs font-semibold text-white hover:bg-[#4C26DC] disabled:opacity-60"
                  >
                    {busyAction === "save_details" ? "Saving…" : "Save changes"}
                  </button>
                </div>
              </div>

              {/* Internal Notes */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-bold uppercase tracking-wide text-[#524E6E]">
                    Internal notes
                  </label>
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => void runAction("save_notes", "Notes saved")}
                    className="text-xs font-semibold text-[#6039F5] hover:underline"
                  >
                    Save note
                  </button>
                </div>
                <textarea
                  rows={3}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Sizing requests, payment proof notes, rider dispatch notes..."
                  className="w-full rounded-xl border border-[#C6C0DE] px-3 py-2 text-sm text-[#16132B] focus:border-[#6039F5] focus:outline-none"
                />
              </div>

              {/* Meta Conversions API & Messenger Utility Update */}
              <div className="rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] p-4 space-y-3">
                <div>
                  <h3 className="text-xs font-bold uppercase tracking-wide text-[#16132B]">
                    Meta Conversions &amp; Utility Dispatch
                  </h3>
                  <p className="mt-0.5 text-[11px] text-[#524E6E]">
                    Send an idempotent Instagram Business Messaging conversion event or trigger an
                    approved Messenger Utility update.
                  </p>
                </div>

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={async () => {
                      setBusyAction("meta_capi_purchase");
                      try {
                        const res = await dispatchIgConversionClient({
                          eventName: "Purchase",
                          ...(card.orderId ? { orderId: card.orderId } : {}),
                          ...(card.orderNumber != null ? { orderNumber: card.orderNumber } : {}),
                          customerName: card.customerName,
                          valueNgn: liveTotals.total,
                        });
                        if (res.ok) {
                          onToast("Instagram CAPI Purchase event recorded.");
                        } else {
                          onToast(
                            res.structuredError?.remediation ||
                              res.error ||
                              "Could not dispatch IG conversion.",
                          );
                        }
                      } finally {
                        setBusyAction(null);
                      }
                    }}
                    className="min-h-[34px] rounded-lg border border-[#C6C0DE] bg-white px-3 text-xs font-semibold text-[#16132B] hover:border-[#6039F5] disabled:opacity-60"
                  >
                    {busyAction === "meta_capi_purchase" ? "Sending…" : "Send IG CAPI Purchase"}
                  </button>

                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={async () => {
                      setBusyAction("meta_capi_checkout");
                      try {
                        const res = await dispatchIgConversionClient({
                          eventName: "InitiateCheckout",
                          ...(card.orderId ? { orderId: card.orderId } : {}),
                          ...(card.orderNumber != null ? { orderNumber: card.orderNumber } : {}),
                          customerName: card.customerName,
                          valueNgn: liveTotals.total,
                        });
                        if (res.ok) {
                          onToast("Instagram CAPI Checkout event recorded.");
                        } else {
                          onToast(
                            res.structuredError?.remediation ||
                              res.error ||
                              "Could not dispatch IG conversion.",
                          );
                        }
                      } finally {
                        setBusyAction(null);
                      }
                    }}
                    className="min-h-[34px] rounded-lg border border-[#C6C0DE] bg-white px-3 text-xs font-semibold text-[#16132B] hover:border-[#6039F5] disabled:opacity-60"
                  >
                    {busyAction === "meta_capi_checkout" ? "Sending…" : "Send IG CAPI Checkout"}
                  </button>
                </div>

                {utilityTemplates.length > 0 &&
                  (() => {
                    const chosen =
                      utilityTemplates.find((t) => t.id === selectedTemplateId) ??
                      utilityTemplates[0];
                    const chosenElig = chosen
                      ? evaluateMessengerUtilityTemplateEligibility({ template: chosen })
                      : null;
                    const placeholderCount = chosen
                      ? extractMessengerTemplatePlaceholders(chosen.bodyText).length
                      : 0;
                    const defaultVars = [
                      card.customerName,
                      String(card.orderNumber ?? card.key),
                      formatLineItemsSummary(cleanItems) || "Order update",
                      formatNaira(liveTotals.total),
                    ].slice(0, placeholderCount);
                    return (
                      <div className="space-y-1.5 pt-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <select
                            value={selectedTemplateId}
                            onChange={(e) => setSelectedTemplateId(e.target.value)}
                            className="min-h-[36px] flex-1 rounded-lg border border-[#C6C0DE] bg-white px-2.5 text-xs"
                          >
                            {utilityTemplates.map((tpl) => (
                              <option key={tpl.id} value={tpl.id}>
                                {tpl.name} ({tpl.status}
                                {tpl.metaTemplateId ? "" : " · Unverified"})
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            disabled={
                              busyAction !== null ||
                              !selectedTemplateId ||
                              Boolean(chosenElig && !chosenElig.eligible)
                            }
                            onClick={async () => {
                              setBusyAction("meta_utility_send");
                              try {
                                const res = await sendUtilityTemplateClient({
                                  templateId: selectedTemplateId,
                                  customerName: card.customerName,
                                  variables: defaultVars,
                                  ...(card.orderNumber != null
                                    ? { orderNumber: card.orderNumber }
                                    : {}),
                                });
                                if (res.ok && res.data?.accepted) {
                                  onToast(
                                    res.data.delivered
                                      ? "Messenger Utility update delivered."
                                      : `Accepted by Meta (${res.data.providerMessageId || "queued"}) — awaiting webhook delivery confirmation.`,
                                  );
                                } else {
                                  onToast(
                                    res.error ||
                                      res.data?.reason ||
                                      "Utility send blocked by Meta compliance policy.",
                                  );
                                }
                              } finally {
                                setBusyAction(null);
                              }
                            }}
                            className="min-h-[36px] rounded-lg bg-[#6039F5] px-3 text-xs font-semibold text-white hover:bg-[#4C26DC] disabled:opacity-60"
                          >
                            {busyAction === "meta_utility_send"
                              ? "Sending…"
                              : "Send Utility Update"}
                          </button>
                        </div>
                        {chosenElig && !chosenElig.eligible && (
                          <p className="text-[11px] text-[#B42318]">{chosenElig.reason}</p>
                        )}
                      </div>
                    );
                  })()}
              </div>
            </div>
          )}

          {activeTab === "flags" && (
            <div className="space-y-4">
              {/* Cancel Flag */}
              <div className="rounded-xl border border-[#E5E2F5] p-4 space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-start gap-2.5">
                    <AlertTriangle className="h-4 w-4 text-[#B42318] shrink-0 mt-0.5" />
                    <div>
                      <h3 className="text-sm font-bold text-[#16132B]">Cancel flag</h3>
                      <p className="text-xs text-[#524E6E]">
                        Cancelled orders are excluded from sales revenue while keeping full history.
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() =>
                      void runAction(
                        "set_cancel",
                        card.cancelled ? "Cancellation flag removed" : "Order flagged cancelled",
                        {
                          cancelled: !card.cancelled,
                          cancelledReason: cancelledReason.trim(),
                        },
                      )
                    }
                    className={`min-h-[36px] shrink-0 rounded-lg px-3 text-xs font-semibold ${
                      card.cancelled
                        ? "border border-[#C6C0DE] bg-white text-[#16132B]"
                        : "bg-[#B42318] text-white hover:bg-[#911D14]"
                    }`}
                  >
                    {card.cancelled ? "Restore order" : "Flag cancelled"}
                  </button>
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#524E6E] mb-1">
                    Cancellation reason
                  </label>
                  <input
                    value={cancelledReason}
                    onChange={(e) => setCancelledReason(e.target.value)}
                    placeholder="e.g. Buyer changed size / out of stock / non-payment"
                    className="w-full min-h-[38px] rounded-lg border border-[#C6C0DE] px-3 text-sm"
                  />
                </div>
              </div>

              {/* Refund Flag */}
              <div className="rounded-xl border border-[#E5E2F5] p-4 space-y-3">
                <div className="flex items-start gap-2.5">
                  <ShieldAlert className="h-4 w-4 text-[#B45309] shrink-0 mt-0.5" />
                  <div>
                    <h3 className="text-sm font-bold text-[#16132B]">Refund status flag</h3>
                    <p className="text-xs text-[#524E6E]">
                      Manually reconcile cash, transfer, or other offline refunds. This does not
                      submit or confirm a Paystack refund.
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {(
                    [
                      ["none", "No refund"],
                      ["requested", "Manual request"],
                      ["partial", "Manual partial"],
                      ["refunded", "Manual full"],
                    ] as const
                  ).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => setRefundFlag(val)}
                      className={`min-h-[36px] rounded-lg border text-xs font-semibold ${
                        refundFlag === val
                          ? "border-[#6039F5] bg-[#F2EEFE] text-[#16132B]"
                          : "border-[#E5E2F5] bg-white text-[#524E6E]"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                {refundFlag !== "none" && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div>
                      <label className="block text-xs font-medium text-[#524E6E] mb-1">
                        Refund amount (₦)
                      </label>
                      <input
                        type="number"
                        min={0}
                        value={refundAmount}
                        onChange={(e) =>
                          setRefundAmount(Math.max(0, parseInt(e.target.value, 10) || 0))
                        }
                        className="w-full min-h-[38px] rounded-lg border border-[#C6C0DE] px-3 text-sm font-mono tabular-nums"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-[#524E6E] mb-1">
                        Refund reference / note
                      </label>
                      <input
                        value={refundNote}
                        onChange={(e) => setRefundNote(e.target.value)}
                        placeholder="Cash or bank transfer reference"
                        className="w-full min-h-[38px] rounded-lg border border-[#C6C0DE] px-3 text-sm"
                      />
                    </div>
                  </div>
                )}

                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() =>
                      void runAction(
                        "set_refund",
                        `Manual refund reconciliation saved (${refundFlag})`,
                        {
                          refundFlag,
                          refundAmount: Math.max(0, Math.round(refundAmount || 0)),
                          refundNote: refundNote.trim(),
                        },
                      )
                    }
                    className="min-h-[38px] rounded-lg bg-[#16132B] px-4 text-xs font-semibold text-white hover:bg-[#16132B]"
                  >
                    Save manual reconciliation
                  </button>
                </div>
              </div>
            </div>
          )}

          {activeTab === "timeline" && (
            <div className="space-y-3">
              {card.timeline.length === 0 ? (
                <p className="text-sm text-[#524E6E]">No timeline events recorded yet.</p>
              ) : (
                <ol className="space-y-3 border-l-2 border-[#E5E2F5] ml-2 pl-4">
                  {card.timeline.map((ev) => (
                    <li key={ev.id} className="relative">
                      <span className="absolute -left-[21px] top-1.5 h-2.5 w-2.5 rounded-full bg-[#6039F5] ring-4 ring-white" />
                      <p className="text-sm font-medium text-[#16132B]">{ev.label}</p>
                      <div className="mt-0.5 flex items-center gap-2 text-xs text-[#524E6E]">
                        <Clock className="h-3 w-3" />
                        <span className="font-mono tabular-nums">{formatShortDate(ev.at)}</span>
                        <span>·</span>
                        <span className="capitalize">{ev.actor}</span>
                      </div>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          )}
        </div>
      </div>

      <WhatsAppTemplateSendModal
        open={waTemplateModalOpen}
        onClose={() => setWaTemplateModalOpen(false)}
        contextSource="orders"
        contextPurpose="order_update"
        customerName={card.customerName}
        recipientPhone={customerPhone.trim()}
        conversationId={card.conversationId}
        orderId={card.key}
        orderNumber={card.orderNumber}
        suggestedDefaults={{
          orderNumber: card.orderNumber,
          amountText: formatNaira(liveTotals.total),
          itemsSummary: cleanItems.length > 0 ? formatLineItemsSummary(cleanItems) : undefined,
          shopName: businessName || undefined,
        }}
        onSent={async (res) => {
          await appendMessageToCustomerInbox({
            customerName: card.customerName,
            body: res.renderedFullText,
            sender: "you",
            channel: "WhatsApp",
            mode: "oja",
            ...(card.conversationId ? { conversationId: card.conversationId } : {}),
          });
          await refreshAll();
          onToast("Approved WhatsApp template sent.");
        }}
      />
    </div>
  );
}
