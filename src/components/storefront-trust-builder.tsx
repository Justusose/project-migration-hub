import { useState } from "react";
import {
  Award,
  Building2,
  Camera,
  Check,
  CreditCard,
  ImagePlus,
  PackageCheck,
  Plus,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Trash2,
  Truck,
  X,
} from "lucide-react";
import { ResilientImage } from "@/components/resilient-image";
import { compressProductPhoto } from "@/lib/media-compression";
import { uploadCatalogMedia } from "@/lib/storefront-sync";
import {
  getTrustModuleCompletion,
  isSafeHttpOrLocalUrl,
  type StorefrontFaqItem,
  type StorefrontTrustConfig,
  type StorefrontTrustModuleKey,
  type StorefrontTrustTestimonial,
} from "@/lib/storefront-types";

export interface BusinessTrustContext {
  businessName: string;
  city: string;
  phone: string;
  email: string;
  bankName: string;
  accountName: string;
  reviewCount?: number | undefined;
  averageRating?: number | null | undefined;
}

interface ModuleMeta {
  number: string;
  key: StorefrontTrustModuleKey;
  title: string;
  shortTitle: string;
  placement: string;
  icon: typeof Building2;
}

const TRUST_MODULES: ModuleMeta[] = [
  {
    number: "01",
    key: "identity",
    title: "Business Identity, Brand Story & Support",
    shortTitle: "Identity & Story",
    placement: "Shown in Brand Story, Store Footer, Pickup Checkout & Product Pages",
    icon: Building2,
  },
  {
    number: "02",
    key: "returnsPolicy",
    title: "Returns, Refunds & Buyer Protection",
    shortTitle: "Returns & Refunds",
    placement: "Shown on Landing Page & directly below Product Buy buttons",
    icon: ShieldCheck,
  },
  {
    number: "03",
    key: "dispatchPolicy",
    title: "Delivery, Pickup & Dispatch Rules",
    shortTitle: "Dispatch & Packaging",
    placement: "Shown beside Delivery Rates on Landing Page & Product Estimator",
    icon: Truck,
  },
  {
    number: "04",
    key: "paymentTrust",
    title: "Payment Transparency & Receipts",
    shortTitle: "Payment Trust",
    placement: "Shown inside Bag Checkout Drawer & Store Guarantees",
    icon: CreditCard,
  },
  {
    number: "05",
    key: "productProof",
    title: "Product-Level Proof, Sizing & Lead Time",
    shortTitle: "Product Proof",
    placement: "Shown on Product Pages (authenticity, sizing, care & pre-order lead time)",
    icon: PackageCheck,
  },
  {
    number: "06",
    key: "trackRecordAndFaq",
    title: "Track Record, Testimonials & Store FAQs",
    shortTitle: "Proof & FAQs",
    placement: "Shown in Track Record Strip, Photo Proof Gallery & FAQ Accordion",
    icon: Award,
  },
];

