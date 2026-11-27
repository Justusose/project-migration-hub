import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  buildStorefrontCanonicalUrl,
  formatNaira,
  isStoreSubdomainHost,
  type BusinessHourDay,
  type PublicStorefrontProduct,
  type PublicStorefrontVariant,
} from "./storefront-types";

export interface StorefrontCartLine {
  lineKey: string;
  productId: string;
  variantId?: string | undefined;
  variantTitle?: string | undefined;
  name: string;
  unitPrice: number;
  imageUrl?: string | undefined;
  maxStock?: number | null | undefined;
  quantity: number;
}

export function buildCartLineKey(productId: string, variantId?: string): string {
  return variantId ? `${productId}::${variantId}` : productId;
}

function readStoredCart(slug: string): Record<string, StorefrontCartLine> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(`oja_bag_v1_${slug.toLowerCase()}`);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    const out: Record<string, StorefrontCartLine> = {};
    for (const [k, val] of Object.entries(parsed as Record<string, unknown>)) {
      if (!val || typeof val !== "object") continue;
      const item = val as Partial<StorefrontCartLine>;
      if (
        typeof item.productId === "string" &&
        typeof item.name === "string" &&
        typeof item.unitPrice === "number" &&
        typeof item.quantity === "number" &&
        item.quantity > 0
      ) {
        out[k] = {
          lineKey: item.lineKey || k,
          productId: item.productId,
          ...(item.variantId ? { variantId: item.variantId } : {}),
          ...(item.variantTitle ? { variantTitle: item.variantTitle } : {}),
          name: item.name,
          unitPrice: Math.max(0, Math.round(item.unitPrice)),
          ...(item.imageUrl ? { imageUrl: item.imageUrl } : {}),
          ...(item.maxStock !== undefined ? { maxStock: item.maxStock } : {}),
          quantity: Math.min(99, Math.max(1, Math.round(item.quantity))),
        };
      }
    }
    return out;
  } catch {
    return {};
  }
}

function writeStoredCart(slug: string, cart: Record<string, StorefrontCartLine>): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(`oja_bag_v1_${slug.toLowerCase()}`, JSON.stringify(cart));
  } catch {
    // Ignore storage quota errors
  }
}

export function useStorefrontCart(slug: string) {
  const [cart, setCart] = useState<Record<string, StorefrontCartLine>>({});
  const cartRef = useRef<Record<string, StorefrontCartLine>>({});
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    const initial = readStoredCart(slug);
    cartRef.current = initial;
    setCart(initial);
    setHydrated(true);
  }, [slug]);

  useEffect(() => {
    cartRef.current = cart;
    if (!hydrated) return;
    writeStoredCart(slug, cart);
  }, [slug, cart, hydrated]);

  const addItem = useCallback(
    (
      product: PublicStorefrontProduct,
      options?: {
        variant?: PublicStorefrontVariant | null | undefined;
        quantity?: number | undefined;
      },
    ): { added: boolean; reason?: string } => {
      const variant = options?.variant ?? null;
      const addQty = Math.max(1, Math.round(options?.quantity ?? 1));
      const lineKey = buildCartLineKey(product.id, variant?.id);
      const unitPrice = variant ? variant.price : (product.minPrice ?? product.price);
      const imageUrl = variant?.imageUrl || product.photos?.[0]?.url || product.imageUrl;
      const maxStock = variant
        ? (variant.stockCount ?? null)
        : product.trackStock === false
          ? null
          : (product.stockCount ?? null);

      if (variant && !variant.available) {
        return { added: false, reason: "Selected option is currently unavailable." };
      }
      if (typeof maxStock === "number" && maxStock <= 0) {
        return { added: false, reason: "This item is currently out of stock." };
      }

      const currentSnapshot = cartRef.current;
      const existing = currentSnapshot[lineKey];
      const nextQty = (existing?.quantity ?? 0) + addQty;
      if (typeof maxStock === "number" && nextQty > maxStock) {
        return { added: false, reason: `Only ${maxStock} left in stock.` };
      }

      const nextCart: Record<string, StorefrontCartLine> = {
        ...currentSnapshot,
        [lineKey]: {
          lineKey,
          productId: product.id,
          ...(variant ? { variantId: variant.id, variantTitle: variant.title } : {}),
          name: product.name,
          unitPrice,
          ...(imageUrl ? { imageUrl } : {}),
          maxStock,
          quantity: Math.min(99, nextQty),
        },
      };
      cartRef.current = nextCart;
      setCart(nextCart);
      if (hydrated) {
        writeStoredCart(slug, nextCart);
      }

      return { added: true };
    },
    [hydrated, slug],
  );

  const updateQuantity = useCallback((lineKey: string, delta: number) => {
    setCart((prev) => {
      const existing = prev[lineKey];
      if (!existing) return prev;
      const nextQty = existing.quantity + delta;
      if (nextQty <= 0) {
        const copy = { ...prev };
        delete copy[lineKey];
        cartRef.current = copy;
        return copy;
      }
      if (typeof existing.maxStock === "number" && nextQty > existing.maxStock) {
        return prev;
      }
      const next = {
        ...prev,
        [lineKey]: { ...existing, quantity: Math.min(99, nextQty) },
      };
      cartRef.current = next;
      return next;
    });
  }, []);

  const removeLine = useCallback((lineKey: string) => {
    setCart((prev) => {
      const copy = { ...prev };
      delete copy[lineKey];
      cartRef.current = copy;
      return copy;
    });
  }, []);

  const clearCart = useCallback(() => {
    cartRef.current = {};
    setCart({});
  }, []);

  const items = useMemo(() => Object.values(cart), [cart]);
  const totalCount = useMemo(() => items.reduce((sum, item) => sum + item.quantity, 0), [items]);
  const subtotal = useMemo(
    () => items.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0),
    [items],
  );

  return {
    cart,
    items,
    totalCount,
    subtotal,
    addItem,
    updateQuantity,
    removeLine,
    clearCart,
  };
}

