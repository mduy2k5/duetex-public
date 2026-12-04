import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { GitHubProject, ConflictError, blobSha, toBase64, fromBase64, configKey, mergeIndices, normalizeConfig, parseRepoUrl, projectFromSnapshot } from '../demo/github-sync.js';
import { draftRecord } from '../demo/draft-storage.js';
import {enc, config, rootPath, fixture, FakeGitHub} from './fake-github.mjs';

test('repo URL accepts HTTPS repository links and refuses credentials or other hosts', () => {
  assert.deepEqual(parseRepoUrl(' https://github.com/writer/private.git/ '), { owner: 'writer', repo: 'private' });
  for (const value of ['https://evil.example/writer/private', 'https://github.com.evil.example/writer/private', 'http://github.com/writer/private', 'https://secret@github.com/writer/private', 'https://github.com/writer/private?token=secret', 'https://github.com/writer/private#secret', 'https://github.com/writer/private/tree/main', 'https://github.com/writer%2Fother/private']) assert.throws(() => parseRepoUrl(value));
});
test('legacy draft migration preserves content and drops URL, token and connection metadata', () => {
  const legacy = { files: new Map([['main.tex', enc('Tiếng Việt')]]), active: 'main.tex', main: 'main.tex', engine: 'xelatex', gitConfig: config, gitBase: { configKey: configKey(config), head: 'legacy-head' }, url: 'https://github.com/writer/private', token: 'fake-secret-token' };
  const record = draftRecord(legacy);
  assert.deepEqual(record.files, [...legacy.files]);
  assert.equal(record.main, 'main.tex');
  assert.deepEqual(Object.keys(record).sort(), ['active', 'engine', 'files', 'main', 'savedAt']);
  const serialized = JSON.stringify(record);
  for (const marker of ['github.com', 'fake-secret-token', 'gitConfig', 'gitBase', 'legacy-head']) assert.equal(serialized.includes(marker), false);
});

test('Git hashes and binary base64 preserve Unicode and font/PDF bytes', async () => {
  const bytes = enc('Tiếng Việt ă â đ ê ô ơ ư');
  const expected = createHash('sha1').update(Buffer.concat([Buffer.from(`blob ${bytes.length}\0`), bytes])).digest('hex');
  assert.equal(await blobSha(bytes), expected);
  assert.deepEqual(fromBase64(toBase64(Uint8Array.from([0, 255, 128, 65]))), Uint8Array.from([0, 255, 128, 65]));
});
test('reject path escape, protected directories and token/header injection', () => {
  for (const folder of ['../secret', '/secret', 'a/../b', 'C:/secret', '.git/config', '.github/workflows', 'a\\b']) assert.throws(() => normalizeConfig({ ...config, folder }));
  assert.throws(() => new GitHubProject(config, 'bad\ntoken'));
});

test('blank folder discovers a single existing report without writing or changing its checkpoint scope', async () => {
  const { server, client: original } = await fixture(new Map([['main.tex', enc('existing report')], ['.duetex.json', enc('{"main":"main.tex","engine":"xelatex"}')]]));
  const existing = await original.read();
  const client = new GitHubProject({ ...config, folder: '' }, 'fake-session-token', server.request);
  try {
    assert.equal(await client.resolveFolder(), config.folder);
    const snapshot = await client.read();
    assert.equal(snapshot.configKey, existing.configKey);
    assert.equal(projectFromSnapshot(snapshot).main, 'main.tex');
    assert.equal((await client.restoreCheckpoint(existing, snapshot)).head, existing.head);
    assert.equal(server.calls.some(call => call.method !== 'GET'), false);
  } finally { original.close(); client.close(); }
});

