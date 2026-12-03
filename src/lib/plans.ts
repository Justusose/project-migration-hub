export type Plan = {
  id: "free" | "starter" | "growth" | "pro";
  name: string;
  price: number; // naira per month
  adDays: number; // days of managed social media ads included each month
  tagline: string;
  features: string[];
  highlight?: boolean;
};

export const PLANS: Plan[] = [
  {
    id: "free",
    name: "Free",
    price: 0,
    adDays: 0,
    tagline: "Try selliboo on your next orders.",
    features: [
      "One inbox for WhatsApp",
      "Up to 30 orders a month",
      "Payment links with confirmation",
      "Customer records",
      "Simple shop page",
    ],
  },
  {
    id: "starter",
    name: "Starter",
    price: 7500,
    adDays: 3,
    tagline: "For sellers doing a few sales a day.",
    features: [
      "Everything in Free",
      "Unlimited orders",
      "WhatsApp and Instagram in one inbox",
      "Automatic receipts",
      "3 follow-up rules",
    ],
  },
  {
    id: "growth",
    name: "Growth",
    price: 15000,
    adDays: 7,
    tagline: "For busy shops that want repeat buyers.",
    highlight: true,
    features: [
      "Everything in Starter",
      "Unlimited follow-up rules",
      "Weekly sales brief",
      "Product catalog with stock",
      "Custom shop link",
    ],
  },
  {
    id: "pro",
    name: "Pro",
    price: 35000,
    adDays: 14,
    tagline: "For growing brands with a team.",
    features: [
      "Everything in Growth",
      "Staff accounts",
      "Priority hands-on setup",
      "Advanced insights",
      "Priority support",
    ],
  },
];

export const naira = (n: number) => "₦" + n.toLocaleString("en-NG");

export type UnifiedPlanId = Plan["id"];

export interface UnifiedPlanSpec extends Plan {
  monthlyCredits: number;
  seats: string;
  channelsSummary: string;
  audience: string;
}

export const UNIFIED_PLAN_SPECS: readonly UnifiedPlanSpec[] = [
  {
    ...PLANS[0]!,
    monthlyCredits: 250,
    seats: "1 team member",
    channelsSummary: "WhatsApp & Storefront",
    audience: "For solo sellers launching on WhatsApp",
  },
  {
    ...PLANS[1]!,
    monthlyCredits: 1000,
    seats: "Up to 2 team members",
    channelsSummary: "WhatsApp, Instagram & 3 ad days/mo",
    audience: "For sellers doing a few sales a day",
  },
  {
    ...PLANS[2]!,
    monthlyCredits: 3500,
    seats: "Up to 5 team members",
    channelsSummary: "All channels, AI replies & 7 ad days/mo",
    audience: "For busy shops wanting repeat buyers",
  },
  {
    ...PLANS[3]!,
    monthlyCredits: 10000,
    seats: "Unlimited team members",
    channelsSummary: "Priority Meta & TikTok sync + 14 ad days/mo",
    audience: "For growing brands with a team",
  },
];

export const UNIFIED_TOPUP_PACKS = {
  pack_500: { label: "500 message credits", priceNgn: 3500, credits: 500 },
  pack_2000: { label: "2,000 message credits", priceNgn: 12000, credits: 2000 },
  pack_5000: { label: "5,000 message credits", priceNgn: 25000, credits: 5000 },
} as const;

export function normalizePlanId(raw: string | null | undefined): UnifiedPlanId {
  const clean = (raw ?? "").trim().toLowerCase();
  if (clean === "business" || clean === "pro") return "pro";
  if (clean === "growth") return "growth";
  if (clean === "starter") return "starter";
  return "free";
}

export function getUnifiedPlanSpec(raw: string | null | undefined): UnifiedPlanSpec {
  const id = normalizePlanId(raw);
  return UNIFIED_PLAN_SPECS.find((p) => p.id === id) ?? UNIFIED_PLAN_SPECS[0]!;
}
