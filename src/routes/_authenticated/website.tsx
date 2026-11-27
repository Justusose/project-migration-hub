import { useEffect, useMemo, useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Check,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  Globe,
  Layers,
  Package,
  Pencil,
  Plus,
  ShieldCheck,
  Sparkles,
  Store,
  Trash2,
} from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { AppShell, Empty, naira, useProfile } from "@/components/app-shell";
import { StorefrontSections } from "@/components/storefront-sections";
import { StorefrontTrustBuilder } from "@/components/storefront-trust-builder";
import { computeEffectiveStock, computePriceRange } from "@/lib/catalog";
import {
  fetchCatalogWorkspace,
  fetchMyStorefrontState,
  fetchSettingsWorkspace,
  requestAiSection,
  syncStorefrontSnapshotToServer,
} from "@/lib/storefront-sync";
import {
  buildStorefrontCanonicalUrl,
  buildStorefrontHostname,
  createEmptyStorefrontTrustConfig,
  getStorefrontBaseDomain,
  getTrustModuleCompletion,
  isSafeHttpOrLocalUrl,
  normalizeStorefrontTrustConfig,
  SLUG_REGEX,
  slugifyShopName,
  type StorefrontProduct,
  type StorefrontTrustConfig,
  type StoreSection,
} from "@/lib/storefront-types";

export const Route = createFileRoute("/_authenticated/website")({
  head: () => ({
    meta: [
      { title: "Storefront Setup · Oja" },
      {
        name: "description",
        content:
          "Configure your official store subdomain, buyer trust details, catalog visibility, and custom storefront sections.",
      },
      { property: "og:title", content: "Storefront Setup · Oja" },
      {
        property: "og:description",
        content:
          "Configure your official store subdomain, buyer trust details, catalog visibility, and custom storefront sections.",
      },
    ],
  }),
  component: StorefrontSetupPage,
});

interface ProductMetaMap {
  [productId: string]: {
    category?: string | undefined;
    stockCount?: number | null | undefined;
    imageUrl?: string | undefined;
  };
}

type SetupTab = "overview" | "trust" | "sections";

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

