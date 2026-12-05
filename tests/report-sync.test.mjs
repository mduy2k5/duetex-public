import test from 'node:test';
import assert from 'node:assert/strict';
import { ReportSync, prepareSyncSession, initialLocalFiles, assertNotStarterOverwrite } from '../demo/report-sync.js';
import { EditorState } from '@codemirror/state';
import { editorStateForFile } from '../demo/editor-content.js';
import { ConflictError, GitHubProject, configKey, projectFromSnapshot, normalizeConfig } from '../demo/github-sync.js';
import { checkpointRecord, draftRecord } from '../demo/draft-storage.js';
import { fixture, enc, config, rootPath } from './fake-github.mjs';
const metadata = { main: 'main.tex', engine: 'xelatex' };
const initial = () => new Map([['main.tex', enc('main old')], ['chapter.tex', enc('chapter old')], ['.duetex.json', enc(JSON.stringify({ version: 1, ...metadata }, null, 2) + '\n')]]);
const text = bytes => new TextDecoder().decode(bytes);
async function setup({ starter = null } = {}) {
  const { server, client } = await fixture(initial()); const baseline = await client.read();
  let local = { files: projectFromSnapshot(baseline).files, metadata: { ...metadata } };
  let clock = Date.parse('2026-12-04T08:00:00Z'); let checkpoint = checkpointRecord(baseline); let lock = false;
  const states = [];
  const manager = new ReportSync({ client, starter, getLocal: () => ({ files: new Map(local.files), metadata: { ...local.metadata } }), applySnapshot: async snapshot => { assert.equal(lock, true); const project = projectFromSnapshot(snapshot); local = { files: project.files, metadata: { main: project.main, engine: project.engine } }; }, persistCheckpoint: async value => { checkpoint = value; }, onState: state => states.push(state), onBusy: value => { lock = value; }, now: () => clock });
  manager.setBase(baseline);
  return { server, client, manager, baseline, states, get local() { return local; }, get checkpoint() { return checkpoint; }, get clock() { return clock; }, advance(ms) { clock += ms; } };
}

test('reload restores a validated hash checkpoint and saves into the existing folder', async () => {
  const t = await setup();
  try {
    const record = draftRecord({ files: t.local.files, ...metadata, active: 'main.tex', syncCheckpoint: t.checkpoint });
    const local = { files: new Map(record.files), metadata }; local.files.set('main.tex', enc('local edit after reload'));
    const prepared = await prepareSyncSession(t.client, local, record.syncCheckpoint);
    assert.equal(prepared.mode, 'resumed');
    const saved = await t.client.save(local.files, metadata, prepared.base);
    assert.equal(saved.changed, true);
    assert.equal(text(t.server.commits.get(t.server.head).files.get(rootPath('main.tex'))), 'local edit after reload');
    const serialized = JSON.stringify(record);
    assert.equal(serialized.includes('github.com'), false); assert.equal(serialized.includes('fake-session-token'), false); assert.equal(serialized.includes('configKey'), false);
  } finally { t.manager.stop(); t.client.close(); }
});
test('checkpoint mismatch or a different folder cannot become an overwrite base', async () => {
  const t = await setup();
  try {
    assert.equal(await t.client.restoreCheckpoint({ ...t.checkpoint, index: { 'main.tex': 'a'.repeat(40) } }, t.baseline), null);
    assert.equal(await t.client.restoreCheckpoint({ ...t.checkpoint, head: 'f'.repeat(40) }, t.baseline), null);
    const other = new GitHubProject({ ...config, folder: 'other-folder' }, 'fake-session-token', t.server.request);
    assert.equal(await other.restoreCheckpoint(t.checkpoint), null); other.close();
    assert.equal(normalizeConfig({ ...config, folder: '' }).folder, '');
  } finally { t.manager.stop(); t.client.close(); }
});
test('reconnect validates the old base even when the remote has newer commits', async () => {
  const t = await setup();
  try {
    const remote = new Map(t.server.commits.get(t.server.head).files); remote.set(rootPath('chapter.tex'), enc('remote chapter')); await t.server.advance(remote);
    const local = t.local; local.files.set('main.tex', enc('local main'));
    const prepared = await prepareSyncSession(t.client, local, t.checkpoint);
    assert.equal(prepared.mode, 'resumed'); assert.equal(prepared.base.head, t.baseline.head);
    const result = await t.client.save(local.files, metadata, prepared.base);
    assert.equal(text(result.files.get('chapter.tex')), 'remote chapter'); assert.equal(text(result.files.get('main.tex')), 'local main');
  } finally { t.manager.stop(); t.client.close(); }
});
test('first connection with different files offers a choice without writing anything', async () => {
  const t = await setup();
  try {
    t.server.calls.length = 0;
    const prepared = await prepareSyncSession(t.client, { files: new Map([['main.tex', enc('unlinked local draft')]]), metadata }, null);
    assert.equal(prepared.mode, 'choose'); assert.equal(prepared.base, null);
    assert.ok(prepared.changes.some(c => c.path === 'chapter.tex' && c.kind === 'delete'));
    assert.equal(t.server.calls.some(call => call.method !== 'GET'), false);
  } finally { t.manager.stop(); t.client.close(); }
});

