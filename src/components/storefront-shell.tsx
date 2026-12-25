import { type CSSProperties, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import {
  AlertTriangle,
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
  Tag,
  Trash2,
  X,
} from "lucide-react";
import { ResilientImage } from "@/components/resilient-image";
import {
  formatProductPriceDisplay,
  getStoreProductCover,
  getTodayStoreStatus,
  isProductOutOfStock,
  type StorefrontCartLine,
} from "@/lib/storefront-cart";
import {
  captureAbandonedStorefrontBag,
  trackStorefrontFunnelEvent,
  validateStorefrontCoupon,
  type CouponValidationResult,
} from "@/lib/storefront-sync";
import {
  buildSafeSocialProfileUrl,
  extractStoreSlugFromHost,
  formatNaira,
  GA4_MEASUREMENT_ID_REGEX,
  getStorefrontBaseDomain,
  isSafeHttpOrLocalUrl,
  META_PIXEL_ID_REGEX,
  resolveStorefrontThemeTokens,
  type PublicStorefrontPayload,
  type PublicStorefrontProduct,
} from "@/lib/storefront-types";

const injectedPixelKeys = new Set<string>();
const trackedStoreViews = new Set<string>();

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
export function usePublicStorefrontQuery(
  slug: string,
  initialData?: PublicStorefrontPayload | null,
) {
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
    ...(initialData ? { initialData } : {}),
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
  const [justAdded, setJustAdded] = useState(false);
  const [addWarning, setAddWarning] = useState("");

  const coverUrl = getStoreProductCover(product);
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

  const cardFallback = (
    <div className="flex h-full w-full flex-col items-center justify-center gap-2 bg-[var(--sf-subtle,#EFF2F0)] p-4 text-center">
      <ShoppingBag className="h-7 w-7 text-[var(--sf-muted,#53605A)]/45" aria-hidden="true" />
      <span className="text-xs font-medium text-[var(--sf-muted,#53605A)]">
        {product.category || "In catalog"}
      </span>
    </div>
  );

  return (
    <article className="group flex flex-col transition-transform duration-200 hover:-translate-y-0.5">
      <Link
        to="/shop/$slug/products/$productId"
        params={{ slug, productId: product.id }}
        className="relative block aspect-[4/3] w-full cursor-pointer overflow-hidden rounded-xl bg-[var(--sf-subtle,#F2F3F2)]"
      >
        <ResilientImage
          src={coverUrl}
          alt={product.name}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          fallback={cardFallback}
          className={`h-full w-full object-cover object-center transition-transform duration-300 group-hover:scale-[1.03] ${
            outOfStock ? "opacity-55 grayscale-[30%]" : ""
          }`}
        />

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
          <p className="truncate text-[11px] font-medium uppercase tracking-[0.08em] text-[var(--sf-muted,#64706A)]">
            {product.category}
          </p>
        )}

        <Link
          to="/shop/$slug/products/$productId"
          params={{ slug, productId: product.id }}
          className="mt-1 block cursor-pointer"
        >
          <h3 className="line-clamp-1 font-['Plus_Jakarta_Sans',sans-serif] text-[15px] font-semibold leading-snug text-[var(--sf-ink,#111815)] transition-colors group-hover:text-[var(--sf-accent,#0B5D46)] sm:text-base">
            {product.name}
          </h3>
        </Link>

        <div className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-[15px] tabular-nums">
          <span className="font-semibold text-[var(--sf-ink,#111815)]">{priceText}</span>
          {compareAt !== null && (
            <span className="text-xs text-[var(--sf-soft,#79847E)] line-through">
              {formatNaira(compareAt)}
            </span>
          )}
          {hasVariants && (
            <span className="text-xs font-normal text-[var(--sf-muted,#64706A)]">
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
              className="inline-flex min-h-[40px] w-full cursor-pointer items-center justify-center rounded-lg border border-[var(--sf-border,#D8DFDB)] bg-[var(--sf-surface,#FFFFFF)] px-3 text-xs font-semibold text-[var(--sf-ink,#111815)] transition-colors hover:border-[var(--sf-accent,#0B5D46)] hover:text-[var(--sf-accent,#0B5D46)] sm:text-sm"
            >
              {outOfStock ? "View details" : "Choose options"}
            </Link>
          ) : (
            <div className="flex items-center gap-2">
              <Link
                to="/shop/$slug/products/$productId"
                params={{ slug, productId: product.id }}
                className="inline-flex min-h-[40px] flex-1 cursor-pointer items-center justify-center rounded-lg border border-[var(--sf-border,#D8DFDB)] bg-[var(--sf-surface,#FFFFFF)] px-3 text-xs font-semibold text-[var(--sf-ink,#111815)] transition-colors hover:border-[var(--sf-ink,#111815)]"
              >
                View
              </Link>
              <button
                type="button"
                disabled={outOfStock}
                onClick={handleAddClick}
                className={`inline-flex min-h-[40px] flex-1 cursor-pointer items-center justify-center gap-1 rounded-lg px-3 text-xs font-semibold transition-colors disabled:cursor-not-allowed disabled:bg-[#E5E8E6] disabled:text-[#79847E] ${
                  justAdded
                    ? "bg-[var(--sf-ink,#111815)] text-white"
                    : "bg-[var(--sf-cta-bg,#0B5D46)] text-[var(--sf-cta-text,#FFFFFF)] hover:opacity-90"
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
  activeNav: "home" | "products" | "detail" | "track";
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
  const tokens = useMemo(() => resolveStorefrontThemeTokens(store.theme), [store.theme]);
  const themeVars = useMemo(
    () =>
      ({
        "--sf-bg": tokens.pageBg,
        "--sf-surface": tokens.surfaceBg,
        "--sf-subtle": tokens.subtleBg,
        "--sf-border": tokens.border,
        "--sf-ink": tokens.ink,
        "--sf-muted": tokens.muted,
        "--sf-soft": tokens.softMuted,
        "--sf-accent": tokens.accent,
        "--sf-accent-hover": tokens.accentHover,
        "--sf-accent-soft": tokens.accentSoft,
        "--sf-accent-on-soft": tokens.accentOnSoft,
        "--sf-cta-bg": tokens.ctaBg,
        "--sf-cta-text": tokens.ctaText,
        "--sf-header-bg": tokens.headerBg,
        "--sf-header-ink": tokens.headerInk,
        "--sf-header-muted": tokens.headerMuted,
        "--sf-header-border": tokens.headerBorder,
        "--sf-font-heading": tokens.headingFontFamily,
      }) as CSSProperties,
    [tokens],
  );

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
  const [whatsappOptIn, setWhatsappOptIn] = useState(false);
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

  // Promo code state
  const [promoInput, setPromoInput] = useState("");
  const [promoApplying, setPromoApplying] = useState(false);
  const [appliedPromo, setAppliedPromo] = useState<CouponValidationResult | null>(null);
  const [promoError, setPromoError] = useState("");

  // Paystack return verification
  const [verifiedReceipt, setVerifiedReceipt] = useState<VerifiedReceiptState | null>(null);
  const checkoutTrackedForOpenRef = useRef(false);
  const lastAbandonedCaptureRef = useRef("");

  // Analytics store_view + safe pixel script injection
  useEffect(() => {
    if (typeof window === "undefined" || !store.slug) return;
    if (!trackedStoreViews.has(store.slug)) {
      trackedStoreViews.add(store.slug);
      trackStorefrontFunnelEvent(store.slug, "store_view");
    }

    const metaId = (store.pixels?.metaPixelId ?? "").trim();
    if (metaId && META_PIXEL_ID_REGEX.test(metaId) && !injectedPixelKeys.has(`meta:${metaId}`)) {
      injectedPixelKeys.add(`meta:${metaId}`);
      const fbBoot = document.createElement("script");
      fbBoot.textContent = `!function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,document,'script','https://connect.facebook.net/en_US/fbevents.js');fbq('init',${JSON.stringify(metaId)});fbq('track','PageView');`;
      document.head.appendChild(fbBoot);
    }

    const gaId = (store.pixels?.ga4MeasurementId ?? "").trim().toUpperCase();
    if (gaId && GA4_MEASUREMENT_ID_REGEX.test(gaId) && !injectedPixelKeys.has(`ga4:${gaId}`)) {
      injectedPixelKeys.add(`ga4:${gaId}`);
      const gaLoader = document.createElement("script");
      gaLoader.async = true;
      gaLoader.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(gaId)}`;
      document.head.appendChild(gaLoader);

      const gaBoot = document.createElement("script");
      gaBoot.textContent = `window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}gtag('js',new Date());gtag('config',${JSON.stringify(gaId)});`;
      document.head.appendChild(gaBoot);
    }
  }, [store.slug, store.pixels?.metaPixelId, store.pixels?.ga4MeasurementId]);

  useEffect(() => {
    if (!bagOpen) {
      checkoutTrackedForOpenRef.current = false;
      return;
    }
    if (cartItems.length > 0 && !checkoutTrackedForOpenRef.current) {
      checkoutTrackedForOpenRef.current = true;
      trackStorefrontFunnelEvent(store.slug, "checkout_start");
    }
  }, [bagOpen, cartItems.length, store.slug]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const ref = (params.get("reference") || params.get("trxref") || "").trim();
    if (!ref) return;

    let cancelled = false;
    fetch(
      `/api/payments/verify?reference=${encodeURIComponent(ref)}&slug=${encodeURIComponent(store.slug)}`,
    )
      .then(async (res) => {
        const json = (await res.json()) as VerifiedReceiptState;
        if (cancelled) return;
        if (!res.ok && !json.error) {
          setVerifiedReceipt({
            status: "error",
            error: "Could not verify Paystack transaction right now.",
          });
          return;
        }
        setVerifiedReceipt(json);
      })
      .catch(() => {
        if (cancelled) return;
        setVerifiedReceipt({
          status: "error",
          error: "Could not verify Paystack transaction right now.",
        });
      });

    return () => {
      cancelled = true;
    };
  }, [store.slug]);

  // Re-validate applied promo when subtotal changes
  useEffect(() => {
    if (!appliedPromo?.valid || !appliedPromo.code) return;
    if (bagSubtotal <= 0) {
      setAppliedPromo(null);
      return;
    }
    let cancelled = false;
    void validateStorefrontCoupon(store.slug, appliedPromo.code, bagSubtotal).then((res) => {
      if (cancelled) return;
      if (res.valid) {
        setAppliedPromo(res);
        setPromoError("");
      } else {
        setAppliedPromo(null);
        setPromoError(res.reason || "Promo no longer applies to this bag.");
      }
    });
    return () => {
      cancelled = true;
    };
  }, [bagSubtotal, appliedPromo?.code, appliedPromo?.valid, store.slug]);

  const selectedArea = useMemo(
    () => deliveryAreas.find((a) => a.id === deliveryAreaId) ?? null,
    [deliveryAreas, deliveryAreaId],
  );
  const deliveryFee =
    deliveryMethod === "pickup" ? 0 : selectedArea ? Math.max(0, selectedArea.fee) : null;
  const discountAmount = appliedPromo?.valid
    ? Math.min(bagSubtotal, appliedPromo.discountAmount)
    : 0;
  const orderTotal = deliveryFee === null ? null : Math.max(0, bagSubtotal - discountAmount) + deliveryFee;

  const waBaseUrl = store.whatsappPhone
    ? `https://wa.me/${store.whatsappPhone}?text=${encodeURIComponent(
        `Hello ${store.businessName}, I am browsing your store (${store.officialDomain}) and have a quick question.`,
      )}`
    : null;

  const bagSummaryForCapture = useMemo(
    () =>
      cartItems
        .map((c) => `${c.quantity}x ${c.name}${c.variantTitle ? ` (${c.variantTitle})` : ""}`)
        .join(", "),
    [cartItems],
  );

  function captureHighIntentBag() {
    if (cartItems.length === 0 || placedOrder) return;
    const digits = customerPhone.replace(/\D/g, "");
    if (digits.length < 10) return;
    const fingerprint = `${digits}|${bagSubtotal}|${bagSummaryForCapture}`;
    if (lastAbandonedCaptureRef.current === fingerprint) return;
    lastAbandonedCaptureRef.current = fingerprint;
    void captureAbandonedStorefrontBag(store.slug, {
      customerName: customerName.trim(),
      customerPhone: customerPhone.trim(),
      customerEmail: customerEmail.trim(),
      itemsSummary: bagSummaryForCapture,
      subtotal: bagSubtotal,
    });
  }

  async function handleApplyPromo() {
    const clean = promoInput.trim();
    if (!clean) {
      setPromoError("Enter a promo code.");
      return;
    }
    setPromoApplying(true);
    setPromoError("");
    try {
      const res = await validateStorefrontCoupon(store.slug, clean, bagSubtotal);
      if (!res.valid) {
        setAppliedPromo(null);
        setPromoError(res.reason || "Invalid promo code.");
        return;
      }
      setAppliedPromo(res);
      setPromoInput(res.code);
    } finally {
      setPromoApplying(false);
    }
  }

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
    if (deliveryMethod === "delivery" && !selectedArea) {
      setCheckoutErr("Choose a supported delivery area or store pickup.");
      return;
    }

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
          whatsappOptIn,
          ...(appliedPromo?.valid && appliedPromo.code ? { couponCode: appliedPromo.code } : {}),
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
        setAppliedPromo(null);
        setPromoInput("");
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
        setAppliedPromo(null);
        setPromoInput("");
        onClearCart();
      }
    } catch {
      setCheckoutErr("Network error while placing order. Please try again.");
    } finally {
      setSubmittingMethod(null);
    }
  }

  return (
    <div
      style={themeVars}
      className="flex min-h-screen flex-col bg-[var(--sf-bg,#FAFAF9)] font-['Plus_Jakarta_Sans',system-ui,sans-serif] text-[var(--sf-ink,#111815)]"
    >
      {/* Optional Storefront Announcement Strip */}
      {store.theme?.announcementText && (
        <div className="bg-[var(--sf-cta-bg,#0B5D46)] px-4 py-2 text-center text-xs font-medium text-[var(--sf-cta-text,#FFFFFF)]">
          <p className="mx-auto max-w-6xl truncate">{store.theme.announcementText}</p>
        </div>
      )}

      {/* Architectural 3-Zone Top Navigation */}
      <header className="sticky top-0 z-30 border-b border-[var(--sf-header-border,#E5E8E6)] bg-[var(--sf-header-bg,#FFFFFF)]/95 backdrop-blur-sm">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-4 sm:h-[72px] sm:gap-8 sm:px-6">
          {/* Zone 1: Clean single-line brand wordmark */}
          <Link
            to="/shop/$slug"
            params={{ slug }}
            className="flex min-w-0 shrink-0 items-center gap-2.5 whitespace-nowrap"
          >
            {hasLogo && (
              <ResilientImage
                src={store.logoUrl}
                alt={store.businessName}
                referrerPolicy="no-referrer"
                fallback={null}
                className="h-8 w-8 shrink-0 rounded-full border border-[var(--sf-header-border,#E5E8E6)] object-cover"
              />
            )}
            <span
              className="truncate text-xl font-semibold tracking-tight text-[var(--sf-header-ink,#111815)] sm:text-[22px]"
              style={{ fontFamily: "var(--sf-font-heading, 'Fraunces', serif)" }}
            >
              {store.businessName}
            </span>
          </Link>

          {/* Zone 2: Clean typographic navigation links */}
          <nav
            aria-label="Storefront pages"
            className="flex items-center gap-4 text-sm font-medium text-[var(--sf-header-muted,#53605A)] sm:gap-7"
          >
            <Link
              to="/shop/$slug"
              params={{ slug }}
              className={`shrink-0 whitespace-nowrap border-b-2 py-1 transition-colors ${
                activeNav === "home"
                  ? "border-[var(--sf-accent,#0B5D46)] font-semibold text-[var(--sf-header-ink,#111815)]"
                  : "border-transparent hover:text-[var(--sf-header-ink,#111815)]"
              }`}
            >
              Home
            </Link>
            <Link
              to="/shop/$slug/products"
              params={{ slug }}
              className={`shrink-0 whitespace-nowrap border-b-2 py-1 transition-colors ${
                activeNav === "products" || activeNav === "detail"
                  ? "border-[var(--sf-accent,#0B5D46)] font-semibold text-[var(--sf-header-ink,#111815)]"
                  : "border-transparent hover:text-[var(--sf-header-ink,#111815)]"
              }`}
            >
              Products
            </Link>
            <Link
              to="/shop/$slug/track"
              params={{ slug }}
              className={`shrink-0 whitespace-nowrap border-b-2 py-1 transition-colors ${
                activeNav === "track"
                  ? "border-[var(--sf-accent,#0B5D46)] font-semibold text-[var(--sf-header-ink,#111815)]"
                  : "border-transparent hover:text-[var(--sf-header-ink,#111815)]"
              }`}
            >
              Track Order
            </Link>
            {waBaseUrl && (
              <a
                href={waBaseUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="hidden shrink-0 whitespace-nowrap border-b-2 border-transparent py-1 transition-colors hover:text-[var(--sf-header-ink,#111815)] sm:inline-block"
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
              className="inline-flex min-h-[40px] cursor-pointer items-center gap-2 whitespace-nowrap rounded-lg bg-[var(--sf-cta-bg,#111815)] px-4 text-xs font-semibold text-[var(--sf-cta-text,#FFFFFF)] transition-colors hover:opacity-90 tabular-nums sm:text-sm"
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
                {verifiedReceipt.status === "paid" ? (
                  <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
                ) : verifiedReceipt.error || verifiedReceipt.status === "error" ? (
                  <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
                ) : (
                  <Clock className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
                )}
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
      <footer className="mt-20 border-t border-[var(--sf-border,#E5E8E6)] bg-[var(--sf-surface,#FFFFFF)]">
        <div className="mx-auto max-w-6xl px-4 py-10 sm:px-6 sm:py-12">
          <div className="grid grid-cols-1 gap-8 sm:grid-cols-3">
            <div>
              <p
                className="text-xl font-semibold text-[var(--sf-ink,#111815)]"
                style={{ fontFamily: "var(--sf-font-heading, 'Fraunces', serif)" }}
              >
                {store.businessName}
              </p>
              {store.tagline && (
                <p className="mt-1.5 max-w-xs text-sm leading-relaxed text-[var(--sf-muted,#53605A)]">
                  {store.tagline}
                </p>
              )}
              <p className="mt-2.5 text-xs font-semibold text-[var(--sf-accent,#0B5D46)]">
                {store.officialDomain}
              </p>
              {(identityTrust?.registrationLabel || identityTrust?.operatingSince) && (
                <p className="mt-2 flex items-center gap-1.5 text-xs text-[var(--sf-muted,#53605A)]">
                  <BadgeCheck
                    className="h-3.5 w-3.5 shrink-0 text-[var(--sf-accent,#0B5D46)]"
                    aria-hidden="true"
                  />
                  <span>
                    {[identityTrust.registrationLabel, identityTrust.operatingSince]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </p>
              )}
            </div>

            <div className="space-y-2 text-xs text-[var(--sf-muted,#53605A)]">
              {(identityTrust?.physicalAddress || store.city) && (
                <p className="flex items-start gap-2">
                  <MapPin
                    className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--sf-accent,#0B5D46)]"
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
                    className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--sf-accent,#0B5D46)]"
                    aria-hidden="true"
                  />
                  <span>{identityTrust?.pickupHours || todayHours?.label}</span>
                </p>
              )}
              {identityTrust?.supportPhone && (
                <p className="flex items-center gap-2 tabular-nums">
                  <Phone
                    className="h-3.5 w-3.5 shrink-0 text-[var(--sf-accent,#0B5D46)]"
                    aria-hidden="true"
                  />
                  <span>{identityTrust.supportPhone}</span>
                </p>
              )}
              {identityTrust?.supportEmail && (
                <p className="flex items-center gap-2">
                  <Mail
                    className="h-3.5 w-3.5 shrink-0 text-[var(--sf-accent,#0B5D46)]"
                    aria-hidden="true"
                  />
                  <span>{identityTrust.supportEmail}</span>
                </p>
              )}
              {identityTrust?.responseTime && (
                <p className="text-[var(--sf-muted,#4A5550)]">{identityTrust.responseTime}</p>
              )}
              {store.deliveryNote && <p>{store.deliveryNote}</p>}
            </div>

            <div className="flex flex-col items-start gap-3 sm:items-end">
              <div className="flex flex-wrap gap-3 text-sm font-medium text-[var(--sf-ink,#111815)]">
                <Link
                  to="/shop/$slug"
                  params={{ slug }}
                  className="hover:text-[var(--sf-accent,#0B5D46)] hover:underline"
                >
                  Home
                </Link>
                <span className="text-[var(--sf-border,#D8DFDB)]" aria-hidden="true">
                  ·
                </span>
                <Link
                  to="/shop/$slug/products"
                  params={{ slug }}
                  className="hover:text-[var(--sf-accent,#0B5D46)] hover:underline"
                >
                  Products
                </Link>
                <span className="text-[var(--sf-border,#D8DFDB)]" aria-hidden="true">
                  ·
                </span>
                <Link
                  to="/shop/$slug/track"
                  params={{ slug }}
                  className="hover:text-[var(--sf-accent,#0B5D46)] hover:underline"
                >
                  Track Order
                </Link>
                {waBaseUrl && (
                  <>
                    <span className="text-[var(--sf-border,#D8DFDB)]" aria-hidden="true">
                      ·
                    </span>
                    <a
                      href={waBaseUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-[var(--sf-accent,#0B5D46)] hover:underline"
                    >
                      WhatsApp
                    </a>
                  </>
                )}
              </div>

              {socialLinks.length > 0 && (
                <div className="flex flex-wrap gap-3 text-xs font-medium text-[var(--sf-muted,#53605A)]">
                  {socialLinks.map((soc) => (
                    <a
                      key={soc.label}
                      href={soc.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="hover:text-[var(--sf-accent,#0B5D46)] hover:underline"
                    >
                      {soc.label}
                    </a>
                  ))}
                </div>
              )}

              <p className="text-xs text-[var(--sf-soft,#79847E)]">
                Storefront powered by{" "}
                <Link to="/" className="font-semibold text-[var(--sf-ink,#111815)] hover:underline">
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
          onClick={() => {
            captureHighIntentBag();
            setBagOpen(false);
          }}
        >
          <aside
            role="dialog"
            aria-modal="true"
            aria-label="Shopping bag and checkout"
            onClick={(e) => e.stopPropagation()}
            className="flex h-full w-full max-w-md flex-col bg-white text-[#111815] shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-[#E5E8E6] px-5 py-4">
              <h2
                className="text-xl font-semibold text-[#111815]"
                style={{ fontFamily: "var(--sf-font-heading, 'Fraunces', serif)" }}
              >
                {placedOrder ? `Order #${placedOrder.orderNumber}` : `Your bag (${bagCount})`}
              </h2>
              <button
                type="button"
                aria-label="Close bag"
                onClick={() => {
                  captureHighIntentBag();
                  setBagOpen(false);
                }}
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
                      className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg border border-[var(--sf-accent,#0B5D46)] bg-white px-4 text-sm font-semibold text-[var(--sf-accent,#0B5D46)] hover:bg-[#F4F8F6]"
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
                      className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg bg-[var(--sf-cta-bg,#0B5D46)] px-4 text-sm font-semibold text-[var(--sf-cta-text,#FFFFFF)] hover:opacity-90"
                    >
                      <MessageCircle className="h-4 w-4" aria-hidden="true" />
                      <span>Send order on WhatsApp</span>
                    </a>
                  )}

                  <Link
                    to="/shop/$slug/track"
                    params={{ slug }}
                    onClick={() => {
                      setPlacedOrder(null);
                      setBagOpen(false);
                    }}
                    className="flex min-h-[44px] w-full items-center justify-center rounded-lg border border-[#D8DFDB] px-4 text-sm font-semibold text-[#111815] hover:bg-[#FAFAF9]"
                  >
                    Track order #{placedOrder.orderNumber}
                  </Link>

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
                        <ResilientImage
                          src={line.imageUrl}
                          alt={line.name}
                          referrerPolicy="no-referrer"
                          className="h-14 w-14 shrink-0 rounded-lg border border-[#E5E8E6] object-cover"
                          fallback={
                            <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-lg border border-[#E5E8E6] bg-[#F4F5F4]">
                              <ShoppingBag className="h-5 w-5 text-[#79847E]" aria-hidden="true" />
                            </div>
                          }
                        />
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
                        onBlur={captureHighIntentBag}
                        placeholder="e.g. 0803 123 4567"
                        className="min-h-[42px] rounded-lg border border-[#B8C2BD] bg-white px-3 text-sm text-[#111815] focus:border-[var(--sf-accent,#0B5D46)] focus:outline-none"
                      />
                    </label>
                    <label className="flex flex-col gap-1 text-xs font-semibold text-[#111815]">
                      <span>Email (for Paystack receipt)</span>
                      <input
                        type="email"
                        value={customerEmail}
                        onChange={(e) => setCustomerEmail(e.target.value)}
                        placeholder="you@example.com"
                        className="min-h-[42px] rounded-lg border border-[#B8C2BD] bg-white px-3 text-sm text-[#111815] focus:border-[var(--sf-accent,#0B5D46)] focus:outline-none"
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
                        className="min-h-[42px] rounded-lg border border-[#B8C2BD] bg-white px-3 text-sm text-[#111815] focus:border-[var(--sf-accent,#0B5D46)] focus:outline-none"
                      />
                    </label>
                    <label className="flex flex-col gap-1 text-xs font-semibold text-[#111815]">
                      <span>Note (optional)</span>
                      <input
                        type="text"
                        value={note}
                        onChange={(e) => setNote(e.target.value)}
                        placeholder="Color request, gate code, gift message..."
                        className="min-h-[42px] rounded-lg border border-[#B8C2BD] bg-white px-3 text-sm text-[#111815] focus:border-[var(--sf-accent,#0B5D46)] focus:outline-none"
                      />
                    </label>
                    <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-[#D8DFDB] bg-[#FAFAF9] px-3 py-2.5 text-xs text-[#33403A]">
                      <input
                        type="checkbox"
                        checked={whatsappOptIn}
                        onChange={(e) => setWhatsappOptIn(e.target.checked)}
                        className="mt-0.5 h-4 w-4 shrink-0 rounded border-[#B8C2BD] accent-[var(--sf-accent,#0B5D46)]"
                      />
                      <span className="leading-snug">
                        Send me order updates, receipts, and delivery alerts on WhatsApp for this
                        order. You can reply <strong className="font-semibold">STOP</strong> anytime
                        to opt out.
                      </span>
                    </label>
                  </div>

                  {/* Promo Code Input */}
                  {store.hasActiveCoupons && (
                    <div className="space-y-2 border-t border-[#E5E8E6] pt-4">
                      <p className="flex items-center gap-1.5 text-xs font-semibold text-[#111815]">
                        <Tag
                          className="h-3.5 w-3.5 text-[var(--sf-accent,#0B5D46)]"
                          aria-hidden="true"
                        />
                        <span>Promo code</span>
                      </p>
                      <div className="flex gap-2">
                        <input
                          type="text"
                          value={promoInput}
                          onChange={(e) => setPromoInput(e.target.value.toUpperCase())}
                          placeholder="Enter code (e.g. SAVE10)"
                          className="min-h-[40px] flex-1 rounded-lg border border-[#B8C2BD] bg-white px-3 text-xs font-semibold uppercase tracking-wide text-[#111815] focus:border-[var(--sf-accent,#0B5D46)] focus:outline-none"
                        />
                        {appliedPromo?.valid ? (
                          <button
                            type="button"
                            onClick={() => {
                              setAppliedPromo(null);
                              setPromoInput("");
                              setPromoError("");
                            }}
                            className="min-h-[40px] cursor-pointer rounded-lg border border-[#D8DFDB] px-3 text-xs font-semibold text-[#53605A] hover:bg-[#FAFAF9]"
                          >
                            Remove
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={promoApplying || !promoInput.trim()}
                            onClick={() => void handleApplyPromo()}
                            className="min-h-[40px] cursor-pointer rounded-lg bg-[#111815] px-4 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50"
                          >
                            {promoApplying ? "Checking…" : "Apply"}
                          </button>
                        )}
                      </div>
                      {promoError && (
                        <p className="text-xs font-medium text-[#B42318]">{promoError}</p>
                      )}
                      {appliedPromo?.valid && (
                        <p className="text-xs font-medium text-[#0B5D46]">
                          Code {appliedPromo.code} applied — {formatNaira(discountAmount)} off
                        </p>
                      )}
                    </div>
                  )}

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
                    {discountAmount > 0 && appliedPromo?.code && (
                      <div className="flex items-center justify-between text-xs text-[#0B5D46] tabular-nums">
                        <span>Promo {appliedPromo.code}</span>
                        <span className="font-semibold">-{formatNaira(discountAmount)}</span>
                      </div>
                    )}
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
                          : selectedArea && deliveryFee !== null
                            ? formatNaira(deliveryFee)
                            : "Choose a delivery area"}
                      </span>
                    </div>
                    <div className="flex items-center justify-between border-t border-[#EBEEEC] pt-2 text-base font-bold text-[#111815] tabular-nums">
                      <span>Total</span>
                      <span>{orderTotal === null ? "Choose delivery or pickup" : formatNaira(orderTotal)}</span>
                    </div>

                    {(paymentTrust ||
                      dispatchTrust?.paymentTerms ||
                      returnsTrust?.returnWindow) && (
                      <div className="space-y-1 rounded-lg border border-[#E5E8E6] bg-[#FAFAF9] p-3 text-xs text-[#4A5550]">
                        {paymentTrust &&
                          (paymentTrust.verifiedAccountName || paymentTrust.bankName) && (
                            <p className="flex items-center gap-1.5 font-semibold text-[#111815]">
                              <ShieldCheck
                                className="h-3.5 w-3.5 shrink-0 text-[var(--sf-accent,#0B5D46)]"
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
                          <p className="text-[var(--sf-accent,#0B5D46)]">
                            Returns: {returnsTrust.returnWindow}
                          </p>
                        )}
                      </div>
                    )}

                    {store.paystackConfigured && orderTotal !== null && orderTotal > 0 && (
                      <button
                        type="button"
                        disabled={submittingMethod !== null}
                        onClick={() => void submitCheckout("paystack")}
                        className="mt-2 flex min-h-[46px] w-full cursor-pointer items-center justify-center rounded-lg bg-[var(--sf-cta-bg,#0B5D46)] px-4 text-sm font-semibold text-[var(--sf-cta-text,#FFFFFF)] transition-colors hover:opacity-90 disabled:opacity-60"
                      >
                        {submittingMethod === "paystack"
                          ? "Starting Paystack…"
                          : `Pay ${formatNaira(orderTotal)} with Paystack`}
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={submittingMethod !== null || orderTotal === null}
                      onClick={() => void submitCheckout("whatsapp")}
                      className={`flex min-h-[44px] w-full cursor-pointer items-center justify-center gap-2 rounded-lg px-4 text-sm font-semibold transition-colors disabled:opacity-60 ${
                        store.paystackConfigured && orderTotal !== null && orderTotal > 0
                          ? "border border-[#D8DFDB] bg-white text-[#111815] hover:bg-[#FAFAF9]"
                          : "bg-[var(--sf-cta-bg,#0B5D46)] text-[var(--sf-cta-text,#FFFFFF)] hover:opacity-90"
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
