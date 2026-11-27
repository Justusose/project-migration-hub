import { useEffect, useMemo, useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import {
  ArrowLeft,
  Check,
  Film,
  MapPin,
  MessageCircle,
  Minus,
  Plus,
  ShieldCheck,
  ShoppingBag,
  Truck,
} from "lucide-react";
import {
  StorefrontLoadingScreen,
  StorefrontNotFoundScreen,
  StorefrontProductCard,
  StorefrontShell,
  usePublicStorefrontQuery,
} from "@/components/storefront-shell";
import {
  buildPublicStoreRouteUrl,
  isProductOutOfStock,
  useStorefrontCart,
} from "@/lib/storefront-cart";
import { formatNaira, isSafeHttpOrLocalUrl } from "@/lib/storefront-types";

export const Route = createFileRoute("/shop/$slug_/products/$productId")({
  head: () => ({
    meta: [
      { title: "Product details · Oja Shop" },
      {
        name: "description",
        content: "Inspect photos, variants, delivery fees, and order online.",
      },
    ],
  }),
  component: StorefrontProductDetailPage,
});

interface UnifiedMediaSlide {
  id: string;
  kind: "image" | "video";
  url: string;
  mimeType?: string | undefined;
  label: string;
}

function StorefrontProductDetailPage() {
  const { slug, productId } = Route.useParams();
  const [bagOpen, setBagOpen] = useState(false);

  const { data: store, isLoading, error } = usePublicStorefrontQuery(slug);
  const cart = useStorefrontCart(store?.slug ?? slug);

  const product = useMemo(
    () => store?.products.find((p) => p.id === productId) ?? null,
    [store, productId],
  );

  // Selected variant option values
  const [selectedOptions, setSelectedOptions] = useState<Record<string, string>>({});
  const [selectedVariantId, setSelectedVariantId] = useState<string>("");
  const [quantity, setQuantity] = useState(1);
  const [activeSlideIndex, setActiveSlideIndex] = useState(0);
  const [selectedEstimatorAreaId, setSelectedEstimatorAreaId] = useState<string>("pickup");
  const [addedFeedback, setAddedFeedback] = useState(false);
  const [actionError, setActionError] = useState("");

  // Initialize variant selection when product loads or changes
  useEffect(() => {
    setActiveSlideIndex(0);
    setQuantity(1);
    setAddedFeedback(false);
    setActionError("");

    if (!product || !product.variants || product.variants.length === 0) {
      setSelectedOptions({});
      setSelectedVariantId("");
      return;
    }

    const firstAvailable =
      product.variants.find(
        (v) =>
          v.available && (v.stockCount === null || v.stockCount === undefined || v.stockCount > 0),
      ) ?? product.variants[0];

    if (firstAvailable) {
      setSelectedOptions(firstAvailable.options || {});
      setSelectedVariantId(firstAvailable.id);
    }
  }, [product]);

  // Default delivery fee estimator selection
  useEffect(() => {
    const areas = store?.deliveryAreas ?? [];
    if (areas.length === 0) return;
    const firstNonPickup = areas.find((a) => !/pickup/i.test(a.zone) && a.fee > 0) ?? areas[0];
    if (firstNonPickup) setSelectedEstimatorAreaId(firstNonPickup.id);
  }, [store?.deliveryAreas]);

  // Resolve matching variant from selected option values or direct variant selection
  const activeVariant = useMemo(() => {
    if (!product || !product.variants || product.variants.length === 0) return null;
    if (product.variantOptions && product.variantOptions.length > 0) {
      const exact = product.variants.find((v) =>
        product.variantOptions!.every(
          (opt) => (v.options[opt.name] ?? "") === (selectedOptions[opt.name] ?? ""),
        ),
      );
      if (exact) return exact;
    }
    return product.variants.find((v) => v.id === selectedVariantId) ?? product.variants[0] ?? null;
  }, [product, selectedOptions, selectedVariantId]);

  const mediaSlides = useMemo<UnifiedMediaSlide[]>(() => {
    if (!product) return [];
    const slides: UnifiedMediaSlide[] = [];
    const seenUrls = new Set<string>();

    if (activeVariant?.imageUrl && isSafeHttpOrLocalUrl(activeVariant.imageUrl)) {
      seenUrls.add(activeVariant.imageUrl);
      slides.push({
        id: `var_${activeVariant.id}`,
        kind: "image",
        url: activeVariant.imageUrl,
        label: activeVariant.title,
      });
    }

    for (const ph of product.photos ?? []) {
      if (!isSafeHttpOrLocalUrl(ph.url) || seenUrls.has(ph.url)) continue;
      seenUrls.add(ph.url);
      slides.push({
        id: ph.id,
        kind: "image",
        url: ph.url,
        mimeType: ph.mimeType,
        label: ph.label || product.name,
      });
    }

    if (slides.length === 0 && product.imageUrl && isSafeHttpOrLocalUrl(product.imageUrl)) {
      slides.push({
        id: `cover_${product.id}`,
        kind: "image",
        url: product.imageUrl,
        label: product.name,
      });
    }

    for (const vid of product.videos ?? []) {
      if (!isSafeHttpOrLocalUrl(vid.url)) continue;
      slides.push({
        id: vid.id,
        kind: "video",
        url: vid.url,
        mimeType: vid.mimeType,
        label: vid.label || `${product.name} video`,
      });
    }

    return slides;
  }, [product, activeVariant]);

  useEffect(() => {
    if (store?.businessName && product?.name) {
      document.title = `${product.name} · ${store.businessName}`;
    }
  }, [store?.businessName, product?.name]);

  const relatedProducts = useMemo(() => {
    if (!store || !product) return [];
    const sameCat = store.products.filter(
      (p) =>
        p.id !== product.id &&
        product.category &&
        (p.category || "").toLowerCase() === product.category.toLowerCase(),
    );
    const others = store.products.filter(
      (p) => p.id !== product.id && !sameCat.some((s) => s.id === p.id),
    );
    return [...sameCat, ...others].slice(0, 3);
  }, [store, product]);

  if (isLoading) return <StorefrontLoadingScreen />;
  if (error || !store) {
    return (
      <StorefrontNotFoundScreen message={error instanceof Error ? error.message : undefined} />
    );
  }

  if (!product) {
    return (
      <StorefrontShell
        store={store}
        slug={slug}
        activeNav="detail"
        cartItems={cart.items}
        bagCount={cart.totalCount}
        bagSubtotal={cart.subtotal}
        onUpdateQuantity={cart.updateQuantity}
        onRemoveLine={cart.removeLine}
        onClearCart={cart.clearCart}
        bagOpen={bagOpen}
        setBagOpen={setBagOpen}
      >
        <main className="mx-auto max-w-3xl px-4 py-14 text-center">
          <h1 className="font-['Space_Grotesk',sans-serif] text-2xl font-bold text-[#0E1B16]">
            Product not found
          </h1>
          <p className="mt-2 text-sm text-[#4B5B54]">
            This item may have been removed or marked unavailable.
          </p>
          <Link
            to="/shop/$slug/products"
            params={{ slug }}
            className="mt-5 inline-flex min-h-[44px] items-center justify-center rounded-xl bg-[#0B7A5A] px-5 text-sm font-semibold text-white hover:bg-[#08614A]"
          >
            Back to all products
          </Link>
        </main>
      </StorefrontShell>
    );
  }

  const effectivePrice = activeVariant ? activeVariant.price : (product.minPrice ?? product.price);
  const effectiveCompareAt =
    activeVariant &&
    typeof activeVariant.compareAtPrice === "number" &&
    activeVariant.compareAtPrice > effectivePrice
      ? activeVariant.compareAtPrice
      : typeof product.compareAtPrice === "number" && product.compareAtPrice > effectivePrice
        ? product.compareAtPrice
        : null;

  const effectiveStock = activeVariant
    ? (activeVariant.stockCount ?? null)
    : product.trackStock === false
      ? null
      : (product.stockCount ?? null);

  const isUnavailable =
    isProductOutOfStock(product) ||
    (activeVariant
      ? !activeVariant.available ||
        (typeof activeVariant.stockCount === "number" && activeVariant.stockCount <= 0)
      : false);

  const maxOrderQty =
    typeof effectiveStock === "number" ? Math.max(1, Math.min(99, effectiveStock)) : 99;
  const currentSlide = mediaSlides[activeSlideIndex] ?? mediaSlides[0] ?? null;

  const deliveryAreas = store.deliveryAreas ?? [];
  const estimatorArea =
    selectedEstimatorAreaId === "pickup"
      ? null
      : (deliveryAreas.find((a) => a.id === selectedEstimatorAreaId) ?? null);
  const estimatorDeliveryFee = selectedEstimatorAreaId === "pickup" ? 0 : (estimatorArea?.fee ?? 0);

  const canonicalProductUrl = buildPublicStoreRouteUrl({
    slug: store.slug,
    subPath: `/products/${product.id}`,
    baseDomain: store.baseDomain,
  });

  const whatsappInquiryText = [
    `Hello ${store.businessName}, I want to order:`,
    `• ${quantity} × ${product.name}${activeVariant ? ` (${activeVariant.title})` : ""}`,
    `• Price: ${formatNaira(effectivePrice * quantity)}`,
    `• Link: ${canonicalProductUrl}`,
  ].join("\n");

  const whatsappProductUrl = store.whatsappPhone
    ? `https://wa.me/${store.whatsappPhone}?text=${encodeURIComponent(whatsappInquiryText)}`
    : null;

  function handleOptionSelect(optName: string, value: string) {
    const next = { ...selectedOptions, [optName]: value };
    setSelectedOptions(next);
    const matched = product?.variants?.find((v) =>
      Object.entries(next).every(([k, val]) => v.options[k] === val),
    );
    if (matched) {
      setSelectedVariantId(matched.id);
      if (matched.imageUrl) {
        setActiveSlideIndex(0);
      }
    }
    setActionError("");
  }

  function handleAddToBag(openDrawerAfter = false) {
    if (!product) return;
    setActionError("");
    const res = cart.addItem(product, {
      variant: activeVariant,
      quantity,
    });
    if (!res.added) {
      setActionError(res.reason || "Could not add to bag.");
      return;
    }
    setAddedFeedback(true);
    setTimeout(() => setAddedFeedback(false), 2000);
    if (openDrawerAfter) {
      setBagOpen(true);
    }
  }

  return (
    <StorefrontShell
      store={store}
      slug={slug}
      activeNav="detail"
      cartItems={cart.items}
      bagCount={cart.totalCount}
      bagSubtotal={cart.subtotal}
      onUpdateQuantity={cart.updateQuantity}
      onRemoveLine={cart.removeLine}
      onClearCart={cart.clearCart}
      bagOpen={bagOpen}
      setBagOpen={setBagOpen}
    >
      <main className="mx-auto max-w-6xl px-4 py-6 pb-24 sm:px-6 sm:py-8 md:pb-10">
        {/* Breadcrumb */}
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
          <nav aria-label="Breadcrumb" className="flex items-center gap-2 text-xs text-[#4B5B54]">
            <Link to="/shop/$slug" params={{ slug }} className="hover:text-[#0B7A5A]">
              {store.businessName}
            </Link>
            <span>/</span>
            <Link to="/shop/$slug/products" params={{ slug }} className="hover:text-[#0B7A5A]">
              Products
            </Link>
            <span>/</span>
            <span className="font-semibold text-[#0E1B16] line-clamp-1">{product.name}</span>
          </nav>

          <Link
            to="/shop/$slug/products"
            params={{ slug }}
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#0B7A5A] hover:underline"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Back to catalog</span>
          </Link>
        </div>

        {/* 2-Column Sticky PDP Layout */}
        <div className="grid grid-cols-1 gap-8 lg:grid-cols-12">
          {/* Left Column: Media Gallery (Photos + Video) */}
          <div className="space-y-3 lg:sticky lg:top-20 lg:col-span-7 lg:self-start">
            <div className="overflow-hidden rounded-2xl border border-[#DCE6E0] bg-[#F2F7F4]">
              <div className="aspect-[4/3] w-full">
                {currentSlide ? (
                  currentSlide.kind === "video" ? (
                    <video
                      key={currentSlide.id}
                      src={currentSlide.url}
                      controls
                      playsInline
                      preload="metadata"
                      className="h-full w-full bg-black object-contain"
                    />
                  ) : (
                    <img
                      src={currentSlide.url}
                      alt={currentSlide.label || product.name}
                      className="h-full w-full object-cover object-center"
                    />
                  )
                ) : (
                  <div className="flex h-full w-full flex-col items-center justify-center gap-2 p-8 text-center">
                    <ShoppingBag className="h-12 w-12 text-[#0B7A5A]/45" aria-hidden="true" />
                    <span className="text-sm font-medium text-[#4B5B54]">
                      {product.category || store.businessName}
                    </span>
                  </div>
                )}
              </div>
            </div>

            {/* Thumbnails Strip */}
            {mediaSlides.length > 1 && (
              <div className="flex items-center gap-2.5 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                {mediaSlides.map((slide, idx) => {
                  const active = idx === activeSlideIndex;
                  return (
                    <button
                      key={slide.id}
                      type="button"
                      onClick={() => setActiveSlideIndex(idx)}
                      aria-label={`View ${slide.kind === "video" ? "product video" : `photo ${idx + 1}`}`}
                      className={`relative h-16 w-20 shrink-0 overflow-hidden rounded-lg border-2 transition-colors ${
                        active
                          ? "border-[#0B7A5A]"
                          : "border-[#DCE6E0] opacity-80 hover:opacity-100"
                      }`}
                    >
                      {slide.kind === "video" ? (
                        <div className="flex h-full w-full flex-col items-center justify-center bg-[#08392C] text-white">
                          <Film className="h-4 w-4 text-[#F4B63F]" aria-hidden="true" />
                          <span className="mt-0.5 text-[10px] font-semibold">Video</span>
                        </div>
                      ) : (
                        <img
                          src={slide.url}
                          alt={slide.label}
                          className="h-full w-full object-cover"
                        />
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Right Column: Contiguous Purchase Module */}
          <div className="space-y-5 rounded-2xl border border-[#DCE6E0] bg-white p-5 sm:p-6 lg:sticky lg:top-20 lg:col-span-5 lg:self-start">
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-semibold uppercase tracking-[0.06em] text-[#4B5B54]">
                <span>{product.category || store.businessType}</span>
                {(activeVariant?.sku || product.sku) && (
                  <span className="tabular-nums text-[#6B7B74]">
                    SKU: {activeVariant?.sku || product.sku}
                  </span>
                )}
              </div>

              <h1 className="mt-1.5 font-['Space_Grotesk',sans-serif] text-2xl font-bold leading-tight tracking-tight text-[#0E1B16] sm:text-3xl">
                {product.name}
              </h1>

              <div className="mt-3 flex flex-wrap items-baseline gap-2.5 tabular-nums">
                <span className="font-['Space_Grotesk',sans-serif] text-2xl font-bold text-[#08392C] sm:text-3xl">
                  {formatNaira(effectivePrice)}
                </span>
                {effectiveCompareAt !== null && (
                  <span className="text-base text-[#6B7B74] line-through">
                    {formatNaira(effectiveCompareAt)}
                  </span>
                )}
              </div>

              <p
                className={`mt-1.5 text-xs font-semibold tabular-nums ${
                  isUnavailable
                    ? "text-[#B42318]"
                    : typeof effectiveStock === "number" && effectiveStock <= 5
                      ? "text-[#8A5300]"
                      : "text-[#0B7A5A]"
                }`}
              >
                {isUnavailable
                  ? "Currently out of stock"
                  : typeof effectiveStock === "number"
                    ? `${effectiveStock} in stock · Ready for dispatch`
                    : "Available · Made / packed to order"}
              </p>
            </div>

            {/* Interactive Variant Selectors */}
            {product.variantOptions && product.variantOptions.length > 0 ? (
              <div className="space-y-3.5 border-t border-[#EEF3F0] pt-4">
                {product.variantOptions.map((opt) => (
                  <div key={opt.id}>
                    <p className="mb-2 text-xs font-bold uppercase tracking-wider text-[#4B5B54]">
                      {opt.name}:{" "}
                      <span className="text-[#0E1B16]">{selectedOptions[opt.name]}</span>
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {opt.values.map((val) => {
                        const isSelected = selectedOptions[opt.name] === val;
                        return (
                          <button
                            key={val}
                            type="button"
                            onClick={() => handleOptionSelect(opt.name, val)}
                            className={`min-h-[40px] rounded-lg border px-3.5 text-xs sm:text-sm font-semibold transition-colors ${
                              isSelected
                                ? "border-[#08392C] bg-[#08392C] text-white"
                                : "border-[#DCE6E0] bg-white text-[#0E1B16] hover:border-[#0B7A5A]"
                            }`}
                          >
                            {val}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            ) : product.variants && product.variants.length > 0 ? (
              <div className="space-y-2 border-t border-[#EEF3F0] pt-4">
                <p className="text-xs font-bold uppercase tracking-wider text-[#4B5B54]">
                  Select option
                </p>
                <div className="grid grid-cols-1 gap-2">
                  {product.variants.map((v) => {
                    const active = activeVariant?.id === v.id;
                    return (
                      <button
                        key={v.id}
                        type="button"
                        onClick={() => setSelectedVariantId(v.id)}
                        className={`flex min-h-[44px] items-center justify-between rounded-lg border px-3.5 text-sm font-semibold transition-colors tabular-nums ${
                          active
                            ? "border-[#08392C] bg-[#E5F2EC] text-[#08392C]"
                            : "border-[#DCE6E0] bg-white text-[#0E1B16]"
                        }`}
                      >
                        <span>{v.title}</span>
                        <span>{formatNaira(v.price)}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}

            {/* Delivery Fee Estimator */}
            {deliveryAreas.length > 0 && (
              <div className="space-y-2 rounded-xl border border-[#E5ECE8] bg-[#FAFDFB] p-3.5">
                <div className="flex items-center gap-1.5 text-xs font-bold text-[#0E1B16]">
                  <MapPin className="h-3.5 w-3.5 text-[#0B7A5A]" aria-hidden="true" />
                  <span>Estimate delivery fee</span>
                </div>
                <select
                  aria-label="Estimate delivery fee by area"
                  value={selectedEstimatorAreaId}
                  onChange={(e) => setSelectedEstimatorAreaId(e.target.value)}
                  className="min-h-[40px] w-full rounded-lg border border-[#DCE6E0] bg-white px-3 text-xs sm:text-sm font-medium text-[#0E1B16] focus:border-[#0B7A5A] focus:outline-none"
                >
                  {deliveryAreas.map((area) => (
                    <option key={area.id} value={area.id}>
                      {area.zone} — {area.fee === 0 ? "Free" : formatNaira(area.fee)} ({area.eta})
                    </option>
                  ))}
                  <option value="pickup">Store Pickup — ₦0</option>
                </select>
                <div className="flex items-center justify-between text-xs text-[#4B5B54] tabular-nums">
                  <span>Estimated item + delivery</span>
                  <span className="font-bold text-[#0E1B16]">
                    {formatNaira(effectivePrice * quantity + estimatorDeliveryFee)}
                  </span>
                </div>
              </div>
            )}

            {/* Quantity + Primary Actions */}
            <div className="space-y-3 border-t border-[#EEF3F0] pt-4">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold uppercase tracking-wider text-[#4B5B54]">
                  Quantity
                </span>
                <div className="inline-flex items-center gap-2">
                  <button
                    type="button"
                    aria-label="Decrease quantity"
                    disabled={quantity <= 1}
                    onClick={() => setQuantity((q) => Math.max(1, q - 1))}
                    className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-[#DCE6E0] text-[#0E1B16] hover:bg-[#F4F8F6] disabled:opacity-40"
                  >
                    <Minus className="h-4 w-4" aria-hidden="true" />
                  </button>
                  <span className="min-w-[2.2rem] text-center text-sm font-bold tabular-nums">
                    {quantity}
                  </span>
                  <button
                    type="button"
                    aria-label="Increase quantity"
                    disabled={quantity >= maxOrderQty || isUnavailable}
                    onClick={() => setQuantity((q) => Math.min(maxOrderQty, q + 1))}
                    className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-[#DCE6E0] text-[#0E1B16] hover:bg-[#F4F8F6] disabled:opacity-40"
                  >
                    <Plus className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>
              </div>

              {actionError && (
                <p role="alert" className="text-xs font-medium text-[#B42318]">
                  {actionError}
                </p>
              )}

              <div className="space-y-2.5 pt-1">
                {store.paystackConfigured && effectivePrice > 0 && (
                  <button
                    type="button"
                    disabled={isUnavailable}
                    onClick={() => handleAddToBag(true)}
                    className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-[#0B7A5A] px-4 text-sm font-semibold text-white transition-colors hover:bg-[#08614A] disabled:cursor-not-allowed disabled:bg-[#DCE6E0] disabled:text-[#6B7B74]"
                  >
                    <span>
                      {isUnavailable
                        ? "Out of stock"
                        : `Buy now · ${formatNaira(effectivePrice * quantity)}`}
                    </span>
                  </button>
                )}

                <button
                  type="button"
                  disabled={isUnavailable}
                  onClick={() => handleAddToBag(false)}
                  className={`flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl border px-4 text-sm font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                    addedFeedback
                      ? "border-[#08392C] bg-[#08392C] text-white"
                      : "border-[#0B7A5A] bg-white text-[#0B7A5A] hover:bg-[#F1F7F4]"
                  }`}
                >
                  {addedFeedback ? (
                    <>
                      <Check className="h-4 w-4" aria-hidden="true" />
                      <span>Added to bag</span>
                    </>
                  ) : (
                    <>
                      <ShoppingBag className="h-4 w-4" aria-hidden="true" />
                      <span>Add to bag</span>
                    </>
                  )}
                </button>

                {addedFeedback && (
                  <button
                    type="button"
                    onClick={() => setBagOpen(true)}
                    className="flex min-h-[40px] w-full items-center justify-center rounded-lg bg-[#E5F2EC] text-xs font-bold text-[#08392C] hover:bg-[#D5EBE0]"
                  >
                    Open bag &amp; checkout →
                  </button>
                )}

                {whatsappProductUrl && (
                  <a
                    href={whatsappProductUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl border border-[#DCE6E0] bg-[#FAFDFB] px-4 text-sm font-semibold text-[#0E1B16] hover:bg-[#EEF5F1]"
                  >
                    <MessageCircle className="h-4 w-4 text-[#0B7A5A]" aria-hidden="true" />
                    <span>Order / Ask on WhatsApp</span>
                  </a>
                )}
              </div>
            </div>

            {/* Description & Trust Footer */}
            {(product.description || product.quoteNotes) && (
              <div className="space-y-3 border-t border-[#EEF3F0] pt-4 text-sm leading-relaxed text-[#33423B]">
                {product.description && <p>{product.description}</p>}
                {product.quoteNotes && (
                  <div className="rounded-lg border border-[#E5ECE8] bg-[#FAFDFB] px-3.5 py-2.5 text-xs text-[#4B5B54]">
                    {product.quoteNotes}
                  </div>
                )}
              </div>
            )}

            <div className="space-y-1.5 border-t border-[#EEF3F0] pt-4 text-xs text-[#4B5B54]">
              <p className="flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-[#0B7A5A]" aria-hidden="true" />
                <span>Verified store: {store.officialDomain}</span>
              </p>
              {store.deliveryNote && (
                <p className="flex items-center gap-2">
                  <Truck className="h-4 w-4 text-[#0B7A5A]" aria-hidden="true" />
                  <span>{store.deliveryNote}</span>
                </p>
              )}
            </div>
          </div>
        </div>

        {/* Related Products */}
        {relatedProducts.length > 0 && (
          <section
            aria-labelledby="related-heading"
            className="mt-12 border-t border-[#E5ECE8] pt-8"
          >
            <div className="mb-5 flex items-center justify-between gap-3">
              <h2
                id="related-heading"
                className="font-['Space_Grotesk',sans-serif] text-xl font-bold text-[#0E1B16]"
              >
                You might also like
              </h2>
              <Link
                to="/shop/$slug/products"
                params={{ slug }}
                className="text-xs sm:text-sm font-semibold text-[#0B7A5A] hover:underline"
              >
                See all →
              </Link>
            </div>
            <div className="grid grid-cols-2 gap-3.5 sm:gap-5 md:grid-cols-3">
              {relatedProducts.map((rel) => (
                <StorefrontProductCard
                  key={rel.id}
                  slug={slug}
                  product={rel}
                  onQuickAdd={(prod) => cart.addItem(prod)}
                />
              ))}
            </div>
          </section>
        )}
      </main>

      {/* Sticky Mobile Bottom Buy Bar */}
      {!bagOpen && (
        <div className="fixed bottom-0 left-0 right-0 z-20 border-t border-[#DCE6E0] bg-white/95 px-4 py-3 backdrop-blur-sm md:hidden">
          <div className="mx-auto flex max-w-md items-center gap-3">
            <div className="min-w-0 shrink-0 tabular-nums">
              <p className="text-[11px] font-medium text-[#4B5B54]">Total</p>
              <p className="text-base font-bold text-[#0E1B16]">
                {formatNaira(effectivePrice * quantity)}
              </p>
            </div>
            <button
              type="button"
              disabled={isUnavailable}
              onClick={() => handleAddToBag(false)}
              className="min-h-[44px] flex-1 rounded-xl border border-[#0B7A5A] bg-white px-3 text-xs font-semibold text-[#0B7A5A] disabled:opacity-50"
            >
              {addedFeedback ? "Added ✓" : "Add to bag"}
            </button>
            {store.paystackConfigured && effectivePrice > 0 ? (
              <button
                type="button"
                disabled={isUnavailable}
                onClick={() => handleAddToBag(true)}
                className="min-h-[44px] flex-1 rounded-xl bg-[#0B7A5A] px-3 text-xs font-semibold text-white disabled:opacity-50"
              >
                Buy now
              </button>
            ) : whatsappProductUrl ? (
              <a
                href={whatsappProductUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-[44px] flex-1 items-center justify-center rounded-xl bg-[#0B7A5A] px-3 text-xs font-semibold text-white"
              >
                WhatsApp
              </a>
            ) : null}
          </div>
        </div>
      )}
    </StorefrontShell>
  );
}
