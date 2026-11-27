import { useState } from "react";
import {
  Award,
  Building2,
  Check,
  CreditCard,
  Plus,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Trash2,
  Truck,
} from "lucide-react";
import {
  getTrustModuleCompletion,
  type StorefrontFaqItem,
  type StorefrontTrustConfig,
  type StorefrontTrustModuleKey,
} from "@/lib/storefront-types";

interface BusinessTrustContext {
  businessName: string;
  city: string;
  phone: string;
  email: string;
  bankName: string;
  accountName: string;
}

interface ModuleMeta {
  key: StorefrontTrustModuleKey;
  title: string;
  shortTitle: string;
  placement: string;
  icon: typeof Building2;
}

const TRUST_MODULES: ModuleMeta[] = [
  {
    key: "identity",
    title: "Shop Identity, Address & Social Proof",
    shortTitle: "Identity & Contact",
    placement: "Shown in Store Footer, Pickup Checkout & Product Pages",
    icon: Building2,
  },
  {
    key: "returnsPolicy",
    title: "Returns, Refunds & Buyer Protection",
    shortTitle: "Returns & Refunds",
    placement: "Shown on Landing Page & directly below Product Buy buttons",
    icon: ShieldCheck,
  },
  {
    key: "dispatchPolicy",
    title: "Dispatch, Cutoff & Packaging Standards",
    shortTitle: "Dispatch & Packaging",
    placement: "Shown beside Delivery Rates on Landing Page & Product Estimator",
    icon: Truck,
  },
  {
    key: "paymentTrust",
    title: "Payment Transparency & Verified Account",
    shortTitle: "Payment Trust",
    placement: "Shown inside Bag Checkout Drawer & Store Guarantees",
    icon: CreditCard,
  },
  {
    key: "trackRecordAndFaq",
    title: "Track Record, Authenticity & Store FAQs",
    shortTitle: "Authenticity & FAQs",
    placement: "Shown in Landing Page FAQ Accordion & Product Details",
    icon: Award,
  },
];

