import { EditorState, Compartment } from '@codemirror/state';
import { EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter, drawSelection } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { StreamLanguage, syntaxHighlighting, defaultHighlightStyle, bracketMatching } from '@codemirror/language';
import { stex } from '@codemirror/legacy-modes/mode/stex';
import { searchKeymap, highlightSelectionMatches } from '@codemirror/search';
import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete';
import { unzipSync, zipSync } from 'fflate';
import * as pdfjs from 'pdfjs-dist';
import { GitHubProject, configKey, normalizeConfig, parseRepoUrl, projectFromSnapshot } from './github-sync.js';
import { GitHubConnection, bindReportPicker } from './github-connection.js';
import { draftRecord, checkpointRecord } from './draft-storage.js';
import { ReportSync, prepareSyncSession, describeChanges, initialLocalFiles, assertNotStarterOverwrite } from './report-sync.js';
import { editorStateForFile, editorContentMatches } from './editor-content.js';
import { retainUnsyncedFonts } from './font-files.js';
import { replacePdfDocument } from './pdf-preview.js';
import { ContinuousPdfPreview } from './pdf-scroll.js';
import { parseSyncTex, resolveSourceLink } from './synctex.js';
import { versionedAssetName } from './asset-version.js';
import { bindPaneResizer } from './pane-resizer.js';
const APP_VERSION = __APP_VERSION__;
const BASE = new URL('./', import.meta.url);
const asset = path => new URL(path, BASE).href;
const versionedAsset = name => asset(versionedAssetName(name, APP_VERSION));
pdfjs.GlobalWorkerOptions.workerSrc = versionedAsset('pdf.worker.mjs');

const $ = id => document.getElementById(id);
const paneResizer = bindPaneResizer(document.querySelector('.workspace'), $('pane-resizer'), $('writing-pane'), $('preview-pane'));
$('toggle-sidebar').onclick = () => {
  const collapsed = document.querySelector('.workspace').classList.toggle('sidebar-collapsed');
  $('file-sidebar').hidden = collapsed;
  const label = collapsed ? 'Mở thanh tệp' : 'Thu gọn thanh tệp';
  $('toggle-sidebar').setAttribute('aria-expanded', String(!collapsed));
  $('toggle-sidebar').setAttribute('aria-label', label);
  $('toggle-sidebar').title = label;
  paneResizer.refresh();
};
const MAX_TOTAL = 150 * 1024 * 1024;
const textExtensions = /\.(tex|bib|bbl|bst|sty|cls|def|ltx|txt|md|csv|ris|svg)$/i;
const supported = /\.(tex|bib|bbl|bst|sty|cls|def|ltx|txt|md|csv|ris|svg|png|jpg|jpeg|pdf|ttf|otf|ttc)$/i;
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const starter = String.raw`\documentclass[11pt,a4paper]{article}
\usepackage{iftex}
\ifPDFTeX
  \usepackage[utf8]{inputenc}
  \usepackage[T5]{fontenc}
\else
  \usepackage{fontspec}
  \setmainfont{Latin Modern Roman}
\fi
\usepackage[margin=2.5cm]{geometry}
\usepackage{amsmath,amssymb}
\usepackage{hyperref}

\title{Những ý tưởng đáng được viết ra}
\author{Không gian viết của bạn}
\date{\today}

\begin{document}
\maketitle

\begin{abstract}
Một trang giấy mới, một ý tưởng mới.
Tài liệu này được biên dịch ngay trên
trình duyệt của bạn bằng WebAssembly.
\end{abstract}

\input{chapters/gioi-thieu}

\section{Một chút toán học}
Với mọi $a,b \in \mathbb{R}$:
\begin{equation}
  (a+b)^2 = a^2 + 2ab + b^2.
\end{equation}

Và một kết quả quen thuộc:
\[
  \int_0^1 x^2\,dx = \frac{1}{3}.
\]

\section{Tiếp tục câu chuyện}
Sửa nội dung bên trái, nhấn Biên dịch
và xem những dòng mã thành trang giấy.

\end{document}
`;
const newProject = () => new Map([
  ['main.tex', encoder.encode(starter)],
  ['chapters/gioi-thieu.tex', encoder.encode(String.raw`\section{Bắt đầu từ một ý tưởng}
LaTeX giúp bạn tập trung vào nội dung,
để việc trình bày được thực hiện nhất quán.

Tiếng Việt đầy đủ dấu: ă, â, đ, ê, ô, ơ, ư.
Bạn có thể nhập thêm tệp, ảnh và font riêng.
`)],
  ['references.bib', encoder.encode('@book{knuth1984,\n  author = {Donald E. Knuth},\n  title = {The TeXbook},\n  year = {1984},\n  publisher = {Addison-Wesley}\n}\n')],
]);
let files = newProject();
let active = 'main.tex';
let main = 'main.tex';
let engine = 'xelatex';
let editor;
let editorPath;
const editorStates = new Map();
let sourceRevision = 0;
let compiledRevision = -1;
let worker = null;
let workerReady = false;
let busy = false;
let sequence = 0;
let initDeferred;
let compileDeferred;
let timeoutId;
let ticker;
let log = '';
let pdfBytes = null;
let pdfFilename = 'document.pdf';
let pdfDocument = null;
let pdfSourceMap = null;
let sourceNavigation = 0;
let pageNumber = 1;
let blobPreviewUrl;
let fontPreview;
let saveTimer;
let toastTimer;
let database;
let swReady;
let swRegistration;
let lastMetrics = null;
const editability = new Compartment();
let gitClient = null;
let syncCheckpoint = null;
let reportSync = null;
let pendingRemote = null;
let pendingKeepRemoteOnly = true;
let applyingSync = false;
let historyHead = null;
let gitBusy = false;
const emptyGitConfig = () => ({ owner: '', repo: '', branch: 'main', folder: '', includeFonts: true });
let gitConfig = emptyGitConfig();

