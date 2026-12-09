import { useEffect, useMemo, useRef, useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  BadgeCheck,
  Check,
  Film,
  MapPin,
  MessageCircle,
  Minus,
  Plus,
  RotateCcw,
  ShieldCheck,
  ShoppingBag,
  Star,
  Truck,
} from "lucide-react";
import { ResilientImage } from "@/components/resilient-image";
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
import {
  formatNaira,
  isSafeHttpOrLocalUrl,
  type PublicStorefrontReview,
} from "@/lib/storefront-types";
import { buildStorefrontRouteHead, getStoreReviewSummary } from "@/lib/storefront-seo";
import { fetchPublicStorefrontServerFn } from "@/lib/storefront-ssr";
import { submitVerifiedStorefrontReview, trackStorefrontFunnelEvent } from "@/lib/storefront-sync";

export const Route = createFileRoute("/shop/$slug_/products_/$productId")({
  loader: ({ params }) => fetchPublicStorefrontServerFn({ data: { slug: params.slug } }),
  head: ({ loaderData, params }) =>
    buildStorefrontRouteHead({
      store: loaderData,
      slug: params.slug,
      page: "detail",
      productId: params.productId,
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
  const loaderData = Route.useLoaderData();
  const qc = useQueryClient();
  const [bagOpen, setBagOpen] = useState(false);

  const { data: store, isLoading, error } = usePublicStorefrontQuery(slug, loaderData);
  const cart = useStorefrontCart(store?.slug ?? slug);

  const product = useMemo(
    () => store?.products.find((p) => p.id === productId) ?? null,
    [store, productId],
  );

  // Verified review form & optimistic list
  const [reviewFormOpen, setReviewFormOpen] = useState(false);
  const [reviewOrderNumber, setReviewOrderNumber] = useState("");
  const [reviewPhone, setReviewPhone] = useState("");
  const [reviewRating, setReviewRating] = useState(5);
  const [reviewComment, setReviewComment] = useState("");
  const [reviewSubmitting, setReviewSubmitting] = useState(false);
  const [reviewError, setReviewError] = useState("");
  const [reviewSuccess, setReviewSuccess] = useState("");
  const [localAddedReviews, setLocalAddedReviews] = useState<PublicStorefrontReview[]>([]);
  const trackedProductRef = useRef<string>("");

  useEffect(() => {
    if (!store?.slug || !product?.id) return;
    const key = `${store.slug}:${product.id}`;
    if (trackedProductRef.current === key) return;
    trackedProductRef.current = key;
    trackStorefrontFunnelEvent(store.slug, "product_view", product.id);
  }, [store?.slug, product?.id]);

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
    if (selectedVariantId) {
      const byId = product.variants.find((v) => v.id === selectedVariantId);
      if (byId) return byId;
    }
    if (product.variantOptions && product.variantOptions.length > 0) {
      const exact = product.variants.find((v) =>
        product.variantOptions!.every(
          (opt) => (v.options[opt.name] ?? "") === (selectedOptions[opt.name] ?? ""),
        ),
      );
      if (exact) return exact;
    }
    return product.variants[0] ?? null;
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
          <h1 className="font-['Fraunces',serif] text-2xl font-semibold text-[#111815]">
            Product not found
          </h1>
          <p className="mt-2 text-sm text-[#53605A]">
            This item may have been removed or marked unavailable.
          </p>
          <Link
            to="/shop/$slug/products"
            params={{ slug }}
            className="mt-5 inline-flex min-h-[44px] items-center justify-center rounded-lg bg-[#0B5D46] px-5 text-sm font-semibold text-white hover:bg-[#084735]"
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
  const estimatorDeliveryFee = selectedEstimatorAreaId === "pickup" ? 0 : (estimatorArea?.fee ?? null);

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
    const exactMatch = product?.variants?.find((v) =>
      Object.entries(next).every(([k, val]) => v.options[k] === val),
    );
    const fallbackMatch =
      exactMatch ?? product?.variants?.find((v) => v.options[optName] === value) ?? null;

    if (fallbackMatch) {
      setSelectedOptions(fallbackMatch.options || next);
      setSelectedVariantId(fallbackMatch.id);
      if (fallbackMatch.imageUrl) {
        setActiveSlideIndex(0);
      }
    } else {
      setSelectedOptions(next);
    }
    setQuantity(1);
    setActionError("");
  }

  function handleVariantButtonClick(variantId: string) {
    const matched = product?.variants?.find((v) => v.id === variantId) ?? null;
    setSelectedVariantId(variantId);
    if (matched) {
      setSelectedOptions(matched.options || {});
      if (matched.imageUrl) {
        setActiveSlideIndex(0);
      }
    }
    setQuantity(1);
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
    if (store?.slug) {
      trackStorefrontFunnelEvent(store.slug, "add_to_bag", product.id);
    }
    setAddedFeedback(true);
    setTimeout(() => setAddedFeedback(false), 2000);
    if (openDrawerAfter) {
      setBagOpen(true);
    }
  }

  async function handleReviewSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!store || !product) return;
    setReviewError("");
    setReviewSuccess("");
    if (!reviewOrderNumber.trim()) {
      setReviewError("Enter your completed order number.");
      return;
    }
    if (!reviewPhone.trim()) {
      setReviewError("Enter the phone number used when placing the order.");
      return;
    }
    if (reviewComment.trim().length < 4) {
      setReviewError("Write a short review (at least 4 characters).");
      return;
    }

    setReviewSubmitting(true);
    try {
      const res = await submitVerifiedStorefrontReview(store.slug, {
        productId: product.id,
        orderNumber: reviewOrderNumber.trim(),
        phone: reviewPhone.trim(),
        rating: reviewRating,
        comment: reviewComment.trim(),
      });
      if (res.error || !res.review) {
        setReviewError(res.error || "Could not verify your order for this review.");
        return;
      }
      setLocalAddedReviews((prev) => [res.review!, ...prev]);
      setReviewOrderNumber("");
      setReviewPhone("");
      setReviewComment("");
      setReviewRating(5);
      setReviewFormOpen(false);
      setReviewSuccess("Thank you — your verified review has been published.");
      void qc.invalidateQueries({ queryKey: ["publicStorefront", slug.toLowerCase().trim()] });
    } finally {
      setReviewSubmitting(false);
    }
  }

  const allStoreReviews = [
    ...localAddedReviews,
    ...(store.reviews ?? []).filter((r) => !localAddedReviews.some((l) => l.id === r.id)),
  ];
  const productReviewSummary = getStoreReviewSummary(allStoreReviews, product.id);
  const showingStoreFallbackReviews =
    productReviewSummary.scoped.length === 0 && allStoreReviews.length > 0;
  const displayedReviews = showingStoreFallbackReviews
    ? allStoreReviews.slice(0, 6)
    : productReviewSummary.scoped;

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
      <main className="mx-auto max-w-6xl px-4 py-7 pb-24 sm:px-6 sm:py-10 md:pb-12">
        {/* Breadcrumb */}
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
          <nav aria-label="Breadcrumb" className="flex items-center gap-2 text-xs text-[#53605A]">
            <Link to="/shop/$slug" params={{ slug }} className="hover:text-[#0B5D46]">
              {store.businessName}
            </Link>
            <span>/</span>
            <Link to="/shop/$slug/products" params={{ slug }} className="hover:text-[#0B5D46]">
              Products
            </Link>
            <span>/</span>
            <span className="line-clamp-1 font-semibold text-[#111815]">{product.name}</span>
          </nav>

          <Link
            to="/shop/$slug/products"
            params={{ slug }}
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#0B5D46] hover:underline"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Back to catalog</span>
          </Link>
        </div>

        {/* 2-Column Sticky PDP Layout */}
        <div className="grid grid-cols-1 gap-8 lg:grid-cols-12">
          {/* Left Column: Media Gallery (Photos + Video) */}
          <div className="space-y-3 lg:sticky lg:top-24 lg:col-span-7 lg:self-start">
            <div className="overflow-hidden rounded-2xl border border-[#E5E8E6] bg-[#F2F3F2]">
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
                    <ResilientImage
                      src={currentSlide.url}
                      alt={currentSlide.label || product.name}
                      referrerPolicy="no-referrer"
                      className="h-full w-full object-cover object-center"
                      fallback={
                        <div className="flex h-full w-full flex-col items-center justify-center gap-2 p-8 text-center">
                          <ShoppingBag className="h-12 w-12 text-[#53605A]/45" aria-hidden="true" />
                          <span className="text-sm font-medium text-[#53605A]">
                            {product.category || store.businessName}
                          </span>
                        </div>
                      }
                    />
                  )
                ) : (
                  <div className="flex h-full w-full flex-col items-center justify-center gap-2 p-8 text-center">
                    <ShoppingBag className="h-12 w-12 text-[#53605A]/45" aria-hidden="true" />
                    <span className="text-sm font-medium text-[#53605A]">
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
                      className={`relative h-16 w-20 shrink-0 cursor-pointer overflow-hidden rounded-lg border-2 transition-colors ${
                        active
                          ? "border-[#0B5D46]"
                          : "border-[#E5E8E6] opacity-75 hover:opacity-100"
                      }`}
                    >
                      {slide.kind === "video" ? (
                        <div className="flex h-full w-full flex-col items-center justify-center bg-[#111815] text-white">
                          <Film className="h-4 w-4 text-[#F4B63F]" aria-hidden="true" />
                          <span className="mt-0.5 text-[10px] font-semibold">Video</span>
                        </div>
                      ) : (
                        <ResilientImage
                          src={slide.url}
                          alt={slide.label}
                          referrerPolicy="no-referrer"
                          className="h-full w-full object-cover"
                          fallback={
                            <div className="flex h-full w-full items-center justify-center bg-[#F2F3F2]">
                              <ShoppingBag
                                className="h-4 w-4 text-[#53605A]/55"
                                aria-hidden="true"
                              />
                            </div>
                          }
                        />
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Right Column: Contiguous Purchase Module */}
          <div className="space-y-5 rounded-2xl border border-[#E5E8E6] bg-white p-5 sm:p-7 lg:sticky lg:top-24 lg:col-span-5 lg:self-start">
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-semibold uppercase tracking-[0.08em] text-[#53605A]">
                <span>{product.category || store.businessType}</span>
                {(activeVariant?.sku || product.sku) && (
                  <span className="tabular-nums text-[#79847E]">
                    SKU: {activeVariant?.sku || product.sku}
                  </span>
                )}
              </div>

              <h1
                className="mt-2 text-2xl font-semibold leading-tight tracking-tight text-[var(--sf-ink,#111815)] sm:text-3xl"
                style={{ fontFamily: "var(--sf-font-heading, 'Fraunces', serif)" }}
              >
                {product.name}
              </h1>

              {productReviewSummary.count > 0 && productReviewSummary.avg !== null && (
                <a
                  href="#product-reviews"
                  className="mt-2 inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--sf-accent,#0B5D46)] tabular-nums hover:underline"
                >
                  <Star className="h-3.5 w-3.5 fill-[#D99B26] text-[#D99B26]" aria-hidden="true" />
                  <span>
                    {productReviewSummary.avg.toFixed(1)} ({productReviewSummary.count} verified{" "}
                    {productReviewSummary.count === 1 ? "review" : "reviews"})
                  </span>
                </a>
              )}

              <div className="mt-3 flex flex-wrap items-baseline gap-2.5 tabular-nums">
                <span className="text-2xl font-bold text-[#111815] sm:text-3xl">
                  {formatNaira(effectivePrice)}
                </span>
                {effectiveCompareAt !== null && (
                  <span className="text-base text-[#79847E] line-through">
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
                      : "text-[#0B5D46]"
                }`}
              >
                {isUnavailable
                  ? "Currently out of stock"
                  : typeof effectiveStock === "number"
                    ? `${effectiveStock} in stock · Ready for dispatch`
                    : "In stock · Made / packed to order"}
              </p>
            </div>

            {/* Interactive Variant Selectors */}
            {product.variantOptions && product.variantOptions.length > 0 ? (
              <div className="space-y-3.5 border-t border-[#EBEEEC] pt-4">
                {product.variantOptions.map((opt) => (
                  <div key={opt.id}>
                    <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-[#53605A]">
                      {opt.name}:{" "}
                      <span className="text-[#111815]">{selectedOptions[opt.name]}</span>
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {opt.values.map((val) => {
                        const isSelected = selectedOptions[opt.name] === val;
                        return (
                          <button
                            key={val}
                            type="button"
                            onClick={() => handleOptionSelect(opt.name, val)}
                            className={`min-h-[40px] cursor-pointer rounded-lg border px-3.5 text-xs font-semibold transition-colors sm:text-sm ${
                              isSelected
                                ? "border-[#111815] bg-[#111815] text-white"
                                : "border-[#D8DFDB] bg-white text-[#111815] hover:border-[#0B5D46]"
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
              <div className="space-y-2 border-t border-[#EBEEEC] pt-4">
                <p className="text-xs font-semibold uppercase tracking-wider text-[#53605A]">
                  Select option
                </p>
                <div className="grid grid-cols-1 gap-2">
                  {product.variants.map((v) => {
                    const active = activeVariant?.id === v.id;
                    return (
                      <button
                        key={v.id}
                        type="button"
                        onClick={() => handleVariantButtonClick(v.id)}
                        className={`flex min-h-[44px] cursor-pointer items-center justify-between rounded-lg border px-3.5 text-sm font-semibold transition-colors tabular-nums ${
                          active
                            ? "border-[#0B5D46] bg-[#EEF7F3] text-[#08392C]"
                            : "border-[#D8DFDB] bg-white text-[#111815] hover:border-[#0B5D46]"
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

            {/* Delivery Fee Estimator & Approved Dispatch Standards */}
            {(deliveryAreas.length > 0 || store.trust?.dispatchPolicy) && (
              <div className="space-y-2 rounded-xl border border-[#E5E8E6] bg-[#FAFAF9] p-3.5">
                {deliveryAreas.length > 0 && (
                  <>
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-[#111815]">
                      <MapPin className="h-3.5 w-3.5 text-[#0B5D46]" aria-hidden="true" />
                      <span>Estimate delivery fee</span>
                    </div>
                    <select
                      aria-label="Estimate delivery fee by area"
                      value={selectedEstimatorAreaId}
                      onChange={(e) => setSelectedEstimatorAreaId(e.target.value)}
                      className="min-h-[40px] w-full cursor-pointer rounded-lg border border-[#D8DFDB] bg-white px-3 text-xs font-medium text-[#111815] focus:border-[#0B5D46] focus:outline-none sm:text-sm"
                    >
                      {deliveryAreas.map((area) => (
                        <option key={area.id} value={area.id}>
                          {area.zone} — {area.fee === 0 ? "Free" : formatNaira(area.fee)} (
                          {area.eta})
                        </option>
                      ))}
                      <option value="pickup">Store Pickup — ₦0</option>
                    </select>
                    <div className="flex items-center justify-between text-xs text-[#53605A] tabular-nums">
                      <span>Estimated item + delivery</span>
                      <span className="font-bold text-[#111815]">
                        {estimatorDeliveryFee === null ? "Choose delivery or pickup" : formatNaira(effectivePrice * quantity + estimatorDeliveryFee)}
                      </span>
                    </div>
                  </>
                )}
                {store.trust?.dispatchPolicy && (
                  <div
                    className={`space-y-1 text-xs text-[#4A5550] ${
                      deliveryAreas.length > 0 ? "border-t border-[#E5E8E6] pt-2" : ""
                    }`}
                  >
                    {store.trust.dispatchPolicy.orderCutoff && (
                      <p className="font-medium text-[#111815]">
                        {store.trust.dispatchPolicy.orderCutoff}
                      </p>
                    )}
                    {store.trust.dispatchPolicy.dispatchPartners && (
                      <p>{store.trust.dispatchPolicy.dispatchPartners}</p>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Quantity + Primary Actions */}
            <div className="space-y-3 border-t border-[#EBEEEC] pt-4">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold uppercase tracking-wider text-[#53605A]">
                  Quantity
                </span>
                <div className="inline-flex items-center gap-2">
                  <button
                    type="button"
                    aria-label="Decrease quantity"
                    disabled={quantity <= 1}
                    onClick={() => setQuantity((q) => Math.max(1, q - 1))}
                    className="inline-flex h-10 w-10 cursor-pointer items-center justify-center rounded-lg border border-[#D8DFDB] text-[#111815] hover:bg-[#F3F5F4] disabled:cursor-not-allowed disabled:opacity-40"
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
                    className="inline-flex h-10 w-10 cursor-pointer items-center justify-center rounded-lg border border-[#D8DFDB] text-[#111815] hover:bg-[#F3F5F4] disabled:cursor-not-allowed disabled:opacity-40"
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
                <button
                  type="button"
                  disabled={isUnavailable}
                  onClick={() => handleAddToBag(true)}
                  className="flex min-h-[48px] w-full cursor-pointer items-center justify-center gap-2 rounded-lg bg-[var(--sf-cta-bg,#0B5D46)] px-4 text-sm font-semibold text-[var(--sf-cta-text,#FFFFFF)] transition-colors hover:opacity-90 disabled:cursor-not-allowed disabled:bg-[#E5E8E6] disabled:text-[#79847E]"
                >
                  <span>
                    {isUnavailable
                      ? "Out of stock"
                      : `Buy now · ${formatNaira(effectivePrice * quantity)}`}
                  </span>
                </button>

                <button
                  type="button"
                  disabled={isUnavailable}
                  onClick={() => handleAddToBag(false)}
                  className={`flex min-h-[46px] w-full cursor-pointer items-center justify-center gap-2 rounded-lg border px-4 text-sm font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                    addedFeedback
                      ? "border-[#111815] bg-[#111815] text-white"
                      : "border-[#D8DFDB] bg-white text-[#111815] hover:border-[#111815]"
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
                    className="flex min-h-[40px] w-full cursor-pointer items-center justify-center rounded-lg bg-[#EEF7F3] text-xs font-semibold text-[#08392C] hover:bg-[#DFEFE8]"
                  >
                    Open bag &amp; checkout →
                  </button>
                )}

                {whatsappProductUrl && (
                  <a
                    href={whatsappProductUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex min-h-[46px] w-full items-center justify-center gap-2 rounded-lg border border-[#E5E8E6] bg-[#FAFAF9] px-4 text-sm font-semibold text-[#111815] hover:bg-[#F2F3F2]"
                  >
                    <MessageCircle className="h-4 w-4 text-[#0B5D46]" aria-hidden="true" />
                    <span>Order / Ask on WhatsApp</span>
                  </a>
                )}
              </div>
            </div>

            {/* Description, Product Proof, Sizing/Care & Lead Time */}
            {(product.description ||
              product.quoteNotes ||
              store.trust?.productProof?.sizeAndUsageGuide ||
              store.trust?.productProof?.storageAndCareNote ||
              store.trust?.productProof?.preOrderLeadTime ||
              store.trust?.trackRecordAndFaq?.careAndSizingNote) && (
              <div className="space-y-3 border-t border-[#EBEEEC] pt-4 text-sm leading-relaxed text-[#4A5550]">
                {product.description && <p>{product.description}</p>}
                {product.quoteNotes && (
                  <div className="rounded-lg border border-[#E5E8E6] bg-[#FAFAF9] px-3.5 py-2.5 text-xs text-[#53605A]">
                    {product.quoteNotes}
                  </div>
                )}
                {(store.trust?.productProof?.sizeAndUsageGuide ||
                  store.trust?.trackRecordAndFaq?.careAndSizingNote) && (
                  <div className="space-y-0.5 text-xs text-[#53605A]">
                    <p className="font-semibold text-[#111815]">Sizing, usage &amp; measurements</p>
                    <p>
                      {store.trust?.productProof?.sizeAndUsageGuide ||
                        store.trust?.trackRecordAndFaq?.careAndSizingNote}
                    </p>
                  </div>
                )}
                {store.trust?.productProof?.storageAndCareNote && (
                  <div className="space-y-0.5 text-xs text-[#53605A]">
                    <p className="font-semibold text-[#111815]">Care, storage &amp; shelf life</p>
                    <p>{store.trust.productProof.storageAndCareNote}</p>
                  </div>
                )}
                {store.trust?.productProof?.preOrderLeadTime && (
                  <div className="space-y-0.5 text-xs text-[#53605A]">
                    <p className="font-semibold text-[#111815]">Lead time &amp; dispatch</p>
                    <p className="font-medium text-[#0B5D46]">
                      {store.trust.productProof.preOrderLeadTime}
                    </p>
                  </div>
                )}
              </div>
            )}

            <div className="space-y-2 border-t border-[#EBEEEC] pt-4 text-xs text-[#53605A]">
              <p className="flex items-start gap-2">
                <ShieldCheck
                  className="mt-0.5 h-4 w-4 shrink-0 text-[#0B5D46]"
                  aria-hidden="true"
                />
                <span>
                  Verified store: {store.officialDomain}
                  {store.trust?.identity?.registrationLabel
                    ? ` · ${store.trust.identity.registrationLabel}`
                    : ""}
                </span>
              </p>

              {(store.trust?.productProof?.authenticityGuarantee ||
                store.trust?.trackRecordAndFaq?.authenticityGuarantee) && (
                <p className="flex items-start gap-2">
                  <BadgeCheck
                    className="mt-0.5 h-4 w-4 shrink-0 text-[#0B5D46]"
                    aria-hidden="true"
                  />
                  <span>
                    {store.trust?.productProof?.authenticityGuarantee ||
                      store.trust?.trackRecordAndFaq?.authenticityGuarantee}
                  </span>
                </p>
              )}

              {store.trust?.returnsPolicy &&
                (store.trust.returnsPolicy.returnWindow ||
                  store.trust.returnsPolicy.damagedItemGuarantee) && (
                  <p className="flex items-start gap-2">
                    <RotateCcw
                      className="mt-0.5 h-4 w-4 shrink-0 text-[#0B5D46]"
                      aria-hidden="true"
                    />
                    <span>
                      {store.trust.returnsPolicy.returnWindow ||
                        store.trust.returnsPolicy.damagedItemGuarantee}
                      {store.trust.returnsPolicy.returnWindow &&
                      store.trust.returnsPolicy.refundTimeline
                        ? ` · ${store.trust.returnsPolicy.refundTimeline}`
                        : ""}
                    </span>
                  </p>
                )}

              {(store.trust?.dispatchPolicy?.packagingStandard || store.deliveryNote) && (
                <p className="flex items-start gap-2">
                  <Truck className="mt-0.5 h-4 w-4 shrink-0 text-[#0B5D46]" aria-hidden="true" />
                  <span>
                    {store.trust?.dispatchPolicy?.packagingStandard || store.deliveryNote}
                  </span>
                </p>
              )}

              {store.trust?.paymentTrust?.receiptGuarantee && (
                <p className="pl-6 text-[#4A5550]">{store.trust.paymentTrust.receiptGuarantee}</p>
              )}

              {store.trust?.identity?.physicalAddress && (
                <p className="flex items-start gap-2">
                  <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-[#0B5D46]" aria-hidden="true" />
                  <span>
                    {store.trust.identity.physicalAddress}
                    {store.trust.identity.responseTime
                      ? ` · ${store.trust.identity.responseTime}`
                      : ""}
                  </span>
                </p>
              )}
            </div>
          </div>
        </div>

        {/* Verified Product Reviews & Submission */}
        <section
          id="product-reviews"
          aria-labelledby="product-reviews-heading"
          className="mt-16 border-t border-[var(--sf-border,#E5E8E6)] pt-10"
        >
          <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
            <div>
              <h2
                id="product-reviews-heading"
                className="text-2xl font-semibold text-[var(--sf-ink,#111815)]"
                style={{ fontFamily: "var(--sf-font-heading, 'Fraunces', serif)" }}
              >
                {showingStoreFallbackReviews
                  ? "Verified store reviews"
                  : "Verified customer reviews"}
              </h2>
              <p className="mt-1 text-sm text-[var(--sf-muted,#53605A)]">
                {productReviewSummary.count > 0 && productReviewSummary.avg !== null ? (
                  <span className="tabular-nums">
                    {productReviewSummary.avg.toFixed(1)} out of 5 · {productReviewSummary.count}{" "}
                    verified {productReviewSummary.count === 1 ? "review" : "reviews"} for{" "}
                    {product.name}
                  </span>
                ) : showingStoreFallbackReviews ? (
                  `No reviews for ${product.name} yet — showing verified buyer feedback for ${store.businessName}.`
                ) : (
                  `Ordered ${product.name} from ${store.businessName}? Verify with your order number to leave a review.`
                )}
              </p>
            </div>

            <button
              type="button"
              onClick={() => {
                setReviewFormOpen((v) => !v);
                setReviewError("");
              }}
              className="min-h-[40px] cursor-pointer rounded-lg border border-[var(--sf-border,#D8DFDB)] bg-[var(--sf-surface,#FFFFFF)] px-4 text-xs font-semibold text-[var(--sf-ink,#111815)] hover:border-[var(--sf-accent,#0B5D46)] hover:text-[var(--sf-accent,#0B5D46)] sm:text-sm"
            >
              {reviewFormOpen ? "Cancel review" : "Write a verified review"}
            </button>
          </div>

          {reviewSuccess && (
            <div
              role="status"
              className="mb-5 rounded-xl border border-[#B6D9CC] bg-[#EEF7F3] px-4 py-3 text-xs font-medium text-[#08392C]"
            >
              {reviewSuccess}
            </div>
          )}

          {reviewFormOpen && (
            <form
              onSubmit={(e) => void handleReviewSubmit(e)}
              className="mb-8 rounded-2xl border border-[var(--sf-border,#E5E8E6)] bg-[var(--sf-surface,#FFFFFF)] p-5 sm:p-6"
            >
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <label className="flex flex-col gap-1 text-xs font-semibold text-[var(--sf-ink,#111815)]">
                  <span>Order number *</span>
                  <input
                    type="text"
                    value={reviewOrderNumber}
                    onChange={(e) => setReviewOrderNumber(e.target.value)}
                    placeholder="e.g. 1042"
                    className="min-h-[42px] rounded-lg border border-[#B8C2BD] bg-white px-3 text-sm text-[#111815] focus:border-[var(--sf-accent,#0B5D46)] focus:outline-none"
                  />
                </label>
                <label className="flex flex-col gap-1 text-xs font-semibold text-[var(--sf-ink,#111815)]">
                  <span>Phone number used on order *</span>
                  <input
                    type="tel"
                    value={reviewPhone}
                    onChange={(e) => setReviewPhone(e.target.value)}
                    placeholder="e.g. 0803 123 4567"
                    className="min-h-[42px] rounded-lg border border-[#B8C2BD] bg-white px-3 text-sm text-[#111815] focus:border-[var(--sf-accent,#0B5D46)] focus:outline-none"
                  />
                </label>
              </div>

              <div className="mt-4">
                <p className="mb-1.5 text-xs font-semibold text-[var(--sf-ink,#111815)]">Rating</p>
                <div className="flex items-center gap-1.5">
                  {[1, 2, 3, 4, 5].map((starVal) => (
                    <button
                      key={starVal}
                      type="button"
                      onClick={() => setReviewRating(starVal)}
                      aria-label={`${starVal} star${starVal === 1 ? "" : "s"}`}
                      className="cursor-pointer rounded-md p-1 transition-transform hover:scale-105"
                    >
                      <Star
                        className={`h-5 w-5 ${
                          starVal <= reviewRating
                            ? "fill-[#D99B26] text-[#D99B26]"
                            : "text-[#D8DFDB]"
                        }`}
                        aria-hidden="true"
                      />
                    </button>
                  ))}
                  <span className="ml-2 text-xs font-medium text-[var(--sf-muted,#53605A)] tabular-nums">
                    {reviewRating} / 5
                  </span>
                </div>
              </div>

              <label className="mt-4 flex flex-col gap-1 text-xs font-semibold text-[var(--sf-ink,#111815)]">
                <span>Your review *</span>
                <textarea
                  rows={3}
                  value={reviewComment}
                  onChange={(e) => setReviewComment(e.target.value)}
                  placeholder={`Share product quality, fit, delivery speed, or packaging for ${product.name}...`}
                  className="rounded-lg border border-[#B8C2BD] bg-white p-3 text-sm text-[#111815] focus:border-[var(--sf-accent,#0B5D46)] focus:outline-none"
                />
              </label>

              {reviewError && (
                <p role="alert" className="mt-3 text-xs font-medium text-[#B42318]">
                  {reviewError}
                </p>
              )}

              <div className="mt-4 flex justify-end">
                <button
                  type="submit"
                  disabled={reviewSubmitting}
                  className="min-h-[42px] cursor-pointer rounded-lg bg-[var(--sf-cta-bg,#0B5D46)] px-5 text-xs font-semibold text-[var(--sf-cta-text,#FFFFFF)] hover:opacity-90 disabled:opacity-60 sm:text-sm"
                >
                  {reviewSubmitting ? "Verifying order…" : "Publish verified review"}
                </button>
              </div>
            </form>
          )}

          {displayedReviews.length > 0 ? (
            <div className="divide-y divide-[var(--sf-border,#E5E8E6)] border-y border-[var(--sf-border,#E5E8E6)]">
              {displayedReviews.map((rev) => (
                <blockquote key={rev.id} className="py-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold text-[var(--sf-ink,#111815)]">
                        {rev.authorName}
                      </span>
                      {rev.verifiedPurchase && (
                        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--sf-accent,#0B5D46)]">
                          <BadgeCheck className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Verified buyer</span>
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-0.5 text-[#D99B26]">
                      {Array.from({ length: Math.max(1, Math.min(5, rev.rating)) }).map((_, i) => (
                        <Star key={i} className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                      ))}
                    </div>
                  </div>
                  <p className="mt-1.5 text-sm leading-relaxed text-[var(--sf-muted,#4A5550)]">
                    “{rev.comment}”
                  </p>
                </blockquote>
              ))}
            </div>
          ) : (
            <div className="rounded-xl border border-[var(--sf-border,#E5E8E6)] bg-[var(--sf-surface,#FFFFFF)] px-5 py-6 text-sm text-[var(--sf-muted,#53605A)]">
              No reviews posted yet for {product.name}.
            </div>
          )}
        </section>

        {/* Related Products */}
        {relatedProducts.length > 0 && (
          <section
            aria-labelledby="related-heading"
            className="mt-14 border-t border-[var(--sf-border,#E5E8E6)] pt-10"
          >
            <div className="mb-6 flex items-center justify-between gap-3">
              <h2
                id="related-heading"
                className="text-2xl font-semibold text-[var(--sf-ink,#111815)]"
                style={{ fontFamily: "var(--sf-font-heading, 'Fraunces', serif)" }}
              >
                You might also like
              </h2>
              <Link
                to="/shop/$slug/products"
                params={{ slug }}
                className="text-xs font-semibold text-[var(--sf-accent,#0B5D46)] hover:underline sm:text-sm"
              >
                See all →
              </Link>
            </div>
            <div className="grid grid-cols-2 gap-x-4 gap-y-8 sm:gap-x-6 md:grid-cols-3">
              {relatedProducts.map((rel) => (
                <StorefrontProductCard
                  key={rel.id}
                  slug={slug}
                  product={rel}
                  onQuickAdd={(prod) => {
                    const res = cart.addItem(prod);
                    if (res.added) {
                      trackStorefrontFunnelEvent(store.slug, "add_to_bag", prod.id);
                    }
                    return res;
                  }}
                />
              ))}
            </div>
          </section>
        )}
      </main>

      {/* Compact Sticky Mobile Bottom Buy Bar */}
      {!bagOpen && (
        <div className="fixed bottom-0 left-0 right-0 z-20 border-t border-[var(--sf-border,#E5E8E6)] bg-[var(--sf-surface,#FFFFFF)]/95 px-4 py-2.5 backdrop-blur-sm md:hidden">
          <div className="mx-auto flex max-w-md items-center gap-3">
            <div className="min-w-0 shrink-0 tabular-nums">
              <p className="text-[11px] font-medium text-[var(--sf-muted,#53605A)]">Total</p>
              <p className="text-base font-bold text-[var(--sf-ink,#111815)]">
                {formatNaira(effectivePrice * quantity)}
              </p>
            </div>
            <button
              type="button"
              disabled={isUnavailable}
              onClick={() => handleAddToBag(false)}
              className="min-h-[42px] flex-1 cursor-pointer rounded-lg border border-[var(--sf-border,#D8DFDB)] bg-[var(--sf-surface,#FFFFFF)] px-3 text-xs font-semibold text-[var(--sf-ink,#111815)] disabled:opacity-50"
            >
              {addedFeedback ? "Added ✓" : "Add to bag"}
            </button>
            <button
              type="button"
              disabled={isUnavailable}
              onClick={() => handleAddToBag(true)}
              className="min-h-[42px] flex-1 cursor-pointer rounded-lg bg-[var(--sf-cta-bg,#0B5D46)] px-3 text-xs font-semibold text-[var(--sf-cta-text,#FFFFFF)] disabled:opacity-50"
            >
              Buy now
            </button>
          </div>
        </div>
      )}
    </StorefrontShell>
  );
}
