import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { getDocument, TextLayer } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { EditorState } from '@codemirror/state';
import { ContinuousPdfPreview } from '../demo/pdf-scroll.js';
import { parseSyncTex, resolveSourceLink } from '../demo/synctex.js';
import { pdfSourcePoint } from '../demo/pdf-selection.js';

// DOM geometry/selection boundary only. The actual PDF.js TextLayer, font
// measurement, canvas rendering, SyncTeX and CodeMirror state run unchanged.
function createDom(canvasFactory) {
  let selection = null;
  const dom = { listeners: {}, defaultView: { getSelection: () => selection }, addEventListener(name, fn) { (this.listeners[name] ||= []).push(fn); },
    setSelection(value) { selection = value; for (const fn of this.listeners.selectionchange || []) fn(); },
    createElement(tag) {
      const node = tag === 'canvas' ? canvasFactory.create(1, 1).canvas : {};
      Object.assign(node, { children: [], style: { setProperty(name, value) { this[name] = String(value); } }, dataset: {}, attributes: {}, parentElement: null, ownerDocument: dom, hidden: false, nodeType: 1, _text: '',
        append(...nodes) { for (const child of nodes) { child.remove(); child.parentElement = this; this.children.push(child); } },
        replaceChildren(...nodes) { this._text = ''; for (const child of [...this.children]) child.remove(); this.append(...nodes); },
        remove() { if (this.parentElement) { const list = this.parentElement.children; list.splice(list.indexOf(this), 1); this.parentElement = null; } },
        setAttribute(name, value) { this.attributes[name] = String(value); },
        contains(child) { for (let current = child; current; current = current.parentElement) if (current === this) return true; return false; },
        closest(selector) { for (let current = this; current; current = current.parentElement) { if (selector === '[data-pdf-item]' ? current.dataset.pdfItem !== undefined : current.className?.split(' ').includes(selector.slice(1))) return current; } return null; },
        getBoundingClientRect() { return this.rect || { left: 0, top: 0, width: parseFloat(this.style.width) || 0, height: parseFloat(this.style.height || this.style.fontSize) || 0 }; },
      });
      node.classList = { add(name) { node.className = [node.className, name].filter(Boolean).join(' '); } };
      Object.defineProperty(node, 'textContent', { configurable: true, get() { return this._text + this.children.map(n => n.textContent || '').join(''); }, set(value) { this.replaceChildren(); this._text = String(value); } });
      return node;
    },
  };
  dom.body = dom.createElement('body'); return dom;
}

async function setup({ createTextLayer = options => new TextLayer(options) } = {}) {
  const task = getDocument({ data: new Uint8Array(await readFile(new URL('./sync-xelatex.pdf', import.meta.url))), isEvalSupported: false });
  const document = await task.promise;
  const dom = createDom(document.canvasFactory), oldDocument = globalThis.document; globalThis.document = dom;
  const pages = dom.createElement('div'); pages.offsetTop = 25;
  const frames = new Map(), errors = [], hits = []; let next = 0, zoom = 'fit';
  const scroll = { clientWidth: 650, clientHeight: 500, scrollTop: 0, listeners: {}, addEventListener(name, fn) { this.listeners[name] = fn; } };
  const viewer = new ContinuousPdfPreview({ scroll, pages, getZoom: () => zoom, createTextLayer, onSourceRequest: hit => hits.push(hit), onError: error => errors.push(error), getDpr: () => 1, requestFrame(fn) { const id = ++next; frames.set(id, fn); return id; }, cancelFrame: id => frames.delete(id) });
  return { dom, pages, scroll, viewer, errors, hits, document, setZoom(value) { zoom = value; viewer.relayout(true); }, async flush() { for (const [id, fn] of [...frames]) { frames.delete(id); fn(); } await viewer.update(); }, async close() { await viewer.clear(); TextLayer.cleanup(); await task.destroy(); globalThis.document = oldDocument; } };
}

test('real PDF.js 6 TextLayer creates selectable positioned spans and survives zoom/re-render', async () => {
  const t = await setup();
  try {
    await t.viewer.setDocument(t.document);
    let view = t.viewer.views[0];
    assert.match(view.text.className, /pdf-text-layer/);
    assert.match(view.text.textContent, /Alpha marker/);
    const span = view.textLayer.textDivs.find(s => s.textContent.includes('Beta'));
    assert.ok(span); assert.match(span.style.left, /%$/); assert.match(span.style.top, /%$/);
    assert.ok(span.style['--font-height']); assert.ok(span.style['--scale-x']);
    assert.equal(view.textItems[Number(span.dataset.pdfItem)].str, span.textContent);
    const previous = view.text;
    t.setZoom('1.5'); await t.flush(); view = t.viewer.views[0];
    assert.equal(previous.parentElement, null); assert.notEqual(view.text, previous);
    assert.equal(view.text.style['--total-scale-factor'], '1.5');
    assert.match(view.text.textContent, /Beta marker/);
    assert.deepEqual(t.errors, []);
  } finally { await t.close(); }
});

