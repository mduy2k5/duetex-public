import test from 'node:test';
import assert from 'node:assert/strict';
import { GitHubProject, normalizeConfig, projectFromSnapshot } from '../demo/github-sync.js';
import { checkpointRecord } from '../demo/draft-storage.js';
import { ReportSync, prepareSyncSession } from '../demo/report-sync.js';
import { retainUnsyncedFonts } from '../demo/font-files.js';
import { fixture, config, enc, rootPath } from './fake-github.mjs';
const metadata = { main: 'main.tex', engine: 'xelatex' };
const font = Uint8Array.from([0, 1, 0, 0, 255, 128, 0, 42]);
const defaults = () => { const { includeFonts, ...value } = config; return value; };

test('default GitHub save uploads TTF/OTF/TTC and a fresh browser downloads identical bytes', async () => {
  const { client: legacy, server } = await fixture(); legacy.close();
  const client = new GitHubProject(defaults(), 'fake-session-token', server.request);
  let fresh;
  try {
    assert.equal(normalizeConfig(defaults()).includeFonts, true);
    const files = new Map([['main.tex', enc('report')], ['fonts/regular.ttf', font], ['fonts/bold.otf', font], ['fonts/math.ttc', font]]);
    const saved = await client.save(files, metadata, null);
    assert.equal(saved.changed, true);
    fresh = new GitHubProject(defaults(), 'fake-session-token', server.request);
    const read = await fresh.read();
    for (const path of ['fonts/regular.ttf', 'fonts/bold.otf', 'fonts/math.ttc']) {
      assert.deepEqual(read.files.get(path), font);
      assert.equal(server.commits.get(server.head).files.has(rootPath(path)), true);
    }
    assert.equal(projectFromSnapshot(read).main, 'main.tex');
    assert.equal((await fresh.save(projectFromSnapshot(read).files, metadata, read)).changed, false);
  } finally { fresh?.close(); client.close(); }
});

test('legacy checkpoint that excluded already-existing fonts resumes without treating fonts as deletions', async () => {
  const { client: legacy, server } = await fixture(new Map([['main.tex', enc('report')], ['fonts/regular.ttf', font]]));
  const initial = await legacy.read();
  await legacy.save(projectFromSnapshot(initial).files, metadata, initial);
  const old = await legacy.read(), local = { files: projectFromSnapshot(old).files, metadata };
  const client = new GitHubProject(defaults(), 'fake-session-token', server.request);
  try {
    assert.equal(old.files.has('fonts/regular.ttf'), false);
    const prepared = await prepareSyncSession(client, local, checkpointRecord(old));
    assert.equal(prepared.mode, 'resumed'); assert.equal(prepared.canOpenLatest, true);
    assert.equal(Object.hasOwn(prepared.base.index, 'fonts/regular.ttf'), false);
    assert.deepEqual(prepared.remote.files.get('fonts/regular.ttf'), font);
    const saved = await client.save(local.files, metadata, prepared.base);
    assert.equal(saved.changed, false);
    assert.equal(server.commits.get(server.head).files.has(rootPath('fonts/regular.ttf')), true);
    assert.equal(await client.restoreCheckpoint({ ...checkpointRecord(old), index: { 'main.tex': 'f'.repeat(40) } }), null);
  } finally { legacy.close(); client.close(); }
});

test('newly imported fonts survive opening remote source and the next manual sync publishes them', async () => {
  const { client: legacy, server } = await fixture(new Map([['main.tex', enc('report')]])); legacy.close();
  const client = new GitHubProject(defaults(), 'fake-session-token', server.request);
  const base = await client.read();
  let local = { files: new Map([['main.tex', enc('report')], ['fonts/regular.ttf', font]]), metadata };
  const project = projectFromSnapshot(base);
  assert.deepEqual(retainUnsyncedFonts(project.files, local.files, base.index), ['fonts/regular.ttf']);
  assert.notEqual(project.files.get('fonts/regular.ttf'), font);
  local.files = project.files;
  let checkpoint;
  const manager = new ReportSync({ client, getLocal: () => local, applySnapshot: snapshot => { local.files = projectFromSnapshot(snapshot).files; }, persistCheckpoint: value => { checkpoint = value; } });
  try {
    manager.setBase(base); await manager.run();
    assert.deepEqual(server.commits.get(server.head).files.get(rootPath('fonts/regular.ttf')), font);
    assert.equal(checkpoint.head, server.head);
    assert.ok(checkpoint.index['fonts/regular.ttf']);
  } finally { manager.stop(); client.close(); }
});

test('retaining local-only fonts does not overwrite remote fonts, revive tracked deletions or keep unrelated source', () => {
  const remoteFont = Uint8Array.of(3, 4), local = new Map([['fonts/same.ttf', font], ['fonts/deleted.ttf', font], ['fonts/new.ttf', font], ['old.tex', enc('old')]]);
  const remote = new Map([['fonts/same.ttf', remoteFont], ['main.tex', enc('new report')]]);
  const kept = retainUnsyncedFonts(remote, local, { 'fonts/deleted.ttf': 'a'.repeat(40) });
  assert.deepEqual(kept, ['fonts/new.ttf']);
  assert.equal(remote.get('fonts/same.ttf'), remoteFont);
  assert.equal(remote.has('fonts/deleted.ttf'), false); assert.equal(remote.has('old.tex'), false);
});

test('a font changed differently on two browsers remains a conflict instead of being silently replaced', async () => {
  const { client: legacy, server } = await fixture(new Map([['main.tex', enc('report')], ['fonts/regular.ttf', font]])); legacy.close();
  const client = new GitHubProject(defaults(), 'fake-session-token', server.request);
  try {
    const base = await client.read(), local = projectFromSnapshot(base).files;
    local.set('fonts/regular.ttf', Uint8Array.of(1, 2, 3));
    const remote = new Map(server.commits.get(server.head).files); remote.set(rootPath('fonts/regular.ttf'), Uint8Array.of(4, 5, 6)); await server.advance(remote);
    const head = server.head; server.calls.length = 0;
    await assert.rejects(client.save(local, metadata, base), /xung đột/);
    assert.equal(server.head, head); assert.equal(server.calls.some(c => c.method !== 'GET'), false);
  } finally { client.close(); }
});