test('manual sync cannot overwrite an existing report with the untouched starter main', async () => {
  const starter = { files: new Map([['main.tex', enc('untouched starter')]]), metadata };
  const t = await setup({ starter });
  try {
    t.local.files.set('main.tex', starter.files.get('main.tex')); t.server.calls.length = 0;
    const head = t.server.head;
    await assert.rejects(t.manager.run(), /Không lưu mẫu đè/);
    assert.equal(t.server.head, head); assert.equal(t.checkpoint.head, head);
    assert.equal(t.server.calls.some(c => c.method !== 'GET'), false);
    assert.equal(t.manager.running, false);
    assert.equal(text(t.local.files.get('main.tex')), 'untouched starter');
  } finally { t.manager.stop(); t.client.close(); }
});

test('initial save guard rejects a renamed starter over an existing report and allows a new or already-template project', async () => {
  const t = await setup();
  try {
    const template = await t.client.localSnapshot(new Map([['main.tex', enc('starter')]]), metadata);
    const hash = template.index['main.tex'];
    assert.throws(() => assertNotStarterOverwrite({ 'main.tex': hash }, t.baseline.index, 'main.tex', hash), /tài liệu mẫu/);
    assert.throws(() => assertNotStarterOverwrite({ 'renamed.tex': hash }, t.baseline.index, 'renamed.tex', hash), /tài liệu mẫu/);
    assert.doesNotThrow(() => assertNotStarterOverwrite(template.index, {}, 'main.tex', hash));
    assert.doesNotThrow(() => assertNotStarterOverwrite(template.index, template.index, 'main.tex', hash));
    const edited = await t.client.localSnapshot(new Map([['main.tex', enc('real edited report')]]), metadata);
    assert.doesNotThrow(() => assertNotStarterOverwrite(edited.index, t.baseline.index, 'main.tex', hash));
  } finally { t.manager.stop(); t.client.close(); }
});

test('a browser holding a polluted sample commit opens a restored report and replaces the cached main.tex', async () => {
  const t = await setup();
  try {
    const original = t.baseline;
    const polluted = new Map(t.server.commits.get(t.server.head).files); polluted.set(rootPath('main.tex'), enc('starter wrongly saved earlier')); await t.server.advance(polluted);
    const bad = await t.client.read();
    const oldBrowser = { files: projectFromSnapshot(bad).files, metadata };
    const cached = EditorState.create({ doc: text(oldBrowser.files.get('main.tex')) });
    const restored = await t.client.save(projectFromSnapshot(original).files, metadata, bad, 'Restore report');
    const beforeReconnect = t.server.head; t.server.calls.length = 0;
    const prepared = await prepareSyncSession(t.client, oldBrowser, checkpointRecord(bad));
    assert.equal(prepared.mode, 'resumed'); assert.equal(prepared.canOpenLatest, true);
    assert.equal(prepared.remote.head, restored.head);
    const project = projectFromSnapshot(prepared.remote);
    const cache = new Map([['main.tex', cached]]);
    const visible = editorStateForFile(project.main, project.files, cache, p => EditorState.create({ doc: text(project.files.get(p)) }));
    assert.equal(visible.doc.toString(), 'main old');
    assert.notEqual(visible, cached);
    assert.equal(t.server.head, beforeReconnect); assert.equal(t.server.calls.some(c => c.method !== 'GET'), false);
    const record = draftRecord({ files: project.files, ...metadata, active: project.main, syncCheckpoint: prepared.remote });
    assert.equal(record.syncCheckpoint.head, restored.head); assert.equal(text(new Map(record.files).get('main.tex')), 'main old');
  } finally { t.manager.stop(); t.client.close(); }
});

