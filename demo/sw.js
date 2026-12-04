const BUILD = '__BUILD_ID__';
const VERSION = '__APP_VERSION__';
const SCOPE = new URL('./', self.location.href);
const assetPath = name => new URL(name, SCOPE).pathname;
const NS = `duetex:${SCOPE.pathname}:`;
const APP_CACHE = `${NS}app-${BUILD}`;
const ENGINE_CACHE = `${NS}engine-20261204-v1`;
const TEX_CACHE = 'duetex-texlive-2026-v1';
const versioned = name => { const dot = name.lastIndexOf('.'); return `${name.slice(0, dot)}.${VERSION}${name.slice(dot)}`; };
const NAV_PATHS = ['', 'index.html', 'latest.html'].map(assetPath);
const APP_ASSETS = ['', 'index.html', 'latest.html', 'favicon.svg', 'engine/busytex.js', 'engine/busytex_pipeline.js', 'engine/texlive-basic.js', 'engine/manifest.json', ...['app.js', 'styles.css', 'compile-worker.js', 'pdf.worker.mjs'].map(versioned)].map(assetPath);
let manifestPromise;
const manifest = () => manifestPromise ||= caches.open(APP_CACHE).then(async cache => {
  const response = (await cache.match(assetPath('engine/manifest.json'))) || await fetch(assetPath('engine/manifest.json'), { cache: 'no-store' });
  if (!response.ok) throw Error('Không tải được manifest bộ TeX.');
  return response.json();
}).catch(error => { manifestPromise = null; throw error; });
self.addEventListener('install', event => { event.waitUntil(caches.open(APP_CACHE).then(cache => cache.addAll(APP_ASSETS.map(url => new Request(new URL(url, SCOPE), { cache: 'reload' })))).then(() => self.skipWaiting())); });
self.addEventListener('activate', event => { event.waitUntil(Promise.all([self.clients.claim(), caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith(`${NS}app-`) && k !== APP_CACHE).map(k => caches.delete(k))))]).then(() => notify({ type: 'app-version', version: VERSION }))); });
self.addEventListener('message', event => { if (event.data?.type === 'get-app-version') event.source?.postMessage({ type: 'app-version', version: VERSION }); });
async function notify(data) { for (const client of await self.clients.matchAll({ type: 'window' })) client.postMessage(data); }
async function chunkResponse(file, name) {
  const cache = await caches.open(ENGINE_CACHE);
  let offset = 0;
  let index = 0;
  let stopped = false;
  const stream = new ReadableStream({
    async pull(controller) {
      if (stopped) return;
      if (index === file.chunks.length) { controller.close(); return; }
      const chunk = file.chunks[index++];
      try {
        const url = new URL(`engine/${chunk.path}`, SCOPE).href;
        let response = await cache.match(url);
        const cached = !!response;
        if (!response) {
          response = await fetch(url, { cache: 'no-store' });
          if (!response.ok) throw Error(`Không tải được phần bộ TeX: HTTP ${response.status}`);
          const bytes = await response.arrayBuffer();
          const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(b => b.toString(16).padStart(2, '0')).join('');
          if (hash !== chunk.sha256 || bytes.byteLength !== chunk.size) throw Error('Bộ TeX tải về không khớp SHA-256.');
          response = new Response(bytes, { headers: { 'Content-Type': 'application/octet-stream' } });
          await cache.put(url, response.clone());
        }
        const bytes = new Uint8Array(await response.arrayBuffer());
        offset += bytes.length;
        await notify({ type: 'engine-progress', name, loaded: offset, total: file.size, cached });
        controller.enqueue(bytes);
      } catch (error) { controller.error(error); }
    },
    cancel() { stopped = true; },
  });
  return new Response(stream, { headers: { 'Content-Type': name.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream', 'Content-Length': String(file.size), 'Cache-Control': 'no-store' } });
}
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET') return;
  if (url.origin === self.location.origin && NAV_PATHS.includes(url.pathname)) {
    event.respondWith(caches.open(APP_CACHE).then(async cache => {
      try {
        const response = await fetch(new Request(event.request, { cache: 'no-cache' }));
        if (!response.ok) throw Error('Không lấy được giao diện mới.');
        await cache.put(new URL(url.pathname, SCOPE).href, response.clone());
        return response;
      } catch (error) {
        const saved = await cache.match(new URL(url.pathname, SCOPE).href);
        if (saved) return saved;
        throw error;
      }
    }));
  } else if (url.origin === self.location.origin && ['engine/busytex.wasm', 'engine/texlive-basic.data'].map(assetPath).includes(url.pathname)) {
    event.respondWith(manifest().then(m => chunkResponse(m.files[url.pathname.split('/').pop()], url.pathname.split('/').pop())));
  } else if (url.origin === self.location.origin && APP_ASSETS.includes(url.pathname)) {
    event.respondWith(caches.open(APP_CACHE).then(async cache => (await cache.match(event.request)) || fetch(event.request)));
  } else if (url.origin === 'https://texlive2026.texlyre.org') {
    event.respondWith(caches.open(TEX_CACHE).then(async cache => {
      const saved = await cache.match(event.request);
      if (saved) return saved;
      const response = await fetch(event.request);
      if (response.status === 200 && response.type !== 'opaque') await cache.put(event.request, response.clone());
      return response;
    }));
  }
});
