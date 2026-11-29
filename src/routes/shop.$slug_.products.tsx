import { useEffect, useMemo, useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowUpDown, Search, ShoppingBag, X } from "lucide-react";
import {
  StorefrontLoadingScreen,
  StorefrontNotFoundScreen,
  StorefrontProductCard,
  StorefrontShell,
  usePublicStorefrontQuery,
} from "@/components/storefront-shell";
import { isProductOutOfStock, useStorefrontCart } from "@/lib/storefront-cart";
import { formatNaira } from "@/lib/storefront-types";
import { buildStorefrontRouteHead } from "@/lib/storefront-seo";
import { fetchPublicStorefrontServerFn } from "@/lib/storefront-ssr";
import { trackStorefrontFunnelEvent } from "@/lib/storefront-sync";

type ProductsSort = "featured" | "price_asc" | "price_desc" | "name_asc";

export const Route = createFileRoute("/shop/$slug_/products")({
  validateSearch: (
    search: Record<string, unknown>,
  ): { category?: string | undefined; q?: string | undefined } => {
    const out: { category?: string | undefined; q?: string | undefined } = {};
    if (typeof search["category"] === "string" && search["category"]) {
      out.category = search["category"];
    }
    if (typeof search["q"] === "string" && search["q"]) {
      out.q = search["q"];
    }
    return out;
  },
  loader: ({ params }) => fetchPublicStorefrontServerFn({ data: { slug: params.slug } }),
  head: ({ loaderData, params }) =>
    buildStorefrontRouteHead({
      store: loaderData,
      slug: params.slug,
      page: "products",
    }),
  component: StorefrontProductsPage,
});

