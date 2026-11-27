import { useEffect, useMemo, useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowRight, ChevronDown, MessageCircle, ShieldCheck, Star, ShoppingBag } from "lucide-react";
import heroFallbackImg from "@/assets/images/storefront_editorial_hero_1795778735834.jpg";
import { StorefrontSections } from "@/components/storefront-sections";
import {
  StorefrontLoadingScreen,
  StorefrontNotFoundScreen,
  StorefrontProductCard,
  StorefrontShell,
  usePublicStorefrontQuery,
} from "@/components/storefront-shell";
import {
  formatProductPriceDisplay,
  getStoreProductCover,
  getTodayStoreStatus,
  useStorefrontCart,
} from "@/lib/storefront-cart";
import { formatNaira, isSafeHttpOrLocalUrl } from "@/lib/storefront-types";

export const Route = createFileRoute("/shop/$slug")({
  head: () => ({
    meta: [
      { title: "Shop on Oja" },
      { name: "description", content: "Browse products and place your order online." },
    ],
  }),
  component: StorefrontLandingPage,
});

function StorefrontLandingPage() {
  const { slug } = Route.useParams();
  const [bagOpen, setBagOpen] = useState(false);
  const [activeCategory, setActiveCategory] = useState("All");
  const [heroImgFailed, setHeroImgFailed] = useState(false);
  const [openFaqId, setOpenFaqId] = useState<string | null>(null);

  const { data: store, isLoading, error } = usePublicStorefrontQuery(slug);
  const cart = useStorefrontCart(store?.slug ?? slug);

  useEffect(() => {
    if (store?.businessName) {
      document.title = `${store.businessName} · ${store.officialDomain}`;
    }
  }, [store?.businessName, store?.officialDomain]);

  const categories = useMemo(() => {
    if (!store) return [];
    const counts = new Map<string, number>();
    for (const p of store.products) {
      const cat = (p.category || "").trim();
      if (!cat) continue;
      counts.set(cat, (counts.get(cat) ?? 0) + 1);
    }
    return Array.from(counts.entries()).map(([name, count]) => ({ name, count }));
  }, [store]);

  const featuredProducts = useMemo(() => {
    if (!store) return [];
    const pool =
      activeCategory === "All"
        ? store.products
        : store.products.filter((p) => (p.category || "").trim() === activeCategory);
    return pool.slice(0, 6);
  }, [store, activeCategory]);

  const heroProduct = useMemo(() => {
    if (!store) return null;
    return (
      store.products.find((p) => {
        const cover = getStoreProductCover(p);
        return Boolean(cover && isSafeHttpOrLocalUrl(cover));
      }) ??
      store.products[0] ??
      null
    );
  }, [store]);

  if (isLoading) return <StorefrontLoadingScreen />;
  if (error || !store) {
    return (
      <StorefrontNotFoundScreen message={error instanceof Error ? error.message : undefined} />
    );
  }

  const todayStatus = getTodayStoreStatus(store.hours);
  const waUrl = store.whatsappPhone
    ? `https://wa.me/${store.whatsappPhone}?text=${encodeURIComponent(
        `Hello ${store.businessName}, I visited ${store.officialDomain} and want to place an order.`,
      )}`
    : null;
  const heroCover = heroProduct ? getStoreProductCover(heroProduct) : undefined;
  const useSellerHeroCover = Boolean(
    !heroImgFailed && heroCover && isSafeHttpOrLocalUrl(heroCover),
  );
  const reviews = store.reviews ?? [];
  const deliveryAreas = store.deliveryAreas ?? [];
  const trust = store.trust;
  const identityTrust = trust?.identity;
  const returnsTrust = trust?.returnsPolicy;
  const dispatchTrust = trust?.dispatchPolicy;
  const paymentTrust = trust?.paymentTrust;
  const trackTrust = trust?.trackRecordAndFaq;

  const hasDispatchBand = deliveryAreas.length > 0 || Boolean(dispatchTrust);
  const hasTrustDetailsBand = Boolean(
    returnsTrust || paymentTrust || identityTrust || trackTrust,
  );
  const hasLeftPolicies = Boolean(returnsTrust || paymentTrust || identityTrust);
  const hasRightTrackOrFaqs = Boolean(
    trackTrust &&
      (trackTrust.ordersFulfilledLabel ||
        trackTrust.authenticityGuarantee ||
        trackTrust.careAndSizingNote ||
        trackTrust.faqs.length > 0),
  );

  return (
    <StorefrontShell
      store={store}
      slug={slug}
      activeNav="home"
      cartItems={cart.items}
      bagCount={cart.totalCount}
      bagSubtotal={cart.subtotal}
      onUpdateQuantity={cart.updateQuantity}
      onRemoveLine={cart.removeLine}
      onClearCart={cart.clearCart}
      bagOpen={bagOpen}
      setBagOpen={setBagOpen}
    >
      {/* Band 1: Editorial Split Hero + Hairline Store Commitments Strip */}
      <section className="border-b border-[#E5E8E6] bg-white">
        <div className="mx-auto max-w-6xl px-4 pb-8 pt-6 sm:px-6 sm:pb-12 sm:pt-12">
          <div className="grid grid-cols-1 items-stretch gap-8 lg:grid-cols-12 lg:gap-12">
            {/* Left Copy Column */}
            <div className="flex flex-col justify-center space-y-5 lg:col-span-6 lg:py-4">
              <div className="flex flex-wrap items-center gap-2 text-xs font-medium uppercase tracking-[0.1em] text-[#53605A]">
                <span>{store.businessType}</span>
                {store.city && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>{store.city}</span>
                  </>
                )}
                {identityTrust?.operatingSince && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>{identityTrust.operatingSince}</span>
                  </>
                )}
                {todayStatus && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="text-[#0B5D46]">{todayStatus.label}</span>
                  </>
                )}
              </div>

              <h1
                className="font-['Fraunces',serif] font-semibold tracking-tight text-[#111815] [text-wrap:balance]"
                style={{ fontSize: "clamp(2.2rem, 4vw, 3.4rem)", lineHeight: 1.07 }}
              >
                {store.headline || store.businessName}
              </h1>

              {(store.about || store.tagline) && (
                <p className="max-w-lg text-[15px] leading-[1.65] text-[#4A5550] sm:text-base">
                  {store.about || store.tagline}
                </p>
              )}

              <div className="flex flex-wrap items-center gap-3 pt-1">
                <Link
                  to="/shop/$slug/products"
                  params={{ slug }}
                  className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-lg bg-[#0B5D46] px-6 text-sm font-semibold text-white transition-colors hover:bg-[#084735]"
                >
                  <span>{store.products.length > 0 ? "Shop collection" : "Browse catalog"}</span>
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </Link>

                {waUrl && (
                  <a
                    href={waUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-lg border border-[#D8DFDB] bg-white px-5 text-sm font-semibold text-[#111815] transition-colors hover:border-[#111815]"
                  >
                    <MessageCircle className="h-4 w-4 text-[#0B5D46]" aria-hidden="true" />
                    <span>Message on WhatsApp</span>
                  </a>
                )}
              </div>
            </div>

            {/* Right Architectural Visual Frame */}
            <div className="lg:col-span-6">
              {heroProduct ? (
                <Link
                  to="/shop/$slug/products/$productId"
                  params={{ slug, productId: heroProduct.id }}
                  className="group relative block h-full min-h-[300px] overflow-hidden rounded-2xl bg-[#F2F3F2] sm:min-h-[380px] lg:min-h-[440px]"
                >
                  <img
                    src={useSellerHeroCover ? heroCover : heroFallbackImg}
                    alt={heroProduct.name}
                    referrerPolicy="no-referrer"
                    onError={() => setHeroImgFailed(true)}
                    className="h-full w-full object-cover object-center transition-transform duration-500 group-hover:scale-[1.03]"
                  />
                  <div className="absolute inset-0 bg-gradient-to-t from-black/75 via-black/20 to-transparent" />
                  <div className="absolute inset-x-0 bottom-0 flex items-end justify-between gap-4 p-5 text-white sm:p-6">
                    <div className="min-w-0">
                      <p className="text-[11px] font-medium uppercase tracking-[0.1em] text-white/80">
                        Featured release
                      </p>
                      <p className="mt-1 truncate font-['Fraunces',serif] text-xl font-semibold sm:text-2xl">
                        {heroProduct.name}
                      </p>
                    </div>
                    <div className="shrink-0 text-right tabular-nums">
                      <p className="text-base font-semibold sm:text-lg">
                        {formatProductPriceDisplay(heroProduct)}
                      </p>
                      <p className="mt-0.5 text-xs font-medium text-white/90 group-hover:underline">
                        View details →
                      </p>
                    </div>
                  </div>
                </Link>
              ) : (
                <div className="relative h-full min-h-[300px] overflow-hidden rounded-2xl bg-[#F2F3F2] sm:min-h-[380px] lg:min-h-[440px]">
                  <img
                    src={heroFallbackImg}
                    alt={`${store.businessName} showcase`}
                    className="h-full w-full object-cover object-center"
                  />
                  <div className="absolute inset-0 bg-gradient-to-t from-black/65 via-black/15 to-transparent" />
                  <div className="absolute inset-x-0 bottom-0 p-5 text-white sm:p-6">
                    <p className="text-[11px] font-medium uppercase tracking-[0.1em] text-white/80">
                      {store.officialDomain}
                    </p>
                    <p className="mt-1 font-['Fraunces',serif] text-xl font-semibold">
                      Direct online &amp; WhatsApp ordering
                    </p>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* 4-Column Quiet Architectural Commitments Strip */}
          <div className="mt-10 grid grid-cols-2 divide-y divide-[#E5E8E6] border-t border-[#E5E8E6] pt-6 sm:grid-cols-4 sm:divide-x sm:divide-y-0">
            <div className="py-2 pr-4 sm:py-0">
              <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#64706A]">
                Official store
              </p>
              <p className="mt-1 truncate text-sm font-semibold text-[#111815]">
                {store.officialDomain}
              </p>
            </div>
            <div className="py-2 pl-4 sm:px-5 sm:py-0">
              <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#64706A]">
                Dispatch &amp; delivery
              </p>
              <p className="mt-1 truncate text-sm font-semibold text-[#111815]">
                {store.deliveryNote ||
                  (store.city ? `Ships from ${store.city}` : "Nationwide delivery")}
              </p>
            </div>
            <div className="py-2 pr-4 sm:px-5 sm:py-0">
              <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#64706A]">
                Payments
              </p>
              <p className="mt-1 truncate text-sm font-semibold text-[#111815]">
                {store.paystackConfigured
                  ? "Paystack & bank transfer"
                  : "WhatsApp order & confirmation"}
              </p>
            </div>
            <div className="py-2 pl-4 sm:py-0 sm:pl-5">
              <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[#64706A]">
                {trackTrust?.ordersFulfilledLabel ? "Track record" : "Catalog"}
              </p>
              <p className="mt-1 truncate text-sm font-semibold text-[#111815] tabular-nums">
                {trackTrust?.ordersFulfilledLabel ||
                  `${store.products.length} ${store.products.length === 1 ? "item" : "items"} live`}
              </p>
            </div>
          </div>
        </div>
      </section>

      <main className="mx-auto max-w-6xl space-y-16 px-4 py-12 sm:space-y-20 sm:px-6 sm:py-16">
        {/* Band 2: Featured Collection */}
        <section aria-labelledby="featured-heading">
          <div className="mb-8 flex flex-col justify-between gap-4 border-b border-[#E5E8E6] pb-5 sm:flex-row sm:items-end">
            <div>
              <h2
                id="featured-heading"
                className="font-['Fraunces',serif] text-2xl font-semibold tracking-tight text-[#111815] sm:text-3xl"
              >
                Featured collection
              </h2>
              <p className="mt-1.5 text-sm text-[#53605A]">
                Select any piece to view photos, videos, size or pack options, and delivery rates.
              </p>
            </div>

            {store.products.length > 0 && (
              <Link
                to="/shop/$slug/products"
                params={{ slug }}
                className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-sm font-semibold text-[#0B5D46] hover:underline"
              >
                <span>View all {store.products.length} products</span>
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </Link>
            )}
          </div>

          {categories.length > 1 && (
            <div
              role="tablist"
              aria-label="Filter featured collection by category"
              className="mb-7 flex items-center gap-1.5 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            >
              <button
                type="button"
                role="tab"
                aria-selected={activeCategory === "All"}
                onClick={() => setActiveCategory("All")}
                className={`min-h-[36px] shrink-0 cursor-pointer whitespace-nowrap rounded-lg px-3.5 text-xs font-semibold transition-colors ${
                  activeCategory === "All"
                    ? "bg-[#111815] text-white"
                    : "bg-[#EFEFED] text-[#4A5550] hover:text-[#111815]"
                }`}
              >
                All ({store.products.length})
              </button>
              {categories.map((cat) => (
                <button
                  key={cat.name}
                  type="button"
                  role="tab"
                  aria-selected={activeCategory === cat.name}
                  onClick={() => setActiveCategory(cat.name)}
                  className={`min-h-[36px] shrink-0 cursor-pointer whitespace-nowrap rounded-lg px-3.5 text-xs font-semibold transition-colors tabular-nums ${
                    activeCategory === cat.name
                      ? "bg-[#111815] text-white"
                      : "bg-[#EFEFED] text-[#4A5550] hover:text-[#111815]"
                  }`}
                >
                  {cat.name} ({cat.count})
                </button>
              ))}
            </div>
          )}

          {featuredProducts.length === 0 ? (
            <div className="rounded-2xl border border-[#E5E8E6] bg-white p-10 text-center text-sm text-[#53605A]">
              Products are being prepared for this storefront. Message us on WhatsApp above to
              request current availability.
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-x-4 gap-y-8 sm:gap-x-6 sm:gap-y-10 md:grid-cols-3">
              {featuredProducts.map((product) => (
                <StorefrontProductCard
                  key={product.id}
                  slug={slug}
                  product={product}
                  onQuickAdd={(prod) => cart.addItem(prod)}
                />
              ))}
            </div>
          )}
        </section>

        {/* Band 3: Transparent Delivery Rates, Dispatch Standards & Verified Buyer Reviews */}
        {(hasDispatchBand || reviews.length > 0) && (
          <section className="grid grid-cols-1 gap-10 border-t border-[#E5E8E6] pt-12 lg:grid-cols-12 lg:gap-12">
            {hasDispatchBand && (
              <div className={reviews.length > 0 ? "lg:col-span-5" : "lg:col-span-12"}>
                <h2 className="font-['Fraunces',serif] text-2xl font-semibold tracking-tight text-[#111815]">
                  Delivery rates &amp; dispatch
                </h2>
                <p className="mt-1.5 text-sm text-[#53605A]">
                  Transparent fees calculated at checkout before you pay.
                </p>

                {deliveryAreas.length > 0 && (
                  <div className="mt-5 divide-y divide-[#E5E8E6] border-y border-[#E5E8E6]">
                    {deliveryAreas.slice(0, 6).map((area) => (
                      <div
                        key={area.id}
                        className="flex items-center justify-between gap-4 py-3.5 text-sm"
                      >
                        <div>
                          <p className="font-semibold text-[#111815]">{area.zone}</p>
                          <p className="text-xs text-[#53605A]">{area.eta}</p>
                        </div>
                        <span className="font-semibold text-[#111815] tabular-nums">
                          {area.fee === 0 ? "Free" : formatNaira(area.fee)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                {dispatchTrust && (
                  <dl className="mt-5 divide-y divide-[#E5E8E6] border-y border-[#E5E8E6] text-sm">
                    {dispatchTrust.orderCutoff && (
                      <div className="flex flex-col justify-between gap-1 py-3 sm:flex-row sm:gap-4">
                        <dt className="shrink-0 font-medium text-[#53605A]">Dispatch cutoff</dt>
                        <dd className="font-medium text-[#111815] sm:text-right">
                          {dispatchTrust.orderCutoff}
                        </dd>
                      </div>
                    )}
                    {dispatchTrust.dispatchPartners && (
                      <div className="flex flex-col justify-between gap-1 py-3 sm:flex-row sm:gap-4">
                        <dt className="shrink-0 font-medium text-[#53605A]">Couriers</dt>
                        <dd className="font-medium text-[#111815] sm:text-right">
                          {dispatchTrust.dispatchPartners}
                        </dd>
                      </div>
                    )}
                    {dispatchTrust.paymentTerms && (
                      <div className="flex flex-col justify-between gap-1 py-3 sm:flex-row sm:gap-4">
                        <dt className="shrink-0 font-medium text-[#53605A]">Payment terms</dt>
                        <dd className="font-medium text-[#111815] sm:text-right">
                          {dispatchTrust.paymentTerms}
                        </dd>
                      </div>
                    )}
                    {dispatchTrust.packagingStandard && (
                      <div className="flex flex-col justify-between gap-1 py-3 sm:flex-row sm:gap-4">
                        <dt className="shrink-0 font-medium text-[#53605A]">Packaging</dt>
                        <dd className="font-medium text-[#111815] sm:text-right">
                          {dispatchTrust.packagingStandard}
                        </dd>
                      </div>
                    )}
                  </dl>
                )}
              </div>
            )}

            {reviews.length > 0 && (
              <div className={hasDispatchBand ? "lg:col-span-7" : "lg:col-span-12"}>
                <h2 className="font-['Fraunces',serif] text-2xl font-semibold tracking-tight text-[#111815]">
                  Verified customer reviews
                </h2>
                <p className="mt-1.5 text-sm text-[#53605A]">
                  Feedback from completed orders with {store.businessName}.
                </p>
                <div className="mt-5 divide-y divide-[#E5E8E6] border-y border-[#E5E8E6]">
                  {reviews.slice(0, 3).map((rev) => (
                    <blockquote key={rev.id} className="py-4">
                      <div className="flex items-center justify-between gap-3">
                        <span className="text-sm font-semibold text-[#111815]">
                          {rev.authorName}
                        </span>
                        <div className="flex items-center gap-0.5 text-[#D99B26]">
                          {Array.from({ length: Math.max(1, Math.min(5, rev.rating)) }).map(
                            (_, i) => (
                              <Star
                                key={i}
                                className="h-3.5 w-3.5 fill-current"
                                aria-hidden="true"
                              />
                            ),
                          )}
                        </div>
                      </div>
                      <p className="mt-1.5 text-sm leading-relaxed text-[#4A5550]">
                        “{rev.comment}”
                      </p>
                    </blockquote>
                  ))}
                </div>
              </div>
            )}
          </section>
        )}

        {/* Band 4: Approved Buyer Policies, Verified Seller Info & Store FAQs */}
        {hasTrustDetailsBand && (
          <section className="grid grid-cols-1 gap-10 border-t border-[#E5E8E6] pt-12 lg:grid-cols-12 lg:gap-12">
            {hasLeftPolicies && (
              <div className={hasRightTrackOrFaqs ? "lg:col-span-6" : "lg:col-span-12"}>
                <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.08em] text-[#0B5D46]">
                  <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                  <span>Verified policies &amp; store details</span>
                </div>
                <h2 className="mt-2 font-['Fraunces',serif] text-2xl font-semibold tracking-tight text-[#111815]">
                  Shop with confidence
                </h2>

                <div className="mt-6 space-y-6">
                  {returnsTrust && (
                    <div>
                      <h3 className="text-xs font-semibold uppercase tracking-[0.08em] text-[#53605A]">
                        Returns &amp; Buyer Protection
                      </h3>
                      <dl className="mt-2 divide-y divide-[#E5E8E6] border-y border-[#E5E8E6] text-sm">
                        {returnsTrust.returnWindow && (
                          <div className="flex flex-col justify-between gap-1 py-3 sm:flex-row sm:gap-4">
                            <dt className="shrink-0 text-[#53605A]">Return window</dt>
                            <dd className="font-medium text-[#111815] sm:text-right">
                              {returnsTrust.returnWindow}
                            </dd>
                          </div>
                        )}
                        {returnsTrust.refundTimeline && (
                          <div className="flex flex-col justify-between gap-1 py-3 sm:flex-row sm:gap-4">
                            <dt className="shrink-0 text-[#53605A]">Refund speed</dt>
                            <dd className="font-medium text-[#111815] sm:text-right">
                              {returnsTrust.refundTimeline}
                            </dd>
                          </div>
                        )}
                        {returnsTrust.damagedItemGuarantee && (
                          <div className="py-3">
                            <dt className="text-xs font-medium text-[#53605A]">
                              Damaged or wrong item cover
                            </dt>
                            <dd className="mt-1 leading-relaxed text-[#111815]">
                              {returnsTrust.damagedItemGuarantee}
                            </dd>
                          </div>
                        )}
                        {returnsTrust.cancellationPolicy && (
                          <div className="py-3">
                            <dt className="text-xs font-medium text-[#53605A]">Cancellations</dt>
                            <dd className="mt-1 leading-relaxed text-[#111815]">
                              {returnsTrust.cancellationPolicy}
                            </dd>
                          </div>
                        )}
                      </dl>
                    </div>
                  )}

                  {paymentTrust && (
                    <div>
                      <h3 className="text-xs font-semibold uppercase tracking-[0.08em] text-[#53605A]">
                        Payment Transparency
                      </h3>
                      <dl className="mt-2 divide-y divide-[#E5E8E6] border-y border-[#E5E8E6] text-sm">
                        {(paymentTrust.verifiedAccountName || paymentTrust.bankName) && (
                          <div className="flex flex-col justify-between gap-1 py-3 sm:flex-row sm:gap-4">
                            <dt className="shrink-0 text-[#53605A]">Verified account</dt>
                            <dd className="font-medium text-[#111815] sm:text-right">
                              {[paymentTrust.verifiedAccountName, paymentTrust.bankName]
                                .filter(Boolean)
                                .join(" · ")}
                            </dd>
                          </div>
                        )}
                        {paymentTrust.receiptGuarantee && (
                          <div className="py-3 text-[#111815]">
                            {paymentTrust.receiptGuarantee}
                          </div>
                        )}
                        {paymentTrust.noHiddenFeesNote && (
                          <div className="py-3 text-[#4A5550]">
                            {paymentTrust.noHiddenFeesNote}
                          </div>
                        )}
                      </dl>
                    </div>
                  )}

                  {identityTrust && (
                    <div>
                      <h3 className="text-xs font-semibold uppercase tracking-[0.08em] text-[#53605A]">
                        Business Identity &amp; Support
                      </h3>
                      <dl className="mt-2 divide-y divide-[#E5E8E6] border-y border-[#E5E8E6] text-sm">
                        {identityTrust.physicalAddress && (
                          <div className="flex flex-col justify-between gap-1 py-3 sm:flex-row sm:gap-4">
                            <dt className="shrink-0 text-[#53605A]">Address</dt>
                            <dd className="font-medium text-[#111815] sm:text-right">
                              {identityTrust.physicalAddress}
                            </dd>
                          </div>
                        )}
                        {identityTrust.pickupHours && (
                          <div className="flex flex-col justify-between gap-1 py-3 sm:flex-row sm:gap-4">
                            <dt className="shrink-0 text-[#53605A]">Pickup hours</dt>
                            <dd className="font-medium text-[#111815] sm:text-right">
                              {identityTrust.pickupHours}
                            </dd>
                          </div>
                        )}
                        {identityTrust.registrationLabel && (
                          <div className="flex flex-col justify-between gap-1 py-3 sm:flex-row sm:gap-4">
                            <dt className="shrink-0 text-[#53605A]">Registration</dt>
                            <dd className="font-medium text-[#111815] sm:text-right">
                              {identityTrust.registrationLabel}
                            </dd>
                          </div>
                        )}
                        {(identityTrust.supportPhone || identityTrust.supportEmail) && (
                          <div className="flex flex-col justify-between gap-1 py-3 sm:flex-row sm:gap-4">
                            <dt className="shrink-0 text-[#53605A]">Direct support</dt>
                            <dd className="font-medium text-[#111815] sm:text-right">
                              {[identityTrust.supportPhone, identityTrust.supportEmail]
                                .filter(Boolean)
                                .join(" · ")}
                            </dd>
                          </div>
                        )}
                        {identityTrust.responseTime && (
                          <div className="flex flex-col justify-between gap-1 py-3 sm:flex-row sm:gap-4">
                            <dt className="shrink-0 text-[#53605A]">Response time</dt>
                            <dd className="font-medium text-[#0B5D46] sm:text-right">
                              {identityTrust.responseTime}
                            </dd>
                          </div>
                        )}
                      </dl>
                    </div>
                  )}
                </div>
              </div>
            )}

            {hasRightTrackOrFaqs && trackTrust && (
              <div className={hasLeftPolicies ? "lg:col-span-6" : "lg:col-span-12"}>
                <h2 className="font-['Fraunces',serif] text-2xl font-semibold tracking-tight text-[#111815]">
                  {trackTrust.faqs.length > 0
                    ? "Frequently asked questions"
                    : "Quality & authenticity"}
                </h2>

                {(trackTrust.authenticityGuarantee || trackTrust.careAndSizingNote) && (
                  <div className="mt-4 space-y-2.5 border-b border-[#E5E8E6] pb-5 text-sm leading-relaxed text-[#4A5550]">
                    {trackTrust.authenticityGuarantee && (
                      <p className="font-medium text-[#111815]">
                        {trackTrust.authenticityGuarantee}
                      </p>
                    )}
                    {trackTrust.careAndSizingNote && <p>{trackTrust.careAndSizingNote}</p>}
                  </div>
                )}

                {trackTrust.faqs.length > 0 && (
                  <div className="mt-2 divide-y divide-[#E5E8E6] border-b border-[#E5E8E6]">
                    {trackTrust.faqs.map((faq) => {
                      const isOpen = openFaqId === faq.id;
                      return (
                        <div key={faq.id}>
                          <button
                            type="button"
                            aria-expanded={isOpen}
                            onClick={() => setOpenFaqId(isOpen ? null : faq.id)}
                            className="flex min-h-[52px] w-full cursor-pointer items-center justify-between gap-4 py-3.5 text-left text-sm font-semibold text-[#111815] transition-colors hover:text-[#0B5D46]"
                          >
                            <span>{faq.question}</span>
                            <ChevronDown
                              className={`h-4 w-4 shrink-0 text-[#53605A] transition-transform duration-200 ${
                                isOpen ? "rotate-180" : ""
                              }`}
                              aria-hidden="true"
                            />
                          </button>
                          {isOpen && (
                            <p className="pb-4 text-sm leading-relaxed text-[#4A5550]">
                              {faq.answer}
                            </p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </section>
        )}

        {/* Band 5: Custom Storefront Sections */}
        {store.sections.length > 0 && (
          <div className="border-t border-[#E5E8E6] pt-12">
            <StorefrontSections sections={store.sections} slug={slug} />
          </div>
        )}
      </main>

      {/* Compact Sticky Mobile Bottom Bag Bar (<=15% viewport height) */}
      {cart.totalCount > 0 && !bagOpen && (
        <div className="sticky bottom-3 z-20 mx-auto w-full max-w-md px-4 md:hidden">
          <button
            type="button"
            onClick={() => setBagOpen(true)}
            className="flex min-h-[46px] w-full cursor-pointer items-center justify-between rounded-xl bg-[#111815] px-4 text-sm font-semibold text-white shadow-lg"
          >
            <span className="inline-flex items-center gap-2 tabular-nums">
              <ShoppingBag className="h-4 w-4 text-[#F4B63F]" aria-hidden="true" />
              <span>View bag ({cart.totalCount})</span>
            </span>
            <span className="font-bold tabular-nums">{formatNaira(cart.subtotal)}</span>
          </button>
        </div>
      )}
    </StorefrontShell>
  );
}
