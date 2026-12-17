import { createFileRoute, useRouter } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { PWASplashScreen } from "@/components/pwa-splash-screen";
import { resolveAuthenticatedSession } from "@/lib/auth-session";

export const Route = createFileRoute("/launch")({
  head: () => ({
    meta: [
      { title: "selliboo" },
      {
        name: "description",
        content: "Opening your selliboo workspace.",
      },
    ],
  }),
  component: PwaLaunchSplashPage,
});

function PwaLaunchSplashPage() {
  const router = useRouter();
  const [exiting, setExiting] = useState(false);
  const [statusText, setStatusText] = useState("Opening selliboo…");

  useEffect(() => {
    let active = true;
    const startedAt = Date.now();

    try {
      window.sessionStorage.setItem("selliboo_pwa_booted", "1");
    } catch {
      // Ignore storage failures
    }

    resolveAuthenticatedSession()
      .then((auth) => {
        if (!active) return;
        const nextRoute = auth.user ? "/dashboard" : "/signin";
        setStatusText(auth.user ? "Loading your workspace…" : "Continue to sign in…");

        const elapsed = Date.now() - startedAt;
        const remainingSplashMs = Math.max(0, 1150 - elapsed);

        window.setTimeout(() => {
          if (!active) return;
          setExiting(true);
          window.setTimeout(() => {
            if (active) {
              void router.navigate({ to: nextRoute, replace: true });
            }
          }, 220);
        }, remainingSplashMs);
      })
      .catch(() => {
        if (!active) return;
        const elapsed = Date.now() - startedAt;
        const remainingSplashMs = Math.max(0, 1150 - elapsed);

        window.setTimeout(() => {
          if (!active) return;
          setExiting(true);
          window.setTimeout(() => {
            if (active) {
              void router.navigate({ to: "/signin", replace: true });
            }
          }, 220);
        }, remainingSplashMs);
      });

    return () => {
      active = false;
    };
  }, [router]);

  return <PWASplashScreen exiting={exiting} statusText={statusText} />;
}
