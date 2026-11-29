import { useEffect, useMemo, useRef, useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  ArrowDown,
  ArrowRight,
  ArrowUp,
  BarChart3,
  Camera,
  Check,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  Globe,
  Info,
  Layers,
  MessageCircle,
  Package,
  Palette,
  Pencil,
  Plus,
  ShieldCheck,
  Sparkles,
  Store,
  Tag,
  Trash2,
  X,
} from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { AppShell, Empty, naira, useProfile } from "@/components/app-shell";
import { ResilientImage } from "@/components/resilient-image";
import { StorefrontSections } from "@/components/storefront-sections";
import { StorefrontTrustBuilder } from "@/components/storefront-trust-builder";
import { computeEffectiveStock, computePriceRange } from "@/lib/catalog";
import { compressProductPhoto } from "@/lib/media-compression";
import {
  fetchCatalogWorkspace,
  fetchCustomersWorkspace,
  fetchMyStorefrontState,
  fetchSettingsWorkspace,
  fetchStorefrontAnalytics,
  requestAiSection,
  syncStorefrontSnapshotToServer,
  updateAbandonedBagStatusClient,
  uploadCatalogMedia,
} from "@/lib/storefront-sync";
import {
  buildStorefrontHostname,
  buildStorefrontLiveUrl,
  createEmptyStorefrontTrustConfig,
  extractSubdomainSlugFromSavedDomain,
  formatNaira,
  GA4_MEASUREMENT_ID_REGEX,
  getStorefrontBaseDomain,
  getTrustModuleCompletion,
  isAccessibleDarkAccentHex,
  isReservedSubdomain,
  isSafeHttpOrLocalUrl,
  META_PIXEL_ID_REGEX,
  normalizeNigerianWhatsApp,
  normalizeStorefrontThemeConfig,
  normalizeStorefrontTrustConfig,
  resolveStorefrontThemeTokens,
  SLUG_REGEX,
  slugifyShopName,
  STOREFRONT_THEME_PRESETS,
  type StorefrontCoupon,
  type StorefrontFontPair,
  type StorefrontPixelsConfig,
  type StorefrontProduct,
  type StorefrontThemeConfig,
  type StorefrontThemePreset,
  type StorefrontTrustConfig,
  type StoreSection,
} from "@/lib/storefront-types";

export const Route = createFileRoute("/_authenticated/website")({
  head: () => ({
    meta: [
      { title: "Storefront Settings · selliboo" },
      {
        name: "description",
        content:
          "Configure your official store subdomain, theme appearance, promo codes, buyer trust sections, and funnel analytics.",
      },
      { property: "og:title", content: "Storefront Settings · selliboo" },
      {
        property: "og:description",
        content:
          "Configure your official store subdomain, theme appearance, promo codes, buyer trust sections, and funnel analytics.",
      },
    ],
  }),
  component: StorefrontSettingsPage,
});

interface ProductMetaMap {
  [productId: string]: {
    category?: string | undefined;
    stockCount?: number | null | undefined;
    imageUrl?: string | undefined;
  };
}

type SetupTab = "overview" | "appearance" | "promos" | "trust" | "sections" | "analytics";

const STARTER_PROMPTS = [
  {
    label: "Delivery Zones & Fees",
    prompt:
      "Add a delivery fees and dispatch timeline table for Lagos Mainland (₦2,500, same day), Lagos Island (₦3,500, same day), and Nationwide Waybill (₦5,500, 2-4 days).",
  },
  {
    label: "Promo / Discount Banner",
    prompt:
      "Create a promo banner highlighting free delivery on orders above ₦50,000 this week with a clear button to browse the catalog.",
  },
  {
    label: "Custom Order / Bulk Form",
    prompt:
      "Create a custom order and bulk inquiry form asking for item or product name, quantity needed, preferred delivery date, and extra notes.",
  },
  {
    label: "FAQ & Return Policy",
    prompt:
      "Build a practical FAQ section covering payment methods, delivery speed, exchange within 48 hours for defective items, and pickup hours.",
  },
  {
    label: "Store Guarantees",
    prompt:
      "Create a 3-card highlight grid showing verified quality checks, fast dispatch across Nigeria, and instant Paystack or WhatsApp support.",
  },
];

const SECTION_TYPE_LABELS: Record<StoreSection["type"], string> = {
  promo_banner: "Promo Banner",
  info_table: "Info Table",
  faq_accordion: "FAQ Accordion",
  highlight_grid: "Highlight Grid",
  inquiry_form: "Inquiry Form",
  announcement_strip: "Announcement Strip",
};