test('fresh browser can open the latest GitHub report instead of publishing its untouched example', async () => {
  const t = await setup();
  try {
    const remote = new Map(t.server.commits.get(t.server.head).files); remote.set(rootPath('main.tex'), enc('saved from another browser')); await t.server.advance(remote);
    const starter = { files: new Map([['main.tex', enc('untouched example')]]), metadata };
    t.server.calls.length = 0;
    const prepared = await prepareSyncSession(t.client, starter, null, { starter });
    assert.equal(prepared.canOpenLatest, true); assert.equal(prepared.localChanged, false);
    assert.equal(prepared.remote.head, t.server.head);
    assert.equal(text(projectFromSnapshot(prepared.remote).files.get('main.tex')), 'saved from another browser');
    assert.equal(t.server.calls.some(c => c.method !== 'GET'), false);
    // After adopting the read snapshot, a manual sync is a no-op, not an upload
    // of the example document from this new browser.
    const project = projectFromSnapshot(prepared.remote);
    const result = await t.client.save(project.files, metadata, prepared.remote);
    assert.equal(result.changed, false);
    assert.equal(t.server.calls.some(c => c.method !== 'GET'), false);
  } finally { t.manager.stop(); t.client.close(); }
});

test('returning browser with a clean checkpoint can open remote updates immediately', async () => {
  const t = await setup();
  try {
    const remote = new Map(t.server.commits.get(t.server.head).files); remote.set(rootPath('chapter.tex'), enc('newest remote chapter')); await t.server.advance(remote);
    const prepared = await prepareSyncSession(t.client, t.local, t.checkpoint);
    assert.equal(prepared.mode, 'resumed'); assert.equal(prepared.canOpenLatest, true);
    assert.equal(prepared.localChanged, false); assert.equal(prepared.base.head, t.baseline.head);
    assert.equal(text(prepared.remote.files.get('chapter.tex')), 'newest remote chapter');
  } finally { t.manager.stop(); t.client.close(); }
});

test('unsaved edits in a returning browser require a choice and keep their original merge base', async () => {
  const t = await setup();
  try {
    t.local.files.set('main.tex', enc('unsaved in this browser'));
    const remote = new Map(t.server.commits.get(t.server.head).files); remote.set(rootPath('main.tex'), enc('saved in another browser')); await t.server.advance(remote);
    const prepared = await prepareSyncSession(t.client, t.local, t.checkpoint);
    assert.equal(prepared.canOpenLatest, false); assert.equal(prepared.localChanged, true);
    assert.equal(prepared.base.head, t.baseline.head);
    assert.equal(text(t.local.files.get('main.tex')), 'unsaved in this browser');
    assert.equal(t.checkpoint.head, t.baseline.head);
    assert.equal(t.server.calls.some(c => c.method !== 'GET'), false);
  } finally { t.manager.stop(); t.client.close(); }
});

