import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

test('compile worker transfers independent PDF and SyncTeX buffers on repeated compiles', async () => {
  const source = await readFile(new URL('../demo/compile-worker.js', import.meta.url), 'utf8');
  const pdf = new Uint8Array(await readFile(new URL('./sync-xelatex.pdf', import.meta.url)));
  const synctex = new Uint8Array(await readFile(new URL('./sync-xelatex.synctex.gz', import.meta.url)));
  const messages = [];
  class Pipeline {
    Module = Promise.resolve(); on_initialized_promise = Promise.resolve(); project_dir = '/home/web_user/project_dir';
    async compile(files, main) { assert.equal(main, 'report/main.tex'); assert.equal(files[0].path, main); return { pdf, synctex, exit_code: 0, log: 'OK' }; }
  }
  const self = { location: { href: 'https://writer.github.io/duetex-public/compile-worker.version.js' }, postMessage(message, transfer = []) { messages.push(structuredClone(message, { transfer })); } };
  vm.runInNewContext(source, { self, importScripts(url) { assert.equal(url, 'https://writer.github.io/duetex-public/engine/busytex_pipeline.js'); }, BusytexPipeline: Pipeline, URL, Uint8Array, performance });
  await self.onmessage({ data: { type: 'init' } });
  assert.equal(messages[0].type, 'ready');
  for (const id of [1, 2, 3]) {
    await self.onmessage({ data: { type: 'compile', id, main: 'report/main.tex', engine: 'xelatex', files: [{ path: 'report/main.tex', bytes: new TextEncoder().encode('source').buffer }] } });
    const result = messages.at(-1);
    assert.equal(result.type, 'result'); assert.equal(result.id, id); assert.equal(result.success, true);
    assert.deepEqual(result.pdf, pdf); assert.deepEqual(result.synctex, synctex);
    assert.equal(result.sourceRoot, '/home/web_user/project_dir');
  }
  assert.ok(pdf.byteLength > 0); assert.ok(synctex.byteLength > 0);
});

test('worker compile failure returns no stale PDF or SyncTeX', async () => {
  class Pipeline { Module = Promise.resolve(); on_initialized_promise = Promise.resolve(); async compile() { return { exit_code: 1, log: 'TeX error' }; } }
  const messages = [], self = { location: { href: 'https://writer.github.io/duetex-public/compile-worker.js' }, postMessage(message) { messages.push(message); } };
  vm.runInNewContext(await readFile(new URL('../demo/compile-worker.js', import.meta.url), 'utf8'), { self, importScripts() {}, BusytexPipeline: Pipeline, URL, Uint8Array, performance });
  await self.onmessage({ data: { type: 'init' } });
  await self.onmessage({ data: { type: 'compile', id: 1, engine: 'xelatex', main: 'main.tex', files: [] } });
  assert.equal(messages.at(-1).success, false); assert.equal(messages.at(-1).pdf, null); assert.equal(messages.at(-1).synctex, null);
});
