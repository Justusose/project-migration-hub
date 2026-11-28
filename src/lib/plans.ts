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