test('an edited example, imported draft or changed compiler is never treated as a fresh browser', async () => {
  const t = await setup();
  try {
    const starter = { files: new Map([['main.tex', enc('example')]]), metadata };
    for (const local of [
      { files: new Map([['main.tex', enc('my unsaved edits')]]), metadata },
      { files: new Map([...starter.files, ['chapter.tex', enc('imported text')]]), metadata },
      { files: starter.files, metadata: { ...metadata, engine: 'lualatex' } },
    ]) {
      const prepared = await prepareSyncSession(t.client, local, null, { starter });
      assert.equal(prepared.canOpenLatest, false); assert.equal(prepared.localChanged, true);
    }
    assert.equal(t.server.calls.some(c => c.method !== 'GET'), false);
  } finally { t.manager.stop(); t.client.close(); }
});

test('opening latest rechecks HEAD after an earlier choice instead of using a stale pending snapshot', async () => {
  const t = await setup();
  try {
    const local = { files: new Map([['main.tex', enc('local draft')]]), metadata };
    const old = await prepareSyncSession(t.client, local, null);
    const remote = new Map(t.server.commits.get(t.server.head).files); remote.set(rootPath('main.tex'), enc('new version while dialog was open')); await t.server.advance(remote);
    const latest = await prepareSyncSession(t.client, local, null);
    assert.notEqual(latest.remote.head, old.remote.head);
    assert.equal(latest.remote.head, t.server.head);
    assert.equal(text(latest.remote.files.get('main.tex')), 'new version while dialog was open');
    assert.equal(text(local.files.get('main.tex')), 'local draft');
    assert.equal(t.server.calls.some(c => c.method !== 'GET'), false);
  } finally { t.manager.stop(); t.client.close(); }
});