function StorefrontSetupPage() {
  const qc = useQueryClient();
  const { data: profile } = useProfile();

  const [activeTab, setActiveTab] = useState<SetupTab>("overview");
  const [toast, setToast] = useState("");
  const say = (m: string) => {
    setToast(m);
    setTimeout(() => setToast(""), 3200);
  };

  const [headline, setHeadline] = useState("");
  const [about, setAbout] = useState("");
  const [domain, setDomain] = useState("");
  const [slug, setSlug] = useState("");
  const [deliveryNote, setDeliveryNote] = useState("");
  const [sections, setSections] = useState<StoreSection[]>([]);
  const [trust, setTrust] = useState<StorefrontTrustConfig>(() => createEmptyStorefrontTrustConfig());
  const [trustHydrated, setTrustHydrated] = useState(false);
  const [productMeta, setProductMeta] = useState<ProductMetaMap>({});
  const [copiedKey, setCopiedKey] = useState<string>("");

  const [savingSite, setSavingSite] = useState(false);
  const [savingTrust, setSavingTrust] = useState(false);

  // AI Custom Section Builder state
  const [aiPrompt, setAiPrompt] = useState("");
  const [generating, setGenerating] = useState(false);
  const [aiError, setAiError] = useState("");
  const [draftSection, setDraftSection] = useState<StoreSection | null>(null);
  const [editingSection, setEditingSection] = useState<StoreSection | null>(null);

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

  useEffect(() => {
    if (!profile) return;
    setHeadline((prev) => prev || profile.site_headline || profile.business_name || "");
    setAbout((prev) => prev || profile.site_about || "");
    setDomain((prev) => prev || profile.site_domain || "");
    setSlug(
      (prev) => prev || slugifyShopName(profile.business_name || profile.site_domain || "my-shop"),
    );
  }, [profile]);

  useEffect(() => {
    const sf = mineData?.storefront;
    if (!sf) return;
    setSlug(sf.slug);
    setDeliveryNote(sf.deliveryNote || "");
    setSections(sf.sections || []);
    if (!trustHydrated) {
      setTrust(normalizeStorefrontTrustConfig(sf.trust));
      setTrustHydrated(true);
    }
    if (sf.customDomain && !domain) {
      setDomain(sf.customDomain);
    }
    const meta: ProductMetaMap = {};
    for (const p of sf.products) {
      meta[p.id] = {
        category: p.category,
        stockCount: p.stockCount,
        imageUrl: p.imageUrl,
      };
    }
    setProductMeta(meta);
  }, [mineData, domain, trustHydrated]);

  const effectiveSlug = useMemo(() => {
    const clean = slug.trim().toLowerCase();
    return SLUG_REGEX.test(clean)
      ? clean
      : slugifyShopName(profile?.business_name || "my-oja-shop");
  }, [slug, profile?.business_name]);

  const baseDomain = mineData?.baseDomain || getStorefrontBaseDomain();
  const officialHost = buildStorefrontHostname(effectiveSlug, baseDomain);
  const officialHomeUrl = buildStorefrontCanonicalUrl(effectiveSlug, "/", baseDomain);
  const officialProductsUrl = buildStorefrontCanonicalUrl(effectiveSlug, "/products", baseDomain);

  const catalogProducts = catalogWs?.products ?? [];
  const activeCatalogCount = catalogProducts.filter((p) => p.available).length;
  const trustSummary = useMemo(() => getTrustModuleCompletion(trust), [trust]);

  async function syncSnapshot(overrides?: {
    published?: boolean;
    nextSlug?: string;
    nextHeadline?: string;
    nextAbout?: string;
    nextDeliveryNote?: string;
    nextDomain?: string;
    nextSections?: StoreSection[];
    nextTrust?: StorefrontTrustConfig;
    nextMeta?: ProductMetaMap;
    nextProducts?: typeof products;
  }) {
    if (!profile) return { error: "Profile not loaded yet." };

    const meta = overrides?.nextMeta ?? productMeta;
    const rawProducts = overrides?.nextProducts ?? products;
    const mergedProducts: StorefrontProduct[] = rawProducts.map((p) => ({
      id: p.id,
      name: p.name,
      price: p.price,
      description: p.description || "",
      visible: p.visible,
      category: meta[p.id]?.category || undefined,
      stockCount: typeof meta[p.id]?.stockCount === "number" ? meta[p.id]?.stockCount : undefined,
      imageUrl: meta[p.id]?.imageUrl || undefined,
    }));

    const targetSlug = (overrides?.nextSlug ?? effectiveSlug).trim().toLowerCase();
    if (!SLUG_REGEX.test(targetSlug)) {
      return {
        error: "Store subdomain must be 3-50 lowercase letters, numbers, or hyphens.",
      };
    }

    const cleanCustomDomain = (overrides?.nextDomain ?? domain)
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, "")
      .replace(/\/.*$/, "");

    const activeTrust = normalizeStorefrontTrustConfig(overrides?.nextTrust ?? trust);

    const res = await syncStorefrontSnapshotToServer({
      slug: targetSlug,
      userId: profile.id,
      businessName: profile.business_name || "Oja Shop",
      businessType: profile.business_type || "General retail",
      headline: (overrides?.nextHeadline ?? headline).trim() || profile.business_name || "Oja Shop",
      about: (overrides?.nextAbout ?? about).trim(),
      whatsappPhone: profile.phone || "",
      deliveryNote: (overrides?.nextDeliveryNote ?? deliveryNote).trim(),
      ...(cleanCustomDomain ? { customDomain: cleanCustomDomain } : {}),
      published: overrides?.published ?? Boolean(profile.site_published),
      products: mergedProducts,
      sections: overrides?.nextSections ?? sections,
      trust: activeTrust,
    });

    if (!res.error) {
      await qc.invalidateQueries({ queryKey: ["storefrontMine"] });
      await qc.invalidateQueries({ queryKey: ["catalogWorkspace"] });
      await qc.invalidateQueries({ queryKey: ["publicStorefront", targetSlug] });
    }
    return res;
  }

  async function saveSite(
    patch: {
      site_headline?: string;
      site_about?: string;
      site_domain?: string;
      site_published?: boolean;
    },
    msg: string,
  ) {
    if (!profile) return;
    const cleanSlug = slug.trim().toLowerCase();
    if (!SLUG_REGEX.test(cleanSlug)) {
      say("Subdomain must be 3-50 lowercase letters, numbers, or hyphens (e.g. zuri-essentials).");
      return;
    }

    setSavingSite(true);
    try {
      const { error } = await supabase.from("profiles").update(patch).eq("id", profile.id);
      if (error) {
        say(error.message);
        return;
      }

      const syncRes = await syncSnapshot({
        published: patch.site_published ?? Boolean(profile.site_published),
        nextSlug: cleanSlug,
        nextHeadline: patch.site_headline ?? headline,
        nextAbout: patch.site_about ?? about,
        nextDeliveryNote: deliveryNote,
        nextDomain: patch.site_domain ?? domain,
      });

      if (syncRes.error) {
        say(syncRes.error);
        return;
      }

      await qc.invalidateQueries({ queryKey: ["profile"] });
      say(msg);
    } finally {
      setSavingSite(false);
    }
  }

  async function handleSaveTrustModule(nextTrust: StorefrontTrustConfig, message: string) {
    setSavingTrust(true);
    try {
      const normalized = normalizeStorefrontTrustConfig(nextTrust);
      setTrust(normalized);
      const res = await syncSnapshot({ nextTrust: normalized });
      if (res.error) {
        say(res.error);
        return;
      }
      if (res.storefront?.trust) {
        setTrust(normalizeStorefrontTrustConfig(res.storefront.trust));
      }
      say(message);
    } finally {
      setSavingTrust(false);
    }
  }

  async function handleGenerateSection() {
    if (!aiPrompt.trim()) {
      setAiError("Describe the section you want Oja to build for your storefront.");
      return;
    }
    setAiError("");
    setGenerating(true);
    try {
      const res = await requestAiSection({
        prompt: aiPrompt.trim(),
        shopName: profile?.business_name || headline || "Oja Shop",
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
      say(res.error);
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

  function copyUrl(key: string, url: string, label: string) {
    navigator.clipboard.writeText(url).then(() => {
      setCopiedKey(key);
      say(`Copied ${label}: ${url}`);
      setTimeout(() => setCopiedKey(""), 2200);
    });
  }

  const businessContext = useMemo(
    () => ({
      businessName: profile?.business_name || "",
      city: settingsWs?.settings.businessProfile.city || "",
      phone: profile?.phone || "",
      email: settingsWs?.sessionContext.email || "",
      bankName: settingsWs?.settings.payments.bankName || "",
      accountName: settingsWs?.settings.payments.accountName || "",
    }),
    [profile, settingsWs],
  );

  return (
    <AppShell
      title="Storefront Setup"
      intro="Configure your official store link, publish verified trust & policy sections, and manage your 3-page customer shop."
      headerAction={
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => copyUrl("hero_official", officialHomeUrl, "official storefront link")}
            className="btn btn-ghost btn-sm gap-1.5 whitespace-nowrap"
          >
            {copiedKey === "hero_official" ? <Check size={14} /> : <Copy size={14} />}
            <span>{copiedKey === "hero_official" ? "Copied" : "Copy URL"}</span>
          </button>
          <Link
            to="/shop/$slug"
            params={{ slug: effectiveSlug }}
            className="btn btn-primary btn-sm gap-1.5 whitespace-nowrap"
          >
            <span>Open live shop</span>
            <ExternalLink size={14} />
          </Link>
        </div>
      }
    >
      {toast && (
        <div
          role="status"
          className="mb-4 rounded-xl border border-[#0B7A5A]/30 bg-[#E5F2EC] px-4 py-3 text-xs font-medium text-[#08392C] sm:text-sm"
        >
          {toast}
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

      {/* Official Storefront Address & Publish Control Strip */}
      <section className="mb-5 rounded-xl border border-[#DCE6E0] bg-white p-4 sm:p-5">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2.5">
              <Globe className="h-4 w-4 text-[#0B7A5A]" aria-hidden="true" />
              <span className="text-xs font-semibold uppercase tracking-wider text-[#4B5B54]">
                Official storefront address
              </span>
              <span
                className={`text-xs font-bold ${
                  profile?.site_published ? "text-[#0B7A5A]" : "text-[#7A4A00]"
                }`}
              >
                · {profile?.site_published ? "Published Live" : "Draft Mode"}
              </span>
            </div>

            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <span className="font-['Space_Grotesk',sans-serif] text-lg font-bold text-[#0E1B16] sm:text-xl">
                {officialHost}
              </span>
              <span className="text-xs text-[#4B5B54]">
                Preview path:{" "}
                <code className="font-semibold text-[#0E1B16]">/shop/{effectiveSlug}</code>
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => copyUrl("home", officialHomeUrl, "official storefront link")}
              className="btn btn-ghost btn-sm gap-1.5 text-xs whitespace-nowrap"
            >
              {copiedKey === "home" ? <Check size={14} /> : <Copy size={14} />}
              <span>Copy store link</span>
            </button>
            <button
              type="button"
              onClick={() => copyUrl("products", officialProductsUrl, "catalog page link")}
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
                    site_domain: domain.trim().toLowerCase(),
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
        </div>

        {/* 3-Page Live Map */}
        <div className="mt-4 grid grid-cols-1 gap-2.5 border-t border-[#EEF3F0] pt-4 sm:grid-cols-3">
          <Link
            to="/shop/$slug"
            params={{ slug: effectiveSlug }}
            className="flex items-center justify-between gap-3 rounded-lg border border-[#DCE6E0] bg-[#FAFDFB] p-3 transition-colors hover:border-[#0B7A5A]"
          >
            <div className="min-w-0">
              <p className="text-[11px] font-bold uppercase tracking-wider text-[#0B7A5A]">
                Landing Page
              </p>
              <p className="mt-0.5 truncate text-xs font-bold text-[#0E1B16]">{officialHost}/</p>
              <p className="mt-0.5 truncate text-[11px] text-[#4B5B54]">
                Hero, featured items, trust policies &amp; FAQs
              </p>
            </div>
            <ArrowRight className="h-4 w-4 shrink-0 text-[#0B7A5A]" aria-hidden="true" />
          </Link>

          <Link
            to="/shop/$slug/products"
            params={{ slug: effectiveSlug }}
            className="flex items-center justify-between gap-3 rounded-lg border border-[#DCE6E0] bg-[#FAFDFB] p-3 transition-colors hover:border-[#0B7A5A]"
          >
            <div className="min-w-0">
              <p className="text-[11px] font-bold uppercase tracking-wider text-[#0B7A5A]">
                Products Catalog
              </p>
              <p className="mt-0.5 truncate text-xs font-bold text-[#0E1B16]">
                {officialHost}/products
              </p>
              <p className="mt-0.5 truncate text-[11px] text-[#4B5B54]">
                Search, category filters &amp; sticky shopping bag
              </p>
            </div>
            <ArrowRight className="h-4 w-4 shrink-0 text-[#0B7A5A]" aria-hidden="true" />
          </Link>

          <div className="flex items-center justify-between gap-3 rounded-lg border border-[#DCE6E0] bg-[#FAFDFB] p-3">
            <div className="min-w-0">
              <p className="text-[11px] font-bold uppercase tracking-wider text-[#0B7A5A]">
                Product Details
              </p>
              <p className="mt-0.5 truncate text-xs font-bold text-[#0E1B16]">
                {officialHost}/products/…
              </p>
              <p className="mt-0.5 truncate text-[11px] text-[#4B5B54]">
                Media gallery, variants, delivery estimator &amp; guarantees
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* Segmented Workspace Navigation */}
      <div className="mb-5 border-b border-[#DCE6E0]">
        <div
          role="tablist"
          aria-label="Storefront setup sections"
          className="-mb-px flex items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden sm:gap-2"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "overview"}
            onClick={() => setActiveTab("overview")}
            className={`inline-flex min-h-[44px] shrink-0 cursor-pointer items-center gap-2 whitespace-nowrap border-b-2 px-3.5 text-sm font-semibold transition-colors ${
              activeTab === "overview"
                ? "border-[#0B7A5A] text-[#0B7A5A]"
                : "border-transparent text-[#4B5B54] hover:text-[#0E1B16]"
            }`}
          >
            <Store className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>Brand &amp; Products</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "trust"}
            onClick={() => setActiveTab("trust")}
            className={`inline-flex min-h-[44px] shrink-0 cursor-pointer items-center gap-2 whitespace-nowrap border-b-2 px-3.5 text-sm font-semibold transition-colors tabular-nums ${
              activeTab === "trust"
                ? "border-[#0B7A5A] text-[#0B7A5A]"
                : "border-transparent text-[#4B5B54] hover:text-[#0E1B16]"
            }`}
          >
            <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>Trust &amp; Store Info ({trustSummary.liveCount}/5 live)</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "sections"}
            onClick={() => setActiveTab("sections")}
            className={`inline-flex min-h-[44px] shrink-0 cursor-pointer items-center gap-2 whitespace-nowrap border-b-2 px-3.5 text-sm font-semibold transition-colors tabular-nums ${
              activeTab === "sections"
                ? "border-[#0B7A5A] text-[#0B7A5A]"
                : "border-transparent text-[#4B5B54] hover:text-[#0E1B16]"
            }`}
          >
            <Sparkles className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>Custom Sections ({sections.filter((s) => s.visible).length})</span>
          </button>
        </div>
      </div>

      {/* Tab 1: Brand, Domain & Connected Products */}
      {activeTab === "overview" && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          {/* Left: Storefront Identity & Domain */}
          <section className="space-y-4 rounded-xl border border-[#DCE6E0] bg-white p-4 sm:p-6 lg:col-span-5">
            <div>
              <h2 className="font-['Space_Grotesk',sans-serif] text-base font-bold text-[#0E1B16] sm:text-lg">
                Storefront details &amp; domain
              </h2>
              <p className="mt-0.5 text-xs text-[#4B5B54]">
                Set your official subdomain and the headline shoppers see first.
              </p>
            </div>

            <label className="block space-y-1.5 text-xs font-semibold text-[#0E1B16]">
              <span>Official subdomain (storename.{baseDomain})</span>
              <div className="flex items-center overflow-hidden rounded-lg border border-[#8DA197] bg-white focus-within:border-[#0B7A5A]">
                <input
                  value={slug}
                  onChange={(e) => setSlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "-"))}
                  placeholder="zuri-essentials"
                  className="min-h-[44px] min-w-0 flex-1 px-3 text-sm font-semibold text-[#0E1B16] focus:outline-none"
                />
                <span className="shrink-0 border-l border-[#DCE6E0] bg-[#F4F7F5] px-3 py-3 text-xs font-bold text-[#08392C]">
                  .{baseDomain}
                </span>
              </div>
            </label>

            <label className="block space-y-1.5 text-xs font-semibold text-[#0E1B16]">
              <span>Storefront headline</span>
              <input
                value={headline}
                onChange={(e) => setHeadline(e.target.value)}
                placeholder={profile?.business_name || "Your Store Headline"}
                className="field text-sm"
              />
            </label>

            <label className="block space-y-1.5 text-xs font-semibold text-[#0E1B16]">
              <span>About your business</span>
              <textarea
                rows={3}
                value={about}
                onChange={(e) => setAbout(e.target.value)}
                placeholder="Tell shoppers what you sell, where you deliver, and why they can trust you."
                className="field text-sm"
              />
            </label>

            <label className="block space-y-1.5 text-xs font-semibold text-[#0E1B16]">
              <span>Quick delivery summary (optional)</span>
              <input
                value={deliveryNote}
                onChange={(e) => setDeliveryNote(e.target.value)}
                placeholder="e.g. Same-day Lagos dispatch before 2pm"
                className="field text-sm"
              />
            </label>

            <label className="block space-y-1.5 text-xs font-semibold text-[#0E1B16]">
              <span>Custom domain CNAME (optional)</span>
              <input
                value={domain}
                onChange={(e) => setDomain(e.target.value)}
                placeholder="shop.mybrand.com"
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
                      site_domain: domain.trim().toLowerCase(),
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
                Setup Trust Info →
              </button>
            </div>
          </section>

          {/* Right: Synced Catalog Products Overview */}
          <section className="overflow-hidden rounded-xl border border-[#DCE6E0] bg-white lg:col-span-7">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#EEF3F0] px-4 py-4 sm:px-5">
              <div>
                <h2 className="font-['Space_Grotesk',sans-serif] text-base font-bold text-[#0E1B16] sm:text-lg">
                  Storefront catalog (
                  {catalogProducts.length > 0 ? activeCatalogCount : products.length} live)
                </h2>
                <p className="mt-0.5 text-xs text-[#4B5B54]">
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
              <div className="divide-y divide-[#EEF3F0]">
                {catalogProducts.slice(0, 8).map((p) => {
                  const range = computePriceRange(p);
                  const stock = computeEffectiveStock(p);
                  const cover = p.photos[0]?.url;
                  const pdpUrl = buildStorefrontCanonicalUrl(
                    effectiveSlug,
                    `/products/${p.id}`,
                    baseDomain,
                  );
                  return (
                    <div
                      key={p.id}
                      className={`flex items-center justify-between gap-3 px-4 py-3 sm:px-5 ${
                        !p.available ? "bg-[#FAFDFB] opacity-75" : ""
                      }`}
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <div className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-[#DCE6E0] bg-[#F4F7F5]">
                          {cover && isSafeHttpOrLocalUrl(cover) ? (
                            <img src={cover} alt={p.name} className="h-full w-full object-cover" />
                          ) : (
                            <Package size={16} className="text-[#7C8F86]" aria-hidden="true" />
                          )}
                        </div>
                        <div className="min-w-0">
                          <p className="truncate text-sm font-bold text-[#0E1B16]">{p.name}</p>
                          <p className="truncate text-xs text-[#4B5B54] tabular-nums">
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
                            p.available ? "text-[#0B7A5A]" : "text-[#6B7B74]"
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
                  <div className="bg-[#FAFDFB] px-4 py-3 text-center sm:px-5">
                    <Link
                      to="/catalog"
                      className="text-xs font-semibold text-[#0B7A5A] hover:underline"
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
              <div className="divide-y divide-[#EEF3F0]">
                {products.map((p) => {
                  const meta = productMeta[p.id];
                  return (
                    <div
                      key={p.id}
                      className="flex items-center justify-between gap-3 px-4 py-3 sm:px-5"
                    >
                      <div className="min-w-0">
                        <p className="truncate text-sm font-bold text-[#0E1B16]">{p.name}</p>
                        <p className="text-xs text-[#4B5B54] tabular-nums">
                          {naira(p.price)}
                          {meta?.category ? ` · ${meta.category}` : ""}
                        </p>
                      </div>
                      <span className="text-xs font-semibold text-[#0B7A5A]">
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

      {/* Tab 2: Trust & Store Info */}
      {activeTab === "trust" && (
        <StorefrontTrustBuilder
          trust={trust}
          onChange={setTrust}
          onSaveModule={handleSaveTrustModule}
          saving={savingTrust}
          businessContext={businessContext}
        />
      )}

      {/* Tab 3: Custom Sections (AI) */}
      {activeTab === "sections" && (
        <section className="rounded-xl border border-[#DCE6E0] bg-white p-4 sm:p-6">
          <div className="mb-4">
            <h2 className="flex items-center gap-2 font-['Space_Grotesk',sans-serif] text-lg font-bold text-[#0E1B16]">
              <Sparkles size={18} className="text-[#0B7A5A]" aria-hidden="true" />
              <span>Landing Page Custom Sections</span>
            </h2>
            <p className="mt-1 text-xs text-[#4B5B54] sm:text-sm">
              Generate custom promo banners, bulk inquiry forms, or highlight grids for your
              landing page.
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
                className="cursor-pointer rounded-lg border border-[#DCE6E0] bg-[#FAFDFB] px-3 py-1.5 text-xs font-semibold text-[#0E1B16] transition-colors hover:border-[#0B7A5A] hover:bg-[#E5F2EC]"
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
            <div className="mt-5 rounded-xl border border-[#0B7A5A] bg-[#F7FBF9] p-4 sm:p-5">
              <div className="mb-3.5 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="text-[11px] font-bold uppercase tracking-wider text-[#0B7A5A]">
                    Draft · {SECTION_TYPE_LABELS[draftSection.type]}
                  </p>
                  <p className="text-sm font-bold text-[#0E1B16]">{draftSection.title}</p>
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
          <div className="mt-6 border-t border-[#E5ECE8] pt-5">
            <h3 className="mb-3 font-['Space_Grotesk',sans-serif] text-base font-bold text-[#0E1B16]">
              Active custom sections ({sections.length})
            </h3>
            {sections.length === 0 ? (
              <p className="text-xs text-[#4B5B54] sm:text-sm">
                No custom sections added yet. Use the prompt builder above to add promo banners or
                bulk order forms.
              </p>
            ) : (
              <div className="space-y-4">
                {sections.map((sec, idx) => (
                  <div
                    key={sec.id}
                    className={`rounded-xl border border-[#DCE6E0] p-4 ${
                      sec.visible ? "bg-white" : "bg-[#FAFDFB]"
                    }`}
                  >
                    <div
                      className={`flex flex-wrap items-center justify-between gap-3 ${
                        sec.visible ? "mb-3.5" : ""
                      }`}
                    >
                      <div>
                        <span className="text-xs font-semibold text-[#4B5B54]">
                          {SECTION_TYPE_LABELS[sec.type]} · {sec.visible ? "Visible" : "Hidden"}
                        </span>
                        <p className="text-sm font-bold text-[#0E1B16]">{sec.title}</p>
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
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-[#0E1B16]/45 px-4 py-10"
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
          <h2 className="font-['Space_Grotesk',sans-serif] text-lg font-bold">
            Edit {SECTION_TYPE_LABELS[section.type]}
          </h2>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>
            Close
          </button>
        </div>
        <label className="block space-y-1 text-xs font-semibold text-[#0E1B16]">
          <span>Section title</span>
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="field text-sm"
          />
        </label>
        <label className="block space-y-1 text-xs font-semibold text-[#0E1B16]">
          <span>Section content (JSON)</span>
          <textarea
            value={jsonText}
            onChange={(e) => setJsonText(e.target.value)}
            className="min-h-[220px] w-full rounded-lg border border-[#8DA197] p-3 font-mono text-xs"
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
