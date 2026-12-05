import { checkpointRecord } from './draft-storage.js';
const MAX_BYTES = 150 * 1024 * 1024;
const MAX_FILE = 20 * 1024 * 1024;
const META = '.duetex.json';
const EXTENSIONS = /\.(tex|bib|bbl|bst|sty|cls|def|ltx|txt|md|csv|ris|svg|png|jpe?g|pdf|ttf|otf|ttc)$/i;
const FONT = /\.(ttf|otf|ttc)$/i;
const utf8 = new TextEncoder();

export function parseRepoUrl(value) {
  let url;
  try { url = new URL(value.trim()); } catch { throw Error('Nhập URL repo dạng https://github.com/owner/repo.'); }
  if (url.protocol !== 'https:' || url.hostname !== 'github.com' || url.port || url.username || url.password || url.search || url.hash) throw Error('Dùng URL HTTPS của repo trên github.com, không kèm token, query hoặc fragment.');
  let parts;
  try { parts = url.pathname.replace(/\/$/, '').split('/').slice(1).map(decodeURIComponent); } catch { throw Error('URL repo không hợp lệ.'); }
  if (parts.length !== 2) throw Error('Nhập URL repo; chọn nhánh và thư mục trong các ô bên dưới.');
  const config = normalizeConfig({ owner: parts[0], repo: parts[1].replace(/\.git$/, '') });
  return { owner: config.owner, repo: config.repo };
}

export function safeRepoPath(path, allowEmpty = false) {
  if (allowEmpty && path === '') return '';
  if (typeof path !== 'string' || path.length > 240 || path.startsWith('/') || path.includes('\\') || /[\x00-\x1f:\x7f]/.test(path) || path.split('/').some(p => !p || p === '.' || p === '..' || /^\.git(?:hub)?$/i.test(p))) throw Error('Đường dẫn thư mục hoặc tệp không hợp lệ.');
  return path;
}
export function normalizeConfig(config) {
  const owner = config.owner?.trim(), repo = config.repo?.trim();
  const branch = config.branch?.trim() || 'main';
  if (!/^[\w-]+$/.test(owner || '') || !/^[\w.-]+$/.test(repo || '') || repo === '.' || repo === '..') throw Error('Nhập owner và tên repo GitHub hợp lệ.');
  safeRepoPath(branch);
  if (branch.includes('..') || branch.includes('@{') || /[ ~^?*\[\]]/.test(branch) || branch.endsWith('.lock')) throw Error('Tên nhánh không hợp lệ.');
  const folder = safeRepoPath(config.folder?.trim().replace(/\/$/, '') ?? '', true);
  return { owner, repo, branch, folder, includeFonts: config.includeFonts !== false };
}
export function configKey(config) { const c = normalizeConfig(config); return JSON.stringify([c.owner.toLowerCase(), c.repo.toLowerCase(), c.branch, c.folder, c.includeFonts]); }
export function isTracked(path, config) { return !/(^|\/)\.git(?:hub)?($|\/)/i.test(path) && (path === META || EXTENSIONS.test(path)) && (config.includeFonts || !FONT.test(path)); }
export function equalIndices(a, b) { const keys = Object.keys(a); return keys.length === Object.keys(b).length && keys.every(path => a[path] === b[path]); }
export async function blobSha(bytes) {
  const header = utf8.encode(`blob ${bytes.length}\0`);
  const payload = new Uint8Array(header.length + bytes.length); payload.set(header); payload.set(bytes, header.length);
  return [...new Uint8Array(await crypto.subtle.digest('SHA-1', payload))].map(v => v.toString(16).padStart(2, '0')).join('');
}
export function toBase64(bytes) { let text = ''; for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768)); return btoa(text); }
export function fromBase64(value) { return Uint8Array.from(atob(value.replace(/\s/g, '')), v => v.charCodeAt(0)); }
export class ConflictError extends Error {
  constructor(paths) { super(`Có xung đột ở ${paths.join(', ')}. Bản trên máy vẫn được giữ. Xuất ZIP và đối chiếu với bản GitHub trước khi lưu lại.`); this.paths = paths; }
}
export class FolderChoiceRequired extends Error {
  constructor(folders) { super('Repo có nhiều báo cáo. Chọn báo cáo để kết nối.'); this.folders = [...folders].sort(); }
}
class GitHubResponseError extends Error {}