export function getStoreProductCover(product: PublicStorefrontProduct): string | undefined {
  return product.photos?.[0]?.url || product.imageUrl;
}

export function isProductOutOfStock(product: PublicStorefrontProduct): boolean {
  if (!product.visible) return true;
  if (product.variants && product.variants.length > 0) {
    const active = product.variants.filter((v) => v.available);
    if (active.length === 0) return true;
    const anyUnlimited = active.some((v) => v.stockCount === null || v.stockCount === undefined);
    if (anyUnlimited) return false;
    return active.every((v) => (v.stockCount ?? 0) <= 0);
  }
  if (product.trackStock === false) return false;
  if (typeof product.stockCount === "number") return product.stockCount <= 0;
  return false;
}

export function formatProductPriceDisplay(product: PublicStorefrontProduct): string {
  if (product.priceDisplay) return product.priceDisplay;
  if (
    typeof product.minPrice === "number" &&
    typeof product.maxPrice === "number" &&
    product.maxPrice > product.minPrice
  ) {
    return `${formatNaira(product.minPrice)} – ${formatNaira(product.maxPrice)}`;
  }
  return formatNaira(product.minPrice ?? product.price);
}

export function buildPublicStoreRouteUrl(params: {
  slug: string;
  subPath?: "/" | "/products" | `/products/${string}`;
  baseDomain?: string;
}): string {
  const path = params.subPath ?? "/";
  if (
    typeof window !== "undefined" &&
    isStoreSubdomainHost(params.slug, window.location.hostname)
  ) {
    return `${window.location.origin}${path === "/" ? "" : path}`;
  }
  return buildStorefrontCanonicalUrl(params.slug, path, params.baseDomain);
}

export function buildPreviewStorePath(
  slug: string,
  subPath: "/" | "/products" | `/products/${string}` = "/",
): string {
  const cleanSub = subPath === "/" ? "" : subPath;
  return `/shop/${encodeURIComponent(slug)}${cleanSub}`;
}

export function getTodayStoreStatus(hours?: BusinessHourDay[]): {
  label: string;
  isOpenNow: boolean;
} | null {
  if (!hours || hours.length === 0) return null;
  const dayNames: BusinessHourDay["day"][] = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const now = new Date();
  const todayName = dayNames[now.getDay()] ?? "Mon";
  const today = hours.find((h) => h.day === todayName);
  if (!today) return null;
  if (!today.open) {
    return { label: `Closed today (${today.day})`, isOpenNow: false };
  }
  const [fromH = 9, fromM = 0] = today.from.split(":").map((n) => Number.parseInt(n, 10));
  const [toH = 18, toM = 0] = today.to.split(":").map((n) => Number.parseInt(n, 10));
  const curMins = now.getHours() * 60 + now.getMinutes();
  const startMins = fromH * 60 + fromM;
  const endMins = toH * 60 + toM;
  const isOpenNow = curMins >= startMins && curMins <= endMins;
  return {
    label: isOpenNow
      ? `Open today · ${today.from}–${today.to}`
      : `Hours ${today.day}: ${today.from}–${today.to}`,
    isOpenNow,
  };
}
