import { type ReactNode, useEffect, useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import {
  BadgeCheck,
  Check,
  CheckCircle2,
  Clock,
  FileText,
  Film,
  Mail,
  MapPin,
  MessageCircle,
  Minus,
  PackageCheck,
  Phone,
  Plus,
  ReceiptText,
  ShieldCheck,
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
  buildSafeSocialProfileUrl,
  extractStoreSlugFromHost,
  formatNaira,
  getStorefrontBaseDomain,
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

// eslint-disable-next-line react-refresh/only-export-components
export function usePublicStorefrontQuery(slug: string) {
  return useQuery({
    queryKey: ["publicStorefront", slug.toLowerCase().trim()],
    queryFn: async () => {
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token;
      const res = await fetch(`/api/storefront/${encodeURIComponent(slug.toLowerCase().trim())}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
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
    <div className="min-h-screen bg-[#FAFAF9] px-4 py-8 text-[#111815]">
      <div className="mx-auto max-w-6xl space-y-8">
        <div className="h-14 animate-pulse rounded-lg bg-[#ECEEED]" />
        <div className="grid grid-cols-1 gap-8 lg:grid-cols-12">
          <div className="h-72 animate-pulse rounded-xl bg-[#ECEEED] lg:col-span-6" />
          <div className="h-96 animate-pulse rounded-2xl bg-[#ECEEED] lg:col-span-6" />
        </div>
        <div className="grid grid-cols-2 gap-6 md:grid-cols-3">
          {[1, 2, 3].map((n) => (
            <div key={n} className="h-72 animate-pulse rounded-xl bg-[#ECEEED]" />
          ))}
        </div>
      </div>
    </div>
  );
}

export function StorefrontNotFoundScreen({ message }: { message?: string | undefined }) {
  const onSubdomain =
    typeof window !== "undefined" && Boolean(extractStoreSlugFromHost(window.location.hostname));
  return (
    <div className="flex min-h-screen items-center justify-center bg-[#FAFAF9] px-4 text-[#111815]">
      <div className="w-full max-w-md rounded-2xl border border-[#E5E8E6] bg-white p-8 text-center">
        <p className="font-['Fraunces',serif] text-2xl font-semibold tracking-tight text-[#111815]">
          Shop not live yet
        </p>
        <p className="mt-2.5 text-sm leading-relaxed text-[#53605A]">
          {message || "This storefront has not been published yet or the address may have changed."}
        </p>
        <div className="mt-6 flex justify-center">
          {onSubdomain ? (
            <a
              href={`https://${getStorefrontBaseDomain()}`}
              className="inline-flex min-h-[44px] items-center justify-center rounded-lg bg-[#0B5D46] px-6 text-sm font-medium text-white transition-colors hover:bg-[#084735]"
            >
              Back to selliboo
            </a>
          ) : (
            <Link
              to="/"
              className="inline-flex min-h-[44px] items-center justify-center rounded-lg bg-[#0B5D46] px-6 text-sm font-medium text-white transition-colors hover:bg-[#084735]"
            >
              Back to selliboo
            </Link>
          )}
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
    <article className="group flex flex-col transition-transform duration-200 hover:-translate-y-0.5">
      <Link
        to="/shop/$slug/products/$productId"
        params={{ slug, productId: product.id }}
        className="relative block aspect-[4/3] w-full cursor-pointer overflow-hidden rounded-xl bg-[#F2F3F2]"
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
              outOfStock ? "opacity-55 grayscale-[30%]" : ""
            }`}
          />
        ) : (
          <div className="flex h-full w-full flex-col items-center justify-center gap-2 bg-[#EFF2F0] p-4 text-center">
            <ShoppingBag className="h-7 w-7 text-[#53605A]/45" aria-hidden="true" />
            <span className="text-xs font-medium text-[#53605A]">
              {product.category || "In catalog"}
            </span>
          </div>
        )}

        {outOfStock ? (
          <span className="absolute left-2.5 top-2.5 rounded-md bg-white/95 px-2 py-0.5 text-[11px] font-semibold text-[#B42318]">
            Sold out
          </span>
        ) : hasVideo ? (
          <span className="absolute left-2.5 top-2.5 inline-flex items-center gap-1 rounded-md bg-[#111815]/80 px-2 py-0.5 text-[11px] font-medium text-white backdrop-blur-[2px]">
            <Film className="h-3 w-3" aria-hidden="true" />
            <span>Video</span>
          </span>
        ) : null}
      </Link>

      <div className="flex flex-1 flex-col pt-3.5">
        {product.category && (
          <p className="truncate text-[11px] font-medium uppercase tracking-[0.08em] text-[#64706A]">
            {product.category}
          </p>
        )}

        <Link
          to="/shop/$slug/products/$productId"
          params={{ slug, productId: product.id }}
          className="mt-1 block cursor-pointer"
        >
          <h3 className="line-clamp-1 font-['Plus_Jakarta_Sans',sans-serif] text-[15px] font-semibold leading-snug text-[#111815] transition-colors group-hover:text-[#0B5D46] sm:text-base">
            {product.name}
          </h3>
        </Link>

        <div className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-[15px] tabular-nums">
          <span className="font-semibold text-[#111815]">{priceText}</span>
          {compareAt !== null && (
            <span className="text-xs text-[#79847E] line-through">{formatNaira(compareAt)}</span>
          )}
          {hasVariants && (
            <span className="text-xs font-normal text-[#64706A]">
              · {product.variants?.length} options
            </span>
          )}
          {!hasVariants &&
            typeof product.stockCount === "number" &&
            !outOfStock &&
            product.stockCount <= 5 && (
              <span className="text-xs font-medium text-[#8A5300]">
                · {product.stockCount} left
              </span>
            )}
        </div>

        {addWarning && (
          <p className="mt-1.5 text-[11px] font-medium text-[#B42318]">{addWarning}</p>
        )}

        <div className="mt-auto pt-3">
          {hasVariants ? (
            <Link
              to="/shop/$slug/products/$productId"
              params={{ slug, productId: product.id }}
              className="inline-flex min-h-[40px] w-full cursor-pointer items-center justify-center rounded-lg border border-[#D8DFDB] bg-white px-3 text-xs font-semibold text-[#111815] transition-colors hover:border-[#0B5D46] hover:text-[#0B5D46] sm:text-sm"
            >
              {outOfStock ? "View details" : "Choose options"}
            </Link>
          ) : (
            <div className="flex items-center gap-2">
              <Link
                to="/shop/$slug/products/$productId"
                params={{ slug, productId: product.id }}
                className="inline-flex min-h-[40px] flex-1 cursor-pointer items-center justify-center rounded-lg border border-[#D8DFDB] bg-white px-3 text-xs font-semibold text-[#111815] transition-colors hover:border-[#111815]"
              >
                View
              </Link>
              <button
                type="button"
                disabled={outOfStock}
                onClick={handleAddClick}
                className={`inline-flex min-h-[40px] flex-1 cursor-pointer items-center justify-center gap-1 rounded-lg px-3 text-xs font-semibold transition-colors disabled:cursor-not-allowed disabled:bg-[#E5E8E6] disabled:text-[#79847E] ${
                  justAdded
                    ? "bg-[#111815] text-white"
                    : "bg-[#0B5D46] text-white hover:bg-[#084735]"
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
                    <span>Add to bag</span>
                  </>
                )}
              </button>
            </div>
          )}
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
  const identityTrust = store.trust?.identity;
  const paymentTrust = store.trust?.paymentTrust;
  const dispatchTrust = store.trust?.dispatchPolicy;
  const returnsTrust = store.trust?.returnsPolicy;
  const socialLinks = identityTrust
    ? [
        {
          label: "Instagram",
          url: buildSafeSocialProfileUrl("instagram", identityTrust.instagramHandle),
        },
        {
          label: "Facebook",
          url: buildSafeSocialProfileUrl("facebook", identityTrust.facebookHandle),
        },
        {
          label: "TikTok",
          url: buildSafeSocialProfileUrl("tiktok", identityTrust.tiktokHandle),
        },
      ].filter((s): s is { label: string; url: string } => Boolean(s.url))
    : [];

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
    <div className="flex min-h-screen flex-col bg-[#FAFAF9] font-['Plus_Jakarta_Sans',system-ui,sans-serif] text-[#111815]">
      {/* Architectural 3-Zone Top Navigation */}
      <header className="sticky top-0 z-30 border-b border-[#E5E8E6] bg-white/95 backdrop-blur-sm">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-8 px-4 sm:h-[72px] sm:px-6">
          {/* Zone 1: Clean single-line brand wordmark */}
          <Link
            to="/shop/$slug"
            params={{ slug }}
            className="flex min-w-0 shrink-0 items-center gap-2.5 whitespace-nowrap"
          >
            {hasLogo && (
              <img
                src={store.logoUrl}
                alt={store.businessName}
                className="h-8 w-8 shrink-0 rounded-full border border-[#E5E8E6] object-cover"
              />
            )}
            <span className="truncate font-['Fraunces',serif] text-xl font-semibold tracking-tight text-[#111815] sm:text-[22px]">
              {store.businessName}
            </span>
          </Link>

          {/* Zone 2: Clean typographic navigation links */}
          <nav
            aria-label="Storefront pages"
            className="flex items-center gap-5 text-sm font-medium text-[#53605A] sm:gap-7"
          >
            <Link
              to="/shop/$slug"
              params={{ slug }}
              className={`shrink-0 whitespace-nowrap border-b-2 py-1 transition-colors ${
                activeNav === "home"
                  ? "border-[#0B5D46] font-semibold text-[#111815]"
                  : "border-transparent hover:text-[#111815]"
              }`}
            >
              Home
            </Link>
            <Link
              to="/shop/$slug/products"
              params={{ slug }}
              className={`shrink-0 whitespace-nowrap border-b-2 py-1 transition-colors ${
                activeNav === "products" || activeNav === "detail"
                  ? "border-[#0B5D46] font-semibold text-[#111815]"
                  : "border-transparent hover:text-[#111815]"
              }`}
            >
              Products
            </Link>
            {waBaseUrl && (
              <a
                href={waBaseUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="hidden shrink-0 whitespace-nowrap border-b-2 border-transparent py-1 transition-colors hover:text-[#111815] sm:inline-block"
              >
                WhatsApp
              </a>
            )}
          </nav>

          {/* Zone 3: Single primary Bag action */}
          <div className="flex shrink-0 items-center">
            <button
              type="button"
              onClick={() => setBagOpen(true)}
              className="inline-flex min-h-[40px] cursor-pointer items-center gap-2 whitespace-nowrap rounded-lg bg-[#111815] px-4 text-xs font-semibold text-white transition-colors hover:bg-[#0B5D46] tabular-nums sm:text-sm"
              aria-label={`Open shopping bag, ${bagCount} items`}
            >
              <ShoppingBag className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Bag ({bagCount})</span>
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
                ? "border-[#B6D9CC] bg-[#EEF7F3] text-[#08392C]"
                : "border-[#F4B63F] bg-[#FFF8E6] text-[#664100]"
            }`}
          >
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="flex items-start gap-3">
                <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
                <div>
                  <p className="text-base font-semibold">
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
                        className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-[#08392C] px-3.5 text-xs font-semibold text-white hover:bg-[#0B5D46]"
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
                className="inline-flex min-h-[36px] cursor-pointer items-center rounded-lg border border-current/20 px-3 text-xs font-semibold"
              >
                Dismiss
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Main Content */}
      <div className="flex-1">{children}</div>

      {/* Quiet Architectural Footer */}
      <footer className="mt-20 border-t border-[#E5E8E6] bg-white">
        <div className="mx-auto max-w-6xl px-4 py-10 sm:px-6 sm:py-12">
          <div className="grid grid-cols-1 gap-8 sm:grid-cols-3">
            <div>
              <p className="font-['Fraunces',serif] text-xl font-semibold text-[#111815]">
                {store.businessName}
              </p>
              {store.tagline && (
                <p className="mt-1.5 max-w-xs text-sm leading-relaxed text-[#53605A]">
                  {store.tagline}
                </p>
              )}
              <p className="mt-2.5 text-xs font-semibold text-[#0B5D46]">{store.officialDomain}</p>
              {(identityTrust?.registrationLabel || identityTrust?.operatingSince) && (
                <p className="mt-2 flex items-center gap-1.5 text-xs text-[#53605A]">
                  <BadgeCheck className="h-3.5 w-3.5 shrink-0 text-[#0B5D46]" aria-hidden="true" />
                  <span>
                    {[identityTrust.registrationLabel, identityTrust.operatingSince]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </p>
              )}
            </div>

            <div className="space-y-2 text-xs text-[#53605A]">
              {(identityTrust?.physicalAddress || store.city) && (
                <p className="flex items-start gap-2">
                  <MapPin
                    className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#0B5D46]"
                    aria-hidden="true"
                  />
                  <span>
                    {identityTrust?.physicalAddress || `${store.city} · Ships across Nigeria`}
                  </span>
                </p>
              )}
              {(identityTrust?.pickupHours || todayHours) && (
                <p className="flex items-start gap-2">
                  <Clock
                    className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#0B5D46]"
                    aria-hidden="true"
                  />
                  <span>{identityTrust?.pickupHours || todayHours?.label}</span>
                </p>
              )}
              {identityTrust?.supportPhone && (
                <p className="flex items-center gap-2 tabular-nums">
                  <Phone className="h-3.5 w-3.5 shrink-0 text-[#0B5D46]" aria-hidden="true" />
                  <span>{identityTrust.supportPhone}</span>
                </p>
              )}
              {identityTrust?.supportEmail && (
                <p className="flex items-center gap-2">
                  <Mail className="h-3.5 w-3.5 shrink-0 text-[#0B5D46]" aria-hidden="true" />
                  <span>{identityTrust.supportEmail}</span>
                </p>
              )}
              {identityTrust?.responseTime && (
                <p className="text-[#4A5550]">{identityTrust.responseTime}</p>
              )}
              {store.deliveryNote && <p>{store.deliveryNote}</p>}
            </div>

            <div className="flex flex-col items-start gap-3 sm:items-end">
              <div className="flex flex-wrap gap-3 text-sm font-medium text-[#111815]">
                <Link
                  to="/shop/$slug"
                  params={{ slug }}
                  className="hover:text-[#0B5D46] hover:underline"
                >
                  Home
                </Link>
                <span className="text-[#D8DFDB]" aria-hidden="true">
                  ·
                </span>
                <Link
                  to="/shop/$slug/products"
                  params={{ slug }}
                  className="hover:text-[#0B5D46] hover:underline"
                >
                  Products
                </Link>
                {waBaseUrl && (
                  <>
                    <span className="text-[#D8DFDB]" aria-hidden="true">
                      ·
                    </span>
                    <a
                      href={waBaseUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-[#0B5D46] hover:underline"
                    >
                      WhatsApp
                    </a>
                  </>
                )}
              </div>

              {socialLinks.length > 0 && (
                <div className="flex flex-wrap gap-3 text-xs font-medium text-[#53605A]">
                  {socialLinks.map((soc) => (
                    <a
                      key={soc.label}
                      href={soc.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="hover:text-[#0B5D46] hover:underline"
                    >
                      {soc.label}
                    </a>
                  ))}
                </div>
              )}

              <p className="text-xs text-[#79847E]">
                Storefront powered by{" "}
                <Link to="/" className="font-semibold text-[#111815] hover:underline">
                  selliboo
                </Link>
              </p>
            </div>
          </div>
        </div>
      </footer>

      {/* Slide-Over Bag & Checkout Drawer */}
      {bagOpen && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-[#111815]/45 backdrop-blur-[1px]"
          onClick={() => setBagOpen(false)}
        >
          <aside
            role="dialog"
            aria-modal="true"
            aria-label="Shopping bag and checkout"
            onClick={(e) => e.stopPropagation()}
            className="flex h-full w-full max-w-md flex-col bg-white shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-[#E5E8E6] px-5 py-4">
              <h2 className="font-['Fraunces',serif] text-xl font-semibold text-[#111815]">
                {placedOrder ? `Order #${placedOrder.orderNumber}` : `Your bag (${bagCount})`}
              </h2>
              <button
                type="button"
                aria-label="Close bag"
                onClick={() => setBagOpen(false)}
                className="inline-flex h-10 w-10 cursor-pointer items-center justify-center rounded-lg text-[#53605A] hover:bg-[#F3F5F4]"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto px-5 py-5">
              {placedOrder ? (
                <div className="space-y-4">
                  <div className="rounded-xl border border-[#B6D9CC] bg-[#EEF7F3] p-4 text-[#08392C]">
                    <div className="flex items-center gap-2 text-base font-semibold">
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
                      className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg border border-[#0B5D46] bg-white px-4 text-sm font-semibold text-[#0B5D46] hover:bg-[#F4F8F6]"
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
                      className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg bg-[#0B5D46] px-4 text-sm font-semibold text-white hover:bg-[#084735]"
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
                    className="flex min-h-[44px] w-full cursor-pointer items-center justify-center rounded-lg border border-[#D8DFDB] px-4 text-sm font-semibold text-[#111815] hover:bg-[#FAFAF9]"
                  >
                    Continue shopping
                  </button>
                </div>
              ) : cartItems.length === 0 ? (
                <div className="py-12 text-center">
                  <ShoppingBag className="mx-auto h-10 w-10 text-[#9DA9A3]" aria-hidden="true" />
                  <p className="mt-3 font-['Fraunces',serif] text-lg font-semibold text-[#111815]">
                    Your bag is empty
                  </p>
                  <p className="mt-1 text-sm text-[#53605A]">
                    Browse products and add items you want to order.
                  </p>
                  <Link
                    to="/shop/$slug/products"
                    params={{ slug }}
                    onClick={() => setBagOpen(false)}
                    className="mt-5 inline-flex min-h-[42px] items-center justify-center rounded-lg bg-[#0B5D46] px-5 text-sm font-semibold text-white hover:bg-[#084735]"
                  >
                    Browse products
                  </Link>
                </div>
              ) : (
                <div className="space-y-5">
                  {/* Bag Line Items */}
                  <div className="divide-y divide-[#EBEEEC] rounded-xl border border-[#E5E8E6]">
                    {cartItems.map((line) => (
                      <div key={line.lineKey} className="flex items-start gap-3 p-3.5">
                        {line.imageUrl && isSafeHttpOrLocalUrl(line.imageUrl) ? (
                          <img
                            src={line.imageUrl}
                            alt={line.name}
                            className="h-14 w-14 shrink-0 rounded-lg border border-[#E5E8E6] object-cover"
                          />
                        ) : (
                          <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-lg border border-[#E5E8E6] bg-[#F4F5F4]">
                            <ShoppingBag className="h-5 w-5 text-[#79847E]" aria-hidden="true" />
                          </div>
                        )}
                        <div className="min-w-0 flex-1">
                          <p className="line-clamp-1 text-sm font-semibold text-[#111815]">
                            {line.name}
                          </p>
                          {line.variantTitle && (
                            <p className="mt-0.5 text-xs font-medium text-[#0B5D46]">
                              {line.variantTitle}
                            </p>
                          )}
                          <p className="mt-0.5 text-xs text-[#53605A] tabular-nums">
                            {formatNaira(line.unitPrice)} × {line.quantity} ={" "}
                            <b className="text-[#111815]">
                              {formatNaira(line.unitPrice * line.quantity)}
                            </b>
                          </p>
                          <div className="mt-2 flex items-center gap-2">
                            <button
                              type="button"
                              aria-label={`Decrease quantity for ${line.name}`}
                              onClick={() => onUpdateQuantity(line.lineKey, -1)}
                              className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border border-[#D8DFDB] text-[#111815] hover:bg-[#F5F7F6]"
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
                              className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border border-[#D8DFDB] text-[#111815] hover:bg-[#F5F7F6]"
                            >
                              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              aria-label={`Remove ${line.name}`}
                              onClick={() => onRemoveLine(line.lineKey)}
                              className="ml-auto inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-[#79847E] hover:bg-[#FEF3F2] hover:text-[#B42318]"
                            >
                              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Delivery Method & Zone Selector */}
                  <div className="space-y-3 rounded-xl border border-[#E5E8E6] bg-[#FAFAF9] p-3.5">
                    <p className="text-xs font-semibold uppercase tracking-wider text-[#53605A]">
                      Fulfillment &amp; Delivery
                    </p>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => setDeliveryMethod("delivery")}
                        className={`min-h-[40px] cursor-pointer rounded-lg border px-3 text-xs font-semibold transition-colors ${
                          deliveryMethod === "delivery"
                            ? "border-[#0B5D46] bg-[#EEF7F3] text-[#08392C]"
                            : "border-[#D8DFDB] bg-white text-[#53605A]"
                        }`}
                      >
                        Delivery
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeliveryMethod("pickup")}
                        className={`min-h-[40px] cursor-pointer rounded-lg border px-3 text-xs font-semibold transition-colors ${
                          deliveryMethod === "pickup"
                            ? "border-[#0B5D46] bg-[#EEF7F3] text-[#08392C]"
                            : "border-[#D8DFDB] bg-white text-[#53605A]"
                        }`}
                      >
                        Store pickup (₦0)
                      </button>
                    </div>

                    {deliveryMethod === "delivery" && deliveryAreas.length > 0 && (
                      <label className="flex flex-col gap-1 text-xs font-semibold text-[#111815]">
                        <span>Delivery zone</span>
                        <select
                          value={deliveryAreaId}
                          onChange={(e) => setDeliveryAreaId(e.target.value)}
                          className="min-h-[42px] rounded-lg border border-[#B8C2BD] bg-white px-3 text-xs font-medium text-[#111815] focus:border-[#0B5D46] focus:outline-none sm:text-sm"
                        >
                          {deliveryAreas.map((area) => (
                            <option key={area.id} value={area.id}>
                              {area.zone} — {formatNaira(area.fee)} ({area.eta})
                            </option>
                          ))}
                        </select>
                      </label>
                    )}

                    {deliveryMethod === "pickup" &&
                      (identityTrust?.physicalAddress || identityTrust?.pickupHours) && (
                        <div className="space-y-1 border-t border-[#E5E8E6] pt-2.5 text-xs text-[#4A5550]">
                          {identityTrust.physicalAddress && (
                            <p className="font-semibold text-[#111815]">
                              Pickup: {identityTrust.physicalAddress}
                            </p>
                          )}
                          {identityTrust.pickupHours && <p>{identityTrust.pickupHours}</p>}
                        </div>
                      )}
                  </div>

                  {/* Customer Contact & Address Fields */}
                  <div className="space-y-3 border-t border-[#E5E8E6] pt-4">
                    <label className="flex flex-col gap-1 text-xs font-semibold text-[#111815]">
                      <span>Full name *</span>
                      <input
                        type="text"
                        value={customerName}
                        onChange={(e) => setCustomerName(e.target.value)}
                        placeholder="e.g. Amina Bello"
                        className="min-h-[42px] rounded-lg border border-[#B8C2BD] bg-white px-3 text-sm text-[#111815] focus:border-[#0B5D46] focus:outline-none"
                      />
                    </label>
                    <label className="flex flex-col gap-1 text-xs font-semibold text-[#111815]">
                      <span>Phone / WhatsApp *</span>
                      <input
                        type="tel"
                        value={customerPhone}
                        onChange={(e) => setCustomerPhone(e.target.value)}
                        placeholder="e.g. 0803 123 4567"
                        className="min-h-[42px] rounded-lg border border-[#B8C2BD] bg-white px-3 text-sm text-[#111815] focus:border-[#0B5D46] focus:outline-none"
                      />
                    </label>
                    <label className="flex flex-col gap-1 text-xs font-semibold text-[#111815]">
                      <span>Email (for Paystack receipt)</span>
                      <input
                        type="email"
                        value={customerEmail}
                        onChange={(e) => setCustomerEmail(e.target.value)}
                        placeholder="you@example.com"
                        className="min-h-[42px] rounded-lg border border-[#B8C2BD] bg-white px-3 text-sm text-[#111815] focus:border-[#0B5D46] focus:outline-none"
                      />
                    </label>
                    <label className="flex flex-col gap-1 text-xs font-semibold text-[#111815]">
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
                        className="min-h-[42px] rounded-lg border border-[#B8C2BD] bg-white px-3 text-sm text-[#111815] focus:border-[#0B5D46] focus:outline-none"
                      />
                    </label>
                    <label className="flex flex-col gap-1 text-xs font-semibold text-[#111815]">
                      <span>Note (optional)</span>
                      <input
                        type="text"
                        value={note}
                        onChange={(e) => setNote(e.target.value)}
                        placeholder="Color request, gate code, gift message..."
                        className="min-h-[42px] rounded-lg border border-[#B8C2BD] bg-white px-3 text-sm text-[#111815] focus:border-[#0B5D46] focus:outline-none"
                      />
                    </label>
                  </div>

                  {checkoutErr && (
                    <p role="alert" className="text-xs font-medium text-[#B42318]">
                      {checkoutErr}
                    </p>
                  )}

                  {/* Order Summary & Actions */}
                  <div className="space-y-2.5 border-t border-[#E5E8E6] pt-4">
                    <div className="flex items-center justify-between text-xs text-[#53605A] tabular-nums">
                      <span>Items subtotal</span>
                      <span className="font-semibold text-[#111815]">
                        {formatNaira(bagSubtotal)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between text-xs text-[#53605A] tabular-nums">
                      <span>
                        {deliveryMethod === "pickup"
                          ? "Store pickup"
                          : selectedArea
                            ? `Delivery (${selectedArea.zone})`
                            : "Delivery fee"}
                      </span>
                      <span className="font-semibold text-[#111815]">
                        {deliveryMethod === "pickup"
                          ? "₦0"
                          : selectedArea
                            ? formatNaira(deliveryFee)
                            : "Confirmed at dispatch"}
                      </span>
                    </div>
                    <div className="flex items-center justify-between border-t border-[#EBEEEC] pt-2 text-base font-bold text-[#111815] tabular-nums">
                      <span>Total</span>
                      <span>{formatNaira(orderTotal)}</span>
                    </div>

                    {(paymentTrust ||
                      dispatchTrust?.paymentTerms ||
                      returnsTrust?.returnWindow) && (
                      <div className="space-y-1 rounded-lg border border-[#E5E8E6] bg-[#FAFAF9] p-3 text-xs text-[#4A5550]">
                        {paymentTrust &&
                          (paymentTrust.verifiedAccountName || paymentTrust.bankName) && (
                            <p className="flex items-center gap-1.5 font-semibold text-[#111815]">
                              <ShieldCheck
                                className="h-3.5 w-3.5 shrink-0 text-[#0B5D46]"
                                aria-hidden="true"
                              />
                              <span>
                                {[paymentTrust.verifiedAccountName, paymentTrust.bankName]
                                  .filter(Boolean)
                                  .join(" · ")}
                              </span>
                            </p>
                          )}
                        {paymentTrust?.receiptGuarantee && <p>{paymentTrust.receiptGuarantee}</p>}
                        {paymentTrust?.noHiddenFeesNote && <p>{paymentTrust.noHiddenFeesNote}</p>}
                        {dispatchTrust?.paymentTerms && <p>{dispatchTrust.paymentTerms}</p>}
                        {returnsTrust?.returnWindow && (
                          <p className="text-[#0B5D46]">Returns: {returnsTrust.returnWindow}</p>
                        )}
                      </div>
                    )}

                    {store.paystackConfigured && orderTotal > 0 && (
                      <button
                        type="button"
                        disabled={submittingMethod !== null}
                        onClick={() => void submitCheckout("paystack")}
                        className="mt-2 flex min-h-[46px] w-full cursor-pointer items-center justify-center rounded-lg bg-[#0B5D46] px-4 text-sm font-semibold text-white transition-colors hover:bg-[#084735] disabled:opacity-60"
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
                      className={`flex min-h-[44px] w-full cursor-pointer items-center justify-center gap-2 rounded-lg px-4 text-sm font-semibold transition-colors disabled:opacity-60 ${
                        store.paystackConfigured && orderTotal > 0
                          ? "border border-[#D8DFDB] bg-white text-[#111815] hover:bg-[#FAFAF9]"
                          : "bg-[#0B5D46] text-white hover:bg-[#084735]"
                      }`}
                    >
                      <MessageCircle className="h-4 w-4" aria-hidden="true" />
                      <span>
                        {submittingMethod === "whatsapp"
                          ? "Saving order…"
                          : "Confirm & Send on WhatsApp"}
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
