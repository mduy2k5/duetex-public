import { cancelPdfRender } from './pdf-preview.js';
import { pdfSourcePoint } from './pdf-selection.js';

// Keep every page in the scroll layout, but retain only nearby canvas pixels.
// PDFDocumentLoadingTask remains owned by the caller, including on replacement.
export class ContinuousPdfPreview {
  constructor({ scroll, pages, getZoom, createTextLayer = null, onSourceRequest = () => {}, onPageChange = () => {}, onError = () => {}, getDpr = () => globalThis.devicePixelRatio || 1, requestFrame = fn => requestAnimationFrame(fn), cancelFrame = id => cancelAnimationFrame(id) }) {
    Object.assign(this, { scroll, pages, getZoom, createTextLayer, onSourceRequest, onPageChange, onError, getDpr, requestFrame, cancelFrame });
    this.views = []; this.document = null; this.generation = 0; this.frame = null; this.pump = null; this.wanted = new Set();
    scroll.addEventListener('scroll', () => this.schedule(), { passive: true });
    scroll.addEventListener('pointerup', event => {
      const hit = pdfSourcePoint({ event, selection: this.selection, pages, views: this.views });
      if (hit) Promise.resolve(this.onSourceRequest(hit)).catch(error => this.onError(error));
    });
    pages.ownerDocument.addEventListener?.('selectionchange', () => this.schedule());
    this.resize = typeof ResizeObserver === 'function' ? new ResizeObserver(() => this.relayout()) : null;
    this.resize?.observe(scroll);
  }
  get selection() { return this.pages.ownerDocument.defaultView?.getSelection?.(); }
  isSelected(view) { const selection = this.selection; return !!selection && (view.element.contains(selection.anchorNode) || view.element.contains(selection.focusNode)); }
  get position() {
    const top = this.scroll.scrollTop - this.pages.offsetTop;
    const view = this.views.find(v => v.top + v.height > top) || this.views.at(-1);
    return view ? { pageNumber: view.number, fraction: Math.max(0, Math.min(1, (top - view.top) / view.height)) } : { pageNumber: 1, fraction: 0 };
  }
  async clear() {
    this.generation++; this.document = null;
    if (this.frame !== null) this.cancelFrame(this.frame);
    this.frame = null; this.wanted.clear();
    for (const view of this.views) view.textLayer?.cancel();
    await Promise.all(this.views.filter(v => v.task).map(v => cancelPdfRender(v.task).catch(() => {})));
    await this.pump;
    for (const view of this.views) this.release(view, true);
    this.views = []; this.pages.replaceChildren();
  }
  async setDocument(document, position = { pageNumber: 1, fraction: 0 }) {
    await this.clear();
    this.document = document;
    const generation = this.generation;
    const views = [];
    for (let number = 1; number <= document.numPages; number++) {
      const page = await document.getPage(number);
      if (generation !== this.generation) return;
      const normal = page.getViewport({ scale: 1 });
      const element = this.pages.ownerDocument.createElement('div');
      element.className = 'pdf-page'; element.setAttribute('role', 'group'); element.setAttribute('aria-label', `Trang ${number} trên ${document.numPages}`);
      const placeholder = this.pages.ownerDocument.createElement('span');
      placeholder.className = 'pdf-page-placeholder'; placeholder.textContent = `Trang ${number}`;
      element.append(placeholder);
      views.push({ number, page, normal, element, placeholder, canvas: null, text: null, textLayer: null, textItems: null, task: null, busy: false, rendered: false, failed: false });
    }
    this.views = views; this.pages.replaceChildren(...views.map(v => v.element));
    this.layout(); this.restorePosition(position);
    await this.update();
  }
  layout() {
    const available = Math.max(100, this.scroll.clientWidth - 50);
    this.layoutWidth = this.scroll.clientWidth;
    let top = 0, width = available;
    for (const view of this.views) {
      const zoom = this.getZoom();
      view.scale = zoom === 'fit' ? Math.max(.1, Math.min(3, available / view.normal.width)) : Math.max(.1, Math.min(3, Number(zoom) || 1));
      view.width = view.normal.width * view.scale; view.height = view.normal.height * view.scale; view.top = top;
      view.element.style.width = `${view.width}px`; view.element.style.height = `${view.height}px`;
      top += view.height + 20; width = Math.max(width, view.width);
    }
    this.pages.style.width = `${width}px`;
  }
  restorePosition({ pageNumber = 1, fraction = 0 }) {
    const view = this.views[Math.max(0, Math.min(this.views.length - 1, pageNumber - 1))];
    if (view) this.scroll.scrollTop = this.pages.offsetTop + view.top + view.height * fraction;
  }
  goTo(number) {
    if (!Number.isFinite(Number(number))) return;
    this.restorePosition({ pageNumber: Math.round(Number(number)) }); this.schedule();
  }
  relayout(force = false) {
    if (!this.document || (!force && this.layoutWidth === this.scroll.clientWidth)) { this.schedule(); return; }
    const position = this.position;
    this.layout(); this.restorePosition(position);
    // The in-flight canvas finishes/cancels at its old scale before reusing a
    // canvas. A new queued render always reads the current viewport dimensions.
    for (const view of this.views) { view.rendered = false; view.failed = false; if (view.busy) { view.task?.cancel(); view.textLayer?.cancel(); } else this.release(view, true); }
    this.schedule();
  }
  schedule() {
    if (!this.document || this.frame !== null) return;
    this.frame = this.requestFrame(() => { this.frame = null; this.update().catch(error => this.onError(error)); });
  }
  update() {
    if (!this.document) return Promise.resolve();
    const top = this.scroll.scrollTop - this.pages.offsetTop, height = this.scroll.clientHeight;
    const cursor = top + Math.min(120, height / 3);
    const current = this.views.find(v => v.top + v.height > cursor) || this.views.at(-1);
    if (current) this.onPageChange(current.number, this.views.length);
    const distance = view => Math.abs(view.top + view.height / 2 - (top + height / 2));
    const intersects = view => view.top < top + height && view.top + view.height > top;
    const nearby = this.views.filter(v => v.top < top + height * 2 && v.top + v.height > top - height);
    nearby.sort((a, b) => Number(intersects(b)) - Number(intersects(a)) || distance(a) - distance(b));
    this.wanted = new Set(nearby.slice(0, 8));
    for (const view of this.views) if (!this.wanted.has(view) && !this.isSelected(view)) { if (view.busy) { view.task?.cancel(); view.textLayer?.cancel(); } else this.release(view); }
    if (!this.pump) {
      const generation = this.generation;
      this.pump = this.draw(generation).finally(() => { this.pump = null; });
    }
    return this.pump;
  }
  release(view, force = false) {
    if (view.busy || (!force && this.isSelected(view))) return;
    const hadContent = !!(view.canvas || view.text);
    if (view.canvas) { view.canvas.width = 0; view.canvas.height = 0; view.canvas.remove(); view.canvas = null; }
    view.textLayer?.cancel(); view.textLayer = null; view.textItems = null;
    view.text?.remove(); view.text = null; view.rendered = false;
    view.placeholder.hidden = false;
    if (hadContent) view.page.cleanup();
  }
  async draw(generation) {
    while (this.document && generation === this.generation) {
      const view = [...this.wanted].find(v => !v.rendered && !v.failed);
      if (!view) return;
      view.busy = true;
      const scale = view.scale;
      try {
        const viewport = view.page.getViewport({ scale });
        // Bound a single canvas as well as the number retained at high zoom.
        const dpr = Math.min(2, Math.max(1, this.getDpr()), Math.sqrt(8000000 / (viewport.width * viewport.height)));
        const canvas = this.pages.ownerDocument.createElement('canvas');
        view.canvas = canvas; canvas.hidden = true;
        canvas.width = Math.max(1, Math.floor(viewport.width * dpr)); canvas.height = Math.max(1, Math.floor(viewport.height * dpr));
        canvas.style.width = `${viewport.width}px`; canvas.style.height = `${viewport.height}px`;
        canvas.setAttribute('role', 'img'); canvas.setAttribute('aria-label', `Trang ${view.number}`);
        view.element.append(canvas);
        const task = view.page.render({ canvas, canvasContext: canvas.getContext('2d'), viewport, transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined });
        view.task = task;
        await task.promise; view.task = null;
        if (generation !== this.generation || view.scale !== scale || (!this.wanted.has(view) && !this.isSelected(view))) continue;
        const text = await view.page.getTextContent();
        if (generation !== this.generation || view.scale !== scale || (!this.wanted.has(view) && !this.isSelected(view))) continue;
        const layer = this.pages.ownerDocument.createElement('div');
        view.text = layer; view.element.append(layer);
        if (this.createTextLayer) {
          layer.className = 'textLayer pdf-text-layer';
          layer.style.setProperty('--total-scale-factor', viewport.scale * (view.page.userUnit || 1));
          layer.style.setProperty('--scale-round-x', '1px'); layer.style.setProperty('--scale-round-y', '1px');
          try {
            const textLayer = this.createTextLayer({ textContentSource: text, container: layer, viewport }); view.textLayer = textLayer;
            await textLayer.render();
            if (generation !== this.generation || view.scale !== scale || (!this.wanted.has(view) && !this.isSelected(view))) continue;
            view.textItems = text.items.filter(item => typeof item.str === 'string');
            for (const [index, span] of textLayer.textDivs.entries()) span.dataset.pdfItem = index;
          } catch (error) {
            if (['AbortException', 'RenderingCancelledException'].includes(error?.name) || generation !== this.generation) throw error;
            view.textLayer?.cancel(); view.textLayer = null;
            layer.replaceChildren(); layer.className = 'sr-only'; layer.textContent = text.items.map(item => item.str || '').join(' ');
            this.onError(Error('Chưa tạo được lớp chọn chữ. PDF vẫn xem và tải được.'));
          }
        } else { layer.className = 'sr-only'; layer.textContent = text.items.map(item => item.str || '').join(' '); }
        canvas.hidden = false; view.placeholder.hidden = true; view.rendered = true;
      } catch (error) {
        if (generation === this.generation && !['RenderingCancelledException', 'AbortException'].includes(error?.name)) { view.failed = true; view.placeholder.textContent = `Trang ${view.number} · Không hiển thị được`; this.onError(error); }
      } finally {
        view.task = null; view.busy = false;
        if (!view.rendered || !this.wanted.has(view) || generation !== this.generation) this.release(view, generation !== this.generation || view.scale !== scale || view.failed);
      }
    }
  }
}
