// Replaced at build time (and when served by the dev server) by vite.config.ts.
const CACHE_NAME = __SW_CACHE_NAME__;
const SHELL_URLS = [
  '/',
  '/manifest.webmanifest',
  '/favicon.svg',
  '/favicon-32.png',
  '/apple-touch-icon.png',
  '/icon-192.png',
  '/icon-512.png',
  '/icon-maskable-512.png',
];

/**
 * Hashed build output under /assets/ is never HTML. Getting HTML back means the host's SPA
 * fallback answered for a file a newer deploy removed, which must not be cached as that file.
 */
function isHtmlFallback(url, response) {
  return url.pathname.startsWith('/assets/') && (response.headers.get('content-type') ?? '').includes('text/html');
}

function isCacheable(url, response) {
  return response.ok && response.type === 'basic' && !isHtmlFallback(url, response);
}

async function precacheShell() {
  const indexResponse = await fetch('/', { cache: 'reload' });
  if (!indexResponse.ok) {
    throw new Error(`Failed to fetch app shell: ${indexResponse.status}`);
  }

  const html = await indexResponse.clone().text();
  const assetUrls = new Set(SHELL_URLS);
  for (const match of html.matchAll(/["'](\/assets\/[^"']+)["']/g)) {
    if (match[1]) assetUrls.add(match[1]);
  }
  assetUrls.delete('/');

  const fetchedAssets = await Promise.all(
    [...assetUrls].map(async (url) => {
      const response = await fetch(url);
      if (!isCacheable(new URL(url, self.location.origin), response)) {
        throw new Error(`Failed to fetch shell asset ${url}: ${response.status}`);
      }
      return [url, response];
    }),
  );

  // Fonts referenced by stylesheets, and lazily imported chunks (e.g. KaTeX) referenced by
  // scripts as `./name-hash.js`, so they work offline without ever having been loaded online.
  const lazyUrls = new Set();
  for (const [url, response] of fetchedAssets) {
    if (url.endsWith('.css')) {
      const css = await response.clone().text();
      for (const match of css.matchAll(/url\(["']?(\/assets\/[^"')]+\.woff2)["']?\)/g)) {
        if (match[1] && !assetUrls.has(match[1])) lazyUrls.add(match[1]);
      }
    } else if (url.endsWith('.js')) {
      const js = await response.clone().text();
      for (const match of js.matchAll(/import\(\s*[`"']\.\/([\w.-]+\.js)[`"']\s*\)/g)) {
        const chunk = match[1] && new URL(match[1], new URL(url, self.location.origin)).pathname;
        if (chunk && !assetUrls.has(chunk)) lazyUrls.add(chunk);
      }
    }
  }

  const fetchedLazy = await Promise.all(
    [...lazyUrls].map(async (url) => {
      const response = await fetch(url);
      if (!isCacheable(new URL(url, self.location.origin), response)) {
        throw new Error(`Failed to fetch shell asset ${url}: ${response.status}`);
      }
      return [url, response];
    }),
  );

  const cache = await caches.open(CACHE_NAME);
  await cache.put('/', indexResponse);
  await Promise.all([...fetchedAssets, ...fetchedLazy].map(([url, response]) => cache.put(url, response)));
}

self.addEventListener('install', (event) => {
  event.waitUntil(precacheShell().then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key.startsWith('draftpane-') && key !== CACHE_NAME)
          .map((key) => caches.delete(key)),
      );
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;

  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  if (
    url.pathname.startsWith('/@') ||
    url.pathname.startsWith('/src/') ||
    url.pathname.startsWith('/node_modules/')
  ) {
    return;
  }

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      try {
        const response = await fetch(event.request);
        if (isCacheable(url, response)) {
          cache.put(event.request, response.clone()).catch(() => {});
        } else if (isHtmlFallback(url, response)) {
          // An older copy may still be cached; otherwise pass the fallback through uncached.
          return (await caches.match(event.request)) ?? response;
        }
        return response;
      } catch {
        const cached = await cache.match(event.request);
        if (cached) return cached;
        if (event.request.mode === 'navigate') {
          const shell = await cache.match('/');
          if (shell) return shell;
        }
        return Response.error();
      }
    })(),
  );
});
