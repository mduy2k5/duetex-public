import test from 'node:test';
import assert from 'node:assert/strict';
import { GitHubConnection, bindReportPicker } from '../demo/github-connection.js';
import { GitHubProject, projectFromSnapshot } from '../demo/github-sync.js';
import { fixture, config, enc } from './fake-github.mjs';

async function setup({ onOpen } = {}) {
  const { server, client: initial } = await fixture(new Map([['main.tex', enc('chosen report')], ['fonts/private.ttf', enc('font bytes')]])); initial.close();
  const files = new Map(server.commits.get(server.head).files); files.set('other/main.tex', enc('other report')); await server.advance(files);
  const clients = [], busy = [], choices = [], errors = [], opened = [], progress = [];
  const flow = new GitHubConnection({
    createClient: (configuration, token) => { const client = new GitHubProject(configuration, token, server.request, { onProgress: value => progress.push(value) }); clients.push(client); return client; },
    onBusy: value => busy.push(value), onChoice: value => choices.push(value), onError: error => errors.push(error),
    onOpen: onOpen || (async client => { opened.push(projectFromSnapshot(await client.read())); }),
  });
  return { flow, server, clients, busy, choices, errors, opened, progress, connect: () => flow.connect({ ...config, folder: '', includeFonts: true }, 'fake-session-token'), close() { flow.cancelChoice(); for (const client of clients) client.close(); } };
}

test('waiting for a report choice unlocks the UI; Use this report opens it and unlocks again', async () => {
  const t = await setup();
  try {
    assert.deepEqual(await t.connect(), { needsChoice: true });
    assert.equal(t.flow.running, false); assert.equal(t.busy.at(-1), false);
    assert.deepEqual(t.choices.at(-1), ['other', config.folder]);
    assert.equal(t.opened.length, 0);
    assert.deepEqual(await t.flow.select(config.folder), { connected: true });
    assert.equal(t.flow.pending, null); assert.equal(t.flow.running, false); assert.equal(t.busy.at(-1), false);
    assert.equal(t.choices.at(-1), null);
    assert.equal(new TextDecoder().decode(t.opened[0].files.get('main.tex')), 'chosen report');
    assert.equal(t.opened[0].files.has('fonts/private.ttf'), true);
    assert.deepEqual(t.busy, [true, false, true, false]);
    assert.equal(t.progress.at(-1).loaded, t.progress.at(-1).total);
    assert.equal(t.server.calls.some(call => call.method !== 'GET'), false);
    assert.deepEqual(t.errors, []);
  } finally { t.close(); }
});

test('the permanently bound Use report and Cancel buttons respond to actual click events across reconnects', { timeout: 2000 }, async () => {
  const t = await setup();
  const useButton = new EventTarget(), cancelButton = new EventTarget(), select = { value: config.folder }; let canceled = 0;
  bindReportPicker({ useButton, cancelButton, select, flow: t.flow, isBusy: () => t.flow.running, onCancel: () => canceled++ });
  try {
    await t.connect();
    let idle; const done = new Promise(resolve => { idle = resolve; });
    const onBusy = t.flow.onBusy;
    t.flow.onBusy = value => { onBusy(value); if (!value) idle(); };
    const click = new Event('click', { cancelable: true });
    useButton.dispatchEvent(click); await done;
    assert.equal(click.defaultPrevented, true);
    assert.equal(t.opened.length, 1); assert.equal(t.choices.at(-1), null);
    assert.equal(t.busy.at(-1), false);
    await t.connect();
    cancelButton.dispatchEvent(new Event('click', { cancelable: true }));
    assert.equal(canceled, 1); assert.equal(t.flow.pending, null); assert.equal(t.choices.at(-1), null);
    // Handlers still work after cancel, without re-registering a promise callback.
    await t.connect();
    let nextIdle; const next = new Promise(resolve => { nextIdle = resolve; });
    idle = nextIdle; select.value = 'other';
    useButton.dispatchEvent(new Event('click', { cancelable: true })); await next;
    assert.equal(t.opened.length, 2);
    assert.equal(new TextDecoder().decode(t.opened[1].files.get('main.tex')), 'other report');
    assert.deepEqual(t.errors, []);
  } finally { t.close(); }
});

