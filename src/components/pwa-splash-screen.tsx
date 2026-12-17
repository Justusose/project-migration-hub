import { useEffect, useState } from "react";
import { useRouter } from "@tanstack/react-router";
import { DoubleOSvg } from "@/components/selliboo-brand";
import { resolveAuthenticatedSession } from "@/lib/auth-session";
import { detectStandaloneDisplay } from "@/hooks/use-pwa";

const STANDALONE_BOOT_SESSION_KEY = "selliboo_pwa_booted";

export function PWASplashScreen({
  exiting = false,
  statusText = "Preparing your workspace…",
}: {
  exiting?: boolean;
  statusText?: string;
}) {
  return (
    <div
      role="status"
      aria-live="polite"
      className={`fixed inset-0 z-[100] flex min-h-dvh flex-col items-center justify-between bg-[#16132B] px-6 py-10 text-[#F7F6FC] transition-opacity duration-300 ${
        exiting ? "pointer-events-none opacity-0" : "opacity-100"
      }`}
      style={{
        paddingTop: "max(2.5rem, env(safe-area-inset-top))",
        paddingBottom: "max(2.5rem, env(safe-area-inset-bottom))",
      }}
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 overflow-hidden"
      >
        <div className="absolute left-1/2 top-1/3 h-72 w-72 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[#6039F5]/30 blur-3xl" />
        <div className="absolute bottom-1/4 left-1/2 h-56 w-56 -translate-x-1/2 rounded-full bg-[#D8FA78]/10 blur-3xl" />
      </div>

      <span className="h-4" aria-hidden="true" />

      <div className="relative z-10 flex flex-col items-center text-center">
        <div className="pwa-splash-emblem flex h-24 w-24 items-center justify-center rounded-[28px] bg-[#6039F5] shadow-[0_24px_60px_-12px_rgba(96,57,245,0.65)] ring-1 ring-white/20">
          <DoubleOSvg variant="reverse" className="h-11 w-auto" />
        </div>

        <h1 className="mt-6 text-3xl font-bold tracking-tight text-white">selliboo</h1>
        <p className="mt-1.5 text-sm font-medium text-[#C8C3E6]">
          Where conversations become commerce
        </p>

        <div
          aria-hidden="true"
          className="mt-8 h-1 w-36 overflow-hidden rounded-full bg-white/15"
        >
          <div className="pwa-splash-bar h-full w-1/2 rounded-full bg-[#D8FA78]" />
        </div>
      </div>

      <p className="relative z-10 text-xs font-medium text-[#A9A2CF]">{statusText}</p>
    </div>
  );
}

export function PWAStandaloneBootGate() {
  const router = useRouter();
  const [bootState, setBootState] = useState<"idle" | "splashing" | "exiting" | "done">("idle");
  const [statusText, setStatusText] = useState("Opening selliboo…");

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (!detectStandaloneDisplay()) return;
    if (window.location.pathname !== "/") return;

    try {
      if (window.sessionStorage.getItem(STANDALONE_BOOT_SESSION_KEY) === "1") return;
      window.sessionStorage.setItem(STANDALONE_BOOT_SESSION_KEY, "1");
    } catch {
      // Proceed even if sessionStorage is restricted
    }

    setBootState("splashing");
    let active = true;
    const startedAt = Date.now();

    resolveAuthenticatedSession()
      .then((auth) => {
        if (!active) return;
        const nextRoute = auth.user ? "/dashboard" : "/signin";
        setStatusText(auth.user ? "Loading your workspace…" : "Opening sign in…");

        const elapsed = Date.now() - startedAt;
        const waitMs = Math.max(0, 1050 - elapsed);

        window.setTimeout(() => {
          if (!active) return;
          setBootState("exiting");
          void router.navigate({ to: nextRoute, replace: true });
          window.setTimeout(() => {
            if (active) setBootState("done");
          }, 260);
        }, waitMs);
      })
      .catch(() => {
        if (!active) return;
        window.setTimeout(() => {
          if (!active) return;
          setBootState("exiting");
          void router.navigate({ to: "/signin", replace: true });
          window.setTimeout(() => {
            if (active) setBootState("done");
          }, 260);
        }, 900);
      });

    return () => {
      active = false;
    };
  }, [router]);

  if (bootState !== "splashing" && bootState !== "exiting") {
    return null;
  }

  return <PWASplashScreen exiting={bootState === "exiting"} statusText={statusText} />;
}
