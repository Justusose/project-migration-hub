import { Link } from "@tanstack/react-router";
import { Menu, X } from "lucide-react";
import { useState, type ReactNode } from "react";
import { usePlatformPlans } from "@/lib/admin";
import { PLANS, naira } from "@/lib/plans";
import { SellibooLogo, Tilt3DStage } from "@/components/selliboo-brand";
import { PWAInstallButton } from "@/components/pwa-ui";
import ctaSuccessImage from "@/assets/images/18_Entrepreneur_Success_CTA_Alternative.webp";
import brandPatternSvg from "@/assets/images/17_Brand_Pattern.svg";

export function Logo({ light }: { light?: boolean }) {
  return (
    <Link
      to="/"
      aria-label="selliboo home"
      className="inline-flex shrink-0 items-center whitespace-nowrap"
    >
      <SellibooLogo light={Boolean(light)} className="h-7 w-auto" />
    </Link>
  );
}

export function PublicLayout({
  children,
  darkHeader = false,
}: {
  children: ReactNode;
  darkHeader?: boolean;
}) {
  const [mobileOpen, setMobileOpen] = useState(false);

  return (
    <div className="min-h-screen bg-white font-sans text-[#16132B] antialiased">
      <header
        className={`sticky top-0 z-30 border-b backdrop-blur-md transition-colors ${
          darkHeader
            ? "border-white/10 bg-[#16132B]/90 text-[#F7F6FC]"
            : "border-[#E5E2F5] bg-white/92 text-[#16132B]"
        }`}
      >
        <div className="mx-auto flex h-[74px] max-w-[1200px] items-center justify-between gap-8 px-6">
          <Logo light={darkHeader} />

          <nav aria-label="Primary navigation" className="hidden items-center gap-8 md:flex">
            <Link
              to="/how-it-works"
              activeProps={{ className: darkHeader ? "text-[#D8FA78]" : "text-[#6039F5]" }}
              className={`shrink-0 whitespace-nowrap text-sm font-medium transition-colors ${
                darkHeader
                  ? "text-[#F7F6FC]/85 hover:text-[#D8FA78]"
                  : "text-[#16132B]/80 hover:text-[#6039F5]"
              }`}
            >
              How it works
            </Link>
            <Link
              to="/features"
              activeProps={{ className: darkHeader ? "text-[#D8FA78]" : "text-[#6039F5]" }}
              className={`shrink-0 whitespace-nowrap text-sm font-medium transition-colors ${
                darkHeader
                  ? "text-[#F7F6FC]/85 hover:text-[#D8FA78]"
                  : "text-[#16132B]/80 hover:text-[#6039F5]"
              }`}
            >
              Features
            </Link>
            <Link
              to="/pricing"
              activeProps={{ className: darkHeader ? "text-[#D8FA78]" : "text-[#6039F5]" }}
              className={`shrink-0 whitespace-nowrap text-sm font-medium transition-colors ${
                darkHeader
                  ? "text-[#F7F6FC]/85 hover:text-[#D8FA78]"
                  : "text-[#16132B]/80 hover:text-[#6039F5]"
              }`}
            >
              Pricing
            </Link>
          </nav>

          <div className="flex items-center gap-3">
            <Link
              to="/signin"
              search={{}}
              className={`inline-flex h-10 shrink-0 items-center justify-center whitespace-nowrap rounded-xl px-5 text-sm font-semibold transition-colors ${
                darkHeader
                  ? "bg-[#D8FA78] text-[#16132B] hover:bg-[#c9f357]"
                  : "bg-[#6039F5] text-white hover:bg-[#4C26DC]"
              }`}
            >
              Sign in
            </Link>
            <button
              type="button"
              onClick={() => setMobileOpen((prev) => !prev)}
              aria-expanded={mobileOpen}
              aria-label={mobileOpen ? "Close menu" : "Open menu"}
              className={`inline-flex h-10 w-10 items-center justify-center rounded-xl border md:hidden ${
                darkHeader ? "border-white/15 text-[#F7F6FC]" : "border-[#E5E2F5] text-[#16132B]"
              }`}
            >
              {mobileOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
            </button>
          </div>
        </div>

        {mobileOpen && (
          <div
            className={`border-t px-6 py-4 md:hidden ${
              darkHeader
                ? "border-white/10 bg-[#16132B] text-[#F7F6FC]"
                : "border-[#E5E2F5] bg-white text-[#16132B]"
            }`}
          >
            <div className="flex flex-col gap-3">
              <Link
                to="/how-it-works"
                onClick={() => setMobileOpen(false)}
                className="py-2 text-base font-medium"
              >
                How it works
              </Link>
              <Link
                to="/features"
                onClick={() => setMobileOpen(false)}
                className="py-2 text-base font-medium"
              >
                Features
              </Link>
              <Link
                to="/pricing"
                onClick={() => setMobileOpen(false)}
                className="py-2 text-base font-medium"
              >
                Pricing
              </Link>
              <PWAInstallButton
                variant={darkHeader ? "dark" : "primary"}
                className="mt-2 w-full"
              />
            </div>
          </div>
        )}
      </header>

      <main>{children}</main>

      <footer className="relative overflow-hidden bg-[#16132B] py-16 text-[#F7F6FC]">
        <img
          src={brandPatternSvg}
          alt=""
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-[0.06]"
          referrerPolicy="no-referrer"
        />
        <div className="relative mx-auto max-w-[1200px] px-6">
          <div className="flex flex-wrap justify-between gap-10">
            <div className="max-w-sm">
              <Logo light />
              <p className="mt-4 text-sm leading-relaxed text-[#C8C3E6]">
                Where conversations become commerce. WhatsApp and Instagram chats, orders,
                bank-confirmed payments, and approved follow-ups in one calm workspace.
              </p>
            </div>

            <div className="flex flex-wrap gap-14">
              <div className="flex flex-col gap-2.5 text-sm">
                <span className="font-semibold text-white">Product</span>
                <Link to="/features" className="text-[#C8C3E6] hover:text-[#D8FA78]">
                  Features
                </Link>
                <Link to="/how-it-works" className="text-[#C8C3E6] hover:text-[#D8FA78]">
                  How it works
                </Link>
                <Link to="/pricing" className="text-[#C8C3E6] hover:text-[#D8FA78]">
                  Pricing
                </Link>
              </div>
              <div className="flex flex-col gap-2.5 text-sm">
                <span className="font-semibold text-white">Account</span>
                <Link to="/signup" className="text-[#C8C3E6] hover:text-[#D8FA78]">
                  Create free account
                </Link>
                <Link to="/signin" search={{}} className="text-[#C8C3E6] hover:text-[#D8FA78]">
                  Sign in
                </Link>
                <Link to="/delete-account" className="text-[#C8C3E6] hover:text-[#D8FA78]">
                  Delete account
                </Link>
                <div className="pt-1">
                  <PWAInstallButton variant="dark" className="min-h-[40px] px-3.5 text-xs" />
                </div>
              </div>
              <div className="flex flex-col gap-2.5 text-sm">
                <span className="font-semibold text-white">Legal</span>
                <Link to="/terms" className="text-[#C8C3E6] hover:text-[#D8FA78]">
                  Terms of Service
                </Link>
                <Link to="/privacy" className="text-[#C8C3E6] hover:text-[#D8FA78]">
                  Privacy Policy
                </Link>
                <Link to="/data-deletion" className="text-[#C8C3E6] hover:text-[#D8FA78]">
                  Data Deletion Instructions
                </Link>
              </div>
            </div>
          </div>

          <div className="mt-12 flex flex-wrap items-center justify-between gap-4 border-t border-white/10 pt-6 text-xs text-[#A7A1CC]">
            <p>© {new Date().getFullYear()} selliboo. Built for social sellers.</p>
            <p>Chat · Sell · Get paid</p>
          </div>
        </div>
      </footer>
    </div>
  );
}

export function CtaBand() {
  return (
    <section className="relative overflow-hidden bg-[#16132B] py-20 text-[#F7F6FC] lg:py-24">
      <img
        src={brandPatternSvg}
        alt=""
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-[0.07]"
        referrerPolicy="no-referrer"
      />
      <div className="relative mx-auto grid max-w-[1200px] items-center gap-12 px-6 lg:grid-cols-12">
        <div className="lg:col-span-7">
          <p className="text-xs font-bold uppercase tracking-[0.14em] text-[#D8FA78]">
            Chat · Sell · Get paid
          </p>
          <h2 className="mt-4 text-balance text-3xl font-bold leading-[1.08] tracking-tight text-white sm:text-5xl">
            Your next loyal customer is already in your DMs.
          </h2>
          <p className="mt-5 max-w-xl text-base leading-relaxed text-[#C8C3E6] sm:text-lg">
            Start free today in under a minute. Keep your same WhatsApp number and Instagram handle
            — just stop losing orders in the scroll.
          </p>
          <div className="mt-8 flex flex-wrap items-center gap-4">
            <Link
              to="/signup"
              className="inline-flex h-12 items-center justify-center rounded-xl bg-[#D8FA78] px-7 text-base font-bold text-[#16132B] transition-transform hover:-translate-y-0.5 hover:bg-[#ccf55c]"
            >
              Create my free account
            </Link>
            <Link
              to="/pricing"
              className="inline-flex h-12 items-center justify-center rounded-xl border border-white/25 px-6 text-base font-semibold text-white transition-colors hover:border-white/50 hover:bg-white/10"
            >
              See plans
            </Link>
          </div>
        </div>

        <div className="lg:col-span-5">
          <Tilt3DStage maxTilt={7} className="mx-auto max-w-[440px]">
            <div className="overflow-hidden rounded-2xl border border-white/15 bg-[#201C3D] p-2 shadow-2xl">
              <img
                src={ctaSuccessImage}
                alt="Business owner smiling while reviewing confirmed orders on selliboo"
                className="aspect-[4/3] w-full rounded-xl object-cover"
                referrerPolicy="no-referrer"
              />
            </div>
          </Tilt3DStage>
        </div>
      </div>
    </section>
  );
}

export const Check = ({ color = "#6039F5" }: { color?: string }) => (
  <svg
    width="20"
    height="20"
    viewBox="0 0 24 24"
    fill="none"
    stroke={color}
    strokeWidth="2.4"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    className="mt-0.5 shrink-0"
  >
    <path d="M5 12.5l4.5 4.5L19 7.5" />
  </svg>
);

export function PlanCards() {
  const { data } = usePlatformPlans();
  const plans = data?.plans?.length ? data.plans : PLANS;

  return (
    <div className="grid grid-cols-1 items-stretch gap-5 md:grid-cols-2 lg:grid-cols-4">
      {plans.map((p) => (
        <div
          key={p.id}
          className={`relative flex flex-col gap-4 rounded-2xl border p-6 transition-transform duration-200 hover:-translate-y-1 ${
            p.highlight
              ? "border-2 border-[#6039F5] bg-white shadow-[0_24px_60px_-24px_rgba(96,57,245,0.35)]"
              : "border-[#E5E2F5] bg-white"
          }`}
        >
          {p.highlight && (
            <span className="absolute -top-3 left-6 rounded-lg bg-[#D8FA78] px-3 py-1 text-xs font-bold uppercase tracking-wider text-[#16132B]">
              Most popular
            </span>
          )}
          <div>
            <h3 className="text-xl font-bold text-[#16132B]">{p.name}</h3>
            <p className="mt-1.5 text-sm leading-relaxed text-[#524E6E]">{p.tagline}</p>
          </div>
          <p className="tabular-nums">
            <span className="text-3xl font-bold tracking-tight text-[#16132B]">
              {p.price === 0 ? "₦0" : naira(p.price)}
            </span>
            <span className="text-sm text-[#524E6E]"> /month</span>
          </p>
          <div
            className={`rounded-xl px-3.5 py-3 text-sm leading-snug ${
              p.adDays ? "bg-[#D8FA78] font-medium text-[#16132B]" : "bg-[#F7F6FC] text-[#524E6E]"
            }`}
          >
            {p.adDays ? (
              <>
                <strong>{p.adDays} days</strong> of Facebook and Instagram ads run for you, every
                month
              </>
            ) : (
              <>No ads package. Upgrade any time to add ads.</>
            )}
          </div>
          <ul className="flex flex-1 flex-col gap-2.5 text-sm text-[#16132B]">
            {p.features.map((f) => (
              <li key={f} className="flex items-start gap-2.5 leading-snug">
                <Check color="#6039F5" />
                <span>{f}</span>
              </li>
            ))}
          </ul>
          <Link
            to="/signup"
            className={`inline-flex h-11 w-full items-center justify-center rounded-xl text-sm font-semibold transition-colors ${
              p.highlight
                ? "bg-[#6039F5] text-white hover:bg-[#4C26DC]"
                : "border border-[#D3CEEA] bg-[#F7F6FC] text-[#16132B] hover:bg-[#ECE8FA]"
            }`}
          >
            {p.price === 0 ? "Start free" : `Choose ${p.name}`}
          </Link>
        </div>
      ))}
    </div>
  );
}
