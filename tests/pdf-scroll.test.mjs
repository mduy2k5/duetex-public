import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { ContinuousPdfPreview } from '../demo/pdf-scroll.js';
import { replacePdfDocument } from '../demo/pdf-preview.js';
import { pdfFixture } from './pdf-fixture.mjs';

const options = labels => ({ data: pdfFixture(labels), isEvalSupported: false, standardFontDataUrl: fileURLToPath(new URL('../node_modules/pdfjs-dist/standard_fonts/', import.meta.url)).replaceAll('\\', '/') });
// Only the DOM/layout boundary is adapted. Canvas rasterization, getPage,
// text extraction and document destruction use the real PDF.js 6 objects.
function surface(document) {
  const frames = new Map(); let nextFrame = 0, zoom = 'fit'; const errors = [], visited = [];
  const dom = { createElement(tag) {
    const node = tag === 'canvas' ? document.canvasFactory.create(1, 1).canvas : {};
    Object.assign(node, { children: [], style: {}, attributes: {}, ownerDocument: dom, parentElement: null, hidden: false,
      append(...nodes) { for (const child of nodes) { child.remove(); child.parentElement = this; this.children.push(child); } },
      replaceChildren(...nodes) { for (const child of [...this.children]) child.remove(); this.append(...nodes); },
      remove() { if (this.parentElement) { const siblings = this.parentElement.children; siblings.splice(siblings.indexOf(this), 1); this.parentElement = null; } },
      setAttribute(name, value) { this.attributes[name] = value; },
    }); return node;
  } };
  const scroll = { clientWidth: 450, clientHeight: 400, scrollTop: 0, listeners: {}, addEventListener(name, fn) { this.listeners[name] = fn; } };
  const pages = dom.createElement('div'); pages.offsetTop = 25;
  const viewer = new ContinuousPdfPreview({ scroll, pages, getZoom: () => zoom, getDpr: () => 1, onPageChange: n => visited.push(n), onError: error => errors.push(error), requestFrame(fn) { const id = ++nextFrame; frames.set(id, fn); return id; }, cancelFrame: id => frames.delete(id) });
  return { viewer, scroll, pages, errors, visited, setZoom(value) { zoom = value; viewer.relayout(true); }, async flush() { for (const [id, fn] of [...frames]) { frames.delete(id); fn(); } await viewer.update(); }, canvases() { return viewer.views.filter(v => v.canvas); } };
}

test('80-page PDF scrolls continuously, updates the current page and evicts distant canvases', async () => {
  const document = await replacePdfDocument(getDocument, options(Array.from({ length: 80 }, (_, i) => `report-page-${i + 1}`)), null);
  const t = surface(document);
  try {
    await t.viewer.setDocument(document);
    assert.equal(t.pages.children.length, 80);
    assert.equal(t.visited.at(-1), 1);
    assert.match(t.viewer.views[0].text.textContent, /report-page-1/);
    assert.ok(t.canvases().length <= 8);
    const firstCanvas = t.viewer.views[0].canvas;
    // A wheel/scroll event, without clicking a next-page control.
    t.scroll.scrollTop = t.pages.offsetTop + t.viewer.views[5].top + 100;
    t.scroll.listeners.scroll(); await t.flush();
    assert.equal(t.visited.at(-1), 6);
    assert.match(t.viewer.views[5].text.textContent, /report-page-6/);
    assert.equal(firstCanvas.parentElement, null);
    assert.equal(t.viewer.views[0].canvas, null);
    t.viewer.goTo(80); await t.flush();
    assert.equal(t.visited.at(-1), 80);
    assert.match(t.viewer.views[79].text.textContent, /report-page-80/);
    assert.ok(t.canvases().length <= 8);
    assert.deepEqual(t.errors, []);
  } finally { await t.viewer.clear(); await document.loadingTask.destroy(); }
});

