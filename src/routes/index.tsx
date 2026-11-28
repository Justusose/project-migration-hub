import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowRight, Lock, ShieldCheck, Sparkles, Unlock } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Check, CtaBand, PlanCards, PublicLayout } from "@/components/public-site";
import { Tilt3DStage } from "@/components/selliboo-brand";

import mainSellerHero from "@/assets/images/01_Main_Seller_Hero.webp";
import mobileHero from "@/assets/images/02_Mobile_Hero.webp";
import fullDashboard from "@/assets/images/03_Full_Product_Dashboard.webp";
import unifiedInbox from "@/assets/images/04_Unified_Inbox.webp";
import chatToOrder from "@/assets/images/05_Chat_to_Order.webp";
import verifiedPayment from "@/assets/images/06_Verified_Payment.webp";
import intelligentFollowup from "@/assets/images/07_Intelligent_Followup.webp";
import fashionSeller from "@/assets/images/08_Fashion_Entrepreneur_PREVIEW.webp";
import beautySeller from "@/assets/images/09_Beauty_Entrepreneur_PREVIEW.webp";
import foodSeller from "@/assets/images/10_Food_Business_PREVIEW.webp";
import electronicsSeller from "@/assets/images/11_Electronics_Retailer_PREVIEW.webp";
import orderFulfilment3D from "@/assets/images/12_Order_Fulfilment_PREVIEW.webp";
import doubleOSculpture3D from "@/assets/images/13_Double_O_3D_Sculpture_PREVIEW.webp";
import conversationBubbles3D from "@/assets/images/14_Conversation_Bubbles_PREVIEW.webp";
import shoppingBag3D from "@/assets/images/15_Shopping_Bag_PREVIEW.webp";
import paymentConfirmation3D from "@/assets/images/16_Payment_Confirmation_3D_PREVIEW.webp";
import brandPatternSvg from "@/assets/images/17_Brand_Pattern.svg";

const TITLE = "selliboo — Where conversations become commerce";
const DESC =
  "All your conversations. All your sales. Turn WhatsApp and Instagram DMs into confirmed orders, bank-verified payments, and repeat buyers — with you in control.";

export const Route = createFileRoute("/")({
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
  component: Home,
});

const WORKFLOW_STEPS = [
  {
    id: "inbox",
    step: "01",
    tab: "Messages",
    title: "Every WhatsApp and Instagram DM in one calm inbox.",
    description:
      "Stop jumping between apps while buyers wait. Every enquiry lands in one prioritized queue under your existing business number, with suggested replies pulled straight from your catalog.",
    bullets: [
      "WhatsApp and Instagram messages side by side",
      "Unread buyer questions rise straight to the top",
      "Same phone number your customers already trust",
    ],
    image: unifiedInbox,
    alt: "selliboo unified inbox bringing WhatsApp and Instagram buyer conversations into one workspace",
  },
  {
    id: "orders",
    step: "02",
    tab: "Orders",
    title: "Turn 'how much?' into a structured order in two taps.",
    description:
      "No more scrolling back twenty messages to remember what size or colour a customer picked. selliboo captures the item, quantity, delivery fee, and sends a clean quote with a payment link.",
    bullets: [
      "Order #SB-1042 cards built directly inside the chat",
      "Delivery fees calculated accurately by location",
      "Review every quote before it ever reaches your buyer",
    ],
    image: chatToOrder,
    alt: "selliboo turning a buyer chat about a purple handbag into Order #SB-1042 with a payment link button",
  },
  {
    id: "payments",
    step: "03",
    tab: "Payments",
    title: "Bank-confirmed certainty before anything leaves your shelf.",
    description:
      "Fake transfer screenshots cost hardworking sellers real money. selliboo checks directly with the payment rail and only marks an order Paid once real funds settle.",
    bullets: [
      "Every payment link matches the exact order total",
      "Paid, part-paid, and expired statuses stay crystal clear",
      "Official receipt sent automatically upon settlement",
    ],
    image: verifiedPayment,
    alt: "selliboo 3D payment confirmation phone showing verified ₦45,000 bank settlement",
  },
  {
    id: "followups",
    step: "04",
    tab: "Follow-ups",
    title: "Bring first-time buyers back — without sounding pushy.",
    description:
      "The easiest sale you will ever make is to someone who already loved your product. selliboo drafts warm thank-yous, unpaid nudges, and timely reorder messages waiting for your approval.",
    bullets: [
      "Human-sounding drafts tailored to what they bought",
      "You always edit or tap Approve & Send first",
      "Opt-outs honoured immediately with zero awkwardness",
    ],
    image: intelligentFollowup,
    alt: "selliboo follow-up draft card with Edit and Approve & Send actions controlled by the seller",
  },
  {
    id: "overview",
    step: "All",
    tab: "Full workspace",
    title: "Your whole business pulse in one glance.",
    description:
      "Open selliboo in the morning or before bed and know immediately what needs a reply, which orders are ready to pack, and how much money settled today.",
    bullets: [
      "Desktop and mobile views synced in real time",
      "Today's orders, confirmed payments, and ready follow-ups",
      "Built to feel calm even on your busiest sales day",
    ],
    image: fullDashboard,
    alt: "Full selliboo desktop and mobile workspace showing inbox, Order #SB-1042, and confirmed payments",
  },
] as const;

