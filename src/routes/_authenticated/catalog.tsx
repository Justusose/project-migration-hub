import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowUpDown,
  Check,
  ChevronDown,
  Copy,
  Edit3,
  ExternalLink,
  Film,
  Image as ImageIcon,
  Layers,
  MapPin,
  Minus,
  MoreHorizontal,
  Package,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { AppShell, Empty, naira } from "@/components/app-shell";
import { ResilientImage } from "@/components/resilient-image";
import {
  buildCatalogQuoteText,
  computeEffectiveStock,
  computePriceRange,
  generateVariantCombinations,
  NIGERIA_DELIVERY_PRESETS,
  type CatalogMediaItem,
  type CatalogProduct,
  type CatalogVariant,
  type CatalogVariantOption,
} from "@/lib/catalog";
import {
  compressProductPhoto,
  compressProductVideo,
  formatBytesLabel,
} from "@/lib/media-compression";
import {
  createCatalogProduct,
  deleteCatalogProduct,
  fetchCatalogWorkspace,
  patchCatalogProductQuick,
  saveCatalogDeliveryAreas,
  updateCatalogProduct,
  uploadCatalogMedia,
  type CatalogProductPayload,
} from "@/lib/storefront-sync";
import {
  buildStorefrontLiveUrl,
  isSafeHttpOrLocalUrl,
  type DeliveryAreaItem,
} from "@/lib/storefront-types";

export const Route = createFileRoute("/_authenticated/catalog")({
  head: () => ({
    meta: [
      { title: "Catalog · selliboo" },
      {
        name: "description",
        content:
          "Manage products, Naira pricing, variants, photos, videos, stock counts, and delivery fees for quotes and suggested replies.",
      },
      { property: "og:title", content: "Catalog · selliboo" },
      {
        property: "og:description",
        content:
          "Manage products, Naira pricing, variants, photos, videos, stock counts, and delivery fees.",
      },
    ],
  }),
  component: CatalogPage,
});

type MainTab = "products" | "delivery";
type StockStatusFilter = "all" | "available" | "unavailable" | "low_stock" | "out_of_stock";
type CatalogSort = "updated" | "price_asc" | "price_desc" | "stock_asc" | "name_asc";

const CATEGORY_SUGGESTIONS = [
  "Dresses & Apparel",
  "Bags & Accessories",
  "Footwear",
  "Skincare & Beauty",
  "Hair & Wigs",
  "Food & Pastries",
  "Electronics & Gadgets",
  "Home & Living",
  "Fabrics & Asoebi",
];

function sourceLabel(source: CatalogProduct["sourceChannel"]): string {
  switch (source) {
    case "whatsapp":
      return "WhatsApp";
    case "instagram":
      return "Instagram";
    case "website":
      return "Website";
    default:
      return "Manual";
  }
}

