import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { versionedAssetName } from '../demo/asset-version.js';

test('new entry and versioned assets bypass a legacy worker holding the broken app', async () => {
  const origin = 'https://writer.github.io'; const base = '/duetex-public/';
  const cached = new Map([[base, 'old HTML'], [base + 'app.js', 'old ge.destroy() bundle'], [base + 'styles.css', 'old CSS'], [base + 'pdf.worker.mjs', 'old worker']]);
  // Legacy production worker only intercepted its known, fixed path list.
  const legacyPaths = new Set([...cached.keys(), base + 'compile-worker.js']);
  const requested = [];
  const network = async url => { requested.push(url.pathname); return 'new asset'; };
  async function legacyWorker(url) { const path = url.pathname; return legacyPaths.has(path) && cached.has(path) ? cached.get(path) : network(url); }
  assert.equal(await legacyWorker(new URL(base, origin)), 'old HTML');
  assert.equal(await legacyWorker(new URL(base + 'latest.html', origin)), 'new asset');
  for (const name of ['app.js', 'styles.css', 'compile-worker.js', 'pdf.worker.mjs']) {
    const filename = versionedAssetName(name, 'abcdef123456');
    assert.notEqual(filename, name);
    assert.equal(await legacyWorker(new URL(base + filename, origin)), 'new asset');
    assert.equal(cached.has(base + filename), false);
  }
  assert.equal(requested.length, 5);
  assert.equal(cached.get(base + 'app.js'), 'old ge.destroy() bundle'); // No destructive clearing was needed.
});

test('all entry points and worker URLs share the build version while preserving the draft namespace', async () => {
  const app = await readFile(new URL('../demo/app.js', import.meta.url), 'utf8');
  const build = await readFile(new URL('../scripts/build-demo.mjs', import.meta.url), 'utf8');
  assert.match(app, /new URL\('\.\/', import\.meta\.url\)/);
  assert.match(app, /versionedAsset\('pdf.worker.mjs'\)/);
  assert.match(app, /new Worker\(versionedAsset\('compile-worker.js'\)\)/);
  assert.match(app, /if \(!await save\(\)\)/);
  assert.match(build, /writeFile\(path.join\(dist, 'latest.html'\), html\)/);
  assert.match(build, /define: \{ __APP_VERSION__/);
  assert.doesNotMatch(app, /indexedDB\.deleteDatabase|caches\.delete/);
});