export function StorefrontTrustBuilder({
  trust,
  onChange,
  onSaveModule,
  saving,
  dirty = false,
  businessContext,
}: {
  trust: StorefrontTrustConfig;
  onChange: (next: StorefrontTrustConfig) => void;
  onSaveModule: (next: StorefrontTrustConfig, message: string) => Promise<void>;
  saving: boolean;
  dirty?: boolean;
  businessContext: BusinessTrustContext;
}) {
  const [activeKey, setActiveKey] = useState<StorefrontTrustModuleKey>("identity");
  const [guardError, setGuardError] = useState("");
  const [uploadingTarget, setUploadingTarget] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState("");

  const completion = getTrustModuleCompletion(trust);
  const activeMeta = TRUST_MODULES.find((m) => m.key === activeKey) ?? TRUST_MODULES[0]!;
  const activeStatus = completion[activeKey];

  function updateSection<K extends StorefrontTrustModuleKey>(
    key: K,
    patch: Partial<StorefrontTrustConfig[K]>,
  ) {
    setGuardError("");
    const nextSection = { ...trust[key], ...patch };
    const nextTrust: StorefrontTrustConfig = {
      ...trust,
      [key]: nextSection,
    };
    const nextComp = getTrustModuleCompletion(nextTrust);
    if (!nextComp[key].isComplete && nextSection.approved) {
      nextTrust[key] = { ...nextSection, approved: false };
    }
    onChange(nextTrust);
  }

  async function handleToggleApprove(key: StorefrontTrustModuleKey) {
    setGuardError("");
    const currentStatus = completion[key];
    const nextApproved = !trust[key].approved;

    if (nextApproved && !currentStatus.isComplete) {
      setGuardError(
        "Fill in at least one detail below (or click 'Use starter template') before approving this section to appear live.",
      );
      return;
    }

    const nextTrust: StorefrontTrustConfig = {
      ...trust,
      [key]: {
        ...trust[key],
        approved: nextApproved,
      },
    };
    onChange(nextTrust);
    await onSaveModule(
      nextTrust,
      nextApproved
        ? `${activeMeta.shortTitle} is now approved and live on your storefront`
        : `${activeMeta.shortTitle} hidden from your public storefront`,
    );
  }

  async function handleImageUpload(
    target: string,
    file: File | undefined,
    label: string,
    buildNextTrust: (url: string) => StorefrontTrustConfig,
    saveMessage: string,
  ) {
    if (!file) return;
    setUploadError("");
    setUploadingTarget(target);
    try {
      const compressed = await compressProductPhoto(file);
      const res = await uploadCatalogMedia({
        kind: "image",
        mimeType: compressed.mimeType,
        base64Data: compressed.base64Data,
        label,
      });
      if (res.error || !res.item?.url) {
        setUploadError(res.error || "Could not upload image. Please try another photo.");
        return;
      }
      const nextTrust = buildNextTrust(res.item.url);
      onChange(nextTrust);
      await onSaveModule(nextTrust, saveMessage);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : "Could not process selected photo.");
    } finally {
      setUploadingTarget(null);
    }
  }

  function applyStarterTemplate(key: StorefrontTrustModuleKey) {
    setGuardError("");
    const city = businessContext.city || "Lagos";
    const biz = businessContext.businessName || "our store";

    if (key === "identity") {
      updateSection("identity", {
        physicalAddress:
          trust.identity.physicalAddress || `Showroom / Dispatch Hub, ${city}, Nigeria`,
        pickupHours: trust.identity.pickupHours || "Mon–Sat, 9:00 AM – 6:00 PM",
        registrationLabel: trust.identity.registrationLabel || "CAC Registered Business",
        operatingSince: trust.identity.operatingSince || "Since 2022",
        supportPhone: trust.identity.supportPhone || businessContext.phone || "",
        supportEmail: trust.identity.supportEmail || businessContext.email || "",
        responseTime: trust.identity.responseTime || "Replies under 15 mins on WhatsApp",
        brandStory:
          trust.identity.brandStory ||
          `${biz} started in ${city} with one promise: honest pricing, carefully inspected stock, and direct WhatsApp care from order to delivery.`,
      });
      return;
    }

    if (key === "returnsPolicy") {
      updateSection("returnsPolicy", {
        returnWindow: trust.returnsPolicy.returnWindow || "48-hour exchange for unused items",
        refundTimeline: trust.returnsPolicy.refundTimeline || "Refunds processed within 24–48 hrs",
        damagedItemGuarantee:
          trust.returnsPolicy.damagedItemGuarantee ||
          "Wrong or damaged item on arrival? Send an unboxing photo within 24 hours for free replacement or refund.",
        cancellationPolicy:
          trust.returnsPolicy.cancellationPolicy ||
          "Free cancellation any time before dispatch rider picks up your parcel.",
      });
      return;
    }

    if (key === "dispatchPolicy") {
      updateSection("dispatchPolicy", {
        orderCutoff:
          trust.dispatchPolicy.orderCutoff ||
          `Same-day ${city} dispatch for orders paid before 2:00 PM`,
        dispatchPartners:
          trust.dispatchPolicy.dispatchPartners ||
          "Verified dispatch riders (City) · DHL / GIGL / Park Waybill (Nationwide)",
        paymentTerms:
          trust.dispatchPolicy.paymentTerms ||
          "Prepayment via Paystack or verified bank transfer confirms dispatch",
        packagingStandard:
          trust.dispatchPolicy.packagingStandard ||
          "Sealed, tamper-evident protective packaging inspected before dispatch",
      });
      return;
    }

    if (key === "paymentTrust") {
      updateSection("paymentTrust", {
        verifiedAccountName:
          trust.paymentTrust.verifiedAccountName || businessContext.accountName || biz,
        bankName:
          trust.paymentTrust.bankName || businessContext.bankName || "Paystack / Verified Bank",
        receiptGuarantee:
          trust.paymentTrust.receiptGuarantee ||
          "Official digital invoice & payment receipt issued immediately after checkout",
        noHiddenFeesNote:
          trust.paymentTrust.noHiddenFeesNote ||
          "Zero hidden charges — item total + delivery fee shown at checkout is final.",
      });
      return;
    }

    if (key === "productProof") {
      updateSection("productProof", {
        authenticityGuarantee:
          trust.productProof.authenticityGuarantee ||
          `100% authentic, quality-checked items curated and packed directly by ${biz}.`,
        sizeAndUsageGuide:
          trust.productProof.sizeAndUsageGuide ||
          "Not sure about sizing, measurements, or variant fit? Message us on WhatsApp for real tape measurements before paying.",
        storageAndCareNote:
          trust.productProof.storageAndCareNote ||
          "Store in a cool, dry place away from direct heat; follow care instructions inside every parcel.",
        preOrderLeadTime:
          trust.productProof.preOrderLeadTime ||
          "In-stock items dispatch immediately; made-to-order / custom requests take 2–4 working days.",
      });
      return;
    }

    updateSection("trackRecordAndFaq", {
      ordersFulfilledLabel:
        trust.trackRecordAndFaq.ordersFulfilledLabel || "500+ verified orders delivered",
      faqs:
        trust.trackRecordAndFaq.faqs.length > 0
          ? trust.trackRecordAndFaq.faqs
          : [
              {
                id: `faq_${Math.random().toString(36).slice(2, 8)}`,
                question: "How fast will I receive my order?",
                answer: `Orders placed before 2:00 PM within ${city} ship same day. Nationwide deliveries take 2–4 working days depending on your state.`,
              },
              {
                id: `faq_${Math.random().toString(36).slice(2, 8)}`,
                question: "Can I verify availability or place bulk orders?",
                answer:
                  "Yes. You can pay securely with Paystack (card, transfer, USSD) or send your bag directly to our WhatsApp for bulk quotes.",
              },
            ],
    });
  }

  function clearSection(key: StorefrontTrustModuleKey) {
    setGuardError("");
    const emptyMap: Record<
      StorefrontTrustModuleKey,
      StorefrontTrustConfig[StorefrontTrustModuleKey]
    > = {
      identity: {
        physicalAddress: "",
        pickupHours: "",
        registrationLabel: "",
        operatingSince: "",
        supportPhone: "",
        supportEmail: "",
        responseTime: "",
        instagramHandle: "",
        facebookHandle: "",
        tiktokHandle: "",
        brandStory: "",
        founderPhotoUrl: "",
        approved: false,
      },
      returnsPolicy: {
        returnWindow: "",
        refundTimeline: "",
        damagedItemGuarantee: "",
        cancellationPolicy: "",
        approved: false,
      },
      dispatchPolicy: {
        orderCutoff: "",
        dispatchPartners: "",
        paymentTerms: "",
        packagingStandard: "",
        approved: false,
      },
      paymentTrust: {
        verifiedAccountName: "",
        bankName: "",
        receiptGuarantee: "",
        noHiddenFeesNote: "",
        approved: false,
      },
      productProof: {
        authenticityGuarantee: "",
        sizeAndUsageGuide: "",
        storageAndCareNote: "",
        preOrderLeadTime: "",
        approved: false,
      },
      trackRecordAndFaq: {
        ordersFulfilledLabel: "",
        authenticityGuarantee: "",
        careAndSizingNote: "",
        faqs: [],
        testimonials: [],
        approved: false,
      },
    };

    const nextTrust: StorefrontTrustConfig = {
      ...trust,
      [key]: emptyMap[key],
    };
    onChange(nextTrust);
    void onSaveModule(nextTrust, `${activeMeta.shortTitle} cleared and removed from storefront`);
  }

  function addFaqRow() {
    const nextFaqs: StorefrontFaqItem[] = [
      ...trust.trackRecordAndFaq.faqs,
      {
        id: `faq_${Math.random().toString(36).slice(2, 8)}`,
        question: "",
        answer: "",
      },
    ];
    updateSection("trackRecordAndFaq", { faqs: nextFaqs });
  }

  function updateFaqRow(id: string, patch: Partial<StorefrontFaqItem>) {
    const nextFaqs = trust.trackRecordAndFaq.faqs.map((item) =>
      item.id === id ? { ...item, ...patch } : item,
    );
    updateSection("trackRecordAndFaq", { faqs: nextFaqs });
  }

  function removeFaqRow(id: string) {
    const nextFaqs = trust.trackRecordAndFaq.faqs.filter((item) => item.id !== id);
    updateSection("trackRecordAndFaq", { faqs: nextFaqs });
  }

  function addTestimonialRow() {
    const nextTestimonials: StorefrontTrustTestimonial[] = [
      ...trust.trackRecordAndFaq.testimonials,
      {
        id: `testi_${Math.random().toString(36).slice(2, 8)}`,
        customerName: "",
        quote: "",
        caption: "WhatsApp customer feedback",
        mediaUrl: "",
      },
    ];
    updateSection("trackRecordAndFaq", { testimonials: nextTestimonials });
  }

  function updateTestimonialRow(id: string, patch: Partial<StorefrontTrustTestimonial>) {
    const nextTestimonials = trust.trackRecordAndFaq.testimonials.map((item) =>
      item.id === id ? { ...item, ...patch } : item,
    );
    updateSection("trackRecordAndFaq", { testimonials: nextTestimonials });
  }

  function removeTestimonialRow(id: string) {
    const nextTestimonials = trust.trackRecordAndFaq.testimonials.filter((item) => item.id !== id);
    updateSection("trackRecordAndFaq", { testimonials: nextTestimonials });
  }

  return (
    <div className="space-y-5">
      {/* Progress & Strict Live-Gating Explainer */}
      <div className="flex flex-col gap-3 rounded-xl border border-[#E5E2F5] bg-white p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="text-base font-bold text-[#16132B] sm:text-lg">
              Customer Trust &amp; Verification Sections
            </h2>
            <span className="text-xs font-semibold text-[#6039F5] tabular-nums">
              {completion.liveCount} of {completion.totalModules} live on storefront
            </span>
          </div>
          <p className="mt-1 text-xs text-[#524E6E] sm:text-sm">
            Sections stay completely hidden from shoppers until you fill them out and switch on{" "}
            <strong className="font-semibold text-[#16132B]">Approve to show live</strong>.
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-2.5 tabular-nums">
          <div className="h-2 w-28 overflow-hidden rounded-full bg-[#E5E2F5]">
            <div
              className="h-full rounded-full bg-[#6039F5] transition-all duration-300"
              style={{ width: `${(completion.liveCount / completion.totalModules) * 100}%` }}
            />
          </div>
          <span className="text-xs font-bold text-[#16132B]">
            {completion.liveCount}/{completion.totalModules}
          </span>
        </div>
      </div>

      {/* Master-Detail Responsive Layout */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12 lg:items-start">
        {/* Left Navigation Cards */}
        <div
          role="tablist"
          aria-label="Storefront trust sections"
          className="flex gap-2 overflow-x-auto pb-1 lg:col-span-4 lg:flex-col lg:overflow-visible lg:pb-0 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {TRUST_MODULES.map((mod) => {
            const st = completion[mod.key];
            const isSelected = activeKey === mod.key;
            const Icon = mod.icon;
            return (
              <button
                key={mod.key}
                type="button"
                role="tab"
                aria-selected={isSelected}
                onClick={() => {
                  setActiveKey(mod.key);
                  setGuardError("");
                  setUploadError("");
                }}
                className={`flex min-w-[208px] shrink-0 cursor-pointer items-start gap-3 rounded-xl border p-3.5 text-left transition-colors lg:min-w-0 lg:w-full ${
                  isSelected
                    ? "border-[#6039F5] bg-white shadow-sm ring-1 ring-[#6039F5]"
                    : "border-[#E5E2F5] bg-white/85 hover:border-[#7A7499] hover:bg-white"
                }`}
              >
                <div
                  className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${
                    st.isLive
                      ? "bg-[#F2EEFE] text-[#4C26DC]"
                      : isSelected
                        ? "bg-[#F2EEFE] text-[#16132B]"
                        : "bg-[#F7F6FC] text-[#53605A]"
                  }`}
                >
                  <Icon className="h-4 w-4" aria-hidden="true" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <p className="truncate text-sm font-bold text-[#16132B]">{mod.shortTitle}</p>
                    <span className="shrink-0 text-[11px] font-semibold text-[#6B7B74] tabular-nums">
                      {mod.number}
                    </span>
                  </div>
                  <p
                    className={`mt-0.5 text-xs font-semibold ${
                      st.isLive
                        ? "text-[#6039F5]"
                        : st.isComplete
                          ? "text-[#7A4A00]"
                          : "text-[#6B7B74]"
                    }`}
                  >
                    {st.isLive
                      ? `Live · ${st.filledCount}/${st.totalFields} set`
                      : st.isComplete
                        ? `Draft · ${st.filledCount}/${st.totalFields} filled`
                        : "Empty · Hidden"}
                  </p>
                </div>
              </button>
            );
          })}
        </div>

        {/* Right Module Editor Panel */}
        <section
          role="tabpanel"
          aria-label={activeMeta.title}
          className="rounded-xl border border-[#E5E2F5] bg-white p-4 sm:p-6 lg:col-span-8"
        >
          {/* Module Header + Template Tools */}
          <div className="flex flex-col gap-3 border-b border-[#F2EEFE] pb-4 sm:flex-row sm:items-start sm:justify-between">
            <div className="space-y-1">
              <p className="text-[11px] font-bold uppercase tracking-wider text-[#6039F5]">
                Section {activeMeta.number} of 06
              </p>
              <h3 className="text-base font-bold text-[#16132B] sm:text-lg">{activeMeta.title}</h3>
              <p className="text-xs text-[#524E6E]">{activeMeta.placement}</p>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {activeKey === "identity" && (businessContext.phone || businessContext.email) && (
                <button
                  type="button"
                  onClick={() =>
                    updateSection("identity", {
                      supportPhone: trust.identity.supportPhone || businessContext.phone || "",
                      supportEmail: trust.identity.supportEmail || businessContext.email || "",
                    })
                  }
                  className="btn btn-ghost btn-sm text-xs whitespace-nowrap"
                >
                  Pull from profile
                </button>
              )}

              {activeKey === "paymentTrust" &&
                (businessContext.accountName || businessContext.bankName) && (
                  <button
                    type="button"
                    onClick={() =>
                      updateSection("paymentTrust", {
                        verifiedAccountName:
                          businessContext.accountName || trust.paymentTrust.verifiedAccountName,
                        bankName: businessContext.bankName || trust.paymentTrust.bankName,
                      })
                    }
                    className="btn btn-ghost btn-sm text-xs whitespace-nowrap"
                  >
                    Pull bank from Settings
                  </button>
                )}

              <button
                type="button"
                onClick={() => applyStarterTemplate(activeKey)}
                className="btn btn-ghost btn-sm gap-1.5 text-xs whitespace-nowrap"
              >
                <Sparkles className="h-3.5 w-3.5 text-[#6039F5]" aria-hidden="true" />
                <span>Use starter template</span>
              </button>
            </div>
          </div>

          {/* Explicit Approval Bar */}
          <div
            className={`mt-4 flex flex-col gap-3 rounded-xl border p-3.5 sm:flex-row sm:items-center sm:justify-between ${
              activeStatus.isLive
                ? "border-[#C6C0DE] bg-[#EEF7F3]"
                : "border-[#E5E2F5] bg-[#F7F6FC]"
            }`}
          >
            <div>
              <p className="text-sm font-bold text-[#16132B]">
                {activeStatus.isLive
                  ? "Approved & live on your official storefront"
                  : activeStatus.isComplete
                    ? "Ready to publish — approve to show live"
                    : "Fill at least 1 detail below before approving"}
              </p>
              <p className="mt-0.5 text-xs text-[#524E6E]">
                {activeStatus.isLive
                  ? "Shoppers can see completed fields from this section right now. Unapproved or blank items stay hidden."
                  : "Blank or unapproved sections never appear on your public storefront."}
              </p>
            </div>

            <button
              type="button"
              role="switch"
              aria-checked={activeStatus.isLive}
              disabled={saving}
              onClick={() => void handleToggleApprove(activeKey)}
              className={`inline-flex min-h-[44px] shrink-0 cursor-pointer items-center gap-2.5 rounded-lg border px-3.5 text-xs font-bold transition-colors whitespace-nowrap ${
                activeStatus.isLive
                  ? "border-[#6039F5] bg-[#6039F5] text-white hover:bg-[#4C26DC]"
                  : "border-[#7A7499] bg-white text-[#16132B] hover:border-[#6039F5]"
              }`}
            >
              <span
                className={`inline-flex h-5 w-9 items-center rounded-full p-0.5 transition-colors ${
                  activeStatus.isLive ? "bg-white/25 justify-end" : "bg-[#E5E2F5] justify-start"
                }`}
              >
                <span className="h-4 w-4 rounded-full bg-white shadow-sm" />
              </span>
              <span>{activeStatus.isLive ? "Approved · Live" : "Approve to show live"}</span>
            </button>
          </div>

          {(guardError || uploadError) && (
            <p
              role="alert"
              className="mt-3 rounded-lg border border-[#F3C6C2] bg-[#FEF3F2] px-3.5 py-2.5 text-xs font-semibold text-[#B42318]"
            >
              {guardError || uploadError}
            </p>
          )}

          {/* Module Fields */}
          <div className="mt-5 space-y-4">
            {activeKey === "identity" && (
              <div className="space-y-4">
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <label className="block space-y-1.5 text-xs font-semibold text-[#16132B] sm:col-span-2">
                    <span>Physical shop or pickup address</span>
                    <input
                      value={trust.identity.physicalAddress}
                      onChange={(e) =>
                        updateSection("identity", { physicalAddress: e.target.value })
                      }
                      placeholder="e.g. Suite 12, Admiralty Mall, Lekki Phase 1, Lagos"
                      className="field text-sm"
                    />
                  </label>

                  <label className="block space-y-1.5 text-xs font-semibold text-[#16132B]">
                    <span>Pickup &amp; walk-in hours</span>
                    <input
                      value={trust.identity.pickupHours}
                      onChange={(e) => updateSection("identity", { pickupHours: e.target.value })}
                      placeholder="e.g. Mon–Sat, 9:00 AM – 6:00 PM"
                      className="field text-sm"
                    />
                  </label>

                  <label className="block space-y-1.5 text-xs font-semibold text-[#16132B]">
                    <span>CAC / NAFDAC / SON registration</span>
                    <input
                      value={trust.identity.registrationLabel}
                      onChange={(e) =>
                        updateSection("identity", { registrationLabel: e.target.value })
                      }
                      placeholder="e.g. CAC Registered (RC 3489210)"
                      className="field text-sm"
                    />
                  </label>

                  <label className="block space-y-1.5 text-xs font-semibold text-[#16132B]">
                    <span>Operating since</span>
                    <input
                      value={trust.identity.operatingSince}
                      onChange={(e) =>
                        updateSection("identity", { operatingSince: e.target.value })
                      }
                      placeholder="e.g. Since 2021"
                      className="field text-sm"
                    />
                  </label>

                  <label className="block space-y-1.5 text-xs font-semibold text-[#16132B]">
                    <span>Support response promise</span>
                    <input
                      value={trust.identity.responseTime}
                      onChange={(e) => updateSection("identity", { responseTime: e.target.value })}
                      placeholder="e.g. Replies within 15 mins during business hours"
                      className="field text-sm"
                    />
                  </label>

                  <label className="block space-y-1.5 text-xs font-semibold text-[#16132B]">
                    <span>Customer support phone</span>
                    <input
                      type="tel"
                      value={trust.identity.supportPhone}
                      onChange={(e) => updateSection("identity", { supportPhone: e.target.value })}
                      placeholder="e.g. 0803 123 4567"
                      className="field text-sm"
                    />
                  </label>

                  <label className="block space-y-1.5 text-xs font-semibold text-[#16132B]">
                    <span>Support email</span>
                    <input
                      type="email"
                      value={trust.identity.supportEmail}
                      onChange={(e) => updateSection("identity", { supportEmail: e.target.value })}
                      placeholder="e.g. hello@yourbrand.com"
                      className="field text-sm"
                    />
                  </label>

                  <label className="block space-y-1.5 text-xs font-semibold text-[#16132B]">
                    <span>Instagram handle or link</span>
                    <input
                      value={trust.identity.instagramHandle}
                      onChange={(e) =>
                        updateSection("identity", { instagramHandle: e.target.value })
                      }
                      placeholder="@zuriessentials"
                      className="field text-sm"
                    />
                  </label>

                  <label className="block space-y-1.5 text-xs font-semibold text-[#16132B]">
                    <span>TikTok handle or link</span>
                    <input
                      value={trust.identity.tiktokHandle}
                      onChange={(e) => updateSection("identity", { tiktokHandle: e.target.value })}
                      placeholder="@zuriessentials"
                      className="field text-sm"
                    />
                  </label>

                  <label className="block space-y-1.5 text-xs font-semibold text-[#16132B] sm:col-span-2">
                    <span>Facebook page handle or URL</span>
                    <input
                      value={trust.identity.facebookHandle}
                      onChange={(e) =>
                        updateSection("identity", { facebookHandle: e.target.value })
                      }
                      placeholder="zuriessentialsng"
                      className="field text-sm"
                    />
                  </label>
                </div>

                {/* Brand Story & Founder/Workspace Photo */}
                <div className="grid grid-cols-1 gap-4 border-t border-[#F2EEFE] pt-4 sm:grid-cols-12">
                  <label className="block space-y-1.5 text-xs font-semibold text-[#16132B] sm:col-span-8">
                    <span>Brand story &amp; background</span>
                    <textarea
                      rows={4}
                      value={trust.identity.brandStory}
                      onChange={(e) => updateSection("identity", { brandStory: e.target.value })}
                      placeholder="Share who runs the store, how your products are sourced or crafted, and how long you've served buyers."
                      className="field text-sm"
                    />
                  </label>

                  <div className="space-y-2 sm:col-span-4">
                    <span className="block text-xs font-semibold text-[#16132B]">
                      Founder / team / workspace photo
                    </span>
                    {trust.identity.founderPhotoUrl &&
                    isSafeHttpOrLocalUrl(trust.identity.founderPhotoUrl) ? (
                      <div className="relative overflow-hidden rounded-xl border border-[#E5E2F5] bg-[#F7F6FC]">
                        <ResilientImage
                          src={trust.identity.founderPhotoUrl}
                          alt="Founder or workspace"
                          referrerPolicy="no-referrer"
                          className="h-32 w-full object-cover object-center"
                          fallback={
                            <div className="flex h-32 w-full flex-col items-center justify-center gap-1.5 bg-[#FEF3F2] px-3 text-center">
                              <Camera className="h-5 w-5 text-[#B42318]" aria-hidden="true" />
                              <span className="text-[11px] font-semibold text-[#B42318]">
                                Photo couldn&apos;t load — click Replace below
                              </span>
                            </div>
                          }
                        />
                        <div className="flex items-center justify-between gap-2 border-t border-[#E5E2F5] bg-white px-2.5 py-1.5">
                          <label className="cursor-pointer text-[11px] font-semibold text-[#6039F5] hover:underline">
                            {uploadingTarget === "founder" ? "Uploading…" : "Replace"}
                            <input
                              type="file"
                              accept="image/*"
                              disabled={uploadingTarget !== null}
                              className="sr-only"
                              onChange={(e) => {
                                const file = e.target.files?.[0];
                                e.target.value = "";
                                void handleImageUpload(
                                  "founder",
                                  file,
                                  "Founder photo",
                                  (url) => ({
                                    ...trust,
                                    identity: {
                                      ...trust.identity,
                                      founderPhotoUrl: url,
                                    },
                                  }),
                                  "Founder / workspace photo uploaded & saved",
                                );
                              }}
                            />
                          </label>
                          <button
                            type="button"
                            onClick={() => updateSection("identity", { founderPhotoUrl: "" })}
                            className="cursor-pointer text-[11px] font-semibold text-[#B42318] hover:underline"
                          >
                            Remove
                          </button>
                        </div>
                      </div>
                    ) : (
                      <label className="flex min-h-[124px] cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-[#7A7499] bg-[#F7F6FC] p-4 text-center transition-colors hover:border-[#6039F5] hover:bg-[#F7F6FC]">
                        <Camera className="h-5 w-5 text-[#6039F5]" aria-hidden="true" />
                        <span className="text-xs font-semibold text-[#16132B]">
                          {uploadingTarget === "founder"
                            ? "Compressing & uploading…"
                            : "Upload photo"}
                        </span>
                        <span className="text-[11px] text-[#524E6E]">
                          Builds trust with real faces or your shop floor
                        </span>
                        <input
                          type="file"
                          accept="image/*"
                          disabled={uploadingTarget !== null}
                          className="sr-only"
                          onChange={(e) => {
                            const file = e.target.files?.[0];
                            e.target.value = "";
                            void handleImageUpload(
                              "founder",
                              file,
                              "Founder photo",
                              (url) => ({
                                ...trust,
                                identity: {
                                  ...trust.identity,
                                  founderPhotoUrl: url,
                                },
                              }),
                              "Founder / workspace photo uploaded & saved",
                            );
                          }}
                        />
                      </label>
                    )}
                    {trust.identity.founderPhotoUrl && !trust.identity.approved && (
                      <p className="text-[11px] font-medium text-[#7A4A00]">
                        Turn on &ldquo;Show on live storefront&rdquo; above to display this photo to
                        buyers.
                      </p>
                    )}
                  </div>
                </div>
              </div>
            )}

            {activeKey === "returnsPolicy" && (
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <label className="block space-y-1.5 text-xs font-semibold text-[#16132B]">
                  <span>Return / exchange window</span>
                  <input
                    value={trust.returnsPolicy.returnWindow}
                    onChange={(e) =>
                      updateSection("returnsPolicy", { returnWindow: e.target.value })
                    }
                    placeholder="e.g. 48-hour exchange for unused items"
                    className="field text-sm"
                  />
                </label>

                <label className="block space-y-1.5 text-xs font-semibold text-[#16132B]">
                  <span>Refund timeline &amp; method</span>
                  <input
                    value={trust.returnsPolicy.refundTimeline}
                    onChange={(e) =>
                      updateSection("returnsPolicy", { refundTimeline: e.target.value })
                    }
                    placeholder="e.g. Processed within 24–48 hrs via transfer or Paystack"
                    className="field text-sm"
                  />
                </label>

                <label className="block space-y-1.5 text-xs font-semibold text-[#16132B] sm:col-span-2">
                  <span>Damaged or missing item guarantee</span>
                  <textarea
                    rows={3}
                    value={trust.returnsPolicy.damagedItemGuarantee}
                    onChange={(e) =>
                      updateSection("returnsPolicy", { damagedItemGuarantee: e.target.value })
                    }
                    placeholder="e.g. Share an unboxing photo within 24h if damaged or incomplete; we replace or refund 100% at zero extra delivery fee."
                    className="field text-sm"
                  />
                </label>

                <label className="block space-y-1.5 text-xs font-semibold text-[#16132B] sm:col-span-2">
                  <span>Order cancellation cutoff</span>
                  <input
                    value={trust.returnsPolicy.cancellationPolicy}
                    onChange={(e) =>
                      updateSection("returnsPolicy", { cancellationPolicy: e.target.value })
                    }
                    placeholder="e.g. Free cancellation any time before dispatch"
                    className="field text-sm"
                  />
                </label>
              </div>
            )}

            {activeKey === "dispatchPolicy" && (
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <label className="block space-y-1.5 text-xs font-semibold text-[#16132B]">
                  <span>Order cutoff &amp; dispatch schedule</span>
                  <input
                    value={trust.dispatchPolicy.orderCutoff}
                    onChange={(e) =>
                      updateSection("dispatchPolicy", { orderCutoff: e.target.value })
                    }
                    placeholder="e.g. Orders paid before 2:00 PM ship same day; interstate next morning"
                    className="field text-sm"
                  />
                </label>

                <label className="block space-y-1.5 text-xs font-semibold text-[#16132B]">
                  <span>Dispatch partners &amp; tracking</span>
                  <input
                    value={trust.dispatchPolicy.dispatchPartners}
                    onChange={(e) =>
                      updateSection("dispatchPolicy", { dispatchPartners: e.target.value })
                    }
                    placeholder="e.g. In-house riders (Lagos) · GIGL / DHL / Park Waybill"
                    className="field text-sm"
                  />
                </label>

                <label className="block space-y-1.5 text-xs font-semibold text-[#16132B] sm:col-span-2">
                  <span>Pay-on-delivery vs prepaid rules</span>
                  <input
                    value={trust.dispatchPolicy.paymentTerms}
                    onChange={(e) =>
                      updateSection("dispatchPolicy", { paymentTerms: e.target.value })
                    }
                    placeholder="e.g. Payment via Paystack or verified bank transfer confirms dispatch immediately"
                    className="field text-sm"
                  />
                </label>

                <label className="block space-y-1.5 text-xs font-semibold text-[#16132B] sm:col-span-2">
                  <span>Packaging &amp; inspection policy</span>
                  <textarea
                    rows={2}
                    value={trust.dispatchPolicy.packagingStandard}
                    onChange={(e) =>
                      updateSection("dispatchPolicy", { packagingStandard: e.target.value })
                    }
                    placeholder="e.g. Tamper-evident sealed parcels with protective wrapping inspected before handover."
                    className="field text-sm"
                  />
                </label>
              </div>
            )}

            {activeKey === "paymentTrust" && (
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <label className="block space-y-1.5 text-xs font-semibold text-[#16132B]">
                  <span>Verified business account name</span>
                  <input
                    value={trust.paymentTrust.verifiedAccountName}
                    onChange={(e) =>
                      updateSection("paymentTrust", { verifiedAccountName: e.target.value })
                    }
                    placeholder="e.g. Zuri Essentials Ltd"
                    className="field text-sm"
                  />
                </label>

                <label className="block space-y-1.5 text-xs font-semibold text-[#16132B]">
                  <span>Bank / Payment channel</span>
                  <input
                    value={trust.paymentTrust.bankName}
                    onChange={(e) => updateSection("paymentTrust", { bankName: e.target.value })}
                    placeholder="e.g. Paystack / Providus Bank"
                    className="field text-sm"
                  />
                </label>

                <label className="block space-y-1.5 text-xs font-semibold text-[#16132B] sm:col-span-2">
                  <span>Automatic receipt &amp; invoice assurance</span>
                  <input
                    value={trust.paymentTrust.receiptGuarantee}
                    onChange={(e) =>
                      updateSection("paymentTrust", { receiptGuarantee: e.target.value })
                    }
                    placeholder="e.g. Every paid order receives an official digital receipt and invoice link"
                    className="field text-sm"
                  />
                </label>

                <label className="block space-y-1.5 text-xs font-semibold text-[#16132B] sm:col-span-2">
                  <span>No hidden charges guarantee</span>
                  <input
                    value={trust.paymentTrust.noHiddenFeesNote}
                    onChange={(e) =>
                      updateSection("paymentTrust", { noHiddenFeesNote: e.target.value })
                    }
                    placeholder="e.g. Item price + delivery fee shown at checkout is your final total"
                    className="field text-sm"
                  />
                </label>
              </div>
            )}

            {activeKey === "productProof" && (
              <div className="grid grid-cols-1 gap-4">
                <label className="block space-y-1.5 text-xs font-semibold text-[#16132B]">
                  <span>Authentic product / sourcing guarantee</span>
                  <input
                    value={trust.productProof.authenticityGuarantee}
                    onChange={(e) =>
                      updateSection("productProof", { authenticityGuarantee: e.target.value })
                    }
                    placeholder="e.g. 100% original sourced stock / freshly whipped in small batches"
                    className="field text-sm"
                  />
                </label>

                <label className="block space-y-1.5 text-xs font-semibold text-[#16132B]">
                  <span>Size guide, measurements, ingredients or usage instructions</span>
                  <textarea
                    rows={3}
                    value={trust.productProof.sizeAndUsageGuide}
                    onChange={(e) =>
                      updateSection("productProof", { sizeAndUsageGuide: e.target.value })
                    }
                    placeholder="e.g. UK 8 (Bust 34 / Waist 27), UK 10 (36 / 29)... or Usage: apply a pea-sized drop morning and night."
                    className="field text-sm"
                  />
                </label>

                <label className="block space-y-1.5 text-xs font-semibold text-[#16132B]">
                  <span>Care, storage, or shelf-life notes</span>
                  <textarea
                    rows={2}
                    value={trust.productProof.storageAndCareNote}
                    onChange={(e) =>
                      updateSection("productProof", { storageAndCareNote: e.target.value })
                    }
                    placeholder="e.g. Hand-wash cold with mild soap / Store away from sunlight; 12-month shelf life."
                    className="field text-sm"
                  />
                </label>

                <label className="block space-y-1.5 text-xs font-semibold text-[#16132B]">
                  <span>Custom / pre-order production lead time</span>
                  <input
                    value={trust.productProof.preOrderLeadTime}
                    onChange={(e) =>
                      updateSection("productProof", { preOrderLeadTime: e.target.value })
                    }
                    placeholder="e.g. Ready-to-ship ships same day; made-to-order pieces require 3–5 days before dispatch"
                    className="field text-sm"
                  />
                </label>
              </div>
            )}

            {activeKey === "trackRecordAndFaq" && (
              <div className="space-y-6">
                <div className="space-y-2">
                  <label className="block space-y-1.5 text-xs font-semibold text-[#16132B]">
                    <span>Store track record headline</span>
                    <input
                      value={trust.trackRecordAndFaq.ordersFulfilledLabel}
                      onChange={(e) =>
                        updateSection("trackRecordAndFaq", {
                          ordersFulfilledLabel: e.target.value,
                        })
                      }
                      placeholder="e.g. 500+ fulfilled orders nationwide"
                      className="field text-sm"
                    />
                  </label>
                  {typeof businessContext.reviewCount === "number" &&
                    businessContext.reviewCount > 0 && (
                      <p className="text-xs text-[#524E6E] tabular-nums">
                        Verified customer reviews synced automatically:{" "}
                        <strong className="text-[#6039F5]">
                          {businessContext.averageRating?.toFixed(1) ?? "5.0"} ★ across{" "}
                          {businessContext.reviewCount}{" "}
                          {businessContext.reviewCount === 1 ? "review" : "reviews"}
                        </strong>
                      </p>
                    )}
                </div>

                {/* Live Customer Photo / WhatsApp Testimonials */}
                <div className="border-t border-[#F2EEFE] pt-4">
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <p className="text-sm font-bold text-[#16132B]">
                        Customer Photo &amp; WhatsApp Testimonials
                      </p>
                      <p className="text-xs text-[#524E6E]">
                        Upload unboxing photos or WhatsApp feedback screenshots alongside customer
                        quotes.
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={trust.trackRecordAndFaq.testimonials.length >= 8}
                      onClick={addTestimonialRow}
                      className="btn btn-ghost btn-sm gap-1 text-xs whitespace-nowrap disabled:opacity-40"
                    >
                      <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Add testimonial</span>
                    </button>
                  </div>

                  {trust.trackRecordAndFaq.testimonials.length === 0 ? (
                    <p className="rounded-lg border border-dashed border-[#C6C0DE] bg-[#F7F6FC] px-4 py-4 text-center text-xs text-[#524E6E]">
                      No photo or WhatsApp testimonials added yet. Click &ldquo;Add
                      testimonial&rdquo; to showcase real deliveries.
                    </p>
                  ) : (
                    <div className="space-y-3">
                      {trust.trackRecordAndFaq.testimonials.map((item, idx) => (
                        <div
                          key={item.id}
                          className="space-y-3 rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] p-3.5"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-bold text-[#524E6E] tabular-nums">
                              Customer Proof {idx + 1}
                            </span>
                            <button
                              type="button"
                              onClick={() => removeTestimonialRow(item.id)}
                              aria-label={`Remove testimonial ${idx + 1}`}
                              className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-[#7A4A00] hover:bg-[#FEF3F2] hover:text-[#B42318]"
                            >
                              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          </div>

                          <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
                            <div className="space-y-2.5 sm:col-span-8">
                              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                                <input
                                  value={item.customerName}
                                  onChange={(e) =>
                                    updateTestimonialRow(item.id, { customerName: e.target.value })
                                  }
                                  placeholder="Customer name (e.g. Chidinma O.)"
                                  className="field text-sm"
                                />
                                <input
                                  value={item.caption}
                                  onChange={(e) =>
                                    updateTestimonialRow(item.id, { caption: e.target.value })
                                  }
                                  placeholder="Tag (e.g. WhatsApp feedback)"
                                  className="field text-sm"
                                />
                              </div>
                              <textarea
                                rows={2}
                                value={item.quote}
                                onChange={(e) =>
                                  updateTestimonialRow(item.id, { quote: e.target.value })
                                }
                                placeholder="Short quote from buyer (e.g. Arrived in Abuja within 48h, fabric quality is 10/10!)"
                                className="field text-sm"
                              />
                            </div>

                            <div className="sm:col-span-4">
                              {item.mediaUrl && isSafeHttpOrLocalUrl(item.mediaUrl) ? (
                                <div className="relative overflow-hidden rounded-lg border border-[#E5E2F5] bg-white">
                                  <ResilientImage
                                    src={item.mediaUrl}
                                    alt={item.customerName || `Customer proof ${idx + 1}`}
                                    referrerPolicy="no-referrer"
                                    className="h-24 w-full object-cover"
                                    fallback={
                                      <div className="flex h-24 w-full flex-col items-center justify-center gap-1 bg-[#FEF3F2] px-2 text-center">
                                        <ImagePlus
                                          className="h-4 w-4 text-[#B42318]"
                                          aria-hidden="true"
                                        />
                                        <span className="text-[11px] font-semibold text-[#B42318]">
                                          Preview failed
                                        </span>
                                      </div>
                                    }
                                  />
                                  <button
                                    type="button"
                                    aria-label="Remove proof photo"
                                    onClick={() => updateTestimonialRow(item.id, { mediaUrl: "" })}
                                    className="absolute right-1.5 top-1.5 inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-full bg-black/70 text-white hover:bg-[#B42318]"
                                  >
                                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                                  </button>
                                </div>
                              ) : (
                                <label className="flex h-full min-h-[96px] cursor-pointer flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed border-[#7A7499] bg-white p-3 text-center hover:border-[#6039F5]">
                                  <ImagePlus
                                    className="h-4 w-4 text-[#6039F5]"
                                    aria-hidden="true"
                                  />
                                  <span className="text-[11px] font-semibold text-[#16132B]">
                                    {uploadingTarget === item.id
                                      ? "Uploading…"
                                      : "Upload photo / chat"}
                                  </span>
                                  <input
                                    type="file"
                                    accept="image/*"
                                    disabled={uploadingTarget !== null}
                                    className="sr-only"
                                    onChange={(e) => {
                                      const file = e.target.files?.[0];
                                      e.target.value = "";
                                      void handleImageUpload(
                                        item.id,
                                        file,
                                        `Customer testimonial ${idx + 1}`,
                                        (url) => ({
                                          ...trust,
                                          trackRecordAndFaq: {
                                            ...trust.trackRecordAndFaq,
                                            testimonials: trust.trackRecordAndFaq.testimonials.map(
                                              (t) =>
                                                t.id === item.id ? { ...t, mediaUrl: url } : t,
                                            ),
                                          },
                                        }),
                                        "Customer proof photo uploaded & saved",
                                      );
                                    }}
                                  />
                                </label>
                              )}
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* FAQ Pair Builder */}
                <div className="border-t border-[#F2EEFE] pt-4">
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <p className="text-sm font-bold text-[#16132B]">Storefront FAQs</p>
                      <p className="text-xs text-[#524E6E]">
                        Both question and answer must be filled for an item to appear publicly.
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={trust.trackRecordAndFaq.faqs.length >= 12}
                      onClick={addFaqRow}
                      className="btn btn-ghost btn-sm gap-1 text-xs whitespace-nowrap disabled:opacity-40"
                    >
                      <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Add question</span>
                    </button>
                  </div>

                  {trust.trackRecordAndFaq.faqs.length === 0 ? (
                    <p className="rounded-lg border border-dashed border-[#C6C0DE] bg-[#F7F6FC] px-4 py-4 text-center text-xs text-[#524E6E]">
                      No questions added yet. Click &ldquo;Add question&rdquo; or &ldquo;Use starter
                      template&rdquo;.
                    </p>
                  ) : (
                    <div className="space-y-3">
                      {trust.trackRecordAndFaq.faqs.map((faq, idx) => (
                        <div
                          key={faq.id}
                          className="space-y-2.5 rounded-xl border border-[#E5E2F5] bg-[#F7F6FC] p-3.5"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-bold text-[#524E6E] tabular-nums">
                              Question {idx + 1}
                            </span>
                            <button
                              type="button"
                              onClick={() => removeFaqRow(faq.id)}
                              aria-label={`Remove question ${idx + 1}`}
                              className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-[#7A4A00] hover:bg-[#FEF3F2] hover:text-[#B42318]"
                            >
                              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            </button>
                          </div>
                          <input
                            value={faq.question}
                            onChange={(e) => updateFaqRow(faq.id, { question: e.target.value })}
                            placeholder="e.g. How long does delivery take outside Lagos?"
                            className="field text-sm"
                          />
                          <textarea
                            rows={2}
                            value={faq.answer}
                            onChange={(e) => updateFaqRow(faq.id, { answer: e.target.value })}
                            placeholder="Write a concise, clear answer for buyers..."
                            className="field text-sm"
                          />
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Save Footer */}
          <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-[#F2EEFE] pt-4">
            <button
              type="button"
              disabled={saving || !activeStatus.isComplete}
              onClick={() => clearSection(activeKey)}
              className="btn btn-ghost btn-sm gap-1.5 text-xs text-[#53605A] disabled:opacity-40"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Clear &amp; hide section</span>
            </button>

            <div className="flex flex-wrap items-center gap-3">
              {dirty && (
                <span className="text-xs font-semibold text-[#7A4A00]">Unsaved changes</span>
              )}
              <button
                type="button"
                disabled={saving || uploadingTarget !== null}
                onClick={() =>
                  void onSaveModule(
                    trust,
                    activeStatus.isLive
                      ? `${activeMeta.shortTitle} updated live on storefront`
                      : `${activeMeta.shortTitle} saved as draft (approve switch to show live)`,
                  )
                }
                className="btn btn-primary btn-sm gap-1.5 whitespace-nowrap"
              >
                <Check className="h-4 w-4" aria-hidden="true" />
                <span>{saving ? "Saving…" : "Save changes"}</span>
              </button>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
