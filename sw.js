const scope = self.registration.scope;
const prefix = "open-english-shell:" + scope + ":";
const cacheName = prefix + "v7";
const dictionary = new URL("./assets/ipa/ingglish-0.1.1.js", scope).href;
const shell = new Set([
  "./", "./index.html", "./style.css", "./library.js", "./local-data.js", "./recorder.js",
  "./tencent.js", "./phones.js", "./feedback.js", "./report.js", "./practice.js", "./lookup.js", "./app.js", "./assets/icon.svg",
  "./app.webmanifest", "./assets/pwa-192.png", "./assets/pwa-512.png",
  dictionary, "./assets/ipa/NOTICES.txt"
].map(path => new URL(path, scope).href));

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    const requests = Array.from(shell, url => new Request(url, {
      mode: "same-origin", cache: "no-cache"
    }));
    await cache.addAll(requests);
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith(prefix) && key !== cacheName)
      .map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", event => {
  const { request } = event;
  // 跟读视图的 #practice 与书架共用同一个静态文档。
  const key = request.url.split("#")[0];
  if (request.method !== "GET" || !shell.has(key) || request.headers.has("Range")) return;
  // The dictionary URL is versioned. Never wait for a network round trip on a long press.
  if (key === dictionary) {
    event.respondWith(caches.open(cacheName).then(async cache => {
      const hit = await cache.match(key);
      if (hit) return hit;
      const response = await fetch(request);
      if (response.ok) await cache.put(key, response.clone()).catch(() => {});
      return response;
    }));
    return;
  }

  // 联网时优先使用新版本。缓存写入失败也不影响本次浏览。
  const network = fetch(request, { cache: "no-cache" }).catch(() => null);
  event.waitUntil(network.then(response => {
    if (response?.status !== 200 || response.redirected) return;
    const copy = response.clone();
    return caches.open(cacheName).then(cache => cache.put(key, copy));
  }).catch(() => {}));

  event.respondWith(network.then(async response => {
    if (response?.ok) return response;
    const cache = await caches.open(cacheName);
    return await cache.match(key) || response || Response.error();
  }));
});
