import { useEffect, useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import {
  CheckCircle2,
  Clock,
  CreditCard,
  FileText,
  MessageCircle,
  Package,
  ReceiptText,
  Search,
  Truck,
  XCircle,
} from "lucide-react";
import {
  StorefrontLoadingScreen,
  StorefrontNotFoundScreen,
  StorefrontShell,
  usePublicStorefrontQuery,
} from "@/components/storefront-shell";
import { useStorefrontCart } from "@/lib/storefront-cart";
import { buildStorefrontRouteHead } from "@/lib/storefront-seo";
import { fetchPublicStorefrontServerFn } from "@/lib/storefront-ssr";
import {
  trackGuestStorefrontOrder,
  type GuestTrackedOrder,
  type GuestTrackedStatusStage,
} from "@/lib/storefront-sync";
import { formatNaira } from "@/lib/storefront-types";

export const Route = createFileRoute("/shop/$slug_/track")({
  loader: ({ params }) => fetchPublicStorefrontServerFn({ data: { slug: params.slug } }),
  head: ({ loaderData, params }) =>
    buildStorefrontRouteHead({
      store: loaderData,
      slug: params.slug,
      page: "track",
    }),
  component: StorefrontTrackOrderPage,
});

const TRACK_STEPS: Array<{ key: GuestTrackedStatusStage; label: string }> = [
  { key: "awaiting_payment", label: "Order placed" },
  { key: "paid", label: "Payment confirmed" },
  { key: "out_for_delivery", label: "Out for delivery" },
  { key: "delivered", label: "Delivered" },
];

function getStepIndex(stage: GuestTrackedStatusStage): number {
  const idx = TRACK_STEPS.findIndex((s) => s.key === stage);
  return idx >= 0 ? idx : 0;
}

function StorefrontTrackOrderPage() {
  const { slug } = Route.useParams();
  const loaderData = Route.useLoaderData();
  const [bagOpen, setBagOpen] = useState(false);

  const { data: store, isLoading, error } = usePublicStorefrontQuery(slug, loaderData);
  const cart = useStorefrontCart(store?.slug ?? slug);

  const [orderQuery, setOrderQuery] = useState("");
  const [phone, setPhone] = useState("");
  const [searching, setSearching] = useState(false);
  const [lookupError, setLookupError] = useState("");
  const [trackedOrder, setTrackedOrder] = useState<GuestTrackedOrder | null>(null);

  useEffect(() => {
    if (store?.businessName) {
      document.title = `Track Order · ${store.businessName}`;
    }
  }, [store?.businessName]);

  if (isLoading) return <StorefrontLoadingScreen />;
  if (error || !store) {
    return (
      <StorefrontNotFoundScreen message={error instanceof Error ? error.message : undefined} />
    );
  }

  async function handleLookup(e: React.FormEvent) {
    e.preventDefault();
    if (!store) return;
    setLookupError("");
    if (!orderQuery.trim()) {
      setLookupError("Enter your order number or Paystack reference.");
      return;
    }
    if (!phone.trim()) {
      setLookupError("Enter the phone number used when placing your order.");
      return;
    }

    setSearching(true);
    try {
      const res = await trackGuestStorefrontOrder(store.slug, orderQuery.trim(), phone.trim());
      if (res.error || !res.order) {
        setTrackedOrder(null);
        setLookupError(
          res.error || "No matching order found. Check your order number and phone number.",
        );
        return;
      }
      setTrackedOrder(res.order);
    } finally {
      setSearching(false);
    }
  }

  const currentStepIdx = trackedOrder ? getStepIndex(trackedOrder.statusStage) : 0;

  return (
    <StorefrontShell
      store={store}
      slug={slug}
      activeNav="track"
      cartItems={cart.items}
      bagCount={cart.totalCount}
      bagSubtotal={cart.subtotal}
      onUpdateQuantity={cart.updateQuantity}
      onRemoveLine={cart.removeLine}
      onClearCart={cart.clearCart}
      bagOpen={bagOpen}
      setBagOpen={setBagOpen}
    >
      <main className="mx-auto max-w-3xl px-4 py-8 sm:px-6 sm:py-12">
        <nav
          aria-label="Breadcrumb"
          className="mb-3 flex items-center gap-2 text-xs text-[var(--sf-muted,#53605A)]"
        >
          <Link
            to="/shop/$slug"
            params={{ slug }}
            className="font-medium hover:text-[var(--sf-accent,#0B5D46)]"
          >
            {store.businessName}
          </Link>
          <span>/</span>
          <span className="font-semibold text-[var(--sf-ink,#111815)]">Track Order</span>
        </nav>

        <div className="mb-8">
          <h1
            className="text-3xl font-semibold tracking-tight text-[var(--sf-ink,#111815)] sm:text-4xl"
            style={{ fontFamily: "var(--sf-font-heading, 'Fraunces', serif)" }}
          >
            Track your order
          </h1>
          <p className="mt-1.5 text-sm text-[var(--sf-muted,#53605A)]">
            Verify with your order number and phone number to inspect live dispatch status, receipt,
            or complete pending payment.
          </p>
        </div>

        {/* Lookup Form */}
        <form
          onSubmit={(e) => void handleLookup(e)}
          className="rounded-2xl border border-[var(--sf-border,#E5E8E6)] bg-[var(--sf-surface,#FFFFFF)] p-5 sm:p-6"
        >
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <label className="flex flex-col gap-1.5 text-xs font-semibold text-[var(--sf-ink,#111815)]">
              <span>Order # or reference *</span>
              <input
                type="text"
                value={orderQuery}
                onChange={(e) => setOrderQuery(e.target.value)}
                placeholder="e.g. 1042 or SEL-..."
                className="min-h-[44px] rounded-lg border border-[#B8C2BD] bg-white px-3.5 text-sm text-[#111815] focus:border-[var(--sf-accent,#0B5D46)] focus:outline-none"
              />
            </label>
            <label className="flex flex-col gap-1.5 text-xs font-semibold text-[var(--sf-ink,#111815)]">
              <span>Phone / WhatsApp number *</span>
              <input
                type="tel"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="e.g. 0803 123 4567"
                className="min-h-[44px] rounded-lg border border-[#B8C2BD] bg-white px-3.5 text-sm text-[#111815] focus:border-[var(--sf-accent,#0B5D46)] focus:outline-none"
              />
            </label>
          </div>

          {lookupError && (
            <p role="alert" className="mt-3 text-xs font-medium text-[#B42318]">
              {lookupError}
            </p>
          )}

          <div className="mt-4 flex justify-end">
            <button
              type="submit"
              disabled={searching}
              className="inline-flex min-h-[44px] cursor-pointer items-center justify-center gap-2 rounded-lg bg-[var(--sf-cta-bg,#0B5D46)] px-6 text-sm font-semibold text-[var(--sf-cta-text,#FFFFFF)] transition-colors hover:opacity-90 disabled:opacity-60"
            >
              <Search className="h-4 w-4" aria-hidden="true" />
              <span>{searching ? "Checking order…" : "Check order status"}</span>
            </button>
          </div>
        </form>

        {/* Order Result Card */}
        {trackedOrder && (
          <section
            aria-label="Tracked order status"
            className="mt-8 space-y-6 rounded-2xl border border-[var(--sf-border,#E5E8E6)] bg-[var(--sf-surface,#FFFFFF)] p-5 sm:p-7"
          >
            <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[var(--sf-border,#E5E8E6)] pb-5">
              <div>
                <p className="text-xs font-semibold uppercase tracking-[0.08em] text-[var(--sf-accent,#0B5D46)]">
                  Order #{trackedOrder.orderNumber}
                </p>
                <h2
                  className="mt-1 text-2xl font-semibold text-[var(--sf-ink,#111815)]"
                  style={{ fontFamily: "var(--sf-font-heading, 'Fraunces', serif)" }}
                >
                  {trackedOrder.stageLabel}
                </h2>
                <p className="mt-1 text-xs text-[var(--sf-muted,#53605A)]">
                  Placed for {trackedOrder.customerName}
                  {trackedOrder.reference ? ` · Ref: ${trackedOrder.reference}` : ""}
                </p>
              </div>
              <div className="text-left sm:text-right tabular-nums">
                <p className="text-xs text-[var(--sf-muted,#53605A)]">Order total</p>
                <p className="text-xl font-bold text-[var(--sf-ink,#111815)]">
                  {formatNaira(trackedOrder.total)}
                </p>
                <p
                  className={`mt-0.5 text-xs font-semibold ${
                    trackedOrder.isPaid ? "text-[#0B5D46]" : "text-[#8A5300]"
                  }`}
                >
                  {trackedOrder.isPaid ? "Paid" : "Awaiting payment"}
                </p>
              </div>
            </div>

            {/* Pipeline Steps or Cancelled Banner */}
            {trackedOrder.statusStage === "cancelled" ? (
              <div className="flex items-start gap-3 rounded-xl border border-[#FECDCA] bg-[#FEF3F2] p-4 text-sm text-[#B42318]">
                <XCircle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
                <div>
                  <p className="font-semibold">This order was cancelled</p>
                  <p className="mt-0.5 text-xs">
                    Message {store.businessName} on WhatsApp if you need clarification or want to
                    re-order.
                  </p>
                </div>
              </div>
            ) : (
              <ol className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                {TRACK_STEPS.map((step, idx) => {
                  const completed = idx <= currentStepIdx;
                  return (
                    <li
                      key={step.key}
                      className={`rounded-xl border p-3 ${
                        completed
                          ? "border-[var(--sf-accent,#0B5D46)] bg-[var(--sf-accent-soft,#EEF7F3)]"
                          : "border-[var(--sf-border,#E5E8E6)] bg-[var(--sf-bg,#FAFAF9)]"
                      }`}
                    >
                      <div className="flex items-center gap-2">
                        {completed ? (
                          <CheckCircle2
                            className="h-4 w-4 shrink-0 text-[var(--sf-accent,#0B5D46)]"
                            aria-hidden="true"
                          />
                        ) : (
                          <Clock
                            className="h-4 w-4 shrink-0 text-[var(--sf-soft,#79847E)]"
                            aria-hidden="true"
                          />
                        )}
                        <span
                          className={`text-xs font-semibold ${
                            completed
                              ? "text-[var(--sf-accent-on-soft,#08392C)]"
                              : "text-[var(--sf-muted,#53605A)]"
                          }`}
                        >
                          {step.label}
                        </span>
                      </div>
                    </li>
                  );
                })}
              </ol>
            )}

            {/* Items & Fulfillment Details */}
            <dl className="divide-y divide-[var(--sf-border,#E5E8E6)] border-y border-[var(--sf-border,#E5E8E6)] text-sm">
              <div className="flex flex-col justify-between gap-1 py-3 sm:flex-row sm:gap-4">
                <dt className="flex items-center gap-1.5 font-medium text-[var(--sf-muted,#53605A)]">
                  <Package className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>Items</span>
                </dt>
                <dd className="font-medium text-[var(--sf-ink,#111815)] sm:text-right">
                  {trackedOrder.itemsSummary}
                </dd>
              </div>
              <div className="flex flex-col justify-between gap-1 py-3 sm:flex-row sm:gap-4">
                <dt className="flex items-center gap-1.5 font-medium text-[var(--sf-muted,#53605A)]">
                  <Truck className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>
                    {trackedOrder.deliveryMethod === "pickup" ? "Store pickup" : "Delivery address"}
                  </span>
                </dt>
                <dd className="font-medium text-[var(--sf-ink,#111815)] sm:text-right">
                  {trackedOrder.deliveryAddress}
                </dd>
              </div>
            </dl>

            {/* Timeline */}
            {trackedOrder.timeline.length > 0 && (
              <div>
                <p className="mb-2.5 text-xs font-semibold uppercase tracking-[0.08em] text-[var(--sf-muted,#53605A)]">
                  Order activity
                </p>
                <ul className="space-y-2 border-l border-[var(--sf-border,#E5E8E6)] pl-4">
                  {trackedOrder.timeline.map((evt, idx) => (
                    <li key={`${evt.at}-${idx}`} className="text-xs">
                      <span className="font-semibold text-[var(--sf-ink,#111815)]">
                        {evt.label}
                      </span>{" "}
                      <span className="text-[var(--sf-muted,#53605A)] tabular-nums">
                        · {new Date(evt.at).toLocaleString()}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {/* Action Buttons */}
            <div className="flex flex-wrap gap-3 pt-1">
              {!trackedOrder.isPaid && trackedOrder.paymentUrl && (
                <a
                  href={trackedOrder.paymentUrl}
                  className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg bg-[var(--sf-cta-bg,#0B5D46)] px-5 text-sm font-semibold text-[var(--sf-cta-text,#FFFFFF)] hover:opacity-90"
                >
                  <CreditCard className="h-4 w-4" aria-hidden="true" />
                  <span>Complete payment ({formatNaira(trackedOrder.total)})</span>
                </a>
              )}

              {trackedOrder.isPaid && trackedOrder.receiptPath && (
                <a
                  href={trackedOrder.receiptPath}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg border border-[var(--sf-accent,#0B5D46)] bg-white px-4 text-sm font-semibold text-[var(--sf-accent,#0B5D46)] hover:bg-[#F4F8F6]"
                >
                  <ReceiptText className="h-4 w-4" aria-hidden="true" />
                  <span>Open official receipt</span>
                </a>
              )}

              {!trackedOrder.isPaid && trackedOrder.invoicePath && (
                <a
                  href={trackedOrder.invoicePath}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg border border-[var(--sf-border,#D8DFDB)] bg-white px-4 text-sm font-semibold text-[var(--sf-ink,#111815)] hover:bg-[#FAFAF9]"
                >
                  <FileText className="h-4 w-4" aria-hidden="true" />
                  <span>Open invoice</span>
                </a>
              )}

              {trackedOrder.whatsappUrl && (
                <a
                  href={trackedOrder.whatsappUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded-lg border border-[var(--sf-border,#D8DFDB)] bg-white px-4 text-sm font-semibold text-[var(--sf-ink,#111815)] hover:bg-[#FAFAF9]"
                >
                  <MessageCircle
                    className="h-4 w-4 text-[var(--sf-accent,#0B5D46)]"
                    aria-hidden="true"
                  />
                  <span>Message on WhatsApp</span>
                </a>
              )}
            </div>
          </section>
        )}
      </main>
    </StorefrontShell>
  );
}
