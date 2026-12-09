import { useState } from "react";
import { Plus, Trash2, X } from "lucide-react";
import {
  formatNaira,
  type DeliveryAreaItem,
  type OrderDeliveryMethod,
  type OrderLineItem,
} from "@/lib/storefront-types";
import { computeOrderTotals } from "@/lib/orders-pipeline";
import { createPipelineOrder } from "@/lib/storefront-sync";

interface OrderCreateModalProps {
  open: boolean;
  onClose: () => void;
  products: Array<{ id: string; name: string; price: number }>;
  deliveryAreas: DeliveryAreaItem[];
  customers: Array<{ id: string; name: string; phone: string }>;
  onCreated: (key: string, label: string) => void;
}

function makeEmptyItem(firstProduct?: { name: string; price: number }): OrderLineItem {
  return {
    id: `item_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    name: firstProduct?.name || "",
    size: "",
    qty: 1,
    unitPrice: firstProduct?.price ?? 0,
  };
}

export function OrderCreateModal({
  open,
  onClose,
  products,
  deliveryAreas,
  customers,
  onCreated,
}: OrderCreateModalProps) {
  const [initialStage, setInitialStage] = useState<"enquiry" | "quoted" | "awaiting_payment">(
    "awaiting_payment",
  );
  const [customerName, setCustomerName] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [channel, setChannel] = useState("WhatsApp");
  const [items, setItems] = useState<OrderLineItem[]>(() => [makeEmptyItem(products[0])]);
  const [deliveryMethod, setDeliveryMethod] = useState<OrderDeliveryMethod>("delivery");
  const [deliveryArea, setDeliveryArea] = useState(deliveryAreas[0]?.zone || "");
  const [deliveryAddress, setDeliveryAddress] = useState("");
  const [deliveryFee, setDeliveryFee] = useState<number>(deliveryAreas[0]?.fee ?? 0);
  const [notes, setNotes] = useState("");
  const [enquiryMessage, setEnquiryMessage] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");

  if (!open) return null;

  const totals = computeOrderTotals({
    items: items.filter((i) => i.name.trim()),
    deliveryMethod,
    deliveryFee,
    discount: 0,
  });

  const handleCustomerBlurOrPick = (nameVal: string) => {
    setCustomerName(nameVal);
    const match = customers.find(
      (c) => c.name.trim().toLowerCase() === nameVal.trim().toLowerCase(),
    );
    if (match?.phone && !customerPhone.trim()) {
      setCustomerPhone(match.phone);
    }
  };

  const handlePickArea = (zone: string) => {
    setDeliveryArea(zone);
    const area = deliveryAreas.find((a) => a.zone === zone);
    if (area) {
      setDeliveryFee(area.fee);
    }
  };

  const updateItem = (id: string, patch: Partial<OrderLineItem>) => {
    setItems((prev) => prev.map((it) => (it.id === id ? { ...it, ...patch } : it)));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg("");
    if (deliveryMethod === "delivery" && !deliveryAreas.some((a) => a.zone === deliveryArea)) {
      setErrorMsg("Select a supported delivery area or choose pickup.");
      return;
    }
    if (!customerName.trim()) {
      setErrorMsg("Enter the customer's name.");
      return;
    }

    const validItems = items
      .map((i) => ({ ...i, name: i.name.trim(), size: i.size.trim() }))
      .filter((i) => i.name.length > 0);

    if (initialStage !== "enquiry" && validItems.length === 0) {
      setErrorMsg("Add at least one item for a quote or order.");
      return;
    }

    setSubmitting(true);
    const { data, error } = await createPipelineOrder({
      initialStage,
      customerName: customerName.trim(),
      customerPhone: customerPhone.trim(),
      channel,
      items: validItems,
      deliveryMethod,
      deliveryArea: deliveryMethod === "pickup" ? "Store pickup" : deliveryArea.trim(),
      deliveryAddress: deliveryMethod === "pickup" ? "" : deliveryAddress.trim(),
      deliveryFee: deliveryMethod === "pickup" ? 0 : Math.max(0, Math.round(deliveryFee || 0)),
      discount: 0,
      notes: notes.trim(),
      enquiryMessage: enquiryMessage.trim(),
    });
    setSubmitting(false);

    if (error || !data) {
      setErrorMsg(error || "Could not create pipeline entry.");
      return;
    }

    onCreated(
      data.key,
      initialStage === "enquiry"
        ? "Enquiry added to pipeline"
        : initialStage === "quoted"
          ? `Quote #${data.record.orderNumber ?? ""} created`
          : `Order #${data.record.orderNumber ?? ""} created`,
    );
    setCustomerName("");
    setCustomerPhone("");
    setNotes("");
    setEnquiryMessage("");
    setItems([makeEmptyItem(products[0])]);
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-[#16132B]/45 p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="New pipeline entry"
    >
      <div className="w-full max-w-2xl max-h-[92vh] overflow-y-auto rounded-t-2xl sm:rounded-2xl bg-white border border-[#E5E2F5] shadow-xl">
        <div className="sticky top-0 z-10 flex items-center justify-between border-b border-[#E5E2F5] bg-white px-5 py-4">
          <div>
            <h2 className="font-display text-lg font-bold text-[#16132B]">
              New order, quote or enquiry
            </h2>
            <p className="text-xs text-[#524E6E]">
              Log any WhatsApp, Instagram or walk-in request straight into the pipeline.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-[#E5E2F5] text-[#524E6E] hover:bg-[#F7F6FC]"
            aria-label="Close modal"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="p-5 space-y-5">
          {errorMsg && (
            <div
              role="alert"
              className="rounded-lg border border-[#F2B8B5] bg-[#FEF2F2] px-3.5 py-2.5 text-sm text-[#B42318]"
            >
              {errorMsg}
            </div>
          )}

          <div>
            <label className="block text-xs font-semibold uppercase tracking-wide text-[#524E6E] mb-2">
              Starting pipeline stage
            </label>
            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  ["enquiry", "Enquiry", "Asking / no quote"],
                  ["quoted", "Quoted", "Price shared"],
                  ["awaiting_payment", "Awaiting pay", "Confirmed order"],
                ] as const
              ).map(([val, title, sub]) => {
                const active = initialStage === val;
                return (
                  <button
                    key={val}
                    type="button"
                    onClick={() => setInitialStage(val)}
                    className={`min-h-[48px] rounded-xl border px-3 py-2 text-left transition-colors ${
                      active
                        ? "border-[#6039F5] bg-[#F2EEFE] text-[#16132B]"
                        : "border-[#E5E2F5] bg-white text-[#16132B] hover:bg-[#F7F6FC]"
                    }`}
                  >
                    <span className="block text-sm font-semibold">{title}</span>
                    <span className="block text-[11px] text-[#524E6E]">{sub}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label htmlFor="nc_cust" className="block text-xs font-semibold text-[#524E6E] mb-1">
                Customer name *
              </label>
              <input
                id="nc_cust"
                list="oja-customer-suggestions"
                value={customerName}
                onChange={(e) => handleCustomerBlurOrPick(e.target.value)}
                placeholder="e.g. Chinedu Okafor"
                className="w-full min-h-[44px] rounded-xl border border-[#C6C0DE] px-3 text-sm text-[#16132B] focus:border-[#6039F5] focus:outline-none"
              />
              <datalist id="oja-customer-suggestions">
                {customers.map((c) => (
                  <option key={c.id} value={c.name} />
                ))}
              </datalist>
            </div>

            <div>
              <label htmlFor="nc_phone" className="block text-xs font-semibold text-[#524E6E] mb-1">
                WhatsApp / Phone
              </label>
              <input
                id="nc_phone"
                type="tel"
                value={customerPhone}
                onChange={(e) => setCustomerPhone(e.target.value)}
                placeholder="0803 123 4567"
                className="w-full min-h-[44px] rounded-xl border border-[#C6C0DE] px-3 text-sm font-mono text-[#16132B] focus:border-[#6039F5] focus:outline-none"
              />
            </div>

            <div>
              <label
                htmlFor="nc_channel"
                className="block text-xs font-semibold text-[#524E6E] mb-1"
              >
                Channel
              </label>
              <select
                id="nc_channel"
                value={channel}
                onChange={(e) => setChannel(e.target.value)}
                className="w-full min-h-[44px] rounded-xl border border-[#C6C0DE] bg-white px-3 text-sm text-[#16132B] focus:border-[#6039F5] focus:outline-none"
              >
                <option value="WhatsApp">WhatsApp</option>
                <option value="Instagram">Instagram</option>
                <option value="Facebook">Facebook</option>
                <option value="Website">Website</option>
                <option value="Walk-in">Walk-in</option>
              </select>
            </div>
          </div>

          {initialStage === "enquiry" && (
            <div>
              <label htmlFor="nc_inq" className="block text-xs font-semibold text-[#524E6E] mb-1">
                What did the customer ask?
              </label>
              <textarea
                id="nc_inq"
                rows={2}
                value={enquiryMessage}
                onChange={(e) => setEnquiryMessage(e.target.value)}
                placeholder="e.g. Asking if Adire Silk Set comes in Size XL and cost to Lekki..."
                className="w-full rounded-xl border border-[#C6C0DE] px-3 py-2 text-sm text-[#16132B] focus:border-[#6039F5] focus:outline-none"
              />
            </div>
          )}

          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wide text-[#524E6E]">
                Items, sizes & prices
              </span>
              <button
                type="button"
                onClick={() => setItems((prev) => [...prev, makeEmptyItem()])}
                className="inline-flex items-center gap-1 text-xs font-semibold text-[#6039F5] hover:underline"
              >
                <Plus className="h-3.5 w-3.5" /> Add item
              </button>
            </div>

            <div className="space-y-2">
              {items.map((item) => (
                <div
                  key={item.id}
                  className="grid grid-cols-1 sm:grid-cols-12 gap-2 rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] p-2.5"
                >
                  <div className="sm:col-span-5">
                    {products.length > 0 ? (
                      <>
                        <input
                          list="oja-prod-list"
                          value={item.name}
                          onChange={(e) => {
                            const val = e.target.value;
                            const found = products.find(
                              (p) => p.name.toLowerCase() === val.toLowerCase(),
                            );
                            updateItem(item.id, {
                              name: val,
                              ...(found ? { unitPrice: found.price } : {}),
                            });
                          }}
                          placeholder="Item or service name"
                          className="w-full min-h-[40px] rounded-lg border border-[#C6C0DE] bg-white px-2.5 text-sm"
                        />
                        <datalist id="oja-prod-list">
                          {products.map((p) => (
                            <option key={p.id} value={p.name} />
                          ))}
                        </datalist>
                      </>
                    ) : (
                      <input
                        value={item.name}
                        onChange={(e) => updateItem(item.id, { name: e.target.value })}
                        placeholder="Item or service name"
                        className="w-full min-h-[40px] rounded-lg border border-[#C6C0DE] bg-white px-2.5 text-sm"
                      />
                    )}
                  </div>
                  <div className="sm:col-span-2">
                    <input
                      value={item.size}
                      onChange={(e) => updateItem(item.id, { size: e.target.value })}
                      placeholder="Size (e.g. M)"
                      className="w-full min-h-[40px] rounded-lg border border-[#C6C0DE] bg-white px-2.5 text-sm"
                    />
                  </div>
                  <div className="grid grid-cols-3 sm:col-span-5 gap-2 items-center">
                    <input
                      type="number"
                      min={1}
                      max={999}
                      value={item.qty}
                      onChange={(e) =>
                        updateItem(item.id, { qty: Math.max(1, parseInt(e.target.value, 10) || 1) })
                      }
                      aria-label="Quantity"
                      className="w-full min-h-[40px] rounded-lg border border-[#C6C0DE] bg-white px-2 text-sm font-mono tabular-nums"
                    />
                    <input
                      type="number"
                      min={0}
                      value={item.unitPrice}
                      onChange={(e) =>
                        updateItem(item.id, {
                          unitPrice: Math.max(0, parseInt(e.target.value, 10) || 0),
                        })
                      }
                      aria-label="Unit price"
                      placeholder="₦ Price"
                      className="w-full min-h-[40px] rounded-lg border border-[#C6C0DE] bg-white px-2 text-sm font-mono tabular-nums"
                    />
                    <div className="flex items-center justify-end gap-1">
                      <span className="text-xs font-mono font-semibold text-[#16132B] tabular-nums truncate">
                        {formatNaira(item.qty * item.unitPrice)}
                      </span>
                      {items.length > 1 && (
                        <button
                          type="button"
                          onClick={() => setItems((prev) => prev.filter((x) => x.id !== item.id))}
                          className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[#B42318] hover:bg-[#FEF2F2]"
                          aria-label="Remove line"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] p-3.5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold uppercase tracking-wide text-[#524E6E]">
                Delivery method & fee
              </span>
              <div className="inline-flex rounded-lg border border-[#C6C0DE] bg-white p-0.5">
                {(["delivery", "pickup"] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setDeliveryMethod(m)}
                    className={`min-h-[34px] rounded-md px-3 text-xs font-semibold ${
                      deliveryMethod === m
                        ? "bg-[#6039F5] text-white"
                        : "text-[#524E6E] hover:text-[#16132B]"
                    }`}
                  >
                    {m === "delivery" ? "Delivery" : "Pickup"}
                  </button>
                ))}
              </div>
            </div>

            {deliveryMethod === "delivery" && (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <div>
                  <label className="block text-xs font-medium text-[#524E6E] mb-1">
                    Delivery area
                  </label>
                  {deliveryAreas.length > 0 ? (
                    <select
                      value={deliveryArea}
                      onChange={(e) => handlePickArea(e.target.value)}
                      className="w-full min-h-[40px] rounded-lg border border-[#C6C0DE] bg-white px-2.5 text-sm"
                    >
                      <option value="">Select saved area...</option>
                      {deliveryAreas.map((a) => (
                        <option key={a.id} value={a.zone}>
                          {a.zone} ({formatNaira(a.fee)})
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      value={deliveryArea}
                      disabled
                      placeholder="No delivery areas configured"
                      className="w-full min-h-[40px] rounded-lg border border-[#C6C0DE] bg-white px-2.5 text-sm"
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
                    className="w-full min-h-[40px] rounded-lg border border-[#C6C0DE] bg-white px-2.5 text-sm font-mono tabular-nums"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#524E6E] mb-1">
                    Street / drop-off note
                  </label>
                  <input
                    value={deliveryAddress}
                    onChange={(e) => setDeliveryAddress(e.target.value)}
                    placeholder="Optional landmark / street"
                    className="w-full min-h-[40px] rounded-lg border border-[#C6C0DE] bg-white px-2.5 text-sm"
                  />
                </div>
              </div>
            )}
          </div>

          <div>
            <label htmlFor="nc_notes" className="block text-xs font-semibold text-[#524E6E] mb-1">
              Internal order notes
            </label>
            <textarea
              id="nc_notes"
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Color preferences, rider instructions, fabric note..."
              className="w-full rounded-xl border border-[#C6C0DE] px-3 py-2 text-sm text-[#16132B] focus:border-[#6039F5] focus:outline-none"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#E5E2F5] pt-4">
            <div className="text-sm">
              <span className="text-[#524E6E]">Items {formatNaira(totals.subtotal)}</span>
              <span className="mx-1.5 text-[#7A7499]">·</span>
              <span className="text-[#524E6E]">Delivery {formatNaira(totals.deliveryFee)}</span>
              <span className="mx-1.5 text-[#7A7499]">·</span>
              <span className="font-mono font-bold text-[#16132B] tabular-nums">
                Total {formatNaira(totals.total)}
              </span>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="min-h-[44px] rounded-xl border border-[#C6C0DE] bg-white px-4 text-sm font-semibold text-[#16132B] hover:bg-[#F2EEFE]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="min-h-[44px] rounded-xl bg-[#6039F5] px-5 text-sm font-semibold text-white hover:bg-[#4C26DC] disabled:opacity-60"
              >
                {submitting
                  ? "Saving…"
                  : initialStage === "enquiry"
                    ? "Save enquiry"
                    : initialStage === "quoted"
                      ? "Create quote"
                      : "Create order"}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