test('a new repo without a report offers creation and never opens an empty project', async () => {
  const { server, client } = await fixture();
  const starter = { files: new Map([['main.tex', enc('example')]]), metadata };
  try {
    const prepared = await prepareSyncSession(client, starter, null, { starter });
    assert.equal(prepared.mode, 'empty'); assert.equal(prepared.hasRemoteReport, false);
    assert.equal(prepared.canOpenLatest, false);
    assert.equal(server.calls.some(c => c.method !== 'GET'), false);
  } finally { client.close(); }
});
test('manual sync checks only the current head when unchanged and creates no empty versions', async () => {
  const t = await setup();
  try {
    const head = t.server.head; t.server.calls.length = 0; await t.manager.run();
    assert.equal(t.server.head, head); assert.equal(t.states.at(-1).phase, 'current');
    assert.equal(t.server.calls.some(c => c.route.includes('/git/trees/')), false);
    assert.equal(t.server.calls.some(c => c.method !== 'GET'), false);
  } finally { t.manager.stop(); t.client.close(); }
});
test('initial save of an unlinked draft preserves remote-only files', async () => {
  const t = await setup();
  try {
    const local = new Map([['main.tex', enc('new initial version')]]);
    const combined = initialLocalFiles(local, t.baseline);
    const saved = await t.client.save(combined, metadata, t.baseline);
    assert.equal(text(saved.files.get('main.tex')), 'new initial version');
    assert.equal(text(saved.files.get('chapter.tex')), 'chapter old');
  } finally { t.manager.stop(); t.client.close(); }
});
test('manual save creates a timestamped version and advances the checkpoint', async () => {
  const t = await setup();
  try {
    t.local.files.set('main.tex', enc('manually saved text')); t.manager.markEdited(); t.advance(60000); await t.manager.run();
    const commit = t.server.commits.get(t.server.head);
    assert.match(commit.message, /^Save report · 2026-12-04T08:01:00\.000Z$/);
    assert.equal(text(commit.files.get(rootPath('main.tex'))), 'manually saved text');
    assert.equal(t.checkpoint.head, t.server.head); assert.equal(t.manager.lastSaved, t.clock);
    assert.equal(t.states.at(-1).phase, 'saved');
    const history = await t.client.history(); assert.equal(history[0].sha, t.server.head); assert.ok(history[0].date);
  } finally { t.manager.stop(); t.client.close(); }
});
test('remote-only update is pulled without committing the old local copy back', async () => {
  const t = await setup();
  try {
    const remote = new Map(t.server.commits.get(t.server.head).files); remote.set(rootPath('chapter.tex'), enc('new remote chapter')); await t.server.advance(remote);
    const head = t.server.head; await t.manager.run();
    assert.equal(t.server.head, head); assert.equal(text(t.local.files.get('chapter.tex')), 'new remote chapter');
    assert.equal(t.checkpoint.head, head); assert.equal(t.states.at(-1).phase, 'updated');
  } finally { t.manager.stop(); t.client.close(); }
});
test('same-file conflict preserves local data and allows an explicit reviewed base', async () => {
  const t = await setup();
  try {
    t.local.files.set('main.tex', enc('local text'));
    const remote = new Map(t.server.commits.get(t.server.head).files); remote.set(rootPath('main.tex'), enc('remote text')); await t.server.advance(remote);
    const head = t.server.head;
    await assert.rejects(t.manager.run(), ConflictError);
    assert.equal(t.manager.paused, true); assert.equal(t.server.head, head);
    assert.equal(text(t.local.files.get('main.tex')), 'local text'); assert.equal(t.checkpoint.head, t.baseline.head);
    t.manager.setBase(await t.client.read()); // User reviewed this new base in the UI.
    await t.manager.run(); assert.equal(text(t.server.commits.get(t.server.head).files.get(rootPath('main.tex'))), 'local text');
  } finally { t.manager.stop(); t.client.close(); }
});
test('offline save retains the draft and checkpoint until a manual retry', async context => {
  context.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const t = await setup();
  try {
    t.local.files.set('main.tex', enc('offline draft')); t.server.offline = true;
    await assert.rejects(t.manager.run(), /Mất kết nối/);
    assert.equal(t.checkpoint.head, t.baseline.head); assert.equal(text(t.local.files.get('main.tex')), 'offline draft');
    t.server.offline = false; const calls = t.server.calls.length;
    context.mock.timers.tick(3600000); await Promise.resolve();
    assert.equal(t.server.calls.length, calls); assert.equal(t.checkpoint.head, t.baseline.head);
    await t.manager.run(); assert.equal(t.checkpoint.head, t.server.head);
  } finally { t.manager.stop(); t.client.close(); }
});
test('lost save acknowledgement retries without creating a second version', async () => {
  const t = await setup();
  try {
    t.local.files.set('main.tex', enc('already saved')); t.server.loseAcknowledgement = true;
    await assert.rejects(t.manager.run(), /Mất kết nối/); const head = t.server.head;
    await t.manager.run(); assert.equal(t.server.head, head); assert.equal(t.checkpoint.head, head);
  } finally { t.manager.stop(); t.client.close(); }
});
test('editing and elapsed time never sync; legacy automatic callers are ignored until an explicit sync', async context => {
  context.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const t = await setup();
  try {
    const head = t.server.head; t.server.calls.length = 0;
    t.local.files.set('main.tex', enc('only save after click')); t.manager.markEdited();
    t.advance(3600000); context.mock.timers.tick(3600000); await Promise.resolve();
    assert.equal((await t.manager.run({ automatic: true })).skipped, true);
    assert.equal(t.server.calls.length, 0); assert.equal(t.server.head, head);
    await t.manager.run();
    assert.notEqual(t.server.head, head);
    assert.equal(text(t.server.commits.get(t.server.head).files.get(rootPath('main.tex'))), 'only save after click');
  } finally { t.manager.stop(); t.client.close(); }
});
test('stopping an in-flight check cannot apply a late remote response', async () => {
  let resolve; let applied = false;
  const client = { config, localSnapshot: async () => ({ index: {} }), getHead: () => new Promise(r => { resolve = r; }), read: async () => { throw Error('must not read after stop'); } };
  const sync = new ReportSync({ client, getLocal: () => ({ files: new Map(), metadata }), applySnapshot: () => { applied = true; }, persistCheckpoint: () => {} });
  sync.setBase({ head: 'a'.repeat(40), index: {}, configKey: configKey(config) });
  const running = sync.run(); await Promise.resolve(); await Promise.resolve(); sync.stop(); resolve('b'.repeat(40)); await running;
  assert.equal(applied, false); assert.equal(sync.active, false);
});