const PAYMENT_STATES = [
  {
    id: "awaiting",
    label: "Screenshot uploaded · Held",
    statusText: "Awaiting bank confirmation",
    detail:
      "Buyer sent a transfer screenshot in chat. Delivery stays safely locked until the bank rail confirms settlement.",
    amountPaid: "₦0 confirmed",
    deliveryLocked: true,
    badgeClass: "bg-[#F7F6FC] text-[#16132B]",
  },
  {
    id: "part",
    label: "Part-paid · You decide",
    statusText: "Part-paid · ₦25,000 of ₦45,000",
    detail:
      "A partial transfer arrived. selliboo flags the exact balance so you never accidentally ship before the rest lands.",
    amountPaid: "₦25,000 settled · ₦20,000 due",
    deliveryLocked: true,
    badgeClass: "bg-[#6039F5] text-white",
  },
  {
    id: "paid",
    label: "Bank confirmed · Receipt sent",
    statusText: "Paid · Bank confirmed",
    detail:
      "Full ₦45,000 settled. Receipt dispatched automatically to the buyer and delivery is unlocked for your rider.",
    amountPaid: "₦45,000 settled",
    deliveryLocked: false,
    badgeClass: "bg-[#D8FA78] text-[#16132B]",
  },
] as const;

const SELLER_STORIES = [
  {
    name: "Adaeze N.",
    meta: "Lagos · Ready-to-wear fashion",
    metric: "3x faster replies",
    quote:
      "I used to lose weekend orders because Instagram DMs buried my WhatsApp chats. Now every size enquiry becomes a clean order card in seconds.",
    image: fashionSeller,
    alt: "Fashion boutique owner in her studio",
  },
  {
    name: "Zainab B.",
    meta: "Abuja · Skincare & beauty",
    metric: "42% repeat buyers",
    quote:
      "Customers actually finish their serums and forget to restock. Approving five gentle reorder follow-ups on Monday morning pays my week's bills.",
    image: beautySeller,
    alt: "Skincare brand founder behind her product bottles",
  },
  {
    name: "Tolu A.",
    meta: "Ibadan · Cakes & catering",
    metric: "Zero fake-alert losses",
    quote:
      "In food, once an item leaves your kitchen it is gone. Knowing delivery stays locked until real money clears took the stress off my chest.",
    image: foodSeller,
    alt: "Bakery owner decorating a celebration cake",
  },
  {
    name: "Chidi O.",
    meta: "Port Harcourt · Audio & gadgets",
    metric: "₦1.4M tracked cleanly",
    quote:
      "High-ticket buyers ask plenty of questions before paying. Having their chat history, serial notes, and receipts in one place builds instant trust.",
    image: electronicsSeller,
    alt: "Electronics retailer smiling with his phone in store",
  },
] as const;

