import test from 'node:test';
import assert from 'node:assert/strict';
import { EditorState } from '@codemirror/state';
import { editorStateForFile, editorContentMatches } from '../demo/editor-content.js';
const enc = value => new TextEncoder().encode(value);

test('a cached starter main.tex is replaced by the loaded report rather than reused by filename', () => {
  const sample = EditorState.create({ doc: 'Untouched sample document' });
  const files = new Map([['main.tex', enc('Báo cáo đầy đủ từ commit mới\nNội dung thật.')]]);
  const cache = new Map([['main.tex', sample]]);
  const state = editorStateForFile('main.tex', files, cache, path => EditorState.create({ doc: new TextDecoder().decode(files.get(path)) }));
  assert.notEqual(state, sample);
  assert.equal(state.doc.toString(), 'Báo cáo đầy đủ từ commit mới\nNội dung thật.');
  assert.equal(cache.get('main.tex'), state);
  assert.equal(editorContentMatches(state.doc, files.get('main.tex')), true);
  assert.equal(editorContentMatches(sample.doc, files.get('main.tex')), false);
});

test('unchanged files keep their CodeMirror state, cursor and selection including CRLF sources', () => {
  const state = EditorState.create({ doc: 'first\nsecond', selection: { anchor: 2, head: 9 } });
  const files = new Map([['main.tex', enc('first\r\nsecond')]]), cache = new Map([['main.tex', state]]);
  const reused = editorStateForFile('main.tex', files, cache, () => { throw Error('must preserve the unchanged state'); });
  assert.equal(reused, state); assert.equal(reused.selection.main.anchor, 2); assert.equal(reused.selection.main.head, 9);
});

test('switching to a new snapshot invalidates a cached chapter and opening a deleted file cannot fall back to the sample', () => {
  const cache = new Map([['chapter.tex', EditorState.create({ doc: 'old chapter' })], ['deleted.tex', EditorState.create({ doc: 'stale' })]]);
  const files = new Map([['chapter.tex', enc('new remote chapter')]]);
  const state = editorStateForFile('chapter.tex', files, cache, p => EditorState.create({ doc: new TextDecoder().decode(files.get(p)) }));
  assert.equal(state.doc.toString(), 'new remote chapter');
  assert.throws(() => editorStateForFile('deleted.tex', files, cache, () => { throw Error('must not create'); }), /không còn/);
});
