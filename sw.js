/* uncloud.top Service Worker
 * 策略：network-first + 缓存兜底
 * - 在线时永远拿最新版，不用手动改版本号
 * - 断网时从缓存返回，并给 HTML 注入离线标记
 */
const CACHE = 'uncloud-v3';
const CORE = ['/', '/index.html', '/offline.webp', '/og.webp', '/favicon.ico'];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE).then((c) =>
      Promise.all(CORE.map((u) => c.add(u).catch(() => null)))
    )
  );
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

// 在 HTML 的 <head> 里插一行标记，让页面立刻知道自己是缓存备份
function markOffline(res) {
  return res.text().then((html) => {
    const injected = html.replace(
      '</head>',
      '<script>window.__OFFLINE_CACHE__=1;</script></head>'
    );
    return new Response(injected, {
      status: res.status,
      statusText: res.statusText,
      headers: { 'Content-Type': 'text/html; charset=utf-8' }
    });
  });
}

// 带超时的重试：VPN / 弱网下 fetch 可能长时间挂起被误判为离线
function retryOnce(req) {
  return new Promise((resolve) => {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 6000);
    fetch(req, { signal: ctrl.signal, cache: 'no-store' })
      .then((r) => { clearTimeout(t); resolve(r && r.ok ? r : null); })
      .catch(() => { clearTimeout(t); resolve(null); });
  });
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;

  const isHTML =
    req.mode === 'navigate' ||
    (req.headers.get('accept') || '').includes('text/html');

  e.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.status === 200) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
        }
        return res;
      })
      .catch(() =>
        // 网络失败≠真离线（VPN 拦截、移动网络首连超时都会到这）。
        // 先带超时重试一次，真拿不到才回退缓存并打离线标记。
        retryOnce(req).then((ok) => {
          if (ok) return ok;
          return caches.match(req).then((hit) => {
            if (hit) return isHTML ? markOffline(hit) : hit;
            if (!isHTML) return Response.error();
            return caches.match('/index.html').then((h) => {
              if (h) return markOffline(h);
              return caches.match('/').then((r) => (r ? markOffline(r) : Response.error()));
            });
          });
        })
      )
  );
});
