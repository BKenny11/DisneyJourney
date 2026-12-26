// Keeps a copy of the app on the device so it opens straight away, even with poor
// signal. The network is always tried first, so a new deploy shows up right away.
// Your data (/api/) and the Cloudflare login (/cdn-cgi/) are never cached here.
const CACHE = "ledger-shell-v1";
const SHELL = ["/", "/app.js", "/style.css", "/catalog.json", "/manifest.webmanifest", "/icons/icon-192.png"];
const WAIT_MS = 2500;

const cacheable = (res) => res.ok && !res.redirected && res.type === "basic";

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => Promise.all(SHELL.map((url) =>
      fetch(url, { cache: "no-cache" }).then((res) => (cacheable(res) ? cache.put(url, res) : null)).catch(() => null)
    )))
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== location.origin) return;
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/cdn-cgi/")) return;
  if (url.searchParams.has("signin")) return; // always go to the network to sign in

  const navigating = req.mode === "navigate";
  const key = navigating ? "/" : url.pathname;

  const network = fetch(req).then(async (res) => {
    if (cacheable(res)) await (await caches.open(CACHE)).put(key, res.clone());
    return res;
  });
  event.waitUntil(network.catch(() => null));

  event.respondWith((async () => {
    const cached = await caches.match(key, { cacheName: CACHE });
    if (!cached) return network;
    const timeout = new Promise((resolve) => setTimeout(() => resolve(cached), WAIT_MS));
    const fresh = network.then((res) => {
      if (cacheable(res)) return res;
      // An expired login redirects page loads to Cloudflare: let that through.
      if (navigating && res.status < 500) return res;
      return cached;
    }).catch(() => cached);
    return Promise.race([fresh, timeout]);
  })());
});