export function StorefrontTrustBuilder({
  trust,
  onChange,
  onSaveModule,
  saving,
  businessContext,
}: {
  trust: StorefrontTrustConfig;
  onChange: (next: StorefrontTrustConfig) => void;
  onSaveModule: (next: StorefrontTrustConfig, message: string) => Promise<void>;
  saving: boolean;
  businessContext: BusinessTrustContext;
}) {
  const [activeKey, setActiveKey] = useState<StorefrontTrustModuleKey>("identity");
  const [guardError, setGuardError] = useState("");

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
        "Fill in at least one field above (or click 'Use starter template') before approving this section to appear live.",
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
        instagramHandle: trust.identity.instagramHandle,
        facebookHandle: trust.identity.facebookHandle,
        tiktokHandle: trust.identity.tiktokHandle,
      });
      return;
    }

    if (key === "returnsPolicy") {
      updateSection("returnsPolicy", {
        returnWindow: trust.returnsPolicy.returnWindow || "48-hour exchange for unused items",
        refundTimeline: trust.returnsPolicy.refundTimeline || "Refunds processed within 24–48 hrs",
        damagedItemGuarantee:
          trust.returnsPolicy.damagedItemGuarantee ||
          "Wrong or damaged item on arrival? We replace or refund 100% at zero extra delivery cost.",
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
          "Instant confirmation via Paystack or verified bank transfer before dispatch",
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
        bankName: trust.paymentTrust.bankName || businessContext.bankName || "Paystack / Verified Bank",
        receiptGuarantee:
          trust.paymentTrust.receiptGuarantee ||
          "Official digital invoice & payment receipt issued immediately after checkout",
        noHiddenFeesNote:
          trust.paymentTrust.noHiddenFeesNote ||
          "Zero hidden charges — item price and delivery fee are confirmed upfront before payment.",
      });
      return;
    }

    updateSection("trackRecordAndFaq", {
      ordersFulfilledLabel:
        trust.trackRecordAndFaq.ordersFulfilledLabel || "500+ verified orders delivered",
      authenticityGuarantee:
        trust.trackRecordAndFaq.authenticityGuarantee ||
        `Every item from ${biz} is inspected for quality and authenticity before packing.`,
      careAndSizingNote:
        trust.trackRecordAndFaq.careAndSizingNote ||
        "Unsure about size, color, or fit? Message us on WhatsApp before ordering for live measurements.",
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
                question: "Can I pay safely online or inspect availability first?",
                answer:
                  "Yes. You can pay securely with Paystack (card, transfer, USSD) or send your bag directly to our WhatsApp for confirmation.",
              },
            ],
    });
  }

  function clearSection(key: StorefrontTrustModuleKey) {
    setGuardError("");
    const emptyMap: Record<StorefrontTrustModuleKey, StorefrontTrustConfig[StorefrontTrustModuleKey]> =
      {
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
        trackRecordAndFaq: {
          ordersFulfilledLabel: "",
          authenticityGuarantee: "",
          careAndSizingNote: "",
          faqs: [],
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

  return (
    <div className="space-y-5">
      {/* Progress & Strict Live-Gating Explainer */}
      <div className="flex flex-col gap-3 rounded-xl border border-[#DCE6E0] bg-white p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="font-['Space_Grotesk',sans-serif] text-base font-bold text-[#0E1B16] sm:text-lg">
              Customer Trust &amp; Store Details
            </h2>
            <span className="text-xs font-semibold text-[#0B7A5A] tabular-nums">
              {completion.liveCount} of 5 live on storefront
            </span>
          </div>
          <p className="mt-1 text-xs text-[#4B5B54] sm:text-sm">
            Sections stay completely hidden from shoppers until you fill them out and switch on{" "}
            <strong className="font-semibold text-[#0E1B16]">Approve to show live</strong>.
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-2 tabular-nums">
          <div className="h-2 w-28 overflow-hidden rounded-full bg-[#E5ECE8]">
            <div
              className="h-full rounded-full bg-[#0B7A5A] transition-all duration-300"
              style={{ width: `${(completion.liveCount / 5) * 100}%` }}
            />
          </div>
          <span className="text-xs font-bold text-[#0E1B16]">{completion.liveCount}/5</span>
        </div>
      </div>

      {/* Master-Detail Responsive Layout */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12 lg:items-start">
        {/* Left Navigation Cards (Horizontal scroll pills/cards on mobile? No pills—clean horizontal cards on mobile, vertical rail on desktop) */}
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
                }}
                className={`flex min-w-[215px] shrink-0 cursor-pointer items-start gap-3 rounded-xl border p-3.5 text-left transition-colors lg:min-w-0 lg:w-full ${
                  isSelected
                    ? "border-[#0B7A5A] bg-white shadow-sm ring-1 ring-[#0B7A5A]"
                    : "border-[#DCE6E0] bg-white/80 hover:border-[#9EB5AA] hover:bg-white"
                }`}
              >
                <div
                  className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${
                    st.isLive
                      ? "bg-[#E5F2EC] text-[#0B6048]"
                      : isSelected
                        ? "bg-[#EEF5F1] text-[#0E1B16]"
                        : "bg-[#F4F7F5] text-[#53605A]"
                  }`}
                >
                  <Icon className="h-4 w-4" aria-hidden="true" />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-bold text-[#0E1B16]">{mod.shortTitle}</p>
                  <p
                    className={`mt-0.5 text-xs font-semibold ${
                      st.isLive
                        ? "text-[#0B7A5A]"
                        : st.isComplete
                          ? "text-[#7A4A00]"
                          : "text-[#6B7B74]"
                    }`}
                  >
                    {st.isLive
                      ? "Live on storefront"
                      : st.isComplete
                        ? "Draft · Awaiting approval"
                        : "Empty · Not shown"}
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
          className="rounded-xl border border-[#DCE6E0] bg-white p-4 sm:p-6 lg:col-span-8"
        >
          {/* Module Header + Live Approval Control */}
          <div className="flex flex-col gap-4 border-b border-[#EEF3F0] pb-4 sm:flex-row sm:items-start sm:justify-between">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="font-['Space_Grotesk',sans-serif] text-base font-bold text-[#0E1B16] sm:text-lg">
                  {activeMeta.title}
                </h3>
              </div>
              <p className="text-xs text-[#4B5B54]">{activeMeta.placement}</p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={() => applyStarterTemplate(activeKey)}
                className="btn btn-ghost btn-sm gap-1.5 text-xs whitespace-nowrap"
              >
                <Sparkles className="h-3.5 w-3.5 text-[#0B7A5A]" aria-hidden="true" />
                <span>Use starter template</span>
              </button>
            </div>
          </div>

          {/* Explicit Approval Bar */}
          <div
            className={`mt-4 flex flex-col gap-3 rounded-xl border p-3.5 sm:flex-row sm:items-center sm:justify-between ${
              activeStatus.isLive
                ? "border-[#B6D9CC] bg-[#EEF7F3]"
                : "border-[#DCE6E0] bg-[#FAFDFB]"
            }`}
          >
            <div>
              <p className="text-sm font-bold text-[#0E1B16]">
                {activeStatus.isLive
                  ? "Approved & live on your official storefront"
                  : activeStatus.isComplete
                    ? "Ready to publish — approve to show live"
                    : "Fill at least 1 detail below before approving"}
              </p>
              <p className="mt-0.5 text-xs text-[#4B5B54]">
                {activeStatus.isLive
                  ? "Shoppers can see this section right now. Turn off anytime to hide it."
                  : "Unapproved or empty sections remain hidden from your public storefront."}
              </p>
            </div>

            <button
              type="button"
              role="switch"
              aria-checked={activeStatus.isLive}
              disabled={saving}
              onClick={() => void handleToggleApprove(activeKey)}
              className={`inline-flex min-h-[42px] shrink-0 cursor-pointer items-center gap-2.5 rounded-lg border px-3.5 text-xs font-bold transition-colors whitespace-nowrap ${
                activeStatus.isLive
                  ? "border-[#0B7A5A] bg-[#0B7A5A] text-white hover:bg-[#08614A]"
                  : "border-[#9EB5AA] bg-white text-[#0E1B16] hover:border-[#0B7A5A]"
              }`}
            >
              <span
                className={`inline-flex h-5 w-9 items-center rounded-full p-0.5 transition-colors ${
                  activeStatus.isLive ? "bg-white/25 justify-end" : "bg-[#DCE6E0] justify-start"
                }`}
              >
                <span className="h-4 w-4 rounded-full bg-white shadow-sm" />
              </span>
              <span>{activeStatus.isLive ? "Approved · Live" : "Approve to show live"}</span>
            </button>
          </div>

          {guardError && (
            <p
              role="alert"
              className="mt-3 rounded-lg border border-[#F3C6C2] bg-[#FEF3F2] px-3.5 py-2.5 text-xs font-semibold text-[#B42318]"
            >
              {guardError}
            </p>
          )}

          {/* Module Fields */}
          <div className="mt-5 space-y-4">
            {activeKey === "identity" && (
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <label className="block space-y-1.5 text-xs font-semibold text-[#0E1B16] sm:col-span-2">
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

                <label className="block space-y-1.5 text-xs font-semibold text-[#0E1B16]">
                  <span>Pickup &amp; walk-in hours</span>
                  <input
                    value={trust.identity.pickupHours}
                    onChange={(e) => updateSection("identity", { pickupHours: e.target.value })}
                    placeholder="e.g. Mon–Sat, 9:00 AM – 6:00 PM"
                    className="field text-sm"
                  />
                </label>

                <label className="block space-y-1.5 text-xs font-semibold text-[#0E1B16]">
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

                <label className="block space-y-1.5 text-xs font-semibold text-[#0E1B16]">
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

                <label className="block space-y-1.5 text-xs font-semibold text-[#0E1B16]">
                  <span>Support response promise</span>
                  <input
                    value={trust.identity.responseTime}
                    onChange={(e) => updateSection("identity", { responseTime: e.target.value })}
                    placeholder="e.g. Usually replies under 15 mins"
                    className="field text-sm"
                  />
                </label>

                <label className="block space-y-1.5 text-xs font-semibold text-[#0E1B16]">
                  <span>Customer support phone</span>
                  <input
                    type="tel"
                    value={trust.identity.supportPhone}
                    onChange={(e) => updateSection("identity", { supportPhone: e.target.value })}
                    placeholder="e.g. 0803 123 4567"
                    className="field text-sm"
                  />
                </label>

                <label className="block space-y-1.5 text-xs font-semibold text-[#0E1B16]">
                  <span>Support email</span>
                  <input
                    type="email"
                    value={trust.identity.supportEmail}
                    onChange={(e) => updateSection("identity", { supportEmail: e.target.value })}
                    placeholder="e.g. hello@yourbrand.com"
                    className="field text-sm"
                  />
                </label>

                <label className="block space-y-1.5 text-xs font-semibold text-[#0E1B16]">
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

                <label className="block space-y-1.5 text-xs font-semibold text-[#0E1B16]">
                  <span>TikTok handle or link</span>
                  <input
                    value={trust.identity.tiktokHandle}
                    onChange={(e) => updateSection("identity", { tiktokHandle: e.target.value })}
                    placeholder="@zuriessentials"
                    className="field text-sm"
                  />
                </label>

                <label className="block space-y-1.5 text-xs font-semibold text-[#0E1B16] sm:col-span-2">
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
            )}

            {activeKey === "returnsPolicy" && (
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <label className="block space-y-1.5 text-xs font-semibold text-[#0E1B16]">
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

                <label className="block space-y-1.5 text-xs font-semibold text-[#0E1B16]">
                  <span>Refund processing timeline</span>
                  <input
                    value={trust.returnsPolicy.refundTimeline}
                    onChange={(e) =>
                      updateSection("returnsPolicy", { refundTimeline: e.target.value })
                    }
                    placeholder="e.g. Processed within 24–48 hours"
                    className="field text-sm"
                  />
                </label>

                <label className="block space-y-1.5 text-xs font-semibold text-[#0E1B16] sm:col-span-2">
                  <span>Damaged or wrong item guarantee</span>
                  <textarea
                    rows={3}
                    value={trust.returnsPolicy.damagedItemGuarantee}
                    onChange={(e) =>
                      updateSection("returnsPolicy", { damagedItemGuarantee: e.target.value })
                    }
                    placeholder="e.g. If an item arrives damaged or differs from your order, we replace or refund immediately at zero extra fee."
                    className="field text-sm"
                  />
                </label>

                <label className="block space-y-1.5 text-xs font-semibold text-[#0E1B16] sm:col-span-2">
                  <span>Order cancellation rule</span>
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
                <label className="block space-y-1.5 text-xs font-semibold text-[#0E1B16]">
                  <span>Same-day order cutoff time</span>
                  <input
                    value={trust.dispatchPolicy.orderCutoff}
                    onChange={(e) =>
                      updateSection("dispatchPolicy", { orderCutoff: e.target.value })
                    }
                    placeholder="e.g. Paid orders before 2:00 PM ship same day"
                    className="field text-sm"
                  />
                </label>

                <label className="block space-y-1.5 text-xs font-semibold text-[#0E1B16]">
                  <span>Courier &amp; waybill partners</span>
                  <input
                    value={trust.dispatchPolicy.dispatchPartners}
                    onChange={(e) =>
                      updateSection("dispatchPolicy", { dispatchPartners: e.target.value })
                    }
                    placeholder="e.g. Dispatch riders (Lagos) · GIGL / DHL (Nationwide)"
                    className="field text-sm"
                  />
                </label>

                <label className="block space-y-1.5 text-xs font-semibold text-[#0E1B16] sm:col-span-2">
                  <span>Payment before dispatch vs Pay on Delivery</span>
                  <input
                    value={trust.dispatchPolicy.paymentTerms}
                    onChange={(e) =>
                      updateSection("dispatchPolicy", { paymentTerms: e.target.value })
                    }
                    placeholder="e.g. Instant payment via Paystack or verified bank transfer confirms dispatch"
                    className="field text-sm"
                  />
                </label>

                <label className="block space-y-1.5 text-xs font-semibold text-[#0E1B16] sm:col-span-2">
                  <span>Packaging &amp; quality inspection standard</span>
                  <textarea
                    rows={2}
                    value={trust.dispatchPolicy.packagingStandard}
                    onChange={(e) =>
                      updateSection("dispatchPolicy", { packagingStandard: e.target.value })
                    }
                    placeholder="e.g. Tamper-evident sealed parcels with protective wrapping checked before handover."
                    className="field text-sm"
                  />
                </label>
              </div>
            )}

            {activeKey === "paymentTrust" && (
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <label className="block space-y-1.5 text-xs font-semibold text-[#0E1B16]">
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

                <label className="block space-y-1.5 text-xs font-semibold text-[#0E1B16]">
                  <span>Bank / Payment channel</span>
                  <input
                    value={trust.paymentTrust.bankName}
                    onChange={(e) => updateSection("paymentTrust", { bankName: e.target.value })}
                    placeholder="e.g. Paystack / Providus Bank"
                    className="field text-sm"
                  />
                </label>

                <label className="block space-y-1.5 text-xs font-semibold text-[#0E1B16] sm:col-span-2">
                  <span>Instant invoice &amp; receipt promise</span>
                  <input
                    value={trust.paymentTrust.receiptGuarantee}
                    onChange={(e) =>
                      updateSection("paymentTrust", { receiptGuarantee: e.target.value })
                    }
                    placeholder="e.g. Official digital receipt sent immediately after payment"
                    className="field text-sm"
                  />
                </label>

                <label className="block space-y-1.5 text-xs font-semibold text-[#0E1B16] sm:col-span-2">
                  <span>Transparent pricing guarantee</span>
                  <input
                    value={trust.paymentTrust.noHiddenFeesNote}
                    onChange={(e) =>
                      updateSection("paymentTrust", { noHiddenFeesNote: e.target.value })
                    }
                    placeholder="e.g. No hidden charges — total price & delivery fee shown upfront"
                    className="field text-sm"
                  />
                </label>
              </div>
            )}

            {activeKey === "trackRecordAndFaq" && (
              <div className="space-y-4">
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <label className="block space-y-1.5 text-xs font-semibold text-[#0E1B16]">
                    <span>Completed orders / track record headline</span>
                    <input
                      value={trust.trackRecordAndFaq.ordersFulfilledLabel}
                      onChange={(e) =>
                        updateSection("trackRecordAndFaq", {
                          ordersFulfilledLabel: e.target.value,
                        })
                      }
                      placeholder="e.g. 500+ orders delivered nationwide"
                      className="field text-sm"
                    />
                  </label>

                  <label className="block space-y-1.5 text-xs font-semibold text-[#0E1B16]">
                    <span>Authenticity &amp; quality guarantee</span>
                    <input
                      value={trust.trackRecordAndFaq.authenticityGuarantee}
                      onChange={(e) =>
                        updateSection("trackRecordAndFaq", {
                          authenticityGuarantee: e.target.value,
                        })
                      }
                      placeholder="e.g. 100% authentic sourced stock"
                      className="field text-sm"
                    />
                  </label>

                  <label className="block space-y-1.5 text-xs font-semibold text-[#0E1B16] sm:col-span-2">
                    <span>Sizing, care, or product guidance note</span>
                    <textarea
                      rows={2}
                      value={trust.trackRecordAndFaq.careAndSizingNote}
                      onChange={(e) =>
                        updateSection("trackRecordAndFaq", { careAndSizingNote: e.target.value })
                      }
                      placeholder="e.g. Need help picking a size or shade? Message us on WhatsApp for real product photos before payment."
                      className="field text-sm"
                    />
                  </label>
                </div>

                {/* FAQ Pair Builder */}
                <div className="border-t border-[#EEF3F0] pt-4">
                  <div className="mb-3 flex items-center justify-between gap-3">
                    <div>
                      <p className="text-sm font-bold text-[#0E1B16]">Storefront FAQs</p>
                      <p className="text-xs text-[#4B5B54]">
                        Both question and answer must be filled for an item to show publicly.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={addFaqRow}
                      className="btn btn-ghost btn-sm gap-1 text-xs whitespace-nowrap"
                    >
                      <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Add question</span>
                    </button>
                  </div>

                  {trust.trackRecordAndFaq.faqs.length === 0 ? (
                    <p className="rounded-lg border border-dashed border-[#C6D5CD] bg-[#FAFDFB] px-4 py-4 text-center text-xs text-[#4B5B54]">
                      No questions added yet. Click &ldquo;Add question&rdquo; or &ldquo;Use
                      starter template&rdquo;.
                    </p>
                  ) : (
                    <div className="space-y-3">
                      {trust.trackRecordAndFaq.faqs.map((faq, idx) => (
                        <div
                          key={faq.id}
                          className="space-y-2.5 rounded-xl border border-[#DCE6E0] bg-[#FAFDFB] p-3.5"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-bold text-[#4B5B54] tabular-nums">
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
          <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-[#EEF3F0] pt-4">
            <button
              type="button"
              disabled={saving || !activeStatus.isComplete}
              onClick={() => clearSection(activeKey)}
              className="btn btn-ghost btn-sm gap-1.5 text-xs text-[#53605A] disabled:opacity-40"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Clear &amp; hide section</span>
            </button>

            <button
              type="button"
              disabled={saving}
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
        </section>
      </div>
    </div>
  );
}
