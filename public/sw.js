const ASSET_CACHE = "selliboo-pwa-assets-v1";
const SHELL_CACHE = "selliboo-pwa-shell-v1";

const PRECACHE_URLS = [
  "/manifest.webmanifest",
  "/pwa-192x192.png",
  "/pwa-512x512.png",
  "/pwa-maskable-512x512.png",
  "/apple-touch-icon.png",
  "/favicon.svg",
  "/launch",
  "/signin",
  "/signup",
];

const PUBLIC_NAV_ALLOWLIST = new Set(["/launch", "/signin", "/signup", "/privacy", "/terms"]);

const OFFLINE_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
    <meta name="theme-color" content="#16132B" />
    <title>selliboo · Offline</title>
    <style>
      body {
        margin: 0;
        min-height: 100dvh;
        display: grid;
        place-items: center;
        padding: 24px;
        background: #16132B;
        color: #F7F6FC;
        font-family: "Plus Jakarta Sans", system-ui, -apple-system, sans-serif;
      }
      .card {
        width: 100%;
        max-width: 360px;
        border-radius: 24px;
        border: 1px solid rgba(255, 255, 255, 0.14);
        background: #201C3E;
        padding: 28px 24px;
        text-align: center;
        box-shadow: 0 24px 60px rgba(0, 0, 0, 0.35);
      }
      img {
        width: 64px;
        height: 64px;
        border-radius: 16px;
        margin-bottom: 16px;
      }
      h1 {
        margin: 0 0 8px;
        font-size: 20px;
        font-weight: 700;
      }
      p {
        margin: 0 0 20px;
        font-size: 14px;
        line-height: 1.5;
        color: #C8C3E6;
      }
      button {
        width: 100%;
        min-height: 46px;
        border: 0;
        border-radius: 12px;
        background: #D8FA78;
        color: #16132B;
        font-size: 14px;
        font-weight: 700;
        cursor: pointer;
      }
    </style>
  </head>
  <body>
    <main class="card">
      <img src="/pwa-192x192.png" alt="selliboo" />
      <h1>You're offline</h1>
      <p>Check your mobile data or Wi-Fi connection, then tap retry to load your selliboo workspace.</p>
      <button type="button" onclick="window.location.reload()">Try again</button>
    </main>
  </body>
</html>`;

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) =>
        Promise.allSettled(
          PRECACHE_URLS.map((url) =>
            cache.add(new Request(url, { cache: "reload" })).catch(() => undefined),
          ),
        ),
      )
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== ASSET_CACHE && key !== SHELL_CACHE)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("message", (event) => {
  const data = event.data;
  if (!data || typeof data !== "object") return;
  if (data.type === "SKIP_WAITING") {
    void self.skipWaiting();
  }
  if (data.type === "CLEAR_AUTH_CACHES") {
    event.waitUntil(caches.delete(SHELL_CACHE));
  }
});

function isStaticAssetPath(pathname) {
  return (
    pathname.startsWith("/_build/") ||
    pathname.startsWith("/assets/") ||
    pathname === "/manifest.webmanifest" ||
    pathname === "/pwa-192x192.png" ||
    pathname === "/pwa-512x512.png" ||
    pathname === "/pwa-maskable-512x512.png" ||
    pathname === "/apple-touch-icon.png" ||
    pathname === "/favicon.png" ||
    pathname === "/favicon.svg" ||
    pathname === "/favicon.ico" ||
    /\.(?:png|jpe?g|webp|svg|ico|woff2?|css|js)$/i.test(pathname)
  );
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  let url;
  try {
    url = new URL(req.url);
  } catch {
    return;
  }

  // Only handle same-origin HTTP(S) requests; leave third-party & /api/* calls untouched
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/")) return;

  // 1. Page navigations: Network-first; only cache safe public entry/auth routes
  if (req.mode === "navigate") {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok && PUBLIC_NAV_ALLOWLIST.has(url.pathname)) {
            const copy = res.clone();
            void caches.open(SHELL_CACHE).then((cache) => cache.put(url.pathname, copy));
          }
          return res;
        })
        .catch(async () => {
          const shellCache = await caches.open(SHELL_CACHE);
          if (PUBLIC_NAV_ALLOWLIST.has(url.pathname)) {
            const cachedRoute = await shellCache.match(url.pathname);
            if (cachedRoute) return cachedRoute;
          }
          const launchFallback = await shellCache.match("/launch");
          if (launchFallback) return launchFallback;
          const signInFallback = await shellCache.match("/signin");
          if (signInFallback) return signInFallback;
          return new Response(OFFLINE_HTML, {
            status: 503,
            headers: { "content-type": "text/html; charset=utf-8" },
          });
        }),
    );
    return;
  }

  // 2. Static assets: Stale-while-revalidate for snappy mobile cold-starts
  if (isStaticAssetPath(url.pathname)) {
    event.respondWith(
      caches.open(ASSET_CACHE).then(async (cache) => {
        const cached = await cache.match(req);
        const networkFetch = fetch(req)
          .then((res) => {
            if (res.ok && res.type === "basic") {
              void cache.put(req, res.clone());
            }
            return res;
          })
          .catch(() => cached);

        return cached || networkFetch;
      }),
    );
  }
});