// Merge whole files using the last common snapshot. A same-file edit on both
// sides is deliberately returned as a conflict, including binary/delete cases.
export function mergeIndices(base, local, remote) {
  const chosen = {}, conflicts = [];
  for (const path of new Set([...Object.keys(base), ...Object.keys(local), ...Object.keys(remote)])) {
    const b = base[path] || null, l = local[path] || null, r = remote[path] || null;
    if (l === r || r === b) { if (l) chosen[path] = { sha: l, source: 'local' }; }
    else if (l === b) { if (r) chosen[path] = { sha: r, source: 'remote' }; }
    else conflicts.push(path);
  }
  if (conflicts.length) throw new ConflictError(conflicts);
  return chosen;
}

export class GitHubProject {
  #token; #fetch; #abort = new AbortController(); #blobs = new Map();
  constructor(config, token, request = fetch, { onProgress = () => {} } = {}) {
    this.config = normalizeConfig(config);
    this.onProgress = onProgress;
    if (!token?.trim() || /[\r\n\0]/.test(token)) throw Error('Cần token GitHub cho phiên làm việc này.');
    // Browser fetch is a branded global method. Invoking the unbound function
    // as this.#fetch() makes the client its receiver and can throw before I/O.
    this.#token = token.trim(); this.#fetch = request.bind(globalThis);
    this.prefix = `/repos/${encodeURIComponent(this.config.owner)}/${encodeURIComponent(this.config.repo)}`;
  }
  close() { this.#token = ''; this.#abort.abort(); this.#blobs.clear(); }
  async api(route, method = 'GET', body) {
    if (!this.#token) throw Error('Đã ngắt kết nối GitHub.');
    const controller = new AbortController();
    let timedOut = false;
    const abortSession = () => controller.abort();
    this.#abort.signal.addEventListener('abort', abortSession, { once: true });
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, 45000);
    try {
      const response = await this.#fetch(`https://api.github.com${this.prefix}${route}`, {
        method, credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer',
        signal: controller.signal,
        headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${this.#token}`, 'X-GitHub-Api-Version': '2026-03-10', ...(body ? { 'Content-Type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      if (!response.ok) {
        const status = response.status;
        const detail = status === 401 ? 'Token hết hạn hoặc không hợp lệ.' : status === 403 ? 'Thiếu quyền, nhánh bị bảo vệ hoặc đã chạm hạn mức API.' : status === 404 ? 'Không tìm thấy repo/nhánh, hoặc token chưa có quyền truy cập.' : status === 409 || status === 422 ? 'Nhánh có thể vừa thay đổi hoặc quy tắc repo từ chối commit. Hãy thử lưu lại; bản trên máy vẫn được giữ.' : 'Thử lại sau; bản trên máy vẫn được giữ.';
        throw Object.assign(new GitHubResponseError(`GitHub HTTP ${status}. ${detail}`), { status });
      }
      try { return await response.json(); }
      catch (error) {
        if (controller.signal.aborted) throw error;
        throw new GitHubResponseError('GitHub trả dữ liệu không đọc được. Thử kết nối lại; bản trên máy vẫn được giữ.');
      }
    } catch (error) {
      if (error instanceof GitHubResponseError) throw error;
      if (this.#abort.signal.aborted) throw Error('Phiên kết nối GitHub đã đóng. Nhập lại URL và token để kết nối.');
      if (timedOut || error?.name === 'TimeoutError') throw Error('GitHub chưa phản hồi sau thời gian chờ. Hãy thử lại; bản trên máy vẫn được giữ.');
      if (/illegal invocation|incompatible receiver/i.test(error?.message || '')) throw Error('Lỗi gọi API mạng của trình duyệt. Tải lại trang để dùng phiên bản mới.');
      if (globalThis.navigator?.onLine === false) throw Error('Thiết bị đang ngoại tuyến. Kết nối mạng rồi thử lại; bản trên máy vẫn được giữ.');
      throw Error('Mất kết nối GitHub. Kiểm tra mạng hoặc trình chặn yêu cầu; trình duyệt cũng có thể đang chặn CORS. Bản trên máy vẫn được giữ.');
    } finally {
      clearTimeout(timer);
      this.#abort.signal.removeEventListener('abort', abortSession);
    }
  }
  async assertPrivate() {
    const repo = await this.api('');
    if (repo.private !== true) throw Error('Repo báo cáo phải là private. Ứng dụng không lưu báo cáo vào repo public.');
  }
  refRoute(plural = false) { return `/git/${plural ? 'refs' : 'ref'}/heads/${this.config.branch.split('/').map(encodeURIComponent).join('/')}`; }
  async getHead() {
    await this.assertPrivate();
    const ref = await this.api(this.refRoute());
    return ref.object.sha;
  }
  async read() { return this.#readCommit(await this.getHead(), true); }
  async resolveFolder({ chooseFolder } = {}) {
    if (this.config.folder) return this.config.folder;
    const head = await this.getHead();
    const commit = await this.api(`/git/commits/${head}`);
    const listing = await this.api(`/git/trees/${commit.tree.sha}?recursive=1`);
    if (listing.truncated) throw Error('Repo quá lớn để tự tìm báo cáo. Chọn thư mục trong Tùy chọn nâng cao.');
    const paths = listing.tree.filter(e => e.type === 'blob' && (e.mode === '100644' || e.mode === '100755')).map(e => e.path).filter(path => { try { safeRepoPath(path); return true; } catch { return false; } });
    const foldersFor = filename => paths.filter(path => path === filename || path.endsWith(`/${filename}`)).map(path => path === filename ? '' : path.slice(0, -(filename.length + 1)));
    const marked = foldersFor(META);
    const folders = marked.length ? marked : foldersFor('main.tex');
    // A root project explicitly owns the repository; nested examples may have
    // their own main.tex. Otherwise never guess between distinct projects.
    let folder = folders.includes('') ? '' : folders[0] || '';
    if (!folders.includes('') && folders.length > 1) {
      if (!chooseFolder) throw new FolderChoiceRequired(folders);
      folder = await chooseFolder([...folders].sort());
      if (folder == null) throw Error('Đã hủy chọn báo cáo.');
      if (!folders.includes(folder)) throw Error('Báo cáo được chọn không nằm trong danh sách của repo.');
    }
    this.config = { ...this.config, folder };
    return folder;
  }
  async readAt(head, { loadFiles = true } = {}) {
    await this.assertPrivate();
    return this.#readCommit(head, loadFiles);
  }
  async #readCommit(head, loadFiles) {
    if (!/^[a-f0-9]{40}$/.test(head)) throw Error('Mã commit GitHub không hợp lệ.');
    const commit = await this.api(`/git/commits/${head}`);
    const tree = commit.tree.sha;
    let folderTree = tree;
    for (const folder of this.config.folder ? this.config.folder.split('/') : []) {
      const listing = await this.api(`/git/trees/${folderTree}`);
      if (listing.truncated) throw Error('Cây repo quá lớn; chọn thư mục báo cáo nhỏ hơn.');
      const found = listing.tree.find(e => e.path === folder);
      if (!found) return { head, tree, files: new Map(), index: {}, configKey: configKey(this.config) };
      if (found.type !== 'tree') throw Error('Đường dẫn báo cáo trùng một tệp hoặc symlink.');
      folderTree = found.sha;
    }
    const listing = await this.api(`/git/trees/${folderTree}?recursive=1`);
    if (listing.truncated) throw Error('Thư mục báo cáo bị cắt bớt bởi GitHub; không lưu để tránh mất tệp.');
    const entries = listing.tree.filter(e => e.type === 'blob' && isTracked(e.path, this.config));
    let total = 0;
    if (entries.length > 301) throw Error('Thư mục vượt giới hạn 300 tệp dự án.');
    for (const entry of entries) {
      safeRepoPath(entry.path);
      if (entry.mode !== '100644' && entry.mode !== '100755') throw Error('Không hỗ trợ symlink trong dự án.');
      if (!Number.isSafeInteger(entry.size) || entry.size < 0 || entry.size > MAX_FILE || (total += entry.size) > MAX_BYTES) throw Error('Dự án vượt giới hạn 20 MiB/tệp hoặc 150 MiB tổng.');
    }
    const files = new Map(), index = {};
    for (const [position, entry] of entries.entries()) {
      index[entry.path] = entry.sha;
      if (!loadFiles) continue;
      this.onProgress({ loaded: position, total: entries.length, path: entry.path });
      let bytes = this.#blobs.get(entry.sha);
      if (!bytes) {
        const blob = await this.api(`/git/blobs/${entry.sha}`);
        if (blob.encoding !== 'base64') throw Error('GitHub trả định dạng blob không được hỗ trợ.');
        bytes = fromBase64(blob.content);
        if (bytes.length !== entry.size || await blobSha(bytes) !== entry.sha) throw Error('Nội dung blob không khớp hash GitHub.');
        this.#blobs.set(entry.sha, bytes);
      }
      files.set(entry.path, bytes.slice());
      this.onProgress({ loaded: position + 1, total: entries.length, path: entry.path });
    }
    return { head, tree, files, index, configKey: configKey(this.config) };
  }
  async restoreCheckpoint(value, latest) {
    const checkpoint = checkpointRecord(value);
    if (!checkpoint) return null;
    let snapshot;
    try { snapshot = latest?.head === checkpoint.head ? latest : await this.readAt(checkpoint.head, { loadFiles: false }); }
    catch (error) { if (error.status === 404 || error.status === 422) return null; throw error; }
    if (equalIndices(snapshot.index, checkpoint.index)) return { head: snapshot.head, index: snapshot.index, configKey: configKey(this.config) };
    // Old browsers did not track fonts. Validate their complete original index
    // while treating newly included fonts as remote additions, never deletions.
    if (this.config.includeFonts) {
      const extras = Object.keys(snapshot.index).filter(path => !Object.hasOwn(checkpoint.index, path));
      const trackedBefore = Object.fromEntries(Object.entries(snapshot.index).filter(([path]) => Object.hasOwn(checkpoint.index, path)));
      if (extras.length && extras.every(path => FONT.test(path)) && equalIndices(trackedBefore, checkpoint.index)) return { head: snapshot.head, index: { ...checkpoint.index }, configKey: configKey(this.config) };
    }
    return null;
  }
  async history() {
    await this.assertPrivate();
    const query = new URLSearchParams({ sha: this.config.branch, per_page: '10' });
    if (this.config.folder) query.set('path', this.config.folder);
    const commits = await this.api(`/commits?${query}`);
    if (!Array.isArray(commits)) throw Error('GitHub trả lịch sử không hợp lệ.');
    return commits.filter(c => /^[a-f0-9]{40}$/.test(c.sha || '')).map(c => ({ sha: c.sha, message: String(c.commit?.message || '').split('\n')[0].slice(0, 200), date: c.commit?.committer?.date || c.commit?.author?.date || null, author: String(c.commit?.author?.name || '') }));
  }
  async localSnapshot(files, metadata) {
    const localFiles = new Map([...files].filter(([path]) => isTracked(path, this.config)));
    if (!localFiles.has(metadata.main) || !/\.tex$/i.test(metadata.main)) throw Error('Chọn tệp .tex chính trước khi lưu.');
    localFiles.set(META, utf8.encode(JSON.stringify({ version: 1, main: safeRepoPath(metadata.main), engine: metadata.engine }, null, 2) + '\n'));
    let size = 0; const localIndex = {};
    if (localFiles.size > 301) throw Error('Dự án vượt 300 tệp.');
    for (const [path, bytes] of localFiles) {
      safeRepoPath(path);
      if (bytes.length > MAX_FILE || (size += bytes.length) > MAX_BYTES) throw Error('Dự án vượt giới hạn 20 MiB/tệp hoặc 150 MiB tổng.');
      localIndex[path] = await blobSha(bytes);
    }
    return { files: localFiles, index: localIndex };
  }
  async save(files, metadata, base, message = 'Update LaTeX report') {
    if (base && base.configKey !== configKey(this.config)) throw Error('Bản đồng bộ gốc thuộc repo/thư mục khác.');
    const { files: localFiles, index: localIndex } = await this.localSnapshot(files, metadata);
    const remote = await this.read();
    if (!base && Object.keys(remote.index).length) throw Error('Thư mục đã có báo cáo. Hãy mở bản GitHub trước; xuất ZIP để giữ bản đang soạn.');
    const merged = mergeIndices(base?.index || {}, localIndex, remote.index);
    const mergedFiles = new Map(Object.entries(merged).map(([path, choice]) => [path, (choice.source === 'local' ? localFiles : remote.files).get(path).slice()]));
    const changes = [];
    for (const path of new Set([...Object.keys(remote.index), ...Object.keys(merged)])) {
      const choice = merged[path];
      if ((choice?.sha || null) === (remote.index[path] || null)) continue;
      const repoPath = this.config.folder ? `${this.config.folder}/${path}` : path;
      if (!choice) { changes.push({ path: repoPath, mode: '100644', type: 'blob', sha: null }); continue; }
      const bytes = mergedFiles.get(path);
      const blob = await this.api('/git/blobs', 'POST', { content: toBase64(bytes), encoding: 'base64' });
      if (blob.sha !== choice.sha) throw Error('GitHub trả hash blob không khớp.');
      changes.push({ path: repoPath, mode: '100644', type: 'blob', sha: blob.sha });
    }
    if (!changes.length) return { ...remote, files: mergedFiles, changed: false };
    const tree = await this.api('/git/trees', 'POST', { base_tree: remote.tree, tree: changes });
    const commit = await this.api('/git/commits', 'POST', { message: message.trim().slice(0, 200) || 'Update LaTeX report', tree: tree.sha, parents: [remote.head] });
    // A remote commit created after read() is a sibling, never an ancestor of
    // our new commit; force:false therefore rejects that race without data loss.
    await this.api(this.refRoute(true), 'PATCH', { sha: commit.sha, force: false });
    return { head: commit.sha, tree: tree.sha, files: mergedFiles, index: Object.fromEntries(Object.entries(merged).map(([p, v]) => [p, v.sha])), configKey: configKey(this.config), changed: true };
  }
}

export function projectFromSnapshot(snapshot, fallback = {}) {
  const files = new Map([...snapshot.files].filter(([path]) => path !== META));
  let metadata = {};
  if (snapshot.files.has(META)) {
    try { metadata = JSON.parse(new TextDecoder().decode(snapshot.files.get(META))); } catch { throw Error('Metadata .duetex.json không hợp lệ.'); }
  }
  const main = [metadata.main, fallback.main, 'main.tex', ...files.keys()].find(path => typeof path === 'string' && /\.tex$/i.test(path) && files.has(path));
  if (!main) throw Error('Thư mục GitHub chưa có tệp .tex.');
  const engine = ['xelatex', 'pdflatex', 'lualatex'].includes(metadata.engine) ? metadata.engine : 'xelatex';
  return { files, main, engine };
}
