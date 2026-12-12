// MyICE Service Worker — shell precache, navigation timeout, static cache-first
const VERSION = 'myice-v51';
const BACKEND_ORIGIN = 'https://web-production-a6add.up.railway.app';
const SHELL = [
  '/',
  '/index.html',
  '/demo.js',
  '/demo.js?v=51',
  '/demo/sample-patient.json',
  '/manifest.json',
  '/favicon.ico',
  '/icon-192.png',
  '/icon-512.png',
  '/myice-icon-256.png',
  '/vendor/chart.umd.min.js',
  '/vendor/qrcode.min.js'
];
const HEAVY = {
  '/vendor/chart.umd.min.js': 1,
  '/vendor/qrcode.min.js': 1
};

function offlineNote(html) {
  const note = '<div id="myice-offline-note" style="position:fixed;top:0;left:0;right:0;z-index:10001;background:#5B4BFF;color:#fff;text-align:center;font:700 14px/1.3 system-ui,sans-serif;padding:8px 12px">Offline: showing saved copy</div>';
  if (html.indexOf('id="myice-offline-note"') !== -1) return html;
  if (/<body[^>]*>/i.test(html)) return html.replace(/<body[^>]*>/i, function (m) { return m + note; });
  return note + html;
}

async function precacheOne(cache, url) {
  try {
    const res = await fetch(url, {
      cache: 'force-cache',
      priority: HEAVY[url] ? 'low' : 'auto'
    });
    if (res && res.ok && res.type !== 'opaqueredirect') await cache.put(url, res);
  } catch (_) {}
}

self.addEventListener('install', function (e) {
  e.waitUntil((async function () {
    const cache = await caches.open(VERSION);
    const light = SHELL.filter(function (url) { return !HEAVY[url]; });
    const heavy = SHELL.filter(function (url) { return HEAVY[url]; });
    await Promise.all(light.map(function (url) { return precacheOne(cache, url); }));
    await Promise.all(heavy.map(function (url) { return precacheOne(cache, url); }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', function (e) {
  e.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.filter(function (k) { return k !== VERSION; }).map(function (k) { return caches.delete(k); }));
    }).then(function () { return self.clients.claim(); })
  );
});

async function storePage(cache, req, res) {
  try { await cache.put(req, res.clone()); } catch (_) {}
  let path = '/';
  try { path = new URL(req.url).pathname; } catch (_) {}
  if (path === '/' || path === '/index.html') {
    try { await cache.put('/', res.clone()); } catch (_) {}
    try { await cache.put('/index.html', res.clone()); } catch (_) {}
  }
}

async function cachedPage(cache, req) {
  return (await cache.match(req)) || (await cache.match('/')) || (await cache.match('/index.html'));
}

self.addEventListener('fetch', function (e) {
  const req = e.request;
  let url;
  try { url = new URL(req.url); } catch (_) { return; }

  if (req.mode === 'navigate') {
    e.respondWith((async function () {
      const cache = await caches.open(VERSION);
      const cached = await cachedPage(cache, req);
      const ctrl = new AbortController();
      let timer = null;
      const net = fetch(req, cached ? { signal: ctrl.signal } : {}).then(function (res) {
        if (timer) clearTimeout(timer);
        return res;
      }).catch(function () { return null; });
      let res = null;
      if (cached) {
        const timeout = new Promise(function (resolve) {
          timer = setTimeout(function () { ctrl.abort(); resolve(null); }, 3000);
        });
        res = await Promise.race([net, timeout]);
      } else {
        res = await net;
      }
      if (res && res.ok) {
        await storePage(cache, req, res);
        return res;
      }
      if (cached) {
        const html = await cached.clone().text();
        return new Response(offlineNote(html), {
          status: 200,
          headers: { 'Content-Type': 'text/html; charset=utf-8' }
        });
      }
      return new Response('Offline', { status: 503, headers: { 'Content-Type': 'text/plain' } });
    })());
    return;
  }

  if (url.origin === BACKEND_ORIGIN) {
    e.respondWith(
      fetch(req, { cache: 'no-store' }).catch(function () { return caches.match(req); })
    );
    return;
  }

  e.respondWith(
    caches.match(req).then(function (cached) {
      if (cached) return cached;
      return fetch(req).then(function (res) {
        if (res && res.ok && res.type !== 'opaqueredirect') {
          const copy = res.clone();
          caches.open(VERSION).then(function (c) { return c.put(req, copy); }).catch(function () {});
        }
        return res;
      });
    })
  );
});
