/* Cabra Dominó · Service Worker (modo sin internet completo)
   - La app es un solo index.html con todo dentro (React, Framer Motion, estilos, fondos y sonidos).
   - Instalación: guarda index.html, manifest, íconos y las fuentes de Google.
   - Páginas y archivos propios: caché primero (abre al instante) y se actualiza en segundo plano.
   - Fuentes: caché primero con actualización en segundo plano.
   - /api nunca pasa por la caché. */
const VERSION = 'cabra-v3';
const SHELL = `${VERSION}-shell`;
const RUNTIME = `${VERSION}-runtime`;
const PRECACHE = ['./', './index.html', './manifest.json', './icon-192.png', './icon-512.png'];
const FONTS_CSS = 'https://fonts.googleapis.com/css2?family=Cinzel:wght@500;600;700&family=Manrope:wght@400;500;600;700;800&display=swap';

async function precacheFonts() {
  try {
    const cache = await caches.open(RUNTIME);
    const res = await fetch(FONTS_CSS);
    if (!res.ok) return;
    const css = await res.clone().text();
    await cache.put(FONTS_CSS, res);
    const urls = [...css.matchAll(/url\((https:\/\/fonts\.gstatic\.com\/[^)]+)\)/g)].map((m) => m[1]);
    await Promise.all(urls.map((u) => fetch(u, { mode: 'cors' }).then((r) => r.ok && cache.put(u, r)).catch(() => {})));
  } catch (e) { /* sin internet al instalar: se guardan luego al usarlas */ }
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL)
      .then((cache) => cache.addAll(PRECACHE))
      .then(() => precacheFonts())
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => !k.startsWith(VERSION)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Caché primero y actualización en segundo plano (stale-while-revalidate)
function swr(event, req, cacheName, key) {
  const cacheKey = key || req;
  const update = fetch(req)
    .then((res) => {
      if (res && (res.ok || res.type === 'opaque')) {
        const copy = res.clone();
        caches.open(cacheName).then((c) => c.put(cacheKey, copy));
      }
      return res;
    })
    .catch(() => null);
  event.waitUntil(update);
  return caches.match(cacheKey, { ignoreSearch: cacheName === SHELL }).then((hit) => hit || update.then((res) => res || offlineFallback(req)));
}

function offlineFallback(req) {
  if (req.mode === 'navigate') return caches.match('./index.html').then((r) => r || caches.match('./'));
  return new Response('', { status: 504, statusText: 'Sin conexión' });
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const same = url.origin === self.location.origin;

  // La API (conteo de fichas con IA) nunca pasa por la caché.
  if (same && url.pathname.startsWith('/api/')) return;

  // La app: se abre al instante desde la caché y se baja la versión nueva por detrás.
  if (req.mode === 'navigate') {
    event.respondWith(swr(event, req, SHELL, './index.html'));
    return;
  }

  if (same) { event.respondWith(swr(event, req, SHELL)); return; }

  if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    event.respondWith(swr(event, req, RUNTIME));
  }
});

// La página puede pedir activar enseguida una versión nueva
self.addEventListener('message', (event) => { if (event.data === 'SKIP_WAITING') self.skipWaiting(); });