function Home() {
  const [activeStepId, setActiveStepId] = useState<(typeof WORKFLOW_STEPS)[number]["id"]>("inbox");
  const [activePaymentId, setActivePaymentId] =
    useState<(typeof PAYMENT_STATES)[number]["id"]>("paid");
  const stepCardRefs = useRef<Array<HTMLElement | null>>([]);

  useEffect(() => {
    let rafId = 0;

    const syncActiveStepToScroll = () => {
      rafId = 0;
      const targetY = window.innerHeight * 0.44;
      let closestId: (typeof WORKFLOW_STEPS)[number]["id"] | null = null;
      let closestDistance = Number.POSITIVE_INFINITY;

      for (let i = 0; i < WORKFLOW_STEPS.length; i += 1) {
        const el = stepCardRefs.current[i];
        if (!el) continue;
        const rect = el.getBoundingClientRect();
        if (rect.height === 0) continue;
        const centerY = rect.top + rect.height / 2;
        const distance = Math.abs(centerY - targetY);
        if (distance < closestDistance) {
          closestDistance = distance;
          closestId = WORKFLOW_STEPS[i]!.id;
        }
      }

      if (closestId) {
        setActiveStepId((prev) => (prev === closestId ? prev : closestId));
      }
    };

    const onScroll = () => {
      if (rafId) return;
      rafId = window.requestAnimationFrame(syncActiveStepToScroll);
    };

    const observer = new IntersectionObserver(
      () => {
        syncActiveStepToScroll();
      },
      { rootMargin: "-20% 0px -35% 0px", threshold: [0.1, 0.5, 0.9] },
    );

    stepCardRefs.current.forEach((el) => {
      if (el) observer.observe(el);
    });

    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll, { passive: true });
    syncActiveStepToScroll();

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      observer.disconnect();
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, []);

  const activeStep = WORKFLOW_STEPS.find((s) => s.id === activeStepId) ?? WORKFLOW_STEPS[0];
  const activePayment = PAYMENT_STATES.find((p) => p.id === activePaymentId) ?? PAYMENT_STATES[2];

  return (
    <PublicLayout darkHeader>
      {/* 1. HERO — Full-Bleed Background Stage with Rearranged Editorial & 3D Depth */}
      <section className="relative flex min-h-[680px] items-end overflow-hidden bg-[#16132B] pb-16 pt-60 text-[#F7F6FC] sm:pt-72 lg:min-h-[720px] lg:items-center lg:py-24">
        <img
          src={mainSellerHero}
          alt="Social entrepreneur checking WhatsApp and Instagram orders on selliboo"
          className="pointer-events-none absolute inset-0 h-full w-full object-cover object-[24%_15%] lg:object-[15%_20%]"
          referrerPolicy="no-referrer"
        />

        {/* Multi-directional Midnight scrim: preserves seller on left (lg+) while ensuring AAA contrast behind content */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#16132B] via-[#16132B]/92 via-55% to-[#16132B]/20 lg:bg-gradient-to-l lg:from-[#16132B] lg:via-[#16132B]/92 lg:via-50% lg:to-[#16132B]/10"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 h-28 bg-gradient-to-t from-[#16132B] to-transparent"
        />

        <div className="relative mx-auto grid w-full max-w-[1200px] items-center gap-10 px-6 lg:grid-cols-12">
          <div className="lg:col-span-6 lg:col-start-7">
            <p className="text-xs font-bold uppercase tracking-[0.16em] text-[#D8FA78]">
              Where conversations become commerce
            </p>
            <h1 className="mt-4 text-balance text-4xl font-bold leading-[1.03] tracking-tight text-white sm:text-5xl lg:text-[58px]">
              All your conversations. <span className="text-[#D8FA78]">All your sales.</span>
            </h1>
            <p className="mt-5 max-w-xl text-base leading-relaxed text-[#E3DFF7] sm:text-lg">
              You built your business replying one chat at a time. Stop losing buyers at midnight
              between WhatsApp and Instagram, or shipping orders on transfer screenshots you cannot
              verify. selliboo turns every chat into a paid order and brings buyers back.
            </p>

            <div className="mt-7 flex flex-wrap items-center gap-4">
              <Link
                to="/signup"
                className="inline-flex h-12 items-center justify-center gap-2 rounded-xl bg-[#D8FA78] px-7 text-base font-bold text-[#16132B] shadow-[0_14px_34px_-10px_rgba(216,250,120,0.45)] transition-transform hover:-translate-y-0.5 hover:bg-[#ccf55c]"
              >
                <span>Start selling free</span>
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </Link>
              <Link
                to="/how-it-works"
                className="inline-flex h-12 items-center justify-center rounded-xl border border-white/25 bg-[#16132B]/40 px-6 text-base font-semibold text-white backdrop-blur-sm transition-colors hover:border-white/50 hover:bg-white/10"
              >
                See how a day works
              </Link>
            </div>

            {/* Interactive 3D Hero Order Strip */}
            <Tilt3DStage maxTilt={6} className="mt-8 hidden max-w-lg md:block">
              <div className="flex items-center justify-between gap-4 rounded-2xl border border-white/15 bg-[#201C3E]/90 p-4 shadow-[0_24px_60px_-20px_rgba(22,19,43,0.9)] backdrop-blur-md">
                <div className="flex items-center gap-3.5">
                  <img
                    src={doubleOSculpture3D}
                    alt="selliboo Double O 3D connection emblem"
                    className="h-14 w-12 shrink-0 rounded-xl bg-white object-cover p-0.5"
                    referrerPolicy="no-referrer"
                  />
                  <div>
                    <p className="text-xs font-semibold uppercase tracking-wider text-[#A9A2CF]">
                      Order #SB-1042 · Chat → Paid
                    </p>
                    <p className="mt-0.5 text-sm font-bold text-white">
                      Purple Leather Handbag · ₦45,000
                    </p>
                  </div>
                </div>
                <span className="shrink-0 rounded-lg bg-[#D8FA78] px-3 py-1.5 text-xs font-bold text-[#16132B]">
                  Bank confirmed
                </span>
              </div>
            </Tilt3DStage>

            <p className="mt-5 text-sm font-medium text-[#BDB6E0]">
              Same WhatsApp number · Bank-confirmed payments · You approve every reply
            </p>
          </div>
        </div>
      </section>

      {/* 2. EMOTIONAL EMPATHY & THE DOUBLE-O CONNECTION */}
      <section className="bg-[#F7F6FC] py-20 lg:py-28">
        <div className="mx-auto grid max-w-[1200px] items-center gap-12 px-6 lg:grid-cols-12">
          <div className="flex items-center justify-center md:hidden lg:col-span-5 lg:flex">
            <Tilt3DStage maxTilt={7} className="w-full max-w-[430px]">
              <div className="overflow-hidden rounded-[24px] border border-[#E5E2F5] bg-white p-3 shadow-[0_28px_70px_-24px_rgba(22,19,43,0.22)]">
                <img
                  src={mobileHero}
                  alt="Entrepreneur linking buyer messages, orders, and verified bank confirmation on mobile"
                  className="aspect-[4/5] w-full rounded-2xl object-cover"
                  referrerPolicy="no-referrer"
                />
                <div className="flex items-center justify-between px-2 pt-3 text-xs font-medium text-[#524E6E]">
                  <span className="font-semibold text-[#16132B]">Two loops. One connection.</span>
                  <span>Buyer & seller synced</span>
                </div>
              </div>
            </Tilt3DStage>
          </div>

          <div className="flex flex-col justify-center lg:col-span-7">
            <p className="text-xs font-bold uppercase tracking-[0.16em] text-[#6039F5]">
              Built for how you actually work
            </p>
            <h2 className="mt-3 text-balance text-3xl font-bold leading-[1.08] tracking-tight text-[#16132B] sm:text-4xl lg:text-[42px]">
              Selling on social feels personal. Running it across five apps does not.
            </h2>
            <p className="mt-4 text-base leading-relaxed text-[#524E6E] sm:text-lg">
              You know the feeling — packing orders with one hand, replying to price questions with
              the other, hoping you didn't miss an Instagram DM from two hours ago. selliboo
              replaces that mental weight with one steady rhythm.
            </p>

            <div className="mt-8 flex flex-col gap-4">
              {[
                [
                  "01",
                  "No more lost buyers between apps",
                  "WhatsApp and Instagram conversations sit side by side in one calm queue, so every 'is this available?' gets answered while the buyer still cares.",
                ],
                [
                  "02",
                  "No more typing bank details ten times a day",
                  "Every quote turns into a clear order card with exact delivery fees and one clean payment link.",
                ],
                [
                  "03",
                  "No more wondering if someone really paid",
                  "Only verified bank settlement flips an order to Paid — never an unverified screenshot.",
                ],
              ].map(([num, heading, body]) => (
                <div
                  key={num}
                  className="grid gap-3 rounded-2xl border border-[#E5E2F5] bg-white p-5 shadow-xs transition-all duration-200 hover:-translate-y-0.5 hover:border-[#6039F5]/40 hover:shadow-[0_18px_40px_-24px_rgba(96,57,245,0.3)] sm:grid-cols-12 sm:items-start"
                >
                  <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[#6039F5]/10 text-sm font-bold tabular-nums text-[#6039F5] sm:col-span-1">
                    {num}
                  </span>
                  <div className="sm:col-span-11">
                    <h3 className="text-lg font-bold text-[#16132B]">{heading}</h3>
                    <p className="mt-1.5 text-sm leading-relaxed text-[#524E6E]">{body}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* 3. SCROLL-DRIVEN 3D WORKSPACE STUDIO (side-by-side sticky on tablet/desktop, full feed on mobile, zero tabs) */}
      <section id="features" className="bg-white py-20 lg:py-28">
        <div className="mx-auto max-w-[1200px] px-6">
          <div className="max-w-2xl">
            <p className="text-xs font-bold uppercase tracking-[0.16em] text-[#6039F5]">
              Chat · Sell · Get paid
            </p>
            <h2 className="mt-3 text-balance text-3xl font-bold leading-[1.08] tracking-tight text-[#16132B] sm:text-5xl">
              From first message to repeat customer, in four quiet steps.
            </h2>
            <p className="mt-4 text-base leading-relaxed text-[#524E6E] sm:text-lg">
              Scroll through the entire workflow from first DM to bank-confirmed settlement and
              seller-approved follow-up.
            </p>
          </div>

          {/* Tablet & Desktop (md+): Sticky side-by-side image (left) + scrolling steps (right) */}
          <div className="mt-12 hidden md:grid md:grid-cols-12 md:items-start md:gap-8 lg:gap-12">
            <div className="md:sticky md:top-24 md:col-span-6 lg:col-span-7">
              <Tilt3DStage maxTilt={6}>
                <div className="overflow-hidden rounded-[24px] border border-[#2D2854] bg-[#16132B] p-2.5 shadow-[0_36px_80px_-28px_rgba(22,19,43,0.45)]">
                  <div className="flex items-center justify-between gap-3 px-3 pb-2.5 pt-1 text-[11px] font-medium text-[#A9A2CF]">
                    <span>
                      selliboo workspace · {activeStep.step} {activeStep.tab}
                    </span>
                    <div className="flex items-center gap-1.5" aria-hidden="true">
                      {WORKFLOW_STEPS.map((s) => (
                        <span
                          key={s.id}
                          className={`h-1.5 rounded-full transition-all duration-200 ${
                            s.id === activeStep.id ? "w-5 bg-[#D8FA78]" : "w-1.5 bg-white/25"
                          }`}
                        />
                      ))}
                    </div>
                  </div>
                  <div className="relative aspect-[4/3] overflow-hidden rounded-xl bg-white">
                    {WORKFLOW_STEPS.map((step) => {
                      const isActive = step.id === activeStep.id;
                      return (
                        <img
                          key={step.id}
                          src={step.image}
                          alt={step.alt}
                          aria-hidden={!isActive}
                          className={`absolute inset-0 h-full w-full object-cover transition-opacity duration-300 ${
                            isActive ? "opacity-100" : "pointer-events-none opacity-0"
                          }`}
                          referrerPolicy="no-referrer"
                        />
                      );
                    })}
                  </div>
                </div>
              </Tilt3DStage>
            </div>

            <div className="space-y-6 md:col-span-6 lg:col-span-5 lg:space-y-8">
              {WORKFLOW_STEPS.map((step, index) => {
                const isActive = step.id === activeStep.id;
                return (
                  <article
                    key={step.id}
                    ref={(el) => {
                      stepCardRefs.current[index] = el;
                    }}
                    className={`rounded-[24px] border p-6 transition-all duration-300 lg:p-8 ${
                      isActive
                        ? "border-[#6039F5] bg-[#F7F6FC] opacity-100 shadow-[0_24px_60px_-24px_rgba(96,57,245,0.24)]"
                        : "border-[#E5E2F5] bg-white opacity-65 hover:opacity-95"
                    }`}
                  >
                    <p className="text-xs font-bold uppercase tracking-[0.16em] text-[#6039F5]">
                      Step {step.step} · {step.tab}
                    </p>
                    <h3 className="mt-3 text-balance text-2xl font-bold leading-snug text-[#16132B]">
                      {step.title}
                    </h3>
                    <p className="mt-3 text-sm leading-relaxed text-[#524E6E] lg:text-base">
                      {step.description}
                    </p>

                    <ul className="mt-5 flex flex-col gap-2.5 text-sm text-[#16132B]">
                      {step.bullets.map((bullet) => (
                        <li key={bullet} className="flex items-start gap-2.5 leading-snug">
                          <Check color="#6039F5" />
                          <span>{bullet}</span>
                        </li>
                      ))}
                    </ul>
                  </article>
                );
              })}

              <div className="flex flex-wrap items-center gap-5 pt-2">
                <Link
                  to="/signup"
                  className="inline-flex h-12 items-center justify-center gap-2 rounded-xl bg-[#6039F5] px-6 text-sm font-semibold text-white transition-colors hover:bg-[#4C26DC]"
                >
                  <span>Try this workflow free</span>
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </Link>
                <Link
                  to="/features"
                  className="text-sm font-semibold text-[#6039F5] hover:underline"
                >
                  Explore all features
                </Link>
              </div>
            </div>
          </div>

          {/* Mobile (< md): Complete vertical scroll flow with zero tabs */}
          <div className="mt-10 flex flex-col gap-8 md:hidden">
            {WORKFLOW_STEPS.map((step) => (
              <article
                key={step.id}
                className="overflow-hidden rounded-[24px] border border-[#E5E2F5] bg-[#F7F6FC]"
              >
                <div className="bg-[#16132B] p-2">
                  <div className="flex items-center justify-between px-2 pb-2 pt-0.5 text-[11px] font-medium text-[#A9A2CF]">
                    <span>
                      Step {step.step} · {step.tab}
                    </span>
                    <span className="text-[#D8FA78]">Live flow</span>
                  </div>
                  <div className="overflow-hidden rounded-xl bg-white">
                    <img
                      src={step.image}
                      alt={step.alt}
                      className="aspect-[4/3] w-full object-cover"
                      referrerPolicy="no-referrer"
                    />
                  </div>
                </div>

                <div className="p-6">
                  <p className="text-xs font-bold uppercase tracking-[0.16em] text-[#6039F5]">
                    Step {step.step} · {step.tab}
                  </p>
                  <h3 className="mt-2.5 text-balance text-xl font-bold leading-snug text-[#16132B]">
                    {step.title}
                  </h3>
                  <p className="mt-3 text-sm leading-relaxed text-[#524E6E]">{step.description}</p>
                  <ul className="mt-5 flex flex-col gap-2.5 text-sm text-[#16132B]">
                    {step.bullets.map((bullet) => (
                      <li key={bullet} className="flex items-start gap-2.5 leading-snug">
                        <Check color="#6039F5" />
                        <span>{bullet}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              </article>
            ))}

            <div className="flex flex-wrap items-center gap-4 pt-2">
              <Link
                to="/signup"
                className="inline-flex h-12 items-center justify-center gap-2 rounded-xl bg-[#6039F5] px-6 text-sm font-semibold text-white transition-colors hover:bg-[#4C26DC]"
              >
                <span>Try this workflow free</span>
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </Link>
              <Link to="/features" className="text-sm font-semibold text-[#6039F5] hover:underline">
                Explore all features
              </Link>
            </div>
          </div>
        </div>
      </section>

      {/* 4. TRUST & BANK CONFIRMATION + 3D DEPTH LOOP */}
      <section className="relative overflow-hidden bg-[#16132B] py-20 text-[#F7F6FC] lg:py-28">
        <img
          src={brandPatternSvg}
          alt=""
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-[0.05]"
          referrerPolicy="no-referrer"
        />

        <div className="relative mx-auto grid max-w-[1200px] items-center gap-12 px-6 lg:grid-cols-12">
          <div className="lg:col-span-6">
            <p className="text-xs font-bold uppercase tracking-[0.16em] text-[#D8FA78]">
              Verified payments · Zero guesswork
            </p>
            <h2 className="mt-3 text-balance text-3xl font-bold leading-[1.08] tracking-tight text-white sm:text-5xl">
              A screenshot never marks an order as paid.
            </h2>
            <p className="mt-5 text-base leading-relaxed text-[#C8C3E6] sm:text-lg">
              You work too hard for your inventory to hand it to a rider on hope. selliboo checks
              directly with the payment rail and keeps delivery locked until the money is actually
              yours.
            </p>

            {/* Interactive 3-state selector */}
            <div className="mt-7 flex flex-col gap-3">
              {PAYMENT_STATES.map((state) => {
                const selected = state.id === activePayment.id;
                return (
                  <button
                    key={state.id}
                    type="button"
                    onClick={() => setActivePaymentId(state.id)}
                    aria-pressed={selected}
                    className={`flex items-center justify-between gap-4 rounded-xl border px-4 py-3.5 text-left transition-all ${
                      selected
                        ? "border-[#D8FA78] bg-white/12 text-white shadow-lg"
                        : "border-white/12 bg-white/[0.04] text-[#C8C3E6] hover:border-white/25 hover:bg-white/[0.08]"
                    }`}
                  >
                    <span className="text-sm font-semibold">{state.label}</span>
                    <span
                      className={`text-xs font-bold ${
                        selected ? "text-[#D8FA78]" : "text-[#A7A1CC]"
                      }`}
                    >
                      {selected ? "Active preview" : "Preview"}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="lg:col-span-6">
            <Tilt3DStage maxTilt={8}>
              <div className="rounded-[24px] border border-white/15 bg-[#201C3E]/95 p-6 shadow-2xl">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 pb-4">
                  <div>
                    <p className="text-xs font-semibold uppercase tracking-wider text-[#A7A1CC]">
                      Order #SB-1042 · Chioma Nwosu
                    </p>
                    <p className="mt-1 text-lg font-bold text-white">
                      Ankara Two-Piece · Size 12 + Yaba Delivery
                    </p>
                  </div>
                  <span
                    className={`rounded-lg px-3 py-1.5 text-xs font-bold ${activePayment.badgeClass}`}
                  >
                    {activePayment.statusText}
                  </span>
                </div>

                <p className="mt-4 text-sm leading-relaxed text-[#D0CBEB]">
                  {activePayment.detail}
                </p>

                <div className="mt-5 flex flex-wrap items-center justify-between gap-4 rounded-xl border border-white/10 bg-[#16132B] px-4 py-3.5">
                  <div>
                    <p className="text-xs text-[#A7A1CC]">Settlement state</p>
                    <p className="mt-0.5 text-sm font-bold tabular-nums text-white">
                      {activePayment.amountPaid}
                    </p>
                  </div>
                  <div
                    className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-bold ${
                      activePayment.deliveryLocked
                        ? "border border-white/15 bg-white/5 text-[#A7A1CC]"
                        : "bg-[#D8FA78] text-[#16132B]"
                    }`}
                  >
                    {activePayment.deliveryLocked ? (
                      <>
                        <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Mark delivered locked</span>
                      </>
                    ) : (
                      <>
                        <Unlock className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Ready for dispatch</span>
                      </>
                    )}
                  </div>
                </div>

                {/* Crisp 3D object loop pedestals */}
                <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
                  {[
                    [conversationBubbles3D, "01 · Chat", "Enquiry captured"],
                    [shoppingBag3D, "02 · Order", "Card & quote built"],
                    [paymentConfirmation3D, "03 · Bank", "Funds verified"],
                    [orderFulfilment3D, "04 · Ship", "Packed & tracked"],
                  ].map(([src, label, sub]) => (
                    <div
                      key={label}
                      className="flex flex-col items-center rounded-xl border border-white/15 bg-white/[0.97] p-2.5 text-center shadow-sm"
                    >
                      <img
                        src={src}
                        alt={sub}
                        className="h-20 w-16 rounded-lg object-cover"
                        referrerPolicy="no-referrer"
                      />
                      <p className="mt-2 text-xs font-bold text-[#16132B]">{label}</p>
                      <p className="text-[11px] text-[#524E6E]">{sub}</p>
                    </div>
                  ))}
                </div>
              </div>
            </Tilt3DStage>
          </div>
        </div>
      </section>

      {/* 5. REAL SELLERS, REAL RELIEF */}
      <section id="stories" className="bg-[#F7F6FC] py-20 lg:py-28">
        <div className="mx-auto max-w-[1200px] px-6">
          <div className="max-w-2xl">
            <p className="text-xs font-bold uppercase tracking-[0.16em] text-[#6039F5]">
              Made for social sellers
            </p>
            <h2 className="mt-3 text-balance text-3xl font-bold leading-[1.08] tracking-tight text-[#16132B] sm:text-5xl">
              Peace of mind you can feel on your busiest sales day.
            </h2>
          </div>

          <div className="mt-10 grid grid-cols-1 items-stretch gap-5 sm:grid-cols-2 lg:grid-cols-4">
            {SELLER_STORIES.map((story) => (
              <article
                key={story.name}
                className="flex flex-col justify-between rounded-2xl border border-[#E5E2F5] bg-white p-6 shadow-xs transition-all duration-200 hover:-translate-y-1 hover:border-[#6039F5]/40 hover:shadow-[0_20px_45px_-24px_rgba(96,57,245,0.28)]"
              >
                <div>
                  <div className="flex items-center gap-3.5">
                    <img
                      src={story.image}
                      alt={story.alt}
                      className="h-16 w-16 shrink-0 rounded-2xl object-cover ring-2 ring-[#6039F5]/15"
                      referrerPolicy="no-referrer"
                    />
                    <div>
                      <h3 className="text-base font-bold text-[#16132B]">{story.name}</h3>
                      <p className="text-xs text-[#524E6E]">{story.meta}</p>
                    </div>
                  </div>
                  <p className="mt-5 text-sm leading-relaxed text-[#383453]">“{story.quote}”</p>
                </div>

                <div className="mt-5 flex items-center gap-2 rounded-xl bg-[#F7F6FC] px-3.5 py-2.5 text-xs font-bold text-[#6039F5]">
                  <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{story.metric}</span>
                </div>
              </article>
            ))}
          </div>
        </div>
      </section>

      {/* 6. PRICING + CONVERSION CTA */}
      <section id="pricing" className="bg-white py-20 lg:py-28">
        <div className="mx-auto max-w-[1200px] px-6">
          <div className="mx-auto max-w-2xl text-center">
            <p className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-[0.16em] text-[#6039F5]">
              <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Simple plans · Ads included</span>
            </p>
            <h2 className="mt-3 text-balance text-3xl font-bold leading-[1.08] tracking-tight text-[#16132B] sm:text-5xl">
              Start free. Grow with social ads built in.
            </h2>
            <p className="mt-4 text-base leading-relaxed text-[#524E6E] sm:text-lg">
              Begin with real orders at zero cost. Upgrade whenever you want days of Facebook and
              Instagram ads run for you every month.
            </p>
          </div>

          <div className="mt-12">
            <PlanCards />
          </div>
        </div>
      </section>

      <CtaBand />
    </PublicLayout>
  );
}
