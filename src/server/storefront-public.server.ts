import { createClient } from "@supabase/supabase-js";
import type { Database } from "../integrations/supabase/types";
import { computeEffectiveStock, computePriceRange } from "../lib/catalog";
import {
  buildStorefrontHostname,
  extractSubdomainSlugFromSavedDomain,
  formatNaira,
  getStorefrontBaseDomain,
  isSafeHttpOrLocalUrl,
  normalizeNigerianWhatsApp,
  normalizeStorefrontThemeConfig,
  sanitizeApprovedStorefrontTrust,
  sanitizePublicPixels,
  SLUG_REGEX,
  slugifyShopName,
  type PublicStorefrontPayload,
  type PublicStorefrontProduct,
  type PublicStorefrontReview,
  type StorefrontSnapshot,
} from "../lib/storefront-types";
import {
  getStorefrontBySlug,
  getSupabaseAdminConfig,
  getTenantCatalogWorkspace,
  getTenantChannels,
  getTenantCustomersWorkspace,
  getTenantSettingsWorkspace,
  isWorkspaceSuspended,
} from "./storefront-store.server";
import { getStorefrontGovernanceBySlug } from "./enterprise-store.server";
import { getVerifiedMerchantPayoutAccount } from "./payout-accounts.server";

export async function lookupStorefrontFromSupabasePostgres(
  cleanSlug: string,
  viewerUserId?: string,
): Promise<StorefrontSnapshot | null> {
  const cfg = getSupabaseAdminConfig();
  if (!cfg) return null;

  try {
    const admin = createClient<Database>(cfg.url, cfg.serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: publishedProfiles } = await admin
      .from("profiles")
      .select(
        "id,business_name,business_type,phone,site_headline,site_about,site_domain,site_published",
      )
      .eq("site_published", true);

    const candidates = [...(publishedProfiles ?? [])];
    if (viewerUserId && !candidates.some((p) => p.id === viewerUserId)) {
      const { data: ownerProfile } = await admin
        .from("profiles")
        .select(
          "id,business_name,business_type,phone,site_headline,site_about,site_domain,site_published",
        )
        .eq("id", viewerUserId)
        .maybeSingle();
      if (ownerProfile) candidates.push(ownerProfile);
    }

    const matched =
      candidates.find((p) => {
        const rawDom = extractSubdomainSlugFromSavedDomain(p.site_domain);
        if (!rawDom) return false;
        return rawDom === cleanSlug || slugifyShopName(rawDom) === cleanSlug;
      }) ??
      candidates.find((p) => {
        if ((p.site_domain || "").trim()) return false;
        return slugifyShopName(p.business_name || "") === cleanSlug;
      });

    if (!matched) return null;

    const { data: products } = await admin
      .from("products")
      .select("id,name,price,description,visible")
      .eq("user_id", matched.id)
      .eq("visible", true)
      .order("created_at");

    return {
      slug: cleanSlug,
      userId: matched.id,
      businessName: matched.business_name || "selliboo Shop",
      businessType: matched.business_type || "General retail",
      headline: matched.site_headline || matched.business_name || "selliboo Shop",
      about: matched.site_about || "",
      whatsappPhone: matched.phone || "",
      deliveryNote: "",
      published: Boolean(matched.site_published),
      products: (products ?? []).map((p) => ({
        id: p.id,
        name: p.name,
        price: p.price,
        description: p.description || "",
        visible: p.visible,
      })),
      sections: [],
    };
  } catch {
    return null;
  }
}

export async function isStorefrontSlugSuspended(cleanSlug: string): Promise<boolean> {
  const snapshot =
    (await getStorefrontBySlug(cleanSlug)) ??
    (await lookupStorefrontFromSupabasePostgres(cleanSlug));
  if (!snapshot) return false;
  return isWorkspaceSuspended(snapshot.userId);
}

export async function isStorefrontBlocked(
  cleanSlug: string,
): Promise<"suspended" | "frozen" | null> {
  const clean = cleanSlug.toLowerCase().trim();
  const gov = await getStorefrontGovernanceBySlug(clean);
  if (gov?.frozen) return "frozen";
  if (await isStorefrontSlugSuspended(clean)) return "suspended";
  return null;
}

