import "./lib/error-capture";

import { consumeLastCapturedError } from "./lib/error-capture";
import { renderErrorPage } from "./lib/error-page";
import { handleApiRequest } from "./server/api.server";
import { findStorefrontSlugByHost } from "./server/storefront-store.server";

type ServerEntry = {
  fetch: (request: Request, env: unknown, ctx: unknown) => Promise<Response> | Response;
};

let serverEntryPromise: Promise<ServerEntry> | undefined;

async function getServerEntry(): Promise<ServerEntry> {
  if (!serverEntryPromise) {
    serverEntryPromise = import("@tanstack/react-start/server-entry").then(
      (m) => (m.default ?? m) as ServerEntry,
    );
  }
  return serverEntryPromise;
}

// h3 swallows in-handler throws into a normal 500 Response with body
// {"unhandled":true,"message":"HTTPError"} — try/catch alone never fires for those.
async function normalizeCatastrophicSsrResponse(response: Response): Promise<Response> {
  if (response.status < 500) return response;
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) return response;

  const body = await response.clone().text();
  if (!isH3SwallowedErrorBody(body)) return response;

  console.error(consumeLastCapturedError() ?? new Error(`h3 swallowed SSR error: ${body}`));
  return new Response(renderErrorPage(), {
    status: 500,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

function isH3SwallowedErrorBody(body: string): boolean {
  try {
    const payload = JSON.parse(body) as { unhandled?: unknown; message?: unknown };
    return payload.unhandled === true && payload.message === "HTTPError";
  } catch {
    return false;
  }
}

async function attachSubdomainStorefrontHeader(request: Request): Promise<Request> {
  const hostHeader = request.headers.get("x-forwarded-host") || request.headers.get("host") || "";
  if (!hostHeader) return request;

  const url = new URL(request.url);
  if (
    url.pathname.startsWith("/api/") ||
    url.pathname.startsWith("/shop/") ||
    url.pathname.startsWith("/doc/") ||
    url.pathname.startsWith("/assets/") ||
    url.pathname.startsWith("/_build/")
  ) {
    return request;
  }

  const storeSlug = await findStorefrontSlugByHost(hostHeader);
  if (!storeSlug) return request;

  const cleanPath = url.pathname.replace(/\/+$/, "") || "/";
  if (
    cleanPath === "/" ||
    cleanPath === "/products" ||
    cleanPath.startsWith("/products/") ||
    cleanPath === "/track"
  ) {
    const headers = new Headers(request.headers);
    headers.set("x-selliboo-store-slug", storeSlug);
    const hasBody = request.method !== "GET" && request.method !== "HEAD" && request.body !== null;
    return new Request(request.url, {
      method: request.method,
      headers,
      ...(hasBody ? { body: request.body, duplex: "half" } : {}),
    } as RequestInit);
  }

  return request;
}

// Hosting compresses every response at the edge. Never compress a body (gzip, brotli,
// CompressionStream) or set content-encoding here or in a server route: the body gets encoded
// twice and renders garbled.
export default {
  async fetch(request: Request, env: unknown, ctx: unknown) {
    try {
      const apiResponse = await handleApiRequest(request);
      if (apiResponse) return apiResponse;

      const routedRequest = await attachSubdomainStorefrontHeader(request);
      const handler = await getServerEntry();
      const response = await handler.fetch(routedRequest, env, ctx);
      return await normalizeCatastrophicSsrResponse(response);
    } catch (error) {
      console.error(error);
      return new Response(renderErrorPage(), {
        status: 500,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    }
  },
};
