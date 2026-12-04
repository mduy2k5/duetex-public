import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { GitHubProject, ConflictError, blobSha, toBase64, fromBase64, configKey, mergeIndices, normalizeConfig, parseRepoUrl, projectFromSnapshot } from '../demo/github-sync.js';
import { draftRecord } from '../demo/draft-storage.js';
const enc = value => new TextEncoder().encode(value);
const config = { owner: 'writer', repo: 'private', branch: 'main', folder: 'reports/thesis', includeFonts: false };
const rootPath = path => `${config.folder}/${path}`;
const digest = value => createHash('sha1').update(JSON.stringify(value)).digest('hex');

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

// Independent in-memory Git object store: trees and commits are immutable;
// publishing a sibling commit is rejected exactly like a non-fast-forward push.
class FakeGitHub {
  blobs = new Map(); trees = new Map(); commits = new Map(); calls = [];
  head; private = true; race = false; loseAcknowledgement = false;
  async tree(files) {
    const build = async prefix => {
      const names = new Map();
      for (const [path, bytes] of files) if (path.startsWith(prefix)) {
        const relative = path.slice(prefix.length); const [name, ...rest] = relative.split('/');
        if (rest.length) names.set(name, null); else names.set(name, bytes);
      }
      const entries = [];
      for (const [name, bytes] of names) {
        if (bytes === null) entries.push({ path: name, mode: '040000', type: 'tree', sha: await build(prefix + name + '/') });
        else { const sha = await blobSha(bytes); this.blobs.set(sha, bytes.slice()); entries.push({ path: name, mode: '100644', type: 'blob', sha, size: bytes.length }); }
      }
      const sha = digest(entries); this.trees.set(sha, entries); return sha;
    };
    return build('');
  }
  async advance(files, parent = this.head) {
    const tree = await this.tree(files); const sha = digest({ tree, parent, n: this.commits.size });
    this.commits.set(sha, { tree: { sha: tree }, parents: parent ? [{ sha: parent }] : [], files: new Map(files) }); this.head = sha;
    return sha;
  }
  flatten(sha, prefix = '') {
    return this.trees.get(sha).flatMap(entry => [{ ...entry, path: prefix + entry.path }, ...(entry.type === 'tree' ? this.flatten(entry.sha, prefix + entry.path + '/') : [])]);
  }
  request = async (value, options) => {
    const url = new URL(value); assert.equal(url.origin, 'https://api.github.com');
    assert.equal(options.credentials, 'omit'); assert.equal(options.redirect, 'error');
    assert.equal(options.headers.Authorization, 'Bearer fake-session-token');
    const route = url.pathname.replace('/repos/writer/private', '');
    const body = options.body ? JSON.parse(options.body) : null;
    this.calls.push({ route, method: options.method, body });
    const response = (data, status = 200) => Response.json(data, { status });
    if (route === '') return response({ private: this.private });
    if (route === '/git/ref/heads/main') return response({ object: { sha: this.head } });
    if (route.startsWith('/git/commits/') && options.method === 'GET') return response(this.commits.get(route.split('/').pop()));
    if (route.startsWith('/git/trees/') && options.method === 'GET') {
      const sha = route.split('/').pop(); return response({ tree: url.searchParams.has('recursive') ? this.flatten(sha) : this.trees.get(sha), truncated: false });
    }
    if (route.startsWith('/git/blobs/') && options.method === 'GET') { const sha = route.split('/').pop(); return response({ encoding: 'base64', content: toBase64(this.blobs.get(sha)) }); }
    if (route === '/git/blobs') { const bytes = fromBase64(body.content); const sha = await blobSha(bytes); this.blobs.set(sha, bytes); return response({ sha }, 201); }
    if (route === '/git/trees') {
      const files = new Map(this.flatten(body.base_tree).filter(e => e.type === 'blob').map(e => [e.path, this.blobs.get(e.sha)]));
      for (const entry of body.tree) { if (entry.sha === null) files.delete(entry.path); else files.set(entry.path, this.blobs.get(entry.sha)); }
      const sha = await this.tree(files); return response({ sha }, 201);
    }
    if (route === '/git/commits') {
      const sha = digest(body); const files = new Map(this.flatten(body.tree).filter(e => e.type === 'blob').map(e => [e.path, this.blobs.get(e.sha)]));
      this.commits.set(sha, { tree: { sha: body.tree }, parents: body.parents.map(sha => ({ sha })), files }); return response({ sha }, 201);
    }
    if (route === '/git/refs/heads/main') {
      assert.equal(body.force, false);
      if (this.race) { this.race = false; const next = new Map(this.commits.get(this.head).files); next.set('other.txt', enc('another writer')); await this.advance(next); }
      if (this.commits.get(body.sha).parents[0].sha !== this.head) return response({ message: 'Not fast forward' }, 422);
      this.head = body.sha;
      if (this.loseAcknowledgement) { this.loseAcknowledgement = false; throw Error('Connection dropped after update'); }
      return response({ object: { sha: this.head } });
    }
    throw Error('Unexpected fake route: ' + route);
  };
}
async function fixture(files = new Map()) {
  const server = new FakeGitHub(); const root = new Map([['README.md', enc('keep outside project')], ...[...files].map(([p,b]) => [rootPath(p), b])]);
  await server.advance(root); const client = new GitHubProject(config, 'fake-session-token', server.request); return { server, client };
}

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
