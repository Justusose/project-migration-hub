import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";
import { fetchIsAdmin } from "@/lib/admin";

export const Route = createFileRoute("/_authenticated/admin")({
  beforeLoad: async () => {
    const ok = await fetchIsAdmin();
    if (!ok) throw redirect({ to: "/dashboard" });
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
