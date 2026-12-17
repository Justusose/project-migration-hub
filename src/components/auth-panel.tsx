import { useEffect, useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { ArrowLeft, ShieldCheck } from "lucide-react";
import { Check } from "@/components/public-site";
import { SellibooLogo } from "@/components/selliboo-brand";
import { PWAInlineInstallCard } from "@/components/pwa-ui";
import { detectStandaloneDisplay } from "@/hooks/use-pwa";
import brandPatternSvg from "@/assets/images/17_Brand_Pattern.svg";
import fullDashboardImg from "@/assets/images/03_Full_Product_Dashboard.webp";

export function AuthLayout({
  eyebrow = "Chat · Sell · Get paid",
  title,
  subtitle,
  points,
  showcaseImage = fullDashboardImg,
  showcaseAlt = "selliboo workspace showing buyer conversations, confirmed orders, and payments",
  activeTab,
  children,
  top,
  mobileSwitch,
}: {
  eyebrow?: string;
  title: string;
  subtitle?: string;
  points: string[];
  showcaseImage?: string;
  showcaseAlt?: string;
  activeTab?: "signin" | "signup";
  children: ReactNode;
  top: ReactNode;
  mobileSwitch?: ReactNode;
}) {
  const [imgFailed, setImgFailed] = useState(false);
  const [isStandalone, setIsStandalone] = useState(false);

  useEffect(() => {
    setIsStandalone(detectStandaloneDisplay());
  }, []);

  return (
    <div className="min-h-dvh bg-[#F7F6FC] font-sans text-[#16132B] antialiased lg:grid lg:grid-cols-12 lg:bg-white">
      {/* Desktop Showcase Rail */}
      <aside className="relative hidden overflow-hidden bg-[#16132B] text-[#F7F6FC] lg:col-span-5 lg:flex lg:flex-col lg:justify-between lg:px-10 lg:py-10 xl:px-12 xl:py-12">
        <img
          src={brandPatternSvg}
          alt=""
          aria-hidden="true"
          referrerPolicy="no-referrer"
          className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-[0.07]"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -right-24 -top-24 h-72 w-72 rounded-full bg-[#6039F5]/25 blur-3xl"
        />

        <div className="relative z-10 flex items-center justify-between gap-4">
          <Link
            to={isStandalone ? "/signin" : "/"}
            search={isStandalone ? {} : undefined}
            aria-label="selliboo"
            className="inline-flex shrink-0 items-center"
          >
            <SellibooLogo light className="h-7 w-auto" />
          </Link>
          {!isStandalone && (
            <Link
              to="/"
              className="inline-flex items-center gap-1.5 text-xs font-medium text-[#C8C3E6] transition-colors hover:text-[#D8FA78] whitespace-nowrap"
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Back to site</span>
            </Link>
          )}
        </div>

        <div className="relative z-10 my-auto py-8">
          <p className="text-xs font-bold uppercase tracking-[0.14em] text-[#D8FA78]">{eyebrow}</p>
          <h1 className="mt-3 max-w-[440px] text-balance text-3xl font-bold leading-[1.1] tracking-tight text-white xl:text-[40px]">
            {title}
          </h1>
          {subtitle && (
            <p className="mt-3 max-w-[420px] text-sm leading-relaxed text-[#C8C3E6]">{subtitle}</p>
          )}

          <ul className="mt-7 flex max-w-[440px] flex-col gap-3.5 text-[15px] leading-relaxed text-[#E7E4F8]">
            {points.map((p) => (
              <li key={p} className="flex items-start gap-3">
                <span className="mt-0.5 shrink-0">
                  <Check color="#D8FA78" />
                </span>
                <span>{p}</span>
              </li>
            ))}
          </ul>

          {!imgFailed && (
            <div className="mt-8 overflow-hidden rounded-2xl border border-white/15 bg-[#201C3D]/90 p-1.5 shadow-2xl">
              <img
                src={showcaseImage}
                alt={showcaseAlt}
                referrerPolicy="no-referrer"
                onError={() => setImgFailed(true)}
                className="aspect-[16/10] w-full rounded-xl object-cover object-top"
              />
            </div>
          )}
        </div>

        <div className="relative z-10 flex flex-wrap items-center justify-between gap-3 border-t border-white/10 pt-5 text-xs text-[#C8C3E6]">
          <span>Built for social sellers &amp; growing storefronts</span>
          <Link to="/pricing" className="font-semibold text-[#D8FA78] hover:underline">
            See plans
          </Link>
        </div>
      </aside>

      {/* Mobile Compact Header (< lg) */}
      <header
        className="sticky top-0 z-20 flex min-h-[60px] items-center justify-between gap-3 border-b border-[#E5E2F5] bg-white/95 px-4 backdrop-blur-md sm:px-6 lg:hidden"
        style={{ paddingTop: "env(safe-area-inset-top, 0px)" }}
      >
        <Link
          to={isStandalone ? "/signin" : "/"}
          search={isStandalone ? {} : undefined}
          aria-label="selliboo"
          className="inline-flex min-h-[44px] shrink-0 items-center"
        >
          <SellibooLogo className="h-6 w-auto" />
        </Link>
        <div className="flex items-center gap-3 text-sm">{mobileSwitch ?? top}</div>
      </header>

      {/* Form Column */}
      <main
        className="flex flex-col justify-between px-4 py-6 sm:px-8 sm:py-10 lg:col-span-7 lg:px-14 lg:py-10 xl:px-20"
        style={{ paddingBottom: "max(1.5rem, env(safe-area-inset-bottom))" }}
      >
        <div className="hidden items-center justify-end text-sm text-[#524E6E] lg:flex">{top}</div>

        <div className="mx-auto w-full max-w-[460px] lg:my-auto">
          <div className="rounded-2xl border border-[#E5E2F5] bg-white p-6 shadow-xs sm:p-8 lg:border-0 lg:bg-transparent lg:p-0 lg:shadow-none">
            {activeTab && (
              <div
                role="tablist"
                aria-label="Account access mode"
                className="mb-6 grid grid-cols-2 gap-1 rounded-xl bg-[#F2EEFE] p-1 lg:hidden"
              >
                <Link
                  to="/signin"
                  search={{}}
                  role="tab"
                  aria-selected={activeTab === "signin"}
                  className={`flex min-h-[44px] items-center justify-center rounded-lg text-sm font-semibold whitespace-nowrap transition-colors ${
                    activeTab === "signin"
                      ? "bg-white text-[#16132B] shadow-xs"
                      : "text-[#524E6E] hover:text-[#16132B]"
                  }`}
                >
                  Sign in
                </Link>
                <Link
                  to="/signup"
                  role="tab"
                  aria-selected={activeTab === "signup"}
                  className={`flex min-h-[44px] items-center justify-center rounded-lg text-sm font-semibold whitespace-nowrap transition-colors ${
                    activeTab === "signup"
                      ? "bg-white text-[#16132B] shadow-xs"
                      : "text-[#524E6E] hover:text-[#16132B]"
                  }`}
                >
                  Create account
                </Link>
              </div>
            )}

            {children}
          </div>

          <PWAInlineInstallCard />
        </div>

        <footer className="mx-auto mt-8 flex w-full max-w-[460px] flex-wrap items-center justify-between gap-3 border-t border-[#E5E2F5] pt-5 text-xs text-[#524E6E] lg:mt-6">
          <span className="inline-flex items-center gap-1.5">
            <ShieldCheck className="h-3.5 w-3.5 text-[#6039F5]" aria-hidden="true" />
            <span>Protected session &amp; verified payment links</span>
          </span>
          <div className="flex items-center gap-4">
            <Link to="/pricing" className="font-medium hover:text-[#6039F5] hover:underline">
              Plans
            </Link>
            <Link to="/features" className="font-medium hover:text-[#6039F5] hover:underline">
              Features
            </Link>
            <Link to="/terms" className="font-medium hover:text-[#6039F5] hover:underline">
              Terms
            </Link>
            <Link to="/privacy" className="font-medium hover:text-[#6039F5] hover:underline">
              Privacy
            </Link>
          </div>
        </footer>
      </main>
    </div>
  );
}
