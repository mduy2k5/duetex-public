import { gunzipSync } from 'fflate';

const SP_PER_BP = 65781.76;
const MAX_SYNC_BYTES = 32 * 1024 * 1024;
function normalizePath(value) {
  const parts = [];
  for (const part of value.replaceAll('\\', '/').split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') { if (!parts.length) return null; parts.pop(); }
    else parts.push(part);
  }
  return (value.startsWith('/') ? '/' : '') + parts.join('/');
}
function sourcePath(value, paths, main, root) {
  const normalized = normalizePath(value);
  if (!normalized) return null;
  if (normalized.startsWith('/')) {
    const prefix = normalizePath(root) + '/';
    if (!normalized.startsWith(prefix)) return null;
    const relative = normalized.slice(prefix.length);
    return paths.has(relative) ? relative : null;
  }
  const directory = main.includes('/') ? main.slice(0, main.lastIndexOf('/') + 1) : '';
  const relative = normalizePath(directory + value);
  return paths.has(relative) ? relative : paths.has(normalized) ? normalized : null;
}

// Version-1 records emitted by the pinned BusyTeX engines. Geometry uses PDF
// points from the top-left, including XeTeX's preamble offsets. System inputs
// are excluded: navigation can only target files in the compiled project.
export function parseSyncTex(bytes, { paths, main, sourceRoot = '/home/web_user/project_dir' }) {
  if (!bytes?.length) return null;
  if (bytes.length > MAX_SYNC_BYTES) throw Error('Dữ liệu SyncTeX vượt giới hạn.');
  let data = bytes;
  if (bytes[0] === 31 && bytes[1] === 139) {
    const size = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(bytes.length - 4, true);
    if (size > MAX_SYNC_BYTES) throw Error('Dữ liệu SyncTeX giải nén vượt giới hạn.');
    data = gunzipSync(bytes, { out: new Uint8Array(size) });
  }
  const text = new TextDecoder().decode(data);
  if (!text.startsWith('SyncTeX Version:1')) throw Error('Phiên bản SyncTeX chưa được hỗ trợ.');
  const allowed = new Set(paths), inputs = new Map(), pages = new Map(), stack = [];
  let unit = 1, magnification = 1000, xOffset = 0, yOffset = 0, page = 0, lastY = 0, forms = 0, records = 0;
  let content = false;
  for (const line of text.split(/\r?\n/)) {
    const input = /^Input:(\d+):(.*)$/.exec(line);
    if (input) { const path = sourcePath(input[2], allowed, main, sourceRoot); if (path) inputs.set(Number(input[1]), path); continue; }
    if (!content) {
      if (line.startsWith('Unit:')) unit = Number(line.slice(5));
      else if (line.startsWith('Magnification:')) magnification = Number(line.slice(14));
      else if (line.startsWith('X Offset:')) xOffset = Number(line.slice(9));
      else if (line.startsWith('Y Offset:')) yOffset = Number(line.slice(9));
      else if (line === 'Content:') content = true;
      continue;
    }
    if (line.startsWith('Postamble:')) break;
    if (line[0] === '<') { forms++; continue; }
    if (line[0] === '>') { forms = Math.max(0, forms - 1); continue; }
    if (forms) continue; // Unplaced PDF form templates are not page coordinates.
    if (line[0] === '{') { page = Number(line.slice(1)); stack.length = 0; lastY = 0; continue; }
    if (line[0] === '}') { page = 0; stack.length = 0; continue; }
    if (line === ')' || line === ']') { stack.pop(); continue; }
    if (!page) continue;
    const match = /^([\[\(vhxgk$])(-?\d+),(-?\d+)(?:,(-?\d+))?:(-?\d+),(=|-?\d+)(?::(-?\d+)(?:,(-?\d+),(-?\d+))?)?/.exec(line);
    if (!match) continue;
    const [, kind, tag, sourceLine, column, sx, sy, sw, sh, sd] = match;
    const y = sy === '=' ? lastY : Number(sy); lastY = y;
    const parent = [...stack].reverse().find(box => box.kind === '(');
    const node = { kind, path: inputs.get(Number(tag)), line: Number(sourceLine), column: Math.max(0, Number(column) || 0), x: Number(sx), y, width: Number(sw) || 0, height: Number(sh) || parent?.height || 0, depth: Number(sd) || parent?.depth || 0 };
    if (kind === '[' || kind === '(') stack.push(node);
    if (kind === '[' || kind === 'v' || !node.path || node.line < 1 || (kind === 'x' && y === 0)) continue;
    if (++records > 500000) throw Error('Dữ liệu SyncTeX có quá nhiều bản ghi.');
    if (!pages.has(page)) pages.set(page, []);
    pages.get(page).push(node);
  }
  if (![unit, magnification, xOffset, yOffset].every(Number.isFinite) || unit <= 0 || magnification <= 0) throw Error('Tỷ lệ SyncTeX không hợp lệ.');
  const scale = unit / SP_PER_BP * magnification / 1000;
  const ox = xOffset * unit / SP_PER_BP, oy = yOffset * unit / SP_PER_BP;
  for (const nodes of pages.values()) for (const node of nodes) {
    node.x = node.x * scale + ox; node.y = node.y * scale + oy;
    node.width *= scale; node.height *= scale; node.depth *= scale;
  }
  return { pages };
}

export function findSourceLocation(map, { pageNumber, x, y }) {
  const nodes = map?.pages.get(pageNumber);
  if (!nodes || !Number.isFinite(x) || !Number.isFinite(y)) return null;
  let best = null, score = Infinity;
  for (const node of nodes) {
    const top = node.y - Math.max(node.height, 5), bottom = node.y + Math.max(node.depth, 2);
    const dy = Math.max(top - y, y - bottom, 0);
    const dx = node.kind === '(' || node.kind === 'h' ? Math.max(node.x - x, x - node.x - Math.abs(node.width), 0) : Math.abs(node.x - x);
    const distance = dy * 20 + Math.abs(node.y - y) * .4 + dx + (node.kind === '(' ? 80 : 0);
    if (distance < score) { score = distance; best = node; }
  }
  // Margins/blank areas must not jump to unrelated source text.
  return best && score < 180 ? { path: best.path, line: best.line, column: best.column } : null;
}

function searchable(value) {
  let text = '', offsets = [], ends = [];
  for (const match of value.matchAll(/\P{M}\p{M}*|\p{M}+/gu)) {
    const char = match[0], i = match.index;
    const normalized = char.normalize('NFKC');
    for (const letter of normalized) {
      if (/\s/u.test(letter)) { if (text.endsWith(' ')) continue; text += ' '; offsets.push(i); ends.push(i + char.length); }
      else { text += letter; for (let j = 0; j < letter.length; j++) { offsets.push(i); ends.push(i + char.length); } }
    }
  }
  return { text, offsets, ends };
}

// SyncTeX is line-accurate; literal selected text refines the column when it
// exists near that line. Macros/math without a literal match retain the line.
export function sourceSelection(source, location, selectedText = '') {
  const lines = source.split('\n'), number = Math.max(1, Math.min(lines.length, location.line));
  const starts = []; let offset = 0;
  for (const line of lines) { starts.push(offset); offset += line.length + 1; }
  const needle = searchable(selectedText.trim().slice(0, 160)).text;
  if (needle.length >= 3 && /\p{L}/u.test(needle)) {
    const first = Math.max(0, number - 7), last = Math.min(lines.length, number + 6);
    const start = starts[first], end = last < lines.length ? starts[last] : source.length;
    const haystack = searchable(source.slice(start, end)); let at = -1, best = null;
    while ((at = haystack.text.indexOf(needle, at + 1)) !== -1) {
      const anchor = start + haystack.offsets[at];
      const lineDistance = Math.abs(first + source.slice(start, anchor).split('\n').length - number);
      if (!best || lineDistance < best.distance) best = { anchor, head: start + haystack.ends[at + needle.length - 1], distance: lineDistance };
    }
    if (best) return { anchor: best.anchor, head: best.head };
  }
  const anchor = starts[number - 1] + Math.min(lines[number - 1].length, Math.max(0, (location.column || 1) - 1));
  return { anchor, head: anchor };
}

export function resolveSourceLink(map, hit, { files, compiledRevision, sourceRevision }) {
  if (!map || compiledRevision !== sourceRevision) return { reason: 'stale' };
  const location = findSourceLocation(map, hit);
  if (!location || !files.has(location.path)) return { reason: 'missing' };
  return { path: location.path, selection: sourceSelection(new TextDecoder().decode(files.get(location.path)), location, hit.text) };
}
