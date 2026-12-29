import { useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Eye,
  Globe,
  Layers,
  Loader2,
  Megaphone,
  MousePointerClick,
  ShieldCheck,
  ShoppingBag,
  Sparkles,
  Target,
  ThumbsUp,
  UserPlus,
  X,
} from "lucide-react";
import {
  formatAdCurrencyMinor,
  getMetaCurrencyMinorFactor,
  majorBudgetToMinor,
  minorBudgetToMajor,
  type MetaAdAccountRecord,
  type MetaAdCallToActionType,
  type MetaAssetRecord,
  type MetaCampaignEntity,
} from "@/lib/meta-capabilities";
import {
  META_CONVERSION_EVENTS,
  META_CTA_TYPES,
  META_OPTIMIZATION_GOALS,
  META_PUBLISHER_PLATFORMS,
  META_SPECIAL_AD_CATEGORIES,
  allowedDestinationTypesForObjective,
  allowedOptimizationGoalsForObjective,
  defaultDestinationTypeForObjective,
  defaultOptimizationGoalForObjective,
  validateMetaAdCreationPolicy,
  type MetaConversionEventType,
  type MetaDestinationType,
} from "@/lib/meta-ads";
import type { createPausedAdCampaignClient } from "@/lib/meta-sync";

type CreateCampaignPayload = Parameters<typeof createPausedAdCampaignClient>[0];

interface MetaCampaignWizardProps {
  open: boolean;
  busy: boolean;
  adAccounts: MetaAdAccountRecord[];
  connectedFbPages: MetaAssetRecord[];
  connectedIgAccounts: MetaAssetRecord[];
  initialAdAccountId: string;
  initialPageId: string;
  initialIdempotencyKey: string;
  onClose: () => void;
  onSubmit: (payload: CreateCampaignPayload) => Promise<void>;
}

const OBJECTIVE_META: Array<{
  id: MetaCampaignEntity["objective"];
  label: string;
  summary: string;
  icon: typeof Megaphone;
}> = [
  {
    id: "OUTCOME_AWARENESS",
    label: "Awareness",
    summary: "Reach, brand awareness, video views & impressions",
    icon: Eye,
  },
  {
    id: "OUTCOME_TRAFFIC",
    label: "Traffic",
    summary: "Link clicks, landing page views & messaging clicks",
    icon: MousePointerClick,
  },
  {
    id: "OUTCOME_ENGAGEMENT",
    label: "Engagement",
    summary: "Post engagement, Page likes, messages & video views",
    icon: ThumbsUp,
  },
  {
    id: "OUTCOME_LEADS",
    label: "Leads",
    summary: "Instant forms, Messenger/WhatsApp & website leads",
    icon: UserPlus,
  },
  {
    id: "OUTCOME_SALES",
    label: "Sales",
    summary: "Website purchases, catalog & messaging conversions",
    icon: ShoppingBag,
  },
];

const DESTINATION_LABELS: Record<MetaDestinationType, { label: string; hint: string }> = {
  WEBSITE: { label: "Website", hint: "Send people to your storefront URL" },
  ON_POST: { label: "On your post", hint: "Boost likes, comments & shares on Page/IG posts" },
  ON_PAGE: { label: "Facebook Page", hint: "Grow Page followers and likes" },
  ON_AD: { label: "Instant Forms (On your ad)", hint: "Collect leads right inside Meta" },
  MESSENGER: { label: "Messenger", hint: "Start conversations in Messenger inbox" },
  INSTAGRAM_DIRECT: { label: "Instagram Direct", hint: "Start conversations in Instagram DMs" },
  WHATSAPP: { label: "WhatsApp", hint: "Start chats on WhatsApp Business" },
};

const QUICK_COUNTRIES = ["NG", "GH", "KE", "ZA", "GB", "US", "CA"];

const SPECIAL_CATEGORY_LABELS: Record<string, string> = {
  HOUSING: "Housing",
  EMPLOYMENT: "Employment",
  CREDIT: "Credit",
  ISSUES_ELECTIONS_POLITICS: "Issues, elections or politics",
};

function formatGoalLabel(goal: string): string {
  switch (goal) {
    case "LINK_CLICKS":
      return "Maximize link clicks";
    case "LANDING_PAGE_VIEWS":
      return "Maximize landing page views";
    case "POST_ENGAGEMENT":
      return "Maximize post engagement";
    case "PAGE_LIKES":
      return "Maximize Page likes";
    case "CONVERSATIONS":
      return "Maximize conversations";
    case "LEAD_GENERATION":
      return "Maximize number of leads";
    case "OFFSITE_CONVERSIONS":
      return "Maximize number of conversions";
    case "REACH":
      return "Maximize reach of ads";
    case "IMPRESSIONS":
      return "Maximize number of impressions";
    case "THRUPLAY":
      return "Maximize ThruPlay video views";
    default:
      return goal.replace(/_/g, " ");
  }
}

