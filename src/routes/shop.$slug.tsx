import { useEffect, useMemo, useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import {
  ArrowRight,
  ChevronDown,
  MessageCircle,
  ShieldCheck,
  Star,
  ShoppingBag,
} from "lucide-react";
import heroFallbackImg from "@/assets/images/storefront_editorial_hero_1795778735834.jpg";
import { ResilientImage } from "@/components/resilient-image";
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
import { buildStorefrontRouteHead } from "@/lib/storefront-seo";
import { fetchPublicStorefrontServerFn } from "@/lib/storefront-ssr";
import { trackStorefrontFunnelEvent } from "@/lib/storefront-sync";

export const Route = createFileRoute("/shop/$slug")({
  loader: ({ params }) => fetchPublicStorefrontServerFn({ data: { slug: params.slug } }),
  head: ({ loaderData, params }) =>
    buildStorefrontRouteHead({
      store: loaderData,
      slug: params.slug,
      page: "home",
    }),
  component: StorefrontLandingPage,
});

function StorefrontLandingPage() {
  const { slug } = Route.useParams();
  const loaderData = Route.useLoaderData();
  const [bagOpen, setBagOpen] = useState(false);
  const [activeCategory, setActiveCategory] = useState("All");
  const [openFaqId, setOpenFaqId] = useState<string | null>(null);

  const { data: store, isLoading, error } = usePublicStorefrontQuery(slug, loaderData);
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
  const customHeroUrl =
    store.theme?.heroImageUrl && isSafeHttpOrLocalUrl(store.theme.heroImageUrl)
      ? store.theme.heroImageUrl
      : undefined;
  const heroCover = heroProduct ? getStoreProductCover(heroProduct) : undefined;
  const resolvedHeroSrc =
    customHeroUrl ?? (heroCover && isSafeHttpOrLocalUrl(heroCover) ? heroCover : undefined);
  const reviews = store.reviews ?? [];
  const averageRating =
    reviews.length > 0
      ? reviews.reduce((sum, r) => sum + Math.max(1, Math.min(5, r.rating)), 0) / reviews.length
      : null;

  const deliveryAreas = store.deliveryAreas ?? [];
  const trust = store.trust;
  const identityTrust = trust?.identity;
  const returnsTrust = trust?.returnsPolicy;
  const dispatchTrust = trust?.dispatchPolicy;
  const paymentTrust = trust?.paymentTrust;
  const productProofTrust = trust?.productProof;
  const trackTrust = trust?.trackRecordAndFaq;

  const hasFounderPhoto = Boolean(
    identityTrust?.founderPhotoUrl && isSafeHttpOrLocalUrl(identityTrust.founderPhotoUrl),
  );
  const hasBrandStoryBand = Boolean(identityTrust && (identityTrust.brandStory || hasFounderPhoto));
  const testimonials = trackTrust?.testimonials ?? [];

  const resolvedAuthenticity =
    productProofTrust?.authenticityGuarantee || trackTrust?.authenticityGuarantee || "";
  const resolvedSizingGuide =
    productProofTrust?.sizeAndUsageGuide || trackTrust?.careAndSizingNote || "";
  const resolvedStorageCare = productProofTrust?.storageAndCareNote || "";
  const resolvedLeadTime = productProofTrust?.preOrderLeadTime || "";
  const hasProductProofDetails = Boolean(
    resolvedAuthenticity || resolvedSizingGuide || resolvedStorageCare || resolvedLeadTime,
  );

  const hasDispatchBand = deliveryAreas.length > 0 || Boolean(dispatchTrust);
  const hasLeftPolicies = Boolean(returnsTrust || paymentTrust || identityTrust);
  const hasRightTrackOrFaqs = Boolean(
    hasProductProofDetails || (trackTrust && trackTrust.faqs.length > 0),
  );
  const hasTrustDetailsBand = hasLeftPolicies || hasRightTrackOrFaqs;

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
      <section className="border-b border-[var(--sf-border,#E5E8E6)] bg-[var(--sf-surface,#FFFFFF)]">
        <div className="mx-auto max-w-6xl px-4 pb-8 pt-6 sm:px-6 sm:pb-12 sm:pt-12">
          <div className="grid grid-cols-1 items-stretch gap-8 lg:grid-cols-12 lg:gap-12">
            {/* Left Copy Column */}
            <div className="flex flex-col justify-center space-y-5 lg:col-span-6 lg:py-4">
              <div className="flex flex-wrap items-center gap-2 text-xs font-medium uppercase tracking-[0.1em] text-[var(--sf-muted,#53605A)]">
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
                    <span className="text-[var(--sf-accent,#0B5D46)]">{todayStatus.label}</span>
                  </>
                )}
              </div>

              <h1
                className="font-semibold tracking-tight text-[var(--sf-ink,#111815)] [text-wrap:balance]"
                style={{
                  fontFamily: "var(--sf-font-heading, 'Fraunces', serif)",
                  fontSize: "clamp(2.2rem, 4vw, 3.4rem)",
                  lineHeight: 1.07,
                }}
              >
                {store.headline || store.businessName}
              </h1>

              {(store.about || store.tagline) && (
                <p className="max-w-lg text-[15px] leading-[1.65] text-[var(--sf-muted,#4A5550)] sm:text-base">
                  {store.about || store.tagline}
                </p>
              )}

              <div className="flex flex-wrap items-center gap-3 pt-1">
                <Link
                  to="/shop/$slug/products"
                  params={{ slug }}
                  className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-lg bg-[var(--sf-cta-bg,#0B5D46)] px-6 text-sm font-semibold text-[var(--sf-cta-text,#FFFFFF)] transition-colors hover:opacity-90"
                >
                  <span>{store.products.length > 0 ? "Shop collection" : "Browse catalog"}</span>
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </Link>

                {waUrl && (
                  <a
                    href={waUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex min-h-[48px] items-center justify-center gap-2 rounded-lg border border-[var(--sf-border,#D8DFDB)] bg-[var(--sf-surface,#FFFFFF)] px-5 text-sm font-semibold text-[var(--sf-ink,#111815)] transition-colors hover:border-[var(--sf-ink,#111815)]"
                  >
                    <MessageCircle
                      className="h-4 w-4 text-[var(--sf-accent,#0B5D46)]"
                      aria-hidden="true"
                    />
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
                  className="group relative block h-full min-h-[300px] overflow-hidden rounded-2xl bg-[var(--sf-subtle,#F2F3F2)] sm:min-h-[380px] lg:min-h-[440px]"
                >
                  <ResilientImage
                    src={resolvedHeroSrc}
                    alt={heroProduct.name}
                    referrerPolicy="no-referrer"
                    fallback={
                      <img
                        src={heroFallbackImg}
                        alt={heroProduct.name}
                        className="h-full w-full object-cover object-center transition-transform duration-500 group-hover:scale-[1.03]"
                      />
                    }
                    className="h-full w-full object-cover object-center transition-transform duration-500 group-hover:scale-[1.03]"
                  />
                  <div className="absolute inset-0 bg-gradient-to-t from-black/75 via-black/20 to-transparent" />
                  <div className="absolute inset-x-0 bottom-0 flex items-end justify-between gap-4 p-5 text-white sm:p-6">
                    <div className="min-w-0">
                      <p className="text-[11px] font-medium uppercase tracking-[0.1em] text-white/80">
                        Featured release
                      </p>
                      <p
                        className="mt-1 truncate text-xl font-semibold sm:text-2xl"
                        style={{ fontFamily: "var(--sf-font-heading, 'Fraunces', serif)" }}
                      >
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
                <div className="relative h-full min-h-[300px] overflow-hidden rounded-2xl bg-[var(--sf-subtle,#F2F3F2)] sm:min-h-[380px] lg:min-h-[440px]">
                  <ResilientImage
                    src={resolvedHeroSrc}
                    alt={`${store.businessName} showcase`}
                    referrerPolicy="no-referrer"
                    fallback={
                      <img
                        src={heroFallbackImg}
                        alt={`${store.businessName} showcase`}
                        className="h-full w-full object-cover object-center"
                      />
                    }
                    className="h-full w-full object-cover object-center"
                  />
                  <div className="absolute inset-0 bg-gradient-to-t from-black/65 via-black/15 to-transparent" />
                  <div className="absolute inset-x-0 bottom-0 p-5 text-white sm:p-6">
                    <p className="text-[11px] font-medium uppercase tracking-[0.1em] text-white/80">
                      {store.officialDomain}
                    </p>
                    <p
                      className="mt-1 text-xl font-semibold"
                      style={{ fontFamily: "var(--sf-font-heading, 'Fraunces', serif)" }}
                    >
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
                {trackTrust?.ordersFulfilledLabel || averageRating ? "Track record" : "Catalog"}
              </p>
              <p className="mt-1 truncate text-sm font-semibold text-[#111815] tabular-nums">
                {trackTrust?.ordersFulfilledLabel ||
                  (averageRating
                    ? `${averageRating.toFixed(1)} ★ (${reviews.length} ${reviews.length === 1 ? "review" : "reviews"})`
                    : `${store.products.length} ${store.products.length === 1 ? "item" : "items"} live`)}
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
                className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-sm font-semibold text-[var(--sf-accent,#0B5D46)] hover:underline"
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
                    ? "bg-[var(--sf-cta-bg,#111815)] text-[var(--sf-cta-text,#FFFFFF)]"
                    : "bg-[var(--sf-subtle,#EFEFED)] text-[var(--sf-muted,#4A5550)] hover:text-[var(--sf-ink,#111815)]"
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
                      ? "bg-[var(--sf-cta-bg,#111815)] text-[var(--sf-cta-text,#FFFFFF)]"
                      : "bg-[var(--sf-subtle,#EFEFED)] text-[var(--sf-muted,#4A5550)] hover:text-[var(--sf-ink,#111815)]"
                  }`}
                >
                  {cat.name} ({cat.count})
                </button>
              ))}
            </div>
          )}

          {featuredProducts.length === 0 ? (
            <div className="rounded-2xl border border-[var(--sf-border,#E5E8E6)] bg-[var(--sf-surface,#FFFFFF)] p-10 text-center text-sm text-[var(--sf-muted,#53605A)]">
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
          )}
        </section>

        {/* Approved Brand Story & Founder / Team Showcase */}
        {hasBrandStoryBand && identityTrust && (
          <section
            aria-labelledby="story-heading"
            className="grid grid-cols-1 items-center gap-8 border-t border-[#E5E8E6] pt-12 lg:grid-cols-12 lg:gap-12"
          >
            {hasFounderPhoto && (
              <div className="overflow-hidden rounded-2xl border border-[#E5E8E6] bg-[#F2F3F2] lg:col-span-5">
                <ResilientImage
                  src={identityTrust.founderPhotoUrl}
                  alt={`Inside ${store.businessName}`}
                  referrerPolicy="no-referrer"
                  className="aspect-[4/3] w-full object-cover object-center"
                  fallback={
                    <div className="flex aspect-[4/3] w-full flex-col items-center justify-center gap-2 bg-[#EFEFED] p-6 text-center">
                      <ShieldCheck className="h-8 w-8 text-[#0B5D46]" aria-hidden="true" />
                      <p className="font-['Fraunces',serif] text-lg font-semibold text-[#111815]">
                        {store.businessName}
                      </p>
                      {(identityTrust.physicalAddress || store.city) && (
                        <p className="text-xs text-[#53605A]">
                          {identityTrust.physicalAddress || store.city}
                        </p>
                      )}
                    </div>
                  }
                />
              </div>
            )}

            <div className={hasFounderPhoto ? "lg:col-span-7" : "lg:col-span-12"}>
              <p className="text-xs font-semibold uppercase tracking-[0.1em] text-[#0B5D46]">
                Behind {store.businessName}
                {identityTrust.operatingSince ? ` · ${identityTrust.operatingSince}` : ""}
              </p>
              <h2
                id="story-heading"
                className="mt-2 font-['Fraunces',serif] text-2xl font-semibold tracking-tight text-[#111815] sm:text-3xl"
              >
                Real people, verified operations
              </h2>
              {identityTrust.brandStory && (
                <p className="mt-3 max-w-2xl text-[15px] leading-[1.7] text-[#4A5550]">
                  {identityTrust.brandStory}
                </p>
              )}
              {(identityTrust.registrationLabel || identityTrust.physicalAddress) && (
                <div className="mt-5 flex flex-wrap gap-x-6 gap-y-2 border-t border-[#E5E8E6] pt-4 text-xs font-medium text-[#53605A]">
                  {identityTrust.registrationLabel && (
                    <span className="text-[#111815]">{identityTrust.registrationLabel}</span>
                  )}
                  {identityTrust.physicalAddress && <span>{identityTrust.physicalAddress}</span>}
                </div>
              )}
            </div>
          </section>
        )}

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
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <h2 className="font-['Fraunces',serif] text-2xl font-semibold tracking-tight text-[#111815]">
                    Verified customer reviews
                  </h2>
                  {averageRating && (
                    <span className="text-sm font-semibold text-[#0B5D46] tabular-nums">
                      {averageRating.toFixed(1)} ★ ({reviews.length}{" "}
                      {reviews.length === 1 ? "review" : "reviews"})
                    </span>
                  )}
                </div>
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

        {/* Approved Customer Photo & WhatsApp Feedback Proof */}
        {testimonials.length > 0 && (
          <section
            aria-labelledby="proof-gallery-heading"
            className="border-t border-[#E5E8E6] pt-12"
          >
            <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
              <div>
                <h2
                  id="proof-gallery-heading"
                  className="font-['Fraunces',serif] text-2xl font-semibold tracking-tight text-[#111815]"
                >
                  Customer deliveries &amp; feedback
                </h2>
                <p className="mt-1.5 text-sm text-[#53605A]">
                  Real unboxing photos and customer messages shared with {store.businessName}.
                </p>
              </div>
              {trackTrust?.ordersFulfilledLabel && (
                <span className="text-xs font-semibold uppercase tracking-[0.08em] text-[#0B5D46]">
                  {trackTrust.ordersFulfilledLabel}
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3">
              {testimonials.map((t) => {
                const hasMedia = Boolean(t.mediaUrl && isSafeHttpOrLocalUrl(t.mediaUrl));
                return (
                  <figure
                    key={t.id}
                    className="overflow-hidden rounded-xl border border-[#E5E8E6] bg-white"
                  >
                    {hasMedia && (
                      <div className="aspect-[4/3] w-full overflow-hidden bg-[#F2F3F2]">
                        <ResilientImage
                          src={t.mediaUrl}
                          alt={t.customerName || "Customer delivery proof"}
                          loading="lazy"
                          referrerPolicy="no-referrer"
                          className="h-full w-full object-cover object-center"
                          fallback={
                            <div className="flex h-full w-full flex-col items-center justify-center gap-1.5 bg-[#EFEFED] p-4 text-center">
                              <ShoppingBag
                                className="h-6 w-6 text-[#53605A]/50"
                                aria-hidden="true"
                              />
                              <span className="text-xs font-medium text-[#53605A]">
                                {t.caption || "Verified order"}
                              </span>
                            </div>
                          }
                        />
                      </div>
                    )}
                    <figcaption className="space-y-1.5 p-4">
                      {t.quote && (
                        <blockquote className="text-sm leading-relaxed text-[#111815]">
                          “{t.quote}”
                        </blockquote>
                      )}
                      <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs text-[#53605A]">
                        <span className="font-semibold text-[#111815]">
                          {t.customerName || "Verified Buyer"}
                        </span>
                        {t.caption && <span>{t.caption}</span>}
                      </div>
                    </figcaption>
                  </figure>
                );
              })}
            </div>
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
                          <div className="py-3 text-[#111815]">{paymentTrust.receiptGuarantee}</div>
                        )}
                        {paymentTrust.noHiddenFeesNote && (
                          <div className="py-3 text-[#4A5550]">{paymentTrust.noHiddenFeesNote}</div>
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

            {hasRightTrackOrFaqs && (
              <div className={hasLeftPolicies ? "lg:col-span-6" : "lg:col-span-12"}>
                <h2 className="font-['Fraunces',serif] text-2xl font-semibold tracking-tight text-[#111815]">
                  {trackTrust && trackTrust.faqs.length > 0
                    ? "Product care & frequently asked questions"
                    : "Quality, care & lead time"}
                </h2>

                {hasProductProofDetails && (
                  <dl className="mt-5 divide-y divide-[#E5E8E6] border-y border-[#E5E8E6] text-sm">
                    {resolvedAuthenticity && (
                      <div className="py-3">
                        <dt className="text-xs font-medium text-[#53605A]">
                          Authenticity &amp; sourcing
                        </dt>
                        <dd className="mt-1 font-medium text-[#111815]">{resolvedAuthenticity}</dd>
                      </div>
                    )}
                    {resolvedSizingGuide && (
                      <div className="py-3">
                        <dt className="text-xs font-medium text-[#53605A]">
                          Sizing, measurements &amp; usage
                        </dt>
                        <dd className="mt-1 leading-relaxed text-[#4A5550]">
                          {resolvedSizingGuide}
                        </dd>
                      </div>
                    )}
                    {resolvedStorageCare && (
                      <div className="py-3">
                        <dt className="text-xs font-medium text-[#53605A]">
                          Care, storage &amp; shelf life
                        </dt>
                        <dd className="mt-1 leading-relaxed text-[#4A5550]">
                          {resolvedStorageCare}
                        </dd>
                      </div>
                    )}
                    {resolvedLeadTime && (
                      <div className="py-3">
                        <dt className="text-xs font-medium text-[#53605A]">
                          Production &amp; pre-order lead time
                        </dt>
                        <dd className="mt-1 font-medium text-[#0B5D46]">{resolvedLeadTime}</dd>
                      </div>
                    )}
                  </dl>
                )}

                {trackTrust && trackTrust.faqs.length > 0 && (
                  <div className="mt-4 divide-y divide-[#E5E8E6] border-b border-[#E5E8E6]">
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