function AvailabilitySwitch({
  checked,
  disabled,
  label,
  onToggle,
}: {
  checked: boolean;
  disabled?: boolean;
  label: string;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={onToggle}
      className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#6039F5] disabled:opacity-50 ${
        checked ? "border-[#6039F5] bg-[#6039F5]" : "border-[#C6C0DE] bg-[#E5E2F5]"
      }`}
    >
      <span
        className={`inline-block h-4 w-4 rounded-full bg-white shadow-xs transition-transform ${
          checked ? "translate-x-6" : "translate-x-1"
        }`}
      />
    </button>
  );
}

function CatalogPage() {
  const qc = useQueryClient();

  const [mainTab, setMainTab] = useState<MainTab>("products");
  const [searchQuery, setSearchQuery] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState<StockStatusFilter>("all");
  const [sortBy, setSortBy] = useState<CatalogSort>("updated");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const mobileMenuRef = useRef<HTMLDivElement | null>(null);

  const [editingProduct, setEditingProduct] = useState<CatalogProduct | "new" | null>(null);
  const [quoteModalProduct, setQuoteModalProduct] = useState<CatalogProduct | null>(null);
  const [busyProductId, setBusyProductId] = useState<string | null>(null);
  const [toast, setToast] = useState("");

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast((cur) => (cur === msg ? "" : cur));
    }, 3600);
  };

  useEffect(() => {
    if (!mobileMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (mobileMenuRef.current && !mobileMenuRef.current.contains(e.target as Node)) {
        setMobileMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMobileMenuOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [mobileMenuOpen]);

  const {
    data: workspace,
    isLoading,
    isFetching,
    refetch,
  } = useQuery({
    queryKey: ["catalogWorkspace"],
    queryFn: fetchCatalogWorkspace,
    refetchInterval: 30000,
  });

  const products = useMemo(() => workspace?.products ?? [], [workspace?.products]);
  const deliveryAreas = useMemo(() => workspace?.deliveryAreas ?? [], [workspace?.deliveryAreas]);

  const refreshCatalog = async () => {
    await Promise.all([
      refetch(),
      qc.invalidateQueries({ queryKey: ["products"] }),
      qc.invalidateQueries({ queryKey: ["ordersWorkspace"] }),
      qc.invalidateQueries({ queryKey: ["storefrontMine"] }),
      qc.invalidateQueries({ queryKey: ["dashboard"] }),
    ]);
  };

  const kpis = useMemo(() => {
    let availableCount = 0;
    let lowStockCount = 0;
    let outOfStockCount = 0;
    let variantCount = 0;

    for (const p of products) {
      if (p.available) availableCount++;
      variantCount += p.variants.length;
      const stock = computeEffectiveStock(p);
      if (stock.outOfStock && p.available && p.trackStock) outOfStockCount++;
      else if (stock.lowStock && p.available) lowStockCount++;
    }

    const fees = deliveryAreas.map((d) => d.fee);
    const minFee = fees.length > 0 ? Math.min(...fees) : 0;
    const maxFee = fees.length > 0 ? Math.max(...fees) : 0;

    return {
      totalCount: products.length,
      availableCount,
      lowStockCount,
      outOfStockCount,
      variantCount,
      zoneCount: deliveryAreas.length,
      feeSummary:
        fees.length === 0
          ? "No zones"
          : minFee === maxFee
            ? naira(minFee)
            : `${naira(minFee)} – ${naira(maxFee)}`,
    };
  }, [products, deliveryAreas]);

  const categoryOptions = useMemo(() => {
    const set = new Set<string>();
    for (const p of products) {
      if (p.category.trim()) set.add(p.category.trim());
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [products]);

  const filteredProducts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = products.filter((p) => {
      if (categoryFilter !== "all" && p.category.trim() !== categoryFilter) return false;

      const stock = computeEffectiveStock(p);
      if (statusFilter === "available" && !p.available) return false;
      if (statusFilter === "unavailable" && p.available) return false;
      if (statusFilter === "low_stock" && !stock.lowStock) return false;
      if (statusFilter === "out_of_stock" && !stock.outOfStock) return false;

      if (q) {
        const variantHaystack = p.variants.map((v) => `${v.title} ${v.sku}`).join(" ");
        const haystack = [p.name, p.sku, p.category, p.description, variantHaystack]
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });

    const sorted = [...list];
    sorted.sort((a, b) => {
      if (sortBy === "price_asc") {
        return computePriceRange(a).minPrice - computePriceRange(b).minPrice;
      }
      if (sortBy === "price_desc") {
        return computePriceRange(b).minPrice - computePriceRange(a).minPrice;
      }
      if (sortBy === "stock_asc") {
        const sa = computeEffectiveStock(a).totalStock ?? 999999;
        const sb = computeEffectiveStock(b).totalStock ?? 999999;
        return sa - sb;
      }
      if (sortBy === "name_asc") {
        return a.name.localeCompare(b.name);
      }
      return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
    });
    return sorted;
  }, [products, categoryFilter, statusFilter, searchQuery, sortBy]);

  const activeFilterCount =
    (categoryFilter !== "all" ? 1 : 0) +
    (statusFilter !== "all" ? 1 : 0) +
    (sortBy !== "updated" ? 1 : 0);

  const handleQuickToggleAvailable = async (product: CatalogProduct) => {
    setBusyProductId(product.id);
    const res = await patchCatalogProductQuick(product.id, { available: !product.available });
    setBusyProductId(null);
    if (res.error) {
      showToast(res.error);
      return;
    }
    await refreshCatalog();
    showToast(
      !product.available
        ? `${product.name} is now available for quotes & storefront.`
        : `${product.name} marked unavailable.`,
    );
  };

  const handleQuickStockDelta = async (product: CatalogProduct, delta: number) => {
    if (product.variants.length > 0) {
      setEditingProduct(product);
      return;
    }
    setBusyProductId(product.id);
    const res = await patchCatalogProductQuick(product.id, { stockDelta: delta });
    setBusyProductId(null);
    if (res.error) {
      showToast(res.error);
      return;
    }
    await refreshCatalog();
  };

  const handleDeleteProduct = async (product: CatalogProduct) => {
    setBusyProductId(product.id);
    const res = await deleteCatalogProduct(product.id);
    setBusyProductId(null);
    if (!res.ok) {
      showToast(res.error || "Could not remove product.");
      return;
    }
    await refreshCatalog();
    showToast(`Removed "${product.name}" from catalog.`);
  };

  const handleCopyProductLink = (product: CatalogProduct) => {
    const slug = workspace?.shopSlug || "my-oja-shop";
    const officialUrl = buildStorefrontLiveUrl(slug, `/products/${product.id}`);
    navigator.clipboard.writeText(officialUrl).then(() => {
      showToast(`Copied product link: ${officialUrl}`);
    });
  };

  return (
    <AppShell
      title="Catalog"
      intro="Manage products, variants, photos & videos, stock counts, and delivery fees for accurate quotes and suggested replies."
      headerAction={
        <div className="flex items-center gap-2">
          {/* Desktop secondary actions */}
          <div className="hidden md:flex items-center gap-2">
            <button
              type="button"
              onClick={() => void refreshCatalog()}
              disabled={isFetching}
              className="btn btn-ghost btn-sm gap-1.5 whitespace-nowrap shrink-0"
            >
              <RefreshCw
                size={14}
                className={isFetching ? "animate-spin" : ""}
                aria-hidden="true"
              />
              <span>Sync</span>
            </button>
          </div>

          {/* Mobile options dropdown */}
          <div className="relative md:hidden" ref={mobileMenuRef}>
            <button
              type="button"
              onClick={() => setMobileMenuOpen((v) => !v)}
              aria-expanded={mobileMenuOpen}
              aria-haspopup="menu"
              className="btn btn-ghost btn-sm gap-1.5 whitespace-nowrap shrink-0"
            >
              <MoreHorizontal size={15} aria-hidden="true" />
              <span>Options</span>
            </button>
            {mobileMenuOpen && (
              <div
                role="menu"
                className="absolute left-0 top-full z-30 mt-1.5 w-56 rounded-xl border border-[#E5E2F5] bg-white p-1.5 shadow-lg sm:left-auto sm:right-0"
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    void refreshCatalog();
                  }}
                  className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2.5 text-left text-xs font-semibold text-[#16132B] hover:bg-[#F7F6FC]"
                >
                  <RefreshCw
                    size={14}
                    className={isFetching ? "animate-spin text-[#6039F5]" : "text-[#6039F5]"}
                  />
                  <span>Sync catalog & prices</span>
                </button>
                {workspace?.shopSlug && (
                  <a
                    href={buildStorefrontLiveUrl(workspace.shopSlug, "/")}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() => setMobileMenuOpen(false)}
                    className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2.5 text-left text-xs font-semibold text-[#6039F5] hover:bg-[#F7F6FC]"
                  >
                    <ExternalLink size={14} />
                    <span>Open public shop</span>
                  </a>
                )}
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() => setEditingProduct("new")}
            className="btn btn-primary btn-sm gap-1.5 whitespace-nowrap shrink-0"
          >
            <Plus size={14} aria-hidden="true" />
            <span>Add product</span>
          </button>
        </div>
      }
    >
      {toast && (
        <div
          role="status"
          className="mb-3.5 flex items-center justify-between gap-3 rounded-xl border border-[#6039F5]/30 bg-[#F2EEFE] px-4 py-2.5 text-xs sm:text-sm font-medium text-[#16132B]"
        >
          <span>{toast}</span>
          <button
            type="button"
            onClick={() => setToast("")}
            aria-label="Dismiss notification"
            className="text-[#16132B]/70 hover:text-[#16132B]"
          >
            <X size={15} />
          </button>
        </div>
      )}

      {/* Compact 2x2 Mobile / 4-Col Desktop KPI Strip */}
      <section
        aria-label="Catalog summary"
        className="mb-3.5 sm:mb-4 grid grid-cols-2 gap-2.5 sm:gap-3 lg:grid-cols-4"
      >
        <div className="rounded-xl border border-[#E5E2F5] bg-white px-3.5 py-2.5 sm:px-4 sm:py-3.5">
          <p className="text-[11px] sm:text-xs font-semibold text-[#524E6E]">Products</p>
          <p className="mt-0.5 text-xl sm:text-2xl font-bold text-[#16132B] tabular-nums">
            {kpis.availableCount}{" "}
            <span className="text-xs sm:text-sm font-semibold text-[#524E6E]">
              / {kpis.totalCount} active
            </span>
          </p>
          <p className="mt-0.5 hidden text-xs text-[#524E6E] tabular-nums sm:block">
            {kpis.variantCount > 0
              ? `${kpis.variantCount} total variants configured`
              : "Synced to quotes & storefront"}
          </p>
        </div>

        <div className="rounded-xl border border-[#E5E2F5] bg-white px-3.5 py-2.5 sm:px-4 sm:py-3.5">
          <p className="text-[11px] sm:text-xs font-semibold text-[#524E6E]">Stock alerts</p>
          <p className="mt-0.5 text-xl sm:text-2xl font-bold text-[#8A5300] tabular-nums">
            {kpis.lowStockCount}{" "}
            <span className="text-xs sm:text-sm font-semibold text-[#B42318]">
              · {kpis.outOfStockCount} out
            </span>
          </p>
          <p className="mt-0.5 hidden text-xs text-[#524E6E] sm:block">
            Low stock &amp; restock watchlist
          </p>
        </div>

        <div className="rounded-xl border border-[#E5E2F5] bg-white px-3.5 py-2.5 sm:px-4 sm:py-3.5">
          <p className="text-[11px] sm:text-xs font-semibold text-[#524E6E]">Delivery zones</p>
          <p className="mt-0.5 text-xl sm:text-2xl font-bold text-[#16132B] tabular-nums">
            {kpis.zoneCount}
          </p>
          <p className="mt-0.5 hidden text-xs text-[#524E6E] tabular-nums sm:block">
            {kpis.feeSummary}
          </p>
        </div>

        <div className="rounded-xl border border-[#E5E2F5] bg-white px-3.5 py-2.5 sm:px-4 sm:py-3.5">
          <p className="text-[11px] sm:text-xs font-semibold text-[#524E6E]">
            Quote &amp; AI source
          </p>
          <p className="mt-0.5 text-base sm:text-lg font-bold text-[#6039F5] truncate">
            {kpis.availableCount > 0 ? "Live prices synced" : "Add items"}
          </p>
          <p className="mt-0.5 hidden text-xs text-[#524E6E] sm:block">
            Used by Inbox quotes &amp; AI replies
          </p>
        </div>
      </section>

      {/* Main 2-Segment View Switcher */}
      <div className="mb-3.5 flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
        <div
          role="tablist"
          aria-label="Catalog views"
          className="grid w-full grid-cols-2 rounded-xl border border-[#E5E2F5] bg-white p-1 sm:inline-flex sm:w-auto"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mainTab === "products"}
            onClick={() => setMainTab("products")}
            className={`inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg px-3.5 text-xs sm:text-sm font-semibold transition-colors whitespace-nowrap ${
              mainTab === "products"
                ? "bg-[#6039F5] text-white"
                : "text-[#524E6E] hover:bg-[#F7F6FC] hover:text-[#16132B]"
            }`}
          >
            <Package size={14} aria-hidden="true" />
            <span>Products ({products.length})</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mainTab === "delivery"}
            onClick={() => setMainTab("delivery")}
            className={`inline-flex min-h-[38px] items-center justify-center gap-1.5 rounded-lg px-3.5 text-xs sm:text-sm font-semibold transition-colors whitespace-nowrap ${
              mainTab === "delivery"
                ? "bg-[#6039F5] text-white"
                : "text-[#524E6E] hover:bg-[#F7F6FC] hover:text-[#16132B]"
            }`}
          >
            <MapPin size={14} aria-hidden="true" />
            <span>Delivery fees ({deliveryAreas.length})</span>
          </button>
        </div>

        <div className="hidden lg:flex items-center gap-3 text-xs text-[#524E6E]">
          <span className="inline-flex items-center gap-1.5">
            <Sparkles size={13} className="text-[#6039F5]" aria-hidden="true" />
            <span>
              Available products, variants &amp; area delivery fees auto-feed Inbox Quotes and AI
              Suggested Replies.
            </span>
          </span>
        </div>
      </div>

      {mainTab === "products" ? (
        <>
          {/* Unified Search, Filter & Sort Toolbar */}
          <div className="mb-4 overflow-hidden rounded-xl border border-[#E5E2F5] bg-white">
            <div className="flex items-center gap-2 p-2.5 sm:px-3.5 sm:py-3">
              <div className="relative flex-1 min-w-0">
                <Search
                  size={15}
                  className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[#524E6E]"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search product name, SKU, category, or variant..."
                  aria-label="Search catalog"
                  className="w-full min-h-[40px] rounded-lg border border-[#E5E2F5] bg-[#F7F6FC] pl-9 pr-8 text-sm text-[#16132B] placeholder:text-[#6B7B74] focus:border-[#6039F5] focus:bg-white focus:outline-none"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery("")}
                    aria-label="Clear search"
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#524E6E] hover:text-[#16132B]"
                  >
                    <X size={14} />
                  </button>
                )}
              </div>

              {/* Mobile filter drawer toggle */}
              <button
                type="button"
                onClick={() => setFiltersOpen((v) => !v)}
                aria-expanded={filtersOpen}
                className={`inline-flex md:hidden min-h-[40px] items-center gap-1.5 rounded-lg border px-3 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                  filtersOpen || activeFilterCount > 0
                    ? "border-[#6039F5] bg-[#F2EEFE] text-[#16132B]"
                    : "border-[#E5E2F5] bg-white text-[#16132B]"
                }`}
              >
                <SlidersHorizontal size={14} aria-hidden="true" />
                <span>Filter</span>
                {activeFilterCount > 0 && (
                  <span className="tabular-nums">({activeFilterCount})</span>
                )}
              </button>

              {/* Desktop inline filters */}
              <div className="hidden md:flex items-center gap-2 shrink-0">
                <select
                  aria-label="Filter by category"
                  value={categoryFilter}
                  onChange={(e) => setCategoryFilter(e.target.value)}
                  className="min-h-[40px] rounded-lg border border-[#E5E2F5] bg-[#F7F6FC] px-3 text-xs font-semibold text-[#16132B] focus:border-[#6039F5] focus:bg-white focus:outline-none"
                >
                  <option value="all">All categories</option>
                  {categoryOptions.map((cat) => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                </select>

                <select
                  aria-label="Filter by availability and stock"
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value as StockStatusFilter)}
                  className="min-h-[40px] rounded-lg border border-[#E5E2F5] bg-[#F7F6FC] px-3 text-xs font-semibold text-[#16132B] focus:border-[#6039F5] focus:bg-white focus:outline-none"
                >
                  <option value="all">All statuses</option>
                  <option value="available">Available only</option>
                  <option value="unavailable">Unavailable</option>
                  <option value="low_stock">Low stock</option>
                  <option value="out_of_stock">Out of stock</option>
                </select>

                <div className="relative flex items-center">
                  <ArrowUpDown
                    size={13}
                    className="pointer-events-none absolute left-2.5 text-[#524E6E]"
                    aria-hidden="true"
                  />
                  <select
                    aria-label="Sort catalog"
                    value={sortBy}
                    onChange={(e) => setSortBy(e.target.value as CatalogSort)}
                    className="min-h-[40px] rounded-lg border border-[#E5E2F5] bg-[#F7F6FC] pl-8 pr-3 text-xs font-semibold text-[#16132B] focus:border-[#6039F5] focus:bg-white focus:outline-none"
                  >
                    <option value="updated">Recently updated</option>
                    <option value="price_asc">Price: Low to high</option>
                    <option value="price_desc">Price: High to low</option>
                    <option value="stock_asc">Lowest stock first</option>
                    <option value="name_asc">Name: A to Z</option>
                  </select>
                </div>

                {activeFilterCount > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setCategoryFilter("all");
                      setStatusFilter("all");
                      setSortBy("updated");
                    }}
                    className="px-2 py-1 text-xs font-semibold text-[#6039F5] hover:underline whitespace-nowrap"
                  >
                    Reset
                  </button>
                )}
              </div>
            </div>

            {/* Mobile collapsible filter drawer */}
            {filtersOpen && (
              <div className="grid grid-cols-2 gap-2 border-t border-[#F2EEFE] bg-[#F7F6FC] p-2.5 md:hidden">
                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-[#524E6E]">
                    Category
                  </label>
                  <select
                    value={categoryFilter}
                    onChange={(e) => setCategoryFilter(e.target.value)}
                    className="min-h-[38px] w-full rounded-lg border border-[#E5E2F5] bg-white px-2.5 text-xs font-semibold text-[#16132B]"
                  >
                    <option value="all">All categories</option>
                    {categoryOptions.map((cat) => (
                      <option key={cat} value={cat}>
                        {cat}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-[#524E6E]">
                    Stock &amp; status
                  </label>
                  <select
                    value={statusFilter}
                    onChange={(e) => setStatusFilter(e.target.value as StockStatusFilter)}
                    className="min-h-[38px] w-full rounded-lg border border-[#E5E2F5] bg-white px-2.5 text-xs font-semibold text-[#16132B]"
                  >
                    <option value="all">All statuses</option>
                    <option value="available">Available only</option>
                    <option value="unavailable">Unavailable</option>
                    <option value="low_stock">Low stock</option>
                    <option value="out_of_stock">Out of stock</option>
                  </select>
                </div>
                <div className="col-span-2 flex items-center gap-2">
                  <select
                    aria-label="Sort catalog mobile"
                    value={sortBy}
                    onChange={(e) => setSortBy(e.target.value as CatalogSort)}
                    className="min-h-[38px] flex-1 rounded-lg border border-[#E5E2F5] bg-white px-2.5 text-xs font-semibold text-[#16132B]"
                  >
                    <option value="updated">Sort: Recently updated</option>
                    <option value="price_asc">Sort: Price low to high</option>
                    <option value="price_desc">Sort: Price high to low</option>
                    <option value="stock_asc">Sort: Lowest stock first</option>
                    <option value="name_asc">Sort: Name A–Z</option>
                  </select>
                  {activeFilterCount > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setCategoryFilter("all");
                        setStatusFilter("all");
                        setSortBy("updated");
                      }}
                      className="min-h-[38px] rounded-lg border border-[#E5E2F5] bg-white px-3 text-xs font-semibold text-[#6039F5]"
                    >
                      Reset
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Horizontal scrollable quick status tabs */}
            <div className="flex items-center gap-1.5 overflow-x-auto border-t border-[#F2EEFE] px-2.5 py-2 sm:px-3.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              {(
                [
                  ["all", "All items"],
                  ["available", "Available"],
                  ["low_stock", "Low stock"],
                  ["out_of_stock", "Out of stock"],
                  ["unavailable", "Hidden"],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setStatusFilter(key)}
                  className={`min-h-[32px] rounded-lg px-3 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                    statusFilter === key
                      ? "bg-[#16132B] text-white"
                      : "text-[#524E6E] hover:bg-[#F7F6FC] hover:text-[#16132B]"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {/* Product List */}
          {isLoading ? (
            <div className="rounded-xl border border-[#E5E2F5] bg-white p-4 space-y-3">
              {[1, 2, 3, 4].map((n) => (
                <div key={n} className="h-16 animate-pulse rounded-lg bg-[#F2EEFE]" />
              ))}
            </div>
          ) : filteredProducts.length === 0 ? (
            <div className="rounded-xl border border-[#E5E2F5] bg-white p-6 text-center">
              <Empty>
                {products.length === 0
                  ? "No products in your catalog yet. Add your first product with Naira prices, variants, photos, and stock counts."
                  : "No products match your current search or filter."}
              </Empty>
              {products.length === 0 && (
                <div className="mt-4 flex flex-wrap items-center justify-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => setEditingProduct("new")}
                    className="btn btn-primary btn-sm gap-1.5"
                  >
                    <Plus size={14} />
                    <span>Add product</span>
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div className="overflow-hidden rounded-xl border border-[#E5E2F5] bg-white">
              {/* Desktop Enterprise Table */}
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-left">
                  <thead>
                    <tr>
                      <th>Product</th>
                      <th>Price (NGN)</th>
                      <th>Variants &amp; media</th>
                      <th>Stock</th>
                      <th>Available</th>
                      <th className="text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredProducts.map((product) => {
                      const priceRange = computePriceRange(product);
                      const stock = computeEffectiveStock(product);
                      const coverPhoto = product.photos[0]?.url;
                      const isBusy = busyProductId === product.id;

                      return (
                        <tr
                          key={product.id}
                          className={`hover:bg-[#F7F6FC] ${!product.available ? "opacity-75" : ""}`}
                        >
                          <td className="max-w-[300px]">
                            <div className="flex items-center gap-3 min-w-0">
                              <button
                                type="button"
                                onClick={() => setEditingProduct(product)}
                                className="h-12 w-12 shrink-0 overflow-hidden rounded-lg border border-[#E5E2F5] bg-[#F7F6FC] flex items-center justify-center"
                                aria-label={`Edit ${product.name}`}
                              >
                                <ResilientImage
                                  src={coverPhoto}
                                  alt={product.name}
                                  loading="lazy"
                                  decoding="async"
                                  referrerPolicy="no-referrer"
                                  className="h-full w-full object-cover"
                                  fallback={<ImageIcon size={18} className="text-[#524E6E]" />}
                                />
                              </button>
                              <div className="min-w-0">
                                <button
                                  type="button"
                                  onClick={() => setEditingProduct(product)}
                                  className="block truncate text-left text-sm font-bold text-[#16132B] hover:text-[#6039F5]"
                                >
                                  {product.name}
                                </button>
                                <p className="mt-0.5 truncate text-xs text-[#524E6E] tabular-nums">
                                  {product.category || "Uncategorized"}
                                  {product.sku ? ` · ${product.sku}` : ""}
                                  {product.sourceChannel !== "manual"
                                    ? ` · ${sourceLabel(product.sourceChannel)}`
                                    : ""}
                                </p>
                              </div>
                            </div>
                          </td>

                          <td className="whitespace-nowrap tabular-nums">
                            <div className="text-sm font-bold text-[#16132B]">
                              {priceRange.display}
                            </div>
                            {product.compareAtPrice &&
                              product.compareAtPrice > priceRange.minPrice && (
                                <div className="text-xs text-[#6B7B74] line-through">
                                  {naira(product.compareAtPrice)}
                                </div>
                              )}
                          </td>

                          <td className="text-xs text-[#524E6E] tabular-nums">
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                              <span>
                                {product.variants.length > 0
                                  ? `${product.variants.length} variant${product.variants.length === 1 ? "" : "s"}`
                                  : "Single item"}
                              </span>
                              <span>·</span>
                              <span>
                                {product.photos.length} photo
                                {product.photos.length === 1 ? "" : "s"}
                              </span>
                              {product.videos.length > 0 && (
                                <>
                                  <span>·</span>
                                  <span className="font-medium text-[#16132B]">
                                    {product.videos.length} video
                                  </span>
                                </>
                              )}
                            </div>
                          </td>

                          <td className="whitespace-nowrap tabular-nums">
                            {product.variants.length > 0 ? (
                              <button
                                type="button"
                                onClick={() => setEditingProduct(product)}
                                className={`text-xs font-semibold hover:underline ${
                                  stock.outOfStock
                                    ? "text-[#B42318]"
                                    : stock.lowStock
                                      ? "text-[#8A5300]"
                                      : "text-[#16132B]"
                                }`}
                              >
                                {stock.totalStock === null
                                  ? `${stock.availableVariantsCount} active`
                                  : `${stock.totalStock} across variants`}
                              </button>
                            ) : product.trackStock && typeof stock.totalStock === "number" ? (
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  disabled={isBusy || stock.totalStock <= 0}
                                  onClick={() => void handleQuickStockDelta(product, -1)}
                                  aria-label={`Decrease stock for ${product.name}`}
                                  className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-[#E5E2F5] text-[#524E6E] hover:bg-[#F7F6FC] disabled:opacity-40"
                                >
                                  <Minus size={12} />
                                </button>
                                <span
                                  className={`min-w-[2.2rem] text-center text-xs font-bold ${
                                    stock.outOfStock
                                      ? "text-[#B42318]"
                                      : stock.lowStock
                                        ? "text-[#8A5300]"
                                        : "text-[#16132B]"
                                  }`}
                                >
                                  {stock.totalStock}
                                </span>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => void handleQuickStockDelta(product, 1)}
                                  aria-label={`Increase stock for ${product.name}`}
                                  className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-[#E5E2F5] text-[#524E6E] hover:bg-[#F7F6FC] disabled:opacity-40"
                                >
                                  <Plus size={12} />
                                </button>
                              </div>
                            ) : (
                              <span className="text-xs text-[#524E6E]">Made to order</span>
                            )}
                          </td>

                          <td>
                            <div className="flex items-center gap-2">
                              <AvailabilitySwitch
                                checked={product.available}
                                disabled={isBusy}
                                label={`Toggle availability for ${product.name}`}
                                onToggle={() => void handleQuickToggleAvailable(product)}
                              />
                              <span
                                className={`text-xs font-semibold ${
                                  product.available ? "text-[#6039F5]" : "text-[#524E6E]"
                                }`}
                              >
                                {product.available ? "Active" : "Hidden"}
                              </span>
                            </div>
                          </td>

                          <td className="whitespace-nowrap text-right">
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => handleCopyProductLink(product)}
                                className="btn btn-ghost btn-sm min-h-[34px] px-2.5 text-xs gap-1"
                                title="Copy shareable product page link"
                              >
                                <Copy size={12} aria-hidden="true" />
                                <span>Link</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => setQuoteModalProduct(product)}
                                className="btn btn-ghost btn-sm min-h-[34px] px-2.5 text-xs"
                                title="Build quote with this item"
                              >
                                Quote
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditingProduct(product)}
                                className="btn btn-ghost btn-sm min-h-[34px] px-2.5 text-xs gap-1"
                              >
                                <Edit3 size={12} aria-hidden="true" />
                                <span>Edit</span>
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleDeleteProduct(product)}
                                aria-label={`Delete ${product.name}`}
                                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#E5E2F5] text-[#524E6E] hover:border-[#F2C6C2] hover:bg-[#FEF3F2] hover:text-[#B42318]"
                              >
                                <Trash2 size={13} />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* Mobile Clean Enterprise Product List */}
              <div className="divide-y divide-[#F2EEFE] md:hidden">
                {filteredProducts.map((product) => {
                  const priceRange = computePriceRange(product);
                  const stock = computeEffectiveStock(product);
                  const coverPhoto = product.photos[0]?.url;
                  const isBusy = busyProductId === product.id;

                  return (
                    <div
                      key={product.id}
                      className={`p-3.5 space-y-2.5 ${!product.available ? "bg-[#F7F6FC]/80" : ""}`}
                    >
                      <div className="flex items-start gap-3">
                        <button
                          type="button"
                          onClick={() => setEditingProduct(product)}
                          className="h-14 w-14 shrink-0 overflow-hidden rounded-lg border border-[#E5E2F5] bg-[#F7F6FC] flex items-center justify-center"
                          aria-label={`Edit ${product.name}`}
                        >
                          <ResilientImage
                            src={coverPhoto}
                            alt={product.name}
                            loading="lazy"
                            decoding="async"
                            referrerPolicy="no-referrer"
                            className="h-full w-full object-cover"
                            fallback={<ImageIcon size={20} className="text-[#524E6E]" />}
                          />
                        </button>

                        <div className="min-w-0 flex-1">
                          <div className="flex items-start justify-between gap-2">
                            <button
                              type="button"
                              onClick={() => setEditingProduct(product)}
                              className="text-left text-sm font-bold text-[#16132B] line-clamp-1"
                            >
                              {product.name}
                            </button>
                            <span className="text-sm font-bold text-[#16132B] tabular-nums shrink-0">
                              {priceRange.display}
                            </span>
                          </div>

                          <p className="mt-0.5 truncate text-xs text-[#524E6E] tabular-nums">
                            {product.category || "Uncategorized"}
                            {product.variants.length > 0
                              ? ` · ${product.variants.length} variants`
                              : ""}
                            {product.videos.length > 0 ? ` · ${product.videos.length} video` : ""}
                            {product.sku ? ` · ${product.sku}` : ""}
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center justify-between gap-2 pt-0.5">
                        {/* Quick Stock or Variant Stock */}
                        <div className="flex items-center gap-2">
                          {product.variants.length > 0 ? (
                            <button
                              type="button"
                              onClick={() => setEditingProduct(product)}
                              className={`text-xs font-semibold tabular-nums ${
                                stock.outOfStock
                                  ? "text-[#B42318]"
                                  : stock.lowStock
                                    ? "text-[#8A5300]"
                                    : "text-[#16132B]"
                              }`}
                            >
                              {stock.totalStock === null
                                ? `${stock.availableVariantsCount} variants active`
                                : `${stock.totalStock} in stock (variants)`}
                            </button>
                          ) : product.trackStock && typeof stock.totalStock === "number" ? (
                            <div className="inline-flex items-center gap-1.5 tabular-nums">
                              <button
                                type="button"
                                disabled={isBusy || stock.totalStock <= 0}
                                onClick={() => void handleQuickStockDelta(product, -1)}
                                aria-label={`Decrease stock for ${product.name}`}
                                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#E5E2F5] bg-white text-[#524E6E] disabled:opacity-40"
                              >
                                <Minus size={12} />
                              </button>
                              <span
                                className={`min-w-[4.2rem] text-center text-xs font-semibold ${
                                  stock.outOfStock
                                    ? "text-[#B42318]"
                                    : stock.lowStock
                                      ? "text-[#8A5300]"
                                      : "text-[#16132B]"
                                }`}
                              >
                                {stock.totalStock} left
                              </span>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => void handleQuickStockDelta(product, 1)}
                                aria-label={`Increase stock for ${product.name}`}
                                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#E5E2F5] bg-white text-[#524E6E] disabled:opacity-40"
                              >
                                <Plus size={12} />
                              </button>
                            </div>
                          ) : (
                            <span className="text-xs text-[#524E6E]">Made to order</span>
                          )}
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <div className="flex items-center gap-1.5">
                            <AvailabilitySwitch
                              checked={product.available}
                              disabled={isBusy}
                              label={`Toggle availability for ${product.name}`}
                              onToggle={() => void handleQuickToggleAvailable(product)}
                            />
                          </div>
                          <button
                            type="button"
                            onClick={() => handleCopyProductLink(product)}
                            aria-label={`Copy link for ${product.name}`}
                            className="inline-flex h-[34px] w-[34px] items-center justify-center rounded-lg border border-[#E5E2F5] bg-white text-[#524E6E] hover:text-[#6039F5]"
                          >
                            <Copy size={13} />
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingProduct(product)}
                            className="btn btn-ghost btn-sm min-h-[34px] px-3 text-xs"
                          >
                            Edit
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </>
      ) : (
        /* ──────────────────── TAB 2: DELIVERY FEE LIST BY AREA ──────────────────── */
        <DeliveryFeesSection
          initialAreas={deliveryAreas}
          onSaved={async () => {
            await refreshCatalog();
            showToast("Delivery fee list saved & synced to Orders, Settings, and AI replies.");
          }}
        />
      )}

      {/* Product Create / Edit Enterprise Modal */}
      {editingProduct !== null && (
        <ProductEditorModal
          key={editingProduct === "new" ? "new" : editingProduct.id}
          initialProduct={editingProduct === "new" ? null : editingProduct}
          onClose={() => setEditingProduct(null)}
          onSaved={async (msg) => {
            setEditingProduct(null);
            await refreshCatalog();
            showToast(msg);
          }}
          onDeleted={async (msg) => {
            setEditingProduct(null);
            await refreshCatalog();
            showToast(msg);
          }}
        />
      )}

      {/* Quote & Suggested Reply Preview Modal */}
      {quoteModalProduct !== null && (
        <QuotePreviewModal
          products={products}
          deliveryAreas={deliveryAreas}
          businessName={workspace?.businessName || "Your Shop"}
          initialProduct={quoteModalProduct}
          onClose={() => setQuoteModalProduct(null)}
        />
      )}
    </AppShell>
  );
}

