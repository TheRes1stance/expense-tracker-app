/**
 * Service worker of the GitHub Pages build (build/pages/): keeps Expense Tracker
 * working offline once it has been opened.
 *
 * build.mjs writes a hash of the page into CACHE, so every deploy
 * changes this file's bytes and the browser installs the new worker. Once the
 * new page is in its cache it takes over at once (1.40.5; before, it waited for
 * every window of the app to close, which on an iPhone may be never): the next
 * load is the new version. A page of this version or later then reloads itself
 * as soon as nothing is open in it (update.ts); an older page goes on as it is
 * until the app is launched again. The page is one file, so an old page has
 * nothing to fetch from the new cache.
 */
const CACHE = 'expense-tracker-1.42.2-0febfcaeb2ac';
const VERSION = '1.42.2';
const PAGE = ['./', 'manifest.webmanifest'];
/** The page's own hash (build.mjs; the end of CACHE): the page cached must be this deploy's. */
const PAGE_HASH = '0febfcaeb2ac';
const ICONS = ['icon.svg', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'apple-touch-icon.png'];
/** A hash of the icons' bytes (build.mjs): two deploys with the same one have the same icons. */
const ICONS_HASH = 'c9a7667cfae4';
/** The record in a cache that says which icons it holds. */
const ICONS_MARK = 'icons-hash';

/** Past the HTTP cache: a file Pages served a few minutes ago may be the previous deploy's. */
const fresh = (url) => new Request(url, { cache: 'reload' });

/**
 * The page of this deploy. Past the browser's cache is not past the CDN's: an edge may serve the previous page a while
 * after the new worker, and it would be kept under the new cache's name — the old version, for good, until the next
 * deploy. So it is asked for at an address no edge has seen (this cache's name in the query), and its hash checked:
 * not this deploy's page, the install fails, and the browser tries again at its next look for an update.
 */
async function thisPage() {
  const response = await fetch(fresh(`./?v=${encodeURIComponent(CACHE)}`));
  if (!response.ok) throw new Error(`The page: HTTP ${response.status}`);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', await response.clone().arrayBuffer()));
  const hash = Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('').slice(0, PAGE_HASH.length);
  if (hash !== PAGE_HASH) throw new Error('The page is not this version\'s yet');
  return response;
}

/**
 * The icons, from the cache of an earlier version when it holds these very ones: they are two thirds of an update,
 * and seldom change. False when none does.
 */
async function iconsFromEarlier(cache) {
  for (const key of await caches.keys()) {
    if (!key.startsWith('expense-tracker-') || key === CACHE) continue;
    const earlier = await caches.open(key);
    const mark = await earlier.match(ICONS_MARK);
    if (!mark || (await mark.text()) !== ICONS_HASH) continue;
    const icons = await Promise.all(ICONS.map((url) => earlier.match(url)));
    if (icons.some((icon) => !icon)) continue;
    await Promise.all(ICONS.map((url, i) => cache.put(url, icons[i])));
    return true;
  }
  return false;
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    const [page, ...rest] = PAGE;
    await cache.put(page, await thisPage());
    await cache.addAll(rest.map(fresh));
    if (!(await iconsFromEarlier(cache))) await cache.addAll(ICONS.map(fresh));
    await cache.put(ICONS_MARK, new Response(ICONS_HASH));
    // No waiting: an old version is not kept alive by a window that is never closed.
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key.startsWith('expense-tracker-') && key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

// The page asks a new worker which version it brings, and (a page of a version before 1.40.5, whose worker waited)
// tells it to take over — the app's own windows only, not any page that happens to share the origin.
self.addEventListener('message', (event) => {
  if (!(event.source instanceof WindowClient) || !event.source.url.startsWith(self.registration.scope)) return;
  if (event.data === 'version') event.ports[0]?.postMessage(VERSION);
  else if (event.data === 'activate') self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  // Sync's requests to GitHub's API go straight there: an answer from a cache would be an older file.
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;
  // From this worker's own cache only: a waiting worker's, with the next version, is there too.
  const cached = (key, options) => caches.open(CACHE).then((cache) => cache.match(key, options));
  if (request.mode === 'navigate') {
    // The demo (demo/) is a page of its own, from the network; offline, the app's page stands in, and sees from the
    // address that it is the demo (src/app/demo.ts).
    const path = new URL(request.url).pathname.slice(new URL(self.registration.scope).pathname.length);
    if (/^demo(\/|$)/.test(path)) {
      event.respondWith(fetch(request).catch(() => cached('./').then((page) => page ?? Response.error())));
      return;
    }
    // Any other navigation inside the scope is Expense Tracker itself.
    event.respondWith(cached('./').then((page) => page ?? fetch(request)));
    return;
  }
  // The page fetches nothing of its own origin itself: what comes here is the manifest
  // and the icons, all in the shell.
  event.respondWith(cached(request, { ignoreSearch: true }).then((file) => file ?? fetch(request)));
});