export function MetaCampaignWizard({
  open,
  busy,
  adAccounts,
  connectedFbPages,
  connectedIgAccounts,
  initialAdAccountId,
  initialPageId,
  initialIdempotencyKey,
  onClose,
  onSubmit,
}: MetaCampaignWizardProps) {
  const [step, setStep] = useState<1 | 2 | 3>(1);

  // Level 1: Campaign
  const [adAccountId, setAdAccountId] = useState(
    initialAdAccountId || adAccounts[0]?.adAccountId || "",
  );
  const [campaignName, setCampaignName] = useState("");
  const [objective, setObjective] = useState<MetaCampaignEntity["objective"]>("OUTCOME_SALES");
  const [specialCategories, setSpecialCategories] = useState<string[]>([]);
  const [budgetStrategy, setBudgetStrategy] = useState<"adset" | "campaign">("adset");

  // Level 2: Ad Set
  const [adSetName, setAdSetName] = useState("Target Audience 21–45");
  const [destinationType, setDestinationType] = useState<MetaDestinationType>(
    defaultDestinationTypeForObjective("OUTCOME_SALES"),
  );
  const [optimizationGoal, setOptimizationGoal] =
    useState<(typeof META_OPTIMIZATION_GOALS)[number]>(
      defaultOptimizationGoalForObjective("OUTCOME_SALES", "WEBSITE"),
    );
  const [billingEvent, setBillingEvent] = useState<"IMPRESSIONS" | "LINK_CLICKS">("IMPRESSIONS");
  const [pixelId, setPixelId] = useState("");
  const [customEventType, setCustomEventType] = useState<MetaConversionEventType>("PURCHASE");
  const [customConversionId, setCustomConversionId] = useState("");
  const [budgetType, setBudgetType] = useState<"daily" | "lifetime">("daily");
  const [dailyBudgetMajor, setDailyBudgetMajor] = useState(() => {
    const acc = adAccounts.find((a) => a.adAccountId === initialAdAccountId) ?? adAccounts[0];
    if (!acc) return 5000;
    const currency = acc.currency || "NGN";
    if (acc.minDailyBudgetMinor && acc.minDailyBudgetMinor > 0) {
      return Math.max(1, Math.ceil(minorBudgetToMajor(acc.minDailyBudgetMinor, currency)));
    }
    return getMetaCurrencyMinorFactor(currency) === 1 ? 500 : currency === "NGN" ? 5000 : 10;
  });
  const [lifetimeBudgetMajor, setLifetimeBudgetMajor] = useState(25000);
  const [bidStrategy, setBidStrategy] = useState<"LOWEST_COST_WITHOUT_CAP" | "COST_CAP">(
    "LOWEST_COST_WITHOUT_CAP",
  );
  const [bidAmountMajor, setBidAmountMajor] = useState(500);
  const [startTime, setStartTime] = useState("");
  const [endTime, setEndTime] = useState("");
  const [advantageAudience, setAdvantageAudience] = useState(true);
  const [countriesInput, setCountriesInput] = useState("NG");
  const [ageMin, setAgeMin] = useState(21);
  const [ageMax, setAgeMax] = useState(45);
  const [genders, setGenders] = useState<number[]>([]);
  const [advantagePlusPlacements, setAdvantagePlusPlacements] = useState(true);
  const [platforms, setPlatforms] = useState<
    ("facebook" | "instagram" | "audience_network" | "messenger")[]
  >(["facebook", "instagram"]);

  // Level 3: Ad
  const [pageId, setPageId] = useState(initialPageId || connectedFbPages[0]?.assetId || "");
  const [instagramActorId, setInstagramActorId] = useState("");
  const [adName, setAdName] = useState("Primary Showcase Ad");
  const [primaryText, setPrimaryText] = useState(
    "Order directly from our verified storefront with fast nationwide delivery.",
  );
  const [headline, setHeadline] = useState("Shop New Arrivals Today");
  const [description, setDescription] = useState("");
  const [destinationUrl, setDestinationUrl] = useState("https://selliboo.com.ng");
  const [displayLink, setDisplayLink] = useState("");
  const [mediaUrl, setMediaUrl] = useState("");
  const [ctaType, setCtaType] = useState<MetaAdCallToActionType>("SHOP_NOW");
  const [urlTags, setUrlTags] = useState("");
  const [formError, setFormError] = useState<string | null>(null);

  const activeAccount = useMemo(
    () => adAccounts.find((a) => a.adAccountId === adAccountId) ?? adAccounts[0] ?? null,
    [adAccounts, adAccountId],
  );
  const activePage = useMemo(
    () => connectedFbPages.find((p) => p.assetId === pageId) ?? connectedFbPages[0] ?? null,
    [connectedFbPages, pageId],
  );
  const activeCurrency = activeAccount?.currency || "NGN";
  const minMajor = useMemo(() => {
    if (activeAccount?.minDailyBudgetMinor && activeAccount.minDailyBudgetMinor > 0) {
      return Math.max(
        1,
        Math.ceil(minorBudgetToMajor(activeAccount.minDailyBudgetMinor, activeCurrency)),
      );
    }
    return getMetaCurrencyMinorFactor(activeCurrency) === 1
      ? 500
      : activeCurrency === "NGN"
        ? 5000
        : 10;
  }, [activeAccount, activeCurrency]);

  const allowedDestinations = useMemo(
    () => allowedDestinationTypesForObjective(objective),
    [objective],
  );
  const allowedGoals = useMemo(
    () => allowedOptimizationGoalsForObjective(objective, destinationType),
    [objective, destinationType],
  );

  const hasSpecialCategory = specialCategories.length > 0;
  const countries = useMemo(
    () =>
      countriesInput
        .split(/[,\s]+/)
        .map((c) => c.trim().toUpperCase())
        .filter((c) => /^[A-Z]{2}$/.test(c)),
    [countriesInput],
  );

  const usesPixelPromotedObject =
    optimizationGoal === "OFFSITE_CONVERSIONS" ||
    (destinationType === "WEBSITE" && objective === "OUTCOME_SALES" && Boolean(pixelId.trim()));
  const usesPagePromotedObject =
    !usesPixelPromotedObject &&
    (destinationType === "ON_POST" ||
      destinationType === "ON_PAGE" ||
      destinationType === "ON_AD" ||
      destinationType === "MESSENGER" ||
      destinationType === "INSTAGRAM_DIRECT" ||
      destinationType === "WHATSAPP" ||
      objective === "OUTCOME_ENGAGEMENT" ||
      objective === "OUTCOME_LEADS");

  const previewDisplayLink = useMemo(() => {
    if (displayLink.trim()) return displayLink.trim();
    try {
      return new URL(destinationUrl).hostname;
    } catch {
      return "selliboo.com.ng";
    }
  }, [displayLink, destinationUrl]);

  if (!open) return null;

  function handleObjectiveChange(nextObj: MetaCampaignEntity["objective"]) {
    setObjective(nextObj);
    const nextDest = defaultDestinationTypeForObjective(nextObj);
    setDestinationType(nextDest);
    const nextGoal = defaultOptimizationGoalForObjective(nextObj, nextDest);
    setOptimizationGoal(nextGoal);
    if (nextGoal !== "LINK_CLICKS" && billingEvent === "LINK_CLICKS") {
      setBillingEvent("IMPRESSIONS");
    }
    setFormError(null);
  }

  function handleDestinationChange(nextDest: MetaDestinationType) {
    setDestinationType(nextDest);
    const allowed = allowedOptimizationGoalsForObjective(objective, nextDest);
    if (!allowed.includes(optimizationGoal)) {
      const nextGoal = allowed[0] ?? "LINK_CLICKS";
      setOptimizationGoal(nextGoal);
      if (nextGoal !== "LINK_CLICKS" && billingEvent === "LINK_CLICKS") {
        setBillingEvent("IMPRESSIONS");
      }
    }
    if (nextDest === "WHATSAPP") setCtaType("SEND_WHATSAPP_MESSAGE");
    if (nextDest === "MESSENGER" || nextDest === "INSTAGRAM_DIRECT") setCtaType("MESSAGE_PAGE");
    if (nextDest === "ON_AD") setCtaType("SIGN_UP");
    setFormError(null);
  }

  function toggleCountry(code: string) {
    const set = new Set(countries);
    if (set.has(code)) {
      if (set.size > 1) set.delete(code);
    } else {
      set.add(code);
    }
    setCountriesInput(Array.from(set).join(", "));
  }

  function toggleSpecialCategory(cat: string) {
    setSpecialCategories((cur) =>
      cur.includes(cat) ? cur.filter((x) => x !== cat) : [...cur, cat],
    );
  }

  function buildPayload(): CreateCampaignPayload {
    const effectiveAccountId = activeAccount?.adAccountId || adAccountId;
    const effectivePageId = activePage?.assetId || pageId;
    const dailyBudgetMinor = majorBudgetToMinor(dailyBudgetMajor, activeCurrency);
    const lifetimeBudgetMinor =
      budgetType === "lifetime"
        ? majorBudgetToMinor(lifetimeBudgetMajor, activeCurrency)
        : undefined;
    const bidAmountMinor =
      bidStrategy === "COST_CAP" ? majorBudgetToMinor(bidAmountMajor, activeCurrency) : undefined;
    const schedulePayload =
      startTime || endTime
        ? {
            ...(startTime ? { startTime: new Date(startTime).toISOString() } : {}),
            ...(endTime ? { endTime: new Date(endTime).toISOString() } : {}),
          }
        : undefined;

    return {
      ...(initialIdempotencyKey ? { idempotencyKey: initialIdempotencyKey } : {}),
      adAccountId: effectiveAccountId,
      pageId: effectivePageId,
      ...(instagramActorId ? { instagramActorId } : {}),
      campaignName: campaignName.trim(),
      buyingType: "AUCTION",
      budgetStrategy,
      objective,
      specialAdCategories: specialCategories,
      budgetType,
      dailyBudgetMajor,
      dailyBudgetMinor,
      ...(budgetType === "lifetime" && lifetimeBudgetMinor
        ? { lifetimeBudgetMajor, lifetimeBudgetMinor }
        : {}),
      bidStrategy,
      ...(bidStrategy === "COST_CAP" && bidAmountMinor
        ? { bidAmountMajor, bidAmountMinor }
        : {}),
      adSetName: adSetName.trim(),
      destinationType,
      promotedObject: {
        ...(effectivePageId ? { pageId: effectivePageId } : {}),
        ...(pixelId.trim() ? { pixelId: pixelId.trim(), customEventType } : {}),
        ...(customConversionId.trim() ? { customConversionId: customConversionId.trim() } : {}),
      },
      optimizationGoal,
      billingEvent,
      targeting: {
        countries: countries.length > 0 ? countries : ["NG"],
        ageMin: hasSpecialCategory ? 18 : ageMin,
        ageMax: hasSpecialCategory ? 65 : ageMax,
        genders: hasSpecialCategory ? [] : genders,
        advantageAudience,
        advantagePlusPlacements,
        ...(!advantagePlusPlacements ? { publisherPlatforms: platforms } : {}),
      },
      ...(schedulePayload ? { schedule: schedulePayload } : {}),
      adName: adName.trim(),
      headline: headline.trim(),
      primaryText: primaryText.trim(),
      ...(description.trim() ? { description: description.trim() } : {}),
      ...(displayLink.trim() ? { displayLink: displayLink.trim() } : {}),
      ...(urlTags.trim() ? { urlTags: urlTags.trim() } : {}),
      destinationUrl: destinationUrl.trim(),
      ...(mediaUrl.trim() ? { mediaUrl: mediaUrl.trim() } : {}),
      callToActionType: ctaType,
    };
  }

  function validateStep(targetStep: 1 | 2 | 3): string | null {
    if (targetStep === 1) {
      if (!activeAccount) return "Connect a Meta Ad Account before creating a campaign.";
      if (campaignName.trim().length < 2) return "Enter a Campaign Name (at least 2 characters).";
      return null;
    }
    if (targetStep === 2) {
      if (adSetName.trim().length < 2) return "Enter an Ad Set Name (at least 2 characters).";
      if (!activePage) {
        return "Connect an authorized Facebook Page so Meta has a valid promoted object.";
      }
      if (budgetType === "daily") {
        if (dailyBudgetMajor <= 0) return `Enter a valid daily budget in ${activeCurrency}.`;
        if (dailyBudgetMajor < minMajor) {
          return `Daily budget must be at least ${formatAdCurrencyMinor(majorBudgetToMinor(minMajor, activeCurrency), activeCurrency)}.`;
        }
      } else {
        if (lifetimeBudgetMajor <= 0) return `Enter a valid lifetime budget in ${activeCurrency}.`;
        if (!endTime) return "Lifetime budget requires a Schedule End date and time.";
      }
      if (bidStrategy === "COST_CAP" && bidAmountMajor <= 0) {
        return `Enter a positive Cost Cap amount in ${activeCurrency}.`;
      }
      if (optimizationGoal === "OFFSITE_CONVERSIONS" && !pixelId.trim() && !customConversionId.trim()) {
        return "Offsite Conversions requires a Meta Dataset / Pixel ID (or switch Performance Goal to Link Clicks / Landing Page Views).";
      }
      if (countries.length === 0) return "Select at least one target country (ISO-2 code).";
      if (!hasSpecialCategory && ageMin > ageMax) {
        return "Minimum age cannot exceed maximum age.";
      }
      if (!advantagePlusPlacements && platforms.length === 0) {
        return "Select at least one placement platform or enable Advantage+ Placements.";
      }
      if (startTime && endTime && Date.parse(endTime) <= Date.parse(startTime)) {
        return "Schedule end time must be after the start time.";
      }
      return null;
    }
    return null;
  }

  function handleNext(e?: React.MouseEvent<HTMLButtonElement>) {
    e?.preventDefault();
    e?.stopPropagation();
    const err = validateStep(step);
    if (err) {
      setFormError(err);
      return;
    }
    setFormError(null);
    setStep((prev) => (prev === 1 ? 2 : 3));
  }

  async function handleFormSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (step < 3) {
      handleNext();
      return;
    }
    const err1 = validateStep(1);
    if (err1) {
      setStep(1);
      setFormError(err1);
      return;
    }
    const err2 = validateStep(2);
    if (err2) {
      setStep(2);
      setFormError(err2);
      return;
    }
    if (!activeAccount || !activePage) {
      setFormError("Connect both a Meta Ad Account and Facebook Page before launching.");
      return;
    }
    const payload = buildPayload();
    const policy = validateMetaAdCreationPolicy({
      input: {
        ...payload,
        buyingType: payload.buyingType ?? "AUCTION",
        budgetStrategy: payload.budgetStrategy ?? "adset",
        budgetType: payload.budgetType ?? "daily",
        bidStrategy: payload.bidStrategy ?? "LOWEST_COST_WITHOUT_CAP",
        billingEvent: payload.billingEvent ?? "IMPRESSIONS",
        callToActionType: payload.callToActionType ?? "SHOP_NOW",
      },
      adAccount: activeAccount,
    });
    if (!policy.valid) {
      setFormError(policy.issues[0] || "Check campaign fields before submitting to Meta.");
      return;
    }
    setFormError(null);
    await onSubmit(payload);
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#16132B]/50 p-2 sm:p-4 backdrop-blur-[2px]"
      onClick={() => {
        if (!busy) onClose();
      }}
    >
      <form
        onSubmit={(e) => void handleFormSubmit(e)}
        onClick={(e) => e.stopPropagation()}
        className="flex h-[94dvh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl"
      >
        {/* Top Bar */}
        <div className="flex items-center justify-between gap-3 border-b border-[#E5E2F5] bg-[#FAF9FE] px-5 py-3.5">
          <div>
            <h2 className="text-base font-bold text-[#16132B]">
              Create Meta Campaign (PAUSED)
            </h2>
            <p className="text-xs text-[#524E6E]">
              Full 3-level Meta Ads Manager setup · Campaign → Ad Set → Ad (created safely paused)
            </p>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            aria-label="Close campaign builder"
            className="inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-xl border border-[#E5E2F5] bg-white text-[#524E6E] hover:text-[#16132B] disabled:opacity-60"
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        {/* 3-Step Hierarchy Stepper */}
        <div className="flex items-center gap-1.5 border-b border-[#E5E2F5] bg-white px-5 py-2.5 overflow-x-auto">
          {[
            { id: 1 as const, label: "1. Campaign", sub: OBJECTIVE_META.find((o) => o.id === objective)?.label || "Objective", icon: Megaphone },
            { id: 2 as const, label: "2. Ad Set", sub: DESTINATION_LABELS[destinationType].label, icon: Layers },
            { id: 3 as const, label: "3. Ad", sub: adName.trim() || "Creative & Preview", icon: Sparkles },
          ].map((item, idx) => {
            const Icon = item.icon;
            const active = step === item.id;
            const completed = step > item.id;
            return (
              <div key={item.id} className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    if (item.id <= step || !validateStep(1)) {
                      setFormError(null);
                      setStep(item.id);
                    }
                  }}
                  className={`inline-flex cursor-pointer items-center gap-2 rounded-xl border px-3 py-1.5 text-left transition ${
                    active
                      ? "border-[#6039F5] bg-[#F2EEFE] text-[#4C26DC]"
                      : completed
                        ? "border-[#BBF7D0] bg-[#ECFDF3] text-[#166534]"
                        : "border-[#E5E2F5] bg-[#FAF9FE] text-[#524E6E] hover:text-[#16132B]"
                  }`}
                >
                  {completed ? (
                    <CheckCircle2 size={14} aria-hidden="true" />
                  ) : (
                    <Icon size={14} aria-hidden="true" />
                  )}
                  <span className="leading-tight">
                    <span className="block text-xs font-bold">{item.label}</span>
                    <span className="block max-w-[140px] truncate text-[10px] opacity-80">
                      {item.sub}
                    </span>
                  </span>
                </button>
                {idx < 2 && <ArrowRight size={13} className="text-[#C6C0DE]" aria-hidden="true" />}
              </div>
            );
          })}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5">
          {(adAccounts.length === 0 || connectedFbPages.length === 0) && (
            <div className="mb-4 rounded-xl border border-[#FECDCA] bg-[#FEF3F2] p-3.5 text-xs text-[#B42318]">
              <p className="font-bold">Connected Meta Advertising Identity Required</p>
              <p className="mt-1">
                {adAccounts.length === 0 ? "No Meta Ad Account is connected yet. " : ""}
                {connectedFbPages.length === 0
                  ? "An authorized Facebook Page with ADVERTISE permission is required for promoted object and ad creatives."
                  : ""}
              </p>
            </div>
          )}

          {formError && (
            <div
              role="alert"
              className="mb-4 flex items-start gap-2 rounded-xl border border-[#FECDCA] bg-[#FEF3F2] px-3.5 py-2.5 text-xs font-medium text-[#B42318]"
            >
              <AlertTriangle size={15} className="mt-0.5 shrink-0" aria-hidden="true" />
              <span>{formError}</span>
            </div>
          )}

          {/* STEP 1: CAMPAIGN */}
          {step === 1 && (
            <div className="mx-auto max-w-3xl space-y-5">
              <div className="grid grid-cols-1 gap-4 rounded-2xl border border-[#E5E2F5] bg-[#FAF9FE] p-4 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-[#16132B]">
                    Ad Account
                  </label>
                  <select
                    value={adAccountId}
                    onChange={(e) => setAdAccountId(e.target.value)}
                    className="field text-sm"
                    required
                  >
                    {adAccounts.length === 0 ? (
                      <option value="">No Ad Account connected</option>
                    ) : (
                      adAccounts.map((acc) => (
                        <option key={acc.adAccountId} value={acc.adAccountId}>
                          {acc.name} ({acc.currency})
                        </option>
                      ))
                    )}
                  </select>
                  {activeAccount && (
                    <p className="mt-1 text-[11px] text-[#524E6E]">
                      Currency: {activeCurrency} · Min daily budget:{" "}
                      {formatAdCurrencyMinor(
                        majorBudgetToMinor(minMajor, activeCurrency),
                        activeCurrency,
                      )}
                    </p>
                  )}
                </div>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-[#16132B]">
                    Buying Type
                  </label>
                  <select value="AUCTION" disabled className="field text-sm opacity-80">
                    <option value="AUCTION">Auction (Meta standard)</option>
                  </select>
                  <p className="mt-1 text-[11px] text-[#524E6E]">
                    Flexible real-time Meta delivery across placements.
                  </p>
                </div>
              </div>

              <div className="space-y-2.5">
                <label className="block text-xs font-bold uppercase tracking-wide text-[#4C26DC]">
                  Choose a Campaign Objective
                </label>
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                  {OBJECTIVE_META.map((item) => {
                    const Icon = item.icon;
                    const selected = objective === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => handleObjectiveChange(item.id)}
                        className={`flex cursor-pointer items-start gap-3 rounded-xl border p-3.5 text-left transition ${
                          selected
                            ? "border-[#6039F5] bg-[#F2EEFE] ring-1 ring-[#6039F5]"
                            : "border-[#E5E2F5] bg-white hover:border-[#C6C0DE]"
                        }`}
                      >
                        <span
                          className={`mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
                            selected ? "bg-[#6039F5] text-white" : "bg-[#F1EFF9] text-[#4C26DC]"
                          }`}
                        >
                          <Icon size={16} aria-hidden="true" />
                        </span>
                        <span>
                          <span className="block text-sm font-bold text-[#16132B]">
                            {item.label}
                          </span>
                          <span className="mt-0.5 block text-[11px] text-[#524E6E]">
                            {item.summary}
                          </span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-4 rounded-2xl border border-[#E5E2F5] bg-white p-4">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-[#16132B]">
                    Campaign Name
                  </label>
                  <input
                    required
                    value={campaignName}
                    onChange={(e) => setCampaignName(e.target.value)}
                    placeholder="e.g. New Year Sales — Nigeria"
                    className="field text-sm"
                  />
                </div>

                <div>
                  <label className="mb-1.5 block text-xs font-semibold text-[#16132B]">
                    Special Ad Categories
                  </label>
                  <p className="mb-2 text-[11px] text-[#524E6E]">
                    Select any that apply. Selecting one automatically locks audience age to 18–65
                    and gender to All per Meta policy.
                  </p>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {META_SPECIAL_AD_CATEGORIES.map((cat) => {
                      const checked = specialCategories.includes(cat);
                      return (
                        <label
                          key={cat}
                          className={`flex cursor-pointer items-center gap-2 rounded-xl border px-3 py-2 text-xs font-medium ${
                            checked
                              ? "border-[#6039F5] bg-[#F2EEFE] text-[#4C26DC]"
                              : "border-[#E5E2F5] bg-[#FAF9FE] text-[#16132B]"
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleSpecialCategory(cat)}
                          />
                          <span>{SPECIAL_CATEGORY_LABELS[cat] || cat}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>

                <div className="rounded-xl border border-[#E5E2F5] bg-[#FAF9FE] p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="text-xs font-bold text-[#16132B]">
                        Advantage+ Campaign Budget (CBO)
                      </p>
                      <p className="text-[11px] text-[#524E6E]">
                        Choose whether to manage budget at the Ad Set level (recommended for single
                        ad set) or Campaign level.
                      </p>
                    </div>
                    <select
                      value={budgetStrategy}
                      onChange={(e) =>
                        setBudgetStrategy(e.target.value as "adset" | "campaign")
                      }
                      className="field w-auto text-xs font-semibold"
                    >
                      <option value="adset">Ad Set budget (ABO)</option>
                      <option value="campaign">Campaign budget (CBO)</option>
                    </select>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* STEP 2: AD SET */}
          {step === 2 && (
            <div className="mx-auto max-w-3xl space-y-4">
              <div className="space-y-3 rounded-2xl border border-[#E5E2F5] bg-white p-4">
                <p className="text-xs font-bold uppercase tracking-wide text-[#4C26DC]">
                  Ad Set Name &amp; Conversion Location
                </p>
                <div>
                  <label className="mb-1 block text-xs font-semibold text-[#16132B]">
                    Ad Set Name
                  </label>
                  <input
                    required
                    value={adSetName}
                    onChange={(e) => setAdSetName(e.target.value)}
                    className="field text-sm"
                  />
                </div>

                <div>
                  <label className="mb-1.5 block text-xs font-semibold text-[#16132B]">
                    Conversion Location (Destination Type)
                  </label>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {allowedDestinations.map((dest) => {
                      const active = destinationType === dest;
                      return (
                        <button
                          key={dest}
                          type="button"
                          onClick={() => handleDestinationChange(dest)}
                          className={`cursor-pointer rounded-xl border p-2.5 text-left transition ${
                            active
                              ? "border-[#6039F5] bg-[#F2EEFE] text-[#4C26DC]"
                              : "border-[#E5E2F5] bg-[#FAF9FE] text-[#16132B] hover:border-[#C6C0DE]"
                          }`}
                        >
                          <span className="block text-xs font-bold">
                            {DESTINATION_LABELS[dest].label}
                          </span>
                          <span className="block text-[11px] opacity-80">
                            {DESTINATION_LABELS[dest].hint}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-[#16132B]">
                      Performance Goal (Optimization Goal)
                    </label>
                    <select
                      value={optimizationGoal}
                      onChange={(e) => {
                        const nextGoal = e.target.value as (typeof META_OPTIMIZATION_GOALS)[number];
                        setOptimizationGoal(nextGoal);
                        if (nextGoal !== "LINK_CLICKS" && billingEvent === "LINK_CLICKS") {
                          setBillingEvent("IMPRESSIONS");
                        }
                      }}
                      className="field text-sm"
                    >
                      {allowedGoals.map((goal) => (
                        <option key={goal} value={goal}>
                          {formatGoalLabel(goal)} ({goal})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-[#16132B]">
                      When You Get Charged (Billing Event)
                    </label>
                    <select
                      value={billingEvent}
                      onChange={(e) =>
                        setBillingEvent(e.target.value as "IMPRESSIONS" | "LINK_CLICKS")
                      }
                      className="field text-sm"
                    >
                      <option value="IMPRESSIONS">Impressions (Meta default)</option>
                      {optimizationGoal === "LINK_CLICKS" && (
                        <option value="LINK_CLICKS">Link Clicks</option>
                      )}
                    </select>
                  </div>
                </div>

                {/* Promoted Object — fixes Meta's "selected object to promote" error */}
                <div className="rounded-xl border border-[#DDD6FE] bg-[#F5F3FF] p-3.5 space-y-3">
                  <div className="flex items-start gap-2">
                    <Target size={15} className="mt-0.5 shrink-0 text-[#4C26DC]" aria-hidden="true" />
                    <div>
                      <p className="text-xs font-bold text-[#312E81]">
                        Object to Promote (Sent as Meta <span className="font-mono">promoted_object</span>)
                      </p>
                      <p className="text-[11px] text-[#524E6E]">
                        {usesPixelPromotedObject
                          ? "Website conversion tracking requires your Meta Dataset / Pixel ID and conversion event."
                          : usesPagePromotedObject
                            ? `Meta will bind this Ad Set to Facebook Page "${activePage?.name || "Select Page"}" (${activePage?.assetId || "missing"}) so Ad creation succeeds.`
                            : "Website link traffic uses your creative destination URL. You can optionally attach a Meta Pixel ID below for attribution."}
                      </p>
                    </div>
                  </div>

                  {(usesPagePromotedObject || connectedFbPages.length > 0) && (
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-[#16132B]">
                        Facebook Page
                      </label>
                      <select
                        value={pageId}
                        onChange={(e) => setPageId(e.target.value)}
                        className="field text-sm bg-white"
                        required
                      >
                        {connectedFbPages.length === 0 ? (
                          <option value="">No authorized Page connected</option>
                        ) : (
                          connectedFbPages.map((p) => (
                            <option key={p.assetId} value={p.assetId}>
                              {p.name} ({p.assetId})
                            </option>
                          ))
                        )}
                      </select>
                    </div>
                  )}

                  {(destinationType === "WEBSITE" || optimizationGoal === "OFFSITE_CONVERSIONS") && (
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-[#16132B]">
                          Meta Dataset / Pixel ID{" "}
                          {optimizationGoal === "OFFSITE_CONVERSIONS" ? "*" : "(Optional)"}
                        </label>
                        <input
                          value={pixelId}
                          onChange={(e) => setPixelId(e.target.value)}
                          placeholder="e.g. 123456789012345"
                          className="field bg-white text-sm font-mono"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-[#16132B]">
                          Conversion Event
                        </label>
                        <select
                          value={customEventType}
                          onChange={(e) =>
                            setCustomEventType(e.target.value as MetaConversionEventType)
                          }
                          className="field bg-white text-sm"
                        >
                          {META_CONVERSION_EVENTS.map((ev) => (
                            <option key={ev} value={ev}>
                              {ev.replace(/_/g, " ")}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-[#16132B]">
                          Custom Conversion ID (Optional)
                        </label>
                        <input
                          value={customConversionId}
                          onChange={(e) => setCustomConversionId(e.target.value)}
                          placeholder="Optional"
                          className="field bg-white text-sm font-mono"
                        />
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {/* Budget, Bid & Schedule */}
              <div className="space-y-3 rounded-2xl border border-[#E5E2F5] bg-white p-4">
                <p className="text-xs font-bold uppercase tracking-wide text-[#4C26DC]">
                  Budget, Bid Strategy &amp; Schedule
                </p>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-[#16132B]">
                      Budget Type
                    </label>
                    <select
                      value={budgetType}
                      onChange={(e) => setBudgetType(e.target.value as "daily" | "lifetime")}
                      className="field text-sm"
                    >
                      <option value="daily">Daily budget</option>
                      <option value="lifetime">Lifetime budget</option>
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-[#16132B]">
                      {budgetType === "daily" ? "Daily" : "Lifetime"} Amount ({activeCurrency})
                    </label>
                    {budgetType === "daily" ? (
                      <input
                        type="number"
                        min={minMajor}
                        step={getMetaCurrencyMinorFactor(activeCurrency) === 1 ? 1 : 0.01}
                        value={dailyBudgetMajor}
                        onChange={(e) =>
                          setDailyBudgetMajor(Math.max(0, Number(e.target.value) || 0))
                        }
                        className="field text-sm tabular-nums"
                      />
                    ) : (
                      <input
                        type="number"
                        min={minMajor}
                        step={getMetaCurrencyMinorFactor(activeCurrency) === 1 ? 1 : 0.01}
                        value={lifetimeBudgetMajor}
                        onChange={(e) =>
                          setLifetimeBudgetMajor(Math.max(0, Number(e.target.value) || 0))
                        }
                        className="field text-sm tabular-nums"
                      />
                    )}
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-[#16132B]">
                      Bid Strategy
                    </label>
                    <select
                      value={bidStrategy}
                      onChange={(e) =>
                        setBidStrategy(e.target.value as "LOWEST_COST_WITHOUT_CAP" | "COST_CAP")
                      }
                      className="field text-sm"
                    >
                      <option value="LOWEST_COST_WITHOUT_CAP">Highest volume (Recommended)</option>
                      <option value="COST_CAP">Cost per result goal</option>
                    </select>
                  </div>
                </div>

                {bidStrategy === "COST_CAP" && (
                  <div className="max-w-xs">
                    <label className="mb-1 block text-xs font-semibold text-[#16132B]">
                      Cost Cap Bid ({activeCurrency})
                    </label>
                    <input
                      type="number"
                      min={1}
                      step={getMetaCurrencyMinorFactor(activeCurrency) === 1 ? 1 : 0.01}
                      value={bidAmountMajor}
                      onChange={(e) => setBidAmountMajor(Math.max(0, Number(e.target.value) || 0))}
                      className="field text-sm tabular-nums"
                    />
                  </div>
                )}

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-[#16132B]">
                      Schedule Start (Optional)
                    </label>
                    <input
                      type="datetime-local"
                      value={startTime}
                      onChange={(e) => setStartTime(e.target.value)}
                      className="field text-xs"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-[#16132B]">
                      Schedule End {budgetType === "lifetime" ? "(Required)" : "(Optional)"}
                    </label>
                    <input
                      type="datetime-local"
                      value={endTime}
                      onChange={(e) => setEndTime(e.target.value)}
                      className="field text-xs"
                    />
                  </div>
                </div>
              </div>

              {/* Audience & Placements */}
              <div className="space-y-3 rounded-2xl border border-[#E5E2F5] bg-white p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs font-bold uppercase tracking-wide text-[#4C26DC]">
                    Audience &amp; Placements
                  </p>
                  <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-semibold text-[#16132B]">
                    <input
                      type="checkbox"
                      checked={advantageAudience}
                      onChange={(e) => setAdvantageAudience(e.target.checked)}
                    />
                    <span>Advantage+ Audience</span>
                  </label>
                </div>

                {advantageAudience && !hasSpecialCategory && (ageMax < 65 || ageMin > 25) && (
                  <p className="rounded-lg border border-[#DDD6FE] bg-[#F5F3FF] px-3 py-2 text-[11px] text-[#312E81]">
                    With Advantage+ Audience enabled, Meta treats age{" "}
                    <strong>
                      {ageMin}–{ageMax}
                    </strong>{" "}
                    as a suggestion (<span className="font-mono">age_range</span>) while keeping
                    hard max age at 65. Turn off Advantage+ Audience for a strict age cap.
                  </p>
                )}

                <div>
                  <label className="mb-1 block text-xs font-semibold text-[#16132B]">
                    Locations (ISO-2 countries)
                  </label>
                  <div className="mb-2 flex flex-wrap gap-1.5">
                    {QUICK_COUNTRIES.map((code) => {
                      const active = countries.includes(code);
                      return (
                        <button
                          key={code}
                          type="button"
                          onClick={() => toggleCountry(code)}
                          className={`inline-flex cursor-pointer items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-bold ${
                            active
                              ? "border-[#6039F5] bg-[#F2EEFE] text-[#4C26DC]"
                              : "border-[#E5E2F5] bg-[#FAF9FE] text-[#524E6E]"
                          }`}
                        >
                          <Globe size={11} aria-hidden="true" />
                          <span>{code}</span>
                        </button>
                      );
                    })}
                  </div>
                  <input
                    value={countriesInput}
                    onChange={(e) => setCountriesInput(e.target.value.toUpperCase())}
                    placeholder="NG, GH, KE"
                    className="field text-sm font-mono uppercase"
                  />
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-[#16132B]">
                      Age Min
                    </label>
                    <input
                      type="number"
                      min={18}
                      max={65}
                      disabled={hasSpecialCategory}
                      value={hasSpecialCategory ? 18 : ageMin}
                      onChange={(e) =>
                        setAgeMin(Math.max(18, Math.min(65, Number(e.target.value) || 18)))
                      }
                      className="field text-sm tabular-nums disabled:opacity-60"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-[#16132B]">
                      Age Max
                    </label>
                    <input
                      type="number"
                      min={18}
                      max={65}
                      disabled={hasSpecialCategory}
                      value={hasSpecialCategory ? 65 : ageMax}
                      onChange={(e) =>
                        setAgeMax(Math.max(18, Math.min(65, Number(e.target.value) || 65)))
                      }
                      className="field text-sm tabular-nums disabled:opacity-60"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-[#16132B]">
                      Gender
                    </label>
                    <select
                      disabled={hasSpecialCategory}
                      value={
                        hasSpecialCategory
                          ? "all"
                          : genders[0] === 1
                            ? "men"
                            : genders[0] === 2
                              ? "women"
                              : "all"
                      }
                      onChange={(e) =>
                        setGenders(
                          e.target.value === "men" ? [1] : e.target.value === "women" ? [2] : [],
                        )
                      }
                      className="field text-sm disabled:opacity-60"
                    >
                      <option value="all">All Genders</option>
                      <option value="women">Women</option>
                      <option value="men">Men</option>
                    </select>
                  </div>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-semibold text-[#16132B]">
                    Placements
                  </label>
                  <select
                    value={advantagePlusPlacements ? "advantage" : "manual"}
                    onChange={(e) => setAdvantagePlusPlacements(e.target.value === "advantage")}
                    className="field text-sm"
                  >
                    <option value="advantage">Advantage+ Placements (Recommended)</option>
                    <option value="manual">Manual Placements</option>
                  </select>
                  {!advantagePlusPlacements && (
                    <div className="mt-2 flex flex-wrap gap-2">
                      {META_PUBLISHER_PLATFORMS.map((plat) => {
                        const active = platforms.includes(plat);
                        return (
                          <button
                            key={plat}
                            type="button"
                            onClick={() =>
                              setPlatforms((cur) =>
                                cur.includes(plat) ? cur.filter((x) => x !== plat) : [...cur, plat],
                              )
                            }
                            className={`cursor-pointer rounded-lg border px-2.5 py-1 text-xs font-semibold capitalize ${
                              active
                                ? "border-[#6039F5] bg-[#F2EEFE] text-[#4C26DC]"
                                : "border-[#E5E2F5] bg-white text-[#524E6E]"
                            }`}
                          >
                            {plat.replace("_", " ")}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* STEP 3: AD & LIVE PREVIEW */}
          {step === 3 && (
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
              <div className="space-y-4 lg:col-span-7">
                <div className="space-y-3 rounded-2xl border border-[#E5E2F5] bg-white p-4">
                  <p className="text-xs font-bold uppercase tracking-wide text-[#4C26DC]">
                    Ad Identity
                  </p>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-[#16132B]">
                      Ad Name
                    </label>
                    <input
                      required
                      value={adName}
                      onChange={(e) => setAdName(e.target.value)}
                      className="field text-sm"
                    />
                  </div>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-[#16132B]">
                        Facebook Page
                      </label>
                      <select
                        value={pageId}
                        onChange={(e) => setPageId(e.target.value)}
                        className="field text-sm"
                        required
                      >
                        {connectedFbPages.length === 0 ? (
                          <option value="">No authorized Page connected</option>
                        ) : (
                          connectedFbPages.map((p) => (
                            <option key={p.assetId} value={p.assetId}>
                              {p.name}
                            </option>
                          ))
                        )}
                      </select>
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-[#16132B]">
                        Instagram Account (Optional)
                      </label>
                      <select
                        value={instagramActorId}
                        onChange={(e) => setInstagramActorId(e.target.value)}
                        className="field text-sm"
                      >
                        <option value="">Use Facebook Page only</option>
                        {connectedIgAccounts.map((ig) => (
                          <option key={ig.assetId} value={ig.assetId}>
                            {ig.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                </div>

                <div className="space-y-3 rounded-2xl border border-[#E5E2F5] bg-white p-4">
                  <p className="text-xs font-bold uppercase tracking-wide text-[#4C26DC]">
                    Ad Creative &amp; Destination
                  </p>
                  <div>
                    <label className="mb-1 flex items-center justify-between text-xs font-semibold text-[#16132B]">
                      <span>Primary Text</span>
                      <span className="font-normal text-[#524E6E] tabular-nums">
                        {primaryText.length}/500
                      </span>
                    </label>
                    <textarea
                      required
                      rows={3}
                      maxLength={500}
                      value={primaryText}
                      onChange={(e) => setPrimaryText(e.target.value)}
                      className="field text-sm"
                    />
                  </div>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 flex items-center justify-between text-xs font-semibold text-[#16132B]">
                        <span>Headline</span>
                        <span className="font-normal text-[#524E6E] tabular-nums">
                          {headline.length}/120
                        </span>
                      </label>
                      <input
                        required
                        maxLength={120}
                        value={headline}
                        onChange={(e) => setHeadline(e.target.value)}
                        className="field text-sm"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-[#16132B]">
                        Call to Action
                      </label>
                      <select
                        value={ctaType}
                        onChange={(e) => setCtaType(e.target.value as MetaAdCallToActionType)}
                        className="field text-sm"
                      >
                        {META_CTA_TYPES.map((cta) => (
                          <option key={cta} value={cta}>
                            {cta.replace(/_/g, " ")}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-[#16132B]">
                      Description (Optional)
                    </label>
                    <input
                      maxLength={250}
                      value={description}
                      onChange={(e) => setDescription(e.target.value)}
                      placeholder="Short supporting line under the headline"
                      className="field text-sm"
                    />
                  </div>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-[#16132B]">
                        Destination URL (https://)
                      </label>
                      <input
                        type="url"
                        required
                        value={destinationUrl}
                        onChange={(e) => setDestinationUrl(e.target.value)}
                        className="field text-sm"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-[#16132B]">
                        Display Link (Optional)
                      </label>
                      <input
                        value={displayLink}
                        onChange={(e) => setDisplayLink(e.target.value)}
                        placeholder="selliboo.com.ng"
                        className="field text-sm"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-[#16132B]">
                      Creative Image URL (Optional, https://)
                    </label>
                    <input
                      type="url"
                      value={mediaUrl}
                      onChange={(e) => setMediaUrl(e.target.value)}
                      placeholder="https://your-store.com/product-photo.jpg"
                      className="field text-sm"
                    />
                  </div>
                </div>

                <div className="space-y-2 rounded-2xl border border-[#E5E2F5] bg-[#FAF9FE] p-4">
                  <p className="text-xs font-bold uppercase tracking-wide text-[#4C26DC]">
                    Tracking (Optional)
                  </p>
                  <label className="block text-xs font-semibold text-[#16132B]">
                    URL Parameters (<span className="font-mono">url_tags</span>)
                  </label>
                  <input
                    value={urlTags}
                    onChange={(e) => setUrlTags(e.target.value)}
                    placeholder="utm_source=meta&utm_medium=paid_social&utm_campaign=sales"
                    className="field bg-white text-xs font-mono"
                  />
                </div>
              </div>

              {/* Right Column: Live Ad Preview & Summary */}
              <div className="space-y-4 lg:col-span-5">
                <div className="rounded-2xl border border-[#E5E2F5] bg-[#FAF9FE] p-4">
                  <p className="mb-3 text-xs font-bold uppercase tracking-wide text-[#4C26DC]">
                    Live Feed Ad Preview
                  </p>
                  <div className="overflow-hidden rounded-xl border border-[#E5E2F5] bg-white shadow-sm">
                    <div className="flex items-center gap-2.5 px-3.5 py-2.5">
                      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#6039F5] text-xs font-bold text-white">
                        {(activePage?.name || "S").slice(0, 1).toUpperCase()}
                      </div>
                      <div className="min-w-0">
                        <p className="truncate text-xs font-bold text-[#16132B]">
                          {activePage?.name || "Facebook Page"}
                        </p>
                        <p className="text-[10px] text-[#524E6E]">Sponsored</p>
                      </div>
                    </div>
                    <p className="px-3.5 pb-2.5 text-xs text-[#16132B] whitespace-pre-wrap">
                      {primaryText || "Your primary ad text appears here…"}
                    </p>
                    {mediaUrl.trim() ? (
                      <div className="aspect-[16/10] w-full overflow-hidden bg-[#F1EFF9]">
                        <img
                          src={mediaUrl}
                          alt="Ad creative preview"
                          className="h-full w-full object-cover"
                        />
                      </div>
                    ) : (
                      <div className="flex aspect-[16/9] w-full items-center justify-center bg-gradient-to-br from-[#F2EEFE] to-[#E9E3FC] text-xs font-semibold text-[#4C26DC]">
                        Optional image preview
                      </div>
                    )}
                    <div className="flex items-center justify-between gap-3 border-t border-[#E5E2F5] bg-[#FAF9FE] px-3.5 py-2.5">
                      <div className="min-w-0">
                        <p className="truncate text-[10px] uppercase tracking-wide text-[#524E6E]">
                          {previewDisplayLink}
                        </p>
                        <p className="truncate text-xs font-bold text-[#16132B]">
                          {headline || "Your headline"}
                        </p>
                        {description.trim() && (
                          <p className="truncate text-[11px] text-[#524E6E]">{description}</p>
                        )}
                      </div>
                      <span className="shrink-0 rounded-lg border border-[#C6C0DE] bg-white px-2.5 py-1.5 text-[11px] font-bold text-[#16132B]">
                        {ctaType.replace(/_/g, " ")}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="rounded-2xl border border-[#BBF7D0] bg-[#ECFDF3] p-4 text-xs text-[#166534] space-y-1.5">
                  <div className="flex items-center gap-1.5 font-bold">
                    <ShieldCheck size={15} aria-hidden="true" />
                    <span>Launch Summary (Safe PAUSED Mode)</span>
                  </div>
                  <p>
                    <strong>Objective:</strong> {OBJECTIVE_META.find((o) => o.id === objective)?.label} ·{" "}
                    <strong>Destination:</strong> {DESTINATION_LABELS[destinationType].label}
                  </p>
                  <p>
                    <strong>Promoted Object:</strong>{" "}
                    {usesPixelPromotedObject
                      ? `Pixel ${pixelId || "(required)"} · ${customEventType}`
                      : usesPagePromotedObject
                        ? `Page ${activePage?.name || "—"}`
                        : "Website URL"}
                  </p>
                  <p>
                    <strong>Budget:</strong>{" "}
                    {formatAdCurrencyMinor(
                      majorBudgetToMinor(
                        budgetType === "daily" ? dailyBudgetMajor : lifetimeBudgetMajor,
                        activeCurrency,
                      ),
                      activeCurrency,
                    )}{" "}
                    ({budgetType === "daily" ? "daily" : "lifetime"} ·{" "}
                    {budgetStrategy === "campaign" ? "CBO" : "Ad Set"})
                  </p>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer Controls */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#E5E2F5] bg-[#FAF9FE] px-5 py-3.5">
          <div>
            {step > 1 ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setFormError(null);
                  setStep((prev) => (prev === 3 ? 2 : 1));
                }}
                className="btn btn-ghost btn-sm inline-flex items-center gap-1.5"
              >
                <ArrowLeft size={14} aria-hidden="true" />
                <span>Back</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={busy}
                onClick={onClose}
                className="btn btn-ghost btn-sm"
              >
                Cancel
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            {step < 3 ? (
              <button
                key="wizard-next"
                type="button"
                disabled={busy}
                onClick={(e) => handleNext(e)}
                className="btn btn-primary btn-sm inline-flex items-center gap-1.5"
              >
                <span>Next: {step === 1 ? "Ad Set" : "Ad Creative"}</span>
                <ArrowRight size={14} aria-hidden="true" />
              </button>
            ) : (
              <button
                key="wizard-submit"
                type="submit"
                disabled={busy || adAccounts.length === 0 || connectedFbPages.length === 0}
                className="btn btn-primary btn-sm inline-flex items-center gap-1.5"
              >
                {busy && <Loader2 size={14} className="animate-spin" aria-hidden="true" />}
                <span>{busy ? "Creating on Meta…" : "Create Hierarchy as PAUSED"}</span>
              </button>
            )}
          </div>
        </div>
      </form>
    </div>
  );
}