test('blank folder finds a single main.tex without metadata and refuses to guess between reports', async () => {
  const { server, client: original } = await fixture(new Map([['main.tex', enc('report')]]));
  const client = new GitHubProject({ ...config, folder: '' }, 'fake-session-token', server.request);
  assert.equal(await client.resolveFolder(), config.folder); client.close();
  const files = new Map(server.commits.get(server.head).files); files.set('other/main.tex', enc('another report')); await server.advance(files);
  const ambiguous = new GitHubProject({ ...config, folder: '' }, 'fake-session-token', server.request);
  try {
    await assert.rejects(ambiguous.resolveFolder(), /nhiều báo cáo/);
    assert.equal(ambiguous.config.folder, '');
    await assert.rejects(ambiguous.resolveFolder({ chooseFolder: async () => null }), /hủy chọn/);
    await assert.rejects(ambiguous.resolveFolder({ chooseFolder: async () => 'not-in-this-repo' }), /không nằm trong danh sách/);
    assert.equal(ambiguous.config.folder, '');
    let choices;
    assert.equal(await ambiguous.resolveFolder({ chooseFolder: async folders => { choices = folders; return folders[0]; } }), 'other');
    assert.deepEqual(choices, ['other', config.folder]);
    assert.equal(new TextDecoder().decode((await ambiguous.read()).files.get('main.tex')), 'another report');
    assert.equal(server.calls.some(call => call.method !== 'GET'), false);
    assert.equal(await original.resolveFolder(), config.folder);
  } finally { original.close(); ambiguous.close(); }
});

test('root project reads, saves, deletes and lists history without leading slashes or changing protected files', async () => {
  const server = new FakeGitHub();
  await server.advance(new Map([['main.tex', enc('root report')], ['chapter.tex', enc('old chapter')], ['.github/README.md', enc('keep protected')], ['tool.js', enc('keep untracked')]]));
  const client = new GitHubProject({ ...config, folder: '' }, 'fake-session-token', server.request);
  try {
    assert.equal(await client.resolveFolder(), '');
    const base = await client.read();
    assert.equal(projectFromSnapshot(base).main, 'main.tex');
    assert.equal(base.files.has('.github/README.md'), false);
    const local = new Map(base.files); local.set('main.tex', enc('updated root report')); local.delete('chapter.tex');
    const saved = await client.save(local, { main: 'main.tex', engine: 'xelatex' }, base);
    assert.equal(saved.changed, true);
    const files = server.commits.get(server.head).files;
    assert.equal(new TextDecoder().decode(files.get('main.tex')), 'updated root report');
    assert.equal(files.has('chapter.tex'), false);
    assert.equal(files.has('.duetex.json'), true);
    assert.equal(new TextDecoder().decode(files.get('.github/README.md')), 'keep protected');
    assert.equal(new TextDecoder().decode(files.get('tool.js')), 'keep untracked');
    assert.ok(server.calls.filter(c => c.route === '/git/trees' && c.method === 'POST').every(c => c.body.tree.every(e => !e.path.startsWith('/'))));
    assert.equal((await client.history())[0].sha, saved.head);
    assert.equal(projectFromSnapshot(await client.read()).main, 'main.tex');
  } finally { client.close(); }
});

