import { useEffect, useMemo, useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowDown,
  ArrowUp,
  Check,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  Pencil,
  Plus,
  Sparkles,
  Trash2,
} from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { AppShell, Empty, naira, useProfile } from "@/components/app-shell";
import { StorefrontSections } from "@/components/storefront-sections";
import {
  fetchMyStorefrontState,
  requestAiSection,
  syncStorefrontSnapshotToServer,
} from "@/lib/storefront-sync";
import {
  isSafeHttpOrLocalUrl,
  SLUG_REGEX,
  slugifyShopName,
  type StorefrontProduct,
  type StoreSection,
} from "@/lib/storefront-types";

export const Route = createFileRoute("/_authenticated/website")({
  head: () => ({
    meta: [
      { title: "Oja website" },
      { name: "description", content: "Manage your products, public storefront, and AI sections." },
      { property: "og:title", content: "Oja website" },
      {
        property: "og:description",
        content: "Manage your products, public storefront, and AI sections.",
      },
    ],
  }),
  component: Website,
});

interface ProductMetaMap {
  [productId: string]: {
    category?: string | undefined;
    stockCount?: number | null | undefined;
    imageUrl?: string | undefined;
  };
}

interface ProductEditState {
  id?: string;
  name: string;
  price: string;
  description: string;
  visible: boolean;
  category: string;
  stockCount: string;
  imageUrl: string;
}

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

