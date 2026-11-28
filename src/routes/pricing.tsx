import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { PublicLayout, CtaBand, PlanCards } from "@/components/public-site";

const TITLE = "Pricing — selliboo plans with social ads included";
const DESC =
  "Start on selliboo for free. Paid plans include days of Facebook and Instagram ads run for you every month. Prices in naira.";

export const Route = createFileRoute("/pricing")({
  head: () => ({
    meta: [
      { title: TITLE },
      { name: "description", content: DESC },
      { property: "og:title", content: TITLE },
      { property: "og:description", content: DESC },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: Pricing,
});

const faqs = [
  [
    "What is an ad day?",
    "One ad day is one full day of your Facebook and Instagram ad running to buyers near you. We set it up from your products, and people who tap it land in your inbox.",
  ],
  [
    "Do unused ad days roll over?",
    "Ad days are given each month on your plan. Talk to us when you sign up if you want to plan a bigger campaign.",
  ],
  [
    "Is the Free plan really free?",
    "Yes. No card needed. Use it on your real orders and upgrade only when it pays for itself.",
  ],
  [
    "Will my customers need to download anything?",
    "No. They keep chatting with you on the same WhatsApp number and Instagram account.",
  ],
  ["Can I change plans later?", "Yes, move up or down any time from Settings."],
];

function Pricing() {
  const [open, setOpen] = useState<number | null>(0);
  return (
    <PublicLayout>
      <section className="bg-[#F7F6FC] py-16 lg:py-20">
        <div className="mx-auto max-w-3xl px-6 text-center">
          <p className="text-xs font-bold uppercase tracking-[0.14em] text-[#6039F5]">Pricing</p>
          <h1 className="mt-4 text-balance text-4xl font-bold leading-[1.06] tracking-tight text-[#16132B] sm:text-5xl lg:text-[56px]">
            Simple plans. Ads included.
          </h1>
          <p className="mt-5 text-lg leading-relaxed text-[#524E6E]">
            Start free on your real orders. When you're ready to grow, every paid plan comes with
            days of social media ads run for you.
          </p>
        </div>
      </section>

      <section className="bg-white py-14 lg:py-20">
        <div className="mx-auto max-w-[1200px] px-6">
          <PlanCards />
        </div>
      </section>

      <section className="bg-white pb-20 pt-4">
        <div className="mx-auto max-w-[820px] px-6">
          <h2 className="text-3xl font-bold text-[#16132B]">Questions</h2>
          <div className="mt-5 border-t border-[#E5E2F5]">
            {faqs.map(([q, a], i) => (
              <div key={q} className="border-b border-[#E5E2F5]">
                <button
                  type="button"
                  aria-expanded={open === i}
                  onClick={() => setOpen(open === i ? null : i)}
                  className="flex w-full items-center justify-between gap-4 py-5 text-left text-lg font-semibold text-[#16132B]"
                >
                  <span>{q}</span>
                  <span aria-hidden="true" className="text-xl text-[#6039F5]">
                    {open === i ? "−" : "+"}
                  </span>
                </button>
                {open === i && <p className="pb-5 text-sm leading-relaxed text-[#524E6E]">{a}</p>}
              </div>
            ))}
          </div>
        </div>
      </section>

      <CtaBand />
    </PublicLayout>
  );
}