test('canceling or closing a report choice forgets its credential and leaves the UI unlocked', async () => {
  const t = await setup();
  try {
    await t.connect(); const candidate = t.flow.pending.client;
    t.flow.cancelChoice();
    assert.equal(t.flow.pending, null); assert.equal(t.choices.at(-1), null); assert.equal(t.busy.at(-1), false);
    await assert.rejects(candidate.read(), /ngắt kết nối/);
    assert.deepEqual(await t.flow.select(config.folder), { skipped: true });
    assert.equal(t.opened.length, 0);
  } finally { t.close(); }
});

test('a failed download after selecting a report unlocks the UI and allows a new connection', async () => {
  const t = await setup();
  try {
    await t.connect(); t.server.offline = true;
    const candidate = t.flow.pending.client;
    const result = await t.flow.select(config.folder);
    assert.match(result.error.message, /Mất kết nối/);
    assert.equal(t.flow.pending, null); assert.equal(t.flow.running, false); assert.equal(t.busy.at(-1), false);
    await assert.rejects(candidate.read(), /ngắt kết nối/);
    assert.equal(t.opened.length, 0);
    t.server.offline = false;
    assert.deepEqual(await t.connect(), { needsChoice: true });
    assert.deepEqual(await t.flow.select(config.folder), { connected: true });
    assert.equal(t.opened.length, 1); assert.equal(t.busy.at(-1), false);
  } finally { t.close(); }
});

test('a duplicate click cannot open twice or strand the busy state', async () => {
  let release, started; const ready = new Promise(resolve => { started = resolve; });
  const opening = new Promise(resolve => { release = resolve; }); let count = 0;
  const t = await setup({ onOpen: async () => { count++; started(); await opening; } });
  try {
    await t.connect(); const first = t.flow.select(config.folder); await ready;
    assert.equal(t.flow.running, true); assert.equal(t.busy.at(-1), true);
    assert.deepEqual(await t.flow.select(config.folder), { skipped: true });
    release(); assert.deepEqual(await first, { connected: true });
    assert.equal(count, 1); assert.equal(t.busy.at(-1), false);
  } finally { release(); t.close(); }
});

test('invalid selection preserves the pending choice; changing connection discards the old candidate', async () => {
  const t = await setup();
  try {
    await t.connect(); const previous = t.flow.pending.client;
    const result = await t.flow.select('../different-repo');
    assert.ok(result.error); assert.equal(t.flow.pending.client, previous); assert.equal(t.flow.running, false);
    await t.connect();
    assert.notEqual(t.flow.pending.client, previous);
    await assert.rejects(previous.read(), /ngắt kết nối/);
    assert.deepEqual(await t.flow.select('other'), { connected: true });
    assert.equal(new TextDecoder().decode(t.opened[0].files.get('main.tex')), 'other report');
    assert.equal(t.busy.at(-1), false);
  } finally { t.close(); }
});

test('a repo with only one report opens directly and returns to idle even on an application error', async () => {
  const { client, server } = await fixture(new Map([['main.tex', enc('report')]])); client.close();
  const busy = []; let candidate;
  const flow = new GitHubConnection({ createClient: (c, token) => (candidate = new GitHubProject(c, token, server.request)), onBusy: value => busy.push(value), onOpen: async () => { throw Error('Local storage unavailable'); } });
  const result = await flow.connect({ ...config, folder: '' }, 'fake-session-token');
  assert.match(result.error.message, /Local storage/);
  assert.deepEqual(busy, [true, false]); assert.equal(flow.running, false);
  await assert.rejects(candidate.read(), /ngắt kết nối/);
});
