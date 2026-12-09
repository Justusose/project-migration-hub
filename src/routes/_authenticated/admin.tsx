import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";
import { fetchAdminSession } from "@/lib/admin";

export const Route = createFileRoute("/_authenticated/admin")({
  beforeLoad: async () => {
    const session = await fetchAdminSession();
    if (session.mfaRequired) throw redirect({ to: "/staff-verify" });
    if (!session.isAdmin) throw redirect({ to: "/dashboard" });
  },
  head: () => ({
    meta: [
      { title: "Super Admin · selliboo" },
      { name: "description", content: "Platform management for selliboo administrators." },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: () => <Outlet />,
});
