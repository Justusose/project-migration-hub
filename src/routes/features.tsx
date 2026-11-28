import { createFileRoute } from "@tanstack/react-router";
import { PublicLayout, CtaBand, Check } from "@/components/public-site";

const TITLE = "Features — selliboo for social sellers";
const DESC =
  "One inbox for WhatsApp and Instagram, order cards, confirmed payments, customer records, approved follow-ups, a shop page and a weekly brief.";

export const Route = createFileRoute("/features")({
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
  component: Features,
});

const features: [string, string, string[]][] = [
  [
    "Today",
    "The one screen you open morning and evening.",
    [
      "Replies and follow-ups waiting for your OK",
      "Money confirmed today, waiting and unpaid",
      "What needs action across every chat",
    ],
  ],
  [
    "One inbox",
    "WhatsApp and Instagram together, under your own number and name.",
    [
      "Sorted by what needs you first",
      "Suggested replies from your product list",
      "Saved quick replies and private notes",
    ],
  ],
  [
    "Orders",
    "Every sale on a card, from enquiry to repeat purchase.",
    [
      "Items, sizes, delivery area and total",
      "Moves itself as things happen",
      "Delivery fee and “Mark delivered”",
    ],
  ],
  [
    "Payments",
    "Know who has paid without opening your bank app.",
    [
      "A payment link for every order",
      "Paid, part-paid, overpaid or expired",
      "Automatic receipts after confirmation",
    ],
  ],
  [
    "Customers",
    "Remember every buyer and bring them back.",
    [
      "Profiles built from orders and chats",
      "Tags, sizes and notes",
      "Opt-outs respected right away",
    ],
  ],
  [
    "Follow-ups",
    "Turn one sale into repeat business.",
    ["Thank-you and review request", "Unpaid-order nudge", "Reorder reminder you approve"],
  ],
  [
    "Catalog & shop page",
    "Correct prices in every quote, and a link to share.",
    [
      "Products with naira prices and photos",
      "Delivery fees by area",
      "A shop page that sends orders straight in",
    ],
  ],
  [
    "Insights",
    "Where your money and customers are, every week.",
    ["Sales and best sellers", "Unpaid orders and quiet customers", "One suggested next step"],
  ],
  [
    "Social ads",
    "Included in every paid plan.",
    [
      "Facebook and Instagram ads run for you",
      "Measured in ad days each month",
      "Buyers land straight in your inbox",
    ],
  ],
];

function Features() {
  return (
    <PublicLayout>
      <section className="bg-[#F7F6FC] py-16 lg:py-24">
        <div className="mx-auto max-w-[1200px] px-6">
          <div className="max-w-3xl">
            <p className="text-xs font-bold uppercase tracking-[0.14em] text-[#6039F5]">Features</p>
            <h1 className="mt-4 text-balance text-4xl font-bold leading-[1.06] tracking-tight text-[#16132B] sm:text-5xl lg:text-[56px]">
              Everything an order needs, nothing it doesn't.
            </h1>
            <p className="mt-5 text-lg leading-relaxed text-[#524E6E]">
              selliboo is built around one cycle: a buyer asks, you quote, they pay, you deliver,
              they come back. Each tool below moves an order one step further.
            </p>
          </div>
        </div>
      </section>

      <section className="bg-white py-16 lg:py-20">
        <div className="mx-auto max-w-[1200px] px-6">
          <div className="grid grid-cols-1 gap-5 md:grid-cols-2 lg:grid-cols-3">
            {features.map(([t, d, list]) => (
              <div
                key={t}
                className="flex flex-col rounded-2xl border border-[#E5E2F5] bg-white p-6"
              >
                <h2 className="text-xl font-bold text-[#16132B]">{t}</h2>
                <p className="mt-2 text-sm leading-relaxed text-[#524E6E]">{d}</p>
                <ul className="mt-5 flex flex-col gap-2.5 text-sm text-[#16132B]">
                  {list.map((l) => (
                    <li key={l} className="flex items-start gap-2.5">
                      <Check color="#6039F5" />
                      <span>{l}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="bg-[#F7F6FC] py-16 lg:py-20">
        <div className="mx-auto grid max-w-[1200px] gap-8 px-6 md:grid-cols-3">
          {[
            [
              "You stay in control",
              "Nothing goes to a customer without your approval. Every quote and money message waits for your tap.",
            ],
            [
              "Your customers change nothing",
              "Same number, same app, no downloads, no sign-up. Just faster replies and clear payment.",
            ],
            [
              "Never locked in",
              "Keep replying from your WhatsApp Business app too. Your records stay complete.",
            ],
          ].map(([t, d]) => (
            <div key={t}>
              <h3 className="text-xl font-bold text-[#16132B]">{t}</h3>
              <p className="mt-2.5 text-sm leading-relaxed text-[#524E6E]">{d}</p>
            </div>
          ))}
        </div>
      </section>

      <CtaBand />
    </PublicLayout>
  );
}
