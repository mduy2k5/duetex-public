import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { EditorState } from '@codemirror/state';
import { parseSyncTex, findSourceLocation, sourceSelection, resolveSourceLink } from '../demo/synctex.js';
const enc = text => new TextEncoder().encode(text);
const sources = JSON.parse(await readFile(new URL('./sync-sources.json', import.meta.url), 'utf8'));

// Fixtures compiled by the pinned BusyTeX WASM, not handcrafted coordinates.
for (const engine of ['xelatex', 'pdflatex', 'lualatex']) test(`${engine}: real PDF text positions map to the correct source file, line and CodeMirror selection`, async () => {
  const bytes = new Uint8Array(await readFile(new URL(`./sync-${engine}.synctex.gz`, import.meta.url)));
  const map = parseSyncTex(bytes, { paths: Object.keys(sources), main: 'report/main.tex' });
  const task = getDocument({ data: new Uint8Array(await readFile(new URL(`./sync-${engine}.pdf`, import.meta.url))), isEvalSupported: false });
  const document = await task.promise; let found = 0;
  try {
    for (let number = 1; number <= document.numPages; number++) {
      const page = await document.getPage(number), content = await page.getTextContent();
      for (const item of content.items.filter(i => /Alpha|Beta|Gamma|Omega|Chapter heading/.test(i.str))) {
        const hit = { pageNumber: number, x: item.transform[4] + 4, y: page.view[3] - item.transform[5], text: item.str };
        const target = resolveSourceLink(map, hit, { files: new Map(Object.entries(sources).map(([p, s]) => [p, enc(s)])), compiledRevision: 4, sourceRevision: 4 });
        assert.equal(target.reason, undefined, item.str);
        const expectedPath = /Alpha|Omega/.test(item.str) ? 'report/main.tex' : 'report/chapter.tex';
        assert.equal(target.path, expectedPath);
        const state = EditorState.create({ doc: sources[target.path] }).update({ selection: target.selection }).state;
        assert.equal(state.sliceDoc(state.selection.main.from, state.selection.main.to), item.str);
        const expectedLine = /Alpha/.test(item.str) ? 3 : /Omega/.test(item.str) ? 7 : /Beta/.test(item.str) ? 2 : /Gamma/.test(item.str) ? 4 : 1;
        assert.equal(state.doc.lineAt(state.selection.main.from).number, expectedLine);
        found++;
      }
    }
    assert.equal(found, 5);
    assert.equal(findSourceLocation(map, { pageNumber: 99, x: 0, y: 0 }), null);
    assert.equal(findSourceLocation(map, { pageNumber: 1, x: 2000, y: 2000 }), null);
  } finally { await task.destroy(); }
});

test('source selection handles Vietnamese, combining accents, ligatures, multiline whitespace and UTF-16 offsets', () => {
  for (const [source, selected, expected] of [
    ['Một dòng tiếng Việt đầy đủ dấu.\n', 'tiếng Việt', 'tiếng Việt'],
    ['Một dòng tiếng Việt với dấu tổ hợp.\n', 'tiếng Việt', 'tiếng Việt'],
    ['A ﬁnancial result.\n', 'financial', 'ﬁnancial'],
    ['Alpha first\nsecond phrase end.\n', 'first second phrase', 'first\nsecond phrase'],
    ['Một ký tự 😀 trong dòng.\n', 'ký tự 😀', 'ký tự 😀'],
  ]) {
    const range = sourceSelection(source, { line: 1 }, selected);
    assert.equal(source.slice(range.anchor, range.head), expected);
  }
  const fallback = sourceSelection('first\n\\alpha+\\beta\nlast', { line: 2, column: 4 }, 'α + β');
  assert.deepEqual(fallback, { anchor: 9, head: 9 });
});

test('stale PDF and missing source files cannot move the editor to a guessed position', async () => {
  const map = parseSyncTex(new Uint8Array(await readFile(new URL('./sync-xelatex.synctex.gz', import.meta.url))), { paths: Object.keys(sources), main: 'report/main.tex' });
  const hit = { pageNumber: 1, x: 150, y: 135, text: 'Alpha' };
  assert.deepEqual(resolveSourceLink(map, hit, { files: new Map(), compiledRevision: 1, sourceRevision: 2 }), { reason: 'stale' });
  assert.deepEqual(resolveSourceLink(map, hit, { files: new Map(), compiledRevision: 1, sourceRevision: 1 }), { reason: 'missing' });
});

test('SyncTeX applies scale/offsets and compressed coordinates while excluding paths outside the project', () => {
  const data = enc(`SyncTeX Version:1
Input:1:/home/web_user/project_dir/./main.tex
Input:2:/outside/main.tex
Input:3:/home/web_user/project_dir2/main.tex
Input:4:../main.tex
Magnification:2000
Unit:1
X Offset:6578176
Y Offset:3289088
Content:
{1
h1,2,4:6578176,6578176:657817,328908,0
g1,2:6578176,=
h2,99:6578176,6578176:657817,328908,0
h3,99:6578176,6578176:657817,328908,0
h4,99:6578176,6578176:657817,328908,0
}1
Postamble:
`);
  const map = parseSyncTex(data, { paths: ['main.tex'], main: 'main.tex' });
  const nodes = map.pages.get(1);
  assert.equal(nodes.length, 2);
  for (const node of nodes) { assert.ok(Math.abs(node.x - 300) < 1e-6); assert.ok(Math.abs(node.y - 250) < 1e-6); assert.equal(node.path, 'main.tex'); }
  assert.equal(nodes[0].column, 4);
  assert.throws(() => parseSyncTex(enc('SyncTeX Version:9'), { paths: [], main: 'main.tex' }), /Phiên bản/);
});

test('oversized gzip output is rejected before allocating the SyncTeX buffer', async () => {
  const bytes = new Uint8Array(await readFile(new URL('./sync-xelatex.synctex.gz', import.meta.url)));
  new DataView(bytes.buffer).setUint32(bytes.length - 4, 40 * 1024 * 1024, true);
  assert.throws(() => parseSyncTex(bytes, { paths: [], main: 'main.tex' }), /vượt giới hạn/);
});
