import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { getDocument, version } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { cancelPdfRender, replacePdfDocument } from '../demo/pdf-preview.js';

function fixture(text) {
  const stream = `BT /F1 12 Tf 10 100 Td (${text}) Tj ET\n`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}endstream`,
  ];
  let pdf = '%PDF-1.7\n'; const offsets = [0];
  for (let i = 0; i < objects.length; i++) { offsets.push(pdf.length); pdf += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`; }
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` + offsets.slice(1).map(n => `${String(n).padStart(10, '0')} 00000 n \n`).join('');
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
}
const options = text => ({ data: fixture(text), isEvalSupported: false, standardFontDataUrl: fileURLToPath(new URL('../node_modules/pdfjs-dist/standard_fonts/', import.meta.url)).replaceAll('\\', '/') });
const pageText = async doc => (await (await doc.getPage(1)).getTextContent()).items.map(item => item.str).join(' ');

test('real PDF.js 6 replaces the preview three times using loadingTask.destroy', async () => {
  assert.match(version, /^6\./);
  let current = null; let swaps = 0;
  try {
    for (const label of ['compile-one', 'compile-two', 'compile-three']) {
      const previous = current;
      current = await replacePdfDocument(getDocument, options(label), previous, async () => { swaps++; });
      assert.equal(typeof current.destroy, 'undefined'); // Reproduces the API mismatch behind recompile failure.
      assert.equal(current.numPages, 1);
      assert.match(await pageText(current), new RegExp(label));
      const page = await current.getPage(1);
      const viewport = page.getViewport({ scale: 1 });
      const surface = current.canvasFactory.create(viewport.width, viewport.height);
      try { await page.render({ canvas: surface.canvas, canvasContext: surface.context, viewport }).promise; }
      finally { current.canvasFactory.destroy(surface); }
      if (previous) assert.equal(previous.loadingTask.destroyed, true);
    }
    assert.equal(swaps, 3);
  } finally { if (current) await current.loadingTask.destroy(); }
});

test('failed replacement keeps the previous PDF usable and releases the failed task', async () => {
  const previous = await replacePdfDocument(getDocument, options('keep-old-preview'), null);
  let candidate;
  const load = opts => (candidate = getDocument(opts));
  try {
    await assert.rejects(replacePdfDocument(load, { data: new Uint8Array() }, previous));
    assert.equal(candidate.destroyed, true);
    assert.equal(previous.loadingTask.destroyed, false);
    assert.match(await pageText(previous), /keep-old-preview/);
  } finally { await previous.loadingTask.destroy(); }
});

test('cancel before swapping releases candidate without destroying the previous PDF', async () => {
  const previous = await replacePdfDocument(getDocument, options('still-current'), null);
  let candidate;
  try {
    await assert.rejects(replacePdfDocument(opts => (candidate = getDocument(opts)), options('cancelled'), previous, async () => { throw Error('cancelled'); }), /cancelled/);
    assert.equal(candidate.destroyed, true);
    assert.equal(previous.loadingTask.destroyed, false);
    assert.match(await pageText(previous), /still-current/);
  } finally { await previous.loadingTask.destroy(); }
});

test('old render is cancelled and settled before its document is destroyed', async () => {
  const events = []; let reject;
  const render = { promise: new Promise((_, r) => { reject = r; }), cancel() { events.push('cancel'); reject(Object.assign(Error('cancelled'), { name: 'RenderingCancelledException' })); } };
  const previous = { loadingTask: { async destroy() { events.push('destroy-old'); } } };
  const next = { loadingTask: { async destroy() { events.push('destroy-new'); } } };
  const task = { promise: Promise.resolve(next), destroy: next.loadingTask.destroy };
  assert.equal(await replacePdfDocument(() => task, {}, previous, async () => { await cancelPdfRender(render); events.push('render-settled'); }), next);
  assert.deepEqual(events, ['cancel', 'render-settled', 'destroy-old']);
});
