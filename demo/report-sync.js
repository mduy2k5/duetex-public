import { configKey, equalIndices, ConflictError, projectFromSnapshot } from './github-sync.js';
import { checkpointRecord } from './draft-storage.js';

export function describeChanges(local, remote) {
  return [...new Set([...Object.keys(local), ...Object.keys(remote)])].filter(path => path !== '.duetex.json' && local[path] !== remote[path]).sort().map(path => ({ path, kind: !remote[path] ? 'add' : !local[path] ? 'delete' : 'edit' }));
}
export function initialLocalFiles(local, remote) {
  // Without a known base, an absent local file is not evidence of a deletion.
  return new Map([...remote.files].filter(([path]) => path !== '.duetex.json').map(([path, bytes]) => [path, bytes.slice()]).concat([...local].map(([path, bytes]) => [path, bytes.slice()])));
}

// Reconnect never assumes that an existing remote folder is the base for an
// unrelated local draft. A persisted hash checkpoint must match an immutable
// commit in this newly entered repo/folder before it is adopted.
export async function prepareSyncSession(client, local, checkpoint) {
  const remote = await client.read();
  const resumed = await client.restoreCheckpoint(checkpoint, remote);
  if (resumed && Object.keys(remote.index).length) return { mode: 'resumed', base: resumed, remote, changes: [] };
  const candidate = await client.localSnapshot(local.files, local.metadata);
  const withoutMetadata = index => Object.fromEntries(Object.entries(index).filter(([path]) => path !== '.duetex.json'));
  const identical = equalIndices(candidate.index, remote.index) || (!remote.index['.duetex.json'] && equalIndices(withoutMetadata(candidate.index), remote.index));
  if (identical && Object.keys(remote.index).length) return { mode: 'matched', base: remote, remote, changes: [] };
  return { mode: Object.keys(remote.index).length ? 'choose' : 'empty', base: null, remote, changes: describeChanges(candidate.index, remote.index) };
}

export class ReportSync {
  constructor({ client, getLocal, applySnapshot, persistCheckpoint, onState = () => {}, onBusy = () => {}, isBusy = () => false, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout }) {
    Object.assign(this, { client, getLocal, applySnapshot, persistCheckpoint, onState, onBusy, isBusy, now, setTimer, clearTimer });
    this.base = null; this.enabled = true; this.interval = 60000; this.running = false; this.active = true; this.paused = false;
    this.lastEdit = 0; this.lastChecked = 0; this.lastSaved = 0; this.failures = 0; this.timer = null; this.pausedPhase = null;
  }
  emit(phase, extra = {}) { if (this.active) this.onState({ phase, head: this.base?.head || null, lastChecked: this.lastChecked, lastSaved: this.lastSaved, ...extra }); }
  setBase(snapshot) {
    this.base = { head: snapshot.head, index: { ...snapshot.index }, configKey: configKey(this.client.config) };
    this.paused = false; this.pausedPhase = null; this.lastChecked = 0;
    this.emit('ready'); this.schedule();
  }
  resetBase() { this.base = null; this.paused = false; this.clearTimer(this.timer); this.timer = null; this.emit('choose'); }
  pauseForReview() { this.paused = true; this.pausedPhase = 'choose'; this.schedule(); this.emit('choose'); }
  markEdited() { this.lastEdit = this.now(); if (!this.running && this.base) this.emit('dirty'); }
  setAuto(enabled, seconds = 60) {
    this.enabled = !!enabled; this.interval = Math.min(300, Math.max(30, Number(seconds) || 60)) * 1000;
    this.schedule(); this.emit(this.paused ? (this.pausedPhase || 'conflict') : this.base ? 'ready' : 'choose');
  }
  schedule(delay = this.interval) {
    this.clearTimer(this.timer); this.timer = null;
    if (!this.active || !this.base || !this.enabled || this.paused) return;
    this.timer = this.setTimer(() => { this.timer = null; return this.run({ automatic: true }).catch(() => {}); }, delay);
    this.timer?.unref?.();
  }
  stop() { this.active = false; this.clearTimer(this.timer); this.timer = null; }
  async run({ automatic = false, message } = {}) {
    if (!this.active || this.running) return { skipped: true };
    if (!this.base) { this.emit('choose'); return { needsChoice: true }; }
    if (automatic && (!this.enabled || this.paused)) return { skipped: true };
    if (this.isBusy()) { this.schedule(5000); return { skipped: true }; }
    if (automatic && this.now() - this.lastEdit < 2500) { this.schedule(3000); return { skipped: true }; }
    if (automatic && this.lastChecked && this.now() - this.lastChecked < this.interval) { this.schedule(this.interval - (this.now() - this.lastChecked)); return { skipped: true }; }
    this.clearTimer(this.timer); this.timer = null;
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
        if (head === this.base.head) { this.failures = 0; this.emit('current'); return { changed: false, current: true }; }
        result = await this.client.read();
      } else {
        const stamp = new Date(this.now()).toISOString();
        result = await this.client.save(local.files, local.metadata, this.base, message || `${automatic ? 'Auto-save' : 'Save'} report · ${stamp}`);
      }
      if (!this.active) return { skipped: true };
      projectFromSnapshot(result, local.metadata); // Validate before touching the local draft.
      await this.applySnapshot(result);
      if (!this.active) return { skipped: true };
      this.base = { head: result.head, index: { ...result.index }, configKey: configKey(this.client.config) };
      await this.persistCheckpoint(checkpointRecord(this.base));
      this.lastChecked = this.now();
      if (result.changed) this.lastSaved = this.now();
      this.paused = false; this.failures = 0;
      this.emit(result.changed ? 'saved' : 'updated');
      return result;
    } catch (error) {
      if (!this.active) return { skipped: true };
      this.failures++;
      this.paused = error instanceof ConflictError || error.status === 401 || error.status === 403;
      this.pausedPhase = error instanceof ConflictError ? 'conflict' : 'error';
      this.emit(error instanceof ConflictError ? 'conflict' : 'error', { error });
      throw error;
    } finally {
      this.running = false;
      if (this.active) { this.onBusy(false); this.schedule(this.failures ? Math.min(300000, this.interval * 2 ** Math.min(this.failures, 3)) : this.interval); }
    }
  }
}