export async function resolvePublishedStorefront(
  cleanSlug: string,
  viewerUserId?: string,
): Promise<StorefrontSnapshot | null> {
  let snapshot = await getStorefrontBySlug(cleanSlug);
  if (!snapshot) {
    snapshot = await lookupStorefrontFromSupabasePostgres(cleanSlug, viewerUserId);
  }
  if (!snapshot) return null;
  if (await isWorkspaceSuspended(snapshot.userId)) {
    return null;
  }
  const gov = await getStorefrontGovernanceBySlug(cleanSlug);
  if (gov?.frozen) {
    return null;
  }
  if (!snapshot.published && (!viewerUserId || snapshot.userId !== viewerUserId)) {
    return null;
  }
  return snapshot;
}

export async function loadPublicStorefrontPayload(
  rawSlug: string,
  viewerUserId?: string,
): Promise<PublicStorefrontPayload | null> {
  const cleanSlug = rawSlug.toLowerCase().trim();
  if (!SLUG_REGEX.test(cleanSlug)) return null;

  const snapshot = await resolvePublishedStorefront(cleanSlug, viewerUserId);
  if (!snapshot) return null;

  const [tenantCh, catalogWs, settingsWs, customersWs, payoutAccount] = await Promise.all([
    getTenantChannels(snapshot.userId),
    getTenantCatalogWorkspace(snapshot.userId),
    getTenantSettingsWorkspace(snapshot.userId),
    getTenantCustomersWorkspace(snapshot.userId),
    getVerifiedMerchantPayoutAccount(snapshot.userId).catch(() => null),
  ]);

  const activeWaPhone =
    (tenantCh?.whatsapp?.connected ? tenantCh.whatsapp.displayPhone : "") || snapshot.whatsappPhone;

  const catalogList = Object.values(catalogWs.products)
    .filter((p) => p.available)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

  const catalogIds = new Set(catalogList.map((p) => p.id));

  const publicProducts: PublicStorefrontProduct[] = catalogList.map((p) => {
    const range = computePriceRange(p);
    const stock = computeEffectiveStock(p);
    const photos = p.photos
      .filter((m) => isSafeHttpOrLocalUrl(m.url))
      .map((m) => ({
        id: m.id,
        url: m.url,
        ...(m.mimeType ? { mimeType: m.mimeType } : {}),
        ...(m.label ? { label: m.label } : {}),
      }));
    const videos = p.videos
      .filter((m) => isSafeHttpOrLocalUrl(m.url))
      .map((m) => ({
        id: m.id,
        url: m.url,
        ...(m.mimeType ? { mimeType: m.mimeType } : {}),
        ...(m.label ? { label: m.label } : {}),
      }));
    const activeVariants = p.variants
      .filter((v) => v.available)
      .map((v) => ({
        id: v.id,
        title: v.title,
        ...(v.sku ? { sku: v.sku } : {}),
        options: v.options,
        price: v.price,
        ...(v.compareAtPrice !== undefined ? { compareAtPrice: v.compareAtPrice } : {}),
        stockCount: v.stockCount,
        available: v.available,
        ...(v.imageUrl && isSafeHttpOrLocalUrl(v.imageUrl) ? { imageUrl: v.imageUrl } : {}),
      }));

    return {
      id: p.id,
      name: p.name,
      price: range.minPrice,
      minPrice: range.minPrice,
      maxPrice: range.maxPrice,
      priceDisplay: range.display,
      description: p.description,
      visible: p.available,
      trackStock: p.trackStock,
      ...(p.sku ? { sku: p.sku } : {}),
      ...(p.compareAtPrice !== undefined ? { compareAtPrice: p.compareAtPrice } : {}),
      ...(p.category ? { category: p.category } : {}),
      ...(typeof stock.totalStock === "number" ? { stockCount: stock.totalStock } : {}),
      ...(photos[0]?.url ? { imageUrl: photos[0].url } : {}),
      ...(p.quoteNotes ? { quoteNotes: p.quoteNotes } : {}),
      photos,
      videos,
      variantOptions: p.variantOptions,
      variants: activeVariants,
    };
  });

  for (const leg of snapshot.products) {
    if (!leg.visible || catalogIds.has(leg.id)) continue;
    const safeImg = leg.imageUrl && isSafeHttpOrLocalUrl(leg.imageUrl) ? leg.imageUrl : undefined;
    publicProducts.push({
      ...leg,
      minPrice: leg.price,
      maxPrice: leg.price,
      priceDisplay: formatNaira(leg.price),
      trackStock: typeof leg.stockCount === "number",
      photos: safeImg ? [{ id: `leg_${leg.id}`, url: safeImg, label: leg.name }] : [],
      videos: [],
      variantOptions: [],
      variants: [],
    });
  }

  // Pull up to 24 verified positive customer reviews (non-opted-out customers)
  const customerNameById = new Map<string, string>();
  const cfg = getSupabaseAdminConfig();
  if (cfg) {
    try {
      const admin = createClient<Database>(cfg.url, cfg.serviceKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const { data: custRows } = await admin
        .from("customers")
        .select("id,name")
        .eq("user_id", snapshot.userId);
      for (const r of custRows ?? []) {
        const parts = (r.name || "").trim().split(/\s+/).filter(Boolean);
        if (parts.length === 1 && parts[0]) {
          customerNameById.set(r.id, parts[0]);
        } else if (parts.length > 1 && parts[0] && parts[1]) {
          customerNameById.set(r.id, `${parts[0]} ${parts[1].charAt(0).toUpperCase()}.`);
        }
      }
    } catch {
      // Non-fatal fallback to anonymized verified label
    }
  }

  const verifiedReviews: PublicStorefrontReview[] = [];
  for (const prof of Object.values(customersWs.profiles)) {
    if (prof.optedOut) continue;
    for (const fb of prof.feedbacks ?? []) {
      if (fb.rating >= 4 && fb.comment.trim()) {
        verifiedReviews.push({
          id: fb.id,
          rating: fb.rating,
          comment: fb.comment.trim(),
          authorName: fb.authorName || customerNameById.get(prof.customerId) || "Verified Buyer",
          createdAt: fb.createdAt,
          ...(fb.productId ? { productId: fb.productId } : {}),
          ...(fb.verifiedPurchase !== undefined ? { verifiedPurchase: fb.verifiedPurchase } : {}),
          ...(fb.orderNumber !== undefined ? { orderNumber: fb.orderNumber } : {}),
        });
      }
    }
  }
  verifiedReviews.sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  const gov = await getStorefrontGovernanceBySlug(cleanSlug);
  const effectiveTrust =
    gov?.trustApproved === false
      ? undefined
      : gov?.trustApproved === true && snapshot.trust
        ? {
            ...snapshot.trust,
            identity: { ...snapshot.trust.identity, approved: true },
          }
        : snapshot.trust;
  const approvedTrust = sanitizeApprovedStorefrontTrust(effectiveTrust);
  const safePixels = sanitizePublicPixels(snapshot.pixels);
  const normalizedTheme = normalizeStorefrontThemeConfig(snapshot.theme);
  const nowMs = Date.now();
  const hasActiveCoupons = (snapshot.coupons ?? []).some((c) => {
    if (!c.active) return false;
    if (c.expiresAt) {
      const exp = new Date(c.expiresAt).getTime();
      if (Number.isFinite(exp) && nowMs > exp) return false;
    }
    if (typeof c.maxUses === "number" && c.usedCount >= c.maxUses) return false;
    return true;
  });

  const baseDomain = getStorefrontBaseDomain();
  const rawLogoUrl = (settingsWs.businessProfile.logoUrl || "").trim();
  const publicLogoUrl = /^\/api\/inbox\/media\/([^/?#]+)/.test(rawLogoUrl)
    ? `/api/storefront/${encodeURIComponent(snapshot.slug)}/logo`
    : rawLogoUrl && isSafeHttpOrLocalUrl(rawLogoUrl)
      ? rawLogoUrl
      : "";

  return {
    slug: snapshot.slug,
    officialDomain: buildStorefrontHostname(snapshot.slug, baseDomain),
    baseDomain,
    ...(snapshot.customDomain ? { customDomain: snapshot.customDomain } : {}),
    businessName: snapshot.businessName,
    businessType: snapshot.businessType,
    headline: snapshot.headline || snapshot.businessName,
    about: snapshot.about,
    ...(settingsWs.businessProfile.tagline ? { tagline: settingsWs.businessProfile.tagline } : {}),
    ...(settingsWs.businessProfile.city ? { city: settingsWs.businessProfile.city } : {}),
    ...(publicLogoUrl ? { logoUrl: publicLogoUrl } : {}),
    hours: settingsWs.businessProfile.hours,
    deliveryAreas: settingsWs.businessProfile.deliveryAreas,
    reviews: verifiedReviews.slice(0, 24),
    whatsappPhone: normalizeNigerianWhatsApp(activeWaPhone),
    deliveryNote: snapshot.deliveryNote,
    products: publicProducts,
    sections: [...snapshot.sections].filter((s) => s.visible).sort((a, b) => a.order - b.order),
    ...(approvedTrust ? { trust: approvedTrust } : {}),
    theme: normalizedTheme,
    ...(safePixels ? { pixels: safePixels } : {}),
    hasActiveCoupons,
    paystackConfigured: Boolean(process.env["PAYSTACK_SECRET_KEY"]?.trim() && payoutAccount),
  };
}
