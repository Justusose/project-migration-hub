import { useEffect, useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import {
  AlertTriangle,
  CreditCard,
  ExternalLink,
  Lock,
  Phone,
  Plus,
  ShieldCheck,
  ShoppingBag,
  UserCheck,
} from "lucide-react";
import { naira } from "@/components/app-shell";
import { CustomerAvatar } from "@/components/inbox-ui";
import type { CatalogProduct } from "@/lib/catalog";
import { computePriceRange } from "@/lib/catalog";
import { formatDurationMinutes } from "@/lib/inbox-helpers";
import {
  isPaidRevenueStatus,
  normalizeNigerianWhatsApp,
  type InboxStaffMember,
  type InboxThreadMeta,
  type ThreadStatusLabel,
} from "@/lib/storefront-types";

export interface CrmCustomerRow {
  id: string;
  name: string;
  phone: string;
  notes: string;
}

export interface CrmOrderRow {
  id: string;
  order_number: number;
  customer_id?: string | null | undefined;
  customer_name: string;
  items: string;
  total: number;
  status: string;
  channel: string;
  created_at: string;
}

export interface InboxCrmPanelProps {
  convo: {
    id: string;
    customer_name: string;
    channel: string;
    mode: string;
  };
  meta?: InboxThreadMeta | undefined;
  threadStatus: ThreadStatusLabel;
  customer: CrmCustomerRow | null;
  customerResolution: {
    customer: CrmCustomerRow | null;
    ambiguousMatches: CrmCustomerRow[];
    matchedBy: "id" | "unique_name" | "ambiguous" | "none";
  };
  allCustomers: CrmCustomerRow[];
  orders: CrmOrderRow[];
  catalogProducts: CatalogProduct[];
  legacyProducts: Array<{ id: string; name: string; price: number }>;
  staffList: InboxStaffMember[];
  staffWorkload: Map<string, number>;
  stats: {
    firstReplyMin: number | null;
    avgReplyMin: number | null;
    waitingMin: number | null;
  };
  isMetaChannel: boolean;
  metaPolicy?: {
    recommendedMode: string;
    optedOut?: boolean | undefined;
    blockedReason?: { message?: string } | undefined;
  } | null;
  sendingPayLinkOrderId: string | null;
  onSavePhone: (phone: string) => Promise<void>;
  onLinkCustomer: (customerId: string) => Promise<void>;
  onStatusChange: (status: ThreadStatusLabel) => Promise<void>;
  onAssignStaff: (assignedToId: string) => Promise<void>;
  onSaveInternalNote: (note: string) => Promise<void>;
  onCreateOrder: (payload: {
    itemLabel: string;
    qty: number;
    unitPrice: number;
  }) => Promise<boolean>;
  onOrderStatusChange: (orderId: string, status: string) => Promise<void>;
  onSendPaystackLink: (order: CrmOrderRow) => Promise<void>;
}

export function InboxCrmPanel({
  convo,
  meta,
  threadStatus,
  customer,
  customerResolution,
  allCustomers,
  orders,
  catalogProducts,
  legacyProducts,
  staffList,
  staffWorkload,
  stats,
  isMetaChannel,
  metaPolicy,
  sendingPayLinkOrderId,
  onSavePhone,
  onLinkCustomer,
  onStatusChange,
  onAssignStaff,
  onSaveInternalNote,
  onCreateOrder,
  onOrderStatusChange,
  onSendPaystackLink,
}: InboxCrmPanelProps) {
  const phone = customer?.phone || "";
  const waDigits = normalizeNigerianWhatsApp(phone);
  const directWaUrl = waDigits ? `https://wa.me/${waDigits}` : null;

  const [editingPhone, setEditingPhone] = useState(false);
  const [phoneInput, setPhoneInput] = useState(phone);
  const [savingPhone, setSavingPhone] = useState(false);
  const [linkingOpen, setLinkingOpen] = useState(false);
  const [noteBuffer, setNoteBuffer] = useState(meta?.internalNote ?? "");
  const [savingNote, setSavingNote] = useState(false);

  // Order creation state (prefers catalogProducts with variants, falls back to legacyProducts)
  const [newOrderOpen, setNewOrderOpen] = useState(false);
  const [orderProdId, setOrderProdId] = useState("");
  const [orderVariantId, setOrderVariantId] = useState("");
  const [orderQty, setOrderQty] = useState("1");
  const [creatingOrder, setCreatingOrder] = useState(false);

  useEffect(() => {
    setPhoneInput(phone);
    setEditingPhone(false);
    setNoteBuffer(meta?.internalNote ?? "");
    setNewOrderOpen(false);
    setLinkingOpen(false);
  }, [convo.id, phone, meta?.internalNote]);

  const totalSpent = useMemo(
    () => orders.filter((o) => isPaidRevenueStatus(o.status)).reduce((s, o) => s + o.total, 0),
    [orders],
  );

  const selectableProducts = useMemo(() => {
    if (catalogProducts.length > 0) {
      return catalogProducts.map((p) => ({
        id: p.id,
        name: p.name,
        price: p.price,
        priceLabel: computePriceRange(p).display,
        variants: p.variants.filter((v) => v.available),
      }));
    }
    return legacyProducts.map((p) => ({
      id: p.id,
      name: p.name,
      price: p.price,
      priceLabel: naira(p.price),
      variants: [] as Array<{ id: string; title: string; price: number }>,
    }));
  }, [catalogProducts, legacyProducts]);

  const selectedProduct = useMemo(
    () => selectableProducts.find((p) => p.id === orderProdId) ?? selectableProducts[0],
    [selectableProducts, orderProdId],
  );

  const selectedVariant = useMemo(() => {
    if (!selectedProduct || selectedProduct.variants.length === 0) return null;
    return (
      selectedProduct.variants.find((v) => v.id === orderVariantId) ??
      selectedProduct.variants[0] ??
      null
    );
  }, [selectedProduct, orderVariantId]);

  const qtyNum = Math.max(1, parseInt(orderQty, 10) || 1);
  const unitPrice = selectedVariant ? selectedVariant.price : (selectedProduct?.price ?? 0);

  async function handleSavePhoneClick() {
    if (!phoneInput.trim()) return;
    setSavingPhone(true);
    try {
      await onSavePhone(phoneInput.trim());
      setEditingPhone(false);
    } finally {
      setSavingPhone(false);
    }
  }

  async function handleSaveNoteClick() {
    setSavingNote(true);
    try {
      await onSaveInternalNote(noteBuffer);
    } finally {
      setSavingNote(false);
    }
  }

  async function handleSubmitOrder() {
    if (!selectedProduct) return;
    setCreatingOrder(true);
    try {
      const label = selectedVariant
        ? `${selectedProduct.name} (${selectedVariant.title})`
        : selectedProduct.name;
      const ok = await onCreateOrder({
        itemLabel: label,
        qty: qtyNum,
        unitPrice,
      });
      if (ok) {
        setNewOrderOpen(false);
        setOrderQty("1");
      }
    } finally {
      setCreatingOrder(false);
    }
  }

  return (
    <div className="space-y-4">
      {/* Identity & Primary Stats */}
      <section className="rounded-2xl border border-[#E5E2F5] bg-white p-4">
        <div className="flex items-start gap-3">
          <CustomerAvatar name={convo.customer_name} channel={convo.channel} size="md" />
          <div className="min-w-0 flex-1">
            <h3 className="truncate text-sm font-bold text-[#16132B]">{convo.customer_name}</h3>
            <p className="mt-0.5 truncate text-xs text-[#524E6E]">
              <span>{convo.channel}</span>
              {phone && (
                <>
                  <span aria-hidden="true" className="mx-1.5 text-[#9B95B8]">
                    ·
                  </span>
                  <span className="font-mono tabular-nums text-[#16132B]">{phone}</span>
                </>
              )}
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-3 text-xs">
              <Link
                to="/inbox/customer"
                search={{ chat: convo.id }}
                className="font-semibold text-[#6039F5] hover:underline"
              >
                Full profile
              </Link>
              {directWaUrl && (
                <a
                  href={directWaUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-semibold text-[#047857] hover:underline"
                >
                  <span>WhatsApp</span>
                  <ExternalLink size={11} aria-hidden="true" />
                </a>
              )}
            </div>
          </div>
        </div>

        {/* 3-Column Metrics */}
        <div className="mt-4 grid grid-cols-3 divide-x divide-[#F1EFF9] border-t border-[#F1EFF9] pt-3 text-center">
          <div>
            <p className="text-[11px] font-medium text-[#524E6E]">Total spent</p>
            <p className="mt-0.5 font-mono text-xs font-bold text-[#16132B] tabular-nums">
              {naira(totalSpent)}
            </p>
          </div>
          <div>
            <p className="text-[11px] font-medium text-[#524E6E]">Orders</p>
            <p className="mt-0.5 font-mono text-xs font-bold text-[#16132B] tabular-nums">
              {orders.length}
            </p>
          </div>
          <div>
            <p className="text-[11px] font-medium text-[#524E6E]">First reply</p>
            <p className="mt-0.5 font-mono text-xs font-bold text-[#16132B] tabular-nums">
              {formatDurationMinutes(stats.firstReplyMin)}
            </p>
          </div>
        </div>
      </section>

      {/* Ambiguous / Explicit Customer Binding */}
      {(customerResolution.matchedBy === "ambiguous" || linkingOpen) && (
        <section className="rounded-2xl border border-[#F4B63F] bg-[#FFFBEB] p-3.5 space-y-2">
          <div className="flex items-start gap-2">
            <AlertTriangle size={14} className="mt-0.5 shrink-0 text-[#92400E]" aria-hidden="true" />
            <div className="min-w-0 flex-1 text-xs text-[#7A4A00]">
              <p className="font-bold">
                {customerResolution.matchedBy === "ambiguous"
                  ? "Multiple customers match this name"
                  : "Link CRM customer profile"}
              </p>
              <p className="mt-0.5 text-[11px]">
                Select the exact profile so phone numbers, orders, and WhatsApp links stay accurate.
              </p>
            </div>
          </div>
          <select
            aria-label="Select exact customer profile"
            value={customer?.id ?? ""}
            onChange={(e) => {
              if (e.target.value) {
                void onLinkCustomer(e.target.value);
                setLinkingOpen(false);
              }
            }}
            className="field !min-h-[38px] !bg-white !text-xs"
          >
            <option value="">Choose customer profile…</option>
            {(customerResolution.ambiguousMatches.length > 0
              ? customerResolution.ambiguousMatches
              : allCustomers
            ).map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
                {c.phone ? ` · ${c.phone}` : " · No phone"}
              </option>
            ))}
          </select>
        </section>
      )}

      {/* Status, Assignment & Phone */}
      <section className="rounded-2xl border border-[#E5E2F5] bg-white p-4 space-y-3">
        <div className="grid grid-cols-1 gap-2.5">
          <label className="block space-y-1">
            <span className="text-[11px] font-semibold text-[#524E6E]">Conversation status</span>
            <select
              aria-label="Conversation status"
              value={threadStatus}
              onChange={(e) => void onStatusChange(e.target.value as ThreadStatusLabel)}
              className="field !min-h-[38px] !text-xs"
            >
              <option value="needs_action">Needs action</option>
              <option value="waiting_customer">Waiting customer</option>
              <option value="handled">Handled</option>
            </select>
          </label>

          <label className="block space-y-1">
            <span className="text-[11px] font-semibold text-[#524E6E]">Assigned staff</span>
            <select
              aria-label="Assigned staff"
              value={meta?.assignedToId ?? ""}
              onChange={(e) => void onAssignStaff(e.target.value)}
              className="field !min-h-[38px] !text-xs"
            >
              <option value="">Unassigned</option>
              {staffList.map((st) => {
                const count = staffWorkload.get(st.id) ?? 0;
                return (
                  <option key={st.id} value={st.id}>
                    {st.name} · {count} {count === 1 ? "chat" : "chats"}
                  </option>
                );
              })}
            </select>
          </label>
        </div>

        <div className="border-t border-[#F1EFF9] pt-2.5 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 text-[11px] font-semibold text-[#16132B]">
              <Phone size={12} className="text-[#6039F5]" aria-hidden="true" />
              <span>WhatsApp / Phone</span>
            </span>
            <div className="flex items-center gap-3">
              {allCustomers.length > 0 && (
                <button
                  type="button"
                  onClick={() => setLinkingOpen((v) => !v)}
                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#524E6E] hover:text-[#16132B]"
                >
                  <UserCheck size={11} aria-hidden="true" />
                  <span>{linkingOpen ? "Done" : "Link"}</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setEditingPhone((v) => !v)}
                className="text-[11px] font-semibold text-[#6039F5] hover:underline"
              >
                {phone ? (editingPhone ? "Cancel" : "Edit") : "Add"}
              </button>
            </div>
          </div>

          {!editingPhone && phone && (
            <p className="font-mono text-xs text-[#16132B] tabular-nums">{phone}</p>
          )}
          {(editingPhone || !phone) && (
            <div className="flex gap-1.5">
              <input
                type="tel"
                placeholder="0803 000 0000"
                aria-label="Customer phone number"
                value={phoneInput}
                onChange={(e) => setPhoneInput(e.target.value)}
                className="field !min-h-[36px] flex-1 font-mono !text-xs"
              />
              <button
                type="button"
                disabled={savingPhone || !phoneInput.trim()}
                onClick={() => void handleSavePhoneClick()}
                className="btn btn-primary btn-sm shrink-0 !min-h-[36px]"
              >
                {savingPhone ? "…" : "Save"}
              </button>
            </div>
          )}
        </div>
      </section>

      {/* Orders & Inline Paystack */}
      <section className="rounded-2xl border border-[#E5E2F5] bg-white p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h4 className="flex items-center gap-1.5 text-xs font-bold text-[#16132B]">
            <ShoppingBag size={14} className="text-[#6039F5]" aria-hidden="true" />
            <span className="tabular-nums">Orders ({orders.length})</span>
          </h4>
          <button
            type="button"
            onClick={() => {
              if (!orderProdId && selectableProducts[0]) {
                setOrderProdId(selectableProducts[0].id);
                setOrderVariantId(selectableProducts[0].variants[0]?.id ?? "");
              }
              setNewOrderOpen((v) => !v);
            }}
            className="inline-flex min-h-[30px] items-center gap-1 rounded-lg border border-[#E5E2F5] bg-[#FAF9FE] px-2.5 text-[11px] font-semibold text-[#6039F5] hover:bg-[#F2EEFE]"
          >
            <Plus size={12} aria-hidden="true" />
            <span>{newOrderOpen ? "Close" : "New order"}</span>
          </button>
        </div>

        {newOrderOpen && (
          <div className="rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] p-3 space-y-2.5">
            {selectableProducts.length === 0 ? (
              <p className="text-xs text-[#524E6E]">
                Add items in{" "}
                <Link to="/catalog" className="font-semibold text-[#6039F5] underline">
                  Catalog
                </Link>{" "}
                first.
              </p>
            ) : (
              <>
                <select
                  aria-label="Select catalog product"
                  value={selectedProduct?.id ?? ""}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setOrderProdId(nextId);
                    const nextProd = selectableProducts.find((p) => p.id === nextId);
                    setOrderVariantId(nextProd?.variants[0]?.id ?? "");
                  }}
                  className="field !min-h-[36px] !text-xs"
                >
                  {selectableProducts.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.priceLabel})
                    </option>
                  ))}
                </select>

                {selectedProduct && selectedProduct.variants.length > 0 && (
                  <select
                    aria-label="Select variant"
                    value={selectedVariant?.id ?? ""}
                    onChange={(e) => setOrderVariantId(e.target.value)}
                    className="field !min-h-[36px] !text-xs"
                  >
                    {selectedProduct.variants.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.title} · {naira(v.price)}
                      </option>
                    ))}
                  </select>
                )}

                <div className="flex items-center gap-2.5">
                  <input
                    type="number"
                    min={1}
                    aria-label="Order quantity"
                    value={orderQty}
                    onChange={(e) => setOrderQty(e.target.value)}
                    className="field !min-h-[36px] !w-20 font-mono !text-xs tabular-nums"
                  />
                  <span className="flex-1 text-right font-mono text-xs font-bold text-[#16132B] tabular-nums">
                    {naira(unitPrice * qtyNum)}
                  </span>
                </div>

                <button
                  type="button"
                  disabled={creatingOrder}
                  onClick={() => void handleSubmitOrder()}
                  className="btn btn-primary btn-sm w-full"
                >
                  {creatingOrder ? "Creating…" : "Create order"}
                </button>
              </>
            )}
          </div>
        )}

        {orders.length === 0 ? (
          <p className="text-xs text-[#524E6E]">
            No orders yet. Create an order above when {convo.customer_name} is ready to pay.
          </p>
        ) : (
          <div className="space-y-2">
            {orders.slice(0, 6).map((ord) => (
              <div
                key={ord.id}
                className="rounded-xl border border-[#E5E2F5] bg-[#FAF9FE] p-3 space-y-2"
              >
                <div className="flex items-baseline justify-between gap-2">
                  <span className="font-mono text-xs font-bold text-[#16132B] tabular-nums">
                    #{ord.order_number}
                  </span>
                  <span className="font-mono text-xs font-bold text-[#16132B] tabular-nums">
                    {naira(ord.total)}
                  </span>
                </div>
                <p className="text-xs text-[#28234A] line-clamp-2">{ord.items}</p>

                <div className="flex flex-wrap items-center justify-between gap-1.5 pt-0.5">
                  <select
                    aria-label={`Status for order #${ord.order_number}`}
                    value={ord.status}
                    onChange={(e) => void onOrderStatusChange(ord.id, e.target.value)}
                    className="min-h-[32px] rounded-lg border border-[#C6C0DE] bg-white px-2 text-[11px] font-semibold text-[#16132B]"
                  >
                    <option value="awaiting">Awaiting payment</option>
                    <option value="paid">Paid</option>
                    <option value="delivery">In delivery</option>
                    <option value="delivered">Delivered</option>
                  </select>

                  {ord.status === "awaiting" && (
                    <button
                      type="button"
                      disabled={sendingPayLinkOrderId === ord.id}
                      onClick={() => void onSendPaystackLink(ord)}
                      className="inline-flex min-h-[32px] items-center gap-1 rounded-lg bg-[#6039F5] px-2.5 text-[11px] font-semibold text-white hover:bg-[#4C26DC] disabled:opacity-60"
                    >
                      <CreditCard size={12} aria-hidden="true" />
                      <span>
                        {sendingPayLinkOrderId === ord.id ? "Sending…" : "Paystack link"}
                      </span>
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Pinned Summary Note */}
      <section className="rounded-2xl border border-[#E5E2F5] bg-white p-4 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <h4 className="flex items-center gap-1.5 text-xs font-bold text-[#16132B]">
            <Lock size={12} className="text-[#524E6E]" aria-hidden="true" />
            <span>Pinned customer note</span>
          </h4>
          <span className="text-[11px] text-[#524E6E]">Private</span>
        </div>
        <textarea
          rows={3}
          aria-label="Pinned customer note"
          placeholder="Sizes, delivery zone, preferences…"
          value={noteBuffer}
          onChange={(e) => setNoteBuffer(e.target.value)}
          className="field !bg-[#FFFDF7] !text-xs"
        />
        <button
          type="button"
          disabled={savingNote}
          onClick={() => void handleSaveNoteClick()}
          className="btn btn-ghost btn-sm w-full"
        >
          {savingNote ? "Saving…" : "Save summary note"}
        </button>
      </section>

      {/* Meta Policy Status Summary */}
      {isMetaChannel && metaPolicy && (
        <section className="rounded-2xl border border-[#E5E2F5] bg-white p-4 space-y-1.5">
          <h4 className="flex items-center gap-1.5 text-xs font-bold text-[#16132B]">
            <ShieldCheck size={13} className="text-[#6039F5]" aria-hidden="true" />
            <span>{convo.channel} messaging window</span>
          </h4>
          <p className="text-xs font-semibold text-[#16132B]">
            {metaPolicy.recommendedMode === "standard_reply"
              ? "24-hour standard window active"
              : metaPolicy.recommendedMode === "human_agent"
                ? "7-day Human Agent window"
                : metaPolicy.optedOut
                  ? "Customer opted out"
                  : metaPolicy.recommendedMode === "utility_template"
                    ? "Utility template required"
                    : "Outside messaging window"}
          </p>
          <p className="text-[11px] text-[#524E6E]">
            {metaPolicy.blockedReason?.message || "Direct messages are permitted."}
          </p>
        </section>
      )}
    </div>
  );
}
