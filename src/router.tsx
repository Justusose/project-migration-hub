import { QueryClient } from "@tanstack/react-query";
import { createRouter } from "@tanstack/react-router";
import { createIsomorphicFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { routeTree } from "./routeTree.gen";
import { extractStoreSlugFromHost } from "./lib/storefront-types";

const getSubdomainSlug = createIsomorphicFn()
  .server(() => {
    try {
      const req = getRequest();
      const explicit =
        req.headers.get("x-selliboo-store-slug") || req.headers.get("x-oja-store-slug");
      if (explicit) return explicit;
      const host = req.headers.get("x-forwarded-host") || req.headers.get("host") || "";
      return extractStoreSlugFromHost(host);
    } catch {
      return null;
    }
  })
  .client(() =>
    typeof window !== "undefined" ? extractStoreSlugFromHost(window.location.hostname) : null,
  );

export const getRouter = () => {
  // One client per request: a module-level QueryClient leaks cached data between SSR requests.
  const queryClient = new QueryClient();

  const subdomainSlug = getSubdomainSlug();

  const router = createRouter({
    routeTree,
    context: { queryClient },
    scrollRestoration: true,
    // Lets Query own freshness; set caching defaults on the QueryClient, not the router.
    defaultPreloadStaleTime: 0,
    ...(subdomainSlug
      ? {
          rewrite: {
            input: ({ url }) => {
              const next = new URL(url.href);
              const prefix = `/shop/${encodeURIComponent(subdomainSlug)}`;
              if (next.pathname === "/" || next.pathname === "") {
                next.pathname = prefix;
              } else if (
                next.pathname === "/products" ||
                next.pathname.startsWith("/products/") ||
                next.pathname === "/track"
              ) {
                next.pathname = `${prefix}${next.pathname}`;
              }
              return next;
            },
            output: ({ url }) => {
              const next = new URL(url.href);
              const prefix = `/shop/${encodeURIComponent(subdomainSlug)}`;
              if (next.pathname === prefix || next.pathname === `${prefix}/`) {
                next.pathname = "/";
              } else if (
                next.pathname.startsWith(`${prefix}/products`) ||
                next.pathname === `${prefix}/track`
              ) {
                next.pathname = next.pathname.slice(prefix.length);
              }
              return next;
            },
          },
        }
      : {}),
  });

  return router;
};
