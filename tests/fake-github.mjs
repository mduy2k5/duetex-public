import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {GitHubProject,blobSha,toBase64,fromBase64} from '../demo/github-sync.js';
export const enc = value => new TextEncoder().encode(value);
export const config = { owner: 'writer', repo: 'private', branch: 'main', folder: 'reports/thesis', includeFonts: false };
export const rootPath = path => `${config.folder}/${path}`;
const digest = value => createHash('sha1').update(JSON.stringify(value)).digest('hex');

// Independent in-memory Git object store: trees and commits are immutable;
// publishing a sibling commit is rejected exactly like a non-fast-forward push.
export class FakeGitHub {
  blobs = new Map(); trees = new Map(); commits = new Map(); calls = [];
  head; private = true; race = false; loseAcknowledgement = false; offline = false;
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
    this.commits.set(sha, { tree: { sha: tree }, parents: parent ? [{ sha: parent }] : [], files: new Map(files), message: 'External update', committer: { date: '2026-12-04T06:00:00Z' } }); this.head = sha;
    return sha;
  }
  flatten(sha, prefix = '') {
    return this.trees.get(sha).flatMap(entry => [{ ...entry, path: prefix + entry.path }, ...(entry.type === 'tree' ? this.flatten(entry.sha, prefix + entry.path + '/') : [])]);
  }
  request = async (value, options) => {
    if (this.offline) throw Error('Network offline');
    const url = new URL(value); assert.equal(url.origin, 'https://api.github.com');
    assert.equal(options.credentials, 'omit'); assert.equal(options.redirect, 'error');
    assert.equal(options.headers.Authorization, 'Bearer fake-session-token');
    const route = url.pathname.replace('/repos/writer/private', '');
    const body = options.body ? JSON.parse(options.body) : null;
    this.calls.push({ route, method: options.method, body });
    const response = (data, status = 200) => Response.json(data, { status });
    if (route === '') return response({ private: this.private });
    if (route === '/git/ref/heads/main') return response({ object: { sha: this.head } });
    if (route.startsWith('/git/commits/') && options.method === 'GET') { const commit = this.commits.get(route.split('/').pop()); return commit ? response(commit) : response({}, 404); }
    if (route === '/commits') {
      const prefix = url.searchParams.has('path') ? url.searchParams.get('path') + '/' : ''; const rows = []; let sha = this.head;
      while (sha && rows.length < 10) {
        const commit = this.commits.get(sha); const parent = this.commits.get(commit.parents[0]?.sha); const before = parent?.files || new Map();
        const changed = [...new Set([...commit.files.keys(), ...before.keys()])].some(path => path.startsWith(prefix) && (!commit.files.has(path) || !before.has(path) || Buffer.compare(commit.files.get(path), before.get(path)) !== 0));
        if (changed) rows.push({ sha, commit: { message: commit.message, committer: commit.committer, author: { name: 'Writer' } } });
        sha = commit.parents[0]?.sha;
      }
      return response(rows);
    }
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
      this.commits.set(sha, { tree: { sha: body.tree }, parents: body.parents.map(sha => ({ sha })), files, message: body.message, committer: { date: '2026-12-04T07:00:00Z' } }); return response({ sha }, 201);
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
export async function fixture(files = new Map()) {
  const server = new FakeGitHub(); const root = new Map([['README.md', enc('keep outside project')], ...[...files].map(([p,b]) => [rootPath(p), b])]);
  await server.advance(root); const client = new GitHubProject(config, 'fake-session-token', server.request); return { server, client };
}

