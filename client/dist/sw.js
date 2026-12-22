const CACHE_NAME = 'singularity-player-v3.0.0';

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys.map((key) => {
          if (key !== CACHE_NAME) {
            return caches.delete(key);
          }
          return undefined;
        })
      )
    )
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }

  // Only cache same-origin HTTP(S) static assets — never cross-origin CDNs, APIs, or media ranges
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.origin !== self.location.origin) {
    return;
  }
  if (url.pathname.startsWith('/api/') || request.headers.has('range')) {
    return;
  }

  const safePut = (req, res) => {
    if (!res || res.status !== 200 || res.type !== 'basic') return;
    const copy = res.clone();
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.put(req, copy))
      .catch(() => {});
  };

  // Network-first strategy for HTML navigations
  if (request.mode === 'navigate' || request.headers.get('accept')?.includes('text/html')) {
    event.respondWith(
      fetch(request)
        .then((response) => {
          safePut(request, response);
          return response;
        })
        .catch(async () => {
          const cached = await caches.match(request);
          if (cached) return cached;
          const fallbackIndex = (await caches.match('./index.html')) || (await caches.match('/index.html'));
          if (fallbackIndex) return fallbackIndex;
          return new Response('Offline', { status: 503, statusText: 'Service Unavailable' });
        })
    );
    return;
  }

  // Cache-first for immutable Vite content-hashed assets
  if (url.pathname.includes('/assets/')) {
    event.respondWith(
      caches.match(request).then((cachedResponse) => {
        if (cachedResponse) return cachedResponse;
        return fetch(request)
          .then((networkResponse) => {
            safePut(request, networkResponse);
            return networkResponse;
          })
          .catch(() => new Response('', { status: 404, statusText: 'Not Found' }));
      })
    );
    return;
  }

  // Stale-while-revalidate for other same-origin static files (icons, manifest, etc.)
  event.respondWith(
    caches.match(request).then((cachedResponse) => {
      const fetchPromise = fetch(request)
        .then((networkResponse) => {
          safePut(request, networkResponse);
          return networkResponse;
        })
        .catch(() => cachedResponse || new Response('', { status: 404, statusText: 'Not Found' }));

      return cachedResponse || fetchPromise;
    })
  );
});