function Website() {
  const qc = useQueryClient();
  const { data: profile } = useProfile();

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
  const [productMeta, setProductMeta] = useState<ProductMetaMap>({});
  const [copiedLink, setCopiedLink] = useState(false);

  const [edit, setEdit] = useState<ProductEditState | null>(null);
  const [savingSite, setSavingSite] = useState(false);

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

  const { data: mineData } = useQuery({
    queryKey: ["storefrontMine", profile?.id],
    enabled: Boolean(profile?.id),
    queryFn: fetchMyStorefrontState,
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
    const meta: ProductMetaMap = {};
    for (const p of sf.products) {
      meta[p.id] = {
        category: p.category,
        stockCount: p.stockCount,
        imageUrl: p.imageUrl,
      };
    }
    setProductMeta(meta);
  }, [mineData]);

  const effectiveSlug = useMemo(() => {
    const clean = slug.trim().toLowerCase();
    return SLUG_REGEX.test(clean)
      ? clean
      : slugifyShopName(profile?.business_name || "my-oja-shop");
  }, [slug, profile?.business_name]);

  async function syncSnapshot(overrides?: {
    published?: boolean;
    nextSlug?: string;
    nextHeadline?: string;
    nextAbout?: string;
    nextDeliveryNote?: string;
    nextSections?: StoreSection[];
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
        error: "Shop link must be 3-50 lowercase letters, numbers, or hyphens.",
      };
    }

    const res = await syncStorefrontSnapshotToServer({
      slug: targetSlug,
      userId: profile.id,
      businessName: profile.business_name || "Oja Shop",
      businessType: profile.business_type || "General retail",
      headline: (overrides?.nextHeadline ?? headline).trim() || profile.business_name || "Oja Shop",
      about: (overrides?.nextAbout ?? about).trim(),
      whatsappPhone: profile.phone || "",
      deliveryNote: (overrides?.nextDeliveryNote ?? deliveryNote).trim(),
      published: overrides?.published ?? Boolean(profile.site_published),
      products: mergedProducts,
      sections: overrides?.nextSections ?? sections,
    });

    if (!res.error) {
      qc.invalidateQueries({ queryKey: ["storefrontMine"] });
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
      say("Shop link must be 3-50 lowercase letters, numbers, or hyphens (e.g. zuri-essentials).");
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

  async function saveProduct() {
    if (!edit) return;
    if (!edit.name.trim()) {
      say("Enter a product name");
      return;
    }
    if (edit.imageUrl.trim() && !isSafeHttpOrLocalUrl(edit.imageUrl.trim())) {
      say("Image URL must start with https://, http://, or /");
      return;
    }

    const row = {
      name: edit.name.trim(),
      price: Math.max(0, parseInt(edit.price.replace(/\D/g, ""), 10) || 0),
      description: edit.description.trim(),
      visible: edit.visible,
    };

    let savedId = edit.id;
    if (edit.id) {
      const { error } = await supabase.from("products").update(row).eq("id", edit.id);
      if (error) {
        say(error.message);
        return;
      }
    } else {
      const { data, error } = await supabase.from("products").insert(row).select("id").single();
      if (error) {
        say(error.message);
        return;
      }
      savedId = data.id;
    }

    const parsedStock =
      edit.stockCount.trim() === ""
        ? null
        : Math.max(0, parseInt(edit.stockCount.replace(/\D/g, ""), 10) || 0);

    const nextMeta: ProductMetaMap = {
      ...productMeta,
      ...(savedId
        ? {
            [savedId]: {
              category: edit.category.trim() || undefined,
              stockCount: parsedStock,
              imageUrl: edit.imageUrl.trim() || undefined,
            },
          }
        : {}),
    };
    setProductMeta(nextMeta);

    const { data: latestProducts } = await supabase
      .from("products")
      .select("*")
      .order("created_at");

    setEdit(null);
    qc.invalidateQueries({ queryKey: ["products"] });
    qc.invalidateQueries({ queryKey: ["dashboard"] });

    await syncSnapshot({
      nextMeta,
      nextProducts: latestProducts ?? products,
    });
    say("Product saved");
  }

  async function del(id: string) {
    const { error } = await supabase.from("products").delete().eq("id", id);
    if (error) {
      say(error.message);
      return;
    }
    const nextMeta = { ...productMeta };
    delete nextMeta[id];
    setProductMeta(nextMeta);
    const remaining = products.filter((p) => p.id !== id);
    qc.invalidateQueries({ queryKey: ["products"] });
    await syncSnapshot({ nextMeta, nextProducts: remaining });
    say("Product removed");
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

  function copyShopLink() {
    const url = `${window.location.origin}/shop/${effectiveSlug}`;
    navigator.clipboard.writeText(url).then(() => {
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2000);
    });
  }

  return (
    <AppShell
      title="Website"
      intro="Manage your product catalog, publish your public storefront link, and build custom storefront sections with AI."
    >
      {toast && (
        <p
          role="status"
          style={{
            marginBottom: 18,
            background: "#0E1B16",
            color: "#fff",
            borderRadius: 10,
            padding: "12px 16px",
          }}
        >
          {toast}
        </p>
      )}

      {mineData?.envStatus?.storagePersistent === false && (
        <p
          role="alert"
          style={{
            marginBottom: 18,
            background: "#FFF1D6",
            color: "#7A4A00",
            border: "1px solid #F4B63F",
            borderRadius: 10,
            padding: "12px 16px",
            fontSize: 14,
            fontWeight: 500,
          }}
        >
          Add <code>SUPABASE_SERVICE_ROLE_KEY</code> in your Vercel Environment Variables and
          redeploy so your published storefront and products persist publicly.
        </p>
      )}

      {/* Storefront Live Bar */}
      <section
        className="card"
        style={{
          padding: "18px 20px",
          marginBottom: 18,
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 14,
        }}
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <h2 style={{ fontSize: 18 }}>Public storefront</h2>
            <span className={profile?.site_published ? "tag" : "tag tag-warn"}>
              {profile?.site_published ? "Live" : "Draft"}
            </span>
          </div>
          <p className="muted" style={{ fontSize: 14 }}>
            Shareable link:{" "}
            <span style={{ color: "#0E1B16", fontWeight: 600 }}>/shop/{effectiveSlug}</span>
          </p>
        </div>

        <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={copyShopLink}
            style={{ gap: 8 }}
          >
            {copiedLink ? <Check size={16} /> : <Copy size={16} />}
            <span>{copiedLink ? "Copied link" : "Copy link"}</span>
          </button>
          <Link
            to="/shop/$slug"
            params={{ slug: effectiveSlug }}
            className="btn btn-primary btn-sm"
            style={{ gap: 8 }}
          >
            <span>Open live shop</span>
            <ExternalLink size={16} />
          </Link>
        </div>
      </section>

      {/* Products + Shop Page Details */}
      <div className="row" style={{ alignItems: "flex-start", gap: 18 }}>
        <section className="card" style={{ flex: "2 1 460px", overflow: "hidden" }}>
          <div
            style={{
              padding: "16px 18px",
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              gap: 12,
              flexWrap: "wrap",
            }}
          >
            <h2 style={{ fontSize: 18 }}>Products ({products.length})</h2>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() =>
                setEdit({
                  name: "",
                  price: "",
                  description: "",
                  visible: true,
                  category: "",
                  stockCount: "",
                  imageUrl: "",
                })
              }
            >
              Add product
            </button>
          </div>
          {productsLoading ? (
            <Empty>Loading…</Empty>
          ) : products.length === 0 ? (
            <Empty>No products yet. Add your first one so shoppers can order online.</Empty>
          ) : (
            <div style={{ overflowX: "auto" }}>
              <table>
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Price</th>
                    <th>Stock</th>
                    <th>On site</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {products.map((p) => {
                    const meta = productMeta[p.id];
                    return (
                      <tr key={p.id}>
                        <td>
                          <b>{p.name}</b>
                          {meta?.category && (
                            <span className="muted" style={{ fontSize: 12, marginLeft: 8 }}>
                              · {meta.category}
                            </span>
                          )}
                          {p.description && (
                            <p className="muted" style={{ fontSize: 13, marginTop: 2 }}>
                              {p.description}
                            </p>
                          )}
                        </td>
                        <td style={{ fontVariantNumeric: "tabular-nums" }}>{naira(p.price)}</td>
                        <td style={{ fontVariantNumeric: "tabular-nums" }}>
                          {typeof meta?.stockCount === "number" ? meta.stockCount : "—"}
                        </td>
                        <td>{p.visible ? "Shown" : "Hidden"}</td>
                        <td style={{ whiteSpace: "nowrap", textAlign: "right" }}>
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            onClick={() =>
                              setEdit({
                                id: p.id,
                                name: p.name,
                                price: String(p.price),
                                description: p.description,
                                visible: p.visible,
                                category: meta?.category || "",
                                stockCount:
                                  typeof meta?.stockCount === "number"
                                    ? String(meta.stockCount)
                                    : "",
                                imageUrl: meta?.imageUrl || "",
                              })
                            }
                          >
                            Edit
                          </button>{" "}
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            onClick={() => del(p.id)}
                          >
                            Remove
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section
          className="card"
          style={{
            flex: "1 1 320px",
            padding: 20,
            display: "flex",
            flexDirection: "column",
            gap: 12,
          }}
        >
          <h2 style={{ fontSize: 18 }}>Shop page</h2>
          <label
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 6,
              fontSize: 14,
              fontWeight: 500,
            }}
          >
            <span>Shop link slug (/shop/…)</span>
            <input
              className="field"
              value={slug}
              onChange={(e) => setSlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "-"))}
              placeholder="zuri-essentials"
            />
          </label>
          <label
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 6,
              fontSize: 14,
              fontWeight: 500,
            }}
          >
            <span>Headline</span>
            <input
              className="field"
              value={headline}
              onChange={(e) => setHeadline(e.target.value)}
              placeholder={profile?.business_name || ""}
            />
          </label>
          <label
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 6,
              fontSize: 14,
              fontWeight: 500,
            }}
          >
            <span>About your business</span>
            <textarea
              className="field"
              value={about}
              onChange={(e) => setAbout(e.target.value)}
              placeholder="Tell shoppers what you sell, where you deliver, and why they can trust you."
            />
          </label>
          <label
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 6,
              fontSize: 14,
              fontWeight: 500,
            }}
          >
            <span>Delivery & pickup note (optional)</span>
            <input
              className="field"
              value={deliveryNote}
              onChange={(e) => setDeliveryNote(e.target.value)}
              placeholder="e.g. Same-day Lagos delivery on orders before 2pm"
            />
          </label>
          <label
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 6,
              fontSize: 14,
              fontWeight: 500,
            }}
          >
            <span>Custom domain (optional)</span>
            <input
              className="field"
              value={domain}
              onChange={(e) => setDomain(e.target.value)}
              placeholder="myshop.com"
            />
          </label>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 10, marginTop: 4 }}>
            <button
              type="button"
              disabled={savingSite}
              className="btn btn-primary btn-sm"
              onClick={() =>
                saveSite(
                  {
                    site_headline: headline,
                    site_about: about,
                    site_domain: domain.trim().toLowerCase(),
                  },
                  "Shop details saved & synced",
                )
              }
            >
              {savingSite ? "Saving…" : "Save details"}
            </button>
            <button
              type="button"
              disabled={savingSite}
              className="btn btn-ghost btn-sm"
              onClick={() =>
                saveSite(
                  {
                    site_headline: headline,
                    site_about: about,
                    site_domain: domain.trim().toLowerCase(),
                    site_published: !profile?.site_published,
                  },
                  profile?.site_published ? "Storefront unpublished" : "Storefront is now live!",
                )
              }
            >
              {profile?.site_published ? "Unpublish" : "Publish storefront"}
            </button>
          </div>
        </section>
      </div>

      {/* AI Custom Section Builder Studio */}
      <section className="card" style={{ marginTop: 22, padding: 22 }}>
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            justifyContent: "space-between",
            alignItems: "flex-start",
            gap: 12,
            marginBottom: 16,
          }}
        >
          <div>
            <h2 style={{ fontSize: 20, display: "flex", alignItems: "center", gap: 8 }}>
              <Sparkles size={20} color="#0B7A5A" aria-hidden="true" />
              <span>AI Custom Section Builder</span>
            </h2>
            <p className="muted" style={{ fontSize: 14, marginTop: 4 }}>
              Describe any storefront section in plain English — delivery rates, promo banners,
              FAQs, or custom order forms — and publish it straight to your shop page.
            </p>
          </div>
        </div>

        <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 12 }}>
          {STARTER_PROMPTS.map((starter) => (
            <button
              key={starter.label}
              type="button"
              className="tabbtn"
              onClick={() => {
                setAiPrompt(starter.prompt);
                setAiError("");
              }}
            >
              {starter.label}
            </button>
          ))}
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <textarea
            className="field"
            aria-label="Describe the storefront section you want to build"
            value={aiPrompt}
            onChange={(e) => setAiPrompt(e.target.value)}
            placeholder="Example: Add a Lagos and Nationwide delivery fee table with dispatch cut-off times..."
          />
          {aiError && (
            <p role="alert" style={{ color: "#B42318", fontSize: 14, fontWeight: 500 }}>
              {aiError}
            </p>
          )}
          <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center" }}>
            <button
              type="button"
              disabled={generating}
              className="btn btn-primary btn-sm"
              onClick={handleGenerateSection}
              style={{ gap: 8 }}
            >
              <Sparkles size={16} />
              <span>{generating ? "Generating section…" : "Generate section"}</span>
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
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
              Add blank section
            </button>
          </div>
        </div>

        {draftSection && (
          <div
            style={{
              marginTop: 20,
              padding: 18,
              borderRadius: 12,
              border: "1.5px solid #0B7A5A",
              background: "#F7FBF9",
            }}
          >
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                justifyContent: "space-between",
                alignItems: "center",
                gap: 12,
                marginBottom: 14,
              }}
            >
              <div>
                <p
                  style={{
                    fontSize: 12,
                    fontWeight: 700,
                    color: "#0B7A5A",
                    textTransform: "uppercase",
                  }}
                >
                  AI Draft · {SECTION_TYPE_LABELS[draftSection.type]}
                </p>
                <p style={{ fontSize: 15, fontWeight: 600 }}>{draftSection.title}</p>
              </div>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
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
                  className="btn btn-primary btn-sm"
                  onClick={addDraftToStorefront}
                  style={{ gap: 6 }}
                >
                  <Plus size={16} />
                  <span>Add to Storefront</span>
                </button>
              </div>
            </div>
            <StorefrontSections sections={[draftSection]} previewMode />
          </div>
        )}

        {/* Saved Sections List & Live Preview */}
        <div style={{ marginTop: 24, borderTop: "1px solid #E5ECE8", paddingTop: 20 }}>
          <h3 style={{ fontSize: 17, marginBottom: 12 }}>
            Active storefront sections ({sections.length})
          </h3>
          {sections.length === 0 ? (
            <p className="muted" style={{ fontSize: 14 }}>
              No custom sections added yet. Use the AI prompt builder above to add delivery guides,
              promo banners, FAQs, or custom order forms.
            </p>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
              {sections.map((sec, idx) => (
                <div
                  key={sec.id}
                  style={{
                    border: "1px solid #DCE6E0",
                    borderRadius: 12,
                    padding: 16,
                    background: sec.visible ? "#fff" : "#F8FAF9",
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      flexWrap: "wrap",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: 10,
                      marginBottom: sec.visible ? 14 : 0,
                    }}
                  >
                    <div>
                      <span className="muted" style={{ fontSize: 12, fontWeight: 600 }}>
                        {SECTION_TYPE_LABELS[sec.type]} · {sec.visible ? "Visible" : "Hidden"}
                      </span>
                      <p style={{ fontWeight: 700, fontSize: 16 }}>{sec.title}</p>
                    </div>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        aria-label="Move section up"
                        disabled={idx === 0}
                        onClick={() => moveSection(idx, -1)}
                      >
                        <ArrowUp size={15} />
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        aria-label="Move section down"
                        disabled={idx === sections.length - 1}
                        onClick={() => moveSection(idx, 1)}
                      >
                        <ArrowDown size={15} />
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => setEditingSection(sec)}
                        style={{ gap: 6 }}
                      >
                        <Pencil size={14} />
                        <span>Edit</span>
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => toggleSectionVisibility(sec.id)}
                        style={{ gap: 6 }}
                      >
                        {sec.visible ? <EyeOff size={14} /> : <Eye size={14} />}
                        <span>{sec.visible ? "Hide" : "Show"}</span>
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        aria-label="Delete section"
                        onClick={() => deleteSection(sec.id)}
                      >
                        <Trash2 size={14} />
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

      {/* Product Modal */}
      {edit && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 50,
            background: "rgba(14,27,22,0.45)",
            display: "flex",
            justifyContent: "center",
            alignItems: "flex-start",
            padding: "40px 16px",
            overflowY: "auto",
          }}
          onClick={() => setEdit(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={edit.id ? "Edit product" : "New product"}
            onClick={(e) => e.stopPropagation()}
            style={{
              width: 500,
              maxWidth: "100%",
              background: "#fff",
              borderRadius: 16,
              padding: 28,
              display: "flex",
              flexDirection: "column",
              gap: 14,
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <h2 style={{ fontSize: 22 }}>{edit.id ? "Edit product" : "New product"}</h2>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEdit(null)}>
                Close
              </button>
            </div>
            <label>
              Name
              <input
                className="field"
                value={edit.name}
                onChange={(e) => setEdit({ ...edit, name: e.target.value })}
                placeholder="e.g. Organic Shea Body Butter"
              />
            </label>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
              <label>
                Price (₦)
                <input
                  className="field"
                  inputMode="numeric"
                  value={edit.price}
                  onChange={(e) => setEdit({ ...edit, price: e.target.value })}
                  placeholder="8500"
                />
              </label>
              <label>
                Stock count (optional)
                <input
                  className="field"
                  inputMode="numeric"
                  value={edit.stockCount}
                  onChange={(e) => setEdit({ ...edit, stockCount: e.target.value })}
                  placeholder="e.g. 20"
                />
              </label>
            </div>
            <label>
              Category (optional)
              <input
                className="field"
                value={edit.category}
                onChange={(e) => setEdit({ ...edit, category: e.target.value })}
                placeholder="e.g. Skincare, Home, Bags"
              />
            </label>
            <label>
              Image URL (optional)
              <input
                className="field"
                value={edit.imageUrl}
                onChange={(e) => setEdit({ ...edit, imageUrl: e.target.value })}
                placeholder="https://..."
              />
            </label>
            <label>
              Description
              <textarea
                className="field"
                value={edit.description}
                onChange={(e) => setEdit({ ...edit, description: e.target.value })}
              />
            </label>
            <label style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <input
                type="checkbox"
                checked={edit.visible}
                onChange={(e) => setEdit({ ...edit, visible: e.target.checked })}
              />
              Show on my storefront
            </label>
            <button type="button" className="btn btn-primary" onClick={saveProduct}>
              Save product
            </button>
          </div>
        </div>
      )}

      {/* Simple Section Title / Copy Editor Modal */}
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
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 50,
        background: "rgba(14,27,22,0.45)",
        display: "flex",
        justifyContent: "center",
        alignItems: "flex-start",
        padding: "40px 16px",
        overflowY: "auto",
      }}
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Edit storefront section"
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 560,
          maxWidth: "100%",
          background: "#fff",
          borderRadius: 16,
          padding: 28,
          display: "flex",
          flexDirection: "column",
          gap: 14,
        }}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <h2 style={{ fontSize: 20 }}>Edit {SECTION_TYPE_LABELS[section.type]}</h2>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>
            Close
          </button>
        </div>
        <label>
          Section title
          <input className="field" value={title} onChange={(e) => setTitle(e.target.value)} />
        </label>
        <label>
          Section content
          <textarea
            className="field"
            style={{ minHeight: 220, fontFamily: "monospace", fontSize: 13 }}
            value={jsonText}
            onChange={(e) => setJsonText(e.target.value)}
          />
        </label>
        {err && (
          <p role="alert" style={{ color: "#B42318", fontSize: 14 }}>
            {err}
          </p>
        )}
        <button type="button" className="btn btn-primary" onClick={handleSave}>
          Save section changes
        </button>
      </div>
    </div>
  );
}
