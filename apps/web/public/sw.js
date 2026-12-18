/**
 * Plutão Service Worker — transparent update strategy
 *
 * - Network-first for navigations
 * - NEVER cache /api/* (stale JSON breaks cockpit: empty missions, etc.)
 * - Cache static shell assets only
 * - skipWaiting + clients.claim for fast deploys
 */

const CACHE_VERSION = "plutao-v0.4.0";
const SHELL_CACHE = `shell-${CACHE_VERSION}`;

const SHELL_ASSETS = ["/"];

// Identidade (manifest + ícones): nunca cache-first. O Android gera o
// splash do PWA a partir do manifest/ícone da instalação; servir manifest
// velho do cache congela a identidade antiga na abertura.
function isIdentityRequest(url) {
  try {
    const u = new URL(url);
    return u.pathname === "/manifest.webmanifest" || u.pathname.startsWith("/brand/");
  } catch {
    return false;
  }
}

function isApiRequest(url) {
  try {
    const u = new URL(url);
    return u.pathname.startsWith("/api/");
  } catch {
    return false;
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => cache.addAll(SHELL_ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith("shell-") && key !== SHELL_CACHE)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  // API must always hit the network — never serve stale JSON.
  if (isApiRequest(request.url)) {
    event.respondWith(
      fetch(request).catch(
        () =>
          new Response(JSON.stringify({ error: "OFFLINE" }), {
            status: 503,
            headers: { "Content-Type": "application/json" },
          })
      )
    );
    return;
  }

  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const copy = response.clone();
          caches.open(SHELL_CACHE).then((cache) => cache.put(request, copy));
          return response;
        })
        .catch(() => caches.match(request).then((r) => r || caches.match("/")))
    );
    return;
  }

  // Identity assets: network-first so a new manifest/icon reaches the
  // installed PWA (Android regenerates its splash from them).
  if (isIdentityRequest(request.url)) {
    event.respondWith(
      fetch(request, { cache: "no-cache" }).catch(() => caches.match(request))
    );
    return;
  }

  // Static assets: cache-first, then network
  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) return cached;
      return fetch(request).then((response) => {
        if (
          response.ok &&
          request.url.startsWith(self.location.origin) &&
          !isApiRequest(request.url)
        ) {
          const copy = response.clone();
          caches.open(SHELL_CACHE).then((cache) => cache.put(request, copy));
        }
        return response;
      });
    })
  );
});

self.addEventListener("message", (event) => {
  if (event.data === "SKIP_WAITING") {
    self.skipWaiting();
  }
});
