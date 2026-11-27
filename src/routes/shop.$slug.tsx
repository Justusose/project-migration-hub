import { useEffect, useMemo, useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import {
  ArrowRight,
  Check,
  Clock,
  MapPin,
  MessageCircle,
  ShieldCheck,
  ShoppingBag,
  Star,
  Truck,
} from "lucide-react";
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

  const { data: store, isLoading, error } = usePublicStorefrontQuery(slug);
  const cart = useStorefrontCart(store?.slug ?? slug);

  useEffect(() => {
    if (store?.businessName) {
      document.title = `${store.businessName} · ${store.officialDomain}`;
    }
  }, [store?.businessName, store?.officialDomain]);

  const featuredProducts = useMemo(() => {
    if (!store) return [];
    return store.products.slice(0, 6);
  }, [store]);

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
  const reviews = store.reviews ?? [];
  const deliveryAreas = store.deliveryAreas ?? [];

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
      <main className="mx-auto max-w-6xl space-y-10 px-4 py-6 sm:space-y-12 sm:px-6 sm:py-8">
        {/* 1. Store Hero Showcase */}
        <section className="overflow-hidden rounded-2xl bg-[#08392C] text-white">
          <div className="grid grid-cols-1 items-center gap-6 p-6 sm:p-10 lg:grid-cols-12 lg:gap-8">
            <div className="space-y-4 lg:col-span-7">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-semibold text-[#F4B63F]">
                <span className="uppercase tracking-[0.08em]">{store.businessType}</span>
                {store.city && (
                  <>
                    <span className="text-white/40">·</span>
                    <span className="text-[#D3E4DC]">{store.city}</span>
                  </>
                )}
                {todayStatus && (
                  <>
                    <span className="text-white/40">·</span>
                    <span className="inline-flex items-center gap-1 text-[#D3E4DC]">
                      <Clock className="h-3.5 w-3.5 text-[#F4B63F]" aria-hidden="true" />
                      {todayStatus.label}
                    </span>
                  </>
                )}
              </div>

              <h1 className="font-['Space_Grotesk',sans-serif] text-3xl font-bold leading-[1.1] tracking-tight sm:text-5xl">
                {store.headline || store.businessName}
              </h1>

              {(store.about || store.tagline) && (
                <p className="max-w-xl text-sm leading-relaxed text-[#D3E4DC] sm:text-base">
                  {store.about || store.tagline}
                </p>
              )}

              <div className="flex flex-wrap items-center gap-3 pt-1">
                <Link
                  to="/shop/$slug/products"
                  params={{ slug }}
                  className="inline-flex min-h-[46px] items-center justify-center gap-2 rounded-xl bg-[#F4B63F] px-5 text-sm font-bold text-[#0E1B16] transition-transform duration-150 hover:-translate-y-0.5 hover:bg-[#f7c259]"
                >
                  <span>
                    {store.products.length > 0
                      ? `Shop all ${store.products.length} products`
                      : "Browse catalog"}
                  </span>
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </Link>

                {waUrl && (
                  <a
                    href={waUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex min-h-[46px] items-center justify-center gap-2 rounded-xl border border-white/25 bg-white/10 px-5 text-sm font-semibold text-white transition-colors hover:bg-white/15"
                  >
                    <MessageCircle className="h-4 w-4" aria-hidden="true" />
                    <span>Chat on WhatsApp</span>
                  </a>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-white/15 pt-4 text-xs text-[#D3E4DC]">
                <span className="inline-flex items-center gap-1.5">
                  <ShieldCheck className="h-4 w-4 text-[#F4B63F]" aria-hidden="true" />
                  <span>{store.officialDomain}</span>
                </span>
                {store.paystackConfigured && (
                  <span className="inline-flex items-center gap-1.5">
                    <Check className="h-4 w-4 text-[#F4B63F]" aria-hidden="true" />
                    <span>Instant Paystack &amp; bank transfer confirmation</span>
                  </span>
                )}
                {store.deliveryNote && (
                  <span className="inline-flex items-center gap-1.5">
                    <Truck className="h-4 w-4 text-[#F4B63F]" aria-hidden="true" />
                    <span>{store.deliveryNote}</span>
                  </span>
                )}
              </div>
            </div>

            {/* Hero Visual Spotlight */}
            <div className="lg:col-span-5">
              {heroProduct ? (
                <Link
                  to="/shop/$slug/products/$productId"
                  params={{ slug, productId: heroProduct.id }}
                  className="group block overflow-hidden rounded-xl border border-white/15 bg-white text-[#0E1B16] transition-transform duration-200 hover:-translate-y-0.5"
                >
                  <div className="aspect-[4/3] w-full overflow-hidden bg-[#F1F7F4]">
                    {heroCover && isSafeHttpOrLocalUrl(heroCover) ? (
                      <img
                        src={heroCover}
                        alt={heroProduct.name}
                        className="h-full w-full object-cover object-center transition-transform duration-300 group-hover:scale-[1.03]"
                      />
                    ) : (
                      <div className="flex h-full w-full items-center justify-center bg-[#E5F2EC]">
                        <ShoppingBag className="h-12 w-12 text-[#0B7A5A]/50" aria-hidden="true" />
                      </div>
                    )}
                  </div>
                  <div className="flex items-center justify-between gap-3 p-4">
                    <div className="min-w-0">
                      <p className="text-[11px] font-semibold uppercase tracking-wider text-[#0B7A5A]">
                        Featured item
                      </p>
                      <p className="truncate font-['Space_Grotesk',sans-serif] text-base font-bold text-[#0E1B16]">
                        {heroProduct.name}
                      </p>
                    </div>
                    <div className="shrink-0 text-right tabular-nums">
                      <p className="text-base font-bold text-[#0E1B16]">
                        {formatProductPriceDisplay(heroProduct)}
                      </p>
                      <p className="text-xs font-semibold text-[#0B7A5A]">View item →</p>
                    </div>
                  </div>
                </Link>
              ) : (
                <div className="rounded-xl border border-white/15 bg-white/10 p-6 text-sm text-[#D3E4DC]">
                  <p className="font-['Space_Grotesk',sans-serif] text-base font-bold text-white">
                    Direct storefront ordering
                  </p>
                  <p className="mt-2 leading-relaxed">
                    Browse available items, confirm delivery cost by area, and pay online or send
                    your order straight to {store.businessName} on WhatsApp.
                  </p>
                </div>
              )}
            </div>
          </div>
        </section>

        {/* 2. Featured Products Grid (Up to 6) */}
        <section aria-labelledby="featured-heading">
          <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2
                id="featured-heading"
                className="font-['Space_Grotesk',sans-serif] text-2xl font-bold tracking-tight text-[#0E1B16]"
              >
                Featured products
              </h2>
              <p className="mt-1 text-sm text-[#4B5B54]">
                Tap any product to inspect photos, videos, variants, and delivery options.
              </p>
            </div>
            {store.products.length > 0 && (
              <Link
                to="/shop/$slug/products"
                params={{ slug }}
                className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#DCE6E0] bg-white px-4 text-sm font-semibold text-[#0B7A5A] hover:bg-[#F4F8F6]"
              >
                <span>View all ({store.products.length})</span>
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </Link>
            )}
          </div>

          {featuredProducts.length === 0 ? (
            <div className="rounded-2xl border border-[#DCE6E0] bg-white p-8 text-center text-sm text-[#4B5B54]">
              Products are being added to this shop. Use the WhatsApp chat button above to send a
              direct inquiry.
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-3.5 sm:gap-5 md:grid-cols-3">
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

        {/* 3. Categories Quick Navigation (if > 1 category) */}
        {categories.length > 1 && (
          <section aria-labelledby="categories-heading">
            <h2
              id="categories-heading"
              className="mb-4 font-['Space_Grotesk',sans-serif] text-xl font-bold tracking-tight text-[#0E1B16]"
            >
              Shop by category
            </h2>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
              {categories.map((cat) => (
                <Link
                  key={cat.name}
                  to="/shop/$slug/products"
                  params={{ slug }}
                  search={{ category: cat.name }}
                  className="flex items-center justify-between gap-2 rounded-xl border border-[#DCE6E0] bg-white px-4 py-3.5 transition-colors hover:border-[#0B7A5A] hover:bg-[#F4FAF7]"
                >
                  <span className="truncate font-['Space_Grotesk',sans-serif] text-sm font-bold text-[#0E1B16]">
                    {cat.name}
                  </span>
                  <span className="shrink-0 text-xs font-semibold text-[#0B7A5A] tabular-nums">
                    {cat.count} →
                  </span>
                </Link>
              ))}
            </div>
          </section>
        )}

        {/* 4. Delivery Rates & Verified Customer Reviews */}
        {(deliveryAreas.length > 0 || reviews.length > 0) && (
          <section className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            {deliveryAreas.length > 0 && (
              <div
                className={`rounded-2xl border border-[#DCE6E0] bg-white p-5 sm:p-6 ${
                  reviews.length > 0 ? "lg:col-span-6" : "lg:col-span-12"
                }`}
              >
                <div className="mb-4 flex items-center gap-2">
                  <MapPin className="h-5 w-5 text-[#0B7A5A]" aria-hidden="true" />
                  <h2 className="font-['Space_Grotesk',sans-serif] text-lg font-bold text-[#0E1B16]">
                    Delivery areas &amp; fees
                  </h2>
                </div>
                <div className="divide-y divide-[#EEF3F0] rounded-xl border border-[#E5ECE8]">
                  {deliveryAreas.slice(0, 6).map((area) => (
                    <div
                      key={area.id}
                      className="flex items-center justify-between gap-3 px-4 py-3 text-sm"
                    >
                      <div>
                        <p className="font-semibold text-[#0E1B16]">{area.zone}</p>
                        <p className="text-xs text-[#4B5B54]">{area.eta}</p>
                      </div>
                      <span className="font-bold text-[#08392C] tabular-nums">
                        {area.fee === 0 ? "Free" : formatNaira(area.fee)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {reviews.length > 0 && (
              <div
                className={`rounded-2xl border border-[#DCE6E0] bg-white p-5 sm:p-6 ${
                  deliveryAreas.length > 0 ? "lg:col-span-6" : "lg:col-span-12"
                }`}
              >
                <div className="mb-4 flex items-center gap-2">
                  <Star className="h-5 w-5 fill-[#F4B63F] text-[#F4B63F]" aria-hidden="true" />
                  <h2 className="font-['Space_Grotesk',sans-serif] text-lg font-bold text-[#0E1B16]">
                    Verified buyer reviews
                  </h2>
                </div>
                <div className="grid grid-cols-1 gap-3">
                  {reviews.slice(0, 3).map((rev) => (
                    <blockquote
                      key={rev.id}
                      className="rounded-xl border border-[#EEF3F0] bg-[#FAFDFB] p-4"
                    >
                      <div className="mb-1.5 flex items-center justify-between gap-2">
                        <div className="flex items-center gap-0.5 text-[#F4B63F]">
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
                        <span className="text-xs font-semibold text-[#4B5B54]">
                          {rev.authorName}
                        </span>
                      </div>
                      <p className="text-sm leading-relaxed text-[#0E1B16]">“{rev.comment}”</p>
                    </blockquote>
                  ))}
                </div>
              </div>
            )}
          </section>
        )}

        {/* 5. Custom AI Storefront Sections */}
        {store.sections.length > 0 && <StorefrontSections sections={store.sections} slug={slug} />}
      </main>

      {/* Sticky Mobile Bottom Bag Bar */}
      {cart.totalCount > 0 && !bagOpen && (
        <div className="sticky bottom-3 z-20 mx-auto w-full max-w-md px-4 md:hidden">
          <button
            type="button"
            onClick={() => setBagOpen(true)}
            className="flex min-h-[48px] w-full items-center justify-between rounded-xl bg-[#08392C] px-4 text-sm font-semibold text-white shadow-lg"
          >
            <span className="inline-flex items-center gap-2 tabular-nums">
              <ShoppingBag className="h-4 w-4 text-[#F4B63F]" aria-hidden="true" />
              <span>View bag ({cart.totalCount})</span>
            </span>
            <span className="tabular-nums font-bold">{formatNaira(cart.subtotal)}</span>
          </button>
        </div>
      )}
    </StorefrontShell>
  );
}
