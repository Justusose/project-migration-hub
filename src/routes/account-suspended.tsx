import { createFileRoute, Link } from "@tanstack/react-router";

export const Route = createFileRoute("/account-suspended")({
  head: () => ({
    meta: [
      { title: "Account paused · selliboo" },
      { name: "description", content: "This selliboo workspace has been paused by the platform team." },
      { property: "og:title", content: "Account paused · selliboo" },
      { property: "og:description", content: "This selliboo workspace has been paused by the platform team." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: Suspended,
});

function Suspended() {
  return (
    <main className="flex min-h-screen items-center justify-center bg-[#F7F6FC] px-4">
      <div className="max-w-md rounded-2xl border border-[#E5E2F5] bg-white p-8 text-center">
        <h1 className="text-2xl font-bold text-[#16132B]">Your workspace is paused</h1>
        <p className="mt-3 text-[#524E6E]">
          The selliboo team has paused this account. Contact support to find out why and get it reactivated.
        </p>
        <Link to="/signin" className="mt-6 inline-block font-semibold text-[#6039F5]">
          Back to sign in
        </Link>
      </div>
    </main>
  );
}