test('drag selection in the PDF maps to the chapter source while keeping native selection available for copy', async () => {
  const t = await setup();
  try {
    await t.viewer.setDocument(t.document);
    const view = t.viewer.views[0], span = view.textLayer.textDivs.find(s => s.textContent.includes('Beta'));
    const item = view.textItems[Number(span.dataset.pdfItem)], viewport = view.page.getViewport({ scale: view.scale });
    const [left, baseline] = viewport.convertToViewportPoint(item.transform[4], item.transform[5]);
    view.element.rect = { left: 10, top: 25, width: viewport.width, height: viewport.height };
    const rect = { left: left + 10, top: baseline + 25 - 8 * view.scale, width: item.width * view.scale, height: 10 * view.scale };
    const node = { nodeType: 3, parentElement: span };
    const range = { startContainer: node, endContainer: node, getClientRects: () => [rect] };
    const selection = { rangeCount: 1, isCollapsed: false, anchorNode: node, focusNode: node, toString: () => item.str, getRangeAt: () => range };
    t.dom.setSelection(selection);
    t.scroll.listeners.pointerup({ target: span, button: 0, clientX: rect.left, clientY: rect.top });
    assert.equal(t.hits.length, 1);
    const sources = JSON.parse(await readFile(new URL('./sync-sources.json', import.meta.url), 'utf8'));
    const map = parseSyncTex(new Uint8Array(await readFile(new URL('./sync-xelatex.synctex.gz', import.meta.url))), { paths: Object.keys(sources), main: 'report/main.tex' });
    const target = resolveSourceLink(map, t.hits[0], { files: new Map(Object.entries(sources).map(([p, s]) => [p, new TextEncoder().encode(s)])), compiledRevision: 1, sourceRevision: 1 });
    assert.equal(target.path, 'report/chapter.tex');
    const state = EditorState.create({ doc: sources[target.path] }).update({ selection: target.selection }).state;
    assert.equal(state.doc.lineAt(state.selection.main.anchor).number, 2);
    assert.equal(state.sliceDoc(state.selection.main.from, state.selection.main.to), item.str);
    assert.equal(t.dom.defaultView.getSelection(), selection); assert.equal(selection.toString(), item.str);
    // Virtualization must not destroy the selection anchor during a scroll.
    t.scroll.scrollTop = 100000; await t.viewer.update();
    assert.equal(view.text.parentElement, view.element);
    t.dom.setSelection(null); await t.flush(); assert.equal(view.text, null);
    assert.deepEqual(t.errors, []);
  } finally { await t.close(); }
});

test('text-layer failure leaves the rendered PDF readable and downloadable', async () => {
  const t = await setup({ createTextLayer: () => { throw Error('text layer unavailable'); } });
  try {
    await t.viewer.setDocument(t.document);
    const view = t.viewer.views[0];
    assert.equal(view.rendered, true); assert.equal(view.canvas.hidden, false);
    assert.match(view.text.textContent, /Alpha/); assert.equal(view.text.className, 'sr-only');
    assert.ok(t.errors.length); assert.match(t.errors[0].message, /PDF vẫn xem/);
  } finally { await t.close(); }
});

test('source pointer ignores right-click and selections outside the PDF', () => {
  assert.equal(pdfSourcePoint({ event: { button: 2 } }), null);
  assert.equal(pdfSourcePoint({ event: { button: 0 }, pages: { contains: () => false }, selection: { rangeCount: 1, isCollapsed: false, getRangeAt: () => ({}) } }), null);
});

test('zoom during text-layer rendering cancels the old layer and preserves the new page', async () => {
  let first = true, started, reject; const ready = new Promise(resolve => { started = resolve; });
  const blocked = new Promise((_, r) => { reject = r; });
  const t = await setup({ createTextLayer: options => {
    const layer = new TextLayer(options);
    if (!first) return layer;
    first = false;
    return { get textDivs() { return layer.textDivs; }, async render() { await layer.render(); started(); await blocked; }, cancel() { layer.cancel(); reject(Object.assign(Error('cancelled'), { name: 'AbortException' })); } };
  } });
  try {
    const loading = t.viewer.setDocument(t.document); await ready;
    const old = t.viewer.views[0].text; t.setZoom('1.5'); await loading; await t.flush();
    assert.equal(old.parentElement, null); assert.equal(t.viewer.views[0].rendered, true);
    assert.match(t.viewer.views[0].text.textContent, /Alpha/);
    assert.equal(t.viewer.views[0].text.style['--total-scale-factor'], '1.5');
    assert.deepEqual(t.errors, []);
  } finally { await t.close(); }
});
