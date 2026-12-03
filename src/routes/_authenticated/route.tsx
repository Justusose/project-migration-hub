import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";
import { SystemRecommendationsDrawer } from "@/components/system-recommendations-drawer";
import { supabase } from "@/integrations/supabase/client";

export const Route = createFileRoute("/_authenticated")({
  ssr: false,
  beforeLoad: async ({ location }) => {
    const { data, error } = await supabase.auth.getUser();
    if (error || !data.user) {
      const target = location.pathname;
      const safeRedirect =
        target.startsWith("/") && !target.startsWith("//") && target !== "/signin"
          ? target
          : undefined;
      throw redirect({
        to: "/signin",
        ...(safeRedirect ? { search: { redirect: safeRedirect } } : {}),
      });
    }
    if (!location.pathname.startsWith("/admin")) {
      const { data: control } = await supabase
        .from("workspace_controls")
        .select("status")
        .eq("user_id", data.user.id)
        .maybeSingle();
      if (control?.status === "suspended") throw redirect({ to: "/account-suspended" });
    }
  },
  component: () => (
    <>
      <Outlet />
      <SystemRecommendationsDrawer />
    </>
  ),
});