function StorefrontSettingsPage() {
  const qc = useQueryClient();
  const { data: profile } = useProfile();

  const [activeTab, setActiveTab] = useState<SetupTab>("overview");
  const [addressInfoOpen, setAddressInfoOpen] = useState(false);
  const infoPopoverRef = useRef<HTMLDivElement | null>(null);
  const [toast, setToast] = useState("");
  const [errorBanner, setErrorBanner] = useState("");
  const say = (m: string, isErr = false) => {
    if (isErr) {
      setErrorBanner(m);
      setToast("");
      setTimeout(() => setErrorBanner(""), 5000);
    } else {
      setToast(m);
      setErrorBanner("");
      setTimeout(() => setToast(""), 3200);
    }
  };

  const [headline, setHeadline] = useState("");
  const [about, setAbout] = useState("");
  const [slug, setSlug] = useState("");
  const [deliveryNote, setDeliveryNote] = useState("");
  const [sections, setSections] = useState<StoreSection[]>([]);
  const [trust, setTrust] = useState<StorefrontTrustConfig>(() =>
    createEmptyStorefrontTrustConfig(),
  );
  const [trustDirty, setTrustDirty] = useState(false);
  const [theme, setTheme] = useState<StorefrontThemeConfig>(() => normalizeStorefrontThemeConfig());
  const [accentDraft, setAccentDraft] = useState("");
  const [uploadingHeroImage, setUploadingHeroImage] = useState(false);
  const [coupons, setCoupons] = useState<StorefrontCoupon[]>([]);
  const [pixels, setPixels] = useState<StorefrontPixelsConfig>({
    metaPixelId: "",
    ga4MeasurementId: "",
  });
  const [productMeta, setProductMeta] = useState<ProductMetaMap>({});
  const [copiedKey, setCopiedKey] = useState<string>("");

  const hydratedProfileIdRef = useRef<string | null>(null);
  const hydratedStorefrontForUserRef = useRef<string | null>(null);

  const [savingSite, setSavingSite] = useState(false);
  const [savingTrust, setSavingTrust] = useState(false);
  const [savingTheme, setSavingTheme] = useState(false);
  const [savingCoupons, setSavingCoupons] = useState(false);
  const [savingPixels, setSavingPixels] = useState(false);
  const [updatingBagId, setUpdatingBagId] = useState<string | null>(null);

  // Coupon creation form state
  const [couponCode, setCouponCode] = useState("");
  const [couponKind, setCouponKind] = useState<"percent" | "fixed">("percent");
  const [couponValue, setCouponValue] = useState("10");
  const [couponMinSubtotal, setCouponMinSubtotal] = useState("");
  const [couponMaxUses, setCouponMaxUses] = useState("");
  const [couponExpiresAt, setCouponExpiresAt] = useState("");
  const [couponDesc, setCouponDesc] = useState("");

  // AI Custom Section Builder state
  const [aiPrompt, setAiPrompt] = useState("");
  const [generating, setGenerating] = useState(false);
  const [aiError, setAiError] = useState("");
  const [draftSection, setDraftSection] = useState<StoreSection | null>(null);
  const [editingSection, setEditingSection] = useState<StoreSection | null>(null);

  useEffect(() => {
    if (!addressInfoOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      if (infoPopoverRef.current && !infoPopoverRef.current.contains(event.target as Node)) {
        setAddressInfoOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setAddressInfoOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [addressInfoOpen]);

  const { data: products = [], isLoading: productsLoading } = useQuery({
    queryKey: ["products"],
    queryFn: async () => {
      const { data, error } = await supabase.from("products").select("*").order("created_at");
      if (error) throw error;
      return data;
    },
  });

  const { data: catalogWs, isLoading: catalogLoading } = useQuery({
    queryKey: ["catalogWorkspace"],
    enabled: Boolean(profile?.id),
    queryFn: fetchCatalogWorkspace,
  });

  const { data: mineData } = useQuery({
    queryKey: ["storefrontMine", profile?.id],
    enabled: Boolean(profile?.id),
    queryFn: fetchMyStorefrontState,
  });

  const { data: settingsWs } = useQuery({
    queryKey: ["settingsWorkspace", profile?.id],
    enabled: Boolean(profile?.id),
    queryFn: fetchSettingsWorkspace,
  });

  const { data: customersWs } = useQuery({
    queryKey: ["customersWorkspace", profile?.id],
    enabled: Boolean(profile?.id),
    queryFn: fetchCustomersWorkspace,
  });

  const {
    data: analyticsData,
    isLoading: analyticsLoading,
    refetch: refetchAnalytics,
  } = useQuery({
    queryKey: ["storefrontAnalytics", profile?.id],
    enabled: Boolean(profile?.id) && activeTab === "analytics",
    queryFn: fetchStorefrontAnalytics,
  });

  useEffect(() => {
    if (!profile) return;
    if (hydratedProfileIdRef.current === profile.id) return;
    hydratedProfileIdRef.current = profile.id;

    setHeadline(profile.site_headline || profile.business_name || "");
    setAbout(profile.site_about || "");
    const savedSubdomain = extractSubdomainSlugFromSavedDomain(profile.site_domain);
    setSlug(slugifyShopName(savedSubdomain || profile.business_name || "my-shop"));
  }, [profile]);

  useEffect(() => {
    if (!profile?.id || mineData === undefined) return;
    if (hydratedStorefrontForUserRef.current === profile.id) return;
    hydratedStorefrontForUserRef.current = profile.id;

    const sf = mineData?.storefront;
    if (!sf) return;

    setSlug(sf.slug);
    setDeliveryNote(sf.deliveryNote || "");
    setSections(sf.sections || []);
    setTrust(normalizeStorefrontTrustConfig(sf.trust));
    setTrustDirty(false);
    const normalizedTheme = normalizeStorefrontThemeConfig(sf.theme);
    setTheme(normalizedTheme);
    setAccentDraft(normalizedTheme.accentHex ?? "");
    setCoupons(sf.coupons ?? []);
    setPixels(sf.pixels ?? { metaPixelId: "", ga4MeasurementId: "" });
    const meta: ProductMetaMap = {};
    for (const p of sf.products) {
      meta[p.id] = {
        category: p.category,
        stockCount: p.stockCount,
        imageUrl: p.imageUrl,
      };
    }
    setProductMeta(meta);
  }, [profile?.id, mineData]);

  const normalizedInputSlug = useMemo(
    () =>
      slug
        .trim()
        .toLowerCase()
        .replace(/-+/g, "-")
        .replace(/^-+|-+$/g, ""),
    [slug],
  );

  const subdomainInvalidReason = useMemo(() => {
    if (!normalizedInputSlug) return "";
    if (!SLUG_REGEX.test(normalizedInputSlug)) {
      return "Subdomain must be 3-50 lowercase letters, numbers, or hyphens.";
    }
    if (isReservedSubdomain(normalizedInputSlug)) {
      return `"${normalizedInputSlug}" is reserved. Choose another store subdomain.`;
    }
    return "";
  }, [normalizedInputSlug]);

  const effectiveSlug = useMemo(() => {
    return SLUG_REGEX.test(normalizedInputSlug) && !isReservedSubdomain(normalizedInputSlug)
      ? normalizedInputSlug
      : slugifyShopName(profile?.business_name || "my-selliboo-shop");
  }, [normalizedInputSlug, profile?.business_name]);

  const baseDomain = mineData?.baseDomain || getStorefrontBaseDomain();
  const officialHost = buildStorefrontHostname(effectiveSlug, baseDomain);
  const liveHomeUrl = buildStorefrontLiveUrl(effectiveSlug, "/", baseDomain);
  const liveProductsUrl = buildStorefrontLiveUrl(effectiveSlug, "/products", baseDomain);

  const catalogProducts = catalogWs?.products ?? [];
  const activeCatalogCount = catalogProducts.filter((p) => p.available).length;
  const trustSummary = useMemo(() => getTrustModuleCompletion(trust), [trust]);

  const reviewStats = useMemo(() => {
    const customers = customersWs?.customers ?? [];
    const ratings: number[] = [];
    for (const c of customers) {
      if (c.optedOut) continue;
      for (const fb of c.feedbacks ?? []) {
        if (fb.rating >= 4 && fb.comment.trim()) {
          ratings.push(fb.rating);
        }
      }
    }
    const count = ratings.length;
    const avg = count > 0 ? ratings.reduce((s, r) => s + r, 0) / count : null;
    return { count, avg };
  }, [customersWs?.customers]);

  async function syncSnapshot(overrides?: {
    published?: boolean;
    nextSlug?: string;
    nextHeadline?: string;
    nextAbout?: string;
    nextDeliveryNote?: string;
    nextSections?: StoreSection[];
    nextTrust?: StorefrontTrustConfig;
    nextTheme?: StorefrontThemeConfig;
    nextCoupons?: StorefrontCoupon[];
    nextPixels?: StorefrontPixelsConfig;
    nextMeta?: ProductMetaMap;
    nextProducts?: typeof products;
  }) {
    if (!profile) return { error: "Profile not loaded yet." };

    const meta = overrides?.nextMeta ?? productMeta;
    const rawProducts = overrides?.nextProducts ?? products;
    const catalogById = new Map(catalogProducts.map((cp) => [cp.id, cp]));
    const mergedProducts: StorefrontProduct[] = rawProducts.map((p) => {
      const catProd = catalogById.get(p.id);
      const latestCover = catProd?.photos[0]?.url || meta[p.id]?.imageUrl;
      return {
        id: p.id,
        name: catProd?.name || p.name,
        price: catProd ? computePriceRange(catProd).minPrice : p.price,
        description: catProd?.description ?? (p.description || ""),
        visible: catProd ? catProd.available : p.visible,
        category: catProd?.category || meta[p.id]?.category || undefined,
        stockCount: catProd
          ? (computeEffectiveStock(catProd).totalStock ?? undefined)
          : typeof meta[p.id]?.stockCount === "number"
            ? meta[p.id]?.stockCount
            : undefined,
        imageUrl: latestCover || undefined,
      };
    });
    for (const cp of catalogProducts) {
      if (mergedProducts.some((m) => m.id === cp.id)) continue;
      const latestCover = cp.photos[0]?.url;
      mergedProducts.push({
        id: cp.id,
        name: cp.name,
        price: computePriceRange(cp).minPrice,
        description: cp.description || "",
        visible: cp.available,
        category: cp.category || undefined,
        stockCount: computeEffectiveStock(cp).totalStock ?? undefined,
        imageUrl: latestCover || undefined,
      });
    }

    const targetSlug = (overrides?.nextSlug ?? effectiveSlug)
      .trim()
      .toLowerCase()
      .replace(/-+/g, "-")
      .replace(/^-+|-+$/g, "");
    if (!SLUG_REGEX.test(targetSlug)) {
      return {
        error: "Store subdomain must be 3-50 lowercase letters, numbers, or hyphens.",
      };
    }

    const activeTrust = normalizeStorefrontTrustConfig(overrides?.nextTrust ?? trust);
    const activeTheme = normalizeStorefrontThemeConfig(overrides?.nextTheme ?? theme);
    const activeCoupons = overrides?.nextCoupons ?? coupons;
    const activePixels = overrides?.nextPixels ?? pixels;

    const res = await syncStorefrontSnapshotToServer({
      slug: targetSlug,
      userId: profile.id,
      businessName: profile.business_name || "selliboo Shop",
      businessType: profile.business_type || "General retail",
      headline:
        (overrides?.nextHeadline ?? headline).trim() || profile.business_name || "selliboo Shop",
      about: (overrides?.nextAbout ?? about).trim(),
      whatsappPhone: profile.phone || "",
      deliveryNote: (overrides?.nextDeliveryNote ?? deliveryNote).trim(),
      published: overrides?.published ?? Boolean(profile.site_published),
      products: mergedProducts,
      sections: overrides?.nextSections ?? sections,
      trust: activeTrust,
      theme: activeTheme,
      coupons: activeCoupons,
      pixels: activePixels,
    });

    if (!res.error) {
      await qc.invalidateQueries({ queryKey: ["storefrontMine"] });
      await qc.invalidateQueries({ queryKey: ["catalogWorkspace"] });
      await qc.invalidateQueries({ queryKey: ["publicStorefront", targetSlug] });
    }
    return res;
  }

  async function handleSaveTheme() {
    const trimmedAccent = accentDraft.trim();
    if (trimmedAccent && !isAccessibleDarkAccentHex(trimmedAccent)) {
      say(
        "Custom accent color must be a dark #RRGGBB hex with WCAG AA contrast (>=4.5:1 on white).",
        true,
      );
      return;
    }
    if (theme.heroImageUrl.trim() && !isSafeHttpOrLocalUrl(theme.heroImageUrl.trim())) {
      say("Hero banner image URL must start with https:// or /.", true);
      return;
    }
    setSavingTheme(true);
    try {
      const normalized = normalizeStorefrontThemeConfig({
        ...theme,
        accentHex: trimmedAccent ? trimmedAccent.toUpperCase() : undefined,
      });
      setTheme(normalized);
      const res = await syncSnapshot({ nextTheme: normalized });
      if (res.error) {
        say(res.error, true);
        return;
      }
      say("Storefront theme & appearance saved");
    } finally {
      setSavingTheme(false);
    }
  }

  async function handleUploadHeroImage(file: File | undefined) {
    if (!file) return;
    setUploadingHeroImage(true);
    try {
      const compressed = await compressProductPhoto(file);
      const uploaded = await uploadCatalogMedia({
        kind: "image",
        mimeType: compressed.mimeType,
        base64Data: compressed.base64Data,
        label: "Hero banner photo",
      });
      if (uploaded.error || !uploaded.item?.url) {
        say(uploaded.error || "Could not upload hero banner photo.", true);
        return;
      }
      const nextTheme = normalizeStorefrontThemeConfig({
        ...theme,
        heroImageUrl: uploaded.item.url,
        accentHex: isAccessibleDarkAccentHex(accentDraft.trim())
          ? accentDraft.trim().toUpperCase()
          : theme.accentHex,
      });
      setTheme(nextTheme);
      const syncRes = await syncSnapshot({ nextTheme });
      if (syncRes.error) {
        say(syncRes.error, true);
        return;
      }
      say("Hero banner photo uploaded & saved");
    } catch (err) {
      say(err instanceof Error ? err.message : "Could not process selected photo.", true);
    } finally {
      setUploadingHeroImage(false);
    }
  }

  async function handleSaveCouponsList(nextCoupons: StorefrontCoupon[], message: string) {
    setSavingCoupons(true);
    try {
      setCoupons(nextCoupons);
      const res = await syncSnapshot({ nextCoupons });
      if (res.error) {
        say(res.error, true);
        return;
      }
      if (res.storefront?.coupons) {
        setCoupons(res.storefront.coupons);
      }
      say(message);
    } finally {
      setSavingCoupons(false);
    }
  }

  async function handleAddCoupon(e: React.FormEvent) {
    e.preventDefault();
    const cleanCode = couponCode
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9_-]/g, "");
    if (cleanCode.length < 2) {
      say("Promo code must be at least 2 characters (letters, numbers, or -/_).", true);
      return;
    }
    if (coupons.some((c) => c.code === cleanCode)) {
      say(`Promo code "${cleanCode}" already exists.`, true);
      return;
    }
    const valNum = Math.round(Number(couponValue));
    if (!Number.isFinite(valNum) || valNum < 1) {
      say("Enter a discount value greater than 0.", true);
      return;
    }
    if (couponKind === "percent" && valNum > 100) {
      say("Percentage discount cannot exceed 100%.", true);
      return;
    }
    const minSub = couponMinSubtotal.trim()
      ? Math.max(0, Math.round(Number(couponMinSubtotal)))
      : 0;
    const maxUsesNum = couponMaxUses.trim() ? Math.max(1, Math.round(Number(couponMaxUses))) : null;

    const newCoupon: StorefrontCoupon = {
      id: `cpn_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      code: cleanCode,
      kind: couponKind,
      value: valNum,
      minSubtotal: Number.isFinite(minSub) ? minSub : 0,
      ...(maxUsesNum !== null && Number.isFinite(maxUsesNum) ? { maxUses: maxUsesNum } : {}),
      usedCount: 0,
      ...(couponExpiresAt.trim()
        ? { expiresAt: new Date(`${couponExpiresAt}T23:59:59`).toISOString() }
        : {}),
      active: true,
      description: couponDesc.trim(),
      createdAt: new Date().toISOString(),
    };

    const next = [newCoupon, ...coupons];
    await handleSaveCouponsList(next, `Promo code ${cleanCode} created`);
    setCouponCode("");
    setCouponValue("10");
    setCouponMinSubtotal("");
    setCouponMaxUses("");
    setCouponExpiresAt("");
    setCouponDesc("");
  }

  async function handleSavePixels(e: React.FormEvent) {
    e.preventDefault();
    const metaId = pixels.metaPixelId.trim();
    const gaId = pixels.ga4MeasurementId.trim().toUpperCase();
    if (metaId && !META_PIXEL_ID_REGEX.test(metaId)) {
      say("Meta Pixel ID must be 8–20 digits (numbers only).", true);
      return;
    }
    if (gaId && !GA4_MEASUREMENT_ID_REGEX.test(gaId)) {
      say("GA4 Measurement ID must look like G-XXXXXXXXXX.", true);
      return;
    }
    setSavingPixels(true);
    try {
      const cleaned: StorefrontPixelsConfig = { metaPixelId: metaId, ga4MeasurementId: gaId };
      setPixels(cleaned);
      const res = await syncSnapshot({ nextPixels: cleaned });
      if (res.error) {
        say(res.error, true);
        return;
      }
      say("Tracking pixel settings saved");
    } finally {
      setSavingPixels(false);
    }
  }

  async function handleUpdateBagStatus(bagId: string, status: "recovered" | "dismissed") {
    setUpdatingBagId(bagId);
    try {
      const res = await updateAbandonedBagStatusClient(bagId, status);
      if (res.error) {
        say(res.error, true);
        return;
      }
      await refetchAnalytics();
      say(status === "recovered" ? "Bag marked as recovered" : "Bag dismissed");
    } finally {
      setUpdatingBagId(null);
    }
  }

  async function saveSite(
    patch: {
      site_headline?: string;
      site_about?: string;
      site_published?: boolean;
    },
    msg: string,
  ): Promise<string | null> {
    if (!profile) return null;
    const cleanSlug = slug
      .trim()
      .toLowerCase()
      .replace(/-+/g, "-")
      .replace(/^-+|-+$/g, "");
    if (!SLUG_REGEX.test(cleanSlug)) {
      say(
        "Subdomain must be 3-50 lowercase letters, numbers, or hyphens (e.g. zuri-essentials).",
        true,
      );
      return null;
    }
    if (isReservedSubdomain(cleanSlug)) {
      say(`"${cleanSlug}" is reserved. Choose another store subdomain.`, true);
      return null;
    }

    setSavingSite(true);
    try {
      const { error } = await supabase
        .from("profiles")
        .update({ ...patch, site_domain: cleanSlug })
        .eq("id", profile.id);
      if (error) {
        say(error.message, true);
        return null;
      }

      const syncRes = await syncSnapshot({
        published: patch.site_published ?? Boolean(profile.site_published),
        nextSlug: cleanSlug,
        nextHeadline: patch.site_headline ?? headline,
        nextAbout: patch.site_about ?? about,
        nextDeliveryNote: deliveryNote,
      });

      if (syncRes.error) {
        say(syncRes.error, true);
        return null;
      }

      setSlug(cleanSlug);
      await qc.invalidateQueries({ queryKey: ["profile"] });
      if (msg) say(msg);
      return cleanSlug;
    } finally {
      setSavingSite(false);
    }
  }

  function handleOpenLiveShopClick(event: React.MouseEvent<HTMLAnchorElement>) {
    const cleanSlug = normalizedInputSlug || effectiveSlug;
    if (!SLUG_REGEX.test(cleanSlug)) {
      event.preventDefault();
      say(
        "Subdomain must be 3-50 lowercase letters, numbers, or hyphens (e.g. zuri-essentials).",
        true,
      );
      return;
    }
    if (isReservedSubdomain(cleanSlug)) {
      event.preventDefault();
      say(`"${cleanSlug}" is reserved. Choose another store subdomain.`, true);
      return;
    }
    if (!mineData?.storefront || mineData.storefront.slug !== cleanSlug) {
      void saveSite(
        {
          site_headline: headline,
          site_about: about,
        },
        "",
      );
    }
  }

  async function handleSaveTrustModule(nextTrust: StorefrontTrustConfig, message: string) {
    setSavingTrust(true);
    try {
      const normalized = normalizeStorefrontTrustConfig(nextTrust);
      setTrust(normalized);
      const res = await syncSnapshot({ nextTrust: normalized });
      if (res.error) {
        say(res.error, true);
        return;
      }
      if (res.storefront?.trust) {
        setTrust(normalizeStorefrontTrustConfig(res.storefront.trust));
      }
      setTrustDirty(false);
      say(message);
    } finally {
      setSavingTrust(false);
    }
  }

  async function handleGenerateSection() {
    if (!aiPrompt.trim()) {
      setAiError("Describe the section you want selliboo to build for your storefront.");
      return;
    }
    setAiError("");
    setGenerating(true);
    try {
      const res = await requestAiSection({
        prompt: aiPrompt.trim(),
        shopName: profile?.business_name || headline || "selliboo Shop",
        businessType: profile?.business_type || "General retail",
      });
      if (res.error || !res.section) {
        setAiError(res.error || "Could not generate section.");
        return;
      }
      setDraftSection({
        ...res.section,
        order: sections.length,
      });
    } finally {
      setGenerating(false);
    }
  }

  async function persistSections(nextSections: StoreSection[], successMsg: string) {
    const reordered = nextSections.map((s, idx) => ({ ...s, order: idx }));
    setSections(reordered);
    const res = await syncSnapshot({ nextSections: reordered });
    if (res.error) {
      say(res.error, true);
      return;
    }
    say(successMsg);
  }

  async function addDraftToStorefront() {
    if (!draftSection) return;
    const next = [...sections, { ...draftSection, order: sections.length }];
    setDraftSection(null);
    setAiPrompt("");
    await persistSections(next, "Section added to your storefront");
  }

  function moveSection(index: number, delta: -1 | 1) {
    const target = index + delta;
    if (target < 0 || target >= sections.length) return;
    const next = [...sections];
    const [moved] = next.splice(index, 1);
    if (!moved) return;
    next.splice(target, 0, moved);
    void persistSections(next, "Section order updated");
  }

  function toggleSectionVisibility(id: string) {
    const next = sections.map((s) => (s.id === id ? { ...s, visible: !s.visible } : s));
    void persistSections(next, "Section visibility updated");
  }

  function deleteSection(id: string) {
    const next = sections.filter((s) => s.id !== id);
    void persistSections(next, "Section removed");
  }

  async function copyUrl(key: string, url: string, label: string) {
    let targetUrl = url;
    if (
      profile &&
      !subdomainInvalidReason &&
      (!mineData?.storefront || mineData.storefront.slug !== effectiveSlug)
    ) {
      const savedSlug = await saveSite(
        {
          site_headline: headline,
          site_about: about,
        },
        "",
      );
      if (!savedSlug) return;
      targetUrl =
        key === "products"
          ? buildStorefrontLiveUrl(savedSlug, "/products", baseDomain)
          : key.startsWith("pdp_")
            ? buildStorefrontLiveUrl(savedSlug, `/products/${key.slice(4)}`, baseDomain)
            : buildStorefrontLiveUrl(savedSlug, "/", baseDomain);
    }
    await navigator.clipboard.writeText(targetUrl);
    setCopiedKey(key);
    say(`Copied ${label}: ${targetUrl}`);
    setTimeout(() => setCopiedKey(""), 2200);
  }

  const businessContext = useMemo(
    () => ({
      businessName: profile?.business_name || "",
      city: settingsWs?.settings.businessProfile.city || "",
      phone: profile?.phone || "",
      email: settingsWs?.sessionContext.email || "",
      bankName: settingsWs?.settings.payments.bankName || "",
      accountName: settingsWs?.settings.payments.accountName || "",
      reviewCount: reviewStats.count,
      averageRating: reviewStats.avg,
    }),
    [profile, settingsWs, reviewStats],
  );

  return (
    <AppShell
      title="Storefront Settings"
      intro="Configure your official store link, publish verified buyer trust & policy sections, and manage your 3-page customer storefront."
      headerAction={
        <div className="relative flex flex-wrap items-center gap-2" ref={infoPopoverRef}>
          <button
            type="button"
            onClick={() => setAddressInfoOpen((v) => !v)}
            aria-label="Official storefront address and publishing details"
            aria-expanded={addressInfoOpen}
            title="Official storefront address"
            className={`inline-flex h-[38px] w-[38px] items-center justify-center rounded-lg border transition-colors ${
              addressInfoOpen
                ? "border-[#6039F5] bg-[#F2EEFE] text-[#6039F5]"
                : "border-[#E5E2F5] bg-white text-[#524E6E] hover:bg-[#F7F6FC] hover:text-[#16132B]"
            }`}
          >
            <Info size={16} aria-hidden="true" />
          </button>

          <button
            type="button"
            onClick={() => copyUrl("hero_official", liveHomeUrl, "official storefront link")}
            className="btn btn-ghost btn-sm gap-1.5 whitespace-nowrap"
          >
            {copiedKey === "hero_official" ? <Check size={14} /> : <Copy size={14} />}
            <span>{copiedKey === "hero_official" ? "Copied" : "Copy URL"}</span>
          </button>

          <a
            href={liveHomeUrl}
            target="_blank"
            rel="noopener noreferrer"
            onClick={handleOpenLiveShopClick}
            className="btn btn-primary btn-sm gap-1.5 whitespace-nowrap"
          >
            <span>Open live shop</span>
            <ExternalLink size={14} />
          </a>

          {/* Official Storefront Address Info Popover */}
          {addressInfoOpen && (
            <div
              role="dialog"
              aria-label="Official storefront address"
              className="fixed inset-x-3 top-20 z-50 max-h-[82dvh] overflow-y-auto rounded-xl border border-[#E5E2F5] bg-white p-4 text-left shadow-2xl sm:absolute sm:inset-x-auto sm:right-0 sm:top-full sm:mt-2 sm:w-[600px] sm:p-5"
            >
              <div className="flex items-start justify-between gap-3 border-b border-[#F1EFF9] pb-3.5">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Globe className="h-4 w-4 shrink-0 text-[#6039F5]" aria-hidden="true" />
                    <span className="text-xs font-semibold uppercase tracking-wider text-[#524E6E]">
                      Official storefront address
                    </span>
                    <span
                      className={`text-xs font-bold ${
                        profile?.site_published ? "text-[#6039F5]" : "text-[#7A4A00]"
                      }`}
                    >
                      · {profile?.site_published ? "Published Live" : "Draft Mode"}
                    </span>
                  </div>
                  <p className="break-all text-base font-bold text-[#16132B] sm:text-lg">
                    {officialHost}
                  </p>
                  <p className="break-all text-xs text-[#524E6E]">
                    Live URL:{" "}
                    <a
                      href={liveHomeUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={handleOpenLiveShopClick}
                      className="font-semibold text-[#6039F5] hover:underline"
                    >
                      {liveHomeUrl}
                    </a>
                  </p>
                </div>

                <button
                  type="button"
                  aria-label="Close storefront address info"
                  onClick={() => setAddressInfoOpen(false)}
                  className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[#E5E2F5] bg-[#F7F6FC] text-[#524E6E] hover:text-[#16132B]"
                >
                  <X size={15} />
                </button>
              </div>

              <div className="mt-3.5 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => copyUrl("home", liveHomeUrl, "official storefront link")}
                  className="btn btn-ghost btn-sm gap-1.5 text-xs whitespace-nowrap"
                >
                  {copiedKey === "home" ? <Check size={14} /> : <Copy size={14} />}
                  <span>Copy store link</span>
                </button>
                <button
                  type="button"
                  onClick={() => copyUrl("products", liveProductsUrl, "catalog page link")}
                  className="btn btn-ghost btn-sm gap-1.5 text-xs whitespace-nowrap"
                >
                  {copiedKey === "products" ? <Check size={14} /> : <Copy size={14} />}
                  <span>Copy catalog link</span>
                </button>
                <button
                  type="button"
                  disabled={savingSite}
                  onClick={() =>
                    void saveSite(
                      {
                        site_headline: headline,
                        site_about: about,
                        site_published: !profile?.site_published,
                      },
                      profile?.site_published
                        ? "Storefront switched to Draft"
                        : "Storefront is now live!",
                    )
                  }
                  className={`btn btn-sm whitespace-nowrap text-xs ${
                    profile?.site_published ? "btn-ghost" : "btn-primary"
                  }`}
                >
                  {profile?.site_published ? "Switch to Draft" : "Publish live"}
                </button>
              </div>

              {/* Draft reminder when buyer trust sections are approved */}
              {trustSummary.liveCount > 0 && profile && !profile.site_published && (
                <div className="mt-3.5 flex flex-col gap-2.5 rounded-lg border border-[#F4B63F] bg-[#FFF8E6] px-3.5 py-3 text-xs text-[#664100] sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex items-start gap-2">
                    <AlertCircle
                      className="mt-0.5 h-4 w-4 shrink-0 text-[#7A4A00]"
                      aria-hidden="true"
                    />
                    <span>
                      You have approved <strong>{trustSummary.liveCount}</strong> buyer trust
                      section(s), but your store is still in <strong>Draft Mode</strong>. Publish
                      live so public shoppers can visit your storefront.
                    </span>
                  </div>
                  <button
                    type="button"
                    disabled={savingSite}
                    onClick={() =>
                      void saveSite(
                        {
                          site_headline: headline,
                          site_about: about,
                          site_published: true,
                        },
                        "Storefront is now live!",
                      )
                    }
                    className="btn btn-primary btn-sm shrink-0 whitespace-nowrap text-xs"
                  >
                    Publish live now
                  </button>
                </div>
              )}

              {/* 4-Page Live Map */}
              <div className="mt-4 grid grid-cols-1 gap-2.5 border-t border-[#F2EEFE] pt-3.5 sm:grid-cols-2">
                <Link
                  to="/shop/$slug"
                  params={{ slug: effectiveSlug }}
                  onClick={() => setAddressInfoOpen(false)}
                  className="flex items-center justify-between gap-3 rounded-lg border border-[#E5E2F5] bg-[#F7F6FC] p-3 transition-colors hover:border-[#6039F5]"
                >
                  <div className="min-w-0">
                    <p className="text-[11px] font-bold uppercase tracking-wider text-[#6039F5]">
                      Landing Page
                    </p>
                    <p className="mt-0.5 truncate text-xs font-bold text-[#16132B]">
                      {officialHost}/
                    </p>
                    <p className="mt-0.5 truncate text-[11px] text-[#524E6E]">
                      Hero, featured items, trust policies &amp; FAQs
                    </p>
                  </div>
                  <ArrowRight className="h-4 w-4 shrink-0 text-[#6039F5]" aria-hidden="true" />
                </Link>

                <Link
                  to="/shop/$slug/products"
                  params={{ slug: effectiveSlug }}
                  onClick={() => setAddressInfoOpen(false)}
                  className="flex items-center justify-between gap-3 rounded-lg border border-[#E5E2F5] bg-[#F7F6FC] p-3 transition-colors hover:border-[#6039F5]"
                >
                  <div className="min-w-0">
                    <p className="text-[11px] font-bold uppercase tracking-wider text-[#6039F5]">
                      Products Catalog
                    </p>
                    <p className="mt-0.5 truncate text-xs font-bold text-[#16132B]">
                      {officialHost}/products
                    </p>
                    <p className="mt-0.5 truncate text-[11px] text-[#524E6E]">
                      Search, category filters &amp; sticky shopping bag
                    </p>
                  </div>
                  <ArrowRight className="h-4 w-4 shrink-0 text-[#6039F5]" aria-hidden="true" />
                </Link>

                <div className="flex items-center justify-between gap-3 rounded-lg border border-[#E5E2F5] bg-[#F7F6FC] p-3">
                  <div className="min-w-0">
                    <p className="text-[11px] font-bold uppercase tracking-wider text-[#6039F5]">
                      Product Details
                    </p>
                    <p className="mt-0.5 truncate text-xs font-bold text-[#16132B]">
                      {officialHost}/products/…
                    </p>
                    <p className="mt-0.5 truncate text-[11px] text-[#524E6E]">
                      Media gallery, variants, verified reviews &amp; care
                    </p>
                  </div>
                </div>

                <Link
                  to="/shop/$slug/track"
                  params={{ slug: effectiveSlug }}
                  onClick={() => setAddressInfoOpen(false)}
                  className="flex items-center justify-between gap-3 rounded-lg border border-[#E5E2F5] bg-[#F7F6FC] p-3 transition-colors hover:border-[#6039F5]"
                >
                  <div className="min-w-0">
                    <p className="text-[11px] font-bold uppercase tracking-wider text-[#6039F5]">
                      Order Tracking
                    </p>
                    <p className="mt-0.5 truncate text-xs font-bold text-[#16132B]">
                      {officialHost}/track
                    </p>
                    <p className="mt-0.5 truncate text-[11px] text-[#524E6E]">
                      Live delivery status, payment retry &amp; receipts
                    </p>
                  </div>
                  <ArrowRight className="h-4 w-4 shrink-0 text-[#6039F5]" aria-hidden="true" />
                </Link>
              </div>
            </div>
          )}
        </div>
      }
    >
      {toast && (
        <div
          role="status"
          className="mb-4 rounded-xl border border-[#6039F5]/30 bg-[#F2EEFE] px-4 py-3 text-xs font-medium text-[#16132B] sm:text-sm"
        >
          {toast}
        </div>
      )}

      {errorBanner && (
        <div
          role="alert"
          className="mb-4 rounded-xl border border-[#F3C6C2] bg-[#FEF3F2] px-4 py-3 text-xs font-semibold text-[#B42318] sm:text-sm"
        >
          {errorBanner}
        </div>
      )}

      {mineData?.envStatus?.storagePersistent === false && (
        <div
          role="alert"
          className="mb-4 rounded-xl border border-[#F4B63F] bg-[#FFF8E6] px-4 py-3 text-xs font-medium text-[#7A4A00] sm:text-sm"
        >
          Add <code>SUPABASE_SERVICE_ROLE_KEY</code> in your environment variables and redeploy so
          your published storefront persists publicly.
        </div>
      )}

      {/* Segmented Workspace Navigation */}
      <div className="mb-5 border-b border-[#E5E2F5]">
        <div
          role="tablist"
          aria-label="Storefront settings sections"
          className="-mb-px flex items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden sm:gap-2"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "overview"}
            onClick={() => setActiveTab("overview")}
            className={`inline-flex min-h-[44px] shrink-0 cursor-pointer items-center gap-2 whitespace-nowrap border-b-2 px-3.5 text-sm font-semibold transition-colors ${
              activeTab === "overview"
                ? "border-[#6039F5] text-[#6039F5]"
                : "border-transparent text-[#524E6E] hover:text-[#16132B]"
            }`}
          >
            <Store className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>Brand &amp; Products</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "appearance"}
            onClick={() => setActiveTab("appearance")}
            className={`inline-flex min-h-[44px] shrink-0 cursor-pointer items-center gap-2 whitespace-nowrap border-b-2 px-3.5 text-sm font-semibold transition-colors ${
              activeTab === "appearance"
                ? "border-[#6039F5] text-[#6039F5]"
                : "border-transparent text-[#524E6E] hover:text-[#16132B]"
            }`}
          >
            <Palette className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>Design &amp; Theme</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "promos"}
            onClick={() => setActiveTab("promos")}
            className={`inline-flex min-h-[44px] shrink-0 cursor-pointer items-center gap-2 whitespace-nowrap border-b-2 px-3.5 text-sm font-semibold transition-colors tabular-nums ${
              activeTab === "promos"
                ? "border-[#6039F5] text-[#6039F5]"
                : "border-transparent text-[#524E6E] hover:text-[#16132B]"
            }`}
          >
            <Tag className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>Promo Codes ({coupons.filter((c) => c.active).length})</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "trust"}
            onClick={() => setActiveTab("trust")}
            className={`inline-flex min-h-[44px] shrink-0 cursor-pointer items-center gap-2 whitespace-nowrap border-b-2 px-3.5 text-sm font-semibold transition-colors tabular-nums ${
              activeTab === "trust"
                ? "border-[#6039F5] text-[#6039F5]"
                : "border-transparent text-[#524E6E] hover:text-[#16132B]"
            }`}
          >
            <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
              Trust ({trustSummary.liveCount}/{trustSummary.totalModules})
            </span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "sections"}
            onClick={() => setActiveTab("sections")}
            className={`inline-flex min-h-[44px] shrink-0 cursor-pointer items-center gap-2 whitespace-nowrap border-b-2 px-3.5 text-sm font-semibold transition-colors tabular-nums ${
              activeTab === "sections"
                ? "border-[#6039F5] text-[#6039F5]"
                : "border-transparent text-[#524E6E] hover:text-[#16132B]"
            }`}
          >
            <Sparkles className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>Sections ({sections.filter((s) => s.visible).length})</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "analytics"}
            onClick={() => setActiveTab("analytics")}
            className={`inline-flex min-h-[44px] shrink-0 cursor-pointer items-center gap-2 whitespace-nowrap border-b-2 px-3.5 text-sm font-semibold transition-colors ${
              activeTab === "analytics"
                ? "border-[#6039F5] text-[#6039F5]"
                : "border-transparent text-[#524E6E] hover:text-[#16132B]"
            }`}
          >
            <BarChart3 className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>Analytics &amp; Recovery</span>
          </button>
        </div>
      </div>

      {/* Tab 1: Brand, Domain & Connected Products */}
      {activeTab === "overview" && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          {/* Left: Storefront Identity & Domain */}
          <section className="space-y-4 rounded-xl border border-[#E5E2F5] bg-white p-4 sm:p-6 lg:col-span-5">
            <div>
              <h2 className="text-base font-bold text-[#16132B] sm:text-lg">
                Storefront details &amp; link
              </h2>
              <p className="mt-0.5 text-xs text-[#524E6E]">
                Set your official subdomain and the headline shoppers see first.
              </p>
            </div>

            <div className="space-y-1.5">
              <label className="block space-y-1.5 text-xs font-semibold text-[#16132B]">
                <span>Official subdomain (storename.{baseDomain})</span>
                <div className="flex items-center overflow-hidden rounded-lg border border-[#7A7499] bg-white focus-within:border-[#6039F5]">
                  <input
                    value={slug}
                    onChange={(e) =>
                      setSlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "-"))
                    }
                    placeholder="zuri-essentials"
                    className="min-h-[44px] min-w-0 flex-1 px-3 text-sm font-semibold text-[#16132B] focus:outline-none"
                  />
                  <span className="shrink-0 border-l border-[#E5E2F5] bg-[#F7F6FC] px-3 py-3 text-xs font-bold text-[#16132B]">
                    .{baseDomain}
                  </span>
                </div>
              </label>
              {subdomainInvalidReason ? (
                <p role="alert" className="text-[11px] font-medium text-[#B42318]">
                  {subdomainInvalidReason}
                </p>
              ) : (
                <p className="truncate text-[11px] text-[#524E6E]">
                  Active store link:{" "}
                  <a
                    href={liveHomeUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={handleOpenLiveShopClick}
                    className="font-semibold text-[#6039F5] hover:underline"
                  >
                    {liveHomeUrl}
                  </a>
                </p>
              )}
            </div>

            <label className="block space-y-1.5 text-xs font-semibold text-[#16132B]">
              <span>Storefront headline</span>
              <input
                value={headline}
                onChange={(e) => setHeadline(e.target.value)}
                placeholder={profile?.business_name || "Your Store Headline"}
                className="field text-sm"
              />
            </label>

            <label className="block space-y-1.5 text-xs font-semibold text-[#16132B]">
              <span>About your business</span>
              <textarea
                rows={3}
                value={about}
                onChange={(e) => setAbout(e.target.value)}
                placeholder="Tell shoppers what you sell, where you deliver, and why they can trust you."
                className="field text-sm"
              />
            </label>

            <label className="block space-y-1.5 text-xs font-semibold text-[#16132B]">
              <span>Quick delivery summary (optional)</span>
              <input
                value={deliveryNote}
                onChange={(e) => setDeliveryNote(e.target.value)}
                placeholder="e.g. Same-day Lagos dispatch before 2pm"
                className="field text-sm"
              />
            </label>

            <div className="flex flex-wrap gap-2.5 pt-2">
              <button
                type="button"
                disabled={savingSite}
                className="btn btn-primary btn-sm flex-1 whitespace-nowrap"
                onClick={() =>
                  void saveSite(
                    {
                      site_headline: headline,
                      site_about: about,
                    },
                    "Storefront details saved & synced",
                  )
                }
              >
                {savingSite ? "Saving…" : "Save details"}
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm whitespace-nowrap"
                onClick={() => setActiveTab("trust")}
              >
                Trust Settings →
              </button>
            </div>
          </section>

          {/* Right: Synced Catalog Products Overview */}
          <section className="overflow-hidden rounded-xl border border-[#E5E2F5] bg-white lg:col-span-7">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#F2EEFE] px-4 py-4 sm:px-5">
              <div>
                <h2 className="text-base font-bold text-[#16132B] sm:text-lg">
                  Storefront catalog (
                  {catalogProducts.length > 0 ? activeCatalogCount : products.length} live)
                </h2>
                <p className="mt-0.5 text-xs text-[#524E6E]">
                  Photos, compressed videos, variants, and stock counts sync automatically from
                  Catalog.
                </p>
              </div>
              <Link
                to="/catalog"
                className="btn btn-primary btn-sm gap-1.5 whitespace-nowrap text-xs"
              >
                <Package size={14} aria-hidden="true" />
                <span>Manage in Catalog</span>
              </Link>
            </div>

            {catalogLoading || productsLoading ? (
              <div className="p-5">
                <Empty>Loading products…</Empty>
              </div>
            ) : catalogProducts.length > 0 ? (
              <div className="divide-y divide-[#F2EEFE]">
                {catalogProducts.slice(0, 8).map((p) => {
                  const range = computePriceRange(p);
                  const stock = computeEffectiveStock(p);
                  const cover = p.photos[0]?.url;
                  const pdpUrl = buildStorefrontLiveUrl(
                    effectiveSlug,
                    `/products/${p.id}`,
                    baseDomain,
                  );
                  return (
                    <div
                      key={p.id}
                      className={`flex items-center justify-between gap-3 px-4 py-3 sm:px-5 ${
                        !p.available ? "bg-[#F7F6FC] opacity-75" : ""
                      }`}
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <div className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-[#E5E2F5] bg-[#F7F6FC]">
                          <ResilientImage
                            src={cover}
                            alt={p.name}
                            referrerPolicy="no-referrer"
                            className="h-full w-full object-cover"
                            fallback={
                              <Package size={16} className="text-[#524E6E]" aria-hidden="true" />
                            }
                          />
                        </div>
                        <div className="min-w-0">
                          <p className="truncate text-sm font-bold text-[#16132B]">{p.name}</p>
                          <p className="truncate text-xs text-[#524E6E] tabular-nums">
                            {range.display}
                            {p.variants.length > 0 ? ` · ${p.variants.length} variants` : ""}
                            {p.videos.length > 0 ? ` · ${p.videos.length} video` : ""}
                            {typeof stock.totalStock === "number"
                              ? ` · ${stock.totalStock} left`
                              : ""}
                          </p>
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-2">
                        <span
                          className={`text-xs font-semibold ${
                            p.available ? "text-[#6039F5]" : "text-[#6B7B74]"
                          }`}
                        >
                          {p.available ? "Live" : "Hidden"}
                        </span>
                        <button
                          type="button"
                          onClick={() => copyUrl(`pdp_${p.id}`, pdpUrl, "product link")}
                          className="btn btn-ghost btn-sm min-h-[34px] gap-1 px-2.5 text-xs"
                          title="Copy product page link"
                        >
                          {copiedKey === `pdp_${p.id}` ? <Check size={12} /> : <Copy size={12} />}
                          <span className="hidden sm:inline">Copy link</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
                {catalogProducts.length > 8 && (
                  <div className="bg-[#F7F6FC] px-4 py-3 text-center sm:px-5">
                    <Link
                      to="/catalog"
                      className="text-xs font-semibold text-[#6039F5] hover:underline"
                    >
                      View all {catalogProducts.length} products in Catalog →
                    </Link>
                  </div>
                )}
              </div>
            ) : products.length === 0 ? (
              <div className="p-6 text-center">
                <Empty>
                  No products added yet. Head to Catalog to add items with compressed photos,
                  videos, and variants.
                </Empty>
                <Link to="/catalog" className="btn btn-primary btn-sm mt-3 inline-flex gap-1.5">
                  <Plus size={14} />
                  <span>Add your first product</span>
                </Link>
              </div>
            ) : (
              <div className="divide-y divide-[#F2EEFE]">
                {products.map((p) => {
                  const meta = productMeta[p.id];
                  return (
                    <div
                      key={p.id}
                      className="flex items-center justify-between gap-3 px-4 py-3 sm:px-5"
                    >
                      <div className="min-w-0">
                        <p className="truncate text-sm font-bold text-[#16132B]">{p.name}</p>
                        <p className="text-xs text-[#524E6E] tabular-nums">
                          {naira(p.price)}
                          {meta?.category ? ` · ${meta.category}` : ""}
                        </p>
                      </div>
                      <span className="text-xs font-semibold text-[#6039F5]">
                        {p.visible ? "Shown" : "Hidden"}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      )}

      {/* Tab 2: Trust & Verification (All 6 Categories) */}
      {activeTab === "trust" && (
        <StorefrontTrustBuilder
          trust={trust}
          onChange={(next) => {
            setTrust(next);
            setTrustDirty(true);
          }}
          onSaveModule={handleSaveTrustModule}
          saving={savingTrust}
          dirty={trustDirty}
          businessContext={businessContext}
        />
      )}

      {/* Tab 3: Custom Sections (AI) */}
      {activeTab === "sections" && (
        <section className="rounded-xl border border-[#E5E2F5] bg-white p-4 sm:p-6">
          <div className="mb-4">
            <h2 className="flex items-center gap-2 text-lg font-bold text-[#16132B]">
              <Sparkles size={18} className="text-[#6039F5]" aria-hidden="true" />
              <span>Landing Page Custom Sections</span>
            </h2>
            <p className="mt-1 text-xs text-[#524E6E] sm:text-sm">
              Generate custom promo banners, bulk inquiry forms, or highlight grids for your landing
              page.
            </p>
          </div>

          <div className="mb-3 flex flex-wrap gap-2">
            {STARTER_PROMPTS.map((starter) => (
              <button
                key={starter.label}
                type="button"
                onClick={() => {
                  setAiPrompt(starter.prompt);
                  setAiError("");
                }}
                className="cursor-pointer rounded-lg border border-[#E5E2F5] bg-[#F7F6FC] px-3 py-1.5 text-xs font-semibold text-[#16132B] transition-colors hover:border-[#6039F5] hover:bg-[#F2EEFE]"
              >
                {starter.label}
              </button>
            ))}
          </div>

          <div className="space-y-3">
            <textarea
              rows={3}
              aria-label="Describe the storefront section you want to build"
              value={aiPrompt}
              onChange={(e) => setAiPrompt(e.target.value)}
              placeholder="Example: Add a wholesale/bulk order inquiry form with item, quantity, and preferred delivery date..."
              className="field text-sm"
            />
            {aiError && (
              <p role="alert" className="text-xs font-medium text-[#B42318] sm:text-sm">
                {aiError}
              </p>
            )}
            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                disabled={generating}
                onClick={() => void handleGenerateSection()}
                className="btn btn-primary btn-sm gap-1.5"
              >
                <Sparkles size={15} />
                <span>{generating ? "Generating section…" : "Generate section"}</span>
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm gap-1.5"
                onClick={() => {
                  const blank: StoreSection = {
                    id: `sec_${Math.random().toString(36).slice(2, 10)}`,
                    type: "info_table",
                    title: "Delivery & Store Info",
                    visible: true,
                    order: sections.length,
                    data: {
                      subtitle: "How orders are fulfilled and delivered",
                      col1Label: "Option",
                      col2Label: "Details",
                      rows: [{ label: "Standard delivery", detail: "1–3 business days", note: "" }],
                    },
                  };
                  setDraftSection(blank);
                }}
              >
                <Layers size={14} />
                <span>Add blank table section</span>
              </button>
            </div>
          </div>

          {draftSection && (
            <div className="mt-5 rounded-xl border border-[#6039F5] bg-[#F7F6FC] p-4 sm:p-5">
              <div className="mb-3.5 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="text-[11px] font-bold uppercase tracking-wider text-[#6039F5]">
                    Draft · {SECTION_TYPE_LABELS[draftSection.type]}
                  </p>
                  <p className="text-sm font-bold text-[#16132B]">{draftSection.title}</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => setEditingSection(draftSection)}
                  >
                    Edit text
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => setDraftSection(null)}
                  >
                    Discard
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm gap-1.5"
                    onClick={() => void addDraftToStorefront()}
                  >
                    <Plus size={14} />
                    <span>Add to Storefront</span>
                  </button>
                </div>
              </div>
              <StorefrontSections sections={[draftSection]} previewMode />
            </div>
          )}

          {/* Active Storefront Sections */}
          <div className="mt-6 border-t border-[#E5E2F5] pt-5">
            <h3 className="mb-3 text-base font-bold text-[#16132B]">
              Active custom sections ({sections.length})
            </h3>
            {sections.length === 0 ? (
              <p className="text-xs text-[#524E6E] sm:text-sm">
                No custom sections added yet. Use the prompt builder above to add promo banners or
                bulk order forms.
              </p>
            ) : (
              <div className="space-y-4">
                {sections.map((sec, idx) => (
                  <div
                    key={sec.id}
                    className={`rounded-xl border border-[#E5E2F5] p-4 ${
                      sec.visible ? "bg-white" : "bg-[#F7F6FC]"
                    }`}
                  >
                    <div
                      className={`flex flex-wrap items-center justify-between gap-3 ${
                        sec.visible ? "mb-3.5" : ""
                      }`}
                    >
                      <div>
                        <span className="text-xs font-semibold text-[#524E6E]">
                          {SECTION_TYPE_LABELS[sec.type]} · {sec.visible ? "Visible" : "Hidden"}
                        </span>
                        <p className="text-sm font-bold text-[#16132B]">{sec.title}</p>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm px-2.5"
                          aria-label="Move section up"
                          disabled={idx === 0}
                          onClick={() => moveSection(idx, -1)}
                        >
                          <ArrowUp size={14} />
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm px-2.5"
                          aria-label="Move section down"
                          disabled={idx === sections.length - 1}
                          onClick={() => moveSection(idx, 1)}
                        >
                          <ArrowDown size={14} />
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm gap-1 text-xs"
                          onClick={() => setEditingSection(sec)}
                        >
                          <Pencil size={13} />
                          <span>Edit</span>
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm gap-1 text-xs"
                          onClick={() => toggleSectionVisibility(sec.id)}
                        >
                          {sec.visible ? <EyeOff size={13} /> : <Eye size={13} />}
                          <span>{sec.visible ? "Hide" : "Show"}</span>
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm px-2.5 text-[#B42318]"
                          aria-label="Delete section"
                          onClick={() => deleteSection(sec.id)}
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </div>
                    {sec.visible && <StorefrontSections sections={[sec]} previewMode />}
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      )}

      {/* Tab: Design & Theme Studio */}
      {activeTab === "appearance" && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          <section className="space-y-5 rounded-xl border border-[#E5E2F5] bg-white p-4 sm:p-6 lg:col-span-7">
            <div>
              <h2 className="text-base font-bold text-[#16132B] sm:text-lg">
                Brand Theme &amp; Appearance Studio
              </h2>
              <p className="mt-0.5 text-xs text-[#524E6E]">
                Choose a curated palette, typography pairing, hero banner, and top announcement bar.
              </p>
            </div>

            {/* 5 Presets */}
            <div>
              <p className="mb-2.5 text-xs font-semibold text-[#16132B]">Color theme preset</p>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {(
                  Object.entries(STOREFRONT_THEME_PRESETS) as Array<
                    [
                      StorefrontThemePreset,
                      (typeof STOREFRONT_THEME_PRESETS)[StorefrontThemePreset],
                    ]
                  >
                ).map(([key, preset]) => {
                  const selected = theme.preset === key;
                  return (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setTheme((prev) => ({ ...prev, preset: key }))}
                      className={`flex cursor-pointer items-center justify-between gap-3 rounded-xl border p-3 text-left transition-colors ${
                        selected
                          ? "border-[#6039F5] bg-[#F7F6FC]"
                          : "border-[#E5E2F5] bg-white hover:border-[#6039F5]/50"
                      }`}
                    >
                      <div className="min-w-0">
                        <p className="text-sm font-bold text-[#16132B]">{preset.label}</p>
                        <p className="text-[11px] text-[#524E6E]">
                          {preset.isDarkTheme
                            ? "Dark header · High contrast"
                            : "Clean light canvas"}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <span
                          className="h-5 w-5 rounded-full border border-black/10"
                          style={{ backgroundColor: preset.headerBg }}
                        />
                        <span
                          className="h-5 w-5 rounded-full border border-black/10"
                          style={{ backgroundColor: preset.accent }}
                        />
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Custom Dark Accent Hex Override */}
            <div className="space-y-1.5 border-t border-[#F1EFF9] pt-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="text-xs font-semibold text-[#16132B]">
                  Optional custom accent hex (WCAG AA dark color)
                </label>
                {accentDraft && (
                  <button
                    type="button"
                    onClick={() => {
                      setAccentDraft("");
                      setTheme((prev) => ({ ...prev, accentHex: undefined }));
                    }}
                    className="text-xs font-semibold text-[#6039F5] hover:underline"
                  >
                    Reset to preset
                  </button>
                )}
              </div>
              <div className="flex items-center gap-2.5">
                <input
                  type="text"
                  value={accentDraft}
                  onChange={(e) => {
                    const next = e.target.value;
                    setAccentDraft(next);
                    if (isAccessibleDarkAccentHex(next.trim())) {
                      setTheme((prev) => ({ ...prev, accentHex: next.trim().toUpperCase() }));
                    }
                  }}
                  placeholder="#0B5D46"
                  className="field max-w-[180px] font-mono text-sm uppercase"
                />
                {accentDraft.trim() && (
                  <span
                    className={`text-xs font-medium ${
                      isAccessibleDarkAccentHex(accentDraft.trim())
                        ? "text-[#0B5D46]"
                        : "text-[#B42318]"
                    }`}
                  >
                    {isAccessibleDarkAccentHex(accentDraft.trim())
                      ? "WCAG AA verified (>=4.5:1)"
                      : "Must be a dark #RRGGBB color (>=4.5:1 contrast on white)"}
                  </span>
                )}
              </div>
            </div>

            {/* Typography Selector */}
            <div className="space-y-2 border-t border-[#F1EFF9] pt-4">
              <p className="text-xs font-semibold text-[#16132B]">Typography pairing</p>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                {(
                  [
                    {
                      id: "fraunces_jakarta",
                      name: "Editorial Serif",
                      sub: "Fraunces + Jakarta",
                    },
                    {
                      id: "playfair_jakarta",
                      name: "Luxury Display",
                      sub: "Playfair + Jakarta",
                    },
                    {
                      id: "jakarta_clean",
                      name: "Modern Sans",
                      sub: "Jakarta Clean",
                    },
                  ] as Array<{ id: StorefrontFontPair; name: string; sub: string }>
                ).map((fp) => (
                  <button
                    key={fp.id}
                    type="button"
                    onClick={() => setTheme((prev) => ({ ...prev, fontPair: fp.id }))}
                    className={`cursor-pointer rounded-xl border p-3 text-left transition-colors ${
                      theme.fontPair === fp.id
                        ? "border-[#6039F5] bg-[#F7F6FC]"
                        : "border-[#E5E2F5] bg-white hover:border-[#6039F5]/50"
                    }`}
                  >
                    <p className="text-xs font-bold text-[#16132B]">{fp.name}</p>
                    <p className="mt-0.5 text-[11px] text-[#524E6E]">{fp.sub}</p>
                  </button>
                ))}
              </div>
            </div>

            {/* Hero Image Upload / URL & Announcement Strip */}
            <div className="space-y-3 border-t border-[#F1EFF9] pt-4">
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[#16132B]">
                    Custom hero banner image (optional)
                  </span>
                  <div className="flex items-center gap-2">
                    <label className="btn btn-ghost btn-sm min-h-[32px] cursor-pointer gap-1.5 px-2.5 text-xs">
                      <Camera size={13} aria-hidden="true" />
                      <span>{uploadingHeroImage ? "Uploading…" : "Upload photo"}</span>
                      <input
                        type="file"
                        accept="image/*"
                        disabled={uploadingHeroImage}
                        className="sr-only"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          e.target.value = "";
                          void handleUploadHeroImage(file);
                        }}
                      />
                    </label>
                    {theme.heroImageUrl.trim() && (
                      <button
                        type="button"
                        onClick={() => setTheme((prev) => ({ ...prev, heroImageUrl: "" }))}
                        className="text-xs font-semibold text-[#B42318] hover:underline"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                </div>
                <input
                  type="url"
                  aria-label="Custom hero banner image URL (optional)"
                  value={theme.heroImageUrl}
                  onChange={(e) => setTheme((prev) => ({ ...prev, heroImageUrl: e.target.value }))}
                  placeholder="https://... (or upload a photo above — defaults to your featured product)"
                  className="field text-sm"
                />
                {theme.heroImageUrl.trim() && isSafeHttpOrLocalUrl(theme.heroImageUrl.trim()) && (
                  <div className="overflow-hidden rounded-lg border border-[#E5E2F5] bg-[#F7F6FC]">
                    <ResilientImage
                      src={theme.heroImageUrl.trim()}
                      alt="Custom hero preview"
                      referrerPolicy="no-referrer"
                      className="h-28 w-full object-cover object-center"
                      fallback={
                        <div className="flex h-28 items-center justify-center bg-[#FEF3F2] px-3 text-xs font-semibold text-[#B42318]">
                          Hero image preview failed — upload another photo or check URL
                        </div>
                      }
                    />
                  </div>
                )}
              </div>
              <label className="block space-y-1.5 text-xs font-semibold text-[#16132B]">
                <span>Top announcement strip text (optional)</span>
                <input
                  type="text"
                  maxLength={220}
                  value={theme.announcementText}
                  onChange={(e) =>
                    setTheme((prev) => ({ ...prev, announcementText: e.target.value }))
                  }
                  placeholder="e.g. Free Lagos delivery on orders above ₦50,000 · Use code SAVE10"
                  className="field text-sm"
                />
              </label>
            </div>

            <div className="flex justify-end border-t border-[#F1EFF9] pt-4">
              <button
                type="button"
                disabled={savingTheme}
                onClick={() => void handleSaveTheme()}
                className="btn btn-primary btn-sm"
              >
                {savingTheme ? "Saving appearance…" : "Save Appearance"}
              </button>
            </div>
          </section>

          {/* Live Theme Mini Preview Card */}
          <aside className="space-y-3 rounded-xl border border-[#E5E2F5] bg-white p-4 sm:p-6 lg:col-span-5">
            <p className="text-xs font-bold uppercase tracking-wider text-[#524E6E]">
              Live Storefront Preview
            </p>
            {(() => {
              const previewTokens = resolveStorefrontThemeTokens({
                ...theme,
                accentHex: isAccessibleDarkAccentHex(accentDraft.trim())
                  ? accentDraft.trim().toUpperCase()
                  : undefined,
              });
              const previewHeroUrl =
                theme.heroImageUrl.trim() && isSafeHttpOrLocalUrl(theme.heroImageUrl.trim())
                  ? theme.heroImageUrl.trim()
                  : catalogProducts.find((p) => p.photos[0]?.url)?.photos[0]?.url;
              return (
                <div
                  className="overflow-hidden rounded-xl border"
                  style={{
                    backgroundColor: previewTokens.pageBg,
                    borderColor: previewTokens.border,
                    color: previewTokens.ink,
                  }}
                >
                  {theme.announcementText.trim() && (
                    <div
                      className="px-3 py-1.5 text-center text-[11px] font-medium"
                      style={{
                        backgroundColor: previewTokens.ctaBg,
                        color: previewTokens.ctaText,
                      }}
                    >
                      {theme.announcementText.trim()}
                    </div>
                  )}
                  <div
                    className="flex items-center justify-between border-b px-4 py-3"
                    style={{
                      backgroundColor: previewTokens.headerBg,
                      borderColor: previewTokens.headerBorder,
                      color: previewTokens.headerInk,
                    }}
                  >
                    <span
                      className="truncate text-sm font-semibold"
                      style={{ fontFamily: previewTokens.headingFontFamily }}
                    >
                      {profile?.business_name || "Your Store"}
                    </span>
                    <span
                      className="rounded-md px-2.5 py-1 text-[11px] font-semibold"
                      style={{
                        backgroundColor: previewTokens.ctaBg,
                        color: previewTokens.ctaText,
                      }}
                    >
                      Bag (2)
                    </span>
                  </div>
                  <div
                    className="space-y-3 p-4"
                    style={{ backgroundColor: previewTokens.surfaceBg }}
                  >
                    {previewHeroUrl && (
                      <div className="overflow-hidden rounded-lg border border-black/10">
                        <ResilientImage
                          src={previewHeroUrl}
                          alt="Storefront hero preview"
                          referrerPolicy="no-referrer"
                          className="h-28 w-full object-cover object-center"
                          fallback={null}
                        />
                      </div>
                    )}
                    <p
                      className="text-[11px] font-semibold uppercase tracking-wider"
                      style={{ color: previewTokens.accent }}
                    >
                      {officialHost}
                    </p>
                    <h3
                      className="text-xl font-semibold leading-snug"
                      style={{ fontFamily: previewTokens.headingFontFamily }}
                    >
                      {headline || profile?.business_name || "Your Storefront Headline"}
                    </h3>
                    <p className="text-xs leading-relaxed" style={{ color: previewTokens.muted }}>
                      {about ||
                        "Verified quality, transparent dispatch rates, and instant checkout."}
                    </p>
                    <div className="pt-1">
                      <span
                        className="inline-flex rounded-lg px-4 py-2 text-xs font-semibold"
                        style={{
                          backgroundColor: previewTokens.ctaBg,
                          color: previewTokens.ctaText,
                        }}
                      >
                        Shop collection →
                      </span>
                    </div>
                  </div>
                </div>
              );
            })()}
          </aside>
        </div>
      )}

      {/* Tab: Promo & Discount Codes Engine */}
      {activeTab === "promos" && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          <form
            onSubmit={(e) => void handleAddCoupon(e)}
            className="space-y-4 rounded-xl border border-[#E5E2F5] bg-white p-4 sm:p-6 lg:col-span-5"
          >
            <div>
              <h2 className="text-base font-bold text-[#16132B] sm:text-lg">Create promo code</h2>
              <p className="mt-0.5 text-xs text-[#524E6E]">
                Discounts validate and calculate securely on the server at checkout.
              </p>
            </div>

            <label className="block space-y-1 text-xs font-semibold text-[#16132B]">
              <span>Promo code *</span>
              <input
                type="text"
                value={couponCode}
                onChange={(e) =>
                  setCouponCode(e.target.value.toUpperCase().replace(/[^A-Z0-9_-]/g, ""))
                }
                placeholder="e.g. SAVE10 or LAGOS2K"
                className="field font-mono text-sm uppercase"
              />
            </label>

            <div className="grid grid-cols-2 gap-3">
              <label className="block space-y-1 text-xs font-semibold text-[#16132B]">
                <span>Discount type</span>
                <select
                  value={couponKind}
                  onChange={(e) => setCouponKind(e.target.value as "percent" | "fixed")}
                  className="field text-sm"
                >
                  <option value="percent">Percentage (%)</option>
                  <option value="fixed">Fixed amount (₦)</option>
                </select>
              </label>
              <label className="block space-y-1 text-xs font-semibold text-[#16132B]">
                <span>{couponKind === "percent" ? "Percent off *" : "Amount off (₦) *"}</span>
                <input
                  type="number"
                  min={1}
                  max={couponKind === "percent" ? 100 : 100000000}
                  value={couponValue}
                  onChange={(e) => setCouponValue(e.target.value)}
                  className="field text-sm tabular-nums"
                />
              </label>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <label className="block space-y-1 text-xs font-semibold text-[#16132B]">
                <span>Min order subtotal (₦)</span>
                <input
                  type="number"
                  min={0}
                  value={couponMinSubtotal}
                  onChange={(e) => setCouponMinSubtotal(e.target.value)}
                  placeholder="Optional (e.g. 20000)"
                  className="field text-sm tabular-nums"
                />
              </label>
              <label className="block space-y-1 text-xs font-semibold text-[#16132B]">
                <span>Max total uses</span>
                <input
                  type="number"
                  min={1}
                  value={couponMaxUses}
                  onChange={(e) => setCouponMaxUses(e.target.value)}
                  placeholder="Unlimited"
                  className="field text-sm tabular-nums"
                />
              </label>
            </div>

            <label className="block space-y-1 text-xs font-semibold text-[#16132B]">
              <span>Expiry date (optional)</span>
              <input
                type="date"
                value={couponExpiresAt}
                onChange={(e) => setCouponExpiresAt(e.target.value)}
                className="field text-sm"
              />
            </label>

            <label className="block space-y-1 text-xs font-semibold text-[#16132B]">
              <span>Note for your team (optional)</span>
              <input
                type="text"
                maxLength={140}
                value={couponDesc}
                onChange={(e) => setCouponDesc(e.target.value)}
                placeholder="e.g. Weekend Instagram campaign"
                className="field text-sm"
              />
            </label>

            <button
              type="submit"
              disabled={savingCoupons}
              className="btn btn-primary w-full gap-1.5"
            >
              <Plus size={15} />
              <span>{savingCoupons ? "Saving…" : "Create promo code"}</span>
            </button>
          </form>

          <section className="overflow-hidden rounded-xl border border-[#E5E2F5] bg-white lg:col-span-7">
            <div className="border-b border-[#F2EEFE] px-4 py-4 sm:px-5">
              <h2 className="text-base font-bold text-[#16132B] sm:text-lg">
                Active &amp; saved promo codes ({coupons.length})
              </h2>
              <p className="mt-0.5 text-xs text-[#524E6E]">
                Shoppers can enter any active code inside the storefront bag drawer.
              </p>
            </div>

            {coupons.length === 0 ? (
              <div className="p-6 text-center">
                <Empty>
                  No promo codes yet. Create a percentage or fixed naira discount on the left to
                  boost checkout conversions.
                </Empty>
              </div>
            ) : (
              <div className="divide-y divide-[#F2EEFE]">
                {coupons.map((c) => (
                  <div
                    key={c.id}
                    className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-5"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-sm font-bold text-[#16132B]">{c.code}</span>
                        <span className="text-xs font-semibold text-[#6039F5] tabular-nums">
                          {c.kind === "percent" ? `${c.value}% off` : `${formatNaira(c.value)} off`}
                        </span>
                        <span
                          className={`text-xs font-semibold ${
                            c.active ? "text-[#0B5D46]" : "text-[#7A4A00]"
                          }`}
                        >
                          · {c.active ? "Active" : "Paused"}
                        </span>
                      </div>
                      <p className="text-xs text-[#524E6E] tabular-nums">
                        Used {c.usedCount}
                        {typeof c.maxUses === "number" ? ` / ${c.maxUses}` : " times"}
                        {c.minSubtotal > 0 ? ` · Min ${formatNaira(c.minSubtotal)}` : ""}
                        {c.expiresAt
                          ? ` · Expires ${new Date(c.expiresAt).toLocaleDateString()}`
                          : ""}
                      </p>
                      {c.description && <p className="text-xs text-[#524E6E]">{c.description}</p>}
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={savingCoupons}
                        onClick={() => {
                          const next = coupons.map((item) =>
                            item.id === c.id ? { ...item, active: !item.active } : item,
                          );
                          void handleSaveCouponsList(
                            next,
                            c.active ? `${c.code} paused` : `${c.code} activated`,
                          );
                        }}
                        className="btn btn-ghost btn-sm text-xs"
                      >
                        {c.active ? "Pause" : "Activate"}
                      </button>
                      <button
                        type="button"
                        disabled={savingCoupons}
                        aria-label={`Delete ${c.code}`}
                        onClick={() => {
                          const next = coupons.filter((item) => item.id !== c.id);
                          void handleSaveCouponsList(next, `${c.code} removed`);
                        }}
                        className="btn btn-ghost btn-sm px-2.5 text-[#B42318]"
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}

      {/* Tab: Funnel Analytics, Pixels & Abandoned Bag Recovery */}
      {activeTab === "analytics" && (
        <div className="space-y-5">
          {/* Funnel KPI Row */}
          <section className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
            {[
              {
                label: "Store Views",
                value: analyticsData?.analytics.storeViews ?? 0,
                sub: "Landing & catalog visits",
              },
              {
                label: "Product Views",
                value: analyticsData?.analytics.productViews ?? 0,
                sub: "Item detail views",
              },
              {
                label: "Add to Bag",
                value: analyticsData?.analytics.addToBags ?? 0,
                sub: `${analyticsData?.conversion.viewToBagPct ?? 0}% of views`,
              },
              {
                label: "Checkout Starts",
                value: analyticsData?.analytics.checkoutStarts ?? 0,
                sub: `${analyticsData?.conversion.bagToCheckoutPct ?? 0}% of bag adds`,
              },
              {
                label: "Purchases",
                value: analyticsData?.analytics.purchases ?? 0,
                sub: `${formatNaira(analyticsData?.analytics.revenue ?? 0)} revenue`,
              },
            ].map((stat) => (
              <div
                key={stat.label}
                className="rounded-xl border border-[#E5E2F5] bg-white p-4 tabular-nums"
              >
                <p className="text-xs font-semibold text-[#524E6E]">{stat.label}</p>
                <p className="mt-1 text-2xl font-bold text-[#16132B]">
                  {analyticsLoading ? "…" : stat.value}
                </p>
                <p className="mt-0.5 text-[11px] text-[#524E6E]">{stat.sub}</p>
              </div>
            ))}
          </section>

          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            {/* Top Viewed Products */}
            <section className="rounded-xl border border-[#E5E2F5] bg-white p-4 sm:p-5 lg:col-span-5">
              <h2 className="text-base font-bold text-[#16132B]">Top viewed products</h2>
              <p className="mt-0.5 text-xs text-[#524E6E]">
                Products shoppers inspect most on your live storefront.
              </p>

              {(analyticsData?.topProducts ?? []).length === 0 ? (
                <p className="mt-4 text-xs text-[#524E6E]">
                  Product view counts appear here as shoppers open product pages.
                </p>
              ) : (
                <div className="mt-3 divide-y divide-[#F2EEFE]">
                  {analyticsData!.topProducts.map((tp) => (
                    <div
                      key={tp.productId}
                      className="flex items-center justify-between gap-3 py-2.5 text-sm"
                    >
                      <span className="truncate font-semibold text-[#16132B]">{tp.name}</span>
                      <span className="shrink-0 text-xs font-bold text-[#6039F5] tabular-nums">
                        {tp.views} views
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* Marketing Pixels */}
            <form
              onSubmit={(e) => void handleSavePixels(e)}
              className="space-y-4 rounded-xl border border-[#E5E2F5] bg-white p-4 sm:p-5 lg:col-span-7"
            >
              <div>
                <h2 className="text-base font-bold text-[#16132B]">
                  Meta Pixel &amp; Google Analytics 4
                </h2>
                <p className="mt-0.5 text-xs text-[#524E6E]">
                  Connect your ad pixel IDs to measure Instagram/Meta and Google ad conversions on
                  your subdomain.
                </p>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <label className="block space-y-1 text-xs font-semibold text-[#16132B]">
                  <span>Meta (Facebook) Pixel ID</span>
                  <input
                    type="text"
                    value={pixels.metaPixelId}
                    onChange={(e) =>
                      setPixels((prev) => ({
                        ...prev,
                        metaPixelId: e.target.value.replace(/\D/g, ""),
                      }))
                    }
                    placeholder="e.g. 123456789012345"
                    className="field font-mono text-sm"
                  />
                </label>

                <label className="block space-y-1 text-xs font-semibold text-[#16132B]">
                  <span>GA4 Measurement ID</span>
                  <input
                    type="text"
                    value={pixels.ga4MeasurementId}
                    onChange={(e) =>
                      setPixels((prev) => ({
                        ...prev,
                        ga4MeasurementId: e.target.value.toUpperCase(),
                      }))
                    }
                    placeholder="e.g. G-ABC123DEF4"
                    className="field font-mono text-sm uppercase"
                  />
                </label>
              </div>

              <div className="flex justify-end">
                <button type="submit" disabled={savingPixels} className="btn btn-primary btn-sm">
                  {savingPixels ? "Saving…" : "Save Pixels"}
                </button>
              </div>
            </form>
          </div>

          {/* Abandoned Bag Recovery Queue */}
          <section className="overflow-hidden rounded-xl border border-[#E5E2F5] bg-white">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#F2EEFE] px-4 py-4 sm:px-5">
              <div>
                <h2 className="text-base font-bold text-[#16132B]">
                  Abandoned-bag recovery ({(analyticsData?.abandonedBags ?? []).length})
                </h2>
                <p className="mt-0.5 text-xs text-[#524E6E]">
                  High-intent shoppers who entered their phone in checkout without finishing.
                  Matching follow-up drafts are also queued in Follow-ups.
                </p>
              </div>
            </div>

            {analyticsLoading ? (
              <div className="p-5">
                <Empty>Loading recovery queue…</Empty>
              </div>
            ) : (analyticsData?.abandonedBags ?? []).length === 0 ? (
              <div className="p-6 text-center">
                <Empty>
                  No abandoned bags recorded yet. Shoppers who start checkout and pause appear here
                  automatically.
                </Empty>
              </div>
            ) : (
              <div className="divide-y divide-[#F2EEFE]">
                {analyticsData!.abandonedBags.map((bag) => {
                  const waDigits = normalizeNigerianWhatsApp(bag.customerPhone);
                  const waNudgeUrl = waDigits
                    ? `https://wa.me/${waDigits}?text=${encodeURIComponent(
                        `Hello ${bag.customerName || "there"}, you left ${bag.itemsSummary} (${formatNaira(bag.subtotal)}) in your bag at ${profile?.business_name || "our store"} (${liveHomeUrl}). Reply here if you want us to reserve it or complete your order.`,
                      )}`
                    : null;
                  return (
                    <div
                      key={bag.id}
                      className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-5"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-bold text-[#16132B]">
                            {bag.customerName || bag.customerPhone}
                          </span>
                          <span className="text-xs text-[#524E6E] tabular-nums">
                            {bag.customerPhone}
                          </span>
                          <span
                            className={`text-xs font-semibold ${
                              bag.status === "recovered"
                                ? "text-[#0B5D46]"
                                : bag.status === "dismissed"
                                  ? "text-[#524E6E]"
                                  : "text-[#7A4A00]"
                            }`}
                          >
                            · {bag.status}
                          </span>
                        </div>
                        <p className="text-xs text-[#524E6E] tabular-nums">
                          {bag.itemsSummary} —{" "}
                          <b className="text-[#16132B]">{formatNaira(bag.subtotal)}</b>
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        {waNudgeUrl && bag.status === "open" && (
                          <a
                            href={waNudgeUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="btn btn-primary btn-sm gap-1.5 text-xs"
                          >
                            <MessageCircle size={13} />
                            <span>WhatsApp nudge</span>
                          </a>
                        )}
                        {bag.status === "open" && (
                          <>
                            <button
                              type="button"
                              disabled={updatingBagId === bag.id}
                              onClick={() => void handleUpdateBagStatus(bag.id, "recovered")}
                              className="btn btn-ghost btn-sm text-xs"
                            >
                              Mark recovered
                            </button>
                            <button
                              type="button"
                              disabled={updatingBagId === bag.id}
                              onClick={() => void handleUpdateBagStatus(bag.id, "dismissed")}
                              className="btn btn-ghost btn-sm text-xs text-[#524E6E]"
                            >
                              Dismiss
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      )}

      {/* Section JSON / Title Editor Modal */}
      {editingSection && (
        <SectionEditModal
          section={editingSection}
          onClose={() => setEditingSection(null)}
          onSave={async (updated) => {
            if (draftSection && draftSection.id === updated.id) {
              setDraftSection(updated);
              setEditingSection(null);
              return;
            }
            const next = sections.map((s) => (s.id === updated.id ? updated : s));
            setEditingSection(null);
            await persistSections(next, "Section updated");
          }}
        />
      )}
    </AppShell>
  );
}

function SectionEditModal({
  section,
  onClose,
  onSave,
}: {
  section: StoreSection;
  onClose: () => void;
  onSave: (updated: StoreSection) => void | Promise<void>;
}) {
  const [title, setTitle] = useState(section.title);
  const [jsonText, setJsonText] = useState(() => JSON.stringify(section.data, null, 2));
  const [err, setErr] = useState("");

  function handleSave() {
    if (!title.trim()) {
      setErr("Section title is required.");
      return;
    }
    try {
      const parsedData = JSON.parse(jsonText);
      const updated = { ...section, title: title.trim(), data: parsedData } as StoreSection;
      setErr("");
      onSave(updated);
    } catch {
      setErr("Please ensure the section fields remain valid JSON.");
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-[#16132B]/45 px-4 py-10"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Edit storefront section"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg space-y-4 rounded-2xl bg-white p-6 shadow-2xl"
      >
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-bold">Edit {SECTION_TYPE_LABELS[section.type]}</h2>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>
            Close
          </button>
        </div>
        <label className="block space-y-1 text-xs font-semibold text-[#16132B]">
          <span>Section title</span>
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="field text-sm"
          />
        </label>
        <label className="block space-y-1 text-xs font-semibold text-[#16132B]">
          <span>Section content (JSON)</span>
          <textarea
            value={jsonText}
            onChange={(e) => setJsonText(e.target.value)}
            className="min-h-[220px] w-full rounded-lg border border-[#7A7499] p-3 font-mono text-xs"
          />
        </label>
        {err && (
          <p role="alert" className="text-xs font-medium text-[#B42318]">
            {err}
          </p>
        )}
        <button type="button" className="btn btn-primary w-full" onClick={handleSave}>
          Save section changes
        </button>
      </div>
    </div>
  );
}
