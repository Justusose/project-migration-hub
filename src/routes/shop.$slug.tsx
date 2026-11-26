import { useEffect, useMemo, useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import {
  CheckCircle2,
  FileText,
  MessageCircle,
  Minus,
  PackageCheck,
  Plus,
  ReceiptText,
  Search,
  ShoppingBag,
  Trash2,
  X,
} from "lucide-react";
import { StorefrontSections } from "@/components/storefront-sections";
import {
  formatNaira,
  isSafeHttpOrLocalUrl,
  type PublicStorefrontPayload,
  type StorefrontProduct,
} from "@/lib/storefront-types";

export const Route = createFileRoute("/shop/$slug")({
  head: () => ({
    meta: [
      { title: "Shop on Oja" },
      { name: "description", content: "Browse products and place your order online." },
    ],
  }),
  component: PublicStorefrontPage,
});

interface CartLine {
  product: StorefrontProduct;
  quantity: number;
}

interface VerifiedReceipt {
  status: string;
  documentToken?: string;
  invoicePath?: string;
  receiptPath?: string;
  order?: {
    orderNumber: number;
    customerName: string;
    itemsSummary: string;
    total: number;
    reference?: string;
  };
  error?: string;
}

function ProductImage({ product }: { product: StorefrontProduct }) {
  const [failed, setFailed] = useState(false);
  const validUrl = !failed && product.imageUrl && isSafeHttpOrLocalUrl(product.imageUrl);

  return (
    <div className="aspect-[4/3] w-full overflow-hidden rounded-t-xl bg-[#F1F7F4]">
      {validUrl ? (
        <img
          src={product.imageUrl}
          alt={product.name}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
          className="h-full w-full object-cover object-center transition-transform duration-200 group-hover:scale-[1.02]"
        />
      ) : (
        <div className="flex h-full w-full flex-col items-center justify-center gap-2 bg-[#F1F7F4] p-4 text-center">
          <svg
            width="36"
            height="36"
            viewBox="0 0 36 36"
            aria-hidden="true"
            className="text-[#0B7A5A]/55"
          >
            <rect
              x="4"
              y="7"
              width="28"
              height="22"
              rx="4"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
            />
            <path
              d="M11 23l5-5 4 4 3-3 4 4"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          <span className="text-xs font-medium text-[#4B5B54]">
            {product.category || "In catalog"}
          </span>
        </div>
      )}
    </div>
  );
}

function PublicStorefrontPage() {
  const { slug } = Route.useParams();
  const [selectedCategory, setSelectedCategory] = useState<string>("All");
  const [searchQuery, setSearchQuery] = useState("");
  const [bagOpen, setBagOpen] = useState(false);
  const [cart, setCart] = useState<Record<string, CartLine>>({});

  // Checkout state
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
    documentToken?: string;
  } | null>(null);

  // Paystack callback verification state
  const [verifiedReceipt, setVerifiedReceipt] = useState<VerifiedReceipt | null>(null);

  const {
    data: store,
    isLoading,
    error,
  } = useQuery({
    queryKey: ["publicStorefront", slug],
    queryFn: async () => {
      const res = await fetch(`/api/storefront/${encodeURIComponent(slug)}`);
      const json = (await res.json()) as PublicStorefrontPayload & { error?: string };
      if (!res.ok) {
        throw new Error(json.error || "Shop not found");
      }
      return json as PublicStorefrontPayload;
    },
    retry: false,
  });

  useEffect(() => {
    if (store?.businessName) {
      document.title = `${store.businessName} · Oja Shop`;
    }
  }, [store?.businessName]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const ref = params.get("reference") || params.get("trxref");
    if (!ref) return;

    fetch(`/api/payments/verify?reference=${encodeURIComponent(ref)}`)
      .then((res) => res.json())
      .then((json: VerifiedReceipt) => {
        setVerifiedReceipt(json);
      })
      .catch(() => {
        setVerifiedReceipt({
          status: "error",
          error: "Could not verify Paystack transaction right now.",
        });
      });
  }, []);

  const categories = useMemo(() => {
    if (!store) return [];
    const set = new Set<string>();
    for (const p of store.products) {
      if (p.category?.trim()) set.add(p.category.trim());
    }
    return set.size > 0 ? ["All", ...Array.from(set)] : [];
  }, [store]);

  const filteredProducts = useMemo(() => {
    if (!store) return [];
    const q = searchQuery.trim().toLowerCase();
    return store.products.filter((p) => {
      if (selectedCategory !== "All" && (p.category || "").trim() !== selectedCategory) {
        return false;
      }
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        p.description.toLowerCase().includes(q) ||
        (p.category || "").toLowerCase().includes(q)
      );
    });
  }, [store, selectedCategory, searchQuery]);

  const cartItems = useMemo(() => Object.values(cart), [cart]);
  const bagCount = useMemo(
    () => cartItems.reduce((sum, item) => sum + item.quantity, 0),
    [cartItems],
  );
  const bagSubtotal = useMemo(
    () => cartItems.reduce((sum, item) => sum + item.product.price * item.quantity, 0),
    [cartItems],
  );

  function addToBag(product: StorefrontProduct) {
    setCart((prev) => {
      const existing = prev[product.id];
      const nextQty = (existing?.quantity ?? 0) + 1;
      if (typeof product.stockCount === "number" && nextQty > product.stockCount) {
        return prev;
      }
      return {
        ...prev,
        [product.id]: { product, quantity: nextQty },
      };
    });
  }

  function updateQuantity(productId: string, delta: number) {
    setCart((prev) => {
      const existing = prev[productId];
      if (!existing) return prev;
      const nextQty = existing.quantity + delta;
      if (nextQty <= 0) {
        const copy = { ...prev };
        delete copy[productId];
        return copy;
      }
      if (
        typeof existing.product.stockCount === "number" &&
        nextQty > existing.product.stockCount
      ) {
        return prev;
      }
      return {
        ...prev,
        [productId]: { ...existing, quantity: nextQty },
      };
    });
  }

  async function submitCheckout(paymentMethod: "paystack" | "whatsapp") {
    if (!store || cartItems.length === 0) return;
    setCheckoutErr("");

    if (!customerName.trim()) {
      setCheckoutErr("Enter your full name.");
      return;
    }
    if (!customerPhone.trim()) {
      setCheckoutErr("Enter your phone or WhatsApp number.");
      return;
    }
    if (!deliveryAddress.trim()) {
      setCheckoutErr("Enter your delivery address or pickup preference.");
      return;
    }

    setSubmittingMethod(paymentMethod);
    try {
      const res = await fetch(`/api/storefront/${encodeURIComponent(store.slug)}/order`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          customerName: customerName.trim(),
          customerPhone: customerPhone.trim(),
          customerEmail: customerEmail.trim(),
          deliveryAddress: deliveryAddress.trim(),
          note: note.trim(),
          paymentMethod,
          items: cartItems.map((c) => ({
            productId: c.product.id,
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
        window.location.href = json.paymentUrl;
        return;
      }

      setCart({});
      if (json.order) {
        setPlacedOrder({
          ...json.order,
          whatsappUrl: json.whatsappUrl ?? null,
          ...(json.documentToken ? { documentToken: json.documentToken } : {}),
        });
      }
    } catch {
      setCheckoutErr("Network error submitting your order. Please try again.");
    } finally {
      setSubmittingMethod(null);
    }
  }

  if (isLoading) {
    return (
      <div className="min-h-screen bg-[#F7FAF8] px-4 py-12 text-[#0E1B16]">
        <div className="mx-auto max-w-6xl space-y-6">
          <div className="h-14 animate-pulse rounded-xl bg-white border border-[#DCE6E0]" />
          <div className="h-56 animate-pulse rounded-2xl bg-white border border-[#DCE6E0]" />
          <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {[1, 2, 3].map((n) => (
              <div
                key={n}
                className="h-72 animate-pulse rounded-xl border border-[#DCE6E0] bg-white"
              />
            ))}
          </div>
        </div>
      </div>
    );
  }

  if (error || !store) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-[#F7FAF8] px-4 text-center text-[#0E1B16]">
        <div className="max-w-md rounded-2xl border border-[#DCE6E0] bg-white p-8">
          <h1 className="font-['Space_Grotesk',sans-serif] text-2xl font-bold">
            Shop not available
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-[#4B5B54]">
            {(error as Error)?.message ||
              "This storefront has not been published yet or the link has changed."}
          </p>
          <div className="mt-6">
            <Link
              to="/"
              className="inline-flex min-h-[44px] items-center justify-center rounded-[10px] bg-[#0B7A5A] px-5 text-sm font-semibold text-white hover:bg-[#08614A]"
            >
              Go to Oja home
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const whatsappDirectUrl = store.whatsappPhone
    ? `https://wa.me/${store.whatsappPhone}?text=${encodeURIComponent(
        `Hello ${store.businessName}, I am browsing your online shop.`,
      )}`
    : null;

  return (
    <div className="min-h-screen bg-[#F7FAF8] text-[#0E1B16]">
      {/* Sticky 3-zone header */}
      <header className="sticky top-0 z-30 border-b border-[#DCE6E0] bg-white/95 backdrop-blur">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-4 sm:px-6">
          <a
            href="#top"
            className="flex shrink-0 items-center gap-2.5 whitespace-nowrap font-['Space_Grotesk',sans-serif] text-lg font-bold tracking-tight text-[#0E1B16]"
          >
            <svg width="28" height="28" viewBox="0 0 34 34" aria-hidden="true">
              <rect width="34" height="34" rx="9" fill="#0B7A5A" />
              <circle cx="17" cy="17" r="7" fill="none" stroke="#fff" strokeWidth="3" />
              <circle cx="25" cy="9" r="3" fill="#F4B63F" />
            </svg>
            <span>{store.businessName}</span>
          </a>

          <nav aria-label="Storefront" className="hidden items-center gap-6 md:flex">
            <a
              href="#catalog"
              className="whitespace-nowrap text-sm font-medium text-[#33423B] hover:text-[#0B7A5A]"
            >
              Catalog
            </a>
            {store.sections.slice(0, 3).map((sec) => (
              <a
                key={sec.id}
                href={`#section-${sec.id}`}
                className="max-w-[140px] truncate whitespace-nowrap text-sm font-medium text-[#33423B] hover:text-[#0B7A5A]"
              >
                {sec.title}
              </a>
            ))}
            {whatsappDirectUrl && (
              <a
                href={whatsappDirectUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="whitespace-nowrap text-sm font-medium text-[#33423B] hover:text-[#0B7A5A]"
              >
                WhatsApp
              </a>
            )}
          </nav>

          <button
            type="button"
            onClick={() => setBagOpen(true)}
            className="inline-flex min-h-[42px] shrink-0 items-center gap-2 whitespace-nowrap rounded-[10px] bg-[#0B7A5A] px-4 text-sm font-semibold text-white transition-colors hover:bg-[#08614A]"
          >
            <ShoppingBag className="h-4 w-4" aria-hidden="true" />
            <span className="tabular-nums">Bag ({bagCount})</span>
          </button>
        </div>
      </header>

      <main id="top" className="mx-auto flex max-w-6xl flex-col gap-10 px-4 py-8 sm:px-6 sm:py-10">
        {/* Paystack Callback Verification Receipt */}
        {verifiedReceipt && (
          <section
            role="status"
            className={`rounded-2xl border p-6 ${
              verifiedReceipt.status === "paid"
                ? "border-[#9FD0BD] bg-[#F1F7F4]"
                : "border-[#F4B63F] bg-[#FFF8E8]"
            }`}
          >
            {verifiedReceipt.status === "paid" && verifiedReceipt.order ? (
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-start gap-3">
                  <CheckCircle2 className="mt-0.5 h-6 w-6 shrink-0 text-[#0B7A5A]" />
                  <div>
                    <h2 className="font-['Space_Grotesk',sans-serif] text-lg font-bold text-[#08392C]">
                      Payment confirmed · Order #{verifiedReceipt.order.orderNumber}
                    </h2>
                    <p className="mt-1 text-sm text-[#33423B]">
                      {verifiedReceipt.order.itemsSummary} ·{" "}
                      <span className="font-semibold tabular-nums">
                        {formatNaira(verifiedReceipt.order.total)}
                      </span>
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {verifiedReceipt.documentToken && (
                    <Link
                      to="/doc/$token"
                      params={{ token: verifiedReceipt.documentToken }}
                      search={{ type: "receipt" }}
                      className="inline-flex min-h-[40px] items-center gap-1.5 rounded-[10px] bg-[#0B7A5A] px-4 text-sm font-semibold text-white hover:bg-[#08614A]"
                    >
                      <ReceiptText className="h-4 w-4" aria-hidden="true" />
                      <span>View official receipt</span>
                    </Link>
                  )}
                  <button
                    type="button"
                    onClick={() => setVerifiedReceipt(null)}
                    className="inline-flex min-h-[40px] shrink-0 items-center rounded-[10px] border border-[#B7C6BE] bg-white px-4 text-sm font-semibold text-[#0E1B16]"
                  >
                    Dismiss
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex items-center justify-between gap-4">
                <p className="text-sm font-medium text-[#7A4A00]">
                  {verifiedReceipt.error ||
                    `Payment status: ${verifiedReceipt.status}. Please contact the store if debited.`}
                </p>
                <button
                  type="button"
                  onClick={() => setVerifiedReceipt(null)}
                  className="text-sm font-semibold text-[#0E1B16] underline"
                >
                  Close
                </button>
              </div>
            )}
          </section>
        )}

        {/* Storefront Hero */}
        <section className="rounded-2xl border border-[#DCE6E0] bg-white p-6 sm:p-10">
          <div className="flex flex-col gap-6 lg:flex-row lg:items-end lg:justify-between">
            <div className="max-w-2xl space-y-3">
              <p className="text-xs font-semibold uppercase tracking-[0.08em] text-[#0B7A5A]">
                {store.businessName}
              </p>
              <h1 className="font-['Space_Grotesk',sans-serif] text-3xl font-bold leading-tight tracking-tight text-[#0E1B16] sm:text-4xl">
                {store.headline}
              </h1>
              {store.about && (
                <p className="text-base leading-relaxed text-[#4B5B54]">{store.about}</p>
              )}
              {store.deliveryNote && (
                <p className="pt-1 text-sm font-medium text-[#08392C]">
                  Delivery note: {store.deliveryNote}
                </p>
              )}
            </div>

            <div className="flex flex-wrap gap-3">
              <a
                href="#catalog"
                className="inline-flex min-h-[46px] items-center justify-center rounded-[10px] bg-[#0B7A5A] px-5 text-sm font-semibold text-white transition-transform duration-150 hover:-translate-y-0.5 hover:bg-[#08614A]"
              >
                Browse catalog
              </a>
              {whatsappDirectUrl && (
                <a
                  href={whatsappDirectUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-h-[46px] items-center justify-center gap-2 rounded-[10px] border border-[#B7C6BE] bg-white px-5 text-sm font-semibold text-[#0E1B16] hover:bg-[#F1F7F4]"
                >
                  <MessageCircle className="h-4 w-4 text-[#0B7A5A]" aria-hidden="true" />
                  <span>Chat on WhatsApp</span>
                </a>
              )}
            </div>
          </div>
        </section>

        {/* Catalog Section */}
        <section id="catalog" className="space-y-6">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="font-['Space_Grotesk',sans-serif] text-2xl font-bold tracking-tight">
                Products
              </h2>
              <p className="text-sm text-[#4B5B54] tabular-nums">
                {filteredProducts.length}{" "}
                {filteredProducts.length === 1 ? "item available" : "items available"}
              </p>
            </div>

            <div className="relative w-full sm:w-72">
              <Search
                className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#4B5B54]"
                aria-hidden="true"
              />
              <input
                type="search"
                aria-label="Search products"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search products…"
                className="min-h-[44px] w-full rounded-[10px] border border-[#B7C6BE] bg-white pl-10 pr-3.5 text-sm text-[#0E1B16] focus:border-[#0B7A5A] focus:outline-none focus:ring-2 focus:ring-[#0B7A5A]/25"
              />
            </div>
          </div>

          {categories.length > 0 && (
            <div className="flex flex-wrap gap-2" role="tablist" aria-label="Product categories">
              {categories.map((cat) => {
                const active = selectedCategory === cat;
                return (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setSelectedCategory(cat)}
                    className={`min-h-[40px] rounded-[10px] border px-4 text-sm font-semibold transition-colors ${
                      active
                        ? "border-[#0B7A5A] bg-[#0B7A5A] text-white"
                        : "border-[#B7C6BE] bg-white text-[#0E1B16] hover:bg-[#F1F7F4]"
                    }`}
                  >
                    {cat}
                  </button>
                );
              })}
            </div>
          )}

          {filteredProducts.length === 0 ? (
            <div className="rounded-2xl border border-[#DCE6E0] bg-white p-10 text-center">
              <p className="text-base font-medium text-[#0E1B16]">No matching products found.</p>
              <p className="mt-1 text-sm text-[#4B5B54]">
                Try clearing your search filter or check back shortly.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3">
              {filteredProducts.map((product) => {
                const inBagQty = cart[product.id]?.quantity ?? 0;
                const outOfStock =
                  typeof product.stockCount === "number" && product.stockCount <= 0;
                const metaParts: string[] = [];
                if (product.category?.trim()) metaParts.push(product.category.trim());
                if (typeof product.stockCount === "number") {
                  metaParts.push(
                    product.stockCount > 0 ? `${product.stockCount} in stock` : "Out of stock",
                  );
                }

                return (
                  <article
                    key={product.id}
                    className="group flex flex-col justify-between overflow-hidden rounded-xl border border-[#DCE6E0] bg-white transition-transform duration-150 hover:-translate-y-0.5"
                  >
                    <div>
                      <ProductImage product={product} />
                      <div className="p-5">
                        {metaParts.length > 0 && (
                          <p className="mb-1.5 text-xs font-medium text-[#4B5B54] tabular-nums">
                            {metaParts.join(" · ")}
                          </p>
                        )}
                        <h3 className="font-['Space_Grotesk',sans-serif] text-lg font-bold text-[#0E1B16]">
                          {product.name}
                        </h3>
                        <p className="mt-1 text-base font-bold text-[#0B7A5A] tabular-nums">
                          {formatNaira(product.price)}
                        </p>
                        {product.description && (
                          <p className="mt-2 line-clamp-2 text-sm leading-relaxed text-[#4B5B54]">
                            {product.description}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="border-t border-[#EEF3F0] px-5 py-3.5">
                      {inBagQty > 0 ? (
                        <div className="flex items-center justify-between gap-2">
                          <div className="inline-flex items-center rounded-[10px] border border-[#B7C6BE] bg-white">
                            <button
                              type="button"
                              aria-label={`Decrease ${product.name} quantity`}
                              onClick={() => updateQuantity(product.id, -1)}
                              className="flex h-10 w-10 items-center justify-center text-[#0E1B16] hover:bg-[#F1F7F4]"
                            >
                              <Minus className="h-4 w-4" />
                            </button>
                            <span className="min-w-[2.2rem] text-center text-sm font-semibold tabular-nums">
                              {inBagQty}
                            </span>
                            <button
                              type="button"
                              aria-label={`Increase ${product.name} quantity`}
                              onClick={() => updateQuantity(product.id, 1)}
                              className="flex h-10 w-10 items-center justify-center text-[#0E1B16] hover:bg-[#F1F7F4]"
                            >
                              <Plus className="h-4 w-4" />
                            </button>
                          </div>
                          <button
                            type="button"
                            onClick={() => setBagOpen(true)}
                            className="min-h-[40px] rounded-[10px] bg-[#F1F7F4] px-3.5 text-sm font-semibold text-[#08392C] hover:bg-[#E1EFE8]"
                          >
                            View bag
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          disabled={outOfStock}
                          onClick={() => addToBag(product)}
                          className="min-h-[44px] w-full rounded-[10px] bg-[#0B7A5A] px-4 text-sm font-semibold text-white transition-colors hover:bg-[#08614A] disabled:cursor-not-allowed disabled:bg-[#DCE6E0] disabled:text-[#4B5B54]"
                        >
                          {outOfStock ? "Out of stock" : "Add to bag"}
                        </button>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>

        {/* Published Custom AI Sections */}
        {store.sections.length > 0 && (
          <StorefrontSections
            sections={store.sections}
            slug={store.slug}
            businessName={store.businessName}
          />
        )}
      </main>

      <footer className="mt-16 border-t border-[#DCE6E0] bg-white">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-4 py-6 text-sm text-[#4B5B54] sm:px-6">
          <p className="font-medium text-[#0E1B16]">{store.businessName}</p>
          <p>
            Powered by{" "}
            <Link to="/" className="font-semibold text-[#0B7A5A] hover:underline">
              Oja
            </Link>
          </p>
        </div>
      </footer>

      {/* Bag & Checkout Drawer */}
      {bagOpen && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-[#0E1B16]/50"
          onClick={() => setBagOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Shopping bag and checkout"
            onClick={(e) => e.stopPropagation()}
            className="flex h-full w-full max-w-md flex-col bg-white"
          >
            <div className="flex items-center justify-between border-b border-[#E5ECE8] px-6 py-4">
              <h2 className="font-['Space_Grotesk',sans-serif] text-xl font-bold">
                Your bag ({bagCount})
              </h2>
              <button
                type="button"
                aria-label="Close bag"
                onClick={() => setBagOpen(false)}
                className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-[#DCE6E0] text-[#0E1B16] hover:bg-[#F1F7F4]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 space-y-6 overflow-y-auto px-6 py-5">
              {placedOrder ? (
                <div className="space-y-4 rounded-xl border border-[#9FD0BD] bg-[#F1F7F4] p-5">
                  <div className="flex items-start gap-3">
                    <PackageCheck className="mt-0.5 h-6 w-6 shrink-0 text-[#0B7A5A]" />
                    <div>
                      <h3 className="font-['Space_Grotesk',sans-serif] text-lg font-bold text-[#08392C]">
                        Order #{placedOrder.orderNumber} placed
                      </h3>
                      <p className="mt-1 text-sm text-[#33423B]">{placedOrder.itemsSummary}</p>
                      <p className="mt-1 text-base font-bold text-[#0E1B16] tabular-nums">
                        Total: {formatNaira(placedOrder.total)}
                      </p>
                    </div>
                  </div>
                  {placedOrder.documentToken && (
                    <Link
                      to="/doc/$token"
                      params={{ token: placedOrder.documentToken }}
                      search={{ type: "invoice" }}
                      className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-[10px] border border-[#0B7A5A] bg-white px-4 text-sm font-semibold text-[#0B7A5A] hover:bg-[#EEF5F1]"
                    >
                      <FileText className="h-4 w-4" aria-hidden="true" />
                      <span>View invoice</span>
                    </Link>
                  )}
                  {placedOrder.whatsappUrl && (
                    <a
                      href={placedOrder.whatsappUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex min-h-[46px] w-full items-center justify-center gap-2 rounded-[10px] bg-[#0B7A5A] px-4 text-sm font-semibold text-white hover:bg-[#08614A]"
                    >
                      <MessageCircle className="h-4 w-4" />
                      <span>Send order summary on WhatsApp</span>
                    </a>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setPlacedOrder(null);
                      setBagOpen(false);
                    }}
                    className="inline-flex min-h-[42px] w-full items-center justify-center rounded-[10px] border border-[#B7C6BE] bg-white px-4 text-sm font-semibold text-[#0E1B16]"
                  >
                    Continue shopping
                  </button>
                </div>
              ) : cartItems.length === 0 ? (
                <div className="py-12 text-center">
                  <p className="text-base font-medium text-[#0E1B16]">Your bag is empty</p>
                  <p className="mt-1 text-sm text-[#4B5B54]">
                    Add products from the catalog to check out with Paystack or WhatsApp.
                  </p>
                </div>
              ) : (
                <>
                  <ul className="divide-y divide-[#EEF3F0]">
                    {cartItems.map(({ product, quantity }) => (
                      <li
                        key={product.id}
                        className="flex items-center justify-between gap-3 py-3.5"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-semibold text-[#0E1B16]">
                            {product.name}
                          </p>
                          <p className="text-xs text-[#4B5B54] tabular-nums">
                            {formatNaira(product.price)} each
                          </p>
                        </div>
                        <div className="flex items-center gap-2">
                          <div className="inline-flex items-center rounded-lg border border-[#B7C6BE]">
                            <button
                              type="button"
                              aria-label={`Decrease ${product.name}`}
                              onClick={() => updateQuantity(product.id, -1)}
                              className="flex h-8 w-8 items-center justify-center hover:bg-[#F1F7F4]"
                            >
                              <Minus className="h-3.5 w-3.5" />
                            </button>
                            <span className="min-w-[1.6rem] text-center text-xs font-semibold tabular-nums">
                              {quantity}
                            </span>
                            <button
                              type="button"
                              aria-label={`Increase ${product.name}`}
                              onClick={() => updateQuantity(product.id, 1)}
                              className="flex h-8 w-8 items-center justify-center hover:bg-[#F1F7F4]"
                            >
                              <Plus className="h-3.5 w-3.5" />
                            </button>
                          </div>
                          <button
                            type="button"
                            aria-label={`Remove ${product.name}`}
                            onClick={() => updateQuantity(product.id, -quantity)}
                            className="flex h-8 w-8 items-center justify-center rounded-lg text-[#4B5B54] hover:bg-[#FEECEC] hover:text-[#B42318]"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>

                  <div className="rounded-xl border border-[#DCE6E0] bg-[#F8FBF9] p-4">
                    <div className="flex items-center justify-between text-sm">
                      <span className="text-[#4B5B54]">Subtotal</span>
                      <span className="text-lg font-bold text-[#0E1B16] tabular-nums">
                        {formatNaira(bagSubtotal)}
                      </span>
                    </div>
                  </div>

                  <div className="space-y-3">
                    <h3 className="font-['Space_Grotesk',sans-serif] text-base font-bold">
                      Delivery & contact details
                    </h3>
                    <label className="block text-sm font-medium">
                      <span className="mb-1 block">Full name *</span>
                      <input
                        type="text"
                        value={customerName}
                        onChange={(e) => setCustomerName(e.target.value)}
                        placeholder="e.g. Amaka Obi"
                        className="min-h-[44px] w-full rounded-[10px] border border-[#7C8F86] px-3.5 text-sm"
                      />
                    </label>
                    <label className="block text-sm font-medium">
                      <span className="mb-1 block">WhatsApp / Phone number *</span>
                      <input
                        type="tel"
                        value={customerPhone}
                        onChange={(e) => setCustomerPhone(e.target.value)}
                        placeholder="e.g. 0803 000 0000"
                        className="min-h-[44px] w-full rounded-[10px] border border-[#7C8F86] px-3.5 text-sm"
                      />
                    </label>
                    <label className="block text-sm font-medium">
                      <span className="mb-1 block">Email (optional, for Paystack receipt)</span>
                      <input
                        type="email"
                        value={customerEmail}
                        onChange={(e) => setCustomerEmail(e.target.value)}
                        placeholder="you@example.com"
                        className="min-h-[44px] w-full rounded-[10px] border border-[#7C8F86] px-3.5 text-sm"
                      />
                    </label>
                    <label className="block text-sm font-medium">
                      <span className="mb-1 block">Delivery address or pickup note *</span>
                      <textarea
                        rows={2}
                        value={deliveryAddress}
                        onChange={(e) => setDeliveryAddress(e.target.value)}
                        placeholder="Street address, area, and city"
                        className="w-full rounded-[10px] border border-[#7C8F86] p-3 text-sm"
                      />
                    </label>
                    <label className="block text-sm font-medium">
                      <span className="mb-1 block">Order note (optional)</span>
                      <input
                        type="text"
                        value={note}
                        onChange={(e) => setNote(e.target.value)}
                        placeholder="Color, size, or delivery instructions"
                        className="min-h-[44px] w-full rounded-[10px] border border-[#7C8F86] px-3.5 text-sm"
                      />
                    </label>
                    {checkoutErr && (
                      <p role="alert" className="text-sm font-medium text-[#B42318]">
                        {checkoutErr}
                      </p>
                    )}
                  </div>
                </>
              )}
            </div>

            {cartItems.length > 0 && !placedOrder && (
              <div className="space-y-2.5 border-t border-[#E5ECE8] bg-[#FAFCFB] px-6 py-4">
                <button
                  type="button"
                  disabled={submittingMethod !== null}
                  onClick={() => submitCheckout("paystack")}
                  className="inline-flex min-h-[46px] w-full items-center justify-center rounded-[10px] bg-[#0B7A5A] px-4 text-sm font-semibold text-white hover:bg-[#08614A] disabled:opacity-60"
                >
                  {submittingMethod === "paystack"
                    ? "Starting Paystack…"
                    : `Pay ${formatNaira(bagSubtotal)} with Paystack`}
                </button>
                <button
                  type="button"
                  disabled={submittingMethod !== null}
                  onClick={() => submitCheckout("whatsapp")}
                  className="inline-flex min-h-[46px] w-full items-center justify-center gap-2 rounded-[10px] border border-[#B7C6BE] bg-white px-4 text-sm font-semibold text-[#0E1B16] hover:bg-[#F1F7F4] disabled:opacity-60"
                >
                  <MessageCircle className="h-4 w-4 text-[#0B7A5A]" />
                  <span>
                    {submittingMethod === "whatsapp" ? "Placing order…" : "Order via WhatsApp"}
                  </span>
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