// ───────────────────────────── DELIVERY FEES SECTION ─────────────────────────────

function DeliveryFeesSection({
  initialAreas,
  onSaved,
}: {
  initialAreas: DeliveryAreaItem[];
  onSaved: () => Promise<void>;
}) {
  const [areas, setAreas] = useState<DeliveryAreaItem[]>(initialAreas);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    if (!dirty) {
      setAreas(initialAreas);
    }
  }, [initialAreas, dirty]);

  const updateRow = (id: string, patch: Partial<DeliveryAreaItem>) => {
    setDirty(true);
    setAreas((prev) => prev.map((a) => (a.id === id ? { ...a, ...patch } : a)));
  };

  const addEmptyRow = () => {
    setDirty(true);
    setAreas((prev) => [
      ...prev,
      {
        id: `zone_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
        zone: "",
        fee: 2500,
        eta: "Same day / 24h",
      },
    ]);
  };

  const addPreset = (preset: { zone: string; fee: number; eta: string }) => {
    const exists = areas.some(
      (a) => a.zone.trim().toLowerCase() === preset.zone.trim().toLowerCase(),
    );
    if (exists) return;
    setDirty(true);
    setAreas((prev) => [
      ...prev,
      {
        id: `zone_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
        zone: preset.zone,
        fee: preset.fee,
        eta: preset.eta,
      },
    ]);
  };

  const removeRow = (id: string) => {
    setDirty(true);
    setAreas((prev) => prev.filter((a) => a.id !== id));
  };

  const saveAll = async (e: FormEvent) => {
    e.preventDefault();
    const cleaned = areas
      .map((a) => ({
        ...a,
        zone: a.zone.trim(),
        fee: Math.max(0, Math.round(Number(a.fee) || 0)),
        eta: a.eta.trim() || "Same day / 24h",
      }))
      .filter((a) => a.zone.length > 0);

    if (cleaned.length === 0) {
      setError("Add at least one delivery area or store pickup option.");
      return;
    }

    setBusy(true);
    setError("");
    const res = await saveCatalogDeliveryAreas(cleaned);
    setBusy(false);
    if (res.error) {
      setError(res.error);
      return;
    }
    setDirty(false);
    await onSaved();
  };

  return (
    <form
      onSubmit={(e) => void saveAll(e)}
      className="rounded-xl border border-[#E5E2F5] bg-white p-4 sm:p-5 space-y-4"
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-base font-bold text-[#16132B]">Delivery fee list by area</h2>
          <p className="mt-0.5 text-xs text-[#524E6E]">
            Quotes, Orders, Settings, and AI suggested replies automatically use these Naira fees.
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={addEmptyRow}
            className="btn btn-ghost btn-sm gap-1.5 whitespace-nowrap"
          >
            <Plus size={14} aria-hidden="true" />
            <span>Add area</span>
          </button>
          <button
            type="submit"
            disabled={busy}
            className="btn btn-primary btn-sm whitespace-nowrap"
          >
            {busy ? "Saving..." : "Save delivery fees"}
          </button>
        </div>
      </div>

      {error && (
        <p className="rounded-lg border border-[#F2C6C2] bg-[#FEF3F2] px-3 py-2 text-xs font-medium text-[#B42318]">
          {error}
        </p>
      )}

      {/* Quick Nigerian Zone Presets */}
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-[11px] font-semibold text-[#524E6E] mr-1">Quick add:</span>
        {NIGERIA_DELIVERY_PRESETS.map((preset) => {
          const added = areas.some(
            (a) => a.zone.trim().toLowerCase() === preset.zone.trim().toLowerCase(),
          );
          return (
            <button
              key={preset.zone}
              type="button"
              disabled={added}
              onClick={() => addPreset(preset)}
              className="rounded-lg border border-[#E5E2F5] bg-[#F7F6FC] px-2.5 py-1 text-xs font-medium text-[#16132B] hover:bg-[#F2EEFE] disabled:opacity-45"
            >
              + {preset.zone} ({naira(preset.fee)})
            </button>
          );
        })}
      </div>

      {areas.length === 0 ? (
        <Empty>No delivery zones added yet. Tap &ldquo;Add area&rdquo; or a preset above.</Empty>
      ) : (
        <div className="divide-y divide-[#F2EEFE] border-t border-[#F2EEFE]">
          {areas.map((area) => (
            <div
              key={area.id}
              className="grid grid-cols-1 gap-2.5 py-3 sm:grid-cols-[1.4fr_0.9fr_1.1fr_auto] sm:items-end"
            >
              <div>
                <label className="mb-1 block text-[11px] font-semibold text-[#524E6E]">
                  Area / Zone
                </label>
                <input
                  value={area.zone}
                  onChange={(e) => updateRow(area.id, { zone: e.target.value })}
                  placeholder="e.g. Lagos Mainland (Yaba, Surulere, Ikeja)"
                  className="field min-h-[40px] text-sm"
                  required
                />
              </div>

              <div>
                <label className="mb-1 block text-[11px] font-semibold text-[#524E6E]">
                  Fee (₦)
                </label>
                <input
                  type="number"
                  min={0}
                  max={500000}
                  value={area.fee}
                  onChange={(e) =>
                    updateRow(area.id, { fee: Math.max(0, Number(e.target.value) || 0) })
                  }
                  className="field min-h-[40px] text-sm tabular-nums"
                  required
                />
              </div>

              <div>
                <label className="mb-1 block text-[11px] font-semibold text-[#524E6E]">
                  Estimated timeline
                </label>
                <input
                  value={area.eta}
                  onChange={(e) => updateRow(area.id, { eta: e.target.value })}
                  placeholder="Same day / 24h"
                  className="field min-h-[40px] text-sm"
                />
              </div>

              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => removeRow(area.id)}
                  aria-label={`Remove ${area.zone || "delivery zone"}`}
                  className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-[#E5E2F5] text-[#524E6E] hover:border-[#F2C6C2] hover:bg-[#FEF3F2] hover:text-[#B42318]"
                >
                  <Trash2 size={14} />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </form>
  );
}

// ───────────────────────────── PRODUCT EDITOR MODAL ─────────────────────────────

function ProductEditorModal({
  initialProduct,
  onClose,
  onSaved,
  onDeleted,
}: {
  initialProduct: CatalogProduct | null;
  onClose: () => void;
  onSaved: (msg: string) => Promise<void>;
  onDeleted: (msg: string) => Promise<void>;
}) {
  const [sectionTab, setSectionTab] = useState<"details" | "variants" | "media">("details");

  const [name, setName] = useState(initialProduct?.name || "");
  const [priceInput, setPriceInput] = useState(initialProduct ? String(initialProduct.price) : "");
  const [compareAtInput, setCompareAtInput] = useState(
    initialProduct?.compareAtPrice ? String(initialProduct.compareAtPrice) : "",
  );
  const [sku, setSku] = useState(initialProduct?.sku || "");
  const [category, setCategory] = useState(initialProduct?.category || "");
  const [description, setDescription] = useState(initialProduct?.description || "");
  const [quoteNotes, setQuoteNotes] = useState(initialProduct?.quoteNotes || "");
  const [available, setAvailable] = useState(initialProduct?.available ?? true);

  const [trackStock, setTrackStock] = useState(initialProduct?.trackStock ?? true);
  const [stockCountInput, setStockCountInput] = useState(
    typeof initialProduct?.stockCount === "number" ? String(initialProduct.stockCount) : "10",
  );
  const [lowStockThreshold, setLowStockThreshold] = useState(
    initialProduct?.lowStockThreshold ?? 5,
  );

  // Enterprise variants state
  const [hasVariants, setHasVariants] = useState((initialProduct?.variants.length ?? 0) > 0);
  const [variantOptions, setVariantOptions] = useState<CatalogVariantOption[]>(
    initialProduct?.variantOptions.length
      ? initialProduct.variantOptions
      : [
          {
            id: "opt_size",
            name: "Size",
            values: ["M", "L"],
          },
        ],
  );
  const [optionRawInputs, setOptionRawInputs] = useState<Record<string, string>>(() => {
    const map: Record<string, string> = {};
    const src = initialProduct?.variantOptions.length
      ? initialProduct.variantOptions
      : [{ id: "opt_size", name: "Size", values: ["M", "L"] }];
    for (const o of src) {
      map[o.id] = o.values.join(", ");
    }
    return map;
  });
  const [variants, setVariants] = useState<CatalogVariant[]>(initialProduct?.variants ?? []);

  // Photos & Videos state
  const [photos, setPhotos] = useState<CatalogMediaItem[]>(initialProduct?.photos ?? []);
  const [videos, setVideos] = useState<CatalogMediaItem[]>(initialProduct?.videos ?? []);
  const [photoUrlInput, setPhotoUrlInput] = useState("");
  const [videoUrlInput, setVideoUrlInput] = useState("");
  const [uploadingMedia, setUploadingMedia] = useState(false);
  const [mediaStatusText, setMediaStatusText] = useState("");
  const [mediaSavingsNote, setMediaSavingsNote] = useState("");

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const videoInputRef = useRef<HTMLInputElement | null>(null);

  const parsedBasePrice = Math.max(0, Number.parseInt(priceInput.replace(/\D/g, ""), 10) || 0);

  const handleGenerateCombinations = () => {
    const hydratedOptions = variantOptions
      .map((opt) => {
        const raw = optionRawInputs[opt.id] ?? opt.values.join(", ");
        const values = raw
          .split(",")
          .map((v) => v.trim())
          .filter(Boolean);
        return {
          ...opt,
          values,
        };
      })
      .filter((o) => o.name.trim() && o.values.length > 0);

    if (hydratedOptions.length === 0) {
      setError("Add at least one option name (e.g. Size) and comma-separated values (e.g. M, L).");
      return;
    }

    setError("");
    setVariantOptions(hydratedOptions);
    const combos = generateVariantCombinations({
      options: hydratedOptions,
      basePrice: parsedBasePrice,
      baseSku: sku.trim(),
      existingVariants: variants,
    });
    setVariants(combos);
  };

  const handleAddSingleVariant = () => {
    setHasVariants(true);
    setVariants((prev) => [
      ...prev,
      {
        id: `var_${Date.now().toString(36)}_${prev.length + 1}`,
        title: `Option ${prev.length + 1}`,
        sku: sku.trim() ? `${sku.trim()}-${prev.length + 1}` : "",
        options: { Option: `Option ${prev.length + 1}` },
        price: parsedBasePrice,
        compareAtPrice: null,
        stockCount: 5,
        available: true,
      },
    ]);
  };

  const handleUploadPhotos = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setUploadingMedia(true);
    setError("");
    setMediaSavingsNote("");
    let totalOrig = 0;
    let totalComp = 0;
    let uploadedCount = 0;

    try {
      const selected = Array.from(files).slice(0, 6);
      for (let i = 0; i < selected.length; i++) {
        const file = selected[i];
        if (!file) continue;
        setMediaStatusText(`Compressing photo ${i + 1}/${selected.length}...`);
        const compressed = await compressProductPhoto(file);
        totalOrig += compressed.originalBytes;
        totalComp += compressed.compressedBytes;

        setMediaStatusText(`Uploading photo ${i + 1}/${selected.length}...`);
        const res = await uploadCatalogMedia({
          kind: "image",
          mimeType: compressed.mimeType,
          base64Data: compressed.base64Data,
          label: file.name,
        });
        if (res.error || !res.item) {
          setError(res.error || "Could not upload photo.");
          break;
        }
        uploadedCount++;
        setPhotos((prev) => [...prev, res.item!].slice(0, 12));
      }
      if (uploadedCount > 0 && totalComp > 0) {
        setMediaSavingsNote(
          `Optimized ${uploadedCount} photo${uploadedCount === 1 ? "" : "s"}: ${formatBytesLabel(totalOrig)} → ${formatBytesLabel(totalComp)}`,
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not compress selected photo.");
    } finally {
      setUploadingMedia(false);
      setMediaStatusText("");
      if (photoInputRef.current) photoInputRef.current.value = "";
    }
  };

  const handleUploadVideo = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    setUploadingMedia(true);
    setError("");
    setMediaSavingsNote("");
    try {
      setMediaStatusText("Compressing video 0%...");
      const compressed = await compressProductVideo(file, (pct) => {
        setMediaStatusText(`Compressing video ${pct}%...`);
      });
      setMediaStatusText("Uploading compressed video...");
      const res = await uploadCatalogMedia({
        kind: "video",
        mimeType: compressed.mimeType,
        base64Data: compressed.base64Data,
        label: file.name,
      });
      if (res.error || !res.item) {
        setError(res.error || "Could not upload video.");
        return;
      }
      setVideos((prev) => [...prev, res.item!].slice(0, 6));
      setMediaSavingsNote(
        `Optimized video: ${formatBytesLabel(compressed.originalBytes)} → ${formatBytesLabel(compressed.compressedBytes)}`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not compress selected video.");
    } finally {
      setUploadingMedia(false);
      setMediaStatusText("");
      if (videoInputRef.current) videoInputRef.current.value = "";
    }
  };

  const addPhotoUrl = () => {
    const clean = photoUrlInput.trim();
    if (!clean) return;
    if (!isSafeHttpOrLocalUrl(clean)) {
      setError("Photo URL must start with https://, http://, or /");
      return;
    }
    setError("");
    setPhotos((prev) => [
      ...prev,
      {
        id: `img_${Date.now().toString(36)}`,
        kind: "image",
        url: clean,
        mimeType: "",
        label: name.trim() || "Product photo",
      },
    ]);
    setPhotoUrlInput("");
  };

  const addVideoUrl = () => {
    const clean = videoUrlInput.trim();
    if (!clean) return;
    if (!isSafeHttpOrLocalUrl(clean)) {
      setError("Video URL must start with https://, http://, or /");
      return;
    }
    setError("");
    setVideos((prev) => [
      ...prev,
      {
        id: `vid_${Date.now().toString(36)}`,
        kind: "video",
        url: clean,
        mimeType: "",
        label: `${name.trim() || "Product"} video`,
      },
    ]);
    setVideoUrlInput("");
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError("Enter a product name.");
      setSectionTab("details");
      return;
    }

    const activeVariants = hasVariants ? variants.filter((v) => v.title.trim()) : [];
    const hydratedOptions = hasVariants
      ? variantOptions
          .map((opt) => ({
            ...opt,
            name: opt.name.trim(),
            values: (optionRawInputs[opt.id] ?? opt.values.join(", "))
              .split(",")
              .map((v) => v.trim())
              .filter(Boolean),
          }))
          .filter((o) => o.name && o.values.length > 0)
      : [];

    const payload: CatalogProductPayload = {
      name: name.trim(),
      sku: sku.trim(),
      category: category.trim(),
      description: description.trim(),
      price: parsedBasePrice,
      compareAtPrice: compareAtInput.trim()
        ? Math.max(0, Number.parseInt(compareAtInput.replace(/\D/g, ""), 10) || 0)
        : null,
      available,
      trackStock,
      stockCount:
        activeVariants.length > 0
          ? null
          : trackStock
            ? Math.max(0, Number.parseInt(stockCountInput.replace(/\D/g, ""), 10) || 0)
            : null,
      lowStockThreshold: Math.max(0, lowStockThreshold || 5),
      variantOptions: hydratedOptions,
      variants: activeVariants,
      photos,
      videos,
      sourceChannel: initialProduct?.sourceChannel || "manual",
      quoteNotes: quoteNotes.trim(),
    };

    setBusy(true);
    setError("");
    const res = initialProduct
      ? await updateCatalogProduct(initialProduct.id, payload)
      : await createCatalogProduct(payload);
    setBusy(false);

    if (res.error) {
      setError(res.error);
      return;
    }

    await onSaved(
      initialProduct
        ? `Updated "${name.trim()}" in Catalog.`
        : `Added "${name.trim()}" to Catalog.`,
    );
  };

  const handleDelete = async () => {
    if (!initialProduct) return;
    setBusy(true);
    const res = await deleteCatalogProduct(initialProduct.id);
    setBusy(false);
    if (!res.ok) {
      setError(res.error || "Could not remove product.");
      return;
    }
    await onDeleted(`Removed "${initialProduct.name}".`);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/45 sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label={initialProduct ? `Edit ${initialProduct.name}` : "Add product"}
      onClick={onClose}
    >
      <form
        onSubmit={(e) => void submit(e)}
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-t-2xl border border-[#E5E2F5] bg-white shadow-2xl sm:rounded-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-[#F2EEFE] px-4 py-3.5 sm:px-6">
          <div className="min-w-0">
            <h2 className="text-base sm:text-lg font-bold text-[#16132B] truncate">
              {initialProduct ? initialProduct.name : "Add new product"}
            </h2>
            <p className="text-xs text-[#524E6E]">
              Complete details power Quotes, AI Suggested Replies, Orders, and your Shop page.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close product editor"
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-[#524E6E] hover:bg-[#F7F6FC]"
          >
            <X size={18} />
          </button>
        </div>

        {/* Sub-navigation Tabs */}
        <div className="grid grid-cols-3 gap-1 border-b border-[#F2EEFE] bg-[#F7F6FC] px-4 py-2 sm:px-6">
          {(
            [
              ["details", "Details & Stock"],
              ["variants", `Variants (${hasVariants ? variants.length : 0})`],
              ["media", `Photos & Videos (${photos.length + videos.length})`],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setSectionTab(key)}
              className={`min-h-[36px] rounded-lg px-2 text-xs font-semibold transition-colors whitespace-nowrap ${
                sectionTab === key
                  ? "bg-white text-[#16132B] shadow-xs border border-[#E5E2F5]"
                  : "text-[#524E6E] hover:text-[#16132B]"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto px-4 py-4 sm:px-6 space-y-4">
          {error && (
            <div className="rounded-lg border border-[#F2C6C2] bg-[#FEF3F2] px-3 py-2 text-xs font-medium text-[#B42318]">
              {error}
            </div>
          )}

          {sectionTab === "details" && (
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-3 rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] px-3.5 py-2.5">
                <div>
                  <span className="text-sm font-semibold text-[#16132B]">
                    Available for sale &amp; quotes
                  </span>
                  <p className="text-xs text-[#524E6E]">
                    When off, hidden from your storefront and excluded from AI price quotes.
                  </p>
                </div>
                <AvailabilitySwitch
                  checked={available}
                  label="Product available toggle"
                  onToggle={() => setAvailable((v) => !v)}
                />
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="sm:col-span-2">
                  <label className="mb-1 block text-xs font-semibold text-[#524E6E]">
                    Product name *
                  </label>
                  <input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="e.g. Ankara Structured Tote Bag"
                    className="field text-sm"
                    required
                    autoFocus={!initialProduct}
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-semibold text-[#524E6E]">
                    Price in Naira (₦) *
                  </label>
                  <input
                    type="number"
                    min={0}
                    value={priceInput}
                    onChange={(e) => setPriceInput(e.target.value)}
                    placeholder="18500"
                    className="field text-sm tabular-nums"
                    required
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-semibold text-[#524E6E]">
                    Compare-at price (₦, optional)
                  </label>
                  <input
                    type="number"
                    min={0}
                    value={compareAtInput}
                    onChange={(e) => setCompareAtInput(e.target.value)}
                    placeholder="22000"
                    className="field text-sm tabular-nums"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-semibold text-[#524E6E]">
                    Category
                  </label>
                  <input
                    list="catalog-category-suggestions"
                    value={category}
                    onChange={(e) => setCategory(e.target.value)}
                    placeholder="e.g. Bags & Accessories"
                    className="field text-sm"
                  />
                  <datalist id="catalog-category-suggestions">
                    {CATEGORY_SUGGESTIONS.map((c) => (
                      <option key={c} value={c} />
                    ))}
                  </datalist>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-semibold text-[#524E6E]">
                    SKU / Item code
                  </label>
                  <input
                    value={sku}
                    onChange={(e) => setSku(e.target.value)}
                    placeholder="e.g. ANK-TOTE-01"
                    className="field text-sm tabular-nums"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label className="mb-1 block text-xs font-semibold text-[#524E6E]">
                    Product description
                  </label>
                  <textarea
                    rows={3}
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder="Fabric, dimensions, ingredients, or what comes in the pack..."
                    className="field text-sm"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label className="mb-1 block text-xs font-semibold text-[#524E6E]">
                    Quote &amp; AI reply note (optional)
                  </label>
                  <input
                    value={quoteNotes}
                    onChange={(e) => setQuoteNotes(e.target.value)}
                    placeholder="e.g. Wholesale 5+ pcs is ₦16,000 each; ships in branded dust bag"
                    className="field text-sm"
                  />
                </div>
              </div>

              {/* Simple Stock Counts */}
              <div className="rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] p-3.5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <span className="text-sm font-semibold text-[#16132B]">Stock tracking</span>
                    <p className="text-xs text-[#524E6E]">
                      {hasVariants && variants.length > 0
                        ? "Stock is summed automatically from your active variants."
                        : "Track simple units on hand or leave off for made-to-order items."}
                    </p>
                  </div>
                  <input
                    type="checkbox"
                    checked={trackStock}
                    onChange={(e) => setTrackStock(e.target.checked)}
                    aria-label="Track stock count"
                    className="h-4 w-4 accent-[#6039F5]"
                  />
                </div>

                {trackStock && (!hasVariants || variants.length === 0) && (
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-[#524E6E]">
                        Units in stock
                      </label>
                      <input
                        type="number"
                        min={0}
                        value={stockCountInput}
                        onChange={(e) => setStockCountInput(e.target.value)}
                        className="field min-h-[40px] text-sm tabular-nums"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-[#524E6E]">
                        Low-stock alert at
                      </label>
                      <input
                        type="number"
                        min={1}
                        value={lowStockThreshold}
                        onChange={(e) =>
                          setLowStockThreshold(Math.max(1, Number(e.target.value) || 5))
                        }
                        className="field min-h-[40px] text-sm tabular-nums"
                      />
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {sectionTab === "variants" && (
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-3 rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] px-3.5 py-2.5">
                <div>
                  <span className="text-sm font-semibold text-[#16132B]">
                    Enterprise-grade product variants
                  </span>
                  <p className="text-xs text-[#524E6E]">
                    Add sizes, colors, pack sizes, or weights with individual SKUs, Naira prices,
                    and stock counts.
                  </p>
                </div>
                <AvailabilitySwitch
                  checked={hasVariants}
                  label="Enable product variants"
                  onToggle={() => setHasVariants((v) => !v)}
                />
              </div>

              {!hasVariants ? (
                <div className="rounded-xl border border-dashed border-[#C6C0DE] p-6 text-center space-y-2">
                  <Layers size={22} className="mx-auto text-[#6039F5]" aria-hidden="true" />
                  <p className="text-sm font-semibold text-[#16132B]">
                    Single-price product (no variants)
                  </p>
                  <p className="text-xs text-[#524E6E]">
                    Turn on variants above if this item comes in multiple sizes, colors, or packs.
                  </p>
                </div>
              ) : (
                <>
                  {/* Variant Options Matrix Generator */}
                  <div className="rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] p-3.5 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-bold uppercase tracking-wide text-[#524E6E]">
                        Option attributes (e.g. Size, Color)
                      </span>
                      {variantOptions.length < 3 && (
                        <button
                          type="button"
                          onClick={() => {
                            const id = `opt_${Date.now().toString(36)}`;
                            setVariantOptions((prev) => [
                              ...prev,
                              { id, name: "Color", values: ["Black", "Cream"] },
                            ]);
                            setOptionRawInputs((prev) => ({ ...prev, [id]: "Black, Cream" }));
                          }}
                          className="text-xs font-semibold text-[#6039F5] hover:underline"
                        >
                          + Add option axis
                        </button>
                      )}
                    </div>

                    <div className="space-y-2">
                      {variantOptions.map((opt) => (
                        <div key={opt.id} className="grid grid-cols-[1fr_1.6fr_auto] gap-2">
                          <input
                            value={opt.name}
                            onChange={(e) =>
                              setVariantOptions((prev) =>
                                prev.map((o) =>
                                  o.id === opt.id ? { ...o, name: e.target.value } : o,
                                ),
                              )
                            }
                            placeholder="Option (e.g. Size)"
                            className="field min-h-[38px] text-xs"
                          />
                          <input
                            value={optionRawInputs[opt.id] ?? opt.values.join(", ")}
                            onChange={(e) =>
                              setOptionRawInputs((prev) => ({
                                ...prev,
                                [opt.id]: e.target.value,
                              }))
                            }
                            placeholder="Values separated by comma (S, M, L)"
                            className="field min-h-[38px] text-xs"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              setVariantOptions((prev) => prev.filter((o) => o.id !== opt.id))
                            }
                            aria-label={`Remove option ${opt.name}`}
                            className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-[#E5E2F5] bg-white text-[#524E6E] hover:text-[#B42318]"
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      ))}
                    </div>

                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={handleGenerateCombinations}
                        className="btn btn-primary btn-sm text-xs"
                      >
                        Generate variant combinations
                      </button>
                      <button
                        type="button"
                        onClick={handleAddSingleVariant}
                        className="btn btn-ghost btn-sm text-xs"
                      >
                        + Add custom row
                      </button>
                    </div>
                  </div>

                  {/* Variant Rows */}
                  {variants.length > 0 && (
                    <div className="divide-y divide-[#F2EEFE] rounded-xl border border-[#E5E2F5]">
                      {variants.map((v) => (
                        <div
                          key={v.id}
                          className="grid grid-cols-1 gap-2 p-3 sm:grid-cols-[1.4fr_0.9fr_0.9fr_0.7fr_auto] sm:items-end"
                        >
                          <div>
                            <label className="mb-1 block text-[11px] font-semibold text-[#524E6E]">
                              Variant
                            </label>
                            <input
                              value={v.title}
                              onChange={(e) =>
                                setVariants((prev) =>
                                  prev.map((row) =>
                                    row.id === v.id ? { ...row, title: e.target.value } : row,
                                  ),
                                )
                              }
                              className="field min-h-[38px] text-xs font-semibold"
                            />
                          </div>
                          <div>
                            <label className="mb-1 block text-[11px] font-semibold text-[#524E6E]">
                              SKU
                            </label>
                            <input
                              value={v.sku}
                              onChange={(e) =>
                                setVariants((prev) =>
                                  prev.map((row) =>
                                    row.id === v.id ? { ...row, sku: e.target.value } : row,
                                  ),
                                )
                              }
                              placeholder="SKU"
                              className="field min-h-[38px] text-xs tabular-nums"
                            />
                          </div>
                          <div>
                            <label className="mb-1 block text-[11px] font-semibold text-[#524E6E]">
                              Price (₦)
                            </label>
                            <input
                              type="number"
                              min={0}
                              value={v.price}
                              onChange={(e) =>
                                setVariants((prev) =>
                                  prev.map((row) =>
                                    row.id === v.id
                                      ? { ...row, price: Math.max(0, Number(e.target.value) || 0) }
                                      : row,
                                  ),
                                )
                              }
                              className="field min-h-[38px] text-xs tabular-nums"
                            />
                          </div>
                          <div>
                            <label className="mb-1 block text-[11px] font-semibold text-[#524E6E]">
                              Stock
                            </label>
                            <input
                              type="number"
                              min={0}
                              value={v.stockCount ?? ""}
                              onChange={(e) =>
                                setVariants((prev) =>
                                  prev.map((row) =>
                                    row.id === v.id
                                      ? {
                                          ...row,
                                          stockCount:
                                            e.target.value === ""
                                              ? null
                                              : Math.max(0, Number(e.target.value) || 0),
                                        }
                                      : row,
                                  ),
                                )
                              }
                              placeholder="∞"
                              className="field min-h-[38px] text-xs tabular-nums"
                            />
                          </div>
                          <div className="flex items-center justify-between sm:justify-end gap-2 pt-1">
                            <AvailabilitySwitch
                              checked={v.available}
                              label={`Toggle ${v.title}`}
                              onToggle={() =>
                                setVariants((prev) =>
                                  prev.map((row) =>
                                    row.id === v.id ? { ...row, available: !row.available } : row,
                                  ),
                                )
                              }
                            />
                            <button
                              type="button"
                              onClick={() =>
                                setVariants((prev) => prev.filter((row) => row.id !== v.id))
                              }
                              aria-label={`Remove variant ${v.title}`}
                              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#E5E2F5] text-[#524E6E] hover:text-[#B42318]"
                            >
                              <Trash2 size={13} />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {sectionTab === "media" && (
            <div className="space-y-5">
              {(mediaStatusText || mediaSavingsNote) && (
                <div className="rounded-xl border border-[#6039F5]/25 bg-[#F2EEFE] px-3.5 py-2 text-xs font-semibold text-[#16132B] tabular-nums">
                  {mediaStatusText || mediaSavingsNote}
                </div>
              )}

              {/* Product Photos */}
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-bold text-[#16132B]">Product photos</h3>
                    <p className="text-xs text-[#524E6E]">
                      Auto-compressed to crisp KB WebP/JPEG for fast loading. First photo is the
                      cover.
                    </p>
                  </div>
                  <label className="btn btn-ghost btn-sm gap-1.5 cursor-pointer whitespace-nowrap">
                    <ImageIcon size={14} aria-hidden="true" />
                    <span>
                      {uploadingMedia ? mediaStatusText || "Processing..." : "Upload photos"}
                    </span>
                    <input
                      ref={photoInputRef}
                      type="file"
                      accept="image/jpeg,image/png,image/webp,image/gif"
                      multiple
                      disabled={uploadingMedia}
                      onChange={(e) => void handleUploadPhotos(e.target.files)}
                      className="sr-only"
                    />
                  </label>
                </div>

                <div className="flex gap-2">
                  <input
                    value={photoUrlInput}
                    onChange={(e) => setPhotoUrlInput(e.target.value)}
                    placeholder="Or paste photo URL (https://...)"
                    className="field min-h-[38px] flex-1 text-xs"
                  />
                  <button
                    type="button"
                    onClick={addPhotoUrl}
                    className="btn btn-ghost btn-sm text-xs whitespace-nowrap"
                  >
                    Add link
                  </button>
                </div>

                {photos.length > 0 && (
                  <div className="grid grid-cols-3 gap-2.5 sm:grid-cols-4">
                    {photos.map((photo, idx) => (
                      <div
                        key={photo.id}
                        className="group relative overflow-hidden rounded-xl border border-[#E5E2F5] bg-[#F7F6FC]"
                      >
                        <ResilientImage
                          src={photo.url}
                          alt={photo.label || `Product photo ${idx + 1}`}
                          loading="lazy"
                          decoding="async"
                          referrerPolicy="no-referrer"
                          className="aspect-square w-full object-cover"
                          fallback={
                            <div className="flex aspect-square w-full flex-col items-center justify-center gap-1 bg-[#FEF3F2] px-2 text-center">
                              <ImageIcon size={18} className="text-[#B42318]" aria-hidden="true" />
                              <span className="text-[10px] font-semibold text-[#B42318]">
                                Preview failed
                              </span>
                            </div>
                          }
                        />
                        <div className="flex items-center justify-between gap-1 bg-white/95 px-2 py-1 text-[11px] tabular-nums">
                          {idx === 0 ? (
                            <span className="font-bold text-[#6039F5]">
                              Cover
                              {photo.sizeBytes ? ` · ${formatBytesLabel(photo.sizeBytes)}` : ""}
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => {
                                setPhotos((prev) => {
                                  const next = [...prev];
                                  const [picked] = next.splice(idx, 1);
                                  return picked ? [picked, ...next] : prev;
                                });
                              }}
                              className="truncate font-semibold text-[#524E6E] hover:text-[#16132B]"
                            >
                              {photo.sizeBytes ? formatBytesLabel(photo.sizeBytes) : "Set cover"}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() =>
                              setPhotos((prev) => prev.filter((p) => p.id !== photo.id))
                            }
                            aria-label="Remove photo"
                            className="shrink-0 text-[#524E6E] hover:text-[#B42318]"
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Product Videos */}
              <div className="space-y-3 border-t border-[#F2EEFE] pt-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-bold text-[#16132B]">Product videos</h3>
                    <p className="text-xs text-[#524E6E]">
                      Auto-compressed to crisp lightweight KB clips (720p max) for fast mobile
                      playback, or paste a video URL.
                    </p>
                  </div>
                  <label className="btn btn-ghost btn-sm gap-1.5 cursor-pointer whitespace-nowrap">
                    <Film size={14} aria-hidden="true" />
                    <span>
                      {uploadingMedia ? mediaStatusText || "Processing..." : "Upload video"}
                    </span>
                    <input
                      ref={videoInputRef}
                      type="file"
                      accept="video/mp4,video/webm,video/quicktime"
                      disabled={uploadingMedia}
                      onChange={(e) => void handleUploadVideo(e.target.files)}
                      className="sr-only"
                    />
                  </label>
                </div>

                <div className="flex gap-2">
                  <input
                    value={videoUrlInput}
                    onChange={(e) => setVideoUrlInput(e.target.value)}
                    placeholder="Or paste video URL (https://...)"
                    className="field min-h-[38px] flex-1 text-xs"
                  />
                  <button
                    type="button"
                    onClick={addVideoUrl}
                    className="btn btn-ghost btn-sm text-xs whitespace-nowrap"
                  >
                    Add video
                  </button>
                </div>

                {videos.length > 0 && (
                  <div className="grid gap-3 sm:grid-cols-2">
                    {videos.map((vid) => (
                      <div
                        key={vid.id}
                        className="overflow-hidden rounded-xl border border-[#E5E2F5] bg-[#F7F6FC]"
                      >
                        <video
                          src={vid.url}
                          controls
                          playsInline
                          preload="metadata"
                          className="aspect-video w-full bg-black object-contain"
                        />
                        <div className="flex items-center justify-between gap-2 px-3 py-1.5 text-xs tabular-nums">
                          <span className="truncate font-medium text-[#16132B]">
                            {vid.label || "Product video"}
                            {vid.sizeBytes ? ` · ${formatBytesLabel(vid.sizeBytes)}` : ""}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              setVideos((prev) => prev.filter((item) => item.id !== vid.id))
                            }
                            aria-label="Remove video"
                            className="shrink-0 text-[#524E6E] hover:text-[#B42318]"
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between gap-2 border-t border-[#F2EEFE] px-4 py-3.5 sm:px-6">
          <div>
            {initialProduct && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleDelete()}
                className="btn btn-ghost btn-sm text-[#B42318] border-[#F2C6C2] hover:bg-[#FEF3F2]"
              >
                Delete
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button type="button" onClick={onClose} className="btn btn-ghost btn-sm">
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy || uploadingMedia}
              className="btn btn-primary btn-sm"
            >
              {busy ? "Saving..." : initialProduct ? "Save product" : "Create product"}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}

// ───────────────────────────── QUOTE & AI PREVIEW MODAL ─────────────────────────────

function QuotePreviewModal({
  products,
  deliveryAreas,
  businessName,
  initialProduct,
  onClose,
}: {
  products: CatalogProduct[];
  deliveryAreas: DeliveryAreaItem[];
  businessName: string;
  initialProduct: CatalogProduct | null;
  onClose: () => void;
}) {
  const availableProducts = products.filter((p) => p.available);
  const firstProd = initialProduct || availableProducts[0] || products[0] || null;

  const [selectedProdId, setSelectedProdId] = useState(firstProd?.id || "");
  const [selectedVariantId, setSelectedVariantId] = useState(
    firstProd?.variants.find((v) => v.available)?.id || "",
  );
  const [qty, setQty] = useState(1);
  const [deliveryMethod, setDeliveryMethod] = useState<"delivery" | "pickup">("delivery");
  const [zoneId, setZoneId] = useState(deliveryAreas[0]?.id || "");
  const [customerName, setCustomerName] = useState("");
  const [copied, setCopied] = useState(false);

  const activeProduct = products.find((p) => p.id === selectedProdId) || null;
  const activeVariants = activeProduct?.variants.filter((v) => v.available) ?? [];
  const activeVariant = activeVariants.find((v) => v.id === selectedVariantId) || null;
  const activeZone = deliveryAreas.find((d) => d.id === zoneId) || null;

  const unitPrice = activeVariant ? activeVariant.price : (activeProduct?.price ?? 0);

  const quoteText = useMemo(() => {
    if (!activeProduct) return "Select a product to preview a quote.";
    return buildCatalogQuoteText({
      businessName,
      customerName,
      lines: [
        {
          name: activeProduct.name,
          ...(activeVariant ? { variantTitle: activeVariant.title } : {}),
          qty: Math.max(1, qty),
          unitPrice,
        },
      ],
      deliveryMethod,
      deliveryArea: activeZone,
      note: activeProduct.quoteNotes,
    });
  }, [
    activeProduct,
    activeVariant,
    qty,
    unitPrice,
    deliveryMethod,
    activeZone,
    businessName,
    customerName,
  ]);

  const handleCopy = () => {
    void navigator.clipboard.writeText(quoteText).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/45 sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Quote preview"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-t-2xl border border-[#E5E2F5] bg-white p-4 sm:p-6 shadow-2xl space-y-4 sm:rounded-2xl"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-base sm:text-lg font-bold text-[#16132B]">
              Quote &amp; AI price preview
            </h2>
            <p className="text-xs text-[#524E6E]">
              Test exact Naira quotes generated from your catalog and delivery fees.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close quote preview"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[#524E6E] hover:bg-[#F7F6FC]"
          >
            <X size={18} />
          </button>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <label className="mb-1 block text-xs font-semibold text-[#524E6E]">Product</label>
            <select
              value={selectedProdId}
              onChange={(e) => {
                const nextId = e.target.value;
                setSelectedProdId(nextId);
                const nextProd = products.find((p) => p.id === nextId);
                setSelectedVariantId(nextProd?.variants.find((v) => v.available)?.id || "");
              }}
              className="field text-sm"
            >
              {products.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({computePriceRange(p).display})
                </option>
              ))}
            </select>
          </div>

          {activeVariants.length > 0 && (
            <div className="sm:col-span-2">
              <label className="mb-1 block text-xs font-semibold text-[#524E6E]">Variant</label>
              <div className="relative">
                <select
                  value={selectedVariantId}
                  onChange={(e) => setSelectedVariantId(e.target.value)}
                  className="field text-sm"
                >
                  {activeVariants.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.title} — {naira(v.price)}
                      {typeof v.stockCount === "number" ? ` (${v.stockCount} left)` : ""}
                    </option>
                  ))}
                </select>
                <ChevronDown
                  size={14}
                  className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[#524E6E]"
                />
              </div>
            </div>
          )}

          <div>
            <label className="mb-1 block text-xs font-semibold text-[#524E6E]">Quantity</label>
            <input
              type="number"
              min={1}
              max={999}
              value={qty}
              onChange={(e) => setQty(Math.max(1, Number(e.target.value) || 1))}
              className="field text-sm tabular-nums"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-[#524E6E]">
              Customer name (optional)
            </label>
            <input
              value={customerName}
              onChange={(e) => setCustomerName(e.target.value)}
              placeholder="e.g. Tunde"
              className="field text-sm"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-[#524E6E]">Fulfillment</label>
            <select
              value={deliveryMethod}
              onChange={(e) => setDeliveryMethod(e.target.value as "delivery" | "pickup")}
              className="field text-sm"
            >
              <option value="delivery">Delivery to area</option>
              <option value="pickup">Store pickup (₦0)</option>
            </select>
          </div>

          {deliveryMethod === "delivery" && (
            <div>
              <label className="mb-1 block text-xs font-semibold text-[#524E6E]">
                Delivery area
              </label>
              <select
                value={zoneId}
                onChange={(e) => setZoneId(e.target.value)}
                className="field text-sm"
              >
                {deliveryAreas.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.zone} ({naira(d.fee)})
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>

        <div className="rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] p-3.5 text-xs sm:text-sm text-[#16132B] whitespace-pre-wrap leading-relaxed tabular-nums">
          {quoteText}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <Link to="/inbox" className="text-xs font-semibold text-[#6039F5] hover:underline">
            Open Inbox to send quotes →
          </Link>
          <button type="button" onClick={handleCopy} className="btn btn-primary btn-sm gap-1.5">
            {copied ? <Check size={14} /> : <Copy size={14} />}
            <span>{copied ? "Copied quote" : "Copy quote"}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
