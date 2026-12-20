import "./lib/error-capture";

import { consumeLastCapturedError } from "./lib/error-capture";
import { renderErrorPage } from "./lib/error-page";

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

function isLocalOrPlatformPreviewHost(hostHeader: string): boolean {
  const cleanHost =
    (hostHeader || "").split(",")[0]?.trim().toLowerCase().replace(/:\d+$/, "") ?? "";
  if (!cleanHost) return true;
  return (
    cleanHost === "localhost" ||
    cleanHost === "127.0.0.1" ||
    cleanHost === "::1" ||
    cleanHost === "[::1]" ||
    cleanHost === "0.0.0.0" ||
    cleanHost.endsWith(".run.app") ||
    cleanHost.endsWith(".lovable.app") ||
    cleanHost.endsWith(".lovableproject.com") ||
    cleanHost.endsWith(".vercel.app")
  );
}

export async function attachSubdomainStorefrontHeader(request: Request): Promise<Request> {
  const hadSpoofableHeader =
    request.headers.has("x-selliboo-store-slug") || request.headers.has("x-oja-store-slug");

  const rebuildRequest = (headers: Headers): Request => {
    const hasBody = request.method !== "GET" && request.method !== "HEAD" && request.body !== null;
    return new Request(request.url, {
      method: request.method,
      headers,
      ...(hasBody ? { body: request.body, duplex: "half" } : {}),
    } as RequestInit);
  };

  const sanitizedHeaders = hadSpoofableHeader ? new Headers(request.headers) : null;
  if (sanitizedHeaders) {
    sanitizedHeaders.delete("x-selliboo-store-slug");
    sanitizedHeaders.delete("x-oja-store-slug");
  }

  const hostHeader = request.headers.get("x-forwarded-host") || request.headers.get("host") || "";
  if (!hostHeader || isLocalOrPlatformPreviewHost(hostHeader)) {
    return sanitizedHeaders ? rebuildRequest(sanitizedHeaders) : request;
  }

  const url = new URL(request.url);
  if (
    url.pathname.startsWith("/api/") ||
    url.pathname.startsWith("/shop/") ||
    url.pathname.startsWith("/doc/") ||
    url.pathname.startsWith("/assets/") ||
    url.pathname.startsWith("/_build/")
  ) {
    return sanitizedHeaders ? rebuildRequest(sanitizedHeaders) : request;
  }

  const cleanPath = url.pathname.replace(/\/+$/, "") || "/";
  if (
    cleanPath !== "/" &&
    cleanPath !== "/products" &&
    !cleanPath.startsWith("/products/") &&
    cleanPath !== "/track"
  ) {
    return sanitizedHeaders ? rebuildRequest(sanitizedHeaders) : request;
  }

  const { findStorefrontSlugByHost } = await import("./server/storefront-store.server");
  const storeSlug = await findStorefrontSlugByHost(hostHeader);
  if (!storeSlug) {
    return sanitizedHeaders ? rebuildRequest(sanitizedHeaders) : request;
  }

  const headers = sanitizedHeaders ?? new Headers(request.headers);
  headers.delete("x-oja-store-slug");
  headers.set("x-selliboo-store-slug", storeSlug);
  return rebuildRequest(headers);
}

// Hosting compresses every response at the edge. Never compress a body (gzip, brotli,
// CompressionStream) or set content-encoding here or in a server route: the body gets encoded
// twice and renders garbled.
export default {
  async fetch(request: Request, env: unknown, ctx: unknown) {
    try {
      const url = new URL(request.url);
      if (
        url.pathname === "/api/health" &&
        (request.method === "GET" || request.method === "HEAD")
      ) {
        return new Response(request.method === "HEAD" ? null : JSON.stringify({ ok: true }), {
          status: 200,
          headers: {
            "content-type": "application/json; charset=utf-8",
            "cache-control": "no-store",
          },
        });
      }
      if (url.pathname.startsWith("/api/")) {
        const { handleApiRequest } = await import("./server/api.server");
        const apiResponse = await handleApiRequest(request);
        if (apiResponse) return apiResponse;
      }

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