test('zoom and resize preserve the current page and its reading offset across mixed page sizes', async () => {
  const document = await replacePdfDocument(getDocument, options(Array.from({ length: 12 }, (_, i) => `page-${i + 1}`)), null);
  const t = surface(document);
  try {
    await t.viewer.setDocument(document);
    t.scroll.scrollTop = t.pages.offsetTop + t.viewer.views[6].top + t.viewer.views[6].height * .4;
    t.scroll.listeners.scroll(); await t.flush();
    t.setZoom('1.5'); await t.flush();
    assert.equal(t.viewer.position.pageNumber, 7); assert.ok(Math.abs(t.viewer.position.fraction - .4) < 1e-9);
    assert.equal(t.viewer.views[6].canvas.style.width, '300px');
    t.setZoom('fit'); t.scroll.clientWidth = 650; t.viewer.relayout(); await t.flush();
    assert.equal(t.viewer.position.pageNumber, 7); assert.ok(Math.abs(t.viewer.position.fraction - .4) < 1e-9);
    assert.equal(t.viewer.views[6].canvas.style.width, '600px');
    assert.notEqual(t.viewer.views[6].height, t.viewer.views[7].height);
    assert.deepEqual(t.errors, []);
  } finally { await t.viewer.clear(); await document.loadingTask.destroy(); }
});

test('repeated compile replaces all PDF pages safely and retains the reading position', async () => {
  let document = await replacePdfDocument(getDocument, options(['first-1', 'first-2', 'first-3']), null);
  const t = surface(document);
  try {
    await t.viewer.setDocument(document); t.viewer.goTo(3); await t.flush();
    for (const prefix of ['second', 'third']) {
      const previous = document, position = t.viewer.position;
      document = await replacePdfDocument(getDocument, options([`${prefix}-1`, `${prefix}-2`, `${prefix}-3`, `${prefix}-4`]), previous, () => t.viewer.clear());
      assert.equal(previous.loadingTask.destroyed, true);
      await t.viewer.setDocument(document, position);
      assert.equal(t.viewer.position.pageNumber, 3);
      assert.equal(t.pages.children.length, 4);
      assert.match(t.viewer.views[2].text.textContent, new RegExp(`${prefix}-3`));
    }
    assert.deepEqual(t.errors, []);
  } finally { await t.viewer.clear(); await document.loadingTask.destroy(); }
});

test('clearing during a render cancels and settles it before releasing its canvas', async () => {
  let started, rejectRender, canceled = false;
  const ready = new Promise(resolve => { started = resolve; });
  const page = { getViewport: ({ scale }) => ({ width: 200 * scale, height: 280 * scale }), cleanup() {}, render() { started(); return { promise: new Promise((_, reject) => { rejectRender = reject; }), cancel() { canceled = true; rejectRender(Object.assign(Error('cancelled'), { name: 'RenderingCancelledException' })); } }; } };
  const real = await replacePdfDocument(getDocument, options(['canvas-provider']), null);
  const t = surface(real);
  try {
    const loading = t.viewer.setDocument({ numPages: 1, getPage: async () => page });
    await ready; const canvas = t.viewer.views[0].canvas;
    await t.viewer.clear(); await loading;
    assert.equal(canceled, true); assert.equal(canvas.parentElement, null);
    assert.equal(t.pages.children.length, 0); assert.equal(t.viewer.document, null);
    assert.deepEqual(t.errors, []);
  } finally { await t.viewer.clear(); await real.loadingTask.destroy(); }
});

test('zoom during an in-flight render cancels the old scale and renders the new scale on a fresh canvas', async () => {
  const real = await replacePdfDocument(getDocument, options(['zoom-while-rendering']), null);
  const page = await real.getPage(1); let started, first = true, canceled = 0;
  const ready = new Promise(resolve => { started = resolve; });
  const delayed = {
    getViewport: opts => page.getViewport(opts), getTextContent: () => page.getTextContent(), cleanup: () => page.cleanup(),
    render(opts) {
      if (!first) return page.render(opts);
      first = false; let reject;
      const promise = new Promise((_, r) => { reject = r; });
      started();
      return { promise, cancel() { canceled++; reject(Object.assign(Error('cancelled'), { name: 'RenderingCancelledException' })); } };
    },
  };
  const t = surface(real);
  try {
    const loading = t.viewer.setDocument({ numPages: 1, getPage: async () => delayed });
    await ready; const old = t.viewer.views[0].canvas;
    t.setZoom('1.5'); await loading; await t.flush();
    assert.equal(canceled, 1); assert.equal(old.parentElement, null);
    assert.notEqual(t.viewer.views[0].canvas, old);
    assert.equal(t.viewer.views[0].canvas.style.width, '300px');
    assert.match(t.viewer.views[0].text.textContent, /zoom-while-rendering/);
    assert.deepEqual(t.errors, []);
  } finally { await t.viewer.clear(); await real.loadingTask.destroy(); }
});
