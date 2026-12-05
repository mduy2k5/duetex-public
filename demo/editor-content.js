import { Text } from '@codemirror/state';

export function editorContentMatches(document, bytes) {
  const expected = Text.of(new TextDecoder().decode(bytes).split(/\r\n?|\n/));
  return document.eq(expected);
}

// A filename is not sufficient to reuse CodeMirror state: another project or
// commit can replace main.tex while an older undo/cursor state is still cached.
export function editorStateForFile(path, files, cache, createState) {
  if (!files.has(path)) throw Error('Tệp nguồn không còn trong dự án.');
  const cached = cache.get(path);
  if (cached && editorContentMatches(cached.doc, files.get(path))) return cached;
  const state = createState(path);
  cache.set(path, state);
  return state;
}
