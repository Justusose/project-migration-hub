import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";
import { SystemRecommendationsDrawer } from "@/components/system-recommendations-drawer";
import { resolveAuthenticatedSession } from "@/lib/auth-session";
import { supabase } from "@/integrations/supabase/client";

export const Route = createFileRoute("/_authenticated")({
  ssr: false,
  beforeLoad: async ({ location }) => {
    const auth = await resolveAuthenticatedSession();
    if (!auth.user) {
      const target = `${location.pathname}${location.searchStr || ""}`;
      const safeRedirect =
        target.startsWith("/") &&
        !target.startsWith("//") &&
        !target.includes("\\") &&
        location.pathname !== "/signin"
          ? target
          : undefined;
      throw redirect({
        to: "/signin",
        ...(safeRedirect ? { search: { redirect: safeRedirect } } : {}),
      });
    }
    if (!location.pathname.startsWith("/admin")) {
      try {
        const { data: control, error: controlError } = await supabase
          .from("workspace_controls")
          .select("status")
          .eq("user_id", auth.user.id)
          .maybeSingle();
        if (!controlError && control?.status === "suspended") {
          throw redirect({ to: "/account-suspended" });
        }
      } catch (err) {
        if (err && typeof err === "object" && "to" in err) throw err;
      }
    }
  },
  component: () => (
    <>
      <Outlet />
      <SystemRecommendationsDrawer />
    </>
  ),
});
