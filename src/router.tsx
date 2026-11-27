import { QueryClient } from "@tanstack/react-query";
import { createRouter } from "@tanstack/react-router";
import { routeTree } from "./routeTree.gen";
import { extractStoreSlugFromHost } from "./lib/storefront-types";

export const getRouter = () => {
  // One client per request: a module-level QueryClient leaks cached data between SSR requests.
  const queryClient = new QueryClient();

  const clientSubdomainSlug =
    typeof window !== "undefined" ? extractStoreSlugFromHost(window.location.hostname) : null;

  const router = createRouter({
    routeTree,
    context: { queryClient },
    scrollRestoration: true,
    // Lets Query own freshness; set caching defaults on the QueryClient, not the router.
    defaultPreloadStaleTime: 0,
    ...(clientSubdomainSlug
      ? {
          rewrite: {
            input: ({ url }) => {
              const next = new URL(url.href);
              const prefix = `/shop/${encodeURIComponent(clientSubdomainSlug)}`;
              if (next.pathname === "/" || next.pathname === "") {
                next.pathname = prefix;
              } else if (next.pathname === "/products" || next.pathname.startsWith("/products/")) {
                next.pathname = `${prefix}${next.pathname}`;
              }
              return next;
            },
            output: ({ url }) => {
              const next = new URL(url.href);
              const prefix = `/shop/${encodeURIComponent(clientSubdomainSlug)}`;
              if (next.pathname === prefix || next.pathname === `${prefix}/`) {
                next.pathname = "/";
              } else if (next.pathname.startsWith(`${prefix}/products`)) {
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