function StorefrontProductsPage() {
  const { slug } = Route.useParams();
  const loaderData = Route.useLoaderData();
  const routeSearch = Route.useSearch();
  const [bagOpen, setBagOpen] = useState(false);

  const [selectedCategory, setSelectedCategory] = useState<string>(routeSearch.category || "All");
  const [searchQuery, setSearchQuery] = useState<string>(routeSearch.q || "");
  const [inStockOnly, setInStockOnly] = useState(false);
  const [sortBy, setSortBy] = useState<ProductsSort>("featured");

  useEffect(() => {
    if (routeSearch.category) {
      setSelectedCategory(routeSearch.category);
    }
  }, [routeSearch.category]);

  const { data: store, isLoading, error } = usePublicStorefrontQuery(slug, loaderData);
  const cart = useStorefrontCart(store?.slug ?? slug);

  useEffect(() => {
    if (store?.businessName) {
      document.title = `Products · ${store.businessName}`;
    }
  }, [store?.businessName]);

  const categories = useMemo(() => {
    if (!store) return [];
    const counts = new Map<string, number>();
    for (const p of store.products) {
      const cat = (p.category || "").trim();
      if (cat) counts.set(cat, (counts.get(cat) ?? 0) + 1);
    }
    if (counts.size === 0) return [];
    return [
      { name: "All", count: store.products.length },
      ...Array.from(counts.entries()).map(([name, count]) => ({ name, count })),
    ];
  }, [store]);

  const filteredProducts = useMemo(() => {
    if (!store) return [];
    const q = searchQuery.trim().toLowerCase();
    const list = store.products.filter((p) => {
      if (selectedCategory !== "All" && (p.category || "").trim() !== selectedCategory) {
        return false;
      }
      if (inStockOnly && isProductOutOfStock(p)) {
        return false;
      }
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        p.description.toLowerCase().includes(q) ||
        (p.category || "").toLowerCase().includes(q) ||
        (p.sku || "").toLowerCase().includes(q)
      );
    });

    if (sortBy === "featured") return list;

    return [...list].sort((a, b) => {
      const pa = a.minPrice ?? a.price;
      const pb = b.minPrice ?? b.price;
      if (sortBy === "price_asc") return pa - pb;
      if (sortBy === "price_desc") return pb - pa;
      return a.name.localeCompare(b.name);
    });
  }, [store, selectedCategory, inStockOnly, searchQuery, sortBy]);

  if (isLoading) return <StorefrontLoadingScreen />;
  if (error || !store) {
    return (
      <StorefrontNotFoundScreen message={error instanceof Error ? error.message : undefined} />
    );
  }

  const hasActiveFilters =
    selectedCategory !== "All" || searchQuery.trim() !== "" || inStockOnly || sortBy !== "featured";

  return (
    <StorefrontShell
      store={store}
      slug={slug}
      activeNav="products"
      cartItems={cart.items}
      bagCount={cart.totalCount}
      bagSubtotal={cart.subtotal}
      onUpdateQuantity={cart.updateQuantity}
      onRemoveLine={cart.removeLine}
      onClearCart={cart.clearCart}
      bagOpen={bagOpen}
      setBagOpen={setBagOpen}
    >
      <main className="mx-auto max-w-6xl px-4 py-8 sm:px-6 sm:py-10">
        {/* Breadcrumb + Heading */}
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
          <span className="font-semibold text-[var(--sf-ink,#111815)]">Products</span>
        </nav>

        <div className="mb-7 flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1
              className="text-3xl font-semibold tracking-tight text-[var(--sf-ink,#111815)] sm:text-4xl"
              style={{ fontFamily: "var(--sf-font-heading, 'Fraunces', serif)" }}
            >
              All products
            </h1>
            <p className="mt-1.5 text-sm text-[var(--sf-muted,#53605A)] tabular-nums">
              {filteredProducts.length} of {store.products.length} item
              {store.products.length === 1 ? "" : "s"} available
            </p>
          </div>
          <p className="text-xs font-medium text-[var(--sf-muted,#53605A)]">
            {store.officialDomain}
          </p>
        </div>

        {/* Search, Filter & Sort Toolbar */}
        <section
          aria-label="Catalog filters"
          className="mb-8 overflow-hidden rounded-xl border border-[var(--sf-border,#E5E8E6)] bg-[var(--sf-surface,#FFFFFF)]"
        >
          <div className="flex flex-col gap-3 p-3.5 sm:flex-row sm:items-center sm:justify-between sm:p-4">
            <div className="relative flex-1">
              <Search
                className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--sf-muted,#53605A)]"
                aria-hidden="true"
              />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={`Search ${store.businessName} products...`}
                aria-label="Search store products"
                className="min-h-[42px] w-full rounded-lg border border-[var(--sf-border,#DCE2DF)] bg-[var(--sf-bg,#FAFAF9)] pl-10 pr-9 text-sm text-[var(--sf-ink,#111815)] placeholder:text-[var(--sf-soft,#79847E)] focus:border-[var(--sf-accent,#0B5D46)] focus:bg-[var(--sf-surface,#FFFFFF)] focus:outline-none"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery("")}
                  aria-label="Clear product search"
                  className="absolute right-3 top-1/2 -translate-y-1/2 cursor-pointer text-[var(--sf-muted,#53605A)] hover:text-[var(--sf-ink,#111815)]"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <label className="inline-flex min-h-[40px] cursor-pointer items-center gap-2 rounded-lg border border-[var(--sf-border,#DCE2DF)] bg-[var(--sf-bg,#FAFAF9)] px-3 text-xs font-semibold text-[var(--sf-ink,#111815)]">
                <input
                  type="checkbox"
                  checked={inStockOnly}
                  onChange={(e) => setInStockOnly(e.target.checked)}
                  className="h-4 w-4 accent-[var(--sf-accent,#0B5D46)]"
                />
                <span>In stock only</span>
              </label>

              <div className="relative flex items-center">
                <ArrowUpDown
                  className="pointer-events-none absolute left-3 h-3.5 w-3.5 text-[var(--sf-muted,#53605A)]"
                  aria-hidden="true"
                />
                <select
                  aria-label="Sort products"
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as ProductsSort)}
                  className="min-h-[40px] cursor-pointer rounded-lg border border-[var(--sf-border,#DCE2DF)] bg-[var(--sf-bg,#FAFAF9)] pl-8 pr-3 text-xs font-semibold text-[var(--sf-ink,#111815)] focus:border-[var(--sf-accent,#0B5D46)] focus:bg-[var(--sf-surface,#FFFFFF)] focus:outline-none"
                >
                  <option value="featured">Featured</option>
                  <option value="price_asc">Price: Low to high</option>
                  <option value="price_desc">Price: High to low</option>
                  <option value="name_asc">Name: A to Z</option>
                </select>
              </div>
            </div>
          </div>

          {categories.length > 0 && (
            <div className="flex items-center gap-1.5 overflow-x-auto border-t border-[var(--sf-border,#EBEEEC)] px-3.5 py-2.5 sm:px-4 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              {categories.map((cat) => (
                <button
                  key={cat.name}
                  type="button"
                  onClick={() => setSelectedCategory(cat.name)}
                  className={`min-h-[34px] shrink-0 cursor-pointer whitespace-nowrap rounded-lg px-3 text-xs font-semibold transition-colors tabular-nums ${
                    selectedCategory === cat.name
                      ? "bg-[var(--sf-cta-bg,#111815)] text-[var(--sf-cta-text,#FFFFFF)]"
                      : "text-[var(--sf-muted,#53605A)] hover:bg-[var(--sf-subtle,#F2F3F2)] hover:text-[var(--sf-ink,#111815)]"
                  }`}
                >
                  {cat.name} ({cat.count})
                </button>
              ))}
            </div>
          )}
        </section>

        {/* Product Grid */}
        {filteredProducts.length === 0 ? (
          <div className="rounded-2xl border border-[var(--sf-border,#E5E8E6)] bg-[var(--sf-surface,#FFFFFF)] p-10 text-center">
            <p
              className="text-lg font-semibold text-[var(--sf-ink,#111815)]"
              style={{ fontFamily: "var(--sf-font-heading, 'Fraunces', serif)" }}
            >
              No matching products found
            </p>
            <p className="mt-1 text-sm text-[var(--sf-muted,#53605A)]">
              Try adjusting your search keywords or selected category.
            </p>
            {hasActiveFilters && (
              <button
                type="button"
                onClick={() => {
                  setSelectedCategory("All");
                  setSearchQuery("");
                  setInStockOnly(false);
                  setSortBy("featured");
                }}
                className="mt-4 inline-flex min-h-[42px] cursor-pointer items-center justify-center rounded-lg bg-[var(--sf-cta-bg,#0B5D46)] px-5 text-sm font-semibold text-[var(--sf-cta-text,#FFFFFF)] hover:opacity-90"
              >
                Clear filters
              </button>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-x-4 gap-y-8 sm:gap-x-6 sm:gap-y-10 md:grid-cols-3">
            {filteredProducts.map((product) => (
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
      </main>

      {/* Sticky Mobile Bottom Bag Bar */}
      {cart.totalCount > 0 && !bagOpen && (
        <div className="sticky bottom-3 z-20 mx-auto w-full max-w-md px-4 md:hidden">
          <button
            type="button"
            onClick={() => setBagOpen(true)}
            className="flex min-h-[46px] w-full cursor-pointer items-center justify-between rounded-xl bg-[var(--sf-cta-bg,#111815)] px-4 text-sm font-semibold text-[var(--sf-cta-text,#FFFFFF)] shadow-lg"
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
