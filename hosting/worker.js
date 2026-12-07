const cacheName = "mezol-household-__VERSION__";
const assets = __ASSETS__;
const publicSDK = [
  "firebase-app.js",
  "firebase-auth.js",
  "firebase-firestore.js",
].map((file) => "https://www.gstatic.com/firebasejs/11.10.0/" + file);
const sdkCache = "mezol-firebase-sdk-11.10.0";
self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(cacheName).then((cache) =>
      cache.addAll(
        assets.map((path) => new Request(path, { cache: "reload" })),
      )
    ).then(() => self.skipWaiting()),
  );
});
self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const sdk = await caches.open(sdkCache);
    await Promise.allSettled(
      publicSDK.map((url) =>
        sdk.add(
          new Request(url, {
            mode: "cors",
            credentials: "omit",
            signal: AbortSignal.timeout(7000),
          }),
        )
      ),
    );
    for (const name of await caches.keys()) {
      if (
        (name.startsWith("mezol-preview-") ||
          name.startsWith("mezol-household-")) && name !== cacheName
      ) await caches.delete(name);
    }
    await self.clients.claim();
  })());
});
self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET") return;
  if (publicSDK.includes(url.href)) {
    event.respondWith(
      caches.open(sdkCache).then(async (cache) => {
        const cached = await cache.match(url.href);
        if (cached) return cached;
        const res = await fetch(request);
        if (res.ok) await cache.put(url.href, res.clone());
        return res;
      }),
    );
    return;
  }
  if (url.origin !== self.location.origin) return;
  if (
    request.mode === "navigate" &&
    ["/", "/index.html", "/live", "/live/", "/live/index.html"].includes(
      url.pathname,
    )
  ) {
    event.respondWith((async () => {
      try {
        const response = await fetch(request, {
          cache: "no-cache",
          signal: AbortSignal.timeout(4000),
        });
        if (response.ok) return response;
      } catch { /* Fall back to the complete locally installed release. */ }
      const cache = await caches.open(cacheName);
      return await cache.match("/index.html") || Response.error();
    })());
    return;
  }
  const key = url.pathname === "/" ? "/index.html" : url.pathname;
  if (!assets.includes(key)) return;
  event.respondWith(
    caches.open(cacheName).then(async (cache) =>
      (await cache.match(key)) || fetch(request)
    ),
  );
});