function showToast(message) { clearTimeout(toastTimer); $('toast').textContent = message; $('toast').hidden = false; toastTimer = setTimeout(() => $('toast').hidden = true, 6000); }
function status(message, type = 'idle') { $('engine-status').textContent = message; $('status-dot').className = `status-dot ${type}`; }
function nameFor(path) { return path.split('/').pop(); }
function humanSize(bytes) { return bytes > 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MiB` : `${Math.max(1, Math.round(bytes / 1024))} KiB`; }
function safePath(value) {
  const path = value.replaceAll('\\', '/').replace(/^\.\//, '');
  if (!path || path.startsWith('/') || /^[a-z]:/i.test(path) || path.includes('\0') || path.split('/').some(s => s === '..' || s === '' || s === '.')) throw Error(`Đường dẫn không hợp lệ: ${value}`);
  if (path.length > 240) throw Error('Tên tệp quá dài.');
  return path;
}
function totalSize(map = files) { let size = 0; map.forEach(b => size += b.byteLength); return size; }
function stale() {
  sourceRevision++;
  $('dirty-dot').hidden = true;
  if (pdfBytes) { $('pdf-status').textContent = 'Có thay đổi mới'; $('pdf-status').style.color = '#a1854d'; }
  if (pdfSourceMap) $('source-link-status').textContent = 'Biên dịch lại để cập nhật vị trí mã TeX';
  scheduleSave();
  if (gitClient && !applyingSync) reportSync?.markEdited();
}
function flushEditor() { if (editor && editorPath) { files.set(editorPath, encoder.encode(editor.state.doc.toString())); editorStates.set(editorPath, editor.state); } }
function renderTree() {
  $('file-tree').replaceChildren();
  $('main-file').replaceChildren(...[...files.keys()].filter(p => /\.tex$/i.test(p)).map(path => { const option = document.createElement('option'); option.value = path; option.textContent = path; return option; }));
  $('main-file').value = main;
  let lastFolder;
  for (const path of [...files.keys()].sort((a, b) => a === main ? -1 : b === main ? 1 : a.localeCompare(b))) {
    const folder = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
    if (folder && folder !== lastFolder) { const label = document.createElement('div'); label.className = 'folder-label'; label.textContent = folder; $('file-tree').append(label); }
    lastFolder = folder;
    const row = document.createElement('button'); row.className = `file-row${path === active ? ' active' : ''}`; row.title = path;
    row.setAttribute('aria-label', `Mở ${path}`); row.setAttribute('aria-current', path === active ? 'true' : 'false');
    const type = document.createElement('span'); type.className = 'file-type';
    type.textContent = /\.tex$/i.test(path) ? 'TEX' : /\.(otf|ttf|ttc)$/i.test(path) ? 'Aa' : /\.(png|jpe?g)$/i.test(path) ? '▧' : path.split('.').pop().toUpperCase();
    const name = document.createElement('span'); name.className = 'file-name'; name.textContent = nameFor(path);
    row.append(type, name); row.disabled = gitBusy; row.onclick = () => openFile(path); $('file-tree').append(row);
  }
  $('document-size').textContent = `${files.size} tệp · ${humanSize(totalSize())}`;
}
function cursorPosition(update) {
  const position = update.state.selection.main.head;
  const line = update.state.doc.lineAt(position);
  $('cursor-position').textContent = `Dòng ${line.number}, cột ${position - line.from + 1}`;
}
function stateFor(path) {
  return EditorState.create({ doc: decoder.decode(files.get(path)), extensions: [
    editability.of(EditorView.editable.of(!gitBusy)),
    lineNumbers(), highlightActiveLine(), highlightActiveLineGutter(), drawSelection(), history(), bracketMatching(), closeBrackets(), highlightSelectionMatches(),
    StreamLanguage.define(stex), syntaxHighlighting(defaultHighlightStyle), EditorView.lineWrapping,
    keymap.of([{ key: 'Mod-Enter', run: () => { compile(); return true; } }, indentWithTab, ...defaultKeymap, ...historyKeymap, ...searchKeymap, ...closeBracketsKeymap]),
    EditorView.contentAttributes.of({ 'aria-label': 'Mã nguồn LaTeX', spellcheck: 'false' }),
    EditorView.updateListener.of(update => { cursorPosition(update); if (update.docChanged) { files.set(path, encoder.encode(update.state.doc.toString())); stale(); $('document-size').textContent = `${files.size} tệp · ${humanSize(totalSize())}`; } }),
  ] });
}
async function openFile(path) {
  flushEditor(); active = path; editorPath = null;
  if (blobPreviewUrl) { URL.revokeObjectURL(blobPreviewUrl); blobPreviewUrl = null; }
  if (fontPreview) { document.fonts.delete(fontPreview); fontPreview = null; }
  $('active-name').textContent = path;
  $('delete-file').disabled = path === main || busy;
  $('editor').hidden = !textExtensions.test(path);
  $('binary-preview').hidden = textExtensions.test(path);
  $('binary-preview').replaceChildren();
  if (textExtensions.test(path)) {
    editorPath = path;
    const state = editorStateForFile(path, files, editorStates, stateFor);
    if (!editor) editor = new EditorView({ state, parent: $('editor') }); else editor.setState(state);
    cursorPosition({ state });
  } else {
    const panel = $('binary-preview');
    const heading = document.createElement('h3'); heading.textContent = nameFor(path);
    const details = document.createElement('p'); details.textContent = `${humanSize(files.get(path).byteLength)} · Tệp được giữ cục bộ và đưa vào bộ nhớ compiler khi biên dịch.`;
    if (/\.(png|jpe?g)$/i.test(path)) {
      blobPreviewUrl = URL.createObjectURL(new Blob([files.get(path)])); const image = document.createElement('img'); image.src = blobPreviewUrl; image.alt = nameFor(path); panel.append(image);
    } else {
      const icon = document.createElement('span'); icon.className = 'binary-icon'; icon.textContent = /\.(otf|ttf|ttc)$/i.test(path) ? 'Aa' : '▤'; panel.append(icon);
    }
    panel.append(heading, details);
    if (/\.(ttf|otf)$/i.test(path)) {
      try { const font = new FontFace('DueTeXPreview', files.get(path).slice().buffer); await font.load(); if (active !== path) return; fontPreview = font; document.fonts.add(font); const sample = document.createElement('p'); sample.className = 'preview-font'; sample.style.fontFamily = 'DueTeXPreview'; sample.textContent = 'Tiếng Việt đầy đủ dấu.\nă â đ ê ô ơ ư · 0123456789'; panel.append(sample); } catch { /* Compilation may still support the font. */ }
    }
  }
  renderTree(); scheduleSave();
}

async function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(`duetex-browser-lab:${BASE.pathname}`, 1);
    request.onupgradeneeded = () => request.result.createObjectStore('projects');
    request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
  });
}
async function dbRead() {
  return new Promise((resolve, reject) => { const tx = database.transaction('projects'); const req = tx.objectStore('projects').get('draft'); req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
}
async function save() {
  if (!database) return false;
  try {
    const data = draftRecord({ files, active, main, engine, syncCheckpoint });
    await new Promise((resolve, reject) => { const tx = database.transaction('projects', 'readwrite'); tx.objectStore('projects').put(data, 'draft'); tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); });
    $('save-status').textContent = 'Đã lưu trên máy';
    return true;
  } catch { $('save-status').textContent = 'Chưa lưu được · hãy xuất ZIP'; showToast('Không lưu được bản thảo trên trình duyệt. Hãy xuất ZIP để giữ dữ liệu.'); return false; }
}
function scheduleSave() { $('save-status').textContent = 'Đang lưu…'; clearTimeout(saveTimer); saveTimer = setTimeout(save, 450); }

async function importFiles(selected, fontsOnly = false) {
  if (!selected.length) return;
  flushEditor();
  try {
    let incoming = [];
    for (const file of selected) {
      if (file.size > 100 * 1024 * 1024) throw Error('Mỗi tệp nhập tối đa 100 MiB.');
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (/\.zip$/i.test(file.name) && !fontsOnly) {
        let expanded = 0; let count = 0;
        const unpacked = unzipSync(bytes, { filter(entry) {
          if (entry.name.endsWith('/') || entry.name.startsWith('__MACOSX/')) return false;
          safePath(entry.name);
          if (!supported.test(entry.name)) return false;
          expanded += entry.originalSize;
          if (++count > 300 || expanded > MAX_TOTAL) throw Error('ZIP vượt giới hạn 300 tệp hoặc 150 MiB sau giải nén.');
          return true;
        } });
        let entries = Object.entries(unpacked);
        const firstFolder = entries[0]?.[0].split('/')[0];
        if (firstFolder && entries.every(([p]) => p.startsWith(firstFolder + '/'))) entries = entries.map(([p, b]) => [p.slice(firstFolder.length + 1), b]);
        incoming.push(...entries);
      } else {
        if (!supported.test(file.name)) throw Error(`Không hỗ trợ tệp ${file.name}.`);
        incoming.push([fontsOnly ? `fonts/${file.name}` : (file.webkitRelativePath || file.name), bytes]);
      }
    }
    if (!incoming.length) throw Error('Không tìm thấy tệp được hỗ trợ.');
    const replacesProject = selected.some(f => /\.zip$/i.test(f.name));
    if (replacesProject && !confirm('Mở ZIP sẽ thay bản thảo hiện tại. Bạn đã xuất ZIP nếu cần giữ bản cũ chưa?')) return;
    if (!replacesProject && incoming.some(([path]) => files.has(path)) && !confirm('Có tệp trùng tên. Thay bằng các tệp vừa nhập?')) return;
    const next = replacesProject ? new Map() : new Map(files);
    for (const [path, bytes] of incoming) next.set(safePath(path), bytes);
    if (next.size > 300 || totalSize(next) > MAX_TOTAL) throw Error('Dự án vượt giới hạn 300 tệp hoặc 150 MiB.');
    const nextMain = replacesProject || !next.has(main) ? (next.has('main.tex') ? 'main.tex' : [...next.keys()].find(p => /\.tex$/i.test(p))) : main;
    if (!nextMain) throw Error('Dự án cần ít nhất một tệp .tex.');
    files = next; main = nextMain; editorStates.clear(); editorPath = null;
    active = replacesProject ? main : safePath(incoming[0][0]);
    if (!files.has(active)) active = main;
    stale(); openFile(active); showToast(`Đã nhập ${incoming.length} tệp${fontsOnly ? '. Dùng Path=fonts/ trong fontspec.' : '.'}`);
    if (replacesProject) { resetSyncLink(); $('project-title').textContent = selected[0].name.replace(/\.zip$/i, ''); scheduleSave(); }
  } catch (error) { showToast(error.message); }
}
function download(name, bytes, type = 'application/octet-stream') {
  const url = URL.createObjectURL(new Blob([bytes], { type })); const link = document.createElement('a'); link.href = url; link.download = name; link.click(); setTimeout(() => URL.revokeObjectURL(url), 30000);
}
function setBusy(value) {
  busy = value; $('compile').hidden = value; $('cancel').hidden = !value; $('delete-file').disabled = value || active === main;
  for (const id of ['import-files', 'import-fonts', 'new-file', 'load-sample', 'engine', 'main-file']) $(id).disabled = value || gitBusy;
  $('git-pull').disabled = value || gitBusy || !gitClient;
  $('git-save').disabled = value || gitBusy || !gitClient;
  $('git-sync-now').disabled = value || gitBusy || !gitClient;
  $('git-connect').disabled = value || gitBusy;
  $('git-disconnect').disabled = value || gitBusy || !gitClient;
  for (const id of ['git-initialize', 'git-review', 'git-refresh-history', 'git-open-latest', 'git-keep-local']) $(id).disabled = value || gitBusy || !gitClient;
  $('git-restore-backup').disabled = value || gitBusy;
  $('git-project-use').disabled = value || gitBusy || !connectionFlow.pending;
  $('git-project-select').disabled = value || gitBusy;
  $('git-project-cancel').disabled = gitBusy;
}
function logsVisible(value) { $('logs-panel').hidden = !value; $('toggle-logs').setAttribute('aria-expanded', String(value)); }
function showLog(text) { log = text || ''; $('compile-log').textContent = log || 'Chưa có nhật ký.'; }
function resetWorker(reason) {
  worker?.terminate(); worker = null; workerReady = false; clearTimeout(timeoutId); clearInterval(ticker);
  const error = new Error(reason); initDeferred?.reject(error); compileDeferred?.reject(error); initDeferred = null; compileDeferred = null;
}
async function ensureServiceWorker() {
  if (!('serviceWorker' in navigator)) throw Error('Trình duyệt chưa hỗ trợ Service Worker. Hãy dùng Chrome hoặc Edge mới qua HTTPS.');
  if (!swReady) swReady = (async () => {
    swRegistration = await navigator.serviceWorker.register(asset('sw.js'), { scope: BASE.pathname, updateViaCache: 'none' });
    swRegistration.update().catch(() => {});
    let readyTimer;
    try { await Promise.race([navigator.serviceWorker.ready, new Promise((_, reject) => { readyTimer = setTimeout(() => reject(Error('Không cài được Service Worker. Kiểm tra kết nối rồi tải lại trang.')), 45000); })]); }
    finally { clearTimeout(readyTimer); }
    if (!navigator.serviceWorker.controller) await new Promise((resolve, reject) => { const timer = setTimeout(() => reject(Error('Service Worker chưa điều khiển trang. Hãy tải lại trang.')), 15000); navigator.serviceWorker.addEventListener('controllerchange', () => { clearTimeout(timer); resolve(); }, { once: true }); });
    navigator.serviceWorker.controller?.postMessage({ type: 'get-app-version' });
  })().catch(error => { swReady = null; throw error; });
  return swReady;
}
async function ensureEngine() {
  if (workerReady) return;
  const requestedSequence = sequence;
  await ensureServiceWorker();
  if (requestedSequence !== sequence) throw Error('Đã hủy khởi tạo.');
  const start = performance.now();
  status('Đang nạp bộ TeX lần đầu · có thể mất vài phút', 'busy');
  $('compile-notice').hidden = false;
  worker = new Worker(versionedAsset('compile-worker.js'));
  worker.onmessage = ({ data }) => {
    if (data.type === 'ready') { workerReady = true; clearTimeout(timeoutId); initDeferred?.resolve(); initDeferred = null; }
    else if (data.type === 'log') { if (log.length < 250000) { log += data.text + '\n'; if (!$('logs-panel').hidden) $('compile-log').textContent = log; } }
    else if (data.type === 'result') { clearTimeout(timeoutId); if (data.id === sequence) compileDeferred?.resolve(data); compileDeferred = null; }
    else if (data.type === 'exception') { clearTimeout(timeoutId); const error = new Error(data.message); initDeferred?.reject(error); compileDeferred?.reject(error); initDeferred = null; compileDeferred = null; }
  };
  worker.onerror = error => { error.preventDefault(); resetWorker('Không khởi tạo được bộ TeX. Hãy thử lại hoặc xem nhật ký.'); };
  await new Promise((resolve, reject) => {
    initDeferred = { resolve, reject };
    timeoutId = setTimeout(() => resetWorker('Tải bộ TeX quá lâu. Dữ liệu bản thảo vẫn được giữ; hãy thử lại.'), 300000);
    worker.postMessage({ type: 'init' });
  });
  lastMetrics = { initMs: Math.round(performance.now() - start), compileMs: null };
  $('compile-notice').hidden = true;
}
async function compile() {
  if (busy || gitBusy) return;
  flushEditor();
  if (!main || !files.has(main)) { showToast('Dự án cần một tệp .tex chính.'); return; }
  if (totalSize() > MAX_TOTAL) { showToast('Dự án vượt 150 MiB. Hãy giảm dung lượng ảnh.'); return; }
  const id = ++sequence;
  let revision = sourceRevision;
  const wasReady = workerReady;
  $('error-summary').hidden = true; showLog(''); setBusy(true);
  try {
    await ensureEngine();
    if (id !== sequence) return;
    const start = performance.now();
    ticker = setInterval(() => status(`Đang biên dịch ${main} · ${((performance.now() - start) / 1000).toFixed(0)} giây`, 'busy'), 1000);
    status(`Đang biên dịch ${main}…`, 'busy');
    revision = sourceRevision;
    const compileMain = main;
    const snapshot = [...files].map(([path, bytes]) => ({ path, bytes: bytes.slice().buffer }));
    const result = await new Promise((resolve, reject) => {
      compileDeferred = { resolve, reject };
      timeoutId = setTimeout(() => resetWorker('Biên dịch vượt 10 phút và đã dừng. Bạn có thể sửa rồi biên dịch lại.'), 600000);
      worker.postMessage({ type: 'compile', id, files: snapshot, main, engine }, snapshot.map(f => f.bytes));
    });
    if (id !== sequence) return;
    showLog(result.log);
    if (!result.success) {
      const message = result.log?.split('\n').find(line => /^!|^.*(?:Error:|Fatal error)/.test(line)) || `Bộ TeX trả mã lỗi ${result.exitCode}. Mở nhật ký để xem chi tiết.`;
      throw Error(message);
    }
    let nextSourceMap = null;
    try { nextSourceMap = parseSyncTex(result.synctex, { paths: snapshot.map(f => f.path), main: compileMain, sourceRoot: result.sourceRoot }); }
    catch { showToast('PDF vẫn xem được; chưa đọc được vị trí nguồn. Hãy biên dịch lại để dùng liên kết TeX.'); }
    const position = pdfPreview.position;
    const nextDocument = await replacePdfDocument(pdfjs.getDocument, { data: result.pdf.slice(), standardFontDataUrl: asset('pdf-fonts/'), wasmUrl: asset('pdf-wasm/'), isEvalSupported: false, useSystemFonts: false }, pdfDocument, async () => {
      if (id !== sequence) throw Error('Đã hủy cập nhật PDF.');
      $('previous-page').disabled = true; $('next-page').disabled = true; $('page-number').disabled = true;
      await pdfPreview.clear(); pdfDocument = null;
    });
    if (id !== sequence) { await nextDocument.loadingTask.destroy(); return; }
    pdfDocument = nextDocument;
    pdfSourceMap = nextSourceMap;
    pdfBytes = result.pdf.slice();
    pdfFilename = nameFor(compileMain).replace(/\.tex$/i, '.pdf');
    compiledRevision = revision;
    $('source-link-status').textContent = pdfSourceMap ? 'Chọn chữ trong PDF để xem mã TeX' : 'Chưa có dữ liệu liên kết TeX';
    $('empty-preview').hidden = true; $('pdf-pages').hidden = false; $('download-pdf').disabled = false;
    $('download-pdf').title = `Lưu bản PDF đang hiển thị về máy · ${pdfFilename}`;
    await pdfPreview.setDocument(pdfDocument, position);
    const seconds = (result.duration / 1000).toFixed(2);
    lastMetrics = { ...lastMetrics, compileMs: Math.round(result.duration), pages: pdfDocument.numPages, bytes: pdfBytes.length, warm: wasReady };
    $('timing').textContent = `${pdfDocument.numPages} trang · ${seconds} s · ${humanSize(pdfBytes.length)}`;
    $('pdf-status').textContent = revision === sourceRevision ? 'Đã cập nhật' : 'Có thay đổi mới'; $('pdf-status').style.color = '';
    status(`Biên dịch thành công · ${pdfDocument.numPages} trang · ${seconds} giây`, 'ready');
  } catch (error) {
    if (id !== sequence) return;
    $('error-summary').textContent = error.message; $('error-summary').hidden = false;
    if (!log) showLog(error.message);
    logsVisible(true); status('Biên dịch chưa thành công · xem nhật ký', 'error');
    if (pdfBytes) { $('pdf-status').textContent = 'PDF của lần biên dịch trước'; $('pdf-status').style.color = '#ad6e49'; }
    if (!workerReady) resetWorker(error.message);
  } finally { if (id === sequence) { clearTimeout(timeoutId); clearInterval(ticker); setBusy(false); } }
}
const pdfPreview = new ContinuousPdfPreview({
  scroll: $('pdf-scroll'), pages: $('pdf-pages'), getZoom: () => $('zoom').value,
  createTextLayer: options => new pdfjs.TextLayer(options),
  onSourceRequest: jumpToTex,
  onPageChange(number, total) {
    pageNumber = number;
    if (document.activeElement !== $('page-number')) $('page-number').value = number;
    $('page-number').max = total; $('page-number').disabled = false;
    $('page-label').textContent = `/ ${total}`;
    $('previous-page').disabled = number <= 1; $('next-page').disabled = number >= total;
  },
  onError: error => showToast(`PDF: ${error.message}`),
});
async function jumpToTex(hit) {
  if (gitBusy) { showToast('Đợi đồng bộ hoàn tất rồi chọn vị trí trong PDF.'); return; }
  const target = resolveSourceLink(pdfSourceMap, hit, { files, compiledRevision, sourceRevision });
  if (target.reason) { $('source-link-status').textContent = target.reason === 'stale' ? 'Hãy biên dịch lại để cập nhật vị trí mã TeX' : 'Không tìm thấy dòng TeX cho vị trí này'; return; }
  const request = ++sourceNavigation;
  const selection = target.selection;
  await openFile(target.path);
  if (request !== sourceNavigation || compiledRevision !== sourceRevision || !editor) return;
  // Do not focus the editor: that would clear the native PDF text selection.
  editor.dispatch({ selection, effects: EditorView.scrollIntoView(selection.anchor, { y: 'center' }), userEvent: 'select.sync' });
  $('source-link-status').textContent = `${target.path} · Dòng ${editor.state.doc.lineAt(selection.anchor).number}`;
}

$('compile').onclick = compile;
$('cancel').onclick = () => { sequence++; resetWorker('Người dùng đã hủy.'); setBusy(false); status('Đã hủy · bản thảo vẫn được giữ trên máy'); showToast('Đã dừng worker. Lần sau sẽ dùng lại bộ TeX đã cache.'); };
$('import-files').onclick = () => $('file-input').click(); $('import-fonts').onclick = () => $('font-input').click();
$('file-input').onchange = event => { importFiles([...event.target.files]); event.target.value = ''; };
$('font-input').onchange = event => { importFiles([...event.target.files], true); event.target.value = ''; };
$('download-file').onclick = () => { flushEditor(); download(nameFor(active), files.get(active)); };
$('export-project').onclick = () => { flushEditor(); download('duetex-project.zip', zipSync(Object.fromEntries(files), { level: 4 }), 'application/zip'); };
$('download-pdf').onclick = () => pdfBytes && download(pdfFilename, pdfBytes, 'application/pdf');
$('download-log').onclick = () => download('compile.log', log, 'text/plain;charset=utf-8');
$('toggle-logs').onclick = () => logsVisible($('logs-panel').hidden); $('close-logs').onclick = () => logsVisible(false);
$('previous-page').onclick = () => pdfPreview.goTo(pageNumber - 1);
$('next-page').onclick = () => pdfPreview.goTo(pageNumber + 1);
$('page-number').onchange = () => pdfPreview.goTo($('page-number').value);
$('page-number').onkeydown = event => { if (event.key === 'Enter') { pdfPreview.goTo(event.target.value); event.target.blur(); } };
$('zoom').onchange = () => pdfPreview.relayout(true);
$('engine').onchange = event => { engine = event.target.value; stale(); };
$('main-file').onchange = event => { main = event.target.value; stale(); openFile(main); };
$('new-file').onclick = () => { $('file-dialog').showModal(); $('new-file-name').focus(); };
$('cancel-file').onclick = () => $('file-dialog').close();
$('file-form').onsubmit = event => {
  event.preventDefault();
  try { const path = safePath($('new-file-name').value.trim()); if (!textExtensions.test(path)) throw Error('Tạo tệp .tex, .bib, .bst, .sty hoặc .cls.'); if (files.has(path)) throw Error('Tên tệp đã tồn tại.'); flushEditor(); files.set(path, new Uint8Array()); $('file-dialog').close(); $('new-file-name').value = ''; stale(); openFile(path); } catch (error) { showToast(error.message); }
};
$('delete-file').onclick = () => { if (active === main || !confirm(`Xóa ${active}? Bạn có thể giữ lại bằng cách xuất ZIP trước.`)) return; editorPath = null; files.delete(active); editorStates.delete(active); active = main; stale(); openFile(active); };
$('load-sample').onclick = () => { if (!confirm('Thay bản thảo hiện tại bằng mẫu? Hãy xuất ZIP trước nếu cần giữ nội dung cũ.')) return; resetSyncLink(); editorPath = null; editorStates.clear(); files = newProject(); main = active = 'main.tex'; engine = 'xelatex'; $('engine').value = engine; $('project-title').textContent = 'Một ý tưởng bắt đầu ở đây'; stale(); openFile(main); };
$('show-about').onclick = () => $('about-dialog').showModal(); $('close-about').onclick = () => $('about-dialog').close();
$('persist-storage').onclick = async () => { try { const granted = await navigator.storage?.persist?.(); showToast(granted ? 'Trình duyệt đã cấp lưu trữ bền vững. Bạn vẫn nên sao lưu ZIP.' : 'Trình duyệt chưa cấp lưu trữ bền vững. Hãy xuất ZIP để sao lưu.'); } catch { showToast('Không yêu cầu được lưu trữ bền vững.'); } };
navigator.serviceWorker?.addEventListener('message', ({ data }) => {
  if (data.type === 'engine-progress' && busy && !workerReady) status(`${data.cached ? 'Đọc cache' : 'Tải bộ TeX'} · ${data.name.endsWith('.wasm') ? 'compiler' : 'thư viện'} ${Math.round(data.loaded / data.total * 100)}%`, 'busy');
  if (data.type === 'app-version' && /^[a-f0-9]{12}$/.test(data.version) && data.version !== APP_VERSION && $('update-banner')) $('update-banner').hidden = false;
});
if ($('app-version')) $('app-version').textContent = `v ${APP_VERSION}`;
if ($('reload-update')) $('reload-update').onclick = async () => {
  if (busy || gitBusy) { showToast('Đợi tác vụ hiện tại hoàn tất hoặc hủy trước khi cập nhật.'); return; }
  flushEditor();
  if (!await save()) { showToast('Hãy xuất ZIP trước khi chuyển sang bản mới.'); return; }
  window.location.replace(asset('latest.html'));
};
if ($('dismiss-update')) $('dismiss-update').onclick = () => { $('update-banner').hidden = true; };
let lastUpdateCheck = 0;
window.addEventListener('focus', () => { if (swRegistration && Date.now() - lastUpdateCheck > 60000) { lastUpdateCheck = Date.now(); swRegistration.update().catch(() => {}); } });
window.addEventListener('keydown', event => { if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') { event.preventDefault(); compile(); } });
window.addEventListener('resize', () => pdfPreview.relayout());
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') { flushEditor(); save(); } });
window.addEventListener('beforeunload', () => { worker?.terminate(); reportSync?.stop(); gitClient?.close(); connectionFlow.cancelChoice(); });

function setGitBusy(value) {
  gitBusy = value; setBusy(busy);
  $('compile').disabled = value; $('delete-file').disabled = value || busy || active === main;
  if (editor) editor.dispatch({ effects: editability.reconfigure(EditorView.editable.of(!value)) });
  for (const row of $('file-tree').querySelectorAll('button')) row.disabled = value;
}
function showGitError(message) { $('git-message').textContent = message; $('git-message').className = 'git-message error'; showToast(message); }
function gitNotice(message) { $('git-message').textContent = message; $('git-message').className = 'git-message'; }
function fillGitForm() {
  $('git-url').value = gitConfig.owner ? `https://github.com/${gitConfig.owner}/${gitConfig.repo}` : '';
  $('git-branch').value = gitConfig.branch;
  // Keep an automatic discovery out of the optional user override. Otherwise
  // reconnecting to a different URL could silently reuse the old folder.
  if (!gitConfig.owner) $('git-folder').value = '';
}
function readLocalProject() { flushEditor(); return { files: new Map([...files].map(([p,b]) => [p,b.slice()])), metadata: { main, engine } }; }
const connectionFlow = new GitHubConnection({
  createClient: (config, token) => new GitHubProject(config, token, fetch, { onProgress({ loaded, total, path }) {
    if (gitBusy) gitNotice(`Đang tải báo cáo · ${loaded}/${total} tệp · ${path}`);
  } }),
  onBusy: setGitBusy,
  onChoice(folders) {
    const panel = $('git-project-choice'), select = $('git-project-select');
    select.replaceChildren(); panel.hidden = !folders;
    if (folders) {
      for (const folder of folders) { const option = document.createElement('option'); option.value = folder; option.textContent = folder; select.append(option); }
      gitNotice('Chọn báo cáo rồi bấm Dùng báo cáo này để tải bản mới nhất.'); select.focus();
    }
    setBusy(busy);
  },
  async onOpen(client) {
    if (!$('git-dialog').open) throw Error('Đã đóng hộp kết nối. Bấm GitHub để kết nối lại.');
    reportSync?.stop(); gitClient?.close(); gitClient = client; gitConfig = { ...client.config }; historyHead = null;
    fillGitForm(); reportSync = createReportSync(client);
    gitNotice('Đang mở bản báo cáo mới nhất…');
    await prepareLinkedDraft({ openLatest: true });
  },
  onError(error, client) { if (client && client === gitClient) clearGitLink(); showGitError(error.message); },
});
function clearGitLink() {
  reportSync?.stop(); reportSync = null; gitClient?.close(); gitClient = null; pendingRemote = null;
  gitConfig = emptyGitConfig(); historyHead = null; fillGitForm(); $('git-token').value = '';
  $('project-title').textContent = 'Bản thảo trên máy'; $('github-state').textContent = 'Kết nối GitHub';
  delete $('show-github').dataset.state; $('show-github').title = 'Kết nối GitHub để mở báo cáo và lưu thay đổi';
  $('sync-destination').textContent = 'Chưa kết nối'; $('sync-initial-choice').hidden = true; $('git-history').replaceChildren();
}
function sameBytes(a, b) { return !!a && !!b && a.length === b.length && a.every((byte, i) => byte === b[i]); }
function resetSyncLink() { syncCheckpoint = null; pendingRemote = null; reportSync?.resetBase(); $('sync-initial-choice').hidden = true; }
function timeLabel(value) {
  const date = new Date(value);
  return value && Number.isFinite(date.getTime()) ? new Intl.DateTimeFormat('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(date) : '—';
}
async function acceptGitSnapshot(snapshot, { openMain = false, fontBase = reportSync?.base?.index } = {}) {
  flushEditor();
  const project = projectFromSnapshot(snapshot, { main });
  const retainedFonts = retainUnsyncedFonts(project.files, files, fontBase);
  const changedPaths = [...new Set([...files.keys(), ...project.files.keys()])].filter(path => !sameBytes(files.get(path), project.files.get(path)));
  const changed = changedPaths.length || main !== project.main || engine !== project.engine;
  if (changed || openMain) {
    const keepActive = !openMain && project.files.has(active) && sameBytes(files.get(active), project.files.get(active));
    if (openMain) editorStates.clear(); else for (const path of changedPaths) editorStates.delete(path);
    if (!keepActive) editorPath = null;
    files = project.files; main = project.main; engine = project.engine; $('engine').value = engine;
    applyingSync = true;
    try { if (changed) stale(); if (keepActive) renderTree(); else { active = openMain ? main : files.has(active) ? active : main; await openFile(active); } }
    finally { applyingSync = false; }
  }
  if (openMain && (!editor || editorPath !== main || !editorContentMatches(editor.state.doc, project.files.get(main)))) throw Error('Nội dung editor chưa khớp bản GitHub. Chưa xác nhận mở commit; hãy thử mở lại.');
  $('project-title').textContent = gitConfig.folder ? `${gitConfig.repo} / ${gitConfig.folder}` : gitConfig.repo;
  if (changed && !files.has('fonts/times.ttf') && new TextDecoder().decode(files.get(main)).includes('Path=fonts/')) showToast('Báo cáo thiếu font. Nhập font một lần rồi bấm Đồng bộ ngay để các máy khác cũng có font.');
  return { retainedFonts };
}
async function storeCheckpoint(value) {
  syncCheckpoint = checkpointRecord(value);
  if (!await save()) throw Error('Chưa lưu được mốc đồng bộ trên máy. Hãy xuất ZIP để giữ bản đang soạn.');
}
function renderSyncState(state) {
  const labels = { ready: 'Bấm Đồng bộ ngay khi muốn kiểm tra hoặc lưu', dirty: 'Có thay đổi trên máy', syncing: 'Đang đồng bộ…', current: 'Đã ở bản mới nhất', saved: 'Đã lưu phiên bản mới', updated: 'Đã nhận bản mới nhất', choose: 'Cần chọn bản để bắt đầu', conflict: 'Cần đối chiếu xung đột', error: 'Chưa đồng bộ được' };
  const label = labels[state.phase] || state.phase;
  $('sync-status').textContent = label;
  const compact = { ready: 'Đã kết nối', dirty: 'Chưa đồng bộ', syncing: 'Đang đồng bộ…', current: 'Đã kết nối', saved: 'Đã lưu', updated: 'Đã kết nối', choose: 'Chọn bản', conflict: 'Xung đột', error: 'Có lỗi' };
  $('github-state').textContent = `GitHub · ${compact[state.phase] || label}`;
  $('show-github').dataset.state = state.phase;
  $('show-github').title = `${gitConfig.owner}/${gitConfig.repo} · ${label}. Bấm để mở kết nối GitHub.`;
  $('sync-last-check').textContent = timeLabel(state.lastChecked);
  if (state.lastSaved) $('sync-last-save').textContent = timeLabel(state.lastSaved);
  $('sync-last-version').textContent = state.head?.slice(0, 7) || '—';
  if (state.error) { showGitError(state.error.message); if (state.phase === 'conflict') showToast('Các bản sửa được giữ. Chọn Đối chiếu để chọn bản lưu.'); }
  else if (state.phase !== 'dirty') gitNotice(label);
  if (state.head && ['saved', 'updated', 'current'].includes(state.phase) && state.head !== historyHead) refreshHistory().catch(() => {});
}
function createReportSync(client) {
  const manager = new ReportSync({ client, getLocal: readLocalProject, applySnapshot: acceptGitSnapshot, persistCheckpoint: storeCheckpoint, starter: sessionOptions().starter, onState: renderSyncState, onBusy: setGitBusy, isBusy: () => busy || gitBusy });
  return manager;
}
function showInitialChoice(prepared) {
  pendingRemote = prepared.remote;
  pendingKeepRemoteOnly = prepared.preserveRemoteOnly !== false;
  $('sync-initial-choice').hidden = false;
  $('sync-choice-title').textContent = prepared.mode === 'empty' ? 'Tạo báo cáo đầu tiên' : 'Mở bản mới nhất từ GitHub';
  $('git-open-latest').hidden = prepared.hasRemoteReport === false || prepared.mode === 'empty';
  $('sync-local-options').open = prepared.mode === 'empty';
  $('sync-initial-description').textContent = prepared.mode === 'empty' ? 'Thư mục đích chưa có báo cáo. Bạn có thể tạo phiên bản đầu từ bản đang soạn.' : prepared.mode === 'local-changes' ? 'Trình duyệt này có sửa đổi chưa lưu lên GitHub. Bạn có thể giữ bản đang soạn, hoặc mở bản GitHub mới nhất sau khi giữ bản dự phòng trên máy.' : !pendingKeepRemoteOnly ? 'Đối chiếu các khác biệt dưới đây rồi chọn bản sẽ dùng. Lưu bản trên máy sẽ áp dụng cả các thay đổi và xóa tệp đã liệt kê, tạo một commit mới.' : 'Bản trên trình duyệt này khác bản GitHub. Chọn Mở bản mới nhất trên GitHub để tiếp tục làm việc với bản đã lưu từ trình duyệt khác. Bản trên máy được dự phòng trước khi thay.';
  $('sync-remote-head').textContent = `Bản GitHub đang đối chiếu: ${prepared.remote.head.slice(0, 7)}`;
  $('sync-changes').replaceChildren();
  const kind = { add: 'Thêm', edit: 'Đổi', delete: 'Bỏ' };
  for (const change of prepared.changes.slice(0, 12)) { const li = document.createElement('li'); li.textContent = `${change.kind === 'delete' && pendingKeepRemoteOnly ? 'Giữ trên GitHub' : kind[change.kind]}: ${change.path}`; $('sync-changes').append(li); }
  if (prepared.changes.length > 12) { const li = document.createElement('li'); li.textContent = `… và ${prepared.changes.length - 12} tệp khác.`; $('sync-changes').append(li); }
  gitNotice('Chọn bản để bắt đầu đồng bộ. Các lần sau sẽ tiếp tục từ mốc đã xác minh.');
}
function sessionOptions() { return { starter: { files: newProject(), metadata: { main: 'main.tex', engine: 'xelatex' } } }; }
async function openGitSnapshot(snapshot, { baseIndex } = {}) {
  projectFromSnapshot(snapshot); // Validate before backing up or replacing local data.
  await backupLocalDraft();
  const applied = await acceptGitSnapshot(snapshot, { openMain: true, fontBase: baseIndex });
  reportSync.setBase(snapshot, { opened: true }); await storeCheckpoint(snapshot);
  pendingRemote = null; $('sync-initial-choice').hidden = true;
  if (applied.retainedFonts.length) reportSync.markEdited();
  gitNotice(`Đã mở bản GitHub mới nhất · ${snapshot.head.slice(0, 7)}. ${applied.retainedFonts.length ? 'Font mới trên máy được giữ lại; bấm Đồng bộ ngay để gửi kèm font lên GitHub.' : 'Bấm Đồng bộ ngay để lưu các sửa đổi và font tiếp theo.'}`);
  await refreshHistory().catch(error => { $('git-history').textContent = error.message; });
  $('git-dialog').close(); showToast(`Đã mở bản mới nhất từ GitHub · ${snapshot.head.slice(0, 7)}.`);
}
async function prepareLinkedDraft({ openLatest = false } = {}) {
  const prepared = await prepareSyncSession(gitClient, readLocalProject(), syncCheckpoint, sessionOptions());
  $('sync-destination').textContent = `${gitConfig.owner}/${gitConfig.repo} · ${gitConfig.branch} · ${gitConfig.folder || 'Thư mục gốc'}`;
  if (openLatest && prepared.canOpenLatest) { await openGitSnapshot(prepared.remote, { baseIndex: prepared.base?.index }); return prepared; }
  if (prepared.base) {
    pendingRemote = null; $('sync-initial-choice').hidden = true;
    reportSync.setBase(prepared.base); await storeCheckpoint(prepared.base);
    if (openLatest && prepared.localChanged && prepared.hasRemoteReport) showInitialChoice({ ...prepared, mode: 'local-changes', preserveRemoteOnly: false });
    else gitNotice(prepared.mode === 'resumed' ? 'Đã khôi phục mốc đồng bộ. Bấm Đồng bộ ngay để kiểm tra bản mới và lưu thay đổi.' : 'Bản trên máy khớp GitHub. Bấm Đồng bộ ngay khi cần.');
  } else showInitialChoice(prepared);
  await refreshHistory().catch(error => { $('git-history').textContent = error.message; });
  return prepared;
}
async function backupLocalDraft() {
  if (!database) throw Error('Chưa có lưu trữ local. Hãy xuất ZIP trước khi thay bản thảo.');
  const record = draftRecord({ files, active, main, engine, syncCheckpoint });
  await new Promise((resolve, reject) => { const tx = database.transaction('projects', 'readwrite'); tx.objectStore('projects').put(record, 'draft-before-sync'); tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); });
}
async function refreshHistory() {
  const client = gitClient;
  if (!client) return;
  const entries = await client.history();
  if (client !== gitClient) return;
  historyHead = reportSync?.base?.head || null;
  $('git-history').replaceChildren();
  for (const entry of entries) {
    const li = document.createElement('li');
    const link = document.createElement('a'); link.href = `https://github.com/${gitConfig.owner}/${gitConfig.repo}/commit/${entry.sha}`; link.target = '_blank'; link.rel = 'noopener noreferrer'; link.textContent = `${timeLabel(entry.date)} · ${entry.sha.slice(0, 7)}`;
    const message = document.createElement('span'); message.textContent = entry.message;
    li.append(link, message); $('git-history').append(li);
  }
  if (!entries.length) { const li = document.createElement('li'); li.textContent = 'Chưa có lịch sử ở thư mục này.'; $('git-history').append(li); }
}
$('show-github').onclick = () => { fillGitForm(); $('git-dialog').showModal(); };
$('close-git').onclick = () => $('git-dialog').close();
$('git-dialog').addEventListener('close', () => { if (connectionFlow.pending) connectionFlow.cancelChoice(); });
bindReportPicker({ useButton: $('git-project-use'), cancelButton: $('git-project-cancel'), select: $('git-project-select'), flow: connectionFlow, isBusy: () => busy || gitBusy, onCancel: () => gitNotice('Đã hủy chọn báo cáo. Bản đang soạn được giữ nguyên.') });
for (const id of ['git-url', 'git-branch', 'git-folder', 'git-token']) $(id).addEventListener('input', () => {
  if (connectionFlow.pending) { connectionFlow.cancelChoice(); gitNotice('Cấu hình đã đổi. Nhập token và bấm kết nối lại.'); }
});
$('git-form').onsubmit = async event => {
  event.preventDefault(); if (gitBusy || busy) return;
  try {
    const config = normalizeConfig({ ...parseRepoUrl($('git-url').value), branch: $('git-branch').value, folder: $('git-folder').value, includeFonts: true });
    const token = $('git-token').value; $('git-token').value = '';
    gitNotice('Đang kết nối và kiểm tra bản mới nhất…');
    await connectionFlow.connect(config, token);
  } catch (error) { showGitError(error.message); }
  finally { $('git-token').value = ''; setGitBusy(false); }
};
$('git-disconnect').onclick = () => { connectionFlow.cancelChoice(); clearGitLink(); gitNotice('Đã quên URL và token. Mốc hash vẫn được giữ để đối chiếu khi bạn kết nối lại.'); setBusy(busy); };
$('git-pull').onclick = async () => {
  if (gitBusy || busy || !gitClient) return;
  try {
    setGitBusy(true); gitNotice('Đang tải bản mới nhất…');
    const prepared = await prepareSyncSession(gitClient, readLocalProject(), syncCheckpoint, sessionOptions());
    if (prepared.localChanged && !confirm('Trình duyệt này có nội dung chưa lưu lên GitHub. Mở bản mới nhất sẽ thay bản đang soạn; một bản dự phòng được giữ trên máy. Tiếp tục?')) { gitNotice('Đã giữ nguyên bản đang soạn.'); return; }
    await openGitSnapshot(prepared.remote, { baseIndex: prepared.base?.index });
  } catch (error) { showGitError(error.message); }
  finally { setGitBusy(false); }
};
$('git-open-latest').onclick = $('git-pull').onclick;
$('git-keep-local').onclick = () => { $('git-dialog').close(); showToast('Đã giữ bản đang soạn trên trình duyệt. Chưa ghi thay đổi lên GitHub.'); };
$('git-save').onclick = async () => {
  if (gitBusy || busy || !gitClient) return;
  try {
    if (!reportSync?.base) { setGitBusy(true); await prepareLinkedDraft(); setGitBusy(false); if (!reportSync?.base) { if (!$('git-dialog').open) $('git-dialog').showModal(); return; } }
    const result = await reportSync.run({ message: $('git-commit-message').value.trim() ? `${$('git-commit-message').value.trim()} · ${new Date().toISOString()}` : undefined });
    if (result?.changed) showToast('Đã lưu phiên bản mới lên GitHub.');
    else if (result?.current) showToast('Đã kiểm tra: báo cáo đang ở bản mới nhất.');
  } catch (error) { showGitError(error.message); if (!$('git-dialog').open) $('git-dialog').showModal(); }
  finally { if (!reportSync?.running) setGitBusy(false); }
};
$('git-sync-now').onclick = $('git-save').onclick;
$('git-initialize').onclick = async () => {
  if (gitBusy || busy || !gitClient || !pendingRemote) return;
  try {
    setGitBusy(true);
    const local = readLocalProject(), starter = sessionOptions().starter;
    const candidate = await gitClient.localSnapshot(local.files, local.metadata), template = await gitClient.localSnapshot(starter.files, starter.metadata);
    assertNotStarterOverwrite(candidate.index, pendingRemote.index, local.metadata.main, template.index[starter.metadata.main]);
    await backupLocalDraft();
    if (pendingKeepRemoteOnly) { files = initialLocalFiles(files, pendingRemote); renderTree(); }
    reportSync.setBase(pendingRemote); await storeCheckpoint(pendingRemote);
    pendingRemote = null; $('sync-initial-choice').hidden = true;
    setGitBusy(false);
    await reportSync.run({ message: `Save local report as new version · ${new Date().toISOString()}` });
  } catch (error) { showGitError(error.message); }
  finally { if (!reportSync?.running) setGitBusy(false); }
};
$('git-refresh-history').onclick = () => refreshHistory().catch(error => showGitError(error.message));
$('git-review').onclick = async () => {
  if (busy || gitBusy || !gitClient) return;
  try {
    setGitBusy(true);
    const remote = await gitClient.read(); const local = readLocalProject();
    const candidate = await gitClient.localSnapshot(local.files, local.metadata);
    reportSync.pauseForReview();
    showInitialChoice({ mode: Object.keys(remote.index).length ? 'choose' : 'empty', remote, preserveRemoteOnly: false, changes: describeChanges(candidate.index, remote.index) });
  } catch (error) { showGitError(error.message); }
  finally { setGitBusy(false); }
};
$('git-restore-backup').onclick = async () => {
  if (busy || gitBusy || !database) return;
  try {
    const backup = await new Promise((resolve, reject) => { const tx = database.transaction('projects'); const req = tx.objectStore('projects').get('draft-before-sync'); req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
    if (!backup?.files?.length) { showToast('Chưa có bản dự phòng trước đồng bộ.'); return; }
    if (!confirm('Khôi phục bản dự phòng trên máy? Hãy xuất ZIP nếu muốn giữ riêng bản đang mở.')) return;
    const restored = new Map(backup.files.map(([path, bytes]) => [safePath(path), new Uint8Array(bytes)]));
    if (restored.size > 300 || totalSize(restored) > MAX_TOTAL || !restored.has(backup.main)) throw Error('Bản dự phòng không hợp lệ.');
    reportSync?.resetBase(); pendingRemote = null; syncCheckpoint = checkpointRecord(backup.syncCheckpoint);
    editorPath = null; editorStates.clear(); files = restored; main = active = backup.main; engine = ['xelatex', 'pdflatex', 'lualatex'].includes(backup.engine) ? backup.engine : 'xelatex'; $('engine').value = engine;
    stale(); await openFile(main); await save();
    gitNotice('Đã khôi phục bản trên máy. Bấm Đồng bộ ngay để xác minh lại mốc trước khi lưu.');
  } catch (error) { showGitError(error.message); }
};

async function start() {
  try { database = await openDatabase(); const saved = await dbRead(); if (saved?.files?.length) { const restored = new Map(saved.files.map(([path, bytes]) => [safePath(path), new Uint8Array(bytes)])); if (restored.size > 300 || totalSize(restored) > MAX_TOTAL) throw Error('Bản thảo đã lưu vượt giới hạn.'); files = restored; main = saved.main && files.has(saved.main) ? saved.main : [...files.keys()].find(p => /\.tex$/i.test(p)); active = saved.active && files.has(saved.active) ? saved.active : main; engine = ['xelatex', 'pdflatex', 'lualatex'].includes(saved.engine) ? saved.engine : 'xelatex'; syncCheckpoint = checkpointRecord(saved.syncCheckpoint); $('engine').value = engine; } } catch (error) { showToast(`Chưa khôi phục được lưu trữ: ${error.message}`); }
  await openFile(active); $('save-status').textContent = 'Đã lưu trên máy';
  // Keep only document data and a revalidated hash checkpoint, never URL/token.
  await save();
  fillGitForm(); setBusy(false);
  ensureServiceWorker().catch(error => { status('Chưa sẵn sàng biên dịch', 'error'); showToast(error.message); });
}
start();
