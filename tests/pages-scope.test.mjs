import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { createHash, webcrypto } from 'node:crypto';
const origin = 'https://writer.github.io';
const base = '/duetex-public/';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const swSource = await readFile(new URL('../demo/sw.js', import.meta.url), 'utf8');

test('GitHub Pages subpath: cold/offline streams, integrity, isolated caches and no GitHub API caching', async () => {
  const bytes = new Uint8Array([0, 97, 115, 109, 9, 10]);
  const manifest = { files: {
    'busytex.wasm': { size: bytes.length, chunks: [{ path: 'fixture.part', size: bytes.length, sha256: hash(bytes) }] },
    'texlive-basic.data': { size: bytes.length, chunks: [{ path: 'fixture.part', size: bytes.length, sha256: hash(bytes) }] },
  } };
  const stores = new Map([['duetex:/another-app/:app-keep', new Map()], ['duetex:/duetex-public/:app-obsolete', new Map()], ['duetex:/duetex-public/:engine-existing', new Map()]]); let reads = 0, offline = false, corrupt = false, pageRevision = 1;
  const key = value => new URL(typeof value === 'string' ? value : value.url, origin).href;
  const caches = {
    async open(name) {
      if (!stores.has(name)) stores.set(name, new Map()); const data = stores.get(name);
      return { async match(url) { return data.get(key(url))?.clone(); }, async put(url, response) { data.set(key(url), response.clone()); }, async addAll(urls) { for (const url of urls) data.set(key(url), await fetch(url)); } };
    }, async keys() { return [...stores.keys()]; }, async delete(name) { return stores.delete(name); },
  };
  async function fetch(value) {
    if (offline) throw Error('offline'); reads++;
    if (value instanceof Request) assert.ok(['reload', 'no-cache'].includes(value.cache));
    const path = new URL(typeof value === 'string' ? value : value.url, origin).pathname; assert.ok(path.startsWith(base), `Unexpected unscoped request ${path}`);
    if (path.endsWith('manifest.json')) return Response.json(manifest);
    if ([base, base + 'index.html', base + 'latest.html'].includes(path)) return new Response(`page-v${pageRevision}`);
    if (path.endsWith('.part')) { const data = bytes.slice(); if (corrupt) data[0] ^= 1; return new Response(data); }
    return new Response('fixture');
  }
  function worker() {
    const events = {};
    const self = { location: { origin, href: origin + base + 'sw.js' }, addEventListener(type, fn) { events[type] = fn; }, async skipWaiting() {}, clients: { async claim() {}, async matchAll() { return []; } } };
    vm.runInNewContext(swSource, { self, caches, fetch, URL, Uint8Array, Request, Response, ReadableStream, crypto: webcrypto });
    return events;
  }
  async function request(events, path) { let result; events.fetch({ request: new Request(origin + path), respondWith(response) { result = response; } }); return result; }
  let events = worker(); let installed; events.install({ waitUntil(value) { installed = value; } }); await installed;
  let activated; events.activate({ waitUntil(value) { activated = value; } }); await activated;
  assert.ok(stores.has('duetex:/another-app/:app-keep'));
  assert.equal(stores.has('duetex:/duetex-public/:app-obsolete'), false);
  assert.ok(stores.has('duetex:/duetex-public/:engine-existing'));
  pageRevision = 2;
  assert.equal(await (await request(events, base)).text(), 'page-v2'); // The previous cached HTML must not win online.
  const response = await request(events, base + 'engine/busytex.wasm');
  assert.equal(response.headers.get('Content-Type'), 'application/wasm');
  assert.equal(hash(new Uint8Array(await response.arrayBuffer())), hash(bytes));
  const before = reads; offline = true; events = worker();
  assert.equal(hash(new Uint8Array(await (await request(events, base + 'engine/busytex.wasm')).arrayBuffer())), hash(bytes));
  assert.equal(reads, before);
  assert.equal(await (await request(events, base)).text(), 'page-v2'); // Offline still has the last fetched document.
  let intercepted = false;
  events.fetch({ request: new Request('https://api.github.com/repos/owner/private', { headers: { Authorization: 'Bearer fake' } }), respondWith() { intercepted = true; } });
  assert.equal(intercepted, false);
  offline = false; corrupt = true;
  for (const name of [...stores.keys()]) if (name.includes(':engine-')) stores.delete(name);
  events = worker(); const broken = await request(events, base + 'engine/busytex.wasm');
  await assert.rejects(broken.arrayBuffer(), /SHA-256/);
});

test('all fixed DOM ids exist; app and worker use relative/base-aware asset paths', async () => {
  const html = await readFile(new URL('../demo/index.html', import.meta.url), 'utf8');
  const app = await readFile(new URL('../demo/app.js', import.meta.url), 'utf8');
  const worker = await readFile(new URL('../demo/compile-worker.js', import.meta.url), 'utf8');
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]);
  assert.equal(ids.length, new Set(ids).size);
  assert.doesNotMatch(html.match(/<input\b[^>]*id="git-folder"[^>]*>/)[0], /\brequired\b/);
  for (const match of app.matchAll(/\$\('([^']+)'\)/g)) assert.ok(ids.includes(match[1]), `Missing DOM id ${match[1]}`);
  assert.doesNotMatch(html, /(?:src|href)="\/(?!\/)/);
  assert.doesNotMatch(app, /(?:new Worker|register)\('\//);
  assert.doesNotMatch(worker, /'\/engine\//);
  assert.match(app, /new URL\('\.\/', import\.meta\.url\)/);
  assert.match(app, /draftRecord\(\{ files, active, main, engine, syncCheckpoint \}\)/);
  assert.doesNotMatch(app, /saved\.gitConfig|saved\.gitBase/);
  assert.doesNotMatch(app, /localStorage\.setItem|sessionStorage\.setItem/);
});
