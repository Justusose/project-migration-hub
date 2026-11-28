import { createFileRoute } from "@tanstack/react-router";
import { PublicLayout, CtaBand } from "@/components/public-site";

const TITLE = "How selliboo works — a day in your shop";
const DESC =
  "Follow Ngozi, a Lagos fashion seller, through one day with selliboo: faster replies, confirmed payments, locked deliveries and buyers who come back.";

export const Route = createFileRoute("/how-it-works")({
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
  component: How,
});

const scenes = [
  [
    "Morning",
    "The enquiry",
    "Tunde asks on Instagram if size 44 is available. Before, he waited and left. Now it sits at the top of Ngozi’s inbox with a reply ready. She taps Send, and he has an answer in minutes.",
  ],
  [
    "Midday",
    "The order",
    "Chioma wants the Ankara two-piece in size 12. selliboo fills the order card at ₦28,000, asks for the delivery area, adds ₦3,000 for Yaba and drafts a ₦31,000 quote with a payment link. Ngozi checks it and approves.",
  ],
  [
    "Afternoon",
    "The payment",
    "Chioma pays. When the money actually settles, the card turns Paid, a receipt goes to Chioma and Ngozi gets a notification. If Chioma only sends a screenshot, the card says “Awaiting bank confirmation”.",
  ],
  [
    "Evening",
    "The delivery",
    "Ngozi packs the order and taps “Mark delivered”, a button that stays locked until payment is confirmed. Chioma gets a delivery update.",
  ],
  [
    "Weeks later",
    "The repeat order",
    "Kemi bought three weeks ago. selliboo drafts a friendly reorder reminder, Ngozi approves it, and Kemi orders again.",
  ],
];

function How() {
  return (
    <PublicLayout>
      <section className="bg-[#F7F6FC] py-16 lg:py-24">
        <div className="mx-auto max-w-[1200px] px-6">
          <div className="max-w-3xl">
            <p className="text-xs font-bold uppercase tracking-[0.14em] text-[#6039F5]">
              How it works
            </p>
            <h1 className="mt-4 text-balance text-4xl font-bold leading-[1.06] tracking-tight text-[#16132B] sm:text-5xl lg:text-[56px]">
              One day in a shop that runs on selliboo.
            </h1>
            <p className="mt-5 text-lg leading-relaxed text-[#524E6E]">
              Ngozi sells Ankara outfits from her phone in Lagos. No staff, no time to learn
              software. Here's what changes.
            </p>
          </div>
        </div>
      </section>

      <section className="bg-white py-16 lg:py-20">
        <div className="mx-auto max-w-[880px] px-6">
          <ol className="flex flex-col gap-5">
            {scenes.map(([when, t, d], i) => (
              <li
                key={t}
                className="flex flex-wrap gap-6 rounded-2xl border border-[#E5E2F5] bg-white p-6"
              >
                <div className="w-28 shrink-0">
                  <p className="text-sm font-bold text-[#6039F5]">{when}</p>
                  <p className="mt-1 text-xs font-medium text-[#787296]">Step {i + 1}</p>
                </div>
                <div className="min-w-[260px] flex-1">
                  <h2 className="text-xl font-bold text-[#16132B]">{t}</h2>
                  <p className="mt-2.5 text-base leading-relaxed text-[#383453]">{d}</p>
                </div>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section className="bg-[#16132B] py-16 text-[#F7F6FC] lg:py-20">
        <div className="mx-auto max-w-[1200px] px-6">
          <h2 className="max-w-2xl text-balance text-3xl font-bold text-white sm:text-4xl">
            What your customers notice
          </h2>
          <div className="mt-10 grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-4">
            {[
              [
                "Same chat",
                "The number they already know. No app to install, nothing to sign up for.",
              ],
              [
                "Clear payment",
                "An exact amount and a safe way to pay, with confirmation when it lands.",
              ],
              ["Receipts and updates", "Proof the order is real and on its way."],
              ["Respectful reminders", "Relevant, occasional, and easy to stop."],
            ].map(([t, d]) => (
              <div key={t} className="rounded-2xl border border-white/12 bg-white/[0.05] p-6">
                <h3 className="text-lg font-bold text-[#D8FA78]">{t}</h3>
                <p className="mt-2.5 text-sm leading-relaxed text-[#C8C3E6]">{d}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <CtaBand />
    </PublicLayout>
  );
}
