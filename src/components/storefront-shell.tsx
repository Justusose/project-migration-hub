import { type ReactNode, useEffect, useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import {
  Check,
  CheckCircle2,
  Clock,
  FileText,
  Film,
  MapPin,
  MessageCircle,
  Minus,
  PackageCheck,
  Plus,
  ReceiptText,
  ShoppingBag,
  Trash2,
  X,
} from "lucide-react";
import {
  formatProductPriceDisplay,
  getStoreProductCover,
  getTodayStoreStatus,
  isProductOutOfStock,
  type StorefrontCartLine,
} from "@/lib/storefront-cart";
import {
  formatNaira,
  isSafeHttpOrLocalUrl,
  type PublicStorefrontPayload,
  type PublicStorefrontProduct,
} from "@/lib/storefront-types";

export interface VerifiedReceiptState {
  status: string;
  documentToken?: string | undefined;
  invoicePath?: string | undefined;
  receiptPath?: string | undefined;
  order?:
    | {
        orderNumber: number;
        customerName: string;
        itemsSummary: string;
        total: number;
        reference?: string | undefined;
      }
    | undefined;
  error?: string | undefined;
}

export function usePublicStorefrontQuery(slug: string) {
  return useQuery({
    queryKey: ["publicStorefront", slug.toLowerCase().trim()],
    queryFn: async () => {
      const res = await fetch(`/api/storefront/${encodeURIComponent(slug.toLowerCase().trim())}`);
      const json = (await res.json()) as PublicStorefrontPayload & { error?: string };
      if (!res.ok) {
        throw new Error(json.error || "Shop not found");
      }
      return json as PublicStorefrontPayload;
    },
    staleTime: 30_000,
    retry: false,
  });
}

export function StorefrontLoadingScreen() {
  return (
    <div className="min-h-screen bg-[#FAFDFB] px-4 py-8 text-[#0E1B16]">
      <div className="mx-auto max-w-6xl space-y-6">
        <div className="h-14 animate-pulse rounded-xl bg-[#E8F0EC]" />
        <div className="h-64 animate-pulse rounded-2xl bg-[#E8F0EC]" />
        <div className="grid grid-cols-2 gap-4 md:grid-cols-3">
          {[1, 2, 3, 4, 5, 6].map((n) => (
            <div key={n} className="h-72 animate-pulse rounded-xl bg-[#E8F0EC]" />
          ))}
        </div>
      </div>
    </div>
  );
}

export function StorefrontNotFoundScreen({ message }: { message?: string | undefined }) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-[#FAFDFB] px-4 text-[#0E1B16]">
      <div className="w-full max-w-md rounded-2xl border border-[#DCE6E0] bg-white p-8 text-center">
        <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-xl bg-[#E5F2EC] font-['Space_Grotesk',sans-serif] text-xl font-bold text-[#08392C]">
          O
        </div>
        <h1 className="font-['Space_Grotesk',sans-serif] text-2xl font-bold tracking-tight">
          Shop not live yet
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-[#4B5B54]">
          {message || "This storefront has not been published yet or the address may have changed."}
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-3">
          <Link
            to="/"
            className="inline-flex min-h-[44px] items-center justify-center rounded-xl bg-[#0B7A5A] px-5 text-sm font-semibold text-white hover:bg-[#08614A]"
          >
            Back to Oja
          </Link>
        </div>
      </div>
    </div>
  );
}

export function StorefrontProductCard({
  slug,
  product,
  onQuickAdd,
}: {
  slug: string;
  product: PublicStorefrontProduct;
  onQuickAdd: (product: PublicStorefrontProduct) => { added: boolean; reason?: string };
}) {
  const [imgFailed, setImgFailed] = useState(false);
  const [justAdded, setJustAdded] = useState(false);
  const [addWarning, setAddWarning] = useState("");

  const coverUrl = getStoreProductCover(product);
  const hasValidCover = !imgFailed && coverUrl && isSafeHttpOrLocalUrl(coverUrl);
  const outOfStock = isProductOutOfStock(product);
  const hasVariants = Boolean(product.variants && product.variants.length > 0);
  const hasVideo = Boolean(product.videos && product.videos.length > 0);
  const priceText = formatProductPriceDisplay(product);
  const minPrice = product.minPrice ?? product.price;
  const compareAt =
    typeof product.compareAtPrice === "number" && product.compareAtPrice > minPrice
      ? product.compareAtPrice
      : null;

  function handleAddClick() {
    setAddWarning("");
    const result = onQuickAdd(product);
    if (!result.added) {
      setAddWarning(result.reason || "Could not add item");
      return;
    }
    setJustAdded(true);
    setTimeout(() => setJustAdded(false), 1600);
  }

  return (
    <article className="group flex flex-col overflow-hidden rounded-xl border border-[#DCE6E0] bg-white transition-colors hover:border-[#9CC3B2]">
      <Link
        to="/shop/$slug/products/$productId"
        params={{ slug, productId: product.id }}
        className="relative block aspect-[4/3] w-full overflow-hidden bg-[#F2F7F4]"
      >
        {hasValidCover ? (
          <img
            src={coverUrl}
            alt={product.name}
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            onError={() => setImgFailed(true)}
            className={`h-full w-full object-cover object-center transition-transform duration-300 group-hover:scale-[1.03] ${
              outOfStock ? "opacity-60" : ""
            }`}
          />
        ) : (
          <div className="flex h-full w-full flex-col items-center justify-center gap-2 bg-[#F1F7F4] p-4 text-center">
            <ShoppingBag className="h-8 w-8 text-[#0B7A5A]/50" aria-hidden="true" />
            <span className="text-xs font-medium text-[#4B5B54]">
              {product.category || "In catalog"}
            </span>
          </div>
        )}

        {hasVideo && (
          <span className="absolute left-2.5 top-2.5 inline-flex items-center gap-1 rounded-md bg-[#0E1B16]/85 px-2 py-1 text-[11px] font-semibold text-white">
            <Film className="h-3 w-3" aria-hidden="true" />
            <span>Video</span>
          </span>
        )}

        {outOfStock && (
          <span className="absolute right-2.5 top-2.5 rounded-md bg-[#FEF3F2] px-2 py-1 text-[11px] font-semibold text-[#B42318]">
            Out of stock
          </span>
        )}
      </Link>

      <div className="flex flex-1 flex-col p-3.5 sm:p-4">
        {product.category && (
          <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#4B5B54] truncate">
            {product.category}
          </p>
        )}

        <Link
          to="/shop/$slug/products/$productId"
          params={{ slug, productId: product.id }}
          className="mt-1 block"
        >
          <h3 className="font-['Space_Grotesk',sans-serif] text-sm sm:text-base font-bold leading-snug text-[#0E1B16] line-clamp-2 group-hover:text-[#0B7A5A]">
            {product.name}
          </h3>
        </Link>

        {product.description && (
          <p className="mt-1 text-xs leading-relaxed text-[#4B5B54] line-clamp-2">
            {product.description}
          </p>
        )}

        <div className="mt-auto pt-3">
          <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
            <div className="flex flex-wrap items-baseline gap-1.5 tabular-nums">
              <span className="text-base sm:text-lg font-bold text-[#0E1B16]">{priceText}</span>
              {compareAt !== null && (
                <span className="text-xs text-[#6B7B74] line-through">
                  {formatNaira(compareAt)}
                </span>
              )}
            </div>
            {hasVariants ? (
              <span className="text-[11px] font-medium text-[#4B5B54] tabular-nums">
                {product.variants?.length} options
              </span>
            ) : typeof product.stockCount === "number" && !outOfStock && product.stockCount <= 5 ? (
              <span className="text-[11px] font-semibold text-[#8A5300] tabular-nums">
                Only {product.stockCount} left
              </span>
            ) : null}
          </div>

          {addWarning && (
            <p className="mt-1.5 text-[11px] font-medium text-[#B42318]">{addWarning}</p>
          )}

          <div className="mt-3 flex items-center gap-2">
            {hasVariants ? (
              <Link
                to="/shop/$slug/products/$productId"
                params={{ slug, productId: product.id }}
                className="inline-flex min-h-[40px] w-full items-center justify-center rounded-lg border border-[#0B7A5A] bg-white px-3 text-xs sm:text-sm font-semibold text-[#0B7A5A] transition-colors hover:bg-[#F1F7F4]"
              >
                {outOfStock ? "View item" : "Choose options"}
              </Link>
            ) : (
              <>
                <Link
                  to="/shop/$slug/products/$productId"
                  params={{ slug, productId: product.id }}
                  className="inline-flex min-h-[40px] flex-1 items-center justify-center rounded-lg border border-[#DCE6E0] bg-white px-2.5 text-xs font-semibold text-[#0E1B16] transition-colors hover:bg-[#F6FAF8]"
                >
                  Details
                </Link>
                <button
                  type="button"
                  disabled={outOfStock}
                  onClick={handleAddClick}
                  className={`inline-flex min-h-[40px] flex-1 items-center justify-center gap-1 rounded-lg px-3 text-xs font-semibold transition-colors disabled:cursor-not-allowed disabled:bg-[#E2E8E5] disabled:text-[#6B7B74] ${
                    justAdded
                      ? "bg-[#08392C] text-white"
                      : "bg-[#0B7A5A] text-white hover:bg-[#08614A]"
                  }`}
                >
                  {justAdded ? (
                    <>
                      <Check className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Added</span>
                    </>
                  ) : outOfStock ? (
                    <span>Sold out</span>
                  ) : (
                    <>
                      <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Add</span>
                    </>
                  )}
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </article>
  );
}

interface StorefrontShellProps {
  store: PublicStorefrontPayload;
  slug: string;
  activeNav: "home" | "products" | "detail";
  cartItems: StorefrontCartLine[];
  bagCount: number;
  bagSubtotal: number;
  onUpdateQuantity: (lineKey: string, delta: number) => void;
  onRemoveLine: (lineKey: string) => void;
  onClearCart: () => void;
  bagOpen: boolean;
  setBagOpen: (open: boolean) => void;
  children: ReactNode;
}

export function StorefrontShell({
  store,
  slug,
  activeNav,
  cartItems,
  bagCount,
  bagSubtotal,
  onUpdateQuantity,
  onRemoveLine,
  onClearCart,
  bagOpen,
  setBagOpen,
  children,
}: StorefrontShellProps) {
  const deliveryAreas = useMemo(() => store.deliveryAreas ?? [], [store.deliveryAreas]);
  const defaultDeliveryAreaId = useMemo(() => {
    const nonPickup = deliveryAreas.find((d) => !/pickup/i.test(d.zone) && d.fee > 0);
    return nonPickup?.id || deliveryAreas[0]?.id || "";
  }, [deliveryAreas]);

  const [deliveryMethod, setDeliveryMethod] = useState<"delivery" | "pickup">("delivery");
  const [deliveryAreaId, setDeliveryAreaId] = useState<string>(defaultDeliveryAreaId);

  useEffect(() => {
    if (!deliveryAreaId && defaultDeliveryAreaId) {
      setDeliveryAreaId(defaultDeliveryAreaId);
    }
  }, [defaultDeliveryAreaId, deliveryAreaId]);

  // Checkout form state
  const [customerName, setCustomerName] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [customerEmail, setCustomerEmail] = useState("");
  const [deliveryAddress, setDeliveryAddress] = useState("");
  const [note, setNote] = useState("");
  const [checkoutErr, setCheckoutErr] = useState("");
  const [submittingMethod, setSubmittingMethod] = useState<"paystack" | "whatsapp" | null>(null);
  const [placedOrder, setPlacedOrder] = useState<{
    orderNumber: number;
    itemsSummary: string;
    total: number;
    reference: string;
    whatsappUrl: string | null;
    documentToken?: string | undefined;
  } | null>(null);

  // Paystack return verification
  const [verifiedReceipt, setVerifiedReceipt] = useState<VerifiedReceiptState | null>(null);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const ref = params.get("reference") || params.get("trxref");
    if (!ref) return;

    fetch(`/api/payments/verify?reference=${encodeURIComponent(ref)}`)
      .then((res) => res.json())
      .then((json: VerifiedReceiptState) => {
        setVerifiedReceipt(json);
      })
      .catch(() => {
        setVerifiedReceipt({
          status: "error",
          error: "Could not verify Paystack transaction right now.",
        });
      });
  }, []);

  const selectedArea = useMemo(
    () => deliveryAreas.find((a) => a.id === deliveryAreaId) ?? null,
    [deliveryAreas, deliveryAreaId],
  );
  const deliveryFee =
    deliveryMethod === "pickup" ? 0 : selectedArea ? Math.max(0, selectedArea.fee) : 0;
  const orderTotal = bagSubtotal + deliveryFee;

  const waBaseUrl = store.whatsappPhone
    ? `https://wa.me/${store.whatsappPhone}?text=${encodeURIComponent(
        `Hello ${store.businessName}, I am browsing your store (${store.officialDomain}) and have a quick question.`,
      )}`
    : null;

  const todayHours = getTodayStoreStatus(store.hours);
  const hasLogo = Boolean(store.logoUrl && isSafeHttpOrLocalUrl(store.logoUrl));

  async function submitCheckout(paymentMethod: "paystack" | "whatsapp") {
    if (cartItems.length === 0) return;
    setCheckoutErr("");

    if (!customerName.trim()) {
      setCheckoutErr("Enter your full name.");
      return;
    }
    if (!customerPhone.trim()) {
      setCheckoutErr("Enter your phone or WhatsApp number.");
      return;
    }
    if (deliveryMethod === "delivery" && !deliveryAddress.trim()) {
      setCheckoutErr("Enter your street address or closest landmark.");
      return;
    }

    setSubmittingMethod(paymentMethod);
    try {
      const effectiveAddress =
        deliveryMethod === "pickup"
          ? deliveryAddress.trim() || "Customer pickup at store"
          : deliveryAddress.trim();

      const res = await fetch(`/api/storefront/${encodeURIComponent(store.slug)}/order`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          customerName: customerName.trim(),
          customerPhone: customerPhone.trim(),
          customerEmail: customerEmail.trim(),
          deliveryMethod,
          ...(deliveryMethod === "delivery" && deliveryAreaId ? { deliveryAreaId } : {}),
          deliveryAddress: effectiveAddress,
          note: note.trim(),
          paymentMethod,
          items: cartItems.map((c) => ({
            productId: c.productId,
            ...(c.variantId ? { variantId: c.variantId } : {}),
            ...(c.variantTitle ? { variantTitle: c.variantTitle } : {}),
            quantity: c.quantity,
          })),
        }),
      });
      const json = (await res.json()) as {
        error?: string;
        paymentUrl?: string | null;
        whatsappUrl?: string | null;
        documentToken?: string;
        order?: {
          orderNumber: number;
          itemsSummary: string;
          total: number;
          reference: string;
        };
      };

      if (!res.ok) {
        setCheckoutErr(json.error || "Could not complete checkout.");
        return;
      }

      if (paymentMethod === "paystack" && json.paymentUrl) {
        onClearCart();
        window.location.assign(json.paymentUrl);
        return;
      }

      if (json.order) {
        setPlacedOrder({
          orderNumber: json.order.orderNumber,
          itemsSummary: json.order.itemsSummary,
          total: json.order.total,
          reference: json.order.reference,
          whatsappUrl: json.whatsappUrl ?? null,
          documentToken: json.documentToken,
        });
        onClearCart();
      }
    } catch {
      setCheckoutErr("Network error while placing order. Please try again.");
    } finally {
      setSubmittingMethod(null);
    }
  }

  return (
    <div className="flex min-h-screen flex-col bg-[#FAFDFB] text-[#0E1B16]">
      {/* Sticky Minimal Storefront Header */}
      <header className="sticky top-0 z-30 border-b border-[#DCE6E0] bg-white/95 backdrop-blur-sm">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-3 px-4 sm:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <Link to="/shop/$slug" params={{ slug }} className="flex min-w-0 items-center gap-2.5">
              {hasLogo ? (
                <img
                  src={store.logoUrl}
                  alt={store.businessName}
                  className="h-9 w-9 shrink-0 rounded-lg border border-[#DCE6E0] object-cover"
                />
              ) : (
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#08392C] font-['Space_Grotesk',sans-serif] text-base font-bold text-white">
                  {store.businessName.charAt(0).toUpperCase()}
                </div>
              )}
              <div className="min-w-0">
                <span className="block truncate font-['Space_Grotesk',sans-serif] text-base font-bold tracking-tight text-[#0E1B16] sm:text-lg">
                  {store.businessName}
                </span>
                <span className="hidden truncate text-[11px] font-medium text-[#4B5B54] sm:block">
                  {store.officialDomain}
                </span>
              </div>
            </Link>
          </div>

          <nav aria-label="Storefront pages" className="flex items-center gap-1 sm:gap-2">
            <Link
              to="/shop/$slug"
              params={{ slug }}
              className={`inline-flex min-h-[38px] items-center rounded-lg px-2.5 text-xs sm:px-3 sm:text-sm font-semibold transition-colors ${
                activeNav === "home"
                  ? "bg-[#E5F2EC] text-[#08392C]"
                  : "text-[#4B5B54] hover:bg-[#F4F8F6] hover:text-[#0E1B16]"
              }`}
            >
              Home
            </Link>
            <Link
              to="/shop/$slug/products"
              params={{ slug }}
              className={`inline-flex min-h-[38px] items-center rounded-lg px-2.5 text-xs sm:px-3 sm:text-sm font-semibold transition-colors ${
                activeNav === "products" || activeNav === "detail"
                  ? "bg-[#E5F2EC] text-[#08392C]"
                  : "text-[#4B5B54] hover:bg-[#F4F8F6] hover:text-[#0E1B16]"
              }`}
            >
              Products
            </Link>
          </nav>

          <div className="flex shrink-0 items-center gap-2">
            {waBaseUrl && (
              <a
                href={waBaseUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="hidden sm:inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#DCE6E0] bg-white px-3 text-xs font-semibold text-[#0E1B16] hover:bg-[#F4F8F6]"
              >
                <MessageCircle className="h-3.5 w-3.5 text-[#0B7A5A]" aria-hidden="true" />
                <span>Chat</span>
              </a>
            )}
            <button
              type="button"
              onClick={() => setBagOpen(true)}
              className="inline-flex min-h-[38px] items-center gap-2 rounded-lg bg-[#0B7A5A] px-3.5 text-xs sm:text-sm font-semibold text-white transition-colors hover:bg-[#08614A] tabular-nums"
              aria-label={`Open shopping bag, ${bagCount} items`}
            >
              <ShoppingBag className="h-4 w-4" aria-hidden="true" />
              <span>Bag</span>
              <span className="rounded bg-[#08392C] px-1.5 py-0.5 text-[11px] font-bold">
                {bagCount}
              </span>
            </button>
          </div>
        </div>
      </header>

      {/* Paystack Return Payment Verification Receipt Banner */}
      {verifiedReceipt && (
        <div className="mx-auto mt-5 w-full max-w-6xl px-4 sm:px-6">
          <div
            role="status"
            className={`rounded-xl border p-4 sm:p-5 ${
              verifiedReceipt.status === "paid"
                ? "border-[#9FD0BD] bg-[#E5F2EC] text-[#08392C]"
                : "border-[#F4B63F] bg-[#FFF8E6] text-[#664100]"
            }`}
          >
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="flex items-start gap-3">
                <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
                <div>
                  <p className="font-['Space_Grotesk',sans-serif] text-base font-bold">
                    {verifiedReceipt.status === "paid"
                      ? `Payment confirmed${verifiedReceipt.order ? ` for Order #${verifiedReceipt.order.orderNumber}` : ""}`
                      : verifiedReceipt.error || "Payment is awaiting confirmation from Paystack."}
                  </p>
                  {verifiedReceipt.order && (
                    <p className="mt-1 text-sm tabular-nums">
                      {verifiedReceipt.order.itemsSummary} ·{" "}
                      <b>{formatNaira(verifiedReceipt.order.total)}</b> (Ref:{" "}
                      {verifiedReceipt.order.reference})
                    </p>
                  )}
                  <div className="mt-3 flex flex-wrap gap-2">
                    {verifiedReceipt.receiptPath && verifiedReceipt.status === "paid" && (
                      <a
                        href={verifiedReceipt.receiptPath}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-[#08392C] px-3.5 text-xs font-semibold text-white hover:bg-[#0B7A5A]"
                      >
                        <ReceiptText className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>View official receipt</span>
                      </a>
                    )}
                    {verifiedReceipt.invoicePath && verifiedReceipt.status !== "paid" && (
                      <a
                        href={verifiedReceipt.invoicePath}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#08392C]/30 bg-white px-3.5 text-xs font-semibold text-[#08392C]"
                      >
                        <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>View invoice</span>
                      </a>
                    )}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setVerifiedReceipt(null)}
                className="inline-flex min-h-[36px] items-center rounded-lg border border-current/20 px-3 text-xs font-semibold"
              >
                Dismiss
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Main Content */}
      <div className="flex-1">{children}</div>

      {/* Storefront Footer */}
      <footer className="mt-14 border-t border-[#DCE6E0] bg-white">
        <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6">
          <div className="grid grid-cols-1 gap-6 sm:grid-cols-3">
            <div>
              <p className="font-['Space_Grotesk',sans-serif] text-base font-bold text-[#0E1B16]">
                {store.businessName}
              </p>
              {store.tagline && (
                <p className="mt-1 text-xs leading-relaxed text-[#4B5B54]">{store.tagline}</p>
              )}
              <p className="mt-2 text-xs font-semibold text-[#0B7A5A]">{store.officialDomain}</p>
            </div>

            <div className="space-y-1.5 text-xs text-[#4B5B54]">
              {store.city && (
                <p className="flex items-center gap-1.5">
                  <MapPin className="h-3.5 w-3.5 text-[#0B7A5A]" aria-hidden="true" />
                  <span>{store.city} · Ships across Nigeria</span>
                </p>
              )}
              {todayHours && (
                <p className="flex items-center gap-1.5">
                  <Clock className="h-3.5 w-3.5 text-[#0B7A5A]" aria-hidden="true" />
                  <span>{todayHours.label}</span>
                </p>
              )}
              {store.deliveryNote && <p className="text-[#4B5B54]">{store.deliveryNote}</p>}
            </div>

            <div className="flex flex-col items-start gap-2 sm:items-end">
              <div className="flex flex-wrap gap-2">
                <Link
                  to="/shop/$slug/products"
                  params={{ slug }}
                  className="inline-flex min-h-[36px] items-center rounded-lg border border-[#DCE6E0] px-3 text-xs font-semibold text-[#0E1B16] hover:bg-[#F4F8F6]"
                >
                  All products
                </Link>
                {waBaseUrl && (
                  <a
                    href={waBaseUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-[#E5F2EC] px-3 text-xs font-semibold text-[#08392C] hover:bg-[#D5EBE0]"
                  >
                    <MessageCircle className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>WhatsApp</span>
                  </a>
                )}
              </div>
              <p className="text-[11px] text-[#6B7B74]">
                Storefront powered by{" "}
                <Link to="/" className="font-semibold text-[#0B7A5A] hover:underline">
                  Oja
                </Link>
              </p>
            </div>
          </div>
        </div>
      </footer>

      {/* Slide-Over Bag & Checkout Drawer */}
      {bagOpen && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-[#0E1B16]/45 backdrop-blur-[1px]"
          onClick={() => setBagOpen(false)}
        >
          <aside
            role="dialog"
            aria-modal="true"
            aria-label="Shopping bag and checkout"
            onClick={(e) => e.stopPropagation()}
            className="flex h-full w-full max-w-md flex-col bg-white shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-[#E5ECE8] px-5 py-4">
              <h2 className="font-['Space_Grotesk',sans-serif] text-lg font-bold">
                {placedOrder ? `Order #${placedOrder.orderNumber}` : `Your bag (${bagCount})`}
              </h2>
              <button
                type="button"
                aria-label="Close bag"
                onClick={() => setBagOpen(false)}
                className="inline-flex h-10 w-10 items-center justify-center rounded-lg text-[#4B5B54] hover:bg-[#F1F7F4]"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto px-5 py-5">
              {placedOrder ? (
                <div className="space-y-4">
                  <div className="rounded-xl border border-[#9FD0BD] bg-[#E5F2EC] p-4 text-[#08392C]">
                    <div className="flex items-center gap-2 font-['Space_Grotesk',sans-serif] text-base font-bold">
                      <PackageCheck className="h-5 w-5" aria-hidden="true" />
                      <span>Order #{placedOrder.orderNumber} saved</span>
                    </div>
                    <p className="mt-1.5 text-sm leading-relaxed">
                      {placedOrder.itemsSummary} ·{" "}
                      <b className="tabular-nums">{formatNaira(placedOrder.total)}</b>
                    </p>
                    <p className="mt-1 text-xs">Ref: {placedOrder.reference}</p>
                  </div>

                  {placedOrder.documentToken && (
                    <a
                      href={`/doc/${encodeURIComponent(placedOrder.documentToken)}?type=invoice`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-[#0B7A5A] bg-white px-4 text-sm font-semibold text-[#0B7A5A] hover:bg-[#F1F7F4]"
                    >
                      <FileText className="h-4 w-4" aria-hidden="true" />
                      <span>Open invoice</span>
                    </a>
                  )}

                  {placedOrder.whatsappUrl && (
                    <a
                      href={placedOrder.whatsappUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-[#0B7A5A] px-4 text-sm font-semibold text-white hover:bg-[#08614A]"
                    >
                      <MessageCircle className="h-4 w-4" aria-hidden="true" />
                      <span>Send order on WhatsApp</span>
                    </a>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      setPlacedOrder(null);
                      setBagOpen(false);
                    }}
                    className="flex min-h-[44px] w-full items-center justify-center rounded-xl border border-[#DCE6E0] px-4 text-sm font-semibold text-[#0E1B16] hover:bg-[#F6FAF8]"
                  >
                    Continue shopping
                  </button>
                </div>
              ) : cartItems.length === 0 ? (
                <div className="py-12 text-center">
                  <ShoppingBag className="mx-auto h-10 w-10 text-[#9FB3AA]" aria-hidden="true" />
                  <p className="mt-3 font-['Space_Grotesk',sans-serif] text-base font-bold text-[#0E1B16]">
                    Your bag is empty
                  </p>
                  <p className="mt-1 text-sm text-[#4B5B54]">
                    Browse our products and add what you want to buy.
                  </p>
                  <Link
                    to="/shop/$slug/products"
                    params={{ slug }}
                    onClick={() => setBagOpen(false)}
                    className="mt-5 inline-flex min-h-[42px] items-center justify-center rounded-xl bg-[#0B7A5A] px-5 text-sm font-semibold text-white hover:bg-[#08614A]"
                  >
                    Browse products
                  </Link>
                </div>
              ) : (
                <div className="space-y-5">
                  {/* Bag Line Items */}
                  <div className="divide-y divide-[#EEF3F0] rounded-xl border border-[#DCE6E0]">
                    {cartItems.map((line) => (
                      <div key={line.lineKey} className="flex items-start gap-3 p-3.5">
                        {line.imageUrl && isSafeHttpOrLocalUrl(line.imageUrl) ? (
                          <img
                            src={line.imageUrl}
                            alt={line.name}
                            className="h-14 w-14 shrink-0 rounded-lg border border-[#DCE6E0] object-cover"
                          />
                        ) : (
                          <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-lg border border-[#DCE6E0] bg-[#F4F8F6]">
                            <ShoppingBag className="h-5 w-5 text-[#7C8F86]" aria-hidden="true" />
                          </div>
                        )}
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-semibold text-[#0E1B16] line-clamp-1">
                            {line.name}
                          </p>
                          {line.variantTitle && (
                            <p className="mt-0.5 text-xs font-medium text-[#0B7A5A]">
                              {line.variantTitle}
                            </p>
                          )}
                          <p className="mt-0.5 text-xs text-[#4B5B54] tabular-nums">
                            {formatNaira(line.unitPrice)} × {line.quantity} ={" "}
                            <b className="text-[#0E1B16]">
                              {formatNaira(line.unitPrice * line.quantity)}
                            </b>
                          </p>
                          <div className="mt-2 flex items-center gap-2">
                            <button
                              type="button"
                              aria-label={`Decrease quantity for ${line.name}`}
                              onClick={() => onUpdateQuantity(line.lineKey, -1)}
                              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#DCE6E0] text-[#0E1B16] hover:bg-[#F6FAF8]"
                            >
                              <Minus className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                            <span className="min-w-[20px] text-center text-xs font-bold tabular-nums">
                              {line.quantity}
                            </span>
                            <button
                              type="button"
                              aria-label={`Increase quantity for ${line.name}`}
                              onClick={() => onUpdateQuantity(line.lineKey, 1)}
                              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#DCE6E0] text-[#0E1B16] hover:bg-[#F6FAF8]"
                            >
                              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              aria-label={`Remove ${line.name}`}
                              onClick={() => onRemoveLine(line.lineKey)}
                              className="ml-auto inline-flex h-8 w-8 items-center justify-center rounded-lg text-[#6B7B74] hover:bg-[#FEF3F2] hover:text-[#B42318]"
                            >
                              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Delivery Method & Zone Selector */}
                  <div className="space-y-3 rounded-xl border border-[#DCE6E0] bg-[#FAFDFB] p-3.5">
                    <p className="text-xs font-bold uppercase tracking-wider text-[#4B5B54]">
                      Fulfillment &amp; Delivery
                    </p>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => setDeliveryMethod("delivery")}
                        className={`min-h-[40px] rounded-lg border px-3 text-xs font-semibold transition-colors ${
                          deliveryMethod === "delivery"
                            ? "border-[#0B7A5A] bg-[#E5F2EC] text-[#08392C]"
                            : "border-[#DCE6E0] bg-white text-[#4B5B54]"
                        }`}
                      >
                        Delivery
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeliveryMethod("pickup")}
                        className={`min-h-[40px] rounded-lg border px-3 text-xs font-semibold transition-colors ${
                          deliveryMethod === "pickup"
                            ? "border-[#0B7A5A] bg-[#E5F2EC] text-[#08392C]"
                            : "border-[#DCE6E0] bg-white text-[#4B5B54]"
                        }`}
                      >
                        Store pickup (₦0)
                      </button>
                    </div>

                    {deliveryMethod === "delivery" && deliveryAreas.length > 0 && (
                      <label className="flex flex-col gap-1 text-xs font-semibold text-[#0E1B16]">
                        <span>Delivery zone</span>
                        <select
                          value={deliveryAreaId}
                          onChange={(e) => setDeliveryAreaId(e.target.value)}
                          className="min-h-[42px] rounded-lg border border-[#7C8F86] bg-white px-3 text-xs sm:text-sm font-medium text-[#0E1B16] focus:border-[#0B7A5A] focus:outline-none"
                        >
                          {deliveryAreas.map((area) => (
                            <option key={area.id} value={area.id}>
                              {area.zone} — {formatNaira(area.fee)} ({area.eta})
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                  </div>

                  {/* Customer Contact & Address Fields */}
                  <div className="space-y-3 border-t border-[#E5ECE8] pt-4">
                    <label className="flex flex-col gap-1 text-xs font-semibold text-[#0E1B16]">
                      <span>Full name *</span>
                      <input
                        type="text"
                        value={customerName}
                        onChange={(e) => setCustomerName(e.target.value)}
                        placeholder="e.g. Amina Bello"
                        className="min-h-[42px] rounded-lg border border-[#7C8F86] bg-white px-3 text-sm text-[#0E1B16] focus:border-[#0B7A5A] focus:outline-none"
                      />
                    </label>
                    <label className="flex flex-col gap-1 text-xs font-semibold text-[#0E1B16]">
                      <span>Phone / WhatsApp *</span>
                      <input
                        type="tel"
                        value={customerPhone}
                        onChange={(e) => setCustomerPhone(e.target.value)}
                        placeholder="e.g. 0803 123 4567"
                        className="min-h-[42px] rounded-lg border border-[#7C8F86] bg-white px-3 text-sm text-[#0E1B16] focus:border-[#0B7A5A] focus:outline-none"
                      />
                    </label>
                    <label className="flex flex-col gap-1 text-xs font-semibold text-[#0E1B16]">
                      <span>Email (for Paystack receipt)</span>
                      <input
                        type="email"
                        value={customerEmail}
                        onChange={(e) => setCustomerEmail(e.target.value)}
                        placeholder="you@example.com"
                        className="min-h-[42px] rounded-lg border border-[#7C8F86] bg-white px-3 text-sm text-[#0E1B16] focus:border-[#0B7A5A] focus:outline-none"
                      />
                    </label>
                    <label className="flex flex-col gap-1 text-xs font-semibold text-[#0E1B16]">
                      <span>
                        {deliveryMethod === "pickup"
                          ? "Preferred pickup time (optional)"
                          : "Delivery street address & landmark *"}
                      </span>
                      <input
                        type="text"
                        value={deliveryAddress}
                        onChange={(e) => setDeliveryAddress(e.target.value)}
                        placeholder={
                          deliveryMethod === "pickup"
                            ? "e.g. Tomorrow around 2pm"
                            : "e.g. 14 Admiralty Way, Lekki Phase 1"
                        }
                        className="min-h-[42px] rounded-lg border border-[#7C8F86] bg-white px-3 text-sm text-[#0E1B16] focus:border-[#0B7A5A] focus:outline-none"
                      />
                    </label>
                    <label className="flex flex-col gap-1 text-xs font-semibold text-[#0E1B16]">
                      <span>Note (optional)</span>
                      <input
                        type="text"
                        value={note}
                        onChange={(e) => setNote(e.target.value)}
                        placeholder="Color request, gate code, gift message..."
                        className="min-h-[42px] rounded-lg border border-[#7C8F86] bg-white px-3 text-sm text-[#0E1B16] focus:border-[#0B7A5A] focus:outline-none"
                      />
                    </label>
                  </div>

                  {checkoutErr && (
                    <p role="alert" className="text-xs font-medium text-[#B42318]">
                      {checkoutErr}
                    </p>
                  )}

                  {/* Order Summary & Actions */}
                  <div className="space-y-2.5 border-t border-[#E5ECE8] pt-4">
                    <div className="flex items-center justify-between text-xs text-[#4B5B54] tabular-nums">
                      <span>Items subtotal</span>
                      <span className="font-semibold text-[#0E1B16]">
                        {formatNaira(bagSubtotal)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between text-xs text-[#4B5B54] tabular-nums">
                      <span>
                        {deliveryMethod === "pickup"
                          ? "Store pickup"
                          : selectedArea
                            ? `Delivery (${selectedArea.zone})`
                            : "Delivery fee"}
                      </span>
                      <span className="font-semibold text-[#0E1B16]">
                        {deliveryMethod === "pickup"
                          ? "₦0"
                          : selectedArea
                            ? formatNaira(deliveryFee)
                            : "Confirmed at dispatch"}
                      </span>
                    </div>
                    <div className="flex items-center justify-between border-t border-[#EEF3F0] pt-2 text-base font-bold text-[#0E1B16] tabular-nums">
                      <span>Total</span>
                      <span>{formatNaira(orderTotal)}</span>
                    </div>

                    {store.paystackConfigured && orderTotal > 0 && (
                      <button
                        type="button"
                        disabled={submittingMethod !== null}
                        onClick={() => void submitCheckout("paystack")}
                        className="mt-2 flex min-h-[46px] w-full items-center justify-center rounded-xl bg-[#0B7A5A] px-4 text-sm font-semibold text-white transition-colors hover:bg-[#08614A] disabled:opacity-60"
                      >
                        {submittingMethod === "paystack"
                          ? "Starting Paystack…"
                          : `Pay ${formatNaira(orderTotal)} with Paystack`}
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={submittingMethod !== null}
                      onClick={() => void submitCheckout("whatsapp")}
                      className="flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl border border-[#0B7A5A] bg-white px-4 text-sm font-semibold text-[#0B7A5A] transition-colors hover:bg-[#F1F7F4] disabled:opacity-60"
                    >
                      <MessageCircle className="h-4 w-4" aria-hidden="true" />
                      <span>
                        {submittingMethod === "whatsapp" ? "Sending order…" : "Order via WhatsApp"}
                      </span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}
