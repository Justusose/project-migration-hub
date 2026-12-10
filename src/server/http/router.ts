/**
 * Declarative route table for API domains. Each route names its guard, so authorization
 * is visible (and testable) at registration instead of hand-written inside handlers.
 */
export type RouteGuard =
  | "public" // anyone; the handler must validate its own token/signature if it has one
  | "user" // a signed-in merchant (bearer token); the handler resolves the user
  | "signed"; // provider webhook / internal call verified by signature inside the handler

export interface RouteContext {
  request: Request;
  url: URL;
  method: string;
  pathname: string;
  /** Decoded capture groups of a RegExp path, in order. */
  params: string[];
}

export interface RouteDef {
  method: string | readonly string[];
  path: string | RegExp;
  guard: RouteGuard;
  handler: (ctx: RouteContext) => Promise<Response> | Response;
}

export const route = (def: RouteDef): RouteDef => def;

function methodMatches(def: RouteDef, method: string) {
  if (def.method === "*") return true;
  return Array.isArray(def.method) ? def.method.includes(method) : def.method === method;
}

export function matchRoute(routes: readonly RouteDef[], method: string, pathname: string) {
  for (const def of routes) {
    if (!methodMatches(def, method)) continue;
    if (typeof def.path === "string") {
      if (def.path === pathname) return { def, params: [] as string[] };
      continue;
    }
    const m = def.path.exec(pathname);
    if (m) return { def, params: m.slice(1).map((p) => decodeURIComponent(p ?? "")) };
  }
  return null;
}

const unauthorized = () =>
  new Response(JSON.stringify({ error: "Authentication required." }), {
    status: 401,
    headers: { "content-type": "application/json" },
  });

/** Runs the first matching route, or returns null so the gateway can continue. */
export async function dispatch(routes: readonly RouteDef[], request: Request): Promise<Response | null> {
  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  const hit = matchRoute(routes, method, url.pathname);
  if (!hit) return null;
  if (hit.def.guard === "user" && !/^bearer\s+\S+/i.test(request.headers.get("authorization") ?? "")) {
    return unauthorized();
  }
  return hit.def.handler({ request, url, method, pathname: url.pathname, params: hit.params });
}
