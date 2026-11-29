import {
  buildStorefrontCanonicalUrl,
  isSafeHttpOrLocalUrl,
  type PublicStorefrontPayload,
  type PublicStorefrontProduct,
  type PublicStorefrontReview,
} from "./storefront-types";
import { getStoreProductCover } from "./storefront-cart";

export function serializeJsonLd(data: unknown): string {
  return JSON.stringify(data)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function resolveAbsoluteMediaUrl(
  url: string | undefined,
  canonicalOrigin: string,
): string | undefined {
  if (!url || !isSafeHttpOrLocalUrl(url)) return undefined;
  const trimmed = url.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (trimmed.startsWith("/")) return `${canonicalOrigin}${trimmed}`;
  return undefined;
}

export function getStoreReviewSummary(
  reviews: PublicStorefrontReview[] | undefined,
  productId?: string,
): { count: number; avg: number | null; scoped: PublicStorefrontReview[] } {
  const all = reviews ?? [];
  const scoped = productId ? all.filter((r) => r.productId === productId) : all;
  if (scoped.length === 0) return { count: 0, avg: null, scoped: [] };
  const total = scoped.reduce((sum, r) => sum + Math.max(1, Math.min(5, r.rating)), 0);
  return {
    count: scoped.length,
    avg: Number((total / scoped.length).toFixed(1)),
    scoped,
  };
}

export function buildStoreJsonLd(store: PublicStorefrontPayload): Record<string, unknown> {
  const canonicalUrl = buildStorefrontCanonicalUrl(store.slug, "/", store.baseDomain);
  const origin = `https://${store.officialDomain}`;
  const logo = resolveAbsoluteMediaUrl(store.logoUrl, origin);
  const hero = resolveAbsoluteMediaUrl(store.theme?.heroImageUrl, origin);
  const { count, avg } = getStoreReviewSummary(store.reviews);

  const schema: Record<string, unknown> = {
    "@context": "https://schema.org",
    "@type": "Store",
    name: store.businessName,
    url: canonicalUrl,
    description: store.about || store.tagline || store.headline || store.businessName,
    ...(logo ? { logo, image: hero || logo } : hero ? { image: hero } : {}),
    ...(store.whatsappPhone ? { telephone: `+${store.whatsappPhone.replace(/^\+/, "")}` } : {}),
    ...(store.trust?.identity?.physicalAddress || store.city
      ? {
          address: {
            "@type": "PostalAddress",
            ...(store.trust?.identity?.physicalAddress
              ? { streetAddress: store.trust.identity.physicalAddress }
              : {}),
            ...(store.city ? { addressLocality: store.city } : {}),
            addressCountry: "NG",
          },
        }
      : {}),
    ...(count > 0 && avg !== null
      ? {
          aggregateRating: {
            "@type": "AggregateRating",
            ratingValue: avg,
            reviewCount: count,
            bestRating: 5,
            worstRating: 1,
          },
        }
      : {}),
  };

  return schema;
}

export function buildProductJsonLd(
  store: PublicStorefrontPayload,
  product: PublicStorefrontProduct,
): Record<string, unknown> {
  const canonicalUrl = buildStorefrontCanonicalUrl(
    store.slug,
    `/products/${product.id}`,
    store.baseDomain,
  );
  const origin = `https://${store.officialDomain}`;
  const cover = resolveAbsoluteMediaUrl(getStoreProductCover(product), origin);
  const minPrice = product.minPrice ?? product.price;
  const maxPrice = product.maxPrice ?? product.price;

  const isOut =
    product.trackStock !== false &&
    typeof product.stockCount === "number" &&
    product.stockCount <= 0 &&
    (!product.variants ||
      product.variants.length === 0 ||
      product.variants.every(
        (v) => !v.available || (typeof v.stockCount === "number" && v.stockCount <= 0),
      ));

  const offers =
    maxPrice > minPrice
      ? {
          "@type": "AggregateOffer",
          priceCurrency: "NGN",
          lowPrice: minPrice,
          highPrice: maxPrice,
          offerCount: Math.max(1, product.variants?.length ?? 1),
          availability: isOut ? "https://schema.org/OutOfStock" : "https://schema.org/InStock",
          url: canonicalUrl,
        }
      : {
          "@type": "Offer",
          priceCurrency: "NGN",
          price: minPrice,
          availability: isOut ? "https://schema.org/OutOfStock" : "https://schema.org/InStock",
          url: canonicalUrl,
        };

  const { count, avg, scoped } = getStoreReviewSummary(store.reviews, product.id);

  const schema: Record<string, unknown> = {
    "@context": "https://schema.org",
    "@type": "Product",
    name: product.name,
    description:
      product.description || `${product.name} available from ${store.businessName} on selliboo.`,
    url: canonicalUrl,
    ...(cover ? { image: [cover] } : {}),
    ...(product.sku ? { sku: product.sku } : {}),
    ...(product.category ? { category: product.category } : {}),
    brand: {
      "@type": "Brand",
      name: store.businessName,
    },
    offers,
    ...(count > 0 && avg !== null
      ? {
          aggregateRating: {
            "@type": "AggregateRating",
            ratingValue: avg,
            reviewCount: count,
            bestRating: 5,
            worstRating: 1,
          },
          review: scoped.slice(0, 5).map((r) => ({
            "@type": "Review",
            reviewRating: {
              "@type": "Rating",
              ratingValue: r.rating,
              bestRating: 5,
              worstRating: 1,
            },
            author: {
              "@type": "Person",
              name: r.authorName,
            },
            reviewBody: r.comment,
            datePublished: r.createdAt.slice(0, 10),
          })),
        }
      : {}),
  };

  return schema;
}

export function buildStorefrontRouteHead(params: {
  store: PublicStorefrontPayload | null | undefined;
  slug: string;
  page: "home" | "products" | "detail" | "track";
  productId?: string | undefined;
}) {
  const { store, slug, page, productId } = params;
  const cleanSlug = slug.toLowerCase().trim();
  const baseDomain = store?.baseDomain || "selliboo.com.ng";

  if (!store) {
    const fallbackTitle =
      page === "products"
        ? "Products · selliboo Shop"
        : page === "detail"
          ? "Product details · selliboo Shop"
          : page === "track"
            ? "Track order · selliboo Shop"
            : "Shop on selliboo";
    return {
      meta: [
        { title: fallbackTitle },
        {
          name: "description",
          content: "Browse products and place your order online on selliboo.",
        },
      ],
    };
  }

  const origin = `https://${store.officialDomain}`;
  const product =
    page === "detail" && productId
      ? (store.products.find((p) => p.id === productId) ?? null)
      : null;

  let subPath = "/";
  let title = `${store.businessName} · ${store.officialDomain}`;
  let description =
    store.about ||
    store.tagline ||
    store.headline ||
    `Shop verified products from ${store.businessName}.`;
  let ogType = "website";
  let imageUrl = resolveAbsoluteMediaUrl(
    store.theme?.heroImageUrl ||
      getStoreProductCover(
        store.products[0] ?? {
          id: "",
          name: "",
          price: 0,
          description: "",
          visible: true,
        },
      ) ||
      store.logoUrl,
    origin,
  );
  let jsonLdData: Record<string, unknown> = buildStoreJsonLd(store);

  if (page === "products") {
    subPath = "/products";
    title = `Products · ${store.businessName}`;
    description = `Browse ${store.products.length} item${store.products.length === 1 ? "" : "s"} from ${store.businessName}. Fast dispatch and Paystack or WhatsApp checkout.`;
  } else if (page === "track") {
    subPath = "/track";
    title = `Track Order · ${store.businessName}`;
    description = `Check live order status, delivery updates, and official invoice or receipt from ${store.businessName}.`;
  } else if (page === "detail" && product) {
    subPath = `/products/${product.id}`;
    title = `${product.name} · ${store.businessName}`;
    description =
      product.description ||
      `${product.name} from ${store.businessName}. Inspect photos, variants, delivery rates, and verified buyer reviews.`;
    ogType = "product";
    imageUrl = resolveAbsoluteMediaUrl(getStoreProductCover(product), origin) || imageUrl;
    jsonLdData = buildProductJsonLd(store, product);
  }

  const canonicalUrl = buildStorefrontCanonicalUrl(cleanSlug, subPath, baseDomain);

  const meta: Array<Record<string, string>> = [
    { title },
    { name: "description", content: description.slice(0, 200) },
    { property: "og:title", content: title },
    { property: "og:description", content: description.slice(0, 200) },
    { property: "og:type", content: ogType },
    { property: "og:url", content: canonicalUrl },
    { property: "og:site_name", content: store.businessName },
    { name: "twitter:card", content: imageUrl ? "summary_large_image" : "summary" },
    { name: "twitter:title", content: title },
    { name: "twitter:description", content: description.slice(0, 200) },
  ];

  if (imageUrl) {
    meta.push({ property: "og:image", content: imageUrl });
    meta.push({ name: "twitter:image", content: imageUrl });
  }

  return {
    meta,
    links: [{ rel: "canonical", href: canonicalUrl }],
    scripts: [
      {
        type: "application/ld+json",
        children: serializeJsonLd(jsonLdData),
      },
    ],
  };
}