test('repo without a report defaults to root and can create its first report without a folder', async () => {
  const server = new FakeGitHub(); await server.advance(new Map([['README.md', enc('keep readme')]]));
  const client = new GitHubProject({ owner: config.owner, repo: config.repo }, 'fake-session-token', server.request);
  try {
    assert.equal(await client.resolveFolder(), '');
    const base = await client.read();
    const local = new Map(base.files); local.set('main.tex', enc('new root report'));
    await client.save(local, { main: 'main.tex', engine: 'xelatex' }, base);
    assert.equal(new TextDecoder().decode(server.commits.get(server.head).files.get('README.md')), 'keep readme');
    assert.equal(projectFromSnapshot(await client.read()).main, 'main.tex');
  } finally { client.close(); }
});
test('file-level merge keeps independent changes and detects edit/delete conflicts', () => {
  assert.deepEqual(mergeIndices({ a: '0', b: '0' }, { a: '1', b: '0' }, { a: '0', b: '2' }), { a: { sha: '1', source: 'local' }, b: { sha: '2', source: 'remote' } });
  assert.throws(() => mergeIndices({ a: '0' }, { a: '1' }, { a: '2' }), ConflictError);
  assert.throws(() => mergeIndices({ a: '0' }, {}, { a: '2' }), ConflictError);
  assert.deepEqual(mergeIndices({ a: '0' }, {}, { a: '0' }), {});
});
test('initial save is one commit, preserves files outside project, excludes fonts by default', async () => {
  const { client, server } = await fixture();
  const result = await client.save(new Map([['main.tex', enc('LaTeX')], ['fonts/a.ttf', enc('private font')]]), { main: 'main.tex', engine: 'xelatex' }, null);
  assert.equal(result.changed, true); assert.equal(result.configKey, configKey(config));
  const files = server.commits.get(server.head).files;
  assert.equal(new TextDecoder().decode(files.get('README.md')), 'keep outside project');
  assert.equal(files.has(rootPath('fonts/a.ttf')), false);
  assert.equal(files.has(rootPath('main.tex')), true);
  assert.equal(server.calls.filter(c => c.route === '/git/commits').length, 1);
  assert.equal(projectFromSnapshot(await client.read()).main, 'main.tex');
});
test('merges a remote change to another file without losing either author or other folders', async () => {
  const { client, server } = await fixture(new Map([['main.tex', enc('main old')], ['chapter.tex', enc('chapter old')]]));
  const base = await client.read();
  const other = new Map(server.commits.get(server.head).files); other.set(rootPath('chapter.tex'), enc('chapter remote')); other.set('outside/new.txt', enc('outside')); await server.advance(other);
  const local = new Map(base.files); local.set('main.tex', enc('main local'));
  await client.save(local, { main: 'main.tex', engine: 'xelatex' }, base);
  const result = server.commits.get(server.head).files;
  assert.equal(new TextDecoder().decode(result.get(rootPath('main.tex'))), 'main local');
  assert.equal(new TextDecoder().decode(result.get(rootPath('chapter.tex'))), 'chapter remote');
  assert.equal(result.has('outside/new.txt'), true);
});
test('same-file conflict never writes blobs, trees, commits or refs', async () => {
  const { client, server } = await fixture(new Map([['main.tex', enc('old')]])); const base = await client.read();
  const other = new Map(server.commits.get(server.head).files); other.set(rootPath('main.tex'), enc('remote')); await server.advance(other);
  const before = server.head;
  await assert.rejects(client.save(new Map([['main.tex', enc('local')]]), { main: 'main.tex', engine: 'xelatex' }, base), ConflictError);
  assert.equal(server.head, before); assert.equal(server.calls.some(c => c.method !== 'GET'), false);
});
test('race just before ref update is rejected with force false and local data survives', async () => {
  const { client, server } = await fixture(new Map([['main.tex', enc('old')]])); const base = await client.read();
  const local = new Map([['main.tex', enc('local')]]); server.race = true;
  await assert.rejects(client.save(local, { main: 'main.tex', engine: 'xelatex' }, base), /422/);
  assert.equal(new TextDecoder().decode(local.get('main.tex')), 'local');
  const remote = server.commits.get(server.head).files;
  assert.equal(new TextDecoder().decode(remote.get(rootPath('main.tex'))), 'old'); assert.equal(remote.has('other.txt'), true);
});
test('retry after lost success acknowledgement does not create another commit', async () => {
  const { client, server } = await fixture(new Map([['main.tex', enc('old')]])); const base = await client.read();
  const local = new Map([['main.tex', enc('new')]]); server.loseAcknowledgement = true;
  await assert.rejects(client.save(local, { main: 'main.tex', engine: 'xelatex' }, base), /Mất kết nối/);
  const head = server.head;
  const result = await client.save(local, { main: 'main.tex', engine: 'xelatex' }, base);
  assert.equal(result.changed, false); assert.equal(server.head, head);
});
test('refuse to overwrite an existing project without its base or to use a public repo', async () => {
  const { client, server } = await fixture(new Map([['main.tex', enc('existing')]]));
  await assert.rejects(client.save(new Map([['main.tex', enc('new')]]), { main: 'main.tex', engine: 'xelatex' }, null), /đã có báo cáo/);
  server.private = false; await assert.rejects(client.read(), /phải là private/);
  assert.equal(server.calls.some(c => c.method !== 'GET'), false);
});
test('closed session cannot issue requests with a forgotten token', async () => {
  const { client, server } = await fixture(); client.close(); await assert.rejects(client.read(), /ngắt kết nối/); assert.equal(server.calls.length, 0);
});
