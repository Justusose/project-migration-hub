import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";
import { SystemRecommendationsDrawer } from "@/components/system-recommendations-drawer";
import { supabase } from "@/integrations/supabase/client";
import { fetchAdminSession } from "@/lib/admin";

export const Route = createFileRoute("/_authenticated")({
  ssr: false,
  beforeLoad: async ({ location }) => {
    const { data, error } = await supabase.auth.getUser();
    if (error || !data.user) {
      const target = `${location.pathname}${location.searchStr ?? ""}`;
      const safeRedirect =
        target.startsWith("/") && !target.startsWith("//") && !target.startsWith("/signin")
          ? target
          : undefined;
      throw redirect({
        to: "/signin",
        ...(safeRedirect ? { search: { redirect: safeRedirect } } : {}),
      });
    }
    if (!location.pathname.startsWith("/admin")) {
      const adminSession = await fetchAdminSession();
      if (adminSession.suspended && !adminSession.isAdmin) {
        throw redirect({ to: "/account-suspended" });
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
