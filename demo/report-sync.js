import { configKey, equalIndices, ConflictError, projectFromSnapshot } from './github-sync.js';
import { checkpointRecord } from './draft-storage.js';

export function describeChanges(local, remote) {
  return [...new Set([...Object.keys(local), ...Object.keys(remote)])].filter(path => path !== '.duetex.json' && local[path] !== remote[path]).sort().map(path => ({ path, kind: !remote[path] ? 'add' : !local[path] ? 'delete' : 'edit' }));
}
export function initialLocalFiles(local, remote) {
  // Without a known base, an absent local file is not evidence of a deletion.
  return new Map([...remote.files].filter(([path]) => path !== '.duetex.json').map(([path, bytes]) => [path, bytes.slice()]).concat([...local].map(([path, bytes]) => [path, bytes.slice()])));
}

export function assertNotStarterOverwrite(localIndex, baseIndex, main, starterSha) {
  const existingReport = Object.keys(baseIndex).some(path => /\.tex$/i.test(path));
  if (starterSha && localIndex[main] === starterSha && existingReport && baseIndex[main] !== starterSha) {
    throw Error('Bản trên máy vẫn là tài liệu mẫu. Không lưu mẫu đè lên báo cáo đã có. Chọn Mở bản mới nhất trên GitHub để lấy báo cáo.');
  }
}

// Reconnect never assumes that an existing remote folder is the base for an
// unrelated local draft. A persisted hash checkpoint must match an immutable
// commit in this newly entered repo/folder before it is adopted.
export async function prepareSyncSession(client, local, checkpoint, { starter } = {}) {
  const remote = await client.read();
  const resumed = await client.restoreCheckpoint(checkpoint, remote);
  const candidate = await client.localSnapshot(local.files, local.metadata);
  const withoutMetadata = index => Object.fromEntries(Object.entries(index).filter(([path]) => path !== '.duetex.json'));
  const identical = equalIndices(candidate.index, remote.index) || (!remote.index['.duetex.json'] && equalIndices(withoutMetadata(candidate.index), remote.index));
  // A fresh browser's untouched example is disposable. Compare actual bytes
  // and metadata, rather than relying on a flag that can miss imported edits.
  const pristine = starter && equalIndices(candidate.index, (await client.localSnapshot(starter.files, starter.metadata)).index);
  const base = resumed && Object.keys(remote.index).length ? resumed : identical && Object.keys(remote.index).length ? remote : null;
  const mode = base ? (base === resumed ? 'resumed' : 'matched') : Object.keys(remote.index).length ? 'choose' : 'empty';
  const localChanged = mode === 'resumed' ? !equalIndices(candidate.index, base.index) : !identical && !pristine;
  const hasRemoteReport = [...remote.files.keys()].some(path => /\.tex$/i.test(path));
  return { mode, base, remote, changes: describeChanges(candidate.index, remote.index), localChanged: !!localChanged, hasRemoteReport, canOpenLatest: hasRemoteReport && !localChanged };
}

export class ReportSync {
  constructor({ client, getLocal, applySnapshot, persistCheckpoint, starter = null, onState = () => {}, onBusy = () => {}, isBusy = () => false, now = Date.now }) {
    Object.assign(this, { client, getLocal, applySnapshot, persistCheckpoint, starter, onState, onBusy, isBusy, now });
    this.base = null; this.running = false; this.active = true; this.paused = false;
    this.lastChecked = 0; this.lastSaved = 0;
  }
  emit(phase, extra = {}) { if (this.active) this.onState({ phase, head: this.base?.head || null, lastChecked: this.lastChecked, lastSaved: this.lastSaved, ...extra }); }
  setBase(snapshot, { opened = false } = {}) {
    this.base = { head: snapshot.head, index: { ...snapshot.index }, configKey: configKey(this.client.config) };
    this.paused = false; this.lastChecked = opened ? this.now() : 0;
    this.emit(opened ? 'updated' : 'ready');
  }
  resetBase() { this.base = null; this.paused = false; this.emit('choose'); }
  pauseForReview() { this.paused = true; this.emit('choose'); }
  markEdited() { if (!this.running && this.base) this.emit('dirty'); }
  stop() { this.active = false; }
  async run({ automatic = false, message } = {}) {
    // Ignore callers left over from older periodic/focus/online integrations.
    // Every document read/merge/save transaction now requires an explicit click.
    if (automatic) return { skipped: true };
    if (!this.active || this.running) return { skipped: true };
    if (!this.base) { this.emit('choose'); return { needsChoice: true }; }
    if (this.isBusy()) return { skipped: true };
    this.running = true; this.onBusy(true); this.emit('syncing');
    try {
      const local = this.getLocal();
      const candidate = await this.client.localSnapshot(local.files, local.metadata);
      if (!this.active) return { skipped: true };
      let result;
      if (equalIndices(candidate.index, this.base.index)) {
        const head = await this.client.getHead();
        if (!this.active) return { skipped: true };
        this.lastChecked = this.now();
        if (head === this.base.head) { this.emit('current'); return { changed: false, current: true }; }
        result = await this.client.read();
      } else {
        if (this.starter) {
          const template = await this.client.localSnapshot(this.starter.files, this.starter.metadata);
          assertNotStarterOverwrite(candidate.index, this.base.index, local.metadata.main, template.index[this.starter.metadata.main]);
        }
        const stamp = new Date(this.now()).toISOString();
        result = await this.client.save(local.files, local.metadata, this.base, message || `Save report · ${stamp}`);
      }
      if (!this.active) return { skipped: true };
      projectFromSnapshot(result, local.metadata); // Validate before touching the local draft.
      await this.applySnapshot(result);
      if (!this.active) return { skipped: true };
      this.base = { head: result.head, index: { ...result.index }, configKey: configKey(this.client.config) };
      await this.persistCheckpoint(checkpointRecord(this.base));
      this.lastChecked = this.now();
      if (result.changed) this.lastSaved = this.now();
      this.paused = false;
      this.emit(result.changed ? 'saved' : 'updated');
      return result;
    } catch (error) {
      if (!this.active) return { skipped: true };
      this.paused = error instanceof ConflictError || error.status === 401 || error.status === 403;
      this.emit(error instanceof ConflictError ? 'conflict' : 'error', { error });
      throw error;
    } finally {
      this.running = false;
      if (this.active) this.onBusy(false);
    }
  }
}
